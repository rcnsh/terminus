import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeCtx, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import worker from '../src/index.ts';
import { salvageProfile } from '../src/accounts/profiles.ts';

async function world() {
  installGlobals(makeFetch());
  const env = { ...makeEnv(), DB: makeD1() };
  const call = async (method, path, headers = {}, body = undefined) => {
    const ctx = makeCtx();
    const init = { method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) } };
    if (body) init.body = JSON.stringify(body);
    const res = await worker.fetch(new Request(`https://bus.example.test${path}`, init), env, ctx);
    await ctx.settle();
    return res;
  };
  const { token } = await (await call('POST', '/api/auth/anon', {}, { name: 'Phone' })).json();
  const session = { authorization: `Bearer ${token}` };
  const { residences } = await (await call('GET', '/api/campus', session)).json();
  const put = (home, headers = {}) => call('PUT', '/api/me/profile', { ...session, ...headers }, { home });
  const saved = async (home) => (await (await put(home)).json()).home;
  const read = async () => (await (await call('GET', '/api/me/profile', session)).json()).home;
  const stored = () => JSON.parse(env.DB._db.prepare('SELECT json FROM profiles').get().json).home;
  const store = (profile) => env.DB._db.prepare('UPDATE profiles SET json = ?').run(JSON.stringify(profile));
  return { call, token, session, residences, put, saved, read, stored, store };
}

const sameStops = (a, b) => [...a].sort().join() === [...b].sort().join();
const firstWith = (residences, stops) => residences.find((r) => sameStops(r.stops, stops))?.code ?? null;

test('the residence picked is the one read back, for every residence, though several share their stops', async () => {
  const w = await world();
  const shared = w.residences.filter((r) => firstWith(w.residences, r.stops) !== r.code).map((r) => r.code);
  assert.deepEqual(shared.sort(), ['ACACIA', 'CAPT', 'RC4', 'SHEARES', 'TEMBUSU'], 'the residences that used to read back as another');
  for (const r of w.residences) {
    const home = { stops: r.stops, residence: r.code };
    assert.deepEqual(await w.saved(home), home, r.name);
    assert.deepEqual(await w.read(), home, r.name);
    assert.deepEqual(w.stored(), home, r.name);
  }
});

test('Tembusu College stays Tembusu College and Sheares Hall stays Sheares Hall', async () => {
  const w = await world();
  assert.deepEqual(await w.saved({ stops: ['UTOWN'], residence: 'TEMBUSU' }), { stops: ['UTOWN'], residence: 'TEMBUSU' });
  assert.equal((await w.read()).residence, 'TEMBUSU');
  assert.deepEqual(await w.saved({ stops: ['HSSML-OPP', 'BIZ2'], residence: 'SHEARES' }), {
    stops: ['HSSML-OPP', 'BIZ2'],
    residence: 'SHEARES',
  });
  assert.equal((await w.read()).residence, 'SHEARES');
});

test('a residence fits its stops in any order, and the stops stay in the order sent', async () => {
  const w = await world();
  const home = { stops: ['BIZ2', 'HSSML-OPP'], residence: 'SHEARES' };
  assert.deepEqual(await w.saved(home), home);
  assert.deepEqual(await w.saved({ stops: ['PGP', 'PGPR'] }), { stops: ['PGP', 'PGPR'], residence: 'PGP' });
});

test('without a code that fits, the residence is the first in /api/campus with those stops', async () => {
  const w = await world();
  assert.equal(firstWith(w.residences, ['UTOWN']), 'UTR');
  assert.equal(firstWith(w.residences, ['HSSML-OPP', 'BIZ2']), 'KRH');
  for (const r of w.residences) {
    const first = firstWith(w.residences, r.stops);
    const other = w.residences.find((x) => !sameStops(x.stops, r.stops)).code;
    for (const sent of [{}, { residence: null }, { residence: 'NO-SUCH-HALL' }, { residence: '' }, { residence: other }]) {
      const res = await w.put({ stops: r.stops, ...sent });
      assert.equal(res.status, 200, `${r.code} ${JSON.stringify(sent)}`);
      assert.deepEqual((await res.json()).home, { stops: r.stops, residence: first }, `${r.code} ${JSON.stringify(sent)}`);
    }
  }
});

test('home stops that are no residence’s have a null residence, whatever code comes with them', async () => {
  const w = await world();
  for (const stops of [['KR-MRT'], ['UTOWN', 'KR-MRT'], ['HSSML-OPP'], ['PGPR', 'PGP', 'UTOWN']]) {
    for (const sent of [{}, { residence: null }, { residence: 'TEMBUSU' }, { residence: 'PGP' }]) {
      assert.deepEqual(await w.saved({ stops, ...sent }), { stops, residence: null }, `${stops} ${JSON.stringify(sent)}`);
    }
    assert.deepEqual(await w.read(), { stops, residence: null });
  }
});

test('an older app that changes the stops and sends the old code back is not refused', async () => {
  const w = await world();
  await w.put({ stops: ['UTOWN'], residence: 'TEMBUSU' });
  const res = await w.put({ stops: ['PGPR', 'PGP'], residence: 'TEMBUSU' });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).home, { stops: ['PGPR', 'PGP'], residence: 'PGP' });
  assert.deepEqual(await w.saved({ stops: ['KR-MRT'], residence: 'TEMBUSU' }), { stops: ['KR-MRT'], residence: null });
});

test('a residence that is not a string or null is refused, in English and Chinese, and nothing is saved', async () => {
  const w = await world();
  await w.put({ stops: ['UTOWN'], residence: 'TEMBUSU' });
  for (const residence of [7, true, ['TEMBUSU'], { code: 'TEMBUSU' }]) {
    const res = await w.put({ stops: ['UTOWN'], residence });
    assert.equal(res.status, 400, JSON.stringify(residence));
    assert.deepEqual(await res.json(), { error: 'home.residence must be a residence code or null' });
  }
  const zh = await w.put({ stops: ['UTOWN'], residence: 7 }, { 'accept-language': 'zh-SG' });
  assert.deepEqual([zh.status, await zh.json()], [400, { error: 'home.residence 必须是宿舍代码或 null' }]);
  assert.equal((await w.put({ stops: [], residence: 7 })).status, 400);
  assert.deepEqual(await w.read(), { stops: ['UTOWN'], residence: 'TEMBUSU' });
});

test('no home is still null, with or without a residence', async () => {
  const w = await world();
  assert.equal(await w.saved(null), null);
  assert.equal(await w.saved({ stops: [], residence: 'TEMBUSU' }), null);
  assert.equal(await w.saved({ residence: 'TEMBUSU' }), null);
  assert.equal(await w.read(), null);
});

test('a profile saved before the residence was kept reads with the first residence that fits', async () => {
  const w = await world();
  await w.put({ stops: ['UTOWN'] });
  for (const [home, residence] of [
    [{ stops: ['UTOWN'] }, 'UTR'],
    [{ stops: ['HSSML-OPP', 'BIZ2'] }, 'KRH'],
    [{ stops: ['PGPR', 'PGP'] }, 'PGP'],
    [{ stops: ['KR-MRT'] }, null],
    [{ stops: ['PGPR', 'PGP'], residence: 'TEMBUSU' }, 'PGP'],
    [{ stops: ['UTOWN'], residence: 'RC4' }, 'RC4'],
    [{ stops: ['UTOWN'], residence: 7 }, 'UTR'],
  ]) {
    w.store({ home });
    assert.deepEqual(await w.read(), { stops: home.stops, residence }, JSON.stringify(home));
  }
});

test('every reply that carries the profile carries the residence', async () => {
  const w = await world();
  const home = { stops: ['UTOWN'], residence: 'TEMBUSU' };
  await w.put(home);
  const date = new Date(Date.now() + 32 * 3_600_000).toISOString().slice(0, 10);
  const once = await w.call('POST', '/api/me/once', w.session, { to: 'COM3', atMin: 600, date });
  assert.equal(once.status, 200);
  assert.deepEqual(w.stored(), home, 'a change that is not a PUT saves the residence too');
  assert.deepEqual(await w.read(), home);

  const other = await (await w.call('POST', '/api/auth/anon', {}, { name: 'Tablet' })).json();
  assert.equal(other.profile.home, null);
  const merged = await w.call('POST', '/api/auth/app/merge', { authorization: `Bearer ${other.token}` }, { anon: w.token, keep: 'device' });
  assert.equal(merged.status, 200);
  assert.deepEqual((await merged.json()).profile.home, home);
});

test('a profile salvaged after a stop vanished keeps the residence only while it still fits', async () => {
  const w = await world();
  await w.put({ stops: ['UTOWN'] });
  w.store({ home: { stops: ['UTOWN', 'GONE-STOP'], residence: 'TEMBUSU' } });
  assert.deepEqual(await w.read(), { stops: ['UTOWN'], residence: 'TEMBUSU' });
  w.store({ home: { stops: ['BIZ2', 'GONE-STOP'], residence: 'SHEARES' } });
  assert.deepEqual(await w.read(), { stops: ['BIZ2'], residence: null });
  w.store({ home: { stops: ['PGPR', 'PGP'] }, places: [{ key: 'old', label: 'Old', to: 'GONE-STOP' }] });
  assert.deepEqual(await w.read(), { stops: ['PGPR', 'PGP'], residence: 'PGP' });

  const ok = (c) => c !== 'GONE-STOP';
  assert.deepEqual(salvageProfile({ home: { stops: ['GONE-STOP', 'UTOWN'], residence: 'RC4' } }, ok).home, {
    stops: ['UTOWN'],
    residence: 'RC4',
  });
  assert.deepEqual(salvageProfile({ home: { stops: ['GONE-STOP', 'UTOWN'], residence: { code: 'RC4' } } }, ok).home, {
    stops: ['UTOWN'],
    residence: 'UTR',
  });
  assert.equal(salvageProfile({ home: { stops: ['GONE-STOP'], residence: 'RC4' } }, ok).home, null);
});
