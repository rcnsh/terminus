import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { $, CARD, DAY, NINE, cardText, drawn, everyHalfMinute, foot, minutes, openApp, setNow } from './_app.mjs';
import { pass } from './_clock.mjs';
import { useLang, web } from './_web.mjs';

const { isStale } = await web('account/freshness.js');
const { t } = await web('account/dom.js');

const STALE_AT = Date.parse(CARD.card.staleAt);
const isOldCard = () => Boolean($('#tab-now .widget.old'));
const isSkeleton = () => Boolean($('#tab-now .app-card.loading'));

test('an answer is old from its staleAt, from the day after its own, and with no card', () => {
  const never = { ...CARD, card: { ...CARD.card, staleAt: null } };
  const cases = [
    ['a second before staleAt', CARD, STALE_AT - 1_000, false],
    ['a second after', CARD, STALE_AT + 1_000, true],
    ['no staleAt, the same day', never, Date.parse('2026-08-27T15:59:00Z'), false],
    ['no staleAt, past midnight in Singapore', never, Date.parse('2026-08-27T16:00:01Z'), true],
    ['no card', { ...CARD, card: null }, NINE, true],
  ];
  for (const [name, a, at, old] of cases) {
    setNow(at);
    assert.equal(isStale(a), old, name);
  }
  setNow(NINE);
});

for (const [name, at, kept, shows] of [
  ['not old: as it was', NINE + minutes(1), CARD, { old: false, skeleton: false, foot: 'Updating…' }],
  ['old, from today: marked old', NINE + minutes(20), CARD, { old: true, skeleton: false, foot: 'Updated 09:00' }],
  ['from yesterday: the skeleton', NINE + minutes(24 * 60), CARD, { old: false, skeleton: true, foot: '' }],
  ['none: the skeleton', NINE, null, { old: false, skeleton: true, foot: '' }],
])
  test(`reopened with a kept card ${name}`, async () => {
    setNow(at);
    await openApp({ keptNext: kept, keptAt: NINE });
    assert.deepEqual({ old: isOldCard(), skeleton: isSkeleton(), foot: foot() }, shows);
    setNow(NINE);
  });

test('an old kept card says so, counts nothing down, and gives way to the fresh one', async () => {
  setNow(NINE + minutes(20));
  const app = await openApp({ keptNext: CARD, keptAt: NINE });
  await drawn();
  assert.match(cardText(), /R2 · 09:06/);
  assert.match(cardText(), /Updating times…/);
  assert.doesNotMatch(cardText(), /Leave|catch|Later|Earlier/);
  assert.equal($('#tab-now .countdown'), null);
  assert.deepEqual(app.marks(), ['launch_old_card', 'launch_first_frame'], 'nobody can act on it, so it is not the first card');
  assert.deepEqual(
    app.D.timings.map(({ metric }) => metric),
    ['launch_first_frame'],
    'the wait for the old card is never sent',
  );
  const asOf = new Date(Date.now()).toISOString();
  await app.next()[0].answer({ ...CARD, asOf, card: { ...CARD.card, staleAt: new Date(Date.now() + 60_000).toISOString() } });
  assert.equal(isOldCard(), false);
  assert.deepEqual(app.marks().sort(), ['card_settled', 'launch_first_card', 'launch_first_frame', 'launch_fresh_card', 'launch_old_card']);
  setNow(NINE);
});

test('the kept card is judged by the clock it was kept with: a phone ten minutes fast shows it as it is', async () => {
  setNow(NINE + minutes(11));
  await openApp({ keptNext: CARD, keptAt: NINE + minutes(10), phoneFastMs: minutes(10) });
  assert.match(cardText(), /Leave in 36 min/);
  assert.equal(isOldCard(), false);
  const { load } = await openApp({ keptNext: null });
  const D = await load('account/dom.js');
  const keptThen = { 'x-terminus-cached': String(Date.now() - 60_000), date: new Date(NINE).toUTCString() };
  D.noteKeptDate({ headers: new Headers(keptThen) });
  assert.ok(Math.abs(D.serverNow() - (NINE + 60_000)) < 1_500);
  D.noteServerDate({ headers: new Headers({ date: new Date(Date.now()).toUTCString() }) });
  assert.ok(Math.abs(D.serverNow() - Date.now()) < 1_500, 'this visit’s own answers replace it');
  D.noteKeptDate({ headers: new Headers(keptThen) });
  assert.ok(Math.abs(D.serverNow() - Date.now()) < 1_500, 'and it never comes back');
  setNow(NINE);
});

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../../fixtures/answers/${name}.json`, import.meta.url), 'utf8'));
const SAYS_NOW = /till|to go|Next:|Getting off|You're at|On the bus|min\b|Leave|Live|Estimated|Plan a trip|Going somewhere/;
const held = () => document.querySelectorAll('#tab-now .widget.old .sk-card .pt').length;

for (const [name, title, points] of [
  ['class-bus', 'R2 · 09:06', 3],
  ['class-walk', 'Walk · 3 min', 2],
  ['change-class', 'R2 · 09:06', 4],
  ['riding', 'On the R2', 3],
  ['riding-live', 'On the D2', 3],
  ['change-riding', 'On the R2', 3],
  ['arrived', "You're here", 3],
  ['riding-there', 'In GEA1000 @ UTown', 3],
  ['home', "You're home", 3],
  ['free', 'No classes today', 3],
  ['skipped-undo', 'No more classes today', 3],
  ['rest', 'Day starts 10:00', 3],
])
  test(`an old card reads as old whatever it was, kept from before or aged on an open page: ${name}`, async () => {
    const answer = fixture(name);
    const late = Date.parse(answer.card.staleAt) + 1_000;
    setNow(late);
    await openApp({ keptNext: answer, keptAt: NINE });
    assert.ok(isOldCard());
    assert.equal($('#tab-now .widget.old .big').textContent, title);
    assert.equal($('#tab-now .widget.old .detail').textContent, 'Updating times…');
    assert.doesNotMatch(cardText().replace(title, ''), SAYS_NOW);
    assert.equal($('#tab-now progress'), null);
    assert.equal(held(), points, 'the next trip’s place is held');
    const keptFromBefore = $('#tab-now .widget').outerHTML;

    setNow(NINE);
    const app = await openApp();
    await app.day()[0].answer(DAY);
    await app.next()[0].answer(answer);
    assert.equal(isOldCard(), false);
    await pass(late - NINE);
    await drawn();
    assert.equal($('#tab-now .widget').outerHTML, keptFromBefore);
    setNow(NINE);
  });

for (const name of ['riding-there', 'home', 'arrived'])
  test(`an old card does not name a trip that is over as the next one: ${name}`, async () => {
    const answer = fixture(name);
    setNow(Date.parse(answer.card.staleAt) + 1_000);
    for (const heading of [answer.card.heading, null]) {
      await openApp({ keptNext: { ...answer, card: { ...answer.card, heading } }, keptAt: NINE });
      assert.ok(isOldCard());
      assert.equal($('#tab-now .widget.old .where').textContent, '\u00a0');
    }
    setNow(NINE);
  });

test('a card says Live only until a refresh fails', async () => {
  setNow(NINE);
  const app = await openApp();
  await app.day()[0].answer(DAY);
  await app.next()[0].answer(fixture('class-late'));
  const saysLive = () => Boolean($('#tab-now .tag.live'));
  assert.equal(saysLive(), true);
  await everyHalfMinute();
  await app
    .next()
    .at(-1)
    .answer(fixture('class-late'), { headers: { 'x-terminus-cached': String(NINE) } });
  assert.equal(isOldCard(), false);
  assert.match(cardText(), /09:06/);
  assert.equal(saysLive(), false);
  const [plan, place] = document.querySelectorAll('.chips-scroll button');
  place.click();
  await drawn();
  plan.click();
  await drawn();
  assert.match(cardText(), /09:06/);
  assert.equal(saysLive(), false, 'nor on coming back to it');
});

const roadSays = () => $('#tab-now .road-line')?.textContent;
const busIsSure = () => !$('#tab-now .horizon .coming').classList.contains('guess');
const stepTimes = () => [...document.querySelectorAll('#tab-now ol.line .time')].map((x) => x.textContent);
const said = () => document.querySelector('body > .sr-only[role="status"]').textContent;
const withRoad = (t) => {
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 390 });
  t.after(() => (width ? Object.defineProperty(HTMLElement.prototype, 'clientWidth', width) : delete HTMLElement.prototype.clientWidth));
};

for (const [name, refuse] of [
  ['the kept copy comes back', (x, answer) => x.answer(answer, { headers: { 'x-terminus-cached': String(NINE) } })],
  ['nothing comes back', (x) => x.fails()],
])
  test(`30 s before the bus, a card still in time stops sounding live once a refresh fails: ${name}`, async (t) => {
    withRoad(t);
    const answer = fixture('class-late');
    answer.card.staleAt = '2026-08-27T01:06:30Z';
    answer.card.nextChangeAt = answer.refreshAt = null;
    setNow(Date.parse(answer.card.journey.boardAt) - 30_000);
    const app = await openApp();
    await app.day()[0].fails();
    await app.next()[0].answer(answer);
    assert.equal(roadSays(), 'R2arriving at PGP');
    assert.equal(busIsSure(), true);
    assert.deepEqual(stepTimes(), ['now', '09:06', '09:15']);
    await everyHalfMinute();
    for (const x of [...app.day(), ...app.next()].filter((x) => !x.done)) await (x.path.endsWith('/day') ? x.fails() : refuse(x, answer));
    assert.equal(isOldCard(), false);
    assert.equal(roadSays(), 'R2reaches PGP in about 1 min');
    assert.equal(busIsSure(), false);
    assert.equal($('#tab-now .tag.live'), null);
    assert.deepEqual(stepTimes(), ['now', '~09:06', '~09:15']);
    await pass(100);
    assert.match(said(), /R2 from PGP ~09:06\. Arrive ~09:15/);
    dispatchEvent(new Event('online'));
    await drawn();
    await app.next().at(-1).answer(answer);
    assert.equal(roadSays(), 'R2arriving at PGP', 'live again with the next answer');
    assert.equal(busIsSure(), true);
    setNow(NINE);
  });

test('the held place goes when the answer fails', async () => {
  setNow(NINE + minutes(20));
  const app = await openApp({ keptNext: CARD, keptAt: NINE });
  assert.equal(held(), 3);
  await app.day()[0].fails();
  await app.next()[0].fails();
  assert.equal($('#tab-now .widget.old .sk-card'), null, 'nothing is on its way');
  setNow(NINE);
});

for (const behindS of [0, 5])
  test(`a kept card, then the list dated ${behindS} s behind: the card goes old within a second of its staleAt`, async () => {
    setNow(NINE + minutes(1));
    const app = await openApp({ keptNext: CARD, keptAt: NINE });
    await app.day()[0].answer(DAY, { headers: { date: new Date(Date.now() - behindS * 1_000).toUTCString() } });
    assert.equal(isOldCard(), false);
    await pass(STALE_AT - Date.now() - 1_000);
    assert.equal(isOldCard(), false);
    await pass(behindS * 1_000 + 2_000);
    assert.equal(isOldCard(), true);
    setNow(NINE);
  });

test('when the fresh answer fails, the old card stays and says its times are old, until one comes', async () => {
  setNow(NINE + minutes(20));
  const app = await openApp({ keptNext: CARD, keptAt: NINE });
  await app.day()[0].fails();
  await app.next()[0].fails();
  assert.equal(isOldCard(), true);
  assert.match(cardText(), /These times are old/);
  assert.doesNotMatch(cardText(), /Updating times/);
  assert.match($('#tab-now .offline').textContent, /Couldn't update/);
  dispatchEvent(new Event('online'));
  await drawn();
  const fresh = { ...CARD, asOf: new Date(Date.now()).toISOString(), card: { ...CARD.card, staleAt: null } };
  await app.next().at(-1).answer(fresh);
  assert.equal(isOldCard(), false);
  assert.equal($('#tab-now .offline'), null);
  setNow(NINE);
});

test('when the fresh answer fails, the foot of a card still in time says when it is from', async () => {
  setNow(NINE + minutes(1));
  const app = await openApp({ keptNext: CARD, keptAt: NINE });
  assert.equal(foot(), 'Updating…');
  await app.day()[0].answer({ error: 'busy' }, { status: 429 });
  await app.next()[0].answer({ error: 'busy' }, { status: 429 });
  assert.equal(isOldCard(), false);
  assert.match($('#tab-now .offline').textContent, /Couldn't update/);
  assert.equal(foot(), 'Updated 09:00');
  setNow(NINE);
});

test('a kept answer from yesterday is never shown, even when nothing else comes', async () => {
  setNow(NINE + minutes(24 * 60));
  const app = await openApp({ keptNext: CARD, keptDay: DAY, keptAt: NINE });
  assert.equal($('#tab-now .today'), null, 'nor yesterday’s plan');
  const cached = { headers: { 'x-terminus-cached': String(NINE) } };
  await app.day()[0].answer(DAY, cached);
  await app.next()[0].answer(CARD, cached);
  assert.equal(isSkeleton(), true);
  assert.equal($('#tab-now .today'), null);
  assert.ok($('#tab-now .offline'));
  setNow(NINE);
});

test('offline with only another day’s answer kept, the page says so and stops looking busy, until one comes', async (t) => {
  setNow(NINE + minutes(24 * 60));
  const app = await openApp({ keptNext: CARD, keptDay: DAY, keptAt: NINE });
  t.mock.getter(navigator, 'onLine', () => false);
  const cached = { headers: { 'x-terminus-cached': String(NINE) } };
  await app.day()[0].answer(DAY, cached);
  await app.next()[0].answer(CARD, cached);
  assert.equal(isSkeleton(), false);
  assert.equal(cardText(), 'The last update saved here is from another day.');
  assert.equal($('#tab-now .offline').textContent, "You're offline. This will update when you're back online.");
  t.mock.reset();
  dispatchEvent(new Event('online'));
  await drawn();
  await app
    .next()
    .at(-1)
    .answer({ ...CARD, asOf: new Date(Date.now()).toISOString(), card: { ...CARD.card, staleAt: null } });
  assert.match(cardText(), /GEA1000/);
  assert.equal($('#tab-now .offline'), null);
  setNow(NINE);
});

const ANOTHER_DAY = 'The last update saved here is from another day.';
const failsBoth = async (app) => {
  for (const x of [...app.day(), ...app.next()]) if (!x.done) await x.fails();
};
const offlinePlan = async () => {
  const app = await openApp();
  await app.day()[0].answer(DAY);
  await app.next()[0].fails();
  assert.ok($('#tab-now .offline-plan'), 'the plan stands in for the card');
  return app;
};

for (const online of [true, false])
  test(`the plan standing in for the card goes the next day when nothing newer comes: ${online ? 'online' : 'offline'}`, async (t) => {
    const app = await offlinePlan();
    t.mock.getter(navigator, 'onLine', () => online);
    setNow(NINE + minutes(24 * 60));
    for (let i = 0; i < 2; i++) {
      dispatchEvent(new Event('online'));
      await drawn();
      await failsBoth(app);
      assert.equal(cardText(), ANOTHER_DAY);
      assert.equal(
        $('#tab-now .offline').textContent,
        online ? "Couldn't update. Trying again soon." : "You're offline. This will update when you're back online.",
      );
    }
    setNow(NINE);
  });

test('the plan standing in for the card moves on by itself, and asks for nothing', async () => {
  const at = (min) => new Date(NINE + minutes(min)).toISOString();
  const [first] = DAY.items;
  const ride = { ...first, key: 'ride', title: 'GEA1000', status: 'next', startsAt: at(60), endsAt: at(120), leave: null };
  ride.onBus = { svc: 'R2', off: 'UTown', arrive: at(20) };
  ride.line = 'On the R2 · off at UTown';
  const walk = { ...first, key: 'walk', title: 'CS2030', status: 'next', startsAt: at(180), endsAt: at(240), line: null, onBus: null };
  walk.leave = { ...first.leave, at: at(160) };
  const home = { ...DAY.items.at(-1), key: 'home', kind: 'home', title: 'Home', status: 'next', startsAt: at(250), endsAt: null };
  const app = await openApp();
  await app.day()[0].answer({ ...DAY, items: [ride, walk, home] });
  await app.next()[0].fails();
  const plan = () => $('#tab-now .offline-plan').textContent;
  let gone = 0;
  let before = null;
  for (const [min, shows, not] of [
    [19, /On the R2/, /CS2030/],
    [21, /GEA1000/, /On the R2/],
    [74, /GEA1000/, /CS2030/],
    [76, /CS2030.*Leave by/, /GEA1000/],
    [161, /CS2030.*Leave now/, /Leave by/],
    [196, /Home/, /CS2030/],
    [309, /Home/, /No more classes/],
    [311, /No more classes today/, /Home/],
  ]) {
    await pass(minutes(min - gone));
    gone = min;
    await drawn();
    assert.match(plan(), shows, `${min} min on`);
    assert.doesNotMatch(plan(), not, `${min} min on`);
    before ??= app.next().length;
  }
  assert.equal(app.next().length, before);
  setNow(NINE);
});

test('the plan standing in for the card goes at midnight on an open page', async () => {
  const LATE = Date.parse('2026-08-27T15:59:00Z');
  setNow(LATE);
  const app = await openApp();
  const home = { ...DAY.items.at(-1), key: 'late', kind: 'home', status: 'next', startsAt: new Date(LATE).toISOString(), endsAt: null };
  await app.day()[0].answer({ ...DAY, items: [home] });
  await app.next()[0].fails();
  assert.ok($('#tab-now .offline-plan'));
  await pass(61_000);
  await drawn();
  assert.equal($('#tab-now .offline-plan'), null);
  assert.equal(cardText(), ANOTHER_DAY);
  setNow(NINE);
});

test('offline with nothing kept, it says nothing has been saved', async (t) => {
  const app = await openApp();
  t.mock.getter(navigator, 'onLine', () => false);
  await app.day()[0].fails();
  await app.next()[0].fails();
  assert.match($('#tab-now .offline').textContent, /nothing has been saved yet/);
});

test('today’s kept plan is drawn at once, beside the card', async () => {
  await openApp({ keptNext: CARD, keptDay: DAY });
  assert.match($('#tab-now .today').textContent, /GEA1000/);
});

test('the words for a card whose times are old are in Chinese too', () => {
  useLang('zh');
  assert.equal(t('These times are old'), '这些时间已过时');
  useLang('en');
});
