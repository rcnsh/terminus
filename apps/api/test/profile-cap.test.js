import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeCtx, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import worker from '../src/index.ts';
import { planImport } from '../src/accounts/importing.ts';
import { DEFAULT_PROFILE, PROFILE_LIMITS } from '../src/timetable/profile.ts';

const CAP = 16_384;
const { listOnly: _none, ...STORED } = DEFAULT_PROFILE;
const SHARE = 'https://nusmods.com/timetable/sem-1/share?CS2030=LAB:B1';
const lesson = (day, venue) => ({
  classNo: 'B1',
  lessonType: 'Laboratory',
  day,
  startTime: '1000',
  endTime: '1200',
  venue,
  weeks: [3, 4, 5],
});
const mod = (...timetable) => ({ semesterData: [{ semester: 1, timetable }] });
const LAB = lesson('Friday', 'COM1-0210');
const ONLINE = lesson('Monday', 'E-Learn_C');
const HYBRID = lesson('Tuesday', 'E-Hybrid_B');
const REFUSED = {
  en: 'that is too much to save: remove some classes or favourites, or shorten their names, then try again',
  zh: '内容太多，无法保存：请删除一些课或收藏，或缩短名称，然后再试',
};

const bytes = (profile) => Buffer.byteLength(JSON.stringify(profile));

function filledTo(size, base = {}) {
  const row = { day: 4, arriveByMin: 600, to: 'COM3', label: 'x', venue: '' };
  const profile = { ...structuredClone(STORED), manual: [], ...structuredClone(base) };
  const commaless = profile.manual.length ? 0 : 1;
  const each = bytes(row) + 1;
  const rows = Math.ceil((size - bytes(profile) + commaless) / (each + 99));
  let spare = size - bytes(profile) + commaless - rows * each;
  for (let i = 0; i < rows; i++) {
    const label = Math.min(59, spare);
    const venue = Math.min(40, spare - label);
    spare -= label + venue;
    profile.manual.push({ ...row, label: 'x'.repeat(1 + label), venue: 'v'.repeat(venue) });
  }
  assert.equal(bytes(profile), size);
  return profile;
}

async function importTimetable(w, as) {
  const preview = await w.call('POST', '/api/me/import/preview', { ...as, body: { share: SHARE } });
  if (preview.status !== 200) return preview;
  const { review } = await preview.json();
  return w.call('POST', '/api/me/import/apply', { ...as, body: { share: SHARE, review } });
}

function world(...lessons) {
  const feed = makeFetch();
  installGlobals(async (input, init) =>
    String(input?.url ?? input).startsWith('https://api.nusmods.com/')
      ? Response.json(mod(...(lessons.length ? lessons : [LAB])))
      : feed(input, init),
  );
  const env = { ...makeEnv(), DB: makeD1() };
  const db = env.DB._db;
  const call = async (method, path, { body, ...headers } = {}) => {
    const ctx = makeCtx();
    const sent = body && JSON.stringify(body);
    const res = await worker.fetch(
      new Request(`https://bus.example.test${path}`, {
        method,
        headers: { ...(sent && { 'content-type': 'application/json' }), ...headers },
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
  return { env, db, call, start, store, stored };
}

async function assertRefused(res) {
  assert.equal(res.status, 413);
  assert.deepEqual(await res.json(), { error: REFUSED.en });
}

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

test('importing: a timetable that fits is imported, one that takes the profile a byte over is refused', async () => {
  const w = world();
  const { id, as } = await w.start();
  const read = () => importTimetable(w, as);
  assert.equal((await read()).status, 200);
  const { trips, share, term } = JSON.parse(w.stored(id).json);
  assert.equal(trips.length, 1);
  const { manual } = filledTo(CAP + 1, { trips, share, term });
  w.store(id, { ...STORED, manual });
  const before = w.stored(id);
  await assertRefused(await read());
  assert.deepEqual(w.stored(id), before);
  w.store(id, { ...STORED, manual: filledTo(CAP, { trips, share, term }).manual });
  assert.equal((await read()).status, 200);
  assert.equal(Buffer.byteLength(w.stored(id).json), CAP);
});

test('a full profile stored before online classes were kept can be saved again and comes back as it was stored', async () => {
  const w = world();
  const { id, as } = await w.start();
  const old =
    '{"home":{"stops":["PGP"],"residence":"KEVII"},"gapHours":2,"dayStartMin":360,"dayEndMin":1080,"homeWalkMin":5,"walkPace":"normal","publicBuses":false,"preferBus":true,"seen":["tour"],"trips":[{"day":5,"arriveByMin":600,"endMin":720,"weeks":[3,4,5],"to":"COM3","label":"CS2030 @ COM1","venue":"COM1-0210"}],"manual":[],"unresolved":[{"module":"CS2030","venue":"E-Hybrid_B","day":2,"arriveByMin":600,"endMin":720,"weeks":[3,4,5]}],"places":[],"usual":[],"once":[],"share":"https://nusmods.com/timetable/sem-1/share?CS2030=LAB:B1","term":{"acadYear":"2026/2027","semester":1},"lang":"auto","clock":"auto","pinnedStops":[]}';
  for (const row of [old, JSON.stringify(filledTo(CAP, JSON.parse(old)))]) {
    w.store(id, JSON.parse(row));
    const read = await (await w.call('GET', '/api/me/profile', as)).json();
    assert.deepEqual(read.listOnly, []);
    assert.equal((await w.call('PUT', '/api/me/profile', { ...as, body: read })).status, 200);
    assert.equal(w.stored(id).json, row);
    assert.equal((await w.call('PUT', '/api/me/profile', { ...as, body: { ...read, walkPace: 'slow' } })).status, 200);
    assert.equal(w.stored(id).json, row.replace('"walkPace":"normal"', '"walkPace":"slow"'));
  }
});

test('an online class is saved up to the last byte, beside trips and alone in its link', async () => {
  for (const campus of [[LAB], []]) {
    const w = world(...campus, ONLINE);
    const { id, as } = await w.start();
    assert.equal((await importTimetable(w, as)).status, 200);
    const { trips, listOnly, share, term } = JSON.parse(w.stored(id).json);
    assert.deepEqual([trips.length, listOnly.length], [campus.length, 1]);
    const saved = { trips, listOnly, share, term };
    w.store(id, { ...STORED, manual: filledTo(CAP, saved).manual });
    assert.equal((await importTimetable(w, as)).status, 200);
    assert.equal(Buffer.byteLength(w.stored(id).json), CAP);
    assert.equal(JSON.parse(w.stored(id).json).listOnly.length, 1);
    w.store(id, { ...STORED, manual: filledTo(CAP + 1, saved).manual });
    const over = await importTimetable(w, as);
    if (!campus.length) {
      await assertRefused(over);
      continue;
    }
    assert.equal(over.status, 200);
    const after = JSON.parse(w.stored(id).json);
    assert.deepEqual([after.trips.length, after.listOnly], [1, undefined]);
  }
});

test('an online class never takes the room for choosing a stop', async () => {
  const w = world(LAB, HYBRID, ONLINE);
  const { id, as } = await w.start();
  assert.equal((await importTimetable(w, as)).status, 200);
  const { trips, unresolved, listOnly, share, term } = JSON.parse(w.stored(id).json);
  const [{ module, ...choice }] = unresolved;
  const placed = (to) => ({ ...choice, chosenStop: true, label: `${module} @ ${choice.venue}`, to });
  const saved = { trips: [...trips, placed('X'.repeat(PROFILE_LIMITS.placeCode))], listOnly, share, term };
  for (const [size, kept] of [
    [CAP, 1],
    [CAP + 1, 0],
  ]) {
    w.store(id, { ...STORED, manual: filledTo(size, saved).manual });
    assert.equal((await importTimetable(w, as)).status, 200);
    const read = await (await w.call('GET', '/api/me/profile', as)).json();
    assert.deepEqual([read.trips.length, read.unresolved.length, read.listOnly.length], [1, 1, kept]);
    const skipped = { ...read, unresolved: [{ ...read.unresolved[0], skipped: true }] };
    assert.equal((await w.call('PUT', '/api/me/profile', { ...as, body: skipped })).status, 200);
    const chosen = { ...read, unresolved: [], trips: [...read.trips, placed('CLB')] };
    assert.equal((await w.call('PUT', '/api/me/profile', { ...as, body: chosen })).status, 200);
    assert.ok(JSON.parse(w.stored(id).json).trips.some((t) => t.to === 'CLB'));
  }
});

test('classes of the link already added by hand count as there: what fits is imported and the rest is listed', async () => {
  const placed = (day, venue) => ({ day, arriveByMin: 600, endMin: 720, to: 'COM3', label: `CS2030 @ ${venue}`, venue });
  const [lab, seminar] = [placed(5, 'COM1-0210'), placed(2, 'E-Hybrid_B')];
  const term = { acadYear: '2026/2027', semester: 1 };
  for (const [byHand, there, other] of [
    [lab, LAB, ONLINE],
    [lab, LAB, HYBRID],
    [seminar, HYBRID, ONLINE],
  ]) {
    const w = world(there, other);
    const { id, as } = await w.start();
    const { manual } = filledTo(CAP, { manual: [byHand], share: SHARE, term });
    w.store(id, { ...STORED, manual });
    const preview = await (await w.call('POST', '/api/me/import/preview', { ...as, body: { share: SHARE } })).json();
    assert.equal(preview.needsConfirmation, true);
    assert.deepEqual(
      preview.groups.map((g) => [g.kind, g.count]),
      [
        ['dropped', 1],
        ['manual', manual.length],
      ],
    );
    assert.equal((await importTimetable(w, as)).status, 200);
    const byDay = manual.toSorted((a, b) => a.day - b.day);
    assert.deepEqual(JSON.parse(w.stored(id).json), { ...STORED, manual: byDay, share: SHARE, term });
    const alone = world(other);
    const rider = await alone.start();
    alone.store(rider.id, { ...STORED, manual });
    await assertRefused(await importTimetable(alone, rider.as));
  }
});

test('an import keeps every class that fits with its stop chosen, to the byte, and lists the rest', () => {
  const term = { acadYear: '2026/2027', semester: 1 };
  const weeks = [undefined, [1, 3, 5], { start: '2026-08-12', end: '2026-11-18' }];
  let seed = 7;
  const int = (from, to) => {
    seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
    return from + Math.floor((seed / 2 ** 32) * (to - from + 1));
  };
  const pick = (list) => list[int(0, list.length - 1)];
  const seen = { trips: 0, noTrips: 0, byHand: 0, refused: 0, choiceOut: 0, onlineOut: 0 };
  for (let n = 0; n < 600; n++) {
    let arriveByMin = 0;
    const slot = () => ({ day: 1, arriveByMin: (arriveByMin += 10), endMin: arriveByMin + int(1, 200), weeks: pick(weeks) });
    const some = (max, row) => Array.from({ length: int(0, max) }, row);
    const campus = () => ({ ...slot(), to: 'COM3', label: 'CS2030 @ COM1-0210', venue: 'COM1-0210' });
    const trips = int(0, 1) ? some(3, campus) : [];
    const byHand = int(0, 1) ? some(2, campus) : [];
    const unresolved = some(4, () => ({ ...slot(), module: 'GEA1000', venue: pick(['E-Hybrid_B', '教室 "一"', 'N1']) }));
    const listOnly = some(4, () => ({ ...slot(), kind: pick(['online', 'venueTba']), module: 'CS1010S' }));
    const choices = int(0, unresolved.length);
    const online = choices === unresolved.length ? int(0, listOnly.length) : 0;
    const placed = unresolved.map(({ module, ...u }) => ({
      ...u,
      chosenStop: true,
      label: `${module} @ ${u.venue}`,
      to: 'X'.repeat(PROFILE_LIMITS.placeCode),
    }));
    const chosen = { manual: byHand, trips: [...trips, ...placed.slice(0, choices)], share: SHARE, term };
    const full = online ? { ...chosen, listOnly: listOnly.slice(0, online) } : chosen;
    const over = int(-1, 1);
    if (over === 1 && !choices && !online) continue;
    const { manual } = filledTo(CAP + over, full);
    const result = { trips: [...trips, ...byHand], unresolved, listOnly, term, missing: [], notFound: [], outsideNetwork: 0, refused: [] };
    const plan = () => planImport({ ...structuredClone(DEFAULT_PROFILE), manual }, result, SHARE);
    const kept = [choices - (over === 1 && !online ? 1 : 0), online - (over === 1 && online ? 1 : 0)];
    const isNothing = !trips.length && !byHand.length && !kept[0] && !kept[1] && unresolved.length + listOnly.length > 0;
    if (isNothing) {
      assert.throws(plan, JSON.stringify(full));
      seen.refused++;
      continue;
    }
    const { next, dropped } = plan();
    assert.deepEqual([next.unresolved.length, next.listOnly.length], kept, JSON.stringify({ over, full }));
    assert.equal(dropped.length, unresolved.length + listOnly.length - kept[0] - kept[1]);
    const { listOnly: rows, ...rest } = next;
    const stored = rows.length ? next : rest;
    const skipped = { ...stored, unresolved: next.unresolved.map((u) => ({ ...u, skipped: true })) };
    assert.ok(bytes(stored) <= CAP && bytes(skipped) <= CAP);
    seen[trips.length ? 'trips' : 'noTrips']++;
    if (byHand.length) seen.byHand++;
    if (kept[0] < unresolved.length) seen.choiceOut++;
    if (kept[1] < listOnly.length) seen.onlineOut++;
  }
  assert.ok(Math.min(...Object.values(seen)) > 20, JSON.stringify(seen));
});

test('a timetable of 100 imported classes, as NUSMods has them, is saved whole', async () => {
  const w = world();
  const { id, as } = await w.start();
  await importTimetable(w, as);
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
