import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeEnv } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import { linkEmail, redeemLink, requestLink } from '../src/accounts/accounts.ts';

const ORIGIN = 'https://bus.example.test';
const ADDR = 'friend@u.nus.edu';
const MIN = 60_000;

function setup() {
  const email = makeEmail();
  const env = { ...makeEnv(), DB: makeD1(), EMAIL: email, EMAIL_FROM: 'terminus@example.test' };
  const ask = (nowMs) => {
    installGlobals(null, nowMs);
    return requestLink(env, env.DB, ADDR, ORIGIN);
  };
  return { env, email, ask };
}

test('a second link inside the minute is refused; after it, one is sent', async () => {
  const { email, ask } = setup();
  assert.equal((await ask(FROZEN_NOW)).outcome, 'sent');
  assert.equal((await ask(FROZEN_NOW + 30_000)).outcome, 'cooldown');
  assert.equal(email.sent.length, 1);
  assert.equal((await ask(FROZEN_NOW + 61_000)).outcome, 'sent');
  assert.equal(email.sent.length, 2);
});

test('a link works at 14 minutes and is dead at 16', async () => {
  const { env, email, ask } = setup();
  await ask(FROZEN_NOW);
  const token = email.lastToken();
  assert.equal(await linkEmail(env.DB, token, FROZEN_NOW + 14 * MIN), ADDR);
  assert.equal(await linkEmail(env.DB, token, FROZEN_NOW + 16 * MIN), null);
  assert.equal(await redeemLink(env.DB, token, FROZEN_NOW + 16 * MIN), null);
  assert.ok(await redeemLink(env.DB, token, FROZEN_NOW + 14 * MIN), 'still live before then');
});
