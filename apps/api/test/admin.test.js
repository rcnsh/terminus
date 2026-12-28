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

test('the installs funnel counts an email only when a new install added it', async () => {
  const now = Date.parse('2026-10-23T02:00:00Z');
  const DAY = 86_400_000;
  const DB = makeD1();
  const add = DB._db.prepare('INSERT INTO users (id, email, created, last_seen, via, email_added) VALUES (?, ?, ?, ?, ?, ?)');
  const user = (id, via, age, added) =>
    add.run(id, added === null ? null : `${id}@u.nus.edu`, now - age * DAY, now, via, added === null ? null : now - added * DAY);
  user('new-app', 'app', 5, null);
  user('new-app-email', 'app', 5, 4);
  user('old-app-email', 'app', 90, 4);
  user('old-web-email', 'web', 90, 4);
  user('new-web-email', 'web', 5, 4);
  const { apps } = await adminStats({ KV: makeKV(), DB }, now);
  assert.deepEqual(apps, { installs30d: 2, onboarded30d: 0, addedEmail: 4, addedEmail30d: 1 });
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
    type: 'E',
    n: String(200 - i),
    fatal: i < 120 ? '0' : '2',
    last,
  }));
  const dismissed = Object.fromEntries([0, 129].map((i) => [all[i].fingerprint, Date.parse('2026-10-21T00:00:00Z')]));
  const { appErrors, appErrorsUnlisted } = await analyticsOf(
    (body) => {
      if (!body.includes(`${COL.apperror.fingerprint} AS fingerprint`) || body.includes('AS version')) return [];
      return all;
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

test('each listed crash has the message and stack of its newest report, and its versions, however many crashes there are', async () => {
  const last = '2026-10-20 10:00:00';
  const all = Array.from({ length: 130 }, (_, i) => ({
    fingerprint: (1000 + i).toString(16),
    platform: 'ios',
    type: 'E',
    message: `m${i}`,
    stack: `s${i}`,
    n: String(400 - i),
    fatal: '1',
    last,
  }));
  const versions = all.flatMap(({ fingerprint }) =>
    Array.from({ length: 30 }, (_, v) => ({ fingerprint, version: `3.${v}`, os: 'iOS 26', n: '1' })),
  );
  const { message, stack } = COL.apperror;
  const newest = `argMax(${message}, timestamp) AS message, argMax(${stack}, timestamp) AS stack`;
  const asked = [];
  const answer = (textsOf) => (body) => {
    if (!body.includes(`${COL.apperror.fingerprint} AS fingerprint`)) return [];
    if (body.includes('AS version')) return versions;
    if (!body.includes('AS stack')) return all.map(({ message: _m, stack: _s, ...r }) => r);
    assert.ok(body.includes(newest));
    asked.push(/ IN \((.*)\)/.exec(body)[1]);
    return textsOf(body);
  };
  const { appErrors } = await analyticsOf(answer((body) => all.filter((e) => body.includes(`'${e.fingerprint}'`))));
  const listed = all.slice(0, 25);
  assert.deepEqual(
    appErrors.map((e) => [e.message, e.stack, e.n, e.versions.length]),
    listed.map((e) => [e.message, e.stack, Number(e.n), 30]),
  );
  assert.deepEqual(asked, [listed.map((e) => `'${e.fingerprint}'`).join(', ')]);

  const failing = answer(() => {
    throw new Error('Analytics Engine is busy');
  });
  const without = await analyticsOf(failing);
  assert.deepEqual(
    without.appErrors.map((e) => [e.message, e.stack, e.n, e.versions.length]),
    listed.map((e) => ['', '', Number(e.n), 30]),
  );

  asked.length = 0;
  all[0].fingerprint = "x') OR ('1' = '1";
  assert.equal((await analyticsOf(answer(() => []))).appErrors.length, 25);
  assert.deepEqual(asked, [
    listed
      .slice(1)
      .map((e) => `'${e.fingerprint}'`)
      .join(', '),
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
      last: rows
        .filter((r) => r.what === what)
        .map((r) => r.last)
        .sort()
        .at(-1),
    }));
  };
  const cut = await analyticsOf(ask(rowsOf(103)));
  assert.equal(cut.legacy.length, 100);
  assert.deepEqual(cut.legacyUnlisted, [
    { what: 'path', n: 30, last: null },
    { what: 'address', n: 2, last },
  ]);
  const later = rowsOf(103);
  later[101].last = '2026-10-20 11:00:00';
  assert.equal((await analyticsOf(ask(later))).legacyUnlisted[0].last, '2026-10-20 11:00:00', 'newer than every listed row');
  const whole = await analyticsOf(ask(rowsOf(99)));
  assert.equal(whole.legacy.length, 100);
  assert.deepEqual(whole.legacyUnlisted, []);
});
