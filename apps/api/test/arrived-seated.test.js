import test from 'node:test';
import assert from 'node:assert/strict';

import graph from '../data/stops.json' with { type: 'json' };
import { venueAt } from '../src/timetable/nusmods.ts';
import { serviceAccount } from './_keys.mjs';
import { tripWorld } from './_tripworld.mjs';

const FCM_SERVICE_ACCOUNT = await serviceAccount();
const SERVICES = ['D1', 'D2', 'A1', 'A2', 'K', 'R1', 'R2', 'E', 'P', 'BTC', 'L'];
const EVERY_MS = 10 * 60_000;
const M_PER_DEG = 111_320;
const SPREAD = 1.51;

const at = (time) => Date.parse(`2026-08-27T${time.length > 5 ? time : `${time}:00`}+08:00`);
const stop = (code) => graph.stops.find((s) => s.code === code);
const cls = (arriveByMin, to, label, venue = '') => ({ day: 4, arriveByMin, endMin: arriveByMin + 60, to, label, venue });
const offBy = (p, north, east) => ({ lat: p.lat + north / M_PER_DEG, lon: p.lon + east / M_PER_DEG });

const dueAt = (i) => String(Math.round((EVERY_MS - ((Date.now() - i * 60_000) % EVERY_MS)) / 60_000) % 10);
const buses = () =>
  SERVICES.map((name, i) => ({ name, arrivalTime: dueAt(i), nextArrivalTime: String(Number(dueAt(i)) + 10), passengers: 'low' }));
const byStop = new Proxy({}, { get: buses });

function scatter(seed) {
  let state = seed;
  const random = () => (state = (state * 16_807) % 2_147_483_647) / 2_147_483_647;
  return () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
}

async function seated(t, { venue = '', to = 'UTOWN', arrives = '11:45' } = {}) {
  const realNow = Date.now;
  t.after(() => (Date.now = realNow));
  const fcm = { sent: [] };
  const manual = [cls(720, to, 'Class', venue), cls(840, 'COM3', 'Lab')];
  const w = await tripWorld({ profile: { home: { stops: ['PGP'] }, manual }, extra: { FCM_SERVICE_ACCOUNT }, fcm, byStop });
  const key = `4:720:${to}`;
  const saves = [];
  const { get } = w.env.TRIPS;
  w.env.TRIPS.get = (...args) => {
    const s = get(...args);
    const fetch = (url, init) => {
      if (String(url).endsWith('/update')) saves.push(...(JSON.parse(init.body).items ?? []).filter((x) => x.key === key));
      return s.fetch(url, init);
    };
    return { ...s, fetch };
  };
  w.clock(at('11:15'));
  for (const name of ['phone', 'mac']) await w.call('POST', '/api/me/push', w[name], { token: name });
  const wakesUntil = async (ms) => {
    for (let due = Math.min(...w.env.TRIPS.alarms.values()); due <= ms; due = Math.min(...w.env.TRIPS.alarms.values())) {
      w.clock(Math.max(due, Date.now()));
      await w.env.TRIPS.fireDue(Date.now());
      await w.env.TRIPS.settle();
    }
    w.clock(ms);
  };
  const see = async (ms, place, { acc = 10, who = w.phone } = {}) => {
    await wakesUntil(ms);
    const query = place ? `?lat=${place.lat}&lon=${place.lon}&acc=${acc}` : '';
    const next = (await w.call('GET', `/api/me/next${query}`, who)).json;
    const { items } = (await w.call('GET', `/api/me/day${query}`, who)).json;
    const row = items.find((x) => x.key === key);
    const named = items.find((x) => next.card.tripId?.endsWith(x.key));
    const agrees = !named || (next.card.arrivedText ? named.line === next.card.arrivedText : !named.arrived);
    const isBack = next.card.tripId?.endsWith(key) ?? false;
    const isOpen = row.status !== 'done' || /Leave by|On the/.test(row.line ?? '');
    return { next, row, isWrong: isBack || isOpen || !agrees };
  };
  const seat = venue ? venueAt(venue) : stop(to);
  await see(at('11:20'), stop('PGP'));
  await see(at(arrives), seat);
  await see(at('11:58'), seat);
  await wakesUntil(at('12:00:20'));
  const [savedBefore, sentBefore] = [saves.length, fcm.sent.length];
  const since = async () => {
    await wakesUntil(at('12:14:50'));
    return { saves: saves.slice(savedBefore), pushes: fcm.sent.slice(sentBefore).map((x) => `${x.token} ${x.data.phase}`) };
  };
  return { ...w, see, seat, since };
}

for (const [venue, to] of [
  ['', 'UTOWN'],
  ['BIZ2-0413B', 'BIZ2'],
  ['AC-SR1B', 'UTOWN'],
])
  for (const acc of [10, 20, 35, 65, 100, 150, 200])
    test(`on time and seated ${venue ? `in ${venue}` : 'at UTown'}, ${acc} m accuracy: no refresh brings the trip back`, async (t) => {
      const r = await seated(t, { venue, to });
      const wander = scatter(acc * 7919);
      const wrong = [];
      for (let ms = at('12:00:30'); ms < at('12:14:30'); ms += 30_000) {
        const place = offBy(r.seat, (wander() * acc) / SPREAD, (wander() * acc) / SPREAD);
        const { next, row, isWrong } = await r.see(ms, place, { acc });
        if (isWrong) wrong.push(`${new Date(ms).toISOString()} ${next.label} | ${row.line}`);
      }
      assert.deepEqual({ wrong, ...(await r.since()) }, { wrong: [], saves: [], pushes: [] });
    });

for (const [name, place] of [
  ['left at COM3', stop('COM3')],
  ['with no location', null],
  ['120 m from the class', offBy(stop('UTOWN'), 120, 0)],
])
  test(`on time and seated, a second device ${name} undoes nothing`, async (t) => {
    const r = await seated(t);
    const wrong = [];
    for (let min = 1; min < 14; min++) {
      const time = `12:${String(min).padStart(2, '0')}`;
      for (const [ms, where, who] of [
        [at(time), r.seat, r.phone],
        [at(`${time}:30`), place, r.mac],
      ]) {
        const { next, row, isWrong } = await r.see(ms, where, { who });
        if (isWrong) wrong.push(`${time} ${next.label} | ${row.line}`);
      }
    }
    assert.deepEqual({ wrong, ...(await r.since()) }, { wrong: [], saves: [], pushes: [] });
  });

test('one location away from a class reached on time leaves it closed, whoever asks next', async (t) => {
  const r = await seated(t);
  for (const [time, place, who] of [
    ['12:03', offBy(r.seat, 120, 0), r.phone],
    ['12:03:20', null, r.mac],
    ['12:05', stop('COM3'), r.phone],
    ['12:05:20', null, r.mac],
  ])
    assert.equal((await r.see(at(time), place, { who, acc: 100 })).isWrong, false, time);
  assert.deepEqual((await r.since()).saves, []);
});
