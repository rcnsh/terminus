import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { FROZEN_NOW, makeCtx } from './_stubs.mjs';
import { BASE, KNOWN, cookieOf, world } from './_form.mjs';
import { clearAll } from './_sweeps.mjs';
import { naming } from './_caller.mjs';
import worker from '../src/index.ts';
import { hashToken, inboxKey } from '../src/accounts/accounts.ts';
import { HOLD_AGAIN_MS, LOGIN_TTL } from '../src/accounts/applogin.ts';

const MINE = 'My.Name+bus@gmail.com';
const MIN = 60_000;

async function signedIn(w, email) {
  await w.login(email);
  const code = w.email.lastCode();
  assert.equal((await w.post('/api/auth/code', { email, code: code === '222222' ? '333333' : '222222' })).status, 400);
  return cookieOf(await w.post('/api/auth/code', { email, code }));
}
const kept = (w) => ({
  ...w.row("SELECT (SELECT COUNT(*) FROM inbox_mail) inbox, (SELECT COUNT(*) FROM wrong_codes WHERE address != '') codes"),
});

test('deleting an account takes the hashes of its address with it, and nobody else’s', async () => {
  const w = world();
  const cookie = await signedIn(w, MINE);
  await signedIn(w, KNOWN);
  assert.deepEqual(kept(w), { inbox: 2, codes: 2 });
  const res = await worker.fetch(
    new Request(`${BASE}/api/me`, { method: 'DELETE', headers: await naming(w.env, { cookie }) }),
    w.env,
    makeCtx(),
  );
  assert.equal(res.status, 200);
  assert.deepEqual(kept(w), { inbox: 1, codes: 1 });
  w.later(2 * MIN);
  await w.login('myname@gmail.com');
  assert.equal(w.to().at(-1), 'myname@gmail.com');
});

test('deleting an account ends the hold “This wasn’t me” put on its address, and nobody else’s', async () => {
  const w = world();
  const cookie = await signedIn(w, MINE);
  const hold = async (email) => `held:${await hashToken(inboxKey(email.toLowerCase()))}`;
  w.later(2 * MIN);
  for (const [i, email] of [MINE, KNOWN].entries()) {
    await w.post('/api/auth/app/start', { email, name: 'x' }, { ip: `10.4.0.${i}` });
    const r = /approve\?r=([\w-]+)/.exec(w.email.sent.at(-1).text)[1];
    await w.post('/auth/approve', null, { form: { r, n: 'none' } });
    assert.equal(await w.env.KV.get(await hold(email)), '1');
  }
  const res = await worker.fetch(
    new Request(`${BASE}/api/me`, { method: 'DELETE', headers: await naming(w.env, { cookie }) }),
    w.env,
    makeCtx(),
  );
  assert.equal(res.status, 200);
  assert.deepEqual([await w.env.KV.get(await hold(MINE)), await w.env.KV.get(await hold(KNOWN))], [null, '1']);
});

for (const [times, left, logged] of [
  [1, null, []],
  [2, '1', [['the hold after “This wasn’t me” was not deleted with its account and stays up to 6 hours', 'Error']]],
])
  test(`KV refusing ${times === 1 ? 'once' : 'twice'} to delete the hold: the account goes at once, and the hold is tried again behind the reply`, async (t) => {
    const w = world();
    const cookie = await signedIn(w, KNOWN);
    const held = `held:${await hashToken(KNOWN)}`;
    await w.env.KV.put(held, '1');
    const { delete: remove } = w.env.KV;
    let refusals = 0;
    w.env.KV.delete = async (key) => {
      if (key === held && refusals++ < times) throw new Error('KV is down');
      return remove(key);
    };
    const errors = t.mock.method(console, 'error', () => {});
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const ctx = makeCtx();
    const res = await worker.fetch(
      new Request(`${BASE}/api/me`, { method: 'DELETE', headers: await naming(w.env, { cookie }) }),
      w.env,
      ctx,
    );
    assert.deepEqual([res.status, w.row("SELECT 1 FROM users WHERE id = 'known'"), refusals], [200, undefined, 1]);
    const settled = ctx.settle();
    t.mock.timers.tick(HOLD_AGAIN_MS);
    await settled;
    assert.equal(await w.env.KV.get(held), left);
    assert.deepEqual(
      errors.mock.calls.map((c) => c.arguments),
      logged,
    );
  });

test('the privacy policy says how long that hold is kept', () => {
  assert.equal(LOGIN_TTL.heldMs, 6 * 60 * MIN);
  const policy = (path) => readFileSync(new URL(`../../web/public/privacy/policy/${path}`, import.meta.url), 'utf8');
  assert.match(policy('index.html'), /for six hours after "This wasn't me"/);
  assert.match(policy('zh/index.html'), /点了“不是我”之后保留 6 小时/);
});

test('the privacy pages’ times are the sweeps’: an email’s row goes within about an hour, a wrong code’s at the next 08:00 in Singapore', async () => {
  const w = world();
  await signedIn(w, MINE);
  const eight = Math.ceil(FROZEN_NOW / 86_400_000) * 86_400_000;
  assert.equal(new Date(eight).toLocaleTimeString('en-GB', { timeZone: 'Asia/Singapore' }), '08:00:00');
  await clearAll(w.db, Math.min(FROZEN_NOW + 60 * MIN, eight - 1));
  assert.deepEqual(kept(w), { inbox: 0, codes: 1 });
  await clearAll(w.db, eight);
  assert.deepEqual(kept(w), { inbox: 0, codes: 0 });
});
