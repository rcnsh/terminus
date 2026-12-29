import { makeCtx } from './_stubs.mjs';
import worker from '../src/index.ts';
import { ACCOUNT_HEADER, accountTag, hashToken, openSession, tokenFrom } from '../src/accounts/accounts.ts';

export const BASE = 'https://bus.example.test';

export const WATCH = { 'x-terminus-client': 'ios-watch/3.13.0' };

export const cookieOf = (res) => res.headers.get('set-cookie')?.split(';')[0] ?? null;

export async function userOf(env, cookie) {
  const token = tokenFrom(new Request(BASE, { headers: { cookie } }));
  return (token && env.DB._db.prepare('SELECT user_id AS id FROM sessions WHERE token_hash = ?').get(await hashToken(token))?.id) || null;
}

export async function accountOf(env, cookie) {
  const id = await userOf(env, cookie);
  return id ? accountTag(id) : null;
}

export async function naming(env, headers = {}) {
  if (ACCOUNT_HEADER in headers) {
    const { [ACCOUNT_HEADER]: given, ...rest } = headers;
    return given === null ? rest : headers;
  }
  const account = headers.cookie && !headers.authorization && env.DB?._db ? await accountOf(env, headers.cookie) : null;
  return account ? { ...headers, [ACCOUNT_HEADER]: account } : headers;
}

export async function send(env, path, { method = 'GET', body, form, token, cookie, headers: extra = {} } = {}) {
  let headers = { ...extra };
  let payload;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  if (form) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    payload = new URLSearchParams(form).toString();
  }
  if (token) headers.authorization = `Bearer ${token}`;
  if (cookie) headers.cookie = cookie;
  headers = await naming(env, headers);
  const ctx = makeCtx();
  const res = await worker.fetch(
    new Request(BASE + path, { method, headers, ...(payload === undefined ? {} : { body: payload }) }),
    env,
    ctx,
  );
  await ctx.settle();
  await env.TRIPS?.settle();
  return res;
}

export async function cookieFor(env) {
  return cookieOf(await send(env, '/api/auth/anon/web', { method: 'POST', body: {} }));
}

export async function phoneOn(env, cookie, name = 'Phone', client) {
  return openSession(env.DB, await userOf(env, cookie), 'device', name, Date.now(), client);
}

export async function pairWatch(env, by, name = 'Apple Watch') {
  const { code } = await (await send(env, '/api/me/pair-code', { method: 'POST', ...by })).json();
  return (await (await send(env, '/api/pair', { method: 'POST', body: { code, name }, headers: WATCH })).json()).token;
}
