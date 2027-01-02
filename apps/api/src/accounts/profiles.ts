import type { Graph } from '../types.ts';
import { loadProfileJson } from './accounts.ts';
import {
  CLOCK_PREFS,
  DEFAULT_PROFILE,
  PROFILE_LIMITS,
  type Profile,
  listOnlyRows,
  nameOr,
  parseProfile,
  venueChoices,
} from '../timetable/profile.ts';
import { wellFormed } from '../text.ts';
import { indexGraph } from '../answer/resolve.ts';
import { landmark } from '../answer/landmarks.ts';
import { homeResidence } from '../answer/residences.ts';
import { GRAPH_PUBLIC } from '../answer/graph.ts';
import { LANG_PREFS, useProfileLang } from '../i18n.ts';

export async function getProfile(db: D1Database, userId: string, graph: Graph, raw?: unknown): Promise<Profile> {
  return readProfile(raw === undefined ? await loadProfileJson(db, userId) : raw, graph);
}

export function readProfile(raw: unknown, graph: Graph): Profile {
  if (!raw) return structuredClone(DEFAULT_PROFILE);
  const idx = indexGraph(graph);
  const r = parseProfile(
    raw,
    (c) => idx.byCode.has(c),
    (c) => idx.byCode.has(c) || landmark(c) !== null,
    pinnable(graph),
  );
  if (r.ok) {
    useProfileLang(r.profile.lang);
    return r.profile;
  }
  const p = wellFormed(raw as Profile);
  useProfileLang(LANG_PREFS.includes(p.lang) ? p.lang : 'auto');
  return salvageProfile(p, (c) => idx.byCode.has(c) || landmark(c) !== null, pinnable(graph));
}

export function pinnable(graph: Graph): (code: string) => boolean {
  const idx = indexGraph(graph);
  const pub = indexGraph(GRAPH_PUBLIC);
  return (c) => idx.byCode.has(c) || pub.byCode.has(c);
}

function readable<T>(rows: unknown, read: (rows: unknown) => T[] | null): T[] {
  const good = (Array.isArray(rows) ? rows : []).filter((row) => read([row]));
  return read(good.slice(0, PROFILE_LIMITS.trips)) ?? [];
}

export function salvageProfile(p: Profile, ok: (code: string) => boolean, pinnable: (code: string) => boolean = ok): Profile {
  const minute = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 24 * 60;
  const hours = minute(p.dayStartMin) && minute(p.dayEndMin) && p.dayStartMin < p.dayEndMin;
  const named = <T extends { label: string; to: string }>(x: T, max: number = PROFILE_LIMITS.label): T => ({
    ...x,
    label: nameOr(x.label, max, x.to),
  });
  const places = (p.places ?? []).filter((x) => ok(x.to)).map((x) => named(x, PROFILE_LIMITS.placeLabel));
  const placeKeys = new Set(places.map((x) => x.key));
  const homeStops = (p.home?.stops ?? []).filter(ok);
  return {
    ...structuredClone(DEFAULT_PROFILE),
    gapHours: typeof p.gapHours === 'number' ? p.gapHours : DEFAULT_PROFILE.gapHours,
    homeWalkMin: typeof p.homeWalkMin === 'number' ? p.homeWalkMin : DEFAULT_PROFILE.homeWalkMin,
    walkPace: p.walkPace ?? DEFAULT_PROFILE.walkPace,
    publicBuses: p.publicBuses === true,
    preferBus: p.preferBus !== false,
    ...(hours ? { dayStartMin: p.dayStartMin, dayEndMin: p.dayEndMin } : {}),
    seen: Array.isArray(p.seen) ? p.seen : [],
    home: homeStops.length ? { stops: homeStops, residence: homeResidence(homeStops, p.home?.residence) } : null,
    trips: (p.trips ?? []).filter((t) => ok(t.to)).map((t) => named(t)),
    manual: (p.manual ?? []).filter((t) => ok(t.to)).map((t) => named(t)),
    unresolved: readable(p.unresolved, venueChoices),
    listOnly: readable(p.listOnly, listOnlyRows),
    places,
    usual: (Array.isArray(p.usual) ? p.usual : []).filter(
      (u) => placeKeys.has(u.place) && Number.isInteger(u.day) && u.day >= 0 && u.day <= 6 && minute(u.atMin),
    ),
    once: (Array.isArray(p.once) ? p.once : [])
      .filter((o) => typeof o.date === 'string' && minute(o.arriveByMin) && ok(o.to))
      .map((o) => named(o)),
    share: p.share && p.share.length <= PROFILE_LIMITS.share ? p.share : null,
    term: p.term ?? null,
    lang: LANG_PREFS.includes(p.lang) ? p.lang : 'auto',
    clock: CLOCK_PREFS.includes(p.clock) ? p.clock : 'auto',
    pinnedStops: (Array.isArray(p.pinnedStops) ? p.pinnedStops : [])
      .filter((c) => typeof c === 'string' && pinnable(c))
      .slice(0, PROFILE_LIMITS.pinnedStops),
  };
}
