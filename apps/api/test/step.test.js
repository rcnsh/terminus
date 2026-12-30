import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeDurableObjects, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import { cookieFor, phoneOn, send } from './_caller.mjs';
import { writeDayRow } from '../src/answer/triprow.ts';
import { Trip } from '../src/push/tripdo.ts';
import { loadDay, updateTrip } from '../src/answer/trip.ts';
import { STEP } from '../src/config.ts';
import { findTarget, stepFrom, stepsPastLeave, targetOf } from '../src/answer/step.ts';
import { cardFor } from '../src/answer/card.ts';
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

const CLASS_AT = Date.parse('2026-08-27T02:00:00Z');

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

test('requested step previews use the current departures and do not commit a choice', async () => {
  const { phone, next, step } = await setup();
  const original = await next(phone);
  assert.equal(original.card.step.previews, undefined);
  const { card } = await next(phone, '?previews=1');
  for (const row of card.alternatives) {
    const preview = card.step.previews[row.times.earlier ? 'earlier' : 'later'];
    assert.equal(preview.leaveAt, row.leaveAt);
    assert.deepEqual(preview.journey.bus, row.times.bus);
    assert.equal(preview.journey.arrive, row.times.arrive);
    assert.equal(preview.journey.slack, row.times.slack);
    assert.equal(preview.journey.backup, null);
  }
  assert.equal((await next(phone)).card.step.moved, false);
  const picked = await (await step(phone, card.step.trip, card.step.earlier, null, '?previews=1')).json();
  assert.equal(picked.card.journey.boardAt, card.step.previews.earlier.journey.boardAt);
  assert.ok(picked.card.step.previews.recommended.journey.bus);
});

test('a stale alternative carries its own status even on a live card', async () => {
  const { phone, next } = await setup();
  const answer = await next(phone);
  assert.equal(answer.quality, 'live');
  const earlier = { ...answer.card.step.earlier, at: answer.card.alternatives[0].leaveAt, arrive: answer.leave.arrive, stale: true };
  const option = { ...answer, comparisons: { earlier: { ...earlier, stop: 'PGP', stopCode: 'PGP' }, later: null } };
  const card = cardFor(option, false, { key: FIRST, phase: 'idle' }, null, Date.parse(answer.asOf), true);
  assert.equal(card.step.previews.earlier.stale, true);
  assert.equal(card.step.previews.earlier.journey.live, false);
});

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
  const { env, phone, mac, next, call } = await setup();
  const a = await next(phone);
  assert.ok(a.card.step);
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
  const reopened = await next(mac);
  assert.deepEqual(reopened.leave, a.leave);
  assert.equal(reopened.card.remindAt, a.card.remindAt);
  assert.deepEqual(state(), before);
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
    const preview = (await next(phone, query + (query ? '&' : '?') + 'previews=1')).card.step.previews.earlier;
    assert.match(preview.journey.change.changeText, crossing);
    assert.equal(preview.journey.change.bus.stop, 'Opp KR MRT');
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

test('CS2030 at COM 3 counts the final walk once when choosing the 10:06 arrival', async () => {
  const feed = { PGP: [{ name: 'R2', arrivalTime: '10', nextArrivalTime: '22', passengers: 'low' }] };
  const profile = { ...PROFILE, homeWalkMin: 1, walkPace: 'slow', manual: [cls(600, 'COM3', 'CS2030 @ COM 3')] };
  const { phone, mac, next, clock, step, call } = await setup(profile, feed);
  clock(Date.parse('2026-08-27T01:39:00Z'));
  const a = await next(phone);
  assert.equal(a.card.journey.arrive, '09:54');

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
  const preview = (await next(phone, '?previews=1')).card.step.previews.later;
  assert.equal(preview.late, true);
  assert.equal(preview.journey.arrive, '10:06');
  assert.equal(preview.journey.walkEndText, '4 min walk');
  const choice = await (await step(mac, a.card.step.trip, a.card.step.later)).json();
  assert.equal(choice.card.journey.arrive, '10:06');
  assert.equal(choice.card.late, true);
  assert.equal((await next(phone)).card.journey.arrive, '10:06');
  const day = await (await call('/api/me/day', { token: phone })).json();
  assert.equal(day.items[0].leave.arrive, choice.leave.arrive);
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

test('a class card offers both steps, and "Later bus" moves every device to the bus after', async () => {
  const { phone, mac, next, step } = await setup();
  const a = await next(phone);
  assert.equal(a.card.phase, 'idle');
  assert.ok(a.card.step, 'steps on an idle class trip');
  assert.equal(a.card.step.trip, FIRST);
  assert.equal(a.card.step.moved, false);
  assert.equal(a.card.step.laterLabel, 'Later bus');
  assert.ok(a.card.step.earlier && a.card.step.later);

  const res = await step(phone, FIRST, a.card.step.later, 'later');
  assert.equal(res.status, 200);
  const b = await res.json();
  assert.equal(b.card.step.moved, true);
  assert.notEqual(b.card.remindAt, a.card.remindAt);
  assert.ok(b.card.alternatives.some((row) => row.times.recommended));
  assert.equal(b.leave.board, a.card.step.later.board);
  assert.ok(ms(b.leave.at) > ms(a.leave.at), 'leave later');
  assert.ok(ms(b.leave.arrive) >= ms(a.leave.arrive), 'never there sooner');
  assert.equal(b.card.late, ms(b.leave.arrive) > CLASS_AT, 'past the start: the card says so');

  const m = await next(mac);
  assert.equal(m.leave.board, b.leave.board, 'the Mac, with no location, shows the same bus');
  assert.equal(m.card.step.moved, true);

  const c = await (await step(phone, FIRST, null)).json();
  assert.equal(c.card.step.moved, false);
  assert.equal(c.leave.board, a.leave.board, '"Best bus" puts the server\'s own back');
});

test('"Later bus" stops at 20 minutes late for a class, "Earlier bus" at the first bus you can catch', async () => {
  const { phone, next, step } = await setup();
  let a = await next(phone);
  for (let n = 0; a.card.step.later && n < 50; n++) a = await (await step(phone, FIRST, a.card.step.later)).json();
  assert.equal(a.card.step.later, null);
  assert.ok(ms(a.leave.arrive) <= CLASS_AT + STEP.lateMaxS * 1000, 'within the cap');
  assert.ok(ms(a.leave.arrive) > CLASS_AT, 'the last ones are late');

  for (let n = 0; a.card.step.earlier && n < 80; n++) a = await (await step(phone, FIRST, a.card.step.earlier)).json();
  assert.equal(a.card.step.earlier, null);
  assert.ok(ms(a.leave.at) >= FROZEN_NOW, 'no bus you have already missed');
  assert.ok(ms(a.leave.board) <= FROZEN_NOW + 6 * 60_000, 'the first live D2 or R2 from PGP, four or six minutes away');
});

test("a chosen bus you didn't set off for lapses, and the steps go once you're on the bus", async () => {
  const { phone, next, step, clock } = await setup();
  const a = await next(phone);
  const b = await (await step(phone, FIRST, a.card.step.later)).json();
  clock(ms(b.leave.at) + 60_000);
  const c = await next(phone);
  assert.ok(!c.card.step?.moved, 'past its leave-by with nothing said: the best bus again');
  assert.ok(ms(c.leave.board) < ms(b.leave.board) + 9 * 60_000, 'not the D2 after it');
  const { svc, stopCode, board } = c.leave;
  clock(ms(board) + ASSUME_MS + 60_000);
  const d = await next(phone, onRideQuery(svc, stopCode, 'UTOWN', rideLength(svc, stopCode, 'UTOWN') - 300));
  assert.equal(d.card.phase, 'riding');
  assert.equal(d.card.step, null);
});

test('past the leave-by with nothing said, "Later bus" is still there, and every device follows it', async () => {
  const { phone, mac, next, step, clock } = await setup();
  clock(ms((await next(phone)).leave.at) - 4 * 60_000);
  clock(ms((await next(phone)).leave.at) + 30_000);
  const b = await next(phone);
  assert.equal(b.card.phase, 'heading');
  assert.ok(b.card.step?.later, 'a later bus to take');
  assert.equal(b.card.step.earlier, null, 'nothing earlier: that leave-by has passed too');
  assert.ok(ms(b.card.step.later.board) > ms(b.leave.board) + 3 * 60_000, 'not the bus on the card');
  const c = await (await step(phone, FIRST, b.card.step.later, 'later')).json();
  assert.equal(c.leave.board, b.card.step.later.board);
  assert.notEqual(c.card.phase, 'heading', 'its leave-by is still to come');
  assert.equal((await next(mac)).leave.board, c.leave.board);
});

test('a favourite can be stepped too, and an unknown trip is refused', async () => {
  const { phone, next, step } = await setup();
  const a = await next(phone, '?place=clb');
  assert.ok(a.card.step, 'steps on a favourite');
  assert.equal(a.card.step.trip, 'place:clb');
  assert.equal(a.card.step.earlier, null, 'the next bus is the first');
  const b = await (await step(phone, 'place:clb', a.card.step.later, 'later')).json();
  assert.equal(b.card.step.trip, 'place:clb');
  const again = await next(phone, '?place=clb');
  assert.equal(again.card.step.moved, true);
  assert.equal(again.leave.board, a.card.step.later.board);
  assert.ok(ms(again.leave.at) <= ms(a.bus.board) + STEP.laterMaxS * 1000);

  assert.equal((await step(phone, 'place:gym', null)).status, 400);
  assert.equal((await step(phone, '4:1:NOPE', null)).status, 400);
  assert.equal((await step(phone, FIRST, { svc: 'D2', stop: 'PGP' })).status, 400);
});

test('with no class today, a favourite or a stop stays on the bus stepped to', async () => {
  const { phone, next, step } = await setup({ ...PROFILE, manual: [] });
  for (const [q, trip] of [
    ['?place=clb', 'place:clb'],
    ['?to=UTOWN', 'to:UTOWN'],
  ]) {
    const a = await next(phone, q);
    assert.equal(a.card.step.trip, trip);
    await step(phone, trip, a.card.step.later, 'later', q);
    const again = await next(phone, q);
    assert.equal(again.card.step.moved, true, `${trip}: still the later bus`);
    assert.equal(again.leave.board, a.card.step.later.board);
  }
});

test('with no class today, the evening trip home stays on the bus stepped to', async () => {
  const { phone, next, step, clock } = await setup({ ...PROFILE, manual: [] });
  clock(Date.parse('2026-08-27T13:00:00Z'));
  const q = '?lat=1.292&lon=103.772';
  const a = await next(phone, q);
  assert.equal(a.card.step?.trip, 'home:evening');
  await step(phone, 'home:evening', a.card.step.later, 'later', q);
  const again = await next(phone, q);
  assert.equal(again.card.step.moved, true, 'still the later bus');
  assert.equal(again.leave.board, a.card.step.later.board);
});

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

test("Today's leave-by for the class follows the bus stepped to", async () => {
  const { phone, call, next, step } = await setup();
  const a = await next(phone);
  const b = await (await step(phone, FIRST, a.card.step.later)).json();
  const day = await (await call('/api/me/day', { token: phone })).json();
  const row = day.items.find((x) => x.key === FIRST);
  assert.equal(row.leave.board, b.leave.board);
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

test('a chosen bus the feed has moved a little is the same bus; one it no longer lists, the next of that service', () => {
  const all = [leave('D2', 'PGP', T, T + 4 * MIN, T + 20 * MIN), leave('D2', 'PGP', T + 10 * MIN, T + 14 * MIN, T + 30 * MIN)];
  const moved = { svc: 'D2', stop: 'PGP', board: new Date(T + 5 * MIN).toISOString() };
  assert.equal(findTarget(all, moved), all[0]);
  const gone = { svc: 'D2', stop: 'PGP', board: new Date(T + 9 * MIN).toISOString() };
  assert.equal(findTarget(all, gone), all[1]);
  assert.equal(findTarget(all, { ...gone, board: new Date(T + 20 * MIN).toISOString() }), null, 'never an earlier one');
  assert.equal(
    findTarget(all, { ...gone, board: new Date(T - 10 * MIN).toISOString() }),
    null,
    'leaving before any bus you can still catch: you did not go for it',
  );
});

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

test('a step write clears the plan for that trip only', async () => {
  const { env } = await setup();
  const plan = { svc: 'R2', stop: 'PGP', board: '2026-08-27T01:42:00Z', arrive: '2026-08-27T01:51:30Z', located: true };
  await updateTrip(env, 'u1', { plans: { [FIRST]: plan, other: plan }, basis: { [FIRST]: 0, other: 0 } }, FROZEN_NOW);
  const to = { svc: 'D2', stop: 'PGP', board: '2026-08-27T01:50:00Z' };
  const day = await updateTrip(env, 'u1', { steps: { [FIRST]: to } }, FROZEN_NOW);
  assert.deepEqual(day.steps, { [FIRST]: { ...to, selected: true } });
  assert.deepEqual(Object.keys(day.plans), ['other']);
  await updateTrip(env, 'u2', { steps: { [FIRST]: to } }, FROZEN_NOW);
  assert.deepEqual(
    (await loadDay(env, 'u2', FROZEN_NOW)).steps,
    { [FIRST]: { ...to, selected: true } },
    'only steps today is still a day to load',
  );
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

test('choosing a bus to a room keeps its destination and the onward walk separate from the stop', async () => {
  const { phone, next, step } = await setup();
  const room = await next(phone, '?to=COM1-02-01');
  const later = room.card.alternatives.find((row) => !row.times.earlier);
  const chosen = await (await step(phone, room.card.step.trip, room.card.step.later)).json();
  assert.deepEqual(chosen.dest, room.dest);
  assert.equal(chosen.card.journey.arrive, later.times.arrive);
  assert.equal((await next(phone, '?to=COM1-02-01')).leave.board, chosen.leave.board);
  assert.equal((await next(phone, '?to=COM3')).card.step.moved, false);
});

test('a late bus keeps its chosen leave time and reminder when the earlier bus goes', async () => {
  const buses = (minutes) => [{ name: 'D2', arrivalTime: String(minutes), nextArrivalTime: String(minutes + 15) }];
  const feed = { PGP: buses(7) };
  const { phone, next, step, clock, call } = await setup(PROFILE, feed);
  clock(CLASS_AT - 27 * MIN);
  const a = await next(phone);
  const b = await (await step(phone, FIRST, a.card.step.later)).json();
  assert.equal(b.leave.at, '2026-08-27T01:49:40Z');
  assert.ok(b.card.remindAt);
  feed.PGP = buses(4);
  clock(CLASS_AT - 24 * MIN);
  const c = await next(phone);
  assert.equal(c.leave.board, b.leave.board);
  assert.equal(c.leave.at, b.leave.at);
  assert.equal(c.card.remindAt, b.card.remindAt);
  const day = await (await call('/api/me/day', { token: phone })).json();
  assert.equal(day.items[0].leave.at, b.leave.at);
});

test('a full set of choices refuses a new trip explicitly and makes room when a bus passes', async () => {
  const { phone, step, next, env, clock } = await setup();
  const user = env.DB._db.prepare('SELECT id FROM users').get().id;
  const { later } = (await next(phone)).card.step;
  const steps = Object.fromEntries(
    Array.from({ length: STEP.maxTrips }, (_, i) => [`to:stop${i}`, { ...later, board: new Date(T + (i + 1) * MIN).toISOString() }]),
  );
  await updateTrip(env, user, { steps }, T);
  const full = await step(phone, FIRST, later);
  assert.equal(full.status, 409);
  clock(T + MIN);
  const current = (await next(phone)).card.step.later;
  const chosen = await step(phone, FIRST, current);
  assert.equal(chosen.status, 200);
  assert.equal((await chosen.json()).leave.board, current.board);
  const day = await loadDay(env, user, T + MIN);
  assert.equal(Object.keys(day.steps).length, STEP.maxTrips);
  assert.equal(day.steps['to:stop0'], undefined);
  assert.deepEqual(day.steps[FIRST], { ...current, selected: true });
});

test('the live headline uses the selected evening bus while the original one is still running', async () => {
  const { phone, next, step, clock } = await setup(
    { ...PROFILE, manual: [] },
    { COM3: [{ name: 'D2', arrivalTime: '7', nextArrivalTime: '9' }] },
  );
  clock(ms('2026-08-27T13:00:00Z'));
  const q = '?lat=1.292&lon=103.772';
  const first = await next(phone, q);
  const chosen = await (await step(phone, first.card.step.trip, first.card.step.later, 'later', q)).json();
  assert.equal(chosen.card.phase, 'due');
  assert.equal(chosen.card.journey.bus.board, '21:09');
  assert.equal(chosen.card.title, 'D2 · 21:09');
});

test('the comparison keeps the same departures when selecting a non-adjacent bus and returning', async () => {
  const { phone, next, clock, step } = await setup(PROFILE, {
    PGP: [
      { name: 'D2', arrivalTime: '9', nextArrivalTime: '21' },
      { name: 'R2', arrivalTime: '14', nextArrivalTime: '26' },
    ],
  });
  clock(T + 34 * MIN + 10_000);
  const query = '?previews=1';
  const first = await next(phone, query);
  const rows = (a) => a.card.step.options;
  const times = (a) => [a.card.journey.bus.board, ...rows(a).map((r) => r.times.bus.board)].sort();
  const before = times(first);
  assert.equal(first.card.phase, 'due');
  assert.ok(before.includes('09:55'), before.join(', '));
  assert.equal((await next(phone)).card.step.options, undefined);
  const choice = first.card.step.options.find((r) => r.times.bus.board === '09:55');
  assert.equal(choice.preview.journey.arrive, choice.times.arrive);
  assert.equal(choice.preview.late, true);
  const pick = async (target) => (await step(phone, FIRST, target, null, query)).json();
  const picked = await pick(choice.target);
  assert.equal(picked.card.phase, 'idle');
  assert.equal(picked.card.journey.boardAt, choice.preview.journey.boardAt);
  assert.deepEqual(times(picked), before);
  assert.deepEqual(times(await next(phone, query)), before);
  const best = rows(picked).filter((r) => r.times.recommended);
  assert.equal(best.length, 1);
  assert.equal(best[0].times.backup, true);
  assert.equal(best[0].times.bus.board, first.card.journey.bus.board);
  const middle = await pick(picked.card.step.earlier);
  assert.deepEqual(times(middle), before);
  assert.deepEqual(times(await pick(null)), before);
});

test('the first and last rows keep the same chronological list on a long timetable', async () => {
  const { phone, next, step } = await setup();
  const query = '?previews=1';
  const first = await next(phone, query);
  const choices = (a) => a.card.step.options;
  const boards = (a) => [a.card.journey.boardAt, ...choices(a).map((row) => row.target.board)].sort();
  const before = boards(first);
  for (const row of choices(first)) {
    const target = row.target;
    const picked = await (await step(phone, FIRST, target, null, query)).json();
    assert.deepEqual(boards(picked), before);
    assert.equal(picked.card.journey.boardAt, target.board);
    assert.equal(choices(picked).filter((r) => r.times.recommended).length, 1);
  }
});

test('the comparison includes the full run of eligible buses on each side', async () => {
  for (const suffix of ['', '&place=clb']) {
    const { phone, next, step } = await setup();
    const query = '?previews=1' + suffix;
    const first = await next(phone, query);
    for (const direction of ['earlier', 'later']) {
      let current = first;
      for (let i = 0; i < 50 && current.card.step[direction]; i++) {
        const target = current.card.step[direction];
        assert.ok(
          first.card.step.options.some((r) => r.target.board === target.board && r.target.svc === target.svc),
          target.board,
        );
        current = await (await step(phone, first.card.step.trip, target, null, query)).json();
      }
    }
  }
});

test('choosing the first bus after opening keeps the offered headway window', async () => {
  const { phone, next, clock, step } = await setup({ ...PROFILE, manual: [cls(465, 'UTOWN', 'G @ UTown')] }, {});
  clock(ms('2026-08-26T22:00:00Z'));
  const q = '?previews=1';
  const first = await next(phone, q);
  const list = (card) => [card.journey.bus.board, ...card.step.options.map((r) => r.times.bus.board)].sort();
  const row = first.card.step.options[0];
  const picked = await (await step(phone, first.card.step.trip, row.target, null, q)).json();
  assert.equal(picked.card.journey.arrive, row.times.arrive);
  assert.deepEqual(list(picked.card), list(first.card));
  assert.deepEqual(list((await next(phone, q)).card), list(first.card));
});

test('a favourite keeps the same estimated recommendation in the list', async () => {
  const { phone, next, step } = await setup(PROFILE, {});
  const q = '?previews=1&place=clb';
  const { card } = await next(phone, q);
  const picked = await (await step(phone, card.step.trip, card.step.later, null, q)).json();
  const best = picked.card.step.options.find((r) => r.times.recommended);
  assert.equal(best.times.bus.board, card.journey.bus.board);
  assert.equal(best.times.arrive, card.journey.arrive);
});

test('a retained departure keeps the catchable later buses within the class limit', async () => {
  const { phone, next, clock } = await setup();
  const q = '?previews=1';
  const first = await next(phone, q);
  let current;
  for (const delta of [-60, -1, 10, 40, 120, 240]) {
    clock(ms(first.leave.at) + delta * 1000);
    current = await next(phone, q);
  }
  assert.equal(current.card.phase, 'heading');
  assert.ok(current.card.step.options?.length > 1);
  for (const row of current.card.step.options) {
    assert.ok(!row.times.earlier && ms(row.leaveAt) > ms(current.asOf));
    assert.ok(ms(row.target.board) > ms(current.leave.board));
    assert.ok(!row.late || Number(row.times.slack.match(/\d+/)?.[0]) <= 20);
  }
});

async function runningFeed() {
  const feed = {};
  const { phone, next, step, clock } = await setup(PROFILE, feed);
  const at = (now) => {
    const arrivals = (name, offset, gap) => {
      const first = (((offset - (now - T) / 1000) % gap) + gap) % gap || gap;
      return { name, nextArrivals: [{ eta_s: first }, { eta_s: first + gap }] };
    };
    feed.PGP = [arrivals('D2', 240, 720), arrivals('R2', 400, 900)];
    clock(now);
  };
  return { phone, next, step, at };
}

test('an earlier choice keeps the next catchable bus and recommendation when heading out', async () => {
  const { phone, next, step, at } = await runningFeed();
  const q = '?previews=1';
  at(T);
  const first = await next(phone, q);
  const early = first.card.step.options.find((row) => row.times.bus.board === '09:16');
  const picked = await (await step(phone, FIRST, early.target, null, q)).json();
  at(ms(picked.leave.at) - 1000);
  const before = await next(phone, q);
  at(ms(picked.leave.at) + 5000);
  const after = await next(phone, q);
  assert.equal(after.card.phase, 'heading');
  assert.equal(after.card.journey.boardAt, picked.card.journey.boardAt);
  assert.equal(after.card.step.later.board, before.card.step.later.board);
  assert.equal(after.card.step.moved, true);
  const list = (a) => a.card.step.options.map((r) => [r.target.board, r.times.recommended]);
  assert.deepEqual(list(after), list(before));
  const caught = await (await step(phone, FIRST, after.card.step.later, null, q)).json();
  assert.equal(caught.card.journey.bus.board, '09:21');
});

test('a lapsed choice does not mark a different retained bus as selected', async () => {
  const { phone, next, step, at } = await runningFeed();
  const q = '?previews=1';
  at(T);
  const { card } = await next(phone, q);
  const early = card.step.options.find((row) => row.times.bus.board === '09:16');
  await step(phone, FIRST, early.target, null, q);
  let current;
  for (const minute of [0, 11, 16, 17, 20, 25, 30, 33, 35]) {
    at(T + minute * MIN + 5000);
    current = await next(phone, q);
  }
  assert.equal(current.card.phase, 'heading');
  assert.equal(current.card.journey.boardAt, new Date(T + 40 * MIN).toISOString().replace('.000Z', 'Z'));
  assert.equal(current.card.step.moved, false);
  assert.ok(current.card.step.options.every((row) => !row.times.recommended));
});

test('a rider choosing a bus at PGP can reopen and return to the recommendation while waiting', async () => {
  const { phone, next, step, at } = await runningFeed();
  const location = '?lat=1.2918&lon=103.7803';
  const q = location + '&previews=1';
  at(T + 20 * MIN);
  const first = await next(phone, q);
  const earlier = first.card.step.options.find((r) => r.times.bus.board === '09:40');
  const picked = await (await step(phone, FIRST, earlier.target, null, q)).json();
  assert.equal(picked.card.phase, 'waiting');
  assert.equal(picked.card.step?.moved, true);
  assert.equal((await next(phone, location)).card.step, null);
  const reopened = await next(phone, q);
  assert.equal(reopened.card.step.options.find((r) => r.times.recommended).times.bus.board, first.card.journey.bus.board);
  const reset = await (await step(phone, FIRST, null, null, q)).json();
  assert.equal(reset.card.journey.boardAt, first.card.journey.boardAt);
});

for (const expired of [false, true])
  test(`a full set of legacy records cannot block a choice or lose a saved fallback (expired: ${expired})`, async () => {
    const { phone, next, env, step } = await setup();
    const { later } = (await next(phone)).card.step;
    const user = env.DB._db.prepare('SELECT id FROM users').get().id;
    const legacy = { ...later, board: atMinute(expired ? -2 : 30) };
    const plan = { ...legacy, stopCode: legacy.stop, board: atMinute(40), leave: atMinute(35), arrive: atMinute(50) };
    await saveLegacyPlan(env, legacy, plan);
    const day = [...env.TRIPS.instances.values()][0].storage._map.get('day');
    for (let i = 1; i < STEP.maxTrips; i++) day.steps['to:stop' + i] = later;
    const res = await step(phone, 'place:clb', later);
    assert.equal(res.status, 200);
    const saved = await loadDay(env, user, T);
    assert.equal(saved.steps['place:clb'].selected, true);
    assert.deepEqual(saved.steps[FIRST], legacy);
    assert.deepEqual(saved.plans[FIRST], plan);
  });
