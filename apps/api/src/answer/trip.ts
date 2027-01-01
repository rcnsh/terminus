import type { Boarding, Env, Graph, Leave } from '../types.ts';
import type { StepTarget } from './step.ts';
import type { Pace } from './walk.ts';
import { haversineM } from '../geo.ts';
import { MAX_FIX_ACC_M, WALK, sgt } from '../config.ts';
import { sgtDate } from '../timetable/calendar.ts';
import { GRAPH, GRAPH_PUBLIC } from './graph.ts';
import { indexGraph, rideSpan, rideStops } from './resolve.ts';
import { routeColor, shapeFor } from '../map/campus.ts';
import { alongNear } from '../map/buses.ts';
import { isoSeconds, shortStop } from './format.ts';
import { inBackground, timed } from '../timing.ts';
import { within } from '../within.ts';
import { type Rowed, type RowedAsk, SEED_REV, distrustDayRow, readsDayRows, writeDayRow } from './triprow.ts';

export type Phase = 'idle' | 'due' | 'heading' | 'waiting' | 'riding' | 'missed' | 'arrived';

export const SIGNALS = ['skipped', 'reset', 'away', 'back'] as const;

export interface Plan {
  svc: string;
  stop: string;
  board: string | null;
  leave?: string;
  latest?: string;
  located?: boolean;
  originMin?: number;
  walkAllS?: number;
  walkByPaceS?: Record<Pace, number>;
  walkTo?: string;
  homeBoard?: { minimumS: Record<Pace, number>; extraS: Record<Pace, number> };
  homeWalkMin?: number;
  alternatives?: 'bestAtStop' | { busLeadsS: number[]; walkCostS: number | null };
  arrive: string | null;
  estimated?: boolean;
  off?: string;
  walkS?: number;
  rideS?: number;
  stopCode?: string;
  alightCode?: string;
  paid?: true;
  route?: string;
  seen?: true;
  change?: Plan;
  crossS?: number;
  live?: string;
  missed?: Plan;
  walkOnS?: number;
}

interface WalkSettings {
  walkPace: Pace;
  homeWalkMin: number;
}

export function retimeBoarding(plan: Plan, { walkPace, homeWalkMin }: WalkSettings, nowMs: number): Plan {
  if (
    plan.walkS === undefined ||
    plan.seen ||
    plan.missed ||
    (plan.board && Date.parse(plan.board) <= nowMs) ||
    (plan.leave && Date.parse(plan.leave) <= nowMs)
  )
    return plan;
  const walkS = plan.homeBoard
    ? Math.max(plan.homeBoard.minimumS[walkPace], homeWalkMin * 60 + plan.homeBoard.extraS[walkPace])
    : plan.walkByPaceS?.[walkPace];
  if (walkS === undefined || walkS === plan.walkS) return plan;
  if (plan.board && plan.leave) {
    const leave = Date.parse(plan.board) - (walkS + WALK.boardBufferS) * 1000;
    if (leave >= nowMs) return { ...plan, walkS, leave: isoSeconds(leave) };
  }
  return { ...originOnly(plan), walkS };
}

export function originOnly(b: Plan): Plan {
  return {
    located: true,
    stopCode: b.stopCode,
    stop: b.stop,
    walkS: b.walkS,
    ...(b.walkS !== undefined && b.walkByPaceS ? { walkByPaceS: b.walkByPaceS } : {}),
    ...(b.homeBoard ? { homeBoard: b.homeBoard } : {}),
    originMin: b.originMin,
    svc: '',
    board: null,
    arrive: tripEnd(b),
    alightCode: (b.change ?? b).alightCode,
  };
}

export const afterMiss = (made: Plan | null | undefined, missed: Plan): Plan | null => (made ? { ...made, missed } : null);

export const missOnly = (missed: Plan): Plan => ({
  svc: missed.svc,
  stop: missed.stop,
  ...(missed.stopCode ? { stopCode: missed.stopCode } : {}),
  board: null,
  arrive: missed.arrive,
  missed,
});

export function isHomeKey(key: string): boolean {
  return key.startsWith('home:') || key.startsWith('gap-home:');
}

export const leaveOf = (b: Plan): Leave | null => (b.leave ? { at: b.leave, ...boardingOf(b) } : null);

export function boardingOf(b: Plan): Boarding {
  const c = b.change;
  if (c) {
    const end = boardingOf(c);
    const { off: _off, offCode: _offCode, toStop: _toStop, ...first } = boardingOf({ ...b, change: undefined });
    return {
      ...first,
      arrive: c.arrive,
      ...(end.off ? { off: end.off } : {}),
      ...(end.offCode ? { offCode: end.offCode } : {}),
      ...(end.toStop ? { toStop: end.toStop } : {}),
      change: {
        svc: c.svc,
        from: offStop(b) ?? b.stop,
        fromCode: b.alightCode ?? '',
        stop: c.stop,
        stopCode: c.stopCode ?? '',
        ...(c.crossS ? { crossS: c.crossS } : {}),
        reach: b.arrive,
        board: c.board,
        rideS: c.rideS ?? 0,
        estimated: c.estimated === true,
      },
    };
  }
  return {
    estimated: b.estimated === true,
    svc: b.svc,
    stop: b.stop,
    board: b.board,
    arrive: b.arrive,
    ...(b.off ? { off: b.off } : {}),
    ...(b.stopCode ? { stopCode: b.stopCode } : {}),
    ...(b.alightCode ? { offCode: b.alightCode } : {}),
    ...(b.walkS != null ? { walkS: b.walkS } : {}),
    ...(b.rideS != null ? { rideS: b.rideS } : {}),
    ...(offStop(b) ? { toStop: offStop(b)! } : {}),
    ...(b.paid ? { paid: true as const } : {}),
    ...(b.route ? { route: b.route } : {}),
  };
}

export const busGraph = (b: Pick<Plan, 'paid'>): Graph => (b.paid ? GRAPH_PUBLIC : GRAPH);

export function offStop(b: Plan): string | null {
  if (b.off) return b.off;
  const s = b.alightCode ? indexGraph(busGraph(b)).byCode.get(b.alightCode) : undefined;
  return s ? shortStop(s.name) : null;
}

export function toLastStop({ walkOnS, ...b }: Plan): Plan {
  if (!walkOnS) return b;
  const off = (iso: string | null) => (iso ? isoSeconds(Date.parse(iso) - walkOnS * 1000) : null);
  return b.change ? { ...b, change: { ...b.change, arrive: off(b.change.arrive) } } : { ...b, arrive: off(b.arrive) };
}

export function withWalkOn(b: Plan, walkOnS = 0): Plan {
  if (!walkOnS || !b.arrive) return b;
  return { ...b, arrive: isoSeconds(Date.parse(b.arrive) + walkOnS * 1000), walkOnS };
}

export const tripEnd = (b: Plan): string | null => (b.change ? b.change.arrive : b.arrive);

export function secondBusOf(l: Pick<Leave, 'change' | 'arrive' | 'off' | 'offCode' | 'toCode'>, alightCode: string): Plan | undefined {
  const c = l.change;
  if (!c) return undefined;
  return {
    svc: c.svc,
    stop: c.stop,
    board: c.board,
    arrive: l.arrive,
    ...(c.estimated ? { estimated: true } : {}),
    ...(l.off ? { off: l.off } : {}),
    stopCode: c.stopCode,
    rideS: c.rideS,
    alightCode: l.offCode ?? l.toCode ?? alightCode,
    ...(c.crossS ? { crossS: c.crossS } : {}),
  };
}

export interface Ride {
  svc: string;
  color: string;
  stops: Array<{ code: string; name: string }>;
  board: string;
  arrive: string;
  change?: { svc: string; color: string; stop: string; board: string | null; text: string };
}

export function rideOf(b: Plan): Ride | null {
  if (!b.stopCode || !b.alightCode || !b.board || !b.arrive) return null;
  const idx = indexGraph(busGraph(b));
  const codes = rideStops(idx, b.route ?? b.svc, b.stopCode, b.alightCode);
  if (!codes || codes.length < 2) return null;
  return {
    svc: b.svc,
    color: routeColor(b.svc),
    stops: codes.map((code) => ({ code, name: shortStop(idx.byCode.get(code)?.name ?? code) })),
    board: b.board,
    arrive: b.arrive,
  };
}

export const seenOnBus = (b: Plan, lat: number, lon: number, nowMs: number): boolean => rideDone(b, lat, lon, nowMs) !== null;

export function rideDone(b: Plan, lat: number, lon: number, nowMs: number): number | null {
  if (!b.board || !b.stopCode || !b.alightCode || b.paid) return null;
  const idx = indexGraph(GRAPH);
  const r = idx.routes.get(b.svc);
  const stop = idx.byCode.get(b.stopCode);
  const span = rideSpan(idx, b.svc, b.stopCode, b.alightCode);
  const shape = shapeFor(b.svc, GRAPH.routes?.[b.svc] ?? []);
  if (!r || !stop || !span || span.hops === 0 || !shape) return null;
  const walked = (WALK_MAX_MS * Math.max(0, nowMs - Date.parse(b.board))) / 1000 + MAX_FIX_ACC_M;
  if (haversineM(lat, lon, stop.lat, stop.lon) <= walked) return null;
  const start = shape.at[span.i];
  const lap = r.loop ? shape.at[r.seq.length] : undefined;
  const end = span.i + span.hops;
  const rideM = end < shape.at.length ? shape.at[end] - start : lap !== undefined ? lap - start + shape.at[end - r.seq.length] : null;
  if (rideM === null) return null;
  const ahead = (m: number) => (m >= start ? m - start : lap !== undefined ? lap - start + m : Infinity);
  const behind = (m: number) => (m <= start ? start - m : lap !== undefined ? start + lap - m : Infinity);
  const near = alongNear(shape, lat, lon, ON_RIDE_M);
  if (near.some((m) => ahead(m) <= walked || behind(m) <= walked)) return null;
  const doneM = Math.min(...near.map(ahead));
  return doneM <= rideM ? doneM / rideM : null;
}

export interface TripRecord {
  kind: 'skipped' | 'arrived';
  at: number;
  away?: boolean;
  provisional?: true;
  label?: string;
}

export interface DayRecord {
  date: string;
  trips: Record<string, TripRecord>;
  plans?: Record<string, Plan>;
  steps?: Record<string, StepTarget>;
  revs?: Record<string, number>;
  watch?: number;
}

export function needsWatch(day: DayRecord | null, atMs: number, nowMs: number): boolean {
  const w = day?.watch;
  return w === undefined || w <= nowMs || atMs < w;
}

export interface TripUpdate {
  user?: string;
  date: string;
  deleteAt: number;
  items?: Array<{ key: string; rec: TripRecord | null }>;
  plans?: Record<string, Plan | null>;
  steps?: Record<string, StepTarget | null>;
  keepOrigin?: string;
  retime?: WalkSettings & { at: number };
  basis?: Record<string, number>;
  watch?: { userId: string; at: number };
  pushed?: { key: string | null; phase: string; gone?: boolean; at: number };
}

export interface EndedOn {
  session: string;
  trips: string[];
  deleteAt: number;
}

export function tripRev(day: DayRecord | null, key: string): number {
  return day?.revs?.[key] ?? 0;
}

export const ON_RIDE_M = 60;
const WALK_MAX_MS = WALK.speedMs * 1.5;

export { sgtDate };

export function endOfDayMs(nowMs: number): number {
  return nowMs - (sgt(nowMs).minutes * 60_000 + (nowMs % 60_000)) + 86_400_000;
}

export const UNDO_MS = 10 * 60_000;
export const UNDO_LATE_MS = 30_000;

export const isUndoable = (r: TripRecord): boolean => r.kind === 'skipped' && !r.away;

export const undoEndsAt = (r: TripRecord): number => Math.min(r.at + UNDO_MS, endOfDayMs(r.at));

export function dayState(day: DayRecord | null): {
  skipped: Set<string>;
  done: Set<string>;
  plans?: DayRecord['plans'];
  away: boolean;
} {
  const skipped = new Set<string>();
  const done = new Set<string>();
  let away = false;
  for (const [k, r] of Object.entries(day?.trips ?? {})) {
    if (r.kind === 'skipped') skipped.add(k);
    if (r.kind === 'arrived') done.add(k);
    if (r.away) away = true;
  }
  return { skipped, done, away, plans: day?.plans };
}

function stub(env: Env, userId: string): DurableObjectStub | null {
  if (!env.TRIPS) return null;
  return env.TRIPS.get(env.TRIPS.idFromName(userId), { locationHint: 'apac' });
}

export const TRIP_TIMEOUT_MS = 3_000;

function ask(s: DurableObjectStub, path: string, init?: RequestInit): Promise<Response> {
  return within(TRIP_TIMEOUT_MS, s.fetch(`https://trip/${path}`, init), () => new Error('trip object timed out'));
}

function post(s: DurableObjectStub, path: string, body: unknown): Promise<Response> {
  return ask(s, path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const unlessEmpty = (day: DayRecord | null): DayRecord | null =>
  day &&
  (Object.keys(day.trips).length ||
    Object.keys(day.plans ?? {}).length ||
    Object.keys(day.steps ?? {}).length ||
    Object.keys(day.revs ?? {}).length ||
    day.watch)
    ? day
    : null;

async function askDay(env: Env, userId: string, nowMs: number): Promise<{ day: DayRecord | null } | null> {
  const s = stub(env, userId);
  if (!s) return null;
  try {
    const res = await ask(s, `day?date=${sgtDate(nowMs)}`);
    if (!res.ok) return null;
    return { day: await timed('trip', () => res.json<DayRecord | null>()) };
  } catch (err) {
    console.error('trip state unavailable', err instanceof Error ? err.name : typeof err);
    return null;
  }
}

export async function loadDay(env: Env, userId: string, nowMs: number): Promise<DayRecord | null> {
  return unlessEmpty((await askDay(env, userId, nowMs))?.day ?? null);
}

export async function knownDay(
  env: Env,
  ctx: ExecutionContext,
  userId: string,
  row: DayRecord | null | undefined,
  nowMs: number,
): Promise<DayRecord | null> {
  if (row) return unlessEmpty(row);
  const asked = await askDay(env, userId, nowMs);
  if (asked && readsDayRows(env)) {
    ctx.waitUntil(
      inBackground(() => seedDayRow(env, userId, asked.day, nowMs)).catch((err: unknown) =>
        console.error('trip row not seeded', err instanceof Error ? err.message : typeof err),
      ),
    );
  }
  return unlessEmpty(asked?.day ?? null);
}

async function seedDayRow(env: Env, userId: string, day: DayRecord | null, nowMs: number): Promise<void> {
  const seeded = await writeDayRow(env.DB!, userId, day ?? { date: sgtDate(nowMs), trips: {} }, SEED_REV);
  const s = stub(env, userId);
  if (seeded || !day || !s) return;
  const res = await post(s, 'rowed', { again: true } satisfies RowedAsk);
  if (!res.ok) throw new Error(`the object did not send its row again: ${res.status}`);
}

export async function dayRowCurrent(env: Env, userId: string, nowMs: number): Promise<boolean> {
  const s = stub(env, userId);
  if (!s || !readsDayRows(env)) return true;
  let rev = Date.now();
  try {
    const res = await post(s, 'rowed', {} satisfies RowedAsk);
    if (!res.ok) throw new Error(`status ${res.status}`);
    const row = await timed('trip', () => res.json<Rowed>());
    if (row.written) return true;
    rev = row.rev;
  } catch (err) {
    console.error('trip row not confirmed', err instanceof Error ? err.message : typeof err);
  }
  try {
    await distrustDayRow(env.DB!, userId, sgtDate(nowMs), rev);
    return true;
  } catch (err) {
    console.error('trip row not distrusted', err instanceof Error ? err.message : typeof err);
    return false;
  }
}

export async function updateTrip(
  env: Env,
  userId: string,
  u: Omit<TripUpdate, 'user' | 'date' | 'deleteAt'>,
  nowMs: number,
): Promise<DayRecord | null> {
  const s = stub(env, userId);
  if (!s) return null;
  const res = await post(s, 'update', { ...u, user: userId, date: sgtDate(nowMs), deleteAt: endOfDayMs(nowMs) } satisfies TripUpdate);
  if (!res.ok) throw new Error(`trip update failed: ${res.status}`);
  return timed('trip', () => res.json<DayRecord>());
}

export async function noteEnded(env: Env, userId: string, on: Omit<EndedOn, 'deleteAt'>, nowMs: number): Promise<void> {
  const s = stub(env, userId);
  if (!s) return;
  const res = await post(s, 'ended', { ...on, deleteAt: endOfDayMs(nowMs) } satisfies EndedOn);
  if (!res.ok) throw new Error(`ended trips not saved: ${res.status}`);
}

export async function clearTrip(env: Env, userId: string, tries = 2): Promise<void> {
  const s = stub(env, userId);
  if (!s) return;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await ask(s, 'clear', { method: 'POST' });
      if (!res.ok) throw new Error(`status ${res.status}`);
      return;
    } catch (err) {
      if (attempt < tries) continue;
      console.error('trip state not cleared', err instanceof Error ? err.message : typeof err);
      return;
    }
  }
}

export async function watchTrip(env: Env, userId: string, atMs: number, nowMs: number): Promise<boolean> {
  try {
    await updateTrip(env, userId, { watch: { userId, at: atMs } }, nowMs);
    return true;
  } catch (err) {
    console.error('trip watch failed', err instanceof Error ? err.message : typeof err);
    return false;
  }
}
