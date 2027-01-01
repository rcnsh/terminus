import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeCtx, FROZEN_NOW } from './_stubs.mjs';
import { heldInRounds } from './_waits.mjs';
import { cachedFetch } from '../src/feeds/edgecache.ts';
import { GateBusy } from '../src/feeds/feedgate.ts';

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

function beforePut(cache, url, fn) {
  const put = cache.put.bind(cache);
  cache.put = async (req, res) => {
    if ((typeof req === 'string' ? req : req.url) === url) await fn();
    return put(req, res);
  };
}

test('a cache that cannot be written to still serves the good answer, and marks no failure', async () => {
  const cache = installGlobals(null);
  beforePut(cache, 'https://terminus.internal/test/A', () => {
    throw new Error('cache write failed');
  });
  const o = options();
  const out = await cachedFetch(o);
  await o.ctx.settle();
  assert.equal(out.value, 1);
  assert.equal(out.available, true);
  assert.equal(await cache.match('https://terminus.internal/test-failed/A'), undefined, 'no failure memo for a good answer');
});

test('a cached answer that is not JSON is a miss, not a crash', async () => {
  const cache = installGlobals(null);
  let calls = 0;
  const o = options({ fetch: async () => (calls++, { value: 2, fetchedAt: FROZEN_NOW }) });
  cache._store.set(o.key, { body: new TextEncoder().encode('{"fetchedAt": 1, trunc').buffer, headers: {}, expiresAt: FROZEN_NOW + 60_000 });
  const out = await cachedFetch(o);
  await o.ctx.settle();
  assert.equal(out.value, 2);
  assert.equal(out.available, true);
  assert.equal(calls, 1);
});

const marker = async (cache) => (await cache.match('https://terminus.internal/test/A/pending')).text();

function gate() {
  let open;
  const p = new Promise((r) => (open = r));
  return { p, open };
}

test("the answer doesn't wait for its cache write; until it lands, the marker stays and this isolate shares the fetch", async () => {
  const cache = installGlobals(null);
  const held = gate();
  beforePut(cache, 'https://terminus.internal/test/A', () => held.p);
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
  const held = gate();
  beforePut(cache, 'https://terminus.internal/test-failed/A', () => held.p);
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
  const held = gate();
  beforePut(cache, 'https://terminus.internal/test/A/pending', () => held.p);
  const o = options();
  assert.equal((await cachedFetch(o)).value, 1);
  held.open();
  await o.ctx.settle();
  assert.equal(await marker(cache), 'done', 'ended after it was written, not before');
});

function cacheInRounds(cache) {
  const held = heldInRounds();
  const match = cache.match.bind(cache);
  cache.match = async (req) => {
    await held.turn(new URL(typeof req === 'string' ? req : req.url).pathname);
    return match(req);
  };
  return held;
}

const BREAKERS = ['https://terminus.internal/breaker', 'https://terminus.internal/breaker/buses'];
const MISS = ['/breaker', '/breaker/buses', '/test-failed/A'];
const AGAIN = [...MISS, '/test/A/pending'];
const tripped = { keys: BREAKERS, opens: () => null, maxAgeS: 60 };

test('a miss looks up its breakers, its failure memo and the marker side by side, before it asks the feed', async () => {
  const cache = installGlobals(null);
  const { rounds, expect } = cacheInRounds(cache);
  expect(['/test/A'], MISS);
  const cold = options({ breaker: tripped });
  await cachedFetch(cold);
  await cold.ctx.settle();
  assert.deepEqual(rounds, [['/test/A'], MISS]);
  expect(['/test/A'], AGAIN);
  const later = options({ breaker: tripped, nowMs: FROZEN_NOW + 16_000 });
  await cachedFetch(later);
  await later.ctx.settle();
  assert.deepEqual(rounds, [['/test/A'], AGAIN]);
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
  const { expect } = cacheInRounds(installGlobals(null));
  expect(['/test/A'], MISS);
  let calls = 0;
  const o = options({ breaker: tripped, fetch: async () => ({ value: ++calls, fetchedAt: FROZEN_NOW }) });
  await cachedFetch(o);
  await o.ctx.settle();
  const later = { ...o, nowMs: FROZEN_NOW + 16_000 };
  const three = (paths) => [...paths, ...paths, ...paths];
  expect(three(['/test/A']), three(AGAIN));
  const got = await Promise.all([cachedFetch(later), cachedFetch(later), cachedFetch(later)]);
  await later.ctx.settle();
  assert.deepEqual([calls, ...got.map((g) => g.value)], [2, 2, 2, 2]);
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

test('an old copy says the feed is failing when it failed or is paused, not when the refresh is slow or under way elsewhere', async () => {
  const served = async (fetch, over = {}) => {
    const cache = installGlobals(null);
    const old = { value: 0, fetchedAt: FROZEN_NOW - 60_000 };
    const o = options({ fetch, raceMs: 5, ...over });
    await cache.put(o.key, new Response(JSON.stringify(old), { headers: { 'cache-control': 'max-age=300' } }));
    const first = await cachedFetch(o);
    const again = () => cachedFetch(o);
    return { o, cache, first, again };
  };
  const fail = (err) => async () => {
    throw err;
  };

  const down = await served(fail(new Error('feed down')));
  assert.deepEqual([down.first.value, down.first.stale, down.first.failing], [0, true, true]);
  await down.o.ctx.settle();
  assert.equal((await down.again()).failing, true, 'and while it is paused');

  const held = gate();
  const slow = await served(() => held.p);
  assert.deepEqual([slow.first.value, slow.first.stale, slow.first.failing], [0, true, undefined]);
  held.open({ value: 1, fetchedAt: FROZEN_NOW });
  await slow.o.ctx.settle();
  const fresh = await slow.again();
  assert.deepEqual([fresh.value, fresh.stale, fresh.failing], [1, false, undefined]);

  const busy = await served(fail(new GateBusy('asked elsewhere')), { memoes: (err) => !(err instanceof GateBusy) });
  assert.deepEqual([busy.first.value, busy.first.stale, busy.first.failing], [0, true, undefined]);
});
