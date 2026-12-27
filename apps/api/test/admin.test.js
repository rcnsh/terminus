import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeAnalytics, makeEnv, makeFetch, makeKV, named } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import { adminStats, isOperator, nextTook } from '../src/ops/admin.ts';
import { logError } from '../src/ops/analytics.ts';
import { runCron } from '../src/ops/monitor.ts';
import { DAILY, EVERY_RUN } from '../src/ops/sweeps.ts';
import { COL } from '../src/analytics-rows.ts';

test('the dashboard asks Analytics Engine with the token, and says so when it fails', async () => {
  const asked = [];
  const fetchImpl = async (url, init) => {
    asked.push({ url, auth: init.headers.authorization });
    return new Response(JSON.stringify({ data: [{ day: '2026-09-30', kind: 'answer', n: 12 }] }));
  };
  const env = { KV: makeKV(), ANALYTICS_TOKEN: 'ae-token', CF_ACCOUNT_ID: 'acct' };
  const s = await adminStats(env, Date.now(), fetchImpl);
  assert.ok(
    asked.every((a) => a.url === 'https://api.cloudflare.com/client/v4/accounts/acct/analytics_engine/sql' && a.auth === 'Bearer ae-token'),
  );
  assert.deepEqual(s.analytics.daily, [{ day: '2026-09-30', kind: 'answer', n: 12 }]);

  const down = await adminStats(env, Date.now(), async () => new Response('no', { status: 403 }));
  assert.deepEqual(down.analytics, { error: 'Analytics Engine answered 403' });
});

test('the new installs funnel counts an email only on an account the app opened this month', async () => {
  const now = Date.parse('2026-12-28T04:00:00Z');
  const daysAgo = (n) => now - n * 86_400_000;
  const DB = makeD1();
  const add = DB._db.prepare('INSERT INTO users (id, email, created, last_seen, via, email_added) VALUES (?, ?, ?, ?, ?, ?)');
  for (const [id, via, created, emailAdded] of [
    ['new-app-with-email', 'app', 5, 2],
    ['new-app-without', 'app', 5, null],
    ['old-app', 'app', 90, 2],
    ['old-web', 'web', 90, 2],
    ['new-web', 'web', 5, 2],
  ])
    add.run(id, emailAdded === null ? null : `${id}@example.test`, daysAgo(created), now, via, emailAdded && daysAgo(emailAdded));
  const { apps } = await adminStats({ KV: makeKV(), DB }, now);
  assert.equal(apps.installs30d, 2);
  assert.equal(apps.addedEmail30d, 1);
  assert.equal(apps.addedEmail, 4, 'the all-time count takes every account');
});

test('operator check: needs the configured token, exactly', async () => {
  const req = (t) => new Request('https://x.test/api/admin/stats', { headers: t ? { 'x-health-token': t } : {} });
  assert.equal(await isOperator({ HEALTH_TOKEN: 'abc' }, req('abc')), true);
  assert.equal(await isOperator({ HEALTH_TOKEN: 'abc' }, req('abd')), false);
  assert.equal(await isOperator({ HEALTH_TOKEN: 'abc' }, req('abcd')), false);
  assert.equal(await isOperator({ HEALTH_TOKEN: 'abc' }, req(null)), false);
  assert.equal(await isOperator({}, req('')), false, 'no token configured: nobody');
});

test('dismissed crashes are left out before the dashboard takes its 25', async () => {
  const fp = (i) => (1000 + i).toString(16).padStart(12, '0');
  const rows = Array.from({ length: 40 }, (_, i) => ({
    fingerprint: fp(i),
    platform: 'android',
    type: 'E',
    message: 'm',
    stack: 's',
    n: 100 - i,
    fatal: 0,
    last: '2026-10-20 10:00:00',
  }));
  const fetchImpl = async (_url, init) => {
    const crashes = init.body.includes(`${COL.apperror.type} AS type`);
    return new Response(JSON.stringify({ data: crashes ? rows.slice(0, Number(/LIMIT (\d+)/.exec(init.body)[1])) : [] }));
  };
  const dismissed = Object.fromEntries(rows.slice(0, 10).map((r) => [r.fingerprint, Date.parse('2026-10-21T00:00:00Z')]));
  const env = { KV: makeKV({ 'config:crashes:dismissed': dismissed }), ANALYTICS_TOKEN: 'ae-token', CF_ACCOUNT_ID: 'acct' };
  const s = await adminStats(env, Date.now(), fetchImpl);
  assert.equal(s.analytics.appErrors.length, 25);
  assert.equal(s.analytics.appErrors[0].fingerprint, fp(10));
  assert.equal(s.analytics.appErrors.at(-1).fingerprint, fp(34));
});

test("the day's /api/me/next times come rounded to the ms, or null with none", () => {
  assert.deepEqual(nextTook([{ p50: 412.6, p95: 1290.2, n: 3150 }]), { p50: 413, p95: 1290, n: 3150 });
  assert.equal(nextTook([{ p50: 0, p95: 0, n: 0 }]), null);
  assert.equal(nextTook([]), null);
});

test('a day of D1 failing: the dashboard still hears of every cron step that failed, however many there are', async () => {
  const from = Date.parse('2026-08-27T16:00:00Z');
  installGlobals(makeFetch(), from);
  const down = async () => {
    throw new Error('D1_ERROR: down');
  };
  const statement = () => ({ bind: statement, run: down, all: down, first: down });
  const env = {
    ...makeEnv(makeKV(), makeAnalytics()),
    DB: { prepare: statement, batch: down },
    PUBLIC_ORIGIN: 'https://beta.terminus.run',
    TRIPS: { idFromName: (id) => id, get: () => ({ fetch: async () => Response.json({}) }) },
    FCM_SERVICE_ACCOUNT: JSON.stringify({ project_id: 'p', client_email: 'a@b.c', private_key: 'k' }),
  };
  const { error } = console;
  console.error = () => {};
  for (let run = 0; run < 96; run++) await runCron(env, from + run * 900_000);
  console.error = error;
  for (let i = 0; i < 12; i++) for (let n = 0; n < 200; n++) logError(env, `/api/route${i}`);

  const failed = new Map();
  for (const e of env.AE.events.map(named)) if (e.kind === 'error') failed.set(e.route, (failed.get(e.route) ?? 0) + 1);
  const asked = async (_url, { body }) => {
    if (!body.includes(`SELECT ${COL.error.route} AS route`)) return Response.json({ data: [] });
    const only = body.includes(`NOT startsWith(${COL.error.route}, 'cron ')`)
      ? (r) => !r.startsWith('cron ')
      : body.includes(`startsWith(${COL.error.route}, 'cron ')`)
        ? (r) => r.startsWith('cron ')
        : () => true;
    const rows = [...failed].filter(([r]) => only(r)).sort((a, b) => b[1] - a[1]);
    const most = Number(/LIMIT (\d+)/.exec(body)?.[1] ?? Infinity);
    return Response.json({ data: rows.slice(0, most).map(([route, n]) => ({ route, n: String(n) })) });
  };
  const { analytics } = await adminStats({ KV: makeKV(), ANALYTICS_TOKEN: 't', CF_ACCOUNT_ID: 'a' }, from, asked);
  const said = Object.fromEntries(analytics.errors.map((e) => [e.route, Number(e.n)]));
  assert.equal(said['cron trips'], 72, Object.keys(said).join('; '));
  for (const { name } of [...EVERY_RUN, ...DAILY]) assert.equal(said[`cron clean-up: ${name}`], 96, name);
  assert.equal(said['cron clean-up: idle accounts'], 96);
  assert.equal(analytics.errors.filter((e) => e.route.startsWith('/')).length, 10, 'and the ten routes with the most, as before');
  const counts = analytics.errors.map((e) => Number(e.n));
  assert.deepEqual(
    counts,
    counts.toSorted((a, b) => b - a),
    'the most first',
  );
});

const analyticsOf = async (rowsFor, kv = {}) => {
  const ask = async (_url, { body }) => {
    const most = Number(/LIMIT (\d+)/.exec(body)?.[1] ?? Infinity);
    return Response.json({ data: rowsFor(body).slice(0, most) });
  };
  const { analytics } = await adminStats({ KV: makeKV(kv), ANALYTICS_TOKEN: 't', CF_ACCOUNT_ID: 'a' }, Date.now(), ask);
  return analytics;
};

test('the week’s crashes past the 25 listed are added up by platform, without the dismissed ones', async () => {
  const last = '2026-10-20 10:00:00';
  const all = Array.from({ length: 130 }, (_, i) => ({
    fingerprint: (1000 + i).toString(16).padStart(12, '0'),
    platform: i < 120 ? 'android' : 'ios',
    n: String(200 - i),
    fatal: i < 120 ? '0' : '2',
    last,
  }));
  const dismissed = Object.fromEntries([0, 129].map((i) => [all[i].fingerprint, Date.parse('2026-10-21T00:00:00Z')]));
  const { appErrors, appErrorsUnlisted } = await analyticsOf(
    (body) => {
      if (!body.includes(`${COL.apperror.fingerprint} AS fingerprint`) || body.includes('AS version')) return [];
      return body.includes('AS stack') ? all.map((r) => ({ ...r, type: 'E', message: 'm', stack: 's' })) : all;
    },
    { 'config:crashes:dismissed': dismissed },
  );
  const counted = (from, to) => all.slice(from, to).reduce((t, r) => t + Number(r.n), 0);
  assert.equal(appErrors.length, 25);
  assert.deepEqual(appErrorsUnlisted, [
    { platform: 'android', errors: 94, n: counted(26, 120), fatal: 0 },
    { platform: 'ios', errors: 9, n: counted(120, 129), fatal: 18 },
  ]);
});

test('the old ways in past the 100 rows listed are added up by kind, so none disappears', async () => {
  const last = '2026-10-20 10:00:00';
  const rowsOf = (count) => [
    ...Array.from({ length: count }, (_, i) => ({ what: 'path', client: `android/${i}`, route: '/next', n: '10', last })),
    { what: 'address', client: 'browser', route: '/', n: '2', last },
  ];
  const ask = (rows) => (body) => {
    if (!body.includes(`${COL.legacy.what} AS what`)) return [];
    if (body.includes('AS client')) return rows;
    return ['path', 'address'].map((what) => ({
      what,
      n: String(rows.filter((r) => r.what === what).reduce((t, r) => t + Number(r.n), 0)),
      last,
    }));
  };
  const cut = await analyticsOf(ask(rowsOf(103)));
  assert.equal(cut.legacy.length, 100);
  assert.deepEqual(cut.legacyUnlisted, [
    { what: 'path', n: 30, last: null },
    { what: 'address', n: 2, last },
  ]);
  const whole = await analyticsOf(ask(rowsOf(99)));
  assert.equal(whole.legacy.length, 100);
  assert.deepEqual(whole.legacyUnlisted, []);
});
