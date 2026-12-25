import test from 'node:test';
import assert from 'node:assert/strict';
import nusmods from './fixtures/calendar/nusmods.json' with { type: 'json' };
import holidays from './fixtures/calendar/holidays.json' with { type: 'json' };

import { FROZEN_NOW, installGlobals, makeAnalytics, makeEnv, makeFetch, makeKV } from './_stubs.mjs';
import { OLD, refused10009, world } from './_univus.mjs';
import { autoUpdateVersion } from '../src/feeds/appversion.ts';
import { PROBE_STOP, PUBLIC_PROBE, checkPublicFeed, checkUpstream, readPublicFeed, readUpstream, runCron } from '../src/ops/monitor.ts';
import {
  CALENDAR_DATA_KEY,
  NUSMODS_CALENDAR,
  SG_HOLIDAYS,
  calendarSource,
  loadCalendar,
  refreshCalendar,
} from '../src/timetable/calendarsync.ts';
import { useCalendar } from '../src/timetable/calendar.ts';

const NEW = 'univus_android_2.60.0_141';
const ltaEnv = (kv = makeKV()) => ({ ...makeEnv(kv), LTA_ACCOUNT_KEY: 'test-account-key' });

async function quietly(fn) {
  const { error, log } = console;
  console.error = console.log = () => {};
  try {
    return await fn();
  } finally {
    Object.assign(console, { error, log });
  }
}

test('a cron run asks NUS for one stop and LTA for one stop, past the cache, and nothing more', async () => {
  const fetchImpl = makeFetch({ byStop: { [PROBE_STOP]: [] }, publicStops: { [PUBLIC_PROBE[1]]: [] } });
  const cache = installGlobals(fetchImpl);
  cache.seed(`https://terminus.internal/arrivals/${PROBE_STOP}`, { code: PROBE_STOP, arrivals: [], fetchedAt: FROZEN_NOW });
  cache.seed(`https://terminus.internal/public/${PUBLIC_PROBE[1]}`, { code: PUBLIC_PROBE[0], arrivals: [], fetchedAt: FROZEN_NOW });
  const env = ltaEnv();
  await quietly(() => runCron(env, FROZEN_NOW));
  assert.equal(fetchImpl.counts.shuttle, 1, 'one NUS stop, past its fresh cached answer, which would hide an outage');
  assert.deepEqual(
    fetchImpl.requests.filter((r) => r.url.includes('bus-proxy')).map((r) => r.body.busstopname),
    [PROBE_STOP],
  );
  assert.equal(fetchImpl.counts.public, 1, 'one LTA stop');
  assert.equal(fetchImpl.counts.auth, 1, 'and the token for the NUS call');
  assert.equal((await readUpstream(env)).up, true);
  assert.equal((await readPublicFeed(env)).up, true);
});

test('the public feed: down since the first failed check, kept while it stays down, then back up', async () => {
  const env = ltaEnv();
  const check = async (nowMs, opts) => {
    installGlobals(makeFetch(opts), nowMs);
    return quietly(() => checkPublicFeed(env, nowMs));
  };
  const Q = 15 * 60_000;
  assert.deepEqual(await check(FROZEN_NOW, {}), { up: true, since: FROZEN_NOW, reason: null, checkedAt: FROZEN_NOW });
  const down = await check(FROZEN_NOW + Q, { publicStatus: 503 });
  assert.equal(down.up, false);
  assert.equal(down.since, FROZEN_NOW + Q);
  assert.match(down.reason, /DataMall answered HTTP 503/);
  const still = await check(FROZEN_NOW + 2 * Q, { publicStatus: 401 });
  assert.equal(still.since, FROZEN_NOW + Q, 'since kept while it stays down');
  assert.match(still.reason, /DataMall refused: HTTP 401/, 'the latest reason');
  assert.equal(still.checkedAt, FROZEN_NOW + 2 * Q);
  assert.deepEqual(await readPublicFeed(env), still);
  const back = await check(FROZEN_NOW + 3 * Q, {});
  assert.deepEqual(back, { up: true, since: FROZEN_NOW + 3 * Q, reason: null, checkedAt: FROZEN_NOW + 3 * Q });
  assert.equal((await check(FROZEN_NOW + 4 * Q, {})).since, FROZEN_NOW + 3 * Q);
});

test('the public feed is not checked at all without an LTA key', async () => {
  const fetchImpl = makeFetch();
  installGlobals(fetchImpl);
  const env = makeEnv();
  assert.equal(await checkPublicFeed(env, FROZEN_NOW), null);
  assert.equal(fetchImpl.counts.public, 0);
  assert.equal(await readPublicFeed(env), null);
});

test('a candidate whose token mint is refused (10009) is refused, tried once, and costs no call', async () => {
  const { env, hits } = world({ mint: (v) => (v === OLD ? undefined : refused10009()) });
  const r = await autoUpdateVersion(env, FROZEN_NOW, null, 'COM3');
  assert.equal(r.status, 'failed');
  assert.match(r.note, /NUS refused univus_android_2\.60\.0_141, univus_android_2\.60\.0_142, univus_android_2\.60\.0_143/);
  assert.equal(hits.mint, 3);
  assert.equal(hits.proxy, 0, 'a refused mint asks the proxy nothing');
  const again = await autoUpdateVersion(env, FROZEN_NOW + 15 * 60_000, `{"want":"${NEW}"}`, 'COM3');
  assert.match(again.note, /NUS refused univus_android_2\.60\.0_144, univus_android_2\.60\.0_145, univus_android_2\.60\.0_146/);
  assert.doesNotMatch(again.note.split(';')[0], /_14[1-3]\b/, 'not tried again, even when the refusal names it');
  assert.equal(hits.mint, 6);
});

test('a candidate check that fails for another reason stops, says so, and tries the same version next time', async () => {
  const cases = [
    [
      'another code',
      { proxy: (v) => (v === OLD ? undefined : Response.json({ code: '10000', msg: 'Invalid API KEY', data: null })) },
      /code=10000/,
    ],
    [
      'the proxy answering 503',
      { proxy: (v) => (v === OLD ? undefined : new Response('busy', { status: 503 })) },
      /shuttle-service HTTP 503/,
    ],
    ['the mint answering 503', { mint: (v) => (v === OLD ? undefined : new Response('busy', { status: 503 })) }, /auth HTTP 503/],
  ];
  for (const [what, opts, why] of cases) {
    let broken = true;
    const { env, hits } = world({
      mint: (v) => (broken ? opts.mint?.(v) : undefined),
      proxy: (v) => (broken ? opts.proxy?.(v) : undefined),
    });
    const r = await autoUpdateVersion(env, FROZEN_NOW, `{"want":"${NEW}"}`, 'COM3');
    assert.equal(r.status, 'failed', what);
    assert.match(r.note, new RegExp(`trying ${NEW} failed for another reason`), what);
    assert.match(r.note, why, what);
    assert.doesNotMatch(r.note, /NUS refused/, `${what}: no verdict on the version`);
    assert.equal(hits.mint, 1, `${what}: stopped at the first candidate`);
    broken = false;
    const again = await autoUpdateVersion(env, FROZEN_NOW + 15 * 60_000, `{"want":"${NEW}"}`, 'COM3');
    assert.deepEqual(again, { status: 'switched', from: OLD, to: NEW }, `${what}: not marked tried, so tried again 15 minutes on`);
  }
});

test('the automatic update throwing inside the cron is noted, and the rest of the run goes on', async () => {
  const { env } = world();
  const ae = makeAnalytics();
  env.AE = ae;
  env.LTA_ACCOUNT_KEY = 'test-account-key';
  const put = env.KV.put.bind(env.KV);
  env.KV.put = async (k, v, o) => {
    if (k === 'config:appVersion') throw new Error('KV write quota');
    return put(k, v, o);
  };
  await quietly(() => runCron(env, FROZEN_NOW));
  const u = await readUpstream(env);
  assert.equal(u.up, true, 'one failed check is not yet an outage');
  assert.equal(u.failures, 1);
  assert.match(u.auto, /the automatic update failed: KV write quota/, 'NUS took the new version, but writing it to KV threw');
  assert.ok(!ae.named('error').some((r) => r.route === 'cron upstream'), 'the upstream step did not fail');
  assert.ok(await readPublicFeed(env), 'the next step ran');
  const state = (
    await checkUpstream(env, FROZEN_NOW + 15 * 60_000, undefined, async () => {
      throw new Error('boom');
    })
  ).state;
  assert.match(state.auto, /the automatic update failed: boom/);
});

test('a calendar in KV that is not JSON: loaded as nothing, and written over by the next fetch', async () => {
  useCalendar(null);
  try {
    const kv = makeKV();
    await kv.put(CALENDAR_DATA_KEY, '{"semesters": [trunc');
    const env = makeEnv(kv);
    await loadCalendar(env, FROZEN_NOW);
    assert.equal(calendarSource(), 'bundled');
    globalThis.fetch = async (url) => {
      if (String(url) === NUSMODS_CALENDAR) return Response.json(nusmods);
      if (String(url) === SG_HOLIDAYS) return Response.json(holidays);
      return new Response('unexpected', { status: 599 });
    };
    const now = Date.UTC(2026, 9, 5, 2, 0);
    assert.equal(await refreshCalendar(env, now), 'updated');
    const kept = JSON.parse(await kv.get(CALENDAR_DATA_KEY));
    assert.ok(kept.semesters.length >= 4);
  } finally {
    useCalendar(null);
  }
});
