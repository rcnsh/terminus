import test from 'node:test';
import assert from 'node:assert/strict';

import { SAME_BUS_MS, choosePlan, planOfLeave, sameBus } from '../src/answer/plan.ts';
import { WAIT_EARLY_MS } from '../src/answer/phase.ts';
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
const CLASS_AT = NOW + 40 * min;
const choose = (x) => choosePlan({ located: true, classAtMs: CLASS_AT, nowMs: NOW, ...x });

test('a leave-by becomes a plan; a walk is none', () => {
  const l = {
    at: iso(NOW),
    estimated: true,
    svc: 'D2',
    stop: 'PGP',
    board: iso(NOW + 2 * min),
    arrive: iso(NOW + 12 * min),
    note: 'packed',
    stopCode: 'PGP',
  };
  assert.deepEqual(planOfLeave(l, true, 'UTOWN'), {
    svc: 'D2',
    stop: 'PGP',
    board: l.board,
    leave: l.at,
    located: true,
    arrive: l.arrive,
    note: 'packed',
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

test('the first plan is saved; the same bus again is not', () => {
  assert.deepEqual(choose({ stored: undefined, made: bus(30) }), { bus: bus(30), save: true });
  const again = bus(30, { board: iso(NOW + 30 * min + 40_000) });
  assert.deepEqual(choose({ stored: bus(30, { located: true }), made: again }), { bus: again, save: false });
});

test('the same bus is saved again when its times become live', () => {
  const r = choose({ stored: bus(30, { located: true, estimated: true }), made: bus(30) });
  assert.equal(r.save, true);
});

test('from its leave-by the plan is frozen, whatever the answer says', () => {
  const stored = bus(1, { located: true });
  assert.deepEqual(choose({ stored, made: bus(12, { svc: 'R2' }) }), { bus: stored, save: false });
  assert.deepEqual(choose({ stored, made: null, located: false }), { bus: stored, save: false });
});

test("without a location, the phone's plan is shown, not the device's own", () => {
  const stored = bus(30, { located: true });
  assert.deepEqual(choose({ stored, made: bus(25, { svc: 'R2' }), located: false }), { bus: stored, save: false });
  const same = bus(32);
  assert.deepEqual(
    choose({ stored, made: same, located: false }),
    { bus: same, save: false },
    "the same bus, its time moved on: this answer's times, the plan unchanged",
  );
  assert.deepEqual(
    choose({ stored: bus(30), made: bus(25, { svc: 'R2' }) }),
    { bus: bus(25, { svc: 'R2' }), save: true },
    'a plan made without a location is replaced by one with',
  );
});

test('at the stop, the bus you were told stays while it still gets you there in time', () => {
  const stored = bus(10, { located: true });
  assert.ok(NOW >= Date.parse(stored.leave) - WAIT_EARLY_MS);
  const other = bus(14, { svc: 'R2' });
  assert.deepEqual(choose({ stored, made: other }), { bus: stored, save: false });
  assert.deepEqual(
    choose({ stored, made: other, classAtMs: NOW + 15 * min }),
    { bus: other, save: true },
    'it would make you late: the other one',
  );
  assert.deepEqual(
    choose({ stored: bus(25, { located: true }), made: other }),
    { bus: other, save: true },
    "too early to be at the stop for it: the answer's bus",
  );
  assert.deepEqual(
    choose({ stored, made: other, classAtMs: null }),
    { bus: other, save: true },
    "a trip home has no class to be late for: the answer's bus",
  );
});

test('a bus you were told gives way when the phone is now too far from its stop to catch it', () => {
  const stored = bus(10, { located: true });
  const other = bus(14, { svc: 'R2' });
  assert.deepEqual(
    choose({ stored, made: other, walkToItsStopS: 13 * 60 }),
    { bus: other, save: true },
    'a stray fix made the plan; the phone is now a kilometre away',
  );
  assert.deepEqual(
    choose({ stored, made: null, walkToItsStopS: 13 * 60 }),
    { bus: null, save: false, drop: true },
    "from there it's a walk: the plan goes, so no device keeps it",
  );
  assert.deepEqual(
    choose({ stored, made: other, walkToItsStopS: 10 * 60 + 20 }),
    { bus: stored, save: false },
    'within reach, the bus standing at the stop for WALK.dwellS: kept',
  );
  assert.deepEqual(
    choose({ stored, made: other, walkToItsStopS: 13 * 60, atItsStop: true }),
    { bus: stored, save: false },
    'waiting at its stop, the plan stands',
  );
  const due = bus(1, { located: true });
  assert.deepEqual(
    choose({ stored: due, made: other, walkToItsStopS: 5 * 60 }),
    { bus: due, save: false },
    "from its leave-by it's frozen",
  );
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

test("a plan made without a location gives way to the phone's, past its leave-by too", () => {
  const guess = bus(1);
  const here = bus(6, { svc: 'R2', stopCode: 'COM3', located: true });
  assert.deepEqual(choose({ stored: guess, made: here }), { bus: here, save: true });
  assert.deepEqual(
    choose({ stored: guess, made: null }),
    { bus: null, save: false, drop: true },
    'where the phone is, the answer is a walk: the guess goes, rather than stay on Today',
  );
  assert.deepEqual(choose({ stored: guess, made: here, atItsStop: true }), { bus: guess, save: false }, 'waiting at its stop: kept');
  const gone = bus(-1);
  assert.deepEqual(choose({ stored: gone, made: here }), { bus: gone, save: false }, "its bus gone: kept, as only it can say you're on it");
  assert.deepEqual(
    choose({ stored: guess, made: here, located: false }),
    { bus: guess, save: false },
    'a device without a location still says it',
  );
});

test('after a missed change the saved next bus follows the feed only until it leaves', () => {
  const at = (min) => new Date(Date.parse('2026-08-27T01:45:00Z') + min * 60_000).toISOString();
  const missed = { svc: 'P', stop: 'Kent Vale', stopCode: 'KV', board: at(-10), arrive: at(5) };
  const next = (min) => ({
    svc: 'R1',
    stop: 'Kent Vale',
    stopCode: 'KV',
    leave: at(min),
    board: at(min),
    arrive: at(min + 3),
    located: true,
    missed,
  });
  const choose = (nowMin) =>
    choosePlan({ stored: next(0), made: next(2), located: true, atItsStop: true, classAtMs: null, nowMs: Date.parse(at(nowMin)) });
  assert.deepEqual([choose(-1).bus.board, choose(-1).save], [at(2), true]);
  assert.deepEqual([choose(1).bus.board, choose(1).save], [at(0), false], 'it left: the one two minutes later is another bus');
});
