import type { MeAnswer } from '../types.ts';
import type { StepTarget } from './step.ts';
import { DEFAULT_HEADWAY_S, WALK } from '../config.ts';
import { haversineM } from '../geo.ts';
import { busToCatch } from './format.ts';
import { indexGraph } from './resolve.ts';
import { footM } from './walk.ts';
import { type Phase, type Plan, afterMiss, boardingOf, busGraph, leaveOf, legacyDeparture, missOnly, tripEnd } from './trip.ts';
import {
  AT_STOP_M,
  LAST_KNOWN,
  WAIT_EARLY_MS,
  type Aboard,
  type Aim,
  type At,
  type Change,
  type Lookups,
  type TripIn,
  type TripPlan,
  type Verdict,
  lastSeenAt,
  phaseOf,
  tripPhase,
} from './phase.ts';
import { planOfLeave, sameBus } from './plan.ts';

export const MOVED_S = 120;

export interface TripNow {
  at: At;
  stored: Plan | undefined;
  legacyTarget?: StepTarget;
  to: string;
  classAtMs: number | null;
  home: TripIn['home'];
  speedMs: number;
  revised?: 'nearby' | 'elsewhere';
  boardingChoice(bus: Plan): { walkS: number | null; alternatives?: Plan['alternatives'] };
  search(from: At): Promise<MeAnswer>;
}

export type Judgement = {
  fresh(): Promise<MeAnswer>;
  remember?: Plan | null;
  retire?: Plan | null;
  deferred?: true;
  changesAt: Change | null;
  wakesAt: Change | null;
} & (
  | { is: 'home' | 'there' }
  | { is: 'aboard'; on: Aboard }
  | { is: 'planned'; phase: Phase; bus: Plan | null; kept: boolean; gone: boolean }
);

function canLeaveEarlier(answer: MeAnswer, stored: Plan, here: At, nowMs: number): boolean {
  const bus = busToCatch(answer);
  if (here.lat === null) {
    if (!bus?.board || bus.stopCode !== stored.stopCode || stored.walkS === undefined) return false;
    if (bus.walkS !== stored.walkS || Date.parse(bus.board) < nowMs + (stored.walkS + WALK.boardBufferS) * 1000) return false;
  }
  if (!stored.leave) return Boolean(bus?.board && stored.board && Date.parse(bus.board) < Date.parse(stored.board));
  return answer.leave ? Date.parse(answer.leave.at) < Date.parse(stored.leave) : Boolean(answer.boarding);
}

export async function judgeTrip(t: TripNow, nowMs: number, boards?: Lookups): Promise<Judgement> {
  let asked: Promise<MeAnswer> | undefined;
  const fresh = () => (asked ??= t.search(lastSeenAt(t.at, t.stored)));
  const { stored, legacyTarget } = t;
  if (stored && legacyDeparture(stored, legacyTarget, nowMs) === 'fallback') {
    if (canLeaveEarlier(await fresh(), stored, t.at, nowMs)) {
      const remaining = stored.missed ? missOnly(stored.missed) : undefined;
      const result = await evaluate({ ...t, stored: remaining }, nowMs, fresh, boards);
      return { ...result, retire: remaining ?? null };
    }
    if (t.at.lat === null) {
      const kept = asRemembered(stored);
      const { judgement } = await judged(t, async () => kept, fresh, nowMs, boards ?? LAST_KNOWN);
      return { ...judgement, deferred: true };
    }
  }
  return evaluate(t, nowMs, fresh, boards);
}

async function evaluate(t: TripNow, nowMs: number, fresh: () => Promise<MeAnswer>, boards?: Lookups): Promise<Judgement> {
  const here = placeOf(t);
  if (!boards && t.stored?.board) {
    const kept = asRemembered(t.stored);
    const { verdict, judgement } = await judged(t, async () => kept, fresh, nowMs, LAST_KNOWN);
    const answers =
      verdict.kind === 'plan' || verdict.kind === 'held' ? holds(t, here, nowMs) : verdict.kind === 'seen' || verdict.kind === 'home';
    if (answers) return judgement;
  }
  let searched: Promise<Settled> | undefined;
  const settled = () => (searched ??= settle(t, here, fresh, nowMs));
  return (await judged(t, settled, fresh, nowMs, boards ?? LAST_KNOWN)).judgement;
}

interface Place {
  located: boolean;
  atItsStop: boolean;
  walkToItsStopS: number | null;
}

function placeOf({ at: { lat, lon }, stored, speedMs }: TripNow): Place {
  const located = lat !== null && lon !== null;
  const itsStop = stored?.stopCode ? indexGraph(busGraph(stored)).byCode.get(stored.stopCode) : undefined;
  return {
    located,
    atItsStop: located && itsStop !== undefined && haversineM(lat, lon, itsStop.lat, itsStop.lon) <= AT_STOP_M,
    walkToItsStopS: located && itsStop ? footM(lat, lon, itsStop) / speedMs : null,
  };
}

interface Settled extends TripPlan {
  save: boolean;
  drop?: true;
  kept: boolean;
}

const NOT_SEARCHED: Aim = { stop: { code: '', name: '', confidence: 0 }, leave: null };

const aimedAt = (b: Plan, fresh: Aim): Aim =>
  b.leave
    ? { ...fresh, leave: leaveOf(b) }
    : { arrived: fresh.arrived, leave: null, boarding: boardingOf(b), stop: { ...fresh.stop, code: b.stopCode ?? '' } };

function asRemembered(stored: Plan): Settled {
  const aim = aimedAt(stored, NOT_SEARCHED);
  return { fresh: aim, answer: aim, bus: stored, missed: stored.missed, save: false, kept: true };
}

export function changedByMoreThan(before: number | null, after: number | null, toleranceS: number): boolean {
  return before === null || after === null ? before !== after : Math.abs(before - after) > toleranceS;
}

export function boardingChanged(
  stored: Plan,
  { walkS, alternatives }: ReturnType<TripNow['boardingChoice']>,
  revised?: TripNow['revised'],
): boolean {
  const walkToleranceS = revised === 'elsewhere' ? WALK.boardBufferS / 2 : WALK.boardBufferS;
  if (walkS === null || (stored.walkS !== undefined && Math.abs(walkS - stored.walkS) > walkToleranceS)) return true;
  const previous = stored.alternatives;
  if (!previous) return false;
  if (previous === 'bestAtStop' || alternatives === 'bestAtStop') return previous !== alternatives;
  if (!alternatives || changedByMoreThan(previous.walkCostS, alternatives.walkCostS, revised === 'nearby' ? 60 : WALK.boardBufferS))
    return true;
  const leadToleranceS = revised === 'nearby' ? WALK.boardBufferS * 2 : WALK.boardBufferS / 2;
  const count = Math.max(previous.busLeadsS.length, alternatives.busLeadsS.length);
  for (let i = 0; i < count; i++) {
    const before = previous.busLeadsS[i] ?? DEFAULT_HEADWAY_S;
    const after = alternatives.busLeadsS[i] ?? DEFAULT_HEADWAY_S;
    if (Math.sign(before) !== Math.sign(after) || Math.abs(before - after) > leadToleranceS) return true;
  }
  return false;
}

function holds({ stored, classAtMs, boardingChoice, revised }: TripNow, here: Place, nowMs: number): boolean {
  if (!stored?.board || !stored.leave) return false;
  if (!here.located || choosePlan({ stored, made: null, ...here, classAtMs, nowMs }).bus === stored) return true;
  if (!stored.located) return here.atItsStop;
  if (stored.walkS === undefined) return here.atItsStop || (here.walkToItsStopS ?? 0) <= MOVED_S;
  return !boardingChanged(stored, boardingChoice(stored), revised);
}

async function settle(t: TripNow, here: Place, search: () => Promise<MeAnswer>, nowMs: number): Promise<Settled> {
  const { stored } = t;
  const fresh = await search();
  const aimed = planOfLeave(busToCatch(fresh), here.located, t.to);
  const next = aimed?.leave && fresh.endWalk?.inLeave ? { ...aimed, walkOnS: fresh.endWalk.s } : aimed;
  const made = stored?.missed
    ? afterMiss(next && stored.located && sameBus(stored, next) ? { ...next, located: true } : next, stored.missed)
    : next;
  const { bus, save, drop } = choosePlan({ stored, made, ...here, classAtMs: t.classAtMs, nowMs });
  const walking = !bus && stored?.board && here.located && fresh.foot && fresh.leave && !fresh.leave.svc;
  const kept = bus !== null && bus !== made && (bus.leave !== undefined || here.atItsStop);
  return { fresh, answer: kept ? aimedAt(bus, fresh) : fresh, bus, made, missed: stored?.missed, save, drop: walking ? true : drop, kept };
}

async function judged(
  t: TripNow,
  settled: () => Promise<Settled>,
  fresh: () => Promise<MeAnswer>,
  nowMs: number,
  look: Lookups,
): Promise<{ verdict: Verdict; judgement: Judgement }> {
  const trip: TripIn = { at: t.at, home: t.home, classAtMs: t.classAtMs, planned: settled };
  const { verdict, changesAt, wakesAt } = await tripPhase(trip, nowMs, look);
  const when = { fresh, changesAt, wakesAt };
  if (verdict.kind === 'home' || verdict.kind === 'there') return { verdict, judgement: { ...when, is: verdict.kind } };
  if (verdict.kind === 'seen') {
    const seen = seenPlan(verdict);
    return { verdict, judgement: { ...when, is: 'aboard', on: verdict.on, ...(seen ? { remember: seen } : {}) } };
  }
  const { bus, made, save, drop, kept } = await settled();
  const forgotten = drop ? { remember: t.stored?.missed ? missOnly(t.stored.missed) : null } : {};
  const planned = (phase: Phase, about: Plan | null, more: { kept?: boolean; gone?: boolean; remember?: Plan | null } = {}): Judgement => ({
    ...when,
    is: 'planned',
    phase,
    bus: about,
    kept: false,
    gone: false,
    ...more,
  });
  switch (verdict.kind) {
    case 'held':
      return { verdict, judgement: planned('idle', bus, { kept }) };
    case 'missed':
      return { verdict, judgement: planned('missed', bus, forgotten) };
    case 'lost': {
      const next = afterMiss(made, verdict.bus) ?? missOnly(verdict.bus);
      return { verdict, judgement: planned(verdict.phase, next, { remember: next }) };
    }
    case 'gone':
      return { verdict, judgement: planned(verdict.phase, bus, { gone: true }) };
  }
  const phase = phaseOf(verdict);
  const saved: { remember?: Plan | null } = forgotten;
  if (bus?.located && bus === made && bus.walkS !== undefined) {
    const { alternatives } = t.boardingChoice(bus);
    if (save || (t.stored?.located && boardingChanged(t.stored, { walkS: bus.walkS, alternatives }, t.revised))) {
      saved.remember = alternatives === undefined ? bus : { ...bus, alternatives };
    }
  } else if (save && bus && (phase !== 'idle' || bus.located)) saved.remember = bus;
  return { verdict, judgement: planned(phase, bus, { kept, ...saved }) };
}

function seenPlan({ on, seenNow, bus }: Extract<Verdict, { kind: 'seen' }>): Plan | null {
  const live = on.phase === 'waiting' && on.live ? on.b.change!.board : null;
  const moved = live !== null && live !== bus.change!.live;
  if (!seenNow && !moved) return null;
  return { ...bus, seen: true, ...(moved ? { change: { ...bus.change!, live } } : {}) };
}

interface PlanInput extends Place {
  stored: Plan | undefined;
  made: Plan | null;
  classAtMs: number | null;
  nowMs: number;
}

function choosePlan({ stored, made, located, atItsStop, walkToItsStopS, classAtMs, nowMs }: PlanInput): {
  bus: Plan | null;
  save: boolean;
  drop?: true;
} {
  const at = (iso: string | null | undefined) => (iso ? Date.parse(iso) : Infinity);
  const ahead = stored?.board ? at(stored.board) > nowMs : false;

  if (stored?.missed && ahead && made?.board && at(made.board) > nowMs && sameBus(stored, made))
    return { bus: made, save: made.board !== stored.board };

  const guessed = located && !atItsStop && stored !== undefined && !stored.located && ahead;
  const frozen = !guessed && stored?.board && nowMs >= Math.min(at(stored.board), at(stored.leave)) ? stored : null;
  if (frozen) return { bus: frozen, save: false };
  if (!located && stored?.located && ahead) return { bus: !stored.leave || sameBus(stored, made) ? made : stored, save: false };

  const outOfReach =
    located && !atItsStop && walkToItsStopS !== null && nowMs + walkToItsStopS * 1000 > at(stored?.board) + WALK.dwellS * 1000;
  const told =
    located &&
    !outOfReach &&
    stored?.located &&
    ahead &&
    stored.leave &&
    tripEnd(stored) &&
    classAtMs !== null &&
    nowMs >= at(stored.leave) - WAIT_EARLY_MS &&
    at(tripEnd(stored) ?? undefined) <= classAtMs;
  if (told && !sameBus(stored, made)) return { bus: stored, save: false };

  const save =
    made !== null && (!sameBus(stored, made) || (stored?.estimated === true && !made.estimated)) && (located || !stored?.located);
  return (guessed || outOfReach) && !made ? { bus: null, save: false, drop: true } : { bus: made, save };
}
