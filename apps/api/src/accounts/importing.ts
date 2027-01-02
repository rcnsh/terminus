import { hour12 } from '../answer/next.ts';
import { displayName, indexGraph } from '../answer/resolve.ts';
import { landmark } from '../answer/landmarks.ts';
import { GRAPH } from '../answer/graph.ts';
import { clockMin } from '../clock.ts';
import { shortDigest } from '../http.ts';
import { listOf, m } from '../i18n.ts';
import { oneLine, wholeText } from '../text.ts';
import { termName } from '../timetable/calendar.ts';
import type { ListOnly, ListOnlyKind, TimetableClass } from '../timetable/nusmods.ts';
import {
  PROFILE_LIMITS,
  type Profile,
  type ReadableImport,
  type VenueChoice,
  importedLessons,
  importedListOnly,
  isForTerm,
  profileReply,
  storedJson,
} from '../timetable/profile.ts';
import { ProfileTooBig } from './accounts.ts';
import { readProfile } from './profiles.ts';

type SavedClass = TimetableClass | VenueChoice | ListOnly;

export interface ImportPlan {
  profile: Profile;
  result: ReadableImport;
  next: Profile;
  dropped: SavedClass[];
}

const encoder = new TextEncoder();
const sizeOf = (text: string) => encoder.encode(text).length;

function atLongestStop({ module, venue, day, arriveByMin, endMin, weeks }: VenueChoice): TimetableClass {
  const to = 'X'.repeat(PROFILE_LIMITS.placeCode);
  return { day, arriveByMin, endMin, weeks, chosenStop: true, venue, label: `${module} @ ${venue}`, to };
}

function mostThatFit<T>(rows: T[], fits: (rows: T[]) => boolean): T[] {
  let kept = rows;
  while (kept.length && !fits(kept)) kept = kept.slice(0, -1);
  return kept;
}

export function planImport(profile: Profile, result: ReadableImport, share: string): ImportPlan {
  const { trips, manual, choices, byHand } = importedLessons(profile, result);
  const listOnly = importedListOnly(result);
  const next: Profile = {
    ...profile,
    trips: trips.slice(0, PROFILE_LIMITS.trips),
    manual,
    unresolved: [],
    listOnly: [],
    share,
    term: result.term,
  };
  const isSavable = (p: Profile) => sizeOf(storedJson(p)) <= PROFILE_LIMITS.bytes;
  const withStops = (rows: VenueChoice[]): Profile => ({
    ...next,
    trips: [...next.trips, ...rows.map(atLongestStop)],
    unresolved: [],
  });
  const free = PROFILE_LIMITS.trips - next.trips.length;
  next.unresolved = mostThatFit(choices.slice(0, free), (rows) => isSavable(withStops(rows)));
  if (next.unresolved.length === choices.length) {
    const settled = withStops(choices);
    next.listOnly = mostThatFit(listOnly.slice(0, free - choices.length), (rows) => isSavable({ ...settled, listOnly: rows }));
  }
  const isLeftOut = choices.length + listOnly.length > 0 && !(next.trips.length + next.unresolved.length + next.listOnly.length);
  if ((isLeftOut && !byHand) || !isSavable(next)) throw new ProfileTooBig();
  const dropped = [
    ...trips.slice(next.trips.length),
    ...choices.slice(next.unresolved.length),
    ...listOnly.slice(next.listOnly.length),
    ...result.refused,
  ];
  return { profile, result, next, dropped };
}

const asSaved = (profile: Profile): Profile => readProfile(JSON.parse(JSON.stringify(profile)), GRAPH);

function timetableOf(profile: Profile) {
  const { trips, manual, unresolved, listOnly, term } = profileReply(profile);
  return { trips, manual, unresolved, ...(listOnly.length ? { listOnly } : {}), term };
}

const digestOf = (value: unknown) => shortDigest(JSON.stringify(value));
const digestBefore = (profile: Profile) => digestOf(timetableOf(profile));
const digestAfter = (profile: Profile) => digestOf([timetableOf(profile), profile.share]);

const REVIEW = /^[0-9a-f]{24}(?:\.[0-9a-f]{24}){2}$/;
export const isReview = (v: unknown): v is string => typeof v === 'string' && REVIEW.test(v);

export async function reviewOf({ profile, result, next, dropped }: ImportPlan): Promise<string> {
  const { missing, notFound, outsideNetwork } = result;
  const parts = [
    digestBefore(profile),
    digestOf([missing, notFound, result.listOnly.length, outsideNetwork, dropped]),
    digestAfter(asSaved(next)),
  ];
  return (await Promise.all(parts)).join('.');
}

export const isSameTimetable = (review: string, other: string): boolean => review.split('.')[0] === other.split('.')[0];

export async function isApplied(profile: Profile, share: string, review: string): Promise<boolean> {
  return profile.share === wholeText(share) && (await digestAfter(profile)) === review.split('.')[2];
}

export interface Row {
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
  listOnly: ListOnlyKind | null;
}

function rowOf(c: SavedClass): Row {
  const { day, arriveByMin, endMin } = c;
  const slot = { day, arriveByMin, endMin, weeks: JSON.stringify(c.weeks ?? null) };
  if ('kind' in c)
    return { ...slot, venue: '', module: c.module, label: c.module, to: null, chosen: false, skipped: false, listOnly: c.kind };
  const at = { ...slot, venue: oneLine(c.venue ?? ''), listOnly: null };
  return 'to' in c
    ? { ...at, module: c.label.split(' @ ')[0], label: c.label, to: c.to, chosen: c.chosenStop === true, skipped: false }
    : { ...at, module: c.module, label: c.module, to: null, chosen: false, skipped: c.skipped === true };
}

export const importedRows = (profile: Profile): Row[] =>
  [...profileReply(profile).trips, ...profile.unresolved, ...profile.listOnly].map(rowOf);

export const needsStop = (row: Row): boolean => row.to === null && !row.skipped && !row.listOnly;

const isSame = (a: Row, b: Row): boolean =>
  a.label === b.label &&
  a.day === b.day &&
  a.arriveByMin === b.arriveByMin &&
  a.endMin === b.endMin &&
  a.venue === b.venue &&
  a.weeks === b.weeks &&
  a.to === b.to &&
  a.skipped === b.skipped &&
  a.listOnly === b.listOnly;

const isSameSlot = (a: Row, b: Row): boolean => a.module === b.module && a.day === b.day && a.arriveByMin === b.arriveByMin;

const isSamePlace = (a: Row, b: Row): boolean => a.venue === b.venue && a.listOnly === b.listOnly;

const isSameSort = (a: Row, b: Row): boolean => a.module === b.module && !a.listOnly === !b.listOnly;

const losesTrip = (was: Row, row: Row): boolean => !was.listOnly && row.listOnly !== null;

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
  open = pair(open, changed, (row) => (was) => isSameSlot(was, row) && isSamePlace(was, row));
  open = pair(open, changed, (row) => (was) => isSameSlot(was, row) && !losesTrip(was, row));
  const alone = (rows: Row[], row: Row) => rows.filter((r) => isSameSort(r, row)).length === 1;
  const moved = open.filter((row) => alone(open, row) && alone(left, row));
  pair(moved, changed, (row) => (was) => isSameSort(was, row));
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
  | ListOnlyKind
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

const stopName = (code: string): string => landmark(code)?.name ?? displayName(indexGraph(GRAPH).byCode.get(code), code);

export function rowTime({ day, arriveByMin, endMin }: Row, h12: boolean): string {
  const start = clockMin(arriveByMin, h12);
  return m().classTime(day, endMin === undefined ? start : `${start}–${clockMin(endMin, h12)}`);
}

export async function importPreview(plan: ImportPlan, clientH12: boolean): Promise<ImportPreview> {
  const { profile, result } = plan;
  const next = asSaved(plan.next);
  const h12 = hour12(clientH12, profile);
  const when = (row: Row) => rowTime(row, h12);
  const where = (row: Row): string | null => {
    if (row.listOnly) return m()[row.listOnly];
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
  const removed = diff.removed.filter(({ row }) => !(sameTerm && dropped.some((d) => isSameSlot(d.row, row) && isSamePlace(d.row, row))));
  const byHand: Change[] = plan.next.manual.map((c, i) => ({ row: rowOf(c), was: rowOf(profile.manual[i]) }));
  const isMoved = ({ row, was }: Change) => was !== undefined && !isSame(row, was);
  const changed = [...diff.changed, ...byHand.filter(isMoved)];
  const placed = (changes: Change[]) => changes.filter(({ row }) => !needsStop(row) && !row.listOnly);
  const inLink = [...diff.added, ...diff.changed, ...diff.kept];
  const listOnly = (kind: ListOnlyKind) => inLink.filter(({ row }) => row.listOnly === kind);

  const { missing, notFound, outsideNetwork } = result;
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
    inLink.filter(({ row }) => needsStop(row)),
    m().importNeedsStop,
  );
  const online = listOnly('online');
  add('online', online.length, m().importOnline(online.length), m().noTripNeeded, online);
  const venueTba = listOnly('venueTba');
  add('venueTba', venueTba.length, m().importVenueTba(venueTba.length), m().importAgainForVenue, venueTba);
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
