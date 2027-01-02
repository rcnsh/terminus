import venuesJson from '../../data/venues.json' with { type: 'json' };
import roomsJson from '../../data/rooms.json' with { type: 'json' };
import shapesJson from '../../data/shapes.json' with { type: 'json' };
import { allLandmarks } from '../answer/landmarks.ts';
import { residenceList } from '../answer/residences.ts';
import { indexGraph } from '../answer/resolve.ts';
import { lineVia } from '../answer/via.ts';
import { type Tagged, tagged } from '../http.ts';
import { listOf, m } from '../i18n.ts';
import { median } from '../median.ts';
import { theatreOf, venueAt, venueStops, venueToStop } from '../timetable/nusmods.ts';
import type { Graph } from '../types.ts';

const VENUES = venuesJson as { venues: Record<string, { stop: string; m: number }> };
const ROOMS = roomsJson as { rooms: Record<string, { name: string; stop: string; m: number }> };

export interface RouteShape {
  stops: string[];
  line: [number, number][];
  at: number[];
}

export const SHAPES = (shapesJson as unknown as { routes: Record<string, RouteShape> }).routes;

export interface CampusStop {
  code: string;
  name: string;
  longName: string;
  opposite: string | null;
  lat: number;
  lon: number;
  services: string[];
  core: boolean;
}

export interface CampusRoute {
  seq: string[];
  loop: boolean;
  color: string;
  line: [number, number][];
  shaped: boolean;
  name: string;
  via: string | null;
}

export interface CampusMap {
  stops: CampusStop[];
  routes: Record<string, CampusRoute>;
}

export const ROUTE_COLORS: Record<string, string> = {
  A1: '#d32f2f',
  A2: '#d9a000',
  D1: '#ec4fa0',
  D2: '#8e44c9',
  K: '#2b9ad6',
  P: '#8a939c',
  R1: '#f57c1f',
  R2: '#34a853',
};

export const routeColor = (svc: string): string => ROUTE_COLORS[svc] ?? '#8b98a6';

const METERS_PER_DEG_LAT = 111_320;
const CORE_RADIUS_FACTOR = 3;

export function buildCampusMap(graph: Graph): CampusMap {
  const stops = graph.stops;
  const clat = median(stops.map((s) => s.lat));
  const clon = median(stops.map((s) => s.lon));
  const metersPerDegLonAll = METERS_PER_DEG_LAT * Math.cos((clat * Math.PI) / 180);
  const distFromCenter = new Map<string, number>();
  for (const s of stops) {
    const dx = (s.lon - clon) * metersPerDegLonAll;
    const dy = (s.lat - clat) * METERS_PER_DEG_LAT;
    distFromCenter.set(s.code, Math.hypot(dx, dy));
  }
  const med = median([...distFromCenter.values()]);
  const isCore = (code: string) => (distFromCenter.get(code) ?? 0) <= med * CORE_RADIUS_FACTOR;

  const idx = indexGraph(graph);

  const campusStops: CampusStop[] = stops.map((s) => ({
    code: s.code,
    name: s.name,
    longName: s.longName ?? s.name,
    opposite: s.opposite ?? null,
    lat: s.lat,
    lon: s.lon,
    services: [...(idx.servingStop.get(s.code) ?? [])],
    core: isCore(s.code),
  }));

  const plate = (code: string | undefined) => (code ? (idx.byCode.get(code)?.name ?? code).replaceAll(' ', '\u00a0') : '');
  const routes: Record<string, CampusRoute> = {};
  for (const [svc, seq] of Object.entries(graph.routes ?? {})) {
    const closes = seq.length > 2 && seq[0] === seq[seq.length - 1];
    const loop = graph.loops?.[svc] ?? closes;
    const shape = shapeFor(svc, seq);
    routes[svc] = {
      seq: closes ? seq.slice(0, -1) : seq.slice(),
      loop,
      color: routeColor(svc),
      line:
        shape?.line ??
        seq.flatMap((c) => {
          const st = idx.byCode.get(c);
          return st ? [[st.lon, st.lat] as [number, number]] : [];
        }),
      shaped: Boolean(shape),
      name: loop ? m().lineLoop(plate(seq[0])) : m().lineEnds(plate(seq[0]), plate(seq[seq.length - 1])),
      via: (() => {
        const v = lineVia(idx, svc);
        return v.length ? m().loopVia(listOf(v.map((n) => n.replaceAll(' ', '\u00a0')))) : null;
      })(),
    };
  }

  return { stops: campusStops, routes };
}

export function shapeFor(svc: string, seq: string[]): RouteShape | null {
  const shape = SHAPES[svc];
  if (!shape || shape.stops.length !== seq.length || shape.stops.some((c, i) => c !== seq[i])) return null;
  return shape;
}

const CURATED_LABELS: Record<string, string> = {
  UTOWN: 'University Town',
  PGP: "Prince George's Park Residences",
  CLB: 'Central Library',
  CNLIB: 'Central Library (C J Koh)',
  MUSEUM: 'NUS Museum',
  UHALL: 'University Hall',
  UHC: 'University Health Centre',
  YIH: 'Yusof Ishak House',
  LKCNHM: 'Lee Kong Chian Natural History Museum',
  UCC: 'University Cultural Centre',
  RH: 'Raffles Hall',
  KEVII: 'King Edward VII Hall',
  TEMB: 'Tembusu College',
  CAPT: 'College of Alice & Peter Tan',
};

const MECHANICAL_LABELS: Array<[RegExp, (m: RegExpExecArray) => string]> = [
  [/^LT(\d+[A-Z]?)$/, (m) => `Lecture Theatre ${m[1]}`],
  [/^COM([123])$/, (m) => `School of Computing (COM${m[1]})`],
  [/^BIZ([12])$/, (m) => `NUS Business School (BIZ${m[1]})`],
  [/^AS(\d)$/, (m) => `Faculty of Arts & Social Sciences (AS${m[1]})`],
  [/^SDE(\d)$/, (m) => `School of Design & Environment (SDE${m[1]})`],
  [/^E(\d+A?)$/, (m) => `Faculty of Engineering (E${m[1]})`],
  [/^S(\d+A?)$/, (m) => `Faculty of Science (S${m[1]})`],
];

export function friendlyLabel(code: string): string | null {
  const c = code.trim().toUpperCase();
  if (CURATED_LABELS[c]) return CURATED_LABELS[c];
  for (const [re, fn] of MECHANICAL_LABELS) {
    const m = re.exec(c);
    if (m) return fn(m);
  }
  return null;
}

export interface Destination {
  code: string;
  label: string;
  stopCode: string;
  kind: 'stop' | 'landmark' | 'building' | 'room';
  stops?: string[];
  detail?: string;
  walkM?: number;
  aliases?: string[];
  codes?: string[];
}

const ALIASES: Record<string, string[]> = {
  'KR-MRT': ['mrt', 'kent ridge mrt', '肯特岗', '肯特岗地铁站'],
  'KR-MRT-OPP': ['肯特岗地铁站对面'],
  KRB: ['肯特岗巴士总站'],
  'BG-MRT': ['植物园', '植物园地铁站'],
  UTOWN: ['utown', 'university town', '大学城'],
  PGP: ['pgp', "prince george's park"],
  CLB: ['library', 'central library', 'clb', '中央图书馆'],
  MUSEUM: ['国大博物馆'],
  UHC: ['health centre', 'clinic'],
  YIH: ['yih'],
  KV: ['kent vale'],
};
const FACULTY_ALIASES: Array<[RegExp, string[]]> = [
  [/^COM\d$/, ['soc', 'computing']],
  [/^BIZ\d$/, ['biz', 'business']],
  [/^AS\d$/, ['fass', 'arts']],
  [/^SDE\d$/, ['cde', 'sde', 'design']],
  [/^E\d+A?$/, ['engineering', 'cde']],
  [/^S\d+A?$/, ['science', 'fos']],
];

function aliasesFor(code: string): string[] | undefined {
  const out = [...(ALIASES[code] ?? [])];
  for (const [re, names] of FACULTY_ALIASES) if (re.test(code)) out.push(...names);
  return out.length ? out : undefined;
}

const placeKey = (d: Destination): string => theatreOf(d.code, d.label) ?? d.code.toUpperCase().replace(/[\s\-_]+/g, '');
const nameKey = (d: Destination): string => theatreOf(d.code, d.label) ?? d.label.toUpperCase();

function samePlace(a: Destination, b: Destination): boolean {
  if (placeKey(a) !== placeKey(b)) return false;
  if (a.code.toUpperCase() !== b.code.toUpperCase() && nameKey(a) !== nameKey(b)) return false;
  const stops = (d: Destination) =>
    Object.keys(venueStops(d.code)?.walkM ?? {})
      .sort()
      .join();
  if (stops(a) !== stops(b)) return false;
  const [p, q] = [venueAt(a.code), venueAt(b.code)];
  return !p || !q || (p.lat === q.lat && p.lon === q.lon);
}

const routedM = (d: Destination): number => venueToStop(d.code)?.m ?? Infinity;

function mergePlaces(listed: Destination, other: Destination): Destination {
  const { code, stopCode, walkM } = routedM(other) < routedM(listed) ? other : listed;
  const own = [code, listed.label].map((n) => n.toLowerCase());
  const names = [listed.code, other.code, other.label, ...(listed.aliases ?? [])].map((n) => n.toLowerCase());
  const aliases = [...new Set(names)].filter((n) => !own.includes(n));
  const codes = [...(listed.codes ?? []), listed.code, other.code].filter((c) => c.toUpperCase() !== code.toUpperCase());
  return {
    ...listed,
    code,
    stopCode,
    walkM,
    ...(aliases.length ? { aliases } : {}),
    ...(codes.length ? { codes } : {}),
  };
}

function withoutRepeats(places: Destination[]): Destination[] {
  const out: Destination[] = [];
  const at = new Map<string, number[]>();
  for (const place of places) {
    const key = placeKey(place);
    const seen = at.get(key) ?? [];
    const same = seen.find((i) => samePlace(out[i], place));
    if (same === undefined) at.set(key, [...seen, out.push(place) - 1]);
    else out[same] = mergePlaces(out[same], place);
  }
  return out;
}

export function buildDestinations(graph: Graph): Destination[] {
  const stops = new Set(graph.stops.map((s) => s.code));
  const out: Destination[] = [];
  for (const s of graph.stops) {
    const aliases = aliasesFor(s.code);
    out.push({ code: s.code, label: s.name, stopCode: s.code, kind: 'stop', ...(aliases ? { aliases } : {}) });
  }
  for (const [code, lm] of allLandmarks()) {
    const served = Object.keys(lm.stops).filter((c) => stops.has(c));
    if (!served.length) continue;
    out.push({
      code,
      label: lm.name,
      stopCode: served[0],
      kind: 'landmark',
      stops: served,
      detail: m().landmarkKind(lm.kind),
      walkM: Math.min(...served.map((c) => lm.stops[c])),
      aliases: lm.aliases,
    });
  }
  const places: Destination[] = [];
  for (const [code, v] of Object.entries(VENUES.venues).sort(([a], [b]) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0))) {
    const label = friendlyLabel(code);
    if (!label || !stops.has(v.stop)) continue;
    const aliases = aliasesFor(code);
    places.push({ code, label, stopCode: v.stop, kind: 'building', walkM: venueToStop(code)?.m ?? v.m, ...(aliases ? { aliases } : {}) });
  }
  for (const [code, r] of Object.entries(ROOMS.rooms))
    if (stops.has(r.stop)) places.push({ code, label: r.name || code, stopCode: r.stop, kind: 'room', walkM: r.m });
  return [...out, ...withoutRepeats(places)];
}

const ATTRIBUTION =
  'Route lines and walking distances contain data © OpenStreetMap contributors, available under the Open Database License (https://www.openstreetmap.org/copyright).';

export async function campusReply(graph: Graph): Promise<Tagged> {
  const { stops, routes } = buildCampusMap(graph);
  return tagged(
    JSON.stringify({
      attribution: ATTRIBUTION,
      stops,
      routes,
      destinations: buildDestinations(graph),
      residences: residenceList(),
    }),
  );
}
