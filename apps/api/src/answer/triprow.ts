import type { DayRecord } from './trip.ts';
import type { Env } from '../types.ts';

export const SEED_REV = 0;

export interface RowedAsk {
  again?: boolean;
}

export interface Rowed {
  written: boolean;
  rev: number;
}

export async function writeDayRow(db: D1Database, userId: string, day: DayRecord, rev: number): Promise<boolean> {
  const written = await db
    .prepare(
      `INSERT INTO trip_days (user_id, date, rev, day)
       SELECT id, ?, ?, ? FROM users WHERE id = ?
       ON CONFLICT(user_id) DO UPDATE SET date = excluded.date, rev = excluded.rev, day = excluded.day
        WHERE excluded.date > trip_days.date OR (excluded.date = trip_days.date
              AND (excluded.rev > trip_days.rev OR (excluded.rev = trip_days.rev AND trip_days.day = 'null')))`,
    )
    .bind(day.date, rev, JSON.stringify(day), userId)
    .run();
  return (written.meta?.changes ?? 0) > 0;
}

export const readsDayRows = (env: Env): boolean => env.TRIP_ROWS === 'on' && Boolean(env.TRIPS);

export function dayFromRow(json: string | null | undefined): DayRecord | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as DayRecord;
  } catch {
    return null;
  }
}

export async function distrustDayRow(db: D1Database, userId: string, date: string, rev: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO trip_days (user_id, date, rev, day)
       SELECT id, ?, ?, 'null' FROM users WHERE id = ?
       ON CONFLICT(user_id) DO UPDATE SET date = excluded.date, rev = MAX(excluded.rev, trip_days.rev), day = excluded.day`,
    )
    .bind(date, rev, userId)
    .run();
}

export async function endDayRow(db: D1Database, userId: string, date: string): Promise<void> {
  await db.prepare('DELETE FROM trip_days WHERE user_id = ? AND date <= ?').bind(userId, date).run();
}

export const pastDayRows = (db: D1Database, today: string): D1PreparedStatement =>
  db.prepare('DELETE FROM trip_days WHERE date < ?').bind(today);
