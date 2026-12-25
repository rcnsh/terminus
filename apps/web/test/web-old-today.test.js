import test from 'node:test';
import assert from 'node:assert/strict';
import { $, CARD, DAY, NINE, cardText, drawn, everyHalfMinute, minutes, openApp, setNow } from './_app.mjs';
import { pass } from './_clock.mjs';
import { read, web } from './_web.mjs';
import rest from '../../../fixtures/answers/rest.json' with { type: 'json' };

const { todayOld, todayTurnsAt } = await web('account/preview.js');
globalThis.CSS ??= { escape: (s) => s };

const STALE_AT = Date.parse(CARD.card.staleAt);
const MIDNIGHT = Date.parse('2026-08-27T16:00:00Z');
const lateCard = (staleAt) => ({
  ...rest,
  asOf: new Date(MIDNIGHT - minutes(10)).toISOString(),
  card: { ...rest.card, staleAt: staleAt && new Date(staleAt).toISOString() },
});
const LATE_CARDS = [
  ['at 06:00', MIDNIGHT + minutes(360)],
  ['never', null],
];
const NEVER = { ...CARD, card: { ...CARD.card, staleAt: null } };
const isOld = () => {
  const list = $('#tab-now .today');
  return list && !list.hasAttribute('aria-busy') ? list.classList.contains('old') : null;
};
const isOldCard = () => Boolean($('#tab-now .widget.old'));
const fresh = (staleIn = minutes(10)) => ({
  ...CARD,
  asOf: new Date(Date.now()).toISOString(),
  card: { ...CARD.card, staleAt: new Date(Date.now() + staleIn).toISOString() },
});
const keptAt = (at) => ({ headers: { 'x-terminus-cached': String(at) } });
const reopened = (after, options = {}) => {
  setNow(NINE + after);
  return openApp({ keptNext: CARD, keptDay: DAY, keptAt: NINE, ...options });
};
test.afterEach(() => setNow(NINE));

test('a list is old at 15 minutes, or when the Next card went old after it was answered', () => {
  const late = STALE_AT + 2_000;
  for (const [name, listAt, now, next, old] of [
    ['answered at a time nobody kept', null, NINE, null, true],
    ['14:59 old', NINE, NINE + minutes(15) - 1_000, null, false],
    ['15:00 old', NINE, NINE + minutes(15), null, true],
    ['15:00 old under a card that is not', NINE, NINE + minutes(15), NEVER, true],
    ['the card still good', NINE, STALE_AT - 1, CARD, false],
    ['answered a second before the card went old', STALE_AT - 1_000, late, CARD, true],
    ['answered a second after', STALE_AT + 1_000, late, CARD, false],
    ['a card with no staleAt, still good', NINE, NINE + minutes(5), NEVER, false],
    ['yesterday’s card with no staleAt, a list from today', NINE + minutes(24 * 60), NINE + minutes(24 * 60 + 1), NEVER, false],
    ['no card in the answer, which is old from the start', NINE, NINE + 1_000, { ...CARD, card: null }, true],
    ['no card, or another chip chosen', NINE, late, null, false],
  ])
    assert.equal(todayOld(listAt, now, next), old, name);
});

for (const [name, staleAt] of LATE_CARDS)
  test(`a card of 23:50 that goes stale ${name} went old at midnight, so a list from after midnight is not old`, () => {
    const card = lateCard(staleAt);
    for (const [listAt, now, old] of [
      [MIDNIGHT - 2_000, MIDNIGHT - 1_000, false],
      [MIDNIGHT - 1_000, MIDNIGHT, true],
      [MIDNIGHT, MIDNIGHT + 1_000, false],
      [MIDNIGHT + minutes(5), MIDNIGHT + minutes(6), false],
      [MIDNIGHT, MIDNIGHT + minutes(15), true],
    ])
      assert.equal(todayOld(listAt, now, card), old, `${listAt - MIDNIGHT} ms, seen at ${now - MIDNIGHT}`);
    assert.equal(todayTurnsAt(MIDNIGHT - minutes(5), MIDNIGHT - minutes(5), card), MIDNIGHT);
    assert.equal(todayTurnsAt(MIDNIGHT - minutes(5), MIDNIGHT, card), MIDNIGHT + minutes(10));
    assert.equal(todayTurnsAt(MIDNIGHT + 1, MIDNIGHT + 1, card), MIDNIGHT + 1 + minutes(15));
  });

test('a card that went stale before midnight still counts from then, on either side of it', () => {
  const card = lateCard(MIDNIGHT - minutes(5));
  for (const now of [MIDNIGHT - minutes(1), MIDNIGHT + minutes(1)]) {
    assert.equal(todayOld(MIDNIGHT - minutes(5) - 1_000, now, card), true);
    assert.equal(todayOld(MIDNIGHT - minutes(5) + 1_000, now, card), false);
  }
  assert.equal(todayTurnsAt(MIDNIGHT - minutes(9), MIDNIGHT - minutes(9), card), MIDNIGHT - minutes(5));
  assert.equal(todayTurnsAt(MIDNIGHT - minutes(4), MIDNIGHT - minutes(4), card), MIDNIGHT + minutes(11));
});

test('it turns at whichever comes first, and not again once both are past', () => {
  assert.equal(todayTurnsAt(NINE, NINE, CARD), STALE_AT);
  assert.equal(todayTurnsAt(NINE, STALE_AT, CARD), NINE + minutes(15));
  assert.equal(todayTurnsAt(NINE, NINE, null), NINE + minutes(15));
  assert.equal(todayTurnsAt(NINE, NINE + minutes(15), CARD), null);
  assert.equal(todayTurnsAt(null, NINE, null), null);
});

for (const wide of [false, true]) {
  const at = wide ? 'in two panes' : 'in one column';

  test(`reopened ${at}: normal under a kept card that is not old, muted under one that is`, async () => {
    await reopened(minutes(1), { wide });
    assert.equal(isOld(), false);
    await reopened(minutes(10), { wide });
    assert.equal(isOldCard(), true);
    assert.equal(isOld(), true);
  });

  test(`a fresh card first ${at}: a list 20 minutes old stays muted until its own answer, one of 10 minutes does not`, async () => {
    let app = await reopened(minutes(20), { wide });
    await app.next()[0].answer(fresh());
    assert.equal(isOldCard(), false);
    assert.equal(isOld(), true);
    await app.day()[0].answer(DAY);
    assert.equal(isOld(), false);
    app = await reopened(minutes(10), { wide });
    await app.next()[0].answer(fresh());
    assert.equal(isOld(), false);
  });
}

test('a fresh list first is normal beside the old card, and stays so when the card fails and the list answers for it', async () => {
  const app = await reopened(minutes(20), { wide: true });
  assert.equal(isOld(), true);
  await app.day()[0].answer(DAY);
  assert.equal(isOldCard(), true);
  assert.equal(isOld(), false);
  await app.next()[0].fails();
  assert.ok($('#tab-now .offline-plan'));
  assert.equal(isOld(), false);
});

test('both failed: muted', async () => {
  const app = await reopened(minutes(10));
  await app.day()[0].fails();
  await app.next()[0].fails();
  assert.equal(isOldCard(), true);
  assert.equal(isOld(), true);
});

test('the list failed and the card came: normal, then muted once the list is 15 minutes old', async () => {
  const app = await reopened(minutes(10));
  await app.day()[0].fails();
  await app.next()[0].answer(fresh(minutes(60)));
  assert.equal(isOld(), false);
  await pass(minutes(4));
  assert.equal(isOld(), false);
  await pass(minutes(1) + 1_000);
  assert.equal(isOldCard(), false);
  assert.equal(isOld(), true);
});

for (const behindS of [0, 2, 5, 40])
  test(`the list failed and the card came dated ${behindS} s behind: muted within a second of the list being 15 minutes old`, async () => {
    const app = await reopened(minutes(10));
    await app.day()[0].fails();
    const date = new Date(Date.now() - behindS * 1_000).toUTCString();
    await app.next()[0].answer(fresh(minutes(60)), { headers: { date } });
    assert.equal(isOld(), false);
    await pass(minutes(5) - 1_000);
    assert.equal(isOld(), false);
    await pass(behindS * 1_000 + 2_000);
    assert.equal(isOld(), true);
  });

test('answered from the kept plan, the old answer under that line still mutes the list', async () => {
  const app = await reopened(minutes(10));
  await app.day()[0].answer(DAY, keptAt(NINE));
  await app.next()[0].answer(CARD, keptAt(NINE));
  assert.ok($('#tab-now .offline-plan'));
  assert.equal(isOld(), true);
});

test('on an open screen the list goes muted at the moment its card goes old', async () => {
  const app = await openApp();
  await app.day()[0].answer(DAY);
  await app.next()[0].answer(CARD);
  assert.equal(isOld(), false);
  await pass(STALE_AT - NINE - 1_000);
  assert.equal(isOld(), false);
  await pass(1_100);
  assert.equal(isOldCard(), true);
  assert.equal(isOld(), true);
});

const aDayOn = (iso) => iso && new Date(Date.parse(iso) + minutes(24 * 60)).toISOString();
const NEXT_DAY = {
  ...DAY,
  date: '2026-08-28',
  items: DAY.items.map((x) => ({
    ...x,
    startsAt: aDayOn(x.startsAt),
    endsAt: aDayOn(x.endsAt),
    leave: x.leave && { ...x.leave, at: aDayOn(x.leave.at) },
  })),
};

for (const [name, staleAt] of LATE_CARDS)
  for (const wide of [false, true])
    test(`open past midnight ${wide ? 'in two panes' : 'in one column'}, the card stale ${name}: both go old at midnight, and the new day’s list is not old while the card fails`, async () => {
      setNow(MIDNIGHT - minutes(10));
      const app = await openApp({ wide });
      await app.day()[0].answer(DAY);
      await app.next()[0].answer(lateCard(staleAt));
      await pass(minutes(10) - 1_000);
      assert.deepEqual([isOldCard(), isOld()], [false, false]);
      await pass(1_100);
      assert.deepEqual([isOldCard(), isOld()], [true, true]);
      await pass(minutes(5));
      await everyHalfMinute();
      await app.day().at(-1).answer(NEXT_DAY);
      if (wide) assert.deepEqual([isOldCard(), isOld()], [true, false], 'the list first');
      await app.next().at(-1).fails();
      await drawn();
      assert.ok($('#tab-now .offline-plan'), cardText());
      assert.equal(isOld(), false);
      await pass(minutes(15) + 1_000);
      assert.equal(isOld(), true, 'and it ages as any list');
    });

test('reopened after midnight, the new day’s list is not old when all there is for the card is last night’s copy', async () => {
  setNow(MIDNIGHT + minutes(5));
  const card = lateCard(MIDNIGHT + minutes(360));
  const app = await openApp({ keptNext: card, keptDay: DAY, keptAt: MIDNIGHT - minutes(10) });
  await app.day()[0].answer(NEXT_DAY);
  await app.next()[0].answer(card, keptAt(MIDNIGHT - minutes(10)));
  assert.ok($('#tab-now .offline-plan'), cardText());
  assert.equal(isOld(), false);
});

test('with a favourite chosen, its old card says nothing about the list', async () => {
  const places = [{ key: 'gym', label: 'Gym', to: 'KV' }];
  const app = await openApp({ wide: true });
  await app.day()[0].answer(DAY);
  await app.next()[0].answer({ ...fresh(minutes(8)), places });
  [...document.querySelectorAll('.app-chips button')].find((b) => b.textContent.includes('Gym')).click();
  await pass(200);
  await app
    .next()
    .at(-1)
    .answer({ ...fresh(minutes(2)), places });
  await pass(minutes(2) + 1_000);
  assert.equal(isOldCard(), true);
  assert.equal(isOld(), false);
});

test('a class taken off while the list is muted leaves the rest muted', async () => {
  const app = await reopened(minutes(20));
  await app.day()[0].fails();
  await app.next()[0].fails();
  $('.remove-today').click();
  await pass(200);
  assert.ok($('.today-item.removed'));
  assert.equal(isOld(), true);
});

for (const [ago, old] of [
  [14, false],
  [16, true],
])
  test(`on a phone ten minutes fast, a list answered ${ago} minutes ago is ${old ? 'old' : 'not old'}`, async () => {
    const phoneFastMs = minutes(10);
    setNow(NINE + phoneFastMs + minutes(ago));
    await openApp({ keptDay: DAY, keptAt: NINE + phoneFastMs, phoneFastMs, wide: true });
    assert.equal(isOld(), old);
  });

test('the old list mutes the time and the title alone', () => {
  const rules = read('app/app.css')
    .split('\n')
    .filter((line) => line.startsWith('.today.old'));
  assert.deepEqual(rules, ['.today.old :is(.at, .title) { color: var(--muted); }']);
});
