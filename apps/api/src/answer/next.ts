import type { Env, FeedState, Leave, MeAnswer, PlaceChip, ResolveInput, Stop, StopArrivals, Why } from '../types.ts';
import { type MeDeps, arrivedStop, destinationStop } from './answer.ts';
import {
  MAX_VENUE_WALK_S,
  HOME_PLACE,
  HOME_TRIP,
  endOf,
  homeAfter,
  homeKeys,
  type Profile,
  classKey,
  chooseStopFor,
  classStartMs,
  classesOn,
  isResting,
  nextClass,
  restDay,
  PROFILE_LIMITS,
  previousTrip,
  nextTripFor,
  planChangesAt,
  shortcuts,
  lateUntilMin,
  lateUntilMs,
  type NextTrip,
  reachedEarly,
  restDetail,
  restLabel,
  timingFor,
  lessonTimes,
  listOnlyEndsMin,
  tripsTodayLabel,
  unplacedKey,
  unplacedLeft,
  upcomingClass,
  MORNING_LEAD_MIN,
} from '../timetable/profile.ts';
import { HYBRID_VENUE, type TimetableClass, type Unresolved, venueAt, venueLabel, venueStops, venueToStop } from '../timetable/nusmods.ts';
import { candidateStops, indexGraph, likelyTripS, nearStopWalks, wholeWalk } from './resolve.ts';
import { serviceEndsAt } from './hours.ts';
import { feedFor } from './departures.ts';
import { GRAPH, GRAPH_PUBLIC } from './graph.ts';
import { DEFAULT_HEADWAY_S, MAX_FIX_ACC_M, WALK, sgt } from '../config.ts';
import { haversineM } from '../geo.ts';
import { clockAt, clockMin, slackText } from '../clock.ts';
import { blankAnswer, busToCatch, clampLabel, etaText, isoSeconds, mins, shortStop } from './format.ts';
import { landmark, targetStops } from './landmarks.ts';
import { atHome, residenceStops } from './residences.ts';
import { searchWalk, walkEnd } from './search-walk.ts';
import { walkLeave } from './leave.ts';
import { PACES, type Pace, buildingStops, footM, paceSpeed } from './walk.ts';
import { type Coords, coordsFrom } from '../http.ts';
import { type TripView, cardFor, saysQuality } from './card.ts';
import { overlapOf } from './overlap.ts';
import {
  type Plan,
  type DayRecord,
  type TripRecord,
  type TripUpdate,
  boardingOf,
  busGraph,
  dayState,
  endOfDayMs,
  isHomeKey,
  leaveOf,
  needsWatch,
  offStop,
  originOnly,
  retimeBoarding,
  tripEnd,
  tripRev,
} from './trip.ts';
import { type At, type Lookups, RIDE_GRACE_MS, answerPhase, lastKnown, movedTo, secondLeavesMs } from './phase.ts';
import { SAME_BUS_MS, planOfLeave, sameBus } from './plan.ts';
import { judgeTrip } from './judge.ts';
import { latestArrival, stepsPastLeave } from './step.ts';
import { m } from '../i18n.ts';
import { feedDownSince } from '../ops/monitor.ts';
import { pushEnabled } from '../push/push.ts';

export const hour12 = (clientH12: boolean, profile?: Pick<Profile, 'clock'>) =>
  profile?.clock === '12' ? true : profile?.clock === '24' ? false : clientH12;

export interface Ask {
  at: Coords;
  origin?: SearchOrigin;
  arriveByMin?: number;
  place: string | null;
  to: string | null;
  h12: boolean;
}

export const askOf = (url: URL): Ask => ({
  at: coordsFrom(url),
  place: url.searchParams.get('place'),
  to: url.searchParams.get('to'),
  h12: url.searchParams.get('h12') === '1',
});

export const DAY_ASK: Ask = { at: { lat: null, lon: null }, place: null, to: null, h12: false };

export interface Rider {
  userId: string;
  profile: Profile;
  day: DayRecord | null;
}

export const ON_CAMPUS_M = 500;
export const LAST_BUS_WARN_MS = 45 * 60_000;
export const UNDO_MS = 10 * 60_000;

interface SearchOrigin {
  from: string | null;
  fromVenue?: string | null;
  manual?: boolean;
  fromHome?: boolean;
}

export interface Dest extends SearchOrigin {
  toHome?: boolean;
  to: string;
  label: string;
  why: Why;
  trip?: TimetableClass | null;
  fromWalkS?: number;
  walkAllS?: number;
  walkTo?: string;
  venue?: string | null;
}

const destOf = (d: Dest): NonNullable<MeAnswer['dest']> => ({
  to: d.to,
  label: d.label,
  why: d.why,
  ...(d.trip?.place ? { place: true as const } : {}),
});

export interface Planned {
  answer: MeAnswer;
  trip: TripView;
  lessonMovesMin?: number;
}

export function resolveTo(raw: string): { to: string; label: string; venue?: string } | null {
  const code = raw.trim().toUpperCase();
  if (code.length > PROFILE_LIMITS.venue) return null;
  const stop = indexGraph(GRAPH).byCode.get(code);
  if (stop) return { to: stop.code, label: shortStop(stop.name, 14) };
  const lm = landmark(code);
  if (lm) return { to: code, label: lm.name };
  const v = venueToStop(code);
  return v ? { to: v.stop, label: venueLabel(code), venue: code } : null;
}

function automaticOrigin({ profile, day }: Rider, nowMs: number): SearchOrigin {
  const home = { from: profile.home?.stops[0] ?? null, fromHome: true };
  const state = dayState(day);
  if (state.away || isResting(profile, nowMs)) return home;
  const recent = previousTrip(profile, nowMs, state);
  if (!recent) return home;
  const start = classStartMs(recent, nowMs);
  const back = homeKeys(recent).some((key) => {
    const rec = day?.trips[key];
    return rec?.kind === 'arrived' && rec.at >= start;
  });
  return back ? home : { from: recent.to, fromVenue: recent.venue || null, fromHome: false };
}

export function searchFrom(rider: Rider, ask: Ask, nowMs: number): string | null {
  if (ask.at.lat !== null) return m().currentLocation;
  const { from, fromVenue } = automaticOrigin(rider, nowMs);
  return fromVenue || (from && resolveTo(from)?.label) || null;
}

const isHomeShortcut = (ask: Ask) => ask.place === HOME_PLACE && !ask.origin && ask.arriveByMin === undefined;

function favourite(profile: Profile, key: string) {
  if (key === HOME_PLACE) return profile.home && { to: profile.home.stops[0], label: m().home, toHome: true };
  const p = profile.places.find((p) => p.key === key);
  return p && { to: p.to, label: p.label };
}

export function searchAsk(url: URL, profile: Profile, nowMs: number): Ask | { error: string; missingPlaces?: string[] } {
  const ask = askOf(url);
  const q = url.searchParams;
  const code = q.get('from');
  const key = q.get('fromPlace');
  const by = q.get('arriveBy');
  if (code === null && key === null && by === null) return ask;
  const missingPlaces = [...new Set([ask.place, key].filter((k): k is string => !!k && !favourite(profile, k)))];
  if (missingPlaces.length)
    return { error: ask.place && missingPlaces.includes(ask.place) ? 'choose a destination' : 'choose one starting point', missingPlaces };
  if (!ask.place && !(ask.to && resolveTo(ask.to))) return { error: 'choose a destination' };
  if (code !== null || key !== null) {
    const start = key !== null ? favourite(profile, key)?.to : code;
    const origin = start && resolveTo(start);
    if (!origin || (code !== null && key !== null)) return { error: 'choose one starting point' };
    ask.origin = { from: origin.to, fromVenue: origin.venue, manual: true, fromHome: key === '_home' };
  }
  if (by !== null) {
    const ms = Number(by);
    if (!/^\d+$/.test(by) || ms % 60_000 !== 0 || ms <= nowMs || ms >= endOfDayMs(nowMs))
      return { error: 'choose a later arrival time today' };
    ask.arriveByMin = sgt(ms).minutes;
  }
  return ask;
}

function upcoming(profile: Profile, nowMs: number, h12: boolean, skipped?: ReadonlySet<string>) {
  const idx = indexGraph(GRAPH);
  return upcomingClass(profile, nowMs, h12, (code) => shortStop(idx.byCode.get(code)?.name ?? code), skipped);
}

function youreHome(
  profile: Profile,
  nowMs: number,
  homeStop: string | null,
  places: PlaceChip[],
  h12: boolean,
  skipped?: ReadonlySet<string>,
): MeAnswer {
  return {
    ...blankAnswer(nowMs, m().youreHome, restDetail(profile, nowMs, h12, skipped)),
    upcoming: upcoming(profile, nowMs, h12, skipped),
    stop: { code: homeStop ?? '', name: '', confidence: 1 },
    quality: 'live',
    arrived: true,
    leave: null,
    mode: 'trip',
    dest: { to: homeStop ?? '', label: m().home, why: 'home' },
    places,
  };
}

function freeAnswer(
  profile: Profile,
  nowMs: number,
  places: PlaceChip[],
  h12: boolean,
  skipped?: ReadonlySet<string>,
  away = false,
): MeAnswer {
  const noneScheduled = !profile.trips.length && !profile.manual.length && !profile.usual.length && !profile.once.length;
  const pending = noneScheduled && nextClass(profile, nowMs, skipped) !== null;
  const empty = noneScheduled && !profile.unresolved.length && !profile.listOnly.length;
  const label = away ? m().notOnCampus : empty ? m().noTimetableYet : tripsTodayLabel(profile, nowMs);
  const detail = pending ? m().chooseStopsHint : empty ? m().addTimetableHint : restDetail(profile, nowMs, h12, skipped);
  const coming = empty ? null : upcoming(profile, nowMs, h12, skipped);
  return {
    ...blankAnswer(nowMs, label, detail),
    quality: 'ended',
    mode: 'free',
    dest: null,
    places,
    upcoming: pending && coming ? { ...coming, off: coming.off ?? detail } : coming,
  };
}

function needsStopAnswer(u: Unresolved, nowMs: number, places: PlaceChip[]): MeAnswer {
  const hint = HYBRID_VENUE.test(u.venue) ? m().chooseForHybrid : m().chooseForVenue(u.venue);
  return {
    ...blankAnswer(nowMs, m().classNeedsStop(u.module), hint),
    quality: 'ended',
    mode: 'free',
    dest: null,
    places,
    needsStop: { choose: chooseStopFor(u) },
  };
}

function restAnswer(profile: Profile, nowMs: number, places: PlaceChip[], h12: boolean, skipped: ReadonlySet<string>): MeAnswer {
  return {
    ...blankAnswer(nowMs, restLabel(profile, nowMs, h12), restDetail(profile, nowMs, h12, skipped)),
    quality: 'ended',
    mode: 'rest',
    dest: null,
    places,
    upcoming: upcoming(profile, nowMs, h12, skipped),
  };
}

export function originOf(
  dest: SearchOrigin,
  homeStop: string | null,
  homeWalkMin: number,
  speed: number,
): { code: string | null; also: string[]; walkS: number; walkByStopS?: Record<string, number> } {
  const room = dest.fromVenue ? venueStops(dest.fromVenue) : null;
  const lm = dest.manual && dest.from ? landmark(dest.from) : null;
  const distances = room?.walkM ?? lm?.stops;
  if (distances) {
    const walks = Object.entries(distances)
      .map(([code, m]) => [code, Math.round(m / speed)] as const)
      .filter(([, s]) => s <= MAX_VENUE_WALK_S);
    if (!walks.length) return { code: room?.to ?? targetStops(dest.from!).to, also: [], walkS: 0 };
    const walkByStopS = Object.fromEntries(walks);
    return { code: walks[0][0], also: walks.slice(1).map(([code]) => code), walkS: walks[0][1], walkByStopS };
  }
  const code = dest.from ? targetStops(dest.from).to : null;
  if (dest.fromHome === false || dest.fromVenue) return { code, also: [], walkS: 0 };
  return { code, also: [], walkS: dest.from !== null && dest.from === homeStop ? homeWalkMin * 60 : 0 };
}

function acrossTheRoad(walkS: Record<string, number>): Record<string, number> {
  const { byCode } = indexGraph(GRAPH);
  const out = { ...walkS };
  for (const [code, s] of Object.entries(walkS)) {
    const opp = byCode.get(code)?.opposite;
    if (opp && !(opp in out)) out[opp] = s;
  }
  return out;
}

function endWalks(dest: Dest, profile: Profile) {
  const speed = paceSpeed(profile.walkPace);
  const venue = dest.trip?.venue || dest.venue;
  const room = venue ? venueStops(venue) : null;
  const venueM = room ? room.walkM[room.to] : 0;
  const venueWalkS = Math.round((venueM || targetStops(dest.to).walkM) / speed);
  const endWalkS = venueWalkS <= MAX_VENUE_WALK_S ? venueWalkS : 0;
  const lm = venueM ? null : landmark(dest.to);
  const several = room && room.also.length && endWalkS ? room.walkM : lm && Object.keys(lm.stops).length > 1 ? lm.stops : null;
  const multipleHomeStops = dest.trip?.home && (profile.home?.stops.length ?? 0) > 1;
  const homeTrip = dest.toHome || dest.why === 'home' || multipleHomeStops;
  const near = !room && !lm && !homeTrip ? nearStopWalks(GRAPH, dest.to, speed) : undefined;
  const endWalkByStopS = several
    ? acrossTheRoad(Object.fromEntries(Object.entries(several).map(([code, m]) => [code, Math.round(m / speed)])))
    : near;
  const walkByStopS = lm ? undefined : endWalkByStopS;
  return { room, venueM, venueWalkS, endWalkS, endWalkByStopS, walkByStopS };
}

const offWalk = (walks: { walkByStopS?: Record<string, number> }, offCode: string | undefined): number | null =>
  walks.walkByStopS?.[offCode ?? ''] || null;

function tripInput(nowMs: number, profile: Profile, dest: Dest, at: At, step?: ResolveInput['step']) {
  const { lat, lon } = at;
  const speed = paceSpeed(profile.walkPace);
  const homeStop = profile.home?.stops[0] ?? null;
  const venue = dest.trip?.venue || dest.venue;
  const walks = endWalks(dest, profile);
  const { room, venueM, venueWalkS, endWalkS, endWalkByStopS } = walks;
  const target = room && venueM ? { to: room.to, also: room.also } : targetStops(dest.to);
  const origin = lat === null ? originOf(dest, homeStop, profile.homeWalkMin, speed) : null;
  const homeTrip = dest.toHome || dest.why === 'home' || dest.trip?.home;
  const input: ResolveInput = {
    lat,
    lon,
    to: target.to,
    toAlso: homeTrip ? (profile.home?.stops ?? []).filter((s) => s !== target.to) : target.also,
    originCode: origin?.code ?? null,
    ...(origin?.also.length ? { originAlso: origin.also, originWalkByStopS: origin.walkByStopS } : {}),
    preferStops: lat === null && dest.fromHome === false ? [] : (profile.home?.stops ?? []),
    originWalkS: origin ? (dest.fromWalkS ?? origin.walkS) : 0,
    ...(origin && dest.fromWalkS === 0 ? { originAtStop: true } : {}),
    ...(profile.home ? { homeWalkS: profile.homeWalkMin * 60 } : {}),
    walkSpeedMs: speed,
    ...(profile.preferBus === false ? { walkWeight: 1 } : {}),
    arriveBy:
      dest.trip && venueWalkS <= MAX_VENUE_WALK_S
        ? {
            atMs: classStartMs(dest.trip, nowMs),
            venueWalkS,
            ...(walks.walkByStopS ? { walkByStopS: walks.walkByStopS } : {}),
          }
        : null,
    endWalkS,
    ...(endWalkByStopS ? { endWalkByStopS } : {}),
    destAt: venue ? venueAt(venue) : null,
    ...(profile.publicBuses ? { publicBuses: true } : {}),
    ...(step ? { step } : {}),
  };
  return { input, walks };
}

export function boardingChoice(nowMs: number, profile: Profile, dest: Dest, at: At, plan: Plan, step?: ResolveInput['step']) {
  const { input } = tripInput(nowMs, profile, dest, at, step);
  const graph = input.publicBuses ? GRAPH_PUBLIC : GRAPH;
  const stops = candidateStops(graph, input, { nowMs, any: Boolean(plan.change) });
  const saved = stops.find((c) => c.stop.code === plan.stopCode);
  const walk = wholeWalk(graph, input, null);
  const walkAllS = walk ? walk.s + walk.endS : null;
  const cost = (c: (typeof stops)[number]) => likelyTripS(graph, input, c.walkS, c.legs, input.arriveBy?.atMs ?? nowMs);
  const ranked = stops.map((c) => ({ candidate: c, seconds: cost(c) })).sort((a, b) => a.seconds - b.seconds);
  const others = ranked.filter((r) => r.candidate !== saved);
  const chosen = ranked.find((r) => r.candidate === saved)?.seconds ?? Infinity;
  const bestBusS = ranked[0]?.seconds ?? Infinity;
  const choice = {
    walkS: saved?.walkS ?? null,
    walkAllS,
    bestBusS: Number.isFinite(bestBusS) ? Math.round(bestBusS) : null,
    candidates: stops.map((c) => c.stop.code).sort(),
  };
  if (!saved || plan.change || step?.target) return choice;
  const onFoot = walkAllS === null ? Infinity : walkAllS * (input.walkWeight ?? WALK.sunWeight);
  if (saved.here && chosen < Math.min(others[0]?.seconds ?? Infinity, onFoot)) return { ...choice, alternatives: 'bestAtStop' as const };
  const busLeadsS = others.map((r) => Math.round(r.seconds - chosen)).filter((lead) => Number.isFinite(lead) && lead <= DEFAULT_HEADWAY_S);
  const walkCostS = Number.isFinite(onFoot) ? Math.round(onFoot) : null;
  return { ...choice, alternatives: { busLeadsS, walkCostS } };
}

export async function tripAnswer(
  env: Env,
  ctx: ExecutionContext,
  nowMs: number,
  deps: MeDeps,
  profile: Profile,
  dest: Dest,
  at: { lat: number | null; lon: number | null },
  places: PlaceChip[],
  h12: boolean,
  step?: ResolveInput['step'],
): Promise<MeAnswer> {
  if (at.lat === null && dest.trip && dest.walkAllS !== undefined) {
    const s = dest.walkAllS;
    const arriveAt = isoSeconds(nowMs + s * 1000);
    return {
      ...blankAnswer(nowMs, m().walkLabel(mins(s)), m().isAWalk(dest.label, mins(s))),
      mode: 'trip',
      dest: destOf(dest),
      places,
      foot: { s, why: null },
      walkTarget: walkEnd(dest.to, dest.trip.venue, dest.walkTo),
      arriveAt,
      departsAt: null,
      leave: walkLeave(s, classStartMs(dest.trip, nowMs), nowMs),
      timing: timingFor(arriveAt, dest.trip, 0, nowMs, h12),
    };
  }
  if (at.lat === null && !dest.from) {
    const home = dest.why === 'home' || dest.trip?.home;
    return {
      ...(home
        ? blankAnswer(nowMs, m().locate, m().locateHome)
        : dest.why === 'place'
          ? blankAnswer(nowMs, m().chooseStart, m().chooseStartHint)
          : blankAnswer(nowMs, m().addHomeStop, m().addHomeStopHint)),
      mode: 'trip',
      dest: destOf(dest),
      places,
    };
  }
  const walk = dest.why === 'place' && at.lat === null ? searchWalk(dest, paceSpeed(profile.walkPace), profile) : null;
  if (walk === 'unmapped') {
    return { ...blankAnswer(nowMs, m().unmappedWalk, m().chooseNearStop), mode: 'trip', dest: destOf(dest), places };
  }
  if (walk) {
    const { s, stop, name } = walk;
    const duration = mins(Math.max(45, s));
    const arriveAt = isoSeconds(nowMs + s * 1000);
    return {
      ...blankAnswer(nowMs, m().walkLabel(duration), m().isAWalk(name, duration)),
      mode: 'trip',
      quality: 'ended',
      stop: { code: stop.code, name: stop.name, confidence: 1 },
      foot: { s, why: null },
      walkTarget: walkEnd(dest.to, dest.venue),
      dest: { ...destOf(dest), label: name },
      places,
      arriveAt,
      departsAt: null,
      leave: dest.trip ? walkLeave(s, classStartMs(dest.trip, nowMs), nowMs) : null,
      timing: dest.trip ? timingFor(arriveAt, dest.trip, 0, nowMs, h12) : null,
    };
  }
  const { input, walks } = tripInput(nowMs, profile, dest, at, step);
  const { venueWalkS, endWalkS } = walks;
  const { footTo, ...answer } = await deps.answerFor(env, ctx, input, dest.label, nowMs);
  const offWalkS = offWalk(walks, busToCatch(answer)?.toCode);
  const onFoot = answer.foot && venueWalkS <= MAX_VENUE_WALK_S ? isoSeconds(nowMs + answer.foot.s * 1000) : null;
  const timing = !dest.trip
    ? null
    : onFoot
      ? timingFor(onFoot, dest.trip, 0, nowMs, h12)
      : timingFor(answer.arriveAt, dest.trip, offWalkS ?? venueWalkS, nowMs, h12, answer.bus?.estimated === true);
  const endWalkSOff = offWalkS ?? endWalkS;
  const endWalk = endWalkSOff > 0 ? { endWalk: { s: endWalkSOff, inLeave: input.arriveBy != null } } : {};
  const walkTarget = answer.foot && walkEnd(dest.to, dest.trip?.venue || dest.venue, footTo);
  return { ...answer, mode: 'trip', dest: destOf(dest), timing, places, ...endWalk, ...(walkTarget ? { walkTarget } : {}) };
}

function onCampus(lat: number, lon: number): boolean {
  return GRAPH.stops.some((s) => haversineM(lat, lon, s.lat, s.lon) <= ON_CAMPUS_M);
}

export function lastBusWarning(a: MeAnswer, nowMs: number): string | null {
  const l = busToCatch(a) ?? a.bus;
  if (!l?.svc || !l.stop) return null;
  const buses = [
    { svc: l.svc, route: l.route ?? l.svc, stop: l.stop, graph: busGraph(l) },
    ...(l.change ? [{ svc: l.change.svc, route: l.change.svc, stop: l.change.stop, graph: GRAPH }] : []),
  ];
  const [first] = buses
    .map((b) => ({ ...b, ends: serviceEndsAt(b.graph, b.route, nowMs) ?? Infinity }))
    .filter(({ ends }) => ends > nowMs && ends - nowMs <= LAST_BUS_WARN_MS)
    .sort((x, y) => x.ends - y.ends);
  return first ? m().lastBus(first.svc, first.stop, Math.max(1, Math.round((first.ends - nowMs) / 60_000))) : null;
}

function undoOf(day: DayRecord | null, nowMs: number): TripView['undo'] {
  const recent = Object.entries(day?.trips ?? {})
    .filter(([, r]) => r.kind === 'skipped' && !r.away && nowMs - r.at < UNDO_MS)
    .sort(([, a], [, b]) => b.at - a.at)[0];
  return recent ? { key: recent[0], label: recent[1].label ?? null } : null;
}

function rideStopArrivals(env: Env, ctx: ExecutionContext, deps: MeDeps, b: Plan, nowMs: number): Promise<StopArrivals | undefined> {
  return deps.collectArrivals(env, ctx, [b.alightCode!], nowMs, busGraph(b)).then((byStop) => byStop.get(b.alightCode!));
}

export function rideFeed(sa: StopArrivals | undefined, b: Pick<Plan, 'paid'>): FeedState | null {
  const feed = feedFor(sa, b.paid === true);
  return feed && feed.available !== false && !feed.stale ? feed : null;
}

const rideSvc = (b: Plan): string => b.route ?? b.svc;

export async function nextArrival(env: Env, ctx: ExecutionContext, deps: MeDeps, b: Plan, nowMs: number): Promise<string | null> {
  if (!b.alightCode) return null;
  const sa = await rideStopArrivals(env, ctx, deps, b, nowMs);
  const feed = rideFeed(sa, b);
  if (!sa || !feed) return null;
  const due = sa.arrivals
    .filter((x) => x.svc === rideSvc(b) && x.etaS !== null)
    .map((x) => feed.fetchedAt + x.etaS! * 1000)
    .filter((at) => at > nowMs);
  return due.length ? isoSeconds(Math.min(...due)) : null;
}

const roughClock = (ms: number, live: boolean, h12: boolean) => (live ? clockAt(ms, h12) : m().approx(clockAt(ms, h12)));

function classTiming(
  dest: Dest,
  end: string | null,
  live: boolean,
  nowMs: number,
  h12: boolean,
  profile: Profile,
  offCode: string | undefined,
): { timing: MeAnswer['timing']; words: string | null } {
  if (!dest.trip || !end) return { timing: null, words: null };
  const walks = endWalks(dest, profile);
  const timing = timingFor(end, dest.trip, offWalk(walks, offCode) ?? walks.venueWalkS, nowMs, h12, !live);
  const words = timing ? slackText((Date.parse(timing.classAt) - Date.parse(timing.reachAt!)) / 1000) : null;
  return { timing, words };
}

export const planTiming = (dest: Dest, b: Plan, nowMs: number, h12: boolean, profile: Profile): MeAnswer['timing'] =>
  b.leave && dest.trip
    ? timingFor(tripEnd(b), dest.trip, 0, nowMs, h12, b.estimated)
    : classTiming(dest, tripEnd(b), !b.estimated, nowMs, h12, profile, (b.change ?? b).alightCode).timing;

function ridingAnswer(nowMs: number, dest: Dest, b: Plan, places: PlaceChip[], h12: boolean, profile: Profile): MeAnswer {
  const end = tripEnd(b);
  const endMs = end ? Date.parse(end) : null;
  const c = b.change;
  const parts: string[] = [];
  if (c) {
    const from = offStop(b) ?? c.stop;
    const reach = b.arrive ? Date.parse(b.arrive) : null;
    parts.push(reach !== null ? m().changeCapAt(from, m().approx(clockAt(reach, h12)), c.svc) : m().changeCapTo(from, c.svc));
  } else {
    parts.push(m().offAtCap(offStop(b) ?? dest.label));
  }
  if (endMs !== null) parts.push(m().arriveAt(m().approx(clockAt(endMs, h12))));
  const { timing, words } = classTiming(dest, end, false, nowMs, h12, profile, (c ?? b).alightCode);
  if (words) parts.push(words);
  return {
    ...blankAnswer(nowMs, m().onThe(b.svc), parts.join(' · ')),
    quality: 'scheduled',
    arriveAt: end ?? undefined,
    mode: 'trip',
    dest: destOf(dest),
    timing,
    places,
  };
}

const changeLeave = (c: Plan, boardMs: number, live: boolean): Leave => ({
  at: isoSeconds(boardMs),
  ...boardingOf(c),
  estimated: !live,
  walkS: 0,
});

function changeAnswer(nowMs: number, dest: Dest, b: Plan, live: boolean, places: PlaceChip[], h12: boolean, profile: Profile): MeAnswer {
  const c = b.change!;
  const boardMs = c.board ? Date.parse(c.board) : nowMs;
  const wait = etaText(Math.max(0, (boardMs - nowMs) / 1000), live ? 'live' : 'scheduled');
  const end = c.arrive;
  const parts = [m().changeCap(offStop(b) ?? c.stop)];
  if (end) parts.push(m().arriveAt(roughClock(Date.parse(end), live && !c.estimated, h12)));
  const { timing, words } = classTiming(dest, end, live, nowMs, h12, profile, c.alightCode);
  const walkS = timing?.reachAt && end ? (Date.parse(timing.reachAt) - Date.parse(end)) / 1000 : 0;
  if (words) parts.push(words);
  const stop = indexGraph(GRAPH).byCode.get(c.stopCode ?? '');
  return {
    ...blankAnswer(nowMs, `${c.svc} · ${wait}`, parts.join(' · ')),
    stop: { code: c.stopCode ?? '', name: stop?.name ?? c.stop, confidence: 0.9 },
    quality: live ? 'live' : 'scheduled',
    departsAt: c.board,
    arriveAt: end ?? undefined,
    leave: { ...changeLeave(c, boardMs, live), arrive: timing?.reachAt ?? end },
    ...(walkS > 0 ? { endWalk: { s: walkS, inLeave: true } } : {}),
    mode: 'trip',
    dest: destOf(dest),
    timing,
    places,
  };
}

export async function secondBus(
  env: Env,
  ctx: ExecutionContext,
  deps: MeDeps,
  b: Plan,
  nowMs: number,
): Promise<{ change: Plan; live: boolean }> {
  const c = b.change!;
  if (!c.board || !c.stopCode) return { change: c, live: false };
  const sa = (await deps.collectArrivals(env, ctx, [c.stopCode], nowMs, busGraph(c))).get(c.stopCode);
  const feed = rideFeed(sa, c);
  const planned = Date.parse(c.board);
  const reachMs = b.arrive ? Date.parse(b.arrive) + (c.crossS ?? 0) * 1000 : 0;
  const times =
    feed && sa
      ? sa.arrivals
          .filter((x) => x.svc === rideSvc(c) && x.etaS !== null)
          .map((x) => feed.fetchedAt + x.etaS! * 1000)
          .filter((t) => t >= Math.min(reachMs, planned))
      : [];
  const latest = secondLeavesMs(c)!;
  const isPlanned = (t: number) => (c.estimated ? t >= planned - SAME_BUS_MS && t <= latest : Math.abs(t - planned) <= SAME_BUS_MS);
  const live = c.live ? Date.parse(c.live) : null;
  const isIt = (t: number) => (live !== null && Math.abs(t - live) <= SAME_BUS_MS) || ((live === null || live > nowMs) && isPlanned(t));
  const near = live ?? (c.estimated ? 0 : planned);
  const same = times.filter(isIt).sort((x, y) => Math.abs(x - near) - Math.abs(y - near))[0];
  if (same === undefined) return { change: lastKnown(c), live: false };
  return { change: movedTo(c, isoSeconds(same)), live: true };
}

export function arrivedText({ to, home }: TimetableClass, stopName?: string): string {
  return home ? m().arrivedHome : m().arrivedAt(stopName ?? indexGraph(GRAPH).byCode.get(to)?.name ?? landmark(to)?.name ?? to);
}

export const isLateArrival = (c: TimetableClass, { at }: TripRecord): boolean => !c.home && sgt(at).minutes >= c.arriveByMin;

function thereAnswer(nowMs: number, dest: Dest, trip: TimetableClass, places: PlaceChip[], h12: boolean): MeAnswer {
  const detail = trip.place ? m().atPlace(dest.label) : m().startsAt(trip.label, clockMin(trip.arriveByMin, h12));
  return {
    ...blankAnswer(nowMs, m().youreThere, detail),
    quality: 'live',
    arrived: true,
    ...(trip.place ? {} : { beforeClass: true as const }),
    leave: null,
    mode: 'trip',
    dest: destOf(dest),
    places,
  };
}

export type NextUpdate = Omit<TripUpdate, 'date' | 'deleteAt'>;

export async function nextFor(env: Env, ctx: ExecutionContext, deps: MeDeps, rider: Rider, ask: Ask, nowMs: number) {
  const { userId, profile, day } = rider;
  const state = stateAt(profile, day, ask.at, nowMs);
  const { answer, trip, lessonMovesMin } = await planned(env, ctx, deps, rider, ask, nowMs, state);
  const update = arrivalUpdate(rider, state, ask, answer, trip, nowMs);
  if (trip.remember !== undefined && trip.key) {
    const save =
      answer.dest?.why === 'class' && trip.remember?.located && ask.at.lat !== null
        ? { ...trip.remember, originMin: sgt(nowMs).minutes }
        : trip.remember;
    update.plans = { ...update.plans, [trip.key]: save };
    update.basis = { ...update.basis, [trip.key]: tripRev(day, trip.key) };
  }
  const isPlan = !ask.place && !ask.to;
  const planMoves = isPlan ? planChangesAt(profile, nowMs, lessonMovesMin) : null;
  const full: MeAnswer = planMoves !== null ? { ...answer, refreshAt: isoSeconds(planMoves) } : answer;
  const downSince = saysQuality(full) ? await feedDownSince(env, nowMs) : null;
  const worded = cardFor(full, hour12(ask.h12, profile), trip, downSince, nowMs);
  const overlap = overlapOf(full, worded, trip, profile, state, nowMs);
  const card = overlap ? { ...worded, overlap } : worded;
  const stored = trip.key ? state.plans?.[trip.key] : undefined;
  const becameLive = stored?.estimated && !trip.remember?.estimated;
  const isRetimed = (stored?.missed || (stored?.located && !becameLive)) && sameBus(stored, trip.remember);
  const fromHere = ask.at.lat !== null && !isRetimed && !trip.remember?.seen && trip.remember?.located === true;
  const phaseWake = fromHere ? nowMs : (trip.wakesAt?.at ?? null);
  const changedClass =
    isHomeShortcut(ask) && (state.reopened.length > 0 || Object.keys(update.plans ?? {}).some((key) => key !== HOME_TRIP));
  const wakeAt = changedClass
    ? nowMs
    : isPlan && answer.dest?.why !== 'home'
      ? (phaseWake ?? (trip.key !== null ? planMoves : null))
      : null;
  if (wakeAt !== null && pushEnabled(env) && needsWatch(day, wakeAt, nowMs) && classesOn(profile, nowMs).length) {
    update.watch = { userId, at: wakeAt };
  }
  const {
    choices: _choices,
    walkTarget: _walkTarget,
    endWalk: _endWalk,
    upcoming: _upcoming,
    needsStop: _needsStop,
    beforeClass: _beforeClass,
    boarding: _boarding,
    boardBy: _boardBy,
    ...shown
  } = full;
  return { body: { ...shown, walkSpeedMs: paceSpeed(profile.walkPace), card }, trip, update, wakeAt };
}

function homePlan(plan: Plan | undefined, stops: string[], nowMs: number): Plan | undefined {
  if (!plan) return;
  const end = tripEnd(plan);
  if (end && Date.parse(end) + RIDE_GRACE_MS <= nowMs) return;
  const off = (plan.change ?? plan).alightCode;
  if (off && !stops.some((s) => s === off || indexGraph(GRAPH).byCode.get(s)?.opposite === off)) return;
  return plan;
}

export function stateAt(profile: Profile, day: DayRecord | null, { lat, lon }: At, nowMs: number) {
  const state = dayState(day);
  const reopened: string[] = [];
  const unseen = new Set<string>();
  const held = new Set<string>();
  if (!day) return { ...state, reopened, unseen, held };
  const now = sgt(nowMs).minutes;
  const near = (p: { lat: number; lon: number } | null | undefined) =>
    p && lat !== null && lon !== null && haversineM(lat, lon, p.lat, p.lon) <= MAX_FIX_ACC_M + WALK.atVenueM;
  let previous = -1;
  for (const c of classesOn(profile, nowMs)) {
    const key = classKey(c);
    if (state.skipped.has(key)) continue;
    const last = previous;
    previous = c.arriveByMin;
    const plan = state.plans?.[key];
    const earlierOrigin = plan?.originMin !== undefined && plan.originMin < last;
    const changedWalk = plan?.homeWalkMin !== undefined && plan.homeWalkMin !== profile.homeWalkMin;
    const lostEnd = c.home && plan?.walkAllS !== undefined && !profile.home?.stops.some((stop) => stop === plan.walkTo);
    if (state.plans && (earlierOrigin || changedWalk || lostEnd)) {
      const { [key]: _old, ...plans } = state.plans;
      state.plans = plans;
    } else if (plan) {
      const revised = retimeBoarding(plan, profile, nowMs);
      if (revised !== plan) state.plans = { ...state.plans, [key]: revised };
    }
    if (!state.done.has(key)) continue;
    const reached = day.trips[key];
    const hasStarted = c.arriveByMin <= now;
    if (isLateArrival(c, reached) && now < lateUntilMin(c)) {
      if (lat !== null && !isAtClass(profile, c, { lat, lon }, nowMs)) {
        state.done.delete(key);
        reopened.push(key);
      } else held.add(key);
      continue;
    }
    if (hasStarted || !reached.provisional || sgt(reached.at).minutes >= last) {
      if (lat === null || lon === null) {
        if (hasStarted) unseen.add(key);
        continue;
      }
      const homeStops = profile.home?.stops ?? [];
      const stops = indexGraph(GRAPH).byCode;
      const target = targetStops(c.to);
      const codes = c.home ? homeStops : [target.to, ...target.also];
      if (c.place && homeStops.includes(c.to) && atHome(lat, lon, homeStops)) {
        if (c.home || destinationStop(stops, codes, lat, lon)) continue;
      } else if ((c.venue && near(venueAt(c.venue))) || codes.some((code) => near(stops.get(code)))) continue;
    }
    if (hasStarted) {
      unseen.add(key);
      continue;
    }
    state.done.delete(key);
    reopened.push(key);
  }
  return { ...state, reopened, unseen, held };
}

export function stopReached(profile: Profile, c: TimetableClass, at: At, nowMs: number): Stop | undefined {
  if (at.lat === null) return;
  const { input } = tripInput(nowMs, profile, { to: c.to, label: c.label, why: 'class', from: null, trip: c }, at);
  return arrivedStop(indexGraph(input.publicBuses ? GRAPH_PUBLIC : GRAPH).byCode, input);
}

export const isAtClass = (profile: Profile, c: TimetableClass, at: At, nowMs: number): boolean =>
  (c.home && atHome(at.lat, at.lon, profile.home?.stops ?? [])) || stopReached(profile, c, at, nowMs) !== undefined;

export const heldAt = (c: TimetableClass, at: At): At =>
  at.lat === null ? (indexGraph(GRAPH).byCode.get(targetStops(c.to).to) ?? at) : at;

export function reachedNow(
  profile: Profile,
  nowMs: number,
  state: ReturnType<typeof stateAt>,
  plan: NextTrip | null,
): TimetableClass | null {
  if (isResting(profile, nowMs)) return null;
  const late = classesOn(profile, nowMs)
    .filter((c) => state.held.has(classKey(c)))
    .at(-1);
  const c = late ?? reachedEarly(profile, nowMs, state.done);
  return c && (!plan || c.arriveByMin <= plan.trip.arriveByMin) ? c : null;
}

export function isStillThere(profile: Profile, day: DayRecord | null, state: ReturnType<typeof stateAt>, c: TimetableClass, nowMs: number) {
  const key = classKey(c);
  const reached = day?.trips[key];
  if (!reached || !state.done.has(key) || state.unseen.has(key) || sgt(nowMs).minutes >= endOf(c)) return false;
  const isHome = c.home || profile.home?.stops.includes(c.to);
  const isElsewhere = (other: string) =>
    isHomeKey(other) ? !isHome : classesOn(profile, nowMs).some((x) => classKey(x) === other && x.to !== c.to);
  return ![...state.done].some((other) => day.trips[other].at > reached.at && isElsewhere(other));
}

export const classesReached = (profile: Profile, at: At, nowMs: number): string[] =>
  classesOn(profile, nowMs)
    .filter((c) => isAtClass(profile, c, at, nowMs))
    .map(classKey);

function byPace(duration: (pace: Pace) => number) {
  return { slow: duration('slow'), normal: duration('normal'), fast: duration('fast') };
}

function boardingWalk(profile: Profile, { lat, lon }: At, bus: Plan, stored?: Plan): Pick<Plan, 'walkByPaceS' | 'homeBoard'> {
  if (lat === null || lon === null) {
    if (stored?.stopCode !== bus.stopCode) return {};
    return { walkByPaceS: stored?.walkByPaceS, homeBoard: stored?.homeBoard };
  }
  const { byCode } = indexGraph(busGraph(bus));
  const stop = bus.stopCode && byCode.get(bus.stopCode);
  if (!stop) return {};
  const home = profile.home && { stops: profile.home.stops, m: 0 };
  const nearby = residenceStops(lat, lon, byCode, home) ?? buildingStops(lat, lon, byCode);
  const near = nearby?.find((c) => c.stop.code === stop.code);
  const times = (metres: number) => byPace((pace) => Math.round(metres / paceSpeed(pace)));
  if (near?.homeExtraM !== undefined) return { homeBoard: { minimumS: times(near.footM), extraS: times(near.homeExtraM) } };
  return { walkByPaceS: times(near?.footM ?? footM(lat, lon, stop)) };
}

function walkTimes(profile: Profile, dest: Dest, at: At, nowMs: number, seconds: number, walkTo: string) {
  return byPace((walkPace) => {
    if (walkPace === profile.walkPace) return seconds;
    const { input } = tripInput(nowMs, { ...profile, walkPace }, dest, at);
    const walk = wholeWalk(input.publicBuses ? GRAPH_PUBLIC : GRAPH, { ...input, to: walkTo, toAlso: [] }, null);
    return walk ? walk.s + walk.endS : seconds;
  });
}

function changedWalk(profile: Profile, dest: Dest, at: At, nowMs: number, answer: MeAnswer, old?: Plan): Plan | undefined {
  if (!answer.foot || !answer.walkTarget) return;
  const seconds = answer.foot.s;
  const walkTo = answer.walkTarget.stop.code;
  const homeHere = atHome(at.lat, at.lon, profile.home?.stops ?? []);
  const stopCode = homeHere ? (profile.home?.stops[0] ?? answer.stop.code) : answer.stop.code;
  const homeWalkMin = homeHere ? profile.homeWalkMin : undefined;
  const homeName = homeHere && indexGraph(GRAPH).byCode.get(stopCode)?.name;
  const walkByPaceS = walkTimes(profile, dest, at, nowMs, seconds, walkTo);
  if (
    old?.stopCode === stopCode &&
    old.walkTo === walkTo &&
    old.homeWalkMin === homeWalkMin &&
    PACES.every((p) => old.walkByPaceS?.[p] === walkByPaceS[p])
  )
    return;
  return {
    located: true,
    walkAllS: seconds,
    walkByPaceS,
    walkTo,
    homeWalkMin,
    stopCode,
    stop: homeName ? shortStop(homeName) : answer.stop.name,
    board: null,
    arrive: answer.leave?.arrive ?? null,
    svc: '',
  };
}

export async function planned(
  env: Env,
  ctx: ExecutionContext,
  deps: MeDeps,
  rider: Rider,
  ask: Ask,
  nowMs: number,
  state = stateAt(rider.profile, rider.day, ask.at, nowMs),
): Promise<Planned> {
  const { profile, day } = rider;
  const at = ask.at;
  const { lat, lon } = at;
  const h12 = hour12(ask.h12, profile);
  const homeStop = profile.home?.stops[0] ?? null;
  const places: PlaceChip[] = shortcuts(profile).map(({ key, label }) => ({ key, label }));
  const undo = undoOf(day, nowMs);
  const idle = (answer: MeAnswer, lessonMovesMin?: number): Planned => ({
    answer,
    trip: { key: null, phase: 'idle', undo },
    lessonMovesMin,
  });
  const stepOf = (key: string, pastLeave = false) => ({
    trip: key,
    pastLeave,
    target:
      (key === HOME_TRIP || key === 'home:evening' ? (day?.steps?.[HOME_TRIP] ?? day?.steps?.['home:evening']) : day?.steps?.[key]) ?? null,
  });

  const needsStop = (u: Unresolved) => idle(needsStopAnswer(u, nowMs, places), lessonTimes(u).endMin);

  const placeKey = ask.place;
  const toRaw = ask.to;
  const homeHere = atHome(lat, lon, profile.home?.stops ?? []);
  if (isHomeShortcut(ask) && homeStop) {
    const prev = previousTrip(profile, nowMs, state);
    if (homeHere || (lat === null && homeAfter(prev, state))) {
      return idle(youreHome(profile, nowMs, homeStop, places, h12, state.skipped));
    }
    const dest: Dest = { to: homeStop, label: m().home, why: 'home', from: prev?.to ?? null, fromVenue: prev?.venue || null };
    const { answer, trip } = await journey(dest, HOME_TRIP);
    return { answer, trip: { ...trip, day: restDay(profile, nowMs) } };
  }
  if (placeKey || toRaw) {
    const target = placeKey ? (isHomeShortcut(ask) ? null : favourite(profile, placeKey)) : resolveTo(toRaw!);
    if (target) {
      const origin = ask.origin ?? automaticOrigin(rider, nowMs);
      const dest: Dest = { ...target, why: 'place', ...origin };
      if (ask.arriveByMin !== undefined) {
        dest.trip = {
          day: sgt(nowMs).day,
          arriveByMin: ask.arriveByMin,
          to: dest.to,
          label: dest.label,
          venue: dest.venue ?? '',
          place: true,
        };
      }
      const start = origin.manual ? DAY_ASK.at : at;
      const step = ask.origin || dest.trip ? undefined : stepOf(placeKey ? `place:${placeKey}` : `to:${dest.venue ?? dest.to}`);
      const answer = await tripAnswer(env, ctx, nowMs, deps, profile, dest, start, places, h12, step);
      return { answer, trip: { key: null, phase: 'idle', goal: dest.trip } };
    }
  }

  const plan = nextTripFor(profile, nowMs, state);
  const unplaced = unplacedLeft(profile, nowMs);
  const lesson = plan || state.away ? undefined : unplaced[0];
  const skipped = state.away ? new Set([...state.skipped, ...unplaced.map(unplacedKey)]) : state.skipped;
  if (isResting(profile, nowMs)) {
    const { minutes } = sgt(nowMs);
    const soonMin = lesson && lesson.arriveByMin - MORNING_LEAD_MIN;
    const isSoon = soonMin !== undefined && soonMin <= minutes;
    if (homeStop && lat !== null && lon !== null && !homeHere && onCampus(lat, lon) && !isSoon) {
      const dest: Dest = { to: homeStop, label: m().home, why: 'home', from: null };
      const answer = await tripAnswer(env, ctx, nowMs, deps, profile, dest, at, places, h12, stepOf('home:evening'));
      const r = day?.trips['home:evening'];
      const shown = { ...answer, warning: lastBusWarning(answer, nowMs) };
      const { phase, changesAt, wakesAt } = await answerPhase(shown, r, at, nowMs);
      return {
        answer: shown,
        trip: { key: 'home:evening', day: restDay(profile, nowMs), phase, rec: r, undo, changesAt, wakesAt },
        lessonMovesMin: soonMin,
      };
    }
    if (lesson) return needsStop(lesson);
    const coming = state.away ? undefined : unplaced.find((u) => u.arriveByMin > minutes);
    const movesMin = plan ? coming?.arriveByMin : (listOnlyEndsMin(profile, nowMs) ?? undefined);
    return idle(restAnswer(profile, nowMs, places, h12, skipped), movesMin);
  }

  const there = reachedNow(profile, nowMs, state, plan);
  if (there) {
    const k = classKey(there);
    const dest: Dest = { to: there.to, label: there.label, why: 'class', from: null, trip: there, fromVenue: null };
    const isHeld = state.held.has(k);
    const answer = isHeld
      ? await tripAnswer(env, ctx, nowMs, deps, profile, dest, heldAt(there, at), places, h12)
      : thereAnswer(nowMs, dest, there, places, h12);
    return { answer, trip: { key: k, phase: 'arrived', undo, arrived: arrivedText(there, isHeld ? answer.stop.name : undefined) } };
  }

  if (!plan) {
    if (lesson) return needsStop(lesson);
    if (homeHere && previousTrip(profile, nowMs, state)) return idle(youreHome(profile, nowMs, homeStop, places, h12, state.skipped));
    const free = freeAnswer(profile, nowMs, places, h12, skipped, state.away);
    const movesMin = classesOn(profile, nowMs).length ? null : listOnlyEndsMin(profile, nowMs);
    return {
      answer: free,
      trip: { key: null, phase: 'idle', undo, ...(state.away ? { away: true } : {}) },
      lessonMovesMin: movesMin ?? undefined,
    };
  }
  if (homeHere && plan.trip.home) {
    const key = classKey(plan.trip);
    return {
      answer: thereAnswer(nowMs, plan, plan.trip, places, h12),
      trip: { key, phase: 'arrived', undo, reached: key, arrived: arrivedText(plan.trip) },
    };
  }
  return journey(plan, classKey(plan.trip));

  async function journey(dest: Dest, key: string): Promise<Planned> {
    const home = dest.why === 'home';
    const step = stepOf(key, true);
    const saved = state.plans?.[key];
    const stored = home ? homePlan(saved, profile.home?.stops ?? [], nowMs) : saved;
    if (home && lat === null && stored?.located && stored.stopCode) {
      dest = { ...dest, from: stored.stopCode, fromVenue: null, fromWalkS: stored.walkS };
    }
    const classAtMs = dest.trip ? classStartMs(dest.trip, nowMs) : null;
    const j = await judgeTrip(
      {
        at,
        stored,
        to: dest.to,
        classAtMs,
        lateUntilMs: dest.trip ? lateUntilMs(dest.trip, nowMs) : null,
        speedMs: paceSpeed(profile.walkPace),
        boardingChoice: (bus) => boardingChoice(nowMs, profile, dest, at, bus, step),
        search: (from) => tripAnswer(env, ctx, nowMs, deps, profile, dest, from, places, h12, step),
      },
      nowMs,
      feedLookups(env, ctx, deps, nowMs),
    );
    const { changesAt, wakesAt } = j;
    let remember = j.remember;

    switch (j.is) {
      case 'there': {
        const hasStarted = classAtMs !== null && nowMs >= classAtMs;
        const answer = hasStarted ? await j.fresh() : thereAnswer(nowMs, dest, dest.trip!, places, h12);
        return {
          answer,
          trip: {
            key,
            phase: 'arrived',
            undo,
            changesAt,
            wakesAt,
            ...(lat !== null && !(hasStarted && dest.trip!.home) ? { reached: key } : {}),
            ...(lat !== null ? { arrived: arrivedText(dest.trip!, hasStarted ? answer.stop.name : undefined) } : {}),
          },
        };
      }
      case 'aboard': {
        const { on } = j;
        const answer =
          on.phase === 'waiting'
            ? changeAnswer(nowMs, dest, on.b, on.live, places, h12, profile)
            : ridingAnswer(nowMs, dest, on.b, places, h12, profile);
        return {
          answer,
          trip: { key, phase: on.phase, undo, plan: on.b, ...(remember === undefined ? {} : { remember }), changesAt, wakesAt },
        };
      }
    }

    const fresh = await j.fresh();
    const { bus } = j;
    const scheduledHomeStop = dest.trip?.place && profile.home?.stops.includes(dest.to);
    if (
      scheduledHomeStop &&
      j.phase === 'heading' &&
      !j.kept &&
      !j.gone &&
      stored?.located &&
      bus?.leave &&
      sameBus(stored, bus) &&
      (bus.leave !== stored.leave || bus.board !== stored.board)
    ) {
      remember = { ...bus, located: true, originMin: stored.originMin };
    }
    if (scheduledHomeStop && remember?.located && remember.walkS && !remember.seen) {
      remember = { ...remember, ...boardingWalk(profile, at, remember, stored) };
    }
    if (lat !== null && scheduledHomeStop && !bus && fresh.foot && fresh.leave && !fresh.leave.svc) {
      remember = changedWalk(profile, dest, at, nowMs, fresh, stored) ?? remember;
    }
    const answer: MeAnswer =
      j.kept && bus
        ? {
            ...fresh,
            ...keptBus(bus, fresh, nowMs, h12),
            ...(bus.missed ? { timing: planTiming(dest, bus, nowMs, h12, profile) } : {}),
            ...(sameBus(bus, planOfLeave(busToCatch(fresh), false, dest.to))
              ? {}
              : stepsPastLeave(bus, fresh.choices, step, nowMs, classAtMs === null ? null : latestArrival(classAtMs))),
          }
        : fresh;
    return {
      answer: home ? { ...answer, warning: lastBusWarning(answer, nowMs) } : answer,
      trip: {
        key,
        phase: j.phase,
        undo,
        goal: dest.trip,
        ...(bus ? { plan: bus } : {}),
        ...(j.gone ? { gone: true } : {}),
        ...(remember === undefined ? {} : { remember }),
        changesAt,
        wakesAt,
      },
    };
  }
}

function feedLookups(env: Env, ctx: ExecutionContext, deps: MeDeps, nowMs: number): Lookups {
  return {
    secondBus: (b) => secondBus(env, ctx, deps, b, nowMs),
    nextArrival: (b) => nextArrival(env, ctx, deps, b, nowMs),
  };
}

function keptBus(b: Plan, fresh: MeAnswer, nowMs: number, h12: boolean): Partial<MeAnswer> {
  const leave = leaveOf(b);
  if (leave) return { leave: { ...leave, stale: true } };
  const { offCode: _offCode, ...bus } = boardingOf(b);
  const end = tripEnd(b);
  const code = b.stopCode ?? '';
  const wait = etaText(Math.max(0, (Date.parse(b.board!) - nowMs) / 1000), 'scheduled');
  const said = [b.stop, end ? m().arriveAt(roughClock(Date.parse(end), false, h12)) : null, m().estimated];
  return {
    label: clampLabel(`${b.svc} · ${wait}`),
    detail: said.filter(Boolean).join(' · '),
    stop: { code, name: indexGraph(busGraph(b)).byCode.get(code)?.name ?? b.stop, confidence: 0.9 },
    quality: 'scheduled',
    departsAt: b.board,
    arriveAt: end,
    ...(fresh.stop.code === code ? {} : { arrivals: [] }),
    ...(fresh.bus ? {} : { alt: null, altBus: null }),
    foot: undefined,
    leave: null,
    boarding: { ...boardingOf(b), stale: true },
    bus: {
      ...bus,
      svc: b.svc,
      stop: b.stop,
      stopCode: code,
      walkS: b.walkS ?? 0,
      rideS: b.rideS ?? 0,
      estimated: true,
    },
  };
}

function arrivalUpdate(
  { profile, day }: Rider,
  state: ReturnType<typeof stateAt>,
  ask: Ask,
  answer: MeAnswer,
  trip: TripView,
  nowMs: number,
): NextUpdate {
  const { lat, lon } = ask.at;
  if (lat === null || lon === null || ask.to || (ask.place && !isHomeShortcut(ask))) return {};
  const update: NextUpdate = {};
  const clearPlan = (key: string) => {
    if (!day?.plans?.[key]) return;
    (update.plans ??= {})[key] = null;
    (update.basis ??= {})[key] = tripRev(day, key);
  };
  const isLate = (key: string) =>
    classesOn(profile, nowMs).some((c) => classKey(c) === key && !c.home && c.arriveByMin <= sgt(nowMs).minutes);
  const reached = (key: string, label?: string, provisional = false) => {
    if (!isLate(key)) clearPlan(key);
    if (state.done.has(key)) return;
    (update.basis ??= {})[key] = tripRev(day, key);
    const items = (update.items ??= []);
    const existing = items.find((i) => i.key === key);
    const rec = { kind: 'arrived' as const, at: nowMs, label, ...(provisional ? { provisional: true as const } : {}) };
    if (existing) existing.rec = rec;
    else items.push({ key, rec });
  };
  const reopen = (key: string) => {
    (update.basis ??= {})[key] = tripRev(day, key);
    (update.items ??= []).push({ key, rec: null });
  };
  for (const key of state.reopened) reopen(key);
  if (trip.reached) reached(trip.reached, answer.dest?.label, true);
  if (!profile.home) return update;
  const prev = previousTrip(profile, nowMs, state);
  const keys = homeKeys(prev);
  const next = nextTripFor(profile, nowMs, state);
  const goingHome = answer.dest?.why === 'home' || (next?.trip.home && trip.key === classKey(next.trip));
  const inResidence = atHome(lat, lon, profile.home.stops);
  if (!inResidence && !(goingHome && answer.arrived)) {
    if (goingHome && !answer.arrived) for (const key of keys) if (state.done.has(key)) reopen(key);
    if (ask.place === HOME_PLACE && next) {
      const key = classKey(next.trip);
      const old = state.plans?.[key];
      let origin: Plan | undefined;
      if (trip.plan?.located && trip.plan.stopCode) {
        const newOrigin = next.trip.home && (old?.walkAllS !== undefined || old?.stopCode !== trip.plan.stopCode);
        if (state.reopened.includes(key) || newOrigin) {
          origin = originOnly(trip.plan);
          if (next.trip.home && origin.walkS) origin = { ...origin, ...boardingWalk(profile, ask.at, trip.plan) };
        }
      } else if (next.trip.home && answer.foot && !answer.departsAt && !answer.arrived) {
        origin = changedWalk(profile, next, ask.at, nowMs, answer, old);
      }
      if (origin) {
        (update.basis ??= {})[key] = tripRev(day, key);
        (update.plans ??= {})[key] = { ...origin, originMin: sgt(nowMs).minutes };
      }
    }
    return update;
  }
  clearPlan(HOME_TRIP);
  if (ask.place === HOME_PLACE) {
    if (next?.trip.home) reached(classKey(next.trip), next.label, true);
    else if (next) {
      const key = classKey(next.trip);
      const old = state.plans?.[key];
      const sameOrigin = inResidence
        ? old?.homeWalkMin !== undefined && old.stopCode === profile.home.stops[0]
        : old?.located && old.walkS === 0 && old.stopCode === answer.stop.code;
      if (!sameOrigin && (!inResidence || !homeAfter(prev, state) || old?.located)) {
        (update.plans ??= {})[key] = inResidence
          ? null
          : {
              located: true,
              stopCode: answer.stop.code,
              stop: answer.stop.name,
              walkS: 0,
              originMin: sgt(nowMs).minutes,
              board: null,
              svc: '',
              arrive: null,
            };
        (update.basis ??= {})[key] = tripRev(day, key);
      }
    }
  }
  if ((ask.place === HOME_PLACE || goingHome || (prev && sgt(nowMs).minutes >= endOf(prev))) && !homeAfter(prev, state))
    reached(keys[0], 'Home');
  return update;
}
