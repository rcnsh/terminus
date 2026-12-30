import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeCtx, makeDurableObjects, makeEnv, makeFetch, makeKV } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import { cookieFor, phoneOn, send } from './_caller.mjs';
import {
  HOME_GRACE_MS,
  TRIP_TIMEOUT_MS,
  clearTrip,
  dayState,
  endOfDayMs,
  loadDay,
  missOnly,
  needsWatch,
  seenOnBus,
  sgtDate,
  updateTrip,
} from '../src/answer/trip.ts';
import { ASSUME_MS, DUE_MS, RIDE_GRACE_MS, WAIT_EARLY_MS } from '../src/answer/phase.ts';
import { liveActivityState } from '../src/push/apns.ts';
import { Trip } from '../src/push/tripdo.ts';
import { answerWake, loadWake } from '../src/answer/rider.ts';
import { answerFor, collectArrivals } from '../src/answer/answer.ts';
import { GRAPH } from '../src/answer/graph.ts';
import { indexGraph, rideStops } from '../src/answer/resolve.ts';
import { serviceEndsAt } from '../src/answer/hours.ts';
import { clockAt } from '../src/clock.ts';
import { onRide, onRideQuery, rideLength } from './_ride.mjs';
import { withoutMeasuredHeadways } from './_headways.mjs';

withoutMeasuredHeadways();

const THU = 4;
const FEED = {};
for (const code of ['PGP', 'PGPR', 'COM3', 'UTOWN', 'KR-MRT', 'CLB']) {
  FEED[code] = [
    { name: 'D2', arrivalTime: '4', nextArrivalTime: '14', passengers: 'low' },
    { name: 'R2', arrivalTime: '6', nextArrivalTime: '18', passengers: 'medium' },
  ];
}
const cls = (arriveByMin, to, label) => ({ day: THU, arriveByMin, endMin: arriveByMin + 60, to, label, venue: '' });
const PROFILE = { home: { stops: ['PGP'] }, manual: [cls(600, 'UTOWN', 'GEA1000 @ UTown'), cls(720, 'COM3', 'CS2030 @ COM1')] };
const FIRST = `${THU}:600:UTOWN`;
const SECOND = `${THU}:720:COM3`;

async function setup(profile = PROFILE, { trips = true, feed = FEED } = {}) {
  const fetchImpl = makeFetch({ byStop: feed });
  installGlobals(fetchImpl);
  const clock = (ms) => installGlobals(fetchImpl, ms);
  const TRIPS = makeDurableObjects(Trip, () => env);
  const env = { ...makeEnv(), DB: makeD1(), EMAIL: makeEmail(), EMAIL_FROM: 'x@example.test', ...(trips ? { TRIPS } : {}) };
  const call = (path, options) => send(env, path, options);
  const cookie = await cookieFor(env);
  assert.equal((await call('/api/me/profile', { method: 'PUT', cookie, body: profile })).status, 200);
  const pair = (name) => phoneOn(env, cookie, name);
  const phone = await pair('Pixel');
  const mac = await pair('MacBook');
  const next = async (token, q = '') => (await call(`/api/me/next${q}`, { token })).json();
  const signal = async (token, body) => call('/api/me/signal', { method: 'POST', token, body });
  return { env, call, cookie, phone, mac, next, signal, TRIPS, clock, fetchImpl };
}

const userOf = (env) => env.DB._db.prepare('SELECT id FROM users').get().id;
const stopAt = (code) => indexGraph(GRAPH).byCode.get(code);
const atStop = (code) => {
  const s = stopAt(code);
  return `?lat=${s.lat}&lon=${s.lon}&acc=5`;
};
const saveArrived = (t, key = FIRST) =>
  updateTrip(t.env, userOf(t.env), { items: [{ key, rec: { kind: 'arrived', at: Date.now() } }] }, Date.now());

async function seenRiding(t) {
  const first = await t.next(t.phone);
  t.clock(Date.parse(first.leave.at) - 60_000);
  const { leave } = await t.next(t.phone);
  t.clock(Date.parse(leave.board) + ASSUME_MS + 60_000);
  const off = leave.offCode ?? leave.toCode ?? 'UTOWN';
  const riding = await t.next(t.phone, onRideQuery(leave.svc, leave.stopCode, off, rideLength(leave.svc, leave.stopCode, off) - 300));
  assert.equal(riding.card.phase, 'riding');
  return { leave, riding };
}

test('a class trip starts idle, with only "Not going" and "Not on campus today" to offer', async () => {
  const { phone, next } = await setup();
  const a = await next(phone);
  assert.equal(a.card.phase, 'idle');
  assert.deepEqual(
    a.card.actions.map((x) => x.id),
    ['skipped', 'away'],
  );
  assert.equal(a.card.actions[0].trip, FIRST);
});

test("times follow the account's 12- or 24-hour choice on every device, else each request's", async () => {
  const { call, cookie, phone, next } = await setup();
  const auto24 = await next(phone);
  const auto12 = await next(phone, '?h12=1');
  assert.equal(auto24.card.h12, false);
  assert.match(auto24.card.leaveBy, /\b\d{2}:\d{2}$/);
  assert.equal(auto12.card.h12, true);
  assert.match(auto12.card.leaveBy, /\d:\d{2}\s[AP]M$/);
  assert.equal((await call('/api/me/profile', { method: 'PUT', cookie, body: { ...PROFILE, clock: '12' } })).status, 200);
  const chose12 = await next(phone);
  assert.equal(chose12.card.h12, true);
  assert.equal(chose12.card.leaveBy, auto12.card.leaveBy);
  assert.equal((await call('/api/me/profile', { method: 'PUT', cookie, body: { ...PROFILE, clock: '24' } })).status, 200);
  const chose24 = await next(phone, '?h12=1');
  assert.equal(chose24.card.h12, false);
  assert.equal(chose24.card.leaveBy, auto24.card.leaveBy);
  assert.equal((await call('/api/me/profile', { method: 'PUT', cookie, body: { ...PROFILE, clock: 'am/pm' } })).status, 400);
});

test('the phone seen on the bus puts the Mac on it too', async () => {
  const t = await setup();
  const { leave, riding: onPhone } = await seenRiding(t);
  assert.equal(onPhone.label, `On the ${leave.svc}`);
  assert.match(onPhone.card.line, new RegExp(`^On the ${leave.svc} · off at UTown `), 'the stop, not the class');
  assert.match(onPhone.detail, /^Off at UTown · /);
  const ride = onPhone.card.ride;
  assert.equal(ride.svc, leave.svc);
  assert.equal(ride.stops[0].code, leave.stopCode, 'the stops ridden, from where the bus was boarded');
  assert.equal(ride.stops.at(-1).code, 'UTOWN', 'to where you get off');
  assert.ok(ride.stops.length >= 2 && ride.stops.every((x) => x.name));
  assert.ok(Date.parse(ride.board) < Date.parse(ride.arrive));
  assert.deepEqual(onPhone.card.actions, [], 'nothing asks what happened next');

  const onMac = await t.next(t.mac);
  assert.equal(onMac.card.phase, 'riding');
  assert.equal(onMac.card.glance.startsWith('Off '), true);
  assert.equal(onMac.label, onPhone.label);
});

test('"Not going" drops the class for today on every device, and can be undone', async () => {
  const { phone, mac, next, signal } = await setup();
  const skipped = await (await signal(phone, { kind: 'skipped', trip: FIRST })).json();
  assert.equal(skipped.dest.label, 'CS2030 @ COM1', 'on to the next class');
  const undo = skipped.card.actions.find((x) => x.id === 'reset');
  assert.equal(undo.trip, FIRST);
  assert.equal(undo.label, 'Undo: going to GEA1000 @ UTown');
  assert.equal((await next(mac)).dest.label, 'CS2030 @ COM1');

  const back = await (await signal(mac, { kind: 'reset', trip: FIRST })).json();
  assert.equal(back.dest.label, 'GEA1000 @ UTown');
});

test('"Not going" is undone after its class has gone from the timetable, and only what was said is', async () => {
  const { call, cookie, phone, next, signal } = await setup();
  assert.equal((await signal(phone, { kind: 'skipped', trip: FIRST })).status, 200);
  const manual = PROFILE.manual.filter((c) => c.to !== 'UTOWN');
  assert.equal((await call('/api/me/profile', { method: 'PUT', cookie, body: { ...PROFILE, manual } })).status, 200);
  const undoes = (a) => a.card.actions.find((x) => x.id === 'reset')?.trip;
  assert.equal(undoes(await next(phone)), FIRST);
  assert.equal((await signal(phone, { kind: 'skipped', trip: FIRST })).status, 400, 'nothing new is said of it');
  const undone = await signal(phone, { kind: 'reset', trip: FIRST });
  assert.equal(undone.status, 200);
  assert.equal(undoes(await undone.json()), undefined);
  for (const trip of [FIRST, 'constructor']) assert.equal((await signal(phone, { kind: 'reset', trip })).status, 400);
});

test('at the class early: you are there until it starts, then the plan moves on to the next one', async () => {
  const { phone, next, clock } = await setup();
  const there = await next(phone, atStop('UTOWN'));
  assert.equal(there.label, "You're there");
  assert.equal(there.dest.label, 'GEA1000 @ UTown');
  clock(FROZEN_NOW + 65 * 60_000);
  assert.equal((await next(phone)).dest.label, 'CS2030 @ COM1');
});

test('a location at the class counts as arrived; the location itself is not kept', async () => {
  const profile = { home: { stops: ['PGP'] }, manual: [cls(600, 'COM3', 'CS2030 @ COM1'), cls(720, 'UTOWN', 'GEA1000 @ UTown')] };
  const { phone, next, TRIPS } = await setup(profile);
  assert.equal((await next(phone, atStop('COM3'))).card.phase, 'arrived');
  const stored = JSON.stringify([...TRIPS.instances.values()].map((i) => [...i.storage._map.values()]));
  assert.match(stored, /"arrived"/);
  assert.doesNotMatch(stored, /103\.77|1\.294/, 'no coordinates in the trip state');
});

const IN_LT11_88M_FROM_VENTUS = 'lat=1.29546&lon=103.7714';

test('sitting in the lecture theatre counts as there, though its stop is 90 m away, further than at the stop reaches', async () => {
  const profile = { home: { stops: ['PGP'] }, manual: [{ ...cls(600, 'LT13-OPP', 'EC1101E @ LT11'), venue: 'LT11' }] };
  const { phone, next, clock } = await setup(profile);
  clock(FROZEN_NOW + 50 * 60_000);
  const rough = await next(phone, `?${IN_LT11_88M_FROM_VENTUS}&acc=600`);
  assert.notEqual(rough.arrived, true, 'a fix 600 m out is no location');
  assert.notEqual(rough.card.phase, 'arrived');
  const there = await next(phone, `?${IN_LT11_88M_FROM_VENTUS}`);
  assert.equal(there.arrived, true);
  assert.equal(there.card.phase, 'arrived');
  assert.equal(there.dest.label, 'EC1101E @ LT11');
  assert.equal((await next(phone)).card.phase, 'arrived', 'seen there once, every device says so');
  assert.equal((await next(phone, `?to=LT11&${IN_LT11_88M_FROM_VENTUS}`)).arrived, true, 'the same place asked for by code');
});

test('on the bus to a room a walk from its stop, the time is when to get off, and the walk counts once', async () => {
  const profile = { home: { stops: ['PGP'] }, manual: [{ ...cls(600, 'UTOWN', 'GEA1000 @ ERC'), venue: 'ERC-SR10' }] };
  const t = await setup(profile);
  const { leave, riding } = await seenRiding(t);
  const roomAt = Date.parse(leave.arrive);
  const offAt = Date.parse(riding.card.ride.arrive);
  assert.ok(roomAt - offAt >= 60_000, 'the room is a walk on from the stop');
  assert.equal(Date.parse(riding.timing.reachAt), roomAt, 'at the room when the leave-by said');
  const [row] = (await (await t.call('/api/me/day', { token: t.phone })).json()).items;
  assert.equal(row.onBus.arrive, riding.card.ride.arrive);
  assert.equal(offAt, Date.parse(leave.board) + leave.rideS * 1000);
  t.clock(offAt + 60_000);
  const walking = await t.next(t.phone);
  assert.deepEqual([walking.card.phase, walking.detail, walking.timing], ['riding', 'Off at UTown', null], 'not the next bus’s time');
  t.clock(roomAt + RIDE_GRACE_MS - 1000);
  assert.equal((await t.next(t.phone)).card.gone, false, 'the grace starts once the walk is done');
});

test('on a trip that changes buses to a room a walk on, the walk counts once, at the change and on the second bus', async () => {
  const profile = { home: { stops: ['PGP'] }, manual: [{ ...cls(615, 'UTOWN', 'GEA1000 @ ERC'), venue: 'ERC-SR10' }] };
  const t = await setup(profile, { feed: {} });
  const time = (min) => new Date(FROZEN_NOW + min * 60_000).toISOString().replace('.000Z', 'Z');
  const change = { svc: 'P', stop: 'Kent Vale', stopCode: 'KV', board: time(35), arrive: time(54), alightCode: 'UTOWN', rideS: 900 };
  const first = { svc: 'K', stop: 'PGP', stopCode: 'PGP', leave: time(28), board: time(30), arrive: time(33), alightCode: 'KV' };
  const key = `${THU}:615:UTOWN`;
  const plans = { [key]: { ...first, change, seen: true, walkOnS: 240 } };
  await updateTrip(t.env, userOf(t.env), { plans, basis: { [key]: 0 } }, FROZEN_NOW);
  const reached = [];
  for (const [min, phase] of [
    [34, 'waiting'],
    [40, 'riding'],
  ]) {
    t.clock(FROZEN_NOW + min * 60_000);
    const { card, arriveAt, timing } = await t.next(t.phone);
    assert.deepEqual([card.phase, arriveAt], [phase, time(50)]);
    if (phase === 'waiting') assert.ok(card.line.endsWith(timing.text.replace('Arrive', 'arrive')), `${card.line} / ${timing.text}`);
    reached.push(Date.parse(timing.reachAt) - Date.parse(arriveAt));
  }
  assert.ok(reached[0] > 0 && reached[0] < 300_000);
  assert.equal(reached[0], reached[1]);
});

test('a second bus told as missed and then caught keeps the walk to the room', async () => {
  const profile = { home: { stops: ['PGP'] }, manual: [{ ...cls(615, 'UTOWN', 'GEA1000 @ ERC'), venue: 'ERC-SR10' }] };
  const feed = {};
  const t = await setup(profile, { feed });
  const time = (min) => new Date(FROZEN_NOW + min * 60_000).toISOString().replace('.000Z', 'Z');
  const change = { svc: 'P', stop: 'Kent Vale', stopCode: 'KV', board: time(35), arrive: time(54), alightCode: 'UTOWN', rideS: 900 };
  const first = { svc: 'K', stop: 'PGP', stopCode: 'PGP', leave: time(28), board: time(30), arrive: time(33), alightCode: 'KV' };
  const key = `${THU}:615:UTOWN`;
  const plans = { [key]: { ...first, change, seen: true, walkOnS: 240 } };
  await updateTrip(t.env, userOf(t.env), { plans, basis: { [key]: 0 } }, FROZEN_NOW);
  t.clock(FROZEN_NOW + 38 * 60_000);
  assert.equal((await t.next(t.phone, atStop('KV'))).card.phase, 'missed');
  t.clock(FROZEN_NOW + 43 * 60_000);
  const { card, arriveAt } = await t.next(t.phone, onRideQuery('P', 'KV', 'BG-MRT', rideLength('P', 'KV', 'BG-MRT') - 100));
  assert.equal(card.phase, 'riding');
  assert.ok(arriveAt >= time(50) && arriveAt <= time(55), arriveAt);
  feed.UTOWN = [{ name: 'P', arrivalTime: '8' }];
  t.clock(Date.parse(arriveAt) + 60_000);
  const walking = await t.next(t.phone);
  assert.deepEqual([walking.card.phase, walking.detail], ['riding', 'Off at UTown']);
  assert.equal((await (await t.call('/api/me/day', { token: t.phone })).json()).items[0].onBus.arrive, null);
});

test('/api/me/signal: needs the Durable Object, a known kind, and a trip', async () => {
  const noTrips = await setup(PROFILE, { trips: false });
  assert.equal((await noTrips.signal(noTrips.phone, { kind: 'skipped' })).status, 503);
  const { phone, signal } = await setup();
  for (const kind of ['teleported', 'boarded', 'missed', 'left', 'arrived', 'location']) {
    const res = await signal(phone, { kind, trip: FIRST });
    assert.deepEqual([res.status, await res.json()], [400, { error: 'kind is one of skipped, reset, away, back' }], kind);
  }
  const free = await setup({ home: { stops: ['PGP'] } });
  assert.equal((await free.signal(free.phone, { kind: 'skipped' })).status, 409, 'nothing to skip today');
});

test('/api/me/next without any classes today never wakes a Durable Object', async () => {
  const { phone, next, TRIPS } = await setup({ home: { stops: ['PGP'] } });
  const a = await next(phone);
  assert.equal(a.mode, 'free');
  assert.equal(TRIPS.instances.size, 0);
});

test("the day's signals are deleted at the end of the day, and yesterday's never count", async () => {
  const { env, phone, next, signal, TRIPS, clock } = await setup();
  await signal(phone, { kind: 'skipped', trip: FIRST });
  const [alarm] = [...TRIPS.alarms.values()];
  assert.equal(alarm, endOfDayMs(FROZEN_NOW));
  const inst = [...TRIPS.instances.values()][0];
  await inst.storage.put('day', { date: '2026-08-26', trips: { [FIRST]: { kind: 'skipped', at: 0 } } });
  env.DB._db.exec("UPDATE trip_days SET date = '2026-08-26'");
  assert.equal((await next(phone)).dest.label, 'GEA1000 @ UTown', 'a signal stored for yesterday is ignored');
  clock(endOfDayMs(FROZEN_NOW));
  await TRIPS.fireAlarms();
  assert.equal(inst.storage._map.size, 0);
});

test('/api/me/day: each class with where you set off, the leave-by, and the trip home', async () => {
  const t = await setup({ ...PROFILE, gapHours: 0.5 });
  const { phone, call, signal } = t;
  let day = await (await call('/api/me/day', { token: phone })).json();
  assert.equal(day.date, sgtDate(FROZEN_NOW));
  assert.deepEqual(
    day.items.map((i) => [i.kind, i.status]),
    [
      ['class', 'next'],
      ['home', 'later'],
      ['class', 'later'],
      ['home', 'later'],
    ],
  );
  const [first, gap, second] = day.items;
  assert.equal(first.from, 'PGP');
  assert.ok(first.leave?.at, 'a leave-by for the next class');
  assert.equal(gap.startsAt, '2026-08-27T03:00:00Z', 'home after the first class ends');
  assert.equal(second.from, 'PGP', 'back from home after a long gap');
  assert.ok(second.leave?.at, 'a leave-by hours ahead too');
  assert.equal(second.leave.estimated, second.leave.svc !== null, 'by bus hours ahead is an estimate; on foot it is exact');

  const { leave } = await seenRiding(t);
  day = await (await call('/api/me/day', { token: phone })).json();
  assert.equal(day.items[0].leave, undefined, 'on the bus, no leave-by that has passed');
  assert.equal(day.items[0].onBus.svc, leave.svc);
  assert.ok(day.items[0].onBus.off, 'where to get off');
  assert.equal(day.items[2].onBus, undefined, 'only the trip you are on');

  await signal(phone, { kind: 'skipped', trip: FIRST });
  day = await (await call('/api/me/day', { token: phone })).json();
  assert.equal(
    day.items.some((i) => i.key === FIRST),
    false,
    'taken off today: not listed',
  );
});

test('/api/me/day: says the language it is written in, which the account chooses over the device, even before an app’s switch is saved', async () => {
  const { phone, call } = await setup({ ...PROFILE, lang: 'zh' });
  const zh = await call('/api/me/day', { token: phone, headers: { 'accept-language': 'en' } });
  assert.equal(zh.headers.get('content-language'), 'zh-Hans', 'asked in English, the account says Chinese');
  assert.match((await zh.json()).items.find((i) => i.kind === 'home').title, /回家/);

  const { phone: other, call: ask } = await setup();
  const en = await ask('/api/me/day', { token: other, headers: { 'accept-language': 'zh-CN' } });
  assert.equal(en.headers.get('content-language'), 'zh-Hans', 'auto: the device decides');
  const plain = await ask('/api/me/day', { token: other });
  assert.equal(plain.headers.get('content-language'), 'en');
});

test('/api/me/day: the next class planned from where the device is, as the card plans it', async () => {
  const { phone, call, next } = await setup();
  const nearKrMrt = '?lat=1.2950&lon=103.7846';
  const located = await (await call(`/api/me/day${nearKrMrt}`, { token: phone })).json();
  const unlocated = await (await call('/api/me/day', { token: phone })).json();
  const card = await next(phone, nearKrMrt);
  assert.equal(card.leave.stop, located.items[0].leave.stop);
  assert.equal(card.leave.at, located.items[0].leave.at, 'Today says the leave-by the card does');
  assert.notEqual(unlocated.items[0].leave.stop, located.items[0].leave.stop, 'without a location, from the home stop');
  assert.deepEqual(
    located.items.at(-2).leave,
    unlocated.items.at(-2).leave,
    'only the next class: a later one is from wherever you will be',
  );
});

for (const first of ['Today', 'the card'])
  test(`a plan saved at home, then asked by KR MRT: Today and the card name the same bus, ${first} asked first`, async () => {
    const t = await setup();
    const home = await t.next(t.phone, atStop('PGP'));
    const saved = (await loadDay(t.env, userOf(t.env), Date.now())).plans[FIRST];
    assert.deepEqual([saved.svc, saved.stopCode, saved.located], [home.leave.svc, 'PGP', true]);
    t.clock(FROZEN_NOW + 5 * 60_000);
    const byKrMrt = '?lat=1.2950&lon=103.7846&acc=10';
    const row = async () => (await (await t.call(`/api/me/day${byKrMrt}`, { token: t.phone })).json()).items[0];
    const card = () => t.next(t.phone, byKrMrt);
    const asked = { today: null, now: null };
    if (first === 'Today') asked.today = await row();
    asked.now = await card();
    asked.today ??= await row();
    const { today, now } = asked;
    assert.notEqual(now.leave.stopCode, 'PGP', 'the rider moved: the card plans from where they are');
    assert.deepEqual(
      [today.leave.svc, today.leave.stopCode, today.leave.at],
      [now.leave.svc, now.leave.stopCode, now.leave.at],
      'Today names the card’s bus',
    );
  });

test('/api/me/day: with no home stop, the next class is planned from where the device is', async () => {
  const { phone, call, next } = await setup({ manual: PROFILE.manual });
  const unlocated = await (await call('/api/me/day', { token: phone })).json();
  assert.equal(unlocated.items[0].leave, undefined, 'nowhere to start from');
  const nearKrMrt = '?lat=1.2950&lon=103.7846';
  const day = await (await call(`/api/me/day${nearKrMrt}`, { token: phone })).json();
  const card = await next(phone, nearKrMrt);
  assert.ok(card.leave.at);
  assert.equal(day.items[0].leave?.at, card.leave.at);
  assert.match(day.items[0].line, /^Leave by /);
});

test('/api/me/day: a later class’s timing is by its own leave-by, the next one’s by leaving now', async () => {
  const { phone, call, next } = await setup();
  const day = await (await call('/api/me/day', { token: phone })).json();
  const later = day.items.find((i) => i.key === SECOND);
  assert.equal(later.status, 'later');
  assert.equal(later.timing.reachAt, later.leave.arrive);
  assert.notEqual(later.timing.status, 'late');
  assert.deepEqual(day.items[0].timing, (await next(phone)).timing);
});

test('/api/me/day: on the bus, the arrival is the card’s, marked as an estimate, with no board to read for it', async () => {
  const t = await setup({ ...PROFILE, manual: [PROFILE.manual[0]] });
  const { riding } = await seenRiding(t);
  t.clock(Date.now() + 2 * 60_000);
  const from = t.fetchImpl.requests.length;
  const [row] = (await (await t.call('/api/me/day', { token: t.phone })).json()).items;
  assert.equal(t.fetchImpl.requests.length, from);
  assert.equal(riding.card.ride.estimated, true);
  assert.deepEqual([row.onBus.arrive, row.onBus.estimated], [riding.card.ride.arrive, true]);
  assert.match(row.line, / · arrive ~\d\d:\d\d$/);
});

test('/api/me/day: once the ride’s arrival has passed, the row says only where to get off', async () => {
  const t = await setup();
  const { riding } = await seenRiding(t);
  t.clock(Date.parse(riding.card.ride.arrive) + 60_000);
  const [row] = (await (await t.call('/api/me/day', { token: t.phone })).json()).items;
  assert.deepEqual(row.onBus, { svc: riding.card.ride.svc, off: 'UTown', arrive: null, estimated: true });
});

test('/api/me/day: on a trip that changes buses, the row is about the bus the card is about, and asks for no board', async () => {
  const t = await setup({ ...PROFILE, manual: [cls(615, 'UTOWN', 'GEA1000 @ UTown')] }, { feed: {} });
  const time = (min) => new Date(FROZEN_NOW + min * 60_000).toISOString();
  const change = { svc: 'P', stop: 'Kent Vale', stopCode: 'KV', board: time(35), arrive: time(50), alightCode: 'UTOWN', rideS: 900 };
  const plan = { svc: 'K', stop: 'PGP', stopCode: 'PGP', board: time(10), arrive: time(25), alightCode: 'KV', change, seen: true };
  const key = `${THU}:615:UTOWN`;
  await updateTrip(t.env, userOf(t.env), { plans: { [key]: plan }, basis: { [key]: 0 } }, FROZEN_NOW);
  const at = async (min) => {
    t.clock(FROZEN_NOW + min * 60_000);
    const from = t.fetchImpl.requests.length;
    const [row] = (await (await t.call('/api/me/day', { token: t.phone })).json()).items;
    assert.equal(t.fetchImpl.requests.length, from);
    return { row, card: await t.next(t.phone) };
  };
  const first = await at(20);
  assert.equal(first.row.onBus.svc, 'K');
  assert.equal(first.row.onBus.arrive, first.card.card.ride.arrive);
  const between = await at(30);
  assert.equal(between.card.card.phase, 'waiting');
  assert.equal(between.row.onBus, undefined);
  assert.equal(between.row.leave, undefined, 'no time for a client, offline too, to call a leave-by');
  assert.equal(between.row.line, 'P ~09:35 at Kent Vale');
  const second = await at(40);
  assert.equal(second.card.label, 'On the P');
  assert.equal(second.row.onBus.svc, 'P');
  assert.equal(second.row.onBus.arrive, second.card.card.ride.arrive);
  const still = atStop('KV');
  t.clock(FROZEN_NOW + 39 * 60_000);
  const missed = await t.next(t.phone, still);
  assert.deepEqual([missed.card.phase, missed.card.gone, missed.card.ride], ['missed', false, null]);
  assert.match(missed.card.line, /^Missed it · next \S+ ~?\d\d:\d\d/, 'the change, not the first bus it caught');
  const [row] = (await (await t.call(`/api/me/day${still}`, { token: t.phone })).json()).items;
  assert.equal(row.onBus, undefined);
  assert.ok(missed.leave.at);
  assert.deepEqual(
    [row.leave.svc, row.leave.board],
    [missed.leave.svc, missed.leave.board],
    'missed the change: the new way there, as on the card',
  );
  assert.ok(row.line);
});

async function atChange({ feed = {}, seen = true, change = {}, classAt = 615 } = {}) {
  const t = await setup({ ...PROFILE, manual: [cls(classAt, 'UTOWN', 'GEA1000 @ UTown')] }, { feed });
  const time = (min) => new Date(FROZEN_NOW + min * 60_000).toISOString().replace('.000Z', 'Z');
  const second = {
    svc: 'P',
    stop: 'Kent Vale',
    stopCode: 'KV',
    board: time(35),
    arrive: time(50),
    alightCode: 'UTOWN',
    rideS: 900,
    ...change,
  };
  const plan = {
    svc: 'K',
    stop: 'PGP',
    stopCode: 'PGP',
    leave: time(28),
    board: time(30),
    arrive: time(33),
    alightCode: 'KV',
    located: true,
    change: second,
    ...(seen ? { seen: true } : {}),
  };
  const key = `${THU}:${classAt}:UTOWN`;
  await updateTrip(t.env, userOf(t.env), { plans: { [key]: plan }, basis: { [key]: 0 } }, FROZEN_NOW);
  const goTo = (min) => t.clock(FROZEN_NOW + min * 60_000);
  const saved = async () => (await loadDay(t.env, userOf(t.env), Date.now())).plans?.[key];
  const row = async (q = '') => (await (await t.call(`/api/me/day${q}`, { token: t.phone })).json()).items[0];
  const pIn = (...minutes) => (feed.KV = [{ name: 'P', _etas: minutes.map((m) => ({ eta_s: m * 60 })) }]);
  return { ...t, time, goTo, saved, row, pIn, feed };
}

const northOfKv = () => {
  const s = stopAt('KV');
  return `?lat=${s.lat + 0.001}&lon=${s.lon}&acc=5`;
};

test('once the change is missed, no later request puts the rider on the missed bus: not without a location, nor walking off', async () => {
  for (const seen of [true, false]) {
    const t = await atChange({ seen });
    t.goTo(38);
    assert.equal((await t.next(t.phone, atStop('KV'))).card.phase, 'missed');
    const next = await t.saved();
    assert.ok(Date.parse(next.board) > Date.now(), 'the plan is the next bus');
    assert.deepEqual([next.missed.svc, next.missed.board, next.seen], ['P', t.time(35), undefined]);
    t.goTo(39);
    for (const [token, q] of [
      [t.phone, ''],
      [t.mac, ''],
      [t.phone, atStop('KV')],
      [t.phone, northOfKv()],
      [t.mac, ''],
    ]) {
      const { card } = await t.next(token, q);
      assert.deepEqual([card.phase, card.gone, card.ride], ['missed', false, null], q);
      assert.match(card.line, /^Missed it · next /);
      assert.equal((await t.row(q)).onBus, undefined);
    }
    const { leave } = await t.next(t.mac);
    assert.equal(leave.board, (await t.saved()).board, 'with no location, the next bus from the change, not one from home');
    assert.equal((await t.row()).leave.board, leave.board, 'Today names the same bus');
  }
});

test('with nothing to say the change was missed, the rider is taken to be on the second bus', async () => {
  const t = await atChange();
  t.goTo(39);
  for (const q of ['', northOfKv()]) {
    const { card } = await t.next(t.phone, q);
    assert.deepEqual([card.phase, card.ride.svc], ['riding', 'P']);
    assert.equal((await t.row(q)).onBus.svc, 'P');
  }
});

test('after a missed change the next bus is waited for, then ridden or gone, as any planned bus', async () => {
  const t = await atChange();
  t.feed.KV = [{ name: 'R1', arrivalTime: '7', nextArrivalTime: '60' }];
  t.goTo(38);
  const waiting = await t.next(t.phone, atStop('KV'));
  assert.deepEqual([waiting.card.phase, waiting.card.gone], ['waiting', false]);
  const { board } = await t.saved();
  assert.equal(board, t.time(45));
  assert.equal((await t.next(t.mac)).card.phase, 'waiting', 'no location: still at the stop it was last seen at, so no second alert');
  t.feed.KV = [];
  t.goTo(48.1);
  const gone = await t.next(t.mac);
  assert.equal(gone.card.gone, true);
  assert.match(gone.card.line, /^The 09:45 has left/, 'the bus waited for, not the first or the missed one');
  const road = onRideQuery('R1', 'KV', 'UTOWN', rideLength('R1', 'KV', 'UTOWN') - 50);
  const riding = await t.next(t.phone, road);
  assert.deepEqual([riding.card.phase, riding.card.ride.svc, riding.card.ride.board], ['riding', 'R1', t.time(45)]);
  assert.equal((await t.next(t.mac)).card.phase, 'riding');
  assert.equal((await t.row()).onBus.svc, 'R1');
});

test('after a missed change with no bus to follow, a request without a location still starts from the change', async () => {
  const t = await atChange();
  const day = new Date(FROZEN_NOW + 38 * 60_000);
  t.goTo(38);
  await t.next(t.phone, atStop('KV'));
  const { missed } = await t.saved();
  const key = `${THU}:615:UTOWN`;
  const rev = (await loadDay(t.env, userOf(t.env), Date.now())).revs[key];
  await updateTrip(t.env, userOf(t.env), { plans: { [key]: missOnly(missed) }, basis: { [key]: rev } }, day.getTime());
  t.goTo(39);
  const { card, leave } = await t.next(t.mac);
  assert.deepEqual([card.phase, card.ride, leave.stopCode], ['missed', null, 'KV']);
  assert.equal((await t.row()).leave.stopCode, 'KV');
});

test('a missed change that makes the rider late says so on the card and in Today, with or without a location', async () => {
  const t = await atChange({ classAt: 590 });
  t.feed.KV = [{ name: 'R1', arrivalTime: '10', nextArrivalTime: '60' }];
  t.goTo(38);
  assert.equal((await t.next(t.phone, atStop('KV'))).timing.status, 'late');
  for (const [token, q] of [
    [t.phone, atStop('KV')],
    [t.mac, ''],
  ]) {
    const { timing, card } = await t.next(token, q);
    const row = await t.row(q);
    assert.deepEqual([timing.status, row.timing.status, row.timing.text], ['late', 'late', timing.text]);
    assert.ok(card.line.endsWith(timing.text));
  }
});

test('a second bus that slips by seconds is kept at its latest time, for the card and Today', async () => {
  const t = await atChange();
  t.pIn(3.25);
  t.goTo(34);
  await t.next(t.phone, atStop('KV'));
  const first = t.fetchImpl.requests.length;
  t.feed.KV = [{ name: 'P', _etas: [{ eta_s: 164 }] }];
  t.goTo(35);
  const revised = await t.next(t.phone, atStop('KV'));
  const left = FROZEN_NOW + (37 * 60 + 44) * 1000;
  assert.equal(Date.parse(revised.departsAt), left);
  assert.ok(t.fetchImpl.requests.length > first);
  assert.equal(Date.parse((await t.saved()).change.live), left);
  t.feed.KV = [];
  t.goTo(38);
  assert.equal((await t.next(t.mac)).card.phase, 'waiting');
  assert.equal((await t.row()).line, 'P ~09:37 at Kent Vale');
  t.goTo(40.25);
  assert.equal((await t.next(t.phone, atStop('KV'))).card.phase, 'riding');
  assert.equal((await t.row(atStop('KV'))).onBus.svc, 'P');
  t.goTo(40.75);
  assert.equal((await t.next(t.phone, atStop('KV'))).card.phase, 'missed');
});

test('the next bus after a missed change follows the feed until it leaves, the same on the card and in Today', async () => {
  const t = await atChange({ classAt: 592 });
  const r1At = (min) => (t.feed.KV = [{ name: 'R1', _etas: [{ eta_s: min * 60 }, { eta_s: 60 * 60 }] }]);
  r1At(7);
  t.goTo(38);
  await t.next(t.phone, atStop('KV'));
  assert.equal((await t.saved()).board, t.time(45));
  for (const [min, eta, token, q] of [
    [39, 8, t.phone, atStop('KV')],
    [40, 4.5, t.phone, atStop('KV')],
    [41, 6, t.mac, ''],
  ]) {
    r1At(eta);
    t.goTo(min);
    const { leave, timing } = await t.next(token, q);
    const row = await t.row(q);
    assert.equal(leave.board, t.time(min + eta));
    assert.deepEqual([row.leave.board, row.timing.status, row.timing.text], [leave.board, timing.status, timing.text]);
  }
});

test('a miss on the way home with no bus to follow does not read as being home already', async () => {
  const t = await setup({ home: { stops: ['UTOWN'] }, manual: [cls(480, 'PGP', 'GEA1000 @ PGP')] }, { feed: {} });
  const time = (min) => new Date(FROZEN_NOW + min * 60_000).toISOString();
  const missed = { svc: 'P', stop: 'Kent Vale', stopCode: 'KV', board: time(55), arrive: time(75), alightCode: 'UTOWN', rideS: 1200 };
  const key = 'home:540';
  await updateTrip(t.env, userOf(t.env), { plans: { [key]: missOnly(missed) }, basis: { [key]: 0 } }, FROZEN_NOW);
  const { homeBy } = dayState(await loadDay(t.env, userOf(t.env), Date.now()), Date.now());
  assert.equal(homeBy.get(key), FROZEN_NOW + 135 * 60_000, 'an hour after the missed bus would have got there');
  t.clock(FROZEN_NOW + 100 * 60_000);
  const { arrived, card, label } = await t.next(t.mac);
  assert.notEqual(label, 'You’re home');
  assert.notEqual(arrived, true);
  assert.notEqual(card.phase, 'arrived');
  assert.notEqual(card.kind, 'rest');
});

test('on the second bus, the next one of its service in the feed is not one to wait for', async () => {
  const t = await atChange();
  t.pIn(1, 11);
  t.goTo(34);
  await t.next(t.phone, atStop('KV'));
  t.pIn(8);
  t.goTo(37);
  for (const [token, q] of [
    [t.phone, onRideQuery('P', 'KV', 'UTOWN', rideLength('P', 'KV', 'UTOWN') * 0.4)],
    [t.mac, ''],
  ])
    assert.equal((await t.next(token, q)).card.phase, 'riding');
});

test('a rider told of a miss, then seen along its road before the next bus is due, was on it after all', async () => {
  const t = await atChange();
  t.goTo(38);
  await t.next(t.phone, atStop('KV'));
  t.goTo(43);
  const road = onRideQuery('P', 'KV', 'BG-MRT', rideLength('P', 'KV', 'BG-MRT') - 100);
  const { card } = await t.next(t.phone, road);
  assert.deepEqual([card.phase, card.ride.svc], ['riding', 'P']);
  assert.ok(card.ride.board >= t.time(35) && card.ride.board <= t.time(40), card.ride.board);
  assert.equal((await t.next(t.mac)).card.phase, 'riding');
  assert.equal((await t.row()).onBus.svc, 'P');
  t.goTo(45);
  t.feed['BG-MRT'] = [{ name: 'P', arrivalTime: '4' }];
  assert.equal((await t.next(t.phone, atStop('BG-MRT'))).card.phase, 'riding', 'passing a stop where another is due is not a miss');
});

test('the bus after the missed one, caught early, arrives by how far along its road the rider is', async () => {
  const t = await atChange();
  t.goTo(38);
  await t.next(t.phone, atStop('KV'));
  t.goTo(46);
  const { card } = await t.next(t.phone, onRideQuery('P', 'KV', 'UTOWN', rideLength('P', 'KV', 'UTOWN') * 0.3));
  assert.equal(card.phase, 'riding');
  assert.ok(card.ride.arrive >= t.time(56) && card.ride.arrive <= t.time(58), card.ride.arrive);
});

test('waiting at another stop after a missed change, a request without a location still says waiting', async () => {
  const t = await atChange();
  t.goTo(38);
  await t.next(t.phone, atStop('KV'));
  t.feed.COM3 = [{ name: 'D1', arrivalTime: '7', nextArrivalTime: '60' }];
  t.goTo(41);
  const { card, leave } = await t.next(t.phone, atStop('COM3'));
  assert.deepEqual([card.phase, leave.stopCode], ['waiting', 'COM3']);
  const mac = await t.next(t.mac);
  assert.deepEqual([mac.card.phase, mac.leave.stopCode], ['waiting', 'COM3']);
  t.feed.COM3 = [{ name: 'D1', arrivalTime: '8', nextArrivalTime: '60' }];
  t.goTo(42);
  const moved = await t.next(t.mac);
  assert.deepEqual([moved.card.phase, moved.leave.board, moved.leave.stale], ['waiting', t.time(50), undefined], 'follows its feed');
  t.goTo(43);
  assert.equal((await t.next(t.mac)).card.phase, 'waiting', 'and is still known to be there once that is saved');
  t.feed.COM3 = [{ name: 'D1', arrivalTime: '9', nextArrivalTime: '60' }];
  t.goTo(54.5);
  const gone = await t.next(t.mac);
  assert.deepEqual([gone.card.gone, gone.stop.code], [true, 'COM3'], 'the next way is from there, not from the change');
});

test('a missed change is remembered through a legacy comparison, and once its next bus is out of reach', async () => {
  const t = await atChange();
  t.goTo(38);
  const { steps } = await t.next(t.phone, atStop('KV'));
  const { missed } = await t.saved();
  const { earlier, later } = steps;
  const to = earlier ?? later;
  const res = await t.call('/api/me/step', { method: 'POST', token: t.phone, body: { trip: `${THU}:615:UTOWN`, to } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).leave.stopCode, 'KV');
  assert.deepEqual((await t.saved()).missed, missed);
  assert.equal((await t.next(t.mac)).leave.stopCode, 'KV');
  const late = await atChange();
  late.feed.KV = [{ name: 'R1', arrivalTime: '12', nextArrivalTime: '60' }];
  late.goTo(38);
  await late.next(late.phone, atStop('KV'));
  late.goTo(49.5);
  await late.next(late.phone, onRideQuery('R1', 'KV', 'UTOWN', rideLength('R1', 'KV', 'UTOWN') - 100));
  assert.deepEqual((await late.saved()).missed, missed);
});

test('the last live time of the second bus is kept once the feed drops it, for the card and Today', async () => {
  for (const change of [{}, { estimated: true }]) {
    const t = await atChange({ change });
    t.pIn(3.75);
    t.goTo(34);
    const due = await t.next(t.phone, atStop('KV'));
    assert.deepEqual([due.card.phase, due.departsAt], ['waiting', t.time(37.75)]);
    assert.equal((await t.saved()).change.live, t.time(37.75));
    t.feed.KV = [];
    t.goTo(37);
    const asked = t.fetchImpl.requests.length;
    assert.equal((await t.row()).line, 'P ~09:37 at Kent Vale');
    assert.equal(t.fetchImpl.requests.length, asked, 'Today asks no board for it');
    assert.equal((await t.next(t.mac)).departsAt, t.time(37.75));
    t.goTo(38);
    assert.equal((await t.next(t.phone, atStop('KV'))).card.phase, 'waiting');
    t.goTo(38.5);
    const aboard = await t.next(t.phone, atStop('KV'));
    assert.deepEqual([aboard.card.phase, aboard.card.ride.arrive], ['riding', t.time(52.75)], 'just left: not missed');
    assert.equal((await t.row(atStop('KV'))).onBus.arrive, t.time(52.75));
    t.goTo(40.75);
    assert.equal((await t.next(t.phone, atStop('KV'))).card.phase, 'missed', 'three minutes after it really left');
  }
});

test('on the way home, a missed bus or change still warns that the last bus is near', async () => {
  const profile = { home: { stops: ['UTOWN'] }, manual: [cls(1260, 'PGP', 'GEA1000 @ PGP')] };
  const start = FROZEN_NOW + (22 * 60 + 35 - 9 * 60) * 60_000;
  const time = (min) => new Date(start + min * 60_000).toISOString();
  const single = { svc: 'D2', stop: 'PGP', stopCode: 'PGP', board: time(4), arrive: time(14), alightCode: 'UTOWN', leave: time(2) };
  const change = { svc: 'D2', stop: 'PGP', stopCode: 'PGP', board: time(4), arrive: time(14), alightCode: 'UTOWN', rideS: 600 };
  const two = {
    svc: 'K',
    stop: 'Kent Vale',
    stopCode: 'KV',
    board: time(-15),
    arrive: time(-2),
    alightCode: 'PGP',
    leave: time(-20),
    change,
    seen: true,
  };
  for (const [plan, phase] of [
    [single, 'missed'],
    [two, 'waiting'],
  ]) {
    const t = await setup(profile);
    await updateTrip(t.env, userOf(t.env), { plans: { 'home:1320': plan }, basis: { 'home:1320': 0 } }, start);
    t.clock(start + 4 * 60_000 + ASSUME_MS);
    const { card } = await t.next(t.phone, atStop('PGP'));
    assert.equal(card.phase, phase);
    assert.match(card.warning ?? '', /^Last D2 from PGP in \d+ min$/);
  }
});

test('once a bus known only by its headway is due, no device makes a leave-by of it, and a miss still says what is next', async () => {
  const t = await setup({ home: { stops: ['PGP'] }, manual: [cls(600, 'UTOWN', 'GEA1000 @ UTown')] }, { feed: {} });
  await saveArrived(t);
  t.clock(FROZEN_NOW + 121 * 60_000);
  const here = atStop('UTOWN');
  const { bus } = await t.next(t.phone, here);
  const board = Date.parse(bus.board);
  const due = clockAt(board);
  t.clock(board + 60_000);
  const mac = await t.next(t.mac);
  assert.deepEqual([mac.leave, mac.card.phase, mac.card.leaveBy], [null, 'idle', null]);
  const phone = await t.next(t.phone, here);
  assert.deepEqual([phone.leave, phone.card.phase, phone.bus.board], [null, 'waiting', bus.board]);
  assert.equal(phone.card.title, `${bus.svc} · ~${due}`);
  assert.equal(phone.card.line, `${bus.svc} ~${due} at UTown`);
  assert.equal(liveActivityState(phone).arriveAt, Date.parse(bus.arrive) / 1000);
  const { latest } = (await loadDay(t.env, userOf(t.env), Date.now())).plans['home:660'];
  assert.ok(Date.parse(latest) > board + 2 * 60_000, 'the time shown is the middle of its window');
  t.clock(Date.parse(latest) + ASSUME_MS - 1_000);
  assert.equal((await t.next(t.mac)).card.gone, false, 'it may still come');
  assert.equal((await t.next(t.phone, here)).card.phase, 'waiting');
  t.clock(Date.parse(latest) + ASSUME_MS);
  const missed = await t.next(t.phone, here);
  assert.equal(missed.card.phase, 'missed');
  assert.equal(missed.leave, null);
  assert.match(missed.card.line, /^Missed it · next \S+ ~\d\d:\d\d$/);
  const gone = await t.next(t.mac);
  assert.equal(gone.card.gone, true);
  assert.match(gone.card.line, new RegExp(`^The ${due} has left · next \\S+ ~\\d\\d:\\d\\d$`));
});

test('a trip home on a bus known only by its headway: waiting at the stop, a plan kept and the ride seen, with no time to leave by', async () => {
  const t = await setup({ home: { stops: ['PGP'] }, manual: [cls(600, 'UTOWN', 'GEA1000 @ UTown')] }, { feed: {} });
  await saveArrived(t);
  t.clock(FROZEN_NOW + 121 * 60_000);
  const here = atStop('UTOWN');
  const a = await t.next(t.phone, here);
  assert.equal(a.leave, null);
  assert.equal('boarding' in a, false);
  assert.equal(a.card.phase, 'waiting');
  assert.equal(a.card.leaveBy, `${a.bus.svc} at ~${clockAt(Date.parse(a.bus.board))}`);
  const live = liveActivityState(a);
  assert.deepEqual([live.leaveAt, live.arriveAt, live.estimated], [null, Date.parse(a.bus.arrive) / 1000, true]);
  const { plans } = await loadDay(t.env, userOf(t.env), Date.now());
  assert.equal(plans['home:660'].board, a.bus.board);
  assert.equal('leave' in plans['home:660'], false);
  const mac = await t.next(t.mac);
  assert.equal(mac.leave, null, 'nor is one made up from the plan on another device');
  const { svc, board, offCode, toCode } = a.bus;
  t.clock(Date.parse(board) + ASSUME_MS + 60_000);
  const off = offCode ?? toCode ?? 'PGP';
  const riding = await t.next(t.phone, onRideQuery(svc, 'UTOWN', off, rideLength(svc, 'UTOWN', off) - 300));
  assert.equal(riding.card.phase, 'riding');
  assert.equal(riding.card.ride.svc, a.bus.svc);
});

test('/api/me/day: anything not done yet can be taken off today, the trip home too, and put back', async () => {
  const t = await setup({ ...PROFILE, gapHours: 0.5 });
  const list = async () => (await (await t.call('/api/me/day', { token: t.phone })).json()).items;
  let items = await list();
  assert.deepEqual(
    items.map((i) => i.removable),
    [true, true, true, true],
  );
  const gap = items.find((i) => i.key.startsWith('gap-home:'));
  const home = items.find((i) => i.key.startsWith('home:'));

  await t.signal(t.phone, { kind: 'skipped', trip: gap.key });
  items = await list();
  assert.deepEqual(
    items.map((i) => i.kind),
    ['class', 'class', 'home'],
  );
  assert.equal(items[1].from, 'UTOWN', 'the gap’s trip home off: from the first class, not home');
  t.clock(FROZEN_NOW + 90 * 60_000);
  assert.equal((await t.next(t.phone)).dest.label, 'CS2030 @ COM1', 'the next class, not home');

  await t.signal(t.phone, { kind: 'skipped', trip: home.key });
  assert.deepEqual(
    (await list()).map((i) => i.kind),
    ['class', 'class'],
  );
  t.clock(FROZEN_NOW + 5 * 60 * 60_000);
  assert.notEqual((await t.next(t.phone)).dest?.label, 'Home', 'the last trip home off: nothing after the last class');

  await t.signal(t.phone, { kind: 'reset', trip: home.key });
  assert.equal((await list()).at(-1).kind, 'home', 'undo puts it back');
});

test('/api/me/day: a one-off trip later today can be taken off before it is the next trip, and put back', async () => {
  const t = await setup();
  assert.equal(
    (await t.call('/api/me/once', { method: 'POST', token: t.phone, body: { to: 'UTOWN', atMin: 1080, label: 'Dinner' } })).status,
    200,
  );
  const list = async () => (await (await t.call('/api/me/day', { token: t.phone })).json()).items;
  const once = (await list()).find((i) => i.label === 'Dinner');
  assert.equal(once.removable, true);
  assert.notEqual((await t.next(t.phone)).dest.label, 'Dinner', 'at 18:00 after both classes, the card is about the first class');

  const skipped = await (await t.signal(t.phone, { kind: 'skipped', trip: once.key })).json();
  assert.equal(skipped.card.actions.find((x) => x.id === 'reset').label, 'Undo: going to Dinner', 'named, though not the trip on the card');
  assert.equal(
    (await list()).some((i) => i.key === once.key),
    false,
    'taken off today',
  );
  assert.equal((await t.signal(t.phone, { kind: 'reset', trip: once.key })).status, 200);
  assert.equal(
    (await list()).some((i) => i.key === once.key),
    true,
    'put back',
  );
});

test('/api/me/day: what is done cannot be taken off', async () => {
  const t = await setup();
  await saveArrived(t);
  const items = (await (await t.call('/api/me/day', { token: t.phone })).json()).items;
  assert.equal(items.find((i) => i.key === FIRST).removable, false);
  assert.equal(items.find((i) => i.key === SECOND).removable, true);
});

test('/api/me/day on a free day says what is next', async () => {
  const { phone, call } = await setup({ home: { stops: ['PGP'] }, manual: [{ ...cls(600, 'COM3', 'CS2030 @ COM1'), day: 5 }] });
  const day = await (await call('/api/me/day', { token: phone })).json();
  assert.deepEqual(day.items, []);
  assert.equal(day.note, 'Next: CS2030 @ COM1, tomorrow 10:00');
});

test('on the bus only where a location shows it: on its road, further on than a walk since it left (the A2, PGP Foyer to Opp HSSML)', () => {
  const board = FROZEN_NOW;
  const a2 = {
    svc: 'A2',
    stop: 'PGP Foyer',
    stopCode: 'PGPR',
    alightCode: 'HSSML-OPP',
    board: new Date(board).toISOString(),
    arrive: new Date(board + 5 * 60_000).toISOString(),
  };
  const len = rideLength('A2', 'PGPR', 'HSSML-OPP');
  assert.ok(len > 800, 'a ride long enough to test');
  const at = (m) => onRide('A2', 'PGPR', 'HSSML-OPP', m);
  const seen = (p, ms) => seenOnBus(a2, p.lat, p.lon, board + ms);
  const pgpr = stopAt('PGPR');
  assert.equal(seen(pgpr, 3 * 60_000), false, 'still at the stop');
  assert.equal(seen(at(250), 3 * 60_000), false, 'on the road, but a walk away: may have missed it and set off on foot');
  assert.equal(seen(at(len - 100), 3 * 60_000), true, 'further on than anyone walks in 3 min');
  assert.equal(seen(at(len - 100), 8 * 60_000), false, 'but in 8 min a walk gets there too');
  const off = at(len - 100);
  assert.equal(seen({ lat: off.lat + 0.002, lon: off.lon }, 3 * 60_000), false, '200 m off the road');
  assert.equal(seenOnBus({ ...a2, paid: true }, off.lat, off.lon, board + 3 * 60_000), false, 'no road line for a public bus');
  assert.equal(seenOnBus({ ...a2, board: null }, off.lat, off.lon, board + 3 * 60_000), false);
});

test('a service with published hours ends at its window close, across midnight too', () => {
  const thu2230 = Date.UTC(2026, 7, 27, 14, 30);
  assert.equal(serviceEndsAt(GRAPH, 'K', thu2230), Date.UTC(2026, 7, 27, 15, 4));
  assert.equal(serviceEndsAt(GRAPH, 'K', Date.UTC(2026, 7, 27, 15, 30)), null, 'not running');
  assert.equal(serviceEndsAt(GRAPH, 'K', Date.UTC(2026, 7, 29, 10, 30)), Date.UTC(2026, 7, 29, 11, 4));
  assert.equal(serviceEndsAt(GRAPH, 'K', Date.UTC(2026, 7, 29, 11, 30)), null, 'Saturday: ended at 19:04');
  const late = { ...GRAPH, serviceHours: { D2: { weekday: ['19:00', '01:00'] } } };
  assert.equal(
    serviceEndsAt(late, 'D2', thu2230),
    Date.UTC(2026, 7, 27, 17, 0),
    'no real service runs past midnight; one that did ends at 01:00 tomorrow',
  );
  assert.equal(serviceEndsAt(late, 'X', thu2230), null, 'hours unknown');
});

test('with every class today skipped, the day is free and "next" is not a skipped class', async () => {
  const { phone, signal } = await setup();
  await signal(phone, { kind: 'skipped', trip: FIRST });
  const a = await (await signal(phone, { kind: 'skipped', trip: SECOND })).json();
  assert.equal(a.mode, 'free');
  assert.equal(a.label, 'No more classes today');
  assert.doesNotMatch(a.detail, /today/, 'the same classes next week, not today’s skipped ones');
  assert.match(a.detail, /Thu 3 Sep/);
  assert.equal(a.card.actions.at(-1).id, 'reset', 'the last skip can still be undone');
});

test('nothing is asked about the bus, before or after it leaves, and with no location the card says only that it has left', async () => {
  const { phone, mac, next, clock } = await setup();
  const first = await next(phone);
  const leaveAt = Date.parse(first.leave.at);

  clock(leaveAt - 60_000);
  const due = await next(phone);
  assert.equal(due.card.phase, 'due', 'due: the plan is remembered from here on');
  const board = Date.parse(due.leave.board);

  clock(board + 30_000);
  const left = await next(mac);
  assert.deepEqual(
    left.card.actions.map((x) => x.id),
    ['skipped'],
    'just after it left: nothing asked, on any device',
  );

  clock(board + 4 * 60_000);
  const unknown = await next(mac);
  assert.equal(unknown.card.phase, 'heading', 'no one said and no location: neither on it nor missed, the next way there');
  assert.match(unknown.card.line, new RegExp(`^The ${clockAt(board, false)} has left · next `));
  assert.equal(unknown.card.ride, null);
  assert.deepEqual(
    unknown.card.actions.map((x) => x.id),
    ['skipped'],
    'still nothing asked',
  );
});

test('polls between the leave time and the departure keep the trip about the bus you were told to catch', async () => {
  const { phone, mac, next, clock } = await setup();
  const first = await next(phone);
  const leaveAt = Date.parse(first.leave.at);
  clock(leaveAt - 60_000);
  const due = await next(phone);
  const board = Date.parse(due.leave.board);
  const svc = due.leave.svc;

  clock(leaveAt + 60_000);
  const later = await next(phone);
  assert.equal(later.leave.board, due.leave.board, 'still the bus you were told to catch');
  assert.equal(later.leave.svc, svc);
  const blind = await next(mac);
  assert.equal(blind.leave.board, due.leave.board, 'without a location, the same bus');
  clock(board - 10_000);
  await next(phone);

  clock(board + 4 * 60_000);
  await next(phone, onRideQuery(svc, due.leave.stopCode, 'UTOWN', rideLength(svc, due.leave.stopCode, 'UTOWN') - 300));
  const assumed = await next(mac);
  assert.equal(assumed.label, `On the ${svc}`, 'the phone seen on its road: on that bus, on the Mac too');
  assert.equal(Date.parse(assumed.card.ride.board), board);
});

test('the widget, planning without a location, says the bus the phone planned from where you are', async () => {
  const { phone, next, clock } = await setup(PROFILE, { feed: { ...FEED, 'UHC-OPP': FEED.PGP } });
  const NEAR_UHC_OPP = '?lat=1.2966&lon=103.7764';
  const first = await next(phone, NEAR_UHC_OPP);
  clock(Date.parse(first.leave.at) - 60_000);
  const due = await next(phone, NEAR_UHC_OPP);
  const board = Date.parse(due.leave.board);
  const svc = due.leave.svc;
  const blind = await next(phone);
  assert.equal(blind.leave.board, due.leave.board, "the phone's bus");
  assert.equal(blind.leave.svc, svc);
  assert.equal(blind.card.catch, due.card.catch);

  clock(board + 4 * 60_000);
  const gone = await next(phone);
  assert.match(
    gone.card.line,
    new RegExp(`^The ${clockAt(board, false)} has left · next `),
    'once it left, the widget still goes by the phone’s bus',
  );
});

test('on the bus only when a location sees it: on its road, further on than a walk', async () => {
  const { phone, mac, next, clock } = await setup();
  const first = await next(phone);
  clock(Date.parse(first.leave.at) - 60_000);
  const due = await next(phone);
  const board = Date.parse(due.leave.board);
  const svc = due.leave.svc;
  const from = due.leave.stopCode;

  clock(board + 2 * 60_000);
  assert.notEqual((await next(phone)).card.phase, 'riding', 'not straight away');

  clock(board + 4 * 60_000);
  assert.equal((await next(phone)).card.phase, 'heading', 'no location: not known');
  assert.equal((await next(phone, onRideQuery(svc, from, 'UTOWN', 250))).card.phase, 'heading', 'a walk along the road: not known');
  assert.equal((await next(mac)).card.phase, 'heading', 'and nothing noted for the Mac');
  const seen = await next(phone, onRideQuery(svc, from, 'UTOWN', rideLength(svc, from, 'UTOWN') - 300));
  assert.equal(seen.card.phase, 'riding');
  assert.equal(seen.label, `On the ${svc}`);
  assert.match(seen.card.line, new RegExp(`^On the ${svc}`));
  const onMac = await next(mac);
  assert.equal(onMac.card.phase, 'riding', 'noted on the plan: the Mac, with no location, follows');
  assert.equal(Date.parse(onMac.card.ride.board), board);
});

test('still at the stop a few minutes after the bus left: missed, without being asked', async () => {
  const { phone, next, clock } = await setup();
  const first = await next(phone);
  clock(Date.parse(first.leave.at) - 60_000);
  const due = await next(phone);
  clock(Date.parse(due.leave.board) + 4 * 60_000);
  const pgp = indexGraph(GRAPH).byCode.get('PGP');
  const still = await next(phone, `?lat=${pgp.lat}&lon=${pgp.lon}`);
  assert.equal(still.card.phase, 'missed');
  assert.match(still.card.line, /^Missed it · next /);
  assert.ok(still.leave, 'with the next way there');
});

test('once the arrival has passed, the card never says you arrive in the past: the next bus of the service is the guess', async () => {
  const t = await setup();
  const { phone, next, clock } = t;
  const { riding } = await seenRiding(t);
  const arrive = Date.parse(riding.arriveAt);
  clock(arrive + 60_000);
  const later = await next(phone);
  assert.equal(later.card.phase, 'riding');
  assert.equal(later.label, riding.label);
  assert.ok(Date.parse(later.arriveAt) > arrive + 60_000, `${later.arriveAt} is after now`);
  assert.equal(later.quality, 'scheduled');
  assert.match(later.detail, /arrive ~/);
  assert.doesNotMatch(later.detail, new RegExp(clockAt(arrive)));
  assert.ok(later.timing && Date.parse(later.timing.reachAt) > arrive, 'the timing follows the new estimate');
  clock(arrive + RIDE_GRACE_MS);
  const over = await next(phone);
  assert.deepEqual([over.card.phase, over.card.ride], ['heading', null], 'RIDE_GRACE_MS on with nothing from the phone: off the bus');
});

test('once the arrival has passed and no bus is due, the card says only where to get off', async () => {
  const t = await setup(PROFILE, { feed: { ...FEED, UTOWN: [] } });
  const { phone, next, clock } = t;
  const { riding } = await seenRiding(t);
  clock(Date.parse(riding.arriveAt) + 60_000);
  const later = await next(phone);
  assert.equal(later.card.phase, 'riding');
  assert.equal(later.label, riding.label);
  assert.equal(later.arriveAt, undefined);
  assert.equal(later.timing, null);
  assert.match(later.detail, /^Off at UTown$/);
});

test('a trip home taken to be riding wakes the Trip object when its bus arrives, with no later bus due', async () => {
  const feed = { UTOWN: [{ name: 'D2', arrivalTime: '4', nextArrivalTime: '14', passengers: 'low' }] };
  feed.PGP = [{ name: 'R2', arrivalTime: '2', nextArrivalTime: '12', passengers: 'low' }];
  const profile = { home: { stops: ['PGP'] }, manual: [cls(600, 'UTOWN', 'GEA1000 @ UTown')] };
  const { env, phone, next, TRIPS, clock } = await setup(profile, { feed });
  clock(FROZEN_NOW + 125 * 60_000);
  const due = await next(phone);
  assert.equal(due.card.phase, 'due');
  const key = 'home:660';
  const trip = TRIPS.get([...TRIPS.instances.keys()][0]);
  const dayOf = async () => (await trip.fetch(`https://trip/day?date=${sgtDate(Date.now())}`)).json();
  const before = await dayOf();
  const plan = before.plans?.[key];
  assert.equal(plan?.svc, 'D2');
  const seen = { ...plan, seen: true };
  await trip.fetch('https://trip/update', {
    method: 'POST',
    body: JSON.stringify({
      date: sgtDate(Date.now()),
      plans: { [key]: seen },
      basis: { [key]: before.revs?.[key] ?? 0 },
      deleteAt: endOfDayMs(Date.now()),
    }),
  });
  const arrive = Date.parse(plan.arrive);
  clock(arrive + 60_000);

  const card = await wakeCard(env, TRIPS);
  assert.equal(card.key, key);
  assert.equal(card.answer.card.phase, 'riding');
  assert.equal(card.answer.arriveAt, undefined, 'no later bus to guess with');
  assert.equal(card.wakeAt, arrive + RIDE_GRACE_MS, 'the ride is over RIDE_GRACE_MS after the arrival it passed');
});

async function wakeCard(env, TRIPS) {
  const trip = TRIPS.get([...TRIPS.instances.keys()][0]);
  const day = await (await trip.fetch(`https://trip/day?date=${sgtDate(Date.now())}`)).json();
  return answerWake(env, makeCtx(), { answerFor, collectArrivals }, await loadWake(env, userOf(env)), day, Date.now(), {
    savePlan: async () => {},
  });
}

test('heading for the bus, the Trip object next wakes when the bus is taken to have gone, not as it leaves', async () => {
  const { env, phone, next, TRIPS, clock } = await setup();
  const first = await next(phone);
  clock(Date.parse(first.leave.at) - 60_000);
  const due = await next(phone);
  const board = Date.parse(due.leave.board);
  clock(Date.parse(due.leave.at) + 30_000);
  assert.ok(Date.now() < board);
  const card = await wakeCard(env, TRIPS);
  assert.equal(card.answer.card.phase, 'heading');
  assert.equal(card.wakeAt, board + ASSUME_MS, 'ASSUME_MS after the bus leaves the card says it has gone');
});

test("once the bus has gone, the Trip object next wakes when the class's trip is over, not at each later bus", async () => {
  const { env, phone, next, TRIPS, clock } = await setup();
  const first = await next(phone);
  clock(Date.parse(first.leave.at) - 60_000);
  const due = await next(phone);
  clock(Date.parse(due.leave.board) + ASSUME_MS + 60_000);
  const card = await wakeCard(env, TRIPS);
  assert.equal(card.answer.card.gone, true);
  assert.equal(card.wakeAt, Date.parse('2026-08-27T10:15:00+08:00'), 'LATE_GRACE_MIN after the 10:00 start, the trip moves on');
});

test('there early for a class, the Trip object still wakes when the plan moves on, for the trip after it', async () => {
  const t = await setup();
  const { env, phone, next, TRIPS, clock } = t;
  await next(phone);
  await saveArrived(t);
  const there = await wakeCard(env, TRIPS);
  assert.equal(there.key, FIRST);
  assert.equal(there.answer.card.phase, 'arrived');
  assert.equal(there.wakeAt, Date.parse('2026-08-27T10:00:00+08:00'), 'when GEA1000 starts');
  clock(there.wakeAt);
  assert.equal((await wakeCard(env, TRIPS)).key, SECOND);
});

test('at the stop well before the leave-by, the card says when it turns to waiting there; the Trip object, with no location, does not', async () => {
  const { env, phone, next, TRIPS, clock } = await setup();
  const first = await next(phone);
  clock(Date.parse(first.leave.at) - 18 * 60_000);
  const s = stopAt(first.leave.stopCode);
  const there = await next(phone, `?lat=${s.lat}&lon=${s.lon}`);
  const leaveAt = Date.parse(there.leave.at);
  assert.equal(there.card.phase, 'idle');
  assert.ok(leaveAt - WAIT_EARLY_MS > Date.now());
  assert.equal(Date.parse(there.card.nextChangeAt), leaveAt - WAIT_EARLY_MS);
  const card = await wakeCard(env, TRIPS);
  assert.equal(card.wakeAt, Date.parse(card.answer.leave.at) - DUE_MS, 'without a location: when it is due');
});

const DAY = 86_400_000;

test('what is said about a trip is kept for the day only', async () => {
  const { env, call, cookie, phone, signal } = await setup();
  const kept = () => ['trip_outcomes', 'trip_prefs'].map((t) => env.DB._db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n);
  for (const kind of ['skipped', 'reset', 'skipped']) assert.equal((await signal(phone, { kind, trip: FIRST })).status, 200);
  for (const kind of ['away', 'back']) assert.equal((await signal(phone, { kind })).status, 200);
  assert.deepEqual(kept(), [0, 0]);
  const exported = await (await call('/api/me/export', { cookie })).json();
  assert.ok(!('tripOutcomes' in exported) && !('tripChoices' in exported));
  assert.equal(exported.today.trips[FIRST].kind, 'skipped', "today's trip, from the Trip object");
});

test('misses, skips and choices kept by an earlier version change nothing', async () => {
  const { env, phone, next } = await setup();
  const before = await next(phone);
  const user = userOf(env);
  for (const d of [7, 14, 21])
    env.DB._db
      .prepare("INSERT INTO trip_outcomes (user_id, trip_key, day, outcome, at) VALUES (?, ?, ?, 'missed', ?)")
      .run(user, FIRST, sgtDate(FROZEN_NOW - d * 86_400_000), FROZEN_NOW - d * 86_400_000);
  for (const pref of ['earlier', 'quiet'])
    env.DB._db.prepare('INSERT INTO trip_prefs (user_id, trip_key, pref, set_at) VALUES (?, ?, ?, 0)').run(user, FIRST, pref);
  const after = await next(phone);
  assert.deepEqual([after.card, after.leave], [before.card, before.leave]);
});

test('migration 0012 rounds the trip history already kept to the start of its day', async () => {
  const { readFileSync } = await import('node:fs');
  const db = makeD1();
  db.exec(`INSERT INTO users (id, email, created, last_seen) VALUES ('u', NULL, 0, 0)`);
  const sgt235959 = Date.parse('2026-10-01T15:59:59Z');
  const sgt000001 = Date.parse('2026-10-01T16:00:01Z');
  db.exec(
    `INSERT INTO trip_outcomes (user_id, trip_key, day, outcome, at) VALUES ('u', 'a', '2026-10-01', 'missed', ${sgt235959}), ('u', 'b', '2026-10-02', 'missed', ${sgt000001})`,
  );
  db.exec(readFileSync(new URL('../migrations/0012_trip_outcome_days.sql', import.meta.url), 'utf8'));
  const rows = db._db.prepare('SELECT trip_key, day, at FROM trip_outcomes ORDER BY trip_key').all();
  assert.deepEqual(
    rows.map((r) => [r.trip_key, r.at]),
    [
      ['a', Date.parse('2026-09-30T16:00:00Z')],
      ['b', Date.parse('2026-10-01T16:00:00Z')],
    ],
  );
  assert.ok(
    rows.every((r) => sgtDate(r.at) === r.day),
    'each still on its own day',
  );
});

test("a deleted account's trip state goes at once, and a request still under way can't store it again", async () => {
  const { env, call, cookie, phone, signal, TRIPS, clock } = await setup();
  await signal(phone, { kind: 'skipped' });
  const userId = env.DB._db.prepare('SELECT id FROM users').get().id;
  const inst = TRIPS.instances.get(userId);
  assert.ok(inst.storage._map.has('day'));

  assert.equal((await call('/api/me', { method: 'DELETE', cookie })).status, 200);
  const obj = TRIPS.get(TRIPS.idFromName(userId));
  const post = (path, body) =>
    obj.fetch(`https://trip/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const date = sgtDate(FROZEN_NOW);
  const deleteAt = endOfDayMs(FROZEN_NOW);
  assert.ok(
    (await post('update', { date, items: [{ key: FIRST, rec: { kind: 'skipped', at: FROZEN_NOW } }], deleteAt })).ok,
    'what a /api/me/next that read the account just before it went would still send',
  );
  assert.ok(
    (
      await post('update', {
        date,
        plans: { [FIRST]: { svc: 'D2', stop: 'PGP', board: null, arrive: null } },
        basis: { [FIRST]: 0 },
        deleteAt,
      })
    ).ok,
  );
  assert.ok((await post('update', { date, watch: { userId, at: FROZEN_NOW + 60_000 }, deleteAt })).ok);
  assert.equal(await (await obj.fetch(`https://trip/day?date=${date}`)).json(), null);
  assert.deepEqual([...inst.storage._map.keys()].sort(), ['deleteAt', 'gone'], 'only the mark is kept');
  assert.equal(TRIPS.alarms.get(userId), deleteAt, 'until midnight');

  clock(deleteAt);
  await TRIPS.fireAlarms();
  assert.equal(inst.storage._map.size, 0, 'and the mark goes then too');
});

test("the cron's deletion of an idle anonymous account takes its trip state too", async () => {
  const { deleteIdleAccounts } = await import('../src/ops/monitor.ts');
  const { IDLE_MS } = await import('../src/ops/sweeps.ts');
  const { env, TRIPS } = await setup();
  env.DB._db.exec(`INSERT INTO users (id, email, created, last_seen) VALUES ('idle', NULL, 0, 0), ('used', NULL, 0, ${FROZEN_NOW})`);
  for (const id of ['idle', 'used']) await updateTrip(env, id, { watch: { userId: id, at: FROZEN_NOW + 60_000 } }, FROZEN_NOW);
  await deleteIdleAccounts(env, FROZEN_NOW + IDLE_MS - 1000);
  assert.deepEqual(
    env.DB._db
      .prepare("SELECT id FROM users WHERE id IN ('idle', 'used')")
      .all()
      .map((r) => r.id),
    ['used'],
  );
  assert.equal(TRIPS.instances.get('idle').storage._map.has('userId'), false, 'the idle account’s is emptied');
  assert.equal(TRIPS.instances.get('used').storage._map.get('userId'), 'used', 'the other is untouched');
});

async function waitingAtStop(t) {
  const first = await t.next(t.phone);
  t.clock(Date.parse(first.leave.at) - 60_000);
  const due = await t.next(t.phone);
  const plan = due.leave;
  t.clock(Date.parse(plan.board) - 60_000);
  const s = stopAt(plan.stopCode);
  const waiting = await t.next(t.phone, `?lat=${s.lat}&lon=${s.lon}`);
  return { plan, waiting, board: Date.parse(plan.board) };
}
const tripRec = async (t, key = FIRST) => {
  const res = await t.TRIPS.get(t.TRIPS.idFromName(userOf(t.env))).fetch(`https://trip/day?date=${sgtDate(FROZEN_NOW)}`);
  return (await res.json())?.trips?.[key];
};

test('a location on the way records nothing of the trip', async () => {
  const t = await setup();
  const { plan, waiting } = await waitingAtStop(t);
  assert.equal(waiting.card.phase, 'waiting');
  const s = stopAt(plan.stopCode);
  t.clock(Date.parse(plan.board) + 30_000);
  await t.next(t.phone, `?lat=${s.lat + 0.001}&lon=${s.lon}&acc=10`);
  assert.equal(await tripRec(t), undefined);
});

test('there for the last class: the way home to PGPR is shown, but not "Time to get going" until the class ends', async () => {
  const t = await setup({ home: { stops: ['PGPR'] }, manual: [cls(600, 'UTOWN', 'GEA1000 @ UTown')] });
  await saveArrived(t);
  t.clock(FROZEN_NOW + 70 * 60_000);
  const inClass = await t.next(t.phone);
  assert.equal(inClass.dest.label, 'Home');
  assert.equal(inClass.card.phase, 'idle');
  assert.equal(inClass.card.phaseText, null);
  t.clock(FROZEN_NOW + 121 * 60_000);
  assert.notEqual((await t.next(t.phone)).card.phase, 'idle');
});

test('after the last class, with no location, the trip home is over once its bus has had time to get you home, and the Trip object wakes then', async () => {
  const t = await setup({ home: { stops: ['PGPR'] }, manual: [cls(600, 'UTOWN', 'GEA1000 @ UTown')] });
  await saveArrived(t);
  t.clock(FROZEN_NOW + 121 * 60_000);
  const first = await t.next(t.phone);
  t.clock(Date.parse(first.leave.at) - 60_000);
  const due = await t.next(t.phone);
  assert.equal(due.card.phase, 'due');
  t.clock(Date.parse(due.leave.board) + ASSUME_MS + 60_000);
  const gone = await wakeCard(t.env, t.TRIPS);
  assert.equal(gone.key, 'home:660');
  assert.equal(gone.answer.card.gone, true, 'its bus gone, and nothing says whether you are on it');
  const trip = t.TRIPS.get([...t.TRIPS.instances.keys()][0]);
  const plan = (await (await trip.fetch(`https://trip/day?date=${sgtDate(Date.now())}`)).json()).plans['home:660'];
  const home = Date.parse(plan.arrive) + HOME_GRACE_MS;
  assert.equal(gone.wakeAt, home);
  t.clock(home);
  assert.equal((await wakeCard(t.env, t.TRIPS)).key, null, 'home by now');
});

test('a trip home whose bus has gone: the Trip object wakes when the day rests (18:45), if that comes before it would be home', async () => {
  const t = await setup({ home: { stops: ['PGPR'] }, manual: [cls(1020, 'UTOWN', 'GEA1000 @ UTown')] });
  await saveArrived(t, `${THU}:1020:UTOWN`);
  t.clock(FROZEN_NOW + 9.5 * 3_600_000);
  const due = await t.next(t.phone);
  assert.equal(due.card.phase, 'due');
  t.clock(Date.parse(due.leave.board) + ASSUME_MS + 60_000);
  const gone = await wakeCard(t.env, t.TRIPS);
  assert.equal(gone.key, 'home:1080');
  assert.equal(gone.answer.card.gone, true);
  const rests = Date.parse(gone.answer.refreshAt);
  assert.equal(gone.wakeAt, rests, 'the trip ends as the day rests: the wake pushes it then');
  t.clock(rests);
  assert.equal((await wakeCard(t.env, t.TRIPS)).key, null, 'resting: no trip');
});

test('in the last class, the Trip object wakes as it ends, to say it is time to go home', async () => {
  const t = await setup({ home: { stops: ['PGPR'] }, manual: [cls(600, 'UTOWN', 'GEA1000 @ UTown')] });
  await saveArrived(t);
  t.clock(FROZEN_NOW + 70 * 60_000);
  const card = await wakeCard(t.env, t.TRIPS);
  assert.equal(card.key, 'home:660');
  assert.equal(card.answer.card.phase, 'idle');
  assert.equal(card.wakeAt, FROZEN_NOW + 120 * 60_000, '11:00, when the class ends');
});

test('"Not on campus today" skips every trip left today on every device; "Back on campus" brings them back', async () => {
  const t = await setup();
  const first = await t.next(t.phone);
  const away = first.card.actions.find((a) => a.id === 'away');
  assert.equal(away.label, 'Not on campus today');
  const saves = [];
  const get = t.TRIPS.get.bind(t.TRIPS);
  t.TRIPS.get = (id) => {
    const stub = get(id);
    return { ...stub, fetch: (url, init) => (String(url).endsWith('/update') && saves.push(url), stub.fetch(url, init)) };
  };
  const off = await (await t.signal(t.phone, { kind: 'away' })).json();
  assert.equal(saves.length, 1, 'both classes skipped in one call to the Trip object');
  assert.equal(off.label, 'Not on campus today');
  assert.equal(off.card.phase, 'idle');
  assert.deepEqual(
    off.card.actions.map((a) => [a.id, a.label]),
    [['back', 'Back on campus']],
  );
  assert.equal((await t.next(t.mac)).label, 'Not on campus today');
  const back = await (await t.signal(t.mac, { kind: 'back' })).json();
  assert.equal(back.dest.label, 'GEA1000 @ UTown');
  assert.equal(
    back.card.actions.some((a) => a.id === 'back'),
    false,
  );
});

test('a class bus known only by its headway is missed three minutes after its window ends, on Today too', async () => {
  const t = await setup(PROFILE, { feed: {} });
  const here = atStop('PGP');
  const { leave } = await t.next(t.phone, here);
  const board = Date.parse(leave.board);
  assert.equal('latest' in leave, false);
  t.clock(board - 60_000);
  assert.equal((await t.next(t.phone, here)).card.phase, 'waiting');
  const { latest } = (await loadDay(t.env, userOf(t.env), Date.now())).plans[FIRST];
  assert.ok(Date.parse(latest) > board);
  t.clock(Date.parse(latest) + ASSUME_MS - 1_000);
  assert.equal((await t.next(t.phone, here)).card.phase, 'waiting');
  const row = async () => (await (await t.call(`/api/me/day${here}`, { token: t.phone })).json()).items[0].leave;
  assert.equal((await row()).board, leave.board);
  t.clock(Date.parse(latest) + ASSUME_MS);
  assert.equal((await t.next(t.phone, here)).card.phase, 'missed');
  assert.notEqual((await row()).board, leave.board);
});

test('"Not on campus today" leaves a trip already answered alone', async () => {
  const t = await setup();
  await saveArrived(t);
  await t.signal(t.phone, { kind: 'away' });
  assert.equal((await tripRec(t, FIRST)).kind, 'arrived');
  assert.equal((await tripRec(t, SECOND)).away, true);
});

test('a favourite with a usual time is a trip on that day, like a class', async () => {
  const t = await setup({
    home: { stops: ['PGP'] },
    places: [{ key: 'gym', label: 'Gym', to: 'UHALL' }],
    usual: [
      { place: 'gym', day: THU, atMin: 600 },
      { place: 'gone', day: THU, atMin: 660 },
    ],
  });
  const a = await t.next(t.phone);
  assert.equal(a.dest.label, 'Gym');
  assert.equal(a.dest.why, 'class');
  assert.ok(a.leave, 'with a leave-by');
  assert.equal(a.card.actions[0].trip, `${THU}:600:UHALL`);
  t.clock(FROZEN_NOW + DAY);
  assert.notEqual((await t.next(t.phone)).dest?.label, 'Gym', 'another day: nothing');
});

test('a one-off trip today is planned like a class, and past ones are dropped', async () => {
  const t = await setup({ home: { stops: ['PGP'] } });
  const bad = await t.call('/api/me/once', { method: 'POST', token: t.phone, body: { to: 'COM3', atMin: 8 * 60 } });
  assert.equal(bad.status, 400, '08:00 has passed at 09:00');
  const res = await t.call('/api/me/once', {
    method: 'POST',
    token: t.phone,
    body: { to: 'COM3', atMin: 14 * 60, label: 'Project meeting' },
  });
  assert.equal(res.status, 200);
  const a = await res.json();
  assert.equal(a.dest.label, 'Project meeting');
  assert.equal(a.card.actions[0].id, 'skipped');
  const profile = await (await t.call('/api/me/profile', { cookie: t.cookie })).json();
  assert.deepEqual(profile.once, [{ date: sgtDate(FROZEN_NOW), arriveByMin: 840, to: 'COM3', label: 'Project meeting' }]);
  t.clock(FROZEN_NOW + DAY);
  assert.notEqual((await t.next(t.phone)).dest?.label, 'Project meeting', 'tomorrow it is gone from the plan');
  const saved = await (await t.call('/api/me/profile', { method: 'PUT', cookie: t.cookie, body: profile })).json();
  assert.deepEqual(saved.once, [], 'and a save drops it');
});

test('usual times and one-offs are checked like the rest of the profile', async () => {
  const t = await setup();
  const put = (body) => t.call('/api/me/profile', { method: 'PUT', cookie: t.cookie, body: { ...PROFILE, ...body } });
  assert.equal((await put({ usual: [{ place: 'Gym!', day: 1, atMin: 60 }] })).status, 400);
  assert.equal((await put({ usual: [{ place: 'gym', day: 9, atMin: 60 }] })).status, 400);
  assert.equal((await put({ once: [{ date: 'tomorrow', arriveByMin: 60, to: 'COM3', label: 'x' }] })).status, 400);
  assert.equal((await put({ once: [{ date: '2026-08-28', arriveByMin: 60, to: 'NOWHERE', label: 'x' }] })).status, 400);
  assert.equal((await t.call('/api/me/once', { method: 'POST', token: t.phone, body: { to: 'NOWHERE', atMin: 900 } })).status, 400);
  assert.equal(
    (await t.call('/api/me/once', { method: 'POST', token: t.phone, body: { to: 'COM3', atMin: 900, date: '2026-12-01' } })).status,
    400,
    'more than a week ahead',
  );
});

test('a one-off trip to a favourite, by its key', async () => {
  const t = await setup({ home: { stops: ['PGP'] }, places: [{ key: 'gym', label: 'Gym', to: 'UHALL' }] });
  const a = await (await t.call('/api/me/once', { method: 'POST', token: t.phone, body: { place: 'gym', atMin: 11 * 60 } })).json();
  assert.equal(a.dest.label, 'Gym');
  assert.equal(a.dest.to, 'UHALL');
});

test('having been at the stop is not an answer: after the bus leaves, the Mac without a location is neither stuck at the stop nor on the bus', async () => {
  const t = await setup();
  const { board } = await waitingAtStop(t);
  t.clock(board + 4 * 60_000);
  const later = await t.next(t.mac);
  assert.equal(later.card.phase, 'heading');
  assert.match(later.card.line, / has left · next /);
});

test('a NUSMods class ends half an hour before its timetable end: the day, "till", and the trip home go by that', async () => {
  const t = await setup({
    home: { stops: ['PGPR'] },
    trips: [{ day: THU, arriveByMin: 600, endMin: 720, to: 'UTOWN', label: 'GEA1000 @ UTown', venue: '' }],
  });
  const day = await (await t.call('/api/me/day', { token: t.phone })).json();
  const cls = day.items.find((i) => i.kind === 'class');
  assert.equal(Date.parse(cls.endsAt), FROZEN_NOW + 150 * 60_000, 'ends 11:30');
  await saveArrived(t);
  t.clock(FROZEN_NOW + 140 * 60_000);
  const inClass = await t.next(t.phone);
  assert.equal(inClass.card.phase, 'idle', 'the way home, but not yet time to go');
  t.clock(FROZEN_NOW + 151 * 60_000);
  assert.notEqual((await t.next(t.phone)).card.phase, 'idle', 'out of class: the trip home is on');
});

test('the card says where to walk to for directions: the stop to catch the bus at, and nothing once on it', async () => {
  const t = await setup();
  const a = await t.next(t.phone);
  const stop = stopAt(a.leave.stopCode);
  assert.deepEqual(a.card.walkTo, { name: a.leave.stop, lat: stop.lat, lon: stop.lon });
  const { riding } = await seenRiding(t);
  assert.equal(riding.card.walkTo, null);
});

const MIDDAY = {
  home: { stops: ['PGP'] },
  trips: [
    { day: THU, arriveByMin: 480, endMin: 600, to: 'LT27', label: 'MA1100 @ LT21', venue: '' },
    { day: THU, arriveByMin: 720, endMin: 840, to: 'COM3', label: 'HS1502 @ NAK', venue: '' },
    { day: THU, arriveByMin: 960, endMin: 1080, to: 'BIZ2', label: 'GEX1015 @ LT17', venue: '' },
  ],
};
const MIDDAY_KEY = `${THU}:720:COM3`;

test('a middle class taken off today leaves one trip home in the gap, not one for each side of it', async () => {
  const t = await setup(MIDDAY);
  t.clock(FROZEN_NOW + 30 * 60_000);
  await t.signal(t.phone, { kind: 'skipped', trip: MIDDAY_KEY });
  const items = (await (await t.call('/api/me/day', { token: t.phone })).json()).items;
  const keys = items.map((i) => i.key);
  assert.equal(new Set(keys).size, keys.length, `no entry twice: ${keys.join(', ')}`);
  assert.deepEqual(
    items.map((i) => i.kind),
    ['class', 'home', 'class', 'home'],
  );
});

test('at home in a gap, the next class is one still on today, not one taken off', async () => {
  const t = await setup(MIDDAY);
  t.clock(FROZEN_NOW + 30 * 60_000);
  await t.signal(t.phone, { kind: 'skipped', trip: MIDDAY_KEY });
  const walkingThroughPgp = await t.next(t.phone, '?lat=1.29130&lon=103.78140');
  assert.notEqual(walkingThroughPgp.dest?.label, 'HS1502 @ NAK');
  assert.equal(walkingThroughPgp.dest?.label, 'GEX1015 @ LT17');
});

test('the phone seeing you home ends the trip home for every device, so none still has you on the bus', async () => {
  const t = await setup(MIDDAY);
  await t.signal(t.phone, { kind: 'skipped', trip: MIDDAY_KEY });
  t.clock(FROZEN_NOW + 40 * 60_000);
  const widget = await t.next(t.mac);
  assert.equal(widget.dest.label, 'Home', 'the gap’s trip home, nobody said a thing');
  const phoneInPgp = await t.next(t.phone, '?lat=1.29130&lon=103.78140');
  assert.equal(phoneInPgp.dest.label, 'GEX1015 @ LT17');
  const after = await t.next(t.mac);
  assert.equal(after.dest.label, 'GEX1015 @ LT17', 'a device without a location now agrees');
  assert.notEqual(after.card.phase, 'riding');
});

test('at the stop you live by, hours before the trip, you are not "at the stop"; when it is due, the headline is the bus', async () => {
  const { phone, next, clock } = await setup();
  const first = await next(phone, atStop('PGP'));
  const here = atStop(first.leave.stopCode);
  assert.ok(Date.parse(first.leave.at) - Date.now() > 15 * 60_000, 'the leave-by is a while off');
  assert.equal((await next(phone, here)).card.phase, 'idle', 'standing by your home stop is not waiting for a bus');

  clock(Date.parse(first.leave.board) - 7 * 60_000);
  const due = await next(phone, here);
  assert.equal(due.card.phase, 'waiting', 'a few minutes before the bus, the feed’s time about it');
  assert.equal(due.card.leaveBy, `${due.leave.svc} at ${clockAt(Date.parse(due.leave.board))}`, 'no "Leave by" at the stop');
});

test('taking the trip home off today offers "Undo: going home"', async () => {
  const t = await setup(MIDDAY);
  t.clock(FROZEN_NOW + 30 * 60_000);
  const res = await (await t.signal(t.phone, { kind: 'skipped', trip: 'gap-home:LT27' })).json();
  const undo = res.card.actions.find((x) => x.id === 'reset');
  assert.equal(undo?.label, 'Undo: going home');
  assert.equal(undo.trip, 'gap-home:LT27');
});

test('seen at the destination, the trip is over for every device, without anyone saying so', async () => {
  const { phone, mac, next, clock } = await setup();
  clock(FROZEN_NOW + 50 * 60_000);
  const there = await next(phone, atStop('UTOWN'));
  assert.equal(there.card.phase, 'arrived');
  assert.equal(there.label, "You're there", 'straight away, not "You\'re here" first');
  assert.match(there.detail, /^GEA1000 @ UTown starts /);
  const onMac = await next(mac);
  assert.equal(onMac.card.phase, 'arrived', 'the Mac has no location and knows anyway');
  assert.equal(onMac.label, "You're there");
  assert.match(onMac.detail, /^GEA1000 @ UTown starts /);
  assert.equal(onMac.leave, null, 'no trip home or next class while early for this one');
  const again = await next(phone, atStop('UTOWN'));
  assert.deepEqual(
    [again.label, again.detail, again.card.phase],
    [there.label, there.detail, 'arrived'],
    'and the phone, still there, says the same',
  );
});

test("polling at the stop while the bus's time moves a little keeps the plan on that bus, and the ride is on it", async () => {
  const { phone, next, clock } = await setup();
  const first = await next(phone, atStop('PGP'));
  const here = atStop(first.leave.stopCode);
  clock(Date.parse(first.leave.at) - 60_000);
  const due = await next(phone, here);
  const board = Date.parse(due.leave.board);
  for (let i = 1; i <= 6; i++) {
    clock(Date.parse(first.leave.at) - 60_000 + i * 20_000);
    await next(phone, here);
  }
  const stops = rideStops(indexGraph(GRAPH), due.leave.svc, due.leave.stopCode, due.leave.offCode ?? 'UTOWN');
  clock(board + 4 * 60_000);
  const riding = await next(phone, atStop(stops.at(-2)));
  assert.equal(riding.card.phase, 'riding');
  assert.equal(riding.card.ride.svc, due.leave.svc, 'polled every 20 s with the bus a little later each time: still the bus it waited for');
  assert.equal(Date.parse(riding.card.ride.board), board);
});

test('at the stop and from the heads-up, the bus you were told stays the plan while it still gets you there in time', async () => {
  const feed = Object.fromEntries(Object.entries(FEED).map(([k, v]) => [k, v.map((x) => ({ ...x }))]));
  const { phone, mac, next, clock } = await setup(PROFILE, { feed });
  const first = await next(phone, atStop('PGP'));
  const here = atStop(first.leave.stopCode);
  clock(Date.parse(first.leave.at) - 10 * 60_000);
  const told = await next(phone, here);
  assert.equal(told.card.phase, 'waiting', 'at the stop ten minutes early, before the heads-up');
  for (const code of Object.keys(feed)) feed[code] = feed[code].filter((x) => x.name !== told.leave.svc);
  clock(Date.parse(first.leave.at) - 9 * 60_000);
  const after = await next(phone, here);
  assert.equal(after.leave.svc, told.leave.svc, 'still the bus you were told, though the feed dropped it there');
  assert.equal(after.leave.board, told.leave.board);
  assert.equal((await next(mac)).leave.svc, told.leave.svc, 'and on every device');
});

test('a plan and a watch sent at once by two devices both stick (the Trip object reads the day after the body)', async () => {
  installGlobals(makeFetch({}));
  const env = { TRIPS: makeDurableObjects(Trip) };
  const plan = { svc: 'D2', stop: 'PGP', board: new Date(FROZEN_NOW + 600_000).toISOString() };
  await Promise.all([
    updateTrip(env, 'u1', { plans: { k: plan }, basis: { k: 0 } }, FROZEN_NOW),
    updateTrip(env, 'u1', { watch: { userId: 'u1', at: FROZEN_NOW + 60_000 } }, FROZEN_NOW),
  ]);
  const day = await loadDay(env, 'u1', FROZEN_NOW);
  assert.equal(day.plans?.k?.svc, 'D2', 'the plan survives the watch');
  assert.equal(day.watch, FROZEN_NOW + 60_000);
});

test('/api/me/day follows the plan once its bus has left: the same leave-by, then the next way there, or on the bus once seen on it', async () => {
  const { phone, call, next, clock } = await setup();
  const planned = await next(phone, '?lat=1.291765&lon=103.780419');
  const board = Date.parse(planned.leave.board);
  assert.ok(planned.leave.svc, 'a bus to catch');

  clock(board + 60_000);
  let day = await (await call('/api/me/day', { token: phone })).json();
  assert.equal(day.items[0].leave?.board, planned.leave.board, 'just after it left: still the plan’s leave-by');

  clock(board + ASSUME_MS + 60_000);
  assert.equal((await next(phone)).card.phase, 'heading');
  day = await (await call('/api/me/day', { token: phone })).json();
  assert.equal(day.items[0].onBus, undefined, 'a few minutes on, nothing seen: not on it');
  assert.notEqual(day.items[0].leave?.board, planned.leave.board);

  const { svc, stopCode } = planned.leave;
  assert.equal((await next(phone, onRideQuery(svc, stopCode, 'UTOWN', rideLength(svc, stopCode, 'UTOWN') - 300))).card.phase, 'riding');
  day = await (await call('/api/me/day', { token: phone })).json();
  assert.equal(day.items[0].onBus?.svc, svc, 'seen on its road: Today says that bus too');
  assert.equal(day.items[0].leave, undefined);
});

test('a trip key that is no class of yours and no trip home is refused', async () => {
  const { call, phone } = await setup();
  for (const trip of ['x', '9:9:NOWHERE', `${'a'.repeat(70)}`]) {
    assert.equal((await call('/api/me/signal', { method: 'POST', token: phone, body: { kind: 'skipped', trip } })).status, 400, trip);
  }
  assert.equal((await call('/api/me/signal', { method: 'POST', token: phone, body: { kind: 'skipped', trip: 'home:660' } })).status, 200);
});

test('a day keeps at most so many trip records', async () => {
  const { MAX_DAY_TRIPS } = await import('../src/push/tripdo.ts');
  const { phone, signal, TRIPS } = await setup();
  await signal(phone, { kind: 'skipped', trip: FIRST });
  const inst = [...TRIPS.instances.values()][0];
  const day = await inst.storage.get('day');
  for (let i = 0; i < MAX_DAY_TRIPS; i++) day.trips[`home:${i}`] = { kind: 'skipped', at: 0 };
  await inst.storage.put('day', day);
  await signal(phone, { kind: 'skipped', trip: SECOND });
  const after = await inst.storage.get('day');
  assert.equal(Object.keys(after.trips).length, MAX_DAY_TRIPS + 1, 'nothing new past the cap');
  assert.equal(after.trips[SECOND], undefined);
});

test('a day keeps the latest plans and counts of changes, and no more', async () => {
  const { MAX_DAY_PLANS, MAX_DAY_REVS } = await import('../src/push/tripdo.ts');
  const { env, TRIPS } = await setup();
  const plan = { svc: 'D2', stop: 'PGP', board: null, arrive: null };
  for (let i = 0; i < MAX_DAY_REVS + 5; i++)
    await updateTrip({ ...env, TRIPS }, 'someone', { plans: { [`home:${i}`]: plan }, basis: { [`home:${i}`]: 0 } }, Date.now());
  const day = await TRIPS.instances.get('someone').storage.get('day');
  const last = `home:${MAX_DAY_REVS + 4}`;
  assert.equal(Object.keys(day.plans).length, MAX_DAY_PLANS);
  assert.equal(Object.keys(day.revs).length, MAX_DAY_REVS);
  assert.deepEqual([Object.keys(day.plans).at(-1), Object.keys(day.revs).at(-1)], [last, last]);
  const again = await updateTrip({ ...env, TRIPS }, 'someone', { plans: { 'home:30': plan }, basis: { 'home:30': 1 } }, Date.now());
  assert.equal(again.revs['home:30'], 2, 'a trip already counted keeps its count');
  assert.equal(Object.keys(again.revs).length, MAX_DAY_REVS);
});

test('a Trip object that never answers costs the card its trip state, not the card', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stuck = { idFromName: (n) => n, get: () => ({ fetch: () => new Promise(() => {}) }) };
  const env = { TRIPS: stuck };
  const error = console.error;
  console.error = () => {};
  t.after(() => (console.error = error));
  const day = loadDay(env, 'u1', FROZEN_NOW);
  const save = updateTrip(env, 'u1', { items: [{ key: 'k', rec: null }] }, FROZEN_NOW);
  const clear = clearTrip(env, 'u1');
  t.mock.timers.tick(TRIP_TIMEOUT_MS);
  assert.equal(await day, null, 'no state, as when the object fails');
  await assert.rejects(save, /timed out/, 'a change says it failed, as it does on an error');
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(TRIP_TIMEOUT_MS);
  assert.equal(await clear, undefined, 'clearing, tried twice, goes on without it');
});

test('a change to the Trip object that changes nothing writes nothing, and the alarm is set only when it moves', async () => {
  installGlobals(makeFetch({}));
  const trips = makeDurableObjects(Trip);
  const update = (u) => updateTrip({ TRIPS: trips }, 'u1', u, FROZEN_NOW);
  await update({ watch: { userId: 'u1', at: FROZEN_NOW + 600_000 } });
  assert.equal(trips.alarms.get('u1'), FROZEN_NOW + 600_000);
  const storage = trips.instances.get('u1').storage;
  const writes = [];
  for (const op of ['put', 'delete', 'setAlarm']) {
    const real = storage[op].bind(storage);
    storage[op] = (...args) => (writes.push([op, args[0]]), real(...args));
  }
  await update({ watch: { userId: 'u1', at: FROZEN_NOW + 600_000 } });
  const day = await update({ watch: { userId: 'u1', at: FROZEN_NOW + 900_000 } });
  assert.deepEqual(writes, [], 'the same again, and a later watch: the pending wake stands');
  assert.equal(day.watch, FROZEN_NOW + 600_000, 'the wake actually pending');
  await update({ watch: { userId: 'u1', at: FROZEN_NOW + 300_000 } });
  assert.deepEqual(writes.map(([op]) => op).sort(), ['put', 'put', 'setAlarm']);
  assert.equal(trips.alarms.get('u1'), FROZEN_NOW + 300_000, 'a sooner one moves it');
});

test("a watch never brings the Trip object's wake within 30 s of its last one", async () => {
  installGlobals(makeFetch({}));
  const trips = makeDurableObjects(Trip);
  const watch = (at) => updateTrip({ TRIPS: trips }, 'u1', { watch: { userId: 'u1', at } }, FROZEN_NOW);
  await watch(FROZEN_NOW + 30_000);
  const storage = trips.instances.get('u1').storage;
  await storage.put('lastWake', { at: FROZEN_NOW });
  await watch(FROZEN_NOW + 7_000);
  assert.equal(trips.alarms.get('u1'), FROZEN_NOW + 30_000, 'another phone 2 s after a wake, its leave-by 5 s on: held to 30 s');
  await storage.put('lastWake', { at: FROZEN_NOW - 60_000 });
  await watch(FROZEN_NOW + 7_000);
  assert.equal(trips.alarms.get('u1'), FROZEN_NOW + 7_000, 'past the gap, a watch moves it sooner');
});

test('needsWatch: any sooner wake is booked, however little sooner; a later or equal one needs nothing', () => {
  const now = 1_000_000;
  const day = { date: '2026-10-08', trips: {}, watch: now + 60_000 };
  assert.equal(needsWatch(day, now + 55_000, now), true, 'five seconds sooner: the leave-by push has only 20 s to spare');
  assert.equal(needsWatch(day, now + 59_999, now), true);
  assert.equal(needsWatch(day, now + 60_000, now), false, 'the same wake');
  assert.equal(needsWatch(day, now + 90_000, now), false, 'later: the object plans afresh when it wakes');
  assert.equal(needsWatch({ ...day, watch: undefined }, now + 90_000, now), true, 'nothing pending');
  assert.equal(needsWatch({ ...day, watch: now - 1 }, now + 90_000, now), true, 'the pending wake has passed');
  assert.equal(needsWatch(null, now + 90_000, now), true);
});

test('a trip of another day is not today’s to skip or step', async () => {
  const FRI = `${THU + 1}:600:UTOWN`;
  const { env, call, phone, signal } = await setup({
    ...PROFILE,
    manual: [...PROFILE.manual, { ...cls(600, 'UTOWN', 'Friday'), day: THU + 1 }],
  });
  const refused = async (res) => assert.deepEqual([res.status, await res.json()], [400, { error: 'no such trip today' }]);
  await refused(await signal(phone, { kind: 'skipped', trip: FRI }));
  await refused(await call('/api/me/step', { method: 'POST', token: phone, body: { trip: FRI, to: null } }));
  assert.equal((await loadDay(env, userOf(env), FROZEN_NOW))?.trips[FRI], undefined);
  assert.equal((await signal(phone, { kind: 'skipped', trip: SECOND })).status, 200, 'a later trip today');
});

test('a profile change that keeps losing to another device saving between every read and write gives up with 409 after three tries', async () => {
  const { env, call, phone } = await setup();
  const prepare = env.DB.prepare;
  let tries = 0;
  env.DB.prepare = (sql) => {
    if (sql.startsWith('UPDATE profiles SET json = ?, updated = ? WHERE user_id = ? AND updated = ?')) {
      tries++;
      env.DB._db.prepare('UPDATE profiles SET updated = updated + 1').run();
    }
    return prepare(sql);
  };
  const r = await call('/api/me/once', { method: 'POST', token: phone, body: { to: 'COM3', atMin: 14 * 60 } });
  env.DB.prepare = prepare;
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /changed on another device/);
  assert.equal(tries, 3);
});

test('the Trip object answers 404 to a path it does not know', async () => {
  installGlobals(makeFetch({}));
  const trips = makeDurableObjects(Trip);
  assert.equal((await trips.get('u1').fetch('https://trip/nope')).status, 404);
  assert.equal((await trips.get('u1').fetch('https://trip/day', { method: 'POST', body: '{}' })).status, 404);
  assert.equal((await trips.get('u1').fetch('https://trip/nope', { method: 'POST', body: '{}' })).status, 404);
});

test('home is every home stop: from BIZ 2 the A1 to PGP, not a walk because it skips PGP Foyer', async () => {
  const feed = { BIZ2: [{ name: 'A1', arrivalTime: '3', nextArrivalTime: '9', passengers: 'low' }] };
  const t = await setup({ home: { stops: ['PGPR', 'PGP'] }, manual: [{ ...cls(540, 'BIZ2', 'GEX1015 @ LT17'), endMin: 600 }] }, { feed });
  t.clock(FROZEN_NOW + 61 * 60_000);
  const a = await t.next(t.phone);
  assert.equal(a.dest.label, 'Home');
  assert.equal(a.leave?.svc, 'A1', 'the A1 calls at PGP, two stops on');
  assert.equal(a.leave.toCode, 'PGP');
  assert.equal(a.leave.offCode, undefined, 'no crossing');
  t.clock(Date.parse(a.leave.at));
  await t.next(t.phone);
  const day = await loadDay(t.env, userOf(t.env), Date.now());
  const [[key, plan]] = Object.entries(day.plans);
  await updateTrip(t.env, userOf(t.env), { plans: { [key]: { ...plan, seen: true } }, basis: { [key]: day.revs[key] } }, Date.now());
  t.clock(Date.parse(plan.board) + ASSUME_MS);
  const on = await t.next(t.phone);
  assert.equal(on.card.phase, 'riding');
  assert.equal(on.card.ride.stops.at(-1).code, 'PGP', 'the ride is followed to PGP, where it stops, not PGP Foyer');
});

test('the spare time before a class is the same once you are on the bus: the walk from the stop it drops you at', async () => {
  const room = { ...cls(600, 'CLB', 'GEA1000 @ AS1-0201'), venue: 'AS1-0201' };
  const t = await setup({ home: { stops: ['PGP'] }, manual: [room] });
  const before = await t.next(t.phone);
  const walk = (a) => (Date.parse(a.timing.reachAt) - Date.parse(a.arriveAt)) / 1000;
  const { riding } = await seenRiding(t);
  assert.equal(before.leave.toCode, 'LT13-OPP', 'the bus gets you off at the nearer stop (183 m, not CLB at 277 m)');
  assert.equal(walk(riding), walk(before));
});

test('a one-off added once home: Today keeps the trip home, done, and plans the one-off from home', async () => {
  const at = (hhmm) => Date.parse(`2026-08-27T${hhmm}:00+08:00`);
  const t = await setup({ home: { stops: ['PGP'] }, manual: [{ ...cls(600, 'LT13', 'GEX1015 @ AS3'), endMin: 630 }] });
  t.clock(at('10:40'));
  const insidePgp = '?lat=1.2915&lon=103.7828';
  await t.next(t.phone, insidePgp);
  t.clock(at('11:45'));
  const added = await t.call('/api/me/once', { method: 'POST', token: t.phone, body: { to: 'COM3', label: 'COM 3', atMin: 720 } });
  assert.equal(added.status, 200);
  const day = await (await t.call('/api/me/day', { token: t.phone })).json();
  assert.deepEqual(
    day.items.map((i) => [i.kind, i.status, i.from]),
    [
      ['class', 'done', 'PGP'],
      ['home', 'done', 'LT13'],
      ['class', 'next', 'PGP'],
      ['home', 'later', 'COM3'],
    ],
  );
});

test("a one-off planned from home while you're already by its stop: the phone's walk replaces that plan, on Today too", async () => {
  const at = (hhmm) => Date.parse(`2026-08-27T${hhmm}:00+08:00`);
  const t = await setup(
    { home: { stops: ['PGPR'] }, manual: [{ ...cls(600, 'LT13', 'GEX1015 @ AS3'), endMin: 630 }] },
    { feed: { PGPR: [{ name: 'D2', arrivalTime: '1', nextArrivalTime: '11' }] } },
  );
  t.clock(at('12:45'));
  const added = await (
    await t.call('/api/me/once', { method: 'POST', token: t.phone, body: { to: 'COM3', label: 'COM 3', atMin: 766 } })
  ).json();
  assert.equal(added.leave.svc, 'D2', 'sent with no location: planned from home');
  t.clock(at('12:46'));
  const insideCom3 = '?lat=1.29474&lon=103.77395';
  const here = await t.next(t.phone, insideCom3);
  assert.equal(here.leave.svc, null);
  assert.equal(here.card.walkTo.name, 'COM 3');
  const day = await (await t.call(`/api/me/day${insideCom3}`, { token: t.phone })).json();
  const row = day.items.find((i) => i.key === '4:766:COM3');
  assert.ok(!row.leave?.svc, `no bus from home on Today: ${row.line}`);
});

test('the Trip object answers a request without waiting for KV: no request to it needs the calendar', async () => {
  const kv = makeKV();
  const reads = [];
  const get = kv.get.bind(kv);
  kv.get = (key, ...rest) => (reads.push(key), get(key, ...rest));
  const trips = makeDurableObjects(Trip, { ...makeEnv(kv), DB: makeD1() });
  const env = { TRIPS: trips };
  await updateTrip(env, 'u', { items: [{ key: 'home:1080', rec: { kind: 'skipped', at: FROZEN_NOW } }] }, FROZEN_NOW);
  assert.equal((await loadDay(env, 'u', FROZEN_NOW)).trips['home:1080'].kind, 'skipped');
  await clearTrip(env, 'u');
  assert.deepEqual(reads, []);
});

test('what an earlier version recorded today is read as nothing said, by the card, Today and the wake, from the object and its row', async () => {
  const time = (min) => new Date(FROZEN_NOW + min * 60_000).toISOString();
  const boarded = { svc: 'D2', stop: 'PGP', stopCode: 'PGP', alightCode: 'UTOWN', board: time(1), arrive: time(11), plate: 'PA1234A' };
  const change = { svc: 'P', stop: 'Kent Vale', stopCode: 'KV', board: time(35), arrive: time(50), alightCode: 'UTOWN' };
  const olds = [
    undefined,
    { kind: 'boarded', at: FROZEN_NOW, boarded },
    { kind: 'boarded', at: FROZEN_NOW, boarded: { ...boarded, alightCode: 'KV', change } },
    { kind: 'missed', at: FROZEN_NOW, missed: time(1) },
    { kind: 'left', at: FROZEN_NOW },
  ];
  for (const TRIP_ROWS of ['off', 'on']) {
    const said = [];
    for (const rec of olds) {
      const t = await setup();
      t.env.TRIP_ROWS = TRIP_ROWS;
      if (rec) await updateTrip(t.env, userOf(t.env), { items: [{ key: FIRST, rec }] }, FROZEN_NOW);
      const card = await t.next(t.phone);
      const day = await (await t.call('/api/me/day', { token: t.phone })).json();
      const wake = await wakeCard(t.env, t.TRIPS);
      const there = await t.next(t.phone, atStop('UTOWN'));
      const onMac = await t.next(t.mac);
      const elsewhere = await setup();
      elsewhere.env.TRIP_ROWS = TRIP_ROWS;
      if (rec) await updateTrip(elsewhere.env, userOf(elsewhere.env), { items: [{ key: FIRST, rec }] }, FROZEN_NOW);
      const off = await (await elsewhere.signal(elsewhere.phone, { kind: 'away' })).json();
      said.push({ card, day, wake: [wake.key, wake.wakeAt, wake.answer.card], there, onMac, off });
    }
    for (const s of said.slice(1)) assert.deepEqual(s, said[0]);
    assert.equal(said[0].onMac.card.phase, 'arrived', 'a class reached is recorded over it');
    assert.notEqual(said[0].off.card.kind, 'class', 'not on campus leaves no class to go to');
  }
});
