import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeDurableObjects, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import { cookieFor, phoneOn, send } from './_caller.mjs';
import { Trip } from '../src/push/tripdo.ts';
import { loadDay, updateTrip } from '../src/answer/trip.ts';
import { findTarget, stepFrom, stepsPastLeave, targetOf } from '../src/answer/step.ts';
import { STEP } from '../src/config.ts';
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

async function setup(profile = PROFILE) {
  const fetchImpl = makeFetch({ byStop: FEED });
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
  const home = await next(phone, q + '&place=_home');
  assert.equal(home.leave.board, again.leave.board);
  assert.equal(again.leave.board, a.card.step.later.board);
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

test('a step never gets you there sooner going later, or later going earlier', () => {
  const own = dep('D2', 'PGP', T + 10 * MIN, T + 14 * MIN, T + 30 * MIN);
  const all = [
    dep('D2', 'PGP', T, T + 4 * MIN, T + 20 * MIN),
    dep('A1', 'PGP', T + 5 * MIN, T + 9 * MIN, T + 40 * MIN),
    own,
    dep('R2', 'PGPR', T + 12 * MIN, T + 15 * MIN, T + 25 * MIN),
    dep('D2', 'PGP', T + 20 * MIN, T + 24 * MIN, T + 40 * MIN),
  ];
  const s = stepFrom({ trip: 'k', own, all, target: null, lastArriveMs: null, nowMs: T - MIN });
  assert.deepEqual(s.steps.earlier, targetOf(all[0]), 'not the A1, which leaves earlier but gets there after');
  assert.deepEqual(s.steps.later, targetOf(all[4]), 'not the R2, which leaves later but gets there sooner');
  assert.equal(s.steps.moved, false);
  const far = stepFrom({
    trip: 'k',
    own,
    all: [own, dep('D2', 'PGP', T + 80 * MIN, T + 84 * MIN, T + 100 * MIN)],
    target: null,
    lastArriveMs: null,
    nowMs: T,
  });
  assert.equal(far.steps.later, null, "past the hour after the server's bus, no Later");
});

test('a step is never to the bus already shown, though a late leave-by is now and its departure a little after', () => {
  const own = leave('R2', 'PGP', T, T + 6 * MIN, T + 15 * MIN);
  const all = [dep('R2', 'PGP', T + MIN, T + 6 * MIN, T + 15 * MIN), dep('D2', 'PGP', T + 9 * MIN, T + 14 * MIN, T + 23 * MIN)];
  const s = stepFrom({ trip: 'k', own, all, target: null, lastArriveMs: null, nowMs: T });
  assert.deepEqual(s.steps.later, targetOf(all[1]), 'late for a class: not the same R2 a minute on');
  assert.equal(s.steps.earlier, null);
  const bunched = [all[0], dep('R2', 'PGP', T + 3 * MIN, T + 8 * MIN, T + 17 * MIN), all[1]];
  const b = stepFrom({ trip: 'k', own, all: bunched, target: null, lastArriveMs: null, nowMs: T });
  assert.deepEqual(b.steps.later, targetOf(bunched[1]), 'another R2 two minutes behind, bunched, is a different bus');
});

test("a plan kept past its leave-by offers the answer's bus as the later one, until its own is due", () => {
  const iso = (t) => new Date(t).toISOString();
  const plan = { svc: 'A2', stop: 'PGP', stopCode: 'PGP', board: iso(T + 6 * MIN), leave: iso(T), arrive: iso(T + 15 * MIN) };
  const answer = leave('A2', 'UTown', T + 2 * MIN, T + 14 * MIN, T + 20 * MIN);
  const past = (l, nowMs = T + MIN, moved = false) => stepsPastLeave(plan, l, moved, 'k', nowMs);
  assert.deepEqual(past(answer), { trip: 'k', earlier: null, later: targetOf(answer), moved: false });
  assert.equal(past(answer, T + MIN, true).moved, true, 'a bus you chose: "Best bus" stays');
  assert.equal(past(answer, T - MIN), null, 'before its leave-by: none');
  assert.equal(past(answer, T + 6 * MIN), null, 'once its bus is due, you may be on it: none');
  assert.equal(past(leave('D1', 'KR-MRT', T + MIN, T + 4 * MIN, T + 12 * MIN)), null, "not later: boards before the plan's");
  assert.equal(past(leave('D1', 'KR-MRT', T + 2 * MIN, T + 8 * MIN, T + 12 * MIN)), null, 'not later: gets you there sooner');
  assert.equal(past({ ...answer, svc: null }), null, 'a walk: none');
});

test("a step drops the trip's plan, so the bus chosen becomes it on every device", async () => {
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

test("Today's leave-by for the class follows the bus stepped to", async () => {
  const { phone, call, next, step } = await setup();
  const a = await next(phone);
  const b = await (await step(phone, FIRST, a.card.step.later)).json();
  const day = await (await call('/api/me/day', { token: phone })).json();
  const row = day.items.find((x) => x.key === FIRST);
  assert.equal(row.leave.board, b.leave.board);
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

test('Home keeps a later bus separate from the next class', async () => {
  const { phone, next, step } = await setup(PROFILE);
  const q = '?place=_home&lat=1.292&lon=103.772';
  const a = await next(phone, q);
  assert.equal(a.card.step?.trip, 'place:_home');
  const b = await (await step(phone, a.card.step.trip, a.card.step.later, 'later', q)).json();
  assert.equal(b.dest.why, 'home');
  assert.equal((await next(phone, q)).card.step.moved, true);
  assert.equal((await next(phone)).dest.why, 'class');
});
