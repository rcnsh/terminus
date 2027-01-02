import test from 'node:test';
import assert from 'node:assert/strict';

import graph from '../data/stops.json' with { type: 'json' };
import { venueAt } from '../src/timetable/nusmods.ts';
import { tripWorld } from './_tripworld.mjs';

const MIDNIGHT = Date.parse('2026-08-27T00:00:00+08:00');
const clockOf = (min) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
const minuteOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const stop = (code) => graph.stops.find((s) => s.code === code);
const cls = (arriveByMin, endMin, to, label, more = {}) => ({
  day: 4,
  arriveByMin,
  ...(endMin ? { endMin } : {}),
  to,
  label,
  venue: '',
  ...more,
});
const [UTOWN, COM3, PGP] = ['UTOWN', 'COM3', 'PGP'].map(stop);
const part = (a, b, share) => ({ lat: a.lat + (b.lat - a.lat) * share, lon: a.lon + (b.lon - a.lon) * share });
const moving =
  (...steps) =>
  (min) =>
    steps.findLast(([time]) => min >= minuteOf(time))?.[1] ?? null;

const A = cls(720, 780, 'UTOWN', 'A');
const B = cls(840, 900, 'UTOWN', 'B');
const LAB = cls(840, 900, 'COM3', 'Lab');
const HOME = { date: '2026-08-27', arriveByMin: 720, to: 'PGP', label: 'Home', home: true };

function late(venue, to, walkMin) {
  const [off, room] = [stop(to), venueAt(venue)];
  const origin = to === 'COM3' ? PGP : COM3;
  const walk = Array.from({ length: walkMin }, (_, i) => [clockOf(724 + i), part(off, room, i / walkMin)]);
  return {
    manual: [cls(720, 780, to, 'Late', { venue }), cls(840, 900, to === 'COM3' ? 'UTOWN' : 'COM3', 'Lab')],
    at: moving(['00:00', PGP], ['11:30', origin], ...walk, [clockOf(724 + walkMin), room]),
  };
}

const DAYS = {
  'at UTown all day, two classes there': { manual: [A, B], at: () => UTOWN },
  'the same, and a device with no location': { manual: [A, B], at: () => UTOWN, second: () => null },
  'on time, then COM3': { manual: [A, LAB], at: moving(['00:00', PGP], ['11:30', COM3], ['11:45', UTOWN], ['13:10', COM3]) },
  'late at 12:06, then COM3': { manual: [A, LAB], at: moving(['00:00', PGP], ['11:30', COM3], ['12:06', UTOWN], ['13:10', COM3]) },
  'late at 12:16': { manual: [A, LAB], at: moving(['00:00', PGP], ['11:30', COM3], ['12:16', UTOWN], ['13:10', COM3]) },
  'away and back before the start': { manual: [A], at: moving(['00:00', PGP], ['11:00', UTOWN], ['11:10', COM3], ['11:40', UTOWN]) },
  'away and back during the class': { manual: [A], at: moving(['00:00', PGP], ['11:40', UTOWN], ['12:20', COM3], ['12:35', UTOWN]) },
  'classes that overlap': { manual: [A, cls(730, 790, 'COM3', 'Lab')], at: moving(['00:00', PGP], ['11:40', UTOWN]) },
  'a class with no end': { manual: [cls(720, 0, 'UTOWN', 'A')], at: moving(['00:00', PGP], ['11:40', UTOWN]) },
  'a class to midnight': { manual: [cls(1380, 1440, 'UTOWN', 'N')], at: moving(['00:00', PGP], ['22:50', UTOWN]) },
  'a class just after midnight': { manual: [cls(10, 70, 'UTOWN', 'N')], at: () => UTOWN },
  'the home stop is the class stop': { home: 'UTOWN', manual: [A], at: () => UTOWN },
  'a trip home, at home all day': { once: [HOME], at: () => PGP },
  'a trip home, late': { once: [HOME], at: moving(['00:00', PGP], ['10:00', COM3], ['12:06', PGP]) },
  'a class at the home stop': {
    manual: [cls(600, 660, 'COM3', 'L'), cls(720, 780, 'PGP', 'P')],
    at: moving(['00:00', PGP], ['09:50', COM3], ['11:40', PGP]),
  },
  'a phone there and a Mac without location': {
    manual: [A, LAB],
    at: moving(['00:00', PGP], ['11:30', COM3], ['11:45', UTOWN], ['13:10', COM3]),
    second: () => null,
  },
  'a late phone and a Mac without location': {
    manual: [A, LAB],
    at: moving(['00:00', PGP], ['11:30', COM3], ['12:04', UTOWN], ['13:10', COM3]),
    second: () => null,
  },
  'late, the room beside the stop': late('BIZ2-0413B', 'BIZ2', 1),
  'late, a 200 m walk to the room': late('AS1-0301', 'CLB', 3),
  'late, a 430 m walk to the room': late('AC-SR1B', 'UTOWN', 6),
  'late, the longest walk to a room': late('RC3-B-02', 'UTOWN', 9),
  'on time at the stop, then the walk': {
    manual: [{ ...A, venue: 'AC-SR1B' }, LAB],
    at: moving(
      ['00:00', PGP],
      ['11:30', COM3],
      ['11:58', UTOWN],
      ['12:01', part(UTOWN, venueAt('AC-SR1B'), 0.3)],
      ['12:05', venueAt('AC-SR1B')],
    ),
  },
  'one stray location': { manual: [A, LAB], at: moving(['00:00', PGP], ['11:30', COM3], ['12:04', UTOWN], ['12:05', COM3]) },
  'a rough location near the class': {
    manual: [A, LAB],
    acc: 200,
    at: moving(
      ['00:00', PGP],
      ['11:30', COM3],
      ['12:04', { lat: UTOWN.lat + 0.0005, lon: UTOWN.lon }],
      ['12:07', { lat: UTOWN.lat + 0.0014, lon: UTOWN.lon }],
    ),
  },
};

function disagreements(next, day, isLocated) {
  const { card } = next;
  const key = card.tripId?.split('/')[1];
  const row = day.items.find((x) => x.key === key);
  const isThere = card.kind === 'arrived' && isLocated;
  const line = row?.line ?? '';
  return [
    row && Boolean(card.arrivedText) !== Boolean(row.arrived) && `Now ${card.arrivedText ?? next.label}, Today ${row.line}`,
    row && card.arrivedText && line !== card.arrivedText && 'two wordings',
    row && isThere && !row.arrived && `Now ${next.label}, Today ${row.line}`,
    row && card.kind === 'arrived' && /Leave by|On the/.test(line) && `Now ${next.label}, Today ${line}`,
    row && next.foot && next.leave && !next.leave.svc && / from /.test(line) && `Now walks, Today ${line}`,
    !key && day.items.some((x) => x.arrived && x.status !== 'done') && `Now ${next.label}, Today arrived`,
  ].filter(Boolean);
}

for (const [name, { home = 'PGP', manual = [], once = [], acc = 10, at, second }] of Object.entries(DAYS))
  test(`Now and Today agree each minute: ${name}`, async (t) => {
    const realNow = Date.now;
    t.after(() => (Date.now = realNow));
    const w = await tripWorld({ profile: { home: { stops: [home] }, manual, once } });
    const starts = [...manual, ...once].map((x) => x.arriveByMin);
    const isNear = (min) => min % 30 === 0 || starts.some((start) => min >= start - 40 && min < start + 75);
    const wrong = [];
    for (let min = 0; min < 1440; min++) {
      if (!isNear(min)) continue;
      w.clock(MIDNIGHT + min * 60_000);
      for (const [who, p] of [[w.phone, at(min)], ...(second ? [[w.mac, second(min)]] : [])]) {
        const query = p ? `?lat=${p.lat}&lon=${p.lon}&acc=${acc}` : '';
        const day = (await w.call('GET', `/api/me/day${query}`, who)).json;
        const next = (await w.call('GET', `/api/me/next${query}`, who)).json;
        for (const why of disagreements(next, day, p !== null)) wrong.push(`${clockOf(min)} ${why}`);
      }
    }
    assert.deepEqual(wrong, []);
  });
