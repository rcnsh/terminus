import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeAnalytics, makeCtx, makeDurableObjects, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import { unlessStuck } from './_waits.mjs';
import { serviceAccount } from './_keys.mjs';
import { cookieFor, phoneOn, send } from './_caller.mjs';
import { Trip } from '../src/push/tripdo.ts';
import { armTrips, deleteIdleAccounts, remindTerm } from '../src/ops/monitor.ts';
import { TRIP_TIMEOUT_MS, endOfDayMs, noteEnded, sgtDate } from '../src/answer/trip.ts';
import { DUE_MS } from '../src/answer/phase.ts';
import { remindUser } from '../src/push/push.ts';
import { GRAPH } from '../src/answer/graph.ts';
import { indexGraph } from '../src/answer/resolve.ts';
import { answerRequest, loadRider } from '../src/answer/rider.ts';
import { DAY_ASK } from '../src/answer/next.ts';
import { answerFor, collectArrivals } from '../src/answer/answer.ts';
import { withoutMeasuredHeadways } from './_headways.mjs';

withoutMeasuredHeadways();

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
  const call = (path, { lang, ...options } = {}) => send(env, path, { ...options, headers: lang ? { 'accept-language': lang } : {} });
  const cookie = await cookieFor(env);
  await call('/api/me/profile', { method: 'PUT', cookie, body: PROFILE });
  const pair = (name) => phoneOn(env, cookie, name);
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
  const { env, call, phone, mac, next, fcm, clock } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await call('/api/me/push', { method: 'POST', token: mac, body: { token: 'fcm-mac' } });
  clock(Date.parse((await next(phone)).leave.at) - 60_000);
  const session = (name) => env.DB._db.prepare('SELECT user_id, token_hash FROM sessions WHERE name = ?').get(name);
  const { user_id: userId, token_hash: phoneHash } = session('Pixel');
  const answer = async (nudgeFrom) => {
    fcm.sent.length = 0;
    const ctx = makeCtx();
    const rider = await loadRider(env, ctx, userId, Date.now());
    const body = await answerRequest(env, ctx, { answerFor, collectArrivals }, rider, DAY_ASK, Date.now(), nudgeFrom);
    await ctx.settle();
    assert.equal(body.card.phase, 'due');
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
  const { call, phone, next, fcm, TRIPS, alarm, clock, wakeUntil } = await setup();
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
  const stillDue = Date.parse(first.leave.at) - 60_000;
  clock(stillDue);
  stored(TRIPS).set('wakeAt', stillDue);
  await TRIPS.fireAlarms();
  assert.equal(stored(TRIPS).get('lastWake').at, stillDue, 'it woke again');
  assert.equal(stored(TRIPS).get('pushed').phase, 'due');
  assert.equal(fcm.sent.length, before, 'still due: nothing new to say');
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
  const after = fcm.sent.map((m) => m.data.phase);
  assert.equal(after[0], 'due');
  assert.equal(after.filter((p) => p === 'due').length, 1);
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

const tripUpdate = (TRIPS, body) =>
  TRIPS.get([...TRIPS.instances.keys()][0]).fetch('https://trip/update', {
    method: 'POST',
    body: JSON.stringify({ date: sgtDate(Date.now()), deleteAt: endOfDayMs(Date.now()), ...body }),
  });

test('a step made while the Trip object wakes is kept: the wake does not save the plan it worked out before it', async () => {
  const feed = heldFeed();
  const { call, phone, next, fcm, TRIPS, clock, alarm } = await setup({ wrap: feed.wrap });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const first = await next(phone);
  assert.equal(first.card.phase, 'idle', 'no plan yet: the wake at time to go saves one');
  const key = first.card.step?.trip;
  const to = first.card.step?.later;
  assert.ok(key && to, 'the card offers a later bus');

  clock(Date.parse(first.leave.at) - 2 * 60_000);
  stored(TRIPS).set('wakeAt', Date.now());
  feed.hold();
  const woke = TRIPS.fireAlarms();
  await feed.asked('the wake');
  const res = await tripUpdate(TRIPS, { steps: { [key]: to } });
  assert.equal(res.status, 200);
  assert.equal(stored(TRIPS).get('day').plans?.[key], undefined, 'the step drops the old plan');
  feed.release();
  await woke;

  const day = stored(TRIPS).get('day');
  assert.deepEqual(day.steps?.[key], to, 'the step is kept');
  assert.equal(day.plans?.[key], undefined, 'and the plan from before it is not put back');
  assert.equal(fcm.sent.length, 0, 'the card for the old bus is not pushed');
  assert.equal(stored(TRIPS).get('pushed'), undefined, 'nor noted as pushed');
  assert.equal(alarm(), Date.now() + 30_000, 'it wakes again after the shortest gap');
});

test('a signal made while the Trip object wakes is kept: the wake does not save the plan it worked out before it', async () => {
  const feed = heldFeed();
  const { call, phone, next, TRIPS, clock } = await setup({ wrap: feed.wrap });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const first = await next(phone);
  const key = first.card.step?.trip;
  assert.ok(key);

  clock(Date.parse(first.leave.at) - 2 * 60_000);
  stored(TRIPS).set('wakeAt', Date.now());
  feed.hold();
  const woke = TRIPS.fireAlarms();
  await feed.asked('the wake');
  const rec = { kind: 'skipped', at: Date.now() };
  await tripUpdate(TRIPS, { items: [{ key, rec }] });
  feed.release();
  await woke;

  const day = stored(TRIPS).get('day');
  assert.deepEqual(day.trips[key], rec, 'the signal is kept');
  assert.equal(day.plans?.[key], undefined, 'and the plan worked out before it is not saved');
});

test('a wake made stale pushes nothing, and still holds the next one off for 30 s', async () => {
  const feed = heldFeed();
  const { call, phone, next, fcm, TRIPS, clock, alarm } = await setup({ wrap: feed.wrap });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const first = await next(phone);
  const key = first.card.step?.trip;
  const to = first.card.step?.later;
  assert.ok(key && to, 'the card offers a later bus');

  clock(Date.parse(first.leave.at) - 4 * 60_000);
  stored(TRIPS).set('wakeAt', Date.now());
  await TRIPS.fireAlarms();
  assert.deepEqual(stored(TRIPS).get('lastWake'), { at: Date.now() }, 'only when it woke is kept');
  const pushed = fcm.sent.length;

  clock(Date.now() + 40_000);
  stored(TRIPS).set('wakeAt', Date.now());
  feed.hold();
  const woke = TRIPS.fireAlarms();
  await feed.asked('the wake');
  await tripUpdate(TRIPS, { steps: { [key]: to } });
  feed.release();
  await woke;

  assert.deepEqual(stored(TRIPS).get('lastWake'), { at: Date.now() });
  assert.equal(fcm.sent.length, pushed);
  assert.equal(alarm(), Date.now() + 30_000);
});

test('a wake that pushes leaves no analytics row', async () => {
  const ae = makeAnalytics();
  const { call, phone, next, fcm, wakeUntil } = await setup({ ae });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await next(phone);
  ae.events.length = 0;
  await wakeUntil(() => fcm.sent.length > 0);
  assert.deepEqual(ae.events, []);
});

test('a step made while the Trip object wakes, with its plan already saved, stops the wake pushing the old bus', async () => {
  const feed = heldFeed();
  const { call, phone, next, fcm, TRIPS, clock, alarm } = await setup({ wrap: feed.wrap });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const first = await next(phone);
  const key = first.card.step?.trip;
  const to = first.card.step?.later;
  assert.ok(key && to, 'the card offers a later bus');

  clock(Date.parse(first.leave.at) - 2 * 60_000);
  await next(phone);
  assert.ok(stored(TRIPS).get('day').plans?.[key], 'the request saved the plan');
  clock(Date.now() + 20_000);
  stored(TRIPS).set('wakeAt', Date.now());
  feed.hold();
  const woke = TRIPS.fireAlarms();
  await feed.asked('the wake');
  await tripUpdate(TRIPS, { steps: { [key]: to } });
  feed.release();
  await woke;

  assert.equal(fcm.sent.length, 0, 'the card for the old bus is not pushed');
  assert.equal(stored(TRIPS).get('pushed'), undefined, 'nor noted as pushed');
  assert.equal(alarm(), Date.now() + 30_000, 'it wakes again after the shortest gap');
});

test('a step made while a request waits for the feed is kept: the request does not save the plan it worked out before it', async () => {
  const feed = heldFeed();
  const { call, phone, next, TRIPS, clock } = await setup({ wrap: feed.wrap });
  const first = await next(phone);
  const key = first.card.step?.trip;
  const to = first.card.step?.later;
  assert.ok(key && to, 'the card offers a later bus');

  clock(Date.parse(first.leave.at) - 2 * 60_000);
  feed.hold();
  const asked = call('/api/me/next', { token: phone });
  await feed.asked('the request');
  const res = await tripUpdate(TRIPS, { steps: { [key]: to } });
  assert.equal(res.status, 200);
  feed.release();
  assert.equal((await asked).status, 200);

  const day = stored(TRIPS).get('day');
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

  clock(Date.now() + 30_000);
  stored(TRIPS).set('wakeAt', Date.now());
  feed.hold();
  const woke = TRIPS.fireAlarms();
  await feed.asked('the wake');
  const stepped = call('/api/me/step', { method: 'POST', token: mac, body: { trip: key, to } });
  while (!stored(TRIPS).get('day').steps?.[key]) await new Promise((r) => setImmediate(r));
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

  clock(Date.parse(first.leave.at) - DUE_MS - 20_000);
  let release = () => {};
  held = new Promise((r) => (release = r));
  const tapped = call('/api/me/step', { method: 'POST', token: mac, body: { trip: key, to: null } });
  await reachedP;
  clock(Date.parse((await next(mac)).leave.at) - DUE_MS + 5_000);
  stored(TRIPS).set('wakeAt', Date.now());
  await TRIPS.fireAlarms();
  assert.equal(stored(TRIPS).get('pushed').phase, 'due');
  release();
  assert.equal((await tapped).status, 200);
  assert.equal(stored(TRIPS).get('pushed').phase, 'due', "the tap's older card is not noted over it");

  clock(Date.now() + 30_000);
  stored(TRIPS).set('wakeAt', Date.now());
  await TRIPS.fireAlarms();
  assert.equal(fcm.sent.filter((m) => m.data.phase === 'due').length, 1, 'time to go is pushed once');
});

function heldPushes() {
  const hold = () => ({
    reached: Promise.withResolvers(),
    send: Promise.withResolvers(),
    sent: Promise.withResolvers(),
    answer: Promise.withResolvers(),
  });
  const wake = hold();
  const step = hold();
  const waiting = [wake, step];
  let on = false;
  const wrap = (f) => async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    const isPush = url.startsWith(FCM_SEND) || url.startsWith('https://api.push.apple.com/');
    const h = on && isPush ? waiting.shift() : undefined;
    if (!h) return f(input, init);
    h.reached.resolve(true);
    await h.send.promise;
    const res = await f(input, init);
    h.sent.resolve();
    await h.answer.promise;
    return res;
  };
  const release = () => {
    for (const h of [wake, step]) {
      h.send.resolve();
      h.answer.resolve();
    }
  };
  return { wrap, wake, step, release, start: () => (on = true) };
}

async function crossed({ call, phone, mac, next, TRIPS, clock, alarm }, pushes, order) {
  await next(phone);
  pushes.start();
  let woke;
  let isPushing = false;
  for (let n = 0; n < 5 && !isPushing; n++) {
    clock(alarm());
    woke = TRIPS.fireAlarms();
    isPushing = await unlessStuck(Promise.race([pushes.wake.reached.promise, woke.then(() => false)]));
  }
  assert.ok(isPushing, 'the wake never pushed');
  clock(Date.now() + 2_000);
  const stepAt = Date.now();
  const { trip, later } = (await next(mac)).card.step;
  assert.ok(trip && later, 'the card offers a later bus');
  const stepped = call('/api/me/step', { method: 'POST', token: mac, body: { trip, to: later } });
  assert.ok(await unlessStuck(pushes.step.reached.promise), 'the step never pushed');
  for (const event of order) {
    const [who, what] = event.split(' ');
    const h = pushes[who];
    if (what === 'lands') {
      h.send.resolve();
      await h.sent.promise;
    } else {
      h.answer.resolve();
      await (who === 'wake' ? woke : stepped);
    }
  }
  return { stepAt, stepped: await (await stepped).json() };
}

for (const order of [
  ['wake lands', 'step lands', 'wake answers', 'step answers'],
  ['wake lands', 'step lands', 'step answers', 'wake answers'],
  ['wake lands', 'wake answers', 'step lands', 'step answers'],
  ['step lands', 'wake lands', 'wake answers', 'step answers'],
  ['step lands', 'wake lands', 'step answers', 'wake answers'],
  ['step lands', 'step answers', 'wake lands', 'wake answers'],
])
  test(`a step made while time to go is on its way has the last word: ${order.join(', ')}`, async () => {
    const pushes = heldPushes();
    const rider = await setup({ wrap: pushes.wrap });
    const { call, phone, fcm, TRIPS, clock, alarm } = rider;
    await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
    const { stepAt, stepped } = await crossed(rider, pushes, order);
    assert.equal(stepped.card.phase, 'idle');
    assert.deepEqual(
      fcm.sent.map((m) => m.data.phase),
      order.filter((e) => e.endsWith('lands')).map((e) => (e.startsWith('wake') ? 'due' : 'idle')),
    );
    const note = stored(TRIPS).get('pushed');
    assert.deepEqual([note.phase, note.at], ['idle', stepAt], 'the newer card is the one noted');

    const again = alarm();
    assert.ok(again >= stepAt + 28_000 && again <= stepAt + 30_000, 'it wakes after the shortest gap');
    clock(again);
    await TRIPS.fireAlarms();
    assert.equal(fcm.sent.at(-1).data.phase, 'idle', 'and says the later bus again');
    assert.equal(fcm.sent.length, 3);
    assert.equal(stored(TRIPS).get('unsure'), undefined);

    clock(Date.now() + 30_000);
    stored(TRIPS).set('wakeAt', Date.now());
    await TRIPS.fireAlarms();
    assert.equal(fcm.sent.length, 3, 'once');
  });

test('a card pushed again after a step crossed it stays unsure until a push gets through', async () => {
  const pushes = heldPushes();
  let isDown = false;
  const wrap = (f) => {
    const inner = pushes.wrap(f);
    return async (input, init) =>
      isDown && String(typeof input === 'string' ? input : input.url).startsWith(FCM_SEND)
        ? Response.json({ error: { status: 'UNAVAILABLE' } }, { status: 503 })
        : inner(input, init);
  };
  const rider = await setup({ wrap });
  const { call, phone, fcm, TRIPS, clock, alarm } = rider;
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await crossed(rider, pushes, ['step lands', 'step answers', 'wake lands', 'wake answers']);
  isDown = true;
  const gaps = [];
  for (let n = 0; n < 3; n++) {
    clock(alarm());
    await errorsOf(() => TRIPS.fireAlarms());
    gaps.push(alarm() - Date.now());
  }
  assert.deepEqual(gaps, [30_000, 60_000, 120_000]);
  assert.equal(fcm.sent.length, 2);
  assert.equal(stored(TRIPS).get('unsure').fails, 3);
  isDown = false;
  clock(alarm());
  await TRIPS.fireAlarms();
  assert.equal(fcm.sent.at(-1).data.phase, 'idle');
  assert.equal(stored(TRIPS).get('unsure'), undefined);
});

test('a bus chosen for a search while time to go is on its way does not make the wake push it again', async () => {
  const pushes = heldPushes();
  const { call, phone, next, fcm, TRIPS, clock, alarm } = await setup({ wrap: pushes.wrap });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const { later } = (await next(phone)).card.step;
  pushes.start();
  let woke;
  let isPushing = false;
  for (let n = 0; n < 5 && !isPushing; n++) {
    clock(alarm());
    woke = TRIPS.fireAlarms();
    isPushing = await unlessStuck(Promise.race([pushes.wake.reached.promise, woke.then(() => false)]));
  }
  assert.ok(isPushing);
  await tripUpdate(TRIPS, { steps: { 'to:COM3': later } });
  pushes.release();
  await woke;
  assert.equal(stored(TRIPS).get('unsure'), undefined);
  clock(Date.now() + 30_000);
  stored(TRIPS).set('wakeAt', Date.now());
  await TRIPS.fireAlarms();
  assert.deepEqual(
    fcm.sent.map((m) => m.data.phase),
    ['due'],
  );
});

test('a later class skipped while time to go is on its way does not make the wake push it again', async () => {
  const pushes = heldPushes();
  const { call, cookie, phone, next, fcm, TRIPS, clock, alarm } = await setup({ wrap: pushes.wrap });
  const later = { day: THU, arriveByMin: 900, endMin: 960, to: 'COM3', label: 'CS2030 @ COM1', venue: '' };
  await call('/api/me/profile', { method: 'PUT', cookie, body: { ...PROFILE, manual: [...PROFILE.manual, later] } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  await next(phone);
  pushes.start();
  let woke;
  let isPushing = false;
  for (let n = 0; n < 5 && !isPushing; n++) {
    clock(alarm());
    woke = TRIPS.fireAlarms();
    isPushing = await unlessStuck(Promise.race([pushes.wake.reached.promise, woke.then(() => false)]));
  }
  assert.ok(isPushing);
  await tripUpdate(TRIPS, { items: [{ key: 'another class', rec: { kind: 'skipped', at: Date.now() } }] });
  pushes.release();
  await woke;
  clock(Date.now() + 30_000);
  stored(TRIPS).set('wakeAt', Date.now());
  await TRIPS.fireAlarms();
  assert.deepEqual(
    fcm.sent.map((m) => m.data.phase),
    ['due'],
  );
  assert.equal(stored(TRIPS).get('unsure'), undefined, 'and is settled, so the next tap is not said twice');
});

test('time to go that arrived though its answer never came is put right after a step crossed it', async () => {
  const pushes = heldPushes();
  let isLost = true;
  const wrap = (f) =>
    pushes.wrap(async (input, init) => {
      const res = await f(input, init);
      const isDue = String(typeof input === 'string' ? input : input.url).startsWith(FCM_SEND) && init.body.includes('"due"');
      if (isLost && isDue) throw new DOMException('timed out', 'TimeoutError');
      return res;
    });
  const rider = await setup({ wrap });
  const { call, phone, fcm, TRIPS, clock, alarm } = rider;
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  pushes.wake.send.promise.catch(() => {});
  pushes.wake.sent.resolve();
  await errorsOf(() => crossed(rider, pushes, ['step lands', 'step answers', 'wake lands', 'wake answers']));
  isLost = false;
  assert.deepEqual(
    fcm.sent.map((m) => m.data.phase),
    ['idle', 'due'],
  );
  clock(alarm());
  await TRIPS.fireAlarms();
  assert.equal(fcm.sent.at(-1).data.phase, 'idle');
  assert.equal(fcm.sent.length, 3);
});

test('a step that crosses the retry of a Live Activity start is put right, though another activity is updated after', async () => {
  for (const isLost of [false, true]) {
    const { apple, wrap: toApple, extra } = await fakeApple();
    const pushes = heldPushes();
    const wrap = (f) => {
      const inner = pushes.wrap(toApple(f));
      return async (input, init) => {
        const res = await inner(input, init);
        if (isLost && String(typeof input === 'string' ? input : input.url).endsWith('ef'.repeat(40)))
          throw new DOMException('timed out', 'TimeoutError');
        return res;
      };
    };
    const { call, phone, mac, next, TRIPS, clock, wakeUntil } = await setup({ push: false, wrap, extra });
    await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS, alerts: true } });
    await call('/api/me/push', { method: 'POST', token: phone, body: { token: LIVE } });
    await call('/api/me/push', { method: 'POST', token: mac, body: { token: `apns:${'12'.repeat(32)}`, live: true } });
    await next(phone);
    await wakeUntil(() => apple.some((p) => p.type === 'alert' && p.body.phase === 'due'));
    await call('/api/me/push', { method: 'POST', token: mac, body: { token: START } });
    const { step } = (await next(phone)).card;
    const pushed = stored(TRIPS).get('pushed');
    stored(TRIPS).set('pushed', { ...pushed, live: '{}', started: { ...pushed.started, retry: true } });
    clock(Date.now() + 30_000);
    stored(TRIPS).set('wakeAt', Date.now());
    apple.length = 0;
    pushes.start();
    await errorsOf(async () => {
      const woke = TRIPS.fireAlarms();
      assert.ok(await unlessStuck(pushes.wake.reached.promise));
      await tripUpdate(TRIPS, { steps: { [step.trip]: step.later } });
      pushes.release();
      await woke;
    });
    assert.deepEqual(
      apple.map((p) => p.body.aps.event),
      isLost ? ['start'] : ['start', 'update'],
    );
    assert.deepEqual(stored(TRIPS).get('unsure'), { said: null, fails: 0 });
  }
});

test('a step that crosses only a Live Activity update does not alert the phone again', async () => {
  const { apple, wrap: toApple, extra } = await fakeApple();
  const pushes = heldPushes();
  const { call, phone, next, TRIPS, clock, wakeUntil } = await setup({ push: false, wrap: (f) => pushes.wrap(toApple(f)), extra });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS, alerts: true } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: LIVE } });
  await next(phone);
  await wakeUntil(() => apple.some((p) => p.type === 'alert' && p.body.phase === 'due'));
  const { step } = (await next(phone)).card;
  stored(TRIPS).set('pushed', { ...stored(TRIPS).get('pushed'), live: '{}' });
  clock(Date.now() + 30_000);
  stored(TRIPS).set('wakeAt', Date.now());
  apple.length = 0;
  pushes.start();
  const woke = TRIPS.fireAlarms();
  assert.ok(await unlessStuck(pushes.wake.reached.promise));
  await tripUpdate(TRIPS, { steps: { [step.trip]: step.later } });
  pushes.release();
  await woke;
  assert.deepEqual(
    apple.map((p) => p.type),
    ['liveactivity'],
  );
  assert.equal(stored(TRIPS).get('unsure'), undefined);
});

test('a step that crosses time to go keeps the note of the Live Activity it started, and puts the activity right', async () => {
  const { apple, wrap: toApple, extra } = await fakeApple();
  const pushes = heldPushes();
  const rider = await setup({ push: false, wrap: (f) => pushes.wrap(toApple(f)), extra });
  const { call, phone, TRIPS, clock, alarm } = rider;
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS, alerts: true, live: true } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: START } });
  await crossed(rider, pushes, ['step lands', 'step answers', 'wake lands', 'wake answers']);
  assert.equal(apple.filter((p) => p.body.aps?.event === 'start').length, 1);
  const { started } = stored(TRIPS).get('pushed');
  assert.equal(started.sessions.length, 1, 'the phone it went to');

  await call('/api/me/push', { method: 'POST', token: phone, body: { token: LIVE } });
  apple.length = 0;
  clock(alarm());
  await TRIPS.fireAlarms();
  const updates = apple.filter((p) => p.type === 'liveactivity');
  assert.deepEqual(
    updates.map((p) => [p.body.aps.event, p.body.aps['content-state'].phase, p.priority]),
    [['update', 'idle', '10']],
  );
  assert.ok(!apple.some((p) => p.type === 'alert'), 'the phone is not alerted again');
});

test('a request whose plan a step made stale does not arm its wake either', async () => {
  const feed = heldFeed();
  const { call, phone, next, TRIPS, clock } = await setup({ wrap: feed.wrap });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  const first = await next(phone);
  const key = first.card.step?.trip;
  const to = first.card.step?.later;
  assert.ok(key && to, 'the card offers a later bus');
  stored(TRIPS).delete('wakeAt');
  const { watch: _w, ...rest } = stored(TRIPS).get('day');
  stored(TRIPS).set('day', rest);

  clock(Date.parse(first.leave.at) - 2 * 60_000);
  feed.hold();
  const asked = call('/api/me/next', { token: phone });
  await feed.asked('the request');
  await tripUpdate(TRIPS, { steps: { [key]: to } });
  feed.release();
  assert.equal((await asked).status, 200);

  assert.equal(stored(TRIPS).get('day').plans?.[key], undefined, 'the plan from before the step is dropped');
  assert.equal(stored(TRIPS).get('wakeAt'), undefined, 'and so is the wake worked out with it');
  assert.equal(stored(TRIPS).get('day').watch, undefined);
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
  await tripUpdate(TRIPS, { items: [{ key, rec: { kind: 'waiting', at: Date.now() } }] });
  await tripUpdate(TRIPS, { items: [{ key, rec: null }] });
  stored(TRIPS).delete('wakeAt');
  const { watch: _w, ...rest } = stored(TRIPS).get('day');
  stored(TRIPS).set('day', rest);

  clock(Date.parse(first.leave.at) - 2 * 60_000);
  await next(phone);
  assert.ok(stored(TRIPS).get('day').plans?.[key], 'time to go saves the plan');
});

test("the Trip object tells an iPhone too: the notification in the account's words, and its Live Activity", async () => {
  const { apple, wrap, extra } = await fakeApple();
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
    apple.push({
      url,
      type: init.headers['apns-push-type'],
      priority: init.headers['apns-priority'],
      body: JSON.parse(init.body),
      expires: Number(init.headers['apns-expiration']),
    });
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
  const trip = first.card.actions[0].trip;
  assert.deepEqual(start.body.aps.attributes, { trip }, 'the trip apps already installed name it by');
  assert.equal(start.body.aps['content-state'].trip, first.card.tripId);
  assert.ok(
    apple.some((p) => p.type === 'alert' && p.body.phase === 'due'),
    'the leave alert goes as before',
  );
  assert.equal(stored(TRIPS).get('pushed').started.key, trip);
  assert.equal(stored(TRIPS).get('pushed').started.sessions.length, 1, 'the phone it went to');

  stored(TRIPS).set('pushed', { ...stored(TRIPS).get('pushed'), phase: 'idle' });
  apple.length = 0;
  stored(TRIPS).set('wakeAt', Date.now());
  await TRIPS.fireAlarms();
  assert.ok(
    apple.some((p) => p.type === 'alert' && p.body.phase === 'due'),
    'ended on the phone with no new token: pushed again',
  );
  assert.deepEqual(starts(), [], 'but not started again');

  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS, alerts: true, live: false } });
  stored(TRIPS).set('pushed', { ...stored(TRIPS).get('pushed'), phase: 'idle', started: undefined });
  apple.length = 0;
  stored(TRIPS).set('wakeAt', Date.now());
  await TRIPS.fireAlarms();
  assert.ok(apple.some((p) => p.type === 'alert' && p.body.phase === 'due'));
  assert.deepEqual(starts(), [], 'turned off on the phone: its token goes, and a new trip starts nothing');
});

const starts = (apple) => apple.filter((p) => p.body.aps?.event === 'start').map((p) => p.url.slice(-80));
const START_2 = `apnsstart:${'34'.repeat(40)}`;

async function twoIphones(given = {}) {
  const { apple, wrap, extra } = await fakeApple();
  const rider = await setup({ push: false, wrap: (f) => (given.wrap ?? ((g) => g))(wrap(f)), extra });
  const register = (token, body) => rider.call('/api/me/push', { method: 'POST', token, body });
  await register(rider.phone, { token: APNS, alerts: true, live: true });
  await register(rider.phone, { token: START });
  await register(rider.mac, { token: `apns:${'12'.repeat(32)}`, alerts: true, live: true });
  await register(rider.mac, { token: START_2 });
  const { card } = await rider.next(rider.phone);
  const end = (...trips) =>
    register(rider.phone, { token: APNS, alerts: true, live: true, activity: false, ended: trips.length ? trips : [card.tripId] });
  return { ...rider, apple, register, card, end };
}

test('a trip ended on one iPhone before time to go is not started there by push, though its reminder still comes and the other iPhone starts', async () => {
  const { apple, register, phone, card, end, wakeUntil, TRIPS } = await twoIphones();
  await register(phone, { token: LIVE });
  await end();
  await wakeUntil(() => apple.some((p) => p.type === 'alert' && p.body.phase === 'due'));
  assert.deepEqual(starts(apple), ['34'.repeat(40)], 'only the other iPhone');
  assert.equal(apple.filter((p) => p.type === 'alert' && p.body.phase === 'due').length, 2, 'both are told to leave');
  assert.deepEqual(stored(TRIPS).get('day').trips, {}, 'the trip itself is not skipped');
  assert.match(card.tripId, /^\d{4}-\d\d-\d\d\/4:600:UTOWN$/);

  for (const phase of ['idle', 'heading']) {
    stored(TRIPS).set('pushed', { ...stored(TRIPS).get('pushed'), phase, started: undefined });
    apple.length = 0;
    stored(TRIPS).set('wakeAt', Date.now());
    await TRIPS.fireAlarms();
    assert.ok(!starts(apple).includes('ef'.repeat(40)), `still ended after ${phase}, with no note of who has shown it`);
  }
});

test('a trip ended while its Live Activity start failed is left out of the retry', async () => {
  let isDown = true;
  const wrap = (f) => async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (isDown && (url.endsWith('ef'.repeat(40)) || url.endsWith('34'.repeat(40))))
      return Response.json({ reason: 'BadExpirationDate' }, { status: 400 });
    return f(input, init);
  };
  const { apple, end, wakeUntil, TRIPS } = await twoIphones({ wrap });
  await wakeUntil(() => apple.some((p) => p.type === 'alert' && p.body.phase === 'due'));
  assert.equal(stored(TRIPS).get('pushed').started.retry, true);
  await end();
  isDown = false;
  apple.length = 0;
  stored(TRIPS).set('wakeAt', Date.now());
  await TRIPS.fireAlarms();
  assert.deepEqual(starts(apple), ['34'.repeat(40)]);
});

test('a trip ended while its wake is working out the answer is not started by that wake', async () => {
  const feed = heldFeed();
  const { env, apple, card, next, phone, TRIPS, clock } = await twoIphones({ wrap: feed.wrap });
  const { token_hash: session } = env.DB._db.prepare("SELECT token_hash FROM sessions WHERE name = 'Pixel'").get();
  clock(Date.parse((await next(phone)).leave.at) - 2 * 60_000);
  stored(TRIPS).set('wakeAt', Date.now());
  feed.hold();
  const woke = TRIPS.fireAlarms();
  try {
    await feed.asked('the wake');
    await noteEnded(env, stored(TRIPS).get('userId'), { session, trips: [card.tripId] }, Date.now());
  } finally {
    feed.release();
  }
  await woke;
  assert.ok(apple.some((p) => p.type === 'alert' && p.body.phase === 'due'));
  assert.deepEqual(starts(apple), ['34'.repeat(40)]);
});

test('ending one trip leaves the same class next week, and any other trip, to start as usual', async () => {
  const { apple, card, end, wakeUntil } = await twoIphones();
  const [day, key] = card.tripId.split('/');
  await end(`${sgtDate(Date.parse(day) - 7 * 86_400_000)}/${key}`, `${day}/4:900:COM3`);
  await wakeUntil(() => starts(apple).length > 0);
  assert.deepEqual(starts(apple).sort(), ['34'.repeat(40), 'ef'.repeat(40)]);
});

test('what an iPhone ended is kept by session until midnight, and a malformed list changes nothing', async () => {
  const { register, phone, card, end, TRIPS, clock } = await twoIphones();
  const rows = () => [...(stored(TRIPS) ?? [])].filter(([key]) => key !== 'lastWake').length;
  const before = rows();
  for (const ended of [[], [1, null, 'no-date', `${card.tripId}${'x'.repeat(300)}`]])
    assert.equal((await register(phone, { token: APNS, ended })).status, 200);
  assert.equal(rows(), before, 'nothing ended is nothing to keep');
  await end();
  const kept = stored(TRIPS).get('ended');
  assert.deepEqual(Object.values(kept), [[card.tripId]]);
  for (const ended of ['x', null, { 0: card.tripId }]) await register(phone, { token: APNS, ended });
  await end();
  assert.deepEqual(stored(TRIPS).get('ended'), kept);
  assert.equal(stored(TRIPS).get('day').ended, undefined, 'not part of the day other devices read');
  clock(stored(TRIPS).get('deleteAt'));
  await TRIPS.fireAlarms();
  assert.equal(stored(TRIPS).get('ended'), undefined);
});

test('an iPhone that clears its ended trips gets its Live Activity by push again, and the other iPhone keeps its own list', async () => {
  const { env, apple, register, phone, mac, card, end, wakeUntil, TRIPS } = await twoIphones();
  const other = { token: `apns:${'12'.repeat(32)}`, alerts: true, live: true };
  await end();
  await register(mac, { ...other, ended: [card.tripId] });
  const lists = () => Object.values(stored(TRIPS).get('ended') ?? {});
  assert.deepEqual(lists(), [[card.tripId], [card.tripId]]);

  await register(phone, { token: APNS, alerts: true, live: true, activity: false });
  await register(phone, { token: START });
  assert.equal(lists().length, 2, 'a registration without the list leaves it as it was');

  await register(phone, { token: APNS, alerts: true, live: true, activity: false, ended: [] });
  assert.deepEqual(lists(), [[card.tripId]]);
  const { token_hash: phoneSession } = env.DB._db.prepare("SELECT token_hash FROM sessions WHERE name = 'Pixel'").get();
  assert.ok(!(phoneSession in stored(TRIPS).get('ended')), 'the other iPhone’s is the one left');
  await wakeUntil(() => apple.some((p) => p.type === 'alert' && p.body.phase === 'due'));
  assert.deepEqual(starts(apple), ['ef'.repeat(40)]);
});

for (const [fault, answer] of [
  ['fails', async () => new Response('no', { status: 500 })],
  ['never answers', () => new Promise(() => {})],
]) {
  const withoutLists = async (t, TRIPS, send) => {
    const { get } = TRIPS;
    let asked;
    const isAsked = new Promise((done) => {
      asked = done;
    });
    TRIPS.get = (id) => ({
      fetch: (input, init) => {
        if (!String(input).endsWith('/ended')) return get(id).fetch(input, init);
        asked();
        return answer();
      },
    });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const sent = send();
      await isAsked;
      await new Promise((done) => setImmediate(done));
      t.mock.timers.tick(TRIP_TIMEOUT_MS);
      return (await sent).status;
    } finally {
      t.mock.timers.reset();
      TRIPS.get = get;
    }
  };
  const rowOf = (env) => {
    const sql = "SELECT push_token, push_alerts, live_token, start_token FROM sessions WHERE name = 'Pixel'";
    return { ...env.DB._db.prepare(sql).get() };
  };
  const plain = { token: APNS, alerts: true, live: true, activity: false };

  test(`a new iPhone gets its leave alert though the Trip object ${fault} when asked to keep its ended trips`, async (t) => {
    const { apple, wrap, extra } = await fakeApple();
    const { env, call, phone, next, wakeUntil, TRIPS } = await setup({ push: false, wrap, extra });
    const register = (body) => call('/api/me/push', { method: 'POST', token: phone, body });
    assert.equal(await withoutLists(t, TRIPS, () => register({ ...plain, ended: [] })), 500, 'the app sends it all again');
    assert.deepEqual(rowOf(env), { push_token: APNS, push_alerts: 1, live_token: null, start_token: null });
    await next(phone);
    await wakeUntil(() => apple.some((p) => p.type === 'alert' && p.body.phase === 'due'));
    assert.equal((await register({ ...plain, ended: [] })).status, 200);
    assert.deepEqual(rowOf(env), { push_token: APNS, push_alerts: 1, live_token: null, start_token: null });
  });

  test(`an iPhone keeps its new alert setting, and gets no start for the trip it ended, though the Trip object ${fault}`, async (t) => {
    const { env, apple, register, phone, card, TRIPS, wakeUntil } = await twoIphones();
    await register(phone, { token: LIVE });
    const ending = { ...plain, alerts: false, ended: [card.tripId] };
    assert.equal(await withoutLists(t, TRIPS, () => register(phone, ending)), 500);
    assert.deepEqual(rowOf(env), { push_token: APNS, push_alerts: 0, live_token: LIVE, start_token: START });
    await wakeUntil(() => starts(apple).length > 0);
    assert.deepEqual(starts(apple), ['34'.repeat(40)], 'only the other iPhone');
    for (let i = 0; i < 2; i++) assert.equal((await register(phone, ending)).status, 200);
    assert.deepEqual(rowOf(env), { push_token: APNS, push_alerts: 0, live_token: null, start_token: START });
    assert.deepEqual(Object.values(stored(TRIPS).get('ended')), [[card.tripId]]);
  });
}

test('the ended list an iPhone sends is its whole list, and however long it is the other iPhone keeps its own', async () => {
  const { register, mac, card, end, TRIPS } = await twoIphones();
  const [day] = card.tripId.split('/');
  const many = Array.from({ length: 40 }, (_, i) => `${day}/4:${600 + i}:COM3`);
  await register(mac, { token: `apns:${'12'.repeat(32)}`, ended: [card.tripId] });
  await end(...many);
  assert.deepEqual(Object.values(stored(TRIPS).get('ended')), [[card.tripId], many.slice(-32)]);
  await end(many[0]);
  assert.deepEqual(Object.values(stored(TRIPS).get('ended')), [[card.tripId], [many[0]]]);
});

const TWO_CLASSES = {
  ...PROFILE,
  manual: [...PROFILE.manual, { day: 4, arriveByMin: 720, endMin: 780, to: 'COM3', label: 'CS2030 @ COM3', venue: '' }],
};
const CLOSE_CLASSES = {
  ...PROFILE,
  manual: [...PROFILE.manual, { day: 4, arriveByMin: 640, endMin: 700, to: 'KR-MRT', label: 'CS2030 @ KR MRT', venue: '' }],
};

async function twoClassDay({ onReady = () => {}, onWake = async () => {} } = {}) {
  const rider = await twoIphones();
  const { apple, call, cookie, register, phone, TRIPS, clock, alarm } = rider;
  await call('/api/me/profile', { method: 'PUT', cookie, body: TWO_CLASSES });
  await register(phone, { token: LIVE });
  onReady(rider);
  const [first, second] = ['600:UTOWN', '720:COM3'].map((key) => `${sgtDate(Date.now())}/4:${key}`);
  const live = [];
  while (alarm() < at(12, 0)) {
    clock(alarm());
    const from = apple.length;
    await TRIPS.fireAlarms();
    const { key, phase } = stored(TRIPS).get('pushed') ?? {};
    for (const p of apple.slice(from).filter((p) => p.type === 'liveactivity')) {
      const to = p.url.slice(-2);
      if (to === 'cd' || to === 'ef')
        live.push({ to, event: p.body.aps.event, trip: p.body.aps['content-state'].trip, aps: p.body.aps, expires: p.expires });
    }
    await onWake(rider, { key, phase });
  }
  return { first, second, live };
}

test('with the app closed all day each class gets a Live Activity of its own, and none is moved on to the next class', async () => {
  const { first, second, live } = await twoClassDay();
  assert.deepEqual(
    [...new Set(live.map((p) => `${p.to} ${p.event} ${p.trip}`))],
    [`cd update ${first}`, `cd end ${first}`, `ef start ${second}`],
  );
  const [end] = live.filter((p) => p.event === 'end');
  assert.ok(end.aps['dismissal-date'] < end.aps.timestamp, 'off the Lock Screen at once, as the app does it');
  assert.equal(end.expires - end.aps.timestamp, 12 * 3_600, 'kept for a phone that is offline, as long as Apple can show the activity');
  assert.ok(live.filter((p) => p !== end).every((p) => p.expires - p.aps.timestamp <= 15 * 60));
});

test('an iPhone that ended its own Live Activity as the next class came up still gets one for that class', async () => {
  const { second, live } = await twoClassDay({
    onWake: async ({ register, phone }, { key, phase }) => {
      if (key === '4:720:COM3' && phase === 'idle')
        await register(phone, { token: APNS, alerts: true, live: true, activity: false, ended: [] });
    },
  });
  assert.deepEqual(
    live.filter((p) => p.event === 'start').map((p) => p.trip),
    [second],
  );
});

test('an iPhone that can’t have a Live Activity started by push keeps the one it has for the next class', async () => {
  const { second, live } = await twoClassDay({
    onReady: ({ env }) => env.DB._db.prepare("UPDATE sessions SET start_token = NULL WHERE name = 'Pixel'").run(),
  });
  assert.deepEqual([...new Set(live.map((p) => p.event))], ['update']);
  assert.equal(live.at(-1).trip, second);
});

for (const isSaved of [true, false])
  test(`a Live Activity the open app has already moved to the next class is not ended as that class comes up, with its plan ${isSaved ? 'saved' : 'lost'}`, async () => {
    const { apple, call, cookie, register, phone, TRIPS, clock, alarm } = await twoIphones();
    await call('/api/me/profile', { method: 'PUT', cookie, body: CLOSE_CLASSES });
    await register(phone, { token: LIVE });
    while (alarm() < at(10, 15)) {
      clock(alarm());
      await TRIPS.fireAlarms();
    }
    clock(at(10, 15));
    const day = structuredClone(stored(TRIPS).get('day'));
    const stop = indexGraph(GRAPH).byCode.get('UHC-OPP');
    const { card } = await (await call(`/api/me/next?lat=${stop.lat}&lon=${stop.lon}`, { token: phone })).json();
    assert.deepEqual([card.tripId.split('/')[1], card.phase], ['4:640:KR-MRT', 'waiting']);
    if (!isSaved) stored(TRIPS).set('day', day);
    const next = `apnsla:${'bb'.repeat(32)}`;
    await register(phone, { token: APNS, alerts: true, live: true, activity: false, ended: [] });
    await register(phone, { token: next });
    apple.length = 0;
    stored(TRIPS).set('wakeAt', Date.now());
    await TRIPS.fireAlarms();
    assert.deepEqual([stored(TRIPS).get('pushed').key, stored(TRIPS).get('pushed').phase], ['4:640:KR-MRT', 'idle']);
    assert.deepEqual(
      apple.filter((p) => p.type === 'liveactivity' && p.url.endsWith('bb'.repeat(32))).map((p) => p.body.aps.event),
      ['update'],
    );
  });

test('a class that comes up because another device skipped the one before it still gets a Live Activity by push', async () => {
  const { apple, call, cookie, register, phone, mac, card, wakeUntil, TRIPS } = await twoIphones();
  await call('/api/me/profile', { method: 'PUT', cookie, body: TWO_CLASSES });
  await register(phone, { token: LIVE });
  await wakeUntil(() => stored(TRIPS).get('pushed')?.phase === 'heading');
  await call('/api/me/signal', { method: 'POST', token: mac, body: { kind: 'skipped', trip: card.tripId.split('/')[1] } });
  assert.deepEqual([stored(TRIPS).get('pushed').key, stored(TRIPS).get('pushed').phase], ['4:720:COM3', 'idle']);
  await wakeUntil(() => stored(TRIPS).get('pushed').started.key === '4:720:COM3');
  assert.equal(stored(TRIPS).get('pushed').phase, 'idle', 'noted while there is nothing to show yet');
  await register(phone, { token: APNS, alerts: true, live: true, activity: false, ended: [] });
  apple.length = 0;
  await wakeUntil(() => stored(TRIPS).get('pushed').phase === 'due');
  assert.ok(starts(apple).includes('ef'.repeat(40)));
});

async function secondClassUnderWay({ wrap, onIdle = async () => {}, h = 11, min = 45 } = {}) {
  const rider = await twoIphones({ wrap });
  const { apple, call, cookie, register, phone, TRIPS, clock, alarm } = rider;
  await call('/api/me/profile', { method: 'PUT', cookie, body: TWO_CLASSES });
  await register(phone, { token: LIVE });
  while (alarm() < at(11, 0)) {
    clock(alarm());
    await TRIPS.fireAlarms();
  }
  assert.deepEqual([stored(TRIPS).get('pushed').key, stored(TRIPS).get('pushed').phase], ['4:720:COM3', 'idle']);
  await onIdle(rider);
  apple.length = 0;
  const wake = async (ms) => {
    clock(ms);
    stored(TRIPS).set('wakeAt', ms);
    await TRIPS.fireAlarms();
    return stored(TRIPS).get('pushed').phase;
  };
  const first = await wake(at(h, min));
  return { ...rider, wake, first, second: `${sgtDate(Date.now())}/4:720:COM3` };
}

const mine = (apple) => starts(apple).filter((to) => to === 'ef'.repeat(40)).length;

test('a class first seen under way still gets its one Live Activity with the app closed, silently, beside its quiet alert', async () => {
  for (const [lang, title] of [
    ['en', 'On your way'],
    ['zh', '在路上'],
  ]) {
    const { apple, wake, first, second } = await secondClassUnderWay({
      onIdle: ({ env }) => env.DB._db.prepare('UPDATE sessions SET push_lang = ?').run(lang),
    });
    assert.equal(first, 'heading', 'no wake saw it due');
    const [start] = apple.filter((p) => p.url.endsWith('ef'.repeat(40)));
    assert.equal(start.body.aps['content-state'].trip, second);
    assert.equal(start.body.aps.alert.title, title);
    assert.equal(start.body.aps.sound, undefined);
    assert.deepEqual(
      apple.filter((p) => p.url.endsWith('ab'.repeat(32))).map((p) => [p.type, p.body.aps['interruption-level'], p.body.aps.sound]),
      [['alert', 'passive', undefined]],
      'a phone may not show the Live Activity it was sent',
    );
    for (const ms of [at(11, 50), at(11, 55), at(12, 5)]) await wake(ms);
    assert.equal(mine(apple), 1);
  }
});

const isoAt = (h, min) => new Date(at(h, min)).toISOString();
const ON_D2 = { svc: 'D2', stop: 'UTown', stopCode: 'UTOWN', rideS: 720, estimated: false, located: true, seen: true };

for (const [phase, title, plan, sound] of [
  ['riding', 'On the bus', { ...ON_D2, board: isoAt(11, 15), arrive: isoAt(11, 27), off: 'COM3', alightCode: 'COM3' }],
  [
    'waiting',
    'At the stop',
    {
      ...ON_D2,
      board: isoAt(11, 5),
      arrive: isoAt(11, 15),
      off: 'KR MRT',
      alightCode: 'KR-MRT',
      change: {
        svc: 'D2',
        stop: 'KR MRT',
        stopCode: 'KR-MRT',
        board: isoAt(11, 34),
        arrive: isoAt(11, 44),
        off: 'COM3',
        alightCode: 'COM3',
        rideS: 600,
      },
    },
  ],
  [
    'missed',
    "Missed it. Here's the next way there.",
    {
      ...ON_D2,
      seen: undefined,
      board: isoAt(11, 34),
      arrive: isoAt(11, 46),
      off: 'COM3',
      alightCode: 'COM3',
      missed: { ...ON_D2, board: isoAt(11, 14), arrive: isoAt(11, 26), off: 'COM3', alightCode: 'COM3' },
    },
    'default',
  ],
])
  test(`a class first seen ${phase}, as another device left its plan, still gets its Live Activity`, async () => {
    const { apple, first } = await secondClassUnderWay({
      min: 20,
      onIdle: async ({ next, mac, TRIPS, clock }) => {
        clock(at(11, 19));
        await next(mac);
        const day = stored(TRIPS).get('day');
        stored(TRIPS).set('day', { ...day, plans: { ...day.plans, '4:720:COM3': plan } });
      },
    });
    assert.equal(first, phase);
    const [start] = apple.filter((p) => p.url.endsWith('ef'.repeat(40)));
    assert.deepEqual([start.body.aps['content-state'].phase, start.body.aps.alert.title, start.body.aps.sound], [phase, title, sound]);
  });

test('a class first seen under way is not started on an iPhone that ended it', async () => {
  const { apple } = await secondClassUnderWay({ onIdle: ({ end }) => end(`${sgtDate(Date.now())}/4:720:COM3`) });
  assert.equal(mine(apple), 0);
  assert.equal(starts(apple).length, 1, 'the other iPhone still gets it');
});

test('a class that was due gets no second start once it is under way', async () => {
  const { apple, wake, first } = await secondClassUnderWay({ min: 40 });
  assert.equal(first, 'due');
  for (const ms of [at(11, 45), at(11, 50), at(11, 55), at(12, 5)]) await wake(ms);
  assert.equal(mine(apple), 1);
});

test('a start refused while a class was due is tried once at each later wake until it goes, and never again', async () => {
  let isDown = true;
  let tries = 0;
  const wrap = (f) => async (input, init) => {
    if (String(typeof input === 'string' ? input : input.url).endsWith('ef'.repeat(40))) {
      tries++;
      if (isDown) return Response.json({ reason: 'BadExpirationDate' }, { status: 400 });
    }
    return f(input, init);
  };
  const { apple, wake, first } = await secondClassUnderWay({ wrap, min: 40 });
  assert.equal(first, 'due');
  apple.length = 0;
  assert.equal(await wake(at(11, 45)), 'heading');
  assert.equal(tries, 2);
  assert.ok(
    apple.some((p) => p.type === 'alert' && p.url.endsWith('ab'.repeat(32))),
    'the alert comes all the same',
  );
  isDown = false;
  apple.length = 0;
  await wake(at(11, 46));
  assert.deepEqual(
    apple.map((p) => [p.body.aps.event, p.body.aps.sound]),
    [['start', undefined]],
    'tried alone, and silent once under way',
  );
  for (const ms of [at(11, 50), at(11, 55), at(12, 5)]) await wake(ms);
  assert.equal(tries, 3);
  assert.equal(mine(apple), 1);
});

for (const [fault, answer] of [
  ['refuses', () => Response.json({ reason: 'TooManyRequests' }, { status: 429 })],
  [
    'never answers',
    () => {
      throw new DOMException('timed out', 'TimeoutError');
    },
  ],
])
  test(`every iPhone still gets its leave alert when Apple ${fault} the start of a Live Activity`, async () => {
    let tries = 0;
    const wrap = (f) => async (input, init) => {
      if (init?.body && String(init.body).includes('"event":"start"')) {
        tries++;
        return answer();
      }
      return f(input, init);
    };
    const { apple, first } = await secondClassUnderWay({ wrap, min: 40 });
    assert.equal(first, 'due');
    assert.ok(tries > 0);
    assert.deepEqual(
      apple.filter((p) => p.type === 'alert' && p.body.phase === 'due').map((p) => p.url.slice(-2)),
      ['ab', '12'],
    );
  });

test('a class another device was first to find under way is started at the next wake', async () => {
  const { apple, wake, TRIPS } = await secondClassUnderWay({
    onIdle: async ({ TRIPS, clock }) => {
      clock(at(11, 44));
      await tripUpdate(TRIPS, { pushed: { key: '4:720:COM3', phase: 'heading', at: at(11, 44) } });
    },
  });
  assert.equal(stored(TRIPS).get('pushed').phase, 'heading');
  assert.ok(!apple.some((p) => p.type === 'alert'), 'the change itself was already told');
  await wake(at(11, 50));
  assert.equal(mine(apple), 1);
});

async function samePlaceDay({ onArrived = async () => {}, onBackOut = async () => {} } = {}) {
  const rider = await twoIphones();
  const { apple, call, cookie, register, phone, TRIPS, clock, alarm } = rider;
  const again = { day: 4, arriveByMin: 660, endMin: 720, to: 'UTOWN', label: 'CS2030 @ UTOWN', venue: '' };
  await call('/api/me/profile', { method: 'PUT', cookie, body: { ...PROFILE, manual: [...PROFILE.manual, again] } });
  await register(phone, { token: LIVE });
  const pushed = () => stored(TRIPS).get('pushed');
  while (pushed()?.key !== '4:660:UTOWN') {
    clock(alarm());
    await TRIPS.fireAlarms();
  }
  const wake = async (ms) => {
    clock(ms);
    stored(TRIPS).set('wakeAt', ms);
    await TRIPS.fireAlarms();
    return pushed().phase;
  };
  assert.equal(pushed().phase, 'arrived', 'the rider is already there');
  await onArrived({ ...rider, wake });
  apple.length = 0;
  const far = GRAPH.stops.find((s) => s.code === 'KR-MRT');
  clock(at(10, 40));
  await call(`/api/me/next?lat=${far.lat}&lon=${far.lon}`, { token: rider.mac });
  assert.ok(['due', 'heading'].includes(await wake(at(10, 40))));
  assert.deepEqual(starts(apple), [], 'the app that said so may be starting its own');
  await onBackOut(rider);
  await wake(at(10, 42));
  await wake(at(10, 44));
  return starts(apple);
}

const [MINE, OTHER] = ['ef'.repeat(40), '34'.repeat(40)];

test('a class at the same place as the one before gets its Live Activity one wake after the rider goes back out', async () => {
  assert.deepEqual(await samePlaceDay(), [MINE, OTHER]);
});

test('a class already due as the one before it ends in arrival gets its Live Activity at that wake', async () => {
  const { apple, call, cookie, mac, TRIPS, clock } = await twoIphones();
  const soon = { day: 4, arriveByMin: 635, endMin: 695, to: 'COM3', label: 'CS2030 @ COM3', venue: '' };
  await call('/api/me/profile', { method: 'PUT', cookie, body: { ...PROFILE, manual: [...PROFILE.manual, soon] } });
  const pushed = () => stored(TRIPS).get('pushed');
  const wake = async (ms) => {
    clock(ms);
    stored(TRIPS).set('wakeAt', ms);
    await TRIPS.fireAlarms();
  };
  const there = GRAPH.stops.find((s) => s.code === 'UTOWN');
  clock(at(9, 58));
  await call(`/api/me/next?lat=${there.lat}&lon=${there.lon}`, { token: mac });
  await wake(at(9, 58));
  assert.deepEqual([pushed().key, pushed().phase], ['4:600:UTOWN', 'arrived']);
  apple.length = 0;
  await wake(at(10, 15));
  assert.equal(pushed().key, '4:635:COM3');
  assert.ok(['due', 'heading'].includes(pushed().phase), pushed().phase);
  assert.deepEqual(starts(apple), [MINE, OTHER]);
});

test('a class at the same place gets no second Live Activity on the iPhone whose app started one on going back out', async () => {
  const onBackOut = ({ register, phone }) => register(phone, { token: `apnsla:${'bb'.repeat(32)}` });
  assert.deepEqual(await samePlaceDay({ onBackOut }), [OTHER]);
});

test('a class at the same place gets no second Live Activity once its own has ended on arrival', async () => {
  const onArrived = async ({ register, phone, clock, wake }) => {
    clock(at(10, 24));
    await register(phone, { token: `apnsla:${'bb'.repeat(32)}` });
    assert.equal(await wake(at(10, 24)), 'arrived');
  };
  assert.deepEqual(await samePlaceDay({ onArrived }), [OTHER]);
});

test('a Live Activity whose trip and the next both went before any wake is moved on to the trip after them, not ended', async () => {
  const { apple, call, cookie, register, phone, mac, card, wakeUntil, TRIPS } = await twoIphones();
  const profile = (...minutes) => ({
    ...PROFILE,
    manual: [
      ...PROFILE.manual,
      ...minutes.map((min) => ({ day: 4, arriveByMin: min, endMin: min + 60, to: 'COM3', label: 'CS2030 @ COM3', venue: '' })),
    ],
  });
  await call('/api/me/profile', { method: 'PUT', cookie, body: profile(720, 840) });
  await register(phone, { token: LIVE });
  await wakeUntil(() => stored(TRIPS).get('pushed')?.phase === 'heading');
  await call('/api/me/signal', { method: 'POST', token: mac, body: { kind: 'skipped', trip: card.tripId.split('/')[1] } });
  apple.length = 0;
  await call('/api/me/profile', { method: 'PUT', cookie, body: profile(840) });
  const { key, started } = stored(TRIPS).get('pushed');
  assert.deepEqual([key, started.key], ['4:720:COM3', card.tripId.split('/')[1]], 'noted by the other device, seen by no wake');
  await wakeUntil(() => stored(TRIPS).get('pushed').key === '4:840:COM3');
  assert.deepEqual(
    apple.filter((p) => p.url.endsWith('cd'.repeat(32))).map((p) => [p.body.aps.event, p.body.aps['content-state'].trip.split('/')[1]]),
    [['update', '4:840:COM3']],
  );
});

test('a next class ended ahead of time is not started when the Live Activity before it ends', async () => {
  const { live } = await twoClassDay({
    onWake: async ({ end }, { key, phase }) => {
      if (key === '4:720:COM3' && phase === 'idle') await end(`${sgtDate(Date.now())}/${key}`);
    },
  });
  assert.deepEqual([...new Set(live.map((p) => p.event))], ['update', 'end']);
});

test('a phone that registers again the next morning does not bring back the trips it ended the day before', async () => {
  const { register, phone, card, end, TRIPS, clock } = await twoIphones();
  await end();
  clock(stored(TRIPS).get('deleteAt'));
  await TRIPS.fireAlarms();
  clock(at(9, 0) + 23 * 3_600_000);
  await end();
  assert.equal(stored(TRIPS)?.get('ended'), undefined);
  const today = `${sgtDate(Date.now())}/5:600:UTOWN`;
  await register(phone, { token: APNS, ended: [card.tripId, today] });
  assert.deepEqual(Object.values(stored(TRIPS).get('ended')), [[today]]);
});

test('no wake after midnight starts the evening trip home, so its id from the day before is not needed', async () => {
  const { apple, call, cookie, phone, end, TRIPS, clock } = await twoIphones();
  const friday = { day: 5, arriveByMin: 600, endMin: 660, to: 'UTOWN', label: 'GEA1000 @ UTown', venue: '' };
  await call('/api/me/profile', { method: 'PUT', cookie, body: { ...PROFILE, manual: [...PROFILE.manual, friday] } });
  const onCampus = async () => (await call('/api/me/next?lat=1.292&lon=103.772', { token: phone })).json();
  clock(at(23, 50));
  const evening = (await onCampus()).card.tripId;
  assert.equal(evening, `${sgtDate(Date.now())}/home:evening`);
  await end(evening);
  const userId = stored(TRIPS).get('userId');
  assert.ok(userId);
  const wake = async () => {
    stored(TRIPS).set('userId', userId);
    stored(TRIPS).set('deleteAt', endOfDayMs(Date.now()));
    stored(TRIPS).set('wakeAt', Date.now());
    await TRIPS.instances.values().next().value.alarm();
    assert.equal(stored(TRIPS).get('lastWake').at, Date.now(), 'it woke');
  };
  clock(stored(TRIPS).get('deleteAt'));
  await TRIPS.fireAlarms();
  apple.length = 0;
  for (const minutes of [2, 30, 120, 300]) {
    clock(at(24, minutes));
    assert.equal((await onCampus()).card.tripId, evening);
    await wake();
    assert.equal(stored(TRIPS).get('pushed')?.key ?? null, null, 'the wake sees no trip');
  }
  assert.deepEqual(starts(apple), []);
  for (let m = 9 * 60; m < 9 * 60 + 50 && !starts(apple).length; m += 5) {
    clock(at(24, m));
    await wake();
  }
  assert.equal(starts(apple).length, 2, 'the same wakes start the morning class on both');
});

test('a class that needs a stop ends the live update it replaces and starts none, and choosing its stop starts its own', async () => {
  const { apple, call, cookie, register, phone, card, wakeUntil, TRIPS, clock } = await twoIphones();
  const lesson = { module: 'GEA1000', venue: 'E-Hybrid_B', day: 4, arriveByMin: 720, endMin: 780 };
  const save = (change) => call('/api/me/profile', { method: 'PUT', cookie, body: { ...PROFILE, ...change } });
  await save({ unresolved: [lesson] });
  await register(phone, { token: LIVE });
  await wakeUntil(() => starts(apple).length > 0);
  assert.equal(stored(TRIPS).get('pushed').key, card.tripId.split('/')[1]);
  apple.length = 0;

  await call('/api/me/signal', { method: 'POST', token: phone, body: { kind: 'skipped', trip: stored(TRIPS).get('pushed').key } });
  const wake = async (ms) => {
    clock(ms);
    stored(TRIPS).set('wakeAt', ms);
    await TRIPS.fireAlarms();
  };
  await wake(Date.now() + 60_000);
  const asked = await (await call('/api/me/next', { token: phone })).json();
  assert.deepEqual([asked.card.tripId, asked.card.choose.lesson.module], [null, 'GEA1000']);
  assert.deepEqual(
    apple.filter((p) => p.type === 'liveactivity').map((p) => [p.url.slice(-64), p.body.aps.event]),
    [['cd'.repeat(32), 'end']],
  );
  for (const minutes of [0, 5, 10]) {
    await wake(at(11, minutes));
    assert.equal(stored(TRIPS).get('pushed').key, null);
  }
  assert.deepEqual(starts(apple), []);

  await save({ manual: [...PROFILE.manual, { day: 4, arriveByMin: 720, endMin: 780, to: 'UTOWN', label: 'GEA1000 @ UTown', venue: '' }] });
  await call('/api/me/next', { token: phone });
  await wakeUntil(() => starts(apple).length > 0);
  assert.equal(stored(TRIPS).get('pushed').key, '4:720:UTOWN');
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
  assert.equal(stored(TRIPS).get('pushed').phase, 'due', 'the alert went, so the phase counts as pushed');
  assert.equal(stored(TRIPS).get('pushed').started.retry, true);
  assert.deepEqual(stored(TRIPS).get('pushed').started.sessions, []);

  refuse = false;
  apple.length = 0;
  stored(TRIPS).set('wakeAt', Date.now());
  await TRIPS.fireAlarms();
  assert.equal(apple.filter((p) => p.body.aps?.event === 'start').length, 1, 'started now');
  assert.ok(!apple.some((p) => p.type === 'alert'), 'the alert not sent again');
  assert.equal(stored(TRIPS).get('pushed').started.retry, undefined);
  assert.equal(stored(TRIPS).get('pushed').started.sessions.length, 1);
});

test('with APNs off and Android push on, an iPhone alone is nobody to tell: the Trip object stops waking', async () => {
  const { call, phone, next, alarm, TRIPS, clock, fcm } = await setup({ extra: { APNS_TOPIC: 'sh.rcn.terminus' } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: LIVE } });
  await next(phone);
  const at = alarm();
  assert.ok(at !== undefined);
  clock(at);
  await TRIPS.fireAlarms();
  assert.equal(stored(TRIPS).get('wakeAt'), undefined, 'no wake left: only midnight');
  assert.equal(alarm(), stored(TRIPS).get('deleteAt'));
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

  const { step } = (await next(tablet)).card;
  apple.length = 0;
  const later = { method: 'POST', token: tablet, body: { trip: step.trip, to: step.later }, lang: 'en' };
  const out = await (await call('/api/me/step', later)).json();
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
  const { step } = (await next(phone)).card;
  apple.length = 0;
  await call('/api/me/step', { method: 'POST', token: phone, body: { trip: step.trip, to: step.later } });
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
  assert.ok(stored(TRIPS).get('pushed').live, 'Apple down for the end: not noted as ended');
  assert.ok(alarm() < stored(TRIPS).get('deleteAt'), 'a wake before midnight');
  down = false;
  clock(at + 15 * 60_000);
  await wakeUntil(() => apple.some((p) => p.type === 'liveactivity'), 10);
  assert.equal(apple.find((p) => p.type === 'liveactivity').body.aps.event, 'end');
  assert.equal(stored(TRIPS).get('pushed').live, undefined, 'back up, the pause over: the end goes');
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
  await call('/api/me/signal', { method: 'POST', token: phone, body: { kind: 'skipped' } });
  const told = fcm.sent.slice(before);
  assert.deepEqual(
    told.map((m) => [m.token, m.data.phase, m.android.priority]),
    [['fcm-tablet', 'idle', 'NORMAL']],
    'a tap reaches the other phones quietly, not the one that tapped',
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
  assert.deepEqual(sent.data, { kind: 'term' }, 'no words through Firebase');
  assert.equal(await remindTerm(env, Date.now()), 0, 'once a semester');
  const { notice } = await (await call('/api/me/notice', { token: phone })).json();
  assert.equal(notice.title, 'Sem 1 2026/27 starts Mon 10 Aug');
  assert.equal(notice.zhTitle, '2026/27 第 1 学期将于 8 月 10 日（周一）开始');
  assert.match(notice.body, /NUSMods/);

  await env.KV.delete('term:reminded');
  setProfile({ term: { acadYear: '2026/2027', semester: 1 } });
  assert.equal(await remindTerm(env, Date.now()), 0, 'already imported');
  assert.equal((await (await call('/api/me/notice', { token: phone })).json()).notice, null, 'nothing to fetch either');
  await env.KV.delete('term:reminded');
  setProfile({ trips: [], term: { acadYear: '2025/2026', semester: 2 } });
  assert.equal(await remindTerm(env, Date.now()), 0, 'no timetable to bring up to date');
});

function oldTimetable(env) {
  const p = {
    ...JSON.parse(env.DB._db.prepare('SELECT json FROM profiles').get().json),
    trips: [{ day: THU, arriveByMin: 600, to: 'UTOWN', label: 'GEA1000' }],
    term: { acadYear: '2025/2026', semester: 2 },
  };
  env.DB._db.prepare('UPDATE profiles SET json = ?').run(JSON.stringify(p));
  return p;
}

test('a semester reminder for someone with no device left to reach is not tried again', async () => {
  const { call, phone, env, clock } = await setup();
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: 'fcm-phone' } });
  oldTimetable(env);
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
  oldTimetable(env);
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
  const p = oldTimetable(env);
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
  const p = oldTimetable(env);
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
  oldTimetable(env);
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
  const p = oldTimetable(env);
  const setProfile = (extra) => env.DB._db.prepare('UPDATE profiles SET json = ?').run(JSON.stringify({ ...p, ...extra }));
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
    assert.deepEqual(fcm.sent[before].data, { kind: 'term' });
    const { notice } = await (await call('/api/me/notice', { token: phone })).json();
    assert.equal(notice.title, notice.zhTitle);
    assert.match(notice.title, /学期/);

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
  assert.deepEqual(reads().slice(0, 1), [['sessions', 'profiles']]);
  assert.deepEqual(
    reads()
      .slice(1)
      .filter(([table]) => table !== 'sessions'),
    [],
    'only the sessions again, to send',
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

test('choosing a bus to another stop leaves the class Live Activity alone', async () => {
  const { apple, wrap, extra } = await fakeApple();
  const { call, phone, tablet, next, wakeUntil } = await setup({ push: false, wrap, extra });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: APNS, alerts: true, live: true } });
  await call('/api/me/push', { method: 'POST', token: phone, body: { token: LIVE } });
  await next(phone);
  await wakeUntil(() => apple.some((p) => p.body.aps?.['content-state']?.phase === 'due'));
  const { card } = await (await call('/api/me/next?to=CLB', { token: tablet })).json();
  assert.ok(card.step.later);
  apple.length = 0;
  const res = await call('/api/me/step', { method: 'POST', token: tablet, body: { trip: card.step.trip, to: card.step.later } });
  assert.equal(res.status, 200);
  assert.deepEqual(
    apple.map((p) => p.body.aps?.['content-state']),
    [],
  );
  assert.equal((await next(phone)).card.phase, 'due');
});

test('asking for the way home and stepping back to Best bus leaves other devices on their class plan', async () => {
  const { call, phone, mac, fcm, clock, alarm } = await setup();
  await call('/api/me/push', { method: 'POST', token: mac, body: { token: 'fcm-mac' } });
  clock(at(11, 0));
  const home = await (await call('/api/me/next?place=_home', { token: phone })).json();
  assert.equal(home.card.step.trip, 'place:_home');
  const best = await call('/api/me/step', { method: 'POST', token: phone, body: { trip: home.card.step.trip, to: null } });
  assert.equal(best.status, 200);
  assert.equal((await best.json()).dest.why, 'home');
  assert.deepEqual(
    fcm.sent.map((m) => m.data.phase),
    [],
  );
  assert.equal(alarm(), endOfDayMs(Date.now()));
});

test('a scheduled Home on a free day pushes due from the located stop with no device checking again', async () => {
  const { a, fcm, clock, alarm, TRIPS, wakeUntil } = await freeDayHome();
  assert.equal(a.leave.stopCode, 'UTOWN');
  assert.equal(a.leave.svc, 'D2');
  assert.equal(Date.parse(a.card.remindAt), at(11, 41));
  clock(alarm());
  await TRIPS.fireAlarms();
  assert.deepEqual(
    fcm.sent.map((m) => m.data.phase),
    [],
  );
  assert.equal(alarm(), Date.parse(a.card.remindAt));
  await wakeUntil(() => fcm.sent.length > 0);
  assert.ok(Date.now() < at(12, 0));
  assert.deepEqual(
    fcm.sent.map((m) => [m.token, m.data.phase, m.android.priority]),
    [['fcm-mac', 'due', 'HIGH']],
  );
});

async function fireBefore({ clock, alarm, TRIPS }, until) {
  for (let i = 0; i < 12 && alarm() < until; i++) {
    clock(Math.max(Date.now(), alarm()));
    await TRIPS.fireAlarms();
  }
  assert.ok(alarm() >= until);
}

async function afternoonClass() {
  const t = await setup();
  await t.call('/api/me/profile', {
    method: 'PUT',
    cookie: t.cookie,
    body: { ...PROFILE, manual: [...PROFILE.manual, { ...PROFILE.manual[0], arriveByMin: 960, endMin: 1020, label: 'Tutorial' }] },
  });
  await t.call('/api/me/push', { method: 'POST', token: t.mac, body: { token: 'fcm-mac' } });
  return t;
}

for (const [there, home] of [
  [at(11, 15), at(14, 10)],
  [at(14, 32), at(15, 5)],
]) {
  test(`a long gap at the same stop still pushes due after the rider leaves for home at ${new Date(home).toISOString()}`, async () => {
    const t = await afternoonClass();
    const { call, phone, fcm, clock } = t;
    const stop = indexGraph(GRAPH).byCode.get('UTOWN');
    clock(there);
    await call(`/api/me/next?lat=${stop.lat}&lon=${stop.lon}`, { token: phone });
    clock(home);
    await call('/api/me/next?lat=1.2915&lon=103.7828', { token: phone });
    await fireBefore(t, at(16, 0));
    assert.deepEqual(
      fcm.sent.filter((m) => m.data.phase === 'due').map((m) => m.token),
      ['fcm-mac'],
    );
    assert.ok(fcm.sent.every((m) => m.data.phase !== 'arrived'));
  });
}

async function freeDayHome(origin = 'lat=1.303876&lon=103.774621') {
  const t = await setup();
  await t.call('/api/me/profile', { method: 'PUT', cookie: t.cookie, body: { home: PROFILE.home } });
  await t.call('/api/me/push', { method: 'POST', token: t.mac, body: { token: 'fcm-mac' } });
  t.clock(at(11, 15));
  const a = await (
    await t.call('/api/me/once?' + origin + '&acc=5', { method: 'POST', token: t.phone, body: { place: '_home', atMin: 720 } })
  ).json();
  return { ...t, a };
}

test('an early arrival at the afternoon class cancels a saved departure until the rider leaves', async () => {
  const t = await afternoonClass();
  t.clock(at(13, 0));
  await t.call('/api/me/next?lat=1.2915&lon=103.7828', { token: t.phone });
  t.clock(at(13, 30));
  await t.call('/api/me/next?lat=1.303876&lon=103.774621', { token: t.phone });
  assert.equal((await t.next(t.mac)).card.remindAt, null);
  await fireBefore(t, at(16, 0));
  assert.ok(t.fcm.sent.every((m) => m.data.phase !== 'due'));
});

test('reaching Home by shortcut also cancels the scheduled departure on Today and the Trip alarm', async () => {
  const t = await freeDayHome();
  t.clock(at(11, 20));
  await t.call('/api/me/next?place=_home&lat=1.2915&lon=103.7828', { token: t.phone });
  assert.equal((await t.next(t.mac)).card.remindAt, null);
  const day = await (await t.call('/api/me/day', { token: t.mac })).json();
  assert.ok(!day.items[0].leave);
  await fireBefore(t, at(12, 0));
  assert.ok(t.fcm.sent.every((m) => m.data.phase !== 'due'));
});

test('a live bus replaces the estimate without losing the walk to the stop on the Mac', async () => {
  const t = await freeDayHome('lat=1.3065&lon=103.7735');
  t.clock(at(11, 26));
  const mac = await t.next(t.mac);
  assert.equal(Date.parse(mac.leave.board), at(11, 44));
  assert.equal(Date.parse(mac.leave.at), at(11, 38) + 31_000);
  assert.equal(Date.parse(mac.card.remindAt), at(11, 33) + 31_000);
});

test('stepping to an earlier bus on the Mac keeps the located origin of a scheduled return', async () => {
  const t = await freeDayHome();
  t.clock(at(11, 16));
  const { trip, earlier } = t.a.card.step;
  assert.ok(earlier);
  const stepped = await (await t.call('/api/me/step', { method: 'POST', token: t.mac, body: { trip, to: earlier } })).json();
  assert.equal(stepped.leave?.stopCode, 'UTOWN');
  assert.equal(stepped.leave.board, earlier.board);
  assert.ok(stepped.card.remindAt);
  await fireBefore(t, at(12, 0));
  assert.equal(t.fcm.sent.filter((m) => m.data.phase === 'due').length, 1);
});

test('a live bus update at the stop does not add a walk to the Home reminder', async () => {
  const t = await freeDayHome();
  t.clock(at(11, 26));
  const mac = await t.next(t.mac);
  assert.equal(Date.parse(mac.leave.board), at(11, 44));
  assert.equal(mac.leave.at, mac.leave.board);
  assert.equal(Date.parse(mac.card.remindAt), at(11, 39));
});

test('returning to the class after an intervening commitment replaces the provisional arrival once', async () => {
  const t = await afternoonClass();
  t.clock(at(11, 15));
  await t.call('/api/me/next?lat=1.303876&lon=103.774621', { token: t.phone });
  t.clock(at(11, 20));
  await t.call('/api/me/once', { method: 'POST', token: t.mac, body: { to: 'COM3', atMin: 840 } });
  t.clock(at(14, 32));
  await t.call('/api/me/next?lat=1.303876&lon=103.774621', { token: t.phone });
  assert.equal((await t.next(t.mac)).arrived, true);
  await fireBefore(t, at(16, 0));
  assert.ok(t.fcm.sent.every((m) => m.data.phase !== 'due'));
});

for (const location of ['PGP', 'COM3']) {
  test(`using Home at ${location} after leaving an early arrival restores only the class alarm`, async () => {
    const t = await afternoonClass();
    t.clock(at(14, 32));
    await t.call('/api/me/next?lat=1.303876&lon=103.774621', { token: t.phone });
    t.clock(at(15, 5));
    const stop = indexGraph(GRAPH).byCode.get('COM3');
    const query = location === 'PGP' ? 'lat=1.2915&lon=103.7828' : `lat=${stop.lat}&lon=${stop.lon}`;
    const home = await (await t.call('/api/me/next?place=_home&' + query, { token: t.phone })).json();
    assert.equal(home.card.remindAt, null);
    await fireBefore(t, at(16, 0));
    assert.equal(t.fcm.sent.filter((m) => m.data.phase === 'due').length, 1);
  });
}

test('a GPS arrival wins over a location-free bus saved while the request is in flight', async () => {
  const t = await setup();
  await t.call('/api/me/profile', {
    method: 'PUT',
    cookie: t.cookie,
    body: { home: PROFILE.home, manual: [{ ...PROFILE.manual[0], arriveByMin: 960, endMin: 1020 }] },
  });
  await t.call('/api/me/push', { method: 'POST', token: t.mac, body: { token: 'fcm-mac' } });
  t.clock(at(15, 28));
  const get = t.TRIPS.get.bind(t.TRIPS);
  let crossed = false;
  t.TRIPS.get = (...args) => {
    const stub = get(...args);
    return {
      ...stub,
      fetch: async (url, init) => {
        if (!crossed && String(url).endsWith('/update') && JSON.parse(init.body).items?.some((i) => i.key === '4:960:UTOWN' && i.rec)) {
          crossed = true;
          await t.next(t.mac);
          assert.ok(stored(t.TRIPS).get('day').plans['4:960:UTOWN']);
        }
        return stub.fetch(url, init);
      },
    };
  };
  await t.call('/api/me/next?lat=1.303876&lon=103.774621', { token: t.phone });
  assert.ok(crossed);
  assert.equal((await t.next(t.mac)).arrived, true);
  assert.ok(!stored(t.TRIPS).get('day').plans?.['4:960:UTOWN']);
  await fireBefore(t, at(16, 0));
  assert.ok(t.fcm.sent.every((m) => m.data.phase !== 'heading'));
});

for (const repeat of [false, true])
  test(`saving a slower pace brings the ${repeat ? 'usual' : 'one-off'} walk alarm forward without reopening Now`, async () => {
    const t = await setup();
    const here = '?lat=1.294&lon=103.781&acc=5';
    const body = repeat
      ? { home: PROFILE.home, places: [{ key: 'meet', to: 'PGP', label: 'Meet' }], usual: [{ day: 4, atMin: 720, place: 'meet' }] }
      : { home: PROFILE.home };
    assert.equal((await t.call('/api/me/profile', { method: 'PUT', cookie: t.cookie, body })).status, 200);
    await t.call('/api/me/push', { method: 'POST', token: t.mac, body: { token: 'fcm-mac' } });
    t.clock(at(11, 15));
    const response = repeat
      ? await t.call('/api/me/next' + here, { token: t.phone })
      : await t.call('/api/me/once' + here, { method: 'POST', token: t.phone, body: { place: '_home', atMin: 720 } });
    const a = await response.json();
    assert.equal(a.foot.s, 234);
    await fireBefore(t, at(11, 18));
    assert.equal(t.alarm(), Date.parse(a.card.remindAt));
    t.clock(at(11, 18));
    const profile = await (await t.call('/api/me/profile', { cookie: t.cookie })).json();
    const r = await t.call('/api/me/profile', { method: 'PUT', cookie: t.cookie, body: { ...profile, walkPace: 'slow' } });
    assert.equal(r.status, 200);
    await t.wakeUntil(() => t.fcm.sent.some((m) => m.data.phase === 'due'));
    assert.equal(Date.now(), at(11, 47) + 23_000);
  });

test('a walk home on a free day pushes due at the time shown on the phone', async () => {
  const t = await freeDayHome('lat=1.294&lon=103.781');
  assert.equal(t.a.leave.svc, null);
  assert.ok(t.a.card.remindAt);
  await t.wakeUntil(() => t.fcm.sent.some((m) => m.data.phase === 'due'));
  assert.equal(Date.now(), Date.parse(t.a.card.remindAt));
  assert.equal(t.fcm.sent.at(-1).token, 'fcm-mac');
});

test('arriving via Home moves the class alarm from campus to the residence', async () => {
  const t = await afternoonClass();
  const stop = indexGraph(GRAPH).byCode.get('COM3');
  t.clock(at(14, 10));
  const campus = await (await t.call(`/api/me/next?lat=${stop.lat}&lon=${stop.lon}`, { token: t.phone })).json();
  assert.ok(campus.leave.stopCode && campus.leave.stopCode !== 'PGP');
  await fireBefore(t, at(14, 15));
  assert.equal(t.alarm(), Date.parse(campus.card.remindAt));
  t.clock(at(14, 15));
  await t.call('/api/me/next?place=_home&lat=1.2915&lon=103.7828', { token: t.phone });
  assert.equal(t.alarm(), Date.now());
  await t.TRIPS.fireAlarms();
  const home = await t.next(t.mac);
  assert.equal(home.leave.stopCode, 'PGP');
  assert.equal(t.alarm(), Date.parse(home.card.remindAt));
});
