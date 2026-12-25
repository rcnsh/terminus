import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeCtx, makeDurableObjects, makeEnv, makeFetch, makeKV } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import { aMoment, heldInRounds, tellingRows, unlessStuck } from './_waits.mjs';
import worker from '../src/index.ts';
import { openSession } from '../src/accounts/accounts.ts';
import { FeedGate } from '../src/feeds/feedgate.ts';
import { Trip } from '../src/push/tripdo.ts';
import { timingOf } from '../src/timing.ts';

const BASE = 'https://bus.example.test';
const MINUTE = 60_000;
const CLIENT = 'android/3.12.2';
const D2 = [{ name: 'D2', arrivalTime: '9', nextArrivalTime: '19', passengers: 'low' }];
const PROFILE = {
  home: { stops: ['PGP'] },
  manual: [{ day: 4, arriveByMin: 600, endMin: 660, to: 'UTOWN', label: 'GEA1000 @ UTown', venue: '' }],
};
const NEVER_HELD = 'config:appVersion';

async function isolate(seed = {}) {
  const fetchImpl = makeFetch({ byStop: { PGP: D2, PGPR: D2, UTOWN: D2 } });
  installGlobals(fetchImpl);
  const kv = makeKV({ 'config:minClient': { android: '3.0.0' }, ...seed });
  await kv.put('config:appVersion', 'univus_android_2.60.0_141');
  await kv.put('auth:deviceid', 'abcdef0123456789');
  const db = makeD1();
  db._db.prepare("INSERT INTO users (id, email, created, last_seen) VALUES ('u', 'you@u.nus.edu', ?, ?)").run(FROZEN_NOW, FROZEN_NOW);
  db._db.prepare("INSERT INTO profiles VALUES ('u', ?, 1)").run(JSON.stringify(PROFILE));
  const token = await openSession(db, 'u', 'device', 'Phone', FROZEN_NOW);
  const reads = [];
  const state = { stuck: false, until: null, answered: null, sessionFound: null };
  const get = kv.get.bind(kv);
  kv.get = async (key, ...rest) => {
    reads.push(key);
    if (state.stuck && key !== NEVER_HELD) return new Promise(() => {});
    if (state.until) await state.until();
    return get(key, ...rest);
  };
  let found;
  const env = {
    ...makeEnv(kv),
    DB: tellingRows(db, () => found?.()),
    TRIPS: makeDurableObjects(Trip),
    FEED_GATE: makeDurableObjects(FeedGate),
  };
  const call = async (path, atMs, client = CLIENT) => {
    installGlobals(null, FROZEN_NOW + atMs);
    reads.length = 0;
    const ctx = makeCtx();
    const headers = { authorization: `Bearer ${token}`, 'x-terminus-client': client };
    let answer;
    state.answered = new Promise((r) => (answer = r));
    state.sessionFound = new Promise((r) => (found = r));
    const res = await unlessStuck(worker.fetch(new Request(BASE + path, { headers }), env, ctx));
    answer();
    if (!state.stuck) {
      await ctx.settle();
      await ctx.settle();
    }
    if (!res) return { status: 'waited for KV' };
    return { status: res.status, body: await res.json(), waited: timingOf(res).waitedCalls.kv, reads: reads.toSorted() };
  };
  return { env, kv, state, call, fetchImpl };
}

test('an isolate that holds its KV values answers without waiting for KV, however long KV takes', async () => {
  for (const [path, forTheFeed] of [
    ['/api/me', 0],
    ['/api/me/next', 1],
    ['/api/me/day', 1],
  ]) {
    const { state, call } = await isolate();
    assert.equal((await call(path, 0)).status, 200);
    const again = await call(path, 1_000);
    assert.deepEqual([again.waited, again.reads.filter((k) => !k.startsWith('config:collect:'))], [0, []], `${path} inside the minute`);
    state.stuck = true;
    const later = await call(path, 14_000 + MINUTE);
    assert.deepEqual([later.status, later.waited], [200, forTheFeed], `${path}: only the feed's version is never held`);
  }
});

test('a raised config:minClient turns an old app away from the second request on, and never waits past the hour', async () => {
  const { kv, state, call } = await isolate();
  assert.equal((await call('/api/me', 0)).status, 200);
  await kv.put('config:minClient', JSON.stringify({ android: '4.0.0' }));
  assert.equal((await call('/api/me', 59_000)).status, 200);
  state.until = () => state.answered;
  assert.equal((await call('/api/me', 61_000)).status, 200, 'the held minimum, read again behind this answer');
  state.until = null;
  assert.equal((await call('/api/me', 62_000)).status, 426);
  await kv.put('config:minClient', JSON.stringify({ android: '3.0.0' }));
  state.until = () => state.sessionFound.then(aMoment);
  assert.equal((await call('/api/me', 62_000 + 61 * MINUTE)).status, 200, 'held too long: read before answering');
});

const VERSION = 'univus_android_2.60.0_141';
const TOKEN = { token: 'kept-by-another-isolate', userid: 'U', domain: 'PUBLIC', expMs: FROZEN_NOW + 60 * MINUTE, version: VERSION };
const FOR_ACCOUNTS = ['calendar:data', 'config:minClient'];
const FOR_THE_FEED = ['auth:deviceid', 'auth:session', 'config:appVersion'];

function inRounds(kv) {
  const held = heldInRounds();
  const get = kv.get.bind(kv);
  kv.get = async (key, ...rest) => {
    if (!key.startsWith('config:collect:')) await held.turn(key);
    return get(key, ...rest);
  };
  return held;
}

test('a new isolate reads all it needs from KV side by side, beside the session lookup, and answers from the real values', async () => {
  for (const [path, needs] of [
    ['/api/me', FOR_ACCOUNTS],
    ['/api/me/next', [...FOR_ACCOUNTS, ...FOR_THE_FEED, 'monitor:upstream']],
    ['/api/arrivals?stop=PGP', [...FOR_ACCOUNTS, ...FOR_THE_FEED]],
  ]) {
    const { kv, call, fetchImpl } = await isolate({ 'auth:session': TOKEN });
    const { rounds, expect } = inRounds(kv);
    expect(needs);
    assert.equal((await call(path, 0)).status, 200);
    assert.deepEqual(
      rounds.map((r) => r.toSorted()),
      [needs.toSorted()],
      path,
    );
    assert.equal(fetchImpl.counts.auth, 0, 'the kept token is used, none is minted');
    expect();
    assert.equal((await call(path, 1_000)).status, 200);
    assert.deepEqual(rounds, [], `${path}: a warm isolate reads nothing`);
  }
  const { kv, call } = await isolate({ 'config:minClient': { android: '9.0.0' } });
  inRounds(kv).expect(FOR_ACCOUNTS);
  assert.equal((await call('/api/me', 0)).status, 426, 'a new isolate judges the app by the real minimum');
});

test('a token is minted only once KV has none to give, however early it was first read, and never by a request that needs no feed', async () => {
  const { kv, call, fetchImpl } = await isolate();
  let sessionReads = 0;
  const get = kv.get.bind(kv);
  kv.get = async (key, ...rest) => {
    if (key === 'auth:session' && ++sessionReads === 1) {
      await kv.put('auth:session', JSON.stringify(TOKEN));
      return null;
    }
    return get(key, ...rest);
  };
  assert.equal((await call('/api/arrivals?stop=PGP', 0)).body.available, true);
  assert.deepEqual([sessionReads, fetchImpl.counts.auth], [2, 0], 'another isolate minted in between: its token is used');
  assert.equal(fetchImpl.requests[0].body.token, TOKEN.token);

  const quiet = await isolate();
  assert.equal((await quiet.call('/api/me/day', 0, 'android/2.0.0')).status, 426);
  assert.deepEqual(quiet.fetchImpl.counts, { auth: 0, shuttle: 0, public: 0 });
});

test('signing up without an email waits for nothing in KV, and a page reads none of it', async () => {
  const { state, call } = await isolate();
  state.stuck = true;
  assert.equal((await call('/api/auth/config', 0)).status, 200);
  const { env } = await isolate();
  const read = [];
  env.KV.get = (key) => (read.push(key), new Promise(() => {}));
  await worker.fetch(new Request(`${BASE}/robots.txt`), env, makeCtx());
  assert.deepEqual(read, []);
  const anon = worker.fetch(new Request(`${BASE}/api/auth/anon`, { method: 'POST', body: '{}' }), env, makeCtx());
  assert.equal((await unlessStuck(anon))?.status, 201);
});

test('KV keeps its nearby copy longer for what seldom changes, and never for the feed’s own keys', async () => {
  const { kv, call } = await isolate({ 'auth:session': TOKEN });
  const asked = {};
  const get = kv.get.bind(kv);
  kv.get = (key, options) => ((asked[key] = options?.cacheTtl ?? 60), get(key, options));
  await call('/api/me/next', 0);
  const { 'config:collect:eta': _eta, 'config:collect:timing': _timing, 'config:collect:legacy': _legacy, ...waitedFor } = asked;
  assert.deepEqual(waitedFor, {
    'calendar:data': 3_600,
    'config:minClient': 300,
    'config:appVersion': 60,
    'auth:session': 60,
    'auth:deviceid': 60,
    'monitor:upstream': 60,
  });
});
