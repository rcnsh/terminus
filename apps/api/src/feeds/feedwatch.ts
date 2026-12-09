import type { Env } from '../types.ts';
import { UpstreamRejected } from './auth.ts';
import { isBeta } from '../origin.ts';
import { onceEvery, perScope } from '../memo.ts';
import { lost } from '../besteffort.ts';

export type Feed = 'nus' | 'lta';

const KEYS: Record<Feed, string> = { nus: 'monitor:seen', lta: 'monitor:seen-public' };

export interface Seen {
  at: number;
  reason: string;
  code?: string;
  detail?: string;
  version?: string;
}

export type Trip = 'feed' | 'arrivals' | 'buses';

const TRIP_PREFIX = 'monitor:trip:';
const MINUTE_MS = 60_000;
const TRIP_KEPT_S = 3_600;

const breakerNotes = perScope(() => onceEvery(MINUTE_MS, 8));

export async function noteBreakerOpen(env: Env, feed: Feed, err: unknown, nowMs: number, trip: Trip = 'feed'): Promise<void> {
  if (!env.KV) return;
  if (!breakerNotes(env.KV).due(`${feed} ${trip}`, nowMs)) return;
  const writes: Promise<void>[] = [];
  if (feed === 'nus') {
    writes.push(env.KV.put(`${TRIP_PREFIX}${trip}:${Math.floor(nowMs / MINUTE_MS)}`, '1', { expirationTtl: TRIP_KEPT_S }));
  }
  if (isBeta(env) && trip !== 'buses') {
    const seen: Seen = { at: nowMs, reason: String((err as Error)?.message ?? err).slice(0, 300) };
    if (err instanceof UpstreamRejected) {
      seen.code = err.code;
      if (err.detail) seen.detail = err.detail;
      if (err.version !== undefined) seen.version = err.version;
    }
    writes.push(env.KV.put(KEYS[feed], JSON.stringify(seen), { expirationTtl: 86_400 }));
  }
  await Promise.all(writes.map((w) => w.catch(lost(env, 'breaker note'))));
}

export async function tripMinutes(env: Env, fromMs: number, toMs: number): Promise<Record<Trip, number[]>> {
  const minutes: Record<Trip, number[]> = { feed: [], arrivals: [], buses: [] };
  const from = Math.floor(fromMs / MINUTE_MS);
  const to = Math.floor(toMs / MINUTE_MS);
  let cursor: string | undefined;
  do {
    const page = await env.KV.list({ prefix: TRIP_PREFIX, cursor });
    for (const { name } of page.keys) {
      const [trip, minute] = name.slice(TRIP_PREFIX.length).split(':');
      const at = Number(minute);
      if (trip in minutes && at >= from && at <= to) minutes[trip as Trip].push(at);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return minutes;
}

export async function lastBreakerOpen(env: Env, feed: Feed): Promise<Seen | null> {
  try {
    const raw = await env.KV.get(KEYS[feed]);
    const seen = raw ? (JSON.parse(raw) as Seen) : null;
    return seen && typeof seen.at === 'number' ? seen : null;
  } catch {
    return null;
  }
}

export function breakerError(seen: Seen): Error {
  if (!seen.code) return new Error(seen.reason);
  const err = new UpstreamRejected(seen.code, seen.reason, seen.detail ?? '');
  if (seen.version !== undefined) err.version = seen.version;
  return err;
}
