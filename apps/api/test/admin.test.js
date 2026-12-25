import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeAnalytics, makeEnv, makeFetch, makeKV, named } from './_stubs.mjs';
import { adminStats, isOperator, nextTook } from '../src/ops/admin.ts';
import { logError } from '../src/ops/analytics.ts';
import { runCron } from '../src/ops/monitor.ts';
import { DAILY, EVERY_RUN } from '../src/ops/sweeps.ts';
import { COL } from '../src/analytics-rows.ts';

test('the dashboard asks Analytics Engine with the token, and says so when it fails', async () => {
  const asked = [];
  const fetchImpl = async (url, init) => {
    asked.push({ url, auth: init.headers.authorization, sql: init.body });
    return new Response(JSON.stringify({ data: [{ day: '2026-09-30', kind: 'answer', n: 12 }] }));
  };
  const env = { KV: makeKV(), ANALYTICS_TOKEN: 'ae-token', CF_ACCOUNT_ID: 'acct' };
  const s = await adminStats(env, Date.now(), fetchImpl);
  assert.equal(asked.length, 13);
  assert.ok(asked[9].sql.includes(`quantileExactWeighted(0.95)(${COL.next.tookMs}, _sample_interval)`), "/api/me/next's times");
  assert.match(asked[9].sql, /blob1 = 'next'/);
  assert.match(asked[3].sql, /blob1 = 'timelapse'/, "the recorder's polls, by what they cost NUS");
  for (const i of [0, 3]) assert.match(asked[i].sql, /formatDateTime\(timestamp, '%Y-%m-%d', 'Asia\/Singapore'\) AS day/);
  assert.match(asked[0].sql, /INTERVAL '15' DAY/);
  assert.ok(asked[0].sql.includes(`if(${COL.error.kind} = 'error' AND NOT startsWith(${COL.error.route}, '/'), 'background'`));
  assert.match(asked[4].sql, /blob1 = 'active'/, 'the daily active counts');
  assert.match(asked[5].sql, /blob1 = 'apperror'/, 'the error reports, by fingerprint');
  assert.match(asked[7].sql, /blob1 = 'legacy'/, 'what still uses the old address and paths');
  assert.match(asked[8].sql, /blob1 = 'settings'/, "the settings' daily counts");
  assert.match(
    asked[10].sql,
    new RegExp(`${COL.apikey.keyId} AS keyId[\\s\\S]*blob1 = 'apikey'[\\s\\S]*GROUP BY keyId, day, outcome`),
    'the requests made with each API key, by day',
  );
  for (const i of [10, 11]) assert.match(asked[i].sql, /formatDateTime\(timestamp, '%Y-%m-%d', 'Asia\/Singapore'\) >= '\d{4}-\d\d-\d\d'/);
  assert.match(
    asked[11].sql,
    new RegExp(`${COL.apikey.route} AS route[\\s\\S]*blob1 = 'apikey'[\\s\\S]*GROUP BY keyId, route`),
    "and each key's routes",
  );
  assert.ok(
    asked.every((a) => a.url === 'https://api.cloudflare.com/client/v4/accounts/acct/analytics_engine/sql' && a.auth === 'Bearer ae-token'),
  );
  assert.ok(asked.every((a) => /FROM terminus/.test(a.sql)));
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
