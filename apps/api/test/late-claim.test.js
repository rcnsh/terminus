import test from 'node:test';
import assert from 'node:assert/strict';

import { LIMITS, world } from './_form.mjs';
import { at } from './_held.mjs';

const SECOND = 1000;
const FRIEND = 'friend@u.nus.edu';
const UNSENT = [502, { error: 'could not send the email, try again later' }];
const ROUTES = { 'the form': '/api/auth/login', 'an app': '/api/auth/app/start' };
const ask = (w, path, email = FRIEND, ip = '10.9.0.1') => w.post(path, { email, name: 'x' }, { ip });

const SLOW = {
  'D1 is slow to claim': (w, ms) => {
    const { batch } = w.env.DB;
    w.env.DB.batch = async (list) => {
      const out = await batch(list);
      if (list[0].sql.startsWith('INSERT INTO inbox_mail')) at(ms);
      return out;
    };
    return () => (w.env.DB.batch = batch);
  },
  'the rate limiter is slow': (w, ms) => {
    const { limit } = w.env.RL_MAIL;
    w.env.RL_MAIL.limit = async (asked) => {
      const out = await limit(asked);
      if (asked.key !== 'mail:refused') at(ms);
      return out;
    };
    return () => (w.env.RL_MAIL.limit = limit);
  },
};

for (const [route, path] of Object.entries(ROUTES))
  for (const [why, slow] of Object.entries(SLOW)) {
    test(`${route}: ${why}: an email still goes 5 s after its claim`, async () => {
      const w = world();
      at(0);
      slow(w, 5 * SECOND);
      assert.ok((await ask(w, path)).ok);
      assert.deepEqual(w.to(), [FRIEND]);
    });

    test(`${route}: ${why}: later than that none does, it is told as any email that could not go, and can be asked for again at once`, async () => {
      const w = world();
      at(0);
      const quick = slow(w, 5 * SECOND + 1);
      const res = await ask(w, path);
      assert.deepEqual([res.status, await res.json()], UNSENT);
      assert.deepEqual(w.to(), []);
      const waiting = 'SELECT (SELECT COUNT(*) FROM magic_links) + (SELECT COUNT(*) FROM login_requests) AS n';
      assert.equal(w.row(waiting).n, 0, 'no link or request is left');
      assert.deepEqual({ ...w.row('SELECT sent, refused, failed, late FROM signin_mail') }, { sent: 0, refused: 0, failed: 1, late: 1 });
      quick();
      assert.ok((await ask(w, path, 'friend+other@u.nus.edu')).ok);
      assert.deepEqual(w.to(), ['friend+other@u.nus.edu'], 'its inbox is free');
    });
  }

for (const [route, path] of Object.entries(ROUTES))
  test(`${route}: a claim that took 12 s and a send that would end at 31 s do not make two emails with one asked for at 30 s`, async () => {
    const w = world();
    const { send } = w.env.EMAIL;
    const sending = Promise.withResolvers();
    const go = Promise.withResolvers();
    w.env.EMAIL = { send: async (msg) => (sending.resolve(), await go.promise, send(msg)) };
    at(0);
    const quick = SLOW['D1 is slow to claim'](w, 12 * SECOND);
    const first = ask(w, path, 'friend+a@u.nus.edu', '10.9.0.1');
    await Promise.race([sending.promise, first]);
    quick();
    at(30 * SECOND);
    const second = ask(w, path, 'friend+b@u.nus.edu', '10.9.0.2');
    await Promise.race([second, new Promise((r) => setTimeout(r, 50))]);
    at(31 * SECOND);
    go.resolve();
    await Promise.all([first, second]);
    assert.deepEqual(w.to(), ['friend+b@u.nus.edu']);
  });

for (const [route, path] of Object.entries(ROUTES))
  test(`${route}: an email the mail service refused is not counted as held back by a slow claim`, async () => {
    const w = world();
    at(0);
    w.env.EMAIL = { send: async () => Promise.reject(new Error('refused')) };
    assert.equal((await ask(w, path)).status, 502);
    assert.deepEqual({ ...w.row('SELECT failed, late FROM signin_mail') }, { failed: 1, late: 0 });
  });

test('an email sent behind the reply is held to the same', async () => {
  const w = world();
  at(0);
  await w.flood(LIMITS.RL_MAIL + 1);
  const before = w.to().length;
  const quick = SLOW['D1 is slow to claim'](w, 5 * SECOND + 1);
  w.db._db.prepare("INSERT INTO users (id, email, created, last_seen) VALUES ('late', 'late@u.nus.edu', 0, 0)").run();
  const res = await ask(w, ROUTES['the form'], 'late@u.nus.edu', '10.9.0.9');
  assert.deepEqual([res.status, (await res.json()).busy], [200, true]);
  assert.equal(w.to().length, before);
  quick();
  await ask(w, ROUTES['the form'], 'late@u.nus.edu', '10.9.0.9');
  assert.equal(w.to().at(-1), 'late@u.nus.edu');
});
