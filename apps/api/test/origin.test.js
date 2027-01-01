import test from 'node:test';
import assert from 'node:assert/strict';
import { FROZEN_NOW, asRider, installGlobals, makeDurableObjects, makeEnv, makeFetch, withRider } from './_stubs.mjs';
import { send } from './_caller.mjs';
import { onRideQuery, rideLength } from './_ride.mjs';
import { Trip } from '../src/push/tripdo.ts';
import { loadDay, updateTrip } from '../src/answer/trip.ts';

const MIN = 60_000;
const KR_MRT = 'lat=1.2949&lon=103.7843&acc=10';
const AT_PGP = 'lat=1.2915&lon=103.7828&acc=5';
const buses = [
  { name: 'D2', arrivalTime: '6', nextArrivalTime: '16', passengers: 'low' },
  { name: 'A1', arrivalTime: '9', nextArrivalTime: '19', passengers: 'low' },
  { name: 'A2', arrivalTime: '7', nextArrivalTime: '17', passengers: 'low' },
  { name: 'D1', arrivalTime: '8', nextArrivalTime: '18', passengers: 'low' },
];
const byStop = Object.fromEntries(['KR-MRT', 'KR-MRT-OPP', 'PGP', 'PGPR', 'COM3', 'UTOWN', 'CLB'].map((code) => [code, buses]));
const lesson = (arriveByMin, to, label, venue = '') => ({ day: 4, arriveByMin, endMin: arriveByMin + 60, to, venue, label });
const coming = lesson(600, 'COM3', 'CS1010S @ COM1', 'COM1-0212');

async function rider(profile = {}) {
  let now = FROZEN_NOW;
  const fake = makeFetch({ byStop });
  installGlobals(fake, now);
  Date.now = () => now;
  const env = await withRider(makeEnv(), { home: { stops: ['KR-MRT'] }, homeWalkMin: 5, manual: [coming], ...profile });
  env.TRIPS = makeDurableObjects(Trip, () => env);
  const next = async (q = '', options = {}) => {
    const res = await send(env, `/api/me/next?${q}`, { ...asRider(), ...options });
    assert.equal(res.status, 200, await res.clone().text());
    return res.json();
  };
  const at = (ms) => {
    now = ms;
    installGlobals(fake, now);
    Date.now = () => now;
  };
  return { env, next, at, fake };
}

test('a trip from home names the home stop, apart from the side to board at', async () => {
  const { next } = await rider();
  const a = await next();
  assert.equal(a.origin.label, 'KR MRT');
  assert.equal(a.origin.text, 'From KR MRT');
  assert.equal(a.card.journey.bus.stop, 'Opp KR MRT');
  assert.equal((await next('lang=zh')).origin.text, '从 KR MRT 出发');
});

test('the search for the same trip keeps its room and its deadline', async () => {
  const { next } = await rider();
  const { trip } = (await next()).origin;
  const classAt = FROZEN_NOW - (FROZEN_NOW % (24 * 60 * MIN)) + 2 * 60 * MIN;
  assert.deepEqual(trip, { to: 'COM1-0212', label: 'COM1-0212', arriveBy: classAt });
  const same = await next(`to=${trip.to}&arriveBy=${trip.arriveBy}&from=UTOWN`);
  assert.equal(same.origin.text, 'From UTown');
  assert.equal(same.origin.trip, undefined);
  assert.equal(Date.parse(same.timing.classAt), classAt);
  assert.equal((await next()).origin.label, 'KR MRT');
});

test('a class with no room known is searched for by its stop', async () => {
  const { next } = await rider({ manual: [lesson(600, 'UTOWN', 'Gym')] });
  const { trip } = (await next()).origin;
  assert.equal(trip.to, 'UTOWN');
  assert.equal(trip.label, 'UTown');
});

test('a class that has started leaves the passed deadline out', async () => {
  const { next, at } = await rider();
  at(FROZEN_NOW + 65 * MIN);
  const a = await next();
  assert.equal(a.origin.label, 'KR MRT');
  assert.equal('arriveBy' in a.origin.trip, false);
});

test('after a class the start is its room, and a search starts there too', async () => {
  const { next } = await rider({ manual: [lesson(470, 'COM3', 'CS2030 @ COM1', 'COM1-0212'), lesson(600, 'UTOWN', 'GEA1000 @ UTown')] });
  assert.equal((await next()).origin.text, 'From COM1-0212');
  assert.equal((await next('place=_home')).origin.text, 'From COM1-0212');
  assert.equal((await next('to=CLB')).origin.text, 'From COM1-0212');
});

test('a favourite chosen as the start keeps the name the rider gave it', async () => {
  const { next } = await rider({ places: [{ key: 'gym', to: 'UTOWN', label: 'Gym' }] });
  assert.equal((await next('to=CLB&fromPlace=gym')).origin.label, 'Gym');
  assert.equal((await next('to=CLB&fromPlace=_home')).origin.label, 'KR MRT');
  assert.equal((await next(`to=CLB&from=UTOWN&${KR_MRT}`)).origin.label, 'UTown');
});

test('an answer from a location names no start, and one too rough to use names the home stop', async () => {
  const { next } = await rider();
  assert.equal((await next(KR_MRT)).origin, null);
  assert.equal((await next(`to=CLB&${KR_MRT}`)).origin, null);
  const rough = await rider();
  assert.equal((await rough.next('lat=1.3&lon=103.77&acc=2000')).origin.label, 'KR MRT');
});

test('a bus chosen from where another device was is not said to be from home', async () => {
  const { next } = await rider({ home: { stops: ['UTOWN'] } });
  assert.equal((await next()).origin.label, 'UTown');
  await next(AT_PGP);
  const kept = await next();
  assert.match(kept.card.journey.bus.stop, /^PGP/);
  assert.equal(kept.origin, null);
});

test('nothing to start from, no trip, a day off and a passed day name no start', async () => {
  const cases = {
    'no home': { home: null },
    'no timetable': { manual: [] },
    'needs a stop': { manual: [], unresolved: [{ module: 'HSI1000', venue: 'Nowhere', day: 4, arriveByMin: 600, endMin: 660 }] },
  };
  for (const [name, profile] of Object.entries(cases)) {
    const { next } = await rider(profile);
    assert.equal((await next()).origin, null, name);
  }
  const { env, next } = await rider();
  await updateTrip(env, 'rider', { items: [{ key: '4:600:COM3', rec: { kind: 'skipped', at: FROZEN_NOW, away: true } }] }, FROZEN_NOW);
  assert.equal((await next()).origin, null);
});

test('on the bus there is no start', async () => {
  const { next, at } = await rider({ home: { stops: ['PGP'] }, manual: [lesson(600, 'UTOWN', 'GEA1000 @ UTown')] });
  const { leave } = await next(AT_PGP);
  at(Date.parse(leave.board) + 5 * MIN);
  await next(onRideQuery(leave.svc, leave.stopCode, 'UTOWN', rideLength(leave.svc, leave.stopCode, 'UTOWN') - 400).slice(1));
  const a = await next();
  assert.equal(a.card.phase, 'riding');
  assert.equal(a.origin, null);
});

test('changing the start of one trip saves nothing', async () => {
  const { env, next } = await rider();
  await next();
  const before = JSON.stringify(await loadDay(env, 'rider', FROZEN_NOW));
  const { trip } = (await next()).origin;
  await next(`to=${trip.to}&arriveBy=${trip.arriveBy}&from=UTOWN`);
  assert.equal(JSON.stringify(await loadDay(env, 'rider', FROZEN_NOW)), before);
});
