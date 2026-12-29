import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  ASSUME_MS,
  CHANGE_GRACE_MS,
  DUE_MS,
  LEAVE_GAP_MS,
  RIDE_GRACE_MS,
  answerPhase,
  phaseOf,
  secondLeavesMs,
  shown,
  tripPhase,
} from '../src/answer/phase.ts';
import { planOfLeave } from '../src/answer/plan.ts';
import { HOME_GRACE_MS, tripEnd } from '../src/answer/trip.ts';
import { cardFor } from '../src/answer/card.ts';
import { GRAPH } from '../src/answer/graph.ts';
import { FROZEN_NOW } from './_stubs.mjs';
import { withoutMeasuredHeadways } from './_headways.mjs';
import { onRide, rideLength } from './_ride.mjs';
import { TWO_BUS_LEAVE } from './_twobus.mjs';

withoutMeasuredHeadways();

const MIN = 60_000;
const nowhere = { lat: null, lon: null };
const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');
const pgp = GRAPH.stops.find((s) => s.code === 'PGP');

function fixtureFeed({ second = null, next = null } = {}) {
  const asked = [];
  return {
    asked,
    look: {
      secondBus: async (b) => (asked.push(`second ${b.change.svc}`), second ? second(b.change) : { change: b.change, live: false }),
      nextArrival: async (b) => (asked.push(`next ${b.svc}`), next),
    },
  };
}

function tripOf(answer, { bus = null, at = nowhere, home = null, classAtMs = null, fresh = answer } = {}) {
  return { at, home, classAtMs, planned: async () => ({ fresh, answer, bus }) };
}

const phaseAt = async (trip, ms, look = fixtureFeed().look) => phaseOf((await tripPhase(trip, ms, look)).verdict);

const leaveAt = (ms) => ({ asOf: iso(FROZEN_NOW), stop: { code: 'PGP' }, leave: { at: iso(ms), svc: 'D2' }, arrived: false });

test('phases follow the clock and the location, and say when they next change', async () => {
  const now = FROZEN_NOW;
  const idle = leaveAt(now + 10 * MIN);
  assert.equal(await phaseAt(tripOf(idle), now), 'idle');
  assert.deepEqual((await tripPhase(tripOf(idle), now, fixtureFeed().look)).changesAt, { at: now + 10 * MIN - DUE_MS, leave: true });
  assert.equal(await phaseAt(tripOf(leaveAt(now + 4 * MIN)), now), 'due');
  assert.deepEqual((await tripPhase(tripOf(leaveAt(now + 4 * MIN)), now, fixtureFeed().look)).changesAt, {
    at: now + 4 * MIN,
    leave: true,
  });
  assert.equal(await phaseAt(tripOf(leaveAt(now - MIN)), now), 'heading');
  assert.equal((await tripPhase(tripOf(leaveAt(now - MIN)), now, fixtureFeed().look)).changesAt, null, 'heading, with no bus to leave');
  assert.equal(await phaseAt(tripOf(idle, { at: { lat: pgp.lat, lon: pgp.lon } }), now), 'waiting', 'at the stop');
  assert.equal(await phaseAt(tripOf({ ...leaveAt(now), arrived: true }), now), 'arrived');
});

test('at the stop before the leave-by, the card changes when the bus goes; the Trip object, from nowhere, still wakes for due', async () => {
  const now = FROZEN_NOW;
  const answer = leaveAt(now + 10 * MIN);
  const bus = { svc: 'D2', board: iso(now + 14 * MIN), arrive: iso(now + 20 * MIN) };
  const there = await tripPhase(tripOf(answer, { bus, at: { lat: pgp.lat, lon: pgp.lon } }), now, fixtureFeed().look);
  assert.equal(phaseOf(there.verdict), 'waiting');
  assert.notEqual(there.changesAt.at, now + 10 * MIN - DUE_MS, 'waiting holds through the leave-by');
  assert.deepEqual(there.wakesAt, { at: now + 10 * MIN - DUE_MS, leave: true });
  const evening = await answerPhase(answer, undefined, { lat: pgp.lat, lon: pgp.lon }, now);
  assert.equal(evening.phase, 'waiting');
  assert.equal(evening.changesAt, null);
  assert.deepEqual(evening.wakesAt, { at: now + 10 * MIN - DUE_MS, leave: true });
  const away = await tripPhase(tripOf(answer, { bus }), now, fixtureFeed().look);
  assert.deepEqual(away.wakesAt, away.changesAt, 'with no location, the two are the same');
});

test('a rule that throws at a later moment fails the call: it is not taken as a change', async () => {
  const now = FROZEN_NOW;
  const homeByThrowingAfterFirstRead = () => {
    let reads = 0;
    return {
      lastEndMs: now - 60 * MIN,
      get homeBy() {
        if (reads++ > 0) throw new TypeError('a bug');
        return now + 30 * MIN;
      },
    };
  };
  await assert.rejects(
    tripPhase(tripOf(leaveAt(now + 10 * MIN), { home: homeByThrowingAfterFirstRead() }), now, fixtureFeed().look),
    TypeError,
  );
  const located = tripOf(leaveAt(now + 10 * MIN), { home: homeByThrowingAfterFirstRead(), at: { lat: pgp.lat + 0.01, lon: pgp.lon } });
  await assert.rejects(tripPhase(located, now, fixtureFeed().look), TypeError, "with a location, the object's view from nowhere reads it");
});

test('a class trip is over LATE_GRACE_MIN after the class starts: the next trip is planned then', async () => {
  const now = FROZEN_NOW;
  const classAtMs = now + 20 * MIN;
  const { changesAt } = await tripPhase(tripOf(leaveAt(now - MIN), { classAtMs }), now, fixtureFeed().look);
  assert.equal(changesAt.at, classAtMs + 15 * MIN);
});

test('a leave-by sliding just ahead of now asks for a refetch no sooner than 30 s; the Trip object keeps the exact time', async () => {
  const { answer } = goldenTrips.find((t) => t.name === 'class-bus');
  const now = Date.parse(answer.asOf);
  const sliding = { ...answer, leave: { ...answer.leave, at: iso(now + 5_000) } };
  const due = await answerPhase(sliding, undefined, nowhere, now);
  assert.equal(due.phase, 'due');
  assert.deepEqual(due.changesAt, { at: now + 5_000, leave: true });
  const card = cardFor(sliding, false, { key: 'k', phase: due.phase, changesAt: due.changesAt }, null, now);
  assert.equal(Date.parse(card.nextChangeAt), now + LEAVE_GAP_MS, 'a late bus saying 5 s every fetch: refetch no sooner than LEAVE_GAP_MS');
  const later = { ...answer, leave: { ...answer.leave, at: iso(now + 90_000) } };
  const { phase, changesAt } = await answerPhase(later, undefined, nowhere, now);
  assert.equal(
    Date.parse(cardFor(later, false, { key: 'k', phase, changesAt }, null, now).nextChangeAt),
    now + 90_000,
    'a leave-by further off is kept to the second',
  );
});

test('the 30 s a sliding leave-by waits never skips a change that does not slide: the bus going', async () => {
  const { answer } = goldenTrips.find((t) => t.name === 'class-bus');
  const now = Date.parse(answer.asOf);
  const sliding = { ...answer, leave: { ...answer.leave, at: iso(now + 5_000) } };
  const bus = { ...planOfLeave(answer.leave, false, answer.dest.to), board: iso(now + 20_000 - ASSUME_MS) };
  const { verdict, changesAt } = await tripPhase(tripOf(sliding, { bus }), now, fixtureFeed().look);
  assert.equal(phaseOf(verdict), 'due');
  assert.equal(changesAt.at, now + 5_000, 'the Trip object keeps the exact time');
  const card = cardFor(sliding, false, { key: 'k', phase: phaseOf(verdict), changesAt }, null, now);
  assert.equal(Date.parse(card.nextChangeAt), now + 20_000);
});

test('a request whose location decides nothing works out the next change once, as one without a location', async () => {
  const { answer } = goldenTrips.find((t) => t.name === 'class-bus');
  const bus = planOfLeave(answer.leave, false, answer.dest.to);
  const now = Date.parse(bus.board) + 5 * MIN;
  const fresh = { ...answer, leave: { ...answer.leave, at: iso(now + 10 * MIN), board: iso(now + 15 * MIN) } };
  const cost = async (at) => {
    let reads = 0;
    const counted = new Proxy(fresh, { get: (o, k) => (reads++, o[k]) });
    const out = await tripPhase(tripOf(answer, { bus, fresh: counted, at }), now, fixtureFeed().look);
    return { reads, out };
  };
  const far = await cost({ lat: 1.25, lon: 103.9 });
  const none = await cost(nowhere);
  assert.equal(phaseOf(far.out.verdict), phaseOf(none.out.verdict));
  assert.deepEqual(far.out.wakesAt, none.out.wakesAt);
  assert.equal(far.reads, none.reads);
  let asked = 0;
  const counted = new Proxy(bus, { get: (o, k) => (k === 'paid' && asked++, o[k]) });
  const road = onRide(bus.svc, bus.stopCode, bus.alightCode, 150);
  const { verdict } = await tripPhase(tripOf(answer, { bus: counted, fresh, at: road }), now, fixtureFeed().look);
  assert.equal(verdict.kind, 'gone');
  assert.equal(asked, 1, 'on the road but no further than you could walk: seenOnBus says no once, and stays no');
});

const reach = Date.parse(TWO_BUS_LEAVE.change.reach);
const board = Date.parse(TWO_BUS_LEAVE.change.board);
const onTwo = (plan) => tripOf(leaveAt(FROZEN_NOW), { bus: { ...plan, seen: true } });
const stageAt = async (plan, ms, look) => {
  const { verdict } = await tripPhase(onTwo(plan), ms, look ?? fixtureFeed().look);
  return verdict.kind === 'gone' ? 'over' : verdict.on.phase === 'waiting' ? 'change' : verdict.on.b.change ? 'first' : 'second';
};

test('a trip that changes buses is on the first bus, at the change, then on the second, and says when each comes', async () => {
  const plan = planOfLeave(TWO_BUS_LEAVE, true, 'CG');
  assert.equal(await stageAt(plan, reach - 1), 'first');
  assert.equal((await tripPhase(onTwo(plan), reach - MIN, fixtureFeed().look)).changesAt.at, reach);
  assert.equal(await stageAt(plan, reach), 'change');
  assert.equal((await tripPhase(onTwo(plan), reach, fixtureFeed().look)).changesAt.at, board + CHANGE_GRACE_MS);
  assert.equal(await stageAt(plan, board + CHANGE_GRACE_MS - 1), 'change');
  assert.equal(await stageAt(plan, board + CHANGE_GRACE_MS), 'second');
  const end = Date.parse(tripEnd(plan));
  assert.equal((await tripPhase(onTwo(plan), board + CHANGE_GRACE_MS, fixtureFeed().look)).changesAt.at, end + RIDE_GRACE_MS);
  assert.equal(await stageAt(plan, end + RIDE_GRACE_MS), 'over');
});

test('three minutes after the second bus left, a phone still at the change has missed it; one that moved on is on it', async () => {
  const plan = planOfLeave(TWO_BUS_LEAVE, true, 'CG');
  const kv = GRAPH.stops.find((s) => s.code === 'KV');
  const missedAt = board + ASSUME_MS;
  const kindAt = async (at, ms) => (await tripPhase({ ...onTwo(plan), at }, ms, fixtureFeed().look)).verdict.kind;
  assert.equal(await kindAt(kv, missedAt - 1), 'seen');
  assert.equal((await tripPhase({ ...onTwo(plan), at: kv }, missedAt - 1, fixtureFeed().look)).changesAt.at, missedAt);
  assert.equal(await kindAt(kv, missedAt), 'missed');
  assert.equal(await kindAt(nowhere, missedAt), 'seen');
});

test('at the change with the second bus gone, a next bus from that stop is one to wait for, not a miss', async () => {
  const plan = planOfLeave(TWO_BUS_LEAVE, true, 'CG');
  const kv = GRAPH.stops.find((s) => s.code === 'KV');
  const missedAt = board + ASSUME_MS;
  const from = (leave) => ({
    ...onTwo(plan),
    at: kv,
    planned: async () => ({
      answer: leaveAt(FROZEN_NOW),
      bus: { ...plan, seen: true },
      fresh: { ...leaveAt(leave), stop: { code: 'KV' }, leave: { at: iso(leave), svc: 'P', stopCode: 'KV', board: iso(leave + MIN) } },
    }),
  });
  assert.equal(await phaseAt(from(missedAt + 2 * MIN), missedAt), 'waiting', 'a late second bus, or the next one');
  const { verdict, changesAt } = await tripPhase(from(missedAt + 20 * MIN), missedAt, fixtureFeed().look);
  assert.equal(phaseOf(verdict), 'missed', 'nothing to wait for yet');
  assert.equal(changesAt.at, missedAt + 5 * MIN);
});

test('a guessed second bus keeps you at the change for a headway, and a later one from the feed for as long as it is due', async () => {
  const plan = planOfLeave(TWO_BUS_LEAVE, true, 'CG');
  const guess = { ...plan, change: { ...plan.change, estimated: true } };
  const latest = secondLeavesMs(guess.change);
  assert.ok(latest > board + MIN, 'a guess leaves by a headway after it');
  assert.equal(await stageAt(guess, board + CHANGE_GRACE_MS), 'change');
  assert.equal(await stageAt(guess, latest + CHANGE_GRACE_MS - 1), 'change');
  assert.equal(await stageAt(guess, latest + CHANGE_GRACE_MS), 'second');
  const later = iso(board + 2 * MIN);
  const due = fixtureFeed({ second: (c) => ({ change: { ...c, board: later }, live: true }) });
  assert.equal(await stageAt(plan, board + CHANGE_GRACE_MS, due.look), 'change', 'the feed still has the second bus due');
  assert.equal((await tripPhase(onTwo(plan), board + CHANGE_GRACE_MS, due.look)).changesAt.at, board + 2 * MIN + CHANGE_GRACE_MS);
});

test('the feed is asked only for what the phase needs now, and working out the next change asks it nothing more', async () => {
  const plan = planOfLeave(TWO_BUS_LEAVE, true, 'CG');
  const feed = fixtureFeed();
  const { changesAt } = await tripPhase(onTwo(plan), reach - MIN, feed.look);
  assert.equal(changesAt.at, reach);
  assert.deepEqual(feed.asked, [], 'on the first bus: not the change stop, nor the stop you get off at');
  const atChange = fixtureFeed();
  await tripPhase(onTwo(plan), reach + MIN, atChange.look);
  assert.deepEqual(atChange.asked, ['second P']);
  const none = fixtureFeed();
  await tripPhase(tripOf(leaveAt(FROZEN_NOW + 10 * MIN)), FROZEN_NOW, none.look);
  assert.deepEqual(none.asked, [], 'nothing asked for a trip not on a bus');
});

const GOLDEN = new URL('../../../fixtures/answers/', import.meta.url);
const goldenTrips = fs
  .readdirSync(GOLDEN)
  .filter((f) => f.endsWith('.json'))
  .map((f) => [f.replace('.json', ''), JSON.parse(fs.readFileSync(new URL(f, GOLDEN), 'utf8'))])
  .filter(([, a]) => a.leave?.svc && a.leave.board && a.leave.at)
  .map(([name, { card: _card, refreshAt: _r, ...answer }]) => ({
    name,
    answer,
    plan: planOfLeave(answer.leave, false, answer.dest?.to ?? ''),
  }));

const TRIPS = {
  quiet: (plan) => ({ bus: plan }),
  seen: (plan) => ({ bus: { ...plan, seen: true } }),
  home: (plan, now) => ({
    bus: plan,
    home: { lastEndMs: now - 10 * MIN, homeBy: Date.parse(tripEnd(plan) ?? plan.board) + HOME_GRACE_MS },
  }),
  homeUnplanned: (plan, now) => ({ bus: plan, home: { lastEndMs: now - 10 * MIN } }),
};

test('for every golden trip, the phase holds until changesAt and differs at it, with a location and without; and the object’s until wakesAt', async () => {
  assert.ok(goldenTrips.length >= 10, `${goldenTrips.length} golden trips`);
  let checked = 0;
  let apart = 0;
  for (const { name, answer, plan } of goldenTrips) {
    const leave = Date.parse(answer.leave.at);
    const end = Date.parse(tripEnd(plan) ?? plan.board);
    const fixtures = {
      second: (c) => ({ change: { ...c, board: iso(Date.parse(c.board) + MIN) }, live: true }),
      next: iso(end + 12 * MIN),
    };
    const feed = fixtureFeed(fixtures).look;
    const readBy = (asked) => ({
      secondBus: async (b) => (asked.includes(`second ${b.change.svc}`) ? feed.secondBus(b) : { change: b.change, live: false }),
      nextArrival: async (b) => (asked.includes(`next ${b.svc}`) ? feed.nextArrival(b) : null),
    });
    const stop = GRAPH.stops.find((s) => s.code === (plan.stopCode ?? answer.stop.code));
    const road = (() => {
      try {
        return plan.stopCode && plan.alightCode
          ? onRide(plan.svc, plan.stopCode, plan.alightCode, rideLength(plan.svc, plan.stopCode, plan.alightCode) - 100)
          : null;
      } catch {
        return null;
      }
    })();
    const places = { nowhere, ...(stop ? { atStop: { lat: stop.lat, lon: stop.lon } } : {}), ...(road ? { onRoad: road } : {}) };
    for (const [trip, make] of Object.entries(TRIPS)) {
      for (const [where, at] of Object.entries(places)) {
        const classAtMs = answer.timing?.classAt ? Date.parse(answer.timing.classAt) : null;
        const made = make(plan, leave);
        let seenFrom = Infinity;
        const tripAt = (ms) => tripOf(answer, { ...made, ...(ms > seenFrom ? { bus: { ...made.bus, seen: true } } : {}), at, classAtMs });
        const what = async (ms) => shown((await tripPhase(tripAt(ms), ms, feed)).verdict);
        const from = leave - 25 * MIN;
        const to = Math.max(end + RIDE_GRACE_MS, leave + 50 * MIN) + 15 * MIN;
        const times = [];
        for (let t = from; t <= to; t += 20_000) times.push(t);
        const seen = [];
        const changes = [];
        const wakes = [];
        const reads = [];
        for (const t of times) {
          const read = fixtureFeed(fixtures);
          const { verdict, changesAt, wakesAt } = await tripPhase(tripAt(t), t, read.look);
          reads.push(readBy(read.asked));
          if (verdict.kind === 'seen' && verdict.seenNow && seenFrom === Infinity) seenFrom = t;
          seen.push(shown(verdict));
          changes.push(changesAt);
          wakes.push(wakesAt);
        }
        const fromNowhere = async (ms, i) => {
          const bus = times[i] >= seenFrom ? { ...made.bus, seen: true } : made.bus;
          return shown((await tripPhase(tripOf(answer, { ...made, bus, at: nowhere, classAtMs }), ms, reads[i])).verdict);
        };
        for (const [i, t] of times.entries()) {
          const changesAt = changes[i];
          const label = `${name}, ${trip}, ${where}, at ${iso(t)}`;
          const until = changesAt?.at ?? Infinity;
          assert.ok(until > t, `${label}: changes after now`);
          for (let j = i + 1; j < times.length && times[j] < until; j++)
            if (seen[j] !== seen[i]) assert.equal(seen[j], seen[i], `${label}: unchanged at ${iso(times[j])}`);
          if (changesAt) {
            assert.equal(await what(until - 1), seen[i], `${label}: unchanged just before ${iso(until)}`);
            assert.notEqual(await what(until), seen[i], `${label}: changed at ${iso(until)}`);
          }
          const wake = wakes[i];
          if (at !== nowhere && wake) {
            if (wake.at !== changesAt?.at) apart++;
            const was = await fromNowhere(t, i);
            assert.ok(wake.at > t, `${label}: wakes after now`);
            assert.equal(await fromNowhere(wake.at - 1, i), was, `${label}: object unchanged just before ${iso(wake.at)}`);
            assert.notEqual(await fromNowhere(wake.at, i), was, `${label}: object changed at ${iso(wake.at)}`);
          }
          checked++;
        }
      }
    }
  }
  assert.ok(checked > 10_000, `${checked} moments checked`);
  assert.ok(apart > 100, `${apart} moments where the object wakes other than the card changes`);
});

test('nothing phase.ts imports leads back to it: the trip engine imports one way', () => {
  const src = new URL('../src/', import.meta.url);
  const start = new URL('answer/phase.ts', src).href;
  const importsOf = (href) =>
    [...fs.readFileSync(new URL(href), 'utf8').matchAll(/^\s*(?:import|export)\s+(?!type\s)[^'"]*?from\s+'(\.[^']+)'/gm)].map(
      (m) => new URL(m[1], href).href,
    );
  const seen = new Set();
  const todo = importsOf(start);
  while (todo.length) {
    const href = todo.pop();
    assert.notEqual(href, start, 'an import leads back to phase.ts');
    if (seen.has(href)) continue;
    seen.add(href);
    todo.push(...importsOf(href));
  }
});
