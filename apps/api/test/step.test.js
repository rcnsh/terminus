import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeDurableObjects, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import { cookieFor, phoneOn, send } from './_caller.mjs';
import { Trip } from '../src/push/tripdo.ts';
import { leaveOf, loadDay, updateTrip } from '../src/answer/trip.ts';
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

const others = (a) => a.card.compare?.rows.filter((row) => !row.selected) ?? [];
const sides = (a) => {
  const { rows } = a.card.compare;
  const at = rows.findIndex((row) => row.selected);
  return { earlier: rows.slice(0, at), later: rows.slice(at + 1) };
};
const shown = (a) => a.card.compare.rows.find((row) => row.selected);
const best = (a) => a.card.compare.rows.filter((row) => row.recommended);
const boards = (a) => a.card.compare.rows.map((row) => row.journey.bus.board);

test('the list draws every bus from the journey its choice then shows, and looking does not choose', async () => {
  const { phone, next, step } = await setup();
  const a = await next(phone);
  const { trip, rows, choice, reset } = a.card.compare;
  assert.equal(trip, FIRST);
  assert.deepEqual([choice, reset], [null, null]);
  assert.deepEqual(shown(a).journey, a.card.journey);
  assert.equal(shown(a).recommended, true);
  assert.equal(shown(a).to, null);
  assert.equal(rows.filter((row) => row.selected).length, 1);
  assert.deepEqual(
    rows.map((row) => row.leaveAt),
    rows.map((row) => row.leaveAt).sort(),
  );
  assert.equal((await next(phone)).card.step.moved, false);
  for (const row of [sides(a).earlier.at(-1), sides(a).later[0]]) {
    const picked = await (await step(phone, trip, row.to)).json();
    assert.deepEqual(picked.card.journey, row.journey);
    assert.equal(picked.leave.at, row.leaveAt);
    assert.equal(picked.card.late, row.late);
    assert.equal(shown(picked).label, 'Selected');
    assert.equal(best(picked)[0].to, null);
    assert.equal(best(picked)[0].label, 'Recommended');
  }
});

test('a card read back after a lost reply says which choice is in force, as it was sent', async () => {
  const { phone, mac, next, step } = await setup();
  const a = await next(phone);
  const { trip, chosen } = a.card.compare;
  assert.equal(chosen, null);
  const [early, late] = [sides(a).earlier.at(-1).to, sides(a).later[0].to];
  await step(phone, trip, late);
  for (const who of [phone, mac]) assert.deepEqual((await next(who)).card.compare.chosen, late);
  await step(mac, trip, early);
  assert.deepEqual((await next(phone)).card.compare.chosen, early, 'another device chose since');
  await step(phone, trip, null);
  assert.equal((await next(mac)).card.compare.chosen, null);
});

test('a choice is still the one that was sent once its bus runs later or is the recommended one', async () => {
  const bus = (minutes) => [{ name: 'D2', arrivalTime: String(minutes), nextArrivalTime: String(minutes + 12) }];
  const feed = { PGP: bus(20) };
  const { phone, next, step } = await setup(PROFILE, feed);
  const a = await next(phone);
  const { to } = [...sides(a).earlier, ...sides(a).later][0];
  const picked = await (await step(phone, a.card.compare.trip, to)).json();
  assert.deepEqual(picked.card.compare.chosen, to);
  const own = targetOf(a.leave);
  const best = await (await step(phone, a.card.compare.trip, own)).json();
  assert.equal(shown(best).to, null);
  assert.deepEqual(best.card.compare.chosen, own);
});

test('a stale row carries its own status even on a live card', async () => {
  const { phone, next } = await setup();
  const answer = await next(phone);
  assert.equal(answer.quality, 'live');
  const row = sides(answer).earlier.at(-1);
  const old = { ...answer.leave, ...row.to, at: row.leaveAt, stop: 'PGP', stopCode: 'PGP', bus: 'old', stale: true };
  const choices = { rows: [old], shown: 'best', recommended: 'best' };
  const card = cardFor({ ...answer, choices }, false, { key: FIRST, phase: 'idle' }, null, Date.parse(answer.asOf));
  assert.equal(card.compare.rows[0].stale, true);
  assert.equal(card.compare.rows[0].journey.live, false);
  assert.equal(card.compare.rows[1].stale, false);
});

test('a choice still counts as one, and can be undone, once its bus is the recommended one', async () => {
  const { phone, next } = await setup();
  const answer = await next(phone);
  const compareWith = (moved, trip = {}) => {
    const steps = { trip: FIRST, earlier: null, later: null, moved };
    const choices = { rows: [], shown: 'same', recommended: 'same' };
    const view = { key: FIRST, phase: 'idle', ...trip };
    return cardFor({ ...answer, steps, choices }, false, view, null, Date.parse(answer.asOf)).compare;
  };
  const { rows, choice, reset } = compareWith(true);
  assert.deepEqual([rows[0].label, rows[0].recommended, rows[0].to], ['Recommended', true, null]);
  assert.deepEqual([choice, reset], ['Your choice', 'Use recommendation']);
  for (const other of [compareWith(false), compareWith(true, { gone: true })]) assert.ok(!other?.choice && !other?.reset);
});

test('a chosen bus with only a walk to go back to is still the chosen one', async () => {
  const { phone, next } = await setup();
  const answer = await next(phone);
  const steps = { trip: FIRST, earlier: null, later: null, moved: true };
  const choices = { rows: [], shown: null, recommended: null };
  const nowMs = Date.parse(answer.leave.at) + 1000;
  const { compare } = cardFor({ ...answer, steps, choices }, false, { key: FIRST, phase: 'heading' }, null, nowMs);
  assert.deepEqual([compare.rows.length, shown({ card: { compare } }).label, compare.reset], [1, 'Selected', 'Use recommendation']);
  const gone = cardFor({ ...answer, steps, choices }, false, { key: FIRST, phase: 'heading', gone: true }, null, nowMs).compare;
  assert.ok(!gone?.reset, 'once it has gone there is nothing to choose');
});

test('a comparison names no bus outside its rows', async () => {
  const { phone, next, clock } = await setup({ ...PROFILE, manual: [cls(465, 'UTOWN', 'GEA1000 @ UTown')] }, {});
  clock(ms('2026-08-26T22:00:00Z'));
  const { card } = await next(phone);
  assert.equal(card.compare.rows[0].journey.bus.svc, 'D2');
  assert.deepEqual(Object.keys(card.compare).sort(), ['backup', 'choice', 'chosen', 'reset', 'rows', 'trip']);
  assert.equal(card.journey.backupText, null);
  assert.equal(card.journey.backup, null);
});

test('comparing earlier and later departures leaves the recommendation, Today and reminders alone', async () => {
  const { env, phone, mac, next, call } = await setup();
  const a = await next(phone);
  assert.ok(a.card.step);
  const early = sides(a).earlier.at(-1);
  const [late] = sides(a).later;
  assert.equal(early.label, 'Earlier');
  assert.equal(late.label, 'Later');
  assert.equal(early.journey.bus.stop, 'PGP');
  assert.match(early.journey.slack, /early/);
  assert.match(late.journey.slack, /early/);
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
  assert.match(sides(zh).later[0].journey.slack, /早到/);
  assert.deepEqual(
    [sides(zh).earlier[0], shown(zh), sides(zh).later[0]].map((row) => row.label),
    ['较早', '推荐', '较晚'],
  );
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
    const [row] = (await next(phone, query)).card.compare.rows;
    assert.match(row.onward, crossing);
    assert.match(row.onward, /KR MRT.*Opp KR MRT/);
    assert.match(row.onward, /09:25/);
    assert.match(row.onward, /D2/);
    assert.match(row.journey.change.changeText, crossing);
    assert.equal(row.journey.change.bus.stop, 'Opp KR MRT');
  }
});

test('a comparison expires at its own exact leave time, before the card goes stale', async () => {
  const { phone, next, clock } = await setup();
  clock(T + 30 * MIN);
  const a = await next(phone);
  const [earlier] = a.card.compare.rows;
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
    assert.deepEqual(others(a), []);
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

  const [row] = others(a);
  assert.equal(others(a).length, 1);
  assert.deepEqual(
    [row.label, row.leaveAt, row.late, row.onward, row.to.board],
    ['Later', '2026-08-27T01:59:40Z', true, 'off at Opp HSSML · 4 min walk', '2026-08-27T02:01:00Z'],
  );
  const { leave: at, walk, bus, arrive, slack, walkEndText } = row.journey;
  assert.deepEqual([at, walk, bus.board, arrive, slack, walkEndText], ['09:59', '1 min', '10:01', '10:06', '~6 min late', '4 min walk']);
  assert.match(others(await next(phone, '?lang=zh'))[0].onward, /Opp HSSML.*步行/);
  const choice = await (await step(mac, a.card.step.trip, a.card.step.later)).json();
  assert.equal(choice.card.journey.arrive, '10:06');
  assert.equal(choice.card.late, true);
  assert.equal((await next(phone)).card.journey.arrive, '10:06');
  const day = await (await call('/api/me/day', { token: phone })).json();
  assert.equal(day.items[0].leave.arrive, choice.leave.arrive);
});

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
  assert.equal(best(b).length, 1);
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

test('a trip keeps its id through a changed bus and every phase, and the same class a week later has another', async () => {
  const { phone, next, step, signal, clock } = await setup();
  const a = await next(phone);
  const { tripId } = a.card;
  assert.equal(tripId, `2026-08-27/${FIRST}`);
  await step(phone, FIRST, a.card.step.later, 'later');
  const later = await next(phone);
  assert.equal(later.card.step.moved, true);
  assert.equal(later.card.tripId, tripId);
  clock(ms(later.leave.at) + 1_000);
  const heading = await next(phone);
  assert.deepEqual([heading.card.phase, heading.card.tripId], ['heading', tripId]);
  const { svc, stopCode, board } = heading.leave;
  clock(ms(board) + 240_000);
  const riding = await next(phone, onRideQuery(svc, stopCode, 'UTOWN', rideLength(svc, stopCode, 'UTOWN') - 300));
  assert.deepEqual([riding.card.phase, riding.card.actions, riding.card.tripId], ['riding', [], tripId]);
  await signal(phone, { kind: 'skipped', trip: FIRST });
  assert.equal((await next(phone)).card.tripId, null, 'no trip left');
  clock(FROZEN_NOW + 7 * 86_400_000);
  assert.equal((await next(phone)).card.tripId, `2026-09-03/${FIRST}`);
});

test('a trip home across midnight keeps its id until the morning, planned or asked for, and the next evening has another', async () => {
  const { phone, next, clock } = await setup({ ...PROFILE, manual: [] });
  const ids = [];
  for (const at of ['2026-08-27T15:58:00Z', '2026-08-27T16:02:00Z', '2026-08-27T20:00:00Z', '2026-08-28T13:00:00Z']) {
    clock(Date.parse(at));
    const answers = [await next(phone, '?lat=1.292&lon=103.772'), await next(phone, '?lat=1.292&lon=103.772&place=_home')];
    ids.push(answers.map((a) => a.card.tripId));
  }
  const evening = ['2026-08-27/home:evening', '2026-08-27/place:_home'];
  assert.deepEqual(ids, [evening, evening, evening, ['2026-08-28/home:evening', '2026-08-28/place:_home']]);
});

test('a class that needs a stop has no trip, and the trip home keeps its id either side of it', async () => {
  const lesson = { module: 'GEA1000', venue: 'E-Hybrid_B', day: THU, arriveByMin: 1200, endMin: 1260 };
  const { phone, next, clock } = await setup({ ...PROFILE, manual: [], unresolved: [lesson] });
  const seen = [];
  for (const at of ['18:10', '18:40', '20:30', '21:05']) {
    clock(ms(`2026-08-27T${at}:00+08:00`));
    const [here, nowhere, home] = await Promise.all(
      ['?lat=1.292&lon=103.772', '', '?lat=1.292&lon=103.772&place=_home'].map((q) => next(phone, q)),
    );
    assert.equal(nowhere.card.tripId, null, 'the trip home needs a position');
    assert.equal(home.card.tripId, '2026-08-27/place:_home');
    seen.push([here.card.tripId, here.card.choose ? here.card.phase : 'trip']);
  }
  const home = ['2026-08-27/home:evening', 'trip'];
  const needsStop = [null, 'idle'];
  assert.deepEqual(seen, [home, needsStop, needsStop, home]);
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

test('an updated card recomputes comparisons, with no earlier option once heading or any when riding', async () => {
  const { phone, next, clock } = await setup();
  const a = await next(phone);
  clock(ms(a.leave.at) - 4 * 60_000);
  const due = await next(phone);
  assert.notDeepEqual(due.card.compare, a.card.compare);
  clock(ms(due.leave.at) + 30_000);
  const b = await next(phone);
  assert.equal(b.card.phase, 'heading');
  assert.deepEqual(sides(b).earlier, []);
  assert.ok(sides(b).later.length > 0);
  const { svc, stopCode, board } = b.leave;
  clock(ms(board) + ASSUME_MS + 60_000);
  const d = await next(phone, onRideQuery(svc, stopCode, 'UTOWN', rideLength(svc, stopCode, 'UTOWN') - 300));
  assert.equal(d.card.phase, 'riding');
  assert.equal(d.card.compare, null);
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
  assert.equal(others(due)[0].journey.leave, '09:49');
  assert.deepEqual(others(heading), others(due));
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
  const step = { trip: 'k', target: null };
  const past = (l, nowMs = T + MIN) =>
    stepsPastLeave(plan, { rows: [{ ...l, bus: 'b' }], shown: 'b', recommended: 'b' }, step, nowMs, null).steps;
  assert.deepEqual(past(answer), { trip: 'k', earlier: null, later: targetOf(answer), moved: false });
  assert.equal(past(answer, T - MIN), null, 'before its leave-by: none');
  assert.equal(past(answer, T + 6 * MIN), null, 'once its bus is due, you may be on it: none');
  assert.equal(past(leave('D1', 'KR-MRT', T + MIN, T + 4 * MIN, T + 12 * MIN)), null, "not later: boards before the plan's");
  assert.equal(past(leave('D1', 'KR-MRT', T + 2 * MIN, T + 8 * MIN, T + 12 * MIN)), null, 'not later: gets you there sooner');
  const hour = leave('D1', 'KR-MRT', T + 60 * MIN, T + 65 * MIN, T + 80 * MIN);
  assert.deepEqual(past(hour).later, targetOf(hour));
  assert.equal(past({ ...hour, at: iso(T + 60 * MIN + 1000) }), null);
  assert.equal(stepsPastLeave(plan, undefined, step, T + MIN, null).steps, null, 'a walk: none');
  const chosen = { trip: 'k', target: targetOf(leaveOf(plan)) };
  const back = {
    steps: { trip: 'k', earlier: null, later: null, moved: true },
    choices: { rows: [], shown: null, recommended: null, chosen: chosen.target, pastLeave: true },
  };
  assert.deepEqual(stepsPastLeave(plan, undefined, chosen, T + MIN, null), back, 'a walk instead of a chosen bus: the way back');
  assert.deepEqual(stepsPastLeave(plan, undefined, chosen, T - MIN, null), back, 'a chosen bus is one before its leave-by too');
  const { leave: _leave, ...boarding } = plan;
  assert.deepEqual(stepsPastLeave(boarding, undefined, chosen, T - MIN, null), back, 'and when you are at its stop');
  assert.equal(stepsPastLeave(boarding, undefined, step, T - MIN, null).steps, null, 'at its stop with nothing chosen: none');
  assert.equal(stepsPastLeave(plan, undefined, chosen, T + 6 * MIN, null).steps, null, 'once a chosen bus is due: none');
});

test('a chosen bus the feed loses before its leave-by is still a choice, and can be undone', async () => {
  const q = `?${NEAR_COM3}`;
  const first = (i, code) => 313 + i * 137 + code.charCodeAt(0) * 31;
  const { phone, next, step, move } = await slidingFeed('UTOWN', first, 0);
  const a = await next(phone, q);
  const { to } = a.card.compare.rows.find((r) => r.to?.svc === 'D2' && r.to.stop === 'UHC-OPP');
  await step(phone, a.card.compare.trip, to, null, q);
  let kept = 0;
  for (let min = 1; min < 12; min++) {
    move(min);
    const b = await next(phone, q);
    assert.equal(b.leave.svc, 'D2');
    kept += b.leave.stale ? 1 : 0;
    const { choice, reset } = b.card.compare;
    assert.deepEqual([shown(b).label, choice, reset], ['Selected', 'Your choice', 'Use recommendation'], `at ${min}`);
  }
  assert.ok(kept, 'the plan was kept without the feed');
  const back = await (await step(phone, a.card.compare.trip, null, null, q)).json();
  assert.equal(back.card.compare.choice, null);
});

test('a choice stays while its bus can still be caught, past the limits for offering one', () => {
  const own = leave('R2', 'PGP', T, T + 6 * MIN, T + 15 * MIN);
  const far = dep('D2', 'PGP', T + 70 * MIN, T + 75 * MIN, T + 84 * MIN);
  const from = (more) => stepFrom({ trip: 'k', own, all: [far], target: targetOf(far), lastArriveMs: null, nowMs: T, ...more });
  assert.equal(from({ target: null }).steps.later, null, 'too late to offer');
  for (const more of [{}, { lastArriveMs: T + 60 * MIN }]) {
    const { steps, choices, selected } = from(more);
    assert.equal(steps.moved, true);
    assert.equal(selected, far);
    assert.ok(choices.rows.includes(far));
  }
  const gone = { svc: 'D2', stop: 'PGP', board: new Date(T + 50 * MIN).toISOString() };
  assert.equal(from({ target: gone }).steps.moved, false, 'its bus has gone, and the next one is too late to offer');
});

test('a step write clears the plan for that trip only', async () => {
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

test('choosing a bus to a room keeps its destination and the onward walk separate from the stop', async () => {
  const { phone, next, step } = await setup();
  const room = await next(phone, '?to=COM1-02-01');
  const [later] = sides(room).later;
  const chosen = await (await step(phone, room.card.step.trip, room.card.step.later)).json();
  assert.deepEqual(chosen.dest, room.dest);
  assert.equal(chosen.card.journey.arrive, later.journey.arrive);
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
  assert.deepEqual(day.steps[FIRST], current);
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
  const first = await next(phone);
  const before = boards(first);
  assert.equal(first.card.phase, 'due');
  assert.ok(before.includes('09:55'), before.join(', '));
  const choice = others(first).find((row) => row.journey.bus.board === '09:55');
  assert.equal(choice.late, true);
  const pick = async (target) => (await step(phone, FIRST, target)).json();
  const picked = await pick(choice.to);
  assert.equal(picked.card.phase, 'idle');
  assert.equal(picked.card.journey.boardAt, choice.journey.boardAt);
  assert.deepEqual(boards(picked), before);
  assert.deepEqual(boards(await next(phone)), before);
  assert.equal(best(picked).length, 1);
  assert.equal(best(picked)[0].journey.bus.board, first.card.journey.bus.board);
  assert.deepEqual(boards(await pick(picked.card.step.earlier)), before);
  assert.deepEqual(boards(await pick(best(picked)[0].to)), before);
});

test('the first and last rows keep the same chronological list on a long timetable', async () => {
  const { phone, next, step } = await setup();
  const first = await next(phone);
  for (const row of others(first)) {
    const picked = await (await step(phone, FIRST, row.to)).json();
    assert.deepEqual(boards(picked), boards(first));
    assert.equal(picked.card.journey.boardAt, row.to.board);
    assert.equal(best(picked).length, 1);
  }
});

test('the comparison includes the full run of eligible buses on each side', async () => {
  for (const query of ['', '?place=clb']) {
    const { phone, next, step } = await setup();
    const first = await next(phone, query);
    for (const direction of ['earlier', 'later']) {
      let current = first;
      for (let i = 0; i < 50 && current.card.step[direction]; i++) {
        const target = current.card.step[direction];
        assert.ok(
          others(first).some((r) => r.to.board === target.board && r.to.svc === target.svc),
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
  const first = await next(phone);
  const [row] = first.card.compare.rows;
  const picked = await (await step(phone, first.card.step.trip, row.to)).json();
  assert.equal(picked.card.journey.arrive, row.journey.arrive);
  assert.deepEqual(boards(picked), boards(first));
  assert.deepEqual(boards(await next(phone)), boards(first));
});

test('a favourite keeps the same estimated recommendation in the list', async () => {
  const { phone, next, step } = await setup(PROFILE, {});
  const q = '?place=clb';
  const { card } = await next(phone, q);
  const picked = await (await step(phone, card.step.trip, card.step.later, null, q)).json();
  assert.equal(best(picked)[0].journey.bus.board, card.journey.bus.board);
  assert.equal(best(picked)[0].journey.arrive, card.journey.arrive);
});

test('a retained departure keeps the catchable later buses within the class limit', async () => {
  const { phone, next, clock } = await setup();
  const first = await next(phone);
  let current;
  for (const delta of [-60, -1, 10, 40, 120, 240]) {
    clock(ms(first.leave.at) + delta * 1000);
    current = await next(phone);
  }
  assert.equal(current.card.phase, 'heading');
  assert.deepEqual(sides(current).earlier, []);
  assert.ok(others(current).length > 1);
  for (const row of others(current)) {
    assert.ok(ms(row.leaveAt) > ms(current.asOf));
    assert.ok(ms(row.to.board) > ms(current.leave.board));
    assert.ok(!row.late || Number(row.journey.slack.match(/\d+/)?.[0]) <= 20);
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
  at(T);
  const first = await next(phone);
  const early = others(first).find((row) => row.journey.bus.board === '09:16');
  const picked = await (await step(phone, FIRST, early.to)).json();
  at(ms(picked.leave.at) - 1000);
  const before = await next(phone);
  at(ms(picked.leave.at) + 5000);
  const after = await next(phone);
  assert.equal(after.card.phase, 'heading');
  assert.equal(after.card.journey.boardAt, picked.card.journey.boardAt);
  assert.equal(after.card.step.later.board, before.card.step.later.board);
  assert.equal(after.card.step.moved, true);
  const list = (a) => sides(a).later.map((r) => [r.leaveAt, r.recommended]);
  assert.deepEqual(list(after), list(before));
  const caught = await (await step(phone, FIRST, after.card.step.later)).json();
  assert.equal(caught.card.journey.bus.board, '09:21');
});

test('a lapsed choice does not mark a different retained bus as selected', async () => {
  const { phone, next, step, at } = await runningFeed();
  at(T);
  const { card } = await next(phone);
  const early = card.compare.rows.find((row) => row.journey.bus.board === '09:16');
  await step(phone, FIRST, early.to);
  let current;
  for (const minute of [0, 11, 16, 17, 20, 25, 30, 33, 35]) {
    at(T + minute * MIN + 5000);
    current = await next(phone);
  }
  assert.equal(current.card.phase, 'heading');
  assert.equal(current.card.journey.boardAt, new Date(T + 40 * MIN).toISOString().replace('.000Z', 'Z'));
  assert.equal(current.card.step.moved, false);
  assert.deepEqual(best(current), [shown(current)]);
});

test('a rider choosing a bus at PGP can reopen and return to the recommendation while waiting', async () => {
  const { phone, next, step, at } = await runningFeed();
  const location = '?lat=1.2918&lon=103.7803';
  at(T + 20 * MIN);
  const first = await next(phone, location);
  const earlier = others(first).find((r) => r.journey.bus.board === '09:40');
  const picked = await (await step(phone, FIRST, earlier.to, null, location)).json();
  assert.equal(picked.card.phase, 'waiting');
  const reopened = await next(phone, location);
  assert.equal(reopened.card.step, null, 'installed apps still hide the steps at the stop');
  assert.equal(shown(reopened).label, 'Selected');
  assert.equal(best(reopened)[0].journey.bus.board, first.card.journey.bus.board);
  const reset = await (await step(phone, FIRST, best(reopened)[0].to, null, location)).json();
  assert.equal(reset.card.journey.boardAt, first.card.journey.boardAt);
});

test('a chosen bus can be put back once the recommended one has left the list', async () => {
  const { phone, next, step, at } = await runningFeed();
  at(T);
  const a = await next(phone);
  assert.deepEqual([a.card.compare.choice, a.card.compare.reset], [null, null]);
  const picked = await (await step(phone, FIRST, sides(a).earlier[0].to)).json();
  assert.deepEqual([picked.card.compare.choice, picked.card.compare.reset], ['Your choice', 'Use recommendation']);
  const zh = await next(phone, '?lang=zh');
  assert.deepEqual([zh.card.compare.choice, zh.card.compare.reset], ['你的选择', '采用推荐']);
  const back = await (await step(phone, FIRST, null)).json();
  assert.deepEqual([back.card.compare.choice, back.card.compare.reset], [null, null]);
  assert.equal(shown(back).recommended, true);
});

async function slidingFeed(to, first, at) {
  const feed = {};
  const slide = (nowMs) => {
    for (const code of ['COM3', 'COM2', 'UTOWN', 'CLB', 'LT13', 'LT13-OPP', 'AS5', 'BIZ2', 'HSSML-OPP', 'UHC-OPP', 'YIH', 'YIH-OPP'])
      feed[code] = ['D2', 'R2', 'D1', 'A1', 'A2', 'K'].map((name, i) => {
        const eta = (((first(i, code) - (nowMs - T) / 1000) % 900) + 900) % 900 || 900;
        return { name, nextArrivals: [{ eta_s: eta }, { eta_s: eta + 900 }] };
      });
  };
  const s = await setup({ home: { stops: ['PGP'] }, manual: [cls(600, to, 'X @ Y')], places: [{ key: 'p', label: 'P', to }] }, feed);
  const move = (min) => {
    slide(T + min * MIN);
    s.clock(T + min * MIN);
  };
  move(at);
  return { ...s, move };
}

const NEAR_COM3 = 'lat=1.2944&lon=103.775';

test('a choice ends at the time its row gave, whatever the trip', async () => {
  const evening = 12 * 60 + 5;
  const nearAs5 = 'lat=1.292&lon=103.772';
  for (const [name, q, trip, from, end] of [
    ['a class', `?${NEAR_COM3}`, FIRST, 0, 'board'],
    ['a class, with no location', '', FIRST, 0, 'board'],
    ['a favourite', `?${NEAR_COM3}&place=p`, 'place:p', 0, 'leave'],
    ['a favourite, with no location or live time', '?place=p', 'place:p', 0, 'estimate'],
    ['a search', `?${NEAR_COM3}&to=UTOWN`, 'to:UTOWN', 0, 'leave'],
    ['the evening trip home', `?${nearAs5}`, 'home:evening', evening, 'leave'],
    ['Home', `?${nearAs5}&place=_home`, 'place:_home', 0, 'board'],
    ['Home in the evening', `?${nearAs5}&place=_home`, 'place:_home', evening, 'board'],
  ]) {
    const { phone, next, step, move } = await slidingFeed('UTOWN', (i) => 240 + i * 97, from);
    const a = await next(phone, q);
    assert.equal(a.card.compare.trip, trip, name);
    for (const row of a.card.compare.rows) assert.equal(row.keptUntil === null, row.to === null, name);
    const row = sides(a).later.find((r) => r.to && ms(r.to.board) - ms(r.leaveAt) > MIN);
    const expected = { board: ms(row.to.board), leave: ms(row.leaveAt), estimate: ms(row.leaveAt) + 3 * MIN };
    assert.equal(ms(row.keptUntil), expected[end], name);
    const picked = await (await step(phone, trip, row.to, null, q)).json();
    assert.deepEqual(picked.card.compare.chosen, row.to, name);
    const ends = (ms(row.keptUntil) - T) / MIN;
    const isChosen = async (min) => {
      move(min);
      const { compare } = (await next(phone, q)).card;
      return compare?.chosen != null;
    };
    for (let min = from + 1; min < ends - 1 / 60; min++)
      for (const at of [min, min + 0.25 / 60]) assert.equal(await isChosen(at), true, `${name}: ${at - ends} min`);
    assert.equal(await isChosen(ends - 1 / 60), true, `${name}: just before`);
    assert.equal(await isChosen(ends + 1 / 60), false, `${name}: just after`);
  }
});

test('a chosen bus stays when a walk becomes the best way, and can be put back', async () => {
  for (const q of [`?${NEAR_COM3}`, `?${NEAR_COM3}&place=p`]) {
    const { phone, next, step, move } = await slidingFeed('CLB', (i) => 240 + i * 97, 20);
    const a = await next(phone, q);
    const { trip } = a.card.compare;
    const { to } = sides(a).later.find((r) => r.to.svc === 'R2' && Date.parse(r.leaveAt) < Date.parse(r.to.board));
    const picked = await (await step(phone, trip, to, null, q)).json();
    let walked = false;
    for (const min of [21, 22, 23, 24]) {
      move(min);
      const b = await next(phone, q);
      if (Date.parse(shown(b).leaveAt) <= T + min * MIN) break;
      assert.equal(b.leave.svc, picked.leave.svc, `${q} at ${min}`);
      assert.equal(shown(b).label, 'Selected');
      assert.equal(b.card.compare.reset, 'Use recommendation');
      walked ||= best(b).length === 0;
    }
    assert.ok(walked, `${q}: a walk was the best way`);
    const back = await (await step(phone, trip, null, null, q)).json();
    assert.ok(!back.steps?.moved);
    assert.ok(!back.leave?.svc && back.card.journey.bus == null, 'back to the walk');
  }
});

test('past its leave-by a chosen bus is never called the recommended one', async () => {
  const q = `?${NEAR_COM3}`;
  const first = (i, code) => 130 + i * 137 + code.charCodeAt(0) * 31;
  const { phone, next, step, move } = await slidingFeed('UTOWN', first, 25);
  const a = await next(phone, q);
  const to = others(a).find((r) => r.to?.svc === 'R2' && r.to.stop === 'HSSML-OPP').to;
  const picked = await (await step(phone, a.card.compare.trip, to, null, q)).json();
  const leaves = (Date.parse(picked.leave.at) - T) / MIN;
  for (const min of [leaves - 0.5, leaves + 0.1, leaves + 0.5]) {
    move(min);
    const b = await next(phone, q);
    assert.equal(b.leave.svc, 'R2');
    assert.deepEqual([shown(b).label, shown(b).recommended, b.card.compare.reset], ['Selected', false, 'Use recommendation'], `at ${min}`);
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
