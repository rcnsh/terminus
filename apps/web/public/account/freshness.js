import { serverNow, sgtDate } from './dom.js';

export const midnightAfter = (ms) => Date.parse(`${sgtDate(ms + 86_400_000)}T00:00:00+08:00`);

export const fromEarlierDay = (a, now = serverNow()) => Boolean(a?.asOf) && now >= midnightAfter(Date.parse(a.asOf));

export function goesOldAt(a) {
  const times = [a?.card?.staleAt && Date.parse(a.card.staleAt), a?.asOf && midnightAfter(Date.parse(a.asOf))].filter(Boolean);
  return times.length ? Math.min(...times) : null;
}

export const isStale = (a, now = serverNow()) => !a?.card || now >= (goesOldAt(a) ?? Infinity);

export function journeyForDisplay(a) {
  const j = a.card.journey;
  return a.refreshFailed && j.live ? { ...j, live: false } : j;
}
