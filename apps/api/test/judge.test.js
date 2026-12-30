import test from 'node:test';
import assert from 'node:assert/strict';

import { MOVED_S, judgeTrip } from '../src/answer/judge.ts';
import { ASSUME_MS, WAIT_EARLY_MS } from '../src/answer/phase.ts';
import { GRAPH } from '../src/answer/graph.ts';
import { footM } from '../src/answer/walk.ts';
import { onRide, rideLength } from './_ride.mjs';
import { withoutMeasuredHeadways } from './_headways.mjs';

withoutMeasuredHeadways();

const NOW = Date.parse('2026-08-27T01:00:00Z');
const min = 60_000;
const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');
const CLASS_AT = NOW + 40 * min;
const SPEED = 1.3;

const stop = (code) => GRAPH.stops.find((s) => s.code === code);
const at = (code) => ({ lat: stop(code).lat, lon: stop(code).lon });
const NOWHERE = { lat: null, lon: null };
const NEAR_PGP = { lat: stop('PGP').lat + 0.001, lon: stop('PGP').lon };
const SEVEN_MIN_FROM_PGP = { lat: stop('PGP').lat + 0.004, lon: stop('PGP').lon };
const walkToPgpS = (p) => footM(p.lat, p.lon, stop('PGP')) / SPEED;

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

const found = (b, more = {}) => ({
  asOf: iso(NOW),
  stop: { code: b?.stopCode ?? '', name: '', confidence: 1 },
  arrivals: [],
  leave: b
    ? { at: b.leave, svc: b.svc, stop: b.stop, stopCode: b.stopCode, board: b.board, arrive: b.arrive, estimated: b.estimated === true }
    : null,
  ...more,
});

function boards() {
  const asked = [];
  return {
    asked,
    secondBus: async (b) => (asked.push(`second ${b.change.svc}`), { change: b.change, live: false }),
    nextArrival: async (b) => (asked.push(`next ${b.svc}`), null),
  };
}

function trip({
  stored,
  boardingChoice = () => ({ walkS: null }),
  made = null,
  from = NEAR_PGP,
  classAtMs = CLASS_AT,
  fresh = found(made),
  home = null,
} = {}) {
  const searched = [];
  const search = async (setOff) => (searched.push(setOff), fresh);
  return { now: { at: from, stored, to: 'UTOWN', classAtMs, home, speedMs: SPEED, boardingChoice, search }, searched };
}

test('a replacement for an old choice must allow time to board after the saved walk', async () => {
  const stored = bus(25, { located: true, walkS: 300 });
  const legacyTarget = { svc: 'D2', stop: 'PGP', board: iso(NOW + 20 * min) };
  for (const spare of [19, 20]) {
    const fresh = found(bus(5, { board: iso(NOW + (300 + spare) * 1000), leave: iso(NOW + (spare - 20) * 1000) }));
    fresh.leave.walkS = 300;
    const { now } = trip({ stored, from: NOWHERE, fresh });
    const j = await judgeTrip({ ...now, legacyTarget }, NOW);
    assert.equal(j.retire, spare === 19 ? undefined : null);
  }
});

const withBoards = async (given, nowMs = NOW) => {
  const t = trip(given);
  const look = boards();
  return { ...(await judgeTrip(t.now, nowMs, look)), searched: t.searched, asked: look.asked };
};

const remembered = async (given, nowMs = NOW) => {
  const t = trip(given);
  return { ...(await judgeTrip(t.now, nowMs)), searched: t.searched };
};

const named = (b) => (b ? [b.svc, b.stopCode, b.board] : null);
const D2 = (board, extra) => named(bus(board, extra));
const R2 = (board) => named(bus(board, { svc: 'R2' }));

test('the first plan is remembered; the same bus again is not', async () => {
  const first = await withBoards({ made: bus(30) });
  assert.equal(first.is, 'planned');
  assert.deepEqual(named(first.bus), D2(30));
  assert.deepEqual(named(first.remember), D2(30));
  assert.equal(first.remember.located, true, 'made with a location');
  const again = bus(30, { board: iso(NOW + 30 * min + 40_000) });
  const second = await withBoards({ stored: bus(30, { located: true }), made: again });
  assert.equal(second.bus.board, again.board, 'this search’s times');
  assert.equal(second.remember, undefined);
});

test('a plan made without a location is remembered only once the trip is due', async () => {
  const early = await withBoards({ made: bus(30), from: NOWHERE });
  assert.deepEqual([early.phase, early.remember], ['idle', undefined]);
  const due = await withBoards({ made: bus(6), from: NOWHERE });
  assert.equal(due.phase, 'due');
  assert.deepEqual(named(due.remember), D2(6));
  assert.equal(due.remember.located, undefined);
});

test('the same bus is remembered again when its times become live', async () => {
  const j = await withBoards({ stored: bus(30, { located: true, estimated: true }), made: bus(30) });
  assert.deepEqual(named(j.remember), D2(30));
  assert.equal(j.remember.estimated, undefined);
});

test('from its leave-by the plan is frozen, whatever a search finds', async () => {
  const stored = bus(1, { located: true });
  const other = await withBoards({ stored, made: bus(12, { svc: 'R2' }) });
  assert.equal(other.bus, stored);
  assert.deepEqual([other.kept, other.remember], [true, undefined]);
  const walk = await withBoards({ stored, made: null, from: NOWHERE });
  assert.equal(walk.bus, stored);
});

test("without a location, the phone's plan is the bus, not the device's own", async () => {
  const stored = bus(30, { located: true });
  const other = await withBoards({ stored, made: bus(25, { svc: 'R2' }), from: NOWHERE });
  assert.equal(other.bus, stored);
  assert.equal(other.remember, undefined);
  const moved = await withBoards({ stored, made: bus(32), from: NOWHERE });
  assert.deepEqual(named(moved.bus), D2(32), 'the same bus, its time moved on: this search’s times');
  assert.equal(moved.remember, undefined, 'the plan unchanged');
  const located = await withBoards({ stored: bus(30), made: bus(25, { svc: 'R2' }) });
  assert.deepEqual(named(located.bus), R2(25));
  assert.deepEqual(named(located.remember), R2(25), 'a plan made without a location is replaced by one with');
});

test('near the stop, the bus you were told stays while it still gets you there in time', async () => {
  const stored = bus(10, { located: true });
  assert.ok(NOW >= Date.parse(stored.leave) - WAIT_EARLY_MS);
  const other = bus(14, { svc: 'R2' });
  const told = await withBoards({ stored, made: other });
  assert.equal(told.bus, stored);
  assert.equal(told.remember, undefined);
  const late = await withBoards({ stored, made: other, classAtMs: NOW + 15 * min });
  assert.deepEqual(named(late.remember), R2(14), 'it would make you late: the other one');
  const early = await withBoards({ stored: bus(25, { located: true }), made: other });
  assert.deepEqual(named(early.remember), R2(14), 'too early to be at the stop for it: the search’s bus');
  const home = await withBoards({ stored, made: other, classAtMs: null });
  assert.deepEqual(named(home.remember), R2(14), 'a trip home has no class to be late for: the search’s bus');
});

test('a bus you were told gives way when the phone is now too far from its stop to catch it', async () => {
  const stored = bus(10, { located: true });
  const other = bus(14, { svc: 'R2' });
  assert.ok(walkToPgpS(at('UTOWN')) > 13 * 60);
  const far = await withBoards({ stored, made: other, from: at('UTOWN') });
  assert.deepEqual(named(far.remember), R2(14), 'a stray fix made the plan; the phone is now a kilometre away');
  const walk = await withBoards({ stored, made: null, from: at('UTOWN') });
  assert.deepEqual([walk.bus, walk.remember], [null, null], 'from there it is a walk: the plan goes, so no device keeps it');
  assert.ok(walkToPgpS(SEVEN_MIN_FROM_PGP) < 10 * 60);
  const within = await withBoards({ stored, made: other, from: SEVEN_MIN_FROM_PGP });
  assert.equal(within.bus, stored, 'within reach: kept');
  const waiting = await withBoards({ stored, made: other, from: at('PGP') });
  assert.equal(waiting.bus, stored, 'waiting at its stop, the plan stands');
  const due = bus(1, { located: true });
  const frozen = await withBoards({ stored: due, made: other, from: SEVEN_MIN_FROM_PGP });
  assert.equal(frozen.bus, due, 'from its leave-by it is frozen');
});

test("a plan made without a location gives way to the phone's, past its leave-by too", async () => {
  const guess = bus(1);
  const here = bus(6, { svc: 'R2', stopCode: 'COM3' });
  const replaced = await withBoards({ stored: guess, made: here });
  assert.deepEqual(named(replaced.remember), named(here));
  const walk = await withBoards({ stored: guess, made: null });
  assert.deepEqual([walk.bus, walk.remember], [null, null], 'where the phone is, the answer is a walk: the guess goes');
  const waiting = await withBoards({ stored: guess, made: here, from: at('PGP') });
  assert.equal(waiting.bus, guess, 'waiting at its stop: kept');
  const gone = bus(-1);
  assert.equal((await withBoards({ stored: gone, made: here })).bus, gone, 'its bus gone: kept, as only it can say you are on it');
  assert.equal((await withBoards({ stored: guess, made: here, from: NOWHERE })).bus, guess, 'a device without a location still says it');
});

test('a walk to class clears the reachable bus, but a missing answer does not', async () => {
  const stored = bus(30, { located: true });
  const fresh = found(null, { foot: { s: 420 }, leave: { at: iso(NOW + 20 * min) } });
  const walk = await withBoards({ stored, fresh });
  assert.equal(walk.remember, null);
  const unavailable = await withBoards({ stored, made: null });
  assert.equal(unavailable.remember, undefined);
});

test('a miss that is forgotten with its bus leaves only the miss', async () => {
  const missed = { svc: 'P', stop: 'Kent Vale', stopCode: 'KV', board: iso(NOW - 10 * min), arrive: iso(NOW + 5 * min) };
  const j = await withBoards({ stored: bus(1, { missed }), made: null });
  assert.equal(j.bus, null);
  assert.deepEqual(j.remember, { svc: 'P', stop: 'Kent Vale', stopCode: 'KV', board: null, arrive: missed.arrive, missed });
});

test('after a missed change the remembered next bus follows the feed only until it leaves', async () => {
  const missed = { svc: 'P', stop: 'Kent Vale', stopCode: 'KV', board: iso(NOW - 10 * min), arrive: iso(NOW + 5 * min) };
  const next = (m) => ({
    svc: 'R1',
    stop: 'Kent Vale',
    stopCode: 'KV',
    leave: iso(NOW + m * min),
    board: iso(NOW + m * min),
    arrive: iso(NOW + (m + 3) * min),
    located: true,
    missed,
  });
  const judged = (nowMs) => withBoards({ stored: next(0), made: next(2), from: at('KV'), classAtMs: null }, nowMs);
  const before = await judged(NOW - min);
  assert.equal(before.bus.board, next(2).board);
  assert.equal(before.remember.board, next(2).board);
  const after = await judged(NOW + min);
  assert.equal(after.bus.board, next(0).board, 'it left: the one two minutes later is another bus');
  assert.equal(after.remember, undefined);
});

test('three minutes after it left: missed at its stop, gone from anywhere else, and the search says what is next', async () => {
  const stored = bus(-4, { located: true });
  const next = bus(8, { svc: 'R2' });
  const still = await withBoards({ stored, made: next, from: at('PGP') });
  assert.deepEqual([still.phase, still.gone, still.kept], ['missed', false, false]);
  const away = await withBoards({ stored, made: next, from: NOWHERE });
  assert.deepEqual([away.gone, away.kept, away.bus], [true, false, stored]);
  assert.equal(away.remember, undefined, 'nothing says it was missed');
});

test('a fix along its road puts the rider on the bus, and that is remembered', async () => {
  const stored = bus(-4, { located: true, rideS: 600 });
  const onRoad = onRide('D2', 'PGP', 'UTOWN', rideLength('D2', 'PGP', 'UTOWN') - 300);
  const j = await withBoards({ stored, made: bus(8), from: onRoad });
  assert.equal(j.is, 'aboard');
  assert.deepEqual([j.on.phase, j.on.b.svc], ['riding', 'D2']);
  assert.deepEqual([j.remember.seen, j.remember.board], [true, stored.board]);
  const mac = await withBoards({ stored: j.remember, made: bus(8), from: NOWHERE });
  assert.equal(mac.is, 'aboard', 'a device without a location follows');
  assert.equal(mac.remember, undefined, 'already remembered');
});

test('at the class before it starts the rider is there; home is said once the trip home has had its time', async () => {
  const there = await withBoards({ fresh: found(null, { arrived: true }) });
  assert.equal(there.is, 'there');
  const home = { lastEndMs: NOW - 90 * min };
  assert.equal((await withBoards({ made: bus(5), from: NOWHERE, classAtMs: null, home })).is, 'home');
});

test('with no boards, a remembered plan answers without a search', async () => {
  const stored = bus(30, { located: true });
  for (const from of [NOWHERE, NEAR_PGP, at('PGP')]) {
    const j = await remembered({ stored, made: bus(25, { svc: 'R2' }), from });
    assert.deepEqual([j.is, j.bus, j.kept], ['planned', stored, true]);
    assert.deepEqual(j.searched, []);
  }
  const guess = await remembered({ stored: bus(4), made: bus(9, { svc: 'R2' }), from: NOWHERE });
  assert.equal(guess.bus.svc, 'D2', 'nothing says the rider is elsewhere');
  assert.deepEqual(guess.searched, []);
});

test('with no boards, a rider somewhere the plan was not made for is planned afresh, as with them', async () => {
  const stored = bus(30, { located: true, walkS: 60 });
  const fromKrMrt = bus(27, { svc: 'A1', stop: 'KR MRT', stopCode: 'KR-MRT' });
  assert.ok(walkToPgpS(at('KR-MRT')) > 60 + MOVED_S);
  const today = await remembered({ stored, made: fromKrMrt, from: at('KR-MRT') });
  const card = await withBoards({ stored, made: fromKrMrt, from: at('KR-MRT') });
  assert.deepEqual(named(today.bus), named(fromKrMrt));
  assert.deepEqual(named(today.bus), named(card.bus));
  assert.deepEqual(today.searched, [at('KR-MRT')], 'one search, from where the rider is');
  const after = await remembered({ stored: card.remember, made: fromKrMrt, from: at('KR-MRT') });
  assert.deepEqual(named(after.bus), named(fromKrMrt), 'asked after the card, the same bus');
  assert.deepEqual(after.searched, [], 'and its plan is where the rider is');
});

test('Today tolerates GPS drift but checks again when the walk shortens or the stop drops out', async () => {
  const stored = bus(30, { located: true, walkS: 110 });
  for (const [walk, searches] of [
    [130, 0],
    [90, 0],
    [80, 1],
    [140, 1],
    [null, 1],
  ]) {
    const today = await remembered({
      stored,
      from: NEAR_PGP,
      boardingChoice: () => ({ walkS: walk }),
    });
    assert.equal(today.searched.length, searches, `walk of ${walk} seconds`);
  }
});

test('with no boards, a plan made without a location is planned afresh from a fix away from its stop', async () => {
  const guess = bus(10);
  const here = bus(6, { svc: 'R2', stopCode: 'COM3' });
  const away = await remembered({ stored: guess, made: here, from: at('COM3') });
  assert.deepEqual(named(away.bus), named(here));
  assert.equal(away.searched.length, 1);
  const atIts = await remembered({ stored: guess, made: here, from: at('PGP') });
  assert.deepEqual([atIts.bus, atIts.searched], [guess, []]);
});

test('with no boards, a moved rider keeps the plan the boards would keep: frozen, or told and still in reach', async () => {
  const other = bus(14, { svc: 'R2' });
  const frozen = bus(1, { located: true });
  const told = bus(10, { located: true });
  for (const stored of [frozen, told]) {
    const today = await remembered({ stored, made: other, from: SEVEN_MIN_FROM_PGP });
    const card = await withBoards({ stored, made: other, from: SEVEN_MIN_FROM_PGP });
    assert.deepEqual([today.bus, today.searched], [stored, []]);
    assert.equal(card.bus, stored);
  }
});

test('with no boards, a bus that has gone, a plan with no leave-by and no plan at all are each searched for once', async () => {
  const next = bus(8, { svc: 'R2' });
  const gone = await remembered({ stored: bus(-4, { located: true }), made: next, from: NOWHERE });
  assert.deepEqual([gone.gone, gone.kept, gone.searched.length], [true, false, 1]);
  assert.equal((await gone.fresh()).leave.svc, 'R2', 'the row words the search');
  const { leave: _leave, ...headway } = bus(6, { located: true, estimated: true });
  const guessed = await remembered({ stored: headway, made: next, from: NOWHERE });
  assert.equal(guessed.searched.length, 1);
  const none = await remembered({ made: next, from: NOWHERE });
  assert.deepEqual([named(none.bus), none.searched.length], [named(next), 1]);
});

test('with no boards, a ride is followed from what was last known, and the boards are asked only when given', async () => {
  const second = {
    svc: 'P',
    stop: 'Kent Vale',
    stopCode: 'KV',
    board: iso(NOW + 5 * min),
    arrive: iso(NOW + 20 * min),
    alightCode: 'UTOWN',
  };
  const stored = {
    svc: 'K',
    stop: 'PGP',
    stopCode: 'PGP',
    board: iso(NOW - 15 * min),
    arrive: iso(NOW - min),
    alightCode: 'KV',
    seen: true,
  };
  const changing = { ...stored, change: second };
  const today = await remembered({ stored: changing, from: NOWHERE });
  assert.deepEqual([today.is, today.on.phase, today.on.b.change.svc], ['aboard', 'waiting', 'P']);
  assert.deepEqual(today.searched, []);
  const card = await withBoards({ stored: changing, made: bus(8), from: NOWHERE });
  assert.deepEqual([card.on.phase, card.asked], ['waiting', ['second P']]);
  const riding = await remembered({ stored: { ...stored, arrive: iso(NOW + 5 * min) }, from: NOWHERE });
  assert.deepEqual([riding.on.phase, riding.on.b.svc, riding.searched.length], ['riding', 'K', 0]);
  const over = await remembered({ stored: { ...stored, arrive: iso(NOW - 15 * min) }, made: bus(8), from: NOWHERE }, NOW + ASSUME_MS);
  assert.deepEqual([over.is, over.searched.length], ['planned', 1], 'the ride over: planned afresh');
});
