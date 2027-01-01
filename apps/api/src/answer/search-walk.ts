import type { Dest } from './next.ts';
import type { Stop } from '../types.ts';
import { WALK } from '../config.ts';
import { MAX_VENUE_WALK_S, type Profile } from '../timetable/profile.ts';
import { venueAt, venueBuilding, venueName, venueStops } from '../timetable/nusmods.ts';
import { landmark, landmarkAt } from './landmarks.ts';
import { GRAPH } from './graph.ts';
import { indexGraph } from './resolve.ts';
import { footM, stopFootM } from './walk.ts';
import { shortStop } from './format.ts';

export interface StopPoint {
  code: string;
  name: string;
  lat: number;
  lon: number;
}

export interface WalkEnd {
  name: string;
  stop: StopPoint;
  at: { lat: number; lon: number } | null;
}

function endpoint(code: string, venue?: string | null) {
  const room = venue ? venueStops(venue) : null;
  const walks = room?.walkM ?? landmark(code)?.stops;
  const stop = indexGraph(GRAPH).byCode.get(room?.to ?? (walks ? Object.keys(walks)[0] : code));
  if (!stop) return null;
  const at = venue ? venueAt(venue) : walks ? landmarkAt(code) : stop;
  const building = venue ? venueBuilding(venue) : null;
  return { stop, walks, at, building };
}

function toStop(walks: Record<string, number>, stop: Stop) {
  if (walks[stop.code] !== undefined) return walks[stop.code];
  const opposite = stop.opposite && indexGraph(GRAPH).byCode.get(stop.opposite);
  if (opposite && walks[opposite.code] !== undefined) return walks[opposite.code] + stopFootM(opposite, stop);
  return null;
}

type End = NonNullable<ReturnType<typeof endpoint>>;

function distance(from: End, to: End, speed: number) {
  const sameArea = from.stop.code === to.stop.code || from.stop.opposite === to.stop.code || to.stop.opposite === from.stop.code;
  if (!from.walks && !to.walks) return sameArea ? stopFootM(from.stop, to.stop) : null;
  if (!from.walks) return toStop(to.walks!, from.stop);
  if (!to.walks) return toStop(from.walks, to.stop);
  const sameBuilding = from.building && from.building === to.building;
  if (from.at && to.at) {
    const out = footM(from.at.lat, from.at.lon, { ...to.stop, ...to.at });
    const back = footM(to.at.lat, to.at.lon, { ...from.stop, ...from.at });
    const direct = (out + back) / 2;
    return sameBuilding || sameArea || direct <= speed * WALK.mentionWithinS ? direct : null;
  }
  if (sameBuilding) return 0;
  if (!sameArea) return null;
  const first = from.walks[from.stop.code];
  const last = to.walks[to.stop.code];
  if (from.stop === to.stop) return Math.max(first, last);
  return first + stopFootM(from.stop, to.stop) + last;
}

export function walkEnd(to: string, typedVenue: string | null | undefined, stopCode = to): WalkEnd | undefined {
  const venue = typedVenue && venueStops(typedVenue) ? typedVenue : null;
  const place = landmark(to);
  const end = endpoint(venue || place ? to : stopCode, venue);
  if (!end) return undefined;
  const { at } = end;
  const { code, lat, lon } = end.stop;
  const stop = { code, name: shortStop(end.stop.name), lat, lon };
  return {
    name: venue ? venueName(venue) : (place?.name ?? stop.name),
    stop,
    at: at && { lat: at.lat, lon: at.lon },
  };
}

export function searchWalk(dest: Dest, speed: number, profile: Profile) {
  if (!dest.from) return null;
  const from = endpoint(dest.from, dest.fromVenue);
  const to = endpoint(dest.to, dest.venue);
  if (!from || !to) return null;
  if ((dest.fromVenue || dest.from) === (dest.venue || dest.to) && (!dest.fromHome || dest.toHome)) return null;
  const home = profile.home?.stops ?? [];
  if (dest.toHome && !dest.fromVenue && home.includes(dest.from)) return null;
  const metres = dest.fromHome && !dest.venue && home.includes(dest.to) ? 0 : distance(from, to, speed);
  if (metres === null) return null;
  const walkS = Math.round(metres / speed);
  if (walkS > MAX_VENUE_WALK_S) return 'unmapped';
  const s = (walkS || (from.walks && to.walks ? 60 : 0)) + (dest.fromHome ? profile.homeWalkMin * 60 : 0);
  if (!s) return null;
  const name = dest.venue || dest.label;
  return { s, stop: from.stop, name };
}
