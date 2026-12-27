import test from 'node:test';
import assert from 'node:assert/strict';

import { cardFor, headingOf, remindAtOf, titleOf } from '../src/answer/card.ts';
import { dayLine } from '../src/timetable/day.ts';
import { etaText } from '../src/answer/format.ts';
import { thenText, towardsText } from '../src/answer/resolve.ts';
import { DUE_MS } from '../src/answer/phase.ts';
import { m, withLang } from '../src/i18n.ts';
import { clockMin } from '../src/clock.ts';

const load = async (name) => {
  const { default: fixture } = await import(`../../../fixtures/answers/${name}.json`, { with: { type: 'json' } });
  const { card: _card, refreshAt: _r, ...answer } = fixture;
  return answer;
};
const zh = (fn) => withLang('zh', fn);

test('a board row says its time in words, with "~" for a timetable time', () => {
  assert.equal(etaText(240, 'live'), '4 min');
  assert.equal(etaText(360, 'scheduled'), '~6 min');
  assert.equal(etaText(240, 'stale'), '~4 min', 'an old live time, counted down since, is a guess as on the card');
  assert.equal(etaText(20, 'live'), 'now');
  assert.equal(etaText(20, 'scheduled'), '~1 min', 'an estimate is never "now", which would pass for a bus at the stop');
  assert.equal(
    zh(() => etaText(360, 'scheduled')),
    '约 6 分钟',
  );
});

test('"then" names up to two later buses, each timetable one marked', () => {
  assert.equal(thenText([]), null);
  assert.equal(thenText([{ etaS: 720, quality: 'live' }]), 'then 12 min');
  const later = [
    { etaS: 720, quality: 'live' },
    { etaS: 1200, quality: 'scheduled' },
    { etaS: 1500, quality: 'live' },
    { etaS: 2400, quality: 'live' },
  ];
  assert.equal(thenText(later), 'then 12, ~20 min');
  assert.equal(
    zh(() => thenText(later)),
    '之后 12、约 20 分钟',
  );
  assert.equal(thenText([{ etaS: 720, quality: 'stale' }]), 'then ~12 min', 'an old reading is a guess too');
  assert.equal(thenText([{ etaS: 10, quality: 'live' }]), 'then 1 min', 'never "0": a bus under a minute away is still a minute');
});

test('"to" says where the service goes: the next stop, then its end, or that it ends here', () => {
  assert.equal(towardsText(['Central Library', 'Kent Vale']), 'to Central Library, Kent Vale');
  assert.equal(towardsText(['COM 3']), 'to COM 3');
  assert.equal(towardsText([]), 'Ends here');
  assert.equal(
    zh(() => towardsText(['Central Library', 'Kent Vale'])),
    '经 Central Library，开往 Kent Vale',
  );
  assert.equal(
    zh(() => towardsText(['COM 3'])),
    '开往 COM 3',
  );
  assert.equal(
    zh(() => towardsText([])),
    '本站为终点站',
  );
});

test('an estimated leave time gets one estimate label even when the whole journey is scheduled', async () => {
  const scheduled = cardFor(await load('holiday-class'));
  assert.equal(scheduled.quality, 'Estimated time');
  assert.equal(scheduled.estimate, null);
  const planned = cardFor(await load('class-bus'));
  assert.equal(planned.quality, null);
  assert.equal(planned.estimate, 'Estimated');
});

test('the card title is the departure as a clock time, marked when it is an estimate', async () => {
  const place = await load('place');
  assert.equal(titleOf(place, false), 'A1 · 09:09');
  assert.equal(titleOf(place, true), 'A1 · 9:09 AM');
  assert.equal(titleOf({ ...place, quality: 'scheduled' }, false), 'A1 · ~09:09');
  assert.equal(
    zh(() => titleOf({ ...place, quality: 'scheduled' }, false)),
    'A1 · 约 09:09',
  );
  assert.equal(titleOf({ ...place, quality: 'stale' }, false), 'A1 · ~09:09', 'an old reading aged to now is no more exact than a guess');
  assert.equal(titleOf(await load('class-walk'), false), 'Walk · 3 min', 'no time to count down to: the label as it is');
  assert.equal(titleOf({ ...place, quality: 'unknown' }, false), place.label);
  assert.equal(titleOf(await load('free'), false), 'No classes today');
});

test("the card's crowd word is the headline bus's, not the first of its service on the board", async () => {
  const a = await load('class-bus');
  const answer = { ...a, arrivals: [{ svc: 'R2', etaS: 60, crowd: 'high', plate: null, berth: null }, ...a.arrivals] };
  const card = cardFor(answer, false, { key: null, phase: 'idle' }, null, Date.parse(a.asOf));
  assert.equal(
    card.crowd,
    'Crowding: medium',
    "the headline R2 in 6 min's crowding, not the packed one pulling in that the walk can't catch",
  );
  assert.equal(cardFor(a, false, { key: null, phase: 'idle' }, null, Date.parse(a.asOf)).crowd, 'Crowding: medium');
});

test('the heading above the card says why you are going', async () => {
  assert.equal(headingOf(await load('class-bus')), 'Next class · GEA1000 @ UTown');
  assert.equal(headingOf(await load('place')), 'Going to KR MRT');
  assert.equal(headingOf(await load('evening-home')), 'Heading home');
  const gap = { ...(await load('evening-home')), dest: { to: 'PGP', label: 'Home', why: 'gap-home' } };
  assert.equal(headingOf(gap), 'Long gap · Home');
  assert.equal(
    zh(() => headingOf({ ...gap, dest: { ...gap.dest, label: '家' } })),
    '空档较长 · 回家',
  );
  assert.equal(headingOf(await load('riding-there')), 'GEA1000 @ UTown', 'in the class, it is not the next one');
  assert.equal(headingOf(await load('arrived')), 'COM 3');
  assert.equal(headingOf(await load('home')), 'Home');
  assert.equal(headingOf(await load('free')), null);
  assert.equal(headingOf(await load('nearby-list')), null);
});

test('the reminder goes five minutes before the leave-by, only for a class with reminders on', async () => {
  const cls = await load('class-bus');
  const card = cardFor(cls);
  assert.equal(Date.parse(card.remindAt), Date.parse(cls.leave.at) - DUE_MS);
  assert.equal(card.remindAt, '2026-08-27T01:31:40Z');
  assert.equal(remindAtOf(cls, 'class', { key: 'k', phase: 'idle', remind: false }), null, 'reminders off');
  assert.equal(remindAtOf(cls, 'class', { key: 'k', phase: 'heading' }), null, 'already on the way');
  assert.equal(remindAtOf(cls, 'class', { key: 'k', phase: 'due' }), card.remindAt, 'still due');
  assert.equal(remindAtOf({ ...cls, leave: null }, 'class', { key: null, phase: 'idle' }), null, 'no leave-by');
  assert.equal(cardFor(await load('place')).remindAt, null, 'a favourite is not a class');
  assert.equal(cardFor(await load('class-started')).remindAt, null, 'the class has started');
  assert.ok(cardFor(await load('class-walk')).remindAt, 'on foot to a class there is still a time to leave by');
});

test('the journey comes worded: its title, the lines under each step, the backup and a one-liner', async () => {
  const j = cardFor(await load('class-bus')).journey;
  assert.equal(j.title, 'To GEA1000 @ UTown · starts 10:00');
  assert.equal(j.place, 'GEA1000');
  assert.equal(j.byText, 'by ~09:36');
  assert.equal(j.walkText, '5 min walk');
  assert.equal(j.rideText, '10 min ride');
  assert.equal(j.walkEndText, null);
  assert.equal(j.arriveText, 'Arrive ~09:51 · 9 min early');
  assert.equal(j.arriveWhere, 'at UTown');
  assert.equal(j.backupText, 'Or go now: R2 at 09:06 from PGP');
  assert.equal(j.summary, 'arrive ~09:51 · R2 ~09:42 at PGP');

  const zj = zh(async () => cardFor(await load('class-bus')).journey);
  const z = await zj;
  assert.equal(z.title, '去 GEA1000 @ UTown · 10:00 开始');
  assert.equal(z.backupText, '或现在走：在 PGP 搭 09:06 的 R2');

  const trip = cardFor(await load('place')).journey;
  assert.equal(trip.title, 'To KR MRT');
  assert.equal(trip.backupText, 'Or D2 at 09:14 from PGP', 'a trip: the other bus is just another way');
  assert.equal(trip.arriveText, 'Arrive 09:10');
  assert.equal(trip.summary, 'Walk to PGP · A1 09:09');
  const waiting = cardFor(await load('place'), false, { key: 'mrt', phase: 'waiting' }).journey;
  assert.equal(waiting.byText, null);
  assert.equal(waiting.walkText, null);
  assert.equal(waiting.summary, 'A1 09:09 at PGP', 'at the stop: no walk, no "by", and the bus there');

  const foot = cardFor(await load('class-walk')).journey;
  assert.equal(foot.rideText, null);
  assert.equal(foot.walkText, '3 min walk');
  assert.equal(foot.backupText, 'D1 would be 13 min', 'on foot: the walk, and the bus it beats');
  assert.equal(foot.summary, 'arrive 09:57 · 3 min walk · D1 would be 13 min');
});

test('a bus off across the road says so under the ride', async () => {
  const answer = await load('place');
  const j = cardFor({ ...answer, leave: { ...answer.leave, off: 'Opp NUSS' } }).journey;
  assert.equal(j.rideText, `${j.ride} ride · off at Opp NUSS`);
});

test("a Today row's second line: the leave-by and how, the bus you're on, or nothing once done", () => {
  const base = {
    kind: 'class',
    key: 'k',
    label: 'CS2030',
    title: 'CS2030',
    line: null,
    status: 'next',
    from: 'PGP',
    fromName: "Prince George's Park",
    to: 'COM3',
    toName: 'COM 3',
    startsAt: '2026-08-27T02:00:00Z',
    endsAt: null,
    removable: true,
  };
  const leave = { at: '2026-08-27T01:38:00Z', estimated: true, svc: 'D2', stop: 'PGP', board: '2026-08-27T01:41:00Z', arrive: null };
  assert.equal(dayLine({ ...base, leave }, false), 'Leave by ~09:38 · D2 from PGP');
  assert.equal(dayLine({ ...base, leave: { ...leave, estimated: false } }, true), 'Leave by 9:38 AM · D2 from PGP');
  assert.equal(dayLine({ ...base, leave: { ...leave, stop: null } }, false), "Leave by ~09:38 · D2 from Prince George's Park");
  assert.equal(dayLine({ ...base, leave: { ...leave, svc: null, stop: null, board: null } }, false), 'Leave by ~09:38 · walk');
  assert.equal(
    dayLine({ ...base, leave, timing: { status: 'late', text: '~5 min late', classAt: base.startsAt, reachAt: base.startsAt } }, false),
    'Leave by ~09:38 · D2 from PGP · ~5 min late',
  );
  assert.equal(
    dayLine({ ...base, onBus: { svc: 'D2', off: 'UTown', arrive: '2026-08-27T01:52:00Z' } }, false),
    'On the D2 · off at UTown · arrive 09:52',
  );
  assert.equal(
    dayLine({ ...base, onBus: { svc: 'D2', off: 'UTown', arrive: '2026-08-27T01:52:00Z', estimated: true } }, false),
    'On the D2 · off at UTown · arrive ~09:52',
  );
  assert.equal(dayLine({ ...base, status: 'done', leave }, false), null, 'done: nothing under it');
  assert.equal(dayLine(base, false), null, 'nothing to say yet');
  assert.equal(
    zh(() => dayLine({ ...base, leave }, false)),
    '约 09:38 前出发 · 在 PGP 搭 D2',
  );
});

test('the Today golden has its rows worded, and a finished one says nothing', async () => {
  const { default: day } = await import('../../../fixtures/answers/day.json', { with: { type: 'json' } });
  const first = day.items[0];
  assert.equal(first.title, 'GEA1000 @ UTown');
  assert.match(first.line, /^Leave by ~?\d{2}:\d{2} · R2 from PGP$/);
  const home = day.items.find((x) => x.kind === 'home');
  assert.equal(home.title, 'Home, from UTown');
  for (const it of day.items) if (it.status === 'done') assert.equal(it.line, null);
});

test('outside a trip the glance is a clock time, never a minute count that a menu bar would freeze', async () => {
  const place = await load('place');
  assert.equal(place.label, 'A1 · 9 min');
  assert.equal(cardFor(place).glance, 'A1 09:09');
  assert.equal(cardFor(place, true).glance, 'A1 9:09a');
  assert.equal(cardFor({ ...place, quality: 'scheduled' }).glance, 'A1 ~09:09');
  assert.equal(
    zh(() => cardFor({ ...place, quality: 'scheduled' }).glance),
    'A1 约 09:09',
  );
  assert.equal(cardFor({ ...place, quality: 'stale' }).glance, 'A1 ~09:09');
  assert.equal(cardFor(place).glance, cardFor(place).title.replace(' · ', ' '), 'the title without the separator');
  assert.equal(cardFor({ ...place, quality: 'unknown' }).glance, 'A1 9 min'.slice(0, 12), "with no time to give, the label's own words");
  assert.equal(cardFor(await load('class-walk')).glance, 'Walk 3 min');
  for (const name of ['class-bus', 'place', 'landmark', 'room', 'scheduled', 'evening-home'])
    assert.ok(cardFor(await load(name), true).glance.length <= 12, name);
});

test('the class card’s sooner bus says where to get off, when that isn’t the class’s own stop', async () => {
  const cls = await load('class-bus');
  const plain = cardFor(cls);
  assert.equal(plain.goNow, 'Or go now: R2 at 09:06 · arrive 09:15');
  assert.equal(plain.journey.backupText, 'Or go now: R2 at 09:06 from PGP');
  const off = { ...cls, bus: { ...cls.bus, off: 'Ventus', toStop: 'Ventus' } };
  const card = cardFor(off);
  assert.equal(
    card.goNow,
    'Or go now: R2 at 09:06, off at Ventus · arrive 09:15',
    "a bus stopping near the class's stop names where to get off",
  );
  assert.equal(card.journey.backupText, 'Or go now: R2 at 09:06 from PGP, off at Ventus');
  const z = zh(() => cardFor(off));
  assert.equal(z.goNow, '或现在走：09:06 的 R2，在 Ventus 下车 · 09:15 到达');
  assert.equal(z.journey.backupText, '或现在走：在 PGP 搭 09:06 的 R2，在 Ventus 下车');
  const change = {
    svc: 'D2',
    from: 'Kent Vale',
    fromCode: 'KV',
    stop: 'Kent Vale',
    stopCode: 'KV',
    board: null,
    reach: null,
    rideS: 300,
    estimated: false,
  };
  const twoBuses = cardFor({ ...off, bus: { ...off.bus, change } });
  assert.equal(
    twoBuses.goNow,
    'Or go now: R2 at 09:06 · arrive 09:15',
    'with a change, off is where the second bus drops you: not said of the first',
  );
  assert.equal(twoBuses.journey.backupText, 'Or go now: R2 at 09:06 from PGP');
});

const TRIP = '4:600:UTOWN';
const inPhase = (a, phase, h12 = false, more = {}) => cardFor(a, h12, { key: TRIP, phase, ...more });
const RIDE = {
  svc: 'D2',
  stop: 'PGP',
  board: '2026-08-27T02:30:00Z',
  arrive: '2026-08-27T02:36:00Z',
  stopCode: 'PGP',
  alightCode: 'UTOWN',
};

test('the glance of a trip marks an estimate and always fits, in both clocks and languages', async () => {
  const cls = await load('class-bus');
  const late = { ...cls, leave: { ...cls.leave, at: '2026-08-27T02:36:00Z', board: '2026-08-27T02:41:00Z' } };
  const riding = { ...(await load('riding')), quality: 'scheduled' };
  const glances = (h12) => [
    inPhase(late, 'due', h12).glance,
    inPhase(late, 'waiting', h12).glance,
    inPhase(late, 'missed', h12).glance,
    inPhase(riding, 'riding', h12, { rec: { kind: 'boarded', at: 0, boarded: RIDE } }).glance,
  ];
  assert.deepEqual(glances(false), ['Leave ~10:36', 'R2 ~10:41', 'R2 ~10:41', 'Off ~10:36']);
  assert.deepEqual(glances(true), ['By ~10:36a', 'R2 ~10:41a', 'R2 ~10:41a', 'Off ~10:36a']);
  assert.deepEqual(
    zh(() => glances(false)),
    ['约 10:36 出发', 'R2 约 10:41', 'R2 约 10:41', '约 10:36 下车'],
  );
  assert.deepEqual(
    zh(() => glances(true)),
    ['约上午10:36 出发', 'R2 约上午10:41', 'R2 约上午10:41', '约上午10:36 下车'],
  );
  const live = { ...late, leave: { ...late.leave, estimated: false } };
  assert.equal(inPhase(live, 'due').glance, 'Leave 10:36');
  assert.equal(inPhase(live, 'due', true).glance, 'Leave 10:36a');
  assert.equal(
    inPhase({ ...riding, quality: 'live' }, 'riding', false, { rec: { kind: 'boarded', at: 0, boarded: RIDE } }).glance,
    'Off 10:36',
  );
});

test('a leave-by on an old reading marks every time on the card, not only the title', async () => {
  const cls = await load('class-bus');
  const old = { ...cls, leave: { ...cls.leave, estimated: false, stale: true } };
  const due = inPhase(old, 'due');
  assert.equal(due.title, 'R2 · ~09:42');
  assert.equal(due.leaveBy, 'Leave by ~09:36');
  assert.equal(due.line, 'Leave by ~09:36 · R2 from PGP');
  assert.equal(due.glance, 'Leave ~09:36');
  assert.equal(due.catch, 'Catch the ~09:42 R2 at PGP');
  assert.equal(due.arrive, 'Arrive ~09:51 · 9 min early');
  assert.equal(due.journey.byText, 'by ~09:36');
  assert.equal(due.journey.bus.board, '~09:42');
  assert.equal(due.journey.live, false);
  assert.equal(due.estimate, null, 'an old reading is not an estimate from the gap between buses');
  const waiting = inPhase(old, 'waiting');
  assert.equal(waiting.leaveBy, 'R2 at ~09:42');
  assert.match(waiting.line, /^R2 ~09:42 at PGP · arrive ~09:51/);
  const change = {
    svc: 'P',
    from: 'Kent Vale',
    fromCode: 'KV',
    stop: 'Kent Vale',
    stopCode: 'KV',
    reach: '2026-08-27T01:45:00Z',
    board: '2026-08-27T01:47:00Z',
    rideS: 240,
    estimated: false,
  };
  assert.equal(inPhase({ ...old, leave: { ...old.leave, change } }, 'due').journey.change.bus.board, '~09:47');
  const row = { status: 'next', leave: old.leave, fromName: 'PGP' };
  assert.equal(dayLine(row, false), 'Leave by ~09:36 · R2 from PGP');
});

test('a public bus keeps its fare mark on the one-line card and at the stop', async () => {
  const cls = await load('class-bus');
  const paid = { ...cls, leave: { ...cls.leave, svc: '95', paid: true } };
  assert.equal(inPhase(paid, 'due').line, 'Leave by ~09:36 · 95 ($) from PGP');
  assert.match(inPhase(paid, 'heading').line, /^95 \(\$\) ~09:42 at PGP/);
  assert.equal(inPhase(paid, 'waiting').leaveBy, '95 ($) at ~09:42');
  assert.match(inPhase(paid, 'missed').line, /95 \(\$\) ~09:42/);
  const gone = { gone: true, plan: { ...RIDE, board: '2026-08-27T01:00:00Z' } };
  assert.match(inPhase(paid, 'heading', false, gone).line, /95 \(\$\) ~09:42/);
  assert.equal(
    zh(() => inPhase(paid, 'due').line),
    '约 09:36 前出发 · 在 PGP 搭 95 ($)',
  );
});

test('a public bus to a place keeps its fare mark on the one-line card', async () => {
  const live = cardFor(await load('public-wins'));
  assert.equal(live.line, '95 ($) · 2 min · IT');
  assert.equal(live.glance, '95 09:02');
  assert.equal(cardFor(await load('public-timetabled')).line, '151 ($) · ~4 min · IT');
  assert.equal(cardFor(await load('public-level')).line, 'A2 · 6 min · IT', 'a campus bus is free');
  const chinese = await load('zh/public-wins');
  assert.equal(
    zh(() => cardFor(chinese).line),
    '95 ($) · 2 分钟 · IT',
  );
});

test('the ride says whether its arrival is an estimate', async () => {
  const riding = await load('riding');
  const ride = (quality) => inPhase({ ...riding, quality }, 'riding', false, { rec: { kind: 'boarded', at: 0, boarded: RIDE } }).ride;
  assert.equal(ride('live').estimated, false);
  assert.equal(ride('scheduled').estimated, true);
  assert.equal(ride('stale').estimated, true);
});

test('resting on a 12-hour clock, the glance has room for the whole time', async () => {
  const rest = { ...(await load('free')), mode: 'rest' };
  const glance = (startMin) => cardFor({ ...rest, label: m().dayStarts(clockMin(startMin, true)) }, true).glance;
  assert.equal(glance(630), 'From 10:30a');
  assert.equal(glance(570), 'From 9:30a');
  assert.equal(
    zh(() => glance(630)),
    '上午10:30 起',
  );
});
