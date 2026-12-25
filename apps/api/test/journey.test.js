import test from 'node:test';
import assert from 'node:assert/strict';
import { cardFor } from '../src/answer/card.ts';

const load = async (name) => {
  const { default: fixture } = await import(`../../../fixtures/answers/${name}.json`, { with: { type: 'json' } });
  const { card: _card, refreshAt: _r, ...answer } = fixture;
  return answer;
};

test('the journey leaves now once the leave-by has passed, and drops the walk at the stop', async () => {
  const answer = await load('place');
  const late = cardFor({ ...answer, leave: { ...answer.leave, at: answer.asOf } }).journey;
  assert.equal(late.leave, null);
  const waiting = cardFor(answer, false, { key: 'mrt', phase: 'waiting' }).journey;
  assert.equal(waiting.walk, null);
});

test('on foot with no class, the journey leaves now and arrives after the whole walk', async () => {
  const answer = await load('heat-walk');
  const j = cardFor(answer).journey;
  assert.equal(j.bus, null);
  assert.equal(j.leave, null);
  assert.equal(j.walk, '13 min');
  assert.equal(j.arrive, '09:12');
  assert.equal(j.slack, null);
  assert.equal(j.why, 'D2 would be 16 min');
  assert.match(cardFor(answer, true).journey.arrive, /^9:12\sAM$/);
});

test('a kept plan with a bus to catch keeps its bus, though walking now looks faster', async () => {
  const bus = await load('class-bus');
  const walk = await load('class-walk');
  const j = cardFor({ ...bus, foot: walk.foot }).journey;
  assert.equal(j.bus.svc, 'R2');
  assert.equal(j.why, null);
});

test('no journey on the bus, once there, or for what is nearby', async () => {
  assert.equal(cardFor(await load('arrived')).journey, null);
  assert.equal(cardFor(await load('class-walk'), false, { key: 'k', phase: 'arrived' }).journey, null);
  assert.equal(cardFor({ ...(await load('place')), mode: 'nearby' }).journey, null);
  assert.equal(cardFor(await load('place'), false, { key: 'mrt', phase: 'riding' }).journey, null);
});

test('the journey gets off where the bus stops across the road', async () => {
  const answer = await load('class-from-dorm');
  const j = cardFor({ ...answer, leave: { ...answer.leave, off: 'Opp NUSS' } }).journey;
  assert.equal(j.off, 'Opp NUSS');
  assert.equal(j.toStop, 'Opp NUSS');
});

test("the journey ends at the stop the bus calls at, not the place's first stop", async () => {
  const j = cardFor(await load('landmark')).journey;
  assert.equal(j.off, null);
  assert.equal(j.toStop, 'Opp NUSS');
});

test('a trip kept as a plan keeps its journey on every device', async () => {
  const { planOfLeave } = await import('../src/answer/plan.ts');
  const { leaveOf } = await import('../src/answer/trip.ts');
  const answer = await load('class-bus');
  const fresh = cardFor(answer).journey;
  const kept = cardFor({ ...answer, leave: leaveOf(planOfLeave(answer.leave, false, 'UTOWN')) }).journey;
  assert.deepEqual(kept, fresh, 'another device reads the plan the first one kept, not its own leave-by');
  const place = await load('place');
  assert.equal(cardFor(place).journey.live, true);
  assert.equal(
    cardFor({ ...place, leave: { ...leaveOf(planOfLeave(place.leave, false, 'KR-MRT')), stale: true } }).journey.live,
    false,
    'a kept plan shows an earlier reading: not live',
  );
});

test('a plan kept before it carried walk and ride times still has a journey', async () => {
  const { planOfLeave } = await import('../src/answer/plan.ts');
  const { leaveOf } = await import('../src/answer/trip.ts');
  const answer = await load('class-bus');
  const { walkS: _w, rideS: _r, ...old } = planOfLeave(answer.leave, false, 'UTOWN');
  const j = cardFor({ ...answer, leave: leaveOf(old) }).journey;
  assert.ok(j);
  assert.equal(j.bus.svc, 'R2');
  assert.equal(j.walk, '5 min');
  assert.equal(j.toStop, 'UTown');
});

test('a planned trip home shows the planned bus, with the headline bus as its backup', async () => {
  const answer = await load('place');
  const planned = { ...answer.leave, svc: 'D2', board: '2026-08-27T01:14:00Z', at: '2026-08-27T01:08:00Z', walkS: 300, rideS: 120 };
  const j = cardFor({ ...answer, leave: planned }).journey;
  assert.equal(j.bus.svc, 'D2');
  assert.equal(j.backup.svc, 'A1');
});

test('a kept plan that changes buses never gives the change stop as where you get off', async () => {
  const { leaveOf } = await import('../src/answer/trip.ts');
  const first = {
    svc: 'A1',
    stop: 'PGP',
    board: '2026-10-07T01:00:00Z',
    arrive: '2026-10-07T01:06:00Z',
    stopCode: 'PGP',
    alightCode: 'KR-MRT',
  };
  const l = leaveOf({
    ...first,
    change: { svc: 'D2', stop: 'Opp KR MRT', board: '2026-10-07T01:10:00Z', arrive: '2026-10-07T01:20:00Z', stopCode: 'KR-MRT-OPP' },
  });
  assert.equal(l.arrive, '2026-10-07T01:20:00Z');
  assert.equal(l.toStop, undefined);
  assert.equal(l.offCode, undefined);
  assert.equal(l.change.fromCode, 'KR-MRT');
  const k = leaveOf({
    ...first,
    change: {
      svc: 'D2',
      stop: 'Opp KR MRT',
      board: '2026-10-07T01:10:00Z',
      arrive: '2026-10-07T01:20:00Z',
      stopCode: 'KR-MRT-OPP',
      alightCode: 'UTOWN',
    },
  });
  assert.equal(k.offCode, 'UTOWN');
  assert.equal(k.toStop, 'UTown');
});
