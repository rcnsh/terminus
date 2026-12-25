import test from 'node:test';
import assert from 'node:assert/strict';

import { world } from './_form.mjs';
import { at, open } from './_held.mjs';

const SECOND = 1000;
const FORM = '/api/auth/login';
const APP = '/api/auth/app/start';
const aTurn = () => new Promise((r) => setImmediate(r));

async function emailedAtOnce(w, routes, n, gapMs) {
  const { send } = w.env.EMAIL;
  const gate = Promise.withResolvers();
  let sending = Promise.withResolvers();
  w.env.EMAIL = {
    send: async (msg) => {
      sending.resolve();
      await gate.promise;
      return send(msg);
    },
  };
  const held = [];
  for (let i = 0; i < n; i++) {
    at(i * gapMs);
    held.push(open(w, routes[i % routes.length], { body: { email: `friend+${i}@u.nus.edu`, name: 'x' }, ip: `10.9.${i}.1` }));
    await aTurn();
  }
  at(n * gapMs);
  for (const { finish, done } of held) {
    sending = Promise.withResolvers();
    finish();
    await Promise.race([sending.promise, done]);
  }
  gate.resolve();
  await Promise.all(held.map((h) => h.done));
  return w.to().length;
}

for (const [name, routes] of Object.entries({ 'the form': [FORM], 'an app': [APP], 'both in turn': [FORM, APP] }))
  for (const [n, gapS] of [
    [2, 31],
    [25, 31],
    [25, 61],
    [60, 31],
  ])
    test(`${name}: ${n} requests opened ${gapS} s apart, whose bodies all arrive at once, send one inbox one email`, async () => {
      assert.equal(await emailedAtOnce(world(), routes, n, gapS * SECOND), 1);
    });

for (const [name, path] of Object.entries({ 'the form': FORM, 'an app': APP }))
  test(`${name}: a sign-in email’s 15 minutes start when it is asked for, not when the request was opened`, async () => {
    const w = world();
    at(0);
    const held = open(w, path, { body: { email: 'friend@u.nus.edu', name: 'x' } });
    await aTurn();
    at(600 * SECOND);
    held.finish();
    await held.done;
    const table = path === FORM ? 'magic_links' : 'login_requests';
    const row = w.row(`SELECT created, expires FROM ${table}`);
    assert.deepEqual({ ...row }, { created: Date.now(), expires: Date.now() + 900 * SECOND });
  });
