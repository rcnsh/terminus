import test from 'node:test';
import assert from 'node:assert/strict';

import { GRAPH, GRAPH_PUBLIC } from '../src/answer/graph.ts';
import { boardAt, indexGraph } from '../src/answer/resolve.ts';
import { startsOf } from '../src/answer/starts.ts';
import { withLang } from '../src/i18n.ts';

const at = (date, time) => Date.parse(`${date}T${time}:00+08:00`);
const WED = '2026-10-07';

function shown(stop, nowMs, { graph = GRAPH, arrivals = [], available = true } = {}) {
  const sa = { code: stop, arrivals, fetchedAt: nowMs, stale: false, available };
  const board = boardAt(graph, indexGraph(graph), stop, sa, nowMs, { stopped: true });
  const starts = startsOf(board, nowMs, available);
  const wordsAt = (ms) => starts.words.findLast(({ from }) => Date.parse(from) <= ms);
  const listAt = (ms) => {
    const { title, days } = wordsAt(ms);
    const rows = board.filter((r) => !r.running && (r.resumesAt === null || Date.parse(r.resumesAt) > ms));
    const dayOf = (r) => days.find(({ until }) => until === null || (r.resumesAt && r.resumesAt < until)).label;
    const time = (r) => new Date(Date.parse(r.resumesAt) + 8 * 3600_000).toISOString().slice(11, 16);
    return { title, rows: rows.map((r) => `${dayOf(r)} ${time(r)} ${r.svc}`) };
  };
  return { board, starts, listAt, running: board.filter((r) => r.running).map((r) => r.svc) };
}

test('a stop with every service running has no start times to list', () => {
  assert.equal(shown('UTOWN', at(WED, '12:00')).starts, null);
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
});

test('the words are in Chinese when asked for', () => {
  const now = at(WED, '20:00');
  const { starts } = withLang('zh', () => shown('UTOWN', now));
  assert.equal(starts.heading, '开始运营');
  assert.deepEqual(
    starts.words.slice(0, 2).map(({ title, days }) => [title, days.map((d) => d.label)]),
    [
      ['3 条线路今天已停运', ['明天']],
      ['3 条线路稍后开始运营', ['今天']],
    ],
  );
});

test('a service that stops here in two directions is counted once', () => {
  const now = at('2026-10-08', '03:00');
  const { listAt, board } = shown('16009', now, { graph: GRAPH_PUBLIC });
  assert.equal(board.length, 7);
  assert.equal(listAt(now).title, '5 services start later');
});
