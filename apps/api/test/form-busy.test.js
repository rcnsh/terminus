import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { FROZEN_NOW, installGlobals, makeFetch } from './_stubs.mjs';
import { KNOWN, LIMITS, world } from './_form.mjs';
import { clearAll } from './_sweeps.mjs';
import { MAILS_PER_MINUTE } from '../src/accounts/mailshare.ts';

const NEW = 'newcomer@u.nus.edu';
const ask = async (w, email, i = 0) => (await (await w.login(email, { ip: `10.4.${Math.floor(i / 250)}.${i % 250}` })).json()).busy;
const others = async (w, n, name) => {
  const said = [];
  for (let i = 0; i < n; i++) said.push(await ask(w, `${name}${i}@example.com`, i));
  return said;
};

test('what the form says of being busy never turns on whether an address asked for had an account', async () => {
  for (const before of [0, 1, 28, 29, 30, 31, 45]) {
    const said = [];
    for (const email of [KNOWN, NEW]) {
      const w = world();
      const heard = await others(w, before, 'stranger');
      heard.push(await ask(w, email, 240), await ask(w, 'any@example.com', 241), await ask(w, email, 242));
      for (const ms of [30_000, 61_000, 122_000, 299_000, 361_000]) {
        w.later(ms);
        heard.push(await ask(w, `later${ms}@example.com`, 243), await ask(w, email, 244));
      }
      said.push(heard);
    }
    assert.deepEqual(said[0], said[1], `${before} before`);
  }
});

test('the reply to a request that is refused never waits for the refusal, however the minutes fall', async () => {
  const w = world();
  let now = 0;
  const taken = [];
  w.env.RL_MAIL.limit = async ({ key }) => {
    if (key !== 'mail:new') return { success: true };
    while (taken.length && taken[0] <= now - 60_000) taken.shift();
    if (taken.length >= LIMITS.RL_MAIL) return { success: false };
    taken.push(now);
    return { success: true };
  };
  const { limit } = w.env.RL_MAIL;
  let refused = 0;
  for (let i = 0; i < 400; i++) {
    now += [100, 900, 2_500, 1_700, 3_300, 300][i % 6] * (i % 90 < 45 ? 1 : 4);
    installGlobals(makeFetch(), FROZEN_NOW + now);
    const sent = w.to().length;
    const busy = await ask(w, `rush${i}@example.com`, i);
    if (w.to().length > sent) continue;
    refused++;
    assert.equal(busy, true, `request ${i}`);
  }
  assert.equal(w.env.RL_MAIL.limit, limit);
  assert.ok(refused > 20, `${refused} refused`);
});

test('a steady run of sign-ins under the limit is never called busy, and a rush is over in five minutes', async () => {
  const w = world();
  for (let i = 0; i < 60; i++) {
    w.later(i * 5_000);
    assert.equal(await ask(w, `steady${i}@example.com`, i), false, `request ${i}`);
  }
  w.later(600_000);
  assert.equal((await others(w, MAILS_PER_MINUTE + 1, 'rush')).at(-1), true);
  w.later(600_000 + 4 * 60_000);
  assert.equal(await ask(w, 'after@example.com'), true);
  w.later(600_000 + 7 * 60_000);
  assert.equal(await ask(w, 'later@example.com'), false);
  await clearAll(w.db, FROZEN_NOW + 600_000 + 7 * 60_000);
  assert.deepEqual(
    { ...w.row('SELECT COUNT(*) AS n, SUM(n) AS asked FROM form_asks') },
    { n: 2, asked: 2 },
    'only the last minutes are kept',
  );
});

test('the number that makes the form busy is the shares’ limit a minute', () => {
  const config = readFileSync(new URL('../cloudflare.config.ts', import.meta.url), 'utf8');
  assert.equal(Number(/RL_MAIL: bindings\.rateLimit\(\{[^}]*limit: (\d+)/.exec(config)[1]), MAILS_PER_MINUTE);
});
