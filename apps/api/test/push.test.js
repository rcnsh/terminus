import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeAnalytics, makeCtx, makeDurableObjects, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import { unlessStuck } from './_waits.mjs';
import worker from '../src/index.ts';
import { Trip } from '../src/push/tripdo.ts';
import { armTrips, deleteIdleAccounts, remindTerm } from '../src/ops/monitor.ts';
import { endOfDayMs, sgtDate } from '../src/answer/trip.ts';
import { DUE_MS } from '../src/answer/phase.ts';
import { remindUser } from '../src/push/push.ts';
import { GRAPH } from '../src/answer/graph.ts';
import { indexGraph } from '../src/answer/resolve.ts';
import { answerRequest, loadRider } from '../src/answer/rider.ts';
import { DAY_ASK } from '../src/answer/next.ts';
import { answerFor, collectArrivals } from '../src/answer/answer.ts';
import { withoutMeasuredHeadways } from './_headways.mjs';

withoutMeasuredHeadways();

const BASE = 'https://bus.example.test';
const THU = 4;
const at = (h, m) => FROZEN_NOW + ((h - 9) * 60 + m) * 60_000;
const times = (first, every) => Array.from({ length: 30 }, (_, i) => first + i * every * 60_000);
const RUNS = { D2: times(at(9, 4), 10), R2: times(at(9, 6), 12) };
const upcoming = (svc) => RUNS[svc].filter((t) => t >= Date.now()).map((t) => String(Math.round((t - Date.now()) / 60_000)));
const FEED = new Proxy(
  {},
  {
    get: () =>
      Object.keys(RUNS).map((svc) => {
        const [first, second] = upcoming(svc);
        return { name: svc, arrivalTime: first ?? '-', nextArrivalTime: second ?? '-', passengers: 'low' };
      }),
  },
);
const PROFILE = {
  home: { stops: ['PGP'] },
  manual: [{ day: THU, arriveByMin: 600, endMin: 660, to: 'UTOWN', label: 'GEA1000 @ UTown', venue: '' }],
};

async function serviceAccount() {
  const { privateKey } = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', privateKey)).toString('base64');
  const pem = `-----BEGIN PRIVATE KEY-----\n${der.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
  return JSON.stringify({ project_id: 'terminus-test', client_email: 'push@terminus-test.iam.gserviceaccount.com', private_key: pem });
}

async function setup({ push = true, wrap = (f) => f, extra = {}, ae } = {}) {
  const fcm = { sent: [], dead: new Set() };
  const fetchImpl = wrap(makeFetch({ byStop: FEED, fcm }));
  installGlobals(fetchImpl);
  const clock = (ms) => installGlobals(fetchImpl, ms);
  let env;
  const TRIPS = makeDurableObjects(Trip, () => env);
  env = {
    ...makeEnv(undefined, ae),
    DB: makeD1(),
    EMAIL: makeEmail(),
    EMAIL_FROM: 'x@example.test',
    TRIPS,
    ...(push ? { FCM_SERVICE_ACCOUNT: await serviceAccount() } : {}),
    ...extra,
  };
  const call = async (path, { method = 'GET', token, cookie, body, lang } = {}) => {
    const headers = lang ? { 'accept-language': lang } : {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const ctx = makeCtx();
    const res = await worker.fetch(
      new Request(BASE + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      env,
      ctx,
    );
    await ctx.settle();
    await env.TRIPS?.settle();
    return res;
  };
  await call('/api/auth/login', { method: 'POST', body: { email: 'you@u.nus.edu' } });
  const verify = await worker.fetch(
    new Request(`${BASE}/auth/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `t=${env.EMAIL.lastToken()}`,
    }),
    env,
    makeCtx(),
  );
  const cookie = verify.headers.get('set-cookie').split(';')[0];
  await call('/api/me/profile', { method: 'PUT', cookie, body: PROFILE });
  const pair = async (name) => {
    const { code } = await (await call('/api/me/pair-code', { method: 'POST', cookie })).json();
    return (await (await call('/api/pair', { method: 'POST', body: { code, name } })).json()).token;
  };
  const phone = await pair('Pixel');
  const mac = await pair('MacBook');
  const tablet = await pair('Galaxy Tab');
  const next = async (token) => (await call('/api/me/next', { token })).json();
  const pushTokens = () =>
    env.DB._db
      .prepare('SELECT name, push_token FROM sessions WHERE push_token IS NOT NULL ORDER BY name')
      .all()
      .map((r) => ({ ...r }));
  const alarm = () => [...TRIPS.alarms.values()][0];
  const wakeUntil = async (done, max = 5) => {
    let n = 0;
    while (!done() && n < max && alarm() !== undefined) {
      clock(alarm());
      await TRIPS.fireAlarms();
      n++;
    }
    assert.ok(done(), `not done after ${n} wakes`);
    return n;
  };
  return { env, call, cookie, phone, mac, tablet, next, fcm, TRIPS, clock, pushTokens, alarm, wakeUntil };
}

test('a device registers its push token; the same token moves with the device, as after a reinstall signed in as another', async () => {
  const { call, phone, mac, pushTokens } = await setup();
  assert.equal((await call('/api/me/push', { method: 'POST', token: phone, body: {} })).status, 400);
  assert.equal((await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-1' } })).status, 200);
  assert.deepEqual(pushTokens(), [{ name: 'Pixel', push_token: 'fcm-1' }]);
  await call('/api/me/push', { method: 'POST', token: mac, body: { token: 'fcm-1' } });
  assert.deepEqual(pushTokens(), [{ name: 'MacBook', push_token: 'fcm-1' }]);
  await call('/api/me/push', { method: 'DELETE', token: mac });
  assert.deepEqual(pushTokens(), []);
});

test("a request's answer nudges the rider's other devices, never the one that asked", async () => {
  const { env, call, phone, mac, fcm } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await call('/api/me/push', { method: 'POST', token: mac, body: { token: 'fcm-mac' } });
  await call('/api/me/signal', { method: 'POST', token: phone, body: { kind: 'boarded' } });
  const session = (name) => env.DB._db.prepare('SELECT user_id, token_hash FROM sessions WHERE name = ?').get(name);
  const { user_id: userId, token_hash: phoneHash } = session('Pixel');
  const answer = async (nudgeFrom) => {
    fcm.sent.length = 0;
    const ctx = makeCtx();
    const rider = await loadRider(env, ctx, userId, Date.now());
    const body = await answerRequest(env, ctx, { answerFor, collectArrivals }, rider, DAY_ASK, Date.now(), nudgeFrom);
    await ctx.settle();
    assert.equal(body.card.phase, 'riding');
    return fcm.sent.map((m) => m.token);
  };
  assert.deepEqual(await answer(phoneHash), ['fcm-mac']);
  assert.deepEqual(await answer(session('MacBook').token_hash), ['fcm-phone']);
  assert.deepEqual(await answer(undefined), [], 'nobody is nudged unless asked');
});

test('with TRIP_ROWS off, time to go is pushed before the wake asks D1 to keep its row', async () => {
  const order = [];
  let seen = () => {};
  const note = (what) => {
    order.push(what);
    seen();
  };
  const wrap = (f) => (input, init) => {
    if (String(typeof input === 'string' ? input : input.url).startsWith('https://fcm.googleapis.com/')) note('push');
    return f(input, init);
  };
  const { env, call, phone, next, fcm, TRIPS, alarm, clock } = await setup({ wrap, extra: { TRIP_ROWS: 'off' } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await next(phone);
  let release = () => {};
  let held = Promise.resolve();
  const prepare = env.DB.prepare;
  env.DB.prepare = (sql) => {
    const stmt = prepare(sql);
    if (!/INSERT INTO trip_days/.test(sql)) return stmt;
    const run = async (args) => {
      note('row');
      await held;
      return stmt.bind(...args).run();
    };
    return { bind: (...args) => ({ run: () => run(args) }) };
  };
  const [name] = TRIPS.alarms.keys();
  for (let n = 0; n < 5 && !fcm.sent.length && alarm() !== undefined; n++) {
    order.length = 0;
    held = new Promise((done) => (release = done));
    const first = new Promise((done) => (seen = done));
    clock(alarm());
    TRIPS.alarms.delete(name);
    const woke = TRIPS.instances.get(name).alarm();
    await Promise.race([woke, first]);
    await new Promise((r) => setImmediate(r));
    release();
    await woke;
    await TRIPS.settle();
  }
  assert.equal(fcm.sent.length, 1);
  assert.deepEqual(order, ['push', 'row'], 'the wake saved a plan, and its row followed the push');
});

test('the Trip object wakes when the phase changes and nudges the phone, once per change', async () => {
  const { call, phone, next, fcm, TRIPS, alarm, wakeUntil } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const first = await next(phone);
  assert.equal(first.card.phase, 'idle');
  assert.equal(
    alarm(),
    Date.parse(first.leave.at) - 5 * 60_000,
    'wakes when the phase next changes, five minutes before the leave-by, not when the card goes stale',
  );

  const woke = await wakeUntil(() => fcm.sent.length > 0);
  assert.ok(woke <= 3, 'idle is never pushed; the estimated leave-by may take a wake or two to firm up');
  assert.equal(fcm.sent.length, 1);
  assert.deepEqual(fcm.sent[0].data, { kind: 'card', phase: 'due' });
  assert.equal(fcm.sent[0].android.priority, 'HIGH', 'time to go is worth waking the phone for');
  assert.equal(fcm.sent[0].token, 'fcm-phone');
  assert.equal(fcm.oauth, 1);

  const before = fcm.sent.length;
  const [wake] = [...TRIPS.alarms.values()];
  assert.ok(wake > Date.now(), 'it keeps waking');
  assert.equal(fcm.sent.length, before, 'still due at the next wake: nothing to say');
  assert.equal(fcm.oauth, 1, 'the access token is reused');
});

test('a request from the stop before the leave-by (the first for its account) still has the Trip object wake to push time to go', async () => {
  const pilot = await setup();
  const leave = (await pilot.next(pilot.phone)).leave;
  const { call, phone, fcm, clock, alarm, wakeUntil } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  clock(Date.parse(leave.at) - 10 * 60_000);
  const stop = indexGraph(GRAPH).byCode.get(leave.stopCode);
  const there = await (await call(`/api/me/next?lat=${stop.lat}&lon=${stop.lon}`, { token: phone })).json();
  assert.equal(there.card.phase, 'waiting');
  assert.ok(alarm() <= Date.parse(there.leave.at) - DUE_MS, 'the object, with no location, still owes due before the leave-by');
  await wakeUntil(() => fcm.sent.length > 0);
  assert.deepEqual(
    fcm.sent.map((m) => m.data.phase),
    ['due'],
  );
  assert.equal(fcm.sent[0].android.priority, 'HIGH');
});

test('a request from near the stop, with a 12-minute walk from home, still has the Trip object wake for its own time to go', async () => {
  const profile = { ...PROFILE, home: { stops: ['KR-MRT'] }, homeWalkMin: 12 };
  const pilot = await setup();
  await pilot.call('/api/me/profile', { method: 'PUT', cookie: pilot.cookie, body: profile });
  const { call, cookie, phone, fcm, clock, alarm, wakeUntil } = await setup();
  await call('/api/me/profile', { method: 'PUT', cookie, body: profile });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  clock(Date.parse((await pilot.next(pilot.phone)).leave.at) - 10 * 60_000);
  const own = (await pilot.next(pilot.phone)).leave;
  const stop = indexGraph(GRAPH).byCode.get(own.stopCode);
  const there = await (await call(`/api/me/next?lat=${stop.lat}&lon=${stop.lon}`, { token: phone })).json();
  assert.equal(there.leave.board, own.board, 'the same bus');
  assert.ok(Date.parse(there.leave.at) - DUE_MS > Date.parse(own.at), "the phone's due is after the object's leave-by");
  assert.ok(alarm() <= Date.parse(own.at) - DUE_MS, "the object wakes by its own due, not the phone's");
  await wakeUntil(() => fcm.sent.length > 0);
  assert.deepEqual(
    fcm.sent.map((m) => m.data.phase),
    ['due'],
  );
  assert.equal(fcm.sent[0].android.priority, 'HIGH');
});

test('through a long gap, with no device asking, the Trip object alone wakes for the class after it and pushes its time to go', async () => {
  const gap = {
    ...PROFILE,
    manual: [
      { day: THU, arriveByMin: 540, endMin: 600, to: 'UTOWN', label: 'GEA1000 @ UTown', venue: '' },
      { day: THU, arriveByMin: 900, endMin: 960, to: 'COM3', label: 'CS2030 @ COM1', venue: '' },
    ],
  };
  const { call, cookie, phone, next, fcm, TRIPS, clock, alarm } = await setup();
  await call('/api/me/profile', { method: 'PUT', cookie, body: gap });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  clock(at(10, 16));
  await next(phone);
  const woke = [];
  while (alarm() !== undefined && alarm() < at(15, 0)) {
    clock(Math.max(alarm(), Date.now()));
    woke.push(Date.now());
    await TRIPS.fireAlarms();
  }
  assert.ok(
    woke.some((t) => t >= at(14, 0)),
    'awake once the trip is the next class',
  );
  const after = fcm.sent.filter((_, i) => i > 0).map((m) => m.data.phase);
  assert.ok(after.includes('due'), `time to go for CS2030 (pushed: ${fcm.sent.map((m) => m.data.phase).join(' ')})`);
});

test('an account deleted in a run cut short before its trip state went: nothing more is sent or written, and midnight empties the state', async () => {
  const { env, call, phone, next, fcm, TRIPS, clock, alarm } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await next(phone);
  const { id } = env.DB._db.prepare('SELECT id FROM users').get();
  const state = TRIPS.instances.get(id).storage._map;
  const midnight = endOfDayMs(FROZEN_NOW);
  assert.ok(alarm() < midnight, 'a wake is due today');
  const sent = fcm.sent.length;
  env.DB._db.exec('UPDATE users SET email = NULL, last_seen = 0');
  assert.equal(await deleteIdleAccounts({ ...env, TRIPS: undefined }, FROZEN_NOW), 1);
  assert.equal(state.get('userId'), id, 'the cut left it behind');

  const wakes = [];
  while (alarm() !== undefined) {
    wakes.push(alarm());
    clock(alarm());
    await TRIPS.fireAlarms();
  }
  assert.ok(wakes.length >= 2 && wakes.at(-1) === midnight, wakes.join());
  assert.equal(fcm.sent.length, sent);
  assert.equal(env.DB._db.prepare('SELECT COUNT(*) AS n FROM trip_days').get().n, 0);
  assert.equal(state.size, 0);
});

function heldFeed() {
  let hold = null;
  let release = () => {};
  let reached = () => {};
  let reachedP = null;
  const wrap = (f) => async (input, init) => {
    if (hold && String(typeof input === 'string' ? input : input.url).includes('bus-proxy')) {
      const h = hold;
      reached();
      await h;
    }
    return f(input, init);
  };
  return {
    wrap,
    hold() {
      hold = new Promise((r) => (release = r));
      reachedP = new Promise((r) => (reached = r));
    },
    release() {
      hold = null;
      release();
    },
    async asked(who) {
      assert.ok(await unlessStuck(reachedP.then(() => true)), `${who} never asked the feed`);
    },
  };
}

test('a step made while the Trip object wakes is kept: the wake does not save the plan it worked out before it', async () => {
  const feed = heldFeed();
  const { call, phone, next, TRIPS, clock } = await setup({ wrap: feed.wrap });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const first = await next(phone);
  assert.equal(first.card.phase, 'idle', 'no plan yet: the wake at time to go saves one');
  const key = first.card.step?.trip;
  const to = first.card.step?.later;
  assert.ok(key && to, 'the card offers a later bus');
  const storage = () => [...TRIPS.instances.values()][0].storage._map;

  clock(Date.parse(first.leave.at) - 2 * 60_000);
  storage().set('wakeAt', Date.now());
  feed.hold();
  const woke = TRIPS.fireAlarms();
  await feed.asked('the wake');
  const res = await TRIPS.get([...TRIPS.instances.keys()][0]).fetch('https://trip/update', {
    method: 'POST',
    body: JSON.stringify({ date: sgtDate(Date.now()), steps: { [key]: to }, deleteAt: endOfDayMs(Date.now()) }),
  });
  assert.equal(res.status, 200);
  assert.equal(storage().get('day').plans?.[key], undefined, 'the step drops the old plan');
  feed.release();
  await woke;

  const day = storage().get('day');
  assert.deepEqual(day.steps?.[key], to, 'the step is kept');
  assert.equal(day.plans?.[key], undefined, 'and the plan from before it is not put back');
});

test('a signal made while the Trip object wakes is kept: the wake does not save the plan it worked out before it', async () => {
  const feed = heldFeed();
  const { call, phone, next, TRIPS, clock } = await setup({ wrap: feed.wrap });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const first = await next(phone);
  const key = first.card.step?.trip;
  assert.ok(key);
  const storage = () => [...TRIPS.instances.values()][0].storage._map;

  clock(Date.parse(first.leave.at) - 2 * 60_000);
  storage().set('wakeAt', Date.now());
  feed.hold();
  const woke = TRIPS.fireAlarms();
  await feed.asked('the wake');
  const boarded = { svc: 'R2', stop: 'PGP', stopCode: 'PGP', board: new Date(Date.now() - 60_000).toISOString(), alightCode: 'UTOWN' };
  const rec = { kind: 'boarded', at: Date.now(), boarded };
  await TRIPS.get([...TRIPS.instances.keys()][0]).fetch('https://trip/update', {
    method: 'POST',
    body: JSON.stringify({ date: sgtDate(Date.now()), items: [{ key, rec }], deleteAt: endOfDayMs(Date.now()) }),
  });
  feed.release();
  await woke;

  const day = storage().get('day');
  assert.deepEqual(day.trips[key], rec, 'the signal is kept');
  assert.equal(day.plans?.[key], undefined, 'and the plan worked out before it is not saved');
});

test('a wake whose plan a step made stale pushes nothing from it, and wakes again soon to work out the card afresh', async () => {
  const feed = heldFeed();
  const { call, phone, next, fcm, TRIPS, clock, alarm } = await setup({ wrap: feed.wrap });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const first = await next(phone);
  const key = first.card.step?.trip;
  const to = first.card.step?.later;
  assert.ok(key && to, 'the card offers a later bus');
  const storage = () => [...TRIPS.instances.values()][0].storage._map;

  clock(Date.parse(first.leave.at) - 2 * 60_000);
  storage().set('wakeAt', Date.now());
  feed.hold();
  const woke = TRIPS.fireAlarms();
  await feed.asked('the wake');
  await TRIPS.get([...TRIPS.instances.keys()][0]).fetch('https://trip/update', {
    method: 'POST',
    body: JSON.stringify({ date: sgtDate(Date.now()), steps: { [key]: to }, deleteAt: endOfDayMs(Date.now()) }),
  });
  feed.release();
  await woke;

  assert.equal(fcm.sent.length, 0, 'the card for the old bus is not pushed');
  assert.equal(storage().get('pushed'), undefined, 'nor noted as pushed');
  assert.equal(alarm(), Date.now() + 30_000, 'it wakes again after the shortest gap');
});

test('a wake made stale is logged as pushing nothing, and keeps the leave-by the wake before it saw', async () => {
  const ae = makeAnalytics();
  const feed = heldFeed();
  const { call, phone, next, TRIPS, clock } = await setup({ wrap: feed.wrap, ae });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const first = await next(phone);
  const key = first.card.step?.trip;
  const to = first.card.step?.later;
  assert.ok(key && to, 'the card offers a later bus');
  const storage = () => [...TRIPS.instances.values()][0].storage._map;

  clock(Date.parse(first.leave.at) - 4 * 60_000);
  storage().set('wakeAt', Date.now());
  await TRIPS.fireAlarms();
  const seen = storage().get('lastWake');
  assert.ok(seen.leaveAt, 'the wake saw a leave-by');
  assert.equal(ae.rows('tripwake').length, 1);

  clock(Date.now() + 40_000);
  storage().set('wakeAt', Date.now());
  feed.hold();
  const woke = TRIPS.fireAlarms();
  await feed.asked('the wake');
  await TRIPS.get([...TRIPS.instances.keys()][0]).fetch('https://trip/update', {
    method: 'POST',
    body: JSON.stringify({ date: sgtDate(Date.now()), steps: { [key]: to }, deleteAt: endOfDayMs(Date.now()) }),
  });
  feed.release();
  await woke;

  assert.deepEqual(storage().get('lastWake'), { at: Date.now(), leaveAt: seen.leaveAt }, 'the leave-by last seen stays');
  const rows = ae.rows('tripwake');
  assert.equal(rows.length, 2, 'the stale wake is logged');
  assert.equal(rows[1].blobs[1], 'same', 'as pushing nothing');
  assert.deepEqual(rows[1].blobs.slice(4), ['again']);
  const [gapS, , leaveShiftS] = rows[1].doubles;
  assert.equal(gapS, 40, 'the gap since the wake before');
  assert.equal(leaveShiftS, 0);
});

test('a step made while the Trip object wakes, with its plan already saved, stops the wake pushing the old bus', async () => {
  const feed = heldFeed();
  const { call, phone, next, fcm, TRIPS, clock, alarm } = await setup({ wrap: feed.wrap });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const first = await next(phone);
  const key = first.card.step?.trip;
  const to = first.card.step?.later;
  assert.ok(key && to, 'the card offers a later bus');
  const storage = () => [...TRIPS.instances.values()][0].storage._map;

  clock(Date.parse(first.leave.at) - 2 * 60_000);
  await next(phone);
  assert.ok(storage().get('day').plans?.[key], 'the request saved the plan');
  clock(Date.now() + 20_000);
  storage().set('wakeAt', Date.now());
  feed.hold();
  const woke = TRIPS.fireAlarms();
  await feed.asked('the wake');
  await TRIPS.get([...TRIPS.instances.keys()][0]).fetch('https://trip/update', {
    method: 'POST',
    body: JSON.stringify({ date: sgtDate(Date.now()), steps: { [key]: to }, deleteAt: endOfDayMs(Date.now()) }),
  });
  feed.release();
  await woke;

  assert.equal(fcm.sent.length, 0, 'the card for the old bus is not pushed');
  assert.equal(storage().get('pushed'), undefined, 'nor noted as pushed');
  assert.equal(alarm(), Date.now() + 30_000, 'it wakes again after the shortest gap');
});

test('a step made while a request waits for the feed is kept: the request does not save the plan it worked out before it', async () => {
  const feed = heldFeed();
  const { call, phone, next, TRIPS, clock } = await setup({ wrap: feed.wrap });
  const first = await next(phone);
  const key = first.card.step?.trip;
  const to = first.card.step?.later;
  assert.ok(key && to, 'the card offers a later bus');
  const storage = () => [...TRIPS.instances.values()][0].storage._map;

  clock(Date.parse(first.leave.at) - 2 * 60_000);
  feed.hold();
  const asked = call('/api/me/next', { token: phone });
  await feed.asked('the request');
  const res = await TRIPS.get([...TRIPS.instances.keys()][0]).fetch('https://trip/update', {
    method: 'POST',
    body: JSON.stringify({ date: sgtDate(Date.now()), steps: { [key]: to }, deleteAt: endOfDayMs(Date.now()) }),
  });
  assert.equal(res.status, 200);
  feed.release();
  assert.equal((await asked).status, 200);

  const day = storage().get('day');
  assert.deepEqual(day.steps?.[key], to, 'the step is kept');
  assert.equal(day.plans?.[key], undefined, 'and the plan from before it is not put back');
});

test('a step made while the Trip object wakes is pushed once: by the step, not again by the wake after', async () => {
  const feed = heldFeed();
  const { call, phone, mac, next, fcm, TRIPS, clock, alarm, wakeUntil } = await setup({ wrap: feed.wrap });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await next(phone);
  await wakeUntil(() => fcm.sent.length > 0);
  assert.deepEqual(
    fcm.sent.map((m) => m.data.phase),
    ['due'],
  );
  const now = await next(mac);
  const key = now.card.step?.trip;
  const to = now.card.step?.later;
  assert.ok(key && to, 'the card offers a later bus');
  const storage = () => [...TRIPS.instances.values()][0].storage._map;

  clock(Date.now() + 30_000);
  storage().set('wakeAt', Date.now());
  feed.hold();
  const woke = TRIPS.fireAlarms();
  await feed.asked('the wake');
  const stepped = call('/api/me/step', { method: 'POST', token: mac, body: { trip: key, to } });
  while (!storage().get('day').steps?.[key]) await new Promise((r) => setImmediate(r));
  feed.release();
  await woke;
  const out = await (await stepped).json();
  assert.notEqual(out.card.phase, 'due', 'the later bus is not yet time to go');
  assert.deepEqual(
    fcm.sent.map((m) => m.data.phase),
    ['due', out.card.phase],
    'the step tells the phone about the later bus, and the stale wake says nothing',
  );

  assert.equal(alarm(), Date.now() + 30_000);
  clock(alarm());
  await TRIPS.fireAlarms();
  assert.deepEqual(
    fcm.sent.map((m) => m.data.phase),
    ['due', out.card.phase],
    'the later bus is pushed once',
  );
});

test('a tap whose nudge lands after a wake pushed time to go does not make the wake push it again', async () => {
  let held = null;
  let reached = () => {};
  const reachedP = new Promise((r) => (reached = r));
  const wrap = (f) => async (input, init) => {
    if (held && String(typeof input === 'string' ? input : input.url).startsWith(FCM_SEND)) {
      const h = held;
      held = null;
      reached();
      await h;
    }
    return f(input, init);
  };
  const { call, phone, mac, next, fcm, TRIPS, clock } = await setup({ wrap });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const first = await next(mac);
  const key = first.card.step?.trip;
  assert.ok(key);
  const storage = () => [...TRIPS.instances.values()][0].storage._map;

  clock(Date.parse(first.leave.at) - DUE_MS - 20_000);
  let release = () => {};
  held = new Promise((r) => (release = r));
  const tapped = call('/api/me/step', { method: 'POST', token: mac, body: { trip: key, to: null } });
  await reachedP;
  clock(Date.parse((await next(mac)).leave.at) - DUE_MS + 5_000);
  storage().set('wakeAt', Date.now());
  await TRIPS.fireAlarms();
  assert.equal(storage().get('pushed').phase, 'due');
  release();
  assert.equal((await tapped).status, 200);
  assert.equal(storage().get('pushed').phase, 'due', "the tap's older card is not noted over it");

  clock(Date.now() + 30_000);
  storage().set('wakeAt', Date.now());
  await TRIPS.fireAlarms();
  assert.equal(fcm.sent.filter((m) => m.data.phase === 'due').length, 1, 'time to go is pushed once');
});

test('a request whose plan a step made stale does not arm its wake either', async () => {
  const feed = heldFeed();
  const { call, phone, next, TRIPS, clock } = await setup({ wrap: feed.wrap });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const first = await next(phone);
  const key = first.card.step?.trip;
  const to = first.card.step?.later;
  assert.ok(key && to, 'the card offers a later bus');
  const storage = () => [...TRIPS.instances.values()][0].storage._map;
  storage().delete('wakeAt');
  const { watch: _w, ...rest } = storage().get('day');
  storage().set('day', rest);

  clock(Date.parse(first.leave.at) - 2 * 60_000);
  feed.hold();
  const asked = call('/api/me/next', { token: phone });
  await feed.asked('the request');
  await TRIPS.get([...TRIPS.instances.keys()][0]).fetch('https://trip/update', {
    method: 'POST',
    body: JSON.stringify({ date: sgtDate(Date.now()), steps: { [key]: to }, deleteAt: endOfDayMs(Date.now()) }),
  });
  feed.release();
  assert.equal((await asked).status, 200);

  assert.equal(storage().get('day').plans?.[key], undefined, 'the plan from before the step is dropped');
  assert.equal(storage().get('wakeAt'), undefined, 'and so is the wake worked out with it');
  assert.equal(storage().get('day').watch, undefined);
});

test('the Trip object saves a plan only from the revision of the trip it reads: every write moves it on', async () => {
  const { TRIPS } = await setup();
  const TRIP = TRIPS.get('rev-test');
  const post = async (body) =>
    (
      await TRIP.fetch('https://trip/update', {
        method: 'POST',
        body: JSON.stringify({ user: 'rev-test', date: sgtDate(Date.now()), deleteAt: endOfDayMs(Date.now()), ...body }),
      })
    ).json();
  const plan = (svc) => ({ svc, stop: 'PGP', board: new Date(Date.now() + 600_000).toISOString() });
  let day = await post({ plans: { t: plan('D2') }, basis: { t: 0 } });
  assert.equal(day.plans.t.svc, 'D2');
  assert.equal(day.revs.t, 1, 'read at revision 0 with nothing written since: saved, and the revision moves on');
  day = await post({ plans: { t: plan('R2') }, basis: { t: 0 } });
  assert.equal(day.plans.t.svc, 'D2', 'a plan from an older revision is dropped');
  day = await post({ items: [{ key: 't', rec: { kind: 'waiting', at: Date.now() } }] });
  assert.equal(day.revs.t, 2, 'a signal moves it on');
  day = await post({ steps: { t: { svc: 'D2', board: plan('D2').board } } });
  assert.equal(day.revs.t, 3, 'a step moves it on');
  day = await post({ items: [{ key: 't', rec: null }] });
  assert.equal(day.revs.t, 4, 'a reset moves it on');
  day = await post({ plans: { t: plan('R2') }, basis: { t: 3 } });
  assert.equal(day.plans?.t, undefined, 'a plan from before the reset is dropped');
  day = await post({ plans: { t: plan('R2') }, basis: { t: 4 } });
  assert.equal(day.plans.t.svc, 'R2', 'one from the revision stored is saved');
  day = await post({ plans: { t: plan('A1') } });
  assert.equal(day.plans.t.svc, 'R2', 'a plan with no basis is dropped');
  day = await post({ plans: { u: plan('D2') }, basis: { u: 0 } });
  assert.equal(day.plans.u.svc, 'D2', 'another trip’s revision is its own');
});

test('a trip reset to nothing still has its plan saved: the request reads the revision the reset left', async () => {
  const { call, phone, next, TRIPS, clock } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const first = await next(phone);
  const key = first.card.step?.trip;
  assert.ok(key);
  const storage = () => [...TRIPS.instances.values()][0].storage._map;
  const TRIP = TRIPS.get([...TRIPS.instances.keys()][0]);
  const post = (body) =>
    TRIP.fetch('https://trip/update', {
      method: 'POST',
      body: JSON.stringify({ date: sgtDate(Date.now()), deleteAt: endOfDayMs(Date.now()), ...body }),
    });
  await post({ items: [{ key, rec: { kind: 'waiting', at: Date.now() } }] });
  await post({ items: [{ key, rec: null }] });
  storage().delete('wakeAt');
  const { watch: _w, ...rest } = storage().get('day');
  storage().set('day', rest);

  clock(Date.parse(first.leave.at) - 2 * 60_000);
  await next(phone);
  assert.ok(storage().get('day').plans?.[key], 'time to go saves the plan');
});

test("the Trip object tells an iPhone too: the notification in the account's words, and its Live Activity", async () => {
  const { privateKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', privateKey)).toString('base64');
  const apple = [];
  const wrap = (f) => async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.startsWith('https://api.push.apple.com/')) return f(input, init);
    apple.push({ url, type: init.headers['apns-push-type'], body: JSON.parse(init.body) });
    return new Response(null);
  };
  const extra = {
    APNS_KEY: `-----BEGIN PRIVATE KEY-----\n${der}\n-----END PRIVATE KEY-----`,
    APNS_KEY_ID: 'K',
    APNS_TEAM_ID: 'T',
    APNS_TOPIC: 'sh.rcn.terminus',
  };
  const { call, cookie, phone, next, wakeUntil } = await setup({ push: false, wrap, extra });
  await call('/api/me/profile', { method: 'PUT', cookie, body: { ...PROFILE, lang: 'zh' } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: `apns:${'ab'.repeat(32)}` } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: `apnsla:${'cd'.repeat(32)}` } });
  await next(phone);
  await wakeUntil(() => apple.some((p) => p.body.phase === 'due'));
  const due = apple.find((p) => p.body.phase === 'due');
  assert.equal(due.type, 'alert');
  assert.equal(due.body.aps.alert.title, '该出发了', "in the account's language");
  assert.equal(due.body.aps['interruption-level'], 'time-sensitive');
  const live = apple.find((p) => p.type === 'liveactivity');
  assert.equal(live.url, `https://api.push.apple.com/3/device/${'cd'.repeat(32)}`);
  assert.equal(live.body.aps['content-state'].phase, 'due');
  assert.ok('svc' in live.body.aps['content-state']);
});

async function fakeApple() {
  const { privateKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', privateKey)).toString('base64');
  const apple = [];
  const wrap = (f) => async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.startsWith('https://api.push.apple.com/')) return f(input, init);
    apple.push({ url, type: init.headers['apns-push-type'], priority: init.headers['apns-priority'], body: JSON.parse(init.body) });
    return new Response(null);
  };
  const extra = {
    APNS_KEY: `-----BEGIN PRIVATE KEY-----\n${der}\n-----END PRIVATE KEY-----`,
    APNS_KEY_ID: 'K',
    APNS_TEAM_ID: 'T',
    APNS_TOPIC: 'sh.rcn.terminus',
  };
  return { apple, wrap, extra };
}
const APNS = `apns:${'ab'.repeat(32)}`;
const LIVE = `apnsla:${'cd'.repeat(32)}`;
const CHINESE = /[\u4e00-\u9fff]/;

const START = `apnsstart:${'ef'.repeat(40)}`;

test("time to go starts an iPhone's Live Activity by push, once per trip; with its setting off, never", async () => {
  const { apple, wrap, extra } = await fakeApple();
  const { call, phone, next, wakeUntil, TRIPS } = await setup({ push: false, wrap, extra });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS, alerts: true, live: true } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: START } });
  const first = await next(phone);
  await wakeUntil(() => apple.some((p) => p.body.aps?.event === 'start'));
  const starts = () => apple.filter((p) => p.body.aps?.event === 'start');
  const [start] = starts();
  assert.equal(start.url, `https://api.push.apple.com/3/device/${'ef'.repeat(40)}`);
  assert.equal(start.priority, '10');
  assert.equal(start.body.aps['content-state'].phase, 'due');
  const trip = first.card.actions[0]?.trip ?? first.timing?.classAt;
  assert.ok(trip);
  assert.deepEqual(start.body.aps.attributes, { trip }, 'the trip the app names its activity by');
  assert.ok(
    apple.some((p) => p.type === 'alert' && p.body.phase === 'due'),
    'the leave alert goes as before',
  );
  const storage = () => [...TRIPS.instances.values()][0].storage._map;
  assert.equal(storage().get('pushed').started.key, trip);
  assert.equal(storage().get('pushed').started.sessions.length, 1, 'the phone it went to');

  storage().set('pushed', { ...storage().get('pushed'), phase: 'idle' });
  apple.length = 0;
  storage().set('wakeAt', Date.now());
  await TRIPS.fireAlarms();
  assert.ok(
    apple.some((p) => p.type === 'alert' && p.body.phase === 'due'),
    'ended on the phone with no new token: pushed again',
  );
  assert.deepEqual(starts(), [], 'but not started again');

  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS, alerts: true, live: false } });
  storage().set('pushed', { ...storage().get('pushed'), phase: 'idle', started: undefined });
  apple.length = 0;
  storage().set('wakeAt', Date.now());
  await TRIPS.fireAlarms();
  assert.ok(apple.some((p) => p.type === 'alert' && p.body.phase === 'due'));
  assert.deepEqual(starts(), [], 'turned off on the phone: its token goes, and a new trip starts nothing');
});

test('a Live Activity already running counts as started: the trip due again starts no other', async () => {
  const { apple, wrap, extra } = await fakeApple();
  const { call, phone, next, wakeUntil, TRIPS } = await setup({ push: false, wrap, extra });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS, live: true } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: START } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: LIVE } });
  await next(phone);
  await wakeUntil(() => apple.some((p) => p.body.phase === 'due'));
  assert.ok(apple.some((p) => p.body.aps?.event === 'update'));
  assert.ok(!apple.some((p) => p.body.aps?.event === 'start'));
  assert.ok([...TRIPS.instances.values()][0].storage._map.get('pushed').started);
});

test('a Live Activity ended on the phone no longer counts as running: its token goes when the phone says so', async () => {
  const { apple, wrap, extra } = await fakeApple();
  const { env, call, phone } = await setup({ push: false, wrap, extra });
  const liveTokens = () => env.DB._db.prepare('SELECT live_token FROM sessions WHERE live_token IS NOT NULL').all();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS, live: true } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: LIVE } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS, live: true, activity: true } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS, live: true } });
  assert.equal(liveTokens().length, 1, 'registered again while running, or by a build that does not say: kept');
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS, live: true, activity: false } });
  assert.deepEqual(liveTokens(), []);
  assert.equal(apple.length, 0);
});

test("one iPhone's Live Activity running doesn't stop another iPhone's being started", async () => {
  const { apple, wrap, extra } = await fakeApple();
  const { call, phone, mac, next, wakeUntil, TRIPS } = await setup({ push: false, wrap, extra });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS, live: true } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: LIVE } });
  await call('/api/me/push', { method: 'POST', token: mac, body: { token: `apns:${'12'.repeat(32)}`, live: true } });
  await call('/api/me/push', { method: 'POST', token: mac, body: { token: START } });
  await next(phone);
  await wakeUntil(() => apple.some((p) => p.body.aps?.event === 'start'));
  const [start] = apple.filter((p) => p.body.aps?.event === 'start');
  assert.equal(start.url, `https://api.push.apple.com/3/device/${'ef'.repeat(40)}`, "the second iPhone's");
  assert.ok(
    apple.some((p) => p.body.aps?.event === 'update' && p.url.endsWith('cd'.repeat(32))),
    "the first's is updated",
  );
  assert.equal([...TRIPS.instances.values()][0].storage._map.get('pushed').started.sessions.length, 2, 'both have shown it');
});

test("a Live Activity's start that didn't go is tried again at the next wake, without the alert again", async () => {
  const { apple, wrap, extra } = await fakeApple();
  let refuse = true;
  const refusing = (f) => {
    const inner = wrap(f);
    return async (input, init) => {
      const url = String(typeof input === 'string' ? input : input.url);
      if (refuse && url.endsWith('ef'.repeat(40))) return Response.json({ reason: 'BadExpirationDate' }, { status: 400 });
      return inner(input, init);
    };
  };
  const { call, phone, next, wakeUntil, TRIPS } = await setup({ push: false, wrap: refusing, extra });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS, alerts: true, live: true } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: START } });
  await next(phone);
  await wakeUntil(() => apple.some((p) => p.type === 'alert' && p.body.phase === 'due'));
  const storage = () => [...TRIPS.instances.values()][0].storage._map;
  assert.equal(storage().get('pushed').phase, 'due', 'the alert went, so the phase counts as pushed');
  assert.equal(storage().get('pushed').started.retry, true);
  assert.deepEqual(storage().get('pushed').started.sessions, []);

  refuse = false;
  apple.length = 0;
  storage().set('wakeAt', Date.now());
  await TRIPS.fireAlarms();
  assert.equal(apple.filter((p) => p.body.aps?.event === 'start').length, 1, 'started now');
  assert.ok(!apple.some((p) => p.type === 'alert'), 'the alert not sent again');
  assert.equal(storage().get('pushed').started.retry, undefined);
  assert.equal(storage().get('pushed').started.sessions.length, 1);
});

test('with APNs off and Android push on, an iPhone alone is nobody to tell: the Trip object stops waking', async () => {
  const { call, phone, next, alarm, TRIPS, clock, fcm } = await setup({ extra: { APNS_TOPIC: 'sh.rcn.terminus' } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: LIVE } });
  await next(phone);
  const at = alarm();
  assert.ok(at !== undefined);
  const day = () => [...TRIPS.instances.values()][0].storage._map;
  clock(at);
  await TRIPS.fireAlarms();
  assert.equal(day().get('wakeAt'), undefined, 'no wake left: only midnight');
  assert.equal(alarm(), day().get('deleteAt'));
  assert.equal(fcm.sent.length, 0);
});

test("a tap on an English device reaches a Chinese iPhone in Chinese; the account's language, once saved, reaches every iPhone", async () => {
  const { apple, wrap, extra } = await fakeApple();
  const { call, cookie, phone, tablet, next, wakeUntil, env } = await setup({ push: false, wrap, extra });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS }, lang: 'zh-CN' });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: LIVE } });
  const pushLang = () => env.DB._db.prepare('SELECT push_lang FROM sessions WHERE push_token = ?').get(APNS).push_lang;
  assert.equal(pushLang(), 'zh', 'the account follows each device; the iPhone is set to Chinese');
  await next(phone);
  await wakeUntil(() => apple.some((p) => p.body.phase === 'due'));
  const due = apple.find((p) => p.type === 'alert' && p.body.phase === 'due');
  assert.match(due.body.aps.alert.title, CHINESE, "the Trip object words it in the iPhone's language");
  assert.equal(apple.find((p) => p.type === 'liveactivity').priority, '10', 'a phase change');

  apple.length = 0;
  const out = await (await call('/api/me/signal', { method: 'POST', token: tablet, body: { kind: 'boarded' }, lang: 'en' })).json();
  assert.doesNotMatch(out.card.line, CHINESE, "the tablet's answer is English");
  const live = apple.find((p) => p.type === 'liveactivity');
  assert.ok(live, 'the Live Activity is updated');
  assert.match(live.body.aps['content-state'].line, CHINESE, "in the iPhone's language");
  assert.equal(live.priority, '5', 'a tap never spends a priority-10 update');
  for (const p of apple.filter((x) => x.type === 'alert')) assert.match(p.body.aps.alert.title, CHINESE);

  apple.length = 0;
  await call('/api/me/signal', { method: 'POST', token: tablet, body: { kind: 'away' }, lang: 'en' });
  for (const p of apple.filter((x) => x.type === 'liveactivity'))
    assert.match(p.body.aps['content-state'].line, CHINESE, 'Not on campus today, tapped in English, still in Chinese');

  await call('/api/me/profile', { method: 'PUT', cookie, body: { ...PROFILE, lang: 'en' } });
  assert.equal(pushLang(), 'en', 'the account picks English for every iPhone');
  await call('/api/me/profile', { method: 'PUT', token: phone, body: { ...PROFILE, lang: 'auto' }, lang: 'zh' });
  assert.equal(pushLang(), 'zh', 'back to following each device: the iPhone’s own again');
});

test("the Trip object words each iPhone's alert and Live Activity in its own clock, unless the account chose one", async () => {
  const { apple, wrap, extra } = await fakeApple();
  const { call, cookie, phone, mac, next, wakeUntil } = await setup({ push: false, wrap, extra });
  const OTHER = `apns:${'12'.repeat(32)}`;
  const OTHER_LIVE = `apnsla:${'34'.repeat(32)}`;
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS, h12: true } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: LIVE } });
  await call('/api/me/push', { method: 'POST', token: mac, body: { token: OTHER, h12: false } });
  await call('/api/me/push', { method: 'POST', token: mac, body: { token: OTHER_LIVE } });
  await next(phone);
  await wakeUntil(() => apple.filter((p) => p.body.phase === 'due').length === 2);
  const to = (token, type) => apple.findLast((p) => p.type === type && p.url.endsWith(token.split(':')[1]));
  const words = (p) => (p.type === 'alert' ? p.body.aps.alert.body : p.body.aps['content-state'].glance);
  const AMPM = /\d\s?[ap]\.?m?\b/i;
  assert.match(words(to(APNS, 'alert')), AMPM, '12-hour on the 12-hour iPhone');
  assert.match(words(to(LIVE, 'liveactivity')), AMPM);
  assert.doesNotMatch(words(to(OTHER, 'alert')), AMPM, '24-hour on the other');
  assert.doesNotMatch(words(to(OTHER_LIVE, 'liveactivity')), AMPM);
  assert.match(words(to(OTHER_LIVE, 'liveactivity')), /\d\d:\d\d/);
  await call('/api/me/profile', { method: 'PUT', cookie, body: { ...PROFILE, clock: '24' } });
  apple.length = 0;
  await call('/api/me/signal', { method: 'POST', token: phone, body: { kind: 'boarded' } });
  const live = apple.filter((p) => p.type === 'liveactivity');
  assert.ok(live.length > 0);
  for (const p of live) assert.doesNotMatch(words(p), AMPM, 'the account picks 24-hour: every iPhone gets it');
});

test("a step on another device that leaves no trip (Best bus after Not on campus) ends the iPhone's Live Activity at once", async () => {
  const { apple, wrap, extra } = await fakeApple();
  const { call, phone, mac, next, wakeUntil } = await setup({ push: false, wrap, extra });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: LIVE } });
  const first = await next(phone);
  await wakeUntil(() => apple.some((p) => p.type === 'liveactivity'));
  await call('/api/me/signal', { method: 'POST', token: mac, body: { kind: 'away' } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: LIVE } });
  apple.length = 0;
  const out = await (await call('/api/me/step', { method: 'POST', token: mac, body: { trip: first.card.step.trip, to: null } })).json();
  assert.equal(out.card.phase, 'idle');
  assert.deepEqual(
    apple.filter((p) => p.type === 'liveactivity').map((p) => p.body.aps.event),
    ['end'],
  );
});

test('with no class left today, a running Live Activity is ended, once', async () => {
  const { apple, wrap, extra } = await fakeApple();
  const { call, cookie, phone, next, wakeUntil, alarm, clock, TRIPS } = await setup({ push: false, wrap, extra });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: LIVE } });
  await next(phone);
  await wakeUntil(() => apple.some((p) => p.type === 'liveactivity'));
  await call('/api/me/profile', { method: 'PUT', cookie, body: { ...PROFILE, manual: [] } });
  apple.length = 0;
  clock(alarm());
  await TRIPS.fireAlarms();
  const end = apple.filter((p) => p.type === 'liveactivity');
  assert.equal(end.length, 1);
  assert.equal(end[0].body.aps.event, 'end');
  assert.equal(
    [...TRIPS.instances.values()][0].storage._map.get('pushed').live,
    undefined,
    'noted as ended, so no later wake ends it again',
  );
});

test("a tap on another device that ends the trip ends the iPhone's Live Activity at once", async () => {
  const { apple, wrap, extra } = await fakeApple();
  const { call, phone, tablet, next, wakeUntil } = await setup({ push: false, wrap, extra });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: LIVE } });
  await next(phone);
  await wakeUntil(() => apple.some((p) => p.type === 'liveactivity'));
  apple.length = 0;
  await call('/api/me/signal', { method: 'POST', token: tablet, body: { kind: 'away' } });
  assert.deepEqual(
    apple.filter((p) => p.type === 'liveactivity').map((p) => p.body.aps.event),
    ['end'],
  );
  apple.length = 0;
  await call('/api/me/signal', { method: 'POST', token: tablet, body: { kind: 'back' } });
  assert.deepEqual(
    apple.filter((p) => p.type === 'liveactivity'),
    [],
  );
});

test('a Live Activity whose end could not be sent is ended at a later wake', async () => {
  const { apple, wrap: record, extra } = await fakeApple();
  let down = false;
  const wrap = (f) => {
    const g = record(f);
    return async (input, init) =>
      down && String(typeof input === 'string' ? input : input.url).startsWith('https://api.push.apple.com/')
        ? new Response(JSON.stringify({ reason: 'ServiceUnavailable' }), { status: 503 })
        : g(input, init);
  };
  const { call, cookie, phone, next, wakeUntil, alarm, clock, TRIPS } = await setup({ push: false, wrap, extra });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: LIVE } });
  await next(phone);
  await wakeUntil(() => apple.some((p) => p.type === 'liveactivity'));
  await call('/api/me/profile', { method: 'PUT', cookie, body: { ...PROFILE, manual: [] } });
  apple.length = 0;
  down = true;
  const at = alarm();
  clock(at);
  await errorsOf(() => TRIPS.fireAlarms());
  const storage = () => [...TRIPS.instances.values()][0].storage._map;
  assert.ok(storage().get('pushed').live, 'Apple down for the end: not noted as ended');
  assert.ok(alarm() < storage().get('deleteAt'), 'a wake before midnight');
  down = false;
  clock(at + 15 * 60_000);
  await wakeUntil(() => apple.some((p) => p.type === 'liveactivity'), 10);
  assert.equal(apple.find((p) => p.type === 'liveactivity').body.aps.event, 'end');
  assert.equal(storage().get('pushed').live, undefined, 'back up, the pause over: the end goes');
});

test('each wake logs how fresh its card was: the gap since the last, the feed age, the leave-by moving', async () => {
  const ae = makeAnalytics();
  const { call, phone, next, fcm, TRIPS, wakeUntil } = await setup({ ae });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await next(phone);
  await wakeUntil(() => ae.rows('tripwake').length >= 2 && fcm.sent.length > 0);
  const rows = ae.rows('tripwake');
  const [first, second] = ae.named('tripwake');
  assert.equal(first.first, 'first');
  assert.equal(first.gapS, 0, 'no gap before the first');
  assert.equal(second.first, 'again');
  assert.ok(second.gapS >= 30, 'the gap since the last wake');
  for (const { changed, phase, quality, gapS, feedAgeS, leaveShiftS, lateS } of ae.named('tripwake')) {
    assert.ok(['pushed', 'same'].includes(changed));
    assert.ok(phase && quality);
    assert.ok([gapS, feedAgeS, leaveShiftS, lateS].every(Number.isFinite));
    assert.ok(feedAgeS >= 0, 'the card read the feed');
    assert.ok(lateS >= 0);
  }
  assert.equal(ae.named('tripwake').filter((r) => r.changed === 'pushed').length, fcm.sent.length, 'pushed rows are the pushes');
  assert.ok(
    rows.every((r) => r.blobs.length === 5 && !r.blobs.some((b) => /@|fcm|COM|UTOWN|KR/.test(b))),
    'nothing about who or where',
  );
  assert.equal(stored(TRIPS).get('lastWake').at, Date.now());
});

test('time to go wakes the phone with reminders off too: Android starts the live notification from it', async () => {
  const { call, phone, next, fcm, wakeUntil } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  assert.equal(
    (await call('/api/me/choice', { method: 'POST', token: phone, body: { trip: `${THU}:600:UTOWN`, pref: 'quiet', choice: 'accept' } }))
      .status,
    200,
  );
  assert.equal((await next(phone)).card.remind, false);
  await wakeUntil(() => fcm.sent.some((m) => m.data.phase === 'due'));
  assert.equal(fcm.sent.find((m) => m.data.phase === 'due').android.priority, 'HIGH');
});

test('nothing is pushed to ask about the bus, and nothing says you are on it unless seen', async () => {
  const { call, phone, tablet, next, fcm, TRIPS, clock, wakeUntil } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await next(phone);
  await wakeUntil(() => fcm.sent.some((m) => m.data.phase === 'due'));
  const plan = Object.values([...TRIPS.instances.values()][0].storage._map.get('day').plans)[0];
  clock(Date.parse(plan.board) + 30_000);
  await TRIPS.fireAlarms();
  assert.ok(
    fcm.sent.every((m) => !('ask' in m.data)),
    'never a question',
  );
  const sentBefore = fcm.sent.length;
  clock(Date.parse(plan.board) + 4 * 60_000);
  await TRIPS.fireAlarms();
  assert.ok(
    fcm.sent.every((m) => m.data.phase !== 'riding'),
    'never on the bus without a location seeing it',
  );
  assert.deepEqual(
    fcm.sent.slice(sentBefore).map((m) => [m.data.phase, m.android.priority]),
    [['heading', 'NORMAL']],
    'no answer and no location: has left, pushed quietly so the phones drop Leave now',
  );
  await TRIPS.fireAlarms();
  assert.equal(fcm.sent.length, sentBefore + 1, 'once');
  await call('/api/me/push', { method: 'POST', token: tablet, body: { token: 'fcm-tablet' } });
  const before = fcm.sent.length;
  await call('/api/me/signal', { method: 'POST', token: phone, body: { kind: 'boarded' } });
  const told = fcm.sent.slice(before);
  assert.deepEqual(
    told.map((m) => [m.token, m.data.phase, m.android.priority]),
    [['fcm-tablet', 'riding', 'NORMAL']],
    'an older app’s tap reaches the other phones quietly, not the one that tapped',
  );
});

test('the morning cron starts the day for push users, so the push comes without any app asking', async () => {
  const { call, phone, fcm, env, alarm, wakeUntil } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  assert.equal(alarm(), undefined, 'registering asks for nothing by itself');
  assert.equal(await armTrips(env, Date.now()), 1);
  assert.ok(alarm() !== undefined, 'the Trip object is watching');
  await wakeUntil(() => fcm.sent.length > 0);
  assert.deepEqual(fcm.sent[0].data, { kind: 'card', phase: 'due' });
  assert.equal(await armTrips(env, Date.now()), 0, 'once a day');
});

test('the morning cron arms push users in batches, each run carrying on from the last', async () => {
  const { call, phone, env } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  assert.equal(await armTrips(env, Date.now(), 1), 1, 'a batch of one arms the one user');
  assert.match(await env.KV.get('trips:armed'), / /, 'under way, after that user');
  assert.equal(await armTrips(env, Date.now(), 1), 0);
  assert.doesNotMatch(await env.KV.get('trips:armed'), / /, 'the next run finds nobody after them: done');
  assert.equal(await armTrips(env, Date.now(), 1), 0, 'once a day');
});

test('a Trip object that does not take the morning request is asked again on a later run, alone', async () => {
  const { call, phone, env, TRIPS, alarm } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  let asked = 0;
  let broken = true;
  env.TRIPS = Object.assign(Object.create(TRIPS), {
    get: (id) => {
      const real = TRIPS.get(id);
      return { fetch: async (...a) => (asked++, broken ? new Response('overloaded', { status: 503 }) : real.fetch(...a)) };
    },
  });
  const quiet = console.error;
  console.error = () => {};
  assert.equal(await armTrips(env, Date.now()), 0, 'asked, not taken');
  console.error = quiet;
  assert.equal(await env.KV.get('trips:armed'), (await env.KV.get('trips:retry')).split(' ')[0], 'the day is done, bar the retry');
  assert.equal(alarm(), undefined);
  broken = false;
  assert.equal(await armTrips(env, Date.now()), 1, 'asked again');
  assert.ok(alarm() !== undefined, 'the Trip object is watching');
  assert.equal(await env.KV.get('trips:retry'), null);
  assert.equal(asked, 2);
  assert.equal(await armTrips(env, Date.now()), 0, 'once a day');
  assert.equal(asked, 2);
});

test('the week before a semester, push users with an older timetable are reminded to import the new one, once', async () => {
  const { call, phone, fcm, env, clock } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const setProfile = (extra) => {
    const p = {
      ...JSON.parse(env.DB._db.prepare('SELECT json FROM profiles').get().json),
      trips: [{ day: THU, arriveByMin: 600, to: 'UTOWN', label: 'GEA1000' }],
      ...extra,
    };
    env.DB._db.prepare('UPDATE profiles SET json = ?').run(JSON.stringify(p));
  };
  setProfile({ term: { acadYear: '2025/2026', semester: 2 } });
  clock(Date.parse('2026-08-01T10:30:00+08:00'));
  assert.equal(await remindTerm(env, Date.now()), 0, 'not yet: nine days before');
  clock(Date.parse('2026-08-04T09:30:00+08:00'));
  assert.equal(await remindTerm(env, Date.now()), 0, 'not before 10 in the morning');
  clock(Date.parse('2026-08-04T10:30:00+08:00'));
  const before = fcm.sent.length;
  assert.equal(await remindTerm(env, Date.now()), 1);
  const [sent] = fcm.sent.slice(before);
  assert.equal(sent.data.kind, 'term');
  assert.equal(sent.data.title, 'Sem 1 2026/27 starts Mon 10 Aug');
  assert.equal(sent.data.zhTitle, '2026/27 第 1 学期将于 8月10日（周一）开始');
  assert.match(sent.data.body, /NUSMods/);
  assert.equal(await remindTerm(env, Date.now()), 0, 'once a semester');

  await env.KV.delete('term:reminded');
  env.DB._db.prepare("UPDATE sessions SET client = 'android/2.5.0' WHERE push_token = 'fcm-phone'").run();
  const bare = fcm.sent.length;
  assert.equal(await remindTerm(env, Date.now()), 1);
  assert.deepEqual(fcm.sent.slice(bare)[0].data, { kind: 'term' }, 'no words through Firebase');
  const { notice } = await (await call('/api/me/notice', { token: phone })).json();
  assert.equal(notice.title, 'Sem 1 2026/27 starts Mon 10 Aug');
  assert.equal(notice.zhTitle, '2026/27 第 1 学期将于 8月10日（周一）开始');

  await env.KV.delete('term:reminded');
  setProfile({ term: { acadYear: '2026/2027', semester: 1 } });
  assert.equal(await remindTerm(env, Date.now()), 0, 'already imported');
  assert.equal((await (await call('/api/me/notice', { token: phone })).json()).notice, null, 'nothing to fetch either');
  await env.KV.delete('term:reminded');
  setProfile({ trips: [], term: { acadYear: '2025/2026', semester: 2 } });
  assert.equal(await remindTerm(env, Date.now()), 0, 'no timetable to bring up to date');
});

test('a semester reminder for someone with no device left to reach is not tried again', async () => {
  const { call, phone, env, clock } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const p = {
    ...JSON.parse(env.DB._db.prepare('SELECT json FROM profiles').get().json),
    trips: [{ day: THU, arriveByMin: 600, to: 'UTOWN', label: 'GEA1000' }],
    term: { acadYear: '2025/2026', semester: 2 },
  };
  env.DB._db.prepare('UPDATE profiles SET json = ?').run(JSON.stringify(p));
  clock(Date.parse('2026-08-04T10:30:00+08:00'));
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) =>
    String(url).startsWith('https://fcm.googleapis.com/')
      ? Response.json({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }, { status: 404 })
      : real(url, init);
  try {
    assert.equal(await remindTerm(env, Date.now()), 0);
  } finally {
    globalThis.fetch = real;
  }
  assert.equal(await env.KV.get('term:retry'), null, 'an unregistered token is dropped, and no retry would change that');
});

test('a semester reminder that reaches nobody is tried again; one whose mark cannot be saved is not sent', async () => {
  const { call, phone, fcm, env, clock } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const p = {
    ...JSON.parse(env.DB._db.prepare('SELECT json FROM profiles').get().json),
    trips: [{ day: THU, arriveByMin: 600, to: 'UTOWN', label: 'GEA1000' }],
    term: { acadYear: '2025/2026', semester: 2 },
  };
  env.DB._db.prepare('UPDATE profiles SET json = ?').run(JSON.stringify(p));
  clock(Date.parse('2026-08-04T10:30:00+08:00'));
  const quiet = console.error;
  console.error = () => {};
  const put = env.KV.put;
  env.KV.put = async (k, ...rest) => {
    if (k === 'term:reminded') throw new Error('KV write quota');
    return put.call(env.KV, k, ...rest);
  };
  const before = fcm.sent.length;
  await assert.rejects(remindTerm(env, Date.now()), 'the mark cannot be saved: nothing goes, rather than the batch every run');
  env.KV.put = put;
  assert.equal(fcm.sent.length, before);
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) =>
    String(url).startsWith('https://fcm.googleapis.com/') ? new Response('unavailable', { status: 503 }) : real(url, init);
  assert.equal(await remindTerm(env, Date.now()), 0);
  globalThis.fetch = real;
  console.error = quiet;
  assert.equal(JSON.parse(await env.KV.get('term:retry')).users.length, 1);
  assert.equal(await remindTerm(env, Date.now()), 1, 'sent once it works');
  assert.equal(await env.KV.get('term:retry'), null);
  assert.equal(fcm.sent.length, before + 1);
  assert.equal(await remindTerm(env, Date.now()), 0, 'once a semester');
});

test('a semester reminder that never gets through holds up no one after it, and stops after a few tries', async () => {
  const { call, phone, fcm, env, clock } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-broken' } });
  const db = env.DB._db;
  const p = {
    ...JSON.parse(db.prepare('SELECT json FROM profiles').get().json),
    trips: [{ day: THU, arriveByMin: 600, to: 'UTOWN', label: 'GEA1000' }],
    term: { acadYear: '2025/2026', semester: 2 },
  };
  db.prepare('UPDATE profiles SET json = ?').run(JSON.stringify(p));
  const later = 'zzzz-later';
  db.prepare("INSERT INTO users (id, email, created, last_seen, via) VALUES (?, 'later@u.nus.edu', 0, 0, 'web')").run(later);
  db.prepare('INSERT INTO profiles (user_id, json, updated) VALUES (?, ?, 0)').run(later, JSON.stringify(p));
  db.prepare(
    "INSERT INTO sessions (token_hash, user_id, kind, name, created, last_seen, push_token) VALUES ('later-hash', ?, 'device', 'Later', 0, 0, 'fcm-later')",
  ).run(later);
  clock(Date.parse('2026-08-04T10:30:00+08:00'));
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) =>
    String(url).startsWith('https://fcm.googleapis.com/') && String(init?.body).includes('fcm-broken')
      ? new Response('internal', { status: 500 })
      : real(url, init);
  const put = env.KV.put.bind(env.KV);
  let written = new Set();
  env.KV.put = async (k, ...rest) => {
    if (written.has(k)) throw new Error('KV PUT failed: 429 Too Many Requests');
    written.add(k);
    return put(k, ...rest);
  };
  const run = () => ((written = new Set()), remindTerm(env, Date.now(), 1));
  const quiet = console.error;
  console.error = () => {};
  try {
    assert.equal(await run(), 0, 'the first user, not reached');
    assert.equal(await run(), 1, 'the next batch goes all the same');
    assert.deepEqual(
      fcm.sent.map((m) => m.token),
      ['fcm-later'],
    );
    let runs = 2;
    while ((await env.KV.get('term:retry')) !== null && runs < 20) {
      await run();
      runs++;
    }
    assert.equal(runs, 8, 'tried on eight runs, then left');
    assert.equal(await run(), 0, 'once a semester');
  } finally {
    globalThis.fetch = real;
    console.error = quiet;
  }
});

test('a run whose retried and new semester reminders all fail keeps every one of them to try again', async () => {
  const { call, phone, env, clock } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const db = env.DB._db;
  const p = {
    ...JSON.parse(db.prepare('SELECT json FROM profiles').get().json),
    trips: [{ day: THU, arriveByMin: 600, to: 'UTOWN', label: 'GEA1000' }],
    term: { acadYear: '2025/2026', semester: 2 },
  };
  db.prepare('UPDATE profiles SET json = ?').run(JSON.stringify(p));
  for (let i = 0; i < 400; i++) {
    const id = `zzzz-${String(i).padStart(3, '0')}`;
    db.prepare("INSERT INTO users (id, email, created, last_seen, via) VALUES (?, ?, 0, 0, 'web')").run(id, `${id}@u.nus.edu`);
    db.prepare('INSERT INTO profiles (user_id, json, updated) VALUES (?, ?, 0)').run(id, JSON.stringify(p));
    db.prepare(
      "INSERT INTO sessions (token_hash, user_id, kind, name, created, last_seen, push_token) VALUES (?, ?, 'device', 'Phone', 0, 0, ?)",
    ).run(`${id}-hash`, id, `fcm-${id}`);
  }
  const start = Date.parse('2026-08-04T10:30:00+08:00');
  const quiet = console.error;
  console.error = () => {};
  const failing = () => {
    const real = globalThis.fetch;
    globalThis.fetch = async (url, init) =>
      String(url).startsWith('https://fcm.googleapis.com/') ? new Response('unavailable', { status: 503 }) : real(url, init);
  };
  try {
    clock(start);
    failing();
    assert.equal(await remindTerm(env, Date.now()), 0);
    assert.equal(JSON.parse(await env.KV.get('term:retry')).users.length, 400, 'the first batch, kept');
    clock(start + 15 * 60_000);
    failing();
    assert.equal(await remindTerm(env, Date.now()), 0);
    assert.equal(JSON.parse(await env.KV.get('term:retry')).users.length, 401);
  } finally {
    clock(start);
    console.error = quiet;
  }
});

test('a retried semester reminder is not sent twice when the retry list cannot be saved', async () => {
  const { call, phone, fcm, env, clock } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const p = {
    ...JSON.parse(env.DB._db.prepare('SELECT json FROM profiles').get().json),
    trips: [{ day: THU, arriveByMin: 600, to: 'UTOWN', label: 'GEA1000' }],
    term: { acadYear: '2025/2026', semester: 2 },
  };
  env.DB._db.prepare('UPDATE profiles SET json = ?').run(JSON.stringify(p));
  const start = Date.parse('2026-08-04T10:30:00+08:00');
  clock(start);
  const quiet = console.error;
  console.error = () => {};
  const real = globalThis.fetch;
  const del = env.KV.delete;
  try {
    globalThis.fetch = async (url, init) =>
      String(url).startsWith('https://fcm.googleapis.com/') ? new Response('unavailable', { status: 503 }) : real(url, init);
    assert.equal(await remindTerm(env, Date.now()), 0);
    globalThis.fetch = real;
    env.KV.delete = async () => {
      throw new Error('KV write failed');
    };
    const before = fcm.sent.length;
    clock(start + 15 * 60_000);
    assert.equal(await remindTerm(env, Date.now()), 1);
    clock(start + 30 * 60_000);
    assert.equal(await remindTerm(env, Date.now()), 0, 'not again');
    assert.equal(fcm.sent.length, before + 1);
  } finally {
    globalThis.fetch = real;
    env.KV.delete = del;
    console.error = quiet;
  }
});

test('a retried semester reminder reads the profile again: imported since, nothing; a new language, in that one', async () => {
  const { call, phone, fcm, env, clock } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const p = {
    ...JSON.parse(env.DB._db.prepare('SELECT json FROM profiles').get().json),
    trips: [{ day: THU, arriveByMin: 600, to: 'UTOWN', label: 'GEA1000' }],
    term: { acadYear: '2025/2026', semester: 2 },
  };
  const setProfile = (extra) => env.DB._db.prepare('UPDATE profiles SET json = ?').run(JSON.stringify({ ...p, ...extra }));
  setProfile({});
  const start = Date.parse('2026-08-04T10:30:00+08:00');
  const quiet = console.error;
  console.error = () => {};
  const real = globalThis.fetch;
  const failing = async (url, init) =>
    String(url).startsWith('https://fcm.googleapis.com/') ? new Response('unavailable', { status: 503 }) : real(url, init);
  try {
    clock(start);
    globalThis.fetch = failing;
    assert.equal(await remindTerm(env, Date.now()), 0);
    globalThis.fetch = real;
    setProfile({ lang: 'zh' });
    const before = fcm.sent.length;
    clock(start + 15 * 60_000);
    assert.equal(await remindTerm(env, Date.now()), 1);
    assert.equal(fcm.sent[before].data.title, fcm.sent[before].data.zhTitle);
    assert.match(fcm.sent[before].data.title, /学期/);

    await env.KV.delete('term:reminded');
    setProfile({});
    clock(start + 30 * 60_000);
    globalThis.fetch = failing;
    assert.equal(await remindTerm(env, Date.now()), 0);
    globalThis.fetch = real;
    assert.equal(JSON.parse(await env.KV.get('term:retry')).users.length, 1);
    setProfile({ term: { acadYear: '2026/2027', semester: 1 } });
    const now = fcm.sent.length;
    clock(start + 45 * 60_000);
    assert.equal(await remindTerm(env, Date.now()), 0, 'already imported');
    assert.equal(fcm.sent.length, now);
  } finally {
    globalThis.fetch = real;
    console.error = quiet;
  }
});

test('which apps fetch the reminder words themselves: Android from 2.5.0', async () => {
  const { fetchesNotice } = await import('../src/push/push.ts');
  for (const c of ['android/2.5.0', 'android/2.5.0-beta.1', 'android/2.10.0', 'android/3.0.0']) assert.equal(fetchesNotice(c), true, c);
  for (const c of ['android/2.4.2', 'android/2.4.10', 'android/1.9.9', 'mac/3.0.0', 'web', null, ''])
    assert.equal(fetchesNotice(c), false, String(c));
});

test('an access token that went stale is replaced, and the push still goes', async () => {
  const { call, phone, next, fcm, wakeUntil } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  fcm.expire = 1;
  await next(phone);
  await wakeUntil(() => fcm.sent.length > 0);
  assert.equal(fcm.sent[0].data.phase, 'due');
  assert.equal(fcm.oauth, 2, 'a new access token for the retry');
});

test('the access token is kept in the isolate: one KV read, not one per push batch', async () => {
  const { call, phone, env, fcm } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const userId = env.DB._db.prepare('SELECT id FROM users').get().id;
  const get = env.KV.get.bind(env.KV);
  let reads = 0;
  env.KV.get = (k, ...rest) => {
    if (k === 'fcm:access') reads++;
    return get(k, ...rest);
  };
  const notice = { title: 't', body: 'b', zhTitle: 't', zhBody: 'b' };
  const t0 = Date.now();
  assert.equal((await remindUser(env, userId, notice, t0)).sent, 1);
  assert.equal(reads, 1, 'nothing kept yet: KV, then a new token');
  assert.equal(fcm.oauth, 1);
  assert.equal((await remindUser(env, userId, notice, t0 + 60_000)).sent, 1);
  assert.equal((await remindUser(env, userId, notice, t0 + 49 * 60_000)).sent, 1);
  assert.equal(reads, 1, 'the same token, without asking KV');
  assert.equal(fcm.oauth, 1);
  await remindUser(env, userId, notice, t0 + 51 * 60_000);
  assert.equal(reads, 2, 'past when its KV entry would have gone, asked again');
});

test('a token Firebase no longer knows is dropped', async () => {
  const { phone, call, next, fcm, pushTokens, wakeUntil } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-gone' } });
  fcm.dead.add('fcm-gone');
  await next(phone);
  await wakeUntil(() => pushTokens().length === 0);
  assert.deepEqual(pushTokens(), []);
});

test('without push set up, or with no device registered, the object only wakes at midnight', async () => {
  for (const push of [false, true]) {
    const { phone, next, alarm } = await setup({ push });
    await next(phone);
    if (!push) assert.equal(alarm(), undefined, 'not even created for nothing');
  }
  const { phone, next, TRIPS, clock, alarm, fcm } = await setup();
  await next(phone);
  clock(alarm());
  await TRIPS.fireAlarms();
  assert.equal(fcm.sent.length, 0);
  assert.equal(new Date(alarm() + 8 * 3_600_000).toISOString().slice(11, 16), '00:00', 'only midnight is left');
});

test("another device fetching the card doesn't stop the phone being told", async () => {
  const { call, phone, mac, next, fcm, TRIPS, clock, alarm } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await next(phone);
  for (let i = 0; i < 5 && !fcm.sent.length; i++) {
    clock(alarm());
    await next(mac);
    await TRIPS.fireAlarms();
  }
  assert.equal(fcm.sent[0]?.data.phase, 'due', 'the phone still hears it');
});

const FCM_SEND = 'https://fcm.googleapis.com/v1/projects/';
const fcmRefusal = (field) =>
  Response.json(
    {
      error: {
        code: 400,
        status: 'INVALID_ARGUMENT',
        message: field ? 'Request contains an invalid argument.' : 'The registration token is not a valid FCM registration token',
        details: [
          { '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'INVALID_ARGUMENT' },
          ...(field
            ? [{ '@type': 'type.googleapis.com/google.rpc.BadRequest', fieldViolations: [{ field, description: 'Invalid value' }] }]
            : []),
        ],
      },
    },
    { status: 400 },
  );
const stored = (TRIPS) => [...TRIPS.instances.values()][0].storage._map;
async function errorsOf(fn) {
  const logged = [];
  const error = console.error;
  console.error = (...args) => logged.push(args.map(String).join(' '));
  try {
    await fn();
  } finally {
    console.error = error;
  }
  return logged;
}

test('a message FCM refuses keeps the token; a token FCM says is bad is dropped', async () => {
  let refuse = null;
  let refused = 0;
  const wrap = (f) => async (url, init) => (refuse && String(url).startsWith(FCM_SEND) ? (refused++, fcmRefusal(refuse)) : f(url, init));
  const { call, phone, next, pushTokens, TRIPS, clock, alarm } = await setup({ wrap });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await next(phone);
  refuse = 'message.data';
  const logged = await errorsOf(async () => {
    for (let i = 0; i < 5 && !refused; i++) {
      clock(alarm());
      await TRIPS.fireAlarms();
      if (pushTokens().length === 0) break;
    }
  });
  assert.deepEqual(pushTokens(), [{ name: 'Pixel', push_token: 'fcm-phone' }]);
  assert.ok(
    logged.some((l) => l.includes('fcm send 400 INVALID_ARGUMENT')),
    'logged with its status and code',
  );
  assert.ok(
    logged.every((l) => !l.includes('fcm-phone')),
    'never the token',
  );
  refuse = 'message.token';
  clock(alarm());
  await TRIPS.fireAlarms();
  assert.deepEqual(pushTokens(), []);
});

test('a token FCM says is not valid, without naming the field, is dropped', async () => {
  let refuse = false;
  const wrap = (f) => async (url, init) => (refuse && String(url).startsWith(FCM_SEND) ? fcmRefusal(null) : f(url, init));
  const { call, phone, next, pushTokens, TRIPS, clock, alarm } = await setup({ wrap });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await next(phone);
  refuse = true;
  for (let i = 0; i < 5 && pushTokens().length; i++) {
    clock(alarm());
    await TRIPS.fireAlarms();
  }
  assert.deepEqual(pushTokens(), []);
});

test("one device's failure doesn't keep the push from the user's other devices", async () => {
  const wrap = (f) => async (url, init) => {
    if (String(url).startsWith(FCM_SEND) && JSON.parse(init.body).message.token === 'fcm-phone') throw new Error('connection reset');
    return f(url, init);
  };
  const { call, phone, tablet, next, fcm, wakeUntil } = await setup({ wrap });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await call('/api/me/push', { method: 'POST', token: tablet, body: { token: 'fcm-tablet' } });
  await next(phone);
  await errorsOf(() => wakeUntil(() => fcm.sent.length > 0));
  assert.deepEqual(
    fcm.sent.map((m) => [m.token, m.data.phase]),
    [['fcm-tablet', 'due']],
  );
});

test('every call to Firebase has a time limit', async () => {
  const signals = [];
  const wrap = (f) => async (url, init) => {
    if (String(url).startsWith(FCM_SEND) || url === 'https://oauth2.googleapis.com/token') signals.push(init?.signal);
    return f(url, init);
  };
  const { call, phone, next, fcm, wakeUntil } = await setup({ wrap });
  fcm.expire = 1;
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await next(phone);
  await wakeUntil(() => fcm.sent.length > 0);
  assert.equal(signals.length, 4, 'the token, the send, the new token after a 401, and the send again');
  assert.ok(signals.every((s) => s instanceof AbortSignal));
});

test('a push no device got is tried again at the next wake', async () => {
  let down = true;
  const wrap = (f) => async (url, init) =>
    down && String(url).startsWith(FCM_SEND) ? new Response('unavailable', { status: 503 }) : f(url, init);
  const { call, phone, next, fcm, TRIPS, clock, alarm } = await setup({ wrap });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await next(phone);
  await errorsOf(async () => {
    for (let i = 0; i < 5 && stored(TRIPS).get('day')?.plans === undefined; i++) {
      clock(alarm());
      await TRIPS.fireAlarms();
    }
  });
  assert.equal(stored(TRIPS).get('pushed'), undefined, 'not marked as pushed');
  down = false;
  clock(alarm());
  await TRIPS.fireAlarms();
  assert.ok(fcm.sent.length > 0, 'sent once Firebase is back');
});

test('a wake reads all it needs of the account in one trip to D1, and of that account alone', async () => {
  const { env, call, phone, next, fcm, TRIPS, clock, alarm, wakeUntil } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await next(phone);
  const other = (await (await call('/api/auth/anon', { method: 'POST', body: { name: 'Phone' } })).json()).token;
  await call('/api/me/profile', { method: 'PUT', token: other, body: { ...PROFILE, home: { stops: ['UTOWN'] } } });
  await call('/api/me/push', { method: 'POST', token: other, body: { token: 'fcm-other' } });
  const { prepare, batch } = env.DB;
  const trips = [];
  const alone = (sql, st) => ({
    ...st,
    sql,
    bind: (...p) => alone(sql, st.bind(...p)),
    ...Object.fromEntries(['first', 'all', 'run'].map((m) => [m, (...a) => (trips.push([sql]), st[m](...a))])),
    inBatch: st,
  });
  env.DB.prepare = (sql) => alone(sql, prepare(sql));
  env.DB.batch = (list) => (trips.push(list.map((s) => s.sql)), batch(list.map((s) => s.inBatch)));
  const reads = () =>
    trips
      .filter((sqls) => sqls.every((q) => q.startsWith('SELECT')))
      .map((sqls) => sqls.map((q) => q.match(/\sFROM (\w+) WHERE (?!.*\sFROM )/)[1]));
  clock(alarm());
  await TRIPS.fireAlarms();
  assert.deepEqual(reads().slice(0, 1), [['sessions', 'profiles', 'trip_outcomes', 'trip_prefs']]);
  assert.deepEqual(
    reads()
      .slice(1)
      .filter(([table]) => table !== 'sessions'),
    [['crowd_stats']],
    'beside the arrivals, once in five minutes; the sessions again to send',
  );
  await wakeUntil(() => fcm.sent.length > 0);
  assert.deepEqual(
    fcm.sent.map((m) => m.token),
    ['fcm-phone'],
  );
});

test('a wake that fails is tried again soon, and pushes then', async () => {
  const { env, call, phone, next, fcm, TRIPS, clock, alarm } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await next(phone);
  const prepare = env.DB.prepare.bind(env.DB);
  let broken = true;
  env.DB.prepare = (sql) => {
    if (broken && sql.includes('COUNT(*)')) throw new Error('D1 unavailable');
    return prepare(sql);
  };
  const first = alarm();
  clock(first);
  const logged = await errorsOf(() => TRIPS.fireAlarms());
  assert.ok(logged.some((l) => l.includes('trip wake failed')));
  assert.equal(alarm(), first + 30_000, 'again in 30 s, not at midnight');
  clock(alarm());
  await errorsOf(() => TRIPS.fireAlarms());
  assert.equal(alarm(), first + 30_000 + 60_000, 'failing again waits twice as long');
  broken = false;
  for (let i = 0; i < 5 && !fcm.sent.length; i++) {
    clock(alarm());
    await TRIPS.fireAlarms();
  }
  assert.equal(fcm.sent[0]?.data.phase, 'due');
  assert.equal(stored(TRIPS).get('wakeFails'), undefined, 'the count starts again');
});

test('an alarm run again after the object restarted mid-wake still wakes', async () => {
  const { call, phone, next, fcm, TRIPS, clock, alarm } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await next(phone);
  for (let i = 0; i < 5 && !fcm.sent.length; i++) {
    const at = alarm();
    clock(at);
    const m = stored(TRIPS);
    m.set('waking', m.get('wakeAt'));
    m.delete('wakeAt');
    await TRIPS.fireAlarms();
  }
  assert.equal(fcm.sent[0]?.data.phase, 'due');
  assert.equal(stored(TRIPS).get('waking'), undefined);
});

test('an alarm run again after it failed past the push does not push the same thing twice', async () => {
  const { call, phone, next, fcm, TRIPS, clock, alarm } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await next(phone);
  const { storage } = [...TRIPS.instances.values()][0];
  const del = storage.delete.bind(storage);
  storage.delete = async (k) => {
    if (k === 'waking' && fcm.sent.length && !storage.failed) {
      storage.failed = true;
      throw new Error('storage reset');
    }
    return del(k);
  };
  for (let i = 0; i < 5 && !storage.failed; i++) {
    const at = alarm();
    clock(at);
    await TRIPS.fireAlarms().catch(() => {});
  }
  assert.equal(fcm.sent.length, 1);
  await [...TRIPS.instances.values()][0].alarm();
  assert.equal(fcm.sent.length, 1, 'the platform runs the alarm again within seconds: not pushed again');
  assert.equal(stored(TRIPS).get('waking'), undefined);
});

test('a /clear or a sooner /watch while the object wakes is not undone by it', async () => {
  let gate = null;
  const wrap = (f) => async (url, init) => {
    if (gate && String(url).startsWith(FCM_SEND)) {
      gate.hit();
      await gate.wait;
    }
    return f(url, init);
  };
  const shut = () => {
    let open;
    let hit;
    gate = { wait: new Promise((r) => (open = r)), sending: new Promise((r) => (hit = () => r(true))) };
    gate.hit = hit;
    gate.open = () => {
      gate = null;
      open();
    };
    return gate;
  };
  const { call, phone, next, fcm, TRIPS, clock, alarm } = await setup({ wrap });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await next(phone);
  const [userId] = TRIPS.instances.keys();
  const trip = TRIPS.get(userId);
  const date = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
  const deleteAt = stored(TRIPS).get('deleteAt');
  const untilSending = async () => {
    const g = shut();
    for (let i = 0; i < 5; i++) {
      clock(alarm());
      const run = TRIPS.fireAlarms();
      if (await Promise.race([g.sending, run])) return { g, run };
    }
    assert.fail('never pushed');
  };

  let { g, run } = await untilSending();
  const soon = Date.now() + 5_000;
  await trip.fetch('https://trip/update', { method: 'POST', body: JSON.stringify({ date, watch: { userId, at: soon }, deleteAt }) });
  g.open();
  await run;
  assert.equal(fcm.sent.length, 1);
  assert.equal(stored(TRIPS).get('wakeAt'), soon, 'the sooner wake stays');
  assert.equal(alarm(), soon);

  stored(TRIPS).set('pushed', { key: 'other', phase: 'idle' });
  ({ g, run } = await untilSending());
  await trip.fetch('https://trip/clear', { method: 'POST' });
  g.open();
  await run;
  assert.deepEqual([...stored(TRIPS).keys()].sort(), ['deleteAt', 'gone'], 'nothing but the mark');
  assert.equal(alarm(), stored(TRIPS).get('deleteAt'), "and only the mark's alarm, at midnight");
});

test('deleting the account clears its Trip object, its wake alarm too', async () => {
  const { call, cookie, phone, next, TRIPS, alarm } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await next(phone);
  assert.ok(alarm() !== undefined);
  assert.equal((await call('/api/me', { method: 'DELETE', cookie })).status, 200);
  assert.deepEqual([...stored(TRIPS).keys()].sort(), ['deleteAt', 'gone']);
  assert.equal(alarm(), stored(TRIPS).get('deleteAt'), 'no wake left, which deleteAll alone would leave');
});

test('/api/health says which push is set up; a key that will not parse is push off, said once', async () => {
  const { env, call } = await setup();
  const config = async () => (await (await call('/api/health')).json()).config;
  assert.deepEqual([(await config()).pushAndroid, (await config()).pushWeb], [true, false]);
  env.FCM_SERVICE_ACCOUNT = '{"project_id": "terminus-test", "private_key": "not a secret"';
  const logged = await errorsOf(async () => {
    assert.equal((await config()).pushAndroid, false);
    assert.equal((await config()).pushAndroid, false);
  });
  const said = logged.filter((l) => l.includes('FCM_SERVICE_ACCOUNT'));
  assert.equal(said.length, 1, 'once per isolate');
  assert.ok(!said[0].includes('not a secret'), 'never the value');
});

function sentToTrips(TRIPS) {
  const sent = [];
  const get = TRIPS.get.bind(TRIPS);
  TRIPS.get = (id, opts) => {
    const stub = get(id, opts);
    return { ...stub, fetch: (url, init) => (init?.method === 'POST' && sent.push(JSON.parse(init.body)), stub.fetch(url, init)) };
  };
  return sent;
}

test('refreshing while the leave-by moves by seconds asks the Trip object to watch only when sooner, and the push is never late', async () => {
  const { call, phone, next, fcm, TRIPS, clock, wakeUntil } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const sent = sentToTrips(TRIPS);
  const marks = new Set();
  let last;
  for (let i = 0; i < 12; i++) {
    last = await next(phone);
    marks.add(Date.parse(last.leave.at));
    clock(Date.now() + 20_000);
  }
  assert.ok(marks.size > 1, 'the leave-by moved between refreshes');
  const watches = sent.filter((u) => u.watch).map((u) => u.watch.at);
  assert.ok(
    watches.length >= 1 && watches.length < 12,
    `a watch only when it brings the wake sooner, not one per refresh (${watches.length})`,
  );
  for (let i = 1; i < watches.length; i++) assert.ok(watches[i] < watches[i - 1], 'each watch is sooner than the one pending');
  assert.ok(Math.min(...watches) <= Date.parse(last.leave.at) - DUE_MS, 'the push is not late');
  await wakeUntil(() => fcm.sent.length > 0);
  assert.equal(fcm.sent[0].data.phase, 'due');
});

test('a Trip object that stopped waking is asked again by the next request', async () => {
  const { call, phone, next, TRIPS, clock, alarm } = await setup();
  await next(phone);
  clock(alarm());
  await TRIPS.fireAlarms();
  const user = [...TRIPS.instances.keys()][0];
  const day = await (await TRIPS.get(user).fetch(`https://trip/day?date=${sgtDate(Date.now())}`)).json();
  assert.equal(day?.watch, undefined, 'no wake pending, and the day says so');
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const sent = sentToTrips(TRIPS);
  await next(phone);
  assert.equal(sent.filter((u) => u.watch).length, 1);
  assert.ok(alarm() < endOfDayMs(Date.now()), 'waking before midnight');
});
