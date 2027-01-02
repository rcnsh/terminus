import venuesJson from '../../data/venues.json' with { type: 'json' };
import roomsJson from '../../data/rooms.json' with { type: 'json' };
import { type LessonWeeks, type Term, termsForImport } from './calendar.ts';
import { LABEL_MAX } from '../config.ts';
import { m } from '../i18n.ts';
import { cutText, oneLine } from '../text.ts';
import { called, timed } from '../timing.ts';

type VenueEntry = { stop: string; m: number; lat?: number; lon?: number; stops?: Record<string, number> };
const VENUES = venuesJson as { venues: Record<string, VenueEntry> };
const ROOMS = roomsJson as { rooms: Record<string, VenueEntry & { name: string }> };

const codesByUpper = (table: Record<string, unknown>) => new Map(Object.keys(table).map((code) => [code.toUpperCase(), code]));
const VENUE_CODES = codesByUpper(VENUES.venues);
const ROOM_CODES = codesByUpper(ROOMS.rooms);

const THEATRE = /^(?:LT|LECTURE THEAT(?:RE|ER) )(\d+[A-Z]?)$/;

export function theatreOf(code: string, name: string): string | null {
  const number = THEATRE.exec(name.toUpperCase())?.[1];
  const theatre = `LT${number}`;
  return number && code.toUpperCase().split('-').includes(theatre) ? theatre : null;
}

const ROUTED_THEATRES = new Map<string, VenueEntry>();
for (const [room, { name, stop, m, lat, lon }] of Object.entries(ROOMS.rooms)) {
  const theatre = theatreOf(room, name);
  const listed = theatre && VENUES.venues[theatre];
  const own = VENUES.venues[room];
  if (!listed || !own || listed.lat !== undefined || lat === undefined) continue;
  if ([listed, own].some((v) => v.stop !== stop || v.stops)) continue;
  for (const code of [theatre, room.toUpperCase()]) ROUTED_THEATRES.set(code, { stop, m, lat, lon });
}

const LESSON_TYPES: Record<string, string> = {
  LEC: 'Lecture',
  TUT: 'Tutorial',
  LAB: 'Laboratory',
  SEC: 'Sectional Teaching',
  REC: 'Recitation',
  SEM: 'Seminar-Style Module Class',
  DLEC: 'Design Lecture',
  PLEC: 'Packaged Lecture',
  PTUT: 'Packaged Tutorial',
  TUT2: 'Tutorial Type 2',
  TUT3: 'Tutorial Type 3',
  WKSH: 'Workshop',
  WS: 'Workshop',
};

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export interface Selection {
  module: string;
  lessonType: string;
  classNo: string;
}

export interface ShareUrl {
  semester: number;
  selections: Selection[];
  unread: string[];
}

export function parseShareUrl(input: string): ShareUrl {
  if (input.length > 2000) throw new Error('share link too long');
  const url = new URL(input);
  if (url.protocol !== 'https:' || !/^(www\.)?nusmods\.com$/.test(url.hostname)) throw new Error('not a NUSMods link');
  const semMatch = /\/(?:sem-([1-4])|st-(i{1,2}))(?:\/|$)/.exec(url.pathname);
  const semester = semMatch?.[1] ? Number(semMatch[1]) : semMatch?.[2] ? 2 + semMatch[2].length : 1;

  const selections: Selection[] = [];
  const unread: string[] = [];
  for (const [module, value] of url.searchParams) {
    if (module === 'hidden' || module === 'ta' || !value) continue;
    for (const pair of value.split(',')) {
      const [short, classNo] = pair.split(':');
      if (!short || !classNo) {
        if (pair && MODULE_CODE.test(module.toUpperCase())) unread.push(classNamed(module, pair));
        continue;
      }
      selections.push({
        module,
        lessonType: LESSON_TYPES[short.toUpperCase()] ?? short,
        classNo,
      });
    }
  }
  return { semester, selections, unread };
}

const shortType = (lessonType: string): string =>
  Object.keys(LESSON_TYPES).find((short) => LESSON_TYPES[short] === lessonType) ?? lessonType;

const classNamed = (module: string, ...rest: string[]): string => oneLine(cutText([module.toUpperCase(), ...rest].join(' '), LABEL_MAX));

const nusmodsYear = (t: Term): string => t.acadYear.replace('/', '-');

interface TimetableRow {
  lessonType: string;
  classNo: string;
  day: string;
  startTime: string;
  endTime?: string;
  venue: string;
  weeks?: LessonWeeks;
}

export function venueToStop(venue: string): { stop: string; m: number } | null {
  const v = venueEntry(venue);
  return v ? { stop: v.stop, m: v.m } : null;
}

export function venueStops(venue: string): { to: string; also: string[]; walkM: Record<string, number> } | null {
  const v = venueEntry(venue);
  if (!v) return null;
  const walkM = v.stops ?? { [v.stop]: v.m };
  const [to, ...also] = Object.keys(walkM);
  return { to, also, walkM };
}

function venueEntry(venue: string): VenueEntry | null {
  const typed = venue.trim().toUpperCase();
  const code = VENUE_CODES.get(typed) ?? venueBuilding(venue);
  return ROUTED_THEATRES.get(typed) ?? (code ? VENUES.venues[code] : null);
}

export function venueBuilding(venue: string): string | null {
  const building = venue.trim().toUpperCase().split('-')[0];
  return VENUE_CODES.get(building) ?? VENUE_CODES.get(building.replace(/\d+$/, '')) ?? null;
}

const ROOM_LABEL_MAX = LABEL_MAX - 'At '.length;

export function venueLabel(venue: string): string {
  const code = venue.trim().toUpperCase();
  if (venueBuilding(code)) {
    const building = venue.trim().split('-')[0];
    return VENUE_CODES.get(building.toUpperCase()) ?? building;
  }
  const name = venueName(code);
  return name.length <= ROOM_LABEL_MAX ? name : `${cutText(name, ROOM_LABEL_MAX - 1).trimEnd()}…`;
}

export function venueName(venue: string): string {
  const code = venue.trim().toUpperCase();
  if (venueBuilding(code)) return code;
  const room = ROOM_CODES.get(code);
  return (room && ROOMS.rooms[room].name) || VENUE_CODES.get(code) || code;
}

export function venueAt(venue: string): { lat: number; lon: number } | null {
  const room = ROOM_CODES.get(venue.trim().toUpperCase());
  for (const e of [room ? ROOMS.rooms[room] : null, venueEntry(venue)])
    if (e?.lat !== undefined && e.lon !== undefined) return { lat: e.lat, lon: e.lon };
  return null;
}

export interface TimetableClass {
  day: number;
  arriveByMin: number;
  endMin?: number;
  weeks?: LessonWeeks;
  nusmods?: true;
  chosenStop?: true;
  place?: true;
  home?: true;
  to: string;
  label: string;
  venue: string;
}

export interface Unresolved {
  weeks?: LessonWeeks;
  module: string;
  venue: string;
  day: number;
  arriveByMin: number;
  endMin?: number;
  offCampus?: boolean;
}

export const LIST_ONLY_KINDS = ['online', 'venueTba'] as const;
export type ListOnlyKind = (typeof LIST_ONLY_KINDS)[number];

export interface ListOnly {
  kind: ListOnlyKind;
  module: string;
  day: number;
  arriveByMin: number;
  endMin?: number;
  weeks?: LessonWeeks;
}

export interface ImportResult {
  trips: TimetableClass[];
  unresolved: Unresolved[];
  listOnly: ListOnly[];
  term: Term;
  missing: string[];
  notFound: string[];
  failed: string[];
  outsideNetwork: number;
}

type FetchLike = typeof fetch;

const hhmm = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(2));

export const MAX_MODULES = 15;
export const MODULE_CODE = /^[A-Z]{2,4}\d{4}[A-Z]{0,3}$/;
const OFF_CAMPUS_M = 1500;
export const outsideNetwork = (venue: string) => /^DUKE(?:NUS(?:-|$)|-?\d{1,2}-)/i.test(venue.trim());
export const HYBRID_VENUE = /^E-HYBRID(?:_|$)/i;
const ONLINE_VENUE = /^(E-LEARN|ONLINE|ZOOM)/i;
const TBA_VENUE = /^(TBA|$)/i;
const listOnlyKind = (venue: string): ListOnlyKind | null =>
  ONLINE_VENUE.test(venue) ? 'online' : TBA_VENUE.test(venue) ? 'venueTba' : null;
const FETCH_TIMEOUT_MS = 8000;

export function shareModules(share: ShareUrl): string[] {
  return [...new Set(share.selections.map((s) => s.module.toUpperCase()))];
}

type ModuleFetch = { status: 'ok'; timetable: TimetableRow[] } | { status: 'missing' } | { status: 'failed' };

export const fetchLatest: FetchLike = (input, init) => fetch(input, { ...init, cache: 'no-cache' });

async function fetchModule(fetchImpl: FetchLike, apiBase: string, ay: string, module: string, semester: number): Promise<ModuleFetch> {
  try {
    const res = await called('other', () =>
      fetchImpl(`${apiBase}/${ay}/modules/${encodeURIComponent(module)}.json`, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        cf: { cacheTtl: 86_400, cacheEverything: true },
      } as RequestInit),
    );
    if (res.status === 404) return { status: 'missing' };
    if (!res.ok) return { status: 'failed' };
    const mod = (await timed('other', () => res.json())) as { semesterData?: Array<{ semester: number; timetable: TimetableRow[] }> };
    const sem = mod.semesterData?.find((x) => x.semester === semester);
    return sem ? { status: 'ok', timetable: sem.timetable } : { status: 'missing' };
  } catch {
    return { status: 'failed' };
  }
}

export async function resolveTrips(
  share: ShareUrl,
  nowMs: number,
  fetchImpl: FetchLike = fetch,
  apiBase = 'https://api.nusmods.com/v2',
): Promise<ImportResult> {
  const modules = shareModules(share);
  if (modules.length > MAX_MODULES) throw new ImportInputError(m().tooManyModules(modules.length, MAX_MODULES));
  const bad = modules.find((m) => !MODULE_CODE.test(m));
  if (bad) throw new ImportInputError(m().notAModule(bad.slice(0, 20)));

  const terms = termsForImport(share.semester, nowMs);
  const fetchTerm = (t: Term) => Promise.all(modules.map((m) => fetchModule(fetchImpl, apiBase, nusmodsYear(t), m, share.semester)));
  let term = terms[0];
  let fetched = await fetchTerm(term);
  if (terms[1] && fetched.every((f) => f.status === 'missing')) {
    term = terms[1];
    fetched = await fetchTerm(term);
  }

  const trips: TimetableClass[] = [];
  const unresolved: ImportResult['unresolved'] = [];
  const listOnly: ListOnly[] = [];
  const missing: string[] = [];
  const notFound = [...share.unread];
  const failed: string[] = [];
  let outside = 0;

  modules.forEach((module, i) => {
    const f = fetched[i];
    if (f.status === 'missing') return void missing.push(module);
    if (f.status === 'failed') return void failed.push(module);
    const sels = share.selections.filter((s) => s.module.toUpperCase() === module);
    for (const sel of sels) {
      const rows = f.timetable.filter((r) => r.lessonType === sel.lessonType && r.classNo === sel.classNo);
      const named = classNamed(module, shortType(sel.lessonType), sel.classNo);
      if (!rows.length) notFound.push(named);
      for (const r of rows) {
        const day = DAYS.indexOf(r.day);
        const start = /^\d{4}$/.test(r.startTime) ? hhmm(r.startTime) : 1440;
        if (day < 0 || start >= 1440) {
          notFound.push(named);
          continue;
        }
        const venue = (r.venue ?? '').trim();
        const end = r.endTime ? { endMin: hhmm(r.endTime) } : {};
        const kind = listOnlyKind(venue);
        if (kind) {
          listOnly.push({ kind, module, day, arriveByMin: start, ...end, ...(r.weeks ? { weeks: r.weeks } : {}) });
          continue;
        }
        if (outsideNetwork(venue)) {
          outside++;
          continue;
        }
        const resolved = HYBRID_VENUE.test(venue) ? null : venueToStop(venue);
        if (!resolved || resolved.m > OFF_CAMPUS_M) {
          unresolved.push({
            module,
            venue,
            day,
            arriveByMin: start,
            ...end,
            ...(r.weeks ? { weeks: r.weeks } : {}),
            ...(resolved ? { offCampus: true } : {}),
          });
          continue;
        }
        trips.push({
          day,
          arriveByMin: start,
          ...end,
          ...(r.weeks ? { weeks: r.weeks } : {}),
          to: resolved.stop,
          label: cutText(`${module} @ ${venueLabel(venue)}`, 60),
          venue,
        });
      }
    }
  });

  trips.sort((a, b) => a.day - b.day || a.arriveByMin - b.arriveByMin || a.to.localeCompare(b.to));
  return { trips, unresolved, listOnly, term, missing, notFound, failed, outsideNetwork: outside };
}

export class ImportInputError extends Error {}
