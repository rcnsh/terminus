import type { Env } from '../types.ts';
import { INBOX_MAIL_KEEP_MS, busySince, utcDay } from '../accounts/mailshare.ts';
import { KEEP_DAYS } from '../accounts/outcomes.ts';
import { FEEDBACK_KEEP_DAYS } from './feedback.ts';
import { KEEP_SEEN_DAYS } from '../answer/crowd.ts';
import { sgtDate } from '../timetable/calendar.ts';
import { sizeAfter } from './dbsize.ts';
import { callsLeft } from '../timing.ts';

const DAY = 86_400_000;
export const DEVICE_IDLE_MS = 90 * DAY;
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
  sweep('old sign-in links', 'magic_links', 'expires < ?', 1_000, (now) => now),
  sweep('old app sign-ins', 'login_requests', 'expires < ?', 1_000, (now) => now),
  sweep('old pairing codes', 'pair_codes', 'expires < ?', 5_000, (now) => now),
  sweep('old trip days', 'trip_days', 'date < ?', 1_000, (now) => sgtDate(now)),
  sweep('old sign-in email counts', 'signin_mail', 'day < ?', 1_000, (now) => utcDay(now - DAY)),
  sweep('old wrong-code counts', 'wrong_codes', 'day < ?', 5_000, (now) => utcDay(now)),
  sweep('old inbox counts', 'inbox_mail', 'at <= ?', 5_000, (now) => now - INBOX_MAIL_KEEP_MS),
  sweep('old form counts', 'form_asks', 'minute < ?', 1_000, (now) => busySince(now)),
];

export const DAILY: Sweep[] = [
  sweep('old web sessions', 'sessions', "kind = 'web' AND expires < ?", 1_000, (now) => now),
  sweep('idle devices', 'sessions', "kind = 'device' AND last_seen < ?", 1_000, (now) => now - DEVICE_IDLE_MS),
  sweep('old trip outcomes', 'trip_outcomes', 'at < ?', 5_000, (now) => now - KEEP_DAYS * DAY),
  sweep('old reports', 'feedback', 'created < ?', 1_000, (now) => now - FEEDBACK_KEEP_DAYS * DAY),
  sweep('old crowd sightings', 'crowd_seen', 'day < ?', 5_000, (now) => sgtDate(now - KEEP_SEEN_DAYS * DAY)),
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
