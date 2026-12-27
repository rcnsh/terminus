import test from 'node:test';
import assert from 'node:assert/strict';
import { drawn, openApp } from './_app.mjs';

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
const A = { email: 'a@u.nus.edu', accountTag: 'A' };
const B = { email: 'b@u.nus.edu', accountTag: 'B' };
const NEW = { email: null, accountTag: 'N' };

test('the places one account searched for are not shown to the next, and are there when the first comes back', async () => {
  const { becomes } = await opened(A);
  await becomes(B);
  assert.deepEqual(chips(), []);
  await becomes(A);
  assert.deepEqual(chips(), ['COM3']);
});

test('an account started without an email keeps its places when it signs in to one, and that one’s stay its own', async () => {
  const { becomes } = await opened(NEW);
  await becomes(B);
  assert.deepEqual(chips(), ['COM3']);
  await becomes(A);
  assert.deepEqual(chips(), []);
});

test('an account that adds an email keeps its places, and the next account does not get them', async () => {
  const { becomes } = await opened(NEW);
  await becomes({ email: 'n@u.nus.edu' });
  assert.deepEqual(chips(), ['COM3']);
  await becomes(B);
  assert.deepEqual(chips(), []);
});

test('an account started without an email does not get the places of one before it', async () => {
  for (const first of [A, { email: null, accountTag: 'M' }]) {
    const { becomes } = await opened(first);
    await becomes(NEW);
    assert.deepEqual(chips(), []);
  }
});

test('with no account tag from the server the places are kept as they were', async () => {
  await opened({ email: 'a@u.nus.edu' });
  assert.deepEqual(isKept(), [PLACE]);
});
