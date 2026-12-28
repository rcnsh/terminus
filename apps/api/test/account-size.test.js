import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeCtx, makeDurableObjects, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import { vapidKey } from './_keys.mjs';
import { naming } from './_caller.mjs';
import worker from '../src/index.ts';
import { MAX_DAY_TRIPS, Trip } from '../src/push/tripdo.ts';
import { MAX_WATCHES } from '../src/accounts/accounts.ts';
import { MAX_DAY_OUTCOMES } from '../src/accounts/outcomes.ts';

const HELD = {
  profiles: 17_000,
  trip_prefs: 17_000,
  trip_days: 42_000,
  sessions: 14_000,
  api_keys: 2_500,
  users: 200,
  pair_codes: 200,
};
const HELD_IN_ALL = 90_000;
const A_TRIP_SAID = 300;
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
const keyOf = (c) => `${c.day}:${c.arriveByMin}:${c.to}`;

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

async function answerEverySuggestion(w) {
  for (let from = 0; from < 210; from += 30) {
    const classes = Array.from({ length: 30 }, (_, i) => cls(from + i));
    assert.equal(await save(w, classes), 200);
    for (const c of classes) await w.must('POST', '/api/me/choice', { trip: keyOf(c), pref: 'earlier', choice: 'dismiss' });
  }
}

async function boardEveryTrip(w) {
  for (let i = 0; i < 80; i++) {
    assert.equal(await save(w, [cls(560 + i, 'CG')], { home: { stops: ['PGP'] } }), 200);
    await w.must('GET', '/api/me/next?lat=1.2915&lon=103.7805');
    await w.must('GET', '/api/me/next');
    await w.must('POST', '/api/me/signal', { kind: 'boarded' });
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

test('the most an account with no email can hold in D1 is bounded, store by store', async () => {
  const w = await world();
  await answerEverySuggestion(w);
  await boardEveryTrip(w);
  await resetAndStep(w);
  for (let i = 0; i < 7; i++) await w.call('POST', '/api/me/keys', { name: WIDE });
  for (let i = 0; i < 3; i++) await w.must('POST', '/api/me/pair-code', {});
  assert.equal(await w.call('POST', '/api/me/feedback', { kind: 'other', note: WIDE }), 403);
  await fullestProfile(w);
  const held = { ...w.held(), sessions: await widestPush(w) };
  delete held.sqlite_schema;

  const { trip_outcomes: _said, ...standing } = held;
  assert.deepEqual(Object.keys(standing).sort(), Object.keys(HELD).sort(), 'a new store needs its own bound here');
  for (const [store, bytes] of Object.entries(standing)) assert.ok(bytes <= HELD[store], `${store}: ${bytes} bytes, over ${HELD[store]}`);
  const all = Object.values(standing).reduce((a, b) => a + b, 0);
  assert.ok(all <= HELD_IN_ALL, `${all} bytes in all`);
});

test('what is kept of a trip each day is one small row', async () => {
  const w = await world();
  const classes = Array.from({ length: 30 }, (_, i) => cls(i));
  assert.equal(await save(w, classes), 200);
  const before = w.held().trip_outcomes ?? 0;
  for (const c of [...classes, ...classes]) await w.must('POST', '/api/me/signal', { kind: 'skipped', trip: keyOf(c) });
  assert.equal(w.db.prepare('SELECT COUNT(*) AS n FROM trip_outcomes').get().n, classes.length);
  const each = (w.held().trip_outcomes - before) / classes.length;
  assert.ok(each <= A_TRIP_SAID, `${each} bytes a trip`);
});

test('a paired watch adds one session of bounded size', async () => {
  const w = await world();
  const before = w.held().sessions;
  const watch = { 'x-terminus-client': 'ios-watch/3.12.2-beta.12345678' };
  const { code } = await w.must('POST', '/api/me/pair-code', {});
  const { token } = await (await w.send('POST', '/api/pair', { code, name: WIDE }, watch)).json();
  const as = { ...watch, authorization: `Bearer ${token}` };
  for (const n of [2048, 4096]) await w.send('POST', '/api/me/push', { token: '课'.repeat(n) }, as);
  for (const kind of ['apnsla:', 'apnsstart:'])
    assert.equal((await w.send('POST', '/api/me/push', { token: `${kind}${'ab'.repeat(255)}:sandbox` }, as)).status, 200);
  assert.ok(w.held().sessions - before <= A_WATCH_PAIRED, `${w.held().sessions - before} bytes`);
});

test('trips said "not going" to in a day are kept only for the trips the day keeps', async () => {
  const w = await world();
  const classes = Array.from({ length: 60 }, (_, i) => cls(i));
  assert.equal(await save(w, classes), 200);
  for (const c of classes) await w.must('POST', '/api/me/signal', { kind: 'skipped', trip: keyOf(c) });
  assert.equal(w.db.prepare('SELECT COUNT(*) AS n FROM trip_outcomes').get().n, MAX_DAY_TRIPS);
  await w.must('POST', '/api/me/signal', { kind: 'reset', trip: keyOf(classes[3]) });
  assert.equal(w.db.prepare('SELECT COUNT(*) AS n FROM trip_outcomes').get().n, MAX_DAY_TRIPS - 1);
});

test('an account with no email pairs only so many watches', async () => {
  const w = await world();
  const watch = { 'x-terminus-client': 'ios-watch/3.12.2-beta.12345678' };
  const redeem = async (code, headers = watch) => {
    const res = await w.send('POST', '/api/pair', { code, name: 'Apple Watch' }, headers);
    return [res.status, (await res.json()).error];
  };
  const code = async () => (await w.must('POST', '/api/me/pair-code', {})).code;
  for (let i = 0; i < MAX_WATCHES; i++) assert.equal((await redeem(await code()))[0], 200, `watch ${i + 1}`);
  const live = await code();
  const wrong = [400, 'that code is wrong or has expired'];
  assert.deepEqual(await redeem(live), [
    409,
    'this account already has 5 watches; sign out on one you no longer use, or add an email and pair them all again',
  ]);
  assert.deepEqual(await redeem(live, { ...watch, 'accept-language': 'zh-CN' }), [
    409,
    '这个账户已经有 5 块手表；请在不再使用的手表上退出登录，或添加邮箱后重新配对所有手表',
  ]);
  assert.deepEqual(await redeem(live, { 'x-terminus-client': 'ios/3.13.0' }), wrong, 'anything but a watch learns nothing');
  assert.deepEqual(await redeem(live === '222222' ? '333333' : '222222'), wrong);
  w.db.exec('UPDATE pair_codes SET expires = 0');
  assert.deepEqual(await redeem(live), wrong, 'an expired code');
  assert.equal(w.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE paired = 1').get().n, MAX_WATCHES);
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
  await w.must('POST', '/api/me/choice', { trip: `${TODAY}:${atMin}:${once[0].to}`, pref: 'quiet', choice: 'accept' });
  assert.ok(w.held().trip_prefs < 500, `${w.held().trip_prefs} bytes`);
});

test('the limits an account is held by are the numbers the docs give', () => {
  assert.equal(MAX_WATCHES, 5);
  assert.equal(MAX_DAY_TRIPS, 32);
  assert.equal(MAX_DAY_OUTCOMES, MAX_DAY_TRIPS);
});
