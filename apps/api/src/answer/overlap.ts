import type { Card, Overlap, TripView } from './card.ts';
import type { MeAnswer } from '../types.ts';
import type { TimetableClass } from '../timetable/nusmods.ts';
import { type Profile, classKey, classesOn, listOnlyOn, unplacedOn } from '../timetable/profile.ts';
import { sgtDate, sgtMidnight } from '../timetable/calendar.ts';
import { clockMin } from '../clock.ts';
import { isoSeconds, mins } from './format.ts';
import { m } from '../i18n.ts';

interface Session {
  name: string;
  arriveByMin: number;
  endMin?: number;
}

type Ended = Session & { endMin: number };

export interface Busy {
  skipped: ReadonlySet<string>;
  away: boolean;
}

function sessionsBesides(goal: TimetableClass, profile: Profile, { skipped, away }: Busy, nowMs: number): Session[] {
  const isThere = (c: TimetableClass) => c.to === goal.to && c.venue === goal.venue;
  return [
    ...classesOn(profile, nowMs)
      .filter((c) => !c.place && !skipped.has(classKey(c)) && !isThere(c))
      .map((c) => ({ ...c, name: c.label.split(' @ ')[0] })),
    ...[...(away ? [] : unplacedOn(profile, nowMs)), ...listOnlyOn(profile, nowMs)].map((u) => ({ ...u, name: u.module })),
  ];
}

export function overlapOf(
  { leave }: Pick<MeAnswer, 'leave'>,
  { journey, phase, h12 }: Pick<Card, 'journey' | 'phase' | 'h12'>,
  { goal, plan }: Pick<TripView, 'goal' | 'plan'>,
  profile: Profile,
  busy: Busy,
  nowMs: number,
): Overlap | null {
  if (!goal || !leave || !journey || phase === 'missed' || plan?.missed) return null;
  const isTimeToLeave = leave.at <= isoSeconds(nowMs);
  if (isTimeToLeave) return null;
  const shownAt = phase === 'waiting' && leave.board ? leave.board : leave.at;
  const leaveMin = Math.floor((Date.parse(shownAt) - sgtMidnight(sgtDate(nowMs))) / 60_000);
  const [last] = sessionsBesides(goal, profile, busy, nowMs)
    .filter((s): s is Ended => s.endMin !== undefined && s.arriveByMin <= leaveMin && leaveMin < s.endMin)
    .sort((a, b) => b.endMin - a.endMin);
  if (!last) return null;
  return { title: m().endsAt(last.name, clockMin(last.endMin, h12)), text: m().leaveBeforeEnd(mins((last.endMin - leaveMin) * 60)) };
}
