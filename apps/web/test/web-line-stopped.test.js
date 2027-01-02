import test from 'node:test';
import assert from 'node:assert/strict';
import { $, drawn, fakePlace, openApp, setNow } from './_app.mjs';
import { CAMPUS } from './_campus.mjs';
import { useLang } from './_web.mjs';

const NIGHT = Date.parse('2026-10-07T23:05:00+08:00');
const MORNING = '2026-10-07T23:15:00.000Z';
const NONE_OUT = { out: 0, outText: 'None out', stale: false };
const text = (selector) => [...($(`#tab-buses ${selector}`)?.querySelectorAll('span') ?? [])].map((x) => x.textContent);

const row = (quality, more) => ({ svc: 'D1', etaS: null, quality, later: [], towards: [], running: false, stopped: 'ended', ...more });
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

async function page(reply, lang = 'en') {
  setNow(NIGHT);
  const app = await openApp({ hash: '#buses/line/D1/YIH', place: fakePlace({ state: 'denied' }), lang });
  await app.asked.find((x) => x.path === '/api/campus')?.answer(CAMPUS);
  const went = [];
  Element.prototype.scrollIntoView = function () {
    went.push(this.className);
  };
  window.scrollTo = ({ top }) => went.push(top);
  await app.asked.find((x) => x.path === '/api/line').answer(reply);
  await drawn();
  return {
    went,
    note: text('.bt-stopped-note'),
    stop: $('#tab-buses .bt-yours')?.querySelector('.bt-big').textContent ?? null,
    summary: $('#tab-buses .bt-summary')?.textContent ?? null,
    unplaced: $('#tab-buses .bt-note')?.textContent ?? null,
  };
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
