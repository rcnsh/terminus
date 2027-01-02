import { sgt } from '../config.ts';
import { m } from '../i18n.ts';
import { sgtDate, sgtMidnight } from '../timetable/calendar.ts';
import type { StopArrivals } from '../types.ts';
import { feedFor } from './departures.ts';
import type { StoppedReason } from './hours.ts';
import type { BoardRow } from './resolve.ts';

const DAY_MS = 86_400_000;

export interface StartDay {
  label: string;
  until: string | null;
}

export interface StartWords {
  from: string;
  title: string;
  days: StartDay[];
}

export interface Starts {
  heading: string;
  note?: string;
  words: StartWords[];
}

const midnightOf = (ms: number): number => sgtMidnight(sgtDate(ms));

function dayLabel(today: number, day: number): string {
  const { startsToday, startsTomorrow, dayNames } = m();
  if (day === today) return startsToday;
  return day === today + DAY_MS ? startsTomorrow : dayNames[sgt(day).day];
}

function titleFor(reasons: StoppedReason[], n: number, isKnown: boolean): string {
  const all = (reason: StoppedReason) => reasons.every((r) => r === reason);
  const { servicesFinished, servicesStartLater, servicesNotToday, servicesNotNow } = m();
  if (!isKnown || all('notYet')) return servicesStartLater(n);
  if (all('ended')) return servicesFinished(n);
  return all('noService') ? servicesNotToday(n) : servicesNotNow(n);
}

function isMissing(sa: StopArrivals, r: BoardRow): boolean {
  const feed = feedFor(sa, r.paid === true);
  return r.quality === 'unknown' && (feed?.available === false || feed?.failing === true || sa.unread?.includes(r.svc) === true);
}

interface Off {
  svc: string;
  from: number;
  at: number | null;
  reason: StoppedReason | null;
  isKnown: boolean;
}

function offOf(r: BoardRow, nowMs: number): Off[] {
  return (r.offHours ?? []).map(({ from, until }, i) => {
    const isNow = i === 0 && !r.running;
    return {
      svc: r.svc,
      from: isNow ? nowMs : Date.parse(from),
      at: until ? Date.parse(until) : null,
      reason: isNow ? (r.stopped ?? 'ended') : null,
      isKnown: isNow && r.quality !== 'unknown',
    };
  });
}

export function startsOf(board: BoardRow[], nowMs: number, sa: StopArrivals): Starts | null {
  const off = board.flatMap((r) => offOf(r, nowMs));
  if (!off.length) return null;
  const turns = new Set([nowMs, ...off.flatMap(({ from, at }) => (at === null ? [from] : [from, at]))]);
  const last = Math.max(...turns);
  for (let t = midnightOf(nowMs) + DAY_MS; t < last; t += DAY_MS) turns.add(t);

  const words = [...turns]
    .sort((a, b) => a - b)
    .map((from) => {
      const today = midnightOf(from);
      const left = off.filter((o) => o.from <= from && (o.at === null || o.at > from));
      const reasons = left.map(({ at, reason }): StoppedReason => {
        if (at !== null && midnightOf(at) === today) return 'notYet';
        return today === midnightOf(nowMs) ? (reason ?? 'ended') : 'noService';
      });
      const days = [
        ...new Set(
          left
            .flatMap(({ at }) => at ?? [])
            .sort((a, b) => a - b)
            .map(midnightOf),
        ),
      ].map((day) => ({
        label: dayLabel(today, day),
        until: new Date(day + DAY_MS).toISOString(),
      }));
      return {
        from: new Date(from).toISOString(),
        title: left.length
          ? titleFor(
              reasons,
              new Set(left.map(({ svc }) => svc)).size,
              left.every(({ isKnown }) => isKnown),
            )
          : '',
        days: left.some(({ at }) => at === null) ? [...days, { label: m().startsUnknown, until: null }] : days,
      };
    });
  const isPartlyDown = sa.available !== false && board.some((r) => !r.running && isMissing(sa, r));
  return { heading: m().serviceStarts, ...(isPartlyDown && { note: m().someNotLive }), words };
}
