import test from 'node:test';
import assert from 'node:assert/strict';
import { $, CARD, DAY, cardText, drawn, everyHalfMinute, fakePlace, fixAt, minutes, openApp } from './_app.mjs';
import { pass } from './_clock.mjs';

const HERE = 1.29;
const FAR = 1.292;
const sent = (app) => app.asked.map(({ path, query, headers: { 'x-terminus-account': _named, ...headers } }) => ({ path, query, headers }));

for (const [name, open, early = 2] of [
  ['with a place known', () => ({ place: fakePlace({ kept: fixAt(HERE, { ageMs: 30_000 }) }) })],
  ['with one two minutes old', () => ({ place: fakePlace({ kept: fixAt(HERE, { ageMs: minutes(2) }) }) })],
  ['with none known', () => ({ place: fakePlace() }), 1],
  ['with one too vague to plan from', () => ({ place: fakePlace({ kept: fixAt(HERE, { ageMs: minutes(5) }) }) }), 1],
  ['with location refused', () => ({ place: fakePlace({ state: 'denied' }) })],
  ['with location not decided', () => ({ place: fakePlace({ state: 'prompt' }) })],
  ['where permissions are not reported', () => ({ place: fakePlace({ state: null }) })],
  ['in Chinese on a 12-hour clock', () => ({ place: fakePlace({ state: 'denied' }), lang: 'zh', clock: '12' })],
  ['with the clock left to the browser', () => ({ place: fakePlace({ state: 'denied' }), clock: 'auto' })],
])
  test(`a first launch ${name} asks for the card, and the day if its place is known, before the app loads, once, as the app would have`, async () => {
    const without = await openApp(open());
    await pass(130);
    const app = await openApp({ ...open(), early: true });
    await pass(130);
    assert.equal(app.askedEarly, early, 'what goes at once went before the app');
    assert.equal(app.asked.length, early, 'the app asked for nothing again');
    assert.deepEqual(sent(app), sent(without));
    await app.day()[0]?.answer(DAY);
    await app.next()[0].answer(CARD);
    assert.ok(cardText(), 'and drew the answer');
    assert.ok(app.marks().includes('launch_fresh_card'));
    assert.equal(app.asked.length, early);
  });

test('the place goes early too where URLSearchParams has no size (Safari before 17)', async (t) => {
  t.mock.getter(URLSearchParams.prototype, 'size', () => undefined);
  const app = await openApp({ place: fakePlace({ kept: fixAt(HERE, { ageMs: 30_000 }) }), early: true });
  assert.equal(app.next()[0].query.lat, '1.2900');
});

test('a new fix is followed from the place the early request went with', async () => {
  const place = fakePlace({ kept: fixAt(HERE, { ageMs: minutes(2) }) });
  const app = await openApp({ place, early: true });
  await place.arrives(fixAt(FAR));
  await drawn();
  assert.deepEqual(
    app.next().map((x) => Number(x.query.lat)),
    [HERE, FAR],
  );
  assert.deepEqual(
    app.day().map((x) => Number(x.query.lat)),
    [HERE, FAR],
  );
});

test('with none known, the list goes with the fix the early request was waiting for', async () => {
  const place = fakePlace();
  const app = await openApp({ place, early: true });
  await place.arrives(fixAt(FAR));
  assert.deepEqual(
    app.next().map((x) => x.query.lat ?? null),
    [null, '1.2920'],
  );
  assert.deepEqual(
    app.day().map((x) => x.query.lat ?? null),
    ['1.2920'],
  );
});

test('the next refresh asks for itself: the early answer is used once', async () => {
  const app = await openApp({ place: fakePlace({ state: 'denied' }), early: true });
  await app.day()[0].answer(DAY);
  await app.next()[0].answer(CARD);
  await everyHalfMinute();
  assert.equal(app.next().length, 2);
});

test('an early request that fails is shown as any failed one is, and not sent again at once', async () => {
  const app = await openApp({ place: fakePlace({ state: 'denied' }), early: true });
  await app.next()[0].fails();
  await app.day()[0].fails();
  assert.match($('#tab-now').textContent, /Couldn't update/);
  assert.equal(app.asked.length, 2);
});

test('with a service worker in control nothing goes early: the kept app is already here', async () => {
  const app = await openApp({ place: fakePlace({ state: 'denied' }), early: true, controlled: true });
  assert.equal(app.askedEarly, 0);
  assert.equal(app.asked.length, 2);
});
