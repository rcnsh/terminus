import test from 'node:test';
import assert from 'node:assert/strict';

import { leaveBy } from '../src/answer/leave.ts';
import { DEFAULT_PROFILE, parseProfile } from '../src/timetable/profile.ts';
import { WALK, RIDE } from '../src/config.ts';
import { footS } from '../src/answer/format.ts';
import { venueStops } from '../src/timetable/nusmods.ts';

const NOW = Date.UTC(2026, 8, 29, 1, 0);
const MIN = 60_000;
const GRAPH = { generated: '', stops: [], routes: {}, headwayS: { D2: 600 } };
const BUF = WALK.boardBufferS * 1000;
const SLACK = 180_000;

const best = (extra = {}) => ({
  stop: { code: 'COM3', name: 'COM3', lat: 0, lon: 0 },
  svc: 'D2',
  distM: 130,
  walkS: 100,
  hops: 4,
  boardS: 300,
  rideS: 4 * RIDE.secondsPerHop,
  totalS: 300 + 4 * RIDE.secondsPerHop,
  quality: 'live',
  arrival: null,
  fetchedAt: NOW,
  fromMs: NOW,
  ambiguousBerth: false,
  ...extra,
});
const arrivals = (...etaMin) => ({
  code: 'COM3',
  arrivals: etaMin.map((m) => ({ svc: 'D2', etaS: m * 60, crowd: null, plate: null, berth: null })),
  fetchedAt: NOW,
  stale: false,
  available: true,
});
const base = { candidates: [], graph: GRAPH, walkAllS: null, nowMs: NOW };
const one = (b, sa) => ({ options: b ? [b] : [], byStop: new Map(sa ? [['COM3', sa]] : []) });
const ms = (l) => Date.parse(l.at);
const stop = (code) => ({ code, name: code, lat: 0, lon: 0 });

test('no class: the next bus minus the walk', () => {
  const l = leaveBy({ ...base, ...one(best(), arrivals(5)), arriveBy: null });
  assert.equal(ms(l), NOW + 300_000 - 100_000 - BUF);
  assert.equal(l.estimated, false);
});

test('no class: nothing to say when you must leave now', () => {
  assert.equal(leaveBy({ ...base, ...one(best({ boardS: 150 }), arrivals(2.5)), arriveBy: null }), null);
});

test('no class: a bus known only by its headway may come at once, so there is no later time to leave by', () => {
  const windowed = best({ quality: 'scheduled', boardS: 420, boardFromS: 120 });
  assert.equal(leaveBy({ ...base, ...one(windowed, arrivals()), arriveBy: null }), null);
  const timed = leaveBy({ ...base, ...one(best({ quality: 'scheduled', boardS: 420 }), arrivals()), arriveBy: null });
  assert.equal(ms(timed), NOW + 420_000 - 100_000 - BUF, 'a timetabled bus has a time of its own');
});

test('no class: untimed or no bus says nothing', () => {
  assert.equal(leaveBy({ ...base, ...one(best({ quality: 'unknown' }), undefined), arriveBy: null }), null);
  assert.equal(leaveBy({ ...base, ...one(undefined, undefined), arriveBy: null }), null);
});

test('class: the latest live bus that still makes it', () => {
  const b = best();
  const arriveBy = { atMs: NOW + 40 * MIN, venueWalkS: 0 };
  const l = leaveBy({ ...base, ...one(b, arrivals(5, 12, 25)), arriveBy });
  assert.equal(ms(l), NOW + 25 * MIN - 100_000 - BUF);
  assert.equal(Date.parse(l.board), NOW + 25 * MIN);
  assert.equal(Date.parse(l.arrive), NOW + 25 * MIN + best().rideS * 1000);
  assert.equal(l.estimated, false);
});

test('class: past the live times, projected by headway and marked estimated', () => {
  const arriveBy = { atMs: NOW + 60 * MIN, venueWalkS: 60 };
  const l = leaveBy({ ...base, ...one(best(), arrivals(5, 15)), arriveBy });
  assert.equal(ms(l), NOW + 45 * MIN - 100_000 - BUF);
  assert.equal(l.estimated, true);
});

test('class after the service has closed, with no live times: the last buses before it closes, not "leave now"', () => {
  const graph = { ...GRAPH, serviceHours: { D2: { weekday: ['07:00', '11:00'], saturday: null, sunday: null } } };
  const arriveBy = { atMs: NOW + 240 * MIN, venueWalkS: 0 };
  const b = best({ quality: 'scheduled' });
  const l = leaveBy({ ...base, graph, ...one(b, arrivals()), arriveBy });
  const closes = NOW + 120 * MIN;
  assert.equal(Date.parse(l.board), closes - 600_000, 'a headway before the close, so a bus is sure to come');
  assert.equal(ms(l), closes - 600_000 - 100_000 - BUF);
  assert.equal(Date.parse(l.arrive), closes + b.rideS * 1000);
  assert.equal(l.estimated, true);
  const soon = leaveBy({ ...base, graph, nowMs: closes - 5 * MIN, ...one(b, arrivals()), arriveBy });
  assert.equal(ms(soon), closes - 5 * MIN, 'too near the close for a headway before it: as soon as you can');
});

test('class before buses run: falls back to the candidate legs', () => {
  const arriveBy = { atMs: NOW + 120 * MIN, venueWalkS: 0 };
  const candidates = [{ stop: { code: 'PGP', name: 'PGP' }, distM: 0, walkS: 300, legs: [{ svc: 'D2', hops: 2 }] }];
  const l = leaveBy({ ...base, candidates, ...one(undefined, undefined), arriveBy });
  const latestBoard = arriveBy.atMs - SLACK - 2 * RIDE.secondsPerHop * 1000;
  assert.equal(ms(l), latestBoard - 600_000 - 300_000 - BUF);
});

test('class you cannot make: leave now, for the first bus you can catch', () => {
  const arriveBy = { atMs: NOW + 8 * MIN, venueWalkS: 0 };
  const l = leaveBy({ ...base, ...one(best(), arrivals(1, 5, 12)), arriveBy });
  assert.equal(ms(l), NOW);
  assert.equal(l.svc, 'D2');
  assert.equal(l.estimated, false);
});

test('walking: only a class gives a leave time', () => {
  assert.equal(leaveBy({ ...base, walkAllS: 400, ...one(best(), arrivals(5)), arriveBy: null }), null);
  const arriveBy = { atMs: NOW + 30 * MIN, venueWalkS: 60 };
  const l = leaveBy({ ...base, walkAllS: 400, ...one(best(), arrivals(5)), arriveBy });
  assert.equal(ms(l), arriveBy.atMs - (180 + 60 + 400) * 1000);
  assert.equal(l.estimated, false);
});

test('homeWalkMin: defaults to 5, 0 to 30 whole minutes', () => {
  const ok = () => true;
  assert.equal(DEFAULT_PROFILE.homeWalkMin, 5);
  assert.equal(parseProfile({}, ok).profile.homeWalkMin, 5);
  assert.equal(parseProfile({ homeWalkMin: 0 }, ok).profile.homeWalkMin, 0);
  assert.equal(parseProfile({ homeWalkMin: 12 }, ok).profile.homeWalkMin, 12);
  for (const bad of [-1, 31, 2.5, '5']) assert.equal(parseProfile({ homeWalkMin: bad }, ok).ok, false);
});

test('class: the latest leave across services, naming the bus and stop', () => {
  const arriveBy = { atMs: NOW + 40 * MIN, venueWalkS: 0 };
  const d2 = best();
  const a1 = best({ svc: 'A1', hops: 1, rideS: RIDE.secondsPerHop, stop: { code: 'KR', name: 'Kent Ridge Terminal', lat: 0, lon: 0 } });
  const byStop = new Map([
    ['COM3', arrivals(5, 15)],
    ['KR', { ...arrivals(28), code: 'KR', arrivals: [{ svc: 'A1', etaS: 28 * 60, crowd: null, plate: null, berth: null }] }],
  ]);
  const l = leaveBy({ ...base, options: [d2, a1], byStop, arriveBy });
  assert.equal(l.svc, 'A1');
  assert.equal(l.stop, 'KR Term');
  assert.equal(ms(l), NOW + 28 * MIN - 100_000 - BUF);
  assert.equal(l.estimated, false);
});

test('for a class, a stop further off must buy back more than its walk: walking counts sunWeight times', () => {
  const opt = (code, walkS, boardS) => best({ stop: stop(code), walkS, boardS });
  const board = (code, etaS) => [code, { ...arrivals(etaS / 60), code }];
  const f = {
    ...base,
    options: [opt('NEAR', 60, 1200), opt('FAR', 400, 1640)],
    graph: { ...GRAPH, headwayS: { D2: 3600 } },
    byStop: new Map([board('NEAR', 1200), board('FAR', 1640)]),
    arriveBy: { atMs: NOW + 40 * MIN, venueWalkS: 0, fullBusMargin: false },
  };
  assert.equal(leaveBy({ ...f, walkWeight: 1 }).stopCode, 'FAR', 'minutes as they are: the later leave');
  assert.equal(leaveBy(f).stopCode, 'NEAR', 'in the heat: 100 s at home is not worth 340 s more walking');
});

test('for a class in a room two stops serve, the walk on from each stop counts sunWeight times, as in the ranking', () => {
  const room = venueStops('COM1');
  const walkByStopS = Object.fromEntries(Object.entries(room.walkM).map(([code, m]) => [code, Math.round(m / 1.3)]));
  const extraS = walkByStopS.CLB - walkByStopS.COM3;
  assert.ok(extraS > 20, `CLB is further from COM1: ${extraS} s`);
  const opt = (svc, to, boardS) => best({ stop: stop('HOME'), svc, boardS, totalS: boardS + best().rideS, to: stop(to) });
  const toCom3 = opt('D1', 'COM3', 1600);
  const toClb = opt('D2', 'CLB', 1610);
  const endWalk = (o) => walkByStopS[o.to.code];
  const row = (svc, etaS) => ({ ...arrivals(etaS / 60).arrivals[0], svc });
  const f = {
    ...base,
    options: [toCom3, toClb],
    graph: { ...GRAPH, headwayS: { D1: 3600, D2: 3600 } },
    byStop: new Map([['HOME', { ...arrivals(), code: 'HOME', arrivals: [row('D1', 1600), row('D2', 1610)] }]]),
    endWalk,
    arriveBy: { atMs: NOW + 40 * MIN, venueWalkS: walkByStopS.COM3, walkByStopS, fullBusMargin: false },
  };
  assert.equal(leaveBy({ ...f, walkWeight: 1 }).toCode, 'CLB', 'minutes as they are: the later leave');
  const cost = (o) => o.totalS + endWalk(o) + (WALK.sunWeight - 1) * footS(o, endWalk(o));
  assert.ok(cost(toCom3) < cost(toClb), 'the ranking prefers COM3');
  assert.equal(leaveBy(f).toCode, 'COM3', 'in the heat: 10 s at home is not worth the longer walk from CLB');
});
