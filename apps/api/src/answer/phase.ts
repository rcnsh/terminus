import type { MeAnswer } from '../types.ts';
import { type Phase, type Plan, type TripRecord, afterMiss, rideDone, seenOnBus, toLastStop, withWalkOn } from './trip.ts';
import { haversineM } from '../geo.ts';
import { WALK } from '../config.ts';
import { GRAPH } from './graph.ts';
import { indexGraph } from './resolve.ts';
import { headwayMs } from './departures.ts';
import { busToCatch, isoSeconds } from './format.ts';
import { HOME_BY_MIN, LATE_GRACE_MIN } from '../timetable/profile.ts';

export const DUE_MS = 5 * 60_000;
export const WAIT_EARLY_MS = 15 * 60_000;
export const AT_STOP_M = 80;
export const RIDE_GRACE_MS = 10 * 60_000;
export const ASSUME_MS = 3 * 60_000;
export const CHANGE_GRACE_MS = 30_000;

export function secondLeavesMs(c: Plan): number | null {
  if (!c.board) return null;
  const at = Date.parse(c.board);
  if (!c.estimated) return at;
  return at + headwayMs(GRAPH, c.svc, at);
}

export function movedTo(c: Plan, board: string): Plan {
  const { estimated: _guess, live: _live, ...rest } = c;
  const shift = c.board ? Date.parse(board) - Date.parse(c.board) : 0;
  return { ...rest, board, ...(c.arrive ? { arrive: isoSeconds(Date.parse(c.arrive) + shift) } : {}) };
}

export const lastKnown = (c: Plan): Plan => (c.live ? movedTo(c, c.live) : c);

export const takenAsGoneMs = (b: Plan & { board: string }): number => Date.parse(b.latest ?? b.board) + ASSUME_MS;

export interface Lookups {
  secondBus(b: Plan): Promise<{ change: Plan; live: boolean }>;
  nextArrival(b: Plan): Promise<string | null>;
}

export type At = { lat: number | null; lon: number | null };

const NOWHERE: At = { lat: null, lon: null };

interface Where {
  located: boolean;
  decided: boolean;
  atStop(code: string): boolean;
  onBus(b: Plan, ms: number): boolean;
  caughtAt(b: Plan, ms: number): string | null;
}

function whereOf({ lat, lon }: At): Where {
  const located = lat !== null && lon !== null;
  const notOn = new WeakSet<Plan>();
  const w: Where = {
    located,
    decided: false,
    atStop(code) {
      const s = located ? indexGraph(GRAPH).byCode.get(code) : undefined;
      const yes = s !== undefined && haversineM(lat!, lon!, s.lat, s.lon) <= AT_STOP_M;
      if (yes) w.decided = true;
      return yes;
    },
    onBus(b, ms) {
      if (!located || notOn.has(b)) return false;
      const yes = seenOnBus(b, lat!, lon!, ms);
      if (yes) w.decided = true;
      else notOn.add(b);
      return yes;
    },
    caughtAt(b, ms) {
      if (!w.onBus(b, ms)) return null;
      const rodeMs = (rideDone(b, lat!, lon!, ms) ?? 0) * (b.rideS ?? 0) * 1000;
      return isoSeconds(Math.max(Date.parse(b.board!), ms - Math.max(rodeMs, ASSUME_MS)));
    },
  };
  return w;
}

export interface TripPlan {
  fresh: MeAnswer;
  answer: MeAnswer;
  bus: Plan | null;
  made?: Plan | null;
  missed?: Plan;
}

export interface TripIn {
  at: At;
  home?: { lastEndMs: number; homeBy?: number; restsMs?: number | null } | null;
  classAtMs?: number | null;
  planned(): Promise<TripPlan>;
}

export type Aboard = { phase: 'riding'; b: Plan } | { phase: 'waiting'; b: Plan; live: boolean };

export type Verdict =
  | { kind: 'past' }
  | { kind: 'home' }
  | { kind: 'there' }
  | { kind: 'held' }
  | { kind: 'missed' }
  | { kind: 'lost'; phase: 'waiting' | 'missed'; bus: Plan }
  | { kind: 'seen'; on: Aboard; seenNow: boolean; bus: Plan }
  | { kind: 'gone'; phase: Phase }
  | { kind: 'plan'; phase: Phase };

export function phaseOf(v: Verdict): Phase {
  switch (v.kind) {
    case 'past':
    case 'home':
    case 'held':
      return 'idle';
    case 'there':
      return 'arrived';
    case 'missed':
      return 'missed';
    case 'seen':
      return v.on.phase;
    case 'lost':
    case 'gone':
    case 'plan':
      return v.phase;
  }
}

export function shown(v: Verdict): string {
  if (v.kind === 'past' || v.kind === 'home') return v.kind;
  const bus = v.kind === 'seen' ? (v.on.b.change ? 'first' : 'last') : '';
  return `${phaseOf(v)}:${v.kind === 'gone' ? 'gone' : ''}:${bus}`;
}

export interface Clock {
  readonly ms: number;
  reached(atMs: number, leave?: boolean): boolean;
}

function noting(ms: number, noted: Map<number, boolean>): Clock {
  return {
    ms,
    reached(atMs, leave = false) {
      if (Number.isFinite(atMs) && atMs > ms) noted.set(atMs, noted.get(atMs) === true || leave);
      return ms >= atMs;
    },
  };
}

export const LEAVE_GAP_MS = 30_000;

export interface Change {
  at: number;
  leave: boolean;
  firm?: number;
}

const MAX_MOMENTS = 64;

class NotPlanned extends Error {}

const onlyNotPlanned =
  <T>(otherwise: T) =>
  (e: unknown): T => {
    if (e instanceof NotPlanned) return otherwise;
    throw e;
  };

async function changesOf<V>(
  decide: (c: Clock) => Promise<V>,
  nowMs: number,
  same: (a: V, b: V) => boolean,
): Promise<{ now: V; next: Change | null }> {
  const noted = new Map<number, boolean>();
  const now = await decide(noting(nowMs, noted));
  let next: Change | null = null;
  let was = now;
  for (let i = 0; noted.size; i++) {
    const at = Math.min(...noted.keys());
    const leave = noted.get(at)!;
    noted.delete(at);
    if (next && at >= nowMs + LEAVE_GAP_MS) break;
    if (i >= MAX_MOMENTS) return { now, next: next ?? { at, leave } };
    const more = new Map<number, boolean>();
    const then = await decide(noting(at, more)).catch(onlyNotPlanned(null));
    if (then === null || !same(was, then)) {
      if (next && !leave) return { now, next: { ...next, firm: at } };
      next ??= { at, leave };
      if (then === null || !leave) break;
      was = then;
    }
    for (const [m, l] of more) noted.set(m, noted.get(m) === true || l);
  }
  return { now, next };
}

function remembered(look: Lookups): { now: Lookups; later: Lookups } {
  const asked = new Map<string, Promise<unknown>>();
  const keyOf = (name: string, { seen: _seen, ...b }: Plan) => `${name}:${JSON.stringify(b)}`;
  const keep = <T>(name: string, b: Plan, ask: () => Promise<T>): Promise<T> => {
    const k = keyOf(name, b);
    if (!asked.has(k)) asked.set(k, ask());
    return asked.get(k) as Promise<T>;
  };
  const kept = <T>(name: string, b: Plan, otherwise: T): Promise<T> =>
    (asked.get(keyOf(name, b)) as Promise<T> | undefined) ?? Promise.resolve(otherwise);
  return {
    now: {
      secondBus: (b) => keep('second', b, () => look.secondBus(b)),
      nextArrival: (b) => keep('next', b, () => look.nextArrival(b)),
    },
    later: {
      secondBus: (b) => kept('second', b, { change: lastKnown(b.change!), live: false }),
      nextArrival: (b) => kept('next', b, null),
    },
  };
}

export function lastSeenAt(at: At, plan: Plan | undefined): At {
  const missed = at.lat === null || at.lon === null ? plan?.missed : undefined;
  const code = missed && (leftAtStop(plan!, missed) ?? missed.stopCode);
  const stop = code ? indexGraph(GRAPH).byCode.get(code) : undefined;
  return stop ? { lat: stop.lat, lon: stop.lon } : at;
}

export async function tripPhase(
  t: TripIn,
  nowMs: number,
  look: Lookups,
): Promise<{ verdict: Verdict; changesAt: Change | null; wakesAt: Change | null }> {
  const feed = remembered(look);
  let planned: Promise<TripPlan> | undefined;
  const asNow: TripIn = { ...t, planned: () => (planned ??= t.planned()) };
  let was: Verdict | undefined;
  const asLater: TripIn = {
    ...t,
    planned: async () => {
      if (!planned) throw new NotPlanned();
      const p = await planned;
      if (was?.kind === 'lost') return { fresh: p.fresh, answer: p.fresh, bus: afterMiss(p.made, was.bus), missed: was.bus };
      return was?.kind === 'seen' && was.seenNow ? { ...p, bus: { ...was.bus, seen: true }, missed: undefined } : p;
    },
  };
  let first = true;
  const here = whereOf(t.at);
  const { now, next } = await changesOf(
    async (c) => {
      if (!first) return phaseAt(asLater, here, c, feed.later);
      first = false;
      was = await phaseAt(asNow, here, c, feed.now);
      return was;
    },
    nowMs,
    (a, b) => shown(a) === shown(b),
  );
  if (!here.decided) return { verdict: now, changesAt: next, wakesAt: next };
  const nowhere = whereOf(NOWHERE);
  const wakesAt = await changesOf(
    (c) => phaseAt(asLater, nowhere, c, feed.later),
    nowMs,
    (a, b) => shown(a) === shown(b),
  )
    .then((r) => r.next)
    .catch(onlyNotPlanned(next));
  return { verdict: now, changesAt: next, wakesAt };
}

export async function answerPhase(
  a: MeAnswer,
  rec: TripRecord | undefined,
  at: At,
  nowMs: number,
): Promise<{ phase: Phase; changesAt: Change | null; wakesAt: Change | null }> {
  const from = (w: Where) =>
    changesOf(
      async (c) => (rec?.kind === 'arrived' ? 'arrived' : phaseFor(a, c, w)),
      nowMs,
      (x, y) => x === y,
    );
  const here = whereOf(at);
  const { now, next } = await from(here);
  const wakesAt = here.decided ? (await from(whereOf(NOWHERE))).next : next;
  return { phase: now, changesAt: next, wakesAt };
}

async function phaseAt(t: TripIn, w: Where, c: Clock, look: Lookups): Promise<Verdict> {
  if (t.classAtMs != null && c.reached(t.classAtMs + LATE_GRACE_MIN * 60_000)) return { kind: 'past' };
  if (t.home?.restsMs != null && c.reached(t.home.restsMs)) return { kind: 'past' };
  if (t.home && w.located) w.decided = true;
  else if (t.home && c.reached(t.home.homeBy ?? t.home.lastEndMs + HOME_BY_MIN * 60_000)) return { kind: 'home' };

  const { fresh, answer, bus, missed } = await t.planned();
  if (fresh.arrived && t.classAtMs != null && !c.reached(t.classAtMs)) return { kind: 'there' };
  if (t.home && !c.reached(t.home.lastEndMs)) return { kind: 'held' };

  if (missed && !answer.arrived && !(bus?.board && c.reached(Date.parse(bus.board)))) {
    const at = w.caughtAt(missed, c.ms);
    const caught = at && movedTo(missed, at);
    const on = caught && (await onBus(toLastStop(caught), w, c, look, caught.walkOnS));
    if (on && 'phase' in on) return { kind: 'seen', on, seenNow: true, bus: caught };
  }
  if (bus?.board && !answer.arrived && c.reached(Date.parse(bus.board) + ASSUME_MS)) {
    const gone = c.reached(takenAsGoneMs({ ...bus, board: bus.board }));
    if (gone && !bus.seen && phaseFor(answer, c, w) === 'waiting') return { kind: 'missed' };
    const onSecond = (b: Plan) => Boolean(b.change?.board && c.reached(Date.parse(b.change.board)) && w.onBus(b.change, c.ms));
    const seenNow = !bus.seen && w.located && (w.onBus(bus, c.ms) || onSecond(bus));
    if (bus.seen || seenNow) {
      const on = await onBus(toLastStop(bus), w, c, look, bus.walkOnS);
      if (on && 'missed' in on)
        return { kind: 'lost', phase: phaseFor(fresh, c, w) === 'waiting' ? 'waiting' : 'missed', bus: withWalkOn(on.missed, bus.walkOnS) };
      if (on) return { kind: 'seen', on, seenNow, bus };
    }
    if (gone) {
      const phase = phaseFor(fresh, c, w);
      return { kind: 'gone', phase: phase === 'idle' || phase === 'due' ? 'heading' : phase };
    }
  }
  const phase = phaseFor(answer, c, w, missed && !w.located ? leftAtStop(bus, missed) : undefined);
  return { kind: 'plan', phase: phase === 'idle' && missed ? 'missed' : phase };
}

const leftAtStop = (bus: Plan | null, missed: Plan): string | undefined =>
  bus?.stopCode === missed.stopCode || (bus?.located && (bus.walkS ?? Infinity) <= AT_STOP_M / WALK.speedMs) ? bus?.stopCode : undefined;

function phaseFor(a: MeAnswer, c: Clock, w: Where, lastAt?: string): Phase {
  if (a.arrived) return 'arrived';
  const leaveAt = a.leave?.at ? Date.parse(a.leave.at) : null;
  const bus = busToCatch(a);
  const code = bus?.stopCode ?? a.stop.code;
  if (code && bus?.svc && (code === lastAt || w.atStop(code)) && (leaveAt === null || c.reached(leaveAt - WAIT_EARLY_MS, true)))
    return 'waiting';
  if (leaveAt === null) return 'idle';
  if (c.reached(leaveAt, true)) return 'heading';
  if (c.reached(leaveAt - DUE_MS, true)) return 'due';
  return 'idle';
}

async function onBus(b: Plan, w: Where, c: Clock, look: Lookups, walkOnS = 0): Promise<Aboard | { missed: Plan } | null> {
  const second = b.change;
  if (second) {
    if (!b.arrive || !c.reached(Date.parse(b.arrive))) return { phase: 'riding', b };
    const fed = await look.secondBus(b);
    const gone = secondLeavesMs(fed.change);
    if (gone === null || !c.reached(gone + CHANGE_GRACE_MS)) return { phase: 'waiting', b: { ...b, change: fed.change }, live: fed.live };
    if (second.stopCode && w.atStop(second.stopCode) && c.reached(gone + ASSUME_MS)) return { missed: fed.change };
    return onBus(fed.change, w, c, look, walkOnS);
  }
  if (b.arrive === null || !c.reached(Date.parse(b.arrive))) return { phase: 'riding', b };
  const roomMs = Date.parse(b.arrive) + walkOnS * 1000;
  if (!c.reached(roomMs)) return { phase: 'riding', b: { ...b, arrive: null } };
  if (c.reached(roomMs + RIDE_GRACE_MS)) return null;
  return { phase: 'riding', b: { ...b, arrive: await look.nextArrival(b) } };
}

const NO_BOARDS: Lookups = {
  secondBus: async (b) => ({ change: lastKnown(b.change!), live: false }),
  nextArrival: async () => null,
};

export async function rideNow(b: Plan, at: At, nowMs: number): Promise<Aboard | null> {
  const on = await onBus(toLastStop(b), whereOf(at), noting(nowMs, new Map()), NO_BOARDS, b.walkOnS);
  return on && 'phase' in on ? on : null;
}
