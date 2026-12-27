import test from 'node:test';
import assert from 'node:assert/strict';
import { NINE, drawn, setNow } from './_app.mjs';
import { off, world } from './_world.mjs';

const A = 'A@u.nus.edu';
const B = 'B@u.nus.edu';
const NOTE = 'The bus left early';
test.afterEach(() => setNow(NINE));

const find = (sel) => document.querySelector(`#tab-now ${sel}`);
const click = async (sel) => {
  find(sel).click();
  await drawn();
};
const type = async (text) => {
  const field = find('.report-note');
  field.value = text;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  await drawn();
};
const submit = async () => {
  find('.report-sheet form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await drawn();
};
const reports = (W) => W.net.filter((x) => x.path === '/api/me/feedback').map((x) => [x.account, x.body.note]);
const isPicked = () => find('.report-chip[aria-pressed="true"]') !== null;

async function drafted() {
  setNow(NINE);
  const W = world();
  W.isTagged = true;
  await W.open();
  await W.lands(off());
  await click('.report-open');
  await click('.report-chip');
  await type(NOTE);
  assert.deepEqual([find('.report-note').value, isPicked()], [NOTE, true]);
  return W;
}

async function sendsItsOwn(W) {
  await click('.report-open');
  assert.deepEqual([find('.report-note').value, isPicked(), find('.report-send').disabled], ['', false, true]);
  await type('Wrong stop for B');
  await submit();
  assert.deepEqual(reports(W).at(-1), [`of ${B}`, 'Wrong stop for B']);
}

test('a report being written closes when the page becomes another account, which can send its own', async () => {
  const W = await drafted();
  await W.changesAccount(B);
  await W.lands(off());
  assert.equal(find('.report-sheet').open, false);
  assert.equal(find('.report-note'), null);
  assert.deepEqual(reports(W), []);
  await sendsItsOwn(W);
  assert.equal(reports(W).length, 1);
});

test('a cancelled report is not there for the next account', async () => {
  const W = await drafted();
  await click('.report-cancel');
  await W.changesAccount(B);
  await W.lands(off());
  await sendsItsOwn(W);
});

test('a report does not outlast a failed look at who is signed in', async () => {
  const W = await drafted();
  W.holdsMe = true;
  await W.changesAccount(B);
  await W.waiting('/api/me').at(-1).fails();
  assert.equal(find('.report-note'), null);
  W.holdsMe = false;
  for (const x of W.waiting('/api/me')) await x.reply(W.me());
  await W.changesAccount(B);
  await W.lands(off());
  await sendsItsOwn(W);
});

test('a late answer to a report says nothing in the form of the next account', async () => {
  const W = await drafted();
  await submit();
  await W.changesAccount(B);
  await W.lands(off());
  await click('.report-open');
  await type('Wrong stop for B');
  await W.waiting('/api/me/feedback')[0].reply({ ok: true });
  assert.equal(find('.report-sent'), null);
  assert.deepEqual([find('.report-note').value, find('.report-send').disabled], ['Wrong stop for B', false]);
  assert.deepEqual(reports(W), [[`of ${A}`, NOTE]]);
});

for (const isCancelled of [false, true])
  test(`a report ${isCancelled ? 'cancelled' : 'being written'} is kept when the same account signs in again`, async () => {
    const W = await drafted();
    if (isCancelled) await click('.report-cancel');
    await W.changesAccount(A);
    await W.lands(off());
    if (isCancelled) await click('.report-open');
    assert.equal(find('.report-sheet').open, true);
    assert.deepEqual([find('.report-note').value, isPicked()], [NOTE, true]);
    await submit();
    assert.deepEqual(reports(W), [[`of ${A}`, NOTE]]);
  });
