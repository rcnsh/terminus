import { FROZEN_NOW, installGlobals, makeCtx, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import { naming } from './_caller.mjs';
import worker from '../src/index.ts';
import { utcDay } from '../src/accounts/mailshare.ts';

export const BASE = 'https://bus.example.test';
export const KNOWN = 'friend@u.nus.edu';
export const LIMITS = { RL_AUTH: 10, RL_MAIL: 30, RL_ANON: 300, RL_ANON_IP: 60 };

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
  db._db.prepare("INSERT INTO users (id, email, created, last_seen) VALUES ('known', ?, 0, 0)").run(KNOWN);
  const email = makeEmail();
  const env = { ...makeEnv(), DB: db, EMAIL: email, EMAIL_FROM: 'terminus@example.test' };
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
  const login = (address, more) => post('/api/auth/login', { email: address }, more);
  const get = (path, cookie) => worker.fetch(new Request(BASE + path, { headers: { cookie } }), env, makeCtx());
  const to = () => email.sent.map((m) => m.to);
  const row = (sql, ...p) => db._db.prepare(sql).get(...p);
  const flood = async (n = 33, name = 'stranger') => {
    for (let i = 0; i < n; i++) await login(`${name}${i}@example.com`, { ip: `10.1.0.${Math.floor(i / 10)}` });
  };
  const later = (ms) => {
    installGlobals(makeFetch(), FROZEN_NOW + ms);
    minute();
  };
  const spend = (share, sent) =>
    db._db.prepare('INSERT INTO signin_mail (day, share, sent) VALUES (?, ?, ?)').run(utcDay(FROZEN_NOW), share, sent);
  return { env, db, email, post, login, get, to, row, flood, later, spend, settling };
}

export const byForm = (w, email, i = 0) => w.login(email, { ip: `10.3.${i}.1` });
export const byApp = (w, email, i = 0) => w.post('/api/auth/app/start', { email, name: 'x' }, { ip: `10.2.${i}.1` });

export const cookieOf = (res) => res.headers.get('set-cookie')?.split(';')[0] ?? null;
export const shown = async (res) => ({
  status: res.status,
  body: await res.json(),
  cookie: res.headers.get('set-cookie')?.replace(/=[^;]+/, '=…') ?? null,
});
