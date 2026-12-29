import { FROZEN_NOW, installGlobals, makeCtx, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import { BASE, naming } from './_caller.mjs';
import worker from '../src/index.ts';

const LIMITS = { RL_AUTH: 10, RL_ANON: 300, RL_ANON_IP: 60 };

function counting(limit) {
  const used = new Map();
  return {
    used,
    limit: async ({ key }) => {
      const n = (used.get(key) ?? 0) + 1;
      used.set(key, n);
      return { success: n <= limit };
    },
  };
}

export function world() {
  installGlobals(makeFetch());
  const db = makeD1();
  db._db.exec("INSERT INTO users (id, created, last_seen) VALUES ('known', 0, 0)");
  const env = { ...makeEnv(), DB: db };
  const minute = () => {
    for (const [name, limit] of Object.entries(LIMITS)) env[name] = counting(limit);
  };
  minute();
  const settling = [];
  const post = async (path, body, { ip = '10.0.0.1', cookie, form, headers = {}, wait = true } = {}) => {
    const ctx = makeCtx();
    const res = await worker.fetch(
      new Request(BASE + path, {
        method: 'POST',
        headers: await naming(env, {
          'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json',
          'cf-connecting-ip': ip,
          ...(cookie ? { cookie } : {}),
          ...headers,
        }),
        body: form ? new URLSearchParams(form).toString() : JSON.stringify(body),
      }),
      env,
      ctx,
    );
    if (wait) await ctx.settle();
    else settling.push(ctx);
    return res;
  };
  const get = (path, cookie) => worker.fetch(new Request(BASE + path, { headers: { cookie } }), env, makeCtx());
  const row = (sql, ...p) => db._db.prepare(sql).get(...p);
  const later = (ms) => {
    installGlobals(makeFetch(), FROZEN_NOW + ms);
    minute();
  };
  return { env, db, post, get, row, later, settling };
}
