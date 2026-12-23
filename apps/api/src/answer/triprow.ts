import type { DayRecord } from './trip.ts';

export interface Rowed {
  written: boolean;
  rev: number;
}

export async function writeDayRow(db: D1Database, userId: string, day: DayRecord, rev: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO trip_days (user_id, date, rev, day)
       SELECT id, ?, ?, ? FROM users WHERE id = ?
       ON CONFLICT(user_id) DO UPDATE SET date = excluded.date, rev = excluded.rev, day = excluded.day
        WHERE excluded.date > trip_days.date OR (excluded.date = trip_days.date
              AND (excluded.rev > trip_days.rev OR (excluded.rev = trip_days.rev AND trip_days.day = 'null')))`,
    )
    .bind(day.date, rev, JSON.stringify(day), userId)
    .run();
}

export async function endDayRow(db: D1Database, userId: string, date: string): Promise<void> {
  await db.prepare('DELETE FROM trip_days WHERE user_id = ? AND date <= ?').bind(userId, date).run();
}

export const pastDayRows = (db: D1Database, today: string): D1PreparedStatement =>
  db.prepare('DELETE FROM trip_days WHERE date < ?').bind(today);
