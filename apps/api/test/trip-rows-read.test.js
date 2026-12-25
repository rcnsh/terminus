import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW } from './_stubs.mjs';
import { LATER, PROFILE, TRIP, tripWorld } from './_tripworld.mjs';
import { endOfDayMs, loadDay, saveSignals, sgtDate, updateTrip } from '../src/answer/trip.ts';

const NEXT = '/api/me/next';
const on = (over = {}) => tripWorld({ ...over, extra: { TRIP_ROWS: 'on', ...over.extra } });
const rowOf = (env, id = 'u') => env.DB._db.prepare('SELECT date, rev, day FROM trip_days WHERE user_id = ?').get(id);
const tick = () => new Promise((r) => setImmediate(r));

const quiet = (t) => {
  const error = console.error;
  console.error = () => {};
  t.after(() => (console.error = error));
};

const failing = (env, sql) => {
  const prepare = env.DB.prepare;
  let broken = true;
  env.DB.prepare = (text) => {
    if (broken && sql.test(text)) throw new Error('D1 down');
    return prepare(text);
  };
  return () => (broken = false);
};
const OBJECT_WRITE = /INSERT INTO trip_days[\s\S]*WHERE excluded\.date > /;
const ANY_WRITE = /INSERT INTO trip_days/;

const TAPS = [
  ['/api/me/signal', { kind: 'skipped' }],
  ['/api/me/signal', { kind: 'left' }],
  ['/api/me/signal', { kind: 'boarded' }],
  ['/api/me/signal', { kind: 'missed' }],
  ['/api/me/signal', { kind: 'arrived' }],
  ['/api/me/signal', { kind: 'away' }],
  ['/api/me/step', { trip: TRIP, to: null }],
];

for (const [path, body] of TAPS) {
  test(`${path} ${body.kind ?? ''}: the moment it is answered, another device's card comes from the row and equals the object's`, async () => {
    const { env, call, start, phone, mac } = await on();
    await call('GET', NEXT, phone);
    const tap = await start('POST', path, phone, body);
    assert.equal(tap.res.status, 200);
    const seen = JSON.parse(rowOf(env).day);
    const stored = env.TRIPS.instances.get('u').storage._map.get('day');
    assert.deepEqual([seen.trips, seen.steps], [stored.trips, stored.steps]);
    await tap.settle();
    await env.TRIPS.settle();
    const fromRow = await start('GET', NEXT, mac);
    assert.equal(fromRow.waited, 0);
    env.TRIP_ROWS = 'off';
    const fromObject = await start('GET', NEXT, mac);
    assert.equal(fromObject.waited, 1);
    assert.deepEqual(fromRow.json, fromObject.json);
    await Promise.all([fromRow, fromObject].map((r) => r.settle()));
  });
}

test('undoing "Not going" is on every device at once too', async () => {
  const { call, start, phone, mac } = await on();
  await start('POST', '/api/me/signal', phone, { kind: 'skipped', trip: TRIP });
  assert.equal((await start('GET', NEXT, mac)).json.card.actions[0].trip, LATER);
  await start('POST', '/api/me/signal', mac, { kind: 'reset', trip: TRIP });
  assert.equal((await call('GET', NEXT, phone)).json.card.actions[0].trip, TRIP);
});

test('a tap is answered, and other devices told, only once its row is written, however slow the write', async () => {
  const { env, start, phone } = await on();
  const prepare = env.DB.prepare;
  let written = false;
  env.DB.prepare = (sql) => {
    const statement = prepare(sql);
    if (!OBJECT_WRITE.test(sql)) return statement;
    return {
      bind: (...args) => ({
        run: async () => {
          await new Promise((r) => setTimeout(r, 60));
          const out = await statement.bind(...args).run();
          written ||= args[2].includes('skipped');
          return out;
        },
      }),
    };
  };
  const told = [];
  env.DB.prepare = ((slow) => (sql) => {
    if (/push_token/.test(sql)) told.push(written);
    return slow(sql);
  })(env.DB.prepare);
  const tap = await start('POST', '/api/me/signal', phone, { kind: 'skipped', trip: TRIP });
  assert.equal(tap.res.status, 200);
  assert.equal(written, true);
  assert.ok(told.every(Boolean));
  await tap.settle();
});

test('two devices tapping at once: the next card has both', async () => {
  const { env, start, phone, mac } = await on();
  const taps = await Promise.all([
    start('POST', '/api/me/signal', phone, { kind: 'skipped', trip: TRIP }),
    start('POST', '/api/me/signal', mac, { kind: 'skipped', trip: LATER }),
  ]);
  assert.deepEqual(
    taps.map((r) => r.res.status),
    [200, 200],
  );
  const day = JSON.parse(rowOf(env).day);
  assert.deepEqual([day.trips[TRIP].kind, day.trips[LATER].kind], ['skipped', 'skipped']);
});

test('a tap whose row the object cannot write still stands: the next card asks the object', async (t) => {
  quiet(t);
  const { env, start, phone, mac } = await on();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await (await start('GET', NEXT, phone)).settle();
  const heal = failing(env, OBJECT_WRITE);
  assert.equal((await start('POST', '/api/me/signal', phone, { kind: 'skipped', trip: TRIP })).res.status, 200);
  const next = await start('GET', NEXT, mac);
  assert.equal(next.waited, 1);
  assert.equal(next.json.card.actions[0].trip, LATER);
  heal();
  t.mock.timers.tick(1_000);
  await tick();
  const healed = await start('GET', NEXT, mac);
  assert.equal(healed.waited, 0);
  assert.equal(healed.json.card.actions[0].trip, LATER);
});

test('a row write given up on that lands late does not undo the mark that sends cards to the object', async (t) => {
  quiet(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { env, start, phone, mac } = await on();
  await (await start('GET', NEXT, phone)).settle();
  await tick();
  const late = [];
  const prepare = env.DB.prepare;
  let broken = true;
  env.DB.prepare = (sql) => {
    const statement = prepare(sql);
    if (!broken || !OBJECT_WRITE.test(sql)) return statement;
    return {
      bind: (...args) => ({
        run: async () => {
          late.push(() => statement.bind(...args).run());
          throw new Error('trip row timed out');
        },
      }),
    };
  };
  const tap = (kind) => start('POST', '/api/me/signal', phone, { kind, trip: TRIP });
  assert.equal((await tap('skipped')).res.status, 200);
  const older = late.splice(0);
  assert.equal((await tap('reset')).res.status, 200);
  for (const land of older) await land();
  const next = await start('GET', NEXT, mac);
  assert.equal(next.waited, 1, 'the row is still not to be trusted');
  assert.equal(next.json.card.actions[0].trip, TRIP);
  broken = false;
  t.mock.timers.tick(1_000);
  await tick();
  const healed = await start('GET', NEXT, mac);
  assert.equal(healed.waited, 0, "the object's own try replaces the mark");
  assert.equal(healed.json.card.actions[0].trip, TRIP);
});

test('a tap that cannot be made readable at all fails, as when the object does, and trying again works', async (t) => {
  quiet(t);
  const { env, start, phone, mac } = await on();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await (await start('GET', NEXT, phone)).settle();
  const heal = failing(env, ANY_WRITE);
  assert.equal((await start('POST', '/api/me/signal', phone, { kind: 'skipped', trip: TRIP })).res.status, 500);
  heal();
  assert.equal((await start('POST', '/api/me/signal', phone, { kind: 'skipped', trip: TRIP })).res.status, 200);
  assert.equal((await start('GET', NEXT, mac)).json.card.actions[0].trip, LATER);
});

for (const [lost, heard] of [
  ['its answer', true],
  ['the question', false],
]) {
  test(`a tap whose row is written but ${lost} is lost: the next card has the object send it again, and the one after reads it`, async (t) => {
    quiet(t);
    const { env, call, clock, phone, mac } = await on();
    await call('GET', NEXT, phone);
    const { get } = env.TRIPS;
    let losing = true;
    env.TRIPS.get = (id) => ({
      fetch: async (url, init) => {
        const asksRow = losing && url.endsWith('/rowed');
        if (asksRow && !heard) throw new Error('trip object timed out');
        const res = await get(id).fetch(url, init);
        if (losing && url.endsWith('/update')) clock(FROZEN_NOW + 2_000);
        if (asksRow) throw new Error('trip object timed out');
        return res;
      },
    });
    assert.equal((await call('POST', '/api/me/signal', phone, { kind: 'skipped', trip: TRIP })).res.status, 200);
    losing = false;
    assert.deepEqual({ ...rowOf(env) }, { date: sgtDate(FROZEN_NOW), rev: FROZEN_NOW + 2_000, day: 'null' });
    clock(FROZEN_NOW + 5_000);
    const next = await call('GET', NEXT, mac);
    assert.equal(next.waited, 1);
    assert.equal(next.json.card.actions[0].trip, LATER);
    assert.equal(JSON.parse(rowOf(env).day).trips[TRIP].kind, 'skipped');
    const healed = await call('GET', NEXT, mac);
    assert.equal(healed.waited, 0, 'the row is read again');
    assert.equal(healed.json.card.actions[0].trip, LATER);
  });
}

test('a tap whose row the object cannot write, with its answer lost too: once D1 is back one card has it sent again', async (t) => {
  quiet(t);
  const { env, start, clock, phone, mac } = await on();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await (await start('GET', NEXT, phone)).settle();
  const heal = failing(env, OBJECT_WRITE);
  const { get } = env.TRIPS;
  env.TRIPS.get = (id) => ({
    fetch: async (url, init) => {
      const res = await get(id).fetch(url, init);
      if (url.endsWith('/update')) clock(FROZEN_NOW + 2_000);
      if (url.endsWith('/rowed')) throw new Error('trip object timed out');
      return res;
    },
  });
  assert.equal((await start('POST', '/api/me/signal', phone, { kind: 'skipped', trip: TRIP })).res.status, 200);
  env.TRIPS.get = get;
  heal();
  assert.deepEqual({ ...rowOf(env) }, { date: sgtDate(FROZEN_NOW), rev: FROZEN_NOW + 2_000, day: 'null' });
  clock(FROZEN_NOW + 5_000);
  const next = await start('GET', NEXT, mac);
  await next.settle();
  assert.equal(next.waited, 1);
  assert.equal(JSON.parse(rowOf(env).day).trips[TRIP].kind, 'skipped');
  const healed = await start('GET', NEXT, mac);
  assert.equal(healed.waited, 0, 'the row is read again');
  assert.equal(healed.json.card.actions[0].trip, LATER);
});

test('an object still on code without rows: its tap is kept and later cards ask it', async (t) => {
  quiet(t);
  const { env, start, call, phone, mac } = await on();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await call('GET', NEXT, phone);
  const { get } = env.TRIPS;
  env.TRIPS.get = (id) => ({
    fetch: async (url, init) => {
      if (url.endsWith('/rowed')) return new Response('not found', { status: 404 });
      return get(id).fetch(url, init);
    },
  });
  failing(env, OBJECT_WRITE);
  assert.equal((await start('POST', '/api/me/signal', phone, { kind: 'skipped', trip: TRIP })).res.status, 200);
  const next = await start('GET', NEXT, mac);
  assert.equal(next.waited, 1);
  assert.equal(next.json.card.actions[0].trip, LATER);
});

test('a card that read the object before a tap cannot put the older day back in the row', async () => {
  const { env, start, phone, mac } = await on();
  const waiting = [];
  const prepare = env.DB.prepare;
  const held = (statement) => ({
    ...statement,
    bind: (...args) => {
      const bound = statement.bind(...args);
      return args[1] === 0 ? { ...bound, run: () => new Promise((r) => waiting.push(() => r(bound.run()))) } : bound;
    },
  });
  env.DB.prepare = (sql) => (ANY_WRITE.test(sql) ? held(prepare(sql)) : prepare(sql));
  await start('GET', '/api/me/day', phone);
  assert.equal(waiting.length, 1);
  await start('POST', '/api/me/signal', phone, { kind: 'skipped', trip: TRIP });
  for (const land of waiting) land();
  await tick();
  assert.equal(JSON.parse(rowOf(env).day).trips[TRIP].kind, 'skipped');
  assert.equal((await start('GET', NEXT, mac)).json.card.actions[0].trip, LATER);
});

test('an object that does not answer leaves no row, so the next card asks again', async (t) => {
  quiet(t);
  const { env, call, phone } = await on();
  await saveSignals(env, 'u', [{ key: TRIP, rec: { kind: 'skipped', at: FROZEN_NOW } }], FROZEN_NOW);
  await env.TRIPS.settle();
  env.DB._db.exec('DELETE FROM trip_days');
  const { get } = env.TRIPS;
  env.TRIPS.get = () => ({ fetch: async () => new Response('no', { status: 500 }) });
  assert.equal((await call('GET', '/api/me/day', phone)).res.status, 200);
  assert.equal(rowOf(env), undefined);
  env.TRIPS.get = get;
  assert.equal((await call('GET', NEXT, phone)).json.card.actions[0].trip, LATER);
});

test("yesterday's row counts for nothing after midnight in Singapore", async () => {
  const daily = { home: PROFILE.home, manual: [4, 5].map((day) => ({ ...PROFILE.manual[0], day })) };
  const { env, call, clock, phone } = await on({ profile: daily });
  await call('POST', '/api/me/signal', phone, { kind: 'skipped', trip: TRIP });
  const midnight = endOfDayMs(FROZEN_NOW);
  clock(midnight - 1_000);
  assert.equal((await call('GET', '/api/me/day', phone)).waited, 0);
  const nine = midnight + 9 * 3_600_000;
  clock(nine);
  const { waited, json } = await call('GET', NEXT, phone);
  assert.equal(waited, 1);
  assert.equal(json.card.actions[0].trip, '5:600:UTOWN');
  assert.equal(rowOf(env).date, sgtDate(nine));
});

test('a change from before midnight that lands after it leaves the new day readable', async () => {
  const { env, clock } = await on();
  const midnight = endOfDayMs(FROZEN_NOW);
  clock(midnight + 1_000);
  await saveSignals(env, 'u', [{ key: 'new', rec: { kind: 'skipped', at: midnight } }], midnight + 1_000);
  await saveSignals(env, 'u', [{ key: 'old', rec: { kind: 'skipped', at: midnight } }], midnight - 1_000);
  await env.TRIPS.settle();
  assert.deepEqual(Object.keys(JSON.parse(rowOf(env).day).trips), ['new']);
});

test("one account's row never reaches another", async () => {
  const { env, account, call, phone } = await on();
  const other = await account('other');
  await call('POST', '/api/me/signal', phone, { kind: 'away' });
  await call('GET', NEXT, other.phone);
  const { json, waited } = await call('GET', NEXT, other.phone);
  assert.equal(waited, 0);
  assert.equal(json.card.actions[0].trip, TRIP);
  assert.deepEqual(JSON.parse(rowOf(env, 'other').day).trips, {});
  assert.equal(Object.keys(JSON.parse(rowOf(env).day).trips).length, 2);
});

test('an update from a request that read an old row is refused by the object, which sends the row again', async () => {
  const { env } = await on();
  await updateTrip(env, 'u', { steps: { [TRIP]: null } }, FROZEN_NOW);
  await env.TRIPS.settle();
  const plan = { svc: 'D2', stop: 'PGP', board: null, arrive: null };
  await updateTrip(env, 'u', { plans: { [TRIP]: plan }, basis: { [TRIP]: 0 } }, FROZEN_NOW);
  await env.TRIPS.settle();
  assert.equal((await loadDay(env, 'u', FROZEN_NOW)).plans, undefined);
  assert.equal(JSON.parse(rowOf(env).day).plans, undefined);
});

test('a row the object could not write books a wake five minutes on, again until it is written, and calls no feed', async (t) => {
  quiet(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { env, clock, feed } = await on();
  const retries = async () => {
    for (const ms of [1_000, 4_000, 15_000]) {
      t.mock.timers.tick(ms);
      await tick();
    }
  };
  const fire = async (ms) => {
    clock(ms);
    env.TRIPS.alarms.delete('u');
    await env.TRIPS.instances.get('u').alarm();
    await tick();
  };
  const heal = failing(env, OBJECT_WRITE);
  await updateTrip(env, 'u', { items: [{ key: TRIP, rec: { kind: 'arrived', at: FROZEN_NOW } }] }, FROZEN_NOW);
  await tick();
  assert.equal(rowOf(env), undefined);
  assert.equal(env.TRIPS.alarms.get('u'), FROZEN_NOW + 5 * 60_000);
  await retries();
  const before = { ...feed.counts };
  await fire(FROZEN_NOW + 5 * 60_000);
  assert.equal(rowOf(env), undefined);
  assert.equal(env.TRIPS.alarms.get('u'), FROZEN_NOW + 10 * 60_000);
  await retries();
  heal();
  await fire(FROZEN_NOW + 10 * 60_000);
  assert.equal(JSON.parse(rowOf(env).day).trips[TRIP].kind, 'arrived');
  assert.equal(env.TRIPS.alarms.get('u'), endOfDayMs(FROZEN_NOW), 'only midnight is left');
  assert.deepEqual(feed.counts, before);
});
