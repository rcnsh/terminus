import test from 'node:test';
import assert from 'node:assert/strict';

import { asRider, installGlobals, keyed, makeCtx, makeEnv, makeFetch, withApiKey, withRider } from './_stubs.mjs';
import worker from '../src/index.ts';

const BASE = 'https://bus.example.test';
const CLOSES = Date.parse('2026-10-07T23:00:00+08:00');
const after = (s) => CLOSES + s * 1_000;
const NOTE = 'No live data for some services';
const D1_IN_4 = [{ name: 'D1', arrivalTime: '4', nextArrivalTime: '-', passengers: 'low', arrivalTime_veh_plate: 'PD1' }];

function counting(cache) {
  const match = cache.match.bind(cache);
  const reads = [];
  cache.match = (req) => {
    reads.push(new URL(typeof req === 'string' ? req : req.url).pathname);
    return match(req);
  };
  return reads;
}

function world({ env = { ...makeEnv(), LTA_ACCOUNT_KEY: 'test' } } = {}) {
  const reads = counting(installGlobals(makeFetch(), after(-60)));
  const ask = async (atMs, path, fetchImpl = makeFetch(), init = keyed(), signed = withApiKey) => {
    Date.now = () => atMs;
    globalThis.fetch = fetchImpl;
    const ctx = makeCtx();
    const from = reads.length;
    const res = await worker.fetch(new Request(BASE + path, init), await signed(env), ctx);
    await ctx.settle();
    return { body: await res.json(), reads: reads.slice(from), calls: { ...fetchImpl.counts } };
  };
  return { env, ask };
}

const ofStop = ({ board, starts }, svc) => {
  const row = board.find((r) => r.svc === svc && !r.running);
  return [row?.quality, starts?.words[0].title.replace(/^\d+ /, ''), starts?.note];
};
const FINISHED = ['ended', 'services finished for today', undefined];
const IN_DOUBT = ['unknown', 'services start later', NOTE];

const onEndpoint = (endpoint, status) => {
  const up = makeFetch();
  const fn = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.endsWith(`/${endpoint}`)) return up(input, init);
    fn.refused = (fn.refused ?? 0) + 1;
    return Response.json({ code: '?', msg: 'busy' }, { status });
  };
  fn.counts = up.counts;
  return fn;
};

const UTOWN = ['/api/arrivals?stop=UTOWN&stopped=1', 'D1'];
const KV = ['/api/arrivals?stop=16009&public=1&stopped=1', '151'];

for (const [what, [path, svc], tripPath, down, said] of [
  ['nothing', UTOWN, '/api/arrivals?stop=PGP', () => makeFetch(), FINISHED],
  ['a 503 from arrivals', UTOWN, '/api/arrivals?stop=PGP', () => onEndpoint('shuttle-service', 503), IN_DOUBT],
  ['a 429 from arrivals', UTOWN, '/api/arrivals?stop=PGP', () => onEndpoint('shuttle-service', 429), IN_DOUBT],
  ['NUS out of reach', UTOWN, '/api/arrivals?stop=PGP', () => makeFetch({ fail: true }), IN_DOUBT],
  ['a 429 from live buses, which pauses the whole feed', UTOWN, '/api/buses?svc=D1', () => onEndpoint('active-bus', 429), IN_DOUBT],
  ['a 503 from live buses, which pauses only those', UTOWN, '/api/buses?svc=D1', () => onEndpoint('active-bus', 503), FINISHED],
  ['LTA down, for a shuttle stop', UTOWN, '/api/arrivals?stop=16199&public=1', () => makeFetch({ publicStatus: 503 }), FINISHED],
  ['LTA down', KV, '/api/arrivals?stop=16199&public=1', () => makeFetch({ publicStatus: 503 }), IN_DOUBT],
  ['NUS down, for a public stop', KV, '/api/arrivals?stop=PGP', () => makeFetch({ fail: true }), FINISHED],
]) {
  test(`read just before closing, then ${what}: a service is said to have finished only if its feed is not failing`, async () => {
    const { ask } = world();
    const read = await ask(after(-5), path);
    assert.equal(read.body.available, true);
    const trip = down();
    await ask(after(2), tripPath, trip);
    assert.ok(trip.counts.shuttle + trip.counts.public + (trip.refused ?? 0) > 0, 'the other request reached the feed');
    for (const s of [3, 9]) {
      const { body, calls } = await ask(after(s), path);
      assert.deepEqual(ofStop(body, svc), said, `${s} s after closing`);
      assert.deepEqual([calls.shuttle, calls.public], [0, 0], 'the reply is still fresh: nobody is asked');
      assert.equal(body.asOf, read.body.asOf);
      assert.equal(body.available, true);
    }
  });
}

test('the breaker is looked up once for a list, only for a feed with a service that has just closed', async () => {
  const { ask } = world();
  const paths = (reads) => reads.filter((p) => p.startsWith('/breaker')).sort();
  const near = '/api/me/nearby?lat=1.3039&lon=103.7746&stopped=1';
  const nearby = (s, more) => ask(after(s), near, makeFetch(), asRider(), (env) => withRider(env, { home: { stops: ['PGP'] }, ...more }));
  const first = await nearby(-5);
  assert.ok(first.body.stops.length > 1);
  const before = await nearby(-1);
  assert.deepEqual(paths(before.reads), [], 'before closing a fresh reply is enough');
  const closing = await nearby(5);
  assert.deepEqual(paths(closing.reads), ['/breaker', '/breaker/shuttle-service'], 'once, however many stops');
  assert.equal(closing.reads.length, before.reads.length + 2);
  assert.deepEqual([closing.calls.shuttle, closing.calls.public], [0, 0]);
  await nearby(50);
  const later = await nearby(52);
  assert.deepEqual(paths(later.reads), [], 'nor once any reply that young was read after closing');
});

test('a feed known to be failing changes nothing on a fresh reply but what is said of the services that closed', async () => {
  const up = () => makeFetch({ byStop: { UTOWN: D1_IN_4 } });
  const [healthy, failing] = [world(), world()];
  const bodies = [];
  for (const [{ ask }, down] of [
    [healthy, makeFetch()],
    [failing, makeFetch({ fail: true })],
  ]) {
    installGlobals(null, after(-60));
    await ask(after(-5), UTOWN[0], up());
    await ask(after(2), '/api/arrivals?stop=PGP', down);
    bodies.push((await ask(after(4), UTOWN[0], up())).body);
  }
  const [well, ill] = bodies;
  const d1 = (b) => b.board.find((r) => r.svc === 'D1');
  assert.deepEqual([d1(well).running, d1(well).quality], [true, 'live'], 'its last bus is still on the way');
  assert.deepEqual(d1(ill), d1(well));
  const { starts: a, board: wellBoard, ...restWell } = well;
  const { starts: b, board: illBoard, ...restIll } = ill;
  assert.deepEqual(restIll, restWell);
  const but = (board) => board.map((r) => (r.running ? r : { ...r, quality: '' }));
  assert.deepEqual(but(illBoard), but(wellBoard));
  assert.deepEqual([a.note, b.note], [undefined, NOTE]);
});

test('with a time for every bus and nothing newly closed, a failing feed is not said to have live data missing', async () => {
  const { ask } = world();
  const noon = Date.parse('2026-10-07T20:00:00+08:00');
  const up = () => makeFetch({ byStop: { UTOWN: [...D1_IN_4, { ...D1_IN_4[0], name: 'D2' }] } });
  await ask(noon, UTOWN[0], up());
  await ask(noon + 2_000, '/api/arrivals?stop=PGP', makeFetch({ fail: true }));
  const { body, reads } = await ask(noon + 5_000, UTOWN[0], up());
  assert.deepEqual(
    body.board.filter((r) => r.running).map((r) => r.quality),
    ['live', 'live'],
  );
  assert.equal(body.starts.note, undefined);
  assert.equal(body.starts.words[0].title, '3 services finished for today');
  assert.ok(!reads.some((p) => p.startsWith('/breaker')));
});

const listed = (body, code) => body.stops.find((s) => s.stop.code === code);
const PINNED = (...codes) => `/api/me/stops?codes=${codes.join()}&stopped=1`;
const asMe = [asRider(), (env) => withRider(env)];

test('when the feed fails for one stop of a list, its other stops do not call a service finished in the same reply', async () => {
  const { ask } = world();
  await ask(after(-20), PINNED('PGP'), makeFetch(), ...asMe);
  await ask(after(-5), PINNED('UTOWN'), makeFetch(), ...asMe);
  const { body, calls } = await ask(after(2), PINNED('PGP', 'UTOWN'), makeFetch({ fail: true }), ...asMe);
  assert.equal(calls.shuttle, 1, 'only PGP was due');
  assert.deepEqual(ofStop(listed(body, 'PGP'), 'D2'), IN_DOUBT);
  assert.deepEqual(ofStop(listed(body, 'UTOWN'), 'D1'), IN_DOUBT);
});
