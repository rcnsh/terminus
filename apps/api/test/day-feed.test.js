import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeCtx, makeDurableObjects, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import worker from '../src/index.ts';
import { openSession } from '../src/accounts/accounts.ts';
import { FeedGate } from '../src/feeds/feedgate.ts';
import { Trip } from '../src/push/tripdo.ts';

const START = FROZEN_NOW + 50_000;
const bus = (name, first, then) => ({ name, arrivalTime: String(first), nextArrivalTime: String(then), passengers: 'low' });
const STOPS = {
  PGP: [bus('D2', 9, 19)],
  UTOWN: [bus('D1', 4, 14), bus('D2', 7, 17)],
  COM3: [bus('D1', 5, 15), bus('D2', 8, 18)],
};
const cls = (arriveByMin, to) => ({ day: 4, arriveByMin, endMin: arriveByMin + 45, to, label: to, venue: '' });
const THREE = [cls(600, 'UTOWN'), cls(720, 'COM3'), cls(840, 'KR-MRT')];
const FROM_HOME = ['PGP'];
const AFTER_CLASS = ['COM3', 'UTOWN'];
const EVERY_STOP = [...FROM_HOME, ...AFTER_CLASS].toSorted();

async function world({ gated = true, env: more = {}, ...feed } = {}) {
  const fetchImpl = makeFetch({ byStop: STOPS, ...feed });
  installGlobals(fetchImpl, START);
  const env = { ...makeEnv(), DB: makeD1(), ...(gated ? { FEED_GATE: makeDurableObjects(FeedGate) } : {}), ...more };
  env.TRIPS = makeDurableObjects(Trip, () => env);
  const account = async (id, profile) => {
    env.DB._db.prepare('INSERT INTO users (id, email, created, last_seen) VALUES (?, NULL, ?, ?)').run(id, START, START);
    env.DB._db.prepare('INSERT INTO profiles VALUES (?, ?, 1)').run(id, JSON.stringify({ home: { stops: ['PGP'] }, ...profile }));
    return `Bearer ${await openSession(env.DB, id, 'device', 'Phone', START)}`;
  };
  const ask = async (authorization, path, afterS = 0) => {
    Date.now = () => START + afterS * 1000;
    const from = fetchImpl.requests.length;
    const ctx = makeCtx();
    const res = await worker.fetch(new Request(`https://bus.example.test${path}`, { headers: { authorization } }), env, ctx);
    assert.equal(res.status, 200);
    const body = await res.json();
    await ctx.settle();
    await ctx.settle();
    await env.TRIPS.settle();
    const calls = fetchImpl.requests.slice(from);
    const asked = calls.map((r) => r.body?.busstopname ?? `lta ${new URL(r.url).searchParams.get('BusStopCode')}`).toSorted();
    return { body, asked };
  };
  return { env, account, ask, fetchImpl, student: await account('u', { manual: THREE }) };
}

const laterLeaves = (day) => day.items.filter((i) => i.kind === 'class' && i.status === 'later').map((i) => i.leave);

for (const gated of [true, false])
  test(`three classes left, 20 s on: the card and the next row ask NUS again, the later rows do not (${gated ? 'with' : 'without'} the gate)`, async () => {
    const { ask, student } = await world({ gated });
    assert.deepEqual((await ask(student, '/api/me/next')).asked, FROM_HOME);
    assert.deepEqual((await ask(student, '/api/me/day')).asked, AFTER_CLASS);
    assert.deepEqual((await ask(student, '/api/me/next', 20)).asked, FROM_HOME, 'the card is as fresh as ever');
    assert.deepEqual((await ask(student, '/api/me/day', 20)).asked, [], 'the next row shares the card’s, a later row takes the kept copy');
    assert.deepEqual((await ask(student, '/api/me/day', 75)).asked, FROM_HOME, 'alone, the next row asks for itself');
  });

test('a later row takes a copy under 120 s old, and asks NUS from then on', async () => {
  for (const [ageS, asked] of [
    [119, FROM_HOME],
    [120, EVERY_STOP],
    [130, EVERY_STOP],
  ]) {
    const { ask, student } = await world();
    await ask(student, '/api/me/day');
    assert.deepEqual((await ask(student, '/api/me/day', ageS)).asked, asked, `${ageS} s old`);
  }
});

test('the copy a later row takes may be another account’s, for the same stop', async () => {
  const { ask, account, student } = await world();
  const other = await account('v', { home: { stops: ['KR-MRT'] }, manual: [cls(615, 'UTOWN'), cls(735, 'KR-MRT')] });
  await ask(student, '/api/me/day');
  const { asked } = await ask(other, '/api/me/day', 60);
  assert.ok(asked.length > 0, 'its own next row asks');
  assert.ok(!asked.includes('UTOWN'), `asked ${asked}`);
});

test('a later row from a kept copy counts from when NUS was asked, so its times are the same', async () => {
  const { ask, student } = await world();
  const first = laterLeaves((await ask(student, '/api/me/day')).body);
  const kept = laterLeaves((await ask(student, '/api/me/day', 60)).body);
  assert.equal(first.length, 2);
  assert.ok(first.every((l) => l.at && l.svc));
  assert.deepEqual(kept, first);
});

test('a stop the card asks about keeps the 15 s rule, whatever a later row took', async () => {
  const { ask, student } = await world();
  await ask(student, '/api/me/day');
  await ask(student, '/api/me/day', 60);
  assert.deepEqual((await ask(student, '/api/arrivals?stop=UTOWN', 60)).asked, ['UTOWN']);
});

test('public buses: a later row takes a kept copy of LTA’s times too', async () => {
  const { ask, account } = await world({ env: { LTA_ACCOUNT_KEY: 'test-account-key' } });
  const rider = await account('p', { manual: [cls(600, 'CLB'), cls(720, 'KR-MRT'), cls(840, 'UTOWN')], publicBuses: true });
  const first = (await ask(rider, '/api/me/day')).asked;
  const second = (await ask(rider, '/api/me/day', 60)).asked;
  const third = (await ask(rider, '/api/me/day', 130)).asked;
  const lta = (asked) => asked.filter((s) => s.startsWith('lta '));
  assert.ok(lta(first).length > 0);
  assert.deepEqual(lta(second), [], 'under 120 s they are not');
  assert.deepEqual(lta(third), lta(first), 'past 120 s they are asked for again');
});

test('with NUS down, a later row past 120 s is answered from the old copy, and the stop is left alone', async () => {
  const { ask, student, fetchImpl } = await world();
  await ask(student, '/api/me/day');
  globalThis.fetch = makeFetch({ proxyStatus: 503 });
  const down = globalThis.fetch;
  const { body } = await ask(student, '/api/me/day', 130);
  assert.ok(laterLeaves(body).every((l) => l.at));
  const tried = down.counts.shuttle;
  assert.ok(tried > 0);
  await ask(student, '/api/me/day', 150);
  assert.equal(down.counts.shuttle, tried, 'the breaker holds for every row');
  assert.equal(fetchImpl.counts.shuttle, FROM_HOME.length + AFTER_CLASS.length);
});

const AT_HOME = '?lat=1.291765&lon=103.780419&acc=5';
const BY_KR_MRT = '?lat=1.2950&lon=103.7846&acc=10';
const BY_KR_MRT_STOPS = ['KR-MRT', 'KR-MRT-OPP'];
const LATER_TODAY = [cls(630, 'UTOWN'), cls(750, 'COM3'), cls(870, 'KR-MRT')];
const nextLeave = (day) => day.items.find((i) => i.status === 'next').leave;

for (const first of ['Today', 'the card'])
  test(`a rider who moved: ${first} asks NUS about the stops there once, and the other takes the same copy`, async () => {
    const { ask, account } = await world();
    const rider = await account('m', { manual: LATER_TODAY });
    assert.deepEqual((await ask(rider, `/api/me/next${AT_HOME}`)).asked, ['PGP', 'PGPR'], 'the plan is kept from home');
    assert.deepEqual((await ask(rider, `/api/me/day${AT_HOME}`)).asked, AFTER_CLASS, 'the next row goes by the plan');
    assert.deepEqual((await ask(rider, `/api/me/day${AT_HOME}`, 150)).asked, AFTER_CLASS, 'and still does, alone, while the rider stays');
    const [one, other] = first === 'Today' ? ['day', 'next'] : ['next', 'day'];
    const moved = await ask(rider, `/api/me/${one}${BY_KR_MRT}`, 300);
    const same = await ask(rider, `/api/me/${other}${BY_KR_MRT}`, 300);
    assert.deepEqual(
      moved.asked.filter((s) => !AFTER_CLASS.includes(s)),
      BY_KR_MRT_STOPS,
    );
    assert.deepEqual(
      same.asked.filter((s) => !AFTER_CLASS.includes(s)),
      [],
      'no call of its own',
    );
    const [today, card] = first === 'Today' ? [moved.body, same.body] : [same.body, moved.body];
    assert.equal(card.leave.stopCode, 'KR-MRT');
    assert.deepEqual([nextLeave(today).svc, nextLeave(today).stopCode, nextLeave(today).at], [card.leave.svc, 'KR-MRT', card.leave.at]);
    const alone = await ask(rider, `/api/me/day${BY_KR_MRT}`, 375);
    assert.deepEqual(
      alone.asked.filter((s) => !AFTER_CLASS.includes(s)),
      [],
      'the card kept its plan from there: the next row goes by it',
    );
  });

for (const [lat, lon] of [
  [1.293619, 103.771475],
  [1.293669, 103.771671],
  [1.29349, 103.77203],
])
  test(`moving from CLB to AS5 (${lat}, ${lon}) changes the bus even with a similar walk to COM3`, async () => {
    const { ask, account } = await world();
    const rider = await account('m', { manual: [cls(630, 'KR-MRT'), cls(750, 'COM3'), cls(870, 'UTOWN')] });
    const clb = '?lat=1.296544&lon=103.772569&acc=5';
    const as5 = `?lat=${lat}&lon=${lon}&acc=5`;
    const first = (await ask(rider, `/api/me/next${clb}`)).body.leave;
    assert.deepEqual([first.svc, first.stopCode], ['D2', 'COM3']);
    await ask(rider, `/api/me/day${clb}`);
    assert.deepEqual((await ask(rider, `/api/me/day${clb}`, 75)).asked, []);
    const today = await ask(rider, `/api/me/day${as5}`, 300);
    const card = await ask(rider, `/api/me/next${as5}`, 300);
    const next = nextLeave(today.body);
    assert.deepEqual([card.body.leave.svc, card.body.leave.stopCode], ['A1', 'AS5']);
    assert.deepEqual([next.svc, next.stopCode, next.at], ['A1', 'AS5', card.body.leave.at]);
    assert.deepEqual(card.asked, [], 'the card shares the boards Today read');
    assert.deepEqual((await ask(rider, `/api/me/day${as5}`, 375)).asked, []);
  });

test('Today keeps the live choice when another stop already looked quicker at BIZ2', async () => {
  const { ask, account } = await world();
  const rider = await account('b', { manual: [cls(630, 'KR-MRT'), cls(750, 'COM3'), cls(870, 'UTOWN')] });
  const at = '?lat=1.293223&lon=103.775068&acc=5';
  const first = (await ask(rider, `/api/me/next${at}`)).body.leave;
  assert.deepEqual([first.svc, first.stopCode], ['D2', 'COM3']);
  await ask(rider, `/api/me/day${at}`);
  const today = await ask(rider, `/api/me/day${at}`, 75);
  assert.deepEqual(today.asked, []);
  assert.equal(nextLeave(today.body).at, first.at);
});

test('after moving closer to the same bus, Today reuses the new walk the card gave', async () => {
  const { ask, account } = await world();
  const rider = await account('w', { manual: [cls(630, 'KR-MRT'), cls(750, 'COM3'), cls(870, 'UTOWN')] });
  const biz = '?lat=1.293223&lon=103.775068&acc=5';
  const com = '?lat=1.294431&lon=103.775217&acc=5';
  const first = (await ask(rider, `/api/me/next${biz}`)).body.leave;
  const next = (await ask(rider, `/api/me/next${com}`, 90)).body.leave;
  assert.deepEqual([first.svc, first.stopCode], [next.svc, next.stopCode]);
  assert.ok(first.walkS > next.walkS);
  await ask(rider, `/api/me/day${com}`, 90);
  const today = await ask(rider, `/api/me/day${com}`, 165);
  assert.deepEqual(today.asked, []);
  assert.equal(nextLeave(today.body).at, next.at);
});

const toMrt = [cls(630, 'KR-MRT'), cls(750, 'COM3'), cls(870, 'UTOWN')];

for (const [from, to, stop] of [
  ['1.297127&lon=103.778822', '1.297127&lon=103.779047', 'S17'],
  ['1.298885&lon=103.774377', '1.297538&lon=103.774826', 'COM3'],
  ['1.291765&lon=103.780419', '1.29446&lon=103.780419', undefined],
])
  test(`Today follows the card when a move favours ${stop ?? 'walking all the way'}`, async () => {
    const { ask, account } = await world();
    const rider = await account('r', { manual: toMrt });
    const first = await ask(rider, `/api/me/next?lat=${from}&acc=5`);
    assert.ok(first.body.leave.svc);
    await ask(rider, `/api/me/day?lat=${from}&acc=5`);
    const today = await ask(rider, `/api/me/day?lat=${to}&acc=5`, 300);
    const card = await ask(rider, `/api/me/next?lat=${to}&acc=5`, 300);
    assert.equal(card.body.leave.stopCode, stop);
    assert.equal(nextLeave(today.body).at, card.body.leave.at);
    assert.equal(nextLeave(today.body).stopCode, stop);
    const again = await ask(rider, `/api/me/day?lat=${to}&acc=5`, 360);
    assert.equal(nextLeave(again.body).stopCode, stop);
  });

for (const at of ['?lat=1.294431&lon=103.775217&acc=5', '?lat=1.293827&lon=103.775142&acc=5'])
  test(`Today alone does not keep asking about the same bus after a move to ${at}`, async () => {
    const { ask, account } = await world();
    const rider = await account('r', { manual: toMrt });
    const first = await ask(rider, '/api/me/next?lat=1.293223&lon=103.775068&acc=5');
    const moved = await ask(rider, `/api/me/day${at}`, 60);
    assert.equal(nextLeave(moved.body).stopCode, first.body.leave.stopCode);
    for (const s of [120, 180, 240]) {
      const later = await ask(rider, `/api/me/day${at}`, s);
      assert.equal(nextLeave(later.body).walkS, nextLeave(moved.body).walkS);
      assert.ok(!later.asked.includes('BIZ2'));
    }
  });

test('Today alone reuses a new boarding stop until the card updates the trip', async () => {
  const { ask, account } = await world();
  const rider = await account('r', { manual: toMrt });
  const clb = '?lat=1.296544&lon=103.772569&acc=5';
  const as5 = '?lat=1.293619&lon=103.771475&acc=5';
  await ask(rider, `/api/me/next${clb}`);
  const moved = await ask(rider, `/api/me/day${as5}`, 300);
  assert.equal(nextLeave(moved.body).stopCode, 'AS5');
  const again = await ask(rider, `/api/me/day${as5}`, 360);
  assert.deepEqual(again.asked, []);
  assert.equal(nextLeave(again.body).stopCode, 'AS5');
  const back = await ask(rider, `/api/me/day${clb}`, 420);
  assert.equal(nextLeave(back.body).stopCode, 'COM3');
});

const location = ([lat, lon]) => `?lat=${lat}&lon=${lon}&acc=5`;

for (const [to, start, end, expected] of [
  ['KR-MRT', [1.2985, 103.7825], [1.2965, 103.7825], undefined],
  ['KR-MRT', [1.3005, 103.7835], [1.2995, 103.7845], undefined],
  ['COM3', [1.2955, 103.7825], [1.2955, 103.7815], undefined],
  ['COM3', [1.2905, 103.7715], [1.2905, 103.7725], undefined],
  ['KR-MRT', [1.2905, 103.7715], [1.2905, 103.7725], 'COM3'],
  ['KR-MRT', [1.3005, 103.7745], [1.3015, 103.7745], 'UTOWN'],
])
  test(`a similar walk to the original bus can still favour ${expected ?? 'walking'} to ${to} from ${end}`, async () => {
    const { ask, account } = await world();
    const rider = await account('r', { manual: [cls(630, to)] });
    const first = (await ask(rider, `/api/me/next${location(start)}`)).body.leave;
    assert.ok(first.svc);
    await ask(rider, `/api/me/day${location(start)}`);
    const today = nextLeave((await ask(rider, `/api/me/day${location(end)}`, 300)).body);
    const card = (await ask(rider, `/api/me/next${location(end)}`, 300)).body.leave;
    assert.equal(card.stopCode, expected);
    assert.deepEqual([today.svc, today.stopCode, today.at], [card.svc, card.stopCode, card.at]);
  });

for (const lat of [1.2925, 1.2965])
  test(`Today alone reuses the walk to KR MRT from ${lat} until the rider moves again`, async () => {
    const { ask, account } = await world();
    const rider = await account('r', { manual: toMrt });
    const start = location([lat, 103.7805]);
    const end = location([lat, 103.7825]);
    const first = (await ask(rider, `/api/me/next${start}`)).body.leave;
    assert.ok(first.svc);
    const walk = nextLeave((await ask(rider, `/api/me/day${end}`, 60)).body);
    assert.ok(!walk.svc);
    for (const s of [120, 180, 240, 300]) {
      const again = await ask(rider, `/api/me/day${end}`, s);
      assert.deepEqual(nextLeave(again.body), walk);
      assert.deepEqual(
        again.asked.filter((code) => !['COM3', 'KR-MRT', 'KR-MRT-OPP'].includes(code)),
        [],
      );
    }
    const back = nextLeave((await ask(rider, `/api/me/day${start}`, 360)).body);
    assert.equal(back.stopCode, first.stopCode);
  });

for (const [to, start, end, expected, seconds] of [
  ['KR-MRT', [1.2995, 103.7755], [1.2997, 103.7755], undefined, 300],
  ['UTOWN', [1.2975, 103.7775], [1.2977, 103.7777], 'UHALL', 0],
  ['KR-MRT', [1.2915, 103.7715], [1.2917, 103.7715], 'AS5', 300],
  ['COM3', [1.2935, 103.7845], [1.2935, 103.7843], undefined, 300],
  ['UTOWN', [1.2945, 103.7705], [1.2955, 103.7715], undefined, 300],
])
  test(`Today rechecks close alternatives to ${to} after moving to ${end}`, async () => {
    const { ask, account } = await world();
    const rider = await account('r', { manual: [cls(630, to)] });
    const first = (await ask(rider, `/api/me/next${location(start)}`)).body.leave;
    assert.ok(first.svc);
    await ask(rider, `/api/me/day${location(start)}`);
    const moved = nextLeave((await ask(rider, `/api/me/day${location(end)}`, seconds)).body);
    const card = (await ask(rider, `/api/me/next${location(end)}`, seconds)).body.leave;
    assert.equal(card.stopCode, expected);
    assert.deepEqual([moved.svc, moved.stopCode, moved.at], [card.svc, card.stopCode, card.at]);
  });

for (const [start, end, stop] of [
  [[1.2932, 103.7751], [1.2944, 103.7752], 'COM3'],
  [[1.2965, 103.7805], [1.2965, 103.7825], undefined],
])
  test(`a drifting fix after a move to ${end} does not repeat the same board reads`, async () => {
    const { ask, account } = await world();
    const rider = await account('r', { manual: [cls(630, 'KR-MRT')] });
    await ask(rider, `/api/me/next${location(start)}`);
    const first = await ask(rider, `/api/me/day${location(end)}`, 60);
    assert.ok(first.asked.length);
    assert.equal(nextLeave(first.body).stopCode, stop);
    const nearby = [end[0], end[1] + 0.0001];
    const drift = await ask(rider, `/api/me/day${location(nearby)}`, 120);
    assert.deepEqual(drift.asked, []);
    assert.equal(nextLeave(drift.body).stopCode, stop);
  });

for (const [to, start, end, nearby] of [
  ['CLB', [1.3018, 103.7771], [1.3019, 103.7772], [1.30195, 103.77719]],
  ['CLB', [1.3011, 103.7742], [1.3009, 103.7742], [1.30095, 103.77419]],
  ['KR-MRT', [1.2944, 103.7704], [1.2953, 103.7714], [1.29534, 103.77145]],
  ['LT27', [1.2927, 103.7846], [1.2927, 103.7848], [1.29275, 103.78477]],
  ['BIZ2', [1.2978, 103.781], [1.2977, 103.7811], [1.29765, 103.78115]],
])
  test(`a small drift near ${end} keeps the departure for ${to} without another lookup`, async () => {
    const { ask, account } = await world();
    const rider = await account('r', { manual: [cls(630, to)] });
    await ask(rider, `/api/me/next${location(start)}`);
    const first = nextLeave((await ask(rider, `/api/me/day${location(end)}`, 60)).body);
    assert.ok(first.svc);
    for (const [at, when] of [
      [nearby, 180],
      [end, 240],
    ]) {
      const again = await ask(rider, `/api/me/day${location(at)}`, when);
      assert.deepEqual(again.asked, []);
      const later = nextLeave(again.body);
      assert.deepEqual([later.svc, later.stopCode, later.at], [first.svc, first.stopCode, first.at]);
    }
  });

test('a second move changes the departure even when the same stops serve UHC', async () => {
  const { ask, account } = await world();
  const rider = await account('r', { manual: [cls(630, 'UHC')] });
  await ask(rider, `/api/me/next${location([1.3022, 103.774])}`);
  const first = nextLeave((await ask(rider, `/api/me/day${location([1.3024, 103.7739])}`, 60)).body);
  const end = location([1.3025, 103.7735]);
  const moved = nextLeave((await ask(rider, `/api/me/day${end}`, 120)).body);
  const card = (await ask(rider, `/api/me/next${end}`, 120)).body.leave;
  assert.notEqual(first.at, card.at);
  assert.deepEqual([moved.svc, moved.stopCode, moved.at], [card.svc, card.stopCode, card.at]);
});

test('Today reuses each stop’s route when a fix alternates across a boundary', async () => {
  const { ask, account } = await world();
  const rider = await account('r', { manual: [cls(630, 'UTOWN')] });
  await ask(rider, `/api/me/next${location([1.2963, 103.7742])}`);
  const it = location([1.2964, 103.774]);
  const yih = location([1.29639, 103.77405]);
  for (const [when, at, expected] of [
    [60, it, 'IT'],
    [180, yih, 'YIH-OPP'],
    [240, it, 'IT'],
    [300, yih, 'YIH-OPP'],
  ]) {
    const day = await ask(rider, `/api/me/day${at}`, when);
    assert.equal(nextLeave(day.body).stopCode, expected);
    if (when >= 240) assert.deepEqual(day.asked, []);
  }
});

test('a change to the other boarding options can change the bus to UHC', async () => {
  const { ask, account } = await world();
  const rider = await account('r', { manual: [cls(630, 'UHC')] });
  await ask(rider, `/api/me/next${location([1.2931, 103.7771])}`);
  await ask(rider, `/api/me/day${location([1.2933, 103.7772])}`, 60);
  const end = location([1.2938, 103.7775]);
  const moved = nextLeave((await ask(rider, `/api/me/day${end}`, 120)).body);
  const card = (await ask(rider, `/api/me/next${end}`, 120)).body.leave;
  assert.equal(card.stopCode, 'TCOMS-OPP');
  assert.equal(moved.stopCode, card.stopCode);
});

for (const [to, start, a, b] of [
  ['CLB', [1.30127, 103.77041], [1.30103, 103.77098], [1.30096, 103.77093]],
  ['UHC', [1.30094, 103.784], [1.30128, 103.78414], [1.30135, 103.78418]],
  ['CLB', [1.30014, 103.78192], [1.29959, 103.78169], [1.29966, 103.78175]],
  ['CLB', [1.30372, 103.77632], [1.30357, 103.77609], [1.30364, 103.77604]],
  ['CLB', [1.29163, 103.78422], [1.29219, 103.7848], [1.29217, 103.78474]],
  ['UHC', [1.29225, 103.77335], [1.29183, 103.77308], [1.29188, 103.77309]],
])
  test(`alternating fixes near ${a} keep one revised departure for ${to} until expiry`, async () => {
    const { ask, account } = await world();
    const rider = await account('r', { manual: [cls(630, to)] });
    await ask(rider, `/api/me/next${location(start)}`);
    const first = await ask(rider, `/api/me/day${location(a)}`, 60);
    assert.ok(first.asked.length);
    for (const [i, at] of [b, a, b, a].entries()) {
      const again = await ask(rider, `/api/me/day${location(at)}`, 120 + i * 60);
      assert.deepEqual(again.asked, []);
      assert.equal(nextLeave(again.body).at, nextLeave(first.body).at);
    }
    assert.ok((await ask(rider, `/api/me/day${location(b)}`, 361)).asked.length);
  });

test('a fix alternating just inside and outside a stop reuses both walks', async () => {
  const { ask, account } = await world();
  const rider = await account('r', { manual: [cls(630, 'S17')] });
  await ask(rider, `/api/me/next${location([1.29438, 103.78504])}`);
  const a = location([1.29494, 103.78445]);
  const b = location([1.29493, 103.7844]);
  for (const [i, at] of [a, b, a, b, a].entries()) {
    const again = await ask(rider, `/api/me/day${at}`, 60 * (i + 1));
    assert.equal(nextLeave(again.body).walkS, at === a ? 12 : 0);
    if (i >= 2) assert.deepEqual(again.asked, []);
  }
});

for (const [to, start, first, ...drift] of [
  ['CLB', [1.29861, 103.77716], [1.29818, 103.77664], [1.29818, 103.77686], [1.29838, 103.77664], [1.298, 103.7765]],
  ['S17', [1.29349, 103.7742], [1.29396, 103.77452], [1.29396, 103.77472], [1.29416, 103.77452], [1.2938, 103.7744]],
  ['COM3', [1.29594, 103.78073], [1.29614, 103.78059], [1.29614, 103.78079], [1.29634, 103.78059]],
])
  test(`drift across several locations with similar walks reuses the revised bus to ${to}`, async () => {
    const { ask, account } = await world();
    const rider = await account('r', { manual: [cls(630, to)] });
    await ask(rider, `/api/me/next${location(start)}`);
    const moved = await ask(rider, `/api/me/day${location(first)}`, 60);
    assert.ok(moved.asked.length);
    const bus = nextLeave(moved.body);
    assert.ok(bus.svc);
    for (const [i, at] of drift.entries()) {
      const again = await ask(rider, `/api/me/day${location(at)}`, 90 + i * 30);
      assert.deepEqual(again.asked, []);
      const later = nextLeave(again.body);
      assert.deepEqual([later.svc, later.stopCode, later.at], [bus.svc, bus.stopCode, bus.at]);
    }
  });
