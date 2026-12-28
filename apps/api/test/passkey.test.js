import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeCtx, makeEnv, makeFetch } from './_stubs.mjs';
import { makeAuthenticator } from './_passkey.mjs';
import worker from '../src/index.ts';
import {
  CHALLENGE_MS,
  challengeOk,
  derToRaw,
  newChallenge,
  newSession,
  PASSKEYS_KEY,
  SESSION_MS,
  sessionOk,
} from '../src/accounts/passkey.ts';
import { b64url, fromB64url } from '../src/push/webpush.ts';

const BASE = 'https://bus.example.test';
const TOKEN = 'operator-secret';
const forged = (session) => session.replace(/\.(.)([^.]*)$/, (_, first, rest) => `.${first === 'A' ? 'B' : 'A'}${rest}`);

function setup() {
  installGlobals(makeFetch());
  const env = { ...makeEnv(), HEALTH_TOKEN: TOKEN };
  const call = async (path, { method = 'GET', body, token, origin = BASE } = {}) => {
    const headers = {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { 'x-health-token': token } : {}),
    };
    const ctx = makeCtx();
    const res = await worker.fetch(
      new Request(origin + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      env,
      ctx,
    );
    await ctx.settle();
    return res;
  };
  const challenge = async () => (await (await call('/api/admin/passkey/challenge')).json()).challenge;
  return { env, call, challenge };
}

for (const alg of [-7, -8]) {
  test(`a passkey (${alg === -7 ? 'ES256' : 'Ed25519'}) added with the token signs in, and its session opens the dashboard`, async () => {
    const { env, call, challenge } = setup();
    const a = await makeAuthenticator({ alg });

    const added = await call('/api/admin/passkey/register', { method: 'POST', token: TOKEN, body: await a.create(await challenge()) });
    assert.equal(added.status, 201, await added.clone().text());
    const kept = JSON.parse(await env.KV.get(PASSKEYS_KEY));
    assert.deepEqual(
      kept.map((p) => [p.id, p.rpId, p.alg, p.name]),
      [[a.id, 'bus.example.test', alg, 'test device']],
    );

    const res = await call('/api/admin/passkey/signin', { method: 'POST', body: await a.get(await challenge()) });
    assert.equal(res.status, 200, await res.clone().text());
    const { session, expires } = await res.json();
    assert.match(session, /^op1\.\d{13}\./);
    assert.ok(Date.parse(expires) > Date.now());

    assert.equal((await call('/api/admin/stats', { token: session })).status, 200, 'the session opens the dashboard');
    assert.equal((await call('/api/admin/stats', { token: forged(session) })).status, 404, 'a forged one does not');
    const again = await call('/api/admin/passkey/register', {
      method: 'POST',
      token: session,
      body: await (await makeAuthenticator()).create(await challenge()),
    });
    assert.equal(again.status, 404, 'a session cannot add a passkey');
  });
}

test('without the token, nothing is added', async () => {
  const { env, call, challenge } = setup();
  const a = await makeAuthenticator();
  for (const token of [undefined, 'wrong']) {
    const res = await call('/api/admin/passkey/register', { method: 'POST', token, body: await a.create(await challenge()) });
    assert.equal(res.status, 404);
  }
  assert.equal(await env.KV.get(PASSKEYS_KEY), null);
});

test('while the kept passkeys cannot be read, adding one changes nothing and says to try again', async () => {
  const { env, call, challenge } = setup();
  const register = async (a) =>
    call('/api/admin/passkey/register', { method: 'POST', token: TOKEN, body: await a.create(await challenge()) });
  const first = await makeAuthenticator();
  assert.equal((await register(first)).status, 201);
  const { get } = env.KV;
  env.KV.get = async (key, type) => {
    if (key === PASSKEYS_KEY) throw new Error('KV is down');
    return get.call(env.KV, key, type);
  };
  const second = await makeAuthenticator();
  const res = await register(second);
  assert.equal(res.status, 503);
  assert.match((await res.json()).error, /nothing was changed; try again in a minute/);
  env.KV.get = get;
  const kept = async () => JSON.parse(await env.KV.get(PASSKEYS_KEY)).map((p) => p.id);
  assert.deepEqual(await kept(), [first.id]);
  assert.equal((await register(second)).status, 201);
  assert.deepEqual(await kept(), [first.id, second.id]);
});

for (const stored of ['{"not":"a list"}', '[{"id":'])
  test(`a kept list that is damaged is named to the operator and left as it is: ${stored}`, async () => {
    const { env, call, challenge } = setup();
    await env.KV.put(PASSKEYS_KEY, stored);
    const body = await (await makeAuthenticator()).create(await challenge());
    const res = await call('/api/admin/passkey/register', { method: 'POST', token: TOKEN, body });
    assert.equal(res.status, 503);
    const { error } = await res.json();
    assert.match(error, /operator:passkeys/);
    assert.doesNotMatch(error, /try again in a minute/);
    assert.equal(await env.KV.get(PASSKEYS_KEY), stored);
  });

test('a challenge to add a passkey checks the token first, and lists the ones kept here', async () => {
  const { call, challenge } = setup();
  const reg = (token, origin) => call('/api/admin/passkey/challenge?register=1', { token, origin });
  assert.equal((await reg()).status, 404);
  assert.equal((await reg('wrong')).status, 404);
  const { session } = await newSession(TOKEN, Date.now());
  assert.equal((await reg(session)).status, 404, 'a session will not do');
  assert.deepEqual((await (await reg(TOKEN)).json()).exclude, []);
  const a = await makeAuthenticator();
  await call('/api/admin/passkey/register', { method: 'POST', token: TOKEN, body: await a.create(await challenge()) });
  assert.deepEqual((await (await reg(TOKEN)).json()).exclude, [a.id]);
  assert.deepEqual((await (await reg(TOKEN, 'https://beta.example.test')).json()).exclude, [], 'only this host’s');
});

test('a passkey is refused: unknown, another site, another host, unverified, a stale or forged challenge', async () => {
  const { call, challenge } = setup();
  const a = await makeAuthenticator();
  assert.equal(
    (await call('/api/admin/passkey/register', { method: 'POST', token: TOKEN, body: await a.create(await challenge()) })).status,
    201,
  );

  const signin = (body, origin) => call('/api/admin/passkey/signin', { method: 'POST', body, origin });
  assert.equal((await signin(await (await makeAuthenticator()).get(await challenge()))).status, 403, 'not a kept passkey');
  assert.equal((await signin(await a.get(await challenge(), { o: 'https://evil.example' }))).status, 403, 'signed for another origin');
  assert.equal((await signin(await a.get(await challenge()), 'https://beta.example.test')).status, 403, 'kept for another host');
  assert.equal((await signin(await a.get(await challenge(), { flags: 0x01 }))).status, 403, 'the user was not verified');
  assert.equal((await signin(await a.get(await newChallenge('another token', Date.now())))).status, 403, 'a challenge not ours');
  assert.equal((await signin(await a.get(await newChallenge(TOKEN, Date.now() - 6 * 60_000)))).status, 403, 'a challenge run out');

  const good = await a.get(await challenge());
  assert.equal(
    (await signin({ ...good, signature: (await a.get(await challenge())).signature })).status,
    403,
    'a signature over something else',
  );
  assert.equal((await signin({ id: a.id })).status, 400);
  assert.equal((await signin(good)).status, 200);

  const b = await makeAuthenticator();
  const made = await b.create(await challenge(), { flags: 0x41 });
  assert.equal(
    (await call('/api/admin/passkey/register', { method: 'POST', token: TOKEN, body: made })).status,
    403,
    'made without verifying the user',
  );
  const other = await b.create(await challenge());
  assert.equal(
    (await call('/api/admin/passkey/register', { method: 'POST', token: TOKEN, body: { ...other, id: a.id } })).status,
    403,
    'an id the authenticator did not make',
  );
});

test('a challenge with any byte of its mac changed, cut short or past its time is refused', async () => {
  const now = Date.now();
  const good = await newChallenge(TOKEN, now);
  assert.equal(await challengeOk(TOKEN, good, now), true);
  assert.equal(await challengeOk(TOKEN, good, now + CHALLENGE_MS), false, 'expired');
  assert.equal(await challengeOk('rotated', good, now), false);
  const bytes = fromB64url(good);
  for (const i of [0, 8, 23, 24, 31, 39]) {
    const changed = bytes.slice();
    changed[i] ^= 1;
    assert.equal(await challengeOk(TOKEN, b64url(changed), now), false, `byte ${i}`);
  }
  assert.equal(await challengeOk(TOKEN, b64url(bytes.subarray(0, 39)), now), false, 'one byte short');
});

test('a session dies with its expiry, and with the token', async () => {
  const now = Date.now();
  const { session } = await newSession(TOKEN, now);
  assert.equal(await sessionOk(TOKEN, session, now + SESSION_MS - 1), true);
  assert.equal(await sessionOk(TOKEN, session, now + SESSION_MS), false);
  assert.equal(await sessionOk('rotated', session, now), false);
  assert.equal(await sessionOk(undefined, session, now), false);
  assert.equal(await sessionOk(TOKEN, `${session}.junk`, now), false, 'nothing after the mac');
  assert.equal(await sessionOk(TOKEN, TOKEN, now), false, 'the token itself is not a session');
  assert.equal(await challengeOk(TOKEN, session.split('.')[2], now), false, 'nor is a session a challenge');
});

test('the forged session these tests send is refused, whatever the real one ends in', async () => {
  const start = 1_800_000_000_000;
  for (let now = start; now < start + 4_096; now++) {
    const { session } = await newSession(TOKEN, now);
    assert.equal(await sessionOk(TOKEN, forged(session), now), false, session);
  }
});

test('the timelapse days open with a session too', async () => {
  const { call } = setup();
  const { session } = await newSession(TOKEN, Date.now());
  assert.notEqual((await call('/api/timelapse/days', { token: session })).status, 404);
  assert.equal((await call('/api/timelapse/days', { token: 'op1.9999999999999.AAAA' })).status, 404);
});

test('DER signatures come out as r and s, padded and trimmed', () => {
  const r = new Uint8Array(32).fill(1);
  const s = Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? 0x80 : i));
  const der = Uint8Array.from([0x30, 2 + 31 + 2 + 33, 0x02, 31, ...r.subarray(1), 0x02, 33, 0, ...s]);
  const raw = derToRaw(der);
  assert.deepEqual([...raw.subarray(0, 32)], [0, ...r.subarray(1)]);
  assert.deepEqual([...raw.subarray(32)], [...s]);
  assert.equal(derToRaw(Uint8Array.from([0x31, 0, 0, 0, 0, 0, 0, 0])), null);
});
