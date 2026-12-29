import test from 'node:test';
import assert from 'node:assert/strict';

import { world } from './_form.mjs';
import { WATCH, cookieOf } from './_caller.mjs';
import { at, open } from './_held.mjs';

const SECOND = 1000;
const MIN = 60 * SECOND;
const watches = (w) => w.row('SELECT COUNT(*) AS n FROM sessions WHERE paired = 1').n;

const pairCode = async (w) => {
  const cookie = cookieOf(await w.post('/api/auth/anon/web', {}));
  return (await (await w.post('/api/me/pair-code', {}, { cookie })).json()).code;
};

for (const [what, seconds, paired] of [
  ['sent in a request opened before it ended, no longer works once it has', 1, 0],
  ['whose body took its time and still arrived before the end, works', -1, 1],
])
  test(`a pairing code, ${what}`, async () => {
    const w = world();
    at(0);
    const code = await pairCode(w);
    at(10 * MIN - 2 * SECOND);
    const held = open(w, '/api/pair', { body: { code, name: 'x' }, headers: WATCH });
    await new Promise((r) => setImmediate(r));
    at(10 * MIN + seconds * SECOND);
    held.finish();
    await held.done;
    assert.equal(watches(w), paired);
  });

test('a pairing code that has ended says nothing of its account to a request opened before', async () => {
  const w = world();
  at(0);
  const code = await pairCode(w);
  const held = open(w, '/api/pair/check', { body: { code }, headers: WATCH });
  await new Promise((r) => setImmediate(r));
  at(10 * MIN + SECOND);
  held.finish();
  assert.equal((await held.reply).status, 400);
});
