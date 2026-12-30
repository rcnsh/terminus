import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeDurableObjects, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import { cookieFor, phoneOn, send } from './_caller.mjs';
import { writeDayRow } from '../src/answer/triprow.ts';
import { Trip } from '../src/push/tripdo.ts';
import { loadDay, updateTrip } from '../src/answer/trip.ts';
import { stepFrom, stepsPastLeave, targetOf } from '../src/answer/step.ts';
import { ASSUME_MS } from '../src/answer/phase.ts';
import { onRideQuery, rideLength } from './_ride.mjs';

const THU = 4;
const FEED = {};
for (const code of ['PGP', 'PGPR', 'COM3', 'UTOWN', 'KR-MRT', 'CLB']) {
  FEED[code] = [
    { name: 'D2', arrivalTime: '4', nextArrivalTime: '14', passengers: 'low' },
    { name: 'R2', arrivalTime: '6', nextArrivalTime: '18', passengers: 'medium' },
  ];
}
const cls = (arriveByMin, to, label) => ({ day: THU, arriveByMin, endMin: arriveByMin + 60, to, label, venue: '' });
const PROFILE = {
  home: { stops: ['PGP'] },
  manual: [cls(600, 'UTOWN', 'GEA1000 @ UTown')],
  places: [{ key: 'clb', label: 'Library', to: 'CLB' }],
};
const FIRST = `${THU}:600:UTOWN`;

async function setup(profile = PROFILE, byStop = FEED) {
  const fetchImpl = makeFetch({ byStop });
  installGlobals(fetchImpl);
  const clock = (ms) => installGlobals(fetchImpl, ms);
  const env = { ...makeEnv(), DB: makeD1(), EMAIL: makeEmail(), EMAIL_FROM: 'x@example.test' };
  env.TRIPS = makeDurableObjects(Trip, () => env);
  const call = (path, options) => send(env, path, options);
  const cookie = await cookieFor(env);
  assert.equal((await call('/api/me/profile', { method: 'PUT', cookie, body: profile })).status, 200);
  const pair = (name) => phoneOn(env, cookie, name);
  const phone = await pair('Pixel');
  const mac = await pair('MacBook');
  const next = async (token, q = '') => (await call(`/api/me/next${q}`, { token })).json();
  const signal = async (token, body) => await call('/api/me/signal', { method: 'POST', token, body });
  const step = async (token, trip, to, dir, q = '') =>
    call(`/api/me/step${q}`, { method: 'POST', token, body: { trip, to, ...(dir ? { dir } : {}) } });
  return { env, call, phone, mac, next, step, signal, clock };
}

const ms = (iso) => Date.parse(iso);

test('the first D2 is the same backup even when its estimated boarding times differ', async () => {
  const { phone, next, clock } = await setup({ ...PROFILE, manual: [cls(465, 'UTOWN', 'GEA1000 @ UTown')] }, {});
  clock(ms('2026-08-26T22:00:00Z'));
  const { card } = await next(phone);
  const early = card.alternatives[0].times;
  assert.equal(early.bus.svc, 'D2');
  assert.notEqual(early.bus.board, card.journey.backup.board);
  assert.equal(early.backup, true);
});

test('comparing earlier and later departures leaves the recommendation, Today and reminders alone', async () => {
  const { env, phone, mac, next, step, call } = await setup();
  const a = await next(phone);
  assert.equal(a.card.step, null);
  const [early, late] = a.card.alternatives;
  assert.match(early.leave, /Leave earlier/);
  assert.match(late.leave, /Leave later/);
  assert.match(early.route, /PGP/);
  assert.equal(early.times.earlier, true);
  assert.equal(late.times.earlier, false);
  assert.equal(early.times.bus.stop, 'PGP');
  assert.ok(early.route.includes(early.times.bus.board));
  assert.match(early.arrive, /early/);
  assert.match(late.arrive, /early/);
  assert.equal(late.late, false);
  const state = () => structuredClone([...env.TRIPS.instances.values()][0].storage._map.get('day'));
  const before = state();
  for (const to of [a.steps.later, a.steps.earlier, null]) {
    const res = await step(phone, FIRST, to);
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).leave, a.leave);
    assert.deepEqual(state(), before);
  }
  const reopened = await next(mac);
  assert.deepEqual(reopened.leave, a.leave);
  assert.equal(reopened.card.remindAt, a.card.remindAt);
  const day = await (await call('/api/me/day', { token: phone })).json();
  assert.equal(day.items[0].leave.board, a.leave.board);
  const zh = await next(phone, '?lang=zh&h12=1');
  assert.match(zh.card.alternatives[1].arrive, /早到/);
  assert.match(zh.card.alternatives[1].times.slack, /早到/);
  assert.ok(zh.card.alternatives[1].leave.includes(zh.card.alternatives[1].times.leave));
  assert.match(zh.card.alternatives[0].leave, /出发/);
});

test('an alternative that changes across the road names both stops and the second bus', async () => {
  const profile = { home: { stops: ['BG-MRT'] }, manual: [cls(600, 'COM3', 'CS2030 @ COM 3')] };
  const { phone, next } = await setup(profile, {
    'BG-MRT': [{ name: 'P', arrivalTime: '10', nextArrivalTime: '20' }],
    'KR-MRT-OPP': [{ name: 'D2', arrivalTime: '25', nextArrivalTime: '36' }],
  });
  for (const [query, crossing] of [
    ['', /cross the road/],
    ['?lang=zh', /过马路/],
  ]) {
    const { route, times } = (await next(phone, query)).card.alternatives[0];
    assert.match(times.onward, crossing);
    assert.match(times.onward, /KR MRT.*Opp KR MRT/);
    assert.match(route, crossing);
    assert.match(route, /KR MRT.*Opp KR MRT/);
    assert.match(route, /09:25/);
    assert.match(route, /D2/);
  }
});

test('a comparison expires at its own exact leave time, before the card goes stale', async () => {
  const { phone, next, clock } = await setup();
  clock(T + 30 * MIN);
  const a = await next(phone);
  const earlier = a.card.alternatives[0];
  assert.equal(earlier.leaveAt, '2026-08-27T01:30:40Z');
  assert.ok(ms(earlier.leaveAt) < ms(a.card.staleAt));
});

test('a retained class bus cannot offer a later option more than twenty minutes late', async () => {
  const feed = {};
  const { phone, next, clock } = await setup(PROFILE, feed);
  for (const minute of [50, 53]) {
    feed.PGP = [{ name: 'D2', arrivalTime: String(57 - minute), nextArrivalTime: String(75 - minute) }];
    clock(T + minute * MIN + 250);
    const a = await next(phone);
    assert.equal(a.card.phase, 'heading');
    assert.equal(a.card.alternatives, undefined);
    assert.equal(a.steps?.later ?? null, null);
  }
});

test('CS2030 at COM 3 keeps the 09:54 arrival when a cached client asks about 10:06', async () => {
  const feed = { PGP: [{ name: 'R2', arrivalTime: '10', nextArrivalTime: '22', passengers: 'low' }] };
  const profile = { ...PROFILE, homeWalkMin: 1, walkPace: 'slow', manual: [cls(600, 'COM3', 'CS2030 @ COM 3')] };
  const { phone, mac, next, clock, step, call } = await setup(profile, feed);
  clock(Date.parse('2026-08-27T01:39:00Z'));
  const a = await next(phone);
  assert.equal(a.card.journey.arrive, '09:54');
  const response = await step(mac, a.steps.trip, a.steps.later);
  assert.equal((await response.json()).card.journey.arrive, '09:54');
  assert.match(a.card.alternatives[0].route, /Opp HSSML.*4 min walk/);
  const zh = await next(phone, '?lang=zh');
  assert.match(zh.card.alternatives[0].route, /Opp HSSML.*步行/);
  assert.match(zh.card.alternatives[0].arrive, /10:06/);
  assert.deepEqual(a.card.alternatives, [
    {
      leaveAt: '2026-08-27T01:59:40Z',
      times: {
        earlier: false,
        backup: false,
        leave: '09:59',
        walk: '1 min walk',
        bus: { svc: 'R2', color: '#34a853', stop: 'PGP', board: '10:01' },
        onward: 'off at Opp HSSML · 4 min walk',
        arrive: '10:06',
        slack: '~6 min late',
      },
      leave: 'Leave later · 09:59',
      route: 'R2 10:01 at PGP · off at Opp HSSML · 4 min walk',
      arrive: 'Arrive 10:06 · ~6 min late',
      late: true,
    },
  ]);
  assert.equal((await next(phone)).card.journey.arrive, '09:54');
  const day = await (await call('/api/me/day', { token: phone })).json();
  assert.equal(day.items[0].leave.arrive, a.leave.arrive);
});

async function saveLegacyPlan(env, later, plan, key = FIRST) {
  const day = { date: '2026-08-27', trips: {}, steps: { [key]: later }, plans: { [key]: plan } };
  const storage = [...env.TRIPS.instances.values()][0].storage._map;
  storage.set('day', day);
  if (env.TRIP_ROWS === 'on') {
    const user = env.DB._db.prepare('SELECT id FROM users').get().id;
    const rev = (storage.get('row')?.rev ?? 0) + 1;
    storage.set('row', { rev, owed: false });
    assert.ok(await writeDayRow(env.DB, user, day, rev));
  }
}

for (const change of ['expired', 'service', 'stop', 'earlier', 'later'])
  test(`a replacement recommendation survives a legacy target: ${change}`, async () => {
    const { env, phone, next, call } = await setup();
    const a = await next(phone);
    const later = a.steps.later;
    const plan = { ...later, stopCode: later.stop, leave: later.board, arrive: '2026-08-27T02:06:00Z', located: true };
    const target = { ...later };
    if (change === 'expired') target.board = new Date(FROZEN_NOW - MIN).toISOString();
    if (change === 'service') target.svc = 'A1';
    if (change === 'stop') target.stop = 'COM3';
    if (change === 'earlier') target.board = new Date(ms(later.board) + 10 * MIN).toISOString();
    if (change === 'later') target.board = new Date(ms(later.board) - 5 * MIN).toISOString();
    await saveLegacyPlan(env, target, plan);
    const day = await (await call('/api/me/day', { token: phone })).json();
    assert.equal(day.items[0].leave.board, plan.board);
    assert.equal((await next(phone)).leave.board, plan.board);
    assert.equal([...env.TRIPS.instances.values()][0].storage._map.get('day').plans[FIRST].board, plan.board);
  });

const atMinute = (min) => new Date(T + min * MIN).toISOString().replace('.000Z', 'Z');

for (const first of ['Today', 'Now'])
  for (const { reason, now, target, saved, arrivals, board, remindAt } of [
    { reason: 'a vanished choice', now: 30, target: 50, saved: 55, arrivals: [10, 25], board: 40, remindAt: '2026-08-27T01:29:40Z' },
    {
      reason: 'an independent recommendation',
      now: 31,
      target: 35,
      saved: 40,
      arrivals: [15, 20],
      board: 40,
      remindAt: '2026-08-27T01:29:40Z',
    },
    { reason: 'an expired choice', now: 51, target: 50, saved: 65, arrivals: [6, 14], board: 57, remindAt: null },
  ])
    test(`${first} opens first with ${reason} and a later D2 saved by the old app`, async () => {
      const { env, phone, mac, next, call, clock } = await setup(PROFILE, {
        PGP: [{ name: 'D2', arrivalTime: String(arrivals[0]), nextArrivalTime: String(arrivals[1]) }],
      });
      clock(T + now * MIN);
      await next(phone);
      const choice = { svc: 'D2', stop: 'PGP', board: atMinute(target) };
      const plan = {
        svc: 'D2',
        stop: 'PGP',
        stopCode: 'PGP',
        alightCode: 'UTOWN',
        located: true,
        walkS: 300,
        rideS: 570,
        board: atMinute(saved),
        leave: new Date(T + saved * MIN - 320_000).toISOString(),
        arrive: new Date(T + saved * MIN + 570_000).toISOString(),
      };
      await saveLegacyPlan(env, choice, plan);
      const today = async () => (await (await call('/api/me/day', { token: phone })).json()).items[0].leave.board;
      const state = () => [...env.TRIPS.instances.values()][0].storage._map.get('day');
      if (first === 'Today') assert.equal(await today(), atMinute(board));
      const a = await next(mac);
      assert.equal(a.leave.board, atMinute(board));
      assert.equal(a.card.remindAt, remindAt);
      assert.equal(await today(), atMinute(board));
      if (saved === board) assert.equal(state().plans[FIRST].board, plan.board);
      else assert.equal(state().steps[FIRST], undefined);
    });

for (const first of ['Today', 'Now'])
  for (const [target, saved, arrival, located] of [
    [50, 55, 10, true],
    [34, 38, 5, true],
    [50, 55, 4, false],
  ])
    test(`${first} keeps the saved D2 at ${saved} without a fix when the timetable walk is too short for the bus in ${arrival} minutes`, async () => {
      const { env, phone, mac, next, clock, call } = await setup(
        { ...PROFILE, homeWalkMin: 1 },
        { PGP: [{ name: 'D2', arrivalTime: String(arrival), nextArrivalTime: '25' }] },
      );
      clock(T + 30 * MIN);
      const proposed = await next(phone);
      assert.equal(proposed.leave.board, atMinute(30 + arrival));
      assert.equal(proposed.leave.walkS, 60);
      const choice = { svc: 'D2', stop: 'PGP', board: atMinute(target) };
      const walkS = 300;
      const plan = {
        ...choice,
        stopCode: 'PGP',
        alightCode: 'UTOWN',
        ...(located ? { located: true } : {}),
        walkS,
        rideS: 570,
        board: atMinute(saved),
        leave: new Date(T + saved * MIN - (walkS + 20) * 1000).toISOString(),
        arrive: atMinute(saved + 10),
      };
      await saveLegacyPlan(env, choice, plan);
      const today = async () => (await (await call('/api/me/day', { token: mac })).json()).items[0].leave;
      if (first === 'Today') assert.equal((await today()).board, plan.board);
      const a = await next(mac);
      assert.equal(a.leave.board, plan.board);
      assert.equal(ms(a.card.remindAt), ms(plan.leave) - 5 * MIN);
      assert.equal(a.card.goNow, null);
      assert.equal(a.card.journey.backupText, null);
      assert.equal(a.card.alternatives, undefined);
      assert.equal((await today()).board, plan.board);
      assert.equal([...env.TRIPS.instances.values()][0].storage._map.get('day').plans[FIRST].board, plan.board);
    });

for (const located of [true, false])
  test(`a boarding-only fallback keeps the walk from UTown without a fresh fix (located: ${located})`, async () => {
    const { env, phone, mac, next, clock } = await setup(PROFILE, { UTOWN: [{ name: 'D2', arrivalTime: '2', nextArrivalTime: '15' }] });
    clock(T + 122 * MIN);
    const fresh = await next(phone);
    assert.equal(fresh.departsAt, atMinute(124));
    const key = 'home:660';
    const choice = { svc: 'D2', stop: 'UTOWN', board: atMinute(121) };
    const plan = {
      ...choice,
      stopCode: 'UTOWN',
      alightCode: 'PGP',
      walkS: 300,
      rideS: 570,
      ...(located ? { located: true } : {}),
      board: atMinute(127.5),
      arrive: atMinute(137),
    };
    await saveLegacyPlan(env, choice, plan, key);
    const a = await next(mac);
    assert.equal(a.departsAt, plan.board);
    assert.equal(a.bus.walkS, 300);
    assert.equal(a.card.journey.backupText, null);
    assert.equal([...env.TRIPS.instances.values()][0].storage._map.get('day').plans[key].board, plan.board);
  });

test('a retained R2 includes the walk from Opp HSSML to COM 3', async () => {
  const feed = { PGP: [{ name: 'R2', arrivalTime: '10', nextArrivalTime: '22', passengers: 'low' }] };
  const profile = { ...PROFILE, homeWalkMin: 1, walkPace: 'slow', manual: [cls(600, 'COM3', 'CS2030 @ COM 3')] };
  const { env, phone, mac, next, clock } = await setup(profile, feed);
  clock(T + 39 * MIN);
  const a = await next(phone);
  const choice = { svc: 'R2', stop: 'PGP', board: atMinute(44) };
  const plan = {
    ...choice,
    stopCode: 'PGP',
    alightCode: a.leave.offCode,
    off: 'Opp HSSML',
    walkS: 300,
    rideS: 95,
    walkOnS: 231,
    located: true,
    board: atMinute(49),
    leave: '2026-08-27T01:43:40Z',
    arrive: '2026-08-27T01:54:26Z',
  };
  await saveLegacyPlan(env, choice, plan, a.steps.trip);
  const retained = await next(mac);
  assert.equal(retained.leave.board, plan.board);
  assert.equal(retained.arriveAt, '2026-08-27T01:50:35Z');
  assert.match(retained.card.journey.arriveStop, /09:50/);
  assert.match(retained.card.journey.walkEndText, /4 min/);
  assert.match(retained.card.journey.arrive, /09:54/);
  assert.equal(retained.card.goNow, null);
});

test('an independently ranked D2 survives a nearby legacy target', async () => {
  const feed = { PGP: [{ name: 'D2', arrivalTime: '10', nextArrivalTime: '25' }] };
  const { env, phone, mac, next, call, clock } = await setup(PROFILE, feed);
  clock(T + 30 * MIN);
  await next(phone, '?lat=1.291765&lon=103.780419');
  const a = await next(mac);
  const plan = [...env.TRIPS.instances.values()][0].storage._map.get('day').plans[FIRST];
  assert.ok(plan.alternatives);
  assert.equal(plan.board, atMinute(40));
  await saveLegacyPlan(env, { svc: 'D2', stop: 'PGP', board: atMinute(39) }, plan);
  feed.PGP = [{ name: 'D2', arrivalTime: '15', nextArrivalTime: '20' }];
  clock(T + 31 * MIN);
  const day = await (await call('/api/me/day', { token: mac })).json();
  assert.equal(day.items[0].leave.board, plan.board);
  const reopened = await next(mac);
  assert.equal(reopened.leave.board, plan.board);
  assert.equal(reopened.card.remindAt, a.card.remindAt);
});

test('old targets and their saved plans cannot pin a later bus on reopening or in Today', async () => {
  const { env, phone, next, call } = await setup();
  const a = await next(phone);
  const later = a.steps.later;
  const plan = { ...later, stopCode: later.stop, leave: later.board, arrive: '2026-08-27T02:06:00Z', located: true };
  await saveLegacyPlan(env, later, plan);
  assert.equal((await next(phone)).leave.board, a.leave.board);
  assert.equal((await (await call('/api/me/day', { token: phone })).json()).items[0].leave.board, a.leave.board);
});

for (const path of ['/api/me/next', '/api/me/day']) {
  test(`an ignored old choice cannot return at its leave time after reading ${path} without a location`, async () => {
    const { env, phone, next, call, clock } = await setup();
    clock(T + 10 * MIN);
    await next(phone);
    const old = { svc: 'D2', stop: 'PGP', board: '2026-08-27T01:24:00Z' };
    const plan = { ...old, stopCode: old.stop, leave: '2026-08-27T01:19:00Z', arrive: '2026-08-27T01:34:00Z', located: true };
    await saveLegacyPlan(env, old, plan);
    assert.equal((await call(path, { token: phone })).status, 200);
    clock(T + 20 * MIN);
    const a = await next(phone);
    assert.notEqual(a.leave.board, old.board);
    assert.equal(a.card.phase, 'idle');
    assert.equal((await (await call('/api/me/day', { token: phone })).json()).items[0].leave.board, a.leave.board);
  });
}

test('an updated card recomputes comparisons, with no earlier option once heading or any when riding', async () => {
  const { phone, next, clock } = await setup();
  const a = await next(phone);
  clock(ms(a.leave.at) - 4 * 60_000);
  const due = await next(phone);
  assert.notDeepEqual(due.card.alternatives, a.card.alternatives);
  clock(ms(due.leave.at) + 30_000);
  const b = await next(phone);
  assert.equal(b.card.phase, 'heading');
  assert.equal(b.card.alternatives.length, 1);
  assert.match(b.card.alternatives[0].leave, /Leave later/);
  const { svc, stopCode, board } = b.leave;
  clock(ms(board) + ASSUME_MS + 60_000);
  const d = await next(phone, onRideQuery(svc, stopCode, 'UTOWN', rideLength(svc, stopCode, 'UTOWN') - 300));
  assert.equal(d.card.phase, 'riding');
  assert.equal(d.card.alternatives, undefined);
});

test('old clients can refresh a favourite or stop without changing its bus, and invalid targets are refused', async () => {
  const { phone, next, step } = await setup({ ...PROFILE, manual: [] });
  for (const [q, trip] of [
    ['?place=clb', 'place:clb'],
    ['?to=UTOWN', 'to:UTOWN'],
  ]) {
    const a = await next(phone, q);
    assert.equal(a.card.alternatives.length, 1);
    const b = await (await step(phone, trip, a.steps.later)).json();
    assert.deepEqual(b.leave, a.leave);
    assert.deepEqual((await next(phone, q)).leave, a.leave);
  }
  assert.equal((await step(phone, 'place:gym', null)).status, 400);
  assert.equal((await step(phone, '4:1:NOPE', null)).status, 400);
  assert.equal((await step(phone, FIRST, { svc: 'D2', stop: 'PGP' })).status, 400);
});

test('a kept plan compares the real leave time of the next bus even when it reaches class late', async () => {
  const feed = {};
  const { phone, next, clock } = await setup(PROFILE, feed);
  const at = async (minute, wait) => {
    feed.PGP = [{ name: 'D2', arrivalTime: String(wait), nextArrivalTime: String(wait + 15), passengers: 'low' }];
    clock(T + minute * MIN + 250);
    return next(phone);
  };
  const due = await at(33, 7);
  const heading = await at(36, 4);
  assert.equal(heading.card.phase, 'heading');
  assert.equal(heading.leave.board, due.leave.board);
  assert.equal(due.card.alternatives[0].leave, 'Leave later · 09:49');
  assert.deepEqual(heading.card.alternatives, due.card.alternatives);
});

test('a plan already under way on an old client keeps its bus', async () => {
  const { env, phone, next, clock } = await setup();
  await next(phone);
  const later = { svc: 'D2', stop: 'PGP', board: '2026-08-27T01:55:00Z' };
  const plan = { ...later, stopCode: later.stop, leave: '2026-08-27T01:49:40Z', arrive: '2026-08-27T02:04:20Z', located: true };
  await saveLegacyPlan(env, later, plan);
  clock(T + 52 * MIN);
  const a = await next(phone);
  assert.equal(a.leave.board, later.board);
  assert.equal(a.card.phase, 'heading');
});

const leave = (svc, stop, at, board, arrive) => ({
  at: new Date(at).toISOString(),
  estimated: false,
  svc,
  stop,
  stopCode: stop,
  board: new Date(board).toISOString(),
  arrive: new Date(arrive).toISOString(),
  note: null,
});
const dep = (svc, stop, at, board, arrive) => ({ ...leave(svc, stop, at, board, arrive), bus: `${svc}|${stop}|${board}` });
const T = Date.parse('2026-08-27T01:00:00Z');
const MIN = 60_000;

test('earlier and later choices have visibly different leave minutes', () => {
  const bus = (offset) => dep('D2', 'PGP', T + offset, T + offset + 5 * MIN, T + offset + 15 * MIN);
  const own = bus(40_000);
  const all = [bus(10_000), own, bus(50_000), bus(10 * MIN)];
  const s = stepFrom({ trip: 'k', own, all, lastArriveMs: null, nowMs: T - MIN });
  assert.equal(s.steps.earlier, null);
  assert.deepEqual(s.steps.later, targetOf(all[3]));
});

test('a step never gets you there sooner going later, or later going earlier', () => {
  const own = dep('D2', 'PGP', T + 10 * MIN, T + 14 * MIN, T + 30 * MIN);
  const all = [
    dep('D2', 'PGP', T, T + 4 * MIN, T + 20 * MIN),
    dep('A1', 'PGP', T + 5 * MIN, T + 9 * MIN, T + 40 * MIN),
    own,
    dep('R2', 'PGPR', T + 12 * MIN, T + 15 * MIN, T + 25 * MIN),
    dep('D2', 'PGP', T + 20 * MIN, T + 24 * MIN, T + 40 * MIN),
  ];
  const s = stepFrom({ trip: 'k', own, all, lastArriveMs: null, nowMs: T - MIN });
  assert.deepEqual(s.steps.earlier, targetOf(all[0]), 'not the A1, which leaves earlier but gets there after');
  assert.deepEqual(s.steps.later, targetOf(all[4]), 'not the R2, which leaves later but gets there sooner');
  assert.equal(s.steps.moved, false);
  const far = stepFrom({
    trip: 'k',
    own,
    all: [own, dep('D2', 'PGP', T + 80 * MIN, T + 84 * MIN, T + 100 * MIN)],
    lastArriveMs: null,
    nowMs: T,
  });
  assert.equal(far.steps.later, null, "past the hour after the server's bus, no Later");
});

test('a step is never to the bus already shown, though a late leave-by is now and its departure a little after', () => {
  const own = leave('R2', 'PGP', T, T + 6 * MIN, T + 15 * MIN);
  const all = [dep('R2', 'PGP', T + MIN, T + 6 * MIN, T + 15 * MIN), dep('D2', 'PGP', T + 9 * MIN, T + 14 * MIN, T + 23 * MIN)];
  const s = stepFrom({ trip: 'k', own, all, lastArriveMs: null, nowMs: T });
  assert.deepEqual(s.steps.later, targetOf(all[1]), 'late for a class: not the same R2 a minute on');
  assert.equal(s.steps.earlier, null);
  const bunched = [all[0], dep('R2', 'PGP', T + 3 * MIN, T + 8 * MIN, T + 17 * MIN), all[1]];
  const b = stepFrom({ trip: 'k', own, all: bunched, lastArriveMs: null, nowMs: T });
  assert.deepEqual(b.steps.later, targetOf(bunched[1]), 'another R2 two minutes behind, bunched, is a different bus');
});

test("a plan kept past its leave-by offers the answer's bus as the later one, until its own is due", () => {
  const iso = (t) => new Date(t).toISOString();
  const plan = { svc: 'A2', stop: 'PGP', stopCode: 'PGP', board: iso(T + 6 * MIN), leave: iso(T), arrive: iso(T + 15 * MIN) };
  const answer = leave('A2', 'UTown', T + 2 * MIN, T + 14 * MIN, T + 20 * MIN);
  const past = (l, nowMs = T + MIN) => stepsPastLeave(plan, { departure: l, earlier: null, later: null }, 'k', nowMs, null).steps;
  assert.deepEqual(past(answer), { trip: 'k', earlier: null, later: targetOf(answer), moved: false });
  assert.equal(past(answer, T - MIN), null, 'before its leave-by: none');
  assert.equal(past(answer, T + 6 * MIN), null, 'once its bus is due, you may be on it: none');
  assert.equal(past(leave('D1', 'KR-MRT', T + MIN, T + 4 * MIN, T + 12 * MIN)), null, "not later: boards before the plan's");
  assert.equal(past(leave('D1', 'KR-MRT', T + 2 * MIN, T + 8 * MIN, T + 12 * MIN)), null, 'not later: gets you there sooner');
  const hour = leave('D1', 'KR-MRT', T + 60 * MIN, T + 65 * MIN, T + 80 * MIN);
  assert.deepEqual(past(hour).later, targetOf(hour));
  assert.equal(past({ ...hour, at: iso(T + 60 * MIN + 1000) }), null);
  assert.equal(past({ ...answer, svc: null }), null, 'a walk: none');
});

test('a legacy step write clears the plan for that trip only', async () => {
  const { env } = await setup();
  const plan = { svc: 'R2', stop: 'PGP', board: '2026-08-27T01:42:00Z', arrive: '2026-08-27T01:51:30Z', located: true };
  await updateTrip(env, 'u1', { plans: { [FIRST]: plan, other: plan }, basis: { [FIRST]: 0, other: 0 } }, FROZEN_NOW);
  const to = { svc: 'D2', stop: 'PGP', board: '2026-08-27T01:50:00Z' };
  const day = await updateTrip(env, 'u1', { steps: { [FIRST]: to } }, FROZEN_NOW);
  assert.deepEqual(day.steps, { [FIRST]: to });
  assert.deepEqual(Object.keys(day.plans), ['other']);
  await updateTrip(env, 'u2', { steps: { [FIRST]: to } }, FROZEN_NOW);
  assert.deepEqual((await loadDay(env, 'u2', FROZEN_NOW)).steps, { [FIRST]: to }, 'only steps today is still a day to load');
  assert.deepEqual((await updateTrip(env, 'u1', { steps: { [FIRST]: null } }, FROZEN_NOW)).steps, {}, '"Best bus": no step kept');
});

test('a step sent with a place out by more than 200 m is answered as if it had none', async () => {
  const profile = { home: { stops: ['PGP'] }, manual: [{ ...cls(600, 'LT13-OPP', 'EC1101E @ LT11'), venue: 'LT11' }] };
  const trip = `${THU}:600:LT13-OPP`;
  const there = { lat: 1.29546, lon: 103.7714 };
  for (const [acc, phase] of [
    [600, false],
    [200, true],
    [undefined, true],
  ]) {
    const { phone, call, clock } = await setup(profile);
    clock(FROZEN_NOW + 50 * 60_000);
    const body = { trip, to: null, ...there, ...(acc ? { acc } : {}) };
    const res = await call('/api/me/step', { method: 'POST', token: phone, body });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).card.phase === 'arrived', phase, `${acc} m`);
  }
});
