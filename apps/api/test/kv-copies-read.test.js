import test from 'node:test';
import assert from 'node:assert/strict';

import nusmods from './fixtures/calendar/nusmods.json' with { type: 'json' };
import holidays from './fixtures/calendar/holidays.json' with { type: 'json' };
import { FROZEN_NOW, installGlobals, makeCtx, makeEnv, makeFetch, makeKV } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import { aMoment, tellingRows, unlessStuck } from './_waits.mjs';
import worker from '../src/index.ts';
import { SESSION_COOKIE, openSession } from '../src/accounts/accounts.ts';
import { copyFromKv, writeCopy } from '../src/kvcopies.ts';
import { useCalendar } from '../src/timetable/calendar.ts';
import { calendarSource, fromSources } from '../src/timetable/calendarsync.ts';
import { timingOf } from '../src/timing.ts';

const MINUTE = 60_000;
const NOW = FROZEN_NOW;
const MIN_CLIENT = 'config:minClient';
const CALENDAR = 'calendar:data';
const OLD_APP = 'android/3.5.0';
const NEW_APP = 'android/4.0.0';
const SETTINGS = (key) => key === MIN_CLIENT || key === CALENDAR;
const FETCHED = fromSources(nusmods, holidays, Date.UTC(2026, 9, 5));
const BUS = [{ name: 'D2', arrivalTime: '9', nextArrivalTime: '19', passengers: 'low' }];
const CLASS = { day: 4, arriveByMin: 600, endMin: 660, to: 'UTOWN', label: 'GEA1000 @ UTown', venue: '' };

test.beforeEach(() => useCalendar(null));

async function site({ min = { android: '3.0.0' }, manual = [], copies = 'on' } = {}) {
  const kv = makeKV({ [MIN_CLIENT]: min, [CALENDAR]: FETCHED });
  const db = makeD1();
  db._db.prepare("INSERT INTO users (id, email, created, last_seen) VALUES ('u', 'you@u.nus.edu', ?, ?)").run(NOW, NOW);
  db._db.prepare("INSERT INTO profiles VALUES ('u', ?, 1)").run(JSON.stringify({ home: { stops: ['PGP'] }, manual }));
  const token = await openSession(db, 'u', 'device', 'Phone', NOW);
  const cookie = `${SESSION_COOKIE}=${await openSession(db, 'u', 'web', null, NOW)}`;
  const base = { ...makeEnv(kv), DB: db, KV_COPIES: copies };
  const isolate = ({ hangs = () => false, fails = () => false } = {}) => {
    installGlobals(makeFetch({ byStop: { PGP: BUS, PGPR: BUS, UTOWN: BUS } }), NOW);
    const sql = [];
    const read = [];
    const session = {};
    const told = tellingRows(db, () => session.answered());
    const env = {
      ...base,
      KV: {
        ...kv,
        get: async (key, ...rest) => {
          read.push(key);
          await (hangs(key) ? new Promise(() => {}) : SETTINGS(key) ? session.settings : session.found);
          if (fails(key)) throw new Error('KV is down');
          return kv.get(key, ...rest);
        },
      },
      DB: { ...db, prepare: (s) => (sql.push(s), told.prepare(s)) },
    };
    const call = async (path, { client = NEW_APP, atMs = 0, web = false, needsKv = false } = {}) => {
      Date.now = () => NOW + atMs;
      sql.length = 0;
      session.found = new Promise((r) => (session.answered = r));
      let give;
      let waited = false;
      session.settings = new Promise((r) => (give = r));
      if (needsKv) session.found.then(aMoment).then(() => give((waited = true)));
      const ctx = makeCtx();
      const headers = web ? { cookie } : { authorization: `Bearer ${token}`, 'x-terminus-client': client };
      const res = await unlessStuck(worker.fetch(new Request(`https://bus.example.test${path}`, { headers }), env, ctx));
      const answer = { status: res?.status ?? 'waited for KV', waited };
      give();
      if (!res) return answer;
      const body = await res.json();
      if (!read.some(hangs)) {
        await ctx.settle();
        await ctx.settle();
      }
      return { ...answer, body, trips: timingOf(res).d1Trips, readCopies: sql.some((s) => s.includes('kv_copies')) };
    };
    return { call, read };
  };
  const copy = (ageMs = 0) => copyFromKv(base, [MIN_CLIENT, CALENDAR], NOW - ageMs);
  return { kv, db, base, isolate, copy };
}

test('a new isolate with recent copies answers every account route while KV never gives either setting', async () => {
  for (const manual of [[], [CLASS]]) {
    const { isolate, copy } = await site({ manual });
    await copy(MINUTE);
    for (const path of [
      '/api/me',
      '/api/me/profile',
      '/api/me/next',
      '/api/me/day',
      '/api/me/nearby?lat=1.2915&lon=103.7805',
      '/api/campus',
    ]) {
      const got = await isolate({ hangs: SETTINGS }).call(path);
      assert.equal(got.status, 200, `${path}: ${got.status}`);
    }
  }
});

test('with nothing to ask NUS, a new isolate waits for no KV read at all', async () => {
  const { isolate, copy } = await site();
  await copy(MINUTE);
  for (const path of ['/api/me', '/api/me/next', '/api/me/day', '/api/campus']) {
    const got = await isolate({ hangs: () => true }).call(path);
    assert.equal(got.status, 200, `${path}: ${got.status}`);
  }
});

test('the copy gives the same answers as KV, and the same calendar', async () => {
  const { isolate, copy } = await site({ manual: [CLASS] });
  await copy(MINUTE);
  for (const path of ['/api/me', '/api/me/next', '/api/me/day']) {
    useCalendar(null);
    const copied = await isolate({ hangs: SETTINGS }).call(path);
    assert.equal(calendarSource(), 'fetched', 'the calendar came from the copy');
    const off = await site({ manual: [CLASS], copies: 'off' });
    useCalendar(null);
    const fromKv = await off.isolate().call(path, { needsKv: true });
    assert.deepEqual([copied.status, copied.body, copied.trips], [fromKv.status, fromKv.body, fromKv.trips], path);
    assert.deepEqual([copied.readCopies, fromKv.readCopies], [true, false]);
  }
});

test('the copy judges an app as KV would: too old is refused, on every kind of route, and the website never is', async () => {
  const { isolate, copy } = await site({ min: { android: '4.0.0' } });
  await copy(MINUTE);
  assert.equal((await isolate({ hangs: SETTINGS }).call('/api/me', { client: OLD_APP })).status, 426);
  assert.equal((await isolate({ hangs: SETTINGS }).call('/api/campus', { client: OLD_APP })).status, 426);
  assert.equal((await isolate({ hangs: SETTINGS }).call('/api/me', { client: NEW_APP })).status, 200);
  assert.equal((await isolate({ hangs: SETTINGS }).call('/api/me', { web: true })).status, 200);
});

test('a copy that is missing, too old, from the future or unreadable is not used: the real minimum decides', async () => {
  for (const [what, spoil] of [
    ['missing', (s) => s.db._db.exec('DELETE FROM kv_copies')],
    ['4 minutes old', (s) => s.db._db.exec(`UPDATE kv_copies SET checked = ${NOW - 4 * MINUTE}`)],
    ['from the future', (s) => s.db._db.exec(`UPDATE kv_copies SET checked = ${NOW + 1}`)],
    ['in a table that is not there', (s) => s.db._db.exec('DROP TABLE kv_copies')],
    ['not JSON', (s) => s.db._db.exec("UPDATE kv_copies SET value = '{'")],
    ['not text', (s) => s.db._db.exec("UPDATE kv_copies SET value = x'00ff'")],
    ['checked at no time', (s) => s.db._db.exec("UPDATE kv_copies SET checked = 'soon'")],
  ]) {
    const s = await site({ min: { android: '3.0.0' } });
    await s.copy(MINUTE);
    spoil(s);
    await s.kv.put(MIN_CLIENT, JSON.stringify({ android: '4.0.0' }));
    const { status, waited } = await s.isolate().call('/api/me', { client: OLD_APP, needsKv: true });
    assert.deepEqual([status, waited], [426, true], what);
  }
});

test('the calendar’s copy is used for 45 minutes and no longer', async () => {
  for (const [ageMs, used] of [
    [44 * MINUTE, true],
    [45 * MINUTE, false],
  ]) {
    const { kv, isolate, copy } = await site();
    await copy(ageMs);
    await kv.delete(CALENDAR);
    useCalendar(null);
    const { status, waited } = await isolate().call('/api/me', { web: true, needsKv: !used });
    assert.deepEqual([status, waited, calendarSource()], [200, !used, used ? 'fetched' : 'bundled'], `${ageMs / MINUTE} minutes old`);
  }
});

test('no key in KV is a copy too: no minimum, the bundled calendar, and no wait', async () => {
  const { kv, isolate, copy } = await site();
  kv._map.clear();
  await copy(MINUTE);
  assert.equal((await isolate({ hangs: () => true }).call('/api/me', { client: OLD_APP })).status, 200);
  assert.equal(calendarSource(), 'bundled');
});

test('a raised minimum turns an old app away within 4 minutes of the copy, and from the second request of an isolate, on or off', async () => {
  for (const copies of ['on', 'off']) {
    const { kv, isolate, copy } = await site({ copies });
    const needsKv = copies === 'off';
    await copy(0);
    const kept = isolate();
    assert.equal((await kept.call('/api/me', { client: OLD_APP, needsKv })).status, 200);
    await kv.put(MIN_CLIENT, JSON.stringify({ android: '4.0.0' }));
    const first = await isolate().call('/api/me', { client: OLD_APP, atMs: 3 * MINUTE, needsKv });
    assert.equal(first.status, copies === 'on' ? 200 : 426);
    const fresh = isolate();
    await fresh.call('/api/me', { client: OLD_APP, atMs: 3 * MINUTE, needsKv });
    assert.equal((await fresh.call('/api/me', { client: OLD_APP, atMs: 3 * MINUTE + 1_000 })).status, 426, 'KV was read behind the first');
    const late = await isolate().call('/api/me', { client: OLD_APP, atMs: 4 * MINUTE, needsKv: true });
    assert.equal(late.status, 426, 'a new isolate, 4 minutes on');
    assert.equal((await kept.call('/api/me', { client: OLD_APP, atMs: MINUTE })).status, 200, 'a kept isolate reads behind one answer');
    assert.equal((await kept.call('/api/me', { client: OLD_APP, atMs: MINUTE + 1_000 })).status, 426);
  }
});

test('KV failing beside a good copy: the copy decides, and after it the isolate goes by KV as ever', async () => {
  const { isolate, copy } = await site({ min: { android: '4.0.0' } });
  await copy(MINUTE);
  const down = isolate({ fails: SETTINGS });
  assert.equal((await down.call('/api/me', { client: OLD_APP })).status, 426);
  assert.equal((await down.call('/api/me', { client: OLD_APP, atMs: 1_000 })).status, 200, 'a minimum KV cannot give is no minimum');
});

test('an isolate that holds both settings asks D1 for no copy, and nor does one that only serves the website', async () => {
  const { base, isolate, copy } = await site();
  await copy(0);
  const app = isolate();
  assert.equal((await app.call('/api/me')).readCopies, true);
  assert.equal((await app.call('/api/me', { atMs: 1_000 })).readCopies, false);
  assert.equal((await app.call('/api/me', { atMs: 65_000 })).readCopies, false, 'held, and read again behind the answer');
  const web = isolate();
  assert.equal((await web.call('/api/me', { web: true })).readCopies, true);
  assert.equal((await web.call('/api/me', { web: true, atMs: 1_000 })).readCopies, false);
  await writeCopy(base, MIN_CLIENT, '{"android":"9.0.0"}', NOW + 2_000);
  assert.equal((await web.call('/api/me', { atMs: 3_000 })).status, 426, 'the first app on it reads the copy');
});
