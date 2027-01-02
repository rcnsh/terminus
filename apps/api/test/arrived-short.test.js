import test from 'node:test';
import assert from 'node:assert/strict';

import graph from '../data/stops.json' with { type: 'json' };
import { loadDay } from '../src/answer/trip.ts';
import { NO_DAY_STATE, previousTrip } from '../src/timetable/profile.ts';
import { tripWorld } from './_tripworld.mjs';

const MIDNIGHT = Date.parse('2026-08-27T00:00:00+08:00');
const START = 720;
const at = (min, ms = 0) => MIDNIGHT + min * 60_000 + ms;
const stop = (code) => graph.stops.find((s) => s.code === code);
const cls = (arriveByMin, endMin, to, label) => ({ day: 4, arriveByMin, endMin, to, label, venue: '' });
const [UTOWN, COM3, PGP] = ['UTOWN', 'COM3', 'PGP'].map(stop);
const LAB = cls(840, 900, 'COM3', 'Lab');
const KEY = '4:720:UTOWN';
const NEXT = '4:840:COM3';
const TEXT = 'Arrived at UTown';

async function rider(t, profile) {
  const realNow = Date.now;
  t.after(() => (Date.now = realNow));
  const w = await tripWorld({ profile: { home: { stops: ['PGP'] }, ...profile } });
  const see = async (ms, place) => {
    w.clock(ms);
    const query = place ? `?lat=${place.lat}&lon=${place.lon}&acc=10` : '';
    const day = (await w.call('GET', `/api/me/day${query}`, w.phone)).json;
    const next = (await w.call('GET', `/api/me/next${query}`, w.phone)).json;
    const again = (await w.call('GET', `/api/me/day${query}`, w.phone)).json;
    const said = ({ items }) => items.map((x) => [x.key, x.status, x.arrived ?? false]);
    assert.deepEqual(said(again), said(day), 'asked before or after the card, Today is the same');
    const row = (key) => day.items.find((x) => x.key === key);
    return { next, row, trip: next.card.tripId?.split('/')[1] ?? null };
  };
  return { ...w, see, stored: async (ms) => (await loadDay(w.env, 'u', ms))?.trips?.[KEY]?.kind };
}

const isHeld = ({ next, row, trip }, key = KEY) => {
  assert.deepEqual([next.label, trip, next.card.arrivedText], ["You're here", key, TEXT]);
  assert.deepEqual([row(key).status, row(key).line, row(key).arrived], ['next', TEXT, true]);
};
const isOver = ({ next, row, trip }, { says = null, upNext = NEXT, key = KEY } = {}) => {
  assert.equal(trip, upNext, next.label);
  assert.deepEqual(
    [row(key).status, row(key).line, row(key).arrived ?? false, row(key).leave ?? null],
    ['done', says, says !== null, null],
  );
  assert.equal(row(upNext).status, 'next');
};
const PLACES = { 'at the class': UTOWN, elsewhere: COM3, 'with no location': null };

for (const [kind, length, until] of [
  ['manual', 1, 1],
  ['manual', 5, 5],
  ['manual', 14, 14],
  ['manual', 15, 15],
  ['manual', 16, 15],
  ['manual', 60, 15],
  ['trips', 5, 15],
]) {
  const name = `${kind === 'trips' ? 'an imported class' : 'a class'} of ${length} min`;
  const open = (t) =>
    rider(t, {
      [kind]: [cls(START, START + length, 'UTOWN', 'A')],
      ...(kind === 'manual' ? { manual: [cls(START, START + length, 'UTOWN', 'A'), LAB] } : { manual: [LAB] }),
    });
  const end = START + until;
  const isRunning = length > 15;

  for (const [where, place] of Object.entries(PLACES))
    test(`${name}, reached late: the hold ends after ${until} min for a rider ${where}`, async (t) => {
      for (const ms of [-1, 0, 1, 20_789]) {
        const r = await open(t);
        await r.see(at(START - 15), COM3);
        isHeld(await r.see(at(START, 20_123), UTOWN));
        const seen = await r.see(at(end, ms), place);
        if (ms >= 0) {
          isOver(seen, { says: isRunning && place === UTOWN ? TEXT : null });
          assert.equal(await r.stored(at(end, ms)), 'arrived', 'the arrival is not taken back');
          isOver(await r.see(at(end, ms + 1_001), COM3));
        } else if (place === COM3) {
          assert.equal(seen.trip, KEY);
          assert.notEqual(seen.next.card.kind, 'arrived');
          assert.equal(seen.row(KEY).arrived, undefined);
          assert.equal(await r.stored(at(end, ms)), undefined);
          isOver(await r.see(at(end, 1), COM3));
        } else {
          isHeld(seen);
          assert.equal(Date.parse(seen.next.refreshAt), at(end), 'the clients ask again as it ends');
        }
      }
    });

  test(`${name}, first seen there as the ${until} min are over, or later: nothing is claimed or stored`, async (t) => {
    for (const ms of [0, 1, 59_999, 90_000]) {
      const r = await open(t);
      await r.see(at(START - 15), COM3);
      isOver(await r.see(at(end, ms), UTOWN));
      assert.equal(await r.stored(at(end, ms)), undefined);
      isOver(await r.see(at(end, ms + 1_001), null));
    }
  });

  test(`${name}, reached before it starts: final at the start, whatever its length`, async (t) => {
    for (const [where, place] of Object.entries(PLACES))
      for (const min of [START, end]) {
        const r = await open(t);
        await r.see(at(START - 3), UTOWN);
        const isStillOn = min < START + (kind === 'trips' ? 15 : length);
        isOver(await r.see(at(min, 1), place), { says: isStillOn && place === UTOWN ? TEXT : null });
        assert.equal(await r.stored(at(min, 1)), 'arrived', where);
      }
  });
}

for (const [to, place] of [
  ['COM3', COM3],
  ['UTOWN', UTOWN],
])
  test(`two classes of 5 min back to back, the second at ${to}: each ends on its own minute`, async (t) => {
    const second = `4:725:${to}`;
    const r = await rider(t, { manual: [cls(720, 725, 'UTOWN', 'A'), cls(725, 730, to, 'B'), LAB] });
    await r.see(at(705), COM3);
    isHeld(await r.see(at(722, 333), UTOWN));
    isHeld(await r.see(at(725, -1), null));
    const moved = await r.see(at(725), to === 'COM3' ? UTOWN : PGP);
    isOver(moved, { upNext: second });
    assert.notEqual(moved.next.card.kind, 'arrived');
    const there = await r.see(at(727, 501), place);
    assert.deepEqual([there.trip, there.row(second).arrived, there.row(second).line], [second, true, there.next.card.arrivedText]);
    assert.deepEqual([there.row(KEY).status, there.row(KEY).line], ['done', null]);
    isOver(await r.see(at(730, 7), PGP), { key: second });
  });

test('not on campus still works for a short class reached late, during it and after', async (t) => {
  for (const min of [722, 727]) {
    const r = await rider(t, { manual: [cls(720, 725, 'UTOWN', 'A')] });
    await r.see(at(705), COM3);
    await r.see(at(721), UTOWN);
    r.clock(at(min));
    const { json } = await r.call('POST', '/api/me/signal', r.phone, { kind: 'away' });
    assert.equal(json.label, 'Not on campus today');
  }
});

test('a class nobody was seen at becomes the one to set off from on the minute it stops being next', () => {
  for (const [length, until] of [
    [1, 1],
    [14, 14],
    [15, 15],
    [60, 15],
  ]) {
    const profile = { manual: [cls(START, START + length, 'UTOWN', 'A'), LAB], trips: [], once: [], usual: [], places: [] };
    const from = (ms) => previousTrip(profile, at(START + until, ms), NO_DAY_STATE)?.to;
    assert.deepEqual([from(-1), from(0)], [undefined, 'UTOWN'], `${length} min`);
  }
});
