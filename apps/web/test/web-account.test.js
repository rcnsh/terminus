import test from 'node:test';
import assert from 'node:assert/strict';

import {
  answer,
  app,
  big,
  calls,
  CHOSEN,
  comparing,
  draw,
  GOLDEN,
  html,
  KEPT,
  plain,
  pressIn,
  previewed,
  rejections,
  saves,
  toastText,
} from './_account.mjs';
import { settle } from './_dom.mjs';

test('with nobody here, a warm-up of Settings that fails is left for Start to try again', () => {
  assert.ok(document.querySelector('.welcome'), 'the start page is up');
  assert.deepEqual(
    rejections.map((e) => String(e)),
    [],
    'nothing is left unhandled',
  );
});

test('the preview shows the newest answer asked for, not the last to arrive', async (t) => {
  const box = draw(t, html`<${app.Preview} />`);
  await settle();
  assert.equal(calls.next.length, 1, 'asked once on opening');
  saves.set((n) => n + 1);
  await settle();
  assert.equal(calls.next.length, 2, 'asked again after a save');
  calls.next[1].answer(answer('After the save'));
  await settle();
  assert.equal(box.querySelector('.big')?.textContent, 'After the save');
  calls.next[0].answer(answer('Before the save'));
  await settle();
  assert.equal(box.querySelector('.big')?.textContent, 'After the save', 'the older answer does not take its place');
});

test('a failure arriving late does not take a newer answer off the preview', async (t) => {
  const was = calls.next.length;
  const box = draw(t, html`<${app.Preview} />`);
  await settle();
  saves.set((n) => n + 1);
  await settle();
  assert.equal(calls.next.length, was + 2);
  calls.next[was + 1].answer(answer('Latest'));
  await settle();
  calls.next[was].answer({ error: 'down' }, 503);
  await settle();
  assert.equal(box.querySelector('.big')?.textContent, 'Latest');
  assert.equal(box.textContent.includes('Preview unavailable'), false);
});

for (const name of ['Preview', 'Peek'])
  for (const button of ['Not going', 'Undo'])
    test(`${name}: an answer asked for before ${button} was pressed does not take the place of the reply`, async (t) => {
      const box = await previewed(t, app[name]);
      saves.set((n) => n + 1);
      await settle();
      const before = calls.next.at(-1);
      pressIn(box, button);
      await settle();
      calls.pressed.at(-1).answer(plain('After the press'));
      await settle();
      assert.equal(big(box), 'After the press');
      before.answer(plain('Before the press'));
      await settle();
      assert.equal(big(box), 'After the press');
    });

test('a reply to a press that something newer was asked after is shown, then asked for again', async (t) => {
  const box = await previewed(t);
  pressIn(box, 'Not going');
  await settle();
  saves.set((n) => n + 1);
  await settle();
  calls.next.at(-1).answer(plain('After the save'));
  await settle();
  const asked = calls.next.length;
  calls.pressed.at(-1).answer(plain('Before the save'));
  await settle();
  assert.equal(big(box), 'Before the save');
  assert.equal(calls.next.length, asked + 1);
  calls.next.at(-1).answer(plain('After both'));
  await settle();
  assert.equal(big(box), 'After both');
});

for (const button of ['Not going', 'Undo'])
  test(`${button} that fails says so and leaves the card as it was`, async (t) => {
    const box = await previewed(t);
    pressIn(box, button);
    await settle();
    calls.pressed.at(-1).answer({ error: 'It did not work' }, 500);
    await settle();
    assert.deepEqual(toastText.get(), { text: 'It did not work.', error: true });
    assert.equal(big(box), 'Before the press');
    assert.ok([...box.querySelectorAll('button')].every((x) => !x.textContent.includes(button) || !x.disabled));
  });

test('the account page takes no kept card for a read-back, nor opens the choice for one', async (t) => {
  const page = await comparing(t);
  await page.tap();
  calls.pressed.at(-1).fails();
  await settle();
  calls.next.at(-1).answer(GOLDEN, 200, KEPT);
  await settle();
  assert.match(page.note(), /^Not confirmed yet/);
  assert.ok(page.isLocked());
  await page.again(GOLDEN, KEPT);
  assert.match(page.note(), /^Not confirmed yet/);
  assert.ok(page.isLocked());
  await page.again(CHOSEN);
  assert.equal(page.note(), null);
  assert.equal(page.isLocked(), false);
});

test('closing the list on the account page does not unlock a choice that is unconfirmed', async (t) => {
  for (const fails of [(x) => x.fails(), (x) => x.answer(GOLDEN, 200, KEPT)]) {
    const page = await comparing(t);
    await page.tap();
    calls.pressed.at(-1).fails();
    await settle();
    fails(calls.next.at(-1));
    await settle();
    assert.match(page.note(), /^Not confirmed yet/);
    for (let i = 0; i < 2; i++) {
      page.box.querySelector('.compare button').click();
      await settle();
    }
    assert.match(page.saved(), /^Saved times/);
    assert.ok(page.isLocked());
  }
});

test('the account page judges a lost choice by a newer card, not by a read-back that lands after it', async (t) => {
  for (const [card, said] of [
    [CHOSEN, null],
    [GOLDEN, /^Couldn't change buses\./],
  ]) {
    const page = await comparing(t);
    await page.tap();
    calls.pressed.at(-1).fails();
    await settle();
    const back = calls.next.at(-1);
    await page.again(card);
    back.answer(GOLDEN);
    await settle();
    if (said) assert.match(page.note(), said);
    else assert.equal(page.note(), null);
    assert.equal(page.isLocked(), false);
  }
});

test('a class skipped in the preview: the message has its name and Undo, and a late undo says why', async (t) => {
  const box = await previewed(t);
  const until = new Date(Date.parse(GOLDEN.asOf) + 600_000).toISOString();
  const actions = [{ id: 'reset', label: 'Undo: going to GEA1000', trip: 'a', until }];
  pressIn(box, 'Not going');
  await settle();
  assert.equal(toastText.get(), null, 'not before the server has it');
  calls.pressed.at(-1).answer({ ...GOLDEN, card: { ...GOLDEN.card, actions } });
  await settle();
  const { text, action } = toastText.get();
  assert.deepEqual([text, action.label], ['GEA1000 removed from today', 'Undo']);
  toastText.set(null);
  const sent = calls.pressed.length;
  action.run();
  await settle();
  assert.equal(calls.pressed.length, sent + 1);
  calls.pressed.at(-1).answer({ error: 'Too late to undo. GEA1000 is still removed from today.' }, 409);
  await settle();
  assert.deepEqual(toastText.get(), { text: 'Too late to undo. GEA1000 is still removed from today.', error: true });
});

const undoOf = (trip, minutes) => ({
  id: 'reset',
  label: 'Undo',
  trip,
  until: new Date(Date.parse(GOLDEN.asOf) + minutes * 60_000).toISOString(),
});
const holding = (...actions) => ({ ...GOLDEN, card: { ...GOLDEN.card, actions } });
const NOT_GOING = { id: 'skipped', label: 'Not going', trip: 'a' };

for (const [what, card, isOver] of [
  ['has the class back', holding(NOT_GOING), true],
  ['has the class back and another class’s Undo', holding(NOT_GOING, undoOf('b', 11)), true],
  ['has no Undo', holding(), true],
  ['only has the Undo of an earlier skip', holding(undoOf('b', 9)), true],
  ['still has its Undo', holding(undoOf('a', 10)), false],
  ['has the Undo of a later skip', holding(undoOf('b', 11)), false],
])
  test(`the account page: the next card ${what}, and the message ${isOver ? 'goes' : 'stays'}`, async (t) => {
    const box = await previewed(t);
    saves.set((n) => n + 1);
    await settle();
    const before = calls.next.at(-1);
    pressIn(box, 'Not going');
    await settle();
    calls.pressed.at(-1).answer(holding(undoOf('a', 10)));
    await settle();
    before.answer(card);
    await settle();
    assert.equal(toastText.get()?.text, 'GEA1000 removed from today', 'a card asked for before the skip lands late');
    saves.set((n) => n + 1);
    await settle();
    calls.next.at(-1).answer(card);
    await settle();
    assert.equal(toastText.get()?.text, isOver ? undefined : 'GEA1000 removed from today');
  });

test('the account page: a bus chosen before the skip was answered does not end its message', async (t) => {
  const page = await comparing(t);
  saves.set((n) => n + 1);
  await settle();
  calls.next.at(-1).answer({ ...GOLDEN, card: { ...GOLDEN.card, actions: [NOT_GOING] } });
  await settle();
  pressIn(page.box, 'Not going');
  await settle();
  const skip = calls.pressed.at(-1);
  await page.tap();
  const bus = calls.pressed.at(-1);
  assert.notEqual(bus, skip);
  skip.answer(holding(undoOf('a', 10)));
  await settle();
  bus.answer({ ...CHOSEN, card: { ...CHOSEN.card, actions: [NOT_GOING] } });
  await settle();
  assert.equal(toastText.get()?.text, 'GEA1000 removed from today');
});

test('a failure shown in the open preview bar is not said again for the card laid out nowhere', async (t) => {
  const real = Element.prototype.getClientRects;
  Element.prototype.getClientRects = function () {
    return this.closest('.peek') ? [{}] : [];
  };
  t.after(() => (Element.prototype.getClientRects = real));
  const page = await comparing(t, app.Peek);
  await page.tap();
  calls.pressed.at(-1).fails();
  await settle();
  calls.next.at(-1).answer(GOLDEN);
  await settle();
  await new Promise((done) => setTimeout(done, 150));
  assert.match(page.note(), /^Couldn't change buses\./);
  assert.equal(document.querySelectorAll('.choice-note').length, 2);
  assert.equal(toastText.get(), null);
});

test('the reply to another button settles a choice that was not confirmed', async (t) => {
  const page = await comparing(t);
  await page.tap();
  calls.pressed.at(-1).fails();
  await settle();
  calls.next.at(-1).fails();
  await settle();
  assert.match(page.note(), /^Not confirmed yet/);
  pressIn(page.box, 'Not going');
  await settle();
  calls.pressed.at(-1).answer(CHOSEN);
  await settle();
  assert.equal(page.note(), null);
  assert.equal(page.isLocked(), false);
});

test('the account page marks a kept card as saved times', async (t) => {
  const page = await comparing(t);
  await page.again(GOLDEN, KEPT);
  assert.match(page.saved(), /^Saved times/);
  assert.ok(page.isLocked());
  await page.again(GOLDEN);
  assert.equal(page.saved(), null);
  assert.equal(page.isLocked(), false);
});
