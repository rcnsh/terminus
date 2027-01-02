import test from 'node:test';
import assert from 'node:assert/strict';
import { $, drawn, fakePlace, openApp, setNow } from './_app.mjs';
import { CAMPUS } from './_campus.mjs';
import { useLang, web } from './_web.mjs';

const B = await web('app/buses.js');

const NIGHT = Date.parse('2026-10-07T23:05:00+08:00');
const MORNING = '2026-10-07T23:15:00.000Z';
const NONE_OUT = { out: 0, outText: 'None out', stale: false };
const text = (selector) => [...($(`#tab-buses ${selector}`)?.querySelectorAll('span') ?? [])].map((x) => x.textContent);

const row = (quality, more) => ({
  svc: 'D1',
  etaS: null,
  quality,
  later: [],
  towards: [],
  running: false,
  stopped: 'ended',
  resumesAt: MORNING,
  ...more,
});
const line = (more) => ({
  svc: 'D1',
  color: '#ec4fa0',
  endsAt: null,
  running: false,
  stopped: 'ended',
  resumesAt: MORNING,
  quality: 'ended',
  stops: [
    { code: 'COM3', name: 'COM 3', longName: 'COM 3', services: [] },
    { code: 'YIH', name: 'YIH', longName: 'Yusof Ishak House', services: [] },
  ],
  buses: [],
  out: NONE_OUT,
  stop: { code: 'YIH', index: 1, row: row('ended') },
  available: true,
  asOf: new Date(NIGHT).toISOString(),
  ...more,
});

let app;
async function page(reply, lang = 'en', at = NIGHT) {
  setNow(at);
  app = await openApp({ hash: '#buses/line/D1/YIH', place: fakePlace({ state: 'denied' }), lang });
  await app.asked.find((x) => x.path === '/api/campus')?.answer(CAMPUS);
  const went = [];
  Element.prototype.scrollIntoView = function () {
    went.push(this.className);
  };
  window.scrollTo = ({ top }) => went.push(top);
  await app.asked.find((x) => x.path === '/api/line').answer({ ...reply, asOf: new Date(at).toISOString() });
  await drawn();
  return { went, ...shown() };
}

function shown() {
  return {
    note: text('.bt-stopped-note'),
    stop: $('#tab-buses .bt-yours')?.querySelector('.bt-big').textContent ?? null,
    summary: $('#tab-buses .bt-summary')?.textContent ?? null,
    unplaced: $('#tab-buses .bt-note')?.textContent ?? null,
  };
}

async function offlineAt(ms) {
  setNow(ms);
  document.dispatchEvent(new Event('visibilitychange'));
  await app.asked.findLast((x) => x.path === '/api/line' && !x.done).fails();
  await drawn();
  return shown();
}
test.after(() => useLang('en'));

const BACK = 'Back tomorrow at 07:15';
const UNPLACED = 'Bus positions are unavailable right now.';
const IN_DOUBT = { quality: 'unknown', out: null };

for (const [when, reply, said] of [
  ['its buses were read since it closed', {}, { note: ['Stopped for today', BACK], stop: 'Stopped for today' }],
  ['an older server does not say', { quality: undefined }, { note: ['Stopped for today', BACK], stop: 'Stopped for today' }],
  [
    'nothing was read since',
    { ...IN_DOUBT, stop: { code: 'YIH', index: 1, row: row('unknown') } },
    { note: ['No live times', BACK], stop: 'No live times' },
  ],
  ['only the stop was read since', IN_DOUBT, { note: ['No live times', BACK], stop: 'No live times' }],
  [
    'only the buses were read since',
    { quality: 'unknown', stop: { code: 'YIH', index: 1, row: row('unknown') } },
    { note: ['No live times', BACK], stop: 'No live times' },
  ],
  ['it opens later today, in doubt', { ...IN_DOUBT, stopped: 'notYet' }, { note: ['No live times', BACK], stop: 'No live times' }],
  ['it does not run today, in doubt', { ...IN_DOUBT, stopped: 'noService' }, { note: ['No live times', BACK], stop: 'No live times' }],
  ['it opens later today', { stopped: 'notYet' }, { note: ['Not running yet', BACK], stop: 'Not running yet' }],
])
  test(`a closed service’s page when ${when}`, async () => {
    const { went, ...shown } = await page(line(reply));
    assert.deepEqual(shown, { ...said, summary: null, unplaced: null });
    assert.equal(went.at(-1), 0, 'its words are at the top');
  });

const LAST = { code: 'YIH', index: 1, row: row('live', { etaS: 240, eta: '4 min', running: true, stopped: undefined }) };

test('a closed service with a bus still due at the stop is not said to have stopped', async () => {
  for (const quality of ['live', 'stale'])
    assert.deepEqual(await page(line({ quality, stop: LAST })), { went: [], note: [], stop: '4 min', summary: '', unplaced: UNPLACED });
});

test('a service with a bus still out says nothing at a stop where none is due', async () => {
  const bus = { id: 'b1', at: 0, after: 0, plate: 'PD1', crowd: null };
  const out = {
    running: true,
    stopped: null,
    resumesAt: null,
    quality: null,
    buses: [bus],
    out: { ...NONE_OUT, out: 1, outText: '1 out' },
  };
  for (const [quality, stopped] of [
    ['ended', 'ended'],
    ['ended', 'noService'],
    ['ended', 'notYet'],
    ['unknown', 'ended'],
  ]) {
    const shown = await page(line({ ...out, stop: { code: 'YIH', index: 1, row: row(quality, { stopped }) } }));
    assert.deepEqual(shown, { went: [], note: [], stop: null, summary: '1 bus running', unplaced: null });
    assert.match($('#tab-buses .bt-stop.mine').textContent, /Your stop/);
  }
});

test('the same in Chinese', async () => {
  const { note, stop } = await page(line({ ...IN_DOUBT, stop: { code: 'YIH', index: 1, row: row('unknown') } }), 'zh');
  assert.deepEqual([note, stop], [['暂无实时时间', '明天 07:15 恢复'], '暂无实时时间']);
});

test('offline, the last bus runs out of time and the page says it has no live times, never that the service has finished', async () => {
  await page(line({ quality: 'live', stop: LAST }));
  const due = { note: [], summary: '', unplaced: UNPLACED };
  assert.deepEqual(await offlineAt(NIGHT + 60_000), { ...due, stop: '~3 min' });
  assert.deepEqual(await offlineAt(NIGHT + 299_000), { ...due, stop: '~1 min' });
  const gone = { note: ['No live times', BACK], stop: 'No live times', summary: null, unplaced: null };
  for (const s of [301, 1_800]) assert.deepEqual(await offlineAt(NIGHT + s * 1_000), gone, `${s} s on`);
});

test('offline, the page moves on to the next bus it was told of', async () => {
  const stop = { ...LAST, row: { ...LAST.row, crowd: 'high', later: [{ etaS: 840, eta: '14 min', quality: 'live' }] } };
  await page(line({ quality: 'live', stop }));
  assert.equal((await offlineAt(NIGHT + 301_000)).stop, '~9 min');
  assert.doesNotMatch($('#tab-buses .bt-yours').textContent, /Packed/, 'the next bus’s crowd is not known');
});

const CLOSING = NIGHT - 5 * 60_000;
const TOMORROW = [{ from: '2026-10-08T15:00:00.000Z', until: '2026-10-08T23:15:00.000Z' }];
const closesAt = (ms) => ({
  endsAt: new Date(ms).toISOString(),
  offHours: [{ from: new Date(ms).toISOString(), until: MORNING }, ...TOMORROW],
});
const RUNNING = {
  running: true,
  stopped: null,
  resumesAt: null,
  quality: null,
  ...closesAt(CLOSING + 60_000),
  stop: { code: 'YIH', index: 1, row: row('scheduled', { running: true, stopped: undefined }) },
};

test('offline at closing time, a service with no bus out is in doubt, not finished and not without buses', async () => {
  const before = await page(line(RUNNING), 'en', CLOSING);
  assert.deepEqual([before.summary, before.stop], ['No buses running · Runs until 23:01', 'No time yet']);
  assert.deepEqual(await offlineAt(CLOSING + 90_000), {
    note: ['No live times', BACK],
    stop: 'No live times',
    summary: null,
    unplaced: null,
  });
});

test('offline at closing time, the last bus still counts down', async () => {
  await page(line({ ...RUNNING, stop: LAST }), 'en', CLOSING);
  assert.deepEqual(await offlineAt(CLOSING + 90_000), { note: [], stop: '~3 min', summary: '', unplaced: UNPLACED });
});

test('offline, where the buses were is kept for five minutes, as the server keeps it', async () => {
  const bus = { id: 'b1', at: 0, after: 0, plate: 'PD1', crowd: null };
  await page(line({ ...RUNNING, ...closesAt(NIGHT + 3_600_000), buses: [bus] }));
  assert.equal((await offlineAt(NIGHT + 300_000)).summary, '1 bus running · Runs until 00:05');
  const lost = await offlineAt(NIGHT + 301_000);
  assert.deepEqual([lost.summary, lost.unplaced, $('#tab-buses .bt-bus-info')], ['Runs until 00:05', UNPLACED, null]);
  await page(line({ ...RUNNING, buses: [bus] }), 'en', CLOSING);
  assert.deepEqual((await offlineAt(CLOSING + 301_000)).note, ['No live times', BACK], 'it has closed since');
});

test('a page kept open past midnight says what is true on the new day', async () => {
  await page(line());
  assert.deepEqual((await offlineAt(Date.parse('2026-10-08T00:05:00+08:00'))).note, ['Not running yet', 'Starts at 07:15']);
  await page(line({ resumesAt: '2026-10-09T23:15:00.000Z' }));
  assert.deepEqual((await offlineAt(Date.parse('2026-10-08T00:05:00+08:00'))).note, ['No service today', 'Back Saturday at 07:15']);
  await page(line(IN_DOUBT));
  assert.deepEqual((await offlineAt(Date.parse('2026-10-08T00:05:00+08:00'))).note, ['No live times', 'Starts at 07:15']);
});

test('a reply just after midnight, before the page’s clock has moved on, still says the service starts today', () => {
  const midnight = Date.parse('2026-10-08T00:00:00+08:00');
  const said = B.agedLine(line({ stopped: 'notYet' }), midnight + 2_000, midnight - 2_000);
  assert.equal(said.stopped, 'notYet');
  assert.equal(B.aged(row('ended', { stopped: 'notYet' }), midnight + 2_000, midnight - 2_000).stopped, 'notYet');
});

test('as a service closes, the page and your stop say the same, whether the stop had a guess or no time', async () => {
  for (const at of [{}, { etaS: 400, eta: '~7 min' }]) {
    const stop = { code: 'YIH', index: 1, row: row('scheduled', { running: true, stopped: undefined, ...at }) };
    await page(line({ ...RUNNING, stop }), 'en', CLOSING);
    const closed = await offlineAt(CLOSING + 65_000);
    assert.deepEqual([closed.note, closed.stop], [['No live times', BACK], 'No live times']);
    await page(line({ ...RUNNING, stop, ...closesAt(CLOSING + 10_000) }), 'en', CLOSING);
    const fresh = await offlineAt(CLOSING + 12_000);
    assert.deepEqual([fresh.note, fresh.stop], [['No live times', BACK], 'No live times'], 'the reply is 12 s old');
  }
});

test('a page kept open past the first start no longer says the service has stopped', async () => {
  await page(line());
  const on = { note: [], stop: 'No live times', summary: '', unplaced: UNPLACED };
  assert.deepEqual(await offlineAt(Date.parse(MORNING) + 1_000), on);
});

test('offline, a late bus is lost after five minutes and the page says when the service next starts', async () => {
  const bus = { id: 'b1', at: 0, after: 0, plate: 'PD1', crowd: null };
  await page(line({ ...RUNNING, ...closesAt(CLOSING), endsAt: null, buses: [bus] }));
  assert.equal((await offlineAt(NIGHT + 300_000)).summary, '1 bus running');
  const lost = await offlineAt(NIGHT + 301_000);
  assert.deepEqual([lost.note, lost.unplaced], [['No live times', BACK], null]);
});

test('offline for more than a day, the page knows each closing and each start', async () => {
  await page(line(RUNNING), 'en', CLOSING);
  const on = { note: [], stop: 'No live times', unplaced: UNPLACED };
  assert.deepEqual(await offlineAt(Date.parse('2026-10-08T12:00:00+08:00')), { ...on, summary: 'Runs until 23:00' });
  const closed = await offlineAt(Date.parse('2026-10-08T23:10:00+08:00'));
  assert.deepEqual([closed.note, closed.stop], [['No live times', BACK], 'No live times']);
  await page(line({ offHours: [{ from: new Date(CLOSING).toISOString(), until: MORNING }, ...TOMORROW] }));
  assert.deepEqual((await offlineAt(NIGHT + 60_000)).note, ['Stopped for today', BACK], 'read since it closed');
  assert.deepEqual((await offlineAt(Date.parse('2026-10-08T23:10:00+08:00'))).note, ['No live times', BACK], 'not read since this closing');
});
