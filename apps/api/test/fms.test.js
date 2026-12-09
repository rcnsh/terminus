import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeAnalytics, makeCtx, makeEnv, makeFetch, makeKV, FROZEN_NOW, named } from './_stubs.mjs';
import {
  breakerOpen,
  crowdFromLoad,
  failureReason,
  fetchActiveBuses,
  fetchArrivals,
  getArrivals,
  getBuses,
  stampLagS,
} from '../src/feeds/fms.ts';
import { UpstreamRejected, appVersion, deviceId, redactDetail } from '../src/feeds/auth.ts';
import { flagged } from '../src/feeds/edgecache.ts';
import { causeOf } from '../src/ops/monitor.ts';
import { logBoard } from '../src/ops/analytics.ts';

test('fetchArrivals and fetchActiveBuses retry a rejection once with a fresh token', async () => {
  for (const [name, call] of [
    ['shuttle-service', (env) => fetchArrivals(env, 'COM3', FROZEN_NOW)],
    ['active-bus', (env) => fetchActiveBuses(env, 'D2', FROZEN_NOW)],
  ]) {
    const fetch = makeFetch({ reject: 1, rejectCode: '10008' });
    installGlobals(fetch);
    const out = await call(makeEnv());
    assert.equal(out.stale, false, name);
    assert.equal(fetch.counts.shuttle, 2, `${name}: one retry`);
    assert.equal(fetch.counts.auth, 2, `${name}: the retry minted a token`);
  }
});

test('each request a bus fetch makes to NUS is reported, the first mint on a cold token included', async () => {
  const sent = (f) => f.counts.auth + f.counts.shuttle;
  let fetch = makeFetch({ buses: { D2: [] } });
  installGlobals(fetch);
  const env = makeEnv();
  let calls = 0;
  await getBuses(env, makeCtx(), 'D2', FROZEN_NOW, () => void calls++);
  assert.equal(fetch.counts.auth, 1);
  assert.equal(calls, sent(fetch), 'a cold token: the mint and the call');
  calls = 0;
  await fetchActiveBuses(env, 'D2', FROZEN_NOW, () => void calls++);
  assert.equal(calls, 1, 'the token kept: the call alone');
  assert.equal(sent(fetch), 3);
  fetch = makeFetch({ reject: 1, rejectCode: '10008' });
  installGlobals(fetch);
  calls = 0;
  await fetchActiveBuses(makeEnv(), 'D2', FROZEN_NOW, () => void calls++);
  assert.equal(sent(fetch), 4);
  assert.equal(calls, 4, 'cold, then refused: a mint, the call, a re-mint and the call again');
  fetch = makeFetch({});
  installGlobals(fetch);
  const shared = makeEnv();
  const each = [0, 0];
  await Promise.all(each.map((_, i) => fetchActiveBuses(shared, 'D2', FROZEN_NOW, () => void each[i]++)));
  assert.equal(fetch.counts.auth, 1, 'two at once on a cold token share one mint');
  assert.equal(each[0] + each[1], sent(fetch), `${each}: each reports only what it sent`);
});

test('a proxy that keeps rejecting throws UpstreamRejected naming the endpoint', async () => {
  for (const [name, call] of [
    ['shuttle-service', (env) => fetchArrivals(env, 'COM3', FROZEN_NOW)],
    ['active-bus', (env) => fetchActiveBuses(env, 'D2', FROZEN_NOW)],
  ]) {
    const fetch = makeFetch({ reject: 99, rejectCode: '10008' });
    installGlobals(fetch);
    await assert.rejects(call(makeEnv()), (err) => {
      assert.ok(err instanceof UpstreamRejected);
      assert.equal(err.code, '10008');
      assert.equal(err.message, `${name} rejected: code=10008 msg=token invalid`);
      return true;
    });
    assert.equal(fetch.counts.shuttle, 2, `${name}: one retry, not a loop`);

    const refused = makeFetch({ reject: 99 });
    installGlobals(refused);
    await assert.rejects(call(makeEnv()), (err) => err instanceof UpstreamRejected && err.code === '10009');
    assert.equal(refused.counts.shuttle, 1, `${name}: no re-mint on 10009, a refused version a fresh token can't fix`);
  }
});

test('without the proxy configured, nothing is asked', async () => {
  const fetch = makeFetch();
  installGlobals(fetch);
  const env = { ...makeEnv(), NEXTBUS_PROXY_BASE: undefined };
  await assert.rejects(fetchArrivals(env, 'COM3', FROZEN_NOW), /bus proxy not configured/);
  await assert.rejects(fetchActiveBuses(env, 'D2', FROZEN_NOW), /bus proxy not configured/);
  assert.equal(fetch.counts.shuttle + fetch.counts.auth, 0);
});

test('the device id is made only when none is stored, and a failed read makes none', async () => {
  const kv = makeKV({ 'auth:deviceid': 'stored' });
  const get = kv.get.bind(kv);
  let down = true;
  kv.get = async (k, type) => {
    if (down) throw new Error('KV unavailable');
    return get(k, type);
  };
  const env = makeEnv(kv);
  await assert.rejects(deviceId(env), /KV unavailable/);
  assert.equal(kv._map.get('auth:deviceid'), JSON.stringify('stored'), 'KV down: no id made up, nothing written over the stored one');
  down = false;
  const id = await deviceId(env);
  down = true;
  assert.equal(await deviceId(env), id, "once read, it is remembered for the token's mint and calls");

  const fresh = makeEnv();
  const made = await deviceId(fresh);
  assert.match(made, /^[0-9a-f]{16}$/);
  assert.equal(await fresh.KV.get('auth:deviceid'), made);
  assert.equal(await deviceId(fresh), made, 'none stored: one is made, kept, and the same comes back after');

  const raced = makeEnv();
  const lost = await deviceId(raced);
  await raced.KV.put('auth:deviceid', 'abcdef0123456789');
  assert.notEqual(lost, 'abcdef0123456789');
  assert.equal(await deviceId(raced), 'abcdef0123456789', 'the isolate whose write lost takes the stored id next');
});

test('fetchedAt is when the call that answered went out, not when the fetch began', async () => {
  for (const [name, call] of [
    ['shuttle-service', (env) => fetchArrivals(env, 'COM3', FROZEN_NOW)],
    ['active-bus', (env) => fetchActiveBuses(env, 'D2', FROZEN_NOW)],
  ]) {
    const feed = makeFetch({ reject: 1, rejectCode: '10008' });
    installGlobals(feed);
    let clock = FROZEN_NOW;
    Date.now = () => clock;
    globalThis.fetch = async (input, init) => {
      const res = await feed(input, init);
      clock += 5_000;
      return res;
    };
    const out = await call(makeEnv());
    assert.equal(feed.counts.auth + feed.counts.shuttle, 4, name);
    assert.equal(out.fetchedAt, FROZEN_NOW + 15_000, `${name}: each request takes 5 s, and the answering call went out at 15 s`);
  }
});

test('a version refused after the switch away from it does not open the breaker for the isolates sending the new one', async () => {
  const OLD = 'univus_android_2.59.2_140';
  const NEW = 'univus_android_2.60.0_150';
  for (const mintRefused of [false, true]) {
    const fetchImpl = makeFetch(mintRefused ? { mintReject: '10009' } : { reject: 99 });
    installGlobals(fetchImpl);
    const kv = makeKV();
    await kv.put('config:appVersion', OLD);
    const env = makeEnv(kv);
    assert.equal(await appVersion(env, FROZEN_NOW), OLD, 'this isolate read the old version before another switched');
    await kv.put('config:appVersion', NEW);
    const ctx = makeCtx();
    await assert.rejects(getArrivals(env, ctx, 'COM3', FROZEN_NOW), (err) => err instanceof UpstreamRejected && err.outdated);
    await ctx.settle();
    assert.equal(await breakerOpen(env), false, `mint refused: ${mintRefused}`);
    assert.equal(await flagged(env, 'https://terminus.internal/mint-failed'), false, 'nor the mint memo');
    assert.equal(await flagged(env, 'https://terminus.internal/failed/COM3'), false, 'nor the stop');
    assert.equal(await appVersion(env, FROZEN_NOW), NEW);

    const env2 = makeEnv(makeKV());
    const ctx2 = makeCtx();
    await assert.rejects(getArrivals(env2, ctx2, 'PGP', FROZEN_NOW), (err) => err instanceof UpstreamRejected && !err.outdated);
    await ctx2.settle();
    assert.equal(await breakerOpen(env), true);
  }
});

test('the device id is read from KV once, then kept; a new one is made only when none is stored', async () => {
  const env = makeEnv();
  delete env.NEXTBUS_DEVICE_ID;
  const get = env.KV.get.bind(env.KV);
  let reads = 0;
  env.KV.get = (k, ...rest) => {
    if (k === 'auth:deviceid') reads++;
    return get(k, ...rest);
  };
  const made = await deviceId(env);
  assert.match(made, /^[0-9a-f]{16}$/);
  assert.equal(await deviceId(env), made, 'the stored id, stable');
  assert.equal(await deviceId(env), made);
  assert.equal(reads, 2, 'read once to find none, once to find it stored, then kept');
});

test('a refusal echoing our request back keeps no ids or tokens, numbers or strings', () => {
  const out = redactDetail('{"code":401,"userid":123456,"deviceid":"abc-def","token":"t0k","msg":"Invalid API KEY"}');
  assert.equal(out, '{"code":401,"userid":"[redacted]","deviceid":"[redacted]","token":"[redacted]","msg":"Invalid API KEY"}');
});

test('a blank headcount is no count, not an empty bus', () => {
  assert.equal(crowdFromLoad(60, ''), null);
  assert.equal(crowdFromLoad(60, '  '), null);
  assert.equal(crowdFromLoad(60, '0'), 'low');
  assert.equal(crowdFromLoad(60, 50), 'high');
});

const stamped = (stamp, shuttles) => ({ code: '00000', msg: '', data: { TimeStamp: stamp, name: 'COM3', shuttles, hints: [] } });

test("arrival times count from the reply's TimeStamp, which NUS keeps for 35 to 40 s", async () => {
  const shuttles = [
    {
      name: 'D2',
      busstopcode: 'COM3-D2-S',
      _etas: [
        { eta: 3, eta_s: 185 },
        { eta: 11, eta_s: 660 },
      ],
      arrivalTime: '3',
    },
    { name: 'D1', busstopcode: 'COM3-D1-S', arrivalTime: '0', nextArrivalTime: '9' },
    { name: 'A1', busstopcode: 'COM3', _etas: [{ eta: 0, eta_s: 12 }], arrivalTime: '0' },
  ];
  installGlobals(makeFetch({ raw: stamped('2026-08-27T08:59:40+08:00', shuttles) }));
  const sa = await fetchArrivals(makeEnv(), 'COM3', FROZEN_NOW);
  assert.equal(sa.fetchedAt, FROZEN_NOW, 'the cache still dates it from the call');
  const times = (svc) => sa.arrivals.filter((a) => a.svc === svc).map((a) => a.etaS);
  assert.deepEqual(times('D2'), [165, 640]);
  assert.deepEqual(times('D1'), [0, 520], 'whole minutes too; never before now');
  assert.deepEqual(times('A1'), [0]);
});

test('a TimeStamp that is missing, unreadable, ahead or far behind leaves the times alone', async () => {
  for (const stamp of [undefined, '', 'yesterday', 1_756_256_380, '2026-08-27T09:00:05+08:00', '2026-08-27T08:58:00+08:00']) {
    const reply = stamped(stamp, [{ name: 'D2', busstopcode: 'COM3-D2-S', _etas: [{ eta: 3, eta_s: 185 }] }]);
    installGlobals(makeFetch({ raw: reply }));
    const sa = await fetchArrivals(makeEnv(), 'COM3', FROZEN_NOW);
    assert.deepEqual(
      sa.arrivals.map((a) => a.etaS),
      [185],
      String(stamp),
    );
  }
});

test('stampLagS reads the forms the feed has sent, inside its envelope too', () => {
  assert.equal(stampLagS({ TimeStamp: '2026-08-27T08:59:40+08:00' }, FROZEN_NOW), 20);
  assert.equal(stampLagS({ TimeStamp: '2026-08-27 08:59:15' }, FROZEN_NOW), 45, 'no zone: Singapore time');
  assert.equal(stampLagS({ TimeStamp: '2026-08-27T00:59:30Z' }, FROZEN_NOW), 30);
  assert.equal(stampLagS({ ShuttleServiceResult: { TimeStamp: '2026-08-27T08:59:50+08:00' } }, FROZEN_NOW), 10);
  assert.equal(stampLagS({ TimeStamp: '2026-08-27T08:58:30+08:00' }, FROZEN_NOW), 90);
  assert.equal(stampLagS({ TimeStamp: '2026-08-27T08:58:29+08:00' }, FROZEN_NOW), 0, 'past MAX_STAMP_LAG_S');
  assert.equal(stampLagS(null, FROZEN_NOW), 0);
});

test('a board fetched from NUS is handed on once per call, and logged bus by bus while the operator collects eta', async () => {
  const COM3 = [
    { name: 'D2', arrivalTime: '4', nextArrivalTime: '14', arrivalTime_veh_plate: 'PA1234A', nextArrivalTime_veh_plate: 'PB5678B' },
    { name: 'A1', arrivalTime: '-', nextArrivalTime: '-' },
  ];
  const board = async (kv) => {
    const feed = makeFetch({ byStop: { COM3 } });
    installGlobals(feed);
    const ae = makeAnalytics();
    const env = makeEnv(kv, ae);
    for (let i = 0; i < 3; i++) {
      const ctx = makeCtx();
      await getArrivals(env, ctx, 'COM3', FROZEN_NOW, (sa) => ctx.waitUntil(logBoard(env, sa)));
      await ctx.settle();
    }
    return { rows: ae.rows('board'), calls: feed.counts.shuttle };
  };
  assert.deepEqual(await board(makeKV()), { rows: [], calls: 1 }, 'not collecting: nothing');
  const kv = makeKV();
  await kv.put('config:collect:eta', 'on');
  const { rows, calls } = await board(kv);
  assert.equal(calls, 1, 'one call to NUS for three reads');
  assert.deepEqual(
    rows.map(named).map((r) => [r.stop, r.svc, r.plate, r.etaS]),
    [
      ['COM3', 'D2', 'PA1234A', 240],
      ['COM3', 'D2', 'PB5678B', 840],
    ],
    'each bus with a time and a plate, once: "no bus" is not a question',
  );
  assert.ok(
    rows.every((r) => named(r).dest === '' && r.doubles.length === 1),
    'no destination, location or request',
  );
  installGlobals(makeFetch({ byStop: { COM3 } }));
  const sa = await getArrivals(makeEnv(), makeCtx(), 'COM3', FROZEN_NOW, () => {
    throw new Error('logging broke');
  });
  assert.equal(sa.available, true, 'a hook that throws costs the log, never the board');
  assert.equal(sa.arrivals.length >= 2, true);
});

test('requests arriving together on a cold isolate read the version from KV once, and a clock gone backwards reads it again', async () => {
  const kv = makeKV();
  await kv.put('config:appVersion', 'univus_android_2.60.0_141');
  let reads = 0;
  const get = kv.get.bind(kv);
  kv.get = (...a) => {
    if (a[0] === 'config:appVersion') reads++;
    return get(...a);
  };
  const env = makeEnv(kv);
  await Promise.all([appVersion(env, FROZEN_NOW), appVersion(env, FROZEN_NOW), appVersion(env, FROZEN_NOW)]);
  assert.equal(reads, 1);
  await kv.put('config:appVersion', 'univus_android_2.61.0_142');
  assert.equal(await appVersion(env, FROZEN_NOW - 1000), 'univus_android_2.61.0_142', 'as every other KV memo does');
});

test('a refused call says what NUS sent back: the server and the start of the body, credentials blanked', async () => {
  const base = makeFetch({});
  installGlobals(async (input, init) =>
    String(typeof input === 'string' ? input : input.url).endsWith('/shuttle-service')
      ? new Response(
          '<html><head><title>503 Service Temporarily Unavailable</title></head><body>{"token":"eyJhbGciOi.eyJzdWIiOi.c2lnbmF0"}</body></html>',
          {
            status: 503,
            headers: { server: 'nginx/1.24' },
          },
        )
      : base(input, init),
  );
  await assert.rejects(fetchArrivals(makeEnv(), 'COM3', FROZEN_NOW), (err) => {
    assert.equal(err.message, 'shuttle-service HTTP 503', 'the message stays bare: a body could hold a refusal code');
    const said = failureReason(err);
    assert.match(said, /^shuttle-service HTTP 503: server nginx\/1\.24, 503 Service Temporarily Unavailable/);
    assert.ok(!said.includes('eyJhbGciOi'), said);
    return true;
  });
});

test('a 5xx body with a refusal code in it is still a feed failure, not a refused version', async () => {
  const base = makeFetch({});
  installGlobals(async (input, init) =>
    String(typeof input === 'string' ? input : input.url).endsWith('/shuttle-service')
      ? new Response('Service Unavailable. Request id 8f10009c', { status: 503 })
      : base(input, init),
  );
  await assert.rejects(fetchArrivals(makeEnv(), 'COM3', FROZEN_NOW), (err) => {
    assert.equal(causeOf(err.message), 'feed');
    assert.match(failureReason(err), /8f10009c/);
    return true;
  });
});
