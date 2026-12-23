import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeCtx, makeDurableObjects, makeEnv, makeFetch, makeKV } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import worker from '../src/index.ts';
import { openSession } from '../src/accounts/accounts.ts';
import { Trip } from '../src/push/tripdo.ts';

const D2 = [{ name: 'D2', arrivalTime: '9', nextArrivalTime: '19', passengers: 'low' }];
const PROFILE = {
  home: { stops: ['PGP'] },
  manual: [{ day: 4, arriveByMin: 600, endMin: 660, to: 'UTOWN', label: 'GEA1000', venue: '' }],
};
const wait = (ms, value) => new Promise((r) => setTimeout(r, ms, value));

async function world(seed = {}) {
  installGlobals(makeFetch({ byStop: { PGP: D2, PGPR: D2, UTOWN: D2 } }));
  const env = { ...makeEnv(makeKV(seed)), DB: makeD1() };
  env.TRIPS = makeDurableObjects(Trip, () => env);
  env.DB._db.prepare("INSERT INTO users (id, email, created, last_seen) VALUES ('u', 'you@u.nus.edu', ?, ?)").run(FROZEN_NOW, FROZEN_NOW);
  env.DB._db.prepare("INSERT INTO profiles VALUES ('u', ?, 1)").run(JSON.stringify(PROFILE));
  const authorization = `Bearer ${await openSession(env.DB, 'u', 'device', 'Phone', FROZEN_NOW)}`;
  const call = async (method, path, body) => {
    const ctx = makeCtx();
    const init = { method, headers: { authorization, 'content-type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) };
    return { res: await worker.fetch(new Request(`https://bus.example.test${path}`, init), env, ctx), ctx };
  };
  return { env, call };
}

test('a device id read that never ends holds up nobody once its five seconds are over', async () => {
  const kept = { token: 'kept-token-0000000', userid: 'U', domain: 'PUBLIC', expMs: FROZEN_NOW + 3_600_000, version: '0.0.0-test' };
  const { env, call } = await world({ 'auth:session': kept });
  await env.KV.put('auth:deviceid', 'abcdef0123456789');
  const { get } = env.KV;
  let reads = 0;
  env.KV.get = (key, ...rest) => (key === 'auth:deviceid' && reads++ === 0 ? new Promise(() => {}) : get(key, ...rest));
  await Promise.race([call('GET', '/api/arrivals?stop=COM3'), wait(300)]);
  Date.now = () => FROZEN_NOW + 10_000;
  const later = await Promise.race([call('GET', '/api/arrivals?stop=UTOWN'), wait(1_000, null)]);
  assert.equal(later?.res.status, 200);
});
