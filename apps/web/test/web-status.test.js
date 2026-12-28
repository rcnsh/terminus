import test from 'node:test';
import assert from 'node:assert/strict';
import { useLang, web } from './_web.mjs';
import { drawn, visit } from './_app.mjs';
import { INCIDENTS_KEPT } from '../../api/src/ops/monitor.ts';

const { KEPT, MONTH_MS, duration, month } = await web('status/outages.js');
const { t } = await web('account/dom.js');

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

test('how long an outage lasted: minutes, then hours and minutes, then days', () => {
  useLang('en');
  const cases = [
    [0, '1 min'],
    [20_000, '1 min'],
    [5 * MIN, '5 min'],
    [59 * MIN + 29_000, '59 min'],
    [59 * MIN + 31_000, '1 h'],
    [HOUR, '1 h'],
    [2 * HOUR + 10 * MIN, '2 h 10 min'],
    [47 * HOUR + 59 * MIN, '47 h 59 min'],
    [48 * HOUR, '2 days'],
    [3 * DAY + 13 * HOUR, '4 days'],
  ];
  for (const [ms, text] of cases) assert.equal(duration(ms), text, `${ms} ms`);
  useLang('zh');
  assert.equal(duration(2 * HOUR + 10 * MIN), t('{0} h {1} min', 2, 10));
  assert.notEqual(duration(2 * HOUR + 10 * MIN), '2 h 10 min');
  useLang('en');
});

const NOW = Date.parse('2026-10-08T04:00:00Z');
const at = (ms) => new Date(NOW - ms).toISOString();
const outage = (ago, long = null) => ({ start: at(ago), end: long === null ? null : at(ago - long), cause: 'feed' });

test('the last 30 days: how many outages, and the share of the time live, rounded down', () => {
  assert.equal(KEPT, INCIDENTS_KEPT);
  assert.deepEqual(month([], NOW), { count: 0, live: 100 });
  assert.deepEqual(month([outage(DAY, MIN)], NOW), { count: 1, live: 99.9 });
  assert.deepEqual(month([outage(10 * DAY, 3 * DAY)], NOW), { count: 1, live: 90 });
  assert.deepEqual(month([outage(3 * DAY)], NOW), { count: 1, live: 90 });
  assert.deepEqual(month([outage(MONTH_MS + 2 * DAY, 5 * DAY)], NOW), { count: 1, live: 90 });
  assert.deepEqual(month([outage(MONTH_MS + 2 * DAY, DAY), outage(DAY, MIN)], NOW), { count: 1, live: 99.9 });
});

test('no numbers when the kept list is full and does not reach back 30 days: they would undercount', () => {
  const recent = Array.from({ length: KEPT }, (_, i) => outage((i + 1) * HOUR, MIN));
  assert.equal(month(recent, NOW), null);
  assert.equal(month(recent.slice(1), NOW).count, KEPT - 1);
  const reaching = [...recent.slice(1), outage(MONTH_MS + DAY, MIN)];
  assert.equal(month(reaching, NOW).count, KEPT - 1);
});

const SINCE = '2026-10-08T01:00:00Z';
const feedIs = (feed, more = {}) => ({ feed, since: SINCE, checkedAt: SINCE, checking: true, incidents: [], ...more });
const FEEDS = {
  up: feedIs('up'),
  patchy: feedIs('patchy', { patchy: ['arrivals'] }),
  down: feedIs('down', { cause: 'feed' }),
};
const ALL_FEEDS = { ...FEEDS, maintenance: feedIs('maintenance') };

async function redrawn() {
  await drawn();
  await drawn();
}

async function openStatus(feed) {
  const { load } = visit('https://terminus.run/status/', '<div id="state"></div><div id="road"></div><div id="history"></div>');
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get: () => 800, configurable: true });
  const page = { feed };
  globalThis.fetch = async () => Response.json(ALL_FEEDS[page.feed]);
  await load('status/status.js');
  await redrawn();
  const seen = () => [document.querySelector('#state h1').textContent, document.querySelector('#road .coming').getAttribute('transform')];
  const becomes = async (next) => {
    page.feed = next;
    document.dispatchEvent(new Event('visibilitychange'));
    await redrawn();
    return seen();
  };
  return { seen, becomes };
}

test('the status page’s bus is drawn where the feed’s state puts it, whichever state the page showed before', async () => {
  const fresh = {};
  for (const feed of Object.keys(FEEDS)) fresh[feed] = (await openStatus(feed)).seen();
  assert.deepEqual(
    Object.values(fresh).map(([headline]) => headline),
    ['Live bus times are working', 'Live bus times are patchy', "NUS's live feed is down"],
  );
  assert.equal(new Set(Object.values(fresh).map(([, at]) => at)).size, 3, 'each state has its own place on the road');
  for (const [from, to] of [
    ['patchy', 'up'],
    ['up', 'patchy'],
    ['patchy', 'down'],
    ['down', 'up'],
  ]) {
    const s = await openStatus(from);
    assert.deepEqual(await s.becomes(to), fresh[to], `${from} to ${to}`);
  }
});

test('maintenance gives the night hours no shuttle runs in, not hours the shuttles keep', async () => {
  await openStatus('maintenance');
  const text = document.querySelector('#state').textContent;
  assert.match(text, /overnight \(11:30 PM to 7 AM\), when no shuttle runs\. Not counted as an outage\./);
  assert.doesNotMatch(text, /hours shuttles run/);
});

test('times on the status page have capital AM and PM, as in the app', async () => {
  for (const feed of Object.keys(ALL_FEEDS)) {
    await openStatus(feed);
    const text = document.querySelector('#state').textContent;
    assert.match(text, /\d:\d\d\s[AP]M/, feed);
    assert.doesNotMatch(text, /\d\s?[ap]m\b/, feed);
  }
});
