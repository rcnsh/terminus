import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize } from '../src/feeds/fms.ts';
import { stubShuttle } from '../scripts/dev/stub-arrivals.mjs';

test('the same simulated buses keep their boarding instant across minute rounding boundaries', () => {
  const boards = (t) => normalize({ shuttles: [stubShuttle('R2', 1, t)] }).map((a) => Math.round(t / 1000) + a.etaS);
  const first = boards(29_300);
  assert.equal(first.length, 2);
  assert.equal(first[1] - first[0], 720);
  assert.deepEqual(boards(31_800), first);
  assert.deepEqual(boards(61_120), first);
  assert.equal(boards(first[0] * 1000 + 1_000)[0], first[1]);
});
