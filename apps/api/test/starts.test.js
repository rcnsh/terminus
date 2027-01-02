import test from 'node:test';
import assert from 'node:assert/strict';

import { mergeFeeds } from '../src/answer/answer.ts';
import { GRAPH, GRAPH_PUBLIC } from '../src/answer/graph.ts';
import { offHours } from '../src/answer/hours.ts';
import { boardAt, indexGraph, offHoursAfter } from '../src/answer/resolve.ts';
import { startsOf } from '../src/answer/starts.ts';
import { withLang } from '../src/i18n.ts';

const at = (date, time) => Date.parse(`${date}T${time}:00+08:00`);
const WED = '2026-10-07';

function shown(stop, nowMs, { graph = GRAPH, arrivals = [], available = true, ...more } = {}) {
  const sa = { code: stop, arrivals, fetchedAt: nowMs, stale: false, available, ...more };
  const board = boardAt(graph, indexGraph(graph), stop, sa, nowMs, { stopped: true });
  const starts = startsOf(board, nowMs, sa);
  const wordsAt = (ms) => starts.words.findLast(({ from }) => Date.parse(from) <= ms);
  const offAt = (r, ms) => r.offHours.findLast(({ from }) => Date.parse(from) <= ms);
  const listAt = (ms) => {
    const { title, days } = wordsAt(ms);
    const rows = board
      .filter((r) => offAt(r, ms) && !(Date.parse(offAt(r, ms).until) <= ms))
      .map((r) => ({ ...r, resumesAt: offAt(r, ms).until }))
      .sort((a, b) => Date.parse(a.resumesAt) - Date.parse(b.resumesAt));
    const dayOf = (r) => days.find(({ until }) => until === null || (r.resumesAt && r.resumesAt < until)).label;
    const time = (r) => new Date(Date.parse(r.resumesAt) + 8 * 3600_000).toISOString().slice(11, 16);
    return { title, rows: rows.map((r) => `${dayOf(r)} ${time(r)} ${r.svc}`) };
  };
  return { board, starts, listAt, running: board.filter((r) => r.running).map((r) => r.svc) };
}

test('a stop with every service running has no start times to list yet, and none at all when no hours are known', () => {
  const now = at(WED, '12:00');
  assert.deepEqual(shown('UTOWN', now).listAt(now), { title: '', rows: [] });
  assert.equal(shown('UTOWN', now, { graph: { ...GRAPH, serviceHours: {} } }).starts, null);
});

test('a reply from noon lists each service once it closes, without saying that it has finished', () => {
  const { listAt } = shown('UTOWN', at(WED, '12:00'));
  assert.deepEqual(listAt(at(WED, '17:24')).rows, []);
  assert.deepEqual(listAt(at(WED, '17:25')), { title: '1 service starts later', rows: ['Tomorrow 08:20 P'] });
  const night = { title: '5 services start later', rows: ['07:15 D1', '07:15 D2', '07:40 R1', '08:20 P', '08:20 R2'] };
  assert.deepEqual(listAt(at(WED, '23:00')), { ...night, rows: night.rows.map((r) => `Tomorrow ${r}`) });
  assert.deepEqual(listAt(at('2026-10-08', '00:00')), { ...night, rows: night.rows.map((r) => `Today ${r}`) });
  assert.deepEqual(listAt(at('2026-10-08', '12:00')), { title: '', rows: [] });
});

test('a reply kept for more than a day lists the services again when they close the next evening', () => {
  const { listAt } = shown('UTOWN', at(WED, '20:00'));
  assert.equal(listAt(at(WED, '22:00')).title, '3 services finished for today');
  assert.equal(listAt(at(WED, '23:00')).title, '5 services start later', 'two of them closed after this was read');
  assert.deepEqual(listAt(at('2026-10-08', '23:30')), {
    title: '5 services start later',
    rows: ['Tomorrow 09:00 D2', 'Tomorrow 09:10 D1', 'Monday 07:40 R1', 'Monday 08:20 P', 'Monday 08:20 R2'],
  });
});

test('a reply from before a weekend or a holiday shows the right day for a service that closes later', () => {
  const friday = shown('UTOWN', at('2026-10-09', '12:00'));
  assert.deepEqual(friday.listAt(at('2026-10-09', '23:10')).rows, [
    'Tomorrow 07:15 D2',
    'Tomorrow 07:20 D1',
    'Monday 07:40 R1',
    'Monday 08:20 P',
    'Monday 08:20 R2',
  ]);
  const saturday = shown('YIH', at('2026-10-10', '12:00'));
  assert.ok(saturday.listAt(at('2026-10-10', '19:04')).rows.includes('Monday 07:04 K'));
  assert.ok(saturday.listAt(at('2026-10-10', '23:10')).rows.includes('Tomorrow 09:10 D1'), 'Sunday hours');
  const beforeDeepavali = shown('YIH', at('2026-11-08', '12:00'));
  assert.ok(beforeDeepavali.listAt(at('2026-11-08', '23:10')).rows.includes('Tomorrow 09:10 D1'), 'a Monday with Sunday hours');
});

test('a service with a bus still due after closing is listed a minute after its last one', () => {
  const now = at(WED, '22:58');
  const arrivals = [
    { svc: 'D2', etaS: 60, crowd: null, plate: 'PD2', berth: null },
    { svc: 'D2', etaS: 600, crowd: null, plate: 'PD3', berth: null },
  ];
  const { listAt, board } = shown('UTOWN', now, { arrivals });
  assert.ok(!listAt(at(WED, '23:08')).rows.some((r) => r.endsWith('D2')));
  assert.equal(listAt(at(WED, '23:08')).title, '4 services start later');
  assert.ok(listAt(at(WED, '23:09')).rows.includes('Tomorrow 07:15 D2'));
  assert.deepEqual(board.find((r) => r.svc === 'D2').offHours[1], {
    from: '2026-10-08T15:00:00.000Z',
    until: '2026-10-09T01:00:00.000Z',
  });
});

test('a short service read before it starts, with its only buses already due, closes once, after the last of them', () => {
  const due = [420, 1_080].map((etaS) => ({ svc: '188e', etaS, crowd: null, plate: null, berth: null, scheduled: true }));
  const { board } = shown('16139', at(WED, '08:00'), { graph: GRAPH_PUBLIC, arrivals: due });
  assert.deepEqual(
    [board.find((r) => r.svc === '188e').running, board.find((r) => r.svc === '188e').offHours],
    [
      true,
      [
        { from: '2026-10-07T00:19:00.000Z', until: '2026-10-08T00:05:00.000Z' },
        { from: '2026-10-08T00:18:00.000Z', until: '2026-10-12T00:05:00.000Z' },
      ],
    ],
  );
});

test('at every minute from a Friday to a Tuesday after a holiday, no service’s closed hours end before they begin, overlap or come before its last bus', () => {
  const graphs = [GRAPH, GRAPH_PUBLIC].flatMap((graph) => Object.keys(graph.serviceHours).map((svc) => [graph, svc]));
  const alike = new Map(graphs.map(([graph, svc]) => [JSON.stringify(graph.serviceHours[svc]), [graph, svc]]));
  const start = at('2026-11-06', '00:00');
  const wrong = [];
  for (const [graph, svc] of alike.values())
    for (let now = start; now < start + 5 * 86_400_000; now += 60_000)
      for (const lastEtaS of [undefined, 0, 1_080]) {
        const hours = lastEtaS === undefined ? offHours(graph, svc, now, 3) : offHoursAfter(graph, svc, now, lastEtaS);
        const times = hours.flatMap(({ from, until }) => [Date.parse(from), Date.parse(until)]);
        const isInOrder = times.every((time, i) => i === 0 || time > times[i - 1]);
        const isAfterItsBus = lastEtaS === undefined || times[0] > now + lastEtaS * 1000;
        if (!isInOrder || !isAfterItsBus || hours.length !== (lastEtaS === undefined ? 3 : 2))
          wrong.push([svc, new Date(now).toISOString(), lastEtaS, hours]);
      }
  assert.deepEqual(wrong.slice(0, 3), []);
});

test('a board asked for without its stopped services has neither their words nor their hours', () => {
  const now = at(WED, '20:00');
  const sa = { code: 'UTOWN', arrivals: [], fetchedAt: now, stale: false, available: true };
  const board = boardAt(GRAPH, indexGraph(GRAPH), 'UTOWN', sa, now);
  assert.ok(board.length > 0 && board.every((r) => !('offHours' in r)));
  assert.equal(startsOf(board, now, sa), null);
});

test('in the evening the finished services are counted, and listed by when they start', () => {
  const now = at(WED, '20:00');
  const { listAt, running, starts } = shown('UTOWN', now);
  assert.deepEqual(running, ['D1', 'D2']);
  assert.equal(starts.heading, 'Service starts');
  assert.deepEqual(listAt(now), {
    title: '3 services finished for today',
    rows: ['Tomorrow 07:40 R1', 'Tomorrow 08:20 P', 'Tomorrow 08:20 R2'],
  });
});

test('after hours each of the 11 services at UTown, Museum and Raffles Hall has one start time', () => {
  const now = at(WED, '23:50');
  assert.deepEqual(shown('UTOWN', now).listAt(now), {
    title: '5 services finished for today',
    rows: ['Tomorrow 07:15 D1', 'Tomorrow 07:15 D2', 'Tomorrow 07:40 R1', 'Tomorrow 08:20 P', 'Tomorrow 08:20 R2'],
  });
  assert.deepEqual(shown('MUSEUM', now).listAt(now), {
    title: '5 services finished for today',
    rows: ['Tomorrow 07:04 K', 'Tomorrow 07:15 A2', 'Tomorrow 07:15 D1', 'Tomorrow 07:15 D2', 'Tomorrow 07:40 R1'],
  });
  assert.deepEqual(shown('RAFFLES', now).listAt(now), { title: '1 service finished for today', rows: ['Tomorrow 08:20 R2'] });
});

test('at midnight the same reply says Today and start later', () => {
  const { listAt } = shown('UTOWN', at(WED, '23:50'));
  assert.equal(listAt(at(WED, '23:59')).rows[0], 'Tomorrow 07:15 D1');
  assert.deepEqual(listAt(at('2026-10-08', '00:00')), {
    title: '5 services start later',
    rows: ['Today 07:15 D1', 'Today 07:15 D2', 'Today 07:40 R1', 'Today 08:20 P', 'Today 08:20 R2'],
  });
});

test('in the morning the same reply drops each service at its start', () => {
  const { listAt } = shown('UTOWN', at(WED, '23:50'));
  assert.deepEqual(listAt(at('2026-10-08', '07:20')), {
    title: '3 services start later',
    rows: ['Today 07:40 R1', 'Today 08:20 P', 'Today 08:20 R2'],
  });
  assert.deepEqual(listAt(at('2026-10-08', '08:20')), { title: '', rows: [] });
});

test('a service that skips the weekend or a holiday shows the day it is back', () => {
  const friday = at('2026-10-09', '23:50');
  assert.deepEqual(shown('UTOWN', friday).listAt(friday).rows, [
    'Tomorrow 07:15 D2',
    'Tomorrow 07:20 D1',
    'Monday 07:40 R1',
    'Monday 08:20 P',
    'Monday 08:20 R2',
  ]);
  const saturday = at('2026-10-10', '20:00');
  assert.deepEqual(shown('MUSEUM', saturday).listAt(saturday), {
    title: '2 services not running now',
    rows: ['Monday 07:04 K', 'Monday 07:40 R1'],
  });
  const sunday = at('2026-10-11', '12:00');
  assert.deepEqual(shown('UTOWN', sunday).listAt(sunday), {
    title: '3 services not running today',
    rows: ['Tomorrow 07:40 R1', 'Tomorrow 08:20 P', 'Tomorrow 08:20 R2'],
  });
  const beforeChristmas = at('2026-12-24', '23:50');
  assert.deepEqual(shown('UTOWN', beforeChristmas).listAt(beforeChristmas).rows, [
    'Tomorrow 09:00 D2',
    'Tomorrow 09:10 D1',
    'Monday 07:40 R1',
    'Monday 08:20 P',
    'Monday 08:20 R2',
  ]);
});

test('a later midnight in the same reply moves the day again', () => {
  const { listAt } = shown('RAFFLES', at('2026-10-09', '23:50'));
  assert.deepEqual(listAt(at('2026-10-10', '12:00')), { title: '1 service not running today', rows: ['Monday 08:20 R2'] });
  assert.deepEqual(listAt(at('2026-10-11', '12:00')).rows, ['Tomorrow 08:20 R2']);
  assert.deepEqual(listAt(at('2026-10-12', '06:00')), { title: '1 service starts later', rows: ['Today 08:20 R2'] });
});

test('the last bus still on its way keeps its service running after hours', () => {
  const now = at(WED, '23:02');
  const arrivals = [{ svc: 'D2', etaS: 240, crowd: null, plate: 'PD2', berth: null }];
  const { running, listAt } = shown('UTOWN', now, { arrivals });
  assert.deepEqual(running, ['D2']);
  assert.equal(listAt(now).title, '4 services finished for today');
});

test('with the feed down nothing is said to have finished, and a running service has no time', () => {
  const evening = at(WED, '20:00');
  const { board, listAt } = shown('UTOWN', evening, { available: false });
  assert.deepEqual(
    board.filter((r) => r.running).map((r) => [r.svc, r.quality, r.etaS]),
    [
      ['D1', 'unknown', null],
      ['D2', 'unknown', null],
    ],
  );
  assert.equal(listAt(evening).title, '3 services start later');
  const night = at(WED, '23:50');
  assert.deepEqual(shown('UTOWN', night, { available: false }).listAt(night).title, '5 services start later');
});

const feed = (sa) => ({ code: 'IT', arrivals: [], stale: false, ...sa });
const shownAtIT = (nowMs, shuttle, pub) => {
  const merged = mergeFeeds('IT', nowMs, shuttle && feed({ fetchedAt: nowMs, ...shuttle }), pub && feed({ fetchedAt: nowMs, ...pub }));
  return shown('IT', nowMs, { graph: GRAPH_PUBLIC, ...merged });
};
const UP = { available: true };
const DOWN = { available: false };

test('with one feed down, services from it are not said to have finished, and the card says some live data is missing', () => {
  const late = at(WED, '23:58');
  const stoppedBy = (paid) => shownAtIT(late, UP, UP).board.filter((r) => !r.running && Boolean(r.paid) === paid).length;
  assert.ok(stoppedBy(true) && stoppedBy(false), 'both feeds have a service outside its hours');
  const said = (shuttle, pub) => {
    const { starts, listAt } = shownAtIT(late, shuttle, pub);
    return [listAt(late).title.replace(/^\d+ /, ''), starts.note];
  };
  assert.deepEqual(said(UP, UP), ['services finished for today', undefined]);
  assert.deepEqual(said(DOWN, UP), ['services start later', 'No live data for some services']);
  assert.deepEqual(said(null, UP), ['services start later', 'No live data for some services']);
  assert.deepEqual(said(UP, DOWN), ['services start later', 'No live data for some services']);
  assert.deepEqual(said(DOWN, DOWN), ['services start later', undefined]);
});

test('a title that only counts services from the feed that answered is unchanged by the other one', () => {
  const noon = at(WED, '12:00');
  const { board, starts, listAt } = shownAtIT(noon, DOWN, UP);
  assert.ok(board.filter((r) => !r.running).every((r) => r.paid && r.quality === 'ended'));
  assert.ok(board.some((r) => r.running && !r.paid && r.quality === 'unknown'));
  assert.equal(listAt(noon).title, '3 services not running now');
  assert.equal(starts.note, undefined);
});

test('a service whose times could not be read is not said to have finished', () => {
  const now = at(WED, '23:30');
  const { board, starts, listAt } = shown('UTOWN', now, { unread: ['D2'] });
  assert.equal(listAt(now).title, '5 services start later');
  assert.equal(starts.note, 'No live data for some services');
  assert.deepEqual(
    board.filter((r) => r.quality === 'unknown').map((r) => r.svc),
    ['D2'],
  );
  const evening = at(WED, '20:00');
  assert.equal(shown('UTOWN', evening, { unread: ['D2'] }).listAt(evening).title, '3 services finished for today');
});

const ago = (nowMs, s) => nowMs - s * 1_000;
const qualityOf = ({ board }, svc) => board.find((r) => r.svc === svc && !r.running)?.quality;
const NOTE = 'No live data for some services';

test('in an outage across closing time, a reply read before closing does not say the service has finished', () => {
  for (const [time, readS] of [
    ['23:03', 300],
    ['23:04', 241],
    ['23:00', 20],
  ]) {
    const now = at(WED, time);
    const said = shown('UTOWN', now, { fetchedAt: ago(now, readS), stale: true, failing: true });
    assert.deepEqual([qualityOf(said, 'D1'), qualityOf(said, 'R1')], ['unknown', 'ended'], time);
    assert.equal(said.listAt(now).title, '5 services start later', time);
    assert.equal(said.starts.note, NOTE, time);
  }
});

test('just after closing, a reply read before it claims nothing, fresh or slow to refresh, and does not say live data is missing', () => {
  const closes = at(WED, '23:00');
  for (const [s, more] of [
    [0, {}],
    [14, {}],
    [20, { stale: true }],
    [60, { stale: true }],
  ]) {
    const now = closes + s * 1_000;
    const said = shown('UTOWN', now, { fetchedAt: closes - 1, ...more });
    assert.deepEqual([qualityOf(said, 'D1'), qualityOf(said, 'R1')], ['unknown', 'ended'], `${s} s after closing`);
    assert.equal(said.listAt(now).title, '5 services start later');
    assert.equal(said.starts.note, undefined);
    const since = shown('UTOWN', now, { fetchedAt: closes, ...more });
    assert.ok(since.board.every((r) => r.quality === 'ended'));
    assert.equal(since.listAt(now).title, '5 services finished for today');
  }
});

test('a stale reply read after closing still says the service has finished', () => {
  const now = at(WED, '23:05');
  for (const readS of [300, 299, 60]) {
    const said = shown('UTOWN', now, { fetchedAt: ago(now, readS), stale: true, failing: true });
    assert.ok(said.board.every((r) => r.quality === 'ended'));
    assert.equal(said.listAt(now).title, '5 services finished for today');
    assert.equal(said.starts.note, undefined);
  }
});

test('a service that closes after midnight is judged by that closing time', () => {
  const now = at('2026-10-08', '01:03');
  const { servingStop } = indexGraph(GRAPH_PUBLIC);
  const [code] = [...servingStop].find(([, svcs]) => svcs.includes('33/1') && !svcs.includes('33/2'));
  const said = (readS) => shown(code, now, { graph: GRAPH_PUBLIC, fetchedAt: ago(now, readS), stale: true, failing: true });
  const before = said(240);
  const after = said(120);
  assert.deepEqual([qualityOf(before, '33'), before.starts.note], ['unknown', NOTE]);
  assert.deepEqual([qualityOf(after, '33'), after.starts.note], ['ended', undefined]);
  assert.ok(before.board.filter((r) => r.svc !== '33' && !r.running).every((r) => r.quality === 'ended'));
});

test('a service that does not run today has nothing left to come, whatever the age of the reply', () => {
  const sunday = at('2026-10-11', '12:00');
  const said = shown('UTOWN', sunday, { fetchedAt: ago(sunday, 300), stale: true, failing: true });
  assert.equal(qualityOf(said, 'R1'), 'ended');
  assert.equal(said.listAt(sunday).title, '3 services not running today');
  assert.equal(said.starts.note, undefined);
});

test('with one of two feeds failing across closing time, only its services are in doubt', () => {
  const now = at(WED, '23:03');
  const old = { available: true, stale: true, failing: true, fetchedAt: ago(now, 240) };
  const { board, starts } = shownAtIT(now, old, UP);
  const doubted = board.filter((r) => r.quality === 'unknown');
  assert.ok(doubted.length && doubted.every((r) => !r.paid));
  assert.equal(starts.note, NOTE);
  assert.ok(shownAtIT(now, UP, UP).board.every((r) => r.quality !== 'unknown'));
});

test('two directions of one public service that stop at different times are told apart', () => {
  const now = at(WED, '23:30');
  const { board, listAt } = shown('16009', now, { graph: GRAPH_PUBLIC });
  assert.deepEqual(
    board.filter((r) => r.svc === '151').map((r) => r.running),
    [true, false],
  );
  assert.ok(listAt(now).rows.includes('Tomorrow 06:15 151'));
});

test('a service with no start in sight says so instead of a day', () => {
  const never = { ...GRAPH, serviceHours: { ...GRAPH.serviceHours, R2: { weekday: null, saturday: null, sunday: null } } };
  const { starts } = shown('RAFFLES', at(WED, '12:00'), { graph: never });
  assert.deepEqual(starts.words[0].days, [{ label: 'No service this week', until: null }]);
  assert.equal(shown('UTOWN', at(WED, '23:50'), { graph: never }).board.at(-1).svc, 'R2', 'and is listed last');
});

test('the words are in Chinese when asked for', () => {
  const now = at(WED, '20:00');
  const { starts } = withLang('zh', () => shown('UTOWN', now));
  assert.equal(starts.heading, '开始运营');
  assert.deepEqual(
    starts.words.slice(0, 3).map(({ title, days }) => [title, days.map((d) => d.label)]),
    [
      ['3 条线路今天已停运', ['明天']],
      ['5 条线路稍后开始运营', ['明天']],
      ['5 条线路稍后开始运营', ['今天']],
    ],
  );
});

test('a service that stops here in two directions is counted once', () => {
  const now = at('2026-10-08', '03:00');
  const { listAt, board } = shown('16009', now, { graph: GRAPH_PUBLIC });
  assert.equal(board.length, 7);
  assert.equal(listAt(now).title, '5 services start later');
});
