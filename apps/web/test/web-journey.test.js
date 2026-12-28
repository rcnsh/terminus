import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { useLang, web } from './_web.mjs';

const J = await web('account/journey.js');
const { asTrusted } = await web('account/freshness.js');
const { setClockPref, t } = await web('account/dom.js');
setClockPref('24');

const ANSWERS = new URL('../../../fixtures/answers/', import.meta.url);
function answers() {
  const out = [];
  for (const [lang, dir] of [
    ['en', ANSWERS],
    ['zh', new URL('zh/', ANSWERS)],
  ]) {
    for (const f of fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort()) {
      const a = JSON.parse(fs.readFileSync(new URL(f, dir), 'utf8'));
      if (a.card?.journey) out.push([lang, f, a]);
    }
  }
  return out;
}

const LINES = {
  title: (a, j) => J.to(a, j),
  walkText: (a, j) => J.walkText(j),
  walkEndText: (a, j) => J.walkEndText(j),
  rideText: (a, j) => J.rideText(j),
  arriveText: (a, j) => J.arrive(j),
  arriveWhere: (a, j) => J.arriveWhere(j),
  backupText: (a, j) => J.backup(a, j),
};

const android = {
  secondsToLeave(a, j, now) {
    if (a.card.phase === 'waiting') return null;
    const at = a.leave?.at ? Date.parse(a.leave.at) : null;
    if (at == null || j.leave == null || now >= at) return null;
    return Math.trunc((at - now) / 1000);
  },
  countdown: (left, min, minS, s) =>
    left >= 120 ? t(min, Math.trunc((left + 30) / 60)) : left >= 60 ? t(minS, Math.trunc(left / 60), left % 60) : t(s, Math.max(1, left)),
  leaveIn(a, j, now) {
    if (a.card.phase === 'waiting') return a.card.leaveBy ?? t('Leave now');
    const left = android.secondsToLeave(a, j, now);
    return left == null ? t('Leave now') : android.countdown(left, 'Leave in {0} min', 'Leave in {0} min {1} s', 'Leave in {0} s');
  },
  leaveTime(a, j, now) {
    const left = android.secondsToLeave(a, j, now);
    return left == null ? null : android.countdown(left, '{0} min', '{0} min {1} s', '{0} s');
  },
  by(a, j, now) {
    if (a.card.phase === 'waiting' || !a.leave?.at || now >= Date.parse(a.leave.at)) return null;
    return j.byText ?? (j.leave ? t('by {0}', j.leave) : null);
  },
  busIn(j, now) {
    if (!j.boardAt) return null;
    const left = Math.trunc((Date.parse(j.boardAt) - now) / 1000);
    if (left <= 0) return null;
    return left >= 120
      ? t('in {0} min', Math.trunc((left + 30) / 60))
      : left >= 60
        ? t('in {0} min {1} s', Math.trunc(left / 60), left % 60)
        : t('in {0} s', left);
  },
};

const OFFSETS_S = [-3_600, -601, -150, -149.5, -121, -120, -119.9, -90, -61, -60, -59.5, -30, -1, -0.4, 0, 0.5, 60, 600];

test('there are shared answers with a journey in both languages', () => {
  const all = answers();
  assert.ok(all.filter(([l]) => l === 'en').length >= 5);
  assert.ok(all.filter(([l]) => l === 'zh').length >= 5);
});

test('the countdowns read as the Android app reads them, on every shared answer, in English and Chinese', () => {
  for (const [lang, name, a] of answers()) {
    useLang(lang);
    const j = a.card.journey;
    const mark = Date.parse(a.leave?.at ?? j.boardAt ?? a.asOf);
    for (const s of OFFSETS_S) {
      const now = mark + s * 1000;
      const at = `${lang}/${name} at ${s} s`;
      assert.equal(J.secondsToLeave(a, j, now), android.secondsToLeave(a, j, now), at);
      assert.equal(J.leaveIn(a, j, now), android.leaveIn(a, j, now), at);
      assert.equal(J.leaveTime(a, j, now), android.leaveTime(a, j, now), at);
      assert.equal(J.by(a, j, now), android.by(a, j, now), at);
      assert.equal(J.busIn(j, now), android.busIn(j, now), at);
      const time = J.leaveTime(a, j, now);
      if (time !== null) assert.ok(J.leaveIn(a, j, now).includes(time), `${at}: "${time}" in "${J.leaveIn(a, j, now)}"`);
    }
  }
});

test("every line the server sent is shown as it is, even when it's nothing", () => {
  for (const [lang, name, a] of answers()) {
    useLang(lang);
    const j = a.card.journey;
    for (const [key, show] of Object.entries(LINES)) {
      if (j[key] === undefined) continue;
      assert.equal(show(a, j), j[key], `${lang}/${name} ${key}`);
    }
    if (j.byText !== undefined && a.leave?.at)
      assert.equal(J.by(a, j, Date.parse(a.leave.at) - 60_000), j.byText, `${lang}/${name} byText`);
  }
});

test("the livery (drawn before sign-in, with no /api/campus to ask) has the API's colours", async () => {
  const { LIVERY } = await web('account/livery.js');
  const { ROUTE_COLORS } = await import('../../api/src/map/campus.ts');
  assert.deepEqual(Object.fromEntries(LIVERY), ROUTE_COLORS);
});

test('the road line: an estimate is about 1 min in its last minute, never "arriving", which would pass for a bus at the stop', () => {
  useLang('en');
  assert.equal(J.roadWords({ live: false }, 30, 'COM3'), 'reaches COM3 in about 1 min');
  assert.equal(J.roadWords({ live: true }, 30, 'COM3'), 'arriving at COM3');
  assert.equal(J.roadWords({ live: true }, 44, 'COM3'), 'arriving at COM3');
  assert.equal(J.roadWords({ live: true }, 45, 'COM3'), 'reaches COM3 in 1 min', 'from the same second as the board and the apps');
  assert.equal(J.roadWords({ live: false }, 240, 'COM3'), 'reaches COM3 in about 4 min');
  assert.equal(J.roadWords({ live: true }, 240, 'COM3'), 'reaches COM3 in 4 min');
  assert.equal(J.roadWords({ live: true }, 0, 'COM3'), 'from COM3');
});

const answer = (name) => JSON.parse(fs.readFileSync(new URL(`${name}.json`, ANSWERS), 'utf8'));
const failed = (a) => ({ ...a, refreshFailed: true });

test('after a failed refresh the spoken card says a live bus roughly, in both languages', () => {
  const at = Date.parse('2026-08-27T01:05:30Z');
  useLang('en');
  assert.match(J.spokenJourney(answer('class-late'), at), /R2 from PGP 09:06\b/);
  assert.match(J.spokenJourney(failed(answer('class-late')), at), /R2 from PGP ~09:06\b.*Arrive ~09:15 · ~11 min late/);
  useLang('zh');
  assert.match(J.spokenJourney(failed(answer('zh/class-late')), at), /约 09:06.*约 09:15 到达/);
  useLang('en');
});

test('a failed refresh changes nothing on a walk or an estimate, spoken or drawn', () => {
  for (const [lang, name, a] of answers()) {
    if (a.card.journey.live) continue;
    useLang(lang);
    assert.equal(J.spokenJourney(failed(a), Date.parse(a.asOf)), J.spokenJourney(a, Date.parse(a.asOf)), `${lang}/${name}`);
  }
  useLang('en');
});

test('after a failed refresh every time that came from the live feed is rough, worded as the server words an estimate', () => {
  const texts = ({ card: { leaveBy, journey: j } }) => [
    leaveBy,
    j.byText,
    j.leave,
    j.bus.board,
    j.change?.bus.board,
    j.arrive,
    j.arriveText,
    j.backupText,
  ];
  const cases = [
    [
      'en',
      'change-class',
      [
        'Leave by ~09:17',
        'by ~09:17',
        '~09:17',
        '~09:23',
        '~09:42',
        '~09:55',
        'Arrive ~09:55 · 4 min early',
        'Or go now: R2 at ~09:06 from PGP',
      ],
    ],
    [
      'zh',
      'zh/change-class',
      [
        '约 09:17 前出发',
        '约 09:17 前出发',
        '约 09:17',
        '约 09:23',
        '约 09:42',
        '约 09:55',
        '约 09:55 到达 · 早到 4 分钟',
        '或现在走：在 PGP 搭约 09:06 的 R2',
      ],
    ],
    ['en', 'last-bus-warning', ['D2 at ~22:44', null, '~22:44', '~22:44', undefined, '~22:53', 'Arrive ~22:53', null]],
    [
      'en',
      'heat-bus',
      ['Leave by ~09:09', 'by ~09:09', '~09:09', '~09:14', undefined, '~09:15', 'Arrive ~09:15', 'Or A1 at ~09:10 from PGP'],
    ],
  ];
  for (const [lang, name, expected] of cases) {
    useLang(lang);
    const a = answer(name);
    const before = structuredClone(a);
    assert.deepEqual(texts(asTrusted(failed(a))), expected, name);
    assert.deepEqual(a, before, 'the answer itself is left as it came');
    assert.equal(asTrusted(a), a, 'and shown as it came until a refresh fails');
  }
  useLang('en');
});
