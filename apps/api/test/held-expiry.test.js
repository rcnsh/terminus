import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW } from './_stubs.mjs';
import { KNOWN, cookieOf, world } from './_form.mjs';
import { at, open } from './_held.mjs';
import { clearAll } from './_sweeps.mjs';
import { WRONG_CODES_PER_DAY } from '../src/accounts/accounts.ts';

const SECOND = 1000;
const MIN = 60 * SECOND;
const START = { email: KNOWN, name: 'x' };
const sessions = (w) => w.row('SELECT COUNT(*) AS n FROM sessions').n;
const requestIs = (w) => w.row('SELECT status FROM login_requests').status;

const appRequest = async (w) => {
  const asked = await (await w.post('/api/auth/app/start', START)).json();
  return { asked, r: /approve\?r=([\w-]+)/.exec(w.email.sent.at(-1).text)[1] };
};
const approved = async (w) => {
  const { asked, r } = await appRequest(w);
  await w.post('/auth/approve', null, { form: { r, n: String(asked.match) } });
  assert.equal(requestIs(w), 'approved');
  return asked;
};
const pairCode = async (w) => {
  await w.login(KNOWN);
  const cookie = cookieOf(await w.post('/api/auth/code', { email: KNOWN, code: w.email.lastCode() }));
  return (await (await w.post('/api/me/pair-code', {}, { cookie })).json()).code;
};

const WAYS = {
  'an emailed code': {
    lasts: 15 * MIN,
    ready: async (w) => (await w.login(KNOWN), { path: '/api/auth/code', body: { email: KNOWN, code: w.email.lastCode() } }),
    opens: sessions,
  },
  'an emailed link': {
    lasts: 15 * MIN,
    ready: async (w) => (await w.login(KNOWN), { path: '/auth/verify', form: { t: w.email.lastToken() } }),
    opens: sessions,
  },
  'an app’s emailed code': {
    lasts: 15 * MIN,
    ready: async (w) => {
      const { asked } = await appRequest(w);
      return { path: '/api/auth/app/code', body: { ...asked, code: w.email.lastCode() } };
    },
    opens: sessions,
  },
  'an app’s approval': {
    lasts: 15 * MIN,
    ready: async (w) => {
      const { asked, r } = await appRequest(w);
      return { path: '/auth/approve', form: { r, n: String(asked.match) } };
    },
    opens: (w) => (requestIs(w) === 'approved' ? 1 : 0),
  },
  'an app’s poll for what was approved': {
    lasts: 15 * MIN,
    ready: async (w) => ({ path: '/api/auth/app/poll', body: await approved(w) }),
    opens: sessions,
  },
  'a pairing code': {
    lasts: 10 * MIN,
    ready: async (w) => ({ path: '/api/pair', body: { code: await pairCode(w), name: 'x' } }),
    opens: sessions,
  },
};

for (const [what, { lasts, ready, opens }] of Object.entries(WAYS)) {
  test(`${what}, sent in a request opened before it ended, no longer works once it has`, async () => {
    const w = world();
    at(0);
    const sent = await ready(w);
    const before = opens(w);
    at(lasts - SECOND);
    const held = open(w, sent.path, sent);
    await new Promise((r) => setImmediate(r));
    at(lasts + SECOND);
    held.finish();
    await held.done;
    assert.equal(opens(w), before);
  });

  test(`${what}, whose body took its time and still arrived before the end, works`, async () => {
    const w = world();
    at(0);
    const sent = await ready(w);
    const before = opens(w);
    const held = open(w, sent.path, sent);
    await new Promise((r) => setImmediate(r));
    at(lasts - SECOND);
    held.finish();
    await held.done;
    assert.equal(opens(w), before + 1);
  });
}

test('a pairing code that has ended says nothing of its account to a request opened before', async () => {
  const w = world();
  at(0);
  const code = await pairCode(w);
  const held = open(w, '/api/pair/check', { body: { code } });
  await new Promise((r) => setImmediate(r));
  at(10 * MIN + SECOND);
  held.finish();
  assert.equal((await held.reply).status, 400);
});

test('wrong codes in requests opened before midnight UTC count for the day they arrive in', async () => {
  const w = world();
  const midnight = Date.parse(`${new Date(FROZEN_NOW).toISOString().slice(0, 10)}T00:00:00Z`) + 86_400_000 - FROZEN_NOW;
  at(midnight - SECOND);
  const wrong = { path: '/api/auth/code', body: { email: KNOWN, code: '222222' } };
  const held = Array.from({ length: 5 }, (_, i) => open(w, wrong.path, { ...wrong, ip: `10.9.${i}.1` }));
  await new Promise((r) => setImmediate(r));
  at(midnight + 20 * MIN);
  await clearAll(w.db, FROZEN_NOW + midnight + 20 * MIN);
  await w.login(KNOWN);
  assert.notEqual(w.email.lastCode(), '222222');
  for (const h of held) {
    h.finish();
    await h.done;
  }
  const days = w.db._db
    .prepare("SELECT day, n FROM wrong_codes WHERE address != ''")
    .all()
    .map((r) => ({ ...r }));
  assert.deepEqual(days, [{ day: new Date(FROZEN_NOW + midnight).toISOString().slice(0, 10), n: 5 }]);
  assert.ok(5 < WRONG_CODES_PER_DAY);
});
