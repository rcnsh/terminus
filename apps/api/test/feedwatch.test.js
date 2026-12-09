import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeCtx, makeEnv, makeFetch, makeKV, named } from './_stubs.mjs';
import {
  CHECK_EVERY_MS,
  KV_NAMESPACE_IDS,
  checkPublicFeed,
  checkUpstream,
  readPublicFeed,
  readUpstream,
  runCron,
  sawTrip,
} from '../src/ops/monitor.ts';
import { lastBreakerOpen, noteBreakerOpen } from '../src/feeds/feedwatch.ts';
import { scopeCache } from '../src/feeds/edgecache.ts';
import { getArrivals, getBuses } from '../src/feeds/fms.ts';
import { getPublicArrivals } from '../src/feeds/lta.ts';
import { GRAPH_PUBLIC } from '../src/answer/graph.ts';
import { UpstreamRejected } from '../src/feeds/auth.ts';
import { makeEmail } from './_d1.mjs';

const BETA_ORIGIN = 'https://beta.terminus.run';
const VERSION = 'univus_android_3.1.0_310';

function site(beta, ae = []) {
  return {
    ...makeEnv(makeKV(), { writeDataPoint: (p) => ae.push(p) }),
    NEXTBUS_APP_VERSION: VERSION,
    LTA_ACCOUNT_KEY: 'test-lta-key',
    EMAIL: makeEmail(),
    EMAIL_FROM: 'login@example.test',
    ALERT_EMAIL: 'ops@example.test',
    ...(beta ? { PUBLIC_ORIGIN: BETA_ORIGIN, AE_DATASET: 'terminus_beta' } : {}),
  };
}

async function quietly(fn) {
  const logged = [];
  const { error, log } = console;
  console.error = console.log = (...a) => logged.push(a.join(' '));
  try {
    await fn();
  } finally {
    console.error = error;
    console.log = log;
  }
  return logged;
}

test('the beta cron makes no feed call to NUS or LTA; the stable one asks each once', async () => {
  for (const beta of [false, true]) {
    const fetchImpl = makeFetch({ byStop: { COM3: [] } });
    installGlobals(fetchImpl);
    const env = site(beta);
    scopeCache(env);
    await quietly(() => runCron(env, FROZEN_NOW));
    if (beta) {
      assert.deepEqual(fetchImpl.counts, { auth: 0, shuttle: 0, public: 0 }, 'the beta made no call to either feed');
      assert.equal((await readUpstream(env)).up, true, 'nothing seen failing: up, and checked');
      assert.equal((await readUpstream(env)).checkedAt, FROZEN_NOW, 'so /health does not take the cron for stopped');
    } else {
      assert.equal(fetchImpl.counts.shuttle, 1);
      assert.equal(fetchImpl.counts.public, 1);
    }
  }
});

test('a breaker trip on the beta is noted for its cron; on the stable site it is not', async () => {
  for (const beta of [false, true]) {
    installGlobals(makeFetch({ proxyStatus: 503, publicStatus: 503 }));
    const env = site(beta);
    scopeCache(env);
    const ctx = makeCtx();
    await assert.rejects(getArrivals(env, ctx, 'COM3', FROZEN_NOW));
    await assert.rejects(getPublicArrivals(env, ctx, GRAPH_PUBLIC, 'CLB', '16181', FROZEN_NOW));
    await ctx.settle();
    const nus = await lastBreakerOpen(env, 'nus');
    const lta = await lastBreakerOpen(env, 'lta');
    if (beta) {
      assert.equal(nus?.at, FROZEN_NOW);
      assert.match(nus.reason, /503/);
      assert.equal(lta?.at, FROZEN_NOW);
    } else {
      assert.equal(nus, null);
      assert.equal(lta, null);
    }
  }
  scopeCache(site(false));
});

test('a note is written at most once a minute per isolate', async () => {
  const env = site(true);
  let writes = 0;
  const put = env.KV.put.bind(env.KV);
  env.KV.put = async (...a) => {
    writes++;
    return put(...a);
  };
  await noteBreakerOpen(env, 'nus', new Error('HTTP 503'), 1_000_000);
  await noteBreakerOpen(env, 'nus', new Error('HTTP 503'), 1_030_000);
  await noteBreakerOpen(env, 'lta', new Error('HTTP 503'), 1_030_000);
  assert.equal(writes, 3, 'each feed once: the NUS note and its minute, the LTA note');
  await noteBreakerOpen(env, 'nus', new Error('HTTP 502'), 1_060_000);
  assert.equal(writes, 5);
  assert.match((await lastBreakerOpen(env, 'nus')).reason, /502/);
});

test('the beta goes down on trips in two runs in a row, and back up after two without; no email, but logged and counted', async () => {
  installGlobals(makeFetch());
  const ae = [];
  const env = site(true, ae);
  scopeCache(env);
  const t0 = FROZEN_NOW;
  const logged = await quietly(async () => {
    await noteBreakerOpen(env, 'nus', new Error('bus-proxy HTTP 503'), t0 - 60_000);
    await runCron(env, t0);
    assert.equal((await readUpstream(env)).up, true, 'one failed check is a blip');
    await noteBreakerOpen(env, 'nus', new Error('bus-proxy HTTP 503'), t0 + CHECK_EVERY_MS - 60_000);
    await runCron(env, t0 + CHECK_EVERY_MS);
    assert.equal((await readUpstream(env)).up, false);
    await runCron(env, t0 + 2 * CHECK_EVERY_MS);
    await runCron(env, t0 + 3 * CHECK_EVERY_MS);
  });
  assert.equal((await readUpstream(env)).up, true, 'back after two runs without a trip');
  assert.equal(env.EMAIL.sent.length, 0, 'the beta emails no one');
  assert.ok(
    logged.some((l) => /beta: terminus: NUS bus feed is down/.test(l)),
    logged.join('\n'),
  );
  assert.ok(logged.some((l) => /beta: terminus: NUS bus feed recovered/.test(l)));
  assert.equal(ae.filter((p) => named(p).route === 'cron feed down').length, 2, 'each run while down counts on the dashboard');
});

test('a version refusal the beta saw runs the automatic update, with the fix in the beta store', async () => {
  installGlobals(makeFetch());
  const env = site(true);
  const refusal = () => {
    const err = new UpstreamRejected('10009', 'auth rejected: code=10009 msg=We have a new release of uNivUS', '{"code":"10009"}');
    err.version = VERSION;
    return err;
  };
  await noteBreakerOpen(env, 'nus', refusal(), FROZEN_NOW - 60_000);
  const tried = [];
  const fix = async (detail) => {
    tried.push(detail);
    return { status: 'failed', note: 'nothing new to try' };
  };
  const logged = await quietly(async () => {
    await checkUpstream(env, FROZEN_NOW, sawTrip(env, 'nus', FROZEN_NOW), fix);
    await noteBreakerOpen(env, 'nus', refusal(), FROZEN_NOW + CHECK_EVERY_MS - 60_000);
    await checkUpstream(env, FROZEN_NOW + CHECK_EVERY_MS, sawTrip(env, 'nus', FROZEN_NOW + CHECK_EVERY_MS), fix);
  });
  assert.deepEqual(tried, ['{"code":"10009"}', '{"code":"10009"}'], 'with NUS’s response, as the stable check does');
  const u = await readUpstream(env);
  assert.equal(u.up, false);
  const alert = logged.find((l) => /NUS bus feed is down/.test(l));
  assert.ok(alert, logged.join('\n'));
  assert.ok(alert.includes(`--namespace-id ${KV_NAMESPACE_IDS.beta}`), 'the fix goes in the beta’s KV');
  assert.ok(!alert.includes(KV_NAMESPACE_IDS.stable));
});

test('a refusal of a version switched away from since is not counted', async () => {
  const err = new UpstreamRejected('10009', 'auth rejected: code=10009', '');
  err.version = 'univus_android_3.0.0_300';
  const before = site(true);
  await noteBreakerOpen(before, 'nus', err, FROZEN_NOW - 60_000);
  await sawTrip(before, 'nus', FROZEN_NOW)();
  err.version = VERSION;
  const now = site(true);
  await noteBreakerOpen(now, 'nus', err, FROZEN_NOW - 60_000);
  await assert.rejects(sawTrip(now, 'nus', FROZEN_NOW)(), (e) => e instanceof UpstreamRejected && e.code === '10009');
});

test('the beta records the public feed from its own trips too', async () => {
  const env = site(true);
  await checkPublicFeed(env, FROZEN_NOW, sawTrip(env, 'lta', FROZEN_NOW));
  assert.equal((await readPublicFeed(env)).up, true);
  await noteBreakerOpen(env, 'lta', new Error('DataMall HTTP 503'), FROZEN_NOW + 1000);
  await quietly(() => checkPublicFeed(env, FROZEN_NOW + 2000, sawTrip(env, 'lta', FROZEN_NOW + 2000)));
  assert.equal((await readPublicFeed(env)).up, false);
  assert.match((await readPublicFeed(env)).reason, /503/);
});

test('on the beta, a trip of the live-bus breaker alone does not take the feed for down', async () => {
  const fetchImpl = makeFetch({ byStop: { COM3: [] } });
  installGlobals(async (input, init) =>
    String(typeof input === 'string' ? input : input.url).endsWith('/active-bus')
      ? Response.json({ code: '?', msg: 'busy' }, { status: 503 })
      : fetchImpl(input, init),
  );
  const env = site(true);
  scopeCache(env);
  const ctx = makeCtx();
  await assert.rejects(getBuses(env, ctx, 'D1', FROZEN_NOW));
  await ctx.settle();
  assert.equal(await lastBreakerOpen(env, 'nus'), null, 'not noted as the feed tripping');
  await quietly(async () => {
    await runCron(env, FROZEN_NOW + 60_000);
    await runCron(env, FROZEN_NOW + 60_000 + CHECK_EVERY_MS);
  });
  assert.equal((await readUpstream(env)).up, true);
  installGlobals(makeFetch({ proxyStatus: 503 }));
  const ctx2 = makeCtx();
  await assert.rejects(getArrivals(env, ctx2, 'COM3', FROZEN_NOW + 2 * CHECK_EVERY_MS));
  await ctx2.settle();
  assert.match((await lastBreakerOpen(env, 'nus')).reason, /shuttle-service HTTP 503/, 'an arrivals trip still counts');
  scopeCache(site(false));
});

test('patchy: trips in 3 of the last 15 minutes, for the part that tripped; a feed-wide trip counts for both', async () => {
  const env = site(false);
  const t0 = FROZEN_NOW;
  const check = async (at) => (await checkUpstream(env, at, async () => {})).state;
  await check(t0 - 2 * CHECK_EVERY_MS);
  await noteBreakerOpen(env, 'nus', new Error('active-bus HTTP 503'), t0 - 5 * 60_000, 'buses');
  await noteBreakerOpen(env, 'nus', new Error('active-bus HTTP 503'), t0 - 3 * 60_000, 'buses');
  let s = await check(t0);
  assert.deepEqual(s.patchy, [], 'two minutes is not enough');
  await noteBreakerOpen(env, 'nus', new Error('active-bus HTTP 503'), t0 - 60_000, 'buses');
  s = await check(t0);
  assert.deepEqual(s.patchy, ['buses']);
  assert.equal(s.patchySince, t0);
  assert.equal(s.up, true);
  await noteBreakerOpen(env, 'nus', new Error('active-bus HTTP 503'), t0 + 2 * 60_000, 'buses');
  await noteBreakerOpen(env, 'nus', new Error('active-bus HTTP 503'), t0 + 4 * 60_000, 'buses');
  await noteBreakerOpen(env, 'nus', new Error('bus-proxy timeout'), t0 + 6 * 60_000, 'feed');
  s = await check(t0 + 10 * 60_000);
  assert.deepEqual(s.patchy, ['buses'], 'one feed-wide minute is not three');
  assert.equal(s.patchySince, t0, 'still patchy since the first check that saw it');
  await noteBreakerOpen(env, 'nus', new Error('bus-proxy timeout'), t0 + 7 * 60_000, 'feed');
  await noteBreakerOpen(env, 'nus', new Error('bus-proxy timeout'), t0 + 8 * 60_000, 'feed');
  s = await check(t0 + 10 * 60_000);
  assert.deepEqual(s.patchy, ['arrivals', 'buses']);
  s = await check(t0 + 40 * 60_000);
  assert.deepEqual(s.patchy, [], 'nothing in the last 15 minutes');
  assert.equal(s.patchySince, null);
});

test('patchy counts distinct minutes: a feed-wide and an arrivals trip in one minute are one', async () => {
  const env = site(false);
  const t0 = FROZEN_NOW;
  await checkUpstream(env, t0 - 2 * CHECK_EVERY_MS, async () => {});
  await noteBreakerOpen(env, 'nus', new Error('bus-proxy timeout'), t0 - 5 * 60_000, 'feed');
  await noteBreakerOpen(env, 'nus', new Error('shuttle-service HTTP 503'), t0 - 5 * 60_000, 'arrivals');
  await noteBreakerOpen(env, 'nus', new Error('shuttle-service HTTP 503'), t0 - 4 * 60_000, 'arrivals');
  assert.deepEqual((await checkUpstream(env, t0, async () => {})).state.patchy, []);
});

test('after an outage, its own trips do not make the feed patchy; nor does a feed that is down', async () => {
  const env = site(false);
  const t0 = Date.parse('2026-10-07T04:00:00Z');
  const fail = async () => {
    throw new Error('shuttle-service HTTP 503');
  };
  const ok = async () => {};
  await checkUpstream(env, t0, ok);
  for (let m = 1; m <= 40; m++) await noteBreakerOpen(env, 'nus', new Error('shuttle-service HTTP 503'), t0 + m * 60_000, 'arrivals');
  let s = (await checkUpstream(env, t0 + CHECK_EVERY_MS, fail)).state;
  assert.deepEqual(s.patchy, [], 'a failed check is not patchy');
  s = (await checkUpstream(env, t0 + 2 * CHECK_EVERY_MS, fail)).state;
  assert.equal(s.up, false);
  assert.deepEqual(s.patchy, []);
  s = (await checkUpstream(env, t0 + 3 * CHECK_EVERY_MS, ok)).state;
  assert.deepEqual(s.patchy, [], 'answering again: the trips before it are the outage');
});
