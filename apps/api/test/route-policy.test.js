import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeCtx, makeDurableObjects, makeEnv, makeFetch, makeKV } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import { BASE } from './_caller.mjs';
import worker from '../src/index.ts';
import { SESSION_COOKIE, accountTag, hashToken } from '../src/accounts/accounts.ts';
import { openApiSpec } from '../src/openapi.ts';
import { Trip } from '../src/push/tripdo.ts';
import { ACCOUNT_OPERATIONS, isOwn, limitedPerIp, namesAccount, operationAt, policyOf } from '../src/routes.ts';

const LIMITERS = ['RL_AUTH', 'RL_PUBLIC', 'RL_ME', 'RL_ANON', 'RL_ANON_IP', 'RL_PAIR'];
const COOKIE = { cookie: `${SESSION_COOKIE}=web-token` };
const DEVICE = { authorization: 'Bearer device-token' };
const WATCH = { authorization: 'Bearer watch-token' };
const GUESS = { authorization: 'Bearer nope' };
const KEY = { 'x-api-key': 'tk_key' };
const OLD = { 'x-terminus-client': 'android/1.0.0' };
const NAMED = { ...COOKIE, 'x-terminus-account': await accountTag('me') };
const WRONG = { 'x-terminus-account': 'another' };
const CROSS = { 'sec-fetch-site': 'cross-site' };
const hashes = Object.fromEntries(
  await Promise.all(['web-token', 'device-token', 'watch-token', 'tk_key'].map(async (t) => [t, await hashToken(t)])),
);

function seeded() {
  const DB = makeD1();
  const now = Date.now();
  const run = (sql, ...values) => DB._db.prepare(sql).run(...values);
  run("INSERT INTO users (id, email, created, last_seen) VALUES ('me', NULL, ?, ?)", now, now);
  for (const [token, kind, phone] of [
    ['web-token', 'web', null],
    ['device-token', 'device', null],
    ['watch-token', 'device', hashes['device-token']],
  ])
    run(
      'INSERT INTO sessions (token_hash, user_id, kind, platform, created, last_seen, phone) VALUES (?, ?, ?, ?, ?, ?, ?)',
      hashes[token],
      'me',
      kind,
      kind === 'web' ? null : 'ios',
      now,
      now,
      phone,
    );
  run("INSERT INTO api_keys (id, user_id, key_hash, name, hint, created) VALUES ('kid', 'me', ?, 'k', 'k', ?)", hashes.tk_key, now);
  return DB;
}

function bodyThatSays(steps, text) {
  let sent = false;
  return new ReadableStream(
    {
      pull(c) {
        if (sent) return c.close();
        sent = true;
        steps.push('body');
        c.enqueue(new TextEncoder().encode(text));
      },
    },
    { highWaterMark: 0 },
  );
}

async function ask(route, { headers = {}, body = {}, block, d1Fails = 0 } = {}) {
  const [method, path] = route.split(' ');
  installGlobals(makeFetch());
  const steps = [];
  const DB = seeded();
  let left = d1Fails;
  const { prepare } = DB;
  DB.prepare = (sql) => {
    if (steps.at(-1) !== 'd1' || left) steps.push('d1');
    if (left && left--) throw new Error('D1_ERROR: Network connection lost.');
    return prepare(sql);
  };
  const env = {
    ...makeEnv(makeKV({ 'config:minClient': { android: '3.0.0' } })),
    DB,
    TRIPS: makeDurableObjects(Trip),
    ...Object.fromEntries(
      LIMITERS.map((name) => [
        name,
        {
          limit: async ({ key }) => {
            steps.push(`${name} ${key}`);
            return { success: name !== block && key !== block };
          },
        },
      ]),
    ),
  };
  const ctx = makeCtx();
  const res = await worker.fetch(
    new Request(BASE + path, {
      method,
      headers: {
        'cf-connecting-ip': '1.2.3.4',
        'content-type': 'application/json',
        ...headers,
      },
      ...(method === 'GET' || method === 'HEAD' ? {} : { body: bodyThatSays(steps, JSON.stringify(body)), duplex: 'half' }),
    }),
    env,
    ctx,
  );
  const reply = res.clone();
  const answered = [...steps];
  await ctx.settle();
  return { status: res.status, wait: res.headers.get('retry-after'), steps: answered, res: reply };
}

const quietly = async (run) => {
  const { error } = console;
  console.error = () => {};
  try {
    return await run();
  } finally {
    console.error = error;
  }
};

const IP = '1.2.3.4';
const PUB = `RL_PUBLIC pub:${IP}`;
const PAIRING = [`RL_AUTH pair:${IP}`, 'RL_PAIR pair:global'];
const WAYS_IN = [
  ['POST /api/auth/anon', 201, [`RL_ANON_IP anon:${IP}`, 'RL_ANON anon:global', 'body', 'd1']],
  ['POST /api/auth/anon/web', 201, [`RL_ANON_IP anon:${IP}`, 'body', 'RL_ANON anon:global', 'd1']],
  ['POST /api/pair', 400, [...PAIRING, 'body']],
  ['POST /api/pair/web', 400, [...PAIRING, 'body']],
  ['POST /api/pair/check', 400, [...PAIRING, 'body']],
  ['POST /api/restore', 400, [...PAIRING, 'body']],
];

test('each way in asks its own limiters, in order, before or after it reads the body', async () => {
  for (const [route, status, steps] of WAYS_IN) {
    const got = await ask(route);
    assert.deepEqual([got.status, got.steps], [status, steps], route);
  }
});

test('a limiter that refuses stops it there, and says how long to wait', async () => {
  for (const [route, , steps] of WAYS_IN)
    for (const [i, step] of steps.entries()) {
      if (!step.startsWith('RL_')) continue;
      const got = await ask(route, { block: step.slice(step.indexOf(' ') + 1) });
      assert.deepEqual([got.status, got.wait, got.steps], [429, '60', steps.slice(0, i + 1)], `${route}: ${step}`);
    }
});

const EMAIL_SIGN_IN = [
  '/api/auth/login',
  '/api/auth/code',
  '/auth/verify',
  '/auth/approve',
  '/api/auth/app/start',
  '/api/auth/app/poll',
  '/api/auth/app/code',
  '/api/auth/app/merge',
];

test('nothing answers where email sign-in was', async () => {
  for (const path of EMAIL_SIGN_IN)
    for (const method of ['GET', 'POST'])
      for (const headers of [{}, NAMED, DEVICE]) {
        const got = await ask(`${method} ${path}`, { headers, body: { email: 'you@u.nus.edu', code: '222222' } });
        const signedOut = path.startsWith('/api/') && headers !== NAMED && headers !== DEVICE;
        assert.equal(got.status, signedOut ? 401 : 404, `${method} ${path}`);
        assert.equal(got.res.headers.get('set-cookie'), null, path);
      }
});

const SETS_A_SESSION = ['/api/auth/logout', '/api/auth/anon/web', '/api/pair/web'];
const SETS_NONE = ['/api/auth/anon', '/api/pair', '/api/pair/check', '/api/restore'];

test('another site is refused where a session is set or ended, whoever it sends, and elsewhere only with the cookie', async () => {
  for (const method of ['POST', 'PUT', 'DELETE'])
    for (const path of SETS_A_SESSION)
      for (const headers of [{}, COOKIE, DEVICE, KEY]) {
        const got = await ask(`${method} ${path}`, { headers: { ...CROSS, ...headers } });
        assert.deepEqual([got.status, got.steps], [403, []], `${method} ${path} ${JSON.stringify(headers)}`);
      }
  for (const path of [...SETS_NONE, '/api/me/push', '/api/me/keys', '/api/me/nothing']) {
    const byCookie = await ask(`POST ${path}`, { headers: { ...CROSS, ...NAMED } });
    assert.deepEqual([byCookie.status, byCookie.steps], [403, []], path);
    for (const headers of [{}, DEVICE, { ...COOKIE, ...DEVICE }]) {
      const got = await ask(`POST ${path}`, { headers: { ...CROSS, ...headers } });
      assert.doesNotMatch(await got.res.text(), /another site/, `${path} ${JSON.stringify(headers)}`);
    }
  }
  assert.equal((await ask('GET /api/me', { headers: { ...CROSS, ...COOKIE } })).status, 200, 'a read is let through');
  const foreign = { origin: 'https://elsewhere.test' };
  for (const method of ['GET', 'POST'])
    assert.equal((await ask(`${method} /api/auth/logout`, { headers: foreign })).status, 403, `${method} without Sec-Fetch-Site`);
  assert.equal((await ask('POST /api/auth/anon/web', { headers: foreign })).status, 201, 'only the sign-out reads Origin');
});

test('a personal route checks the session, the app’s age, the limit, the route, the page, then the account', async () => {
  const ME = 'RL_ME me:me';
  const at = async (route, options) => {
    const { status, steps } = await ask(route, options);
    return [status, steps];
  };
  assert.deepEqual(await at('POST /api/me/keys'), [401, []]);
  assert.deepEqual(await at('POST /api/me/keys', { headers: { ...GUESS, ...OLD } }), [401, ['d1', `RL_AUTH badtoken:${IP}`]]);
  assert.deepEqual(await at('POST /api/me/keys', { headers: GUESS, block: 'RL_AUTH' }), [429, ['d1', `RL_AUTH badtoken:${IP}`]]);
  assert.deepEqual(await at('POST /api/me/keys', { headers: { ...DEVICE, ...OLD }, block: 'RL_ME' }), [426, ['d1']]);
  assert.deepEqual(await at('PATCH /api/me/nothing', { headers: DEVICE, block: 'RL_ME' }), [429, ['d1', ME]]);
  assert.deepEqual(await at('PATCH /api/me/nothing', { headers: { ...COOKIE, ...WRONG } }), [404, ['d1', ME]]);
  assert.deepEqual(await at('POST /api/me/keys', { headers: { ...DEVICE, ...WRONG } }), [403, ['d1', ME]]);
  assert.deepEqual(await at('POST /api/me/keys', { headers: { ...COOKIE, ...WRONG } }), [412, ['d1', ME]]);
  assert.deepEqual(await at('POST /api/me/keys', { headers: NAMED }), [400, ['d1', ME, 'body']]);
});

test('an app too old to be served can still sign out, delete its account and stop its reminders', async () => {
  const old = { ...DEVICE, ...OLD };
  assert.equal((await ask('POST /api/auth/logout', { headers: old })).status, 200);
  assert.equal((await ask('DELETE /api/me/push', { headers: old })).status, 200);
  assert.equal((await ask('DELETE /api/me', { headers: { ...WATCH, ...OLD } })).status, 403);
  assert.equal((await ask('DELETE /api/me', { headers: old })).status, 200);
  for (const route of ['GET /api/me', 'POST /api/me/push', 'DELETE /api/me/devices/x', 'GET /api/me/nothing', 'GET /api/campus'])
    assert.equal((await ask(route, { headers: old })).status, 426, route);
  assert.equal((await ask('GET /api/campus', { headers: { ...KEY, ...OLD } })).status, 200, 'an API key has no app');
});

test('signing out names its account', async () => {
  const ended = (headers) => ask('POST /api/auth/logout', { headers });
  assert.deepEqual([(await ended({})).status, (await ended({})).steps], [200, []]);
  assert.equal((await ended(COOKIE)).status, 412);
  assert.equal((await ended({ ...COOKIE, ...WRONG })).status, 412);
  assert.equal((await ended(NAMED)).status, 200);
  assert.equal((await ended({ ...DEVICE, ...WRONG })).status, 200);
});

const ANSWERS = ['/api/arrivals', '/api/buses', '/api/lines', '/api/line', '/api/campus'];

test('the answers need a key or a session, each on its own limit', async () => {
  for (const path of ANSWERS) {
    for (const [headers, limit] of [
      [{}, PUB],
      [KEY, 'RL_PUBLIC key:kid'],
      [DEVICE, 'RL_ME acct:me'],
      [COOKIE, 'RL_ME acct:me'],
    ]) {
      const got = await ask(`GET ${path}`, { headers });
      const limits = got.steps.filter((s) => s.startsWith('RL_'));
      assert.deepEqual([limits, got.status === 401], [[limit], limit === PUB], `${path} ${limit}`);
      assert.equal((await ask(`GET ${path}`, { headers, block: limit.split(' ')[0] })).status, 429, `${path} ${limit}`);
    }
  }
  assert.equal((await ask('GET /api/me', { headers: KEY })).status, 401, 'a key opens nothing personal');
});

test('only an answer other than the live buses asks a database that failed once a second time', async () => {
  await quietly(async () => {
    for (const path of ANSWERS) {
      const status = (await ask(`GET ${path}`, { headers: DEVICE, d1Fails: 1 })).status;
      assert.equal(status === 503, path === '/api/buses', `${path}: ${status}`);
    }
    for (const route of ['GET /api/me', 'POST /api/auth/logout', 'POST /api/auth/anon', 'POST /api/me/push']) {
      const got = await ask(route, { headers: DEVICE, d1Fails: 1 });
      assert.deepEqual([got.status, got.steps.filter((s) => s === 'd1').length], [503, 1], route);
    }
  });
});

const PER_IP = [
  '/api/health',
  '/api/status.json',
  '/api/admin/stats',
  '/api/admin/appversion',
  '/api/admin/collect',
  '/api/admin/crashes/dismiss',
  '/api/admin/reports/delete',
  '/api/admin/passkey/challenge',
  '/api/admin/passkey/nothing',
  '/api/errors',
  '/download/latest.json',
  '/download/nothing',
];

test('the open and the operator’s routes are held per address, and the rest are not', async () => {
  for (const path of PER_IP) {
    const got = await ask(`GET ${path}`, { block: 'RL_PUBLIC' });
    assert.deepEqual([got.status, got.wait, got.steps], [429, '60', [PUB]], path);
  }
  for (const path of ['/api/openapi.json', '/api/timings', '/api/admin/nothing', '/api/nothing', '/docs'])
    assert.deepEqual((await ask(`GET ${path}`)).steps, [], path);
});

const SPEC = openApiSpec(BASE).paths;
const ACCOUNT_PATH = /^\/(?:api\/)?(?:auth\/|pair|restore|me(?:\/|$))/;
const DOCUMENTED = Object.entries(SPEC)
  .filter(([path]) => ACCOUNT_PATH.test(path))
  .flatMap(([path, item]) => Object.entries(item).map(([method, op]) => ({ route: `${method.toUpperCase()} ${path}`, op })));
const documentedWhere = (test) =>
  DOCUMENTED.filter(({ op, route }) => test(op, route))
    .map(({ route }) => route)
    .sort();
const takes = (...ways) => JSON.stringify(ways.map((way) => (way ? { [way]: [] } : {})));
const listed = (...ways) => documentedWhere((op) => JSON.stringify(op.security) === takes(...ways));
const MINE = documentedWhere((_, route) => /^\w+ \/api\/me/.test(route));
const WEB_ONLY = ['DELETE /api/me/keys/{id}', 'POST /api/me/keys'];

test('the reference says who may call each account route, and what each must say of itself', () => {
  assert.deepEqual(listed('cookie'), WEB_ONLY);
  assert.deepEqual(
    listed('bearer', 'cookie'),
    MINE.filter((route) => !WEB_ONLY.includes(route)),
  );
  assert.deepEqual(listed('', 'bearer', 'cookie'), ['POST /api/auth/logout']);
  assert.deepEqual(listed(), WAYS_IN.map(([route]) => route).toSorted());

  const names = (where, name) => (op) => (op.parameters ?? []).some((p) => p.in === where && p.name === name);
  const named = [
    ...MINE.filter((route) => route !== 'GET /api/me'),
    'POST /api/auth/anon/web',
    'POST /api/auth/logout',
    'POST /api/pair/web',
  ];
  assert.deepEqual(documentedWhere(names('header', 'x-terminus-account')), named.toSorted());
  assert.deepEqual(
    documentedWhere((op) => '412' in op.responses),
    named.toSorted(),
  );
  assert.deepEqual(documentedWhere(names('query', 'account')), ['GET /api/me/export']);
  assert.deepEqual(
    documentedWhere((op) => '426' in op.responses),
    MINE.filter((route) => ![...WEB_ONLY, 'DELETE /api/me', 'DELETE /api/me/push'].includes(route)),
  );
  assert.deepEqual(
    documentedWhere((op) => !('429' in op.responses && '503' in op.responses)),
    [],
  );
});

const at = ({ method, path }) => `${method} ${path.replace('{id}', 'x')}`;
const saysAnotherSite = async ({ res, status }) => status === 403 && /another site/.test(await res.text());

test('the account routes the Worker declares are the ones the reference lists', () => {
  assert.deepEqual(
    ACCOUNT_OPERATIONS.map(({ method, path }) => `${method} ${path}`).toSorted(),
    documentedWhere(() => true),
  );
});

test('what an account route declares is what the Worker does', async () => {
  for (const declared of ACCOUNT_OPERATIONS) {
    const { path, method, operation } = declared;
    const route = at(declared);
    const policy = policyOf(path);

    const unasked = await ask(route, { headers: DEVICE });
    const own = isOwn(operation);
    assert.equal(unasked.steps.includes('RL_ME me:me'), own, `${route}: on the account’s limit`);
    assert.equal((await ask(route)).status === 401, own, `${route}: needs a caller`);
    assert.equal(unasked.status === 403, operation.caller === 'web', `${route}: from the account page`);

    const watch = await ask(route, { headers: WATCH });
    const forThePhone = /on your iPhone/.test(await watch.res.text());
    assert.equal(forThePhone, operation.managesSetup === true, `${route}: not from a Watch`);

    const wrong = await ask(route, { headers: { ...COOKIE, ...WRONG } });
    assert.equal(wrong.status === 412, namesAccount(operation), `${route}: names its account`);

    const old = await ask(route, { headers: { ...DEVICE, ...OLD } });
    assert.equal(old.status === 426, own && !operation.leaving, `${route}: refuses an old app`);

    assert.equal(unasked.steps[0] === PUB, limitedPerIp(path) || operation.limits?.[0] === 'ip', `${route}: per address`);
    if (method !== 'GET')
      assert.equal(await saysAnotherSite(await ask(route, { headers: CROSS })), policy.setsSession === true, `${route}: another site`);
  }
});

test('a wrong method has no declaration, and an id is passed on whole', () => {
  assert.equal(operationAt('POST', '/api/me'), null);
  assert.equal(operationAt('HEAD', '/api/me'), null);
  assert.equal(operationAt('timing', '/api/me'), null);
  assert.equal(operationAt('GET', '/api/me/keys/k1'), null);
  for (const id of ['k1', '', 'a/b']) {
    const { key, rest } = operationAt('DELETE', `/api/me/keys/${id}`);
    assert.deepEqual([key, rest], ['DELETE /api/me/keys/{id}', id]);
  }
});
