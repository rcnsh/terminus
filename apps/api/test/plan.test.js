import test from 'node:test';
import assert from 'node:assert/strict';

import { SAME_BUS_MS, planOfLeave, sameBus } from '../src/answer/plan.ts';
import { reachedEarly } from '../src/timetable/profile.ts';
import { FROZEN_NOW, installGlobals, makeFetch } from './_stubs.mjs';

const NOW = Date.parse('2026-08-27T01:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const min = 60_000;
const bus = (board, extra = {}) => ({
  svc: 'D2',
  stop: 'PGP',
  stopCode: 'PGP',
  board: iso(NOW + board * min),
  leave: iso(NOW + (board - 2) * min),
  arrive: iso(NOW + (board + 10) * min),
  alightCode: 'UTOWN',
  ...extra,
});

test('a leave-by becomes a plan; a walk is none', () => {
  const l = {
    at: iso(NOW),
    estimated: true,
    svc: 'D2',
    stop: 'PGP',
    board: iso(NOW + 2 * min),
    arrive: iso(NOW + 12 * min),
    stopCode: 'PGP',
  };
  assert.deepEqual(planOfLeave(l, true, 'UTOWN'), {
    svc: 'D2',
    stop: 'PGP',
    board: l.board,
    leave: l.at,
    located: true,
    arrive: l.arrive,
    estimated: true,
    stopCode: 'PGP',
    alightCode: 'UTOWN',
  });
  assert.equal(planOfLeave({ ...l, svc: null, board: null }, true, 'UTOWN'), null);
  assert.equal(planOfLeave(null, true, 'UTOWN'), null);
});

test('the same bus: same service and stop, within a few minutes', () => {
  assert.ok(sameBus(bus(10), bus(10, { board: iso(NOW + 10 * min + SAME_BUS_MS) })));
  assert.ok(!sameBus(bus(10), bus(10, { board: iso(NOW + 10 * min + SAME_BUS_MS + 1) })));
  assert.ok(!sameBus(bus(10), bus(10, { svc: 'R2' })));
  assert.ok(!sameBus(bus(10), bus(10, { stopCode: 'PGPR' })));
  assert.ok(!sameBus(undefined, bus(10)));
});

test('a class reached before it starts is where you are', () => {
  installGlobals(makeFetch({}));
  const cls = (arriveByMin, to) => ({ day: 4, arriveByMin, endMin: arriveByMin + 60, to, label: to, venue: '' });
  const profile = { home: { stops: ['PGP'] }, places: [], usual: [], once: [], trips: [], manual: [cls(600, 'UTOWN'), cls(720, 'COM3')] };
  const done = new Set(['4:600:UTOWN']);
  assert.equal(reachedEarly(profile, FROZEN_NOW, done)?.to, 'UTOWN', 'at 09:00, before 10:00');
  assert.equal(reachedEarly(profile, FROZEN_NOW + 61 * min, done), null, 'once it has started, no');
  assert.equal(reachedEarly(profile, FROZEN_NOW, new Set()), null, 'not reached');
});
