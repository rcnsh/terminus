import { hour12 } from '../answer/next.ts';
import { displayName, indexGraph } from '../answer/resolve.ts';
import { landmark } from '../answer/landmarks.ts';
import { GRAPH } from '../answer/graph.ts';
import { clockMin } from '../clock.ts';
import { shortDigest } from '../http.ts';
import { listOf, m } from '../i18n.ts';
import { oneLine, wholeText } from '../text.ts';
import { termName } from '../timetable/calendar.ts';
import type { TimetableClass } from '../timetable/nusmods.ts';
import {
  PROFILE_LIMITS,
  type Profile,
  type ReadableImport,
  type VenueChoice,
  importedLessons,
  isForTerm,
  profileReply,
} from '../timetable/profile.ts';
import { ProfileTooBig } from './accounts.ts';
import { readProfile } from './profiles.ts';

export interface ImportPlan {
  profile: Profile;
  result: ReadableImport;
  next: Profile;
  dropped: (TimetableClass | VenueChoice)[];
}

const encoder = new TextEncoder();
const bytes = (value: unknown) => encoder.encode(JSON.stringify(value)).length;

export function planImport(profile: Profile, result: ReadableImport, share: string): ImportPlan {
  const { trips, manual, choices } = importedLessons(profile, result);
  const next: Profile = {
    ...profile,
    trips: trips.slice(0, PROFILE_LIMITS.trips),
    manual,
    unresolved: [],
    share,
    term: result.term,
  };
  if (choices.length) {
    let room = PROFILE_LIMITS.bytes - bytes(profileReply(next));
    for (const row of choices.slice(0, PROFILE_LIMITS.trips - next.trips.length)) {
      const { module, venue, day, arriveByMin, endMin, weeks } = row;
      const placed = {
        day,
        arriveByMin,
        endMin,
        weeks,
        chosenStop: true,
        venue,
        label: `${module} @ ${venue}`,
        to: 'X'.repeat(PROFILE_LIMITS.placeCode),
      };
      room -= Math.max(bytes({ ...row, skipped: true }), bytes(placed)) + 1;
      if (room < 0) break;
      next.unresolved.push(row);
    }
    if (!next.unresolved.length && !next.trips.length) throw new ProfileTooBig();
  }
  if (bytes(next) > PROFILE_LIMITS.bytes) throw new ProfileTooBig();
  const dropped = [...trips.slice(next.trips.length), ...choices.slice(next.unresolved.length), ...result.refused];
  return { profile, result, next, dropped };
}

const asSaved = (profile: Profile): Profile => readProfile(JSON.parse(JSON.stringify(profile)), GRAPH);

function timetableOf(profile: Profile) {
  const { trips, manual, unresolved, term } = profileReply(profile);
  return { trips, manual, unresolved, term };
}

const digestOf = (value: unknown) => shortDigest(JSON.stringify(value));
const digestBefore = (profile: Profile) => digestOf(timetableOf(profile));
const digestAfter = (profile: Profile) => digestOf([timetableOf(profile), profile.share]);

const REVIEW = /^[0-9a-f]{24}(?:\.[0-9a-f]{24}){2}$/;
export const isReview = (v: unknown): v is string => typeof v === 'string' && REVIEW.test(v);

export async function reviewOf({ profile, result, next, dropped }: ImportPlan): Promise<string> {
  const { missing, notFound, online, outsideNetwork } = result;
  const parts = [digestBefore(profile), digestOf([missing, notFound, online, outsideNetwork, dropped]), digestAfter(asSaved(next))];
  return (await Promise.all(parts)).join('.');
}

export const isSameTimetable = (review: string, other: string): boolean => review.split('.')[0] === other.split('.')[0];

export async function isApplied(profile: Profile, share: string, review: string): Promise<boolean> {
  return profile.share === wholeText(share) && (await digestAfter(profile)) === review.split('.')[2];
}

interface Row {
  module: string;
  label: string;
  day: number;
  arriveByMin: number;
  endMin?: number;
  venue: string;
  weeks: string;
  to: string | null;
  chosen: boolean;
  skipped: boolean;
}

function rowOf(c: TimetableClass | VenueChoice): Row {
  const { day, arriveByMin, endMin, venue } = c;
  const at = { day, arriveByMin, endMin, venue: oneLine(venue), weeks: JSON.stringify(c.weeks ?? null) };
  return 'to' in c
    ? { ...at, module: c.label.split(' @ ')[0], label: c.label, to: c.to, chosen: c.chosenStop === true, skipped: false }
    : { ...at, module: c.module, label: c.module, to: null, chosen: false, skipped: c.skipped === true };
}

const importedRows = (profile: Profile): Row[] => [...profileReply(profile).trips, ...profile.unresolved].map(rowOf);

const needsStop = (row: Row): boolean => row.to === null && !row.skipped;

const isSame = (a: Row, b: Row): boolean =>
  a.label === b.label &&
  a.day === b.day &&
  a.arriveByMin === b.arriveByMin &&
  a.endMin === b.endMin &&
  a.venue === b.venue &&
  a.weeks === b.weeks &&
  a.to === b.to &&
  a.skipped === b.skipped;

const isSameSlot = (a: Row, b: Row): boolean => a.module === b.module && a.day === b.day && a.arriveByMin === b.arriveByMin;

interface Change {
  row: Row;
  was?: Row;
}

function compare(before: Row[], after: Row[]) {
  const left = [...before];
  const take = (match: (row: Row) => boolean): Row | undefined => {
    const i = left.findIndex(match);
    return i < 0 ? undefined : left.splice(i, 1)[0];
  };
  const kept: Change[] = [];
  const changed: Change[] = [];
  const pair = (rows: Row[], into: Change[], matching: (row: Row) => (was: Row) => boolean) =>
    rows.filter((row) => {
      const was = take(matching(row));
      if (was) into.push({ row, was });
      return !was;
    });
  let open = pair(after, kept, (row) => (was) => isSame(was, row));
  open = pair(open, changed, (row) => (was) => isSameSlot(was, row) && was.venue === row.venue);
  open = pair(open, changed, (row) => (was) => isSameSlot(was, row));
  const alone = (rows: Row[], module: string) => rows.filter((r) => r.module === module).length === 1;
  const moved = open.filter((row) => alone(open, row.module) && alone(left, row.module));
  pair(moved, changed, (row) => (was) => was.module === row.module);
  const added = open.filter((row) => !moved.includes(row)).map((row) => ({ row }));
  return { kept, changed, added, removed: left.map((row) => ({ row })) };
}

export type ImportGroupKind =
  | 'missing'
  | 'notFound'
  | 'dropped'
  | 'removed'
  | 'changed'
  | 'added'
  | 'needsStop'
  | 'online'
  | 'outsideNetwork'
  | 'kept'
  | 'manual';

export interface ImportClass {
  name: string;
  when: string;
  where: string | null;
  note?: string;
}

export interface ImportGroup {
  kind: ImportGroupKind;
  count: number;
  title: string;
  text: string | null;
  classes: ImportClass[];
}

export interface ImportPreview {
  review: string;
  needsConfirmation: boolean;
  title: string;
  action: string;
  term: string;
  groups: ImportGroup[];
}

export function listed(names: string[]): string {
  const unique = [...new Set(names)];
  const last = unique.pop() ?? '';
  return unique.length ? m().listAnd(listOf(unique), last) : last;
}

export async function importPreview(plan: ImportPlan, clientH12: boolean): Promise<ImportPreview> {
  const { profile, result } = plan;
  const next = asSaved(plan.next);
  const h12 = hour12(clientH12, profile);
  const idx = indexGraph(GRAPH);
  const stopName = (code: string) => landmark(code)?.name ?? displayName(idx.byCode.get(code), code);
  const when = (row: Row) => {
    const start = clockMin(row.arriveByMin, h12);
    return m().classTime(row.day, row.endMin === undefined ? start : `${start}–${clockMin(row.endMin, h12)}`);
  };
  const where = (row: Row): string | null => {
    if (row.to === null) return row.venue || null;
    if (!row.venue) return stopName(row.to);
    return row.chosen ? `${row.venue} · ${stopName(row.to)}` : row.venue;
  };
  const changeOf = (row: Row, was: Row): string | null => {
    if (when(row) !== when(was) || where(row) !== where(was)) return m().importWas([when(was), where(was)].filter(Boolean).join(' · '));
    if (needsStop(row) !== needsStop(was)) return needsStop(row) ? m().importNowNeedsStop : m().importNowHasStop;
    return row.label === was.label ? null : m().importWas(was.label);
  };
  const noteFor = ({ row, was }: Change): string | null => {
    if (!was || isSame(row, was)) return row.skipped ? m().importSkipped : null;
    const change = changeOf(row, was);
    if (row.weeks === was.weeks) return change;
    return change ? m().importAndOtherWeeks(change) : m().importOtherWeeks;
  };
  const classOf = (change: Change): ImportClass => {
    const note = noteFor(change);
    return { name: change.row.module, when: when(change.row), where: where(change.row), ...(note ? { note } : {}) };
  };

  const before = importedRows(profile);
  const after = importedRows(next);
  const sameTerm = isForTerm(profile, result.term);
  const diff = sameTerm
    ? compare(before, after)
    : { kept: [], changed: [], added: after.map((row) => ({ row })), removed: before.map((row) => ({ row })) };
  const dropped: Change[] = plan.dropped.map((c) => ({ row: rowOf(c) }));
  const removed = diff.removed.filter(({ row }) => !(sameTerm && dropped.some((d) => isSameSlot(d.row, row) && d.row.venue === row.venue)));
  const byHand: Change[] = plan.next.manual.map((c, i) => ({ row: rowOf(c), was: rowOf(profile.manual[i]) }));
  const isMoved = ({ row, was }: Change) => was !== undefined && !isSame(row, was);
  const changed = [...diff.changed, ...byHand.filter(isMoved)];
  const placed = (changes: Change[]) => changes.filter(({ row }) => !needsStop(row));

  const { missing, notFound, online, outsideNetwork } = result;
  const oldTerm = !sameTerm && profile.term ? termName(profile.term) : null;
  const term = termName(result.term);
  const groups: ImportGroup[] = [];
  const add = (kind: ImportGroupKind, count: number, title: string, text: string | null, changes: Change[] = []) => {
    if (count) groups.push({ kind, count, title, text, classes: changes.map(classOf) });
  };
  const addClasses = (kind: ImportGroupKind, changes: Change[], title: (n: number) => string) =>
    add(kind, changes.length, title(changes.length), listed(changes.map(({ row }) => row.module)), changes);

  add('missing', missing.length, m().importMissing(missing.length), m().modsNoClasses(listed(missing), missing.length !== 1, term));
  add('notFound', notFound.length, m().importNotFound(notFound.length), m().importNotListed(listed(notFound)));
  addClasses('dropped', dropped, m().importDropped);
  addClasses('removed', removed, (n) => m().importRemoves(n, oldTerm));
  addClasses('changed', placed(changed), m().importChanges);
  addClasses('added', placed(diff.added), m().importAdds);
  addClasses(
    'needsStop',
    [...diff.added, ...diff.changed, ...diff.kept].filter(({ row }) => needsStop(row)),
    m().importNeedsStop,
  );
  add('online', online, m().importOnline(online), m().importLeftOut);
  add('outsideNetwork', outsideNetwork, m().importOutside(outsideNetwork), m().importLeftOut);
  addClasses('kept', placed(diff.kept), m().importKeeps);
  addClasses(
    'manual',
    byHand.filter((c) => !isMoved(c)),
    m().importKeepsManual,
  );

  const incomplete = missing.length + notFound.length + dropped.length > 0;
  const [title, action] = removed.length
    ? [m().importReplaceTitle, m().importReplace]
    : changed.length
      ? [m().importUpdateTitle, m().importUpdate]
      : incomplete
        ? [m().importPartTitle, m().importAction]
        : [diff.added.length ? m().importAddTitle(diff.added.length) : m().importNothingNew, m().importAction];
  return {
    review: await reviewOf(plan),
    needsConfirmation: incomplete || removed.length > 0 || changed.length > 0,
    title,
    action,
    term,
    groups,
  };
}
