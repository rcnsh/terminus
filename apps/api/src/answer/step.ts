import type { Boarding, Leave } from '../types.ts';
import type { Departing } from './leave.ts';
import { type Plan, boardingOf, tripEnd } from './trip.ts';
import { SAME_BUS_MS } from './plan.ts';
import { STEP } from '../config.ts';
import { isoSeconds } from './format.ts';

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

export interface Choices {
  rows: Departing[];
  shown: string | null;
  recommended: string | null;
  headline?: string | null;
  chosen?: StepTarget | null;
  pastLeave?: boolean;
}

export const latestArrival = (classAt: number) => classAt + STEP.lateMaxS * 1000;

function fitsLater(l: Leave, leaveMs: number, lastArriveMs: number | null) {
  return lastArriveMs === null ? atMs(l) <= leaveMs + STEP.laterMaxS * 1000 : arriveMs(l) <= lastArriveMs;
}

type Timed = Pick<Leave, 'at' | 'board'> & { latest?: string };

export function keptUntil(l: Timed, { pastLeave = false, chosen = l.board }: { pastLeave?: boolean; chosen?: string | null } = {}): string {
  if (!l.board || !chosen) return l.at;
  if (pastLeave) return l.board;
  if (!l.latest) return l.at;
  const walkMs = Date.parse(l.board) - Date.parse(l.at);
  const chosenMs = Date.parse(chosen);
  return isoSeconds(Math.min(Date.parse(l.latest) - walkMs, chosenMs + SAME_BUS_MS - walkMs, chosenMs));
}

export function stepsPastLeave(
  plan: Plan,
  fresh: Choices | undefined,
  step: { trip: string; target: StepTarget | null },
  nowMs: number,
  lastArriveMs: number | null,
): { steps: Steps | null; choices: Choices | undefined } {
  const none = { steps: null, choices: undefined };
  if (!plan.board) return none;
  const start = plan.leave ? Date.parse(plan.leave) : nowMs;
  const board = Date.parse(plan.board);
  const endsMs = Date.parse(keptUntil({ at: plan.leave ?? plan.board, board: plan.board }, { pastLeave: true }));
  const moved = step.target !== null && sameAs(boardingOf(plan), step.target);
  if (endsMs <= nowMs || (!moved && (!plan.leave || nowMs < start))) return none;
  const end = tripEnd(plan);
  const rows = (fresh?.rows ?? []).filter(
    (l) =>
      atMs(l) >= nowMs &&
      fitsLater(l, start, lastArriveMs) &&
      leaveMinute(l) > Math.floor(start / 60_000) &&
      boardMs(l) > board &&
      (!end || arriveMs(l) >= Date.parse(end)),
  );
  if (!rows.length && !moved) return none;
  return {
    steps: { trip: step.trip, earlier: null, later: targetOf(rows[0]), moved },
    choices: {
      ...fresh,
      rows,
      shown: null,
      recommended: moved ? (fresh?.recommended ?? null) : null,
      chosen: moved ? step.target : null,
      pastLeave: true,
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
const isService = (l: Boarding, t: StepTarget) => (l.route ?? l.svc) === t.svc && l.stopCode === t.stop;

export const sameAs = (l: Boarding, t: StepTarget) => isService(l, t) && Math.abs(boardMs(l) - Date.parse(t.board)) <= SAME_BUS_MS;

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
  pastLeave?: boolean;
  all: Departing[];
  lastArriveMs: number | null;
  nowMs: number;
}

type Stepped = { steps: null } | { steps: Steps; choices: Choices; selected: Departing | null };

export function stepFrom(f: StepInput): Stepped {
  const recommended = recommendedOf(f);
  const target = f.target && Date.parse(f.target.board) > f.nowMs ? findTarget(f.all, f.target) : null;
  const best = recommended ? f.own : target;
  const isHeld = target !== null && (sameAs(target, f.target!) || (best !== null && fitsLater(target, atMs(best), f.lastArriveMs)));
  const chosen = target && sameAs(target, f.target!) ? f.target!.board : target?.board;
  const selected = best && isHeld && Date.parse(keptUntil(target, { chosen })) >= f.nowMs ? target : null;
  const shown = selected ?? recommended;
  if (!best || !shown) return { steps: null };
  const from = recommended ?? shown;

  const available = f.all.filter((l) => l.board && l.arrive && atMs(l) >= f.nowMs);
  const later = available
    .filter((l) => fitsLater(l, atMs(best), f.lastArriveMs))
    .sort((a, b) => arriveMs(a) - arriveMs(b) || atMs(b) - atMs(a));
  const earlier = available.sort((a, b) => atMs(b) - atMs(a) || arriveMs(a) - arriveMs(b));

  const own = { ...(selected ?? best), bus: shown.bus };
  return {
    steps: {
      trip: f.trip,
      earlier: targetOf(earlier.find((l) => earlierThan(l, own))),
      later: targetOf(later.find((l) => laterThan(l, own))),
      moved: selected !== null,
    },
    choices: {
      rows: withRow([...run(earlier, from, earlierThan).reverse(), from, ...run(later, from, laterThan)], shown),
      shown: shown.bus,
      recommended: recommended?.bus ?? null,
      chosen: selected ? f.target! : null,
      pastLeave: f.pastLeave ?? false,
    },
    selected,
  };
}

function recommendedOf(f: StepInput): Departing | null {
  const target = targetOf(f.own);
  if (!f.own || !target) return null;
  const id = busOf(f.own);
  return (id ? f.all.find((l) => l.bus === id) : closestSame(f.all, target)) ?? { ...f.own, bus: id ?? 'recommended' };
}

const earlierThan = (l: Departing, own: Departing) =>
  l.bus !== own.bus && leaveMinute(l) < leaveMinute(own) && arriveMs(l) <= arriveMs(own);
const laterThan = (l: Departing, own: Departing) => l.bus !== own.bus && leaveMinute(l) > leaveMinute(own) && arriveMs(l) >= arriveMs(own);

function run(sorted: Departing[], from: Departing, follows: typeof earlierThan): Departing[] {
  const rows: Departing[] = [];
  let last = from;
  for (const l of sorted) {
    if (!follows(l, last)) continue;
    rows.push(l);
    last = l;
  }
  return rows;
}

const withRow = (rows: Departing[], l: Departing) => (rows.includes(l) ? rows : [...rows, l].sort((a, b) => atMs(a) - atMs(b)));
