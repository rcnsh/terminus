import type { Env, FeedState, Leave, MeAnswer, PlaceChip, ResolveInput, StopArrivals, Why } from '../types.ts';
import type { MeDeps } from './answer.ts';
import {
  MAX_VENUE_WALK_S,
  HOME_BY_MIN,
  LATE_GRACE_MIN,
  endOf,
  type NextTrip,
  type Profile,
  classKey,
  classStartMs,
  classesOn,
  isResting,
  PROFILE_LIMITS,
  nextClass,
  nextTripFor,
  planChangesAt,
  restsAtMs,
  reachedEarly,
  restDetail,
  restLabel,
  timingFor,
  upcomingClass,
} from '../timetable/profile.ts';
import { type TimetableClass, venueAt, venueLabel, venueStops, venueToStop } from '../timetable/nusmods.ts';
import { candidateStops, indexGraph, likelyTripS, nearStopWalks, wholeWalk } from './resolve.ts';
import { serviceEndsAt } from './hours.ts';
import { feedFor } from './departures.ts';
import { GRAPH, GRAPH_PUBLIC } from './graph.ts';
import { DEFAULT_HEADWAY_S, WALK, sgt } from '../config.ts';
import { haversineM } from '../geo.ts';
import { clockAt, clockMin, slackText } from '../clock.ts';
import { blankAnswer, busToCatch, clampLabel, etaText, isoSeconds, mins, shortStop } from './format.ts';
import { landmark, targetStops } from './landmarks.ts';
import { atHome } from './residences.ts';
import { searchWalk } from './search-walk.ts';
import { walkLeave } from './leave.ts';
import { paceSpeed } from './walk.ts';
import { type Coords, coordsFrom } from '../http.ts';
import { type TripView, cardFor, saysQuality } from './card.ts';
import {
  type Plan,
  type DayRecord,
  type TripUpdate,
  boardingOf,
  busGraph,
  dayState,
  endOfDayMs,
  isHomeKey,
  leaveOf,
  needsWatch,
  offStop,
  tripEnd,
  tripRev,
} from './trip.ts';
import { type At, type Lookups, answerPhase, lastKnown, movedTo, secondLeavesMs } from './phase.ts';
import { SAME_BUS_MS, planOfLeave, sameBus } from './plan.ts';
import { judgeTrip } from './judge.ts';
import { stepsPastLeave } from './step.ts';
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
  venue?: string | null;
}

const destOf = (d: Dest): NonNullable<MeAnswer['dest']> => ({
  to: d.to,
  label: d.label,
  why: d.why,
  ...(d.trip?.place ? { place: true as const } : {}),
});

const homeKey = (plan: Pick<NextTrip, 'why' | 'lastEndMin' | 'from'>) =>
  plan.why === 'home' ? `home:${plan.lastEndMin}` : `gap-home:${plan.from}`;

export interface Planned {
  answer: MeAnswer;
  trip: TripView;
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
  const minutes = sgt(nowMs).minutes;
  const recent = classesOn(profile, nowMs)
    .reverse()
    .find((c) => !state.skipped.has(classKey(c)) && (state.done.has(classKey(c)) || c.arriveByMin + LATE_GRACE_MIN <= minutes));
  if (!recent) return home;
  const start = classStartMs(recent, nowMs);
  let expected = false;
  for (const key of [`home:${endOf(recent)}`, `gap-home:${recent.to}`]) {
    const rec = day?.trips[key];
    if (rec?.kind === 'arrived' && rec.at >= start) return home;
    const plan = day?.plans?.[key];
    const end = plan && tripEnd(plan);
    if (!end || Date.parse(end) < start) continue;
    const back = state.homeBy.get(key);
    if (back === undefined) continue;
    if (back <= nowMs) return home;
    expected = true;
  }
  if (!expected && minutes >= endOf(recent) + HOME_BY_MIN) return home;
  return { from: recent.to, fromVenue: recent.venue || null, fromHome: false };
}

export function searchFrom(rider: Rider, ask: Ask, nowMs: number): string | null {
  if (ask.at.lat !== null) return m().currentLocation;
  const { from, fromVenue } = automaticOrigin(rider, nowMs);
  return fromVenue || (from && resolveTo(from)?.label) || null;
}

function favourite(profile: Profile, key: string) {
  if (key === '_home') return profile.home && { to: profile.home.stops[0], label: m().home, toHome: true };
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
  const hadClasses = classesOn(profile, nowMs).length > 0;
  const noneScheduled = !profile.trips.length && !profile.manual.length && !profile.usual.length && !profile.once.length;
  const pending = noneScheduled && profile.unresolved.some((u) => !u.skipped);
  const empty = noneScheduled && !profile.unresolved.length;
  const label = away
    ? m().notOnCampus
    : pending
      ? m().chooseStops
      : empty
        ? m().noTimetableYet
        : hadClasses
          ? m().noMoreClassesToday
          : m().noClassesToday;
  const detail = pending ? m().chooseStopsHint : empty ? m().addTimetableHint : restDetail(profile, nowMs, h12, skipped);
  return {
    ...blankAnswer(nowMs, label, detail),
    quality: 'ended',
    mode: 'free',
    dest: null,
    places,
    upcoming: empty ? null : upcoming(profile, nowMs, h12, skipped),
  };
}

function restAnswer(profile: Profile, nowMs: number, places: PlaceChip[], h12: boolean): MeAnswer {
  return {
    ...blankAnswer(nowMs, restLabel(profile, nowMs, h12), restDetail(profile, nowMs, h12)),
    quality: 'ended',
    mode: 'rest',
    dest: null,
    places,
    upcoming: upcoming(profile, nowMs, h12),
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

function endWalks(dest: Dest, speed: number) {
  const venue = dest.trip?.venue || dest.venue;
  const room = venue ? venueStops(venue) : null;
  const venueM = room ? room.walkM[room.to] : 0;
  const venueWalkS = Math.round((venueM || targetStops(dest.to).walkM) / speed);
  const endWalkS = venueWalkS <= MAX_VENUE_WALK_S ? venueWalkS : 0;
  const lm = venueM ? null : landmark(dest.to);
  const several = room && room.also.length && endWalkS ? room.walkM : lm && Object.keys(lm.stops).length > 1 ? lm.stops : null;
  const homeTrip = dest.toHome || dest.why === 'home' || dest.why === 'gap-home';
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
  const walks = endWalks(dest, speed);
  const { room, venueM, venueWalkS, endWalkS, endWalkByStopS } = walks;
  const target = room && venueM ? { to: room.to, also: room.also } : targetStops(dest.to);
  const origin = lat === null ? originOf(dest, homeStop, profile.homeWalkMin, speed) : null;
  const homeTrip = dest.toHome || dest.why === 'home' || dest.why === 'gap-home';
  const input: ResolveInput = {
    lat,
    lon,
    to: target.to,
    toAlso: homeTrip ? (profile.home?.stops ?? []).filter((s) => s !== target.to) : target.also,
    originCode: origin?.code ?? null,
    ...(origin?.also.length ? { originAlso: origin.also, originWalkByStopS: origin.walkByStopS } : {}),
    preferStops: lat === null && dest.fromHome === false ? [] : (profile.home?.stops ?? []),
    originWalkS: origin?.walkS ?? 0,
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
  if (at.lat === null && !dest.from) {
    return {
      ...(dest.why === 'place'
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
    const { s, stop, name, target } = walk;
    const duration = mins(Math.max(45, s));
    const arriveAt = isoSeconds(nowMs + s * 1000);
    return {
      ...blankAnswer(nowMs, m().walkLabel(duration), m().isAWalk(name, duration)),
      mode: 'trip',
      quality: 'ended',
      stop: { code: stop.code, name: stop.name, confidence: 1 },
      foot: { s, why: null },
      walkTarget: target,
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
  const answer = await deps.answerFor(env, ctx, input, dest.label, nowMs);
  const offWalkS = offWalk(walks, busToCatch(answer)?.toCode);
  const onFoot = answer.foot && venueWalkS <= MAX_VENUE_WALK_S ? isoSeconds(nowMs + answer.foot.s * 1000) : null;
  const timing = !dest.trip
    ? null
    : onFoot
      ? timingFor(onFoot, dest.trip, 0, nowMs, h12)
      : timingFor(answer.arriveAt, dest.trip, offWalkS ?? venueWalkS, nowMs, h12, answer.bus?.estimated === true);
  const endWalkSOff = offWalkS ?? endWalkS;
  const endWalk = endWalkSOff > 0 ? { endWalk: { s: endWalkSOff, inLeave: input.arriveBy != null } } : {};
  return { ...answer, mode: 'trip', dest: destOf(dest), timing, places, ...endWalk };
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
  const walks = endWalks(dest, paceSpeed(profile.walkPace));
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

export async function planned(env: Env, ctx: ExecutionContext, deps: MeDeps, rider: Rider, ask: Ask, nowMs: number): Promise<Planned> {
  const { profile, day } = rider;
  const p = await plannedTrip(env, ctx, deps, rider, ask, nowMs);
  const trip: TripView = {
    ...p.trip,
    ...reachedOf(ask, nowMs, profile, day, p),
  };
  return { answer: p.answer, trip };
}

export type NextUpdate = Omit<TripUpdate, 'date' | 'deleteAt'>;

export async function nextFor(env: Env, ctx: ExecutionContext, deps: MeDeps, rider: Rider, ask: Ask, nowMs: number) {
  const { userId, profile, day } = rider;
  const { answer, trip } = await planned(env, ctx, deps, rider, ask, nowMs);
  const update: NextUpdate = {};
  if (trip.reached) {
    const label = isHomeKey(trip.reached) ? 'Home' : (answer.dest?.label ?? undefined);
    update.items = [{ key: trip.reached, rec: { kind: 'arrived', at: nowMs, label } }];
  }
  if (trip.remember !== undefined && trip.key) {
    update.plans = { [trip.key]: trip.remember };
    update.basis = { [trip.key]: tripRev(day, trip.key) };
  }
  const isPlan = !ask.place && !ask.to;
  const planMoves = isPlan ? planChangesAt(profile, nowMs) : null;
  const full: MeAnswer = planMoves !== null ? { ...answer, refreshAt: isoSeconds(planMoves) } : answer;
  const downSince = saysQuality(full) ? await feedDownSince(env, nowMs) : null;
  const card = cardFor(full, hour12(ask.h12, profile), trip, downSince, nowMs);
  const stored = trip.key ? day?.plans?.[trip.key] : undefined;
  const becameLive = stored?.estimated && !trip.remember?.estimated;
  const isRetimed = (stored?.missed || (stored?.located && !becameLive)) && sameBus(stored, trip.remember);
  const fromHere = ask.at.lat !== null && !isRetimed && !trip.remember?.seen && trip.remember?.located === true;
  const phaseWake = fromHere ? nowMs : (trip.wakesAt?.at ?? null);
  const wakeAt = phaseWake ?? (trip.key !== null ? planMoves : null);
  if (wakeAt !== null && pushEnabled(env) && needsWatch(day, wakeAt, nowMs) && classesOn(profile, nowMs).length) {
    update.watch = { userId, at: wakeAt };
  }
  const {
    walkTarget: _walkTarget,
    endWalk: _endWalk,
    upcoming: _upcoming,
    beforeClass: _beforeClass,
    boarding: _boarding,
    boardBy: _boardBy,
    ...shown
  } = full;
  return { body: { ...shown, walkSpeedMs: paceSpeed(profile.walkPace), card }, trip, update, wakeAt };
}

async function plannedTrip(env: Env, ctx: ExecutionContext, deps: MeDeps, rider: Rider, ask: Ask, nowMs: number): Promise<Planned> {
  const { profile, day } = rider;
  const at = ask.at;
  const { lat, lon } = at;
  const h12 = hour12(ask.h12, profile);
  const homeStop = profile.home?.stops[0] ?? null;
  const places: PlaceChip[] = profile.places.map(({ key, label }) => ({ key, label }));
  const undo = undoOf(day, nowMs);
  const idle = (answer: MeAnswer): Planned => ({ answer, trip: { key: null, phase: 'idle', undo } });
  const stepOf = (key: string) => ({ trip: key, target: day?.steps?.[key] ?? null });

  const placeKey = ask.place;
  const toRaw = ask.to;
  if (placeKey || toRaw) {
    const adjusted = ask.origin || ask.arriveByMin !== undefined;
    const target = placeKey ? (placeKey === '_home' && !adjusted ? null : favourite(profile, placeKey)) : resolveTo(toRaw!);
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
      const step = ask.origin || dest.trip ? undefined : stepOf(placeKey ? `place:${placeKey}` : `to:${dest.to}`);
      const answer = await tripAnswer(env, ctx, nowMs, deps, profile, dest, start, places, h12, step);
      return { answer, trip: { key: null, phase: 'idle' } };
    }
  }

  const homeHere = atHome(lat, lon, profile.home?.stops ?? []);
  if (isResting(profile, nowMs)) {
    if (homeStop && lat !== null && lon !== null && !homeHere && onCampus(lat, lon)) {
      const dest: Dest = { to: homeStop, label: m().home, why: 'home', from: null };
      const answer = await tripAnswer(env, ctx, nowMs, deps, profile, dest, at, places, h12, stepOf('home:evening'));
      const r = day?.trips['home:evening'];
      const shown = { ...answer, warning: lastBusWarning(answer, nowMs) };
      const { phase, changesAt, wakesAt } = await answerPhase(shown, r, at, nowMs);
      return { answer: shown, trip: { key: 'home:evening', phase, rec: r, undo, changesAt, wakesAt } };
    }
    return idle(restAnswer(profile, nowMs, places, h12));
  }

  const state = dayState(day);
  const plan = nextTripFor(profile, nowMs, state);
  if (!plan) {
    const free = freeAnswer(profile, nowMs, places, h12, state.skipped, state.away);
    return { answer: free, trip: { key: null, phase: 'idle', undo, ...(state.away ? { away: true } : {}) } };
  }

  const early = reachedEarly(profile, nowMs, state.done);
  if (early) {
    const k = classKey(early);
    const there: Dest = { to: early.to, label: early.label, why: 'class', from: null, trip: early, fromVenue: null };
    return {
      answer: thereAnswer(nowMs, there, early, places, h12),
      trip: { key: k, phase: 'arrived', undo },
    };
  }

  let dest: Dest = { to: plan.to, label: plan.label, why: plan.why, from: plan.from, trip: plan.trip, fromVenue: plan.fromVenue };
  let key = plan.trip ? classKey(plan.trip) : homeKey(plan);

  if (plan.why === 'home' || plan.why === 'gap-home') {
    if (homeHere || state.done.has(key)) {
      const next = nextClass(profile, nowMs, state.skipped);
      if (plan.why !== 'gap-home' || next?.daysAhead !== 0) return idle(youreHome(profile, nowMs, homeStop, places, h12, state.skipped));
      dest = { to: next.trip.to, label: next.trip.label, why: 'class', from: homeStop, trip: next.trip, fromVenue: null };
      key = classKey(next.trip);
    }
  }

  const home = dest.why === 'home' || dest.why === 'gap-home';
  const j = await judgeTrip(
    {
      at,
      stored: day?.plans?.[key],
      to: dest.to,
      classAtMs: dest.trip ? classStartMs(dest.trip, nowMs) : null,
      home:
        dest.why === 'home' && plan.lastEndMin !== undefined
          ? {
              lastEndMs: endOfDayMs(nowMs) - 86_400_000 + plan.lastEndMin * 60_000,
              ...(state.homeBy.has(key) ? { homeBy: state.homeBy.get(key)! } : {}),
              restsMs: restsAtMs(profile, nowMs),
            }
          : null,
      speedMs: paceSpeed(profile.walkPace),
      boardingChoice: (bus) => boardingChoice(nowMs, profile, dest, at, bus, stepOf(key)),
      search: (from) => tripAnswer(env, ctx, nowMs, deps, profile, dest, from, places, h12, stepOf(key)),
    },
    nowMs,
    feedLookups(env, ctx, deps, nowMs),
  );
  const { changesAt, wakesAt } = j;
  const remember = j.remember === undefined ? {} : { remember: j.remember };

  switch (j.is) {
    case 'home':
      return idle(youreHome(profile, nowMs, homeStop, places, h12, state.skipped));
    case 'there':
      return {
        answer: thereAnswer(nowMs, dest, dest.trip!, places, h12),
        trip: { key, phase: 'arrived', undo, changesAt, wakesAt },
      };
    case 'aboard': {
      const { on } = j;
      const answer =
        on.phase === 'waiting'
          ? changeAnswer(nowMs, dest, on.b, on.live, places, h12, profile)
          : ridingAnswer(nowMs, dest, on.b, places, h12, profile);
      return { answer, trip: { key, phase: on.phase, undo, plan: on.b, ...remember, changesAt, wakesAt } };
    }
  }

  const fresh = await j.fresh();
  const { bus } = j;
  const answer: MeAnswer =
    j.kept && bus
      ? {
          ...fresh,
          ...keptBus(bus, fresh, nowMs, h12),
          ...(bus.missed ? { timing: planTiming(dest, bus, nowMs, h12, profile) } : {}),
          steps: sameBus(bus, planOfLeave(busToCatch(fresh), false, dest.to))
            ? fresh.steps
            : stepsPastLeave(bus, busToCatch(fresh), fresh.steps?.moved ?? false, key, nowMs),
        }
      : fresh;
  return {
    answer: home ? { ...answer, warning: lastBusWarning(answer, nowMs) } : answer,
    trip: { key, phase: j.phase, undo, ...(bus ? { plan: bus } : {}), ...(j.gone ? { gone: true } : {}), ...remember, changesAt, wakesAt },
  };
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

function reachedOf(ask: Ask, nowMs: number, profile: Profile, day: DayRecord | null, p: Planned): { reached?: string } {
  const { lat, lon } = ask.at;
  if (lat === null || lon === null) return {};
  const key = p.trip.key;
  const state = dayState(day);
  if (key && p.trip.phase === 'arrived' && p.answer.arrived) return state.done.has(key) || state.skipped.has(key) ? {} : { reached: key };
  if (ask.place || ask.to || isResting(profile, nowMs)) return {};
  if (!atHome(lat, lon, profile.home?.stops ?? [])) return {};
  const plan = nextTripFor(profile, nowMs, state);
  if (!plan || (plan.why !== 'home' && plan.why !== 'gap-home')) return {};
  const home = homeKey(plan);
  return state.done.has(home) ? {} : { reached: home };
}
