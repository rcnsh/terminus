import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeFetch } from './_stubs.mjs';
import { world } from './_form.mjs';
import { LATEST_SEND_MS, MAIL_TIMEOUT_MS } from '../src/accounts/accounts.ts';
import { UNDECIDED_MS } from '../src/accounts/mailshare.ts';

const SECOND = 1000;
const MIN = 60 * SECOND;
const HOUR = 60 * MIN;
const OWNER = 'myfriend@gmail.com';

const dotted = (i) => [...'myfriend'].map((c, at) => (at && (i >> (at - 1)) & 1 ? `.${c}` : c)).join('');
const spelling = (i) =>
  [
    `myfriend+${i}@gmail.com`,
    `${dotted(i + 1)}@gmail.com`,
    `${dotted(i + 1)}@googlemail.com`,
    `MyFriend+${i}.x@GMail.com`,
    `m.yfriend+${i}@googlemail.com`,
  ][i % 5];

const byForm = (w, email, i = 0) => w.login(email, { ip: `10.3.${i}.1` });
const byApp = (w, email, i = 0) => w.post('/api/auth/app/start', { email, name: 'x' }, { ip: `10.2.${i}.1` });
const ROUTES = { 'the form': [byForm, 'mail:new', 'mail:global', 'new'], 'an app': [byApp, 'mail:app', 'mail:app-known', 'app'] };

const account = (w, email) =>
  w.db._db.prepare('INSERT INTO users (id, email, created, last_seen) VALUES (?, ?, 0, 0)').run(email.toLowerCase(), email.toLowerCase());
const withOwner = () => {
  const w = world();
  account(w, OWNER);
  return w;
};
const at = (ms) => installGlobals(makeFetch(), FROZEN_NOW + ms);
const never = () => new Promise(() => {});

const instead = (of, method, other) => {
  const real = of[method];
  of[method] = other;
  return () => (of[method] = real);
};
const limiting = (keys, answer) => (w) => {
  const { limit } = w.env.RL_MAIL;
  return instead(w.env.RL_MAIL, 'limit', async (asked) => (keys.includes(asked.key) ? answer() : limit(asked)));
};
const full = (key) => limiting([key], () => ({ success: false }));
const throwing = (key) =>
  limiting([key], () => {
    throw new Error('limiter down');
  });
const refusingToSend = (w) =>
  instead(w.env.EMAIL, 'send', async () => {
    throw Object.assign(new Error('x'), { code: 'E_RECIPIENT_SUPPRESSED' });
  });

const unsent = {};
for (const [route, [ask, fresh, known, share]] of Object.entries(ROUTES)) {
  unsent[`${route}: the day for new addresses is spent`] = { ask, set: (w) => (w.spend(share, 300), () => {}) };
  unsent[`${route}: the minute for new addresses is spent`] = { ask, set: full(fresh) };
  unsent[`${route}: the minute for addresses with an account is spent`] = { ask, accounts: true, set: full(known) };
  unsent[`${route}: the limiter throws`] = { ask, set: throwing(fresh) };
  unsent[`${route}: the limiter throws, for addresses with an account`] = { ask, accounts: true, set: throwing(known) };
  unsent[`${route}: the mail service refuses the email`] = { ask, set: refusingToSend };
  unsent[`${route}: the mail service refuses the email, for addresses with an account`] = {
    ask,
    accounts: true,
    set: refusingToSend,
    after: MIN,
  };
  unsent[`${route}: the address is on the blocklist`] = {
    ask,
    set: (w, spellings) => {
      for (const s of spellings) w.db._db.prepare('INSERT OR IGNORE INTO blocklist VALUES (?, 0)').run(s.toLowerCase());
      return () => {};
    },
  };
  unsent[`${route}: the request was abandoned before it claimed anything`] = {
    ask: async (w, email, i) => {
      void ask(w, email, i);
    },
    set: (w) => {
      const real = w.env.DB;
      const stuck = { bind: () => stuck, first: never, all: never, run: never };
      w.env.DB = { ...real, prepare: () => stuck, batch: never };
      return () => (w.env.DB = real);
    },
  };
  unsent[`${route}: the inbox was emailed a moment ago`] = {
    ask,
    set: async (w) => {
      await ask(w, 'my.friend@gmail.com', 90);
      assert.deepEqual(w.to(), ['my.friend@gmail.com']);
      return () => {};
    },
    after: MIN,
  };
  unsent[`${route}: the address is not one that can be mailed`] = {
    ask: (w, _email, i) => ask(w, `myfriend+${i}..x@gmail.com`, i),
    set: () => () => {},
  };
}

for (const [why, { ask, accounts, set, after = 0 }] of Object.entries(unsent))
  test(`${why}: however often other spellings of an inbox are asked for, its owner is emailed`, async () => {
    for (const times of [10, 30])
      for (const together of [true, false])
        for (const [route, [owner]] of Object.entries(ROUTES)) {
          const told = `${times} ${together ? 'at once' : 'in turn'}, then ${route}`;
          const w = withOwner();
          const spellings = Array.from({ length: times }, (_, i) => spelling(i));
          if (accounts) for (const s of new Set(spellings)) account(w, s);
          const undo = await set(w, spellings);
          const before = w.to().length;
          if (together) await Promise.all(spellings.map((s, i) => ask(w, s, i)));
          else for (const [i, s] of spellings.entries()) await ask(w, s, i);
          assert.equal(w.to().length, before, `${told}: nothing was sent to the spellings`);
          undo();
          if (after) w.later(after);
          const res = await owner(w, OWNER, 80);
          assert.ok(res.ok, `${told}: ${res.status}`);
          assert.deepEqual(w.to().slice(before), [OWNER], told);
        }
  });

for (const [route, [ask]] of Object.entries(ROUTES)) {
  test(`${route}: emails that are delivered to the spellings do count: one a minute and ten an hour for the inbox`, async () => {
    const w = withOwner();
    await Promise.all(Array.from({ length: 30 }, (_, i) => ask(w, spelling(i), i)));
    assert.equal(w.to().length, 1, 'thirty at once');
    for (const ms of [31 * SECOND, MIN - 1]) {
      at(ms);
      await ask(w, OWNER, 80);
      assert.equal(w.to().length, 1, `${ms} ms later`);
    }
    for (let i = 1; i < 12; i++) {
      w.later(i * MIN);
      await ask(w, spelling(i));
      assert.equal(w.to().length, Math.min(i + 1, 10), `minute ${i}`);
    }
    w.later(HOUR - 1);
    await ask(w, OWNER);
    assert.equal(w.to().length, 10, 'inside the hour');
    w.later(HOUR);
    await ask(w, OWNER);
    assert.equal(w.to().at(-1), OWNER, 'an hour after the first');
  });

  test(`${route}: an email that timed out may have gone, so it counts as one that did`, async (t) => {
    const w = withOwner();
    const asked = Promise.withResolvers();
    const undo = instead(w.env.EMAIL, 'send', () => (asked.resolve(), never()));
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const reply = ask(w, spelling(0));
    await asked.promise;
    t.mock.timers.tick(MAIL_TIMEOUT_MS);
    assert.equal((await reply).status, 502);
    t.mock.timers.reset();
    undo();
    at(MIN - 1);
    await ask(w, OWNER, 1);
    assert.deepEqual(w.to(), []);
    for (let i = 1; i < 11; i++) {
      w.later(i * MIN);
      await ask(w, spelling(i));
    }
    assert.equal(w.to().length, 9);
  });

  for (const [how, stop] of Object.entries({
    'the runtime stopped before it was sent': (w) => {
      const reached = Promise.withResolvers();
      const undo = instead(w.env.RL_MAIL, 'limit', () => (reached.resolve(), never()));
      return { reached: reached.promise, undo };
    },
    'could not be taken back': (w) => {
      const reached = Promise.withResolvers();
      const { batch } = w.env.DB;
      const { limit } = w.env.RL_MAIL;
      w.env.RL_MAIL.limit = async () => ({ success: false });
      w.env.DB.batch = async (list) => {
        if (!list.some((s) => s.sql.startsWith('DELETE FROM inbox_mail'))) return batch(list);
        reached.resolve();
        throw new Error('D1 is down');
      };
      return { reached: reached.promise, undo: () => ((w.env.DB.batch = batch), (w.env.RL_MAIL.limit = limit)) };
    },
  }))
    test(`${route}: a request that ${how} holds the inbox for the half minute it could have taken, and no longer`, async () => {
      const w = withOwner();
      for (let i = 0; i < 10; i++) {
        at(i * MIN);
        const { reached, undo } = stop(w);
        await Promise.race([reached, ask(w, spelling(i), i)]);
        await new Promise((r) => setImmediate(r));
        undo();
      }
      at(9 * MIN + UNDECIDED_MS - 1);
      await ask(w, OWNER, 80);
      assert.deepEqual(w.to(), []);
      at(9 * MIN + UNDECIDED_MS);
      await ask(w, OWNER, 81);
      assert.deepEqual(w.to(), [OWNER]);
    });
}

test('a request under way holds its inbox for longer than its email may take, with time left to say that it went', () => {
  assert.equal(UNDECIDED_MS, LATEST_SEND_MS + MAIL_TIMEOUT_MS + 5 * SECOND);
});
