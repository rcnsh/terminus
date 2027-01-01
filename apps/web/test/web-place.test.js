import test from 'node:test';
import assert from 'node:assert/strict';
import { $, CARD, DAY, NINE, drawn, everyHalfMinute, fakePlace, fixAt, foot, minutes, openApp, setNow } from './_app.mjs';
import { pass } from './_clock.mjs';
import { useLang, web } from './_web.mjs';

const { t } = await web('account/dom.js');
const HERE = 1.29;
const NEAR = 1.2902;
const FAR = 1.292;
const FINDING = 'Finding where you are…';
const latOf = (x) => Number(x.query.lat ?? NaN);
const lats = (list) => list.map((x) => (x.query.lat ? latOf(x) : null));
const settled = async (app) => {
  await app.day()[0]?.answer(DAY);
  await app.next()[0].answer(CARD);
};
const elsewhere = [{ key: 'kr', label: 'KR MRT', to: 'KR-MRT' }];
const button = (text) => [...document.querySelectorAll('#tab-now button')].find((b) => b.textContent.includes(text));

for (const [name, kept, then, sent, days] of [
  ['under a minute old: once, with it', { lat: HERE, ageMs: 40_000 }, null, [HERE], 1],
  [
    'five minutes old, the new fix where it was: again, as age alone made it too vague',
    { lat: HERE, ageMs: minutes(5) },
    NEAR,
    [HERE, NEAR],
    1,
  ],
  ['two minutes old, the new fix under 50 m away: once', { lat: HERE, ageMs: minutes(2) }, NEAR, [HERE], 1],
  ['two minutes old, the new fix over 50 m away: twice', { lat: HERE, ageMs: minutes(2) }, FAR, [HERE, FAR], 2],
  ['eleven minutes old: as if there were none', { lat: HERE, ageMs: minutes(11) }, FAR, [null, FAR], 1],
  ['none: at once with none, again with the new fix', null, FAR, [null, FAR], 1],
  ['none, and the new fix never comes: once', null, 'fails', [null], 1],
  ['none, and the new fix is vague: once', null, { lat: FAR, accuracy: 500 }, [null], 1],
  ['vague: again with a better one from the same spot', { lat: HERE, ageMs: minutes(2), accuracy: 190 }, HERE, [HERE, HERE], 1],
])
  test(`someone is waiting, and the place known is ${name}`, async () => {
    const place = fakePlace({ kept: kept && fixAt(kept.lat, kept) });
    const app = await openApp({ place });
    await pass(130);
    await drawn();
    assert.deepEqual(lats(app.next()), sent.slice(0, 1), 'the first goes without waiting for a new fix');
    if (then === 'fails') await place.fails();
    else if (then) await place.arrives(fixAt(then.lat ?? then, then.lat ? then : {}));
    await drawn();
    assert.deepEqual(lats(app.next()), sent);
    assert.deepEqual(app.day().at(-1).query, { ...app.next().at(-1).query }, 'the list is asked for with the place the card was');
    assert.equal(app.day().length, days, 'and no more than it has to be');
    await place.arrives(fixAt(1.3));
    await drawn();
    assert.equal(app.next().length, sent.length, 'never a third');
  });

test('a place under a minute old asks the phone for no new fix', async () => {
  const place = fakePlace({ kept: fixAt(HERE, { ageMs: 30_000 }) });
  await openApp({ place });
  assert.equal(place.asked.length, 1);
});

for (const state of ['denied', 'prompt', null])
  test(`location ${state ?? 'not reported'}: one request with no place, and nothing asked of the phone`, async () => {
    const place = fakePlace({ state });
    const app = await openApp({ place });
    assert.deepEqual(lats(app.next()), [null]);
    assert.equal(place.asked.length, 0);
    await settled(app);
    assert.doesNotMatch(foot(), /Finding/);
  });

test('the line under the card says the place is still being found, until the second answer', async () => {
  const place = fakePlace();
  const app = await openApp({ place });
  await pass(130);
  await settled(app);
  assert.equal(foot(), `Updated 09:00 · ${FINDING}`);
  assert.deepEqual(app.marks().sort(), ['launch_first_card', 'launch_first_frame', 'launch_fresh_card'], 'the first answer ends the waits');
  await place.arrives(fixAt(FAR));
  assert.equal(foot(), `Updated 09:00 · ${FINDING}`, 'still, while the second answer is on its way');
  await app.next()[1].answer({ ...CARD, card: { ...CARD.card, journey: null, kind: null, title: 'From where you are' } });
  assert.equal(foot(), 'Updated 09:00');
  assert.match($('#tab-now .app-card').textContent, /From where you are/);
  assert.ok(app.marks().includes('card_settled'));
  assert.ok(!app.D.timings.some(({ metric }) => metric === 'card_settled'), 'kept to this browser');
});

for (const [name, act, asks] of [
  ['another place is chosen', () => button('KR MRT').click(), 1],
  ['a button on the card is tapped', () => $('#tab-now .widget .step-row > button').click(), 0],
  ['the tab is left', (app) => app.go('nearby'), 0],
])
  test(`the second request is dropped once ${name}`, async () => {
    const place = fakePlace();
    const app = await openApp({ place });
    await pass(130);
    await app.next()[0].answer({ ...CARD, places: elsewhere });
    await act(app);
    await pass(130);
    await drawn();
    assert.equal(app.next().length, 1 + asks);
    if (!asks) {
      await place.arrives(fixAt(FAR));
      assert.deepEqual([app.next().length, app.day().length], [1, 0]);
      assert.doesNotMatch(foot(), /Finding/);
      return;
    }
    assert.equal(app.next()[1].query.place, 'kr');
    await place.arrives(fixAt(FAR));
    assert.deepEqual(
      app.next().map((x) => x.query.place ?? null),
      [null, 'kr', 'kr'],
      'only the newest request is followed',
    );
  });

const offlineWith = async (more) => {
  const app = await openApp();
  const [first, ...rest] = DAY.items;
  await app.next()[0].fails();
  await app.day()[0].answer({ ...DAY, items: [{ ...first, ...more }, ...rest] }, { headers: { 'x-terminus-cached': String(NINE) } });
  return $('#tab-now .offline-plan');
};

test('offline, a class with no leave-by has its time and name, and nothing about leaving', async () => {
  const plan = await offlineWith({ leave: null, line: null });
  assert.equal(plan.querySelector('.where').textContent, 'starts 10:00');
  assert.equal(plan.querySelector('.big').textContent, 'GEA1000 @ UTown');
  assert.doesNotMatch(plan.textContent, /leave/i);
});

test('offline and before the leave-by, the card says what Today says, and works it out only without that', async () => {
  const line = 'Leave by 09:36 · R2 from PGP · ~5 min late';
  const says = (plan) => [plan.querySelector('.big').textContent, plan.querySelector('.detail')?.textContent];
  assert.deepEqual(says(await offlineWith({ line })), [line, undefined]);
  assert.deepEqual(says(await offlineWith({ line: null })), ['Leave by ~09:36', 'R2 from PGP']);
});

test('offline and on the bus, the card names the class and which bus, not to leave', async () => {
  const line = 'On the R2 · off at UTown · arrive 09:51';
  const plan = await offlineWith({ leave: null, line, onBus: { svc: 'R2', off: 'UTown', arrive: '2026-08-27T01:51:30Z' } });
  assert.equal(plan.querySelector('.where').textContent, 'starts 10:00');
  assert.equal(plan.querySelector('.big').textContent, 'GEA1000 @ UTown');
  assert.equal(plan.querySelector('.detail').textContent, line);
  assert.doesNotMatch(plan.textContent, /Leave/);
});

test('offline, a public bus has its fare mark, and a shuttle or an answer that does not say has none', async () => {
  const leave = { ...DAY.items[0].leave, at: new Date(NINE - minutes(1)).toISOString(), svc: '95' };
  assert.equal((await offlineWith({ leave: { ...leave, paid: true } })).querySelector('.detail').textContent, '95 ($) from PGP');
  assert.equal((await offlineWith({ leave })).querySelector('.detail').textContent, '95 from PGP');
});

async function poll(app, place, fix = null) {
  const before = app.next().length;
  const polled = everyHalfMinute();
  await pass(120);
  if (fix) await place.arrives(fix);
  else await pass(1_500);
  await polled;
  await drawn();
  assert.equal(app.next().length, before + 1);
  await app.next().at(-1).answer(CARD);
}
const tenMinutes = async (app, place, answerDay, from = 0) => {
  const at = [];
  for (let half = from + 1; half <= from + 20; half++) {
    setNow(NINE + half * 30_000);
    const before = app.day().length;
    await poll(app, place);
    if (app.day().length === before) continue;
    at.push(half * 30);
    await answerDay(app.day().at(-1));
  }
  return at;
};

test('a list that fails for ten minutes goes again once at the next poll, then every two minutes', async () => {
  const place = fakePlace({ kept: fixAt(HERE) });
  const app = await openApp({ place });
  await app.next()[0].answer(CARD);
  await app.day()[0].fails();
  assert.deepEqual(await tenMinutes(app, place, (one) => one.fails()), [30, 150, 270, 390, 510]);
  setNow(NINE);
});

test('nobody is waiting: a poll waits for the fix, then sends one request, wherever it lands', async () => {
  const place = fakePlace({ kept: fixAt(HERE) });
  const app = await openApp({ place });
  await settled(app);
  setNow(NINE + minutes(2));
  const poll = everyHalfMinute();
  await pass(1_400);
  assert.equal(app.next().length, 1, 'held for the fix');
  await place.arrives(fixAt(FAR));
  await poll;
  await drawn();
  assert.deepEqual(lats(app.next()), [HERE, FAR]);
  await app.next()[1].answer(CARD);
  await place.arrives(fixAt(1.3));
  assert.equal(app.next().length, 2);
  setNow(NINE);
});

test('the words are in Chinese too', () => {
  useLang('zh');
  assert.equal(t(FINDING), '正在确定你的位置…');
  useLang('en');
});
