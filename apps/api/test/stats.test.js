import test from 'node:test';
import assert from 'node:assert/strict';

import { makeAnalytics, makeEnv, makeKV, named } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import { countActive, recordActive } from '../src/ops/usage.ts';
import { fingerprintOf, scrub, scrubStack } from '../src/ops/apperrors.ts';
import { collecting } from '../src/ops/collect.ts';
import { adminStats, undismissed } from '../src/ops/admin.ts';
import { countSettings, readSettings, recordSettings, settingsOf } from '../src/ops/settings.ts';
import { API_VERSION } from '../src/openapi.ts';
import { hashToken } from '../src/accounts/accounts.ts';
import { send } from './_caller.mjs';

const DAY = 86_400_000;

test('every collector is off until the operator turns it on, and only the operator can', async () => {
  const env = { ...makeEnv(), HEALTH_TOKEN: 'op' };
  for (const name of ['active', 'errors', 'settings', 'keys', 'timing'])
    assert.equal(await collecting(env, name), false, `${name} starts off`);
  assert.equal(
    (await send(env, '/api/admin/collect', { method: 'POST', body: { name: 'errors', on: true } })).status,
    404,
    'no token, no switch',
  );
  assert.equal(await collecting(env, 'errors'), false);
  const res = await send(env, '/api/admin/collect', {
    method: 'POST',
    body: { name: 'errors', on: true },
    headers: { 'x-health-token': 'op' },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    active: false,
    errors: true,
    settings: false,
    keys: false,
    timing: false,
  });
  assert.equal(await collecting(env, 'errors'), true);
  assert.equal(
    (await send(env, '/api/admin/collect', { method: 'POST', body: { name: 'errors', on: 'yes' }, headers: { 'x-health-token': 'op' } }))
      .status,
    400,
  );
  assert.equal(
    await collecting(
      {
        KV: {
          get: async () => {
            throw new Error('down');
          },
        },
      },
      'errors',
    ),
    false,
  );
});

test('a crash report loses what could say who or where, and keeps what says what broke', () => {
  const text = [
    'GET https://terminus.run/api/me/next?lat=1.29661&lon=103.77628#x failed',
    'for you@u.nus.edu at /Users/jacob/dev/terminus and C:\\Users\\Jacob\\app',
    'token a1b2c3d4e5f6a7b8c9d0e1f2 code 123456',
    'at sh.rcn.terminus.ui.ComposableSingletonsMainScreenKt.lambda$1(MainScreen.kt:42)',
  ].join('\n');
  const out = scrub(text);
  assert.ok(!out.includes('lat='), 'no query');
  assert.ok(!out.includes('103.77628') && !out.includes('1.29661'), 'no coordinates');
  assert.ok(!out.includes('you@u.nus.edu'), 'no email');
  assert.ok(!out.includes('jacob') && !out.includes('Jacob'), 'no home folder name');
  assert.ok(!out.includes('a1b2c3d4e5f6a7b8c9d0e1f2') && !out.includes('123456'), 'no tokens or long numbers');
  assert.match(out, /https:\/\/terminus\.run\/api\/me\/next failed/, 'the address without its query');
  assert.match(out, /ComposableSingletonsMainScreenKt\.lambda\$1\(MainScreen\.kt:42\)/, 'a long class name is not a token');
});

test('a stack frame keeps its offset, which is what symbolicates it', () => {
  const frame = '7   Terminus   0x00000001002244b1 Terminus + 1234567';
  assert.equal(scrubStack(frame), frame);
  assert.equal(scrubStack('call + 6591234567'), 'call + <number>', 'a long number elsewhere still goes');
  assert.equal(scrub('call me on + 6591234567'), 'call me on + <number>', 'and always from a message');
});

test('a crash report loses the addresses in it, and keeps times, symbols and versions', () => {
  for (const [said, kept] of [
    ['Failed to connect to /104.21.5.9:443', 'Failed to connect to /<ip>:443'],
    ['no route to 192.168.1.23.', 'no route to <ip>.'],
    ['https://10.0.0.1/api/me?x=1', 'https://<ip>/api/me'],
    ['connect to [2404:6800:4003:c00::64]:443', 'connect to [<ip>]:443'],
    ['terminus.run/2606:4700:3030:0:0:0:6815:509 (port 443)', 'terminus.run/<ip> (port 443)'],
    ['from /2404:6800:4003:c00:0:0:0:64:50412', 'from /<ip>'],
    ['host:2404:6800::1 is down', 'host:<ip> is down'],
    ['fe80::1c2d:3e4f%en0 and ::1', '<ip>%en0 and <ip>'],
    ['via ::ffff:10.0.0.1', 'via <ip>'],
    ['connect to 2404:6800:4003:c00:0:0:0:64: refused', 'connect to <ip>: refused'],
    ['connect to 2404:6800:4003:c00:0:0:0:64:50412: refused', 'connect to <ip>: refused'],
    ['connect to 2404:6800:4003:c00::64: refused', 'connect to <ip>: refused'],
    ['connect to ::ffff:10.0.0.1: refused', 'connect to <ip>: refused'],
    ['connect to [2404:6800:4003:c00:0:0:0:64]:443: refused', 'connect to [<ip>]:443: refused'],
    ['no route to 2404:6800:4003::', 'no route to <ip>'],
  ])
    assert.equal(scrub(said), kept);
  for (const same of [
    'late at 09:41:07 on 2026-12-28T09:41:07.123+08:00',
    'std::vector<int>::at and a::b::c and ::abort and dead::beef()',
    'cafe::add::face() in Swift.Array::subscript',
    'terminus 3.12.2 on 26.1, build 1.2.3.4.5, 999.1.2.3',
    'app.js:10:5 and main.kt:42',
    'at 09:41:07: std::vector: a::b::c: main.kt:42: late',
    'aa:bb:cc:dd:ee:ff',
  ])
    assert.equal(scrub(same), same);
  const frame = '7   Terminus   0x00000001002244b1 $s8Terminus3FooV::bar + 1234567';
  assert.equal(scrubStack(frame), frame);
});

test('bare frames alike, the message tells two crashes apart', async () => {
  const stack = (t) => `CoreFoundation +0x${t} (0x18f96b8ec)\nlibobjc.A.dylib +0x1e390 (0x18f6e8390)\nTerminus +0x298a94 (0x1004aca94)`;
  const main = await fingerprintOf('ios', 'NSInternalInconsistencyException', 'Call must be made on main thread', stack('c38ec'));
  assert.equal(
    main,
    await fingerprintOf('ios', 'NSInternalInconsistencyException', 'Call must be made on main thread', stack('d38ec')),
    'another OS build',
  );
  assert.notEqual(main, await fingerprintOf('ios', 'NSInternalInconsistencyException', 'Invalid update: 3 sections', stack('c38ec')));
  assert.equal(
    await fingerprintOf('ios', 'NSRangeException', 'index 3 at 0x1f00a', stack('c38ec')),
    await fingerprintOf('ios', 'NSRangeException', 'index 4 at 0x2ab0c', stack('c38ec')),
  );
});

test('the same crash gets the same fingerprint, whatever its line numbers', async () => {
  const a = await fingerprintOf('android', 'java.lang.IllegalStateException', 'x', 'at a.B.c(B.kt:10)\nat a.D.e(D.kt:20)');
  const b = await fingerprintOf('android', 'java.lang.IllegalStateException', 'y', 'at a.B.c(B.kt:11)\nat a.D.e(D.kt:25)');
  const c = await fingerprintOf('android', 'java.lang.IllegalStateException', 'x', 'at a.X.c(X.kt:10)');
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.equal(
    await fingerprintOf('web', 'TypeError', 'index 3', ''),
    await fingerprintOf('web', 'TypeError', 'index 4', ''),
    'no stack: the message without its numbers',
  );
  assert.equal(
    await fingerprintOf('ios', 'EXC_BAD_ACCESS', 'bad pointer 0x7ffee4a1b', ''),
    await fingerprintOf('ios', 'EXC_BAD_ACCESS', 'bad pointer 0x16fdc2f0', ''),
    'nor its addresses',
  );
});

test('POST /api/errors keeps a scrubbed report only while switched on, with no one on it', async () => {
  const ae = makeAnalytics();
  const env = { ...makeEnv(makeKV(), ae), HEALTH_TOKEN: 'op' };
  const report = {
    platform: 'android',
    version: '3.1.0',
    os: 'Android 15',
    type: 'java.lang.IllegalStateException',
    message: 'at 1.29661,103.77628',
    stack: 'at a.B.c(B.kt:10)',
    fatal: true,
  };
  const headers = { cookie: 'terminus_session=abc', authorization: 'Bearer xyz' };
  assert.equal(
    (await send(env, '/api/errors', { method: 'POST', body: report, headers })).status,
    204,
    'a cookie or token sent along looks up no account',
  );
  assert.equal(ae.rows('apperror').length, 0, 'off: answered, and dropped');

  await env.KV.put('config:collect:errors', 'on');
  assert.equal((await send(env, '/api/errors', { method: 'POST', body: report, headers })).status, 204);
  const [row] = ae.rows('apperror');
  const r = named(row);
  assert.deepEqual([r.platform, r.version], ['android', '3.1.0']);
  assert.equal(r.type, 'java.lang.IllegalStateException');
  assert.equal(r.message, 'at <number>,<number>');
  assert.equal(r.os, 'Android 15');
  assert.deepEqual([r.n, r.fatal], [1, 1]);
  assert.ok(!JSON.stringify(row).includes('abc') && !JSON.stringify(row).includes('xyz'));

  await send(env, '/api/errors', { method: 'POST', body: { platform: 'web', version: 'anything', os: 'Chrome 140', type: 'TypeError' } });
  assert.equal(ae.named('apperror')[1].version, API_VERSION, "the website's version is the Worker's");

  for (const bad of [
    { ...report, platform: 'pager' },
    { ...report, version: 'not a version!' },
    { ...report, type: '' },
    { ...report, os: '<script>' },
  ]) {
    assert.equal((await send(env, '/api/errors', { method: 'POST', body: bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal(ae.rows('apperror').length, 2);
});

test('a dismissed crash is hidden until a report comes in after it was dismissed', async () => {
  const env = { ...makeEnv(), HEALTH_TOKEN: 'op' };
  const dismiss = (fingerprint, headers = { 'x-health-token': 'op' }) =>
    send(env, '/api/admin/crashes/dismiss', { method: 'POST', body: { fingerprint }, headers });
  assert.equal((await dismiss('18b32d7aae56', {})).status, 404, 'operator only');
  assert.equal((await dismiss('not one')).status, 400);
  const before = Date.now();
  assert.equal((await dismiss('18b32d7aae56')).status, 204);
  const dismissed = JSON.parse(await env.KV.get('config:crashes:dismissed'));
  assert.ok(dismissed['18b32d7aae56'] >= before);

  const aeTimestampUtc = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
  const crashes = [
    { fingerprint: '18b32d7aae56', last: aeTimestampUtc(before - 60_000) },
    { fingerprint: 'aaaaaaaaaaaa', last: aeTimestampUtc(before - 60_000) },
  ];
  assert.deepEqual(
    undismissed(crashes, dismissed).map((e) => e.fingerprint),
    ['aaaaaaaaaaaa'],
  );
  const again = [{ fingerprint: '18b32d7aae56', last: aeTimestampUtc(before + 60_000) }];
  assert.deepEqual(undismissed(again, dismissed), again, 'reported again since: back');

  await env.KV.put('config:crashes:dismissed', JSON.stringify({ '000000000000': before - 9 * DAY }));
  await dismiss('18b32d7aae56');
  assert.deepEqual(
    Object.keys(JSON.parse(await env.KV.get('config:crashes:dismissed'))),
    ['18b32d7aae56'],
    'a dismissal over a week old goes when the next is written',
  );
});

async function seedSessions(db, now) {
  const user = (id, email) =>
    db
      .prepare('INSERT INTO users (id, email, created, last_seen, via) VALUES (?, ?, ?, ?, ?)')
      .bind(id, email, now - 90 * DAY, now, 'app')
      .run();
  const session = (hash, uid, kind, ago, platform, client) =>
    db
      .prepare(
        'INSERT INTO sessions (token_hash, user_id, kind, name, created, last_seen, expires, platform, client) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(hash, uid, kind, null, now - 90 * DAY, now - ago, null, platform, client)
      .run();
  await user('u1', 'a@u.nus.edu');
  await user('u2', null);
  await user('u3', null);
  await session('s1', 'u1', 'device', 3_600_000, 'android', 'android/3.1.0');
  await session('s2', 'u1', 'web', 3_600_000, null, null);
  await session('s3', 'u2', 'device', 3 * DAY, 'mac', 'mac/3.1.0');
  await session('s4', 'u3', 'device', 20 * DAY, 'android', 'android/3.0.0');
}

test('the active counts: accounts in all and by app, devices by version, nothing per person', async () => {
  const now = Date.UTC(2026, 9, 11, 16, 5);
  const db = makeD1();
  await seedSessions(db, now);
  const rows = await countActive(db, now);
  const of = (scope, name) => rows.find((r) => r.scope === scope && r.name === name);
  assert.deepEqual(of('all', 'all'), { scope: 'all', name: 'all', d1: 1, d7: 2, d30: 3 }, 'u1 on Android and the website is one account');
  assert.deepEqual(of('app', 'android'), { scope: 'app', name: 'android', d1: 1, d7: 1, d30: 2 });
  assert.deepEqual(of('app', 'web'), { scope: 'app', name: 'web', d1: 1, d7: 1, d30: 1 });
  assert.deepEqual(of('app', 'mac'), { scope: 'app', name: 'mac', d1: 0, d7: 1, d30: 1 });
  assert.deepEqual(of('version', 'android/3.0.0'), { scope: 'version', name: 'android/3.0.0', d1: 0, d7: 0, d30: 1 });
  assert.equal(of('app', 'api'), undefined, 'no keys used, no row');
  assert.ok(
    rows.every((r) => Object.keys(r).join() === 'scope,name,d1,d7,d30'),
    'totals only',
  );
});

test('the dashboard lists every paired device’s version by when it was last used, the last 7, 30 and 90 days', async () => {
  const now = Date.UTC(2026, 9, 11, 16, 5);
  const env = { ...makeEnv(), DB: makeD1() };
  await seedSessions(env.DB, now);
  const { clients } = await adminStats(env, now);
  const of = (c) => clients.find((x) => x.client === c);
  assert.deepEqual(of('android/3.1.0'), { client: 'android/3.1.0', n: 1, d30: 1, d90: 1 });
  assert.deepEqual(of('android/3.0.0'), { client: 'android/3.0.0', n: 0, d30: 1, d90: 1 }, 'not seen this week, still counted');
  assert.equal(clients.length, 3, 'devices only, not the website');
});

test('the counts are written once a Singapore day, and not at all while switched off', async () => {
  const now = Date.UTC(2026, 9, 11, 16, 5);
  const ae = makeAnalytics();
  const env = { ...makeEnv(makeKV(), ae), DB: makeD1() };
  await seedSessions(env.DB, now);
  assert.equal(await recordActive(env, now), false, 'off');
  assert.equal(ae.rows('active').length, 0);
  await env.KV.put('config:collect:active', 'on');
  assert.equal(await recordActive(env, now), true);
  const rows = ae.named('active');
  assert.ok(rows.length >= 6);
  assert.ok(
    rows.every((r) => r.day === '2026-10-11'),
    'named after the day that just ended',
  );
  const all = rows.find((r) => r.scope === 'all');
  assert.deepEqual([all.d1, all.d7, all.d30], [1, 2, 3]);
  assert.equal(await recordActive(env, now + 15 * 60_000), false, 'the next run that day writes nothing');
  assert.equal(await recordActive(env, now + DAY), true, 'the next day counts again');
});

test("requests made with an API key are counted against it only while switched on, and the dashboard names the key's owner", async () => {
  const ae = makeAnalytics();
  const db = makeD1();
  const env = { ...makeEnv(makeKV(), ae), DB: db, HEALTH_TOKEN: 'op' };
  const now = Date.now();
  db._db.prepare('INSERT INTO users (id, email, created, last_seen) VALUES (?, ?, ?, ?)').run('u1', 'dev@u.nus.edu', now, now);
  db._db.prepare('INSERT INTO users (id, email, created, last_seen) VALUES (?, ?, ?, ?)').run('u2', null, now, now);
  const insert = db._db.prepare(
    'INSERT INTO api_keys (id, user_id, key_hash, name, hint, created, last_used) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  insert.run('k1', 'u1', await hashToken('tk_one'), 'Bot', '_one', now - DAY, null);
  insert.run('k2', 'u2', await hashToken('tk_two'), 'Script', '_two', now - 2 * DAY, null);
  const ask = (key) => send(env, '/api/campus', { headers: { 'x-api-key': key } });

  assert.equal((await ask('tk_one')).status, 200);
  assert.equal(ae.rows('apikey').length, 0, 'off');
  await send(env, '/api/admin/collect', { method: 'POST', body: { name: 'keys', on: true }, headers: { 'x-health-token': 'op' } });
  assert.equal((await ask('tk_one')).status, 200);
  assert.equal((await send(env, '/api/campus?x=1')).status, 401, 'no key: nothing counted');
  env.RL_PUBLIC = { limit: async () => ({ success: false }) };
  assert.equal((await ask('tk_two')).status, 429);
  assert.deepEqual(ae.named('apikey'), [
    { kind: 'apikey', keyId: 'k1', route: '/api/campus', outcome: 'ok', n: 1 },
    { kind: 'apikey', keyId: 'k2', route: '/api/campus', outcome: 'limited', n: 1 },
  ]);
  assert.deepEqual(
    ae.rows('apikey').map((r) => r.indexes),
    [['k1'], ['k2']],
    'sampled per key',
  );

  db._db.prepare('UPDATE api_keys SET last_used = ? WHERE id = ?').run(now - 60_000, 'k1');
  db._db.prepare('UPDATE api_keys SET last_used = ? WHERE id = ?').run(now - 1000, 'k2');
  const s = await adminStats({ ...env, DB: db }, now + 1000);
  assert.deepEqual(
    s.apiKeys.list.map((k) => [k.id, k.name, k.hint, k.email, k.userId, k.lastUsed !== null]),
    [
      ['k2', 'Script', '_two', null, 'u2', true],
      ['k1', 'Bot', '_one', 'dev@u.nus.edu', 'u1', true],
    ],
    'every key, most lately used first, with its owner',
  );
  assert.equal(s.collect.keys, true);
});

test('the settings: each value counted over the accounts, an older profile at the defaults', () => {
  assert.deepEqual(Object.fromEntries(settingsOf({})), {
    publicBuses: 'off',
    fullBusMargin: 'on',
    preferBus: 'on',
    walkPace: 'normal',
    lang: 'auto',
    clock: 'auto',
    gapHours: '2',
    home: 'none',
    timetable: 'none',
    manualClasses: 'none',
    favourites: 'none',
    usualTimes: 'none',
    pinnedStops: 'none',
  });
  const rows = countSettings([
    { publicBuses: true, walkPace: 'fast', trips: [{}], places: [{ key: 'gym' }] },
    { publicBuses: false, walkPace: 'fast' },
    { walkPace: '<b>', lang: 'zh' },
  ]);
  const of = (setting, value) => rows.find((r) => r.setting === setting && r.value === value)?.n ?? 0;
  assert.equal(of('publicBuses', 'on'), 1);
  assert.equal(of('publicBuses', 'off'), 2);
  assert.equal(of('walkPace', 'fast'), 2);
  assert.equal(of('walkPace', 'normal'), 1, 'a value that isn\u2019t one is the default');
  assert.equal(of('timetable', 'some'), 1);
  assert.equal(of('lang', 'zh'), 1);
  assert.ok(
    rows.every((r) => r.of === 3 && Object.keys(r).join() === 'setting,value,n,of'),
    'totals only',
  );
  assert.ok(
    rows.every((r) => !JSON.stringify(r).includes('gym')),
    "a place's name, a stop or a class never becomes a value",
  );
});

test('the settings are read from the accounts used this month, written once a Singapore day while switched on', async () => {
  const now = Date.UTC(2026, 9, 11, 16, 5);
  const ae = makeAnalytics();
  const env = { ...makeEnv(makeKV(), ae), DB: makeD1() };
  const db = env.DB;
  const user = (id, seen) =>
    db
      .prepare('INSERT INTO users (id, email, created, last_seen, via) VALUES (?, NULL, ?, ?, ?)')
      .bind(id, now - 90 * DAY, now - seen, 'app')
      .run();
  const profile = (id, json) =>
    db.prepare('INSERT INTO profiles (user_id, json, updated) VALUES (?, ?, ?)').bind(id, JSON.stringify(json), now).run();
  await user('u1', DAY);
  await user('u2', 40 * DAY);
  await profile('u1', { publicBuses: true });
  await profile('u2', { publicBuses: true });
  await db
    .prepare(
      'INSERT INTO sessions (token_hash, user_id, kind, name, created, last_seen, expires, platform, client, push_token) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind('s1', 'u1', 'device', null, now - 9 * DAY, now - DAY, null, 'android', 'android/3.6.0', 'fcm')
    .run();
  for (const [hash, push] of [
    ['s2', 'apns:abcd'],
    ['s3', null],
  ])
    await db
      .prepare(
        'INSERT INTO sessions (token_hash, user_id, kind, name, created, last_seen, expires, platform, client, push_token) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(hash, 'u1', 'device', null, now - 9 * DAY, now - DAY, null, 'ios', 'ios/3.6.1', push)
      .run();
  const rows = await readSettings(db, now);
  const find = (setting, value) => rows.find((r) => r.setting === setting && r.value === value);
  assert.deepEqual(find('publicBuses', 'on'), { setting: 'publicBuses', value: 'on', n: 1, of: 1 }, 'only the account used this month');
  assert.deepEqual(find('notifications', 'android'), { setting: 'notifications', value: 'android', n: 1, of: 1 });
  assert.deepEqual(find('notifications', 'ios'), { setting: 'notifications', value: 'ios', n: 1, of: 2 }, 'iPhones, through APNs');
  assert.equal(await recordSettings(env, now), false, 'off');
  await env.KV.put('config:collect:settings', 'on');
  assert.equal(await recordSettings(env, now), true);
  assert.ok(ae.named('settings').every((r) => r.day === '2026-10-11'));
  const pb = ae.named('settings').find((r) => r.setting === 'publicBuses');
  assert.deepEqual([pb.n, pb.of], [1, 1]);
  assert.equal(await recordSettings(env, now + 15 * 60_000), false, 'once a day');
});
