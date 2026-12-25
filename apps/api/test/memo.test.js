import test from 'node:test';
import assert from 'node:assert/strict';

import { makeCtx } from './_stubs.mjs';
import { duringRequest } from '../src/afterwards.ts';
import { Lru, kvMemo, onceEvery, perScope } from '../src/memo.ts';

test('a bounded memo drops the entry used longest ago, and keeps the ones just used', () => {
  const lru = new Lru(3);
  lru.set('a', 1).set('b', 2).set('c', 3);
  assert.equal(lru.get('a'), 1);
  lru.set('d', 4);
  assert.equal(lru.size, 3);
  assert.equal(lru.get('b'), undefined);
  assert.deepEqual(
    ['a', 'c', 'd'].map((k) => lru.get(k)),
    [1, 3, 4],
  );
});

test('once every window: a repeat inside the window is quiet, one after it is due, a clock gone backwards is due', () => {
  const once = onceEvery(60_000, 10);
  assert.equal(once.due('k', 1_000_000), true);
  assert.equal(once.due('k', 1_059_999), false);
  assert.equal(once.due('other', 1_059_999), true);
  assert.equal(once.due('k', 1_060_000), true);
  assert.equal(once.due('k', 1_000_000), true);
});

test('once every window stays under its bound and remembers the keys seen last', () => {
  const once = onceEvery(60_000, 100);
  for (let i = 0; i < 1000; i++) once.due(`k${i}`, 1_000_000);
  assert.equal(once.size, 100);
  assert.equal(once.due('k999', 1_000_001), false);
  assert.equal(once.due('k0', 1_000_001), true);
});

test('each scope gets its own instance; no scope shares one', () => {
  const of = perScope(() => ({}));
  const a = {};
  assert.equal(of(a), of(a));
  assert.notEqual(of(a), of({}));
  assert.equal(of(undefined), of(null));
});

const MINUTE = 60_000;
const T0 = 1_000_000_000;

function slowRead() {
  const reads = [];
  const read = () => new Promise((resolve, reject) => reads.push({ resolve, reject }));
  return { reads, read };
}

const soon = async (p) => Promise.race([p, new Promise((r) => setTimeout(r, 5, 'waits'))]);

test('in a request, a held value past its minute is served at once and read again behind it, once', async () => {
  const { reads, read } = slowRead();
  const memo = kvMemo(MINUTE, read, 10 * MINUTE);
  const env = { KV: {} };
  const ctx = makeCtx();
  const get = (atMs) => duringRequest(ctx, () => soon(memo.get(env, T0 + atMs)));
  const first = duringRequest(ctx, () => memo.get(env, T0));
  assert.equal(await get(0), 'waits', 'nothing held yet: the first waits for the real value');
  reads[0].resolve('old');
  assert.equal(await first, 'old');
  assert.equal(await get(MINUTE - 1), 'old');
  assert.equal(reads.length, 1);
  assert.deepEqual(await Promise.all([get(MINUTE), get(MINUTE), get(MINUTE + 1)]), ['old', 'old', 'old']);
  assert.equal(reads.length, 2, 'one read behind the three');
  reads[1].resolve('new');
  await ctx.settle();
  assert.equal(await get(MINUTE + 2), 'new');
  assert.equal(await get(2 * MINUTE - 1), 'new', 'fresh for a minute from when it was asked for');
  assert.equal(reads.length, 2);
});

test('a value held too long is waited for, and so is any lapsed one outside a request', async () => {
  const { reads, read } = slowRead();
  const memo = kvMemo(MINUTE, read, 10 * MINUTE);
  const env = { KV: {} };
  const ctx = makeCtx();
  const first = memo.get(env, T0);
  reads[0].resolve('old');
  await first;
  assert.equal(await soon(memo.get(env, T0 + MINUTE)), 'waits', 'an object or the cron has no request to outlive');
  reads[1].resolve('newer');
  await new Promise((r) => setTimeout(r));
  assert.equal(await duringRequest(ctx, () => soon(memo.get(env, T0 + 11 * MINUTE))), 'waits');
  assert.equal(reads.length, 3);
  reads[2].resolve('');
  assert.equal(await soon(kvMemo(MINUTE, async () => 'x').get(env, T0)), 'x');
});

test('a read behind a held value that fails or never ends is tried again, and the value stays', async () => {
  const { reads, read } = slowRead();
  const memo = kvMemo(MINUTE, read, 60 * MINUTE);
  const env = { KV: {} };
  const ctx = makeCtx();
  const get = (atMs) => duringRequest(ctx, () => soon(memo.get(env, T0 + atMs)));
  const first = duringRequest(ctx, () => memo.get(env, T0));
  reads[0].resolve('old');
  await first;
  assert.equal(await get(MINUTE), 'old');
  reads[1].reject(new Error('KV GET failed'));
  await ctx.settle();
  assert.equal(await get(MINUTE + 1_000), 'old');
  assert.equal(reads.length, 2, 'not again at once');
  assert.equal(await get(MINUTE + 10_000), 'old');
  assert.equal(reads.length, 3);
  assert.equal(await get(MINUTE + 20_000), 'old', 'the third never answered: a fourth is sent');
  assert.equal(reads.length, 4);
  reads[3].resolve('new');
  await new Promise((r) => setTimeout(r));
  reads[2].resolve('late');
  await new Promise((r) => setTimeout(r));
  assert.equal(await get(MINUTE + 21_000), 'new', 'an older read that ends late replaces nothing');
});

test('a value cleared while it is read again is not put back', async () => {
  const { reads, read } = slowRead();
  const memo = kvMemo(MINUTE, read, 10 * MINUTE);
  const env = { KV: {} };
  const ctx = makeCtx();
  const first = duringRequest(ctx, () => memo.get(env, T0));
  reads[0].resolve('old');
  await first;
  await duringRequest(ctx, () => soon(memo.get(env, T0 + MINUTE)));
  memo.clear(env);
  reads[1].resolve('read before the clear');
  await ctx.settle();
  assert.equal(await duringRequest(ctx, () => soon(memo.get(env, T0 + MINUTE))), 'waits');
  reads[2].resolve('');
});
