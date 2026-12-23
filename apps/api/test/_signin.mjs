import { FROZEN_NOW, installGlobals, makeCtx, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import worker from '../src/index.ts';
import { hashToken, inboxKey } from '../src/accounts/accounts.ts';

export const ADDRESS = 'friend@u.nus.edu';

const HOUR = Math.floor(FROZEN_NOW / 3_600_000);
const DAY = Math.floor(FROZEN_NOW / 86_400_000);
const HOLDING = 40;
const SIGN_IN_KEYS = ['held', 'mail', 'mailhour', 'code', 'wrongcodes'];

const kindOf = (key) => key.split(':')[0];
const askedOf = (sql) => {
  if (/UNION ALL/.test(sql)) return 'recent';
  const [, verb, table] = /^\s*(SELECT|INSERT|UPDATE|DELETE)\b[^]*?\b(?:FROM|INTO|(?<=UPDATE))\s+(\w+)/.exec(sql);
  return `${verb} ${table}`;
};

export const keys = {
  held: async (email) => `held:${await hashToken(inboxKey(email))}`,
  cooling: async (email) => `mail:${await hashToken(inboxKey(email))}`,
  budget: async (email) => `mailhour:${await hashToken(inboxKey(email))}:${HOUR}`,
  wrongCodes: async (email) => `wrongcodes:${await hashToken(email)}:${DAY}`,
};

export async function signInWorld() {
  installGlobals(makeFetch());
  const email = makeEmail();
  const raw = makeD1();
  const env = { ...makeEnv(), EMAIL_FROM: 'terminus@example.test' };
  const store = { ...env.KV };
  const wrote = [];
  const rounds = [];
  const state = { busy: false, mailFails: false, kvFails: false, broken: null, inRounds: false };

  let waiting = [];
  let timer = null;
  const release = () => {
    const now = waiting;
    waiting = [];
    rounds.push(now.map((w) => w.label).toSorted());
    for (const w of now) w.go();
  };
  const turn = (label) => {
    if (!state.inRounds) return Promise.resolve();
    clearTimeout(timer);
    timer = setTimeout(release, HOLDING);
    return new Promise((go) => waiting.push({ label, go }));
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
      wrote.push(kindOf(key) === 'code' ? 'put code' : `put ${kindOf(key)} ${value}`);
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
  const given = {
    held: async () => store.put(await keys.held(ADDRESS), '1'),
    cooling: async () => store.put(await keys.cooling(ADDRESS), '1'),
    noBudget: async () => store.put(await keys.budget(ADDRESS), '10'),
    lockedOut: async () => store.put(await keys.wrongCodes(ADDRESS), '20'),
    blocked: async () => raw._db.prepare('INSERT INTO blocklist VALUES (?, 0)').run(ADDRESS),
    recent: async () =>
      raw._db
        .prepare("INSERT INTO magic_links (token_hash, email, created, expires) VALUES ('earlier', ?, ?, ?)")
        .run(ADDRESS, FROZEN_NOW - 1_000, FROZEN_NOW + 1_000),
    busy: async () => (state.busy = true),
    mailFails: async () => (state.mailFails = true),
    kvFails: async () => (state.kvFails = true),
    noDatabase: async () => (state.broken = /./),
    noRecent: async () => (state.broken = /UNION ALL/),
    noBlocklist: async () => (state.broken = /blocklist/),
  };
  return { env, email, state, store, post, given };
}
