import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeAnalytics, makeCtx, makeEnv, makeFetch, makeKV } from './_stubs.mjs';
import worker from '../src/index.ts';

test('the first request an isolate serves is cold, and no other, even beside it', async () => {
  installGlobals(makeFetch());
  const env = makeEnv(makeKV(), makeAnalytics());
  const ask = () => worker.fetch(new Request('https://bus.example.test/api/status.json'), env, makeCtx());
  const together = await Promise.all([ask(), ask(), ask()]);
  for (let i = 0; i < 9; i++) together.push(await ask());
  const said = together.map((r) => r.headers.get('server-timing').endsWith(', cold'));
  assert.deepEqual(said, [true, ...Array(11).fill(false)]);
  const rows = env.AE.named('request');
  assert.equal(rows.filter((r) => r.cold === 1).length, 1);
  assert.equal(rows.find((r) => r.cold === 1).isolateNth, '1');
  assert.deepEqual([rows.filter((r) => r.isolateNth === '2-10').length, rows.filter((r) => r.isolateNth === '11-100').length], [9, 2]);
  assert.ok(rows.every((r) => Number.isInteger(r.isolateS) && r.isolateS >= 0));
});
