import test from 'node:test';
import assert from 'node:assert/strict';
import { elapsed, pass } from './_clock.mjs';
import { page, settle } from './_dom.mjs';
import { useLang, web } from './_web.mjs';

useLang('en');
page({ url: 'https://terminus.run/app/#buses', html: '<div id="root"></div>' });

const S = await web('app/sign.js');
const { html, render } = await web('assets/ui.js');

const answer = async (name, zh = '') => (await import(`../../../fixtures/answers/${zh}${name}.json`, { with: { type: 'json' } })).default;
const utown = (reply, over) => ({ ...reply.stops[0], ...over });
const words = (el) => el.textContent.replaceAll('\u00a0', ' ').replace(/\s+/g, ' ').trim();
const EVENING = await answer('nearby-evening');
const UNREAD = await answer('nearby-evening-unread');
const NIGHT = await answer('nearby-night');
const DOWN = await answer('nearby-night-down');
const clockStart = Date.now;
const at = (time) => (Date.now = () => Date.parse(time));
test.afterEach(() => {
  Date.now = clockStart;
  useLang('en');
  render(null, document.getElementById('root'));
});

const draw = async (s, onLine = () => {}) => {
  const root = document.getElementById('root');
  render(html`<${S.StopSign} s=${s} pinned=${null} onStop=${() => {}} onLine=${onLine} />`, root);
  await settle();
  return root;
};
const heads = (root) => [...root.querySelectorAll('.st-head')].map((h) => [...h.children].map(words));
const starts = (root) => [...root.querySelectorAll('.st-row')].map((r) => [r.children[1], ...r.children[2].children].map(words).join(' '));
const more = (root) => root.querySelector('.st-more');

test('some services finished: the running ones as before, then a closed row that opens to list the rest by start time', async () => {
  at(EVENING.asOf);
  const opened = [];
  const root = await draw(utown(EVENING), (svc, stop) => opened.push([svc, stop]));
  assert.equal(root.querySelectorAll('.nearby-row').length, 2);
  assert.ok(root.querySelector('.nb-head'));
  assert.equal(words(more(root)), '3 services finished for today');
  assert.equal(more(root).getAttribute('aria-expanded'), 'false');
  assert.deepEqual(starts(root), []);
  more(root).click();
  await settle();
  assert.equal(more(root).getAttribute('aria-expanded'), 'true');
  assert.ok(document.getElementById(more(root).getAttribute('aria-controls')));
  assert.deepEqual(heads(root), [['Service starts', 'Tomorrow']]);
  assert.deepEqual(starts(root), ['R1 to PGP 7:40 AM', 'P via Kent Vale 8:20 AM', 'R2 to Kent Vale 8:20 AM']);
  assert.equal(words(root.querySelector('.st-row .sr-only')), 'Bus R1, to PGP, Service starts, Tomorrow, 7:40 AM');
  root.querySelectorAll('.st-row')[2].click();
  assert.deepEqual(opened, [['R2', 'UTOWN']]);
  await draw(utown(structuredClone(EVENING)));
  assert.equal(more(root).getAttribute('aria-expanded'), 'true', 'a refresh keeps it open');
});

test('live data missing for a stopped service is said above the list, closed or open', async () => {
  at(UNREAD.asOf);
  const root = await draw(utown(UNREAD));
  const note = () => root.querySelector('.st-note');
  assert.equal(words(note()), 'No live data for some services');
  assert.equal(words(more(root)), '3 services start later');
  assert.equal(note().nextElementSibling, more(root));
  assert.equal(root.querySelector('.detail'), null, 'the stop itself has live data');
  at(DOWN.asOf);
  const down = await draw(utown(DOWN));
  assert.equal(words(down.querySelector('.detail')), 'No live data');
  assert.equal(down.querySelector('.st-note'), null, 'said once');
  at(EVENING.asOf);
  assert.equal((await draw(utown(EVENING))).querySelector('.st-note'), null);
});

test('every service finished: the list is open by itself, with no row to tap and no word of missing buses', async () => {
  at(NIGHT.asOf);
  const root = await draw(utown(NIGHT));
  assert.equal(more(root), null);
  assert.equal(root.querySelector('.nb-head'), null);
  assert.equal(root.querySelector('.detail'), null);
  assert.deepEqual(heads(root), [['Service starts', 'Tomorrow']]);
  assert.equal(starts(root).length, 5);
  const one = await draw(utown(NIGHT, NIGHT.stops[2]));
  assert.deepEqual(starts(one), ['R2 to Kent Vale 8:20 AM']);
});

test('with no new reply midnight turns Tomorrow into Today, and a service due to start moves up with no time', async () => {
  at('2026-08-27T16:00:00Z');
  let root = await draw(utown(NIGHT));
  assert.deepEqual(heads(root), [['Service starts', 'Today']]);
  render(null, root);
  at('2026-08-27T23:20:00Z');
  root = await draw(utown(NIGHT));
  assert.deepEqual(
    [...root.querySelectorAll('.nearby-row')].map((r) => words(r.querySelector('.sr-only'))),
    ['Bus D1, via CLB, No time yet', 'Bus D2, via S 17, No time yet'],
  );
  assert.equal(words(more(root)), '3 services start later');
});

test('a screen left open over midnight and the first start redraws by itself', async () => {
  const from = Date.parse('2026-08-27T15:59:00Z') - elapsed();
  Date.now = () => from + elapsed();
  const root = await draw(utown(NIGHT));
  assert.deepEqual(heads(root), [['Service starts', 'Tomorrow']]);
  await pass(61_000);
  assert.deepEqual(heads(root), [['Service starts', 'Today']]);
  await pass(7.5 * 3_600_000);
  assert.equal(root.querySelectorAll('.nearby-row').length, 2);
});

test('the feed down: says so, and keeps the start times without saying any service has finished', async () => {
  at(DOWN.asOf);
  const root = await draw(utown(DOWN));
  assert.equal(words(root.querySelector('.detail')), 'No live data');
  assert.equal(starts(root).length, 5);
  assert.ok(!/finished|ended|Stopped/i.test(words(root)));
  const running = EVENING.stops[0].board.map((r) => (r.running ? { ...r, etaS: null, quality: 'unknown', later: [], eta: null } : r));
  at(EVENING.asOf);
  const evening = await draw(utown(EVENING, { board: running, available: false, starts: DOWN.stops[0].starts }));
  assert.equal(words(evening.querySelector('.detail')), 'No live data');
  assert.equal(words(evening.querySelector('.nearby-row .sr-only')), 'Bus D2, via S 17, No live times');
});

test('rows kept in an older order are still listed by start time', async () => {
  at(NIGHT.asOf);
  const root = await draw(utown(NIGHT, { board: NIGHT.stops[0].board.toReversed() }));
  const times = starts(root).map((r) => r.match(/\d+:\d+ [AP]M$/)[0]);
  assert.deepEqual(times, ['7:15 AM', '7:15 AM', '7:40 AM', '8:20 AM', '8:20 AM']);
});

test('services back on different days are listed under each day', async () => {
  at(NIGHT.asOf);
  const s = structuredClone(utown(NIGHT));
  s.board[4].resumesAt = '2026-08-31T00:20:00.000Z';
  s.starts.words[0].days = [
    { label: 'Tomorrow', until: '2026-08-28T16:00:00.000Z' },
    { label: 'Monday', until: '2026-08-31T16:00:00.000Z' },
  ];
  const root = await draw(s);
  assert.deepEqual(heads(root), [
    ['Service starts', 'Tomorrow'],
    ['Service starts', 'Monday'],
  ]);
  assert.equal(starts(root).length, 5);
});

test('a public bus that has stopped: no line to open, as when it runs', async () => {
  at(NIGHT.asOf);
  const opened = [];
  const s = structuredClone(utown(NIGHT, NIGHT.stops[2]));
  Object.assign(s.board[0], { svc: '95', paid: true, color: null });
  const root = await draw(s, (svc) => opened.push(svc));
  const r = root.querySelector('.st-row');
  assert.equal(r.tagName, 'DIV');
  r.click();
  assert.deepEqual(opened, []);
});

test('a bus that ends its trip here says so in place of where the service goes', async () => {
  at(EVENING.asOf);
  const s = structuredClone(utown(EVENING));
  s.board[0].ends = true;
  const root = await draw(s);
  const [d2, d1] = root.querySelectorAll('.nearby-row');
  assert.equal(words(d2.querySelector('.nb-to')), 'Ends here');
  assert.match(words(d2.querySelector('.sr-only')), /^Bus D2, Ends here, 3 minutes/);
  assert.equal(words(d1.querySelector('.nb-to')), 'via CLB');
});

test('in Chinese the list is worded by the server and the clock by the browser', async () => {
  useLang('zh');
  const zh = await answer('nearby-evening', 'zh/');
  at(zh.asOf);
  const root = await draw(utown(zh));
  assert.equal(words(more(root)), '3 条线路今天已停运');
  more(root).click();
  await settle();
  assert.deepEqual(heads(root), [['开始运营', '明天']]);
});

test('a stop with a walking time says how many minutes away it is', async () => {
  const root = await draw(utown(EVENING, { walkS: 200 }));
  assert.equal(root.querySelector('.plate-walk').textContent, '3 min walk');
  assert.ok(root.textContent.includes('D2'));
});
