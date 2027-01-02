import {
  LIST_ONLY_KINDS,
  MODULE_CODE,
  outsideNetwork,
  type ImportResult,
  type ListOnly,
  type ListOnlyKind,
  type TimetableClass,
  type Unresolved,
  venueToStop,
} from './nusmods.ts';
import { sgt } from '../config.ts';
import { cutText, oneLine, wholeText } from '../text.ts';
import type { Timing } from '../types.ts';
import type { DayRecord } from '../answer/trip.ts';
import type { ChooseStop, Upcoming } from '../answer/card.ts';
import { isoSeconds } from '../answer/format.ts';
import { clockAt, clockMin, slackText } from '../clock.ts';
import { PACES, type Pace } from '../answer/walk.ts';
import { homeResidence } from '../answer/residences.ts';
import { type LessonWeeks, type WeekRule, type Term, dayOffReason, importedClassRuns, sgtDate, termEnded, termName } from './calendar.ts';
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

export type VenueChoice = Unresolved & { skipped?: true };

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
  unresolved: VenueChoice[];
  listOnly: ListOnly[];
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
  unresolved: [],
  listOnly: [],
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

export function profileReply(profile: Profile) {
  const trips = profile.trips.map((trip) => {
    const mapped = !trip.chosenStop && trip.venue && venueToStop(trip.venue);
    return mapped && mapped.stop !== trip.to ? { ...trip, to: mapped.stop } : trip;
  });
  return { ...profile, trips, limits: profileLimits() };
}

export function storedJson(profile: Profile): string {
  const { listOnly, ...rest } = profile;
  return JSON.stringify(listOnly.length ? profile : rest);
}

type Result = { ok: true; profile: Profile } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
export const isTerm = (v: unknown): v is Term =>
  isObj(v) && typeof v.acadYear === 'string' && /^\d{4}\/\d{4}$/.test(v.acadYear) && isInt(v.semester, 1, 4);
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
        ...(field === 'trips' && t.chosenStop === true ? { chosenStop: true as const } : {}),
        to: t.to,
        label: oneLine(t.label),
        venue,
      });
    }
    out.sort((a, b) => a.day - b.day || a.arriveByMin - b.arriveByMin);
    p[field] = out;
  }

  if (raw.unresolved !== undefined) {
    const rows = venueChoices(raw.unresolved);
    if (!rows) return { ok: false, error: 'unresolved must be a list of up to 100 classes without stops' };
    p.unresolved = rows.filter((u) => !placement(p.trips, u) && !placement(p.manual, u));
  }

  if (raw.listOnly !== undefined) {
    const rows = listOnlyRows(raw.listOnly);
    if (!rows) return { ok: false, error: 'listOnly must be a list of up to 100 classes without trips' };
    p.listOnly = rows;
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
    if (!isTerm(t)) {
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
  if (!isObj(v) || !Array.isArray(v.anyOf)) return parseRule(v);
  if (!v.anyOf.length) return false;
  const anyOf: (WeekRule | null)[] = [];
  for (const part of v.anyOf) {
    const rule = part === null ? null : parseRule(part);
    if (rule === false || rule === undefined) return false;
    anyOf.push(rule);
  }
  return { anyOf };
}

function parseRule(v: unknown): WeekRule | undefined | false {
  if (v === undefined) return undefined;
  if (Array.isArray(v)) return v.length <= 20 && v.every((w) => isInt(w, 1, 20)) ? (v as number[]) : false;
  if (!isObj(v)) return false;
  if (!isDate(v.start) || !isDate(v.end) || v.start > v.end) return false;
  const out: WeekRule = { start: v.start, end: v.end };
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

const lessonEnd = (u: Pick<Unresolved, 'arriveByMin' | 'endMin'>): number | undefined =>
  u.endMin !== undefined && u.endMin > u.arriveByMin ? u.endMin : undefined;

const endsAs = (c: TimetableClass, u: Unresolved): boolean => c.endMin === lessonEnd(u);

export function venueChoices(raw: unknown): VenueChoice[] | null {
  if (!Array.isArray(raw) || raw.length > PROFILE_LIMITS.trips) return null;
  const rows = new Map<string, VenueChoice>();
  for (const u of raw) {
    if (
      !isObj(u) ||
      typeof u.module !== 'string' ||
      !MODULE_CODE.test(u.module) ||
      typeof u.venue !== 'string' ||
      !venueKept(u.venue) ||
      !isInt(u.day, 0, 6) ||
      !isInt(u.arriveByMin, 0, 1439) ||
      (u.endMin !== undefined && !isInt(u.endMin, u.arriveByMin + 1, 1440)) ||
      (u.offCampus !== undefined && u.offCampus !== true) ||
      (u.skipped !== undefined && u.skipped !== true)
    )
      return null;
    if (outsideNetwork(u.venue)) continue;
    const row: VenueChoice = { module: u.module, venue: venueKept(u.venue), day: u.day, arriveByMin: u.arriveByMin };
    if (u.endMin !== undefined) row.endMin = u.endMin;
    const weeks = parseWeeks(u.weeks);
    if (weeks === false) return null;
    if (weeks) row.weeks = weeks;
    if (u.offCampus) row.offCampus = true;
    if (u.skipped) row.skipped = true;
    rows.set(lessonKey(row), row);
  }
  return [...rows.values()];
}

const lessonKey = (u: Unresolved) => JSON.stringify([u.module, u.venue, u.day, u.arriveByMin, u.endMin]);

const listOnlyKey = (u: ListOnly) => JSON.stringify([u.kind, u.module, u.day, u.arriveByMin, u.endMin]);

export function listOnlyRows(raw: unknown): ListOnly[] | null {
  if (!Array.isArray(raw) || raw.length > PROFILE_LIMITS.trips) return null;
  const rows = new Map<string, ListOnly>();
  for (const u of raw) {
    if (
      !isObj(u) ||
      !LIST_ONLY_KINDS.includes(u.kind as ListOnlyKind) ||
      typeof u.module !== 'string' ||
      !MODULE_CODE.test(u.module) ||
      !isInt(u.day, 0, 6) ||
      !isInt(u.arriveByMin, 0, 1439) ||
      (u.endMin !== undefined && !isInt(u.endMin, u.arriveByMin + 1, 1440))
    )
      return null;
    const weeks = parseWeeks(u.weeks);
    if (weeks === false) return null;
    const row: ListOnly = { kind: u.kind as ListOnlyKind, module: u.module, day: u.day, arriveByMin: u.arriveByMin };
    if (u.endMin !== undefined) row.endMin = u.endMin;
    if (weeks) row.weeks = weeks;
    rows.set(listOnlyKey(row), row);
  }
  return [...rows.values()];
}

function combineWeeks(a: LessonWeeks | undefined, b: LessonWeeks | undefined): LessonWeeks | undefined {
  if ((!a || Array.isArray(a)) && (!b || Array.isArray(b))) {
    if (!a || !b) return undefined;
    return [...new Set([...a, ...b])].sort((x, y) => x - y);
  }
  const parts = (w?: LessonWeeks) => (w && 'anyOf' in w ? w.anyOf : [w ?? null]);
  const rules = [...new Map([...parts(a), ...parts(b)].map((rule) => [JSON.stringify(rule), rule])).values()];
  return rules.length === 1 ? (rules[0] ?? undefined) : { anyOf: rules };
}

type SavedLesson = TimetableClass | VenueChoice;

const sameSlot = (c: SavedLesson, u: Unresolved) =>
  'module' in c
    ? c.module === u.module && c.venue === venueKept(u.venue) && c.day === u.day && c.arriveByMin === u.arriveByMin
    : isInPlaceOf(c, u);

function alignEndTimes(manual: TimetableClass[], imported: SavedLesson[], listed: Unresolved[]) {
  const placed = [...manual, ...imported];
  const matches = (c: SavedLesson, u: Unresolved) => sameSlot(c, u) && c.endMin === lessonEnd(u);
  const open = listed.filter((u) => !placed.some((c) => matches(c, u)));
  const unmatched = placed.filter((c) => !listed.some((u) => matches(c, u)));
  function align<T extends SavedLesson>(c: T): T {
    if (!unmatched.includes(c)) return c;
    const [first, ...rest] = open.filter((u) => sameSlot(c, u));
    if (!first || rest.some((u) => lessonEnd(u) !== lessonEnd(first))) return c;
    const group = unmatched.filter((other) => sameSlot(other, first));
    if (group.some((other) => other.endMin !== c.endMin)) return c;
    const hand = group.find((other) => 'to' in other && manual.includes(other));
    if (hand && 'to' in hand && group.some((other) => !('to' in other) || other.to !== hand.to)) return c;
    const moved = { ...c, endMin: lessonEnd(first) };
    if (moved.endMin === undefined) delete moved.endMin;
    return moved;
  }
  return { manual: manual.map(align), aligned: imported.map(align) };
}

function lessonOf({ day, arriveByMin, endMin, venue, weeks, label }: TimetableClass): Unresolved {
  return { module: label.split(' ')[0], day, arriveByMin, endMin, venue, weeks };
}

function matchingLessons(list: TimetableClass[], u: Unresolved) {
  const matches = list.filter((c) => isInPlaceOf(c, u) && endsAs(c, u));
  if (matches.length < 2) return matches;
  const weeks = JSON.stringify(parseWeeks(u.weeks));
  const exact = matches.filter((c) => JSON.stringify(parseWeeks(c.weeks)) === weeks);
  return exact.length ? exact : matches;
}

function placement(list: TimetableClass[], u: Unresolved): TimetableClass | undefined {
  const matches = matchingLessons(list, u);
  return matches.every((c) => c.to === matches[0].to) ? matches[0] : undefined;
}

export function rememberStops(next: Profile, saved: Profile) {
  for (const trip of next.trips) {
    if (!trip.venue) {
      delete trip.chosenStop;
      continue;
    }
    if (trip.chosenStop) continue;
    const mapped = venueToStop(trip.venue);
    if (mapped?.stop === trip.to) continue;
    const previous = matchingLessons(saved.trips, lessonOf(trip));
    if (mapped && previous.some((c) => c.to === trip.to && !c.chosenStop)) trip.to = mapped.stop;
    else trip.chosenStop = true;
  }
}

export interface ReadableImport extends ImportResult {
  refused: (Unresolved | ListOnly)[];
}

export function withReadableWeeks(result: ImportResult): ReadableImport {
  const isReadable = ({ weeks }: { weeks?: LessonWeeks }) => parseWeeks(weeks) !== false;
  return {
    ...result,
    trips: result.trips.filter(isReadable),
    unresolved: result.unresolved.filter(isReadable),
    listOnly: result.listOnly.filter(isReadable),
    refused: [...result.trips.map(lessonOf), ...result.unresolved, ...result.listOnly].filter((u) => !isReadable(u)),
  };
}

export function importedListOnly(result: Pick<ImportResult, 'listOnly'>): ListOnly[] {
  const rows = new Map<string, ListOnly>();
  for (const { endMin, weeks, ...lesson } of result.listOnly) {
    const row: ListOnly = { ...lesson, ...(isInt(endMin, lesson.arriveByMin + 1, 1440) ? { endMin } : {}) };
    const key = listOnlyKey(row);
    const same = rows.get(key);
    const runs = same ? combineWeeks(same.weeks, weeks) : weeks;
    rows.set(key, { ...row, ...(runs ? { weeks: runs } : {}) });
  }
  return [...rows.values()];
}

export const isForTerm = (profile: Profile, term: Term): boolean =>
  profile.term?.acadYear === term.acadYear && profile.term.semester === term.semester;

export function importedLessons(profile: Profile, result: Pick<ImportResult, 'trips' | 'unresolved' | 'term'>) {
  const mapped = result.trips.map(lessonOf);
  const listed = [...mapped, ...result.unresolved];
  const prior = isForTerm(profile, result.term) ? [...profile.trips, ...profile.unresolved] : [];
  const { manual, aligned } = alignEndTimes(profile.manual, prior, listed);
  const previous = aligned.filter((c) => 'to' in c);
  const skipped = new Set(aligned.filter((c): c is VenueChoice => 'module' in c && !!c.skipped).map(lessonKey));
  const groups = new Map<string, Unresolved[]>();
  const keep = (u: Unresolved) => {
    const key = lessonKey(u);
    const group = groups.get(key);
    if (group) group.push(u);
    else groups.set(key, [u]);
  };
  const isByHand = (u: Unresolved) => placement(manual, u) !== undefined;
  const trips: TimetableClass[] = [];
  for (const [i, trip] of result.trips.entries()) {
    const lesson = mapped[i];
    if (isByHand(lesson)) continue;
    const key = lessonKey(lesson);
    const saved = placement(previous, lesson);
    if (skipped.has(key)) keep(lesson);
    else trips.push(saved?.chosenStop ? { ...trip, to: saved.to, chosenStop: true } : trip);
  }
  for (const lesson of result.unresolved) {
    const u = { ...lesson, venue: venueKept(lesson.venue) };
    if (!u.venue || !isInt(u.arriveByMin, 0, 1439) || isByHand(u)) continue;
    if (!isInt(u.endMin, u.arriveByMin + 1, 1440)) delete u.endMin;
    keep(u);
  }
  const choices: VenueChoice[] = [];
  for (const [key, group] of groups) {
    const row: VenueChoice = { ...group[0] };
    for (const other of group.slice(1)) row.weeks = combineWeeks(row.weeks, other.weeks);
    if (skipped.has(key)) {
      choices.push({ ...row, skipped: true });
      continue;
    }
    const placed = group.flatMap((u) => {
      const saved = placement(previous, u);
      return saved ? [{ ...saved, weeks: u.weeks }] : [];
    });
    if (placed.length !== group.length) choices.push(row);
    else if (placed.every((c) => c.to === placed[0].to && c.chosenStop === placed[0].chosenStop))
      trips.push({ ...placed[0], weeks: row.weeks });
    else trips.push(...placed);
  }
  trips.sort((a, b) => a.day - b.day || a.arriveByMin - b.arriveByMin || a.to.localeCompare(b.to));
  return { trips, manual, choices, byHand: listed.some(isByHand) };
}

function atChosenStop(trip: TimetableClass): TimetableClass {
  const room = trip.venue && venueToStop(trip.venue);
  return room && room.stop !== trip.to ? { ...trip, venue: '' } : trip;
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
      .map((x) => ({ ...(x.chosenStop ? atChosenStop(x) : x), nusmods: true as const })),
    ...profile.manual.filter((x) => x.day === day).map(atChosenStop),
    ...usual,
    ...once,
  ].sort((a, b) => a.arriveByMin - b.arriveByMin);
}

type Lesson = Unresolved | ListOnly;

const lessonEndMin = (u: Lesson) => Math.min(1440, lessonEnd(u) ?? u.arriveByMin + DEFAULT_CLASS_MIN);

function lessonsOn<T extends Lesson>(lessons: T[], profile: Profile, atMs: number): T[] {
  const { day } = sgt(atMs);
  return lessons
    .filter((u) => u.day === day && importedClassRuns(u.weeks, profile.term, atMs))
    .sort((a, b) => a.arriveByMin - b.arriveByMin);
}

export const unplacedOn = (profile: Profile, atMs: number): Unresolved[] =>
  lessonsOn(
    profile.unresolved.filter((u) => !u.skipped),
    profile,
    atMs,
  );

export const listOnlyOn = (profile: Profile, atMs: number): ListOnly[] => lessonsOn(profile.listOnly, profile, atMs);

export function listOnlyEndsMin(profile: Profile, nowMs: number): number | null {
  const last = Math.max(0, ...listOnlyOn(profile, nowMs).map(lessonEndMin));
  return last > sgt(nowMs).minutes ? last : null;
}

export function unplacedLeft(profile: Profile, nowMs: number): Unresolved[] {
  const { minutes } = sgt(nowMs);
  return unplacedOn(profile, nowMs).filter((u) => lessonEndMin(u) > minutes);
}

export const unplacedKey = (u: Unresolved): string => ['lesson', u.day, u.arriveByMin, u.endMin ?? '', u.module, u.venue].join(':');

export const listOnlyRowKey = (u: ListOnly): string => ['lesson', u.day, u.arriveByMin, u.endMin ?? '', u.module, u.kind].join(':');

export const lessonTimes = (u: Lesson) => ({ startMin: u.arriveByMin, endMin: lessonEndMin(u) });

export function chooseStopFor({ module, venue, day, arriveByMin, endMin }: Omit<Unresolved, 'weeks'>): ChooseStop {
  return { label: m().chooseAStop, lesson: { module, venue, day, arriveByMin, ...(endMin === undefined ? {} : { endMin }) } };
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
  walkTo?: string;
}

const LATE_GRACE_MIN = 15;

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

export const lateUntilMin = (t: TimetableClass): number => Math.min(t.arriveByMin + LATE_GRACE_MIN, endOf(t));

export function previousTrip(profile: Profile, nowMs: number, state: DayState): TimetableClass | undefined {
  const nowMin = sgt(nowMs).minutes;
  return classesOn(profile, nowMs)
    .reverse()
    .find((x) => {
      const key = classKey(x);
      if (state.skipped.has(key)) return false;
      if (x.home) return false;
      return state.done.has(key) || lateUntilMin(x) <= nowMin;
    });
}

export function classOrigin(profile: Profile, prev: TimetableClass | undefined, state: DayState, trip: TimetableClass) {
  const homeStop = profile.home?.stops[0] ?? null;
  const fromRoom = prev && !prev.home && !(homeStop && homeAfter(prev, state));
  const from = fromRoom ? prev.to : homeStop;
  const plan = state.plans?.[classKey(trip)];
  if (plan?.walkAllS !== undefined) {
    const walkAllS = plan.walkByPaceS?.[profile.walkPace] ?? plan.walkAllS;
    return { from: plan.stopCode ?? null, fromVenue: null, walkAllS, walkTo: plan.walkTo };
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
  const i = today.findIndex((x) => !state.done.has(classKey(x)) && lateUntilMin(x) > nowMin);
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

export function restDay(profile: Profile, nowMs: number): string {
  return sgtDate(restSide(profile, nowMs)?.side === 'before' ? nowMs - 86_400_000 : nowMs);
}

export function planChangesAt(profile: Profile, nowMs: number, lessonMovesMin?: number): number {
  const t = sgt(nowMs);
  const midnight = nowMs - (t.minutes * 60_000 + (nowMs % 60_000));
  const today = classesOn(profile, nowMs);
  const start = Math.max(0, Math.min(profile.dayStartMin, ...today.map((x) => x.arriveByMin - MORNING_LEAD_MIN)));
  const end = dayEndMin(profile, nowMs);
  const marks = [start, end, ...today.flatMap((x) => [x.arriveByMin, lateUntilMin(x)])];
  if (lessonMovesMin !== undefined) marks.push(lessonMovesMin);
  const next = marks.filter((m) => m > t.minutes && m < 1440).sort((a, b) => a - b)[0];
  return midnight + (next ?? 1440) * 60_000;
}

export function restLabel(profile: Profile, nowMs: number, h12 = false): string {
  const r = restSide(profile, nowMs);
  const isBefore = r?.side === 'before';
  if (isBefore && classesOn(profile, nowMs).length) return m().dayStarts(clockMin(r.startMin, h12));
  const isDone = listOnlyEndsMin(profile, nowMs) === null && !(isBefore && listOnlyOn(profile, nowMs).length);
  return isDone ? m().doneForToday : tripsTodayLabel(profile, nowMs);
}

export function tripsTodayLabel(profile: Profile, nowMs: number): string {
  const isOver = listOnlyOn(profile, nowMs).length > 0 && listOnlyEndsMin(profile, nowMs) === null;
  return isOver || classesOn(profile, nowMs).length ? m().noMoreTripsToday : m().noTripsToday;
}

const LOOKAHEAD_DAYS = 120;

type Coming = Pick<TimetableClass, 'day' | 'arriveByMin' | 'label' | 'venue'> & { to: string | null; key: string };

function comingOn(profile: Profile, atMs: number): Coming[] {
  return [
    ...classesOn(profile, atMs).map((c) => ({ ...c, key: classKey(c) })),
    ...unplacedOn(profile, atMs).map((u) => ({ ...u, label: u.module, to: null, key: unplacedKey(u) })),
  ].sort((a, b) => a.arriveByMin - b.arriveByMin);
}

export function nextClass(
  profile: Profile,
  nowMs: number,
  skipped: ReadonlySet<string> = NO_DAY_STATE.skipped,
): { trip: Coming; daysAhead: number } | null {
  const t = sgt(nowMs);
  for (let ahead = 0; ahead <= LOOKAHEAD_DAYS; ahead++) {
    const found = comingOn(profile, nowMs + ahead * 86_400_000).find(
      (x) => ahead > 0 || (x.arriveByMin > t.minutes && !skipped.has(x.key)),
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
    return profile.trips.length || profile.manual.length || profile.unresolved.length || profile.listOnly.length
      ? off
        ? `${off} · ${m().noTripsComing}`
        : m().noTripsComing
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
  const stop = n.trip.to && stopName((venue && venueToStop(venue)?.stop) || n.trip.to);
  const where = !stop
    ? m().needsStop
    : venue && venue.toUpperCase() !== n.trip.to!.toUpperCase()
      ? m().atVenueGetOff(venue, stop)
      : m().atPlace(stop);
  return {
    when,
    title: m().classAt(name, clockMin(n.trip.arriveByMin, h12)),
    where,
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

export const lateUntilMs = (trip: TimetableClass, nowMs: number): number =>
  classStartMs(trip, nowMs) + (lateUntilMin(trip) - trip.arriveByMin) * 60_000;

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
