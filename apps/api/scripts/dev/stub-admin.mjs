import { COL } from '../../src/analytics-rows.ts';

const DAY = 86_400_000;

function rand(seed) {
  let h = 2166136261;
  for (const c of String(seed)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

const days = (nowMs, n) =>
  Array.from({ length: n }, (_, i) => new Date(nowMs + 8 * 3_600_000 - (n - 1 - i) * DAY).toISOString().slice(0, 10));
const weekday = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
const busy = (d) => ([0, 6].includes(weekday(d)) ? 0.45 : 1);

const KEYS = [
  ['demo-key-0', 'demo-0', 'Home Assistant', true],
  ['demo-key-1', 'demo-3', 'Telegram bot', true],
  ['demo-key-2', 'demo-3', 'Laptop script', true],
  ['demo-key-3', 'demo-8', 'Shortcut', true],
  ['demo-key-4', 'demo-11', 'Old test', false],
];

const VERSIONS = ['android/3.5.0', 'android/3.4.3', 'android/3.4.2', 'mac/3.5.0', 'mac/3.4.3', 'android/3.5.1-beta.1'];

export function fakeAeRows(q, nowMs) {
  const ago = (h) => new Date(nowMs - h * 3_600_000).toISOString().replace('T', ' ').slice(0, 19);
  const is = (kind) => q.includes(`${COL[kind].kind} = '${kind}'`);
  if (q.includes(`${COL.answer.kind} IN ('answer', 'error')`)) {
    return days(nowMs, 15).flatMap((day) => {
      const n = Math.round((1800 + rand(day) * 900) * busy(day));
      return [
        { day, kind: 'answer', n },
        { day, kind: 'error', n: Math.round(n * (0.004 + rand(`e${day}`) * 0.012)) },
        { day, kind: 'background', n: Math.round(rand(`b${day}`) * 40) },
      ];
    });
  }
  if (is('next')) return [{ p50: 640, p95: 1870, n: 3_412 }];
  if (q.includes(`${COL.answer.quality} AS quality`)) {
    return [
      { quality: 'live', n: 11_842 },
      { quality: 'scheduled', n: 2_315 },
      { quality: 'ended', n: 904 },
      { quality: 'stale', n: 211 },
      { quality: 'unknown', n: 37 },
    ];
  }
  if (q.includes(`${COL.error.route} AS route`)) {
    const rows = [
      { route: '/api/me/next', n: 81 },
      { route: '/api/buses', n: 34 },
      { route: '/api/arrivals', n: 22 },
      { route: 'cron usage', n: 6 },
      { route: '/api/campus', n: 3 },
    ];
    const cron = !q.includes(`NOT startsWith(${COL.error.route}, 'cron ')`);
    return rows.filter((r) => r.route.startsWith('cron ') === cron);
  }
  if (is('timelapse')) {
    const recorded = days(nowMs, 14).filter((day) => [3, 6].includes(weekday(day)));
    return recorded.flatMap((day) => {
      const polls = Math.round(15_000 + rand(`t${day}`) * 2000);
      const err = Math.round(polls * rand(`te${day}`) * 0.01);
      return [
        { day, outcome: 'upstream', n: Math.round(polls * 0.38) },
        { day, outcome: 'hit', n: Math.round(polls * 0.6) },
        { day, outcome: 'error', n: err },
        { day, outcome: 'retry', n: Math.round(err / 3) },
        { day, outcome: 'stale', n: Math.round(err / 2) },
        { day, outcome: 'failed', n: Math.round(err / 4) },
        { day, outcome: 'skipped', n: rand(`ts${day}`) > 0.85 ? 120 : 0 },
      ];
    });
  }
  if (is('active')) {
    return days(nowMs - DAY, 30).flatMap((day, i) => {
      const growth = 0.7 + i / 100;
      const d1 = Math.round((160 + rand(`a${day}`) * 60) * busy(day) * growth);
      const row = (scope, name, share) => ({
        day,
        scope,
        name,
        d1: Math.round(d1 * share),
        d7: Math.round(d1 * share * 2.6),
        d30: Math.round(d1 * share * 4.1),
      });
      return [
        row('all', 'all', 1),
        row('app', 'android', 0.58),
        row('app', 'web', 0.24),
        row('app', 'mac', 0.12),
        row('app', 'api', 0.06),
        ...VERSIONS.map((v, j) => row('version', v, [0.42, 0.12, 0.04, 0.09, 0.03, 0.02][j])),
      ];
    });
  }
  if (is('apperror') && !q.includes(`${COL.apperror.os} AS os`)) {
    return [
      {
        fingerprint: 'a1f3',
        platform: 'android',
        type: 'java.lang.IllegalStateException',
        message: 'Flow invariant is violated: emission from another coroutine',
        stack:
          'java.lang.IllegalStateException: Flow invariant is violated\n  at kotlinx.coroutines.flow.internal.SafeCollector.checkContext(SafeCollector.kt:85)\n  at sh.rcn.terminus.ui.MapScreenKt$MapScreen$1.invokeSuspend(MapScreen.kt:212)',
        n: 14,
        fatal: 9,
        last: ago(2),
      },
      {
        fingerprint: 'b7c2',
        platform: 'web',
        type: 'TypeError',
        message: "Cannot read properties of undefined (reading 'stops')",
        stack:
          "TypeError: Cannot read properties of undefined (reading 'stops')\n  at Board (/app/board.js:88:21)\n  at renderComponent (/vendor/preact-10.29.8/preact.mjs:1:7120)",
        n: 6,
        fatal: 0,
        last: ago(20),
      },
      {
        fingerprint: 'c9d0',
        platform: 'mac',
        type: 'DecodingError',
        message: 'keyNotFound(stretch)',
        stack: 'Terminus.Api.decode(_:) Api.swift:140\nTerminus.AppModel.refresh() AppModel.swift:301',
        n: 2,
        fatal: 0,
        last: ago(70),
      },
    ];
  }
  if (q.includes(`${COL.apperror.os} AS os`)) {
    return [
      { fingerprint: 'a1f3', version: '3.5.0', os: 'Android 15', n: 9 },
      { fingerprint: 'a1f3', version: '3.4.3', os: 'Android 14', n: 5 },
      { fingerprint: 'b7c2', version: 'web', os: 'Safari 26', n: 4 },
      { fingerprint: 'b7c2', version: 'web', os: 'Chrome 140', n: 2 },
      { fingerprint: 'c9d0', version: '3.4.3', os: 'macOS 26.1', n: 2 },
    ];
  }
  return null;
}

export async function seedAdmin({ db, kv, nowMs }) {
  await kv.put(
    'monitor:upstream',
    JSON.stringify({ up: true, since: nowMs - 2.3 * DAY, reason: null, checkedAt: nowMs - 6 * 60_000, failures: 0, oks: 40 }),
  );
  await kv.put(
    'monitor:incidents',
    JSON.stringify([
      { start: nowMs - 2.4 * DAY, end: nowMs - 2.3 * DAY, cause: 'version' },
      { start: nowMs - 6.1 * DAY, end: nowMs - 6.08 * DAY, cause: 'feed' },
      { start: nowMs - 12 * DAY, end: nowMs - 11.9 * DAY, cause: 'feed' },
    ]),
  );
  const users = db._db.prepare('INSERT INTO users (id, email, created, last_seen) VALUES (?, ?, ?, ?)');
  const sessions = db._db.prepare(
    'INSERT INTO sessions (token_hash, user_id, kind, created, last_seen, platform, client) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const platforms = ['android', 'android', 'android', 'mac', 'web', 'android', 'ios'];
  for (let i = 0; i < 240; i++) {
    const id = `demo-${i}`;
    const created = nowMs - Math.floor(rand(`c${i}`) ** 1.4 * 60 * DAY);
    const app = rand(`v${i}`) < 0.7;
    const withEmail = !app || rand(`m${i}`) < 0.35;
    users.run(id, withEmail ? `demo${i}@u.nus.edu` : null, created, created);
    const seen = nowMs - Math.floor(rand(`s${i}`) ** 2 * 20 * DAY);
    const platform = platforms[i % platforms.length];
    if (platform === 'web') sessions.run(`demo-web-${i}`, id, 'web', created, seen, null, null);
    else {
      const client = platform === 'ios' ? null : (VERSIONS.filter((v) => v.startsWith(platform))[i % 2] ?? null);
      sessions.run(`demo-dev-${i}`, id, 'device', created, seen, platform, client);
    }
  }
  const keys = db._db.prepare('INSERT INTO api_keys (id, user_id, key_hash, name, hint, created, last_used) VALUES (?, ?, ?, ?, ?, ?, ?)');
  KEYS.forEach(([id, user, name, used], i) =>
    keys.run(id, user, `demo-hash-${i}`, name, `x${i}k${i}`, nowMs - (20 + i * 9) * DAY, used ? nowMs - (i + 1) * 4 * 60_000 : null),
  );
  const feedback = db._db.prepare(
    'INSERT INTO feedback (id, user_id, created, kind, note, platform, app_version, context, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const answer = (label, stop, quality) => JSON.stringify({ label, stop: { code: stop, name: stop }, quality });
  const reports = [
    ['wrong', 'Waited 10 minutes at COM3, D2 never showed up.', 'android', '3.5.0', answer('D2 in 3 min', 'COM3', 'live'), 'never-came'],
    ['wrong', '', 'web', null, answer('A1 in 6 min', 'Kent Ridge MRT', 'scheduled'), 'times-off'],
    ['other', 'Love the widget! Could it show two buses?', 'android', '3.4.3', null, null],
    ['wrong', 'From E4 I always walk to Kent Vale, not Opp. YIH.', 'mac', '3.5.0', answer('D2 in 5 min', 'Opp YIH', 'live'), 'wrong-stop'],
    [
      'wrong',
      'The walk to UTown takes far more than 4 minutes in the rain.',
      'web',
      null,
      answer('Walk 4 min', 'UTown', 'live'),
      'walk-longer',
    ],
    ['wrong', 'My CS2103 tutorial moved to Friday.', 'android', '3.5.0', answer('Leave in 12 min', 'PGP', 'live'), 'wrong-class'],
  ];
  reports.forEach(([kind, note, platform, version, context, reason], i) =>
    feedback.run(`fb-${i}`, `demo-${i * 7}`, nowMs - i * 0.7 * DAY - 3_600_000, kind, note, platform, version, context, reason),
  );
}
