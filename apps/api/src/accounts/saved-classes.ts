import type { ChooseStop } from '../answer/card.ts';
import { shortStop } from '../answer/format.ts';
import { GRAPH } from '../answer/graph.ts';
import { landmark } from '../answer/landmarks.ts';
import { hour12 } from '../answer/next.ts';
import { indexGraph } from '../answer/resolve.ts';
import { listOf, m } from '../i18n.ts';
import { type LessonWeeks, termName } from '../timetable/calendar.ts';
import type { ListOnlyKind } from '../timetable/nusmods.ts';
import { type Profile, chooseStopFor, profileReply } from '../timetable/profile.ts';
import { type Row, importedRows, listed, needsStop, rowTime } from './importing.ts';

export interface SavedClass {
  name: string;
  when: string;
  where: string;
  weeks?: string;
  choose?: ChooseStop;
}

export interface SavedGroup {
  kind: 'campus' | 'needsStop' | ListOnlyKind | 'skipped';
  count: number;
  title: string;
  text: string | null;
  classes: SavedClass[];
}

export interface SavedClasses {
  title: string;
  groups: SavedGroup[];
}

const TRIPS_NAMED = 3;
const TEACHING_WEEKS = 13;

const fromMonday = (day: number) => (day + 6) % 7;
const byTime = (a: Row, b: Row) => fromMonday(a.day) - fromMonday(b.day) || a.arriveByMin - b.arriveByMin;

const stopName = (code: string) => shortStop(landmark(code)?.name ?? indexGraph(GRAPH).byCode.get(code)?.name ?? code);

function tripsText(rows: Row[]): string {
  const places = new Map<string, number>();
  for (const row of rows) {
    const place = m().classAtStop(row.module, stopName(row.to!));
    places.set(place, (places.get(place) ?? 0) + 1);
  }
  const shown = [...places].slice(0, TRIPS_NAMED);
  const left = rows.length - shown.reduce((n, [, count]) => n + count, 0);
  const text = shown.map(([place]) => place).join(' · ');
  return left ? m().andMore(text, left) : text;
}

const dateAndMonth = (date: string): [number, number] => [Number(date.slice(8, 10)), Number(date.slice(5, 7)) - 1];

export function weeksText(weeks: LessonWeeks | undefined): string | null {
  if (!weeks) return null;
  if (Array.isArray(weeks)) {
    const numbers = [...new Set(weeks)].sort((a, b) => a - b);
    if (!numbers.length || numbers.length >= TEACHING_WEEKS) return null;
    const runs: [number, number][] = [];
    for (const n of numbers) {
      const last = runs.at(-1);
      if (last && n === last[1] + 1) last[1] = n;
      else runs.push([n, n]);
    }
    return m().weekNumbers(listOf(runs.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`))), numbers.length > 1);
  }
  if ('anyOf' in weeks) return weeks.anyOf.includes(null) ? null : m().someWeeks;
  if (weeks.weeks || (weeks.weekInterval ?? 1) > 1) return m().someWeeks;
  return m().weekDates(...dateAndMonth(weeks.start), ...dateAndMonth(weeks.end));
}

export function savedClasses(profile: Profile, clientH12: boolean): SavedClasses | null {
  const rows = importedRows(profile).sort(byTime);
  if (!rows.length) return null;
  const h12 = hour12(clientH12, profile);
  const groups: SavedGroup[] = [];
  const add = (kind: SavedGroup['kind'], title: (n: number) => string, text: (of: Row[]) => string | null, isIn: (row: Row) => boolean) => {
    const of = rows.filter(isIn);
    if (!of.length) return;
    const classes = kind === 'campus' ? [] : of.map((row) => classOf(row));
    groups.push({ kind, count: of.length, title: title(of.length), text: text(of), classes });
  };
  const classOf = (row: Row): SavedClass => {
    const weeks = weeksText(JSON.parse(row.weeks) ?? undefined);
    return {
      name: row.module,
      when: rowTime(row, h12),
      where: row.listOnly ? m()[row.listOnly] : row.venue,
      ...(weeks ? { weeks } : {}),
      ...(needsStop(row) ? { choose: chooseStopFor(row) } : {}),
    };
  };
  add('campus', m().savedTrips, tripsText, (row) => row.to !== null);
  add('needsStop', m().importNeedsStop, () => null, needsStop);
  add(
    'online',
    m().importOnline,
    () => m().noTripNeeded,
    (row) => row.listOnly === 'online',
  );
  add(
    'venueTba',
    m().importVenueTba,
    () => m().importAgainForVenue,
    (row) => row.listOnly === 'venueTba',
  );
  add(
    'skipped',
    m().savedSkipped,
    (of) => listed(of.map((row) => row.module)),
    (row) => row.skipped,
  );
  return { title: m().savedClasses(rows.length, profile.term && termName(profile.term)), groups };
}

export const profileBody = (profile: Profile, clientH12: boolean) => ({
  ...profileReply(profile),
  lessons: savedClasses(profile, clientH12),
});
