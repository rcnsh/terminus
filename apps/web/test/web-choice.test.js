import test from 'node:test';
import assert from 'node:assert/strict';
import CLASS_WALK from '../../../fixtures/answers/class-walk.json' with { type: 'json' };
import { $, CARD, DAY, NINE, cardText, drawn, openApp, setNow } from './_app.mjs';
import { settle } from './_dom.mjs';
import { pass } from './_clock.mjs';
import { web } from './_web.mjs';
import { refreshed } from './_world.mjs';

const { keepChoice, rowOf, told } = await web('account/choice.js');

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
const removal = (app) => app.signals().at(-1);
const removes = () => tap($('#tab-now .remove-today'));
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

test('a card that also changes its summary does not keep the failure from a screen reader', async () => {
  const app = await comparing();
  await pass(60);
  await tap(rowFor(A));
  await steps(app)[0].fails();
  const { journey } = CARD.card;
  const bus = { ...journey.bus, board: '~09:43' };
  const later = { ...CARD, card: { ...CARD.card, journey: { ...journey, bus } } };
  await app.next().at(-1).answer(later);
  assert.equal(note(), NOT_CHANGED);
  await pass(60);
  const said = $('body > .sr-only[role="status"]').textContent;
  assert.ok(said.includes(NOT_CHANGED) && said.includes('~09:43'), said);
});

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

test('closing the list and opening it again does not unlock a choice that is unconfirmed', async () => {
  const app = await comparing();
  await tap(rowFor(A));
  await steps(app)[0].fails();
  await app.next().at(-1).fails();
  assert.equal(note(), UNSURE);
  await tap(opener());
  await tap(opener());
  assert.equal(rows().length, LIST.rows.length);
  assert.equal(isLocked(), true);
});

const goesTo = (i) => tap(document.querySelectorAll('.app-chips button')[i]);
const reopened = async () => {
  await tap(opener());
  assert.equal(rows().length, LIST.rows.length);
};

for (const when of ['before', 'after'])
  test(`a list closed while unconfirmed stays locked after a visit to another place, when the check failed ${when} leaving`, async () => {
    const app = await comparing();
    await tap(rowFor(A));
    await steps(app)[0].fails();
    const back = app.next().at(-1);
    if (when === 'before') await back.fails();
    await goesTo(1);
    if (when === 'after') await back.fails();
    await goesTo(0);
    await reopened();
    assert.equal(isLocked(), true);
    await tap(opener());
    await reopened();
    assert.match(saved(), /^Saved times/);
    assert.equal(isLocked(), true);
    await tap(rowFor(A));
    assert.equal(steps(app).length, 1, 'nothing is chosen from times that are not fresh');
    await app.next().at(-1).answer(CARD);
    assert.equal(saved(), null);
    assert.equal(isLocked(), false);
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

test('a choice saved after the connection came back opens the buses at once', async () => {
  const app = await comparing();
  await tap(rowFor(A));
  await goOffline();
  assert.match(saved(), /^Offline/);
  setOnline(true);
  dispatchEvent(new Event('online'));
  await settle(20);
  assert.match(saved(), /^Saved times/);
  await steps(app)[0].answer(following(A));
  assert.equal(app.next().at(-1).done, false, 'nothing else has come');
  assert.equal(saved(), null);
  assert.equal(isLocked(), false);
  assert.match(pressed().textContent, /~09:50/);
});

test('a save that an answer to a later button overtook does not say the bus it shows was not chosen', async () => {
  const app = await comparing();
  await tap(rowFor(A));
  await removes();
  await removal(app).answer(following(A));
  await steps(app)[0].answer(CARD);
  assert.equal(note(), null);
  assert.match(pressed().textContent, /~09:50/);
  assert.equal(isLocked(), false);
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

const overtaken = async (app, card) => {
  await tap(rowFor(A));
  await steps(app)[0].fails();
  const back = app.next().at(-1);
  await refreshed();
  const newer = app.next().at(-1);
  assert.notEqual(newer, back);
  if (card) await newer.answer(card);
  return { back, newer };
};

test('a read-back that lands after a newer card does not call the choice in force a failure', async () => {
  const app = await comparing();
  const { back } = await overtaken(app, following(A));
  assert.equal(note(), null);
  assert.match(pressed().textContent, /~09:50/);
  await back.answer(CARD);
  assert.equal(note(), null);
  assert.equal(toastSaid(), null);
  assert.match(pressed().textContent, /~09:50/);
  assert.equal(isLocked(), false);
});

test('a newer card without the choice says it failed, whatever the read-back says later', async () => {
  for (const late of [(x) => x.answer(CARD), (x) => x.fails()]) {
    const app = await comparing();
    const { back } = await overtaken(app, CARD);
    assert.equal(note(), NOT_CHANGED);
    await late(back);
    assert.equal(note(), NOT_CHANGED);
    assert.equal(saved(), null);
    assert.equal(isLocked(), false);
  }
});

test('fresh times for the next trip stay open when the read-back they overtook lands or fails', async () => {
  for (const late of [(x) => x.answer(CARD), (x) => x.fails()]) {
    const app = await comparing();
    const { back } = await overtaken(app, withList({ ...LIST, trip: 'the next trip' }));
    await late(back);
    await tap(opener());
    assert.equal(rows().length, LIST.rows.length);
    assert.equal(note(), null);
    assert.equal(saved(), null);
    assert.equal(isLocked(), false);
  }
});

test('a read-back that lands before the newer card asked for leaves the last word to that card', async () => {
  const app = await comparing();
  const { back, newer } = await overtaken(app);
  await back.answer(CARD);
  assert.equal(note(), NOT_CHANGED);
  await newer.answer(following(A));
  assert.equal(note(), null);
  assert.match(pressed().textContent, /~09:50/);
});

test('a card asked for after a read-back that failed settles the choice', async () => {
  for (const [card, said] of [
    [CARD, NOT_CHANGED],
    [following(A), null],
  ]) {
    const app = await comparing();
    const { back, newer } = await overtaken(app);
    await back.fails();
    assert.equal(note(), UNSURE);
    assert.ok(isLocked());
    await newer.answer(card);
    assert.equal(note(), said);
    assert.equal(isLocked(), false);
  }
});

test('the reply to a button pressed before the choice was lost settles nothing and keeps the buses locked', async () => {
  const app = await comparing();
  await tap(rowFor(A));
  await removes();
  await steps(app)[0].fails();
  await app.next().at(-1).fails();
  assert.equal(note(), UNSURE);
  await removal(app).answer(CARD);
  assert.equal(note(), UNSURE);
  assert.ok(isLocked());
});

test('the reply to a button pressed before the choice was lost settles it when it shows the choice', async () => {
  const app = await comparing();
  await tap(rowFor(A));
  await removes();
  await steps(app)[0].fails();
  await app.next().at(-1).fails();
  await removal(app).answer(following(A));
  assert.equal(note(), null);
  assert.match(pressed().textContent, /~09:50/);
});

test('a card that comes while the choice is saving does not call it a failure', async () => {
  const app = await comparing();
  await lostAndUnchanged(app);
  await tap(rowFor(A));
  await cardComes(app, CARD);
  assert.equal(note(), null);
  assert.match(rowFor(A).textContent, /Saving…/);
  await steps(app).at(-1).answer(following(A));
  assert.match(pressed().textContent, /~09:50/);
});

test('the reply to another button that shows the choice takes its note away', async () => {
  const app = await comparing();
  await lostAndUnchanged(app);
  await removes();
  await removal(app).answer(following(A));
  assert.equal(note(), null);
  assert.match(pressed().textContent, /~09:50/);
});

test('a stored choice missing from its reply keeps its note when another bus was chosen before', async () => {
  const app = await comparing(following(B));
  await tap(rowFor(A));
  await steps(app)[0].answer(following(B));
  assert.equal(note(), "Couldn't change buses. R2 at ~09:54 is selected.");
  await cardComes(app, CARD);
  assert.equal(note(), NOT_CHANGED);
  await cardComes(app, following(A));
  assert.equal(note(), null);
});

const closeToast = async () => {
  if (toastSaid()) await tap($('.toast-close'));
};
const speaks = async () => {
  const speaker = document.querySelector('body > .sr-only[role="status"]');
  const all = async () => {
    await drawn();
    await pass(60);
    const said = [speaker.textContent, toastSaid()].filter(Boolean);
    speaker.textContent = '';
    await closeToast();
    return said;
  };
  await all();
  return { all };
};
const openTab = async (name) => {
  await tap($(`.tabbar a[data-tab="${name}"]`));
  await pass(400);
  await drawn();
};
const laysOutHidden = (t) => {
  const real = Element.prototype.getClientRects;
  Element.prototype.getClientRects = function () {
    return this.closest('[hidden]') ? [] : [{}];
  };
  t.after(() => (Element.prototype.getClientRects = real));
};

test('a choice that fails while another tab is open is said there once, and not again on Now', async (t) => {
  const app = await comparing();
  laysOutHidden(t);
  const speech = await speaks();
  await tap(rowFor(A));
  await openTab('buses');
  assert.ok($('#tab-now').hidden);
  await speech.all();
  await steps(app)[0].fails();
  await app.next().at(-1).answer(CARD);
  await drawn();
  assert.equal(toastSaid(), NOT_CHANGED, 'on screen as well as spoken');
  assert.deepEqual(await speech.all(), [NOT_CHANGED]);
  await openTab('now');
  assert.equal($('#tab-now').hidden, false);
  assert.equal(note(), NOT_CHANGED);
  assert.deepEqual(await speech.all(), []);
});

test('a choice that fails just after a tap on another tab is said on that tab', async (t) => {
  const app = await comparing();
  laysOutHidden(t);
  const speech = await speaks();
  await tap(rowFor(A));
  await steps(app)[0].fails();
  await speech.all();
  await tap($('.tabbar a[data-tab="buses"]'));
  assert.deepEqual([$('#tab-now').hidden, $('#tab-now').inert], [false, true], 'the old tab is still drawn');
  await app.next().at(-1).answer(CARD);
  await drawn();
  assert.equal(toastSaid(), NOT_CHANGED);
  await openTab('buses');
  assert.ok($('#tab-now').hidden);
  assert.deepEqual(await speech.all(), [NOT_CHANGED]);
});

const recommending = (row) => {
  const first = { svc: CARD.leave.svc, stop: CARD.leave.stopCode, board: CARD.leave.board };
  const rows = LIST.rows.map((r) => ({ ...r, selected: r === row, recommended: r === row, to: r === row ? null : (r.to ?? first) }));
  return onlyBus(row, withList({ ...LIST, rows }));
};

test('a failure goes without a word once its bus is the recommended one', async () => {
  for (const ends of [[{ error: 'That bus has gone' }, { status: 409 }], [CARD]]) {
    const app = await comparing();
    await tap(rowFor(A));
    await steps(app)[0].answer(...ends);
    assert.match(note(), /R2 at ~09:42 is selected\.$/);
    await cardComes(app, recommending(A));
    assert.match(pressed().textContent, new RegExp(A.journey.bus.board));
    assert.deepEqual([note(), toastSaid(), isLocked()], [null, null, false]);
  }
});

test('a failure said beside its bus is not said again when the list is closed', async () => {
  const app = await comparing();
  const speech = await speaks();
  await tap(rowFor(A));
  await steps(app)[0].fails();
  await app.next().at(-1).answer(CARD);
  assert.deepEqual(await speech.all(), [NOT_CHANGED]);
  await cardComes(app, withList({ ...LIST, rows: LIST.rows.filter((r) => r !== A) }));
  assert.equal(note(), NOT_CHANGED);
  assert.deepEqual(await speech.all(), [], 'nor when its row goes and the note moves');
});

test('a failure is said once, however often the selected bus moves', async () => {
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
  await closeToast();
  await cardComes(app, movedTo('~09:44'));
  assert.match(note(), /~09:44/);
  assert.equal(toastSaid(), null);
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

const LAST = LIST.rows.filter((r) => !r.selected).reduce((x, y) => (Date.parse(x.leaveAt) > Date.parse(y.leaveAt) ? x : y));
const LAST_LEAVES = Date.parse(LAST.leaveAt);
const staleAt = (ms) => ({ ...CARD, card: { ...CARD.card, staleAt: new Date(ms).toISOString() } });
const LATE = staleAt(LAST_LEAVES + 600_000);
const justBefore = async (card) => {
  setNow(LAST_LEAVES - 2_000);
  const app = await comparing(card);
  await tap(rowFor(LAST));
  return app;
};
const bothShut = () => assert.deepEqual([rows().length, isLocked()], [2, true]);
const GONE = [{ error: 'That bus has gone' }, { status: 409 }];

for (const when of ['saving', 'checking'])
  test(`the last bus leaving while a choice is ${when} leaves the open list up, closed to taps, until the choice has ended`, async () => {
    const app = await justBefore(LATE);
    if (when === 'checking') await steps(app)[0].fails();
    await pass(3_000);
    bothShut();
    assert.match(rowFor(LAST).textContent, when === 'saving' ? /Saving…/ : /Checking…/);
    if (when === 'saving') await steps(app)[0].answer(...GONE);
    else await app.next().at(-1).answer(LATE);
    assert.match(note(), when === 'saving' ? /^That bus has gone/ : /^Couldn't change buses/);
    bothShut();
    await tap(rowFor(LAST));
    assert.equal(steps(app).length, 1);
    await tap(opener());
    assert.ok(!opener(), 'closed, it goes with its buses');
  });

test('the last bus leaving while a choice is saving says a refusal even with the list closed', async () => {
  const app = await justBefore(LATE);
  await tap(opener());
  await pass(3_000);
  await steps(app)[0].answer(...GONE);
  assert.match(toastSaid(), /^That bus has gone/);
});

test('the last bus leaving under a failure leaves the list and its words up until the list is closed', async () => {
  const app = await justBefore(LATE);
  await steps(app)[0].answer(...GONE);
  await pass(3_000);
  assert.match(note(), /^That bus has gone/);
  bothShut();
  await tap(opener());
  assert.ok(!opener());
});

test('a choice saved after the last bus has left shows as saved, with the way back', async () => {
  const app = await justBefore(LATE);
  await pass(3_000);
  await steps(app)[0].answer({ ...LATE, card: { ...following(LAST).card, staleAt: LATE.card.staleAt } });
  assert.match(pressed().textContent, new RegExp(LAST.journey.bus.board));
  assert.equal(note(), null);
  assert.equal(isLocked(), false);
});

test('a refresh without a list keeps the one a choice is being sent from, and a refusal then has no bus to name', async () => {
  const app = await justBefore(LATE);
  await refreshed();
  await app
    .next()
    .at(-1)
    .answer({ ...LATE, card: { ...LATE.card, compare: undefined } });
  bothShut();
  assert.match(rowFor(LAST).textContent, /Saving…/);
  await steps(app)[0].answer(...GONE);
  assert.deepEqual([note(), rows().length, Boolean(opener())], [null, 0, false]);
  assert.equal(toastSaid(), 'That bus has gone.');
});

const BARE = withList(undefined);
const ANOTHER = withList({ ...LIST, trip: 'another' });
const WALK = { ...CLASS_WALK, dest: CARD.dest, card: { ...CLASS_WALK.card, tripId: CARD.card.tripId } };
const FAILED = "Couldn't change buses.";
for (const [ending, lands, said] of [
  ['failed', (app) => app.next().at(-1).answer(CARD), NOT_CHANGED],
  ['was not confirmed', (app) => app.next().at(-1).fails(), UNSURE],
])
  for (const [what, card, buttons] of [
    ['without a list', BARE, 0],
    ['for another trip', ANOTHER, 1],
    ['that is all walking', WALK, 0],
  ])
    test(`a card ${what} ends a choice that ${ending}, and its list goes`, async () => {
      const app = await comparing();
      await tap(rowFor(A));
      await steps(app)[0].fails();
      await lands(app);
      assert.equal(note(), said);
      await refreshed();
      await app.next().at(-1).answer(card);
      assert.deepEqual([note(), saved(), rows().length], [null, null, 0]);
      assert.equal(toastSaid(), said === UNSURE && card !== ANOTHER ? FAILED : null);
      assert.equal(document.querySelectorAll('.app-card .compare button').length, buttons);
      await refreshed();
      await app.next().at(-1).answer(CARD);
      assert.equal(note(), null, 'it does not come back with the list');
      assert.equal(isLocked(), false);
    });

const onlyBus = (row, card = BARE) => ({
  ...card,
  leave: { ...CARD.leave, svc: row.to.svc, stopCode: row.to.stop, board: row.to.board },
});

test('a choice lost as the other buses leave is said once, outside the list, in the words of the rider', async () => {
  for (const [lang, said] of [
    ['en', FAILED],
    ['zh', '未能更换班次。'],
  ]) {
    const app = await comparing(CARD, { lang });
    const speech = await speaks();
    await tap(rowFor(A));
    await speech.all();
    await steps(app)[0].fails();
    await speech.all();
    await app.next().at(-1).answer(BARE);
    await drawn();
    assert.deepEqual([note(), rows().length, toastSaid()], [null, 0, said]);
    assert.deepEqual(await speech.all(), [said]);
    await refreshed();
    await app.next().at(-1).answer(BARE);
    assert.deepEqual(await speech.all(), []);
  }
});

test('the way back failed only if a card without a list still has the bus chosen before', async () => {
  for (const [what, ends, card, said] of [
    ['lost, and the bus is the same', (one) => one.fails(), onlyBus(A), FAILED],
    ['lost, and the bus is another', (one) => one.fails(), BARE, null],
    ['lost, and the trip is a walk', (one) => one.fails(), WALK, null],
    ['refused', (one) => one.answer(...GONE), BARE, 'That bus has gone.'],
  ]) {
    const only = following(A);
    const app = await comparing(withList({ ...only.card.compare, rows: only.card.compare.rows.filter((r) => !r.recommended) }));
    await refreshed();
    await tap([...document.querySelectorAll('.app-card .buses .btn')].at(-1));
    await app.next().at(-1).answer(card);
    await ends(steps(app)[0]);
    if (app.next().at(-1).done !== true) await app.next().at(-1).answer(card);
    assert.deepEqual([note(), toastSaid()], [null, said], what);
  }
});

const boardsAt = (min) => `2026-08-27T01:${min}Z`;
const busRow = (min, { isSelected = false, isRecommended = false } = {}) => {
  const { journey } = LIST.rows[FIRST];
  return {
    ...LIST.rows[FIRST],
    to: isRecommended ? null : { svc: 'R2', stop: 'PGP', board: boardsAt(min) },
    selected: isSelected,
    recommended: isRecommended,
    journey: { ...journey, boardAt: boardsAt(min) },
  };
};
const catching = (min) => ({ ...BARE, leave: { ...BARE.leave, board: boardsAt(min) } });
async function choosing(one, send, back = null, shown = null) {
  const said = [];
  const choice = keepChoice({ send, readBack: async () => back, shown: () => shown, stamp: () => 1, tell: (text) => said.push(text) });
  await choice.choose({ trip: LIST.trip, ...one });
  return { said, one: choice.tried.get() };
}
const refuses = () => Promise.reject(Object.assign(new Error('That bus has gone.'), { status: 409 }));
const loses = () => Promise.reject(new TypeError('offline'));

test('the note is under the bus tapped or under none, never under another of its service', async () => {
  const [mine, next, last] = [busRow('43:00'), busRow('45:00'), busRow('41:00')];
  const rows = [last, mine, next, LIST.rows[FIRST + 1]];
  const { one } = await choosing({ to: mine.to, rows }, refuses, null, withList({ ...LIST, rows }));
  assert.equal(rowOf(rows, one), mine);
  const later = busRow('43:45');
  assert.equal(rowOf([last, later, next], one), later, 'its time moved');
  const best = busRow('43:00', { isRecommended: true });
  assert.equal(rowOf([best, next], one), best, 'it is the recommended one now');
  for (const left of [[next], [last], [last, next], [busRow('44:00'), next]]) assert.equal(rowOf(left, one), null);
});

test('with two buses of a service close together, a card without a list is the nearer one', async () => {
  const rows = [busRow('43:00'), busRow('45:00', { isSelected: true })];
  for (const [min, said] of [
    ['43:00', []],
    ['43:45', []],
    ['44:00', [FAILED]],
    ['45:00', [FAILED]],
  ])
    assert.deepEqual((await choosing({ to: rows[0].to, rows }, loses, catching(min))).said, said, min);
});

test('the way back to a bus close to the one chosen before failed only if the card still has the one before', async () => {
  const rows = [busRow('43:00', { isRecommended: true }), busRow('45:00', { isSelected: true })];
  for (const was of [rows[1].to, { ...rows[1].to, board: boardsAt('44:00') }])
    for (const [min, said] of [
      ['43:00', []],
      ['43:45', []],
      ['45:00', [FAILED]],
      ['45:30', [FAILED]],
    ])
      assert.deepEqual((await choosing({ to: null, was, rows }, loses, catching(min))).said, said, `${min}, sent as ${was.board}`);
});

test('a failure is said for a card without a list only if the rider has not been told', async () => {
  for (const isTold of [false, true]) {
    const said = [];
    const choice = keepChoice({
      send: async () => Promise.reject(new TypeError('offline')),
      readBack: async () => CARD,
      shown: () => CARD,
      stamp: () => 1,
      tell: (text) => said.push(text),
    });
    await choice.choose({ trip: LIST.trip, to: A.to, keptUntil: A.keptUntil });
    assert.equal(choice.tried.get().state, 'failed');
    if (isTold) told.add(choice.tried.get());
    choice.heard(BARE, 2);
    assert.equal(choice.tried.get(), null);
    assert.deepEqual(said, isTold ? [] : [FAILED]);
  }
});

test('the way back has no time at which it ends', async () => {
  const said = [];
  const card = { ...onlyBus(A), asOf: new Date(LAST_LEAVES).toISOString() };
  const choice = keepChoice({
    send: async () => Promise.reject(new TypeError('offline')),
    readBack: async () => card,
    shown: () => CARD,
    stamp: () => 1,
    tell: (text) => said.push(text),
  });
  await choice.choose({ trip: 'place:home', to: null, was: A.to, keptUntil: LIST.rows[FIRST].keptUntil });
  assert.deepEqual(said, [FAILED]);
});

test('a save the server answered is not put down to the time', async () => {
  const app = await comparing();
  await tap(rowFor(A));
  await steps(app)[0].answer({ ...CARD, asOf: A.to.board });
  assert.equal(note(), NOT_CHANGED);
});

test('a failure names the bus a later card has selected, even when its other buses have left', async () => {
  const app = await comparing(LATE);
  await tap(rowFor(A));
  await steps(app)[0].answer(...GONE);
  await refreshed();
  await app.next().at(-1).answer(LATE);
  assert.match(note(), /R2 at ~09:42 is selected/);
  setNow(LAST_LEAVES + 1_000);
  await refreshed();
  const moved = following(B).card.compare;
  const last = { ...LATE, card: { ...LATE.card, compare: { ...moved, chosen: LIST.chosen, reset: undefined } } };
  await app.next().at(-1).answer(last);
  assert.equal(note(), `That bus has gone. ${B.journey.bus.svc} at ${B.journey.bus.board} is selected.`);
  assert.match(pressed().textContent, new RegExp(B.journey.bus.board));
  assert.ok(isLocked());
});

test('a card without a list for another destination leaves the choice made for this one', async () => {
  const app = await comparing();
  await tap(rowFor(A));
  await steps(app)[0].fails();
  await app.next().at(-1).fails();
  assert.equal(note(), UNSURE);
  const chips = () => [...document.querySelectorAll('.app-chips button')];
  await tap(chips()[1]);
  await app.next().at(-1).answer(BARE);
  await tap(chips()[0]);
  if (!rows().length) await tap(opener());
  assert.equal(note(), UNSURE);
});

test('a card that goes old while a failure is shown keeps the failure up', async () => {
  const app = await justBefore(staleAt(LAST_LEAVES - 1_000));
  await steps(app)[0].answer(...GONE);
  await pass(3_000);
  assert.match(cardText(), /Updating times…|These times are old/);
  assert.match(note(), /^That bus has gone/);
  bothShut();
  await tap(opener());
  assert.equal(note(), null);
});
