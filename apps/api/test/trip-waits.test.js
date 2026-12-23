import test from 'node:test';
import assert from 'node:assert/strict';

import { TRIP, tripWorld } from './_tripworld.mjs';

const HOME_ONLY = { home: { stops: ['PGP'] } };
const HERE = { lat: 1.2915, lon: 103.7805 };

const ROUTES = [
  { method: 'GET', path: '/api/me/next', waited: 1 },
  { method: 'GET', path: '/api/me/next?to=PGP', waited: 1 },
  { method: 'GET', path: '/api/me/next', profile: HOME_ONLY, as: 'a day without classes', waited: 0 },
  { method: 'GET', path: '/api/me/next?to=PGP', profile: HOME_ONLY, as: 'a day without classes', waited: 1 },
  { method: 'GET', path: '/api/me/day', waited: 1 },
  { method: 'GET', path: '/api/me', waited: 0 },
  { method: 'GET', path: '/api/me/nearby', waited: 0 },
  { method: 'GET', path: '/api/me/stops?codes=PGP', waited: 0 },
  { method: 'GET', path: '/api/me/choices', waited: 0 },
  { method: 'POST', path: '/api/me/signal', body: { kind: 'location', ...HERE }, waited: 1 },
  { method: 'POST', path: '/api/me/signal', body: { kind: 'left' }, waited: 2 },
  { method: 'POST', path: '/api/me/signal', body: { kind: 'skipped' }, waited: 2 },
  { method: 'POST', path: '/api/me/signal', body: { kind: 'away' }, waited: 2 },
  { method: 'POST', path: '/api/me/signal', body: { kind: 'back' }, waited: 1 },
  { method: 'POST', path: '/api/me/step', body: { trip: TRIP, to: null }, waited: 1 },
  { method: 'GET', path: '/api/me/export', waited: 1 },
];

for (const { method, path, body, profile, as, waited } of ROUTES) {
  test(`${method} ${path}${body?.kind ? ` ${body.kind}` : ''}${as ? ` on ${as}` : ''}: calls to the Trip object the reply waits for`, async () => {
    const { call, phone } = await tripWorld({ profile });
    const { res, json, waited: took } = await call(method, path, phone, body);
    assert.ok(res.ok, `${res.status} ${JSON.stringify(json).slice(0, 200)}`);
    assert.equal(took, waited);
  });
}
