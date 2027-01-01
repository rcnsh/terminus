import test from 'node:test';
import assert from 'node:assert/strict';

import graph from '../data/stops.json' with { type: 'json' };
import { loadDay } from '../src/answer/trip.ts';
import { venueAt } from '../src/timetable/nusmods.ts';
import { tripWorld } from './_tripworld.mjs';

const at = (time) => Date.parse(`2026-08-27T${time.length > 5 ? time : `${time}:00`}+08:00`);
const stop = (code) => graph.stops.find((s) => s.code === code);
const fix = ({ lat, lon }, acc = 10) => `?lat=${lat}&lon=${lon}&acc=${acc}`;
const part = (a, b, share) => ({ lat: a.lat + (b.lat - a.lat) * share, lon: a.lon + (b.lon - a.lon) * share });
const cls = (arriveByMin, to, label, venue = '') => ({ day: 4, arriveByMin, endMin: arriveByMin + 60, to, label, venue });
const [UTOWN, COM3, PGP] = ['UTOWN', 'COM3', 'PGP'].map(stop);
const LAB = cls(840, 'COM3', 'Lab');
const KEY = '4:720:UTOWN';

async function rider(t, profile) {
  const realNow = Date.now;
  t.after(() => (Date.now = realNow));
  const w = await tripWorld({ profile: { home: { stops: ['PGP'] }, ...profile } });
  const see = async (time, place, { acc, who = w.phone, also = '' } = {}) => {
    w.clock(at(time));
    const query = place ? fix(place, acc) : '';
    const next = (await w.call('GET', `/api/me/next${query}${also}`, who)).json;
    const day = (await w.call('GET', `/api/me/day${query}`, who)).json;
    const row = (key) => day.items.find((x) => x.key === key);
    return { next, day, row, trip: next.card.tripId?.split('/')[1] };
  };
  return { ...w, see, stored: async (time) => (await loadDay(w.env, 'u', at(time)))?.trips ?? {} };
}

const isHere = ({ next, row, trip }, key) => {
  assert.deepEqual([next.label, trip, next.card.kind], ["You're here", key, 'arrived']);
  assert.deepEqual([row(key).line, row(key).arrived], [next.card.arrivedText, true]);
};
const isNotHere = ({ next, row, trip }, key) => {
  assert.equal(trip, key, `Now moved on to ${trip}: ${next.label}`);
  assert.notEqual(next.card.kind, 'arrived');
  assert.equal('arrivedText' in next.card, false);
  assert.equal(row(key).arrived, undefined);
  assert.notEqual(row(key).line, 'Arrived at UTown');
};

for (const [venue, to, walkS] of [
  ['BIZ2-0413B', 'BIZ2', 0],
  ['AS1-0301', 'CLB', 200],
  ['AC-SR1B', 'UTOWN', 430],
  ['RC3-B-02', 'UTOWN', 650],
])
  test(`late, with about ${walkS} m from the stop to the room: the trip lasts until the room`, async (t) => {
    const later = to === 'COM3' ? cls(840, 'UTOWN', 'Lab') : LAB;
    const r = await rider(t, { manual: [cls(720, to, 'Late', venue), later] });
    const key = `4:720:${to}`;
    const [off, room] = [stop(to), venueAt(venue)];
    await r.see('11:45', COM3);
    isHere(await r.see('12:04', off), key);
    for (const [time, share] of [
      ['12:05', 0.3],
      ['12:07', 0.6],
    ]) {
      const seen = await r.see(time, part(off, room, share));
      if (walkS < 200) {
        isHere(seen, key);
        continue;
      }
      if (seen.next.card.kind === 'arrived') {
        isHere(seen, key);
        continue;
      }
      isNotHere(seen, key);
      assert.match(seen.next.label, /^(Walk ·|No bus · walk) \d+ min$/);
      assert.match(seen.row(key).line, / · walk/);
      assert.equal((await r.stored(time))[key], undefined, 'nothing stays stored');
    }
    for (const time of ['12:12', '12:14']) isHere(await r.see(time, room), key);
    const after = await r.see('12:15', room);
    assert.equal(after.trip, '4:840:COM3');
    assert.deepEqual([after.row(key).status, after.row(key).arrived], ['done', true]);
  });

test('off the bus at UTown with a 430 m walk left, the next refresh says the walk', async (t) => {
  const r = await rider(t, { manual: [cls(720, 'UTOWN', 'AC class', 'AC-SR1B'), LAB] });
  await r.see('11:45', COM3);
  await r.see('12:04', UTOWN);
  const walking = await r.see('12:05', part(UTOWN, venueAt('AC-SR1B'), 0.3));
  assert.deepEqual([walking.next.label, walking.trip], ['Walk · 4 min', KEY]);
  assert.match(walking.row(KEY).line, /^Leave by 12:05 · walk/);
});

test('at the stop before the start, the walk to the room is still to come', async (t) => {
  const r = await rider(t, { manual: [cls(720, 'UTOWN', 'AC class', 'AC-SR1B'), LAB] });
  const room = venueAt('AC-SR1B');
  await r.see('11:58', UTOWN);
  isHere(await r.see('12:00', UTOWN), KEY);
  const walking = await r.see('12:01', part(UTOWN, room, 0.3));
  isNotHere(walking, KEY);
  assert.match(walking.next.label, /^Walk · /);
  isHere(await r.see('12:06', room), KEY);
});

test('one stray location costs one refresh, and the plan comes back with the trip', async (t) => {
  const r = await rider(t, { manual: [cls(720, 'UTOWN', 'A'), LAB] });
  const straight = await rider(t, { manual: [cls(720, 'UTOWN', 'A'), LAB] });
  for (const w of [r, straight]) for (const time of ['11:45', '12:02']) await w.see(time, COM3);
  isHere(await r.see('12:04', UTOWN), KEY);
  assert.equal((await r.stored('12:04'))[KEY].kind, 'arrived');
  const back = await r.see('12:05', COM3);
  isNotHere(back, KEY);
  assert.equal((await r.stored('12:05'))[KEY], undefined, 'the wrong arrival is gone');
  const never = await straight.see('12:05', COM3);
  assert.deepEqual([back.next.label, back.next.detail, back.row(KEY).line], [never.next.label, never.next.detail, never.row(KEY).line]);
  isNotHere(await r.see('12:06', null, { who: r.mac }), KEY);
});

test('a stray location before the start is taken back after it', async (t) => {
  const r = await rider(t, { manual: [cls(720, 'UTOWN', 'A'), LAB] });
  await r.see('11:45', COM3);
  assert.equal((await r.see('11:55', UTOWN)).next.label, "You're there");
  isNotHere(await r.see('12:02', COM3), KEY);
  assert.equal((await r.stored('12:02'))[KEY], undefined);
});

test('a rough location counts by the same test as the card', async (t) => {
  const r = await rider(t, { manual: [cls(720, 'UTOWN', 'A'), LAB] });
  const off = (m) => ({ lat: UTOWN.lat + m / 111_320, lon: UTOWN.lon });
  await r.see('11:45', COM3);
  isNotHere(await r.see('12:03', off(150), { acc: 200 }), KEY);
  isHere(await r.see('12:04', off(40), { acc: 200 }), KEY);
  isNotHere(await r.see('12:05', off(150), { acc: 200 }), KEY);
  isHere(await r.see('12:06', off(40), { acc: 200 }), KEY);
  isHere(await r.see('12:07', COM3, { acc: 201 }), KEY);
});

test('a device with no location follows the one that is there, until the quarter hour is over', async (t) => {
  const r = await rider(t, { manual: [cls(720, 'UTOWN', 'A'), LAB] });
  await r.see('11:45', COM3);
  await r.see('12:04', UTOWN);
  isHere(await r.see('12:05', null, { who: r.mac }), KEY);
  isHere(await r.see('12:14', null, { who: r.mac }), KEY);
  const after = await r.see('12:15', null, { who: r.mac });
  assert.deepEqual([after.trip, after.row(KEY).status, after.row(KEY).arrived], ['4:840:COM3', 'done', true]);
});

test('not on campus is taken at its word by a rider who came late', async (t) => {
  const r = await rider(t, { manual: [cls(720, 'UTOWN', 'A'), LAB] });
  await r.see('12:04', UTOWN);
  const { json } = await r.call('POST', `/api/me/signal${fix(UTOWN)}`, r.phone, { kind: 'away' });
  assert.equal(json.label, 'Not on campus today');
  assert.equal((await r.see('12:06', UTOWN)).next.label, 'Not on campus today');
  await r.call('POST', `/api/me/signal${fix(UTOWN)}`, r.phone, { kind: 'back' });
  isHere(await r.see('12:07', UTOWN), KEY);
});

test('between the planned leave time and the bus, a list read at the class before the card says so', async (t) => {
  for (let min = 20; min < 50; min++) {
    const time = `11:${min}`;
    const r = await rider(t, { manual: [cls(720, 'UTOWN', 'A')] });
    await r.see('11:20', PGP);
    assert.match((await r.see(time, PGP)).row(KEY).line, /^Leave by /);
    r.clock(at(`${time}:30`));
    const row = (await r.call('GET', `/api/me/day${fix(UTOWN)}`, r.phone)).json.items[0];
    assert.deepEqual([row.line, row.arrived, row.leave ?? null], ['Arrived at UTown', true, null], time);
  }
});

test('Home tapped in a hall near the class: the row and the card agree', async (t) => {
  const key = '4:720:JP-SCH-16151';
  const hall = stop('KV');
  const r = await rider(t, { home: { stops: ['KV'] }, manual: [cls(720, 'JP-SCH-16151', 'A')] });
  await r.see('11:40', stop('JP-SCH-16151'));
  assert.equal((await r.see('11:45', hall, { also: '&place=_home' })).next.label, "You're home");
  for (const [time, place] of [
    ['11:46', hall],
    ['11:47', null],
  ]) {
    const { next, row } = await r.see(time, place);
    assert.deepEqual([next.label, next.card.arrivedText], ["You're there", 'Arrived at Jpn Pr Sch']);
    assert.deepEqual([row(key).line, row(key).arrived], ['Arrived at Jpn Pr Sch', true]);
  }
});

test('a one-off trip home says nothing before the day starts', async (t) => {
  const r = await rider(t, { once: [{ date: '2026-08-27', arriveByMin: 720, to: 'PGP', label: 'Home', home: true }] });
  for (const time of ['00:00', '05:59']) {
    const { next, day } = await r.see(time, PGP);
    assert.deepEqual([next.card.kind, day.items[0].line, day.items[0].arrived], ['rest', null, undefined]);
  }
  const { next, day } = await r.see('06:00', PGP);
  assert.deepEqual([next.card.arrivedText, day.items[0].line], ['Arrived home', 'Arrived home']);
});

test('a reply that starts or takes back an arrival waits for the save, and no other reply does', async (t) => {
  const r = await rider(t, { manual: [cls(720, 'UTOWN', 'A'), LAB] });
  const asked = async (time, place) => {
    r.clock(at(time));
    const reply = await r.start('GET', `/api/me/next${fix(place)}`, r.phone);
    const saved = r.env.DB._db.prepare('SELECT day FROM trip_days').get();
    await reply.settle();
    await r.env.TRIPS.settle();
    return [reply.waited, KEY in (JSON.parse(saved?.day ?? '{}').trips ?? {})];
  };
  await asked('11:44', COM3);
  const [usual] = await asked('11:45', COM3);
  assert.deepEqual(await asked('12:04', UTOWN), [usual + 1, true]);
  assert.deepEqual(await asked('12:05', UTOWN), [usual, true]);
  assert.deepEqual(await asked('12:06', COM3), [usual + 1, false]);
  assert.deepEqual(await asked('12:07', COM3), [usual, false]);
});

test('a save that hangs holds the card for a second and no longer', async (t) => {
  const r = await rider(t, { manual: [cls(720, 'UTOWN', 'A'), LAB] });
  await r.see('11:45', COM3);
  const { TRIPS } = r.env;
  const error = console.error;
  t.after(() => (console.error = error));
  console.error = () => {};
  r.env.TRIPS = {
    ...TRIPS,
    idFromName: (name) => TRIPS.idFromName(name),
    get: (id, more) => {
      const s = TRIPS.get(id, more);
      return { ...s, fetch: (url, init) => (init?.method === 'POST' ? new Promise(() => {}) : s.fetch(url, init)) };
    },
  };
  r.clock(at('12:04'));
  const from = performance.now();
  const { json } = await r.start('GET', `/api/me/next${fix(UTOWN)}`, r.phone);
  const tookMs = performance.now() - from;
  assert.equal(json.label, "You're here");
  assert.ok(tookMs > 900 && tookMs < 2_500, `${Math.round(tookMs)} ms`);
});
