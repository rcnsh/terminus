import type { Env } from '../types.ts';
import { FEEDBACK_KEEP_DAYS } from './feedback.ts';
import { sgtDate } from '../timetable/calendar.ts';
import { sizeAfter } from './dbsize.ts';
import { callsLeft } from '../timing.ts';

const DAY = 86_400_000;
export const IDLE_DAYS = 150;
export const IDLE_MS = IDLE_DAYS * DAY;
export const SLICES = 10;
export const SWEEP_BUDGET_MS = 5 * 60_000;

export interface Sweep {
  name: string;
  sql: string;
  slice: number;
  before: (nowMs: number) => number | string;
}

const sweep = (name: string, table: string, old: string, slice: number, before: Sweep['before']): Sweep => ({
  name,
  sql: `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${old} LIMIT ?)`,
  slice,
  before,
});

export const EVERY_RUN: Sweep[] = [
  sweep('old pairing codes', 'pair_codes', 'expires < ?', 5_000, (now) => now),
  sweep('old trip days', 'trip_days', 'date < ?', 1_000, (now) => sgtDate(now)),
  sweep('trip history', 'trip_outcomes', 'at <= ?', 5_000, (now) => now),
  sweep('trip choices', 'trip_prefs', 'set_at <= ?', 5_000, (now) => now),
];

export const DAILY: Sweep[] = [
  sweep('old web sessions', 'sessions', "kind = 'web' AND expires < ?", 1_000, (now) => now),
  sweep('idle devices', 'sessions', "kind = 'device' AND last_seen < ?", 1_000, (now) => now - IDLE_MS),
  sweep('unused sessions', 'sessions', 'unused = 1 AND created < ?', 1_000, (now) => now - DAY),
  sweep('old reports', 'feedback', 'created < ?', 1_000, (now) => now - FEEDBACK_KEEP_DAYS * DAY),
];

export type Step = (name: string, fn: () => Promise<unknown>) => Promise<unknown>;

export async function clearOld(
  db: D1Database,
  sweeps: Sweep[],
  nowMs: number,
  until: number,
  step: Step,
): Promise<{ cleared: string[]; bytes: number | null }> {
  const out: { cleared: string[]; bytes: number | null } = { cleared: [], bytes: null };
  for (const { name, sql, slice, before } of sweeps) {
    await step(name, async () => {
      const statement = db.prepare(sql).bind(before(nowMs), slice);
      for (let i = 0; i < SLICES && Date.now() < until && callsLeft() > 0; i++) {
        const deleted = await statement.run();
        out.bytes = sizeAfter([deleted]) ?? out.bytes;
        if ((deleted.meta.changes ?? 0) < slice) {
          out.cleared.push(name);
          return;
        }
      }
    });
  }
  return out;
}

const SWEPT_KEY = 'housekeeping:day';

export async function clearDaily(env: Env, nowMs: number, until: number, step: Step): Promise<void> {
  const today = sgtDate(nowMs);
  const mark = (await env.KV.get(SWEPT_KEY).catch(() => null)) ?? '';
  if (mark === today) return;
  const done = mark.startsWith(`${today} `) ? mark.slice(today.length + 1).split(',') : [];
  const left = DAILY.filter(({ name }) => !done.includes(name));
  const { cleared } = await clearOld(env.DB!, left, nowMs, until, step);
  if (!cleared.length) return;
  const now = cleared.length === left.length ? today : `${today} ${[...done, ...cleared].join(',')}`;
  await step('what is done today', () => env.KV.put(SWEPT_KEY, now, { expirationTtl: 2 * 86_400 }));
}
