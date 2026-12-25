import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW } from './_stubs.mjs';
import { TRIP, tripWorld } from './_tripworld.mjs';
import { hashToken } from '../src/accounts/accounts.ts';

const HALF = '\u{1f68b}'[0];
const HALVES = /\\ud[89a-f]/i;
const lesson = (to, arriveByMin) => ({ day: 4, arriveByMin, endMin: arriveByMin + 60, to, label: `Lab ${HALF}`, venue: `LT1${HALF}` });
const spoiled = (retired) => ({
  home: { stops: ['PGP'] },
  manual: [lesson('UTOWN', 600), lesson(retired ? 'RETIRED' : 'COM3', 720)],
  places: [{ key: 'gym', label: `Gym${HALF}`, to: 'KV' }],
  share: `https://nusmods.com/${HALF}`,
});

const SIGN_IN = { email: 'u@u.nus.edu', code: '222222' };
const ROUTES = [
  ['GET', '/api/me/profile'],
  ['GET', '/api/me/export'],
  ['GET', '/api/me'],
  ['GET', '/api/me/next'],
  ['GET', '/api/me/next?place=gym'],
  ['GET', '/api/me/day'],
  ['GET', '/api/me/choices'],
  ['POST', '/api/me/choice', { trip: TRIP, pref: 'quiet', choice: 'accept' }],
  ['POST', '/api/me/signal', { kind: 'skipped', trip: TRIP }],
  ['GET', '/api/me/export'],
  ['POST', '/api/me/signal', { kind: 'reset', trip: TRIP }],
  ['POST', '/api/me/once', { place: 'gym', atMin: 1200 }],
  ['POST', '/api/auth/code', SIGN_IN],
];

for (const retired of [false, true])
  test(`no route returns half a character saved before${retired ? ', with a retired stop beside it' : ''}`, async () => {
    const w = await tripWorld({ profile: spoiled(retired) });
    const saved = w.env.DB._db.prepare('SELECT json FROM profiles').get().json;
    assert.match(saved, HALVES);
    w.env.DB._db
      .prepare("INSERT INTO magic_links (token_hash, email, code_hash, created, expires) VALUES ('link', ?, ?, ?, ?)")
      .run(SIGN_IN.email, await hashToken(SIGN_IN.code), FROZEN_NOW, FROZEN_NOW + 60_000);
    for (const [method, path, body] of ROUTES) {
      w.env.DB._db.prepare('UPDATE profiles SET json = ?').run(saved);
      const { res, json } = await w.call(method, path, w.phone, body);
      assert.equal(res.status, 200, `${method} ${path}`);
      assert.doesNotMatch(JSON.stringify(json), HALVES, `${method} ${path}`);
    }
  });

test('a setup with half a character is whole once it is joined to an account', async () => {
  const w = await tripWorld({ profile: spoiled(false) });
  const { token: anon } = (await w.call('POST', '/api/auth/anon', {}, { name: 'Mac' })).json;
  w.env.DB._db
    .prepare('INSERT OR REPLACE INTO profiles SELECT id, ?, 1 FROM users WHERE email IS NULL')
    .run(JSON.stringify(spoiled(false)));
  const { res, json } = await w.call('POST', '/api/auth/app/merge', w.phone, { anon, keep: 'device' });
  assert.equal(res.status, 200);
  assert.doesNotMatch(JSON.stringify(json), HALVES);
  assert.doesNotMatch(w.env.DB._db.prepare('SELECT json FROM profiles').get().json, HALVES);
});

const TOMORROW = new Date(FROZEN_NOW + 8 * 3_600_000 + 86_400_000).toISOString().slice(0, 10);
const NAMELESS = { 'half a character': HALF, NUL: '\0', 'two halves apart': `\ude8b ${HALF}` };
const saveAgain = async (w) => {
  const { res, json } = await w.call('GET', '/api/me/profile', w.phone);
  const headers = { ...w.phone, 'if-match': res.headers.get('etag') };
  return { json, put: await w.call('PUT', '/api/me/profile', headers, { ...json, gapHours: 3 }) };
};

for (const [what, label] of Object.entries(NAMELESS)) {
  test(`a one-off trip named only ${what} is refused, and the profile still saves`, async () => {
    const w = await tripWorld();
    const trip = { to: 'COM3', atMin: 600, date: TOMORROW };
    const { res, json } = await w.call('POST', '/api/me/once', w.phone, { ...trip, label });
    assert.deepEqual([res.status, json.error], [400, 'label must be 1-60 characters']);
    for (const name of [`Lab ${label}`, '  ', undefined])
      assert.equal((await w.call('POST', '/api/me/once', w.phone, { ...trip, label: name })).res.status, 200);
    const { json: p, put } = await saveAgain(w);
    assert.equal(put.res.status, 200);
    assert.equal(p.once.length, 1);
    assert.deepEqual(put.json.once, p.once);
  });

  test(`a profile saved with names that are only ${what} is named by place, and saves`, async () => {
    const lab = { day: 4, arriveByMin: 600, to: 'UTOWN', label, venue: 'LT1' };
    const w = await tripWorld({
      profile: {
        trips: [lab],
        manual: [lab, { ...lab, arriveByMin: 720, label: 'Kept' }],
        places: [{ key: 'gym', label, to: 'KV' }],
        once: [{ date: TOMORROW, arriveByMin: 600, to: 'COM3', label }],
      },
    });
    const { json: p, put } = await saveAgain(w);
    const names = ({ trips, manual, places, once }) => [trips, manual, places, once].map((l) => l.map((x) => x.label));
    assert.deepEqual(names(p), [['UTOWN'], ['UTOWN', 'Kept'], ['KV'], ['COM3']]);
    assert.equal(put.res.status, 200, JSON.stringify(put.json));
    assert.deepEqual(names(put.json), names(p));
    assert.equal(put.json.gapHours, 3);
    assert.equal((await w.call('POST', '/api/me/once', w.phone, { place: 'gym', atMin: 660, date: TOMORROW })).res.status, 200);
    assert.equal((await saveAgain(w)).put.res.status, 200);
  });
}

test('a link too long for the profile is not imported, and one already saved is let go', async () => {
  const share = `https://nusmods.com/timetable/sem-1/share?CS2030=LEC:1&${'x'.repeat(2000)}`;
  const w = await tripWorld({ profile: { places: [{ key: 'gym', label: 'Gym', to: 'KV' }], share } });
  const { res, json } = await w.call('POST', '/api/me/import', w.phone, { share });
  assert.deepEqual([res.status, json.error], [400, 'not a valid NUSMods share link']);
  const { json: p, put } = await saveAgain(w);
  assert.deepEqual([p.share, p.places.length, put.res.status], [null, 1, 200]);
});
