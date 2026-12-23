import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeCtx, makeDurableObjects, makeEnv, makeFetch, makeKV } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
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
  const state = { stuck: false };
  const get = kv.get.bind(kv);
  kv.get = (key, ...rest) => {
    reads.push(key);
    return state.stuck && key !== NEVER_HELD ? new Promise(() => {}) : get(key, ...rest);
  };
  const env = {
    ...makeEnv(kv),
    DB: db,
    TRIPS: makeDurableObjects(Trip),
    FEED_GATE: makeDurableObjects(FeedGate),
  };
  const call = async (path, atMs, client = CLIENT) => {
    installGlobals(null, FROZEN_NOW + atMs);
    reads.length = 0;
    const ctx = makeCtx();
    const headers = { authorization: `Bearer ${token}`, 'x-terminus-client': client };
    const answered = worker.fetch(new Request(BASE + path, { headers }), env, ctx);
    const res = await Promise.race([answered, new Promise((r) => setTimeout(r, 1_000, null))]);
    if (!state.stuck) {
      await ctx.settle();
      await ctx.settle();
    }
    return res && { status: res.status, body: await res.json(), waited: timingOf(res).waitedCalls.kv, reads: reads.toSorted() };
  };
  return { kv, state, call, fetchImpl };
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
    assert.ok(later, `${path} waited for KV`);
    assert.deepEqual([later.status, later.waited], [200, forTheFeed], `${path}: only the feed's version is never held`);
  }
});

test('a raised config:minClient turns an old app away from the second request on, and never waits past the hour', async () => {
  const { kv, call } = await isolate();
  assert.equal((await call('/api/me', 0)).status, 200);
  await kv.put('config:minClient', JSON.stringify({ android: '4.0.0' }));
  assert.equal((await call('/api/me', 59_000)).status, 200);
  assert.equal((await call('/api/me', 61_000)).status, 200, 'the held minimum, read again behind this answer');
  assert.equal((await call('/api/me', 62_000)).status, 426);
  await kv.put('config:minClient', JSON.stringify({ android: '3.0.0' }));
  assert.equal((await call('/api/me', 62_000 + 61 * MINUTE)).status, 200, 'held too long: read before answering');
});
