import test from 'node:test';
import assert from 'node:assert/strict';

import graph from '../data/stops.json' with { type: 'json' };
import { tripWorld } from './_tripworld.mjs';
import { landmark } from '../src/answer/landmarks.ts';

const at = (time, date = '2026-08-27') => Date.parse(`${date}T${time}:00+08:00`);
const fixAt = (code) => {
  const { lat, lon } = graph.stops.find((s) => s.code === code);
  return `?lat=${lat}&lon=${lon}&acc=10`;
};
const [UTOWN, COM3, PGP] = ['UTOWN', 'COM3', 'PGP'].map(fixAt);
const MEETING = { day: 4, arriveByMin: 720, endMin: 780, to: 'UTOWN', label: 'Lunch and project meeting', venue: '' };
const KEY = '4:720:UTOWN';
const LINE = 'Arrived at UTown';

async function rider(t, manual = [MEETING], more = {}) {
  const realNow = Date.now;
  t.after(() => (Date.now = realNow));
  const w = await tripWorld({ profile: { home: { stops: ['PGP'] }, manual, ...more } });
  const ask = async (path, lang, who = w.phone) => {
    const { res, json } = await w.call('GET', `/api/me/${path}`, lang ? { ...who, 'accept-language': lang } : who);
    assert.equal(res.status, 200, JSON.stringify(json));
    return json;
  };
  return {
    ...w,
    to: (time, date) => w.clock(at(time, date)),
    next: (query = '', lang) => ask(`next${query}`, lang),
    day: (query = '', lang) => ask(`day${query}`, lang),
    row: async (query = '', key = KEY) => (await ask(`day${query}`)).items.find((x) => x.key === key),
    signal: (body) => w.call('POST', '/api/me/signal', w.phone, body),
    edit: async (change) => {
      const { limits: _limits, ...doc } = await ask('profile');
      change(doc);
      const { res } = await w.call('PUT', '/api/me/profile', w.phone, doc);
      assert.equal(res.status, 200);
    },
  };
}

const says = (row) => [row.title, row.startsAt, row.line, row.arrived ?? false];
const ARRIVED = ['Lunch and project meeting', '2026-08-27T04:00:00Z', LINE, true];

async function planned(r) {
  r.to('11:30');
  await r.next(COM3);
  assert.match((await r.row(COM3)).line, /^Leave by /);
}

for (const [when, time, label] of [
  ['before it starts', '11:50', "You're there"],
  ['first seen once it has started', '12:05', "You're here"],
])
  test(`there ${when}: the card and Today agree, with and without a location`, async (t) => {
    const r = await rider(t);
    await planned(r);
    r.to(time);
    const together = await r.row(UTOWN);
    const card = await r.next(UTOWN);
    assert.equal(card.label, label);
    assert.equal(card.card.kind, 'arrived');
    assert.equal(card.card.arrivedText, LINE);
    assert.equal(card.card.tripId, `2026-08-27/${KEY}`);
    assert.equal(card.card.leaveBy, null, 'the plan to get there is over');
    for (const row of [together, await r.row(UTOWN), await r.row()]) {
      assert.deepEqual(says(row), ARRIVED);
      assert.deepEqual([row.leave ?? null, row.onBus ?? null], [null, null]);
    }
  });

test('both languages word it, and a place or home is named for what it is', async (t) => {
  const r = await rider(t);
  r.to('11:50');
  assert.equal((await r.next(UTOWN, 'zh-CN')).card.arrivedText, '已到达 UTown');
  assert.equal((await r.day('', 'zh-CN')).items[0].line, '已到达 UTown');

  const clb = await rider(t, [{ ...MEETING, to: 'TECHNO-EDGE' }]);
  clb.to('11:50');
  const stop = Object.keys(landmark('TECHNO-EDGE').stops)[0];
  const card = await clb.next(fixAt(stop));
  assert.equal(card.card.arrivedText, `Arrived at ${landmark('TECHNO-EDGE').name}`);
  assert.equal((await clb.day()).items[0].line, card.card.arrivedText);
});

test('a card with no arrival has no line for one', async (t) => {
  const r = await rider(t);
  r.to('11:30');
  assert.equal('arrivedText' in (await r.next(COM3)).card, false);
  assert.equal('arrived' in (await r.row(COM3)), false);
});

test('a search, a favourite or Home at the same place completes no class', async (t) => {
  const r = await rider(t, [MEETING], { places: [{ key: 'gym', label: 'Gym', to: 'UTOWN' }] });
  await planned(r);
  r.to('11:40');
  const and = UTOWN.replace('?', '&');
  for (const query of [`?to=UTOWN${and}`, `?to=UTOWN&arriveBy=${at('12:00')}${and}`, `?place=gym${and}`]) {
    const a = await r.next(query);
    assert.equal(a.arrived, true, query);
    assert.equal('arrivedText' in a.card, false, query);
  }
  const home = await r.next(`?place=_home${PGP.replace('?', '&')}`);
  assert.equal(home.arrived, true);
  assert.equal('arrivedText' in home.card, false);
  assert.match((await r.row()).line, /^Leave by /);
});

test('two classes at one place stay apart', async (t) => {
  const SECOND = { ...MEETING, arriveByMin: 840, endMin: 900, label: 'Workshop' };
  const r = await rider(t, [MEETING, SECOND]);
  r.to('11:50');
  assert.equal((await r.next(UTOWN)).card.tripId, `2026-08-27/${KEY}`);
  assert.deepEqual(says(await r.row()), ARRIVED);
  assert.equal((await r.row('', '4:840:UTOWN')).arrived, undefined);
});

test('the second class at one place says arrived once Now has moved on to it, and not before', async (t) => {
  const SECOND = { ...MEETING, arriveByMin: 840, endMin: 900, label: 'Workshop' };
  const r = await rider(t, [MEETING, SECOND]);
  await planned(r);
  r.to('12:05');
  assert.equal((await r.row(UTOWN, '4:840:UTOWN')).arrived, undefined);
  assert.equal((await r.next(UTOWN)).card.tripId, `2026-08-27/${KEY}`);
  r.to('12:14');
  const still = await r.next(UTOWN);
  assert.deepEqual([still.label, still.card.tripId, still.card.arrivedText], ["You're here", `2026-08-27/${KEY}`, LINE]);
  r.to('12:15');
  const moved = await r.next(UTOWN);
  assert.deepEqual([moved.label, moved.card.tripId, moved.card.arrivedText], ["You're there", '2026-08-27/4:840:UTOWN', LINE]);
  assert.equal((await r.row(UTOWN, '4:840:UTOWN')).line, LINE);
  assert.deepEqual(says(await r.row(UTOWN)), ARRIVED);
});

test('with no location, being planned from the class before is not an arrival', async (t) => {
  const SECOND = { ...MEETING, arriveByMin: 840, endMin: 900, label: 'Workshop' };
  const r = await rider(t, [MEETING, SECOND]);
  r.to('13:30');
  const a = await r.next();
  assert.equal(a.card.tripId, '2026-08-27/4:840:UTOWN');
  assert.equal('arrivedText' in a.card, false);
  assert.equal((await r.row('', '4:840:UTOWN')).arrived, undefined);
});

test('leaving before it starts puts the departure back, and returning says so again', async (t) => {
  const r = await rider(t);
  r.to('11:20');
  await r.next(UTOWN);
  assert.equal((await r.row()).line, LINE);
  r.to('11:25');
  assert.match((await r.row(COM3)).line, /^Leave by /, 'from where the rider is now, before any card');
  assert.equal('arrivedText' in (await r.next(COM3)).card, false);
  assert.match((await r.row()).line, /^Leave by /, 'on the other devices too');
  r.to('11:50');
  await r.next(UTOWN);
  assert.equal((await r.row()).line, LINE);
});

test('during the class it goes when the rider is seen elsewhere, and when the class ends', async (t) => {
  const r = await rider(t);
  r.to('11:50');
  await r.next(UTOWN);
  r.to('12:30');
  assert.deepEqual([(await r.row(UTOWN)).status, (await r.row(UTOWN)).line], ['done', LINE]);
  assert.deepEqual([(await r.row(COM3)).status, (await r.row(COM3)).line], ['done', null]);
  r.to('12:59');
  assert.equal((await r.row(UTOWN)).line, LINE);
  r.to('13:00');
  assert.deepEqual([(await r.row(UTOWN)).line, (await r.row(UTOWN)).arrived], [null, undefined]);
});

for (const [when, time] of [
  ['before the start', '11:55'],
  ['late', '12:05'],
])
  test(`there ${when}, then gone: the line does not come back without a location at the class`, async (t) => {
    const r = await rider(t);
    r.to(time);
    await r.next(UTOWN);
    for (const [at, query, line] of [
      ['12:20', COM3, null],
      ['12:25', '', null],
      ['12:30', COM3, null],
      ['12:35', '', null],
      ['12:40', UTOWN, LINE],
      ['12:45', '', null],
    ]) {
      r.to(at);
      const card = await r.next(query);
      const row = await r.row(query);
      assert.deepEqual([row.status, row.line, row.arrived ?? false], ['done', line, line !== null], at);
      assert.notEqual(card.card.tripId, `2026-08-27/${KEY}`, at);
    }
  });

test('a later arrival somewhere else ends it', async (t) => {
  const r = await rider(t, [MEETING, { ...MEETING, arriveByMin: 770, endMin: 830, to: 'COM3', label: 'Lab' }]);
  r.to('11:50');
  await r.next(UTOWN);
  r.to('12:40');
  await r.next(COM3);
  assert.deepEqual([(await r.row()).line, (await r.row('', '4:770:COM3')).line], [null, 'Arrived at COM 3']);
});

test('skipping it, moving it and another day each clear it', async (t) => {
  const r = await rider(t);
  r.to('11:20');
  await r.next(UTOWN);
  await r.signal({ kind: 'skipped', trip: KEY });
  assert.equal(await r.row(), undefined);
  await r.signal({ kind: 'reset', trip: KEY });
  assert.match((await r.row()).line, /^Leave by /, 'put back with nothing known');

  await r.next(UTOWN);
  assert.equal((await r.row()).line, LINE);
  await r.edit((p) => (p.manual[0].to = 'COM3'));
  assert.match((await r.row('', '4:720:COM3')).line, /^Leave by /);
  await r.edit((p) => (p.manual[0].to = 'UTOWN'));

  r.to('00:01', '2026-08-28');
  await r.edit((p) => (p.manual[0].day = 5));
  const next = await r.day();
  assert.deepEqual([next.date, next.items[0].arrived], ['2026-08-28', undefined]);
  r.to('11:20', '2026-09-03');
  await r.edit((p) => (p.manual[0].day = 4));
  assert.match((await r.row()).line, /^Leave by /, 'the same class a week later');
});

test('a list kept for a place a street away is not served at the class', async (t) => {
  const r = await rider(t);
  r.to('11:30');
  const { lat, lon } = graph.stops.find((s) => s.code === 'UTOWN');
  const cell = (n) => Math.round(n * 1000) / 1000;
  const away = [0.0004, -0.0004].map((d) => [lat + d, lon + d]).find(([y, x]) => cell(y) === cell(lat) && cell(x) === cell(lon));
  const near = away ?? [cell(lat), cell(lon)];
  await r.day(`?lat=${near[0]}&lon=${near[1]}&acc=10`);
  assert.equal((await r.row(UTOWN)).line, LINE);
});

test('an arrival asks the feed for nothing more', async (t) => {
  const r = await rider(t);
  await planned(r);
  r.to('12:05');
  const before = r.feed.requests.length;
  await r.day(UTOWN);
  await r.next(UTOWN);
  await r.day();
  assert.equal(r.feed.requests.length, before);
});
