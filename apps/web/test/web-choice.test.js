import test from 'node:test';
import assert from 'node:assert/strict';
import { $, CARD, DAY, NINE, cardText, openApp, setNow } from './_app.mjs';
import { settle } from './_dom.mjs';
import { pass } from './_clock.mjs';
import { refreshed } from './_world.mjs';
import { web } from './_web.mjs';

const LIST = CARD.card.compare;
const FIRST = LIST.rows.findIndex((r) => r.selected);
const [A, B] = [LIST.rows[FIRST + 1], LIST.rows[FIRST + 2]];
const withList = (compare) => ({ ...CARD, card: { ...CARD.card, compare } });
const following = (row) =>
  withList({
    ...LIST,
    rows: LIST.rows.map((r) => ({ ...r, selected: r === row, to: r === LIST.rows[FIRST] ? null : r.to })),
    chosen: row.to,
    choice: 'Your choice',
    reset: 'Use recommendation',
  });

const opener = () => $('.app-card .compare button');
const rows = () => [...document.querySelectorAll('.app-card .bus-row')];
const rowFor = (r) => rows().find((b) => b.textContent.includes(r.journey.bus.board));
const isLocked = () => rows().every((b) => b.getAttribute('aria-disabled') === 'true');
const pressed = () => rows().find((b) => b.getAttribute('aria-pressed') === 'true');
const note = () => $('.app-card .choice-note')?.textContent ?? null;
const saved = () => $('.app-card .saved-times')?.textContent ?? null;
const toastSaid = () => $('.toast.show [role="status"]')?.textContent ?? null;
const steps = (app) => app.asked.filter((x) => x.path === '/api/me/step');
const tap = async (el) => {
  el.click();
  await settle(20);
};
const setOnline = (on) => Object.defineProperty(navigator, 'onLine', { value: on, configurable: true });
const goOffline = async () => {
  setOnline(false);
  dispatchEvent(new Event('offline'));
  await settle(20);
};
const comeBack = async () => {
  setOnline(true);
  await refreshed();
};
const NOT_CHANGED = "Couldn't change buses. R2 at ~09:42 is selected.";
const UNSURE = 'Not confirmed yet. Checking again when the times refresh.';
const OFFLINE = "Offline · saved timesCan't change buses. R2 at ~09:42 is selected.";

async function comparing(card = CARD, options = {}) {
  const app = await openApp(options);
  await app.day()[0].answer(DAY);
  await app.next()[0].answer(card);
  await tap(opener());
  return app;
}

test.afterEach(() => {
  setOnline(true);
  setNow(NINE);
});

for (const when of ['before opening', 'before tapping'])
  test(`offline ${when}, the buses stay readable, say they are saved and cannot be chosen until fresh times come`, async () => {
    const app = await comparing();
    if (when === 'before opening') await tap(opener());
    await goOffline();
    if (when === 'before opening') await tap(opener());
    assert.equal(saved(), OFFLINE);
    assert.equal(rows().length, LIST.rows.length);
    assert.ok(isLocked());
    await tap(rowFor(A));
    await comeBack();
    assert.ok(isLocked(), 'back online, and the times are still the saved ones');
    assert.match(saved(), /^Saved times/);
    await app.next().at(-1).answer(CARD);
    assert.equal(saved(), null);
    assert.equal(isLocked(), false);
    assert.equal(steps(app).length, 0, 'the tap made offline is never sent');
    await tap(rowFor(A));
    assert.equal(steps(app).length, 1);
  });

test('times from a refresh that failed cannot be chosen from', async () => {
  const app = await comparing();
  await refreshed();
  await app.next().at(-1).fails();
  await app.day().at(-1).fails();
  assert.match(saved(), /^Saved times/);
  assert.ok(isLocked());
  await refreshed();
  await app.next().at(-1).answer(CARD);
  assert.equal(isLocked(), false);
});

test('a tap says it is saving on its own row and leaves the selected bus as it is', async () => {
  const app = await comparing();
  await tap(rowFor(A));
  assert.match(rowFor(A).textContent, /Saving…/);
  assert.equal(rowFor(A).getAttribute('aria-busy'), 'true');
  assert.match(pressed().textContent, /~09:42/);
  await steps(app)[0].answer(following(A));
  assert.match(pressed().textContent, /~09:50/);
  assert.equal(note(), null);
  assert.doesNotMatch(cardText(), /Saving…/);
});

test('two quick taps on different buses send only the first', async () => {
  const app = await comparing();
  rowFor(A).click();
  rowFor(B).click();
  await settle(20);
  await tap(rowFor(B));
  assert.deepEqual(
    steps(app).map((x) => x.body.to),
    [A.to],
  );
});

for (const [name, lose] of [
  ['lost', (x) => x.fails()],
  ['garbled', (x) => x.garbled()],
  ['a server error', (x) => x.answer({ error: 'broken' }, { status: 503 })],
]) {
  test(`when the reply is ${name} but the choice was saved, it shows as saved`, async () => {
    const app = await comparing();
    await tap(rowFor(A));
    const asked = app.next().length;
    await lose(steps(app)[0]);
    assert.match(rowFor(A).textContent, /Checking…/);
    assert.equal(note(), null, 'nothing is claimed before it is read back');
    assert.equal(app.next().length, asked + 1);
    await app.next().at(-1).answer(following(A));
    assert.match(pressed().textContent, /~09:50/);
    assert.match(opener().textContent, /Your choice/);
    assert.equal(note(), null);
    assert.equal(steps(app).length, 1);
  });

  test(`when the reply is ${name} and nothing was saved, it says so beside the bus tapped`, async () => {
    const app = await comparing();
    await tap(rowFor(A));
    await lose(steps(app)[0]);
    await app.next().at(-1).answer(CARD);
    assert.equal(note(), NOT_CHANGED);
    assert.equal(rowFor(A).nextElementSibling.textContent, NOT_CHANGED);
    assert.equal(isLocked(), false, 'the rider may try again');
    assert.equal(steps(app).length, 1, 'and nothing tries for them');
    await tap(rowFor(A));
    assert.equal(note(), null);
    assert.equal(steps(app).length, 2);
  });
}

test('a refusal is final: its reason is said and nothing is read back', async () => {
  const app = await comparing();
  const asked = app.next().length;
  await tap(rowFor(A));
  await steps(app)[0].answer({ error: 'too many bus choices today, reset another trip first' }, { status: 409 });
  assert.equal(note(), 'Too many bus choices today, reset another trip first. R2 at ~09:42 is selected.');
  assert.equal(app.next().length, asked);
});

test('while a choice is unconfirmed the times are saved ones, even with a connection, and nothing more can be chosen', async () => {
  const app = await comparing();
  await tap(rowFor(A));
  await steps(app)[0].fails();
  await app.next().at(-1).fails();
  assert.equal(note(), UNSURE);
  assert.equal(saved(), "Saved timesCan't change buses.");
  assert.ok(isLocked());
  await tap(rowFor(B));
  assert.equal(steps(app).length, 1);
});

for (const wasSaved of [true, false])
  test(`cut off while saving, a choice is unconfirmed until the connection is back, then ${wasSaved ? 'shows as saved' : 'as not changed'}`, async () => {
    const app = await comparing();
    await tap(rowFor(A));
    await goOffline();
    await steps(app)[0].fails();
    await app.next().at(-1).fails();
    assert.equal(note(), UNSURE);
    assert.equal(saved(), "Offline · saved timesCan't change buses.", 'no bus is said to be selected');
    assert.ok(isLocked());
    await comeBack();
    await app
      .next()
      .at(-1)
      .answer(wasSaved ? following(A) : CARD);
    assert.equal(note(), wasSaved ? null : NOT_CHANGED);
    assert.match(pressed().textContent, wasSaved ? /~09:50/ : /~09:42/);
    assert.equal(steps(app).length, 1, 'the choice is never sent again');
  });

test('a card asked for before the choice was lost does not settle it', async () => {
  const app = await comparing();
  await tap(rowFor(A));
  await refreshed();
  const during = app.next().at(-1);
  await steps(app)[0].fails();
  const back = app.next().at(-1);
  assert.notEqual(back, during);
  await during.answer(CARD);
  assert.match(rowFor(A).textContent, /Checking…/);
  await back.answer(following(A));
  assert.match(pressed().textContent, /~09:50/);
});

test('a card and a list asked for before a choice do not undo it when they land after', async () => {
  const app = await comparing();
  await refreshed();
  const [card, list] = [app.next().at(-1), app.day().at(-1)];
  await tap(rowFor(A));
  await steps(app)[0].answer(following(A));
  await card.answer(CARD);
  await list.answer(DAY);
  assert.match(pressed().textContent, /~09:50/);
  assert.match(opener().textContent, /Your choice/);
});

test('a bus chosen on another device meanwhile is the one named', async () => {
  const app = await comparing();
  await tap(rowFor(A));
  await steps(app)[0].fails();
  await app.next().at(-1).answer(following(B));
  assert.equal(note(), `Couldn't change buses. R2 at ~09:54 is selected.`);
  assert.match(pressed().textContent, /~09:54/);
});

test('an answer that follows another bus than the one sent is not taken as saved', async () => {
  const app = await comparing();
  await tap(rowFor(A));
  await steps(app)[0].answer(CARD);
  assert.equal(note(), NOT_CHANGED);
});

const keptAt = () => ({ headers: { 'x-terminus-cached': String(Date.now()) } });
const lostAndUnchanged = async (app) => {
  await tap(rowFor(A));
  await steps(app)[0].fails();
  await app.next().at(-1).answer(CARD);
  assert.equal(note(), NOT_CHANGED);
};
const cardComes = async (app, card, more) => {
  await refreshed();
  await app.next().at(-1).answer(card, more);
};
const movedTo = (board) =>
  withList({
    ...LIST,
    rows: LIST.rows.map((r, i) => (i === FIRST ? { ...r, journey: { ...r.journey, bus: { ...r.journey.bus, board } } } : r)),
  });

test('a choice saved after it was read back takes its note away for good', async () => {
  const app = await comparing();
  await lostAndUnchanged(app);
  await cardComes(app, CARD);
  assert.equal(note(), NOT_CHANGED, 'a card without the choice changes nothing');
  await cardComes(app, following(A));
  assert.equal(note(), null);
  assert.match(pressed().textContent, /~09:50/);
  await cardComes(app, CARD);
  assert.equal(note(), null, 'and it does not come back');
});

test('a choice stored by a reply whose card does not hold it takes its note away when a card does', async () => {
  const app = await comparing();
  await tap(rowFor(A));
  await steps(app)[0].answer(CARD);
  assert.equal(note(), NOT_CHANGED);
  await app.next().at(-1).answer(following(A));
  assert.equal(note(), null);
});

test('a refusal stays until the choice changes', async () => {
  const app = await comparing();
  await tap(rowFor(A));
  await steps(app)[0].answer({ error: 'too many bus choices today' }, { status: 409 });
  await cardComes(app, CARD);
  assert.equal(note(), 'Too many bus choices today. R2 at ~09:42 is selected.');
  await cardComes(app, following(B));
  assert.equal(note(), null);
});

test('a kept card is no read-back and does not open the choice again', async () => {
  const app = await comparing();
  await tap(rowFor(A));
  await steps(app)[0].fails();
  await app.next().at(-1).answer(CARD, keptAt());
  assert.equal(note(), UNSURE);
  assert.ok(isLocked());
  await cardComes(app, CARD, keptAt());
  assert.equal(note(), UNSURE);
  assert.ok(isLocked());
  await cardComes(app, CARD);
  assert.equal(note(), NOT_CHANGED);
  assert.equal(isLocked(), false);
});

test('a card asked for before the read-back failed settles nothing and keeps the buses locked', async () => {
  const app = await comparing();
  await tap(rowFor(A));
  await steps(app)[0].fails();
  const back = app.next().at(-1);
  await refreshed();
  const early = app.next().at(-1);
  assert.notEqual(early, back);
  await back.fails();
  assert.equal(note(), UNSURE);
  await early.answer(CARD);
  assert.equal(note(), UNSURE);
  assert.ok(isLocked());
  await cardComes(app, following(A));
  assert.equal(note(), null);
  assert.equal(isLocked(), false);
});

test('a failure is said once, however often the selected bus moves', async () => {
  const { toastText } = await web('account/profile.js');
  const speaker = () => document.querySelector('body > .sr-only[role="status"]');
  const app = await comparing();
  await lostAndUnchanged(app);
  await pass(60);
  assert.equal(speaker().textContent, NOT_CHANGED);
  speaker().textContent = '';
  await cardComes(app, movedTo('~09:43'));
  await pass(60);
  assert.match(note(), /~09:43/);
  assert.equal(speaker().textContent, '');
  await tap(opener());
  await tap(opener());
  await tap(rowFor(A));
  await tap(opener());
  await steps(app).at(-1).fails();
  await app.next().at(-1).answer(CARD);
  assert.equal(toastSaid(), NOT_CHANGED);
  toastText.set(null);
  await settle(20);
  await cardComes(app, movedTo('~09:44'));
  assert.match(note(), /~09:44/);
  assert.equal(toastText.get(), null);
  await tap(opener());
  await pass(60);
  assert.equal(speaker().textContent, '', 'nor when the list is opened again');
});

test('the list closed while saving still says when the choice was lost', async () => {
  const app = await comparing();
  await tap(rowFor(A));
  await tap(opener());
  assert.match(opener().textContent, /Saving…/);
  await steps(app)[0].fails();
  assert.match(opener().textContent, /Checking…/);
  await app.next().at(-1).answer(CARD);
  assert.equal(note(), NOT_CHANGED);
  assert.equal(toastSaid(), NOT_CHANGED);
  await tap(opener());
  assert.equal(rowFor(A).nextElementSibling.textContent, NOT_CHANGED);
  await tap(opener());
  assert.equal(note(), null, 'closing the list puts it away');
});

test('the way back to the recommended bus follows the same rules', async () => {
  const only = following(A);
  const kept = withList({ ...only.card.compare, rows: only.card.compare.rows.filter((r) => !r.recommended) });
  const app = await comparing(kept);
  const back = () => [...document.querySelectorAll('.app-card .buses .btn')].at(-1);
  assert.equal(back().textContent, 'Use recommendation');
  await tap(back());
  assert.equal(back().textContent, 'Saving…');
  await steps(app)[0].fails();
  await app.next().at(-1).answer(kept);
  assert.equal(back().nextElementSibling.textContent, "Couldn't change buses. D2 at ~09:50 is selected.");
  await tap(back());
  assert.deepEqual(steps(app).at(-1).body, { trip: LIST.trip, to: null });
  await steps(app).at(-1).fails();
  await app.next().at(-1).answer(CARD);
  assert.equal(note(), null);
  assert.doesNotMatch(cardText(), /Your choice/);
});

test('the words are in Chinese too', async () => {
  const app = await comparing(CARD, { lang: 'zh' });
  await tap(rowFor(A));
  assert.match(rowFor(A).textContent, /正在保存…/);
  await steps(app)[0].fails();
  await app.next().at(-1).answer(CARD);
  assert.equal(note(), '未能更换班次。当前选择的是 R2（~09:42）。');
  await goOffline();
  assert.equal(saved(), '离线 · 已保存的时间现在不能更换班次。当前选择的是 R2（~09:42）。');
});
