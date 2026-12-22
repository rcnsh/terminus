import { AsyncLocalStorage } from 'node:async_hooks';
import type { Env } from './types.ts';

export type Phase = 'auth' | 'd1' | 'gate';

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

export interface Took {
  totalMs: number;
  authMs: number;
  d1Ms: number;
  gateMs: number;
  computeMs: number;
  statements: number;
}

export class RequestTiming {
  statements = 0;
  readonly #startedAt = performance.now();
  readonly #phases = { auth: new Stopwatch(), d1: new Stopwatch(), gate: new Stopwatch() };
  readonly #any = new Stopwatch();

  start(phase: Phase): void {
    const now = performance.now();
    this.#phases[phase].start(now);
    this.#any.start(now);
  }

  stop(phase: Phase): void {
    const now = performance.now();
    this.#phases[phase].stop(now);
    this.#any.stop(now);
  }

  took(): Took {
    const now = performance.now();
    const total = now - this.#startedAt;
    return {
      totalMs: Math.round(total),
      authMs: Math.round(this.#phases.auth.read(now)),
      d1Ms: Math.round(this.#phases.d1.read(now)),
      gateMs: Math.round(this.#phases.gate.read(now)),
      computeMs: Math.round(total - this.#any.read(now)),
      statements: this.statements,
    };
  }
}

const current = new AsyncLocalStorage<{ timing: RequestTiming; waitedFor: boolean }>();

export function withTiming<T>(timing: RequestTiming, fn: () => T): T {
  return current.run({ timing, waitedFor: true }, fn);
}

export function inBackground<T>(fn: () => T): T {
  const at = current.getStore();
  return at ? current.run({ timing: at.timing, waitedFor: false }, fn) : fn();
}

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

function timedD1<T>(statements: number, work: () => Promise<T>): Promise<T> {
  const at = current.getStore();
  if (at) at.timing.statements += statements;
  return timed('d1', work);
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

  first(column?: string): Promise<unknown> {
    return timedD1(1, () => (column === undefined ? this.inner.first() : this.inner.first(column)));
  }

  all(): Promise<D1Result> {
    return timedD1(1, () => this.inner.all());
  }

  run(): Promise<D1Result> {
    return timedD1(1, () => this.inner.run());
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
    return timedD1(statements.length, () => this.#db.batch<T>(statements.map(unwrap)));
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

const timedDbs = new WeakMap<D1Database, TimedD1>();

function timedDb(db: D1Database): TimedD1 {
  let wrapped = timedDbs.get(db);
  if (!wrapped) timedDbs.set(db, (wrapped = new TimedD1(db)));
  return wrapped;
}

export function withTimedDb(env: Env): Env {
  return env.DB ? { ...env, DB: timedDb(env.DB) } : env;
}
