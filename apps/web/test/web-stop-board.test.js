import test from 'node:test';
import assert from 'node:assert/strict';
import { $, drawn, everyFiveSeconds, fakePlace, openApp, setNow } from './_app.mjs';
import { CAMPUS } from './_campus.mjs';
import { web } from './_web.mjs';

const B = await web('app/buses.js');
const { aged, splitBoard, stoppedWords } = await web('app/board.js');
const EVENING = Date.parse('2026-08-27T20:00:00+08:00');
const MORNING = '2026-08-27T23:15:00.000Z';
const STARTS = {
  heading: 'Service starts',
  note: null,
  words: [{ from: '2026-08-27T12:00:00.000Z', title: '1 service finished for today', days: [{ label: 'Tomorrow', until: null }] }],
};
const D2 = { svc: 'D2', etaS: 240, eta: '4 min', quality: 'live', running: true, towards: ['PGP'], later: [] };
const R1 = { svc: 'R1', etaS: null, quality: 'ended', running: false, stopped: 'ended', resumesAt: MORNING, towards: ['PGP'], later: [] };
const reply = (code, more) => ({
  stop: { code, name: code, opposite: code === 'COM3' ? 'COM3-OPP' : 'COM3', oppositeAcross: true },
  available: true,
  board: [D2, R1],
  starts: STARTS,
  asOf: new Date(EVENING).toISOString(),
  ...more,
});

async function openStop(more) {
  setNow(EVENING);
  const app = await openApp({ hash: '#buses/stop/COM3', place: fakePlace({ state: 'denied' }) });
  await app.asked.find((x) => x.path === '/api/campus')?.answer(CAMPUS);
  const arrivals = (code) => app.asked.findLast((x) => x.path === '/api/arrivals' && x.query.stop === code);
  await arrivals('COM3').answer(reply('COM3', more));
  await drawn();
  return arrivals;
}
const more = () => $('#tab-buses .st-more');

test('a stop’s page asks for the services that have stopped, and its open list closes at the stop across the road', async () => {
  const arrivals = await openStop();
  assert.equal(arrivals('COM3').query.stopped, '1');
  more().click();
  await drawn();
  assert.equal(document.querySelectorAll('#tab-buses .st-row').length, 1);
  document.querySelectorAll('#tab-buses .bt-sides input')[1].dispatchEvent(new Event('change', { bubbles: true }));
  await drawn();
  await arrivals('COM3-OPP').answer(reply('COM3-OPP'));
  await drawn();
  document.querySelectorAll('#tab-buses .bt-sides input')[0].dispatchEvent(new Event('change', { bubbles: true }));
  await drawn();
  more().click();
  await drawn();
  assert.equal(more().getAttribute('aria-expanded'), 'true');
  document.querySelectorAll('#tab-buses .bt-sides input')[1].dispatchEvent(new Event('change', { bubbles: true }));
  await drawn();
  assert.equal(more().getAttribute('aria-expanded'), 'false');
});

test('a stop’s page with the feed down says so above every service', async () => {
  await openStop({ available: false, board: [{ ...D2, etaS: null, eta: null, quality: 'unknown' }, R1] });
  assert.equal($('#tab-buses .bt-empty')?.textContent, 'No live data');
  assert.equal($('#tab-buses .bt-row .bt-big').textContent, 'No live times');
  assert.ok(more());
  setNow(Date.parse(MORNING) + 60_000);
  await everyFiveSeconds();
  await drawn();
  assert.equal(document.querySelectorAll('#tab-buses .bt-row').length, 2, 'its start has passed');
});

test('a pinned stop’s card takes the page’s newer start times and where its next bus ends', () => {
  const card = { stop: { code: 'COM3' }, available: true, starts: { ...STARTS, heading: 'Older' }, board: [{ ...D2, ends: false }] };
  const board = { available: true, starts: STARTS, got: 0, board: [{ ...D2, ends: true }] };
  const shown = B.withBoard(card, 0, board);
  assert.equal(shown.starts, STARTS);
  assert.equal(shown.board[0].ends, true);
});

const night = (day) => ({ from: `2026-08-${day}T15:00:00.000Z`, until: `2026-08-${day}T23:15:00.000Z` });
const OPEN = { ...D2, endsAt: night(27).from, offHours: [night(27), night(28)] };
const words = (from, title, label) => ({ from, title, days: [{ label, until: null }] });
const listed = () => [...document.querySelectorAll('#tab-buses .bt-board .st-row .svc-tag')].map((x) => x.textContent);
const running = () => [...document.querySelectorAll('#tab-buses .bt-row .bt-chip')].map((x) => x.textContent);

test('a stop’s page left open offline lists a service with its next start once its hours end, each night', async () => {
  const starts = { ...STARTS, words: [...STARTS.words, words(night(27).from, '2 services start later', 'Tomorrow')] };
  const arrivals = await openStop({ board: [OPEN, { ...R1, offHours: [night(27), night(28)] }], starts });
  const at = async (time) => {
    setNow(Date.parse(time));
    await everyFiveSeconds();
    await arrivals('COM3').fails?.();
    await drawn();
    if (more()?.getAttribute('aria-expanded') === 'false') more().click();
    await drawn();
    return [running(), listed()];
  };
  assert.deepEqual(await at('2026-08-27T22:59:00+08:00'), [['D2'], ['R1']]);
  assert.match($('#tab-buses .bt-ends').textContent, /D2.*23:00/);
  assert.deepEqual(await at('2026-08-27T23:00:10+08:00'), [[], ['D2', 'R1']]);
  assert.match($('#tab-buses .st-row').textContent, /07:15/);
  assert.deepEqual(await at('2026-08-28T22:00:00+08:00'), [['D2', 'R1'], []]);
  assert.match($('#tab-buses .bt-ends').textContent, /D2.*23:00/, 'that day’s closing');
  assert.deepEqual(await at('2026-08-28T23:10:00+08:00'), [[], ['D2', 'R1']]);
});

test('a pinned stop’s card takes the hours of the page’s newer board', () => {
  const card = { stop: { code: 'COM3' }, available: true, starts: STARTS, board: [{ ...D2, offHours: [night(26)] }] };
  const shown = B.withBoard(card, 0, { available: true, starts: STARTS, got: 0, board: [OPEN] });
  assert.deepEqual(shown.board[0].offHours, OPEN.offHours);
});

test('a service closed by its hours alone is in doubt, never finished, and drops the times it was read with', () => {
  const now = Date.parse('2026-08-27T23:10:00+08:00');
  const read = { ...OPEN, etaS: 120, eta: '2 min', laterText: 'then 9 min', later: [{ etaS: 540, quality: 'live' }], crowd: 'low' };
  const closed = aged(read, now - 60_000, now);
  const { running: runs, quality, resumesAt, etaS, eta, later, laterText, crowd } = closed;
  assert.deepEqual([runs, quality, resumesAt], [false, 'unknown', night(27).until]);
  assert.deepEqual([etaS, eta, later, laterText, crowd], [null, null, [], null, null]);
  assert.equal(stoppedWords(closed, now)[0], 'No live times');
  assert.deepEqual(splitBoard([read], now).stopped, [closed]);
});

test('a service read as stopped keeps saying what was read until it starts', () => {
  const now = Date.parse('2026-08-27T23:10:00+08:00');
  const read = { ...R1, running: false, stopped: 'ended', quality: 'ended', resumesAt: night(27).until, offHours: [night(27), night(28)] };
  assert.deepEqual(splitBoard([read], now).stopped, [read]);
  assert.equal(stoppedWords(aged(read, now - 60_000, now), now)[0], 'Stopped for today');
});
