import type { Boarding, Leave } from '../types.ts';
import type { Departing } from './leave.ts';
import { type Plan, leaveOf, tripEnd } from './trip.ts';
import { SAME_BUS_MS } from './plan.ts';
import { STEP } from '../config.ts';

export interface StepTarget {
  svc: string;
  stop: string;
  board: string;
}

export interface Steps {
  trip: string;
  earlier: StepTarget | null;
  later: StepTarget | null;
  moved: boolean;
}

export interface Comparisons {
  range?: StepRange;
  remaining?: Leave[];
  departure?: Leave;
  recommended?: Leave;
  headline?: Leave | null;
  alternate?: Leave | null;
  primaryDetail?: string;
  earlier: Leave | null;
  later: Leave | null;
}

function choices(trip: string, earlier: Leave | null, later: Leave | null, departure?: Leave, recommended?: Leave) {
  return {
    steps: { trip, earlier: targetOf(earlier), later: targetOf(later), moved: !!recommended },
    comparisons: { earlier, later, departure, recommended },
  };
}

export const latestArrival = (classAt: number) => classAt + STEP.lateMaxS * 1000;

function fitsLater(l: Leave, leaveMs: number, lastArriveMs: number | null) {
  return lastArriveMs === null ? atMs(l) <= leaveMs + STEP.laterMaxS * 1000 : arriveMs(l) <= lastArriveMs;
}

export function stepsPastLeave(plan: Plan, fresh: Comparisons | undefined, trip: string, nowMs: number, lastArriveMs: number | null) {
  const none = { steps: null, comparisons: undefined };
  if (!fresh || !plan.leave || !plan.board) return none;
  const start = Date.parse(plan.leave);
  const board = Date.parse(plan.board);
  if (nowMs < start || board <= nowMs) return none;
  const end = tripEnd(plan);
  const candidates = fresh.range ? comparisonDepartures(fresh, true) : [fresh.departure];
  const remaining = candidates.filter(
    (l): l is Leave =>
      !!l?.svc &&
      !!l.board &&
      !!l.arrive &&
      atMs(l) >= nowMs &&
      fitsLater(l, start, lastArriveMs) &&
      leaveMinute(l) > Math.floor(start / 60_000) &&
      boardMs(l) > board &&
      (!end || arriveMs(l) >= Date.parse(end)),
  );
  if (!remaining.length) return none;
  const best = fresh.range?.anchor;
  const target = fresh.range?.target;
  const picked = target && sameAs(leaveOf(plan)!, target);
  const next = choices(trip, null, remaining[0], undefined, picked && best && remaining.includes(best) ? best : undefined);
  return {
    ...next,
    comparisons: {
      ...next.comparisons,
      remaining,
      headline: fresh.headline,
      alternate: fresh.alternate,
      primaryDetail: fresh.primaryDetail,
    },
  };
}

export function targetOf(l: Boarding | null | undefined): StepTarget | null {
  return l?.svc && l.stopCode && l.board ? { svc: l.route ?? l.svc, stop: l.stopCode, board: l.board } : null;
}

export function parseTarget(v: unknown): StepTarget | null {
  if (!v || typeof v !== 'object') return null;
  const { svc, stop, board } = v as Record<string, unknown>;
  const ok = (s: unknown): s is string => typeof s === 'string' && s.length > 0 && s.length <= 40;
  if (!ok(svc) || !ok(stop) || !ok(board) || Number.isNaN(Date.parse(board))) return null;
  return { svc, stop, board: new Date(Date.parse(board)).toISOString().replace(/\.\d{3}Z$/, 'Z') };
}

const boardMs = (l: Boarding) => Date.parse(l.board!);
const atMs = (l: Leave) => Date.parse(l.at);
const leaveMinute = (l: Leave) => Math.floor(atMs(l) / 60_000);
const arriveMs = (l: Boarding) => Date.parse(l.arrive!) + (l.endWalkS ?? 0) * 1000;
const busOf = (l: Leave): string | undefined => (l as Partial<Departing>).bus;
const isService = (l: Leave, t: StepTarget) => (l.route ?? l.svc) === t.svc && l.stopCode === t.stop;

export const sameAs = (l: Leave, t: StepTarget) => isService(l, t) && Math.abs(boardMs(l) - Date.parse(t.board)) <= SAME_BUS_MS;

function closestSame<L extends Leave>(all: L[], t: StepTarget): L | undefined {
  const at = Date.parse(t.board);
  return all.filter((l) => sameAs(l, t)).sort((a, b) => Math.abs(boardMs(a) - at) - Math.abs(boardMs(b) - at))[0];
}

export function findTarget<L extends Leave>(all: L[], t: StepTarget): L | null {
  const at = Date.parse(t.board);
  const mine = all.filter((l) => l.board && isService(l, t)).sort((a, b) => boardMs(a) - boardMs(b));
  const same = closestSame(mine, t);
  if (same) return same;
  if (!mine.length || at < boardMs(mine[0]) - SAME_BUS_MS) return null;
  return mine.find((l) => boardMs(l) >= at) ?? null;
}

export interface StepInput {
  trip: string;
  own: Leave | null;
  target?: StepTarget | null;
  all: Departing[];
  lastArriveMs: number | null;
  nowMs: number;
}

type StepRange = Pick<StepInput, 'all' | 'lastArriveMs' | 'nowMs' | 'target'> & { start: number; anchor: Leave };

export function stepFrom(f: StepInput): { steps: null } | { steps: Steps; comparisons: Comparisons; selected: Departing | null } {
  const best = f.own;
  if (!best || !targetOf(best)) return { steps: null };
  const recommended = busOf(best) ? f.all.find((l) => l.bus === busOf(best)) : closestSame(f.all, targetOf(best)!);
  const target = f.target && Date.parse(f.target.board) > f.nowMs ? findTarget(f.all, f.target) : null;
  const selected = target && atMs(target) >= f.nowMs && fitsLater(target, atMs(best), f.lastArriveMs) ? target : null;
  const own = selected ?? best;
  const departure = selected ?? recommended;
  const range = {
    all: f.all,
    target: f.target,
    lastArriveMs: f.lastArriveMs,
    nowMs: f.nowMs,
    start: atMs(best),
    anchor: recommended ?? best,
  };
  const { earlier, later } = neighbours(range, own, departure);
  const result = choices(f.trip, earlier, later, departure, selected ? (recommended ?? best) : undefined);
  return { steps: result.steps, comparisons: { ...result.comparisons, range }, selected };
}

function ordered(f: StepRange) {
  const available = f.all.filter((l) => l.board && l.arrive && atMs(l) >= f.nowMs);
  const later = available
    .filter((l) => fitsLater(l, f.start, f.lastArriveMs))
    .sort((a, b) => arriveMs(a) - arriveMs(b) || atMs(b) - atMs(a));
  const earlier = available.sort((a, b) => atMs(b) - atMs(a) || arriveMs(a) - arriveMs(b));
  return { earlier, later };
}

const earlierThan = (l: Leave, own: Leave) => leaveMinute(l) < leaveMinute(own) && arriveMs(l) <= arriveMs(own);
const laterThan = (l: Leave, own: Leave) => leaveMinute(l) > leaveMinute(own) && arriveMs(l) >= arriveMs(own);

function neighbours(f: StepRange, own: Leave, departure = own) {
  const self = busOf(departure);
  const { earlier, later } = ordered(f);
  return {
    earlier: earlier.find((l) => l.bus !== self && earlierThan(l, own)) ?? null,
    later: later.find((l) => l.bus !== self && laterThan(l, own)) ?? null,
  };
}

export function comparisonDepartures(c: Comparisons, includeCurrent = false): Leave[] {
  if (c.remaining) return c.remaining;
  if (!c.range) return [];
  const { earlier, later } = ordered(c.range);
  const { anchor } = c.range;
  const options: Leave[] = [];
  let cursor = anchor;
  for (const l of earlier) {
    if (l.bus === busOf(anchor) || !earlierThan(l, cursor)) continue;
    options.push(l);
    cursor = l;
  }
  options.reverse();
  if (includeCurrent || c.recommended) options.push(anchor);
  cursor = anchor;
  for (const l of later) {
    if (l.bus === busOf(anchor) || !laterThan(l, cursor)) continue;
    options.push(l);
    cursor = l;
  }
  return includeCurrent ? options : options.filter((l) => l !== c.departure);
}
