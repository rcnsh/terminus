import test from 'node:test';
import assert from 'node:assert/strict';
import { asRider, installGlobals, makeDurableObjects, makeEnv, makeFetch, withRider } from './_stubs.mjs';
import { send } from './_caller.mjs';
import { Trip } from '../src/push/tripdo.ts';
import { GRAPH } from '../src/answer/graph.ts';
import { venueAt } from '../src/timetable/nusmods.ts';
import { landmarkAt } from '../src/answer/landmarks.ts';
import { cardFor } from '../src/answer/card.ts';
import { walkEnd } from '../src/answer/search-walk.ts';
import lastBusGone from '../../../fixtures/answers/after-last-bus.json' with { type: 'json' };

const sgt = (at) => Date.parse(`${at}:00+08:00`);
const LATE = sgt('2026-08-27T23:55');
const PAST_MIDNIGHT = sgt('2026-08-28T00:20');
const MORNING = sgt('2026-08-27T09:00');
const AT_UTOWN = 'lat=1.303876&lon=103.774621';
const AT_CLB = 'lat=1.2966&lon=103.7724';

const stopAt = (code) => {
  const { name, lat, lon } = GRAPH.stops.find((s) => s.code === code);
  return { name, lat, lon };
};

const stopPoint = (code) => ({ code, ...stopAt(code) });

async function rider(now, profile = {}, byStop = {}) {
  const fake = makeFetch({ byStop });
  installGlobals(fake, now);
  const env = await withRider(makeEnv(), { home: { stops: ['KR-MRT'] }, ...profile });
  env.TRIPS = makeDurableObjects(Trip, () => env);
  return async (q, lang = 'en') => {
    const { headers } = asRider();
    const res = await send(env, '/api/me/next?' + q, { headers: { ...headers, 'accept-language': lang } });
    assert.equal(res.status, 200, await res.clone().text());
    return res.json();
  };
}

for (const [when, now] of [
  ['before midnight', LATE],
  ['after midnight', PAST_MIDNIGHT],
]) {
  test(`the walk home after the last bus leads with the walk and names the home stop, ${when}`, async () => {
    const next = await rider(now);
    const en = await next(`place=_home&${AT_UTOWN}`);
    assert.deepEqual(en.card.onFoot, { headline: 'Walk 24 min', button: 'Walking directions to KR MRT', stop: stopPoint('KR-MRT') });
    assert.deepEqual(en.card.walkTo, stopAt('KR-MRT'));
    assert.equal(en.card.title, 'Walk 24 min');
    assert.equal(en.card.glance, 'Walk 24 min');
    assert.equal(en.card.line, 'Walk 24 min · Services ended for the night');
    assert.equal(en.card.journey.backupText, 'Services ended for the night');
    assert.equal(en.card.journey.arrive, now === LATE ? '00:19' : '00:44');
    assert.equal(en.leave, null);

    const zh = await next(`place=_home&${AT_UTOWN}`, 'zh');
    assert.deepEqual(zh.card.onFoot, { headline: '步行 24 分钟', button: '到 KR MRT 的步行路线', stop: stopPoint('KR-MRT') });
    assert.deepEqual(zh.card.walkTo, stopAt('KR-MRT'));
    assert.equal(zh.card.line, '步行 24 分钟 · 今晚已停运');
  });
}

test('with two home stops the directions go to the one the walk was timed to', async () => {
  for (const stops of [
    ['KR-MRT', 'COM3'],
    ['COM3', 'KR-MRT'],
  ]) {
    const next = await rider(LATE, { home: { stops } });
    const a = await next(`place=_home&${AT_CLB}`);
    assert.deepEqual(a.card.walkTo, stopAt('COM3'), stops.join());
    assert.equal(a.card.onFoot.button, 'Walking directions to COM 3');
    assert.equal(a.card.onFoot.stop.code, 'COM3');
    assert.equal(a.card.journey.toStop, 'COM 3');
  }
});

test('the evening trip home that Now shows by itself is a walk to the home stop too', async () => {
  const next = await rider(LATE, { dayStartMin: 480, dayEndMin: 1200 });
  const a = await next(AT_UTOWN);
  assert.equal(a.dest.why, 'home');
  assert.equal(a.card.onFoot.headline, 'Walk 24 min');
  assert.equal(a.card.walkTo.name, 'KR MRT');
});

test('a walk to a room or a food court ends at the place, not at its bus stop', async () => {
  const next = await rider(LATE);
  const room = await next(`to=COM1-0212&${AT_UTOWN}`);
  assert.deepEqual(room.card.walkTo, { name: 'COM1-0212', ...venueAt('COM1-0212') });
  assert.equal(room.card.onFoot.button, 'Walking directions to COM1-0212');
  const deck = await next(`to=THE-DECK&${AT_UTOWN}`, 'zh');
  assert.deepEqual(deck.card.walkTo, { name: 'The Deck', ...landmarkAt('THE-DECK') });
  assert.equal(deck.card.onFoot.button, '到 The Deck 的步行路线');
});

test('a place with no position offers a stop near it and never a guessed point', async () => {
  for (const now of [LATE, PAST_MIDNIGHT]) {
    const next = await rider(now);
    const en = await next(`to=E3-06-12&${AT_UTOWN}`);
    assert.equal(en.card.walkTo, null);
    assert.deepEqual(en.card.onFoot, { headline: 'Walk 8 min', button: 'Find a stop near E3-06-12', stop: stopPoint('RAFFLES') });
    const zh = await next(`to=E3-06-12&${AT_UTOWN}`, 'zh');
    assert.equal(zh.card.walkTo, null);
    assert.deepEqual(zh.card.onFoot, { headline: '步行 8 分钟', button: '查找 E3-06-12 附近的车站', stop: stopPoint('RAFFLES') });
  }
});

test('a walk quicker than the bus leads with the walk by day, and says what the bus would take', async () => {
  const next = await rider(MORNING, { preferBus: false }, { PGP: [{ name: 'D2', arrivalTime: '14', nextArrivalTime: '24' }] });
  const a = await next('to=KR-MRT&lat=1.2915&lon=103.783');
  assert.equal(a.card.onFoot.headline, 'Walk 13 min');
  assert.equal(a.card.line, 'Walk 13 min · D2 would be 16 min');
  assert.deepEqual(a.card.walkTo, stopAt('KR-MRT'));
});

test('a short walk between two places is led by the walk from a chosen start as well', async () => {
  const next = await rider(MORNING);
  const a = await next('from=CLB&to=IT');
  assert.equal(a.card.onFoot.headline, 'Walk 1 min');
  assert.equal(a.card.line, 'Walk 1 min');
  assert.equal(a.card.walkTo.name, a.dest.label);
});

const lesson = { day: 4, arriveByMin: 600, endMin: 660, to: 'COM3', label: 'CS2030 @ COM1', venue: 'COM1-0212' };

test('a walk to a class keeps its time to leave and goes to the room', async () => {
  const next = await rider(MORNING, { manual: [lesson] });
  const en = await next(AT_CLB);
  assert.equal(en.card.kind, 'class');
  assert.equal(en.leave.svc, null);
  assert.equal(en.card.onFoot.headline, null);
  assert.equal(en.card.onFoot.button, 'Walking directions to COM1-0212');
  assert.deepEqual(en.card.walkTo, { name: 'COM1-0212', ...venueAt('COM1-0212') });
  assert.match(en.card.leaveBy, /^Leave by 09:5\d$/);
  assert.match(en.card.line, /^Leave by 09:5\d · walk$/);
  assert.match(en.card.glance, /^Leave 09:5\d$/);
  const zh = await next(AT_CLB, 'zh');
  assert.equal(zh.card.onFoot.headline, null);
  assert.equal(zh.card.onFoot.button, '到 COM1-0212 的步行路线');
});

test('a class whose room terminus does not know is walked to at the stop chosen for it', async () => {
  const next = await rider(MORNING, { manual: [{ ...lesson, venue: 'E-Hybrid_B' }] });
  const a = await next(AT_CLB);
  assert.deepEqual(a.card.walkTo, stopAt('COM3'));
  assert.equal(a.card.onFoot.button, 'Walking directions to COM 3');
});

test('a place to reach by a time keeps its time to leave', async () => {
  const next = await rider(MORNING);
  const a = await next(`from=CLB&to=IT&arriveBy=${MORNING + 45 * 60_000}`);
  assert.equal(a.card.onFoot.headline, null);
  assert.ok(a.card.leaveBy);
  assert.equal(a.card.walkTo.name, a.dest.label);
});

test('a trip with a bus says nothing of a walk, even when walking is as good', async () => {
  const buses = [{ name: 'D2', arrivalTime: '9', nextArrivalTime: '20' }];
  const next = await rider(MORNING, { home: { stops: ['UTOWN'] } }, { PGP: buses, PGPR: buses });
  const home = await next('place=_home&lat=1.2915&lon=103.7828');
  assert.ok(home.card.journey.bus);
  assert.equal(home.card.onFoot, undefined);
  assert.equal(home.card.walkTo.name, home.card.journey.bus.stop);
  const close = await next('to=KR-MRT&lat=1.2915&lon=103.783');
  assert.match(close.detail, /walking \d+ min/);
  assert.equal(close.card.onFoot, undefined);
});

test('a card has the walking button only while there is a walk to start', () => {
  const answer = { ...lastBusGone, walkTarget: walkEnd('KR-MRT', null) };
  const at = (phase) => cardFor(answer, false, { key: 'place:mrt', phase });
  for (const phase of ['idle', 'due', 'heading']) {
    assert.equal(at(phase).onFoot.button, 'Walking directions to KR MRT', phase);
    assert.deepEqual(at(phase).walkTo, stopAt('KR-MRT'), phase);
  }
  for (const phase of ['waiting', 'riding', 'arrived']) {
    assert.equal(at(phase).onFoot, undefined, phase);
    assert.equal(at(phase).walkTo, null, phase);
  }
});
