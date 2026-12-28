import test from 'node:test';
import assert from 'node:assert/strict';
import {
  $,
  CARD,
  DAY,
  NINE,
  drawn,
  everyHalfMinute,
  fakePlace,
  fixAt,
  foot,
  marksDue,
  minutes,
  openApp,
  passMarks,
  setNow,
} from './_app.mjs';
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

test('it goes when the fix fails, with no error', async () => {
  const place = fakePlace();
  const app = await openApp({ place });
  await pass(130);
  await settled(app);
  await place.fails();
  await drawn();
  assert.equal(foot(), 'Updated 09:00');
  assert.equal($('#tab-now .offline'), null);
  assert.ok(app.marks().includes('card_settled'));
});

test('a place good enough to plan from is not said to be uncertain, though a newer one is looked for', async () => {
  const app = await openApp({ place: fakePlace({ kept: fixAt(HERE, { ageMs: minutes(2) }) }) });
  await settled(app);
  assert.equal(foot(), 'Updated 09:00');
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

test('a second answer that comes before the first is not replaced by it', async () => {
  const place = fakePlace();
  const app = await openApp({ place });
  await pass(130);
  await place.arrives(fixAt(FAR));
  const named = (title) => ({ ...CARD, card: { ...CARD.card, journey: null, kind: null, title } });
  await app.next()[1].answer(named('From where you are'));
  await app.next()[0].answer(named('From your home'));
  assert.match($('#tab-now .app-card').textContent, /From where you are/);
  await app.day()[0].answer(DAY);
  assert.match($('#tab-now .today').textContent, /GEA1000/);
});

test('a first request that fails after the second answered puts no warning up', async () => {
  const place = fakePlace();
  const app = await openApp({ place });
  await pass(130);
  await place.arrives(fixAt(FAR));
  await app.next()[1].answer(CARD);
  await app.day()[0].fails();
  await app.next()[0].fails();
  assert.equal($('#tab-now .offline'), null);
  assert.ok($('#tab-now .app-card .widget'));
});

const planOf = (title) => ({ ...DAY, items: [{ ...DAY.items[0], title, label: title }] });
const today = () => $('#tab-now .today')?.textContent ?? '';

test('a fix 0.3 s after the first request: the list waits for it, and goes once, with the place the card gets', async () => {
  const place = fakePlace();
  const app = await openApp({ place });
  await pass(100);
  assert.deepEqual([lats(app.next()), lats(app.day())], [[null], []]);
  await pass(300);
  await place.arrives(fixAt(FAR));
  assert.deepEqual([lats(app.next()), lats(app.day())], [[null, FAR], [FAR]]);
  await app.next()[0].answer(CARD);
  assert.equal(today(), '');
  await app.day()[0].answer(planOf('FAR101'));
  assert.equal(today(), '', 'narrow, it comes with its card');
  await app.next()[1].answer(CARD);
  assert.match(today(), /FAR101/);
});

test('a fix over 50 m from the known place asks for both again, and the first list never lands on the second', async () => {
  const place = fakePlace({ kept: fixAt(HERE, { ageMs: minutes(2) }) });
  const app = await openApp({ place });
  assert.deepEqual([lats(app.next()), lats(app.day())], [[HERE], [HERE]]);
  await place.arrives(fixAt(FAR));
  assert.deepEqual(
    [lats(app.next()), lats(app.day())],
    [
      [HERE, FAR],
      [HERE, FAR],
    ],
  );
  await app.next()[1].answer(CARD);
  await app.day()[1].answer(planOf('FAR101'));
  assert.match(today(), /FAR101/);
  await app.next()[0].answer(CARD);
  await app.day()[0].answer(planOf('HERE101'));
  assert.match(today(), /FAR101/);
});

test('the second list is not drawn over the first when its card does not come', async () => {
  const place = fakePlace({ kept: fixAt(HERE, { ageMs: minutes(2) }) });
  const app = await openApp({ place });
  await app.day()[0].answer(planOf('HERE101'));
  await app.next()[0].answer(CARD);
  await place.arrives(fixAt(FAR));
  await app.day()[1].answer(planOf('FAR101'));
  await app.next()[1].fails();
  assert.match(today(), /HERE101/);
});

test('coming back within two minutes asks for no list, unless the place moved', async () => {
  const place = fakePlace({ kept: fixAt(HERE) });
  const app = await openApp({ place });
  await settled(app);
  setNow(NINE + 90_000);
  document.dispatchEvent(new Event('visibilitychange'));
  await drawn();
  assert.deepEqual([lats(app.next()), lats(app.day())], [[HERE, HERE], [HERE]]);
  await place.arrives(fixAt(FAR));
  assert.deepEqual(
    [lats(app.next()), lats(app.day())],
    [
      [HERE, HERE, FAR],
      [HERE, FAR],
    ],
  );
  setNow(NINE);
});

test('coming back within two minutes, a fix that is no better asks for nothing', async () => {
  const place = fakePlace({ kept: fixAt(HERE) });
  const app = await openApp({ place });
  await settled(app);
  setNow(NINE + 90_000);
  document.dispatchEvent(new Event('visibilitychange'));
  await drawn();
  await place.fails();
  await app.next()[1].answer(CARD);
  assert.deepEqual([app.next().length, app.day().length], [2, 1]);
  setNow(NINE);
});

test('a first request that fails sends for the held list at once, so what is kept can answer', async () => {
  const app = await openApp({ place: fakePlace() });
  await pass(130);
  assert.equal(app.day().length, 0);
  await app.next()[0].fails();
  assert.deepEqual(lats(app.day()), [null]);
  await app.day()[0].answer(DAY, { headers: { 'x-terminus-cached': String(NINE) } });
  assert.ok($('#tab-now .offline-plan'));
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
  await pass(100);
  if (fix) await place.arrives(fix);
  else await pass(1_500);
  await polled;
  await drawn();
  assert.equal(app.next().length, before + 1);
  await app.next().at(-1).answer(CARD);
}
const KEPT = { headers: { 'x-terminus-cached': String(NINE) } };

test('a fix after the limit: the next poll that has a place takes the list with it, once', async () => {
  const place = fakePlace();
  const app = await openApp({ place });
  await pass(130);
  await app.next()[0].answer(CARD);
  await place.fails();
  await app.day()[0].answer(planOf('HOME101'));
  assert.deepEqual([lats(app.next()), lats(app.day())], [[null], [null]]);
  await poll(app, place);
  assert.deepEqual([lats(app.next()), lats(app.day())], [[null, null], [null]], 'none while there is no place');
  await poll(app, place, fixAt(FAR));
  assert.deepEqual(
    [lats(app.next()), lats(app.day())],
    [
      [null, null, FAR],
      [null, FAR],
    ],
  );
  await app.day()[1].answer(planOf('FAR101'));
  assert.match(today(), /FAR101/);
  await poll(app, place, fixAt(FAR));
  assert.equal(app.day().length, 2);
});

test('a vague place takes no list with it: the API would drop it', async () => {
  const place = fakePlace();
  const app = await openApp({ place });
  await pass(130);
  await app.next()[0].answer(CARD);
  await place.fails();
  await app.day()[0].answer(DAY);
  await poll(app, place, fixAt(FAR, { accuracy: 500 }));
  assert.equal(app.day().length, 1);
});

for (const [name, answer] of [
  ['fails', (one) => one.fails()],
  ['comes from a kept copy', (one) => one.answer(planOf('KEPT101'), KEPT)],
])
  test(`a second list that ${name} leaves the first, and is asked for with the next poll, then two minutes on, until one is fresh`, async () => {
    const place = fakePlace({ kept: fixAt(HERE, { ageMs: minutes(2) }) });
    const app = await openApp({ place });
    await app.day()[0].answer(planOf('HERE101'));
    await app.next()[0].answer(CARD);
    await place.arrives(fixAt(FAR));
    await app.next()[1].answer(CARD);
    await answer(app.day()[1]);
    assert.match(today(), /HERE101/);
    await poll(app, place);
    assert.deepEqual(lats(app.day()), [HERE, FAR, FAR]);
    await answer(app.day()[2]);
    await poll(app, place);
    assert.equal(app.day().length, 3);
    setNow(NINE + minutes(3));
    await poll(app, place);
    assert.deepEqual(lats(app.day()), [HERE, FAR, FAR, FAR]);
    await app.day()[3].answer(planOf('FAR101'));
    assert.match(today(), /FAR101/);
    await poll(app, place);
    assert.equal(app.day().length, 4);
    setNow(NINE);
  });

test('a first list that comes after the second failed is drawn, and is still not fresh', async () => {
  const place = fakePlace({ kept: fixAt(HERE, { ageMs: minutes(2) }) });
  const app = await openApp({ place });
  await app.next()[0].answer(CARD);
  await place.arrives(fixAt(FAR));
  await app.next()[1].answer(CARD);
  await app.day()[1].fails();
  await app.day()[0].answer(planOf('HERE101'));
  assert.match(today(), /HERE101/);
  await poll(app, place);
  assert.deepEqual(lats(app.day()), [HERE, FAR, FAR]);
});

test('a second card that fails leaves its list to go with the next poll', async () => {
  const place = fakePlace({ kept: fixAt(HERE, { ageMs: minutes(2) }) });
  const app = await openApp({ place });
  await app.day()[0].answer(planOf('HERE101'));
  await app.next()[0].answer(CARD);
  await place.arrives(fixAt(FAR));
  await app.day()[1].answer(planOf('FAR101'));
  await app.next()[1].fails();
  await poll(app, place);
  assert.deepEqual(lats(app.day()), [HERE, FAR, FAR]);
});

test('the only list a second request gets from a kept copy is drawn, and asked for again', async () => {
  const place = fakePlace();
  const app = await openApp({ place });
  await pass(130);
  await place.arrives(fixAt(FAR));
  await app.next()[1].answer(CARD);
  await app.day()[0].answer(planOf('KEPT101'), KEPT);
  assert.match(today(), /KEPT101/);
  await app.next()[0].answer(CARD);
  await poll(app, place);
  assert.deepEqual(lats(app.day()), [FAR, FAR]);
});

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

for (const [name, answer] of [
  ['fails', (one) => one.fails()],
  ['comes from a kept copy', (one) => one.answer(DAY, KEPT)],
])
  test(`a list that ${name} for ten minutes goes again once at the next poll, then every two minutes`, async () => {
    const place = fakePlace({ kept: fixAt(HERE) });
    const app = await openApp({ place });
    await app.next()[0].answer(CARD);
    await answer(app.day()[0]);
    assert.deepEqual(await tenMinutes(app, place, answer), [30, 150, 270, 390, 510]);
    setNow(NINE);
  });

test('a fresh list ends the back-off: the next failure goes again with the next poll', async () => {
  const place = fakePlace({ kept: fixAt(HERE) });
  const app = await openApp({ place });
  await app.next()[0].answer(CARD);
  await app.day()[0].fails();
  const answers = [(x) => x.fails(), (x) => x.answer(DAY), (x) => x.fails(), (x) => x.answer(DAY)];
  assert.deepEqual(
    (await tenMinutes(app, place, (one) => (answers.shift() ?? ((x) => x.answer(DAY)))(one))).slice(0, 4),
    [30, 150, 300, 330],
  );
  setNow(NINE);
});

test('a first and a second list that both fail in one refresh are one failure', async () => {
  const place = fakePlace({ kept: fixAt(HERE, { ageMs: minutes(2) }) });
  const app = await openApp({ place });
  await app.day()[0].fails();
  await app.next()[0].answer(CARD);
  await place.arrives(fixAt(FAR));
  await app.next()[1].answer(CARD);
  await app.day()[1].fails();
  await poll(app, place);
  assert.equal(app.day().length, 3);
});

test('a pull or a button asks for the list whatever has failed', async () => {
  const place = fakePlace({ kept: fixAt(HERE) });
  const app = await openApp({ place });
  await app.next()[0].answer(CARD);
  await app.day()[0].fails();
  await poll(app, place);
  await app.day()[1].fails();
  await poll(app, place);
  assert.equal(app.day().length, 2);
  window.dispatchEvent(new Event('online'));
  await pass(1_600);
  assert.equal(app.day().length, 3);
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

test('a mark that fell due while a fix was awaited still brings the card again once the fix fails', async () => {
  const place = fakePlace();
  const app = await openApp({ place });
  await pass(130);
  await app.next()[0].answer({ ...CARD, refreshAt: new Date(NINE + 1_000).toISOString() });
  await passMarks();
  assert.deepEqual([app.next().length, marksDue()], [1, 0], 'passed over while the second answer may still come');
  await place.fails();
  assert.equal(marksDue(), 1);
});

test('a poll while the second answer is awaited leaves it to come', async () => {
  const place = fakePlace();
  const app = await openApp({ place });
  await pass(130);
  await settled(app);
  await everyHalfMinute();
  await place.arrives(fixAt(FAR));
  await everyHalfMinute();
  assert.deepEqual(lats(app.next()), [null, FAR]);
});

test('the words are in Chinese too', () => {
  useLang('zh');
  assert.equal(t(FINDING), '正在确定你的位置…');
  useLang('en');
});
