import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FROZEN_NOW,
  installGlobals,
  makeAnalytics,
  makeBucket,
  makeCtx,
  makeDurableObjects,
  makeEnv,
  makeFetch,
  makeKV,
} from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import worker from '../src/index.ts';
import { openSession } from '../src/accounts/accounts.ts';
import { getArrivals } from '../src/feeds/fms.ts';
import { FeedGate } from '../src/feeds/feedgate.ts';
import { Trip } from '../src/push/tripdo.ts';
import { TTL } from '../src/config.ts';
import { aeSql } from '../src/ops/analytics.ts';
import { CALLS, RequestTiming, called, edgeCache, inBackground, timingOf, withTimedBindings, withTiming } from '../src/timing.ts';

const BASE = 'https://bus.example.test';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const D2 = [{ name: 'D2', arrivalTime: '9', nextArrivalTime: '19', passengers: 'low', arrivalTime_veh_plate: 'PA1234A' }];
const BUS = { vehplate: 'PD1001A', lat: 1.2966, lng: 103.7764, speed: 20, direction: 90, loadInfo: { capacity: 88, ridership: 10 } };
const PROFILE = {
  home: { stops: ['PGP'] },
  manual: [{ day: 4, arriveByMin: 600, endMin: 660, to: 'UTOWN', label: 'GEA1000 @ UTown', venue: '' }],
};

function tallied(binding, names, tally) {
  for (const [method, call] of Object.entries(names)) {
    const real = binding[method].bind(binding);
    binding[method] = (...args) => (tally[call]++, real(...args));
  }
  return binding;
}

function talliedObjects(ns, call, tally) {
  const real = ns.get;
  ns.get = (id) => tallied(real(id), { fetch: call }, tally);
  return ns;
}

const only = (calls) => Object.fromEntries(Object.entries(calls).filter(([, n]) => n));

async function world(feed = {}) {
  const tally = Object.fromEntries(CALLS.map((c) => [c, 0]));
  const fetchImpl = makeFetch({ byStop: { PGP: D2, PGPR: D2, UTOWN: D2 }, buses: { D2: [BUS] }, ...feed });
  tallied(
    installGlobals(async (...args) => (tally.feed++, fetchImpl(...args))),
    { match: 'cache', put: 'cacheput', delete: 'cacheput' },
    tally,
  );
  const limiter = () => tallied({ limit: async () => ({ success: true }) }, { limit: 'limit' }, tally);
  const env = {
    ...makeEnv(tallied(makeKV(), { get: 'kv', list: 'kv', put: 'kvput', delete: 'kvput' }, tally), makeAnalytics()),
    DB: makeD1(),
    TRIPS: talliedObjects(makeDurableObjects(Trip), 'trip', tally),
    FEED_GATE: talliedObjects(makeDurableObjects(FeedGate), 'gatedo', tally),
    FILES: tallied(
      makeBucket(async (key) => (key === 'latest.json' ? new TextEncoder().encode('{"version":"3.12.2"}') : null)),
      { get: 'r2', head: 'r2' },
      tally,
    ),
    ASSETS: tallied(
      { fetch: async () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }) },
      { fetch: 'assets' },
      tally,
    ),
    HEALTH_TOKEN: 'op',
    RL_AUTH: limiter(),
    RL_ANON: limiter(),
    RL_ANON_IP: limiter(),
    RL_ME: limiter(),
    RL_PUBLIC: limiter(),
  };
  env.DB._db.prepare("INSERT INTO users (id, email, created, last_seen) VALUES ('u', 'you@u.nus.edu', ?, ?)").run(FROZEN_NOW, FROZEN_NOW);
  env.DB._db.prepare("INSERT INTO profiles VALUES ('u', ?, 1)").run(JSON.stringify(PROFILE));
  const bearer = { authorization: `Bearer ${await openSession(env.DB, 'u', 'device', 'Phone', FROZEN_NOW)}` };
  const call = async (path, init = {}) => {
    for (const c of CALLS) tally[c] = 0;
    const ctx = makeCtx();
    const res = await worker.fetch(new Request(BASE + path, { headers: bearer, ...init }), env, ctx);
    await ctx.settle();
    await ctx.settle();
    return { res, calls: only(timingOf(res).calls), tally: only(tally), statements: timingOf(res).statements };
  };
  return { env, call, tally, fetchImpl };
}

test('the card of an account with a class counts every binding call, on a new isolate and a warm one', async () => {
  const { call } = await world();
  const cold = await call('/api/me/next');
  assert.equal(cold.res.status, 200);
  assert.deepEqual(cold.calls, cold.tally, 'what the bindings themselves saw');
  assert.deepEqual(cold.calls, { kv: 10, kvput: 2, trip: 1, gatedo: 2, cache: 5, cacheput: 3, feed: 2, limit: 1 });
  assert.equal(cold.statements, 4);
  const warm = await call('/api/me/next');
  assert.deepEqual(warm.calls, warm.tally);
  assert.deepEqual(warm.calls, { trip: 1, cache: 1, limit: 1 });
});

test('the live buses count every binding call, new isolate and warm', async () => {
  const { call } = await world();
  const cold = await call('/api/buses?svc=D2');
  assert.deepEqual(cold.calls, cold.tally);
  assert.deepEqual(cold.calls, { kv: 7, kvput: 2, gatedo: 2, cache: 6, cacheput: 4, feed: 2, limit: 1 });
  const warm = await call('/api/buses?svc=D2');
  assert.deepEqual(warm.calls, warm.tally);
  assert.deepEqual(warm.calls, { cache: 2, limit: 1 });
});

test('a new anonymous account counts its calls for a test and says nothing of them', async () => {
  const { call } = await world();
  const { res, calls, tally, statements } = await call('/api/auth/anon', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Phone', platform: 'android' }),
  });
  assert.equal(res.status, 201);
  assert.deepEqual(calls, tally);
  assert.deepEqual(calls, { kv: 1, limit: 2 });
  assert.equal(statements, 2);
  assert.equal(res.headers.get('server-timing'), null);
});

test('a page counts the files and assets behind it, and writes a row that names no path', async () => {
  const { env, call } = await world();
  const home = await call('/');
  assert.deepEqual([home.calls.r2, home.calls.assets], [1, 1]);
  assert.equal(home.res.headers.get('server-timing'), null);
  await call('/download/latest.json');
  await call('/privacy/you@u.nus.edu');
  await call('/robots.txt');
  const rows = env.AE.named('request');
  assert.deepEqual(
    rows.map((r) => [r.route, r.r2Calls, r.assetsCalls]),
    [
      ['/', '1', '1'],
      ['/download/*', '1', '0'],
      ['/page/*', '0', '1'],
    ],
  );
  assert.ok(!JSON.stringify(rows).includes('you@'));
});

test('the row and the header count the calls waited for, a test counts the background too', async () => {
  const { env, call } = await world();
  const { res, calls } = await call('/api/me/next');
  assert.equal(calls.gatedo, 2, 'the claim, and the answer handed in afterwards');
  assert.match(res.headers.get('server-timing'), /, gatedo;dur=\d+;desc="1", /);
  assert.ok(!res.headers.get('server-timing').includes('cacheput'), 'kept in the background');
  const [row] = env.AE.named('request');
  assert.deepEqual([row.gatedoCalls, row.cacheputCalls, row.feedCalls, row.r2Calls], ['1', '0', '2', '0']);
  for (const c of CALLS) assert.ok(Number.isInteger(row[`${c}Ms`]), c);
});

test('calls side by side are timed once, in their own kind and out of compute', async () => {
  const timing = new RequestTiming();
  const five = (call) => Array.from({ length: 5 }, () => called(call, () => sleep(40)));
  await withTiming(timing, () => Promise.all([...five('kv'), ...five('trip')]));
  const { ms, calls, totalMs, computeMs } = timing.took();
  for (const c of ['kv', 'trip']) {
    assert.ok(ms[c] >= 35 && ms[c] <= totalMs, `${c} ${ms[c]} of ${totalMs}`);
    assert.equal(calls[c], 5);
  }
  assert.ok(computeMs <= totalMs - 35, `compute ${computeMs} of ${totalMs}`);
});

test('reading a slow answer is a wait on its call, counted once, and not compute', async () => {
  const timing = new RequestTiming();
  const slowBody = async () => ({ ok: true, status: 200, json: () => sleep(40).then(() => ({ data: [{ n: 1 }] })) });
  const rows = await withTiming(timing, () => aeSql({ CF_ACCOUNT_ID: 'a', ANALYTICS_TOKEN: 't' }, 'SELECT 1', slowBody));
  assert.deepEqual(rows, [{ n: 1 }]);
  const { ms, calls, totalMs, computeMs } = timing.took();
  assert.equal(calls.other, 1);
  assert.ok(ms.other >= 35, `other ${ms.other} of ${totalMs}`);
  assert.ok(computeMs <= totalMs - 35, `compute ${computeMs} of ${totalMs}`);
});

test('background calls are counted, not timed', async () => {
  const timing = new RequestTiming();
  await withTiming(timing, () => inBackground(() => called('kv', () => sleep(30))));
  assert.equal(timing.calls.kv, 1);
  const { ms, calls } = timing.took();
  assert.deepEqual([ms.kv, calls.kv], [0, 0]);
});

test('working out a session is compute, but for the calls in it', async () => {
  const timing = new RequestTiming();
  timing.start('auth');
  await sleep(30);
  timing.stop('auth');
  const { authMs, computeMs } = timing.took();
  assert.ok(authMs >= 25 && computeMs >= 25, `${authMs}, ${computeMs}`);
});

function reporting(db, meta) {
  const said = (r) => ({ ...r, meta: { ...r.meta, ...meta } });
  const statement = (s) => ({
    ...s,
    bind: (...p) => statement(s.bind(...p)),
    all: async () => said(await s.all()),
    run: async () => said(await s.run()),
  });
  return { ...db, prepare: (sql) => statement(db.prepare(sql)), batch: async (ss) => (await db.batch(ss)).map(said) };
}

test('the time and place D1 gives for each statement are kept, a single row’s too', async () => {
  const meta = { duration: 9, timings: { sql_duration_ms: 0.25 }, served_by_region: 'APAC', served_by_colo: 'SIN' };
  const env = withTimedBindings({ ...makeEnv(), DB: reporting(makeD1(), meta) });
  const timing = new RequestTiming();
  const one = () => env.DB.prepare('SELECT ? AS n').bind(7);
  await withTiming(timing, async () => {
    assert.deepEqual(await one().first(), { n: 7 });
    assert.equal(await env.DB.prepare('SELECT 1 WHERE 0').first(), null);
    await one().all();
    await env.DB.batch([one(), one()]);
    await inBackground(() => one().run());
  });
  const { sqlMs, d1Region, d1Colo, statements } = timing.took();
  assert.deepEqual([sqlMs, d1Region, d1Colo, statements], [1.25, 'APAC', 'SIN', 6], 'five waited for, the sixth in the background');
  const elsewhere = withTimedBindings({ DB: reporting(makeD1(), { duration: 1, served_by_region: 'WEUR' }) });
  await withTiming(timing, () => elsewhere.DB.prepare('SELECT 1').first());
  assert.deepEqual([timing.took().sqlMs, timing.took().d1Region], [2.25, 'mixed']);
});

test('a D1 that reports nothing leaves its columns unknown, and the row says where the request came in', async () => {
  const { env, call } = await world();
  await call('/api/me/profile');
  const arrived = async (colo) => {
    const req = new Request(`${BASE}/api/status.json`);
    Object.defineProperty(req, 'cf', { value: { colo } });
    const ctx = makeCtx();
    await worker.fetch(req, env, ctx);
    await ctx.settle();
  };
  await arrived('SIN');
  await arrived('you@u.nus.edu');
  const [profile, sin, odd] = env.AE.named('request');
  assert.deepEqual([profile.sqlMs, profile.d1Region, profile.d1Colo, profile.ingress], [-1, '', '', '']);
  assert.deepEqual([sin.ingress, odd.ingress], ['SIN', '']);
});

test('one wrapper stands for one binding, for the requests, the cron and the objects alike', async () => {
  const { env } = await world();
  const once = withTimedBindings(env);
  const again = withTimedBindings(once);
  for (const name of ['KV', 'DB', 'TRIPS', 'FEED_GATE', 'FILES', 'ASSETS', 'RL_ME']) {
    assert.notEqual(once[name], env[name], name);
    assert.equal(withTimedBindings(env)[name], once[name], name);
    assert.equal(again[name], once[name], name);
  }
  assert.equal(new Trip({ storage: {} }, env).env.KV, once.KV);
  assert.equal(edgeCache(), edgeCache());
  assert.ok(!('EMAIL' in once), 'a binding the Worker lacks stays absent');
});

test('a wrapped binding passes on its arguments, answers and errors, and what it does not time', async () => {
  const timing = new RequestTiming();
  const kv = makeKV({ a: { n: 1 } });
  kv.put = async () => {
    throw new Error('KV PUT failed: 429');
  };
  const env = withTimedBindings({ KV: kv });
  await withTiming(timing, async () => {
    assert.deepEqual(await env.KV.get('a', 'json'), { n: 1 });
    await assert.rejects(env.KV.put('a', 'b'), /429/);
  });
  assert.deepEqual(only(timing.calls), { kv: 1, kvput: 1 });
  assert.equal(env.KV._map, kv._map);
  assert.deepEqual(await env.KV.get('a', 'json'), { n: 1 }, 'outside a request too');
  assert.equal(timing.calls.kv, 1);
});

test('a stop asked for cold, fresh, expired and failing reaches NUS as often as it ever did', async () => {
  const log = [];
  const up = makeFetch({ byStop: { PGP: D2 } });
  const down = makeFetch({ fail: true });
  let now = up;
  const said = (url) => url.split('/').at(-1);
  const env = withTimedBindings({ ...makeEnv(), FEED_GATE: makeDurableObjects(FeedGate) });
  installGlobals(async (input, init) => (log.push(said(String(input))), now(input, init)));
  const ask = async (atMs) => {
    Date.now = () => FROZEN_NOW + atMs;
    log.length = 0;
    const ctx = makeCtx();
    const timing = new RequestTiming();
    const got = await withTiming(timing, () => getArrivals(env, ctx, 'PGP', FROZEN_NOW + atMs).catch(() => null));
    await ctx.settle();
    assert.equal(timing.calls.feed, log.length);
    return [got && got.stale, ...log];
  };
  assert.deepEqual(await ask(0), [false, 'get-access-token', 'shuttle-service']);
  assert.deepEqual(await ask(TTL.arrivalsMs - 100), [false]);
  assert.deepEqual(await ask(TTL.arrivalsMs + 100), [false, 'shuttle-service']);
  now = down;
  assert.deepEqual(await ask(2 * TTL.arrivalsMs + 200), [true, 'shuttle-service']);
  assert.deepEqual(await ask(2 * TTL.arrivalsMs + 1_200), [true], 'the failure is remembered');
});
