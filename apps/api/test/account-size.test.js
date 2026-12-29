import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeCtx, makeDurableObjects, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import { vapidKey } from './_keys.mjs';
import { naming } from './_caller.mjs';
import worker from '../src/index.ts';
import { MAX_DAY_TRIPS, Trip } from '../src/push/tripdo.ts';
import { MAX_DEVICES, MAX_WATCHES } from '../src/accounts/devices.ts';
import { FEEDBACK_LIMITS } from '../src/ops/feedback.ts';

const HELD = {
  profiles: 17_000,
  trip_days: 42_000,
  sessions: 14_000,
  api_keys: 2_500,
  users: 200,
  pair_codes: 300,
  feedback: 200_000,
};
const HELD_IN_ALL = 270_000;
const A_WATCH_PAIRED = 14_000;

const WIDE = '课'.repeat(60);
const TODAY = new Date(FROZEN_NOW).getUTCDay();
const FEED = {
  PGP: [
    { name: 'K', arrivalTime: '8', nextArrivalTime: '23', arrivalTime_veh_plate: 'PA1234A' },
    { name: 'D2', arrivalTime: '4', nextArrivalTime: '14', arrivalTime_veh_plate: 'PA1234B' },
  ],
  KV: [{ name: 'P', arrivalTime: '22', nextArrivalTime: '42' }],
  'KR-MRT': [{ name: 'P', arrivalTime: '15', nextArrivalTime: '35' }],
};
const cls = (i, to = 'JP-SCH-16151') => ({ day: TODAY, arriveByMin: i, endMin: 1440, to, label: WIDE, venue: '' });

async function subscription(spaces) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const p256dh = Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url');
  const auth = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');
  const pad = ' '.repeat(spaces);
  return { endpoint: 'https://web.push.apple.com/'.padEnd(1024, 'x'), keys: { p256dh: pad + p256dh, auth: pad + auth } };
}

async function world() {
  installGlobals(makeFetch({ byStop: FEED }));
  const env = { ...makeEnv(), DB: makeD1(), VAPID_PRIVATE_KEY: await vapidKey(), TRIP_ROWS: 'on' };
  env.TRIPS = makeDurableObjects(Trip, () => env);
  const db = env.DB._db;
  const send = async (method, path, body, headers = {}) => {
    const ctx = makeCtx();
    const res = await worker.fetch(
      new Request(`https://bus.example.test${path}`, {
        method,
        headers: await naming(env, { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }),
        body: body && JSON.stringify(body),
      }),
      env,
      ctx,
    );
    await ctx.settle();
    await env.TRIPS.settle();
    return res;
  };
  const made = await send('POST', '/api/auth/anon/web', {});
  const me = { cookie: made.headers.get('set-cookie').split(';')[0] };
  const call = async (method, path, body) => (await send(method, path, body, me)).status;
  const must = async (method, path, body) => {
    const res = await send(method, path, body, me);
    assert.ok(res.ok, `${method} ${path}: ${res.status} ${await res.clone().text()}`);
    return res.json();
  };
  const held = () =>
    Object.fromEntries(
      db
        .prepare('SELECT m.tbl_name AS name, SUM(s.payload) AS bytes FROM dbstat s JOIN sqlite_master m ON m.name = s.name GROUP BY 1')
        .all()
        .filter((r) => r.bytes > 0)
        .map((r) => [r.name, r.bytes]),
    );
  return { env, db, send, call, must, held };
}

const save = (w, classes, extra = {}) =>
  w.call('PUT', '/api/me/profile', { ...extra, trips: classes.slice(0, 100), manual: classes.slice(100, 200) });

async function fullestProfile(w) {
  for (let n = 200; n > 0; n -= 1) {
    const classes = Array.from({ length: n }, (_, i) => ({ ...cls(i), venue: '课'.repeat(40) }));
    if ((await save(w, classes)) !== 200) continue;
    for (let share = 500; share > 0; share -= 5) if ((await save(w, classes, { share: 'x'.repeat(share) })) === 200) return;
    return;
  }
}

async function planAndSkipEveryTrip(w) {
  for (let i = 0; i < 80; i++) {
    assert.equal(await save(w, [cls(560 + i, 'CG')], { home: { stops: ['PGP'] } }), 200);
    await w.must('GET', '/api/me/next?lat=1.2915&lon=103.7805');
    await w.must('GET', '/api/me/next');
    await w.must('POST', '/api/me/signal', { kind: 'skipped' });
  }
}

async function resetAndStep(w) {
  const to = { svc: '课'.repeat(40), stop: '课'.repeat(40), board: '2026-08-27T01:10:00Z' };
  for (let i = 0; i < 25; i++) await w.call('POST', '/api/me/step', { trip: `to:${String(i).padStart(24, 'A')}`, to });
  for (let i = 0; i < 200; i++) await w.must('POST', '/api/me/signal', { kind: 'reset', trip: `gap-home:${String(i).padStart(24, 'A')}` });
}

async function widestPush(w) {
  let most = 0;
  const bodies = [{ subscription: await subscription(28_000) }, { subscription: await subscription(0) }];
  for (const n of [4096, 2048]) bodies.push({ token: '课'.repeat(n) });
  for (const body of bodies) {
    await w.call('POST', '/api/me/push', body);
    for (const kind of ['apnsla:', 'apnsstart:']) await w.must('POST', '/api/me/push', { token: `${kind}${'ab'.repeat(255)}:sandbox` });
    most = Math.max(most, w.held().sessions);
  }
  return most;
}

const fullestReport = () => ({
  kind: 'wrong',
  reason: 'walk-longer',
  note: '课'.repeat(FEEDBACK_LIMITS.note),
  contact: '课'.repeat(FEEDBACK_LIMITS.contact),
  platform: 'android',
  appVersion: '课'.repeat(FEEDBACK_LIMITS.appVersion),
  context: { label: 'x'.repeat(FEEDBACK_LIMITS.contextBytes - 20) },
});

const iPhone = async (w) => {
  const { token } = await (
    await w.send('POST', '/api/auth/anon', { name: 'iPhone' }, { 'x-terminus-client': 'ios/3.12.2-beta.12345678' })
  ).json();
  const as = { authorization: `Bearer ${token}` };
  return { code: async () => (await (await w.send('POST', '/api/me/pair-code', {}, as)).json()).code };
};

test('the most an account can hold in D1 on its first day is bounded, store by store', async () => {
  const w = await world();
  await planAndSkipEveryTrip(w);
  await resetAndStep(w);
  for (let i = 0; i < 7; i++) await w.call('POST', '/api/me/keys', { name: WIDE });
  for (let i = 0; i < 3; i++) await w.must('POST', '/api/me/pair-code', {});
  for (let i = 0; i < FEEDBACK_LIMITS.perDay + 1; i++) await w.call('POST', '/api/me/feedback', fullestReport());
  await fullestProfile(w);
  const held = { ...w.held(), sessions: await widestPush(w) };
  delete held.sqlite_schema;

  assert.deepEqual(Object.keys(held).sort(), Object.keys(HELD).sort(), 'a new store needs its own bound here');
  for (const [store, bytes] of Object.entries(held)) assert.ok(bytes <= HELD[store], `${store}: ${bytes} bytes, over ${HELD[store]}`);
  const all = Object.values(held).reduce((a, b) => a + b, 0);
  assert.ok(all <= HELD_IN_ALL, `${all} bytes in all`);
});

test('a paired watch adds one session of bounded size', async () => {
  const w = await world();
  const code = await (await iPhone(w)).code();
  const before = w.held().sessions;
  const watch = { 'x-terminus-client': 'ios-watch/3.12.2-beta.12345678' };
  const { token } = await (await w.send('POST', '/api/pair', { code, name: WIDE }, watch)).json();
  const as = { ...watch, authorization: `Bearer ${token}` };
  for (const n of [2048, 4096]) await w.send('POST', '/api/me/push', { token: '课'.repeat(n) }, as);
  for (const kind of ['apnsla:', 'apnsstart:'])
    assert.equal((await w.send('POST', '/api/me/push', { token: `${kind}${'ab'.repeat(255)}:sandbox` }, as)).status, 200);
  assert.ok(w.held().sessions - before <= A_WATCH_PAIRED, `${w.held().sessions - before} bytes`);
});

test('an account pairs only so many watches', async () => {
  const w = await world();
  const watch = { 'x-terminus-client': 'ios-watch/3.12.2-beta.12345678' };
  const redeem = async (code, headers = watch) => {
    const res = await w.send('POST', '/api/pair', { code, name: 'Apple Watch' }, headers);
    return [res.status, (await res.json()).error];
  };
  const { code } = await iPhone(w);
  for (let i = 0; i < MAX_WATCHES; i++) assert.equal((await redeem(await code()))[0], 200, `watch ${i + 1}`);
  const live = await code();
  const wrong = [400, 'that code is wrong or has expired'];
  assert.deepEqual(await redeem(live), [409, 'you already have 5 watches paired, the most there can be; remove one in Devices first']);
  assert.deepEqual(await redeem(live, { ...watch, 'accept-language': 'zh-CN' }), [
    409,
    '已经配对了 5 块手表，达到上限；请先在“设备”里移除一块',
  ]);
  assert.deepEqual(await redeem(live === '222222' ? '333333' : '222222'), wrong);
  w.db.exec('UPDATE pair_codes SET expires = 0');
  assert.deepEqual(await redeem(live), wrong, 'an expired code');
  assert.equal(w.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE phone IS NOT NULL').get().n, MAX_WATCHES);
});

test('a room code longer than any real one is no room, and the longest allowed names a trip with a short label', async () => {
  const w = await world();
  const atMin = 1200;
  assert.equal(await w.call('POST', '/api/me/once', { to: `CC${'9'.repeat(15_000)}`, atMin }), 400);
  assert.equal(await w.call('POST', '/api/me/once', { to: `CC${'9'.repeat(39)}`, atMin }), 400);
  assert.deepEqual((await w.must('GET', '/api/me/profile')).once, []);
  await w.must('POST', '/api/me/once', { to: `CC${'9'.repeat(38)}`, atMin });
  const { once } = await w.must('GET', '/api/me/profile');
  assert.equal(once[0].label.length, 40);
});

test('the limits an account is held by are the numbers the docs give', () => {
  assert.equal(MAX_DEVICES, 5);
  assert.equal(MAX_WATCHES, 5);
  assert.equal(FEEDBACK_LIMITS.perDay, 10);
  assert.equal(MAX_DAY_TRIPS, 32);
});
