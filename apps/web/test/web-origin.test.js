import test from 'node:test';
import assert from 'node:assert/strict';
import { $, CARD, DAY, NINE, drawn, fakePlace, fixAt, openApp, setNow } from './_app.mjs';

const AT_TEN = NINE + 60 * 60_000;
const HOME = { label: 'KR MRT', text: 'From KR MRT', trip: { to: 'COM1-0212', label: 'COM1-0212', arriveBy: AT_TEN } };
const CAMPUS = {
  stops: [],
  residences: [],
  destinations: [{ kind: 'stop', code: 'UTOWN', label: 'UTown', stopCode: 'UTOWN' }],
};
const PLACES = [{ key: '_home', label: 'Home' }];
const answerOf = (origin, more = {}) => ({ ...CARD, places: PLACES, searchFrom: 'PGP', origin, ...more });
const row = () => $('button.origin');
const space = () => $('div.origin');
const tap = async (el) => {
  el.click();
  await drawn();
};
const chip = (label) => [...document.querySelectorAll('.app-chips button')].find((x) => x.textContent === label);

async function opened({ state = 'denied', origin = HOME, isAwaited = false, ...options } = {}) {
  setNow(NINE);
  const place = fakePlace({ state, kept: fixAt(1.3) });
  const app = await openApp({ place, ...options });
  await app.day()[0]?.answer(DAY);
  if (!isAwaited) await app.next()[0].answer(answerOf(origin));
  const pick = async (value) => {
    await app.asked.find((x) => x.path === '/api/campus' && !x.done)?.answer(CAMPUS);
    const box = $('.where-box input[aria-label="From"]');
    box.value = value;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await drawn();
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await drawn();
  };
  return { app, place, pick };
}

test('once location is refused, one row names the start the answer used', async () => {
  await opened();
  assert.equal(row().textContent.replace(/\s+/g, ' ').trim(), 'From KR MRT Change');
  assert.equal(row().nextElementSibling.className, 'app-chips');
});

for (const state of ['granted', 'prompt', null])
  test(`there is no row while location is ${state ?? 'not reported'}`, async () => {
    await opened({ state });
    assert.equal(row(), null);
    assert.equal(space(), null);
  });

test('an answer with no start shows no row, whatever Elsewhere would start from', async () => {
  await opened({ origin: null });
  assert.equal(row(), null);
  assert.equal(space(), null);
});

test('the row keeps its place while the first answer is awaited', async () => {
  const { app } = await opened({ isAwaited: true });
  assert.ok(space());
  assert.equal(row(), null);
  await app.next()[0].answer(answerOf(HOME));
  assert.ok(row());
  assert.equal(space(), null);
});

test('a saved answer names its start from the first frame', async () => {
  await opened({ isAwaited: true, keptNext: answerOf(HOME) });
  assert.equal(row().querySelector('span').textContent, 'From KR MRT');
});

test('Change asks for the same trip from the new start, and Next goes back to the plan', async () => {
  const { app, pick } = await opened();
  await tap(row());
  assert.equal(row().getAttribute('aria-expanded'), 'true');
  assert.match($('.where-box .hint').textContent, /Allow location for this site/);
  await pick('UTown');
  const { query } = app.next().at(-1);
  assert.equal(query.to, 'COM1-0212');
  assert.equal(query.from, 'UTOWN');
  assert.equal(query.arriveBy, String(AT_TEN));
  assert.equal(app.asked.filter((x) => x.method !== 'GET').length, 0);
  await app
    .next()
    .at(-1)
    .answer(answerOf({ label: 'UTown', text: 'From UTown' }));
  assert.equal(row().querySelector('span').textContent, 'From UTown');
  assert.equal($('#trip-from'), null);
  assert.match($('#trip-arrive').textContent, /Arrive by 10:00/);
  await tap(row());
  await tap($('.where-box .link-btn'));
  assert.equal(app.next().at(-1).query.from, undefined);
  assert.equal(app.next().at(-1).query.to, 'COM1-0212');
  await tap(chip('Next'));
  assert.deepEqual(Object.keys(app.next().at(-1).query).sort(), []);
});

test('Change for a trip home keeps Home as the destination', async () => {
  const { app, pick } = await opened({ origin: { ...HOME, trip: { place: '_home', label: 'Home' } } });
  await tap(row());
  await pick('UTown');
  assert.equal(app.next().at(-1).query.place, '_home');
  assert.equal(app.next().at(-1).query.from, 'UTOWN');
});

test('pressing Change again, or Cancel, closes the search and asks nothing', async () => {
  const { app } = await opened();
  const asked = app.next().length;
  await tap(row());
  await tap(row());
  assert.equal($('.where-box'), null);
  await tap(row());
  await tap($('.where-box .trip-x'));
  assert.equal($('.where-box'), null);
  assert.equal(app.next().length, asked);
});

test('the row goes when location is allowed again, and comes back when it is refused, each with one new answer', async () => {
  const { app, place } = await opened();
  await tap(row());
  await place.changes('granted');
  await drawn();
  assert.equal(app.next().length, 2);
  assert.ok(app.next().at(-1).query.lat);
  await app.next().at(-1).answer(answerOf(null));
  assert.equal(row(), null);
  assert.equal($('.where-box'), null);
  await place.changes('denied');
  await drawn();
  assert.equal(app.next().length, 3);
  assert.equal(app.next().at(-1).query.lat, undefined);
  assert.equal(row(), null);
  await app.next().at(-1).answer(answerOf(HOME));
  assert.ok(row());
});

test('refusing changes nothing about how often the card is asked for', async () => {
  const counts = [];
  for (const state of ['prompt', 'denied']) {
    const { app } = await opened({ state });
    counts.push([app.next().length, app.day().length, app.nearby().length]);
  }
  assert.deepEqual(counts[0], counts[1]);
});

test('in Chinese the row and its button are Chinese', async () => {
  await opened({ lang: 'zh', origin: { ...HOME, text: '从 KR MRT 出发' } });
  assert.equal(row().textContent.replace(/\s+/g, ' ').trim(), '从 KR MRT 出发 更改');
});

test('an answer that has gone old names no start until a new one comes', async () => {
  const old = answerOf(HOME, { card: { ...CARD.card, staleAt: new Date(NINE - 60_000).toISOString() } });
  const { app } = await opened({ isAwaited: true, keptNext: old });
  assert.equal(row(), null);
  assert.ok(space());
  await app.next()[0].answer(answerOf({ label: 'PGP', text: 'From PGP' }));
  assert.equal(row().querySelector('span').textContent, 'From PGP');
});
