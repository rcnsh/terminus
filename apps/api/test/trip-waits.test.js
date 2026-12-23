import test from 'node:test';
import assert from 'node:assert/strict';

import { TRIP, tripWorld } from './_tripworld.mjs';

const HOME_ONLY = { home: { stops: ['PGP'] } };
const HERE = { lat: 1.2915, lon: 103.7805 };

const ROUTES = [
  { method: 'GET', path: '/api/me/next', waited: 1, withRows: 0 },
  { method: 'GET', path: '/api/me/next?to=PGP', waited: 1, withRows: 0 },
  { method: 'GET', path: '/api/me/next', profile: HOME_ONLY, as: 'a day without classes', waited: 0, withRows: 0 },
  { method: 'GET', path: '/api/me/next?to=PGP', profile: HOME_ONLY, as: 'a day without classes', waited: 1, withRows: 0 },
  { method: 'GET', path: '/api/me/day', waited: 1, withRows: 0 },
  { method: 'GET', path: '/api/me', waited: 0, withRows: 0 },
  { method: 'GET', path: '/api/me/nearby', waited: 0, withRows: 0 },
  { method: 'GET', path: '/api/me/stops?codes=PGP', waited: 0, withRows: 0 },
  { method: 'GET', path: '/api/me/choices', waited: 0, withRows: 0 },
  { method: 'POST', path: '/api/me/signal', body: { kind: 'location', ...HERE }, waited: 1, withRows: 0 },
  { method: 'POST', path: '/api/me/signal', body: { kind: 'left' }, waited: 2, withRows: 3 },
  { method: 'POST', path: '/api/me/signal', body: { kind: 'skipped' }, waited: 2, withRows: 3 },
  { method: 'POST', path: '/api/me/signal', body: { kind: 'away' }, waited: 2, withRows: 3 },
  { method: 'POST', path: '/api/me/signal', body: { kind: 'back' }, waited: 1, withRows: 1 },
  { method: 'POST', path: '/api/me/step', body: { trip: TRIP, to: null }, waited: 1, withRows: 2 },
  { method: 'GET', path: '/api/me/export', waited: 1, withRows: 1 },
];

for (const { method, path, body, profile, as, waited, withRows } of ROUTES) {
  const name = `${method} ${path}${body?.kind ? ` ${body.kind}` : ''}${as ? ` on ${as}` : ''}`;
  test(`${name}: calls to the Trip object the reply waits for`, async () => {
    const { call, phone } = await tripWorld({ profile, extra: { TRIP_ROWS: 'off' } });
    const { res, json, waited: took } = await call(method, path, phone, body);
    assert.ok(res.ok, `${res.status} ${JSON.stringify(json).slice(0, 200)}`);
    assert.equal(took, waited);
  });

  test(`${name}: the same with TRIP_ROWS on, after a first card`, async () => {
    const { call, phone, mac } = await tripWorld({ profile, extra: { TRIP_ROWS: 'on' } });
    await call('GET', '/api/me/next?to=PGP', mac);
    const { res, json, waited: took } = await call(method, path, phone, body);
    assert.ok(res.ok, `${res.status} ${JSON.stringify(json).slice(0, 200)}`);
    assert.equal(took, withRows);
  });
}

test('the first card of a day asks the Trip object once, and leaves a row even when it had nothing', async () => {
  const { env, call, phone, mac } = await tripWorld({ profile: HOME_ONLY, extra: { TRIP_ROWS: 'on' } });
  assert.equal((await call('GET', '/api/me/next?to=PGP', phone)).waited, 1);
  assert.equal(env.DB._db.prepare('SELECT COUNT(*) AS n FROM trip_days').get().n, 1);
  assert.equal((await call('GET', '/api/me/next?to=PGP', mac)).waited, 0);
});

test('a signal asks the Trip object before anything else it waits for, so its wake overlaps the rest', async () => {
  const { env, start, phone } = await tripWorld({ extra: { TRIP_ROWS: 'on' } });
  await (await start('GET', '/api/me/next', phone)).settle();
  const asked = [];
  const { get } = env.TRIPS;
  env.TRIPS.get = (id) => ({ fetch: (url, init) => (asked.push(new URL(url).pathname), get(id).fetch(url, init)) });
  await start('POST', '/api/me/signal', phone, { kind: 'left' });
  assert.deepEqual(asked.slice(0, 3), ['/day', '/update', '/rowed']);
});
