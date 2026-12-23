import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeCtx, FROZEN_NOW } from './_stubs.mjs';
import { cachedFetch } from '../src/feeds/edgecache.ts';

const options = (over = {}) => ({
  ctx: makeCtx(),
  nowMs: FROZEN_NOW,
  key: 'https://terminus.internal/test/A',
  failKey: 'https://terminus.internal/test-failed/A',
  fetch: async () => ({ value: 1, fetchedAt: FROZEN_NOW }),
  freshMs: 15_000,
  staleMaxS: 300,
  failMemoS: 20,
  inflight: new Map(),
  ...over,
});

test('a cache that cannot be written to still serves the good answer, and marks no failure', async () => {
  const cache = installGlobals(null);
  const put = cache.put.bind(cache);
  cache.put = async (req, res) => {
    if ((typeof req === 'string' ? req : req.url) === 'https://terminus.internal/test/A') throw new Error('cache write failed');
    return put(req, res);
  };
  const o = options();
  const out = await cachedFetch(o);
  await o.ctx.settle();
  assert.equal(out.value, 1);
  assert.equal(out.available, true);
  assert.equal(await cache.match('https://terminus.internal/test-failed/A'), undefined, 'no failure memo for a good answer');
});

const marker = async (cache) => (await cache.match('https://terminus.internal/test/A/pending')).text();

function gate() {
  let open;
  const p = new Promise((r) => (open = r));
  return { p, open };
}

test("the answer doesn't wait for its cache write; until it lands, the marker stays and this isolate shares the fetch", async () => {
  const cache = installGlobals(null);
  const put = cache.put.bind(cache);
  const held = gate();
  cache.put = async (req, res) => {
    if ((typeof req === 'string' ? req : req.url) === 'https://terminus.internal/test/A') await held.p;
    return put(req, res);
  };
  let calls = 0;
  const o = options({ fetch: async () => ({ value: ++calls, fetchedAt: FROZEN_NOW }) });
  const out = await cachedFetch(o);
  assert.equal(out.value, 1, 'answered with the write still held');
  assert.ok(await cache.match('https://terminus.internal/test/A/pending'), 'the marker is up until the answer is in the cache');
  assert.equal((await cachedFetch(o)).value, 1, 'a second caller here shares the fetch rather than making another');
  assert.equal(calls, 1);

  held.open();
  await o.ctx.settle();
  assert.equal(o.inflight.size, 0);
  assert.equal(await marker(cache), 'done', 'the marker says so once the write is in');
  assert.equal((await (await cache.match('https://terminus.internal/test/A')).json()).value, 1);
});

test('a failure answers at once, and its memos are set before this isolate lets go of the key', async () => {
  const cache = installGlobals(null);
  const put = cache.put.bind(cache);
  const held = gate();
  cache.put = async (req, res) => {
    if ((typeof req === 'string' ? req : req.url) === 'https://terminus.internal/test-failed/A') await held.p;
    return put(req, res);
  };
  let calls = 0;
  const o = options({
    fetch: async () => {
      calls++;
      throw new Error('feed down');
    },
  });
  await assert.rejects(cachedFetch(o), /feed down/);
  await assert.rejects(cachedFetch(o), /feed down/, 'the failed job is shared until its memo is written');
  assert.equal(calls, 1);
  held.open();
  await o.ctx.settle();
  assert.equal(o.inflight.size, 0);
  assert.ok(await cache.match('https://terminus.internal/test-failed/A'));
  await assert.rejects(cachedFetch(o), /recently failed/, 'then the memo quiets the key');
  assert.equal(calls, 1);
});

test("a marker write slower than the fetch can't outlive it", async () => {
  const cache = installGlobals(null);
  const put = cache.put.bind(cache);
  const held = gate();
  cache.put = async (req, res) => {
    if ((typeof req === 'string' ? req : req.url) === 'https://terminus.internal/test/A/pending') await held.p;
    return put(req, res);
  };
  const o = options();
  assert.equal((await cachedFetch(o)).value, 1);
  held.open();
  await o.ctx.settle();
  assert.equal(await marker(cache), 'done', 'ended after it was written, not before');
});

function cacheInRounds(cache) {
  const rounds = [];
  let waiting = [];
  const match = cache.match.bind(cache);
  cache.match = (req) =>
    new Promise((resolve) => {
      if (!waiting.length)
        setTimeout(() => {
          const now = waiting;
          waiting = [];
          rounds.push(now.map((w) => w.path));
          for (const w of now) w.resolve(match(w.req));
        }, 5);
      waiting.push({ req, resolve, path: new URL(typeof req === 'string' ? req : req.url).pathname });
    });
  return rounds;
}

const BREAKERS = ['https://terminus.internal/breaker', 'https://terminus.internal/breaker/buses'];
const tripped = { keys: BREAKERS, opens: () => null, maxAgeS: 60 };

test('a miss looks up its breakers, its failure memo and the marker side by side, before it asks the feed', async () => {
  const cache = installGlobals(null);
  const rounds = cacheInRounds(cache);
  const cold = options({ breaker: tripped });
  await cachedFetch(cold);
  await cold.ctx.settle();
  assert.deepEqual(rounds, [['/test/A'], ['/breaker', '/breaker/buses', '/test-failed/A']]);
  rounds.length = 0;
  const later = options({ breaker: tripped, nowMs: FROZEN_NOW + 16_000 });
  await cachedFetch(later);
  await later.ctx.settle();
  assert.deepEqual(rounds, [['/test/A'], ['/breaker', '/breaker/buses', '/test-failed/A', '/test/A/pending']]);
});

test('whichever memo is set quiets the feed, the breaker’s reason before the key’s own', async () => {
  for (const [set, said] of [
    [[BREAKERS[0], BREAKERS[1], 'https://terminus.internal/test-failed/A'], '/breaker'],
    [[BREAKERS[1], 'https://terminus.internal/test-failed/A'], '/breaker/buses'],
    [['https://terminus.internal/test-failed/A'], '/test-failed/A'],
  ]) {
    const cache = installGlobals(null);
    for (const url of set) await cache.put(url, new Response(new URL(url).pathname, { headers: { 'cache-control': 'max-age=60' } }));
    let calls = 0;
    const o = options({ breaker: tripped, fetch: async () => calls++ });
    await assert.rejects(cachedFetch(o), (err) => err.message === `upstream recently failed: ${said}`);
    assert.equal(calls, 0);
  }
});

test('requests of one isolate that miss together share one fetch', async () => {
  cacheInRounds(installGlobals(null));
  let calls = 0;
  const o = options({ breaker: tripped, fetch: async () => ({ value: ++calls, fetchedAt: FROZEN_NOW }) });
  await cachedFetch(o);
  await o.ctx.settle();
  const later = { ...o, nowMs: FROZEN_NOW + 16_000 };
  const got = await Promise.all([cachedFetch(later), cachedFetch(later), cachedFetch(later)]);
  await later.ctx.settle();
  assert.deepEqual([calls, ...got.map((g) => g.value)], [2, 2, 2, 2]);
});

test('an old answer is asked for again once its fetch is over, even where the cache refuses to delete', async () => {
  const cache = installGlobals(null);
  cache.delete = async () => {
    throw new Error('Unable to delete cached response.');
  };
  let calls = 0;
  const fetch = async () => ({ value: ++calls, fetchedAt: Date.now() });
  const elsewhere = async (atMs) => {
    Date.now = () => FROZEN_NOW + atMs;
    const o = options({ freshMs: 5_000, nowMs: Date.now(), fetch, inflight: new Map() });
    const got = await cachedFetch(o);
    await o.ctx.settle();
    return [got.value, got.stale];
  };
  assert.deepEqual(await elsewhere(0), [1, false]);
  assert.deepEqual(await elsewhere(4_000), [1, false]);
  assert.deepEqual(await elsewhere(6_000), [2, false], 'the first fetch ended long ago: nothing to wait for');
});

test('an old answer is served while another isolate is still fetching, and the feed is not asked twice', async () => {
  installGlobals(null);
  let calls = 0;
  const first = options({ fetch: async () => ({ value: ++calls, fetchedAt: FROZEN_NOW }) });
  await cachedFetch(first);
  await first.ctx.settle();
  const held = gate();
  const nowMs = FROZEN_NOW + 16_000;
  const here = options({ nowMs, raceMs: 1, fetch: async () => (calls++, await held.p, { value: 2, fetchedAt: nowMs }) });
  assert.equal((await cachedFetch(here)).stale, true);
  const elsewhere = options({ nowMs, fetch: async () => ({ value: ++calls, fetchedAt: nowMs }) });
  assert.equal((await cachedFetch(elsewhere)).stale, true);
  assert.equal(calls, 2);
  held.open();
  await here.ctx.settle();
});
