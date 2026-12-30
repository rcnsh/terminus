import test from 'node:test';
import assert from 'node:assert/strict';
import { FROZEN_NOW, asRider, installGlobals, makeDurableObjects, makeEnv, makeFetch, withRider } from './_stubs.mjs';
import { send } from './_caller.mjs';
import { Trip } from '../src/push/tripdo.ts';
import { loadDay, updateTrip } from '../src/answer/trip.ts';

const lesson = { day: 4, arriveByMin: 475, endMin: 535, to: 'COM3', venue: '', label: 'Computing' };
const deadline = FROZEN_NOW + 45 * 60_000;

async function rider(extra = {}, byStop = {}) {
  const buses = [{ name: 'D2', arrivalTime: '5', nextArrivalTime: '15', passengers: 'low' }];
  const fake = makeFetch({ byStop: { COM3: buses, PGP: buses, ...byStop } });
  installGlobals(fake);
  const env = await withRider(makeEnv(), {
    home: { stops: ['PGP'] },
    homeWalkMin: 4,
    manual: [lesson],
    places: [
      { key: 'town', to: 'UTOWN', label: 'Lunch' },
      { key: 'dorm', to: 'PGP', label: 'Dorm' },
    ],
    ...extra,
  });
  env.TRIPS = makeDurableObjects(Trip, () => env);
  const get = (q) => send(env, '/api/me/next?' + q, asRider());
  const next = async (q = '') => {
    const res = await get(q);
    assert.equal(res.status, 200, await res.clone().text());
    return res.json();
  };
  return { env, next, get, counts: fake.counts };
}

test('Elsewhere and favourites start at the recent class, just like Home', async () => {
  const { next } = await rider();
  const home = await next();
  assert.equal(home.stop.code, 'COM3');
  for (const q of ['to=UTOWN', 'place=town']) {
    const a = await next(q);
    assert.equal(a.stop.code, 'COM3');
    assert.equal(a.searchFrom, 'COM 3');
    assert.equal(a.timing, null);
  }
  assert.equal(home.searchFrom, 'COM 3');
  assert.equal((await next('to=UTOWN&lat=1.294431&lon=103.775217')).searchFrom, 'Current location');
});

test('a class at the residence stop starts at the stop without the walk from home', async () => {
  const { next } = await rider({ manual: [{ ...lesson, to: 'PGP' }], homeWalkMin: 8 });
  for (const q of ['to=UTOWN', 'place=town', 'to=UTOWN&arriveBy=' + deadline]) {
    const a = await next(q);
    assert.equal(a.searchFrom, 'PGP');
    assert.equal(a.bus.walkS, 0);
    assert.ok(a.departsAt);
    assert.equal(a.departsAt, (await next(q + '&from=PGP')).departsAt);
  }
  const home = await rider({ manual: [], homeWalkMin: 8 });
  assert.equal((await home.next('to=UTOWN')).bus.walkS, 480);
});

test('an explicit stop or saved place overrides GPS without a walk from the residence', async () => {
  const { next } = await rider();
  for (const from of ['from=PGP', 'fromPlace=dorm']) {
    const a = await next('to=UTOWN&lat=1.294431&lon=103.775217&' + from);
    assert.equal(a.stop.code, 'PGP');
    assert.equal(a.bus.walkS, 0);
    assert.equal(a.card.step, null);
  }
  assert.equal((await next('to=UTOWN')).stop.code, 'COM3');
});

test('a room keeps its walk and an arrival deadline never schedules a trip or notification', async () => {
  const { env, next } = await rider();
  const before = await loadDay(env, 'rider', FROZEN_NOW);
  const a = await next('place=town&from=COM1-0212&arriveBy=' + deadline);
  assert.equal(a.stop.code, 'COM3');
  assert.ok(a.leave.walkS > 0);
  assert.equal(a.timing.classAt, new Date(deadline).toISOString().replace('.000', ''));
  assert.match(a.card.journey.title, /arrive by/i);
  assert.equal(a.card.remindAt, null);
  assert.equal(a.card.step, null);
  assert.deepEqual(a.card.actions, []);
  assert.deepEqual(await loadDay(env, 'rider', FROZEN_NOW), before);
  assert.equal((await next()).dest.why, 'home');
});

test('a skipped or old class and a completed trip home do not become the origin', async () => {
  const { env, next } = await rider();
  await updateTrip(env, 'rider', { items: [{ key: 'home:535', rec: { kind: 'arrived', at: FROZEN_NOW } }] }, FROZEN_NOW);
  assert.equal((await next('to=UTOWN')).searchFrom, 'PGP');
  const skipped = await rider();
  await updateTrip(skipped.env, 'rider', { items: [{ key: '4:475:COM3', rec: { kind: 'skipped', at: FROZEN_NOW } }] }, FROZEN_NOW);
  assert.equal((await skipped.next('to=UTOWN')).stop.code, 'PGP');
  const old = await rider({ manual: [{ ...lesson, arriveByMin: 360, endMin: 420 }] });
  assert.equal((await old.next('to=UTOWN')).stop.code, 'PGP');
});

test('invalid planner inputs cannot silently give the normal plan or a different origin', async () => {
  const { get } = await rider();
  for (const q of [
    'from=PGP',
    'to=UTOWN&from=XYZ',
    'to=UTOWN&fromPlace=missing',
    'to=UTOWN&from=PGP&fromPlace=dorm',
    'to=UTOWN&arriveBy=abc',
    'to=UTOWN&arriveBy=' + FROZEN_NOW,
    'to=UTOWN&arriveBy=' + (deadline + 86_400_000),
  ]) {
    assert.equal((await get(q)).status, 400, q);
  }
});

test('a return from an earlier class at the same stop is not a return from this class', async () => {
  const { env, next } = await rider({ gapHours: 1, manual: [{ ...lesson, arriveByMin: 360, endMin: 380 }, lesson] });
  await updateTrip(env, 'rider', { items: [{ key: 'gap-home:COM3', rec: { kind: 'arrived', at: FROZEN_NOW - 90 * 60_000 } }] }, FROZEN_NOW);
  assert.equal((await next()).stop.code, 'COM3');
  assert.equal((await next('to=UTOWN')).stop.code, 'COM3');
});

test('the answer after a press keeps the Elsewhere starting point', async () => {
  const { env } = await rider({ manual: [lesson, { ...lesson, to: 'UTOWN', arriveByMin: 600, endMin: 660 }] });
  const res = await send(env, '/api/me/signal', { ...asRider(), method: 'POST', body: { kind: 'skipped', trip: '4:600:UTOWN' } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).searchFrom, 'COM 3');
});

test('a rider without a home or location can choose a start without changing their setup', async () => {
  const { next } = await rider({ home: null, manual: [] });
  const missing = await next('to=UTOWN');
  assert.equal(missing.searchFrom, null);
  assert.equal(missing.card.title, 'Choose a starting point');
  const manual = await next('to=UTOWN&from=PGP');
  assert.equal(manual.stop.code, 'PGP');
  assert.equal((await next()).searchFrom, null);
});

for (const [first, second, metres] of [
  ['COM1-0212', 'COM3', 232],
  ['IT', 'TECHNO-EDGE', 236],
  ['CLB', 'AS1-0201', 277],
  ['CLB', 'IT', 76],
  ['COM1-0212', 'IT', 361],
]) {
  test(`Elsewhere walks from ${first} to ${second} and back, including a deadline`, async () => {
    const { next, counts } = await rider();
    for (const [from, to] of [
      [first, second],
      [second, first],
    ]) {
      for (const when of ['', '&arriveBy=' + deadline]) {
        const a = await next(`from=${from}&to=${to}${when}`);
        const seconds = Math.round(metres / 1.3);
        assert.equal(a.foot?.s, seconds, from);
        assert.equal(a.card.walkTo.name, a.dest.label);
        assert.equal(a.card.journey.toStop, a.dest.label);
        assert.ok(a.card.journey.walk && a.card.journey.arrive);
        assert.equal(a.card.journey.walkEnd, null);
        assert.equal(a.card.remindAt, null);
        assert.equal(a.card.step, null);
        assert.equal(Date.parse(a.arriveAt), FROZEN_NOW + seconds * 1000);
        if (when) {
          assert.ok(a.card.journey.leave);
          assert.match(a.card.journey.title, /arrive by/i);
          assert.equal(Date.parse(a.leave.arrive) - Date.parse(a.leave.at), seconds * 1000);
          assert.equal(a.timing.reachAt, a.arriveAt);
        } else assert.equal(a.leave, null);
      }
    }
    assert.equal(counts.shuttle + counts.public, 0);
  });
}

test('nearby rooms have one short walk to the room, even with different primary stops', async () => {
  const { next, counts } = await rider();
  for (const to of ['COM1-0214', 'COM1-0201']) {
    const a = await next('from=COM1-0212&to=' + to + '&arriveBy=' + deadline);
    assert.ok(a.foot?.s > 0 && a.foot.s < 120);
    assert.equal(a.card.walkTo.name, to);
    assert.equal(a.card.journey.walk, '1 min');
    const back = await next('from=' + to + '&to=COM1-0212');
    assert.equal(back.foot.s, a.foot.s);
    assert.deepEqual(back.card.walkTo, { name: 'COM1-0212', lat: 1.29479, lon: 103.77401 });
  }
  assert.equal(counts.shuttle, 0);
});

test('identical endpoints and a GPS fix at the destination still count as arrived', async () => {
  const { next, counts } = await rider();
  for (const code of ['COM1-0212', 'TECHNO-EDGE', 'CLB']) assert.ok((await next(`from=${code}&to=${code}`)).arrived);
  assert.ok((await next('fromPlace=dorm&to=PGP')).arrived);
  assert.ok((await next('lat=1.294431&lon=103.775217&to=COM3')).arrived);
  assert.equal(counts.shuttle, 0);
});

test('adjusted Home searches use the residence walk only when starting at home', async () => {
  const { env, next } = await rider();
  const before = await loadDay(env, 'rider', FROZEN_NOW);
  const a = await next('fromPlace=_home&to=UTOWN&lat=1.294431&lon=103.775217');
  assert.equal(a.stop.code, 'PGP');
  assert.equal(a.bus.walkS, 240);
  for (const q of ['from=COM3', 'arriveBy=' + deadline]) {
    const back = await next('place=_home&' + q);
    assert.equal(back.dest.label, 'Home');
    assert.equal(back.dest.why, 'place');
    assert.equal(back.dest.to, 'PGP');
    assert.equal(back.stop.code, 'COM3');
    assert.equal(back.card.remindAt, null);
  }
  assert.deepEqual(await loadDay(env, 'rider', FROZEN_NOW), before);
});

test('only confirmed missing favourites are reported on a refused search', async () => {
  const { get } = await rider();
  const missing = async (q) => (await (await get(q)).json()).missingPlaces;
  assert.deepEqual(await missing('to=UTOWN&fromPlace=gone'), ['gone']);
  assert.deepEqual(await missing('place=gone&arriveBy=' + deadline), ['gone']);
  assert.equal(await missing('place=_home&fromPlace=dorm&arriveBy=bad'), undefined);
  const none = await rider({ home: null });
  assert.deepEqual((await (await none.get('to=UTOWN&fromPlace=_home')).json()).missingPlaces, ['_home']);
});

test('neighbouring rooms with missing or identical coordinates do not detour to a stop', async () => {
  const { next, counts } = await rider();
  for (const [a, b] of [
    ['E3-06-12', 'E3-06-13'],
    ['E3-06-12', 'E3'],
    ['E2A-02-01', 'E2A-03-01'],
  ]) {
    for (const [from, to] of [
      [a, b],
      [b, a],
    ]) {
      const walk = await next(`from=${from}&to=${to}&arriveBy=${deadline}`);
      assert.equal(walk.foot?.s, 60, from);
      assert.equal(Date.parse(walk.leave.arrive) - Date.parse(walk.leave.at), 60_000);
      assert.equal(walk.card.journey.to, to);
      if (a !== 'E2A-02-01') assert.equal(walk.card.walkTo, null);
    }
  }
  assert.equal(counts.shuttle, 0);
});

test('a venue outside the network is no destination, and a nearby hall still makes a local walk', async () => {
  const { next, get } = await rider();
  const outside = await get('from=BTCH18&to=DUKENUS');
  assert.equal(outside.status, 400);
  assert.equal((await outside.json()).error, 'choose a destination');
  const hall = await next('from=BTCH18&to=BTCH20');
  assert.ok(hall.foot.s > 0 && hall.foot.s < 300);
  assert.equal(hall.card.walkTo, null);
});

test('without GPS the recent class shown in Elsewhere also has its walk', async () => {
  const { next, counts } = await rider();
  const walk = await next('to=COM1-0212&arriveBy=' + deadline);
  assert.equal(walk.searchFrom, 'COM 3');
  assert.equal(walk.foot?.s, 178);
  assert.equal(counts.shuttle, 0);
});

test('sharing a secondary stop does not hide a quicker bus between buildings', async () => {
  const arrivals = (name) => [{ name, arrivalTime: '3', nextArrivalTime: '13', passengers: 'low' }];
  const { next } = await rider({}, { LT27: arrivals('A1'), 'YIH-OPP': arrivals('R2') });
  for (const [from, to, svc] of [
    ['MD10-02-01', 'RVR-SRM04', 'A1'],
    ['EW2-04-02', 'E3-06-12', 'R2'],
  ]) {
    const a = await next(`from=${from}&to=${to}`);
    assert.equal(a.bus?.svc, svc, from);
  }
});

test('both saved home stops count as Home, while crossing between the stops still takes time', async () => {
  const { next, counts } = await rider({ home: { stops: ['UHC', 'UHC-OPP'] } });
  for (const from of ['UHC', 'UHC-OPP']) {
    for (const when of ['', '&arriveBy=' + deadline]) assert.ok((await next('place=_home&from=' + from + when)).arrived, from);
  }
  assert.ok((await next('from=UHC&to=UHC-OPP')).foot?.s > 0);
  assert.equal(counts.shuttle, 0);
});
