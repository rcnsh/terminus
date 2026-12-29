import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { makeAnalytics, makeEnv, makeKV } from './_stubs.mjs';
import { fakeAeRows } from '../scripts/dev/stub-admin.mjs';
import { ROWS, rowPoint } from '../src/analytics-rows.ts';
import { CALLS } from '../src/timing.ts';
import {
  logActive,
  logAnswer,
  logAppError,
  logClientTiming,
  logCronError,
  logError,
  logNextTook,
  logPoll,
  logRequest,
} from '../src/ops/analytics.ts';
import { noteFailure } from '../src/feeds/fms.ts';
import { adminStats } from '../src/ops/admin.ts';

async function written() {
  const ae = makeAnalytics();
  const env = makeEnv(makeKV(), ae);
  logAnswer(env, 'live');
  logNextTook(env, 412.6);
  logError(env, '/api/me/devices/abc123?lat=1');
  logCronError(env, 'upstream');
  noteFailure(env, 'buses', 'A1', new TypeError('x is undefined'));
  logPoll(env, 'upstream', 'A1', 3);
  logActive(env, { scope: 'app', name: 'android', day: '2026-10-11', d1: 1, d7: 2, d30: 3 });
  logAppError(env, {
    platform: 'web',
    version: '3.6.0',
    fingerprint: 'fp',
    type: 'E',
    message: 'm',
    stack: 's',
    os: 'Safari 26',
    fatal: true,
  });
  logClientTiming(env, {
    metric: 'tab_switch',
    client: 'ios',
    version: '3.13.0',
    start: 'warm',
    connection: 'wifi',
    protocol: 'http3',
    ms: 48,
  });
  logRequest(env, '/api/me/keys/{id}', { method: 'DELETE', cf: { colo: 'SIN' } }, 404, {
    totalMs: 21,
    authMs: 8,
    d1Ms: 14,
    gateMs: 0,
    computeMs: 7,
    statements: 2,
    ms: Object.fromEntries(CALLS.map((c, i) => [c, 100 + i])),
    calls: Object.fromEntries(CALLS.map((c, i) => [c, i])),
    sqlMs: 0.5049,
    d1Region: 'APAC',
    d1Colo: 'SIN',
    nth: 12,
    isolateS: 40,
  });
  return ae.events;
}

const RAW = [
  { blobs: ['answer', '', '', '', 'live'], doubles: [], indexes: ['answer'] },
  { blobs: ['next'], doubles: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 413], indexes: ['next'] },
  { blobs: ['error', '/api/me/devices'], doubles: [], indexes: ['error'] },
  { blobs: ['error', 'cron upstream'], doubles: [], indexes: ['error'] },
  { blobs: ['error', 'feed buses', 'TypeError: x is undefined'], doubles: [], indexes: ['error'] },
  { blobs: ['timelapse', 'upstream', 'A1'], doubles: [3], indexes: ['timelapse'] },
  { blobs: ['active', 'app', 'android', '2026-10-11'], doubles: [1, 2, 3], indexes: ['active'] },
  {
    blobs: ['apperror', 'web', '3.6.0', 'fp', 'E', 'm', 's', 'Safari 26'],
    doubles: [1, 1],
    indexes: ['apperror'],
  },
  { blobs: ['clienttiming', 'tab_switch', 'ios', '3.13.0', 'warm', 'wifi', 'http3'], doubles: [48], indexes: ['tab_switch'] },
  {
    blobs: [
      'request',
      '/api/me/keys/{id}',
      'DELETE',
      '4xx',
      '0',
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
      '10',
      '11-100',
      'APAC',
      'SIN',
      'SIN',
    ],
    doubles: [21, 8, 14, 0, 7, 2, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 0.5, 0, 40],
    indexes: ['/api/me/keys/{id}'],
  },
];

test('every kind is written at the positions it always was', async () => {
  const rows = await written();
  assert.deepEqual(rows, RAW);
  assert.deepEqual(new Set(rows.map((r) => r.blobs[0])), new Set(Object.keys(ROWS)), 'one row of every declared kind');
});

test('a field left out is an empty column, and none trails', () => {
  assert.deepEqual(rowPoint('error', { route: '/x' }), { blobs: ['error', '/x'], doubles: [], indexes: ['error'] });
  assert.deepEqual(rowPoint('error', { route: '/x', reason: undefined }), { blobs: ['error', '/x'], doubles: [], indexes: ['error'] });
  assert.deepEqual(rowPoint('next', {}), { blobs: ['next'], doubles: [], indexes: ['next'] });
});

test('each kind names a field once, within what Analytics Engine keeps', () => {
  for (const [kind, spec] of Object.entries(ROWS)) {
    const names = [...spec.blobs, ...spec.doubles].filter(Boolean);
    assert.equal(new Set(names).size, names.length, kind);
    assert.ok(!names.includes('kind'), `${kind}: blob1 is the kind`);
    assert.ok(spec.blobs.length <= 19 && spec.doubles.length <= 20, kind);
    assert.ok(spec.index === 'kind' || spec.blobs.includes(spec.index), `${kind}: index1 is a blob it writes`);
  }
});

test('the queries reading the rows are the same, byte for byte', async () => {
  const asked = [];
  const fetchImpl = async (_url, { body }) => {
    asked.push(body);
    const data = body.includes('AS fatal') ? ['0a1b2c3d4e5f', 'a0b1c2d3e4f5'].map((fingerprint) => ({ fingerprint })) : [];
    return Response.json({ data });
  };
  const now = Date.parse('2026-10-20T04:00:00Z');
  await adminStats({ KV: makeKV(), ANALYTICS_TOKEN: 't', CF_ACCOUNT_ID: 'a' }, now, fetchImpl);
  assert.deepEqual(asked, JSON.parse(readFileSync(new URL('fixtures/ae-sql.json', import.meta.url), 'utf8')));
});

test('the dev stub answers every query the dashboard makes', () => {
  const now = Date.parse('2026-10-20T04:00:00Z');
  for (const q of JSON.parse(readFileSync(new URL('fixtures/ae-sql.json', import.meta.url), 'utf8'))) {
    assert.ok(fakeAeRows(q, now)?.length, q);
  }
});

test('docs/operations/analytics.md has a section for every kind of row', () => {
  const doc = readFileSync(new URL('../../../docs/operations/analytics.md', import.meta.url), 'utf8');
  const headed = new Set([...doc.matchAll(/^#+ .*$/gm)].flatMap(([h]) => [...h.matchAll(/`([a-z]+)`/g)].map((m) => m[1])));
  const missing = Object.keys(ROWS).filter((k) => !headed.has(k));
  assert.deepEqual(missing, [], 'a heading naming each kind in backticks, as "## Errors (`error`)"');
});
