import type { Env } from '../types.ts';
import { answering, answeringSince, readIncidents, readUpstream } from './monitor.ts';
import { BETTER_STOP, BETTER_STOP_TEXT, REASONS, summarize } from './feedback.ts';
import { sessionOk } from '../accounts/passkey.ts';
import { aeSql } from './analytics.ts';
import { COL } from '../analytics-rows.ts';
import { collectState } from './collect.ts';
import { type MailDay, mailOn, utcDay } from '../accounts/mailshare.ts';
import { json, timingSafeEqual } from '../http.ts';
import { aeTime, etaSummary } from './eta.ts';
import { shadowSummary } from './etashadow.ts';
import { DB_ALERT_BYTES, DB_MAX_BYTES, sizeAfter } from './dbsize.ts';
import { sgtDate } from '../timetable/calendar.ts';

const DAY = 86_400_000;
const KEYS_LISTED = 500;
const KEY_ROWS = 10_000;

export async function isOperator(env: Env, req: Request, nowMs = Date.now()): Promise<boolean> {
  return holdsHealthToken(env, req) || (await sessionOk(env.HEALTH_TOKEN, req.headers.get('x-health-token'), nowMs));
}

export function holdsHealthToken(env: Env, req: Request): boolean {
  return sentToken(req, env.HEALTH_TOKEN);
}

export async function canReadTimelapse(env: Env, req: Request, nowMs = Date.now()): Promise<boolean> {
  return sentToken(req, env.TIMELAPSE_TOKEN) || (await isOperator(env, req, nowMs));
}

export async function canReadAppVersion(env: Env, req: Request, nowMs = Date.now()): Promise<boolean> {
  return sentToken(req, env.SCRAPE_TOKEN) || (await isOperator(env, req, nowMs));
}

function sentToken(req: Request, token: string | undefined): boolean {
  const given = req.headers.get('x-health-token');
  return Boolean(token && given && timingSafeEqual(enc.encode(given), enc.encode(token)));
}

const enc = new TextEncoder();

export async function adminStats(env: Env, nowMs: number, fetchImpl: typeof fetch = fetch): Promise<Record<string, unknown>> {
  const db = env.DB;
  const [upstream, incidents, analytics, collect, eta, model] = await Promise.all([
    readUpstream(env),
    readIncidents(env),
    analyticsStats(env, nowMs, fetchImpl),
    collectState(env),
    etaSummary(env, nowMs).catch((err) => ({ error: err instanceof Error ? err.message : String(err) })),
    shadowSummary(env, nowMs).catch((err) => ({ error: err instanceof Error ? err.message : String(err) })),
  ]);
  const out: Record<string, unknown> = {
    now: new Date(nowMs).toISOString(),
    feed: upstream
      ? {
          up: answering(upstream),
          since: new Date(answeringSince(upstream)).toISOString(),
          checkedAt: new Date(upstream.checkedAt).toISOString(),
        }
      : null,
    incidents: incidents
      .slice(0, 5)
      .map((i) => ({ start: new Date(i.start).toISOString(), end: i.end ? new Date(i.end).toISOString() : null, cause: i.cause })),
    analytics,
    collect,
    eta,
    model,
  };
  if (!db) return out;

  const d1 = nowMs - DAY;
  const d7 = nowMs - 7 * DAY;
  const d30 = nowMs - 30 * DAY;
  const counted = await db.batch([
    db
      .prepare(
        `SELECT COUNT(*) AS total, SUM(created > ?1) AS new7, SUM(created > ?2) AS new30,
                SUM(email IS NULL) AS anonymous, SUM(email_added IS NOT NULL) AS upgraded,
                SUM(via = 'app' AND created > ?2 AND email_added IS NOT NULL) AS upgraded30,
                SUM(via = 'app' AND created > ?2) AS installs30
           FROM users`,
      )
      .bind(d7, d30),
    db.prepare(
      `SELECT SUM(json_array_length(json, '$.trips') > 0) AS withTimetable,
              SUM(json_array_length(json, '$.home.stops') > 0) AS withHome
         FROM profiles`,
    ),
    db
      .prepare(
        `SELECT COUNT(DISTINCT CASE WHEN last_seen > ?1 THEN user_id END) AS active1,
                COUNT(DISTINCT CASE WHEN last_seen > ?2 THEN user_id END) AS active7,
                SUM(kind = 'web' AND last_seen > ?2) AS web7
           FROM sessions`,
      )
      .bind(d1, d7),
    db.prepare('SELECT COUNT(*) AS total, SUM(last_used > ?) AS used7 FROM api_keys').bind(d7),
    db.prepare('SELECT COUNT(*) AS n FROM feedback WHERE created > ?').bind(d7),
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM users u JOIN profiles p ON p.user_id = u.id
          WHERE u.via = 'app' AND u.created > ? AND EXISTS (SELECT 1 FROM json_each(p.json, '$.seen') WHERE value = 'onboarding')`,
      )
      .bind(d30),
    db
      .prepare(
        `SELECT COALESCE(platform, 'unknown') AS platform, COUNT(*) AS total,
                SUM(CASE WHEN last_seen > ? THEN 1 ELSE 0 END) AS active7
           FROM sessions WHERE kind = 'device' GROUP BY 1 ORDER BY total DESC`,
      )
      .bind(d7),
    db
      .prepare(
        `SELECT client, SUM(last_seen > ?1) AS n, SUM(last_seen > ?2) AS d30, SUM(last_seen > ?3) AS d90 FROM sessions
          WHERE kind = 'device' AND client IS NOT NULL AND last_seen > ?3 GROUP BY 1 ORDER BY d90 DESC, n DESC LIMIT 40`,
      )
      .bind(d7, d30, nowMs - 90 * DAY),
    db
      .prepare(
        `SELECT date((created + 8 * 3600000) / 1000, 'unixepoch') AS day, COUNT(*) AS n
           FROM users WHERE created > ? GROUP BY 1 ORDER BY 1`,
      )
      .bind(d30),
    db.prepare(
      `SELECT f.id, f.created, f.kind, f.reason, f.note, f.platform, f.app_version AS appVersion, f.context, f.reply_to AS replyTo, u.email
         FROM feedback f JOIN users u ON u.id = f.user_id ORDER BY f.created DESC LIMIT 25`,
    ),
    db.prepare(
      `SELECT k.id, k.name, k.hint, k.created, k.last_used AS lastUsed, k.user_id AS userId, u.email
         FROM api_keys k JOIN users u ON u.id = k.user_id ORDER BY k.last_used IS NULL, k.last_used DESC LIMIT ${KEYS_LISTED}`,
    ),
    mailOn(db, utcDay(nowMs)),
  ]);
  const [u, p, s, k, f, o, dev, cli, sign, fb, kl, sm] = counted;
  const row = (r: D1Result) => (r.results?.[0] ?? {}) as Record<string, number | null>;
  const n = (v: number | null | undefined) => v ?? 0;
  const [users, profiles, sessions, apiKeys] = [row(u), row(p), row(s), row(k)];
  const feedback = fb.results as Array<{
    id: string;
    created: number;
    kind: string;
    reason: string | null;
    note: string;
    platform: string;
    appVersion: string | null;
    context: string | null;
    replyTo: string | null;
    email: string | null;
  }>;
  const keyList = kl.results as Array<{
    id: string;
    name: string;
    hint: string;
    created: number;
    lastUsed: number | null;
    userId: string;
    email: string | null;
  }>;

  return {
    ...out,
    database: { bytes: sizeAfter(counted), alertBytes: DB_ALERT_BYTES, maxBytes: DB_MAX_BYTES },
    accounts: {
      total: n(users.total),
      new7d: n(users.new7),
      new30d: n(users.new30),
      withTimetable: n(profiles.withTimetable),
      withHome: n(profiles.withHome),
      active1d: n(sessions.active1),
      active7d: n(sessions.active7),
      webSessions7d: n(sessions.web7),
      anonymous: n(users.anonymous),
    },
    signInMail: (sm.results as MailDay[]).map(({ share, sent, refused, refused_at, failed, failed_at }) => ({
      share,
      sent,
      refused,
      lastRefused: refused_at === null ? null : new Date(refused_at).toISOString(),
      failed,
      lastFailed: failed_at === null ? null : new Date(failed_at).toISOString(),
    })),
    apps: {
      installs30d: n(users.installs30),
      onboarded30d: n(row(o).n),
      addedEmail: n(users.upgraded),
      addedEmail30d: n(users.upgraded30),
    },
    devices: dev.results,
    clients: cli.results,
    signups: sign.results,
    apiKeys: {
      total: n(apiKeys.total),
      used7d: n(apiKeys.used7),
      list: keyList.map((key) => ({
        ...key,
        created: new Date(key.created).toISOString(),
        lastUsed: key.lastUsed === null ? null : new Date(key.lastUsed).toISOString(),
      })),
    },
    feedback: {
      last7d: n(row(f).n),
      latest: feedback.map((f) => ({
        ...f,
        created: new Date(f.created).toISOString(),
        reason: f.reason ? (f.reason === BETTER_STOP ? BETTER_STOP_TEXT : (REASONS[f.reason as keyof typeof REASONS] ?? f.reason)) : null,
        answer: summarize(f.context),
        context: f.context ? JSON.parse(f.context) : null,
      })),
    },
  };
}

const SG_DAY = `formatDateTime(timestamp, '%Y-%m-%d', 'Asia/Singapore')`;

const CRASHES_SHOWN = 25;
const CRASH_ROWS = 100;
const CRASH_TOTAL_ROWS = 10_000;
const LEGACY_SHOWN = 100;

async function analyticsStats(env: Env, nowMs: number, fetchImpl: typeof fetch): Promise<Record<string, unknown> | null> {
  if (!env.ANALYTICS_TOKEN || !env.CF_ACCOUNT_ID) return null;
  const sql = (q: string) => aeSql(env, q, fetchImpl);
  const dataset = env.AE_DATASET || 'terminus';
  const keysFrom = sgtDate(nowMs - 7 * DAY);
  const { answer, error, timelapse: poll, active: act, apperror: crash, legacy: old, settings: set, next, apikey: key } = COL;
  try {
    const [
      dismissed,
      [
        daily,
        quality,
        routeErrors,
        timelapse,
        active,
        appErrors,
        appErrorVersions,
        appErrorTotals,
        legacy,
        legacyTotals,
        settings,
        nextMs,
        keyUse,
        keyRoutes,
        cronErrors,
      ],
    ] = await Promise.all([
      dismissedCrashes(env),
      Promise.all([
        sql(`SELECT ${SG_DAY} AS day,
                  if(${error.kind} = 'error' AND NOT startsWith(${error.route}, '/'), 'background', ${answer.kind}) AS kind,
                  SUM(_sample_interval) AS n FROM ${dataset}
           WHERE timestamp > NOW() - INTERVAL '15' DAY AND ${answer.kind} IN ('answer', 'error')
           GROUP BY day, kind ORDER BY day`),
        sql(`SELECT ${answer.quality} AS quality, SUM(_sample_interval) AS n FROM ${dataset}
           WHERE timestamp > NOW() - INTERVAL '7' DAY AND ${answer.kind} = 'answer' GROUP BY quality ORDER BY n DESC`),
        sql(`SELECT ${error.route} AS route, SUM(_sample_interval) AS n FROM ${dataset}
           WHERE timestamp > NOW() - INTERVAL '7' DAY AND ${error.kind} = 'error' AND NOT startsWith(${error.route}, 'cron ')
           GROUP BY route ORDER BY n DESC LIMIT 10`),
        sql(`SELECT ${SG_DAY} AS day, ${poll.outcome} AS outcome, SUM(_sample_interval) AS n FROM ${dataset}
           WHERE timestamp > NOW() - INTERVAL '14' DAY AND ${poll.kind} = 'timelapse' GROUP BY day, outcome ORDER BY day`),
        sql(`SELECT ${act.day} AS day, ${act.scope} AS scope, ${act.name} AS name, max(${act.d1}) AS d1, max(${act.d7}) AS d7, max(${act.d30}) AS d30 FROM ${dataset}
           WHERE timestamp > NOW() - INTERVAL '31' DAY AND ${act.kind} = 'active' GROUP BY day, scope, name ORDER BY day`),
        sql(`SELECT ${crash.fingerprint} AS fingerprint, ${crash.platform} AS platform, ${crash.type} AS type, ${crash.message} AS message, ${crash.stack} AS stack,
                  SUM(_sample_interval) AS n, SUM(_sample_interval * ${crash.fatal}) AS fatal, max(timestamp) AS last FROM ${dataset}
           WHERE timestamp > NOW() - INTERVAL '7' DAY AND ${crash.kind} = 'apperror'
           GROUP BY fingerprint, platform, type, message, stack ORDER BY n DESC LIMIT ${CRASH_ROWS}`),
        sql(`SELECT ${crash.fingerprint} AS fingerprint, ${crash.version} AS version, ${crash.os} AS os, SUM(_sample_interval) AS n FROM ${dataset}
           WHERE timestamp > NOW() - INTERVAL '7' DAY AND ${crash.kind} = 'apperror'
           GROUP BY fingerprint, version, os ORDER BY n DESC LIMIT ${CRASH_ROWS * 5}`),
        sql(`SELECT ${crash.fingerprint} AS fingerprint, ${crash.platform} AS platform,
                  SUM(_sample_interval) AS n, SUM(_sample_interval * ${crash.fatal}) AS fatal, max(timestamp) AS last FROM ${dataset}
           WHERE timestamp > NOW() - INTERVAL '7' DAY AND ${crash.kind} = 'apperror'
           GROUP BY fingerprint, platform ORDER BY n DESC LIMIT ${CRASH_TOTAL_ROWS}`),
        sql(`SELECT ${old.what} AS what, ${old.client} AS client, ${old.route} AS route, SUM(_sample_interval) AS n, max(timestamp) AS last FROM ${dataset}
           WHERE timestamp > NOW() - INTERVAL '30' DAY AND ${old.kind} = 'legacy'
           GROUP BY what, client, route ORDER BY n DESC LIMIT ${LEGACY_SHOWN + 1}`),
        sql(`SELECT ${old.what} AS what, SUM(_sample_interval) AS n, max(timestamp) AS last FROM ${dataset}
           WHERE timestamp > NOW() - INTERVAL '30' DAY AND ${old.kind} = 'legacy' GROUP BY what`),
        sql(`SELECT ${set.day} AS day, ${set.setting} AS setting, ${set.value} AS value, max(${set.n}) AS n, max(${set.of}) AS of FROM ${dataset}
           WHERE timestamp > NOW() - INTERVAL '31' DAY AND ${set.kind} = 'settings' GROUP BY day, setting, value ORDER BY day`),
        sql(`SELECT quantileExactWeighted(0.5)(${next.tookMs}, _sample_interval) AS p50,
                  quantileExactWeighted(0.95)(${next.tookMs}, _sample_interval) AS p95, SUM(_sample_interval) AS n FROM ${dataset}
           WHERE timestamp > NOW() - INTERVAL '1' DAY AND ${next.kind} = 'next'`),
        sql(`SELECT ${key.keyId} AS keyId, ${SG_DAY} AS day, ${key.outcome} AS outcome, SUM(_sample_interval) AS n FROM ${dataset}
           WHERE timestamp > NOW() - INTERVAL '9' DAY AND ${key.kind} = 'apikey' AND ${SG_DAY} >= '${keysFrom}'
           GROUP BY keyId, day, outcome ORDER BY day DESC LIMIT ${KEY_ROWS}`),
        sql(`SELECT ${key.keyId} AS keyId, ${key.route} AS route, SUM(_sample_interval) AS n FROM ${dataset}
           WHERE timestamp > NOW() - INTERVAL '9' DAY AND ${key.kind} = 'apikey' AND ${SG_DAY} >= '${keysFrom}'
           GROUP BY keyId, route ORDER BY n DESC LIMIT ${KEY_ROWS}`),
        sql(`SELECT ${error.route} AS route, SUM(_sample_interval) AS n FROM ${dataset}
           WHERE timestamp > NOW() - INTERVAL '7' DAY AND ${error.kind} = 'error' AND startsWith(${error.route}, 'cron ')
           GROUP BY route`),
      ]),
    ]);
    const crashes = undismissed(groupErrors(appErrors, appErrorVersions), dismissed).slice(0, CRASHES_SHOWN);
    const oldWays = legacy.slice(0, LEGACY_SHOWN);
    return {
      daily,
      quality,
      errors: [...cronErrors, ...routeErrors].sort((a, b) => Number(b.n) - Number(a.n)),
      timelapse,
      active,
      appErrors: crashes,
      appErrorsUnlisted: unlistedCrashes(undismissed(groupErrors(appErrorTotals, []), dismissed), crashes),
      legacy: oldWays,
      legacyUnlisted: legacy.length > LEGACY_SHOWN ? unlistedLegacy(legacyTotals, oldWays) : [],
      settings,
      next: nextTook(nextMs),
      keys: keyUse,
      keyRoutes,
      keysCut: keyUse.length >= KEY_ROWS || keyRoutes.length >= KEY_ROWS,
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

export function nextTook(rows: Record<string, unknown>[]): { p50: number; p95: number; n: number } | null {
  const r = rows[0];
  const [p50, p95, n] = [r?.p50, r?.p95, r?.n].map(Number);
  if (!n || !Number.isFinite(p50) || !Number.isFinite(p95)) return null;
  return { p50: Math.round(p50), p95: Math.round(p95), n };
}

export function groupErrors(rows: Record<string, unknown>[], versions: Record<string, unknown>[]): Record<string, unknown>[] {
  const out = new Map<
    string,
    {
      fingerprint: string;
      platform: string;
      type: string;
      message: string;
      stack: string;
      n: number;
      fatal: number;
      last: string;
      top: number;
      versions: { version: string; os: string; n: number }[];
    }
  >();
  for (const r of rows) {
    const fp = String(r.fingerprint);
    const n = Number(r.n);
    const e = out.get(fp);
    const last = String(r.last);
    if (!e) {
      out.set(fp, {
        fingerprint: fp,
        platform: String(r.platform),
        type: String(r.type),
        message: String(r.message),
        stack: String(r.stack),
        n,
        fatal: Number(r.fatal),
        last,
        top: n,
        versions: [],
      });
      continue;
    }
    e.n += n;
    e.fatal += Number(r.fatal);
    if (last > e.last) e.last = last;
    if (n > e.top) Object.assign(e, { message: String(r.message), stack: String(r.stack), top: n });
  }
  for (const v of versions) out.get(String(v.fingerprint))?.versions.push({ version: String(v.version), os: String(v.os), n: Number(v.n) });
  return [...out.values()].sort((a, b) => b.n - a.n).map(({ top: _top, ...e }) => e);
}

function unlistedCrashes(
  all: Record<string, unknown>[],
  listed: Record<string, unknown>[],
): { platform: string; errors: number; n: number; fatal: number }[] {
  const shown = new Set(listed.map((e) => e.fingerprint));
  const out = new Map<string, { platform: string; errors: number; n: number; fatal: number }>();
  for (const e of all) {
    if (shown.has(e.fingerprint)) continue;
    const platform = String(e.platform);
    const rest = out.get(platform) ?? { platform, errors: 0, n: 0, fatal: 0 };
    rest.errors++;
    rest.n += Number(e.n);
    rest.fatal += Number(e.fatal);
    out.set(platform, rest);
  }
  return [...out.values()];
}

function unlistedLegacy(
  totals: Record<string, unknown>[],
  listed: Record<string, unknown>[],
): { what: string; n: number; last: string | null }[] {
  return totals
    .map((t) => {
      const shown = listed.filter((r) => r.what === t.what);
      const n = Number(t.n) - shown.reduce((sum, r) => sum + Number(r.n), 0);
      return { what: String(t.what), n, last: shown.length ? null : String(t.last) };
    })
    .filter((r) => r.n > 0);
}

const DISMISSED_KEY = 'config:crashes:dismissed';
const DISMISSED_KEEP_MS = 8 * 86_400_000;

export async function dismissedCrashes(env: Env): Promise<Record<string, number>> {
  try {
    const v = JSON.parse((await env.KV.get(DISMISSED_KEY)) ?? '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

export function undismissed<T extends Record<string, unknown>>(crashes: T[], dismissed: Record<string, number>): T[] {
  return crashes.filter((e) => !(dismissed[String(e.fingerprint)] >= aeTime(e.last)));
}

export async function handleDeleteReport(req: Request, env: Env, nowMs: number): Promise<Response> {
  if (!(await isOperator(env, req, nowMs))) return json({ error: 'not found' }, 404);
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405, { allow: 'POST' });
  const b = (await req.json().catch(() => null)) as { id?: unknown } | null;
  const id = typeof b?.id === 'string' && /^[\w-]{1,64}$/.test(b.id) ? b.id : null;
  if (!id) return json({ error: 'id must be a report id' }, 400);
  await env.DB?.prepare('DELETE FROM feedback WHERE id = ?').bind(id).run();
  return new Response(null, { status: 204 });
}

export async function handleDismissCrash(req: Request, env: Env, nowMs: number): Promise<Response> {
  if (!(await isOperator(env, req, nowMs))) return json({ error: 'not found' }, 404);
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405, { allow: 'POST' });
  const b = (await req.json().catch(() => null)) as { fingerprint?: unknown } | null;
  const fingerprint = typeof b?.fingerprint === 'string' && /^[0-9a-f]{1,32}$/.test(b.fingerprint) ? b.fingerprint : null;
  if (!fingerprint) return json({ error: 'fingerprint must be a crash report fingerprint' }, 400);
  const kept = Object.entries(await dismissedCrashes(env)).filter(([, at]) => nowMs - at < DISMISSED_KEEP_MS);
  await env.KV.put(DISMISSED_KEY, JSON.stringify(Object.fromEntries([...kept, [fingerprint, nowMs]])));
  return new Response(null, { status: 204 });
}
