import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeCtx, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import worker from '../src/index.ts';
import { hashToken, inboxKey, mailHashes } from '../src/accounts/accounts.ts';
import { utcDay } from '../src/accounts/mailshare.ts';

export const ADDRESS = 'friend@u.nus.edu';

const NEVER_CAME_MS = 15_000;
const SIGN_IN_KEYS = ['held'];

const kindOf = (key) => key.split(':')[0];
const labelsOf = (calls) => calls.map((c) => c.label).toSorted();
const stillComing = (here, due) => {
  const left = [...due];
  for (const label of here) {
    if (!left.includes(label)) return false;
    left.splice(left.indexOf(label), 1);
  }
  return left.length > 0;
};
const askedOf = (sql) => {
  const [, verb, table] = /^\s*(SELECT|INSERT|UPDATE|DELETE)\b[^]*?\b(?:FROM|INTO|(?<=UPDATE))\s+(\w+)/.exec(sql);
  return `${verb} ${table}`;
};

export const keys = {
  held: async (email) => `held:${await hashToken(inboxKey(email))}`,
};

export async function signInWorld() {
  installGlobals(makeFetch());
  const email = makeEmail();
  const raw = makeD1();
  const env = { ...makeEnv(), EMAIL_FROM: 'terminus@example.test' };
  const store = { ...env.KV };
  const wrote = [];
  const rounds = [];
  const state = { busy: false, mailFails: false, kvFails: false, broken: null };

  let due = null;
  let waiting = [];
  let neverCame = null;
  const release = () => {
    clearTimeout(neverCame);
    const now = waiting;
    waiting = [];
    due.shift();
    rounds.push(labelsOf(now));
    for (const w of now) w.go();
  };
  const turn = (label) => {
    if (!due) return Promise.resolve();
    return new Promise((go) => {
      waiting.push({ label, go });
      const here = waiting;
      clearTimeout(neverCame);
      if (stillComing(labelsOf(here), due[0] ?? [])) neverCame = setTimeout(release, NEVER_CAME_MS);
      else setImmediate(() => waiting === here && release());
    });
  };

  env.KV = {
    ...store,
    get: async (key, type) => {
      if (!SIGN_IN_KEYS.includes(kindOf(key))) return store.get(key, type);
      await turn(`kv ${kindOf(key)}`);
      if (state.kvFails) throw new Error('KV is down');
      return store.get(key, type);
    },
    put: async (key, value) => {
      wrote.push(`put ${kindOf(key)} ${value}`);
      return store.put(key, value);
    },
    delete: async (key) => {
      wrote.push(`forget ${kindOf(key)}`);
      return store.delete(key);
    },
  };

  const ran = (sql) => {
    if (state.broken?.test(sql)) throw new Error('D1 is down');
    if (!/^\s*SELECT/.test(sql)) wrote.push(askedOf(sql));
  };
  const statement = (sql, inner) => {
    const alone =
      (how) =>
      async (...args) => {
        await turn(`d1 ${askedOf(sql)}`);
        ran(sql);
        return inner[how](...args);
      };
    return {
      sql,
      bind: (...p) => statement(sql, inner.bind(...p)),
      first: alone('first'),
      all: alone('all'),
      run: alone('run'),
      inBatch: { run: async () => (ran(sql), inner.run()) },
    };
  };
  env.DB = {
    _db: raw._db,
    prepare: (sql) => statement(sql, raw.prepare(sql)),
    batch: async (list) => {
      await turn(`d1 batch of ${list.length}`);
      return raw.batch(list.map((s) => s.inBatch));
    },
  };
  env.RL_MAIL = { limit: async ({ key }) => (wrote.push(`take ${key}`), { success: !state.busy }) };
  env.EMAIL = {
    send: async (msg) => {
      wrote.push('email');
      if (state.mailFails) throw new Error('no post today');
      return email.send(msg);
    },
  };

  const post = async (path, body, headers = {}) => {
    wrote.length = 0;
    rounds.length = 0;
    const ctx = makeCtx();
    const req = new Request(`https://bus.example.test${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    const res = await worker.fetch(req, env, ctx);
    await ctx.settle();
    return { res, status: res.status, body: await res.json(), wrote: [...wrote], rounds: [...rounds] };
  };
  const postInRounds = async (expected, path, body) => {
    due = [...expected];
    const got = await post(path, body);
    due = null;
    assert.deepEqual(got.rounds, expected, 'what is waited for together');
    return got;
  };
  const mailed = async (n, at) => {
    const { address, inbox } = await mailHashes(ADDRESS);
    for (let i = 0; i < n; i++)
      raw._db
        .prepare('INSERT INTO inbox_mail (id, address, inbox, inbox_until, at, again) VALUES (?, ?, ?, ?, ?, ?)')
        .run(`${at}-${i}`, address, inbox, at + 3_600_000, at, at + 60_000);
  };
  const given = {
    held: async () => store.put(await keys.held(ADDRESS), '1'),
    cooling: async () => mailed(1, FROZEN_NOW - 1_000),
    noBudget: async () => mailed(10, FROZEN_NOW - 30 * 60_000),
    lockedOut: async () =>
      raw._db
        .prepare('INSERT INTO wrong_codes (day, address, n) VALUES (?, ?, 20)')
        .run(new Date(FROZEN_NOW).toISOString().slice(0, 10), await hashToken(ADDRESS)),
    blocked: async () => raw._db.prepare('INSERT INTO blocklist VALUES (?, 0)').run(ADDRESS),
    known: async () => raw._db.prepare("INSERT INTO users (id, email, created, last_seen) VALUES ('known', ?, 0, 0)").run(ADDRESS),
    busy: async () => (state.busy = true),
    daySpent: async () => {
      for (const share of ['new', 'app'])
        raw._db.prepare('INSERT INTO signin_mail (day, share, sent) VALUES (?, ?, 300)').run(utcDay(FROZEN_NOW), share);
    },
    mailFails: async () => (state.mailFails = true),
    kvFails: async () => (state.kvFails = true),
    noDatabase: async () => (state.broken = /./),
    noAddress: async () => (state.broken = /blocklist/),
  };
  return { env, email, state, store, post, postInRounds, given };
}
