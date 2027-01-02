import test from 'node:test';
import assert from 'node:assert/strict';
import { salvageProfile } from '../src/accounts/profiles.ts';

const known = new Set(['PGP', 'COM3', 'UTOWN']);
const ok = (c) => known.has(c);

test('a vanished stop drops only what used it, not the hours or usual times', () => {
  const p = salvageProfile(
    {
      home: { stops: ['GONE-STOP', 'PGP'] },
      dayStartMin: 420,
      dayEndMin: 1200,
      places: [
        { key: 'gym', label: 'Gym', to: 'UTOWN' },
        { key: 'old', label: 'Old', to: 'GONE-STOP' },
      ],
      usual: [
        { place: 'gym', day: 2, atMin: 1080 },
        { place: 'old', day: 3, atMin: 600 },
      ],
      once: [
        { date: '2026-10-05', arriveByMin: 600, to: 'COM3', label: 'Talk' },
        { date: '2026-10-05', arriveByMin: 700, to: 'GONE-STOP', label: 'X' },
      ],
      trips: [],
      manual: [],
      lang: 'zh',
    },
    ok,
  );
  assert.equal(p.dayStartMin, 420);
  assert.equal(p.dayEndMin, 1200);
  assert.deepEqual(p.home, { stops: ['PGP'], residence: 'KEVII' });
  assert.deepEqual(
    p.places.map((x) => x.key),
    ['gym'],
  );
  assert.deepEqual(p.usual, [{ place: 'gym', day: 2, atMin: 1080 }], 'the usual time of a dropped place goes with it');
  assert.deepEqual(
    p.once.map((o) => o.label),
    ['Talk'],
  );
  assert.equal(p.lang, 'zh');
});

test('a pinned stop gone from the stops is dropped; the other pins stay, in order', () => {
  const p = salvageProfile(
    { pinnedStops: ['UTOWN', 'GONE-STOP', '16009', 'PGP'], dayStartMin: 1300, dayEndMin: 400 },
    ok,
    (c) => ok(c) || c === '16009',
  );
  assert.deepEqual(p.pinnedStops, ['UTOWN', '16009', 'PGP']);
  assert.deepEqual(salvageProfile({}, ok).pinnedStops, []);
});

test('hours that make no sense fall back to the defaults', () => {
  const p = salvageProfile({ dayStartMin: 1300, dayEndMin: 400 }, ok);
  assert.equal(p.dayStartMin, 360);
  assert.equal(p.dayEndMin, 1080);
});

test('a request body past the limit is refused while it is read', async () => {
  const { readCapped } = await import('../src/accounts/me.ts');
  const big = new ReadableStream({
    start(c) {
      for (let i = 0; i < 10; i++) c.enqueue(new TextEncoder().encode('x'.repeat(1000)));
      c.close();
    },
  });
  const req = new Request('https://x/', { method: 'POST', body: big, duplex: 'half' });
  assert.equal(await readCapped(req, 4000), null);
  const small = new Request('https://x/', { method: 'POST', body: '{"a":1}' });
  assert.equal(await readCapped(small, 4000), '{"a":1}');
});

test('online classes survive a repair of the rest of the profile, and damaged ones are left out', () => {
  const listOnly = [{ kind: 'online', module: 'CS1010S', day: 2, arriveByMin: 840, endMin: 960, weeks: [1, 3] }];
  const trips = [{ day: 1, arriveByMin: 600, to: 'GONE', label: 'CS1010S @ GONE', venue: '' }];
  const repaired = salvageProfile({ trips, listOnly }, ok);
  assert.deepEqual([repaired.trips, repaired.listOnly], [[], listOnly]);
  const damaged = [null, { ...listOnly[0], day: 9 }, { ...listOnly[0], kind: 'hologram' }];
  assert.deepEqual(salvageProfile({ trips, listOnly: [...damaged, ...listOnly] }, ok).listOnly, listOnly);
  assert.deepEqual(salvageProfile({ trips, listOnly: damaged }, ok).listOnly, []);
  assert.deepEqual(salvageProfile({ trips, listOnly: 'x' }, ok).listOnly, []);
  assert.deepEqual(salvageProfile({ trips }, ok).listOnly, []);
});

test('a repair keeps the first 100 good classes of a list that is too long', () => {
  const slot = (arriveByMin) => ({ module: 'CS1010S', day: 2, arriveByMin, endMin: arriveByMin + 60 });
  const long = (more) => [{ day: 9 }, ...Array.from({ length: 101 }, (_, i) => ({ ...slot(i), ...more }))];
  const [online, seminars] = [long({ kind: 'online' }), long({ venue: 'E-Hybrid_B' })];
  const repaired = salvageProfile({ trips: [], listOnly: online, unresolved: seminars }, ok);
  const starts = Array.from({ length: 100 }, (_, i) => i);
  assert.deepEqual(
    repaired.listOnly.map((u) => u.arriveByMin),
    starts,
  );
  assert.deepEqual(
    repaired.unresolved.map((u) => u.arriveByMin),
    starts,
  );
});

test('one damaged class that needs a stop does not take the others with it in a repair', () => {
  const seminar = { module: 'CS1010S', venue: 'E-Hybrid_B', day: 2, arriveByMin: 840, endMin: 960, weeks: [1, 3], skipped: true };
  const repaired = salvageProfile({ trips: [], unresolved: [{ ...seminar, day: 9 }, seminar] }, ok);
  assert.deepEqual(repaired.unresolved, [seminar]);
});
