import test from 'node:test';
import assert from 'node:assert/strict';

import { SHAPES } from '../src/map/campus.ts';
import { passingsOf } from '../src/map/passings.ts';
import { buildDayFile, encodeBus, mapSnapshot, windowOf } from '../src/map/timelapse.ts';

const DATE = '2026-08-26';
const { open } = windowOf(DATE);

function dayWith(buses) {
  const plates = buses.map((b) => b.plate);
  const rows = [];
  let last = open;
  const fixes = buses.flatMap((b, i) => {
    const total = SHAPES[b.svc].at.at(-1);
    return Array.from({ length: b.readings }, (_, k) => {
      const t = open + (b.start ?? 0) + k * 30_000;
      let along = b.from + b.speed * k * 30;
      if (b.loop) along %= total;
      return { t, svc: b.svc, bus: encodeBus({ plate: b.plate, lat: 1.3, lon: 103.78, along }, i) };
    });
  });
  for (const f of fixes.sort((a, b) => a.t - b.t)) {
    rows.push({ dt: f.t - last, svc: f.svc, buses: f.bus });
    last = f.t;
  }
  return buildDayFile({ date: DATE, t0: open, pollMs: 30_000, plates, rows, map: mapSnapshot() });
}

function dayAlong(svc, alongs, plate = 'PD539C') {
  const rows = alongs.map((along, k) => ({ dt: k ? 30_000 : 0, svc, buses: encodeBus({ plate, lat: 1.3, lon: 103.78, along }, 0) }));
  return buildDayFile({ date: DATE, t0: open, pollMs: 30_000, plates: [plate], rows, map: mapSnapshot() });
}

test('a reading on the far side of a road the line takes both ways is passed over, and the stops either side still count', () => {
  const at = (stop) => SHAPES.D1.at[SHAPES.D1.stops.indexOf(stop)];
  assert.deepEqual([at('LT13'), at('AS5')].map(Math.round), [3929, 4086]);
  const passed = passingsOf(dayAlong('D1', [3580, 3676, 1034, 3916, 4006, 709, 4273, 4438, 4572, 4622]));
  assert.deepEqual(
    passed.map((p) => p.stop),
    ['LT13', 'AS5', 'BIZ2'],
    'nothing at LT13-OPP or NUSS-OPP',
  );
  assert.equal(
    passed[0].t,
    open + 30_000 + Math.round(((at('LT13') - 25 - 3676) / (3916 - 3676)) * 60_000),
    "LT13's mark, 25 m before it, between the readings at 30 s and 90 s",
  );
  const moved = passingsOf(dayAlong('D1', [3580, 900, 930, 960, 990, 1020, 1300, 1400]));
  assert.deepEqual(
    moved.map((p) => p.stop),
    ['LT13-OPP', 'IT'],
    'two readings in a row that agree are where the bus is, even away from the last good one',
  );
});

test('a wrong first reading invents nothing, and a bus round the end of its line goes on', () => {
  const d1 = passingsOf(dayAlong('D1', [2212, 3090, 3300, 3510, 3720]));
  const mark = (svc, stop) => SHAPES[svc].at[SHAPES[svc].stops.indexOf(stop)] - 25;
  assert.deepEqual(
    d1.map((p) => p.stop),
    ['YIH', 'CLB'],
    'not UTOWN, which it passed before',
  );
  assert.equal(d1[0].t, open + 30_000 + Math.round(((mark('D1', 'YIH') - 3090) / 210) * 30_000));
  const k = SHAPES.K;
  const kTotal = k.at.at(-1);
  const trip = passingsOf(dayAlong('K', [kTotal - 150, kTotal - 15, kTotal, 0, 0, 300, 600, 900, 1200, 1500], 'PK1'));
  assert.ok(
    trip.some((p) => p.stop === k.stops[1]),
    `${k.stops[1]} on the next trip: ${trip.map((p) => p.stop)}`,
  );
  assert.ok(!trip.some((p) => p.stop === k.stops[0]), 'K ends at PGPR and starts again at PGP straight away: not arriving there');
  const a2 = SHAPES.A2.at.at(-1);
  const round = passingsOf(dayAlong('A2', [a2 - 300, a2 - 150, -1, 350, 650], 'PA2'));
  assert.ok(
    round.some((p) => p.stop === 'KRB'),
    `A2 round its loop's end with a reading off its line between, KRB: ${round.map((p) => p.stop)}`,
  );
  const layover = passingsOf(dayAlong('A2', [a2 - 300, a2 - 150, a2 - 10, a2 - 8, a2 - 60, 212, 350], 'PA2'));
  assert.deepEqual(
    layover.filter((p) => p.stop === 'KRB').map((p) => p.t),
    [open + 30_000 + Math.round((125 / 140) * 30_000)],
    'into Kent Ridge Bus Terminal and backing out the way it came: arriving, not again on leaving',
  );
});

test('a bus reaches each stop on its line as it passes it, round a loop too, and never "arrives" where a route starts', () => {
  const d2 = SHAPES.D2;
  const total = d2.at.at(-1);
  const loop = passingsOf(dayWith([{ plate: 'PA1A', svc: 'D2', from: total - 300, speed: 8, readings: 10, loop: true }]));
  const com3 = loop.filter((p) => p.stop === 'COM3');
  assert.equal(com3.length, 1, 'COM3 once, across the end of the line');
  assert.equal(com3[0].t, open + Math.round((275 / 8) * 1000), '275 m to the mark 25 m before the stop, at 8 m/s');

  const k = passingsOf(dayWith([{ plate: 'PA2B', svc: 'K', from: 0, speed: 8, readings: 40 }]));
  assert.ok(!k.some((p) => p.stop === 'PGP'), 'K runs PGP to PGPR: starting at PGP is not arriving there');
  const second = SHAPES.K.stops[1];
  assert.equal(k.find((p) => p.stop === second).t, open + Math.round(((SHAPES.K.at[1] - 25) / 8) * 1000));

  assert.deepEqual(
    passingsOf(
      dayWith([
        { plate: 'PA3C', svc: 'K', from: 0, speed: 8, readings: 2, start: 0 },
        { plate: 'PA3C', svc: 'K', from: 2000, speed: 0, readings: 1, start: 600_000 },
      ]),
    ).filter((p) => p.plate === 'PA3C' && p.t > open + 30_000),
    [],
    'readings too far apart say nothing',
  );
  assert.deepEqual(passingsOf(dayWith([{ plate: 'PA4D', svc: 'K', from: 0, speed: 100, readings: 5 }])), [], 'too fast: a bad fix');
});
