import test from 'node:test';
import assert from 'node:assert/strict';
import { visit } from './_app.mjs';

const A = { accountTag: 'a', email: 'a@u.nus.edu' };
const B = { accountTag: 'b', email: 'b@u.nus.edu' };
const NO_EMAIL = { accountTag: 'a', email: null };
const UNTAGGED = { email: null };

async function opened() {
  const { load } = visit('https://terminus.run/app/');
  const D = await load('account/dom.js');
  const O = await load('account/active-account.js');
  const becomes = (who) => {
    O.dropAccount();
    O.confirmAccount(who);
    return O.accountNow();
  };
  const check = (isHeard = true, at = 1) => O.startCheck({ isHeard, stamp: () => at });
  return { D, O, becomes, check };
}

test('the same person signed in again is no stranger, but what the earlier session asked for is still not current', async () => {
  const { O, becomes } = await opened();
  O.confirmAccount(A);
  const before = O.accountNow();
  const isStill = O.stillAsking();
  assert.deepEqual([O.isAccountNow(before), isStill(), await O.whileOn(before, 'kept')], [true, true, 'kept']);
  becomes(A);
  assert.deepEqual([O.isAccountNow(before), isStill(), O.isStranger(before)], [false, false, false]);
  await assert.rejects(O.whileOn(before, 'late'), { message: 'the account changed' });
});

test('an answer is refused when the account changes while it is on its way', async () => {
  const { O, becomes } = await opened();
  O.confirmAccount(A);
  let land;
  const answer = O.whileOn(O.accountNow(), new Promise((done) => (land = done)));
  becomes(B);
  land('late');
  await assert.rejects(answer, { message: 'the account changed' });
});

test('A, then B, then A again: what either of the first two asked for is a stranger’s', async () => {
  const { O, becomes } = await opened();
  O.confirmAccount(A);
  const first = O.accountNow();
  const second = becomes(B);
  const third = becomes(A);
  assert.deepEqual([first, second, third].map(O.isStranger), [true, true, false]);
  becomes(A);
  assert.equal(O.isStranger(third), false);
});

for (const [name, was, who, isStranger] of [
  ['an account that adds an email', NO_EMAIL, A, false],
  ['an email known without a tag', { email: A.email }, A, false],
  ['another account with the same email', A, { ...A, accountTag: 'c' }, true],
  ['an untagged account without an email, then one with', UNTAGGED, A, true],
  ['two untagged accounts without an email', UNTAGGED, UNTAGGED, true],
])
  test(`${name} is ${isStranger ? 'a stranger' : 'the same person'}`, async () => {
    const { O, becomes } = await opened();
    O.confirmAccount(was);
    const before = O.accountNow();
    becomes(who);
    assert.equal(O.isStranger(before), isStranger);
  });

test('an untagged account may gain an email only when that is the one change the page heard of', async () => {
  for (const [isHeard, isKept] of [
    [true, true],
    [false, false],
  ]) {
    const { O, check } = await opened();
    O.confirmAccount(UNTAGGED);
    const before = O.accountNow();
    O.endCheck(check(isHeard), A);
    assert.equal(O.isAccountNow(before), isKept, `heard: ${isHeard}`);
  }
});

test('only the last of two checks settles who it is, and it reaches back to the first', async () => {
  const { O, check } = await opened();
  O.confirmAccount(A);
  const before = O.accountNow();
  const isStill = O.stillAsking();
  const first = check(true, 10);
  const second = check(true, 20);
  let isSure = false;
  const sure = O.untilSure().then(() => (isSure = true));
  assert.equal(isStill(), false);
  assert.equal(O.endCheck(first, B), null);
  await Promise.resolve();
  assert.deepEqual([O.isUnsure(), isSure, O.isAccountNow(before)], [true, false, true]);
  assert.deepEqual(O.endCheck(second, A), { unseenSince: 10 });
  await sure;
  assert.deepEqual([O.isUnsure(), isSure, O.isAccountNow(before)], [false, true, true]);
  assert.deepEqual(O.endCheck(check(true, 30), A), { unseenSince: null });
});

test('a check that cannot tell who it is drops the account', async () => {
  const { O, check } = await opened();
  O.confirmAccount(A);
  const before = O.accountNow();
  assert.deepEqual(O.endCheck(check(), undefined), { unseenSince: null });
  assert.deepEqual([O.isAccountNow(before), O.me.get(), O.isConfirmed(), O.isUnsure()], [false, null, false, false]);
});

test('dropping an account runs each cleanup once, when nobody is shown any more', async () => {
  const { O } = await opened();
  O.confirmAccount(A);
  const before = O.accountNow();
  const seen = [];
  for (const name of ['one', 'two'])
    O.onAccountDropped((left) => seen.push([name, left, O.isAccountNow(left), O.me.get(), O.isConfirmed()]));
  O.dropAccount();
  assert.deepEqual(seen, [
    ['one', before, false, null, false],
    ['two', before, false, null, false],
  ]);
});

for (const [name, who, retracted] of [
  ['the same person', A, 0],
  ['someone else', B, 1],
])
  test(`what is applied late before the page knows who it is ${retracted ? 'is taken back for' : 'stays for'} ${name}`, async () => {
    const { O } = await opened();
    O.confirmAccount(A);
    const before = O.accountNow();
    O.dropAccount();
    const did = { applied: 0, retracted: 0 };
    const apply = () => {
      did.applied++;
      return () => did.retracted++;
    };
    O.applyLate(before, apply);
    O.confirmAccount(who);
    O.confirmAccount(who);
    assert.deepEqual(did, { applied: 1, retracted });
    O.applyLate(before, apply);
    assert.deepEqual(did, { applied: retracted ? 1 : 2, retracted });
  });

test('offline, a kept account is shown without being confirmed, and a live answer decides whether it stays', async () => {
  const { D, O } = await opened();
  D.nameKeptAccount(NO_EMAIL);
  O.noteDrawn(A.accountTag);
  assert.deepEqual([O.shownWho(), O.isConfirmed()], [{ accountTag: 'a' }, false]);
  assert.deepEqual([A, B].map(O.isDrawnForAnother), [false, true]);
  O.noteAccount(NO_EMAIL);
  assert.deepEqual([O.isConfirmed(), O.isDrawnForAnother(A), O.isDrawnForAnother(B)], [false, false, true]);
});

test('rows that do not say whose they are count as another’s once an account is named, until they are dropped', async () => {
  const { O } = await opened();
  assert.equal(O.isDrawnForAnother(A), false);
  O.noteDrawn(null);
  assert.deepEqual([A, UNTAGGED].map(O.isDrawnForAnother), [true, false]);
  O.dropAccount();
  assert.equal(O.isDrawnForAnother(A), false);
});
