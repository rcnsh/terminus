import test from 'node:test';
import assert from 'node:assert/strict';
import { drawn, setNow } from './_app.mjs';
import { pass } from './_clock.mjs';
import { useLang } from './_web.mjs';
import { KEYS, buttons, cardOf, listOf, note, off, opened, press, refreshed, remove, rows, sgt, toastText, undo } from './_world.mjs';

const [GEA, GAP, CS, HOME] = KEYS;
const MIN = 60_000;
const today = () => sgt(Date.now());
const gone = (...keys) => off(...keys.map((k) => [k, 'skipped']));
const message = () => document.querySelector('.toast.show.has-action .toast-action');
const undos = () => [...document.querySelectorAll('.undo-today')];
const removedRows = () => [...document.querySelectorAll('.today-item.removed')].map((x) => x.dataset.key);
const tapMessage = async () => {
  message().click();
  await drawn();
};
const fire = async (type) => {
  document.querySelector('.toast').dispatchEvent(new Event(type, { bubbles: type.startsWith('focus') }));
  await drawn();
};
const refused = (error, status = 409) =>
  new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json' } });
const skipped = async (...keys) => {
  const W = await opened();
  for (const key of keys) {
    await remove(key);
    await W.signals()
      .at(-1)
      .reply(cardOf(gone(...keys.slice(0, keys.indexOf(key) + 1))));
    assert.ok(message(), 'said once the server has it');
  }
  return W;
};

test('“Not going”: nothing is claimed until the server has it, then the message has the name and Undo', async () => {
  const W = await opened();
  await press('Not going');
  assert.equal(toastText(), '');
  await W.signals()[0].reply(cardOf(gone(GEA)));
  assert.equal(toastText(), 'GEA1000 removed from today');
  assert.equal(message().textContent, 'Undo');
  assert.ok(!buttons().some((x) => x.textContent.startsWith('Undo')), 'Today has the other one, not the card');
  assert.deepEqual(removedRows(), [GEA]);
});

test('Undo on the message puts back one class, once, and takes both offers away', async () => {
  const W = await skipped(GAP, CS);
  await W.lands(gone(GAP, CS));
  assert.equal(toastText(), 'CS2030 removed from today');
  assert.deepEqual(removedRows(), [GAP, CS]);
  const button = message();
  await tapMessage();
  button.click();
  await drawn();
  assert.deepEqual(
    W.signals()
      .slice(2)
      .map((x) => x.body),
    [{ kind: 'reset', trip: CS }],
  );
  assert.equal(toastText(), '');
  assert.deepEqual([rows(), removedRows()], [[GEA, CS, HOME], [GAP]]);
  await W.signals()[2].reply(cardOf(gone(GAP)));
  await W.lands(gone(GAP));
  assert.deepEqual([rows(), removedRows()], [[GEA, CS, HOME], [GAP]]);
});

test('Undo in Today takes the message away too', async () => {
  await skipped(CS);
  await undo();
  assert.deepEqual([toastText(), rows(), removedRows()], ['', KEYS, []]);
});

for (const [how, answer, words] of [
  ['lost', (x) => x.fails(), "Couldn't remove that. Check your connection."],
  ['refused', (x) => x.reply(refused('That trip is over.')), 'That trip is over.'],
])
  test(`a skip that is ${how} never says it was removed`, async () => {
    const W = await opened();
    await remove(CS);
    await answer(W.signals()[0]);
    assert.deepEqual([toastText(), message(), rows(), note()], [words, null, KEYS, null]);
  });

for (const [how, answer, words] of [
  ['lost', (x) => x.fails(), "Couldn't put that back. Check your connection."],
  [
    'late',
    (x) => x.reply(refused('Too late to undo. CS2030 is still removed from today.')),
    'Too late to undo. CS2030 is still removed from today.',
  ],
])
  test(`an undo that is ${how} says so, and the class stays off`, async () => {
    const W = await skipped(CS);
    await tapMessage();
    assert.deepEqual(rows(), KEYS);
    await answer(W.signals()[1]);
    assert.deepEqual([toastText(), rows(), removedRows()], [words, [GEA, GAP, HOME], [CS]]);
  });

for (const [how, answer] of [
  ['taken', (x) => x.reply(cardOf(gone(GAP)))],
  ['lost', (x) => x.fails()],
])
  test(`two skips answered the wrong way round, the first ${how} last: the message is still about the second`, async () => {
    const W = await opened();
    await remove(GAP);
    await remove(CS);
    await W.signals()[1].reply(cardOf(gone(GAP, CS)));
    assert.equal(toastText(), 'CS2030 removed from today');
    await answer(W.signals()[0]);
    assert.equal(toastText(), how === 'taken' ? 'CS2030 removed from today' : "Couldn't remove that. Check your connection.");
    assert.deepEqual(removedRows(), how === 'taken' ? [GAP, CS] : [CS]);
  });

test('an undo pressed before the skip is answered leaves no message behind', async () => {
  const W = await opened();
  await remove(CS);
  await undo();
  await W.signals()[0].reply(cardOf(gone(CS)));
  assert.deepEqual([toastText(), rows()], ['', KEYS]);
});

test('the message goes after ten seconds, later while it is pointed at, and Today keeps Undo', async () => {
  await skipped(CS);
  await pass(9_000);
  assert.ok(message());
  await fire('mouseenter');
  await pass(30_000);
  assert.ok(message());
  await fire('mouseleave');
  await pass(11_000);
  assert.equal(message(), null);
  assert.deepEqual(removedRows(), [CS]);
});

test('every Undo goes when the server says it ends, even a message still being pointed at', async () => {
  const W = await skipped(CS);
  await fire('mouseenter');
  await pass(10 * MIN - 2_000);
  assert.deepEqual([undos().length, Boolean(message())], [1, true]);
  await pass(3_000);
  assert.deepEqual([undos().length, message()], [0, null]);
  await refreshed();
  await W.waiting('/api/me/next')
    .at(-1)
    .reply(cardOf(gone(CS), Date.now() - 10 * MIN));
  assert.ok(!buttons().some((x) => x.textContent.startsWith('Undo')), 'nor does the card offer one that is over');
});

test('skipped on a notification or another device: no message, and Undo is in Today', async () => {
  const W = await opened();
  await refreshed();
  await W.lands(gone(CS));
  assert.deepEqual([toastText(), rows(), removedRows()], ['', [GEA, GAP, HOME], [CS]]);
  await undo();
  assert.deepEqual(rows(), KEYS, 'back in its place at once');
  assert.deepEqual(W.signals()[0].body, { kind: 'reset', trip: CS });
});

test('undone on another device: the message goes with the next list', async () => {
  const W = await skipped(CS);
  await W.lands(off());
  assert.deepEqual([toastText(), rows(), removedRows()], ['', KEYS, []]);
});

for (const [what, state, late] of [
  ['has the class back', off(), 0],
  ['only has the Undo of an earlier skip', gone(GAP), 2 * MIN],
])
  test(`the message goes with the next card that ${what}, before any list`, async () => {
    const W = await skipped(CS);
    await W.waiting('/api/me/next')
      .at(-1)
      .reply(cardOf(state, W.serverNow() - late));
    assert.equal(toastText(), '');
  });

test('a card with a later Undo of its own leaves the message to the list', async () => {
  const W = await skipped(CS);
  await W.waiting('/api/me/next')
    .at(-1)
    .reply(cardOf(gone(CS, GAP), W.serverNow() + 5_000));
  assert.equal(toastText(), 'CS2030 removed from today');
});

test('the message goes with the next list in which its Undo is gone, though the class is still off', async () => {
  const W = await skipped(CS);
  await W.waiting('/api/me/next')
    .at(-1)
    .reply(cardOf(gone(CS)));
  await W.waiting('/api/me/day')
    .at(-1)
    .reply({ ...listOf(gone(CS), today()), removed: [] });
  assert.deepEqual([toastText(), rows(), removedRows()], ['', [GEA, GAP, HOME], []]);
});

test('a card and a list asked for before the skip, landing after it, do not end the message', async () => {
  const W = await opened();
  await refreshed();
  const [card, list] = ['next', 'day'].map((x) => W.waiting(`/api/me/${x}`).at(-1));
  await remove(CS);
  await W.signals()[0].reply(cardOf(gone(CS)));
  await card.reply(cardOf(off()));
  await list.reply(listOf(off(), today()));
  assert.deepEqual([toastText(), removedRows()], ['CS2030 removed from today', [CS]]);
});

test('the message stays behind on Now when another tab opens', async () => {
  await skipped(CS);
  location.hash = '#buses';
  dispatchEvent(new Event('hashchange'));
  await pass(200);
  await drawn();
  assert.equal(message(), null);
});

test('an error that came while the skip was sent is read first, then the message shows', async () => {
  const W = await opened();
  await remove(GEA);
  await remove(CS);
  await W.signals()[0].fails();
  await W.signals()[1].reply(cardOf(gone(CS)));
  assert.equal(toastText(), "Couldn't remove that. Check your connection.");
  document.querySelector('.toast-close').click();
  await drawn();
  assert.equal(toastText(), 'CS2030 removed from today');
});

test('closed and opened again within the ten minutes, without a connection: Undo is there until it ends', async () => {
  const W = await skipped(CS);
  W.close();
  setNow(Date.now() + 5 * MIN);
  W.offline = true;
  await W.open();
  await pass(5_000);
  assert.deepEqual([removedRows(), message()], [[CS], null]);
  await pass(5 * MIN);
  assert.deepEqual(removedRows(), []);
});

test('the message is in Chinese too', async () => {
  const W = await opened({ lang: 'zh' });
  await remove(CS);
  await W.signals()[0].reply(cardOf(gone(CS)));
  assert.deepEqual([toastText(), message().textContent], ['已从今天移除 CS2030', '撤销']);
  useLang('en');
});
