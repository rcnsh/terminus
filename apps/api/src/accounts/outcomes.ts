import { endOfDayMs, sgtDate } from '../answer/trip.ts';
import { m } from '../i18n.ts';

export type Outcome = 'boarded' | 'missed' | 'skipped' | 'arrived' | 'none';
export type PrefKind = 'earlier' | 'quiet';

export const KEEP_DAYS = 35;
export const MISSES = 3;
export const MISS_DAYS = 30;
export const SKIPS = 3;
export const DISMISS_DAYS = 30;

const DAY_MS = 86_400_000;

const dayStart = (nowMs: number): number => endOfDayMs(nowMs) - DAY_MS;
export const keptSince = (nowMs: number): number => dayStart(nowMs) - KEEP_DAYS * DAY_MS;

export interface Suggestion {
  id: string;
  text: string;
  accept: string;
  dismiss: string;
}

export interface TripPrefs {
  earlier: Set<string>;
  quiet: Set<string>;
  suggestion: Suggestion | null;
}

export const NO_PREFS: TripPrefs = { earlier: new Set(), quiet: new Set(), suggestion: null };

export const MAX_DAY_OUTCOMES = 32;

export function outcomeWrite(
  db: D1Database,
  userId: string,
  key: string,
  outcome: Exclude<Outcome, 'none'> | 'clear',
  nowMs: number,
): D1PreparedStatement {
  if (outcome === 'clear')
    return db.prepare('DELETE FROM trip_outcomes WHERE user_id = ? AND trip_key = ? AND day = ?').bind(userId, key, sgtDate(nowMs));
  const day = sgtDate(nowMs);
  return db
    .prepare(
      `INSERT INTO trip_outcomes (user_id, trip_key, day, outcome, at)
       SELECT ?, ?, ?, ?, ?
        WHERE (SELECT COUNT(*) FROM trip_outcomes WHERE user_id = ? AND day = ?) < ?
           OR EXISTS (SELECT 1 FROM trip_outcomes WHERE user_id = ? AND trip_key = ? AND day = ?)
       ON CONFLICT (user_id, trip_key, day) DO UPDATE SET outcome = excluded.outcome, at = excluded.at`,
    )
    .bind(userId, key, day, outcome, dayStart(nowMs), userId, day, MAX_DAY_OUTCOMES, userId, key, day);
}

export const MAX_PREFS = 48;

export async function setPref(
  db: D1Database,
  userId: string,
  key: string,
  pref: PrefKind,
  choice: 'accept' | 'dismiss' | 'undo',
  label: string | null,
  nowMs: number,
): Promise<void> {
  const stmts = [
    db.prepare("DELETE FROM trip_prefs WHERE user_id = ? AND trip_key = ? AND pref IN (?, 'no-' || ?)").bind(userId, key, pref, pref),
  ];
  if (choice !== 'undo') {
    stmts.push(
      db
        .prepare('INSERT INTO trip_prefs (user_id, trip_key, pref, label, set_at) VALUES (?, ?, ?, ?, ?)')
        .bind(userId, key, choice === 'accept' ? pref : `no-${pref}`, label, nowMs),
      db
        .prepare('DELETE FROM trip_outcomes WHERE user_id = ? AND trip_key = ? AND outcome = ?')
        .bind(userId, key, pref === 'earlier' ? 'missed' : 'skipped'),
      db
        .prepare(
          'DELETE FROM trip_prefs WHERE user_id = ? AND rowid IN (SELECT rowid FROM trip_prefs WHERE user_id = ? ORDER BY set_at DESC, rowid DESC LIMIT -1 OFFSET ?)',
        )
        .bind(userId, userId, MAX_PREFS),
    );
  }
  await db.batch(stmts);
}

export interface Choice {
  trip: string;
  pref: PrefKind;
  label: string | null;
  since: string;
}

type ChoiceRow = Omit<Choice, 'since'> & { setAt: number };

const choicesQuery = (db: D1Database, userId: string) =>
  db
    .prepare(
      "SELECT trip_key AS trip, pref, label, set_at AS setAt FROM trip_prefs WHERE user_id = ? AND pref IN ('earlier', 'quiet') ORDER BY set_at",
    )
    .bind(userId);

const asChoice = (r: ChoiceRow): Choice => ({ trip: r.trip, pref: r.pref, label: r.label, since: new Date(r.setAt).toISOString() });

export async function listPrefs(db: D1Database, userId: string): Promise<Choice[]> {
  return (await choicesQuery(db, userId).all<ChoiceRow>()).results.map(asChoice);
}

export async function choicesAndHistory(db: D1Database, userId: string): Promise<{ choices: Choice[]; history: number }> {
  const [choices, kept] = await db.batch([
    choicesQuery(db, userId),
    db.prepare('SELECT COUNT(*) AS n FROM trip_outcomes WHERE user_id = ?').bind(userId),
  ]);
  return { choices: (choices.results as ChoiceRow[]).map(asChoice), history: (kept.results as { n: number }[])[0]?.n ?? 0 };
}

export type TripOf = (key: string) => { label: string; runsOn: (atMs: number) => boolean } | null;

interface OutcomeRow {
  trip_key: string;
  day: string;
  outcome: Outcome;
  at: number;
}

export async function tripPrefs(
  db: D1Database,
  userId: string,
  nowMs: number,
  tripOf: TripOf,
  first: D1PreparedStatement[] = [],
): Promise<TripPrefs> {
  const read = await db.batch([...first, ...prefsQueries(db, userId, nowMs)]);
  return prefsFrom(read.slice(first.length), nowMs, tripOf);
}

export const prefsQueries = (db: D1Database, userId: string, nowMs: number): D1PreparedStatement[] => [
  db
    .prepare('SELECT trip_key, day, outcome, at FROM trip_outcomes WHERE user_id = ? AND at >= ? ORDER BY at DESC LIMIT 200')
    .bind(userId, keptSince(nowMs)),
  db.prepare('SELECT trip_key, pref, set_at FROM trip_prefs WHERE user_id = ?').bind(userId),
];

const dayNumber = (day: string) => Date.parse(day) / DAY_MS;

export function prefsFrom([rows, prefs]: D1Result[], nowMs: number, tripOf: TripOf): TripPrefs {
  const outcomes = (rows.results ?? []) as OutcomeRow[];
  const chosen = (prefs.results ?? []) as Array<{ trip_key: string; pref: string; set_at: number }>;

  const has = (key: string, pref: string, withinMs = Infinity) =>
    chosen.some((c) => c.trip_key === key && c.pref === pref && nowMs - c.set_at < withinMs);
  const earlier = new Set(chosen.filter((c) => c.pref === 'earlier').map((c) => c.trip_key));
  const quiet = new Set(chosen.filter((c) => c.pref === 'quiet').map((c) => c.trip_key));
  const today = dayNumber(sgtDate(nowMs));

  return { earlier, quiet, suggestion: suggest() };

  function suggest(): Suggestion | null {
    const byTrip = new Map<string, OutcomeRow[]>();
    for (const o of outcomes) byTrip.set(o.trip_key, [...(byTrip.get(o.trip_key) ?? []), o]);
    for (const [key, list] of byTrip) {
      const trip = tripOf(key);
      if (!trip) continue;
      const { label } = trip;
      if (!quiet.has(key) && !has(key, 'no-quiet', DISMISS_DAYS * DAY_MS) && skippedEach(list.slice(0, SKIPS), trip.runsOn)) {
        return { id: `quiet:${key}`, text: m().suggestQuiet(label, SKIPS), accept: m().stopReminders, dismiss: m().keepThem };
      }
      const misses = list.filter((o) => o.outcome === 'missed' && nowMs - o.at < MISS_DAYS * DAY_MS).length;
      if (!earlier.has(key) && !has(key, 'no-earlier', DISMISS_DAYS * DAY_MS) && misses >= MISSES) {
        return { id: `earlier:${key}`, text: m().suggestEarlier(label, misses), accept: m().leaveEarlier, dismiss: m().noThanks };
      }
    }
    return null;
  }

  function skippedEach(last: OutcomeRow[], runsOn: (atMs: number) => boolean): boolean {
    if (last.length < SKIPS || last.some((o) => o.outcome !== 'skipped')) return false;
    const skipped = new Set(last.map((o) => dayNumber(o.day)));
    for (let day = Math.min(...skipped); day < today; day += 7) if (!skipped.has(day) && runsOn(day * DAY_MS)) return false;
    return true;
  }
}

export async function clearHistory(db: D1Database, userId: string): Promise<number> {
  const r = await db.prepare('DELETE FROM trip_outcomes WHERE user_id = ?').bind(userId).run();
  return r.meta.changes ?? 0;
}

export async function exportOutcomes(db: D1Database, userId: string): Promise<{ tripOutcomes: unknown[]; tripChoices: unknown[] }> {
  const [o, p] = await db.batch([
    db.prepare('SELECT trip_key AS trip, day, outcome FROM trip_outcomes WHERE user_id = ? ORDER BY at').bind(userId),
    db.prepare('SELECT trip_key AS trip, pref, label, set_at AS setAt FROM trip_prefs WHERE user_id = ? ORDER BY set_at').bind(userId),
  ]);
  return {
    tripOutcomes: o.results ?? [],
    tripChoices: ((p.results ?? []) as Array<{ trip: string; pref: string; label: string | null; setAt: number }>).map((r) => ({
      ...r,
      setAt: new Date(r.setAt).toISOString(),
    })),
  };
}
