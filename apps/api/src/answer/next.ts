import type { Env, FeedState, Leave, MeAnswer, PlaceChip, ResolveInput, StopArrivals, Why } from '../types.ts';
import type { MeDeps } from './answer.ts';
import {
  MAX_VENUE_WALK_S,
  type NextTrip,
  type Profile,
  classKey,
  classStartMs,
  classesOn,
  endOf,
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
import { indexGraph, nearStopWalks } from './resolve.ts';
import { serviceEndsAt } from './hours.ts';
import { feedFor } from './departures.ts';
import { GRAPH } from './graph.ts';
import { haversineM } from '../geo.ts';
import { clockAt, clockMin, slackText } from '../clock.ts';
import { sgt } from '../config.ts';
import { blankAnswer, busToCatch, clampLabel, etaText, isoSeconds, shortStop } from './format.ts';
import { landmark, targetStops } from './landmarks.ts';
import { atHome } from './residences.ts';
import { footM, paceSpeed } from './walk.ts';
import { type Coords, coordsFrom } from '../http.ts';
import { type TripView, cardFor, saysQuality } from './card.ts';
import type { TripPrefs } from '../accounts/outcomes.ts';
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
import {
  AT_STOP_M,
  type Aboard,
  type At,
  type Lookups,
  type OnBus,
  type TripIn,
  type TripPlan,
  answerPhase,
  phaseOf,
  rideNow,
  secondLeavesMs,
  tripPhase,
} from './phase.ts';
import { SAME_BUS_MS, choosePlan, planOfLeave, sameBus } from './plan.ts';
import { stepsPastLeave } from './step.ts';
import { m } from '../i18n.ts';
import { feedDownSince } from '../ops/monitor.ts';
import { pushEnabled } from '../push/push.ts';

export const hour12 = (clientH12: boolean, profile?: Pick<Profile, 'clock'>) =>
  profile?.clock === '12' ? true : profile?.clock === '24' ? false : clientH12;

export interface Ask {
  at: Coords;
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
  prefs: TripPrefs;
}

export const ON_CAMPUS_M = 500;
export const LAST_BUS_WARN_MS = 45 * 60_000;
export const UNDO_MS = 10 * 60_000;

interface Dest {
  to: string;
  label: string;
  why: Why;
  from: string | null;
  trip?: TimetableClass | null;
  fromVenue?: string | null;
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
  const empty = !profile.trips.length && !profile.manual.length && !profile.usual.length && !profile.once.length;
  const label = away ? m().notOnCampus : empty ? m().noTimetableYet : hadClasses ? m().noMoreClassesToday : m().noClassesToday;
  const detail = empty ? m().addTimetableHint : restDetail(profile, nowMs, h12, skipped);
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
  dest: { from: string | null; fromVenue?: string | null },
  homeStop: string | null,
  homeWalkMin: number,
  speed: number,
): { code: string | null; also: string[]; walkS: number; walkByStopS?: Record<string, number> } {
  const room = dest.fromVenue ? venueStops(dest.fromVenue) : null;
  if (room) {
    const walks = Object.entries(room.walkM)
      .map(([code, m]) => [code, Math.round(m / speed)] as const)
      .filter(([, s]) => s <= MAX_VENUE_WALK_S);
    if (!walks.length) return { code: room.to, also: [], walkS: 0 };
    const walkByStopS = Object.fromEntries(walks);
    return { code: walks[0][0], also: walks.slice(1).map(([code]) => code), walkS: walks[0][1], walkByStopS };
  }
  const code = dest.from ? targetStops(dest.from).to : null;
  if (dest.fromVenue) return { code, also: [], walkS: 0 };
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
  const homeTrip = dest.why === 'home' || dest.why === 'gap-home';
  const near = !room && !lm && !homeTrip ? nearStopWalks(GRAPH, dest.to, speed) : undefined;
  const endWalkByStopS = several
    ? acrossTheRoad(Object.fromEntries(Object.entries(several).map(([code, m]) => [code, Math.round(m / speed)])))
    : near;
  const walkByStopS = lm ? undefined : endWalkByStopS;
  return { room, venueM, venueWalkS, endWalkS, endWalkByStopS, walkByStopS };
}

const offWalk = (walks: { walkByStopS?: Record<string, number> }, offCode: string | undefined): number | null =>
  walks.walkByStopS?.[offCode ?? ''] || null;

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
  oneEarlier = false,
  step?: ResolveInput['step'],
): Promise<MeAnswer> {
  const { lat, lon } = at;
  const speed = paceSpeed(profile.walkPace);
  const homeStop = profile.home?.stops[0] ?? null;
  if (lat === null && !dest.from) {
    return {
      ...blankAnswer(nowMs, m().addHomeStop, m().addHomeStopHint),
      mode: 'trip',
      dest: destOf(dest),
      places,
    };
  }
  const venue = dest.trip?.venue || dest.venue;
  const walks = endWalks(dest, speed);
  const { room, venueM, venueWalkS, endWalkS, endWalkByStopS } = walks;
  const target = room && venueM ? { to: room.to, also: room.also } : targetStops(dest.to);
  const origin = lat === null ? originOf(dest, homeStop, profile.homeWalkMin, speed) : null;
  const homeTrip = dest.why === 'home' || dest.why === 'gap-home';
  const input: ResolveInput = {
    lat,
    lon,
    to: target.to,
    toAlso: homeTrip ? (profile.home?.stops ?? []).filter((s) => s !== target.to) : target.also,
    originCode: origin?.code ?? null,
    ...(origin?.also.length ? { originAlso: origin.also, originWalkByStopS: origin.walkByStopS } : {}),
    preferStops: profile.home?.stops ?? [],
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
            fullBusMargin: profile.fullBusMargin,
            ...(oneEarlier ? { oneEarlier } : {}),
          }
        : null,
    endWalkS,
    ...(endWalkByStopS ? { endWalkByStopS } : {}),
    destAt: venue ? venueAt(venue) : null,
    ...(profile.publicBuses ? { publicBuses: true } : {}),
    ...(step ? { step } : {}),
  };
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

export async function liveArrival(env: Env, ctx: ExecutionContext, deps: MeDeps, b: Plan, nowMs: number): Promise<string | null> {
  if (!b.plate || !b.alightCode) return null;
  const sa = await rideStopArrivals(env, ctx, deps, b, nowMs);
  const feed = rideFeed(sa, b);
  if (!sa || !feed) return null;
  const etas = sa.arrivals.filter((x) => x.plate === b.plate && x.svc === rideSvc(b) && x.etaS !== null).map((x) => x.etaS!);
  if (!etas.length) return null;
  return isoSeconds(feed.fetchedAt + Math.min(...etas) * 1000);
}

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

function ridingAnswer(nowMs: number, dest: Dest, b: Plan, live: boolean, places: PlaceChip[], h12: boolean, profile: Profile): MeAnswer {
  const end = tripEnd(b);
  const endMs = end ? Date.parse(end) : null;
  const c = b.change;
  const endLive = live && !c;
  const parts: string[] = [];
  if (c) {
    const from = offStop(b) ?? c.stop;
    const reach = b.arrive ? Date.parse(b.arrive) : null;
    parts.push(reach !== null ? m().changeCapAt(from, roughClock(reach, live, h12), c.svc) : m().changeCapTo(from, c.svc));
    if (endMs !== null) parts.push(m().arriveAt(roughClock(endMs, false, h12)));
  } else {
    parts.push(m().offAtCap(offStop(b) ?? dest.label));
    if (endMs !== null) parts.push(m().arriveAt(roughClock(endMs, live, h12)));
  }
  const { timing, words } = classTiming(dest, end, endLive, nowMs, h12, profile, (c ?? b).alightCode);
  if (words) parts.push(words);
  return {
    ...blankAnswer(nowMs, m().onThe(b.svc), parts.join(' · ')),
    quality: live ? 'live' : 'scheduled',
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
  if (words) parts.push(words);
  const stop = indexGraph(GRAPH).byCode.get(c.stopCode ?? '');
  return {
    ...blankAnswer(nowMs, `${c.svc} · ${wait}`, parts.join(' · ')),
    stop: { code: c.stopCode ?? '', name: stop?.name ?? c.stop, confidence: 0.9 },
    quality: live ? 'live' : 'scheduled',
    departsAt: c.board,
    arriveAt: end ?? undefined,
    leave: changeLeave(c, boardMs, live),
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
  const times =
    feed && sa ? sa.arrivals.filter((x) => x.svc === rideSvc(c) && x.etaS !== null).map((x) => feed.fetchedAt + x.etaS! * 1000) : [];
  const latest = secondLeavesMs(c)!;
  const same = c.estimated
    ? times.filter((t) => t >= planned - SAME_BUS_MS && t <= latest).sort((x, y) => x - y)[0]
    : times.filter((t) => Math.abs(t - planned) <= SAME_BUS_MS).sort((x, y) => Math.abs(x - planned) - Math.abs(y - planned))[0];
  if (same === undefined) return { change: c, live: false };
  const shift = same - planned;
  const { estimated: _guess, ...rest } = c;
  return {
    change: { ...rest, board: isoSeconds(same), ...(c.arrive ? { arrive: isoSeconds(Date.parse(c.arrive) + shift) } : {}) },
    live: true,
  };
}

function thereAnswer(
  profile: Profile,
  nowMs: number,
  dest: Dest,
  places: PlaceChip[],
  h12: boolean,
  skipped?: ReadonlySet<string>,
): MeAnswer {
  const next = nextClass(profile, nowMs);
  const end = dest.trip?.endMin !== undefined ? endOf(dest.trip) : undefined;
  const early = dest.trip && sgt(nowMs).minutes < dest.trip.arriveByMin;
  const place = !dest.trip || dest.trip.place;
  const label = clampLabel(early ? m().youreThere : place ? m().atPlace(dest.label) : m().inClass(dest.trip!.label));
  const when = early
    ? place
      ? m().atPlace(dest.label)
      : m().startsAt(dest.trip!.label, clockMin(dest.trip!.arriveByMin, h12))
    : end
      ? m().till(dest.trip?.nusmods ? m().approx(clockMin(end, h12)) : clockMin(end, h12))
      : null;
  const detail = [when, !early && next ? restDetail(profile, nowMs, h12, skipped) : null].filter(Boolean).join(' · ');
  return {
    ...blankAnswer(nowMs, label, detail || m().youreThere),
    quality: 'live',
    arrived: true,
    ...(early && !place ? { beforeClass: true as const } : {}),
    leave: null,
    mode: 'trip',
    dest: destOf(dest),
    places,
  };
}

export async function planned(env: Env, ctx: ExecutionContext, deps: MeDeps, rider: Rider, ask: Ask, nowMs: number): Promise<Planned> {
  const { profile, day, prefs } = rider;
  const p = await plannedTrip(env, ctx, deps, rider, ask, nowMs);
  const trip: TripView = {
    ...p.trip,
    ...reachedOf(ask, nowMs, profile, day, p),
    remind: !(p.trip.key && prefs.quiet.has(p.trip.key)),
    suggestion: p.trip.phase === 'idle' || p.trip.phase === 'arrived' ? prefs.suggestion : null,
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
    const onBus = day?.trips[trip.reached]?.kind === 'boarded' ? day.trips[trip.reached].boarded : undefined;
    update.items = [{ key: trip.reached, rec: { kind: 'arrived', at: nowMs, label, ...(onBus ? { boarded: onBus } : {}) } }];
  }
  const plan = trip.seenOn ?? (trip.planChanged ? trip.plan : null);
  if (plan && trip.key && (trip.phase !== 'idle' || plan.located)) update.plans = { [trip.key]: plan };
  else if (trip.planDropped && trip.key) update.plans = { [trip.key]: null };
  if (update.plans && trip.key) update.basis = { [trip.key]: tripRev(day, trip.key) };
  const isPlan = !ask.place && !ask.to;
  const planMoves = isPlan ? planChangesAt(profile, nowMs) : null;
  const full: MeAnswer = planMoves !== null ? { ...answer, refreshAt: isoSeconds(planMoves) } : answer;
  const downSince = saysQuality(full) ? await feedDownSince(env, nowMs) : null;
  const card = cardFor(full, hour12(ask.h12, profile), trip, downSince, nowMs);
  const fromHere = !trip.seenOn && trip.key !== null && update.plans?.[trip.key]?.located === true;
  const phaseWake = fromHere ? nowMs : (trip.wakesAt?.at ?? null);
  const wakeAt = phaseWake ?? (trip.key !== null ? planMoves : null);
  if (wakeAt !== null && pushEnabled(env) && needsWatch(day, wakeAt, nowMs) && classesOn(profile, nowMs).length) {
    update.watch = { userId, at: wakeAt };
  }
  const { endWalk: _endWalk, upcoming: _upcoming, beforeClass: _beforeClass, boarding: _boarding, boardBy: _boardBy, ...shown } = full;
  return { body: { ...shown, walkSpeedMs: paceSpeed(profile.walkPace), card }, trip, update, wakeAt };
}

async function plannedTrip(env: Env, ctx: ExecutionContext, deps: MeDeps, rider: Rider, ask: Ask, nowMs: number): Promise<Planned> {
  const { profile, day, prefs } = rider;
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
    let dest: Dest | null = null;
    if (placeKey) {
      const pl = profile.places.find((p) => p.key === placeKey);
      if (pl) dest = { to: pl.to, label: pl.label, why: 'place', from: homeStop };
    } else {
      const r = resolveTo(toRaw!);
      if (r) dest = { ...r, why: 'place', from: homeStop };
    }
    const stepKey = placeKey ? `place:${placeKey}` : `to:${dest?.to}`;
    if (dest) return idle(await tripAnswer(env, ctx, nowMs, deps, profile, dest, at, places, h12, false, stepOf(stepKey)));
  }

  const homeHere = atHome(lat, lon, profile.home?.stops ?? []);
  if (isResting(profile, nowMs)) {
    if (homeStop && lat !== null && lon !== null && !homeHere && onCampus(lat, lon)) {
      const dest: Dest = { to: homeStop, label: m().home, why: 'home', from: null };
      const answer = await tripAnswer(env, ctx, nowMs, deps, profile, dest, at, places, h12, false, stepOf('home:evening'));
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
      answer: thereAnswer(profile, nowMs, there, places, h12, state.skipped),
      trip: { key: k, phase: 'arrived', rec: day?.trips[k], undo },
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

  const rec = day?.trips[key];
  const home = dest.why === 'home' || dest.why === 'gap-home';
  const located = lat !== null && lon !== null;
  const planning = async (): Promise<TripPlan & { save?: boolean; drop?: boolean }> => {
    const fresh = await tripAnswer(env, ctx, nowMs, deps, profile, dest, at, places, h12, prefs.earlier.has(key), stepOf(key));
    const stored = day?.plans?.[key];
    const made = planOfLeave(busToCatch(fresh), located, dest.to);
    const itsStop = stored?.stopCode ? indexGraph(busGraph(stored)).byCode.get(stored.stopCode) : undefined;
    const atItsStop = located && itsStop !== undefined && haversineM(lat!, lon!, itsStop.lat, itsStop.lon) <= AT_STOP_M;
    const walkToItsStopS = located && itsStop ? footM(lat!, lon!, itsStop) / paceSpeed(profile.walkPace) : null;
    const { bus, save, drop } = choosePlan({
      stored,
      made,
      located,
      atItsStop,
      walkToItsStopS,
      classAtMs: dest.trip ? classStartMs(dest.trip, nowMs) : null,
      nowMs,
    });
    const kept = bus && bus !== made && rec?.kind !== 'missed' && (bus.leave || atItsStop);
    const answer: MeAnswer = kept
      ? {
          ...fresh,
          ...keptBus(bus, fresh, nowMs, h12),
          steps: sameBus(bus, made) ? fresh.steps : stepsPastLeave(bus, busToCatch(fresh), fresh.steps?.moved ?? false, key, nowMs),
        }
      : fresh;
    return { fresh, answer, bus, save, drop };
  };
  let plannedOnce: ReturnType<typeof planning> | undefined;
  const planned = () => (plannedOnce ??= planning());
  const trip: TripIn = {
    at,
    rec,
    home:
      dest.why === 'home' && plan.lastEndMin !== undefined
        ? {
            lastEndMs: endOfDayMs(nowMs) - 86_400_000 + plan.lastEndMin * 60_000,
            ...(state.homeBy.has(key) ? { homeBy: state.homeBy.get(key)! } : {}),
            restsMs: restsAtMs(profile, nowMs),
          }
        : null,
    classAtMs: dest.why === 'class' && dest.trip ? classStartMs(dest.trip, nowMs) : null,
    planned,
  };
  const { verdict: v, changesAt, wakesAt } = await tripPhase(trip, nowMs, feedLookups(env, ctx, deps, nowMs));
  const aboard = (on: Aboard) =>
    on.phase === 'waiting'
      ? changeAnswer(nowMs, dest, on.b, on.live, places, h12, profile)
      : ridingAnswer(nowMs, dest, on.b, on.live, places, h12, profile);

  switch (v.kind) {
    case 'home':
      return idle(youreHome(profile, nowMs, homeStop, places, h12, state.skipped));
    case 'aboard': {
      const on = v.on;
      if (on === 'missed')
        return {
          answer: await tripAnswer(env, ctx, nowMs, deps, profile, dest, at, places, h12),
          trip: { key, phase: 'missed', rec, undo, changesAt, wakesAt },
        };
      if (on) return { answer: aboard(on), trip: { key, phase: on.phase, rec: { ...rec!, boarded: on.b }, undo, changesAt, wakesAt } };
    }
    case 'there':
      return {
        answer: thereAnswer(profile, nowMs, dest, places, h12, state.skipped),
        trip: { key, phase: 'arrived', rec, undo, changesAt, wakesAt },
      };
  }

  const { fresh, answer, bus, save, drop } = await planned();
  const warned = (a: MeAnswer) => (home ? { ...a, warning: lastBusWarning(a, nowMs) } : a);
  if (v.kind === 'held') return { answer: warned(answer), trip: { key, phase: 'idle', rec, undo, changesAt, wakesAt } };
  const flags = { ...(save ? { planChanged: true } : {}), ...(drop ? { planDropped: true } : {}) };
  switch (v.kind) {
    case 'missed':
      return {
        answer: fresh,
        trip: { key, phase: 'missed', rec, undo, ...flags, assumed: true, plan: bus, planChanged: false, changesAt, wakesAt },
      };
    case 'seen':
      return {
        answer: aboard(v.on),
        trip: {
          key,
          phase: v.on.phase,
          undo,
          assumed: true,
          plan: v.on.b,
          ...(v.seenNow ? { seenOn: { ...bus!, seen: true as const } } : {}),
          changesAt,
          wakesAt,
        },
      };
    case 'gone':
      return { answer: warned(fresh), trip: { key, phase: v.phase, rec, undo, plan: bus, gone: true, changesAt, wakesAt } };
  }
  return {
    answer: warned(answer),
    trip: { key, phase: phaseOf(v), rec, undo, ...flags, ...(bus ? { plan: bus } : {}), changesAt, wakesAt },
  };
}

function feedLookups(env: Env, ctx: ExecutionContext, deps: MeDeps, nowMs: number): Lookups {
  return {
    liveArrival: (b) => liveArrival(env, ctx, deps, b, nowMs),
    secondBus: (b) => secondBus(env, ctx, deps, b, nowMs),
    nextArrival: (b) => nextArrival(env, ctx, deps, b, nowMs),
  };
}

export function rideToday(env: Env, ctx: ExecutionContext, deps: MeDeps, b: Plan, at: At, nowMs: number): Promise<OnBus> {
  const feed = feedLookups(env, ctx, deps, nowMs);
  let board: string | undefined;
  const oneBoard = (code: string | undefined) => Boolean(b.plate && b.alightCode && code) && (board ??= code) === code;
  const read = <T>(may: boolean, ask: () => Promise<T>, otherwise: T): Promise<T> =>
    may
      ? ask().catch((e: unknown) => {
          console.error('day ride board failed', e instanceof Error ? e.name : typeof e);
          return otherwise;
        })
      : Promise.resolve(otherwise);
  return rideNow(b, at, nowMs, {
    liveArrival: (x) => read(Boolean(x.plate) && oneBoard(x.alightCode), () => feed.liveArrival(x), null),
    secondBus: (x) => read(oneBoard(x.change!.stopCode), () => feed.secondBus(x), { change: x.change!, live: false }),
    nextArrival: (x) => read(oneBoard(x.alightCode), () => feed.nextArrival(x), null),
  });
}

function keptBus(b: Plan, fresh: MeAnswer, nowMs: number, h12: boolean): Partial<MeAnswer> {
  const leave = leaveOf(b);
  if (leave) return { leave: { ...leave, stale: true } };
  const { note: _note, offCode: _offCode, ...bus } = boardingOf(b);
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
  if (key && p.trip.phase === 'arrived' && p.answer.arrived) {
    const r = day?.trips[key];
    return r && r.kind !== 'boarded' ? {} : { reached: key };
  }
  if (ask.place || ask.to || isResting(profile, nowMs)) return {};
  if (!atHome(lat, lon, profile.home?.stops ?? [])) return {};
  const plan = nextTripFor(profile, nowMs, dayState(day));
  if (!plan || (plan.why !== 'home' && plan.why !== 'gap-home')) return {};
  const home = homeKey(plan);
  return day?.trips[home] ? {} : { reached: home };
}
