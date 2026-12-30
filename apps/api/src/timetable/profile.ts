import { type TimetableClass, type Unresolved, venueToStop } from './nusmods.ts';
import { sgt } from '../config.ts';
import { cutText, wholeText } from '../text.ts';
import type { Timing } from '../types.ts';
import type { DayRecord } from '../answer/trip.ts';
import type { Upcoming } from '../answer/card.ts';
import { isoSeconds } from '../answer/format.ts';
import { clockAt, clockMin, slackText } from '../clock.ts';
import { PACES, type Pace } from '../answer/walk.ts';
import { homeResidence } from '../answer/residences.ts';
import { type LessonWeeks, type Term, dayOffReason, importedClassRuns, sgtDate, termEnded, termName } from './calendar.ts';
import { isDate } from './calendarsync.ts';
import { LANG_PREFS, type LangPref, m } from '../i18n.ts';

export interface Place {
  key: string;
  label: string;
  to: string;
}

export interface UsualTime {
  place: string;
  day: number;
  atMin: number;
}

export interface OnceTrip {
  home?: true;
  date: string;
  arriveByMin: number;
  to: string;
  label: string;
}

export const PLACE_STAY_MIN = 60;

export interface Home {
  stops: string[];
  residence: string | null;
}

export interface Profile {
  home: Home | null;
  gapHours: number;
  dayStartMin: number;
  dayEndMin: number;
  homeWalkMin: number;
  walkPace: Pace;
  publicBuses: boolean;
  preferBus: boolean;
  seen: string[];
  trips: TimetableClass[];
  manual: TimetableClass[];
  places: Place[];
  usual: UsualTime[];
  once: OnceTrip[];
  share: string | null;
  term: Term | null;
  lang: LangPref;
  clock: ClockPref;
  pinnedStops: string[];
}

export type ClockPref = 'auto' | '12' | '24';
export const CLOCK_PREFS: readonly ClockPref[] = ['auto', '12', '24'];

export const DEFAULT_PROFILE: Profile = {
  home: null,
  gapHours: 2,
  dayStartMin: 6 * 60,
  dayEndMin: 18 * 60,
  homeWalkMin: 5,
  walkPace: 'normal',
  publicBuses: false,
  preferBus: true,
  seen: [],
  trips: [],
  manual: [],
  places: [],
  usual: [],
  once: [],
  share: null,
  term: null,
  lang: 'auto',
  clock: 'auto',
  pinnedStops: [],
};

export const PROFILE_LIMITS = {
  bytes: 16_384,
  trips: 100,
  places: 12,
  homeStops: 3,
  label: 60,
  placeLabel: 24,
  placeCode: 24,
  venue: 40,
  share: 2000,
  usual: 30,
  once: 10,
  pinnedStops: 8,
  homeWalkMin: { min: 0, max: 30 },
} as const;

export function profileLimits() {
  const l = PROFILE_LIMITS;
  return {
    pinnedStops: l.pinnedStops,
    label: l.label,
    places: l.places,
    placeLabel: l.placeLabel,
    homeStops: l.homeStops,
    homeWalkMin: { min: l.homeWalkMin.min, max: l.homeWalkMin.max },
    trips: l.trips,
    usual: l.usual,
    once: l.once,
  };
}

export const profileReply = (profile: Profile) => ({ ...profile, limits: profileLimits() });

type Result = { ok: true; profile: Profile } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
// oxlint-disable-next-line no-control-regex
const GAPS = /[\s\x00-\x1f\x7f]+/g;
const oneLine = (v: string): string => wholeText(v).replace(GAPS, ' ').trim();
export const nameOr = (v: unknown, max: number, fallback: string): string =>
  (typeof v === 'string' && oneLine(cutText(v, max))) || fallback;
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max && oneLine(v).length > 0;

export function parseProfile(
  raw: unknown,
  isStop: (code: string) => boolean,
  isKnownPlace: (code: string) => boolean = isStop,
  isPinnable: (code: string) => boolean = isStop,
): Result {
  const isPlace = (code: string) => code.length <= PROFILE_LIMITS.placeCode && code === code.trim() && isKnownPlace(code);
  if (!isObj(raw)) return { ok: false, error: 'profile must be an object' };
  const p: Profile = structuredClone(DEFAULT_PROFILE);

  if (raw.home !== undefined && raw.home !== null) {
    const h = raw.home;
    if (!isObj(h)) return { ok: false, error: 'home must be {stops: [...]}' };
    const stops = h.stops ?? [];
    if (!Array.isArray(stops) || stops.length > PROFILE_LIMITS.homeStops || !stops.every((s) => typeof s === 'string' && isStop(s))) {
      return { ok: false, error: `home.stops must be up to ${PROFILE_LIMITS.homeStops} known stop codes` };
    }
    if (h.residence !== undefined && h.residence !== null && typeof h.residence !== 'string') {
      return { ok: false, error: 'home.residence must be a residence code or null' };
    }
    const unique = [...new Set(stops as string[])];
    p.home = unique.length ? { stops: unique, residence: homeResidence(unique, h.residence) } : null;
  }

  if (raw.gapHours !== undefined) {
    if (typeof raw.gapHours !== 'number' || raw.gapHours < 0.5 || raw.gapHours > 12) {
      return { ok: false, error: 'gapHours must be between 0.5 and 12' };
    }
    p.gapHours = raw.gapHours;
  }

  for (const field of ['dayStartMin', 'dayEndMin'] as const) {
    if (raw[field] === undefined) continue;
    if (!isInt(raw[field], 0, 1439)) return { ok: false, error: `${field} must be minutes past midnight` };
    p[field] = raw[field] as number;
  }
  if (p.dayStartMin >= p.dayEndMin) return { ok: false, error: 'the day must start before it ends' };

  if (raw.walkPace !== undefined) {
    if (typeof raw.walkPace !== 'string' || !PACES.includes(raw.walkPace as Pace))
      return { ok: false, error: 'walkPace must be slow, normal or fast' };
    p.walkPace = raw.walkPace as Pace;
  }

  if (raw.publicBuses !== undefined) {
    if (typeof raw.publicBuses !== 'boolean') return { ok: false, error: 'publicBuses must be true or false' };
    p.publicBuses = raw.publicBuses;
  }

  if (raw.preferBus !== undefined) {
    if (typeof raw.preferBus !== 'boolean') return { ok: false, error: 'preferBus must be true or false' };
    p.preferBus = raw.preferBus;
  }

  if (raw.seen !== undefined) {
    const v = raw.seen;
    if (!Array.isArray(v) || v.length > 20 || !v.every((x) => typeof x === 'string' && /^[a-z0-9-]{1,32}$/.test(x))) {
      return { ok: false, error: 'seen must be a short list of names' };
    }
    p.seen = [...new Set(v as string[])];
  }

  if (raw.lang !== undefined) {
    if (typeof raw.lang !== 'string' || !LANG_PREFS.includes(raw.lang as LangPref))
      return { ok: false, error: 'lang must be auto, en or zh' };
    p.lang = raw.lang as LangPref;
  }

  if (raw.clock !== undefined) {
    if (typeof raw.clock !== 'string' || !CLOCK_PREFS.includes(raw.clock as ClockPref))
      return { ok: false, error: 'clock must be auto, 12 or 24' };
    p.clock = raw.clock as ClockPref;
  }

  if (raw.pinnedStops !== undefined) {
    const v = raw.pinnedStops;
    const codes =
      Array.isArray(v) && v.every((c) => typeof c === 'string') ? [...new Set((v as string[]).map((c) => c.trim().toUpperCase()))] : null;
    if (!codes || codes.length > PROFILE_LIMITS.pinnedStops || !codes.every(isPinnable)) {
      return { ok: false, error: 'pinnedStops must be up to 8 known stop codes' };
    }
    p.pinnedStops = codes;
  }

  if (raw.homeWalkMin !== undefined) {
    if (!isInt(raw.homeWalkMin, PROFILE_LIMITS.homeWalkMin.min, PROFILE_LIMITS.homeWalkMin.max))
      return { ok: false, error: 'homeWalkMin must be 0 to 30 minutes' };
    p.homeWalkMin = raw.homeWalkMin;
  }

  for (const field of ['trips', 'manual'] as const) {
    if (raw[field] === undefined) continue;
    const list = raw[field];
    if (!Array.isArray(list) || list.length > PROFILE_LIMITS.trips)
      return { ok: false, error: `${field} must be a list of up to ${PROFILE_LIMITS.trips}` };
    const out: TimetableClass[] = [];
    for (const [i, t] of list.entries()) {
      const bad = (why: string): Result => ({ ok: false, error: `${field}[${i}]: ${why}` });
      if (!isObj(t)) return bad('not an object');
      if (!isInt(t.day, 0, 6)) return bad('day must be 0 (Sun) to 6 (Sat)');
      if (!isInt(t.arriveByMin, 0, 1439)) return bad('arriveByMin must be minutes past midnight');
      if (t.endMin !== undefined && !isInt(t.endMin, t.arriveByMin + 1, 1440)) return bad('endMin must be after arriveByMin');
      if (typeof t.to !== 'string' || !isPlace(t.to)) return bad('to must be a known stop or place code');
      if (!str(t.label, PROFILE_LIMITS.label)) return bad(`label must be 1-${PROFILE_LIMITS.label} characters`);
      const venue = typeof t.venue === 'string' ? oneLine(cutText(t.venue, PROFILE_LIMITS.venue)) : '';
      const weeks = parseWeeks(t.weeks);
      if (weeks === false) return bad('weeks must be a list of week numbers or a date range');
      out.push({
        day: t.day,
        arriveByMin: t.arriveByMin,
        ...(t.endMin !== undefined ? { endMin: t.endMin as number } : {}),
        ...(weeks ? { weeks } : {}),
        to: t.to,
        label: oneLine(t.label),
        venue,
      });
    }
    out.sort((a, b) => a.day - b.day || a.arriveByMin - b.arriveByMin);
    p[field] = out;
  }

  if (raw.places !== undefined) {
    const list = raw.places;
    if (!Array.isArray(list) || list.length > PROFILE_LIMITS.places)
      return { ok: false, error: `places must be a list of up to ${PROFILE_LIMITS.places}` };
    const keys = new Set<string>();
    for (const [i, pl] of list.entries()) {
      if (!isObj(pl) || typeof pl.key !== 'string' || !/^[a-z0-9-]{1,24}$/.test(pl.key))
        return { ok: false, error: `places[${i}].key must be 1-24 of a-z, 0-9, -` };
      if (keys.has(pl.key)) return { ok: false, error: `places[${i}].key is a duplicate` };
      if (!str(pl.label, PROFILE_LIMITS.placeLabel))
        return { ok: false, error: `places[${i}].label must be 1-${PROFILE_LIMITS.placeLabel} characters` };
      if (typeof pl.to !== 'string' || !isPlace(pl.to)) return { ok: false, error: `places[${i}].to must be a known stop or place code` };
      keys.add(pl.key);
      p.places.push({ key: pl.key, label: oneLine(pl.label), to: pl.to });
    }
  }

  if (raw.usual !== undefined) {
    const list = raw.usual;
    if (!Array.isArray(list) || list.length > PROFILE_LIMITS.usual)
      return { ok: false, error: `usual must be a list of up to ${PROFILE_LIMITS.usual}` };
    for (const [i, u] of list.entries()) {
      const bad = (why: string): Result => ({ ok: false, error: `usual[${i}]: ${why}` });
      if (!isObj(u) || typeof u.place !== 'string' || !/^[a-z0-9-]{1,24}$/.test(u.place))
        return bad('place must be the key of a favourite');
      if (!isInt(u.day, 0, 6)) return bad('day must be 0 (Sun) to 6 (Sat)');
      if (!isInt(u.atMin, 0, 1439)) return bad('atMin must be minutes past midnight');
      p.usual.push({ place: u.place, day: u.day, atMin: u.atMin });
    }
    p.usual.sort((a, b) => a.day - b.day || a.atMin - b.atMin);
  }

  if (raw.once !== undefined) {
    const list = raw.once;
    if (!Array.isArray(list) || list.length > PROFILE_LIMITS.once)
      return { ok: false, error: `once must be a list of up to ${PROFILE_LIMITS.once}` };
    for (const [i, o] of list.entries()) {
      const bad = (why: string): Result => ({ ok: false, error: `once[${i}]: ${why}` });
      if (!isObj(o) || !isDate(o.date)) return bad('date must be YYYY-MM-DD');
      if (!isInt(o.arriveByMin, 0, 1439)) return bad('arriveByMin must be minutes past midnight');
      if (typeof o.to !== 'string' || !isPlace(o.to)) return bad('to must be a known stop or place code');
      if (!str(o.label, PROFILE_LIMITS.label)) return bad(`label must be 1-${PROFILE_LIMITS.label} characters`);
      p.once.push({
        date: o.date,
        arriveByMin: o.arriveByMin,
        to: o.to,
        label: oneLine(o.label),
        ...(o.home === true && p.home?.stops.includes(o.to) ? { home: true } : {}),
      });
    }
    p.once.sort((a, b) => a.date.localeCompare(b.date) || a.arriveByMin - b.arriveByMin);
  }

  if (raw.term !== undefined && raw.term !== null) {
    const t = raw.term;
    if (!isObj(t) || typeof t.acadYear !== 'string' || !/^\d{4}\/\d{4}$/.test(t.acadYear) || !isInt(t.semester, 1, 4)) {
      return { ok: false, error: 'term must be {acadYear: "2026/2027", semester: 1-4}' };
    }
    p.term = { acadYear: t.acadYear, semester: t.semester };
  }

  if (raw.share !== undefined && raw.share !== null) {
    if (typeof raw.share !== 'string' || raw.share.length > PROFILE_LIMITS.share)
      return { ok: false, error: 'share must be a NUSMods link' };
    p.share = wholeText(raw.share);
  }

  return { ok: true, profile: p };
}

function parseWeeks(v: unknown): LessonWeeks | undefined | false {
  if (v === undefined) return undefined;
  if (Array.isArray(v)) return v.length <= 20 && v.every((w) => isInt(w, 1, 20)) ? (v as number[]) : false;
  if (!isObj(v)) return false;
  if (!isDate(v.start) || !isDate(v.end) || v.start > v.end) return false;
  const out: LessonWeeks = { start: v.start, end: v.end };
  if (v.weekInterval !== undefined) {
    if (!isInt(v.weekInterval, 1, 10)) return false;
    out.weekInterval = v.weekInterval;
  }
  if (v.weeks !== undefined) {
    if (!Array.isArray(v.weeks) || v.weeks.length > 30 || !v.weeks.every((w) => isInt(w, 1, 30))) return false;
    out.weeks = v.weeks as number[];
  }
  return out;
}

const venueKept = (venue: string): string => oneLine(cutText(venue, PROFILE_LIMITS.venue));

const isInPlaceOf = (c: TimetableClass, u: Unresolved): boolean =>
  c.day === u.day && c.arriveByMin === u.arriveByMin && c.venue === venueKept(u.venue) && c.label.startsWith(`${u.module} @ `);

const lessonEnd = (u: Unresolved): number | undefined => (u.endMin !== undefined && u.endMin > u.arriveByMin ? u.endMin : undefined);

const endsAs = (c: TimetableClass, u: Unresolved): boolean => c.endMin === lessonEnd(u);

export function carryPlaced(placed: TimetableClass[], listed: Unresolved[]): { manual: TimetableClass[]; unresolved: Unresolved[] } {
  const manual = placed.map((c) => ({ ...c }));
  const isPlaced = (u: Unresolved) => manual.some((c) => isInPlaceOf(c, u) && endsAs(c, u));
  const open = listed.filter((u) => !isPlaced(u));
  const isKept = (c: TimetableClass) => listed.some((u) => isInPlaceOf(c, u) && endsAs(c, u));
  const unresolved = listed.filter((u) => {
    if (isPlaced(u)) return false;
    const [moved, ...others] = manual.filter((c) => isInPlaceOf(c, u) && !isKept(c));
    if (!moved || others.length || open.some((o) => isInPlaceOf(moved, o) && lessonEnd(o) !== lessonEnd(u))) return true;
    const end = lessonEnd(u);
    if (end === undefined) delete moved.endMin;
    else moved.endMin = end;
    return false;
  });
  return { manual, unresolved };
}

export function classesOn(profile: Profile, atMs: number): TimetableClass[] {
  const day = sgt(atMs).day;
  const date = sgtDate(atMs);
  const stay = (arriveByMin: number) => Math.min(1440, arriveByMin + PLACE_STAY_MIN);
  const usual = (profile.usual ?? []).flatMap((u) => {
    const pl = u.day === day ? profile.places.find((p) => p.key === u.place) : undefined;
    return pl ? [{ day, arriveByMin: u.atMin, endMin: stay(u.atMin), to: pl.to, label: pl.label, venue: '', place: true as const }] : [];
  });
  const once = (profile.once ?? [])
    .filter((o) => o.date === date)
    .map((o) => ({
      day,
      arriveByMin: o.arriveByMin,
      endMin: stay(o.arriveByMin),
      to: o.to,
      label: o.label,
      ...(o.home && profile.home?.stops.includes(o.to) ? { home: true as const } : {}),
      venue: '',
      place: true as const,
    }));
  return [
    ...profile.trips
      .filter((x) => x.day === day && importedClassRuns(x.weeks, profile.term, atMs))
      .map((x) => ({ ...x, nusmods: true as const })),
    ...profile.manual.filter((x) => x.day === day),
    ...usual,
    ...once,
  ].sort((a, b) => a.arriveByMin - b.arriveByMin);
}

export type ReimportReason = 'ended';

export function reimportReason(profile: Profile, nowMs: number): ReimportReason | null {
  if (!profile.term || !(profile.trips.length || profile.share)) return null;
  return termEnded(profile.term, nowMs) ? 'ended' : null;
}

export function needsReimport(profile: Profile, nowMs: number): boolean {
  return reimportReason(profile, nowMs) !== null;
}

export const HOME_PLACE = '_home';

export const HOME_TRIP = `place:${HOME_PLACE}`;

export function shortcuts(profile: Profile): Place[] {
  const to = profile.home?.stops[0];
  return to ? [{ key: HOME_PLACE, label: m().home, to }, ...profile.places] : profile.places;
}

export interface NextTrip {
  to: string;
  label: string;
  why: 'class';
  from: string | null;
  trip: TimetableClass;
  fromVenue: string | null;
  fromWalkS?: number;
  walkAllS?: number;
}

export const LATE_GRACE_MIN = 15;

export function classKey(t: TimetableClass): string {
  return `${t.day}:${t.arriveByMin}:${t.to}${t.home ? ':home' : ''}`;
}

export interface DayState {
  skipped: ReadonlySet<string>;
  done: ReadonlySet<string>;
  plans?: DayRecord['plans'];
}

export function homeKeys(prev: TimetableClass | undefined): string[] {
  return prev ? [`home:${endOf(prev)}`, `gap-home:${prev.to}`] : ['home:direct'];
}

export function homeAfter(prev: TimetableClass | undefined, state: DayState): boolean {
  return homeKeys(prev).some((key) => state.done.has(key));
}

export const NO_DAY_STATE: DayState = { skipped: new Set(), done: new Set() };

const DEFAULT_CLASS_MIN = 60;
export const ENDS_EARLY_MIN = 30;

export const endOf = (t: TimetableClass) => {
  const end = t.endMin ?? t.arriveByMin + DEFAULT_CLASS_MIN;
  return t.nusmods ? Math.max(t.arriveByMin + 15, end - ENDS_EARLY_MIN) : end;
};

export function previousTrip(profile: Profile, nowMs: number, state: DayState): TimetableClass | undefined {
  const nowMin = sgt(nowMs).minutes;
  return classesOn(profile, nowMs)
    .reverse()
    .find((x) => {
      const key = classKey(x);
      if (state.skipped.has(key)) return false;
      if (x.home) return false;
      return state.done.has(key) || x.arriveByMin + LATE_GRACE_MIN <= nowMin;
    });
}

export function classOrigin(profile: Profile, prev: TimetableClass | undefined, state: DayState, trip: TimetableClass) {
  const homeStop = profile.home?.stops[0] ?? null;
  const fromRoom = prev && !prev.home && !(homeStop && homeAfter(prev, state));
  const from = fromRoom ? prev.to : homeStop;
  const plan = state.plans?.[classKey(trip)];
  if (plan?.walkAllS !== undefined) {
    const walkAllS = plan.walkByPaceS?.[profile.walkPace] ?? plan.walkAllS;
    return { from: plan.stopCode ?? null, fromVenue: null, walkAllS };
  }
  const atHomeStop = !fromRoom && plan?.walkS === 0 && homeAfter(prev, state);
  const homeDestination = trip.place && profile.home?.stops.includes(trip.to);
  if ((homeDestination || trip.to === from || atHomeStop) && plan?.located && plan.stopCode)
    return { from: plan.stopCode, fromVenue: null, fromWalkS: plan.walkS };
  if (trip.home && from === homeStop) return { from: null, fromVenue: null };
  if (!fromRoom && trip.place && trip.to === homeStop && profile.homeWalkMin > 0)
    return { from, fromVenue: null, walkAllS: profile.homeWalkMin * 60 };
  return { from, fromVenue: fromRoom ? prev.venue || null : null };
}

export function nextTripFor(profile: Profile, nowMs: number, state: DayState = NO_DAY_STATE): NextTrip | null {
  const nowMin = sgt(nowMs).minutes;
  const today = classesOn(profile, nowMs).filter((x) => !state.skipped.has(classKey(x)));
  const i = today.findIndex((x) => !state.done.has(classKey(x)) && x.arriveByMin + LATE_GRACE_MIN > nowMin);
  if (i < 0) return null;
  const trip = today[i];
  return { to: trip.to, label: trip.label, why: 'class', trip, ...classOrigin(profile, today[i - 1], state, trip) };
}

export function reachedEarly(profile: Profile, nowMs: number, done: ReadonlySet<string>): TimetableClass | null {
  const nowMin = sgt(nowMs).minutes;
  return (
    classesOn(profile, nowMs)
      .filter((c) => done.has(classKey(c)) && nowMin < c.arriveByMin)
      .at(-1) ?? null
  );
}

export const EVENING_GRACE_MIN = 45;
export const MORNING_LEAD_MIN = 90;

export function isResting(profile: Profile, nowMs: number): boolean {
  return restSide(profile, nowMs) !== null;
}

function dayEndMin(profile: Profile, nowMs: number): number {
  return Math.max(profile.dayEndMin, ...classesOn(profile, nowMs).map((x) => endOf(x) + EVENING_GRACE_MIN));
}

export function restSide(profile: Profile, nowMs: number): { side: 'before' | 'after'; startMin: number } | null {
  const t = sgt(nowMs);
  const today = classesOn(profile, nowMs);
  const start = Math.max(0, Math.min(profile.dayStartMin, ...today.map((x) => x.arriveByMin - MORNING_LEAD_MIN)));
  const end = dayEndMin(profile, nowMs);
  if (t.minutes < start) return { side: 'before', startMin: start };
  if (t.minutes >= end) return { side: 'after', startMin: start };
  return null;
}

export function planChangesAt(profile: Profile, nowMs: number): number {
  const t = sgt(nowMs);
  const midnight = nowMs - (t.minutes * 60_000 + (nowMs % 60_000));
  const today = classesOn(profile, nowMs);
  const start = Math.max(0, Math.min(profile.dayStartMin, ...today.map((x) => x.arriveByMin - MORNING_LEAD_MIN)));
  const end = dayEndMin(profile, nowMs);
  const marks = [start, end, ...today.flatMap((x) => [x.arriveByMin, x.arriveByMin + LATE_GRACE_MIN])];
  const next = marks.filter((m) => m > t.minutes && m < 1440).sort((a, b) => a - b)[0];
  return midnight + (next ?? 1440) * 60_000;
}

export function restLabel(profile: Profile, nowMs: number, h12 = false): string {
  const r = restSide(profile, nowMs);
  if (r?.side === 'before' && classesOn(profile, nowMs).length) return m().dayStarts(clockMin(r.startMin, h12));
  return m().doneForToday;
}

const LOOKAHEAD_DAYS = 120;

export function nextClass(
  profile: Profile,
  nowMs: number,
  skipped: ReadonlySet<string> = NO_DAY_STATE.skipped,
): { trip: TimetableClass; daysAhead: number } | null {
  const t = sgt(nowMs);
  for (let ahead = 0; ahead <= LOOKAHEAD_DAYS; ahead++) {
    const found = classesOn(profile, nowMs + ahead * 86_400_000).find(
      (x) => ahead > 0 || (x.arriveByMin > t.minutes && !skipped.has(classKey(x))),
    );
    if (found) return { trip: found, daysAhead: ahead };
  }
  return null;
}

function shortDate(atMs: number): string {
  const d = new Date(atMs + 8 * 3_600_000);
  return m().shortDate(d.getUTCDay(), d.getUTCDate(), d.getUTCMonth());
}

export function restDetail(profile: Profile, nowMs: number, h12 = false, skipped: ReadonlySet<string> = NO_DAY_STATE.skipped): string {
  if (reimportReason(profile, nowMs) === 'ended' && profile.term) {
    return m().timetableFor(termName(profile.term));
  }
  const n = nextClass(profile, nowMs, skipped);
  const off = classesOn(profile, nowMs).length ? null : dayOffReason(nowMs);
  if (!n)
    return profile.trips.length || profile.manual.length
      ? off
        ? `${off} · ${m().noClassesComing}`
        : m().noClassesComing
      : m().nothingOnTimetable;
  const when =
    n.daysAhead === 0
      ? m().today
      : n.daysAhead === 1
        ? m().tomorrow
        : n.daysAhead < 7
          ? m().dayNames[n.trip.day]
          : shortDate(nowMs + n.daysAhead * 86_400_000);
  return m().nextClass(off, n.trip.label, when, clockMin(n.trip.arriveByMin, h12));
}

export function upcomingClass(
  profile: Profile,
  nowMs: number,
  h12: boolean,
  stopName: (code: string) => string,
  skipped: ReadonlySet<string> = NO_DAY_STATE.skipped,
): Upcoming | null {
  if (reimportReason(profile, nowMs) === 'ended') return null;
  const n = nextClass(profile, nowMs, skipped);
  if (!n) return null;
  const day = nowMs + n.daysAhead * 86_400_000;
  const when =
    n.daysAhead === 0
      ? m().upcomingToday
      : n.daysAhead === 1
        ? m().upcomingTomorrow(new Date(day + 8 * 3_600_000).getUTCDay())
        : n.daysAhead < 7
          ? m().dayNames[n.trip.day]
          : shortDate(day);
  const name = n.trip.label.split(' @ ')[0];
  const venue = n.trip.venue?.trim();
  const stop = stopName((venue && venueToStop(venue)?.stop) || n.trip.to);
  return {
    when,
    title: m().classAt(name, clockMin(n.trip.arriveByMin, h12)),
    where: venue && venue.toUpperCase() !== n.trip.to.toUpperCase() ? m().atVenueGetOff(venue, stop) : m().atPlace(stop),
    off: classesOn(profile, nowMs).length ? null : dayOffReason(nowMs),
  };
}

export const ON_TIME_SLACK_S = 180;

export const MAX_VENUE_WALK_S = 20 * 60;

export function classStartMs(trip: TimetableClass, nowMs: number): number {
  const day = new Date(nowMs + 8 * 3_600_000);
  const midnight = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()) - 8 * 3_600_000;
  return midnight + trip.arriveByMin * 60_000;
}

export function timingFor(
  arriveAtIso: string | null | undefined,
  trip: TimetableClass,
  walkToVenueS: number,
  nowMs: number,
  h12 = false,
  estimated = false,
): Timing | null {
  if (!arriveAtIso || walkToVenueS > MAX_VENUE_WALK_S) return null;
  const classAt = classStartMs(trip, nowMs);
  const reachMs = Date.parse(arriveAtIso) + walkToVenueS * 1000;
  const slackS = Math.round((classAt - reachMs) / 1000);
  const status: Timing['status'] = slackS >= ON_TIME_SLACK_S ? 'on-time' : slackS >= 0 ? 'tight' : 'late';
  const text =
    status === 'late'
      ? slackText(slackS)
      : m().arrive(estimated ? m().approx(clockAt(reachMs, h12)) : clockAt(reachMs, h12), slackText(slackS));
  return { status, text, classAt: isoSeconds(classAt), reachAt: isoSeconds(reachMs) };
}
