import type { Boarding, Leave } from '../types.ts';
import type { Departing } from './leave.ts';
import { type Plan, tripEnd } from './trip.ts';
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
  moved: false;
}

export interface Comparisons {
  departure?: Leave;
  headline?: Leave | null;
  alternate?: Leave | null;
  primaryDetail?: string;
  earlier: Leave | null;
  later: Leave | null;
}

function choices(trip: string, earlier: Leave | null, later: Leave | null, departure?: Leave) {
  return {
    steps: { trip, earlier: targetOf(earlier), later: targetOf(later), moved: false as const },
    comparisons: { earlier, later, departure },
  };
}

export const latestArrival = (classAt: number) => classAt + STEP.lateMaxS * 1000;

function fitsLater(l: Leave, leaveMs: number, lastArriveMs: number | null) {
  return lastArriveMs === null ? atMs(l) <= leaveMs + STEP.laterMaxS * 1000 : arriveMs(l) <= lastArriveMs;
}

export function stepsPastLeave(plan: Plan, fresh: Comparisons | undefined, trip: string, nowMs: number, lastArriveMs: number | null) {
  const l = fresh?.departure;
  const none = { steps: null, comparisons: undefined };
  if (!fresh || !l?.svc || !l.board || !l.arrive || !plan.leave || !plan.board) return none;
  const end = tripEnd(plan);
  if (nowMs < Date.parse(plan.leave) || Date.parse(plan.board) <= nowMs || atMs(l) < nowMs) return none;
  if (
    !fitsLater(l, Date.parse(plan.leave), lastArriveMs) ||
    leaveMinute(l) <= Math.floor(Date.parse(plan.leave) / 60_000) ||
    boardMs(l) <= Date.parse(plan.board) ||
    (end && arriveMs(l) < Date.parse(end))
  )
    return none;
  const next = choices(trip, null, l);
  return {
    ...next,
    comparisons: { ...next.comparisons, headline: fresh.headline, alternate: fresh.alternate, primaryDetail: fresh.primaryDetail },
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

export interface StepInput {
  trip: string;
  own: Leave | null;
  all: Departing[];
  lastArriveMs: number | null;
  nowMs: number;
}

export function stepFrom(f: StepInput) {
  const own = f.own;
  if (!own || !targetOf(own)) return { steps: null };
  const departure = busOf(own) ? f.all.find((l) => l.bus === busOf(own)) : closestSame(f.all, targetOf(own)!);
  const self = departure?.bus ?? busOf(own);
  const other = (l: Departing) => l.bus !== self;
  const later =
    f.all
      .filter(
        (l) =>
          l.board &&
          l.arrive &&
          fitsLater(l, atMs(own), f.lastArriveMs) &&
          other(l) &&
          atMs(l) >= f.nowMs &&
          leaveMinute(l) > leaveMinute(own) &&
          arriveMs(l) >= arriveMs(own),
      )
      .sort((a, b) => arriveMs(a) - arriveMs(b) || atMs(b) - atMs(a))[0] ?? null;
  const earlier =
    f.all
      .filter(
        (l) => l.board && l.arrive && other(l) && leaveMinute(l) < leaveMinute(own) && atMs(l) >= f.nowMs && arriveMs(l) <= arriveMs(own),
      )
      .sort((a, b) => atMs(b) - atMs(a) || arriveMs(a) - arriveMs(b))[0] ?? null;
  return choices(f.trip, earlier, later, departure);
}
