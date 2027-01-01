import { sgt } from '../config.ts';
import { m } from '../i18n.ts';
import { sgtDate, sgtMidnight } from '../timetable/calendar.ts';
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

export function startsOf(board: BoardRow[], nowMs: number, isStopAvailable: boolean): Starts | null {
  const stopped = board
    .filter((r) => !r.running)
    .map((r) => ({
      svc: r.svc,
      at: r.resumesAt ? Date.parse(r.resumesAt) : null,
      reason: r.stopped ?? 'ended',
      isKnown: r.quality !== 'unknown',
    }));
  if (!stopped.length) return null;
  const known = [...new Set(stopped.flatMap(({ at }) => at ?? []))].sort((a, b) => a - b);
  const last = known.at(-1) ?? nowMs;
  const turns = new Set([nowMs, ...known]);
  for (let t = midnightOf(nowMs) + DAY_MS; t < last; t += DAY_MS) turns.add(t);

  const words = [...turns]
    .sort((a, b) => a - b)
    .map((from) => {
      const today = midnightOf(from);
      const left = stopped.filter(({ at }) => at === null || at > from);
      const reasons = left.map(({ at, reason }): StoppedReason => {
        if (at !== null && midnightOf(at) === today) return 'notYet';
        return today === midnightOf(nowMs) ? reason : 'noService';
      });
      const days = [...new Set(known.filter((at) => at > from).map(midnightOf))].map((day) => ({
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
  const isPartlyDown = isStopAvailable && stopped.some(({ isKnown }) => !isKnown);
  return { heading: m().serviceStarts, ...(isPartlyDown && { note: m().someNotLive }), words };
}
