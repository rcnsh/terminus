import type { Env, FeedState } from '../types.ts';
import { isBeta } from '../origin.ts';
import { TTL } from '../config.ts';
import { lost, noteLost } from '../besteffort.ts';
import { edgeCache, inBackground, timed } from '../timing.ts';
import { GateBusy } from './feedgate.ts';

export interface CachedOptions<T> {
  env: Env;
  ctx: ExecutionContext;
  nowMs: number;
  key: string;
  failKey: string;
  fetch: () => Promise<T>;
  freshMs: number;
  staleMaxS: number;
  failMemoS: number;
  raceMs?: number;
  memoes?: (err: unknown) => boolean;
  breaker?: { keys: string[]; opens: (err: unknown) => string | null; maxAgeS: number; onOpen?: (err: unknown) => Promise<void> };
  inflight: Map<string, Promise<T>>;
  onTrip?: () => void;
  onFail?: (err: unknown) => void;
}

export function cacheBase(): string {
  return beta ? 'https://beta.terminus.internal' : 'https://terminus.internal';
}

let beta = false;

export function scopeCache(env: Env): void {
  beta = isBeta(env);
}

const memo = (reason: string, maxAgeS: number) =>
  new Response(reason.slice(0, 200), { headers: { 'cache-control': `max-age=${maxAgeS}` } });

export async function flagged(env: Env, key: string): Promise<boolean> {
  try {
    return Boolean(await edgeCache().match(new Request(key)));
  } catch (err) {
    noteLost(env, 'edge cache read', err);
    return false;
  }
}

export async function flag(env: Env, key: string, reason: string, maxAgeS: number): Promise<void> {
  try {
    await edgeCache().put(new Request(key), memo(reason, maxAgeS));
  } catch (err) {
    noteLost(env, 'edge cache write', err);
  }
}

async function firstMatch(cache: Cache, keys: string[]): Promise<Response | undefined> {
  return (await Promise.all(keys.map((k) => cache.match(k)))).find((hit) => hit !== undefined);
}

const FETCHING = 'fetching';
const FETCHED = 'done';
const FETCHED_S = 1;
const PENDING_S = Math.ceil((4 * TTL.upstreamTimeoutMs) / 1000) + 10;

export function cachedFetch<T extends { fetchedAt: number }>(o: CachedOptions<T>): Promise<T & FeedState> {
  return timed('gate', () => cachedOrFetched(o));
}

async function cachedOrFetched<T extends { fetchedAt: number }>(o: CachedOptions<T>): Promise<T & FeedState> {
  const cache = edgeCache();
  const key = new Request(o.key);

  let cached: T | null = null;
  const hit = await cache.match(key);
  if (hit) {
    try {
      cached = (await hit.json()) as T;
    } catch {
      cached = null;
    }
  }

  if (cached && o.nowMs - cached.fetchedAt < o.freshMs) {
    return { ...cached, stale: false, available: true };
  }
  const stale: (T & FeedState) | null = cached ? { ...cached, stale: true, available: true } : null;

  const pendingKey = new Request(`${o.key}/pending`);
  const [quiet, pending] = await Promise.all([
    firstMatch(cache, [...(o.breaker?.keys ?? []), o.failKey]),
    stale ? cache.match(pendingKey).then((marker) => marker?.text()) : undefined,
  ]);
  if (quiet) {
    if (stale) return { ...stale, failing: true };
    throw new Error(`upstream recently failed: ${(await quiet.text()).slice(0, 120)}`);
  }

  if (stale && !o.inflight.has(o.key) && pending !== undefined && pending !== FETCHED) return stale;

  let job = o.inflight.get(o.key);
  if (!job) {
    const unwritten = lost(o.env, 'edge cache write');
    const marked = inBackground(() => cache.put(pendingKey, memo(FETCHING, PENDING_S))).catch(unwritten);
    let writes: Promise<unknown> = Promise.resolve();
    const mine: Promise<T> = (async () => o.fetch())().then(
      (fresh) => {
        writes = inBackground(() =>
          cache.put(
            key,
            new Response(JSON.stringify(fresh), {
              headers: {
                'content-type': 'application/json',
                'cache-control': `max-age=${o.staleMaxS}`,
              },
            }),
          ),
        ).catch(unwritten);
        return fresh;
      },
      (err) => {
        const reason = String((err as Error)?.message ?? err);
        try {
          o.onFail?.(err);
        } catch (noteErr) {
          noteLost(o.env, 'feed failure note', noteErr);
        }
        const remember = (k: string, maxAgeS: number) => inBackground(() => cache.put(k, memo(reason, maxAgeS))).catch(unwritten);
        const memos: Promise<void>[] = [];
        if (o.memoes?.(err) ?? true) memos.push(remember(o.failKey, o.failMemoS));
        const tripped = o.breaker?.opens(err);
        if (o.breaker && tripped) {
          memos.push(remember(tripped, o.breaker.maxAgeS));
          const { onOpen } = o.breaker;
          if (onOpen) o.ctx.waitUntil(inBackground(() => onOpen(err)).catch(lost(o.env, 'breaker note')));
        }
        writes = Promise.all(memos);
        throw err;
      },
    );
    job = mine;
    o.inflight.set(o.key, mine);
    o.ctx.waitUntil(
      mine
        .catch(() => {})
        .then(() => Promise.all([marked, writes]))
        .then(() => {
          if (o.inflight.get(o.key) === mine) o.inflight.delete(o.key);
          return inBackground(() => cache.put(pendingKey, memo(FETCHED, FETCHED_S))).catch(unwritten);
        }),
    );
  }
  o.ctx.waitUntil(job.catch(() => {}));

  const fresh = (v: T): T & FeedState => ({ ...v, stale: false, available: true });
  try {
    if (!stale || o.raceMs === undefined) return fresh(await job);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const slow = new Promise<null>((r) => (timer = setTimeout(() => r(null), o.raceMs)));
    try {
      const won = await Promise.race([job, slow]);
      return won ? fresh(won) : stale;
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch (err) {
    if (o.breaker?.opens(err)) o.onTrip?.();
    if (stale) return err instanceof GateBusy ? stale : { ...stale, failing: true };
    throw err;
  }
}
