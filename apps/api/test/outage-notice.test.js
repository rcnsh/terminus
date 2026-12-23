import test from 'node:test';
import assert from 'node:assert/strict';
import { FROZEN_NOW, installGlobals, makeCtx, makeEnv, makeFetch, makeKV } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import worker from '../src/index.ts';
import { openSession } from '../src/accounts/accounts.ts';

const bus = [{ name: 'D2', arrivalTime: '9', nextArrivalTime: '19', passengers: 'low' }];
const profile = (manual) => ({ home: { stops: ['PGP'] }, manual });
const CLASS = { day: 4, arriveByMin: 600, endMin: 660, to: 'UTOWN', label: 'GEA1000 @ UTown', venue: '' };

for (const [name, manual] of [
  ['with no class', []],
  ['with a live bus', [CLASS]],
]) {
  test(`a new isolate's card ${name} does not wait to hear whether NUS is down: it would not say so`, async () => {
    installGlobals(makeFetch({ byStop: { PGP: bus, PGPR: bus, UTOWN: bus } }));
    const kv = makeKV();
    const get = kv.get;
    kv.get = (key, ...rest) => (key === 'monitor:upstream' ? new Promise(() => {}) : get(key, ...rest));
    const env = { ...makeEnv(kv), DB: makeD1() };
    env.DB._db.prepare("INSERT INTO users (id, email, created, last_seen) VALUES ('u', 'you@u.nus.edu', ?, ?)").run(FROZEN_NOW, FROZEN_NOW);
    env.DB._db.prepare("INSERT INTO profiles VALUES ('u', ?, 1)").run(JSON.stringify(profile(manual)));
    const headers = { authorization: `Bearer ${await openSession(env.DB, 'u', 'device', 'Phone', FROZEN_NOW)}` };
    const answered = worker.fetch(new Request('https://bus.example.test/api/me/next', { headers }), env, makeCtx());
    const res = await Promise.race([answered, new Promise((r) => setTimeout(r, 1_000, null))]);
    assert.ok(res, 'waited for monitor:upstream');
    assert.equal((await res.json()).card.notice, null);
  });
}

test('a card that is an estimate still says since when NUS has been down', async () => {
  installGlobals(makeFetch({ fail: true }));
  const since = FROZEN_NOW - 30 * 60_000;
  const kv = makeKV({ 'monitor:upstream': { up: false, since, reason: 'network', checkedAt: FROZEN_NOW - 60_000 } });
  const env = { ...makeEnv(kv), DB: makeD1() };
  env.DB._db.prepare("INSERT INTO users (id, email, created, last_seen) VALUES ('u', 'you@u.nus.edu', ?, ?)").run(FROZEN_NOW, FROZEN_NOW);
  env.DB._db.prepare("INSERT INTO profiles VALUES ('u', ?, 1)").run(JSON.stringify(profile([CLASS])));
  const headers = { authorization: `Bearer ${await openSession(env.DB, 'u', 'device', 'Phone', FROZEN_NOW)}` };
  const res = await worker.fetch(new Request('https://bus.example.test/api/me/next', { headers }), env, makeCtx());
  const { quality, card } = await res.json();
  assert.notEqual(quality, 'live');
  assert.match(card.notice, /^NUS's live bus times have been down since /);
});
