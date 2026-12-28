import test from 'node:test';
import assert from 'node:assert/strict';

import { GRAPH, mergeOpposites } from '../src/answer/graph.ts';
import { candidateStops, legRideS } from '../src/answer/resolve.ts';
import { RIDE } from '../src/config.ts';
import oppositesJson from '../data/opposites.json' with { type: 'json' };

const stop = (code, name, lat, lon, opposite = null) => ({ code, name, longName: name, lat, lon, opposite });

test('hand-listed pairs join the scraped ones and stay mutual', () => {
  const stops = [stop('A', 'A', 1, 1, 'A-OPP'), stop('A-OPP', 'Opp A', 1, 1, 'A'), stop('B', 'B', 1, 1), stop('C', 'C', 1, 1)];
  const merged = mergeOpposites(stops, [
    ['A', 'B'],
    ['C', 'NOPE'],
  ]);
  const by = Object.fromEntries(merged.map((s) => [s.code, s.opposite]));
  assert.deepEqual(by, { A: 'B', B: 'A', 'A-OPP': null, C: null }, "A's old opposite is let go; an unknown code is ignored");
  assert.equal(stops[0].opposite, 'A-OPP', 'the input is not mutated');
});

test('the hand-listed pairs: BIZ 2 and Opp HSSML, AS 5 and Opp NUSS', () => {
  const by = new Map(GRAPH.stops.map((s) => [s.code, s]));
  for (const [a, b] of oppositesJson.pairs) {
    assert.ok(by.has(a) && by.has(b), `${a} and ${b} are real stops`);
    assert.equal(by.get(a).opposite, b);
    assert.equal(by.get(b).opposite, a);
  }
  for (const s of GRAPH.stops) if (s.opposite) assert.equal(by.get(s.opposite)?.opposite, s.code, `${s.code} pairs both ways`);
  assert.equal(by.get('SDE3-OPP').opposite ?? null, null, 'SDE3-OPP has no opposite stop');
  assert.equal(by.get('AS5').opposite, 'NUSS-OPP');
  assert.equal(by.get('BIZ2').opposite, 'HSSML-OPP');
});

test('a bus that stops on the far side counts, with the walk back across in its ride time', () => {
  const [c] = candidateStops(GRAPH, { to: 'AS5', originCode: 'PGP', lat: null, lon: null });
  const r2 = c.legs.find((l) => l.svc === 'R2');
  const a1 = c.legs.find((l) => l.svc === 'A1');
  assert.ok(r2 && r2.crossS > 60 && r2.crossS < 240, `R2 crosses in ${r2?.crossS}s`);
  assert.equal(legRideS(r2), r2.hops * RIDE.secondsPerHop + r2.crossS);
  assert.ok(a1 && !a1.crossS, 'the bus to the stop itself has no crossing');
  const [it] = candidateStops(GRAPH, { to: 'AS5', originCode: 'IT', lat: null, lon: null });
  for (const l of it.legs) assert.ok(legRideS(l) > 0);
});

test('the class card names the stop to get off at, only when there is one', async () => {
  const { cardFor } = await import('../src/answer/card.ts');
  const { default: fixture } = await import('../../../fixtures/answers/class-from-dorm.json', { with: { type: 'json' } });
  const { card: _card, refreshAt: _r, ...answer } = fixture;
  const plain = cardFor(answer);
  assert.equal(plain.catch, 'Catch the ~09:42 R2 at PGP');
  const off = cardFor({ ...answer, leave: { ...answer.leave, off: 'Opp NUSS' } });
  assert.equal(off.catch, 'Catch the ~09:42 R2 at PGP, off at Opp NUSS');
  assert.match(off.catchLine, /^Catch the ~09:42 R2 at PGP, off at Opp NUSS · arrive /);
  assert.match(off.leaveVia, /R2 at PGP, off at Opp NUSS$/);
});
