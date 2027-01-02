import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { installGlobals, makeDurableObjects, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import { cookieFor, phoneOn, send, userOf } from './_caller.mjs';
import { workerd } from './_workerd.mjs';
import { Trip } from '../src/push/tripdo.ts';
import { importPreview } from '../src/accounts/importing.ts';
import { DEFAULT_PROFILE, PROFILE_LIMITS } from '../src/timetable/profile.ts';
import { fetchLatest, parseShareUrl, resolveTrips } from '../src/timetable/nusmods.ts';

const WEEKS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
const row = (lessonType, day, startTime, venue, more = {}) => ({
  lessonType,
  classNo: '1',
  day,
  startTime,
  endTime: String(Number(startTime) + 200).padStart(4, '0'),
  venue,
  weeks: WEEKS,
  ...more,
});
const mod = (timetable, semesters = [1, 2]) => ({ semesterData: semesters.map((semester) => ({ semester, timetable })) });
const seminar = (day, venue, more) => row('Seminar-Style Module Class', day, '1000', venue, more);
const ODD = { weeks: { start: '2026-08-13', end: '2026-11-12', weekInterval: 12 } };
const LINK = (query, sem = 1) => `https://nusmods.com/timetable/sem-${sem}/share?${query}`;
const OLD = 'CS1010S=LAB:1&MA2001=LEC:1&GEA1000=LEC:1';
const PDF = 'CS1010S=LAB:1&XX9999=LEC:1';
const MEETING = { day: 1, arriveByMin: 720, endMin: 780, to: 'UTOWN', label: 'Lunch and project meeting', venue: '' };

const catalogue = () => ({
  CS1010S: mod([
    row('Laboratory', 'Monday', '1000', 'COM3-0120'),
    row('Tutorial', 'Tuesday', '1400', 'E-Learn_C'),
    row('Lecture', 'Wednesday', '0900', 'LT19'),
    row('Seminar-Style Module Class', 'Thursday', '1100', 'E-Hybrid_B', { weeks: [3, 4, 5] }),
  ]),
  MA2001: mod([row('Lecture', 'Wednesday', '1200', 'LT27')]),
  GEA1000: mod([row('Lecture', 'Friday', '1000', 'UTOWN')]),
  GMS1000: mod([row('Lecture', 'Friday', '1400', 'DUKE-04-18')]),
});

function edgeCached(origin) {
  const kept = new Map();
  return async (input, init = {}) => {
    const { cache, cf = {} } = init;
    if (cache && cache !== 'no-cache' && cache !== 'no-store') throw new TypeError(`Unsupported cache mode: ${cache}`);
    if (cache === 'no-store' && cf.cacheTtl)
      throw new TypeError(`CacheTtl: ${cf.cacheTtl}, is not compatible with cache: no-store header.`);
    const url = String(input?.url ?? input);
    const hit = kept.get(url);
    if (hit && !cache && Date.now() < hit.until) return hit.res.clone();
    const res = await origin(input, init);
    if (cache !== 'no-store' && cf.cacheTtl && res.status < 500)
      kept.set(url, { res: res.clone(), until: Date.now() + cf.cacheTtl * 1000 });
    return res;
  };
}

async function world({ edge = (origin) => origin } = {}) {
  const w = { modules: catalogue(), down: [], fetches: 0 };
  const feed = makeFetch();
  const nusmods = edge(async (input) => {
    const code = /api\.nusmods\.com\/v2\/[^/]+\/modules\/([^.]+)\.json/.exec(String(input?.url ?? input))?.[1];
    w.fetches++;
    if (w.down.includes(code)) return new Response('bad gateway', { status: 502 });
    return w.modules[code] ? Response.json(w.modules[code]) : new Response('not found', { status: 404 });
  });
  installGlobals((input, init) => (String(input?.url ?? input).includes('api.nusmods.com') ? nusmods : feed)(input, init));
  w.env = { ...makeEnv(), DB: makeD1(), TRIPS: makeDurableObjects(Trip) };
  w.cookie = await cookieFor(w.env);
  w.id = await userOf(w.env, w.cookie);
  w.call = async (path, body, opts = {}) => {
    const res = await send(w.env, path, { method: 'POST', cookie: w.cookie, body, ...opts });
    return { status: res.status, etag: res.headers.get('etag'), ...(await res.json()) };
  };
  w.preview = (query, opts, sem) => w.call('/api/me/import/preview', { share: LINK(query, sem) }, opts);
  w.apply = (query, review, opts, sem) => w.call('/api/me/import/apply', { share: LINK(query, sem), review }, opts);
  w.import = async (query, sem) => {
    const { review } = await w.preview(query, {}, sem);
    const done = await w.apply(query, review, {}, sem);
    assert.equal(done.status, 200, done.error);
    return done;
  };
  w.stored = () => w.env.DB._db.prepare('SELECT json, updated FROM profiles WHERE user_id = ?').get(w.id);
  w.edit = async (change, opts) => {
    const read = await (await send(w.env, '/api/me/profile', { cookie: w.cookie })).json();
    const res = await w.call('/api/me/profile', { ...read, ...change(read) }, { method: 'PUT', ...opts });
    assert.equal(res.status, 200, res.error);
  };
  return w;
}

async function fourEntries(opts) {
  const w = await world(opts);
  await w.edit(() => ({ manual: [MEETING] }));
  await w.import(OLD);
  return w;
}

const group = (p, kind) => p.groups.find((g) => g.kind === kind);
const kinds = (p) => p.groups.map((g) => `${g.kind} ${g.count}`);

test('the link in the review: MA2001 and GEA1000 go, CS1010S and the meeting stay, XX9999 is named', async () => {
  const w = await fourEntries();
  const before = w.stored();
  const p = await w.preview(PDF);
  assert.equal(p.status, 200);
  assert.deepEqual([p.needsConfirmation, p.title, p.action, p.term], [true, 'Replace imported classes?', 'Replace', 'Sem 1 2026/27']);
  assert.deepEqual(p.groups, [
    { kind: 'missing', count: 1, title: '1 module not found', text: 'XX9999 has no classes in Sem 1 2026/27', classes: [] },
    {
      kind: 'removed',
      count: 2,
      title: 'Remove 2 classes',
      text: 'MA2001 and GEA1000',
      classes: [
        { name: 'MA2001', when: 'Wed 12:00–14:00', where: 'LT27' },
        { name: 'GEA1000', when: 'Fri 10:00–12:00', where: 'UTOWN' },
      ],
    },
    {
      kind: 'kept',
      count: 1,
      title: 'Keep 1 class',
      text: 'CS1010S',
      classes: [{ name: 'CS1010S', when: 'Mon 10:00–12:00', where: 'COM3-0120' }],
    },
    {
      kind: 'manual',
      count: 1,
      title: 'Keep 1 class added by hand',
      text: 'Lunch and project meeting',
      classes: [{ name: 'Lunch and project meeting', when: 'Mon 12:00–13:00', where: 'University Town' }],
    },
  ]);
  assert.deepEqual(w.stored(), before, 'cancelling is not applying: the profile is byte for byte what it was');

  const done = await w.apply(PDF, p.review);
  assert.deepEqual([done.status, done.alreadyApplied, done.etag], [200, false, `"${w.stored().updated}"`]);
  assert.deepEqual(
    done.profile.trips.map((t) => t.label),
    ['CS1010S @ COM3'],
  );
  assert.deepEqual(done.profile.manual, [MEETING]);
});

test('a preview writes no profile, for a new account either, and leaves the day alone', async () => {
  const w = await world();
  assert.equal((await w.preview(OLD)).status, 200);
  assert.equal(w.stored(), undefined);
  assert.equal(w.env.TRIPS.instances.size, 0);
});

test('a complete import that only adds needs no confirmation, and counts every class once', async () => {
  const w = await world();
  await w.edit(() => ({ manual: [MEETING] }));
  const query = 'CS1010S=LAB:1,TUT:1,LEC:1,SEM:1&GMS1000=LEC:1';
  const p = await w.preview(query);
  assert.deepEqual(kinds(p), ['added 2', 'needsStop 1', 'online 1', 'outsideNetwork 1', 'manual 1']);
  assert.deepEqual([p.needsConfirmation, p.title, p.action], [false, 'Add 4 classes?', 'Import']);
  assert.deepEqual(group(p, 'online').classes, [{ name: 'CS1010S', when: 'Tue 14:00–16:00', where: 'Online' }]);
  assert.deepEqual(group(p, 'needsStop').classes, [{ name: 'CS1010S', when: 'Thu 11:00–13:00', where: 'E-Hybrid_B' }]);
  const done = await w.apply(query, p.review);
  assert.equal(done.profile.trips.length, 2);
  assert.deepEqual(
    done.unresolved.map((u) => u.venue),
    ['E-Hybrid_B'],
  );
});

test('the classes a preview says need a stop are the lessons Now and Today ask about, and a chosen stop settles both', async (t) => {
  const w = await world();
  t.mock.method(Date, 'now', () => Date.parse('2026-08-27T10:30:00+08:00'));
  const get = async (path) => (await send(w.env, path, { cookie: w.cookie })).json();
  const asked = async () => {
    const [{ card }, { items }] = [await get('/api/me/next'), await get('/api/me/day')];
    return [card.choose?.lesson, ...items.map((i) => i.choose?.lesson)];
  };
  const query = 'CS1010S=SEM:1';
  const lesson = { module: 'CS1010S', venue: 'E-Hybrid_B', day: 4, arriveByMin: 660, endMin: 780 };
  const needs = [{ name: 'CS1010S', when: 'Thu 11:00–13:00', where: 'E-Hybrid_B' }];

  assert.deepEqual(group(await w.preview(query), 'needsStop').classes, needs);
  const [{ weeks, ...saved }] = (await w.import(query)).profile.unresolved;
  assert.deepEqual([saved, weeks], [lesson, [3, 4, 5]]);
  assert.deepEqual(await asked(), [lesson, lesson]);

  await w.edit(({ unresolved: [u] }) => ({ unresolved: [{ ...u, skipped: true }] }));
  assert.equal(group(await w.preview(query), 'needsStop'), undefined);
  assert.deepEqual(await asked(), [undefined]);

  const { module, ...slot } = lesson;
  await w.edit(() => ({ unresolved: [], trips: [{ ...slot, weeks, to: 'CLB', label: `${module} @ ${lesson.venue}` }] }));
  assert.deepEqual(kinds(await w.preview(query)), ['kept 1']);
  assert.deepEqual(await asked(), [undefined, undefined]);
});

test('an incomplete import needs confirmation even when it only adds', async () => {
  for (const [query, kind, text] of [
    ['CS1010S=LAB:1&XX9999=LEC:1', 'missing', /XX9999/],
    ['CS1010S=LAB:1,LEC:9', 'notFound', /does not list CS1010S LEC 9$/],
    ['CS1010S=LAB:1&MA2001=LEC', 'notFound', /MA2001 LEC$/],
    ['CS1010S=LAB:1,LEC:7&GEA1000=LEC:1', 'notFound', /CS1010S LEC 7$/],
  ]) {
    const w = await world();
    const p = await w.preview(query);
    assert.deepEqual([p.needsConfirmation, p.title], [true, 'Import an incomplete timetable?'], query);
    assert.equal(group(p, kind).count, 1, query);
    assert.match(group(p, kind).text, text);
    assert.equal(group(p, 'removed'), undefined);
  }
});

test('a row NUSMods gives without a day or a time is reported, not dropped in silence', async () => {
  const w = await world();
  w.modules.MA2001 = mod([
    row('Lecture', 'Wednesday', '1200', 'LT27'),
    row('Lecture', 'Someday', '1200', 'LT27'),
    row('Lecture', 'Friday', '', 'LT27'),
  ]);
  const p = await w.preview('MA2001=LEC:1');
  assert.equal(p.needsConfirmation, true);
  assert.deepEqual(kinds(p), ['notFound 2', 'added 1']);
});

test('view state and empty modules in a link are not lost classes', async () => {
  const w = await world();
  const p = await w.preview('CS1010S=LAB:1&CP3106=&hidden=CS1010S&utm_source=share');
  assert.deepEqual([p.needsConfirmation, kinds(p)], [false, ['added 1']]);
});

test('the same link again keeps everything, chosen stops and skips included, and writes nothing', async () => {
  const w = await world();
  const query = 'CS1010S=LAB:1,LEC:1,SEM:1&FE5214=SEM:1';
  w.modules.FE5214 = mod([row('Seminar-Style Module Class', 'Friday', '1800', 'E-Hybrid_A')]);
  await w.import(query);
  await w.edit((p) => {
    const [seminar, other] = p.unresolved;
    const { module, ...at } = seminar;
    return {
      trips: [
        ...p.trips.map((t) => (t.venue === 'LT19' ? { ...t, to: 'COM3', chosenStop: true } : t)),
        { ...at, to: 'UTOWN', chosenStop: true, label: `${module} @ ${at.venue}` },
      ],
      unresolved: [{ ...other, skipped: true }],
    };
  });
  const before = w.stored();
  const p = await w.preview(query);
  assert.deepEqual([p.needsConfirmation, p.title, kinds(p)], [false, 'Nothing new to import', ['kept 4']]);
  assert.deepEqual(
    group(p, 'kept').classes.map(({ where, note }) => [where, note]),
    [
      ['COM3-0120', undefined],
      ['LT19 · COM 3', undefined],
      ['E-Hybrid_B · University Town', undefined],
      ['E-Hybrid_A', 'Skipped'],
    ],
  );
  const done = await w.apply(query, p.review);
  assert.deepEqual([done.status, done.alreadyApplied], [200, true]);
  assert.deepEqual(w.stored(), before);

  const less = await w.preview('CS1010S=LAB:1,LEC:1,SEM:1');
  assert.deepEqual(kinds(less), ['removed 1', 'kept 3']);
  const { profile } = await w.apply('CS1010S=LAB:1,LEC:1,SEM:1', less.review);
  assert.deepEqual(
    profile.trips.map((t) => [t.venue, t.to]),
    [
      ['COM3-0120', 'COM3'],
      ['LT19', 'COM3'],
      ['E-Hybrid_B', 'UTOWN'],
    ],
  );
});

test('changed classes say what they were, and need confirmation', async () => {
  const w = await fourEntries();
  const change = async (module, rows) => {
    w.modules[module] = mod(rows);
    const p = await w.preview(OLD);
    assert.deepEqual([p.needsConfirmation, p.title, p.action], [true, 'Update your timetable?', 'Update']);
    assert.equal(group(p, 'changed').count, 1);
    return group(p, 'changed').classes[0];
  };
  const lab = { name: 'CS1010S', when: 'Mon 10:00–12:00' };
  assert.deepEqual(await change('CS1010S', [row('Laboratory', 'Monday', '1000', 'COM1-0212')]), {
    ...lab,
    where: 'COM1-0212',
    note: 'Was Mon 10:00–12:00 · COM3-0120',
  });
  assert.deepEqual(await change('CS1010S', [row('Laboratory', 'Monday', '1000', 'COM3-0120', { weeks: [2, 4] })]), {
    ...lab,
    where: 'COM3-0120',
    note: 'In different weeks',
  });
  assert.deepEqual(await change('CS1010S', [row('Laboratory', 'Thursday', '1600', 'COM3-0120')]), {
    name: 'CS1010S',
    when: 'Thu 16:00–18:00',
    where: 'COM3-0120',
    note: 'Was Mon 10:00–12:00 · COM3-0120',
  });
});

test('a change of teaching weeks is said beside a new time, room or need for a stop', async () => {
  const w = await fourEntries();
  const noteFor = async (day, venue, kind) => {
    w.modules.CS1010S = mod([row('Laboratory', day, '1000', venue, { weeks: [1, 3] })]);
    return group(await w.preview(OLD), kind).classes[0].note;
  };
  const both = 'Was Mon 10:00–12:00 · COM3-0120, in different weeks';
  assert.equal(await noteFor('Monday', 'LT19', 'changed'), both);
  assert.equal(await noteFor('Tuesday', 'COM3-0120', 'changed'), both);
  assert.equal(await noteFor('Monday', 'NOWHERE', 'needsStop'), both);
  await w.edit(() => ({ lang: 'zh' }));
  assert.equal(await noteFor('Monday', 'LT19', 'changed'), '原为周一 10:00–12:00 · COM3-0120，上课周次不同');
});

test('a class that moves to a room without a stop is asked about once, under the stops to choose', async () => {
  const w = await fourEntries();
  w.modules.CS1010S = mod([row('Laboratory', 'Monday', '1000', 'NOWHERE')]);
  const p = await w.preview(OLD);
  assert.deepEqual([p.needsConfirmation, kinds(p)], [true, ['needsStop 1', 'kept 2', 'manual 1']]);
  assert.equal(group(p, 'needsStop').classes[0].note, 'Was Mon 10:00–12:00 · COM3-0120');
});

test('a saved class that goes online is removed, so it is asked about', async () => {
  const w = await fourEntries();
  w.modules.MA2001 = mod([row('Lecture', 'Wednesday', '1200', 'E-Learn_A')]);
  const p = await w.preview(OLD);
  assert.deepEqual([p.needsConfirmation, kinds(p)], [true, ['removed 1', 'online 1', 'kept 2', 'manual 1']]);
});

test('a class placed by hand whose lesson ends later is shown as changed', async () => {
  const w = await world();
  const placed = { day: 1, arriveByMin: 600, endMin: 720, venue: 'COM3-0120', to: 'COM3', label: 'CS1010S @ COM3' };
  await w.edit(() => ({ manual: [placed] }));
  w.modules.CS1010S = mod([row('Laboratory', 'Monday', '1000', 'COM3-0120', { endTime: '1300' })]);
  const p = await w.preview('CS1010S=LAB:1');
  assert.deepEqual([p.needsConfirmation, kinds(p)], [true, ['changed 1']]);
  const { profile } = await w.apply('CS1010S=LAB:1', p.review);
  assert.deepEqual([profile.trips, profile.manual], [[], [{ ...placed, endMin: 780 }]]);
});

test('classes added by hand stay as they are when the saved profile has to be repaired', async () => {
  const w = await fourEntries();
  rewrite(w, (p) => {
    p.trips[0].endMin = 1;
    p.manual = [{ ...MEETING, day: 3, label: 'Gym' }, MEETING];
  });
  const p = await w.preview(OLD);
  assert.equal(group(p, 'manual').count, 2);
  assert.deepEqual(
    group(p, 'changed').classes.map((c) => c.name),
    ['CS1010S'],
  );
});

test('another semester replaces every imported class, and keeps the ones added by hand', async () => {
  const w = await fourEntries();
  const p = await w.preview('CS1010S=LAB:1', {}, 2);
  assert.deepEqual([p.needsConfirmation, p.title, kinds(p)], [true, 'Replace imported classes?', ['removed 3', 'added 1', 'manual 1']]);
  assert.equal(p.term, 'Sem 2 2026/27');
  assert.equal(group(p, 'removed').title, 'Remove 3 classes from Sem 1 2026/27');
  const { profile } = await w.apply('CS1010S=LAB:1', p.review, {}, 2);
  assert.deepEqual([profile.term.semester, profile.trips.length, profile.manual], [2, 1, [MEETING]]);
});

test('a timetable edited on another device after the preview is not overwritten, and the reply can be reviewed', async () => {
  const w = await fourEntries();
  const p = await w.preview(PDF);
  const phone = await phoneOn(w.env, w.cookie);
  await w.edit((profile) => ({ manual: [...profile.manual, { ...MEETING, day: 2, label: 'Gym' }] }), { cookie: undefined, token: phone });
  const before = w.stored();
  const stale = await w.apply(PDF, p.review);
  assert.equal(stale.status, 409);
  assert.match(stale.error, /^your timetable changed/);
  assert.deepEqual(w.stored(), before);
  assert.equal(group(stale.preview, 'manual').count, 2);
  const done = await w.apply(PDF, stale.preview.review);
  assert.deepEqual([done.status, done.profile.manual.length], [200, 2]);
});

test('a class skipped on another device after the preview stops the import', async () => {
  const w = await world();
  await w.import('CS1010S=LAB:1,SEM:1');
  const p = await w.preview('CS1010S=SEM:1');
  await w.edit((profile) => ({ unresolved: profile.unresolved.map((u) => ({ ...u, skipped: true })) }));
  const before = w.stored();
  const stale = await w.apply('CS1010S=SEM:1', p.review);
  assert.equal(stale.status, 409);
  assert.match(stale.error, /^your timetable changed/);
  assert.deepEqual(w.stored(), before);
});

test('a plan that loses a skip asks, and does not call the class kept', async () => {
  const term = { acadYear: '2026/2027', semester: 1 };
  const seminar = { module: 'CS1010S', venue: 'E-Hybrid_B', day: 4, arriveByMin: 660, endMin: 780 };
  const result = {
    trips: [],
    unresolved: [seminar],
    term,
    missing: [],
    notFound: [],
    failed: [],
    listOnly: [],
    outsideNetwork: 0,
    refused: [],
  };
  const profile = { ...DEFAULT_PROFILE, term, unresolved: [{ ...seminar, skipped: true }] };
  const p = await importPreview({ profile, result, next: { ...profile, unresolved: [seminar] }, dropped: [] }, false);
  assert.deepEqual([p.needsConfirmation, kinds(p)], [true, ['needsStop 1']]);
  assert.equal(group(p, 'needsStop').classes[0].note, 'Now needs a stop');
});

test('NUSMods answering differently after the preview saves nothing', async () => {
  for (const change of [
    (m) => (m.CS1010S = mod([row('Laboratory', 'Friday', '1000', 'COM3-0120')])),
    (m) => (m.XX9999 = mod([row('Lecture', 'Friday', '1000', 'E-Learn_A')])),
  ]) {
    const w = await fourEntries();
    const p = await w.preview(PDF);
    const before = w.stored();
    change(w.modules);
    const stale = await w.apply(PDF, p.review);
    assert.equal(stale.status, 409);
    assert.match(stale.error, /^what this link imports changed/);
    assert.notEqual(stale.preview.review, p.review);
    assert.deepEqual(w.stored(), before);
  }
});

test('applying asks NUSMods past the copy the preview left at the edge, and the new preview can be applied', async () => {
  const w = await fourEntries({ edge: edgeCached });
  const first = await w.preview(PDF);
  const before = w.stored();
  w.modules.CS1010S = mod([row('Laboratory', 'Friday', '1000', 'COM3-0120')]);
  w.fetches = 0;
  assert.equal((await w.preview(PDF)).review, first.review, 'a preview may show the copy at the edge');
  assert.equal(w.fetches, 0);

  const stale = await w.apply(PDF, first.review);
  assert.equal(stale.status, 409);
  assert.match(stale.error, /^what this link imports changed/);
  assert.equal(group(stale.preview, 'changed').classes[0].when, 'Fri 10:00–12:00');
  assert.deepEqual(w.stored(), before);
  assert.equal(w.fetches, 2, 'one request a module');

  assert.equal((await w.preview(PDF)).review, stale.preview.review, 'the next preview is not the old copy');
  assert.equal(w.fetches, 2);
  const done = await w.apply(PDF, stale.preview.review);
  assert.deepEqual([done.status, done.alreadyApplied, done.profile.trips[0].day], [200, false, 5]);
  assert.equal(w.fetches, 4);
  assert.equal((await w.apply(PDF, stale.preview.review)).alreadyApplied, true);
  assert.equal(w.fetches, 4, 'a repeat asks nothing');
});

test('NUSMods failing when applying saves nothing, even with a good copy at the edge', async () => {
  const w = await fourEntries({ edge: edgeCached });
  const { review } = await w.preview(PDF);
  const before = w.stored();
  w.down = ['CS1010S'];
  const res = await w.apply(PDF, review);
  assert.deepEqual([res.status, res.failed], [502, ['CS1010S']]);
  assert.deepEqual(w.stored(), before);
});

test('workerd accepts how applying asks NUSMods, under the deployed compatibility settings', async (t) => {
  let asked;
  installGlobals(async (_, { signal: _signal, ...init }) => {
    asked = init;
    return Response.json(catalogue().MA2001);
  });
  await resolveTrips(parseShareUrl(LINK('MA2001=LEC:1')), Date.now(), fetchLatest);
  const get = await workerd(t, {
    'main.js': `export default { async fetch(req) {
      if (new URL(req.url).hostname === 'nusmods.test') return Response.json(req.headers.get('cache-control'));
      return fetch('http://nusmods.test/', ${JSON.stringify(asked)}).catch((err) => Response.json(String(err)));
    } };`,
  });
  assert.equal(JSON.parse((await get('/', [])).body), 'no-cache');
});

test('the language, the clock, home and a favourite can change between the preview and applying it', async () => {
  const w = await fourEntries();
  const p = await w.preview(PDF);
  await w.edit(() => ({ lang: 'zh', clock: '12', home: { stops: ['PGP'] }, places: [{ key: 'gym', label: 'Gym', to: 'UHALL' }] }));
  const done = await w.apply(PDF, p.review);
  assert.deepEqual([done.status, done.alreadyApplied, done.profile.lang, done.profile.places.length], [200, false, 'zh', 1]);
});

test('a stop NUS moved since the import does not count as an edit when another device saves its settings', async () => {
  const w = await fourEntries();
  const { json } = w.stored();
  const old = JSON.parse(json);
  old.trips[0].to = 'PGP';
  w.env.DB._db.prepare('UPDATE profiles SET json = ? WHERE user_id = ?').run(JSON.stringify(old), w.id);
  const p = await w.preview(PDF);
  assert.equal(group(p, 'kept').count, 1);
  await w.edit(() => ({ lang: 'en' }));
  assert.equal((await w.apply(PDF, p.review)).status, 200);
});

test('a review is only good for its own link, and cannot be made up', async () => {
  const w = await fourEntries();
  const p = await w.preview(PDF);
  const before = w.stored();
  assert.equal((await w.apply('GEA1000=LEC:1', p.review)).status, 409);
  const [base, , after] = p.review.split('.');
  assert.equal((await w.apply(PDF, [base, '0'.repeat(24), after].join('.'))).status, 409);
  for (const review of [undefined, null, '', true, {}, 'x', `${p.review} `]) {
    const res = await w.apply(PDF, review);
    assert.deepEqual([res.status, res.error], [400, 'send share and the review from the preview of that link']);
  }
  assert.deepEqual(w.stored(), before);
  const forced = await w.call('/api/me/import/apply', {
    share: LINK(PDF),
    review: p.review,
    trips: [],
    profile: { manual: [] },
    manual: [],
  });
  assert.deepEqual([forced.status, forced.profile.manual.length], [200, 1]);
});

test('without online or TBA classes the review and the stored timetable are as they were before those were kept', async () => {
  const w = await world();
  const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
  const before = { trips: [], manual: [], unresolved: [], term: null };
  const { review } = await w.preview(OLD);
  await w.apply(OLD, review);
  const { listOnly, trips, manual, unresolved, share, term } = JSON.parse(w.stored().json);
  assert.equal(listOnly, undefined);
  assert.equal(trips.length, 3);
  const after = [{ trips, manual, unresolved, term }, share];
  assert.deepEqual(review.split('.'), [digest(before), digest([[], [], 0, 0, []]), digest(after)]);
});

test('applying again after a lost reply says so, writes nothing and needs no NUSMods', async () => {
  const w = await fourEntries();
  const { review } = await w.preview(PDF);
  const first = await w.apply(PDF, review);
  const before = w.stored();
  w.down = ['CS1010S'];
  const fetches = w.fetches;
  const again = await w.apply(PDF, review);
  assert.deepEqual([again.status, again.alreadyApplied, again.etag], [200, true, first.etag]);
  assert.deepEqual(again.profile, first.profile);
  assert.equal(w.fetches, fetches);
  assert.deepEqual(w.stored(), before);
  assert.equal((await w.apply(OLD, review)).status, 502, 'another link is not this import');
});

test('two devices applying at once: one import is saved, and the other is told', async () => {
  for (const [other, status] of [
    [PDF, 200],
    ['MA2001=LEC:1', 409],
  ]) {
    const w = await fourEntries();
    const phone = { cookie: undefined, token: await phoneOn(w.env, w.cookie) };
    const [a, b] = [await w.preview(PDF), await w.preview(other, phone)];
    const version = w.stored().updated;
    const done = await Promise.all([w.apply(PDF, a.review), w.apply(other, b.review, phone)]);
    assert.equal(done.filter((r) => r.alreadyApplied === false).length, 1, other);
    const loser = done.find((r) => r.alreadyApplied !== false);
    assert.equal(loser.status, status, other);
    if (status === 409) assert.ok(loser.preview.review);
    assert.ok(w.stored().updated > version);
  }
});

function beforeSaving(w, act) {
  const prepare = w.env.DB.prepare.bind(w.env.DB);
  let done = false;
  w.env.DB.prepare = (sql) => {
    if (!done && sql.startsWith('UPDATE profiles SET json')) {
      done = true;
      act();
    }
    return prepare(sql);
  };
}
const rewrite = (w, change) => {
  const p = JSON.parse(w.stored().json);
  change(p);
  w.env.DB._db.prepare('UPDATE profiles SET json = ?, updated = updated + 1 WHERE user_id = ?').run(JSON.stringify(p), w.id);
};

test('an edit that lands between the check and the save is seen: a setting is kept, a class stops the import', async () => {
  const w = await fourEntries();
  const { review } = await w.preview(PDF);
  beforeSaving(w, () => rewrite(w, (p) => (p.gapHours = 5)));
  const kept = await w.apply(PDF, review);
  assert.deepEqual([kept.status, kept.profile.gapHours, kept.profile.trips.length], [200, 5, 1]);

  const x = await fourEntries();
  const asked = await x.preview(PDF);
  beforeSaving(x, () => rewrite(x, (p) => p.manual.push({ ...MEETING, day: 3 })));
  const stopped = await x.apply(PDF, asked.review);
  assert.equal(stopped.status, 409);
  assert.deepEqual([JSON.parse(x.stored().json).trips.length, JSON.parse(x.stored().json).manual.length], [3, 2]);
});

test('the same import saved by another device between the check and the save counts as applied', async () => {
  const twin = await fourEntries();
  await twin.import(PDF);
  const w = await fourEntries();
  const { review } = await w.preview(PDF);
  beforeSaving(w, () => rewrite(w, (p) => Object.assign(p, JSON.parse(twin.stored().json))));
  const res = await w.apply(PDF, review);
  assert.deepEqual([res.status, res.alreadyApplied, res.etag], [200, true, `"${w.stored().updated}"`]);
});

test('a module NUSMods does not answer for saves nothing, in a preview or when applying', async () => {
  const w = await fourEntries();
  const { review } = await w.preview(PDF);
  const before = w.stored();
  w.down = ['CS1010S'];
  for (const res of [await w.preview(PDF), await w.apply(PDF, review)]) {
    assert.equal(res.status, 502);
    assert.deepEqual(res.failed, ['CS1010S']);
  }
  assert.deepEqual(w.stored(), before);
  w.down = [];
  assert.equal((await w.apply(PDF, review)).alreadyApplied, false, 'the same review works once NUSMods is back');
});

test('classes over the limit are listed, saved ones are not listed twice, and applying keeps to the preview', async () => {
  const w = await world();
  const lectures = Array.from({ length: PROFILE_LIMITS.trips + 5 }, (_, i) =>
    row('Lecture', i < 60 ? 'Monday' : 'Friday', String(800 + (i % 60)).padStart(4, '0'), 'LT19', { weeks: [1] }),
  );
  w.modules.MA2001 = mod(lectures.slice(-3));
  await w.import('MA2001=LEC:1');
  w.modules.MA2001 = mod(lectures);
  const p = await w.preview('MA2001=LEC:1');
  assert.deepEqual([p.needsConfirmation, kinds(p)], [true, ['dropped 5', 'added 100']]);
  const { profile } = await w.apply('MA2001=LEC:1', p.review);
  assert.equal(profile.trips.length, PROFILE_LIMITS.trips);
});

test('a class with teaching weeks the profile cannot hold is reported, and takes no other class with it', async () => {
  const w = await world();
  w.modules.MA2001 = mod([seminar('Tuesday', 'E-Hybrid_A')]);
  w.modules.PC1101 = mod([seminar('Thursday', 'E-Hybrid_B', ODD)]);
  w.modules.FE5214 = mod([seminar('Friday', 'E-Hybrid_C', { weeks: [1, 3] }), seminar('Friday', 'E-Hybrid_C', ODD)]);
  const query = 'CS1010S=LAB:1&MA2001=SEM:1&PC1101=SEM:1&FE5214=SEM:1';
  const p = await w.preview(query);
  assert.deepEqual([p.needsConfirmation, p.title], [true, 'Import an incomplete timetable?']);
  assert.deepEqual(kinds(p), ['dropped 2', 'added 1', 'needsStop 2']);
  assert.deepEqual([group(p, 'dropped').title, group(p, 'dropped').text], ['2 classes cannot be saved', 'PC1101 and FE5214']);
  const done = await w.apply(query, p.review);
  const read = await (await send(w.env, '/api/me/profile', { cookie: w.cookie })).json();
  assert.deepEqual(
    read.unresolved.map((u) => [u.module, u.weeks]),
    [
      ['MA2001', WEEKS],
      ['FE5214', [1, 3]],
    ],
  );
  assert.deepEqual([done.unresolved, done.profile], [read.unresolved, read]);
  assert.equal((await w.apply(query, p.review)).alreadyApplied, true);
});

test('a mapped room with such weeks is reported, and settings can be saved after the import', async () => {
  const w = await world();
  w.modules.MA2001 = mod([row('Lecture', 'Wednesday', '1200', 'LT27', ODD)]);
  const query = 'CS1010S=LAB:1&MA2001=LEC:1';
  const p = await w.preview(query);
  assert.deepEqual([p.needsConfirmation, kinds(p), group(p, 'dropped').text], [true, ['dropped 1', 'added 1'], 'MA2001']);
  const { profile } = await w.apply(query, p.review);
  assert.deepEqual(
    profile.trips.map((t) => t.label),
    ['CS1010S @ COM3'],
  );
  await w.edit(() => ({ gapHours: 3 }));
});

test('a stop chosen for half a class does not bring the unreadable half back', async () => {
  const w = await world();
  w.modules.PC1101 = mod([seminar('Thursday', 'E-Hybrid_B', { weeks: [1, 3] }), seminar('Thursday', 'E-Hybrid_B', ODD)]);
  const query = 'CS1010S=LAB:1&PC1101=SEM:1';
  await w.import(query);
  await w.edit(({ trips, unresolved: [{ module, ...at }] }) => ({
    trips: [...trips, { ...at, to: 'UTOWN', chosenStop: true, label: `${module} @ ${at.venue}` }],
    unresolved: [],
  }));
  const p = await w.preview(query);
  assert.deepEqual([p.needsConfirmation, kinds(p)], [true, ['dropped 1', 'kept 2']]);
  const { profile } = await w.import(query);
  assert.deepEqual(profile.trips.find((t) => t.to === 'UTOWN').weeks, [1, 3]);
  await w.edit(() => ({ gapHours: 3 }));
});

test('a link whose only classes cannot be saved is refused, and keeps the saved timetable', async () => {
  const w = await fourEntries();
  w.modules.PC1101 = mod([seminar('Thursday', 'E-Hybrid_B')]);
  w.modules.EE2026 = mod([row('Lecture', 'Friday', '1000', 'LT27', ODD)]);
  const query = 'PC1101=SEM:1&EE2026=LEC:1&XX9999=LEC:1';
  const { review } = await w.preview(query);
  w.modules.PC1101 = mod([seminar('Thursday', 'E-Hybrid_B', ODD)]);
  const before = w.stored();
  const say = (names) => `Nothing imported: the teaching weeks NUSMods gives for ${names} cannot be read. Your timetable was not changed.`;
  for (const res of [await w.preview(query), await w.apply(query, review)])
    assert.deepEqual([res.status, res.error, res.missing], [422, say('EE2026 and PC1101'), ['XX9999']]);
  assert.deepEqual(w.stored(), before);
  const zh = await w.preview('PC1101=SEM:1', { headers: { 'accept-language': 'zh-CN' } });
  assert.equal(zh.error, '没有导入任何课：无法识别 NUSMods 上 PC1101 的上课周次。你的课表没有改动。');
});

test('an import that would take the profile over its size is refused at the preview', async () => {
  const w = await world();
  const full = Array.from({ length: 63 }, (_, i) => ({ ...MEETING, arriveByMin: 600 + i, label: '课'.repeat(58) }));
  await w.edit(() => ({ manual: full }));
  const before = w.stored();
  assert.ok(Buffer.byteLength(before.json) > PROFILE_LIMITS.bytes - 400);
  assert.equal((await w.preview(OLD)).status, 413);
  assert.deepEqual(w.stored(), before);
});

test('in Chinese, with the account’s language and clock over the request’s', async () => {
  const w = await fourEntries();
  await w.edit(() => ({ lang: 'zh', clock: '12' }));
  const p = await w.preview(PDF);
  assert.deepEqual([p.title, p.action], ['替换已导入的课？', '替换']);
  assert.deepEqual(
    p.groups.map((g) => [g.title, g.text]),
    [
      ['找不到 1 个模块', 'XX9999 在 2026/27 第 1 学期没有课'],
      ['移除 2 节课', 'MA2001 和 GEA1000'],
      ['保留 1 节课', 'CS1010S'],
      ['保留 1 节手动添加的课', 'Lunch and project meeting'],
    ],
  );
  assert.match(group(p, 'kept').classes[0].when, /^周一 .*10:00/);
  const long = await w.preview('GEA1000=LEC:1&XX9999=LEC:1&XX9998=LEC:1&XX9997=LEC:1');
  assert.equal(group(long, 'missing').text, 'XX9999、XX9998 和 XX9997 在 2026/27 第 1 学期没有课');
  await w.edit(() => ({ manual: [] }));
  const stale = await w.apply(PDF, p.review);
  assert.match(stale.error, /^你查看这次导入后/);
  assert.equal(stale.preview.title, p.title);
  w.down = ['CS1010S'];
  assert.match((await w.preview(PDF)).error, /没有响应/);
});

test('previews and applying are limited apart, so looking does not stop a rider from confirming', async () => {
  const w = await fourEntries();
  const { review } = await w.preview(PDF);
  const keys = [];
  w.env.RL_AUTH = { limit: async ({ key }) => (keys.push(key), { success: !key.startsWith('import:') }) };
  assert.equal((await w.preview(PDF)).status, 429);
  assert.equal((await w.apply(PDF, review)).status, 200);
  assert.deepEqual(keys, [`import:${w.id}`, `apply-import:${w.id}`]);
  w.env.RL_AUTH = { limit: async () => ({ success: false }) };
  const fetches = w.fetches;
  assert.equal((await w.apply(OLD, review)).status, 429);
  assert.equal(w.fetches, fetches);
});

const inLink = (p) => p.groups.filter((g) => !['missing', 'removed', 'manual'].includes(g.kind)).reduce((n, { count }) => n + count, 0);
const online = (day, more) => row('Tutorial', day, '1400', 'E-Learn_C', more);
const classesIn = (p, kind) => group(p, kind)?.classes.map((c) => [c.name, c.when, c.where, c.note].filter(Boolean).join(' | '));

test('the link in the review with four lessons is 2 + 1 + 1, and each lesson is named', async () => {
  const w = await world();
  w.modules.GEA1000 = mod([row('Seminar-Style Module Class', 'Thursday', '1100', 'E-Hybrid_B', { weeks: [3, 4, 5] })]);
  const query = 'CS1010S=LAB:1,TUT:1&MA2001=LEC:1&GEA1000=SEM:1';
  const p = await w.preview(query);
  assert.deepEqual([p.needsConfirmation, p.title, kinds(p)], [false, 'Add 4 classes?', ['added 2', 'needsStop 1', 'online 1']]);
  assert.deepEqual(group(p, 'online'), {
    kind: 'online',
    count: 1,
    title: '1 class online',
    text: 'No trip needed',
    classes: [{ name: 'CS1010S', when: 'Tue 14:00–16:00', where: 'Online' }],
  });
  const { profile, unresolved } = await w.import(query);
  assert.deepEqual([profile.trips.length, unresolved.length, profile.listOnly.length], [2, 1, 1]);
  assert.deepEqual(profile.listOnly, [{ kind: 'online', module: 'CS1010S', day: 2, arriveByMin: 840, endMin: 960, weeks: WEEKS }]);
});

test('every lesson in a link with every kind is counted once', async () => {
  const w = await world();
  w.modules.PC1101 = mod([seminar('Monday', 'TBA'), row('Lecture', 'Tuesday', '0900', ''), seminar('Thursday', 'E-Hybrid_B', ODD)]);
  w.modules.PC1101.semesterData[0].timetable.push(row('Laboratory', 'Someday', '0900', 'LT19'));
  const query = 'CS1010S=LAB:1,TUT:1,LEC:1,SEM:1&GMS1000=LEC:1&PC1101=SEM:1,LEC:1,LAB:1,TUT:9&XX9999=LEC:1';
  const p = await w.preview(query);
  assert.deepEqual(kinds(p), [
    'missing 1',
    'notFound 2',
    'dropped 1',
    'added 2',
    'needsStop 1',
    'online 1',
    'venueTba 2',
    'outsideNetwork 1',
  ]);
  assert.equal(inLink(p), 10, 'nine rows NUSMods has, and one it does not');
  assert.deepEqual(group(p, 'venueTba'), {
    kind: 'venueTba',
    count: 2,
    title: '2 classes with venue TBA',
    text: 'Import again when NUSMods has the venue',
    classes: [
      { name: 'PC1101', when: 'Mon 10:00–12:00', where: 'Venue TBA' },
      { name: 'PC1101', when: 'Tue 09:00–11:00', where: 'Venue TBA' },
    ],
  });
  const { profile } = await w.import(query);
  assert.deepEqual([profile.trips.length, profile.unresolved.length, profile.listOnly.length], [2, 1, 3]);
});

for (const [name, venue, kind] of [
  ['online', 'E-Learn_A', 'online'],
  ['without venues', '', 'venueTba'],
])
  test(`a link whose classes are all ${name} is accepted, and asks before it replaces trips`, async () => {
    const w = await world();
    w.modules.FE5214 = mod([seminar('Friday', venue)]);
    const fresh = await w.preview('FE5214=SEM:1');
    assert.deepEqual([fresh.status, fresh.needsConfirmation, kinds(fresh)], [200, false, [`${kind} 1`]]);
    await w.import(OLD);
    const p = await w.preview('FE5214=SEM:1');
    assert.deepEqual([p.needsConfirmation, p.title, kinds(p)], [true, 'Replace imported classes?', ['removed 3', `${kind} 1`]]);
    const { profile } = await w.import('FE5214=SEM:1');
    assert.deepEqual([profile.trips, profile.unresolved, profile.listOnly.map((u) => u.kind)], [[], [], [kind]]);
    const again = await w.preview('FE5214=SEM:1');
    assert.deepEqual([again.needsConfirmation, again.title, kinds(again)], [false, 'Nothing new to import', [`${kind} 1`]]);
  });

test('a class that changes kind, time or weeks between imports says what it was, and asks', async () => {
  const at = (venue, more = {}) => mod([row('Tutorial', 'Tuesday', '1400', venue, more)]);
  const cases = [
    ['LT27', 'E-Learn_A', 'removed 1, online 1', 'online', 'FE5214 | Tue 14:00–16:00 | Online'],
    ['LT27', 'TBA', 'removed 1, venueTba 1', 'venueTba', 'FE5214 | Tue 14:00–16:00 | Venue TBA'],
    ['E-Hybrid_B', 'E-Learn_A', 'removed 1, online 1', 'removed', 'FE5214 | Tue 14:00–16:00 | E-Hybrid_B'],
    ['E-Learn_A', 'LT27', 'changed 1', 'changed', 'FE5214 | Tue 14:00–16:00 | LT27 | Was Tue 14:00–16:00 · Online'],
    ['', 'LT27', 'changed 1', 'changed', 'FE5214 | Tue 14:00–16:00 | LT27 | Was Tue 14:00–16:00 · Venue TBA'],
    ['TBA', 'E-Hybrid_B', 'needsStop 1', 'needsStop', 'FE5214 | Tue 14:00–16:00 | E-Hybrid_B | Was Tue 14:00–16:00 · Venue TBA'],
    ['TBA', 'E-Learn_A', 'online 1', 'online', 'FE5214 | Tue 14:00–16:00 | Online | Was Tue 14:00–16:00 · Venue TBA'],
  ];
  for (const [was, now, counts, kind, line] of cases) {
    const w = await world();
    w.modules.FE5214 = at(was);
    await w.import('FE5214=TUT:1');
    w.modules.FE5214 = at(now);
    const p = await w.preview('FE5214=TUT:1');
    assert.deepEqual([p.needsConfirmation, kinds(p).join(', '), classesIn(p, kind)], [true, counts, [line]], `${was} to ${now}`);
    const { profile } = await w.import('FE5214=TUT:1');
    assert.equal(profile.trips.length + profile.unresolved.length + profile.listOnly.length, 1, `${was} to ${now}`);
  }
  const w = await world();
  w.modules.FE5214 = mod([online('Tuesday')]);
  await w.import('FE5214=TUT:1');
  w.modules.FE5214 = mod([online('Friday')]);
  assert.deepEqual(classesIn(await w.preview('FE5214=TUT:1'), 'online'), [
    'FE5214 | Fri 14:00–16:00 | Online | Was Tue 14:00–16:00 · Online',
  ]);
  w.modules.FE5214 = mod([online('Tuesday', { weeks: [2, 4] })]);
  const weeks = await w.preview('FE5214=TUT:1');
  assert.deepEqual(
    [weeks.needsConfirmation, classesIn(weeks, 'online')],
    [true, ['FE5214 | Tue 14:00–16:00 | Online | In different weeks']],
  );
});

test('an online class the new link does not have is removed, so it asks', async () => {
  const w = await world();
  await w.import('CS1010S=LAB:1,TUT:1');
  const p = await w.preview('CS1010S=LAB:1');
  assert.deepEqual([p.needsConfirmation, kinds(p)], [true, ['removed 1', 'kept 1']]);
  assert.deepEqual(classesIn(p, 'removed'), ['CS1010S | Tue 14:00–16:00 | Online']);
  assert.deepEqual((await w.import('CS1010S=LAB:1')).profile.listOnly, []);
});

test('a timetable saved before online classes were kept gains them from the same link without being asked', async () => {
  const w = await world();
  const query = 'CS1010S=LAB:1,TUT:1,LEC:1';
  await w.import(query);
  const { listOnly, ...old } = JSON.parse(w.stored().json);
  assert.equal(listOnly.length, 1);
  w.env.DB._db.prepare('UPDATE profiles SET json = ? WHERE user_id = ?').run(JSON.stringify(old), w.id);
  const p = await w.preview(query);
  assert.deepEqual([p.needsConfirmation, p.title, kinds(p)], [false, 'Add 1 class?', ['online 1', 'kept 2']]);

  w.modules.CS1010S.semesterData[0].timetable.splice(2, 1);
  w.modules.CS1010S.semesterData[0].timetable[0].day = 'Friday';
  const moved = await w.preview('CS1010S=LAB:1,TUT:1');
  assert.deepEqual(classesIn(moved, 'online'), ['CS1010S | Tue 14:00–16:00 | Online']);
});

test('a class that moves is still shown as moved when its module gains an online one', async () => {
  const w = await world();
  w.modules.FE5214 = mod([seminar('Monday', 'LT27')]);
  await w.import('FE5214=SEM:1');
  w.modules.FE5214 = mod([seminar('Friday', 'LT27'), online('Tuesday')]);
  const p = await w.preview('FE5214=SEM:1,TUT:1');
  assert.deepEqual(kinds(p), ['changed 1', 'online 1']);
  assert.deepEqual(classesIn(p, 'changed'), ['FE5214 | Fri 10:00–12:00 | LT27 | Was Mon 10:00–12:00 · LT27']);
});

test('one online lesson listed in two sets of weeks is one class that runs in both', async () => {
  const w = await world();
  w.modules.FE5214 = mod([
    online('Tuesday', { weeks: [1, 3] }),
    online('Tuesday', { weeks: [2, 3] }),
    online('Friday', { endTime: '1300' }),
  ]);
  const p = await w.preview('FE5214=TUT:1');
  assert.deepEqual(kinds(p), ['online 2']);
  const { profile } = await w.import('FE5214=TUT:1');
  assert.deepEqual(profile.listOnly, [
    { kind: 'online', module: 'FE5214', day: 2, arriveByMin: 840, endMin: 960, weeks: [1, 2, 3] },
    { kind: 'online', module: 'FE5214', day: 5, arriveByMin: 840, weeks: WEEKS },
  ]);
  await w.edit(() => ({ gapHours: 3 }));
  assert.deepEqual(JSON.parse(w.stored().json).listOnly, profile.listOnly);
});

test('an online class with teaching weeks the profile cannot hold is reported, and settings can still be saved', async () => {
  const w = await world();
  w.modules.FE5214 = mod([online('Tuesday', ODD), seminar('Friday', 'TBA')]);
  const p = await w.preview('FE5214=TUT:1,SEM:1');
  assert.deepEqual([p.needsConfirmation, kinds(p)], [true, ['dropped 1', 'venueTba 1']]);
  assert.deepEqual(classesIn(p, 'dropped'), ['FE5214 | Tue 14:00–16:00 | Online']);
  await w.import('FE5214=TUT:1,SEM:1');
  await w.edit(() => ({ gapHours: 3 }));
  w.modules.FE5214 = mod([online('Tuesday', ODD)]);
  assert.match((await w.preview('FE5214=TUT:1')).error, /teaching weeks NUSMods gives for FE5214 cannot be read/);
});

const many = (n, venue, day) =>
  Array.from({ length: n }, (_, i) =>
    row('Workshop', day, String(800 + Math.floor(i / 12) * 100 + (i % 12) * 5).padStart(4, '0'), venue, { weeks: [1] }),
  );

test('online classes count towards the 100, after every trip and every class that needs a stop', async () => {
  const w = await world();
  w.modules.BIG1000 = mod(many(120, 'E-Learn_A', 'Friday'));
  const all = await w.preview('BIG1000=WS:1');
  assert.deepEqual([all.needsConfirmation, kinds(all), inLink(all)], [true, ['dropped 20', 'online 100'], 120]);
  assert.equal((await w.import('BIG1000=WS:1')).profile.listOnly.length, 100);

  w.modules.BIG1000 = mod([...many(30, 'E-Learn_A', 'Monday'), ...many(50, 'LT19', 'Tuesday'), ...many(40, 'E-Hybrid_A', 'Friday')]);
  const mixed = await world();
  mixed.modules.BIG1000 = w.modules.BIG1000;
  const p = await mixed.preview('BIG1000=WS:1');
  assert.deepEqual([kinds(p), inLink(p)], [['dropped 20', 'added 50', 'needsStop 40', 'online 10'], 120]);
  assert.ok(group(p, 'dropped').classes.every((c) => c.where === 'Online'));
  const { profile } = await mixed.import('BIG1000=WS:1');
  assert.deepEqual([profile.trips.length, profile.unresolved.length, profile.listOnly.length], [50, 40, 10]);
});

test('no online class is saved while a class that needs a stop is left out', async () => {
  const w = await world();
  w.modules.BIG1000 = mod([...many(90, 'LT19', 'Tuesday'), ...many(20, 'E-Hybrid_A', 'Friday'), ...many(30, 'E-Learn_A', 'Monday')]);
  const p = await w.preview('BIG1000=WS:1');
  assert.deepEqual([kinds(p), inLink(p)], [['dropped 40', 'added 90', 'needsStop 10'], 140]);
  const { profile } = await w.import('BIG1000=WS:1');
  assert.deepEqual([profile.trips.length, profile.unresolved.length, profile.listOnly.length], [90, 10, 0]);
});

test('an online and a TBA lesson at the same time are each compared with themselves', async () => {
  const w = await world();
  const tba = (weeks) => row('Seminar-Style Module Class', 'Tuesday', '1400', 'TBA', { weeks });
  w.modules.FE5214 = mod([tba([1, 3]), online('Tuesday', { weeks: [2, 4] })]);
  await w.import('FE5214=SEM:1,TUT:1');
  w.modules.FE5214 = mod([online('Tuesday', { weeks: [2, 4, 6] }), tba([1, 3, 5])]);
  const p = await w.preview('FE5214=TUT:1,SEM:1');
  assert.deepEqual(
    [kinds(p), classesIn(p, 'online'), classesIn(p, 'venueTba')],
    [
      ['online 1', 'venueTba 1'],
      ['FE5214 | Tue 14:00–16:00 | Online | In different weeks'],
      ['FE5214 | Tue 14:00–16:00 | Venue TBA | In different weeks'],
    ],
  );
});

test('a TBA class that goes online and no longer fits is shown as removed as well as left out', async () => {
  const w = await world();
  w.modules.BIG1000 = mod([...many(99, 'LT19', 'Tuesday'), seminar('Friday', 'TBA')]);
  await w.import('BIG1000=WS:1,SEM:1');
  w.modules.BIG1000 = mod([...many(100, 'LT19', 'Tuesday'), seminar('Friday', 'E-Learn_A')]);
  const p = await w.preview('BIG1000=WS:1,SEM:1');
  assert.deepEqual(kinds(p), ['dropped 1', 'removed 1', 'added 1', 'kept 99']);
  assert.deepEqual(
    [classesIn(p, 'dropped'), classesIn(p, 'removed')],
    [['BIG1000 | Fri 10:00–12:00 | Online'], ['BIG1000 | Fri 10:00–12:00 | Venue TBA']],
  );
});

test('when the profile is nearly full, online classes give way and the trips are still saved', async () => {
  const w = await world();
  const note = (i) => ({ ...MEETING, arriveByMin: i, label: '课'.repeat(60) });
  let manual = Array.from({ length: 60 }, (_, i) => note(i));
  await w.edit(() => ({ manual }));
  const query = 'CS1010S=LAB:1,TUT:1';
  const share = LINK(query);
  const saved = (trips) =>
    Buffer.byteLength(JSON.stringify({ ...JSON.parse(w.stored().json), trips, share, term: { acadYear: '2026/2027', semester: 1 } }));
  const lab = { day: 1, arriveByMin: 600, endMin: 720, weeks: WEEKS, to: 'COM3', label: 'CS1010S @ COM3', venue: 'COM3-0120' };
  while (saved([lab]) < PROFILE_LIMITS.bytes - 90) {
    manual = [...manual, { ...MEETING, arriveByMin: manual.length, label: 'x' }];
    await w.edit(() => ({ manual }));
  }
  const p = await w.preview(query);
  assert.deepEqual([p.needsConfirmation, kinds(p).slice(0, 2)], [true, ['dropped 1', 'added 1']]);
  const { profile } = await w.import(query);
  assert.deepEqual([profile.trips.length, profile.listOnly], [1, []]);
});

test('an online class that goes on another device after the preview stops the import', async () => {
  const w = await world();
  await w.import('CS1010S=LAB:1,TUT:1');
  const p = await w.preview('CS1010S=LAB:1');
  await w.edit(() => ({ listOnly: [] }));
  const r = await w.apply('CS1010S=LAB:1', p.review);
  assert.deepEqual([r.status, r.preview.needsConfirmation], [409, false]);
});

test('the reply to an import has the summary only when asked for, in the rider’s clock, the second time too', async () => {
  const ALL = 'CS1010S=LAB:1,TUT:1,LEC:1,SEM:1';
  const w = await world();
  const { review } = await w.preview(ALL);
  const body = { share: LINK(ALL), review };
  const times = ({ profile }) => profile.lessons.groups.flatMap((g) => g.classes.map((c) => c.when));
  const twelve = ['Thu 11:00\u00a0AM–1:00\u00a0PM', 'Tue 2:00\u00a0PM–4:00\u00a0PM'];
  const first = await w.call('/api/me/import/apply?lessons=1&h12=1', body);
  assert.deepEqual([first.alreadyApplied, times(first)], [false, twelve]);
  const again = await w.call('/api/me/import/apply?lessons=1&h12=1', body);
  assert.deepEqual([again.alreadyApplied, times(again)], [true, twelve]);
  assert.deepEqual(times(await w.call('/api/me/import/apply?lessons=1', body)), ['Thu 11:00–13:00', 'Tue 14:00–16:00']);
  assert.equal('lessons' in (await w.call('/api/me/import/apply?h12=1', body)).profile, false);
});

test('online and TBA classes are worded in Chinese', async () => {
  const w = await world();
  w.modules.FE5214 = mod([online('Tuesday'), seminar('Friday', 'TBA')]);
  const p = await w.preview('FE5214=TUT:1,SEM:1', { headers: { 'accept-language': 'zh-CN' } });
  assert.deepEqual(
    p.groups.map(({ title, text, classes }) => [title, text, classes[0].when, classes[0].where]),
    [
      ['1 节线上课', '无需出行', '周二 14:00–16:00', '线上'],
      ['1 节课地点待定', 'NUSMods 公布地点后请重新导入', '周五 10:00–12:00', '地点待定'],
    ],
  );
});

test('a settings save and the data download keep online classes, and a save refuses ones it cannot read', async () => {
  const w = await world();
  await w.import('CS1010S=LAB:1,TUT:1');
  const { listOnly } = JSON.parse(w.stored().json);
  await w.edit(() => ({ walkPace: 'slow' }));
  assert.deepEqual(JSON.parse(w.stored().json).listOnly, listOnly);
  const download = await (await send(w.env, '/api/me/export', { cookie: w.cookie })).json();
  assert.deepEqual(download.profile.listOnly, listOnly);
  const before = w.stored();
  for (const bad of [
    'all',
    [null],
    [{ ...listOnly[0], kind: 'stop' }],
    [{ ...listOnly[0], module: '<b>' }],
    [{ ...listOnly[0], day: 7 }],
    [{ ...listOnly[0], arriveByMin: 1440 }],
    [{ ...listOnly[0], endMin: listOnly[0].arriveByMin }],
    [{ ...listOnly[0], weeks: [99] }],
    Array.from({ length: 101 }, () => listOnly[0]),
  ]) {
    const r = await w.call('/api/me/profile', { ...JSON.parse(before.json), listOnly: bad }, { method: 'PUT' });
    assert.deepEqual([r.status, r.error], [400, 'listOnly must be a list of up to 100 classes without trips'], JSON.stringify(bad));
  }
  assert.deepEqual(w.stored(), before);
});
