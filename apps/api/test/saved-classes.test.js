import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeEnv } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import { cookieFor, send, userOf } from './_caller.mjs';
import { savedClasses, weeksText } from '../src/accounts/saved-classes.ts';
import { DEFAULT_PROFILE, profileReply } from '../src/timetable/profile.ts';
import { withLang } from '../src/i18n.ts';

const THU = 4;
const TERM = { acadYear: '2026/2027', semester: 1 };
const LAB = { day: 1, arriveByMin: 600, endMin: 720, to: 'COM3', label: 'CS1010S @ COM3', venue: 'COM3-0120' };
const LECTURE = { day: 3, arriveByMin: 540, endMin: 660, to: 'BIZ2', label: 'MA2001 @ LT19', venue: 'LT19' };
const SEMINAR = { module: 'GEA1000', venue: 'E-Hybrid_B', day: THU, arriveByMin: 660, endMin: 780, weeks: [3, 4, 5, 7] };
const TUTORIAL = { kind: 'online', module: 'CS1010S', day: 2, arriveByMin: 840, endMin: 960 };
const WORKSHOP = { kind: 'venueTba', module: 'PC1101', day: 5, arriveByMin: 840 };
const GYM = { day: 2, arriveByMin: 1080, endMin: 1140, to: 'UTOWN', label: 'Gym', venue: '' };
const FOUR = { trips: [LECTURE, LAB], unresolved: [SEMINAR], listOnly: [TUTORIAL], term: TERM };

const profile = (more) => ({ ...structuredClone(DEFAULT_PROFILE), ...more });
const summary = (more, { h12 = false, lang = 'en' } = {}) => withLang(lang, () => savedClasses(profile(more), h12));
const kinds = (lessons) => lessons.groups.map((g) => `${g.kind} ${g.count}`);
const total = (lessons) => lessons.groups.reduce((n, g) => n + g.count, 0);

async function rider(saved) {
  installGlobals();
  const env = { ...makeEnv(), DB: makeD1() };
  const cookie = await cookieFor(env);
  const id = await userOf(env, cookie);
  if (saved)
    env.DB._db
      .prepare('INSERT INTO profiles VALUES (?, ?, 1) ON CONFLICT(user_id) DO UPDATE SET json = excluded.json')
      .run(id, JSON.stringify(profile(saved)));
  const plain = async (method, query = '', body, headers = {}) => {
    const res = await send(env, `/api/me/profile${query}`, { method, cookie, body, headers });
    const text = await res.text();
    return {
      status: res.status,
      etag: res.headers.get('etag'),
      language: res.headers.get('content-language'),
      text,
      body: JSON.parse(text),
    };
  };
  const ask = (method, query = '', ...more) => plain(method, `?lessons=1${query}`, ...more);
  const stored = () => JSON.parse(env.DB._db.prepare('SELECT json FROM profiles WHERE user_id = ?').get(id).json);
  return { env, plain, ask, stored };
}

test('the four classes in the review are two campus trips, one that needs a stop and one online', () => {
  assert.deepEqual(summary(FOUR), {
    title: '4 classes in Sem 1 2026/27',
    groups: [
      { kind: 'campus', count: 2, title: '2 campus trips', text: 'CS1010S at COM 3 · MA2001 at BIZ 2', classes: [] },
      {
        kind: 'needsStop',
        count: 1,
        title: '1 class needs a stop',
        text: null,
        classes: [
          {
            name: 'GEA1000',
            when: 'Thu 11:00–13:00',
            where: 'E-Hybrid_B',
            weeks: 'Weeks 3–5, 7',
            choose: {
              label: 'Choose a stop',
              lesson: { module: 'GEA1000', venue: 'E-Hybrid_B', day: THU, arriveByMin: 660, endMin: 780 },
            },
          },
        ],
      },
      {
        kind: 'online',
        count: 1,
        title: '1 class online',
        text: 'No trip needed',
        classes: [{ name: 'CS1010S', when: 'Tue 14:00–16:00', where: 'Online' }],
      },
    ],
  });
});

test('every class the import saved is counted once, and none added by hand', () => {
  const all = summary({
    ...FOUR,
    unresolved: [SEMINAR, { ...SEMINAR, day: 1, skipped: true }],
    listOnly: [TUTORIAL, WORKSHOP],
    manual: [GYM],
  });
  assert.deepEqual(kinds(all), ['campus 2', 'needsStop 1', 'online 1', 'venueTba 1', 'skipped 1']);
  assert.deepEqual([all.title, total(all)], ['6 classes in Sem 1 2026/27', 6]);
  const [venueTba, skipped] = all.groups.slice(3);
  assert.deepEqual(
    [venueTba.title, venueTba.text, venueTba.classes],
    ['1 class with venue TBA', 'Import again when NUSMods has the venue', [{ name: 'PC1101', when: 'Fri 14:00', where: 'Venue TBA' }]],
  );
  assert.deepEqual([skipped.title, skipped.text, skipped.classes[0].choose], ['1 class skipped', 'GEA1000', undefined]);
  const twice = summary({ trips: [LAB, { ...LAB, weeks: [1] }], term: TERM });
  assert.deepEqual([twice.title, kinds(twice), twice.groups[0].text], ['2 classes in Sem 1 2026/27', ['campus 2'], 'CS1010S at COM 3']);
});

test('a timetable with nothing imported has no summary', () => {
  assert.equal(summary({}), null);
  assert.equal(summary({ manual: [GYM] }), null);
  assert.equal(summary({ listOnly: [TUTORIAL] }).title, '1 class');
});

test('thirty trips are named by three and a number, and the number is right', () => {
  const trips = Array.from({ length: 30 }, (_, i) => ({ ...LAB, arriveByMin: 480 + i, label: `MOD${1000 + Math.floor(i / 3)} @ COM3` }));
  const [campus] = summary({ trips, term: TERM }).groups;
  assert.equal(campus.text, 'MOD1000 at COM 3 · MOD1001 at COM 3 · MOD1002 at COM 3 and 21 more');
  assert.equal(summary({ trips: trips.slice(0, 9) }).groups[0].text, 'MOD1000 at COM 3 · MOD1001 at COM 3 · MOD1002 at COM 3');
});

test('different modules are named before a second stop of one of them', () => {
  const lab = [LAB, { ...LAB, day: 2, to: 'LT27', venue: 'LT27' }, { ...LAB, day: 4, to: 'UTOWN', venue: 'UTOWN' }];
  const text = (trips) => summary({ trips }).groups[0].text;
  assert.equal(text([...lab, LECTURE]), 'CS1010S at COM 3 · MA2001 at BIZ 2 · CS1010S at LT 27 and 1 more');
  assert.equal(text(lab), 'CS1010S at COM 3 · CS1010S at LT 27 · CS1010S at UTown');
});

test('classes come in the order of the week, from Monday', () => {
  const listOnly = [0, 6, 3, 1].map((day) => ({ ...TUTORIAL, day }));
  assert.deepEqual(
    summary({ listOnly: [...listOnly, { ...TUTORIAL, day: 1, arriveByMin: 600 }] }).groups[0].classes.map((c) => c.when),
    ['Mon 10:00–16:00', 'Mon 14:00–16:00', 'Wed 14:00–16:00', 'Sat 14:00–16:00', 'Sun 14:00–16:00'],
  );
});

test('teaching weeks are said only when they are not every week', () => {
  const full = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
  const dates = { start: '2026-08-12', end: '2026-11-18' };
  const cases = [
    [undefined, null, null],
    [full, null, null],
    [[], null, null],
    [[7], 'Week 7', '第 7 周'],
    [[5, 1, 2, 3, 3], 'Weeks 1–3, 5', '第 1–3、5 周'],
    [dates, '12 Aug–18 Nov', '8 月 12 日至 11 月 18 日'],
    [{ start: '2026-09-02', end: '2026-09-02' }, '2 Sep', '9 月 2 日'],
    [{ ...dates, weekInterval: 2 }, 'Some weeks', '部分周次'],
    [{ ...dates, weeks: [1, 4] }, 'Some weeks', '部分周次'],
    [{ anyOf: [[1], dates] }, 'Some weeks', '部分周次'],
    [{ anyOf: [[1], null] }, null, null],
  ];
  for (const [weeks, en, zh] of cases)
    assert.deepEqual([withLang('en', () => weeksText(weeks)), withLang('zh', () => weeksText(weeks))], [en, zh], JSON.stringify(weeks));
});

test('the summary in Chinese, and on the rider’s clock', () => {
  const zh = summary({ ...FOUR, listOnly: [TUTORIAL, WORKSHOP] }, { lang: 'zh' });
  assert.equal(zh.title, '2026/27 第 1 学期共 5 节课');
  assert.deepEqual(
    zh.groups.map((g) => [g.title, g.text]),
    [
      ['2 个校园行程', 'CS1010S 在 COM 3 · MA2001 在 BIZ 2'],
      ['1 节课需要选择车站', null],
      ['1 节线上课', '无需出行'],
      ['1 节课地点待定', 'NUSMods 公布地点后请重新导入'],
    ],
  );
  assert.equal(zh.groups[1].classes[0].when, '周四 11:00–13:00');
  assert.equal(summary(FOUR, { h12: true }).groups[1].classes[0].when, 'Thu 11:00\u00a0AM–1:00\u00a0PM');
  assert.equal(summary({ ...FOUR, clock: '24' }, { h12: true }).groups[1].classes[0].when, 'Thu 11:00–13:00');
});

test('choosing a stop moves the class into campus trips in the reply to that save, and the summary is never stored', async () => {
  const { ask, stored } = await rider(FOUR);
  const { body: before } = await ask('GET');
  assert.deepEqual(kinds(before.lessons), ['campus 2', 'needsStop 1', 'online 1']);
  const { weeks } = SEMINAR;
  const placed = { day: THU, arriveByMin: 660, endMin: 780, weeks, to: 'UTOWN', label: 'GEA1000 @ E-Hybrid_B', venue: 'E-Hybrid_B' };
  const forged = { title: 'Mine', groups: [] };
  const after = await ask('PUT', '', { ...before, trips: [...before.trips, placed], unresolved: [], lessons: forged });
  assert.deepEqual(
    [after.status, kinds(after.body.lessons), after.body.lessons.title],
    [200, ['campus 3', 'online 1'], '4 classes in Sem 1 2026/27'],
  );
  assert.match(after.body.lessons.groups[0].text, /GEA1000 at UTown$/);
  assert.equal('lessons' in stored(), false);
});

test('a save that changes the language or the clock answers in the new one, back to the request’s own too', async () => {
  const { ask } = await rider({ ...FOUR, lang: 'zh' });
  const { body } = await ask('GET');
  assert.equal(body.lessons.groups[0].title, '2 个校园行程');
  const auto = await ask('PUT', '&h12=1', { ...body, lang: 'auto' }, { 'accept-language': 'en-SG' });
  assert.deepEqual([auto.language, auto.body.lessons.groups[0].title], ['en', '2 campus trips']);
  assert.equal(auto.body.lessons.groups[1].classes[0].when, 'Thu 11:00\u00a0AM–1:00\u00a0PM');
  const zh = await ask('PUT', '&h12=1', { ...auto.body, lang: 'zh', clock: '24' });
  assert.deepEqual([zh.language, zh.body.lessons.groups[1].classes[0].when], ['zh-Hans', '周四 11:00–13:00']);
});

test('the version of a profile depends on neither language nor clock', async () => {
  const { ask } = await rider(FOUR);
  const plain = await ask('GET');
  const other = await ask('GET', '&h12=1&lang=zh');
  const when = ({ body }) => body.lessons.groups[1].classes[0].when;
  assert.deepEqual([when(plain), when(other)], ['Thu 11:00–13:00', '周四 上午\u00a011:00–下午\u00a01:00']);
  assert.equal(other.etag, plain.etag);
  const saved = await ask('PUT', '', { ...other.body, gapHours: 3 }, { 'if-match': plain.etag });
  assert.equal(saved.status, 200);
});

test('without lessons=1 a profile comes as it did before there was a summary, in the same words and language', async () => {
  const saved = { ...FOUR, trips: [LAB, LECTURE], lang: 'zh' };
  const { env, plain, stored } = await rider(saved);
  const read = await plain('GET', '?h12=1');
  assert.equal(read.text, JSON.stringify(profileReply(profile(saved))));
  assert.equal((await plain('GET', '?lessons=0')).text, read.text);
  const put = await plain('PUT', '?h12=1', { ...read.body, lang: 'auto' }, { 'accept-language': 'en-SG' });
  assert.deepEqual([put.status, put.language], [200, 'zh-Hans']);
  assert.equal(put.text, JSON.stringify(profileReply(stored())));
  for (const path of ['/api/auth/anon', '/api/auth/anon/web']) {
    const made = async (query) => (await (await send(env, path + query, { method: 'POST', body: {} })).json()).profile;
    assert.deepEqual([await made(''), (await made('?lessons=1')).lessons], [profileReply(DEFAULT_PROFILE), null], path);
  }
});

test('a damaged profile is still read, with the summary that can be made of it or none', async () => {
  const { venue: _, ...noVenue } = LAB;
  const GONE = { ...LAB, to: 'GONE' };
  const cases = [
    [{ trips: [noVenue, GONE], term: TERM }, '1 class in Sem 1 2026/27'],
    [{ trips: [LAB], term: { acadYear: 2026 } }, '1 class'],
    [{ trips: [LAB], term: 'Sem 1' }, '1 class'],
    [{ trips: [{ ...LAB, day: 'Monday' }, GONE], term: TERM }, '1 class in Sem 1 2026/27'],
    [{ trips: [LAB, GONE], listOnly: [{ ...TUTORIAL, weeks: 'all' }, TUTORIAL] }, '2 classes'],
  ];
  for (const [damaged, title] of cases) {
    const { ask } = await rider(damaged);
    const { status, body } = await ask('GET');
    assert.deepEqual([status, body.lessons?.title], [200, title], JSON.stringify(damaged));
  }
});

test('a summary that cannot be made is null, and the profile still comes', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const { ask } = await rider({ trips: [{ ...LAB, chosenStop: true, venue: 5 }, LECTURE, { ...LAB, to: 'GONE' }] });
  const { status, body } = await ask('GET');
  assert.deepEqual([status, body.lessons, body.trips.length], [200, null, 2]);
  assert.match(logged.mock.calls[0].arguments[0], /^class summary failed/);
});
