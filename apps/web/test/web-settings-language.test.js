import test from 'node:test';
import assert from 'node:assert/strict';
import SETUP from '../../../fixtures/setup/profile.json' with { type: 'json' };
import { fakePlace, openApp } from './_app.mjs';

const PROFILE_PATH = '/api/me/profile';
const HELD = { version: 1, ...SETUP, lang: 'auto' };
const NEWER = { ...HELD, version: 2, lang: 'zh' };
const tagged = (etag, status = 200) => ({ status, headers: { etag } });

test('a language chosen on another device since the profile was loaded is not overwritten by opening Settings', async () => {
  const app = await openApp({ place: fakePlace({ state: 'denied' }), held: [PROFILE_PATH] });
  const waiting = (method) => app.asked.filter((x) => x.path === PROFILE_PATH && x.method === method && !x.done);
  const bodies = [];
  const plain = globalThis.fetch;
  globalThis.fetch = (path, init) => {
    if (init?.method === 'PUT') bodies.push(JSON.parse(init.body));
    return plain(path, init);
  };
  await app.go('buses');
  await waiting('GET')[0].answer(HELD, tagged('"1"'));
  await app.asked.find((x) => x.path === '/api/campus').answer({ stops: [], routes: {}, destinations: [], residences: [] });
  await app.go('settings');
  for (const one of waiting('PUT')) await one.answer({ error: 'changed' }, tagged('"2"', 412));
  for (let i = 0; i < 3; i++) for (const one of waiting('GET')) await one.answer(NEWER, tagged('"2"'));
  for (const body of bodies.slice(1)) assert.equal(body.lang, 'zh');
});
