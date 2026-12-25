import { AsyncLocalStorage } from 'node:async_hooks';
import type { Env } from './types.ts';

export const CALLS = ['kv', 'kvput', 'trip', 'gatedo', 'cache', 'cacheput', 'feed', 'limit', 'r2', 'assets', 'other'] as const;
export type Call = (typeof CALLS)[number];
export type Phase = 'auth' | 'd1' | 'gate' | Call;

class Stopwatch {
  #running = 0;
  #since = 0;
  #ms = 0;

  start(now: number): void {
    if (this.#running++ === 0) this.#since = now;
  }

  stop(now: number): void {
    if (--this.#running === 0) this.#ms += now - this.#since;
  }

  read(now: number): number {
    return this.#ms + (this.#running > 0 ? now - this.#since : 0);
  }
}

const perCall = <T>(value: (call: Call) => T): Record<Call, T> => Object.fromEntries(CALLS.map((c) => [c, value(c)])) as Record<Call, T>;

let served = 0;
let firstAt = 0;

export interface Arrival {
  nth: number;
  isolateS: number;
}

export function arrive(): Arrival {
  const now = performance.now();
  if (served++ === 0) firstAt = now;
  return { nth: served, isolateS: Math.round((now - firstAt) / 1000) };
}

const UNPLACED: Arrival = { nth: 0, isolateS: 0 };

export interface Took extends Arrival {
  totalMs: number;
  authMs: number;
  d1Ms: number;
  gateMs: number;
  computeMs: number;
  statements: number;
  ms: Record<Call, number>;
  calls: Record<Call, number>;
  sqlMs: number | null;
  d1Region: string;
  d1Colo: string;
}

type Reported = { meta?: Partial<D1Meta> };

const seenAt = (before: string, now: string | undefined): string => (!now || now === before ? before : before ? 'mixed' : now);

export const CALLS_ALLOWED = 10_000;

export class RequestTiming {
  sent = 0;
  statements = 0;
  d1Trips = 0;
  readonly calls = perCall(() => 0);
  readonly waitedCalls = perCall(() => 0);
  readonly #startedAt = performance.now();
  readonly #phases: Record<Phase, Stopwatch> = {
    ...perCall(() => new Stopwatch()),
    auth: new Stopwatch(),
    d1: new Stopwatch(),
    gate: new Stopwatch(),
  };
  readonly #waiting = new Stopwatch();
  readonly #arrival: Arrival;
  #sqlMs: number | null = null;
  #d1Region = '';
  #d1Colo = '';

  constructor(arrival: Arrival = UNPLACED) {
    this.#arrival = arrival;
  }

  start(phase: Phase): void {
    const now = performance.now();
    this.#phases[phase].start(now);
    if (phase !== 'auth') this.#waiting.start(now);
  }

  stop(phase: Phase): void {
    const now = performance.now();
    this.#phases[phase].stop(now);
    if (phase !== 'auth') this.#waiting.stop(now);
  }

  reported({ meta }: Reported): void {
    const ms = meta?.timings?.sql_duration_ms ?? meta?.duration;
    if (typeof ms === 'number') this.#sqlMs = (this.#sqlMs ?? 0) + ms;
    this.#d1Region = seenAt(this.#d1Region, meta?.served_by_region);
    this.#d1Colo = seenAt(this.#d1Colo, meta?.served_by_colo);
  }

  took(): Took {
    const now = performance.now();
    const total = now - this.#startedAt;
    const read = (phase: Phase) => Math.round(this.#phases[phase].read(now));
    return {
      ...this.#arrival,
      totalMs: Math.round(total),
      authMs: read('auth'),
      d1Ms: read('d1'),
      gateMs: read('gate'),
      computeMs: Math.round(total - this.#waiting.read(now)),
      statements: this.statements,
      ms: perCall(read),
      calls: { ...this.waitedCalls },
      sqlMs: this.#sqlMs,
      d1Region: this.#d1Region,
      d1Colo: this.#d1Colo,
    };
  }
}

interface Running {
  timing: RequestTiming;
  waitedFor: boolean;
  most: number;
}

const current = new AsyncLocalStorage<Running>();

export function withTiming<T>(timing: RequestTiming, fn: () => T): T {
  return current.run({ timing, waitedFor: true, most: Infinity }, fn);
}

export function inBackground<T>(fn: () => T): T {
  const at = current.getStore();
  return at ? current.run({ ...at, waitedFor: false }, fn) : fn();
}

export function keepingBack<T>(calls: number, fn: () => T): T {
  const at = current.getStore();
  return at ? current.run({ ...at, most: Math.min(at.most, CALLS_ALLOWED - calls) }, fn) : fn();
}

export function callsLeft(): number {
  const at = current.getStore();
  return at ? Math.max(0, at.most - at.timing.sent) : Infinity;
}

function sends(at: Running): boolean {
  if (at.timing.sent >= at.most) return false;
  at.timing.sent++;
  return true;
}

export class OutOfCalls extends Error {}

const refused = (): Promise<never> => Promise.reject(new OutOfCalls('no calls left for this in this run'));

export async function timed<T>(phase: Phase, work: () => Promise<T>): Promise<T> {
  const at = current.getStore();
  if (!at?.waitedFor) return work();
  at.timing.start(phase);
  try {
    return await work();
  } finally {
    at.timing.stop(phase);
  }
}

export function called<T>(call: Call, work: () => Promise<T>): Promise<T> {
  const at = current.getStore();
  if (!at) return work();
  if (!sends(at)) return refused();
  at.timing.calls[call]++;
  if (at.waitedFor) at.timing.waitedCalls[call]++;
  return timed(call, work);
}

function timedD1<T>(statements: number, work: () => Promise<T>, reports: (out: T) => Reported[] = () => []): Promise<T> {
  const at = current.getStore();
  if (!at) return work();
  if (!sends(at)) return refused();
  at.timing.statements += statements;
  if (at.waitedFor) at.timing.d1Trips++;
  return timed('d1', async () => {
    const out = await work();
    if (at.waitedFor) for (const r of reports(out)) at.timing.reported(r);
    return out;
  });
}

const kept = new WeakMap<object, RequestTiming>();

export function keepTiming(res: Response, timing: RequestTiming): void {
  kept.set(res, timing);
}

export function timingOf(res: Response): RequestTiming | undefined {
  return kept.get(res);
}

class TimedStatement {
  readonly inner: D1PreparedStatement;

  constructor(inner: D1PreparedStatement) {
    this.inner = inner;
  }

  bind(...values: unknown[]): TimedStatement {
    return new TimedStatement(this.inner.bind(...values));
  }

  async first(column?: string): Promise<unknown> {
    if (column !== undefined) return timedD1(1, () => this.inner.first(column));
    return (await this.all()).results[0] ?? null;
  }

  all(): Promise<D1Result> {
    return timedD1(
      1,
      () => this.inner.all(),
      (r) => [r],
    );
  }

  run(): Promise<D1Result> {
    return timedD1(
      1,
      () => this.inner.run(),
      (r) => [r],
    );
  }

  raw(options?: { columnNames?: false }): Promise<unknown[]> {
    return timedD1(1, () => this.inner.raw(options));
  }
}

const unwrap = (s: D1PreparedStatement): D1PreparedStatement => (s instanceof TimedStatement ? s.inner : s);

class TimedD1 implements D1Database {
  readonly #db: D1Database;

  constructor(db: D1Database) {
    this.#db = db;
  }

  prepare(sql: string): D1PreparedStatement {
    return new TimedStatement(this.#db.prepare(sql)) as unknown as D1PreparedStatement;
  }

  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    return timedD1(
      statements.length,
      () => this.#db.batch<T>(statements.map(unwrap)),
      (rs) => rs,
    );
  }

  exec(sql: string): Promise<D1ExecResult> {
    return timedD1(1, () => this.#db.exec(sql));
  }

  withSession(constraint?: D1SessionBookmark | D1SessionConstraint): D1DatabaseSession {
    return this.#db.withSession(constraint);
  }

  dump(): Promise<ArrayBuffer> {
    return this.#db.dump();
  }
}

const wrappers = new WeakMap<object, object>();

function wrappedOnce<T extends object>(binding: T, wrap: (binding: T) => T): T {
  const known = wrappers.get(binding) as T | undefined;
  if (known) return known;
  const wrapped = wrap(binding);
  wrappers.set(binding, wrapped);
  wrappers.set(wrapped, wrapped);
  return wrapped;
}

type Method = (...args: unknown[]) => unknown;

function withMethods<T extends object>(binding: T, methods: Record<string, Method>): T {
  return new Proxy(binding, {
    get(target, name) {
      if (typeof name === 'string' && Object.hasOwn(methods, name)) return methods[name];
      const value: unknown = Reflect.get(target, name, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

const timedMethods =
  (calls: Record<string, Call>) =>
  <T extends object>(binding: T): T => {
    const target = binding as Record<string, (...args: unknown[]) => Promise<unknown>>;
    return withMethods(
      binding,
      Object.fromEntries(Object.entries(calls).map(([name, call]) => [name, (...args) => called(call, () => target[name](...args))])),
    );
  };

const timedObjects =
  (call: Call) =>
  (ns: DurableObjectNamespace): DurableObjectNamespace =>
    withMethods(ns, {
      get: (...args) => {
        const stub = ns.get(...(args as Parameters<DurableObjectNamespace['get']>));
        return { fetch: (...sent: Parameters<DurableObjectStub['fetch']>) => called(call, () => stub.fetch(...sent)) };
      },
    });

const timedLimit = timedMethods({ limit: 'limit' });
const timedCache = timedMethods({ match: 'cache', put: 'cacheput', delete: 'cacheput' });

const WRAPS: { [K in keyof Env]?: (binding: NonNullable<Env[K]>) => NonNullable<Env[K]> } = {
  DB: (db) => new TimedD1(db),
  KV: timedMethods({ get: 'kv', getWithMetadata: 'kv', list: 'kv', put: 'kvput', delete: 'kvput' }),
  TRIPS: timedObjects('trip'),
  FEED_GATE: timedObjects('gatedo'),
  TIMELAPSE: timedObjects('other'),
  FILES: timedMethods({ get: 'r2', head: 'r2', list: 'r2', put: 'r2', delete: 'r2' }),
  ASSETS: timedMethods({ fetch: 'assets' }),
  EMAIL: timedMethods({ send: 'other' }),
  RL_AUTH: timedLimit,
  RL_PUBLIC: timedLimit,
  RL_ME: timedLimit,
  RL_MAP: timedLimit,
  RL_MAIL: timedLimit,
  RL_ANON: timedLimit,
  RL_ANON_IP: timedLimit,
  RL_PAIR: timedLimit,
};

const WRAPPED = Object.entries(WRAPS) as [keyof Env, (binding: object) => object][];

export function withTimedBindings(env: Env): Env {
  const out = { ...env } as Record<string, unknown>;
  for (const [name, wrap] of WRAPPED) {
    const binding = env[name];
    if (binding) out[name] = wrappedOnce(binding as object, wrap);
  }
  return out as unknown as Env;
}

export const edgeCache = (): Cache => wrappedOnce(caches.default, timedCache);
