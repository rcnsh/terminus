import test from 'node:test';
import assert from 'node:assert/strict';
import { $, CARD, drawn, openApp } from './_app.mjs';

const PLACE = { to: 'COM3', label: 'COM3' };
const isKept = () => JSON.parse(localStorage.getItem('added-places'));
const chips = () => [...document.querySelectorAll('.chip-added > button:first-child')].map((x) => x.textContent);

async function opened(first) {
  const me = { onboarding: null, ...first };
  const app = await openApp({ me, stored: { 'added-places': JSON.stringify([PLACE]) } });
  const becomes = async (who) => {
    Object.assign(me, who);
    await app.hear({ kind: 'account' });
    await drawn();
  };
  assert.deepEqual(chips(), ['COM3'], 'a list kept before it named its account goes to the one signed in');
  return { app, becomes };
}
const A = { accountTag: 'A' };
const B = { accountTag: 'B' };
const NEW = { accountTag: 'N' };

test('the places one account searched for are not shown to the next, and are there when the first comes back', async () => {
  const { becomes } = await opened(A);
  await becomes(B);
  assert.deepEqual(chips(), []);
  await becomes(A);
  assert.deepEqual(chips(), ['COM3']);
});

test('a new timetable started here does not get the places of the one before it', async () => {
  const { becomes } = await opened(A);
  await becomes(NEW);
  assert.deepEqual(chips(), []);
});

const OLD = { to: 'PGP', label: 'PGP' };
const KENT = { kind: 'stop', code: 'KRMRT', label: 'Kent Ridge MRT' };
const NEW_PLACE = { to: KENT.code, label: KENT.label };

async function openUnknown(owner = { tag: 'A' }) {
  const stored = { 'added-places': JSON.stringify({ owner, list: [OLD] }) };
  const app = await openApp({ held: ['/api/me'], stored });
  assert.deepEqual(chips(), [], 'whose places they are is not known yet');
  const search = async () => {
    $('.chip-search').click();
    await drawn();
    const campus = app.asked.find((x) => /campus/.test(x.path) && !x.done);
    await campus?.answer({ stops: [], residences: [], destinations: [KENT] });
    const box = $('.where-box input');
    box.value = KENT.label;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await drawn();
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await drawn();
  };
  const known = async (who) => {
    for (const x of app.asked.filter((one) => one.path === '/api/me' && !one.done)) await x.answer({ onboarding: null, ...who });
    await drawn();
  };
  return { app, search, known };
}

test('a place searched for before the account is known joins the ones that account had', async () => {
  const { search, known } = await openUnknown();
  await search();
  assert.deepEqual(chips(), [KENT.label]);
  assert.deepEqual(isKept().list, [OLD], 'the kept list is left alone until then');
  await known(A);
  assert.deepEqual(chips(), [KENT.label, 'PGP']);
  assert.deepEqual(isKept(), { owner: { tag: 'A' }, list: [NEW_PLACE, OLD] });
});

test('a place searched for before the account is known is all that another account gets, and the first has its own again', async () => {
  const { app, search, known } = await openUnknown();
  const becomes = async (who) => {
    await app.hear({ kind: 'account' });
    await known(who);
  };
  await search();
  await known(B);
  assert.deepEqual(chips(), [KENT.label]);
  await becomes(A);
  assert.deepEqual(chips(), ['PGP']);
  await search();
  assert.deepEqual(chips(), [KENT.label, 'PGP']);
  $('.chip-added .chip-x').click();
  await drawn();
  await becomes(B);
  assert.deepEqual(chips(), [KENT.label], 'B’s own is untouched');
  await app.D.forgetAccountHere();
  assert.equal(isKept(), null, 'signing out takes both');
});

test('a place removed again before the account is known stays removed, and the ones it had stay', async () => {
  const { search, known } = await openUnknown();
  await search();
  $('.chip-added .chip-x').click();
  await drawn();
  await known(A);
  assert.deepEqual(chips(), ['PGP']);
  assert.deepEqual(isKept().list, [OLD]);
});

test('with storage full, a place searched for stays once the account is confirmed, and the next account does not get it', async () => {
  const { app, search, known } = await openUnknown();
  await app.next()[0].answer(CARD, { headers: { 'x-terminus-account': 'A' } });
  const { setItem } = localStorage;
  localStorage.setItem = () => {
    throw new DOMException('Quota exceeded.', 'QuotaExceededError');
  };
  try {
    await search();
    await known(A);
    assert.deepEqual(chips(), [KENT.label, 'PGP']);
    await app.hear({ kind: 'account' });
    await known(B);
    assert.deepEqual(chips(), []);
  } finally {
    localStorage.setItem = setItem;
  }
});

test('an answer that names the account first brings its places, so a search then adds to them', async () => {
  const { app, search } = await openUnknown();
  await app.next()[0].answer(CARD, { headers: { 'x-terminus-account': 'A' } });
  assert.deepEqual(chips(), ['PGP']);
  await search();
  assert.deepEqual(chips(), [KENT.label, 'PGP']);
  assert.deepEqual(isKept().list, [NEW_PLACE, OLD]);
});
