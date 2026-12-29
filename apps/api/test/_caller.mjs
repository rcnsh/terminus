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

export const IPHONE = { 'x-terminus-client': 'ios/4.0.0' };
export const ANDROID = { 'x-terminus-client': 'android/4.0.0' };
export const MAC = { 'x-terminus-client': 'mac/4.0.0' };
export const SAFARI = {
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15',
};

export async function startOn(env, headers = IPHONE, name = 'iPhone') {
  return (await (await send(env, '/api/auth/anon', { method: 'POST', body: { name }, headers })).json()).token;
}

export async function codeFrom(env, by) {
  return (await (await send(env, '/api/me/pair-code', { method: 'POST', ...by })).json()).code;
}

export const redeem = (env, code, headers = ANDROID, name = 'Pixel 9') =>
  send(env, '/api/pair', { method: 'POST', body: { code, name }, headers });

export const redeemInBrowser = (env, code, { cookie, headers = SAFARI } = {}) =>
  send(env, '/api/pair/web', { method: 'POST', body: { code }, cookie, headers });

export async function joinWith(env, by, headers, name) {
  const { token } = await (await redeem(env, await codeFrom(env, by), headers, name)).json();
  await send(env, '/api/me', { token });
  return token;
}

export async function joinInBrowser(env, by, options) {
  const cookie = cookieOf(await redeemInBrowser(env, await codeFrom(env, by), options));
  await send(env, '/api/me', { cookie });
  return cookie;
}

export const pairWatch = (env, phone, name = 'Apple Watch') => joinWith(env, phone, WATCH, name);
