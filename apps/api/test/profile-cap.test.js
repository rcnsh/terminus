import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeCtx, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import worker from '../src/index.ts';
import { DEFAULT_PROFILE, PROFILE_LIMITS } from '../src/timetable/profile.ts';

const CAP = 16_384;
const ME = 'you@u.nus.edu';
const SHARE = 'https://nusmods.com/timetable/sem-1/share?CS2030=LAB:B1';
const LAB = {
  semesterData: [
    {
      semester: 1,
      timetable: [
        {
          classNo: 'B1',
          lessonType: 'Laboratory',
          day: 'Friday',
          startTime: '1000',
          endTime: '1200',
          venue: 'COM1-0210',
          weeks: [3, 4, 5],
        },
      ],
    },
  ],
};
const REFUSED = {
  en: 'that is too much to save: remove some classes or favourites, or shorten their names, then try again',
  zh: '内容太多，无法保存：请删除一些课或收藏，或缩短名称，然后再试',
};

const bytes = (profile) => Buffer.byteLength(JSON.stringify(profile));

function filledTo(size, base = {}) {
  const row = { day: 4, arriveByMin: 600, to: 'COM3', label: 'x', venue: '' };
  const profile = { ...structuredClone(DEFAULT_PROFILE), ...base, manual: [] };
  const each = bytes(row) + 1;
  const rows = Math.ceil((size - bytes(profile) + 1) / (each + 99));
  let spare = size - bytes(profile) + 1 - rows * each;
  for (let i = 0; i < rows; i++) {
    const label = Math.min(59, spare);
    const venue = Math.min(40, spare - label);
    spare -= label + venue;
    profile.manual.push({ ...row, label: 'x'.repeat(1 + label), venue: 'v'.repeat(venue) });
  }
  assert.equal(bytes(profile), size);
  return profile;
}

function world() {
  const feed = makeFetch();
  installGlobals(async (input, init) =>
    String(input?.url ?? input).startsWith('https://api.nusmods.com/') ? Response.json(LAB) : feed(input, init),
  );
  const email = makeEmail();
  const env = { ...makeEnv(), DB: makeD1(), EMAIL: email, EMAIL_FROM: 'terminus@example.test' };
  const db = env.DB._db;
  const call = async (method, path, { body, form, ...headers } = {}) => {
    const ctx = makeCtx();
    const type = body ? 'application/json' : 'application/x-www-form-urlencoded';
    const sent = body ? JSON.stringify(body) : form && new URLSearchParams(form).toString();
    const res = await worker.fetch(
      new Request(`https://bus.example.test${path}`, {
        method,
        headers: { ...(sent === undefined ? {} : { 'content-type': type }), ...headers },
        body: sent,
      }),
      env,
      ctx,
    );
    await ctx.settle();
    return res;
  };
  const start = async () => {
    const { token } = await (await call('POST', '/api/auth/anon', { body: { name: 'Phone' } })).json();
    const { id } = db.prepare('SELECT id FROM users WHERE email IS NULL ORDER BY rowid DESC').get();
    return { id, token, as: { authorization: `Bearer ${token}` } };
  };
  const store = (id, profile) => db.prepare('INSERT OR REPLACE INTO profiles VALUES (?, ?, 1)').run(id, JSON.stringify(profile));
  const stored = (id) => db.prepare('SELECT json, updated FROM profiles WHERE user_id = ?').get(id);
  return { env, db, email, call, start, store, stored };
}

async function assertRefused(res) {
  assert.equal(res.status, 413);
  assert.deepEqual(await res.json(), { error: REFUSED.en });
}

test('the most a profile may take is 16 KB', () => {
  assert.equal(PROFILE_LIMITS.bytes, CAP);
});

const versions = [
  ['with no If-Match', () => ({})],
  ['with If-Match', (w, id) => ({ 'if-match': `"${w.stored(id).updated}"` })],
];
for (const [how, match] of versions) {
  test(`PUT /api/me/profile ${how}: 16 KB is saved, a byte more is refused and changes nothing`, async () => {
    const w = world();
    const { id, as } = await w.start();
    assert.equal((await w.call('PUT', '/api/me/profile', { ...as, body: filledTo(CAP) })).status, 200);
    const before = w.stored(id);
    assert.equal(Buffer.byteLength(before.json), CAP);
    await assertRefused(await w.call('PUT', '/api/me/profile', { ...as, ...match(w, id), body: filledTo(CAP + 1) }));
    assert.deepEqual(w.stored(id), before);
    const read = await w.call('GET', '/api/me/profile', as);
    assert.equal(read.headers.get('etag'), `"${before.updated}"`);
  });
}

test('the first save of a new account, too big: refused, and the account still has nothing saved', async () => {
  const w = world();
  const { id, as } = await w.start();
  await assertRefused(await w.call('PUT', '/api/me/profile', { ...as, 'if-match': '"0"', body: filledTo(CAP + 1) }));
  assert.equal(w.stored(id), undefined);
});

test('bytes are counted, not characters', async () => {
  const w = world();
  const { id, as } = await w.start();
  const manual = Array.from({ length: 80 }, () => ({ day: 4, arriveByMin: 600, to: 'COM3', label: '课'.repeat(60) }));
  assert.ok(JSON.stringify({ manual }).length < CAP);
  await assertRefused(await w.call('PUT', '/api/me/profile', { ...as, body: { manual } }));
  assert.equal(w.stored(id), undefined);
});

test('POST /api/me/once: a trip that fits is added, one that takes the profile a byte over is refused', async () => {
  const w = world();
  const { id, as } = await w.start();
  const body = { to: 'CLB', atMin: 1200, date: '2026-08-27', label: 'Library' };
  const adds = bytes({ date: body.date, arriveByMin: body.atMin, to: 'CLB', label: body.label });
  w.store(id, filledTo(CAP - adds + 1));
  const before = w.stored(id);
  await assertRefused(await w.call('POST', '/api/me/once', { ...as, body }));
  assert.deepEqual(w.stored(id), before);
  w.store(id, filledTo(CAP - adds));
  assert.equal((await w.call('POST', '/api/me/once', { ...as, body })).status, 200);
  assert.equal(Buffer.byteLength(w.stored(id).json), CAP);
});

test('POST /api/me/import: a timetable that fits is imported, one that takes the profile a byte over is refused', async () => {
  const w = world();
  const { id, as } = await w.start();
  const read = () => w.call('POST', '/api/me/import', { ...as, body: { share: SHARE } });
  assert.equal((await read()).status, 200);
  const { trips, share, term } = JSON.parse(w.stored(id).json);
  assert.equal(trips.length, 1);
  const { manual } = filledTo(CAP + 1, { trips, share, term });
  w.store(id, { ...DEFAULT_PROFILE, manual });
  const before = w.stored(id);
  await assertRefused(await read());
  assert.deepEqual(w.stored(id), before);
  w.store(id, { ...DEFAULT_PROFILE, manual: filledTo(CAP, { trips, share, term }).manual });
  assert.equal((await read()).status, 200);
  assert.equal(Buffer.byteLength(w.stored(id).json), CAP);
});

async function signedInOnTheWeb(w, headers = {}) {
  await w.call('POST', '/api/auth/login', { body: { email: ME } });
  const res = await w.call('POST', '/auth/verify', { ...headers, form: { t: w.email.lastToken() } });
  assert.equal(res.status, 303);
  return { cookie: res.headers.get('set-cookie').split(';')[0] };
}
const accountOf = (w) => w.db.prepare('SELECT id FROM users WHERE email = ?').get(ME).id;

for (const [size, fits] of [
  [CAP, true],
  [CAP + 1, false],
]) {
  test(`keeping the device's setup of ${size} bytes after signing in: ${fits ? 'moved' : 'refused, both accounts as they were'}`, async () => {
    const w = world();
    const device = await w.start();
    w.store(device.id, filledTo(size));
    const cookie = await signedInOnTheWeb(w);
    const account = accountOf(w);
    w.store(account, { ...DEFAULT_PROFILE, home: { stops: ['COM3'] } });
    const before = w.stored(account);
    const res = await w.call('POST', '/api/auth/app/merge', { ...cookie, body: { anon: device.token, keep: 'device' } });
    if (fits) {
      assert.equal(res.status, 200);
      assert.equal(Buffer.byteLength(w.stored(account).json), CAP);
      return;
    }
    await assertRefused(res);
    assert.deepEqual(w.stored(account), before);
    assert.equal(Buffer.byteLength(w.stored(device.id).json), size);
  });

  test(`signing in from an app with a setup of ${size} bytes: ${fits ? 'moved to the account' : 'the app asks which to keep, and nothing is lost'}`, async () => {
    const w = world();
    await signedInOnTheWeb(w);
    const account = accountOf(w);
    const device = await w.start();
    w.store(device.id, filledTo(size));
    installGlobals(undefined, FROZEN_NOW + 120_000);
    w.env.KV._map.clear();
    const { request, poll } = await (
      await w.call('POST', '/api/auth/app/start', { ...device.as, body: { email: ME, name: 'Pixel' } })
    ).json();
    const done = await (await w.call('POST', '/api/auth/app/code', { body: { request, poll, code: w.email.lastCode() } })).json();
    assert.equal(done.status, 'approved');
    assert.equal(done.outcome, fits ? 'moved-setup' : 'choose');
    assert.equal(Boolean(w.stored(account)), fits);
    assert.equal(Boolean(w.stored(device.id)), !fits);
  });

  test(`signing in on the website with a setup of ${size} bytes: ${fits ? 'moved to the account' : 'signed in, and nothing is lost'}`, async () => {
    const w = world();
    await signedInOnTheWeb(w);
    const account = accountOf(w);
    const made = await w.call('POST', '/api/auth/anon/web', { body: {} });
    const { id } = w.db.prepare('SELECT id FROM users WHERE email IS NULL').get();
    w.store(id, filledTo(size));
    installGlobals(undefined, FROZEN_NOW + 120_000);
    w.env.KV._map.clear();
    await signedInOnTheWeb(w, { cookie: made.headers.get('set-cookie').split(';')[0] });
    assert.equal(Boolean(w.stored(account)), fits);
    assert.equal(Boolean(w.stored(id)), !fits);
  });
}

test('a timetable of 100 imported classes, as NUSMods has them, is saved whole', async () => {
  const w = world();
  const { id, as } = await w.start();
  await w.call('POST', '/api/me/import', { ...as, body: { share: SHARE } });
  const { trips, term } = JSON.parse(w.stored(id).json);
  const weeks = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
  const week = Array.from({ length: PROFILE_LIMITS.trips }, (_, i) => ({ ...trips[0], day: 1 + (i % 5), weeks }));
  const modules = Array.from({ length: 15 }, (_, i) => `CS${2030 + i}S=LEC:1,TUT:08,LAB:12`).join('&');
  const share = `https://nusmods.com/timetable/sem-1/share?${modules}`;
  const res = await w.call('PUT', '/api/me/profile', { ...as, body: { home: { stops: ['PGP'] }, trips: week, term, share } });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(w.stored(id).json).trips.length, 100);
});

test('the refusal is in Chinese for someone who reads Chinese', async () => {
  const w = world();
  const { as } = await w.start();
  const res = await w.call('PUT', '/api/me/profile', { ...as, 'accept-language': 'zh-CN', body: filledTo(CAP + 1) });
  assert.equal(res.status, 413);
  assert.deepEqual(await res.json(), { error: REFUSED.zh });
});
