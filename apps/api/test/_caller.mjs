import { makeCtx } from './_stubs.mjs';
import worker from '../src/index.ts';
import { ACCOUNT_HEADER, accountTag, hashToken, tokenFrom } from '../src/accounts/accounts.ts';

export const BASE = 'https://bus.example.test';

export async function accountOf(env, cookie) {
  const token = tokenFrom(new Request(BASE, { headers: { cookie } }));
  const row = token && (await env.DB._db.prepare('SELECT user_id AS id FROM sessions WHERE token_hash = ?').get(await hashToken(token)));
  return row ? accountTag(row.id) : null;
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
  await send(env, '/api/auth/login', { method: 'POST', body: { email: 'you@u.nus.edu' } });
  const verify = await send(env, '/auth/verify', { method: 'POST', form: { t: env.EMAIL.lastToken() } });
  return verify.headers.get('set-cookie').split(';')[0];
}

export async function pairPhone(env, cookie, name) {
  const { code } = await (await send(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  return (await (await send(env, '/api/pair', { method: 'POST', body: { code, name } })).json()).token;
}
