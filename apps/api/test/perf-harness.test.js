import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import http from 'node:http';
import http2 from 'node:http2';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import tls from 'node:tls';
import vm from 'node:vm';
import { gunzipSync } from 'node:zlib';
import { Waits, buildIn, dexoptStatus, readLine, refusedIn } from '../../../scripts/perf/android-log.mjs';
import { Canary } from '../../../scripts/perf/canary.mjs';
import { atEdge, cacheControlFor, encodingFor, parseHeaderRules } from '../../../scripts/perf/edge.mjs';
import {
  agedAnswer,
  parseLogLine,
  parseMark,
  sinceLaunched,
  startedAs,
  sumOfWaits,
  summaryOf,
  trafficBetween,
} from '../../../scripts/perf/ios-log.mjs';
import { KeptRuns, reportOfJobs, sameCardAt, sameDayAt, takeJob } from '../../../scripts/perf/ios-runs.mjs';
import { createLink, loopbackTarget, makeCertificate } from '../../../scripts/perf/link.mjs';
import { countIn } from '../../../scripts/perf/mac.mjs';
import { benchIn, parseMark as parseMacMark } from '../../../scripts/perf/mac-app.mjs';
import { PROFILES, profileNamed } from '../../../scripts/perf/profiles.mjs';
import { reportOf } from '../../../scripts/perf/report.mjs';
import { SteadySpeed, makeResult, median, p90, problemsIn } from '../../../scripts/perf/results.mjs';
import { StopTaking, takeRuns, wholePaths } from '../../../scripts/perf/runs.mjs';
import { Lane, LaneWriter, ShapedSocket, Turns } from '../../../scripts/perf/shape.mjs';

function fakeClock() {
  let now = 0;
  let serial = 0;
  const due = new Map();
  return {
    now: () => now,
    at(time, run) {
      const id = ++serial;
      due.set(id, { time, run, id });
      return () => due.delete(id);
    },
    runUntil(end) {
      for (;;) {
        const next = [...due.values()].filter((d) => d.time <= end).sort((a, b) => a.time - b.time || a.id - b.id)[0];
        if (!next) break;
        due.delete(next.id);
        now = Math.max(now, next.time);
        next.run();
      }
      now = end;
    },
  };
}

const lane = (clock, over = {}) => new Lane({ bitsPerSecond: 8_000_000, delayMs: 50, clock, ...over });

test('a lane sends one thing after another, and each arrives a delay later', () => {
  const clock = fakeClock();
  const l = lane(clock);
  assert.deepEqual(l.reserve(1_000), { sentAt: 1, arrivesAt: 51 });
  assert.deepEqual(l.reserve(2_000), { sentAt: 3, arrivesAt: 53 });
  clock.runUntil(100);
  assert.deepEqual(l.reserve(1_000), { sentAt: 101, arrivesAt: 151 });
  assert.equal(l.bytes, 4_000);
});

test('slow4g carries 200 kB down in one second', () => {
  const clock = fakeClock();
  const down = new Lane({ bitsPerSecond: PROFILES.slow4g.downBitsPerSecond, delayMs: 75, clock });
  const got = [];
  new LaneWriter(down, { deliver: (chunk) => got.push(chunk.length) }).send(Buffer.alloc(200_000), () => {});
  clock.runUntil(1_074);
  assert.ok(got.reduce((a, b) => a + b, 0) < 200_000);
  clock.runUntil(1_075.001);
  assert.equal(
    got.reduce((a, b) => a + b, 0),
    200_000,
  );
});

test('two connections share the bandwidth of one lane', () => {
  const clock = fakeClock();
  const shared = lane(clock);
  const done = {};
  for (const name of ['a', 'b']) {
    new LaneWriter(shared, { deliver() {} }).send(Buffer.alloc(100_000), () => (done[name] = clock.now()));
  }
  clock.runUntil(1_000);
  assert.ok(done.a > 190 && done.a <= 200.001, `a finished at ${done.a}`);
  assert.ok(done.b > 190 && done.b <= 200.001, `b finished at ${done.b}`);
});

test('a timer that fires a little late does not slow the lane down', () => {
  const clock = fakeClock();
  const late = { now: clock.now, at: (time, run) => clock.at(time + 1, run) };
  const l = lane(late);
  let end = 0;
  new LaneWriter(l, { deliver() {} }).send(Buffer.alloc(400_000), () => (end = clock.now()));
  clock.runUntil(2_000);
  assert.ok(end >= 400 && end <= 402, `sent by ${end}`);
});

class FakeSocket extends EventEmitter {
  written = [];
  ended = false;
  pause() {}
  resume() {}
  write(chunk) {
    this.written.push(chunk);
  }
  end() {
    this.ended = true;
  }
  destroy() {}
}

test('a new connection pays its handshake once, before the first byte', () => {
  const clock = fakeClock();
  const raw = new FakeSocket();
  const fast = { bitsPerSecond: 1e12, delayMs: 75, clock };
  const socket = new ShapedSocket(raw, { up: new Lane(fast), down: new Lane(fast), handshakeMs: 300 });
  const read = () => socket.read()?.toString() ?? null;
  raw.emit('data', Buffer.from('hello'));
  clock.runUntil(374);
  assert.equal(read(), null);
  clock.runUntil(376);
  assert.equal(read(), 'hello');
  raw.emit('data', Buffer.from('again'));
  clock.runUntil(450);
  assert.equal(read(), null);
  clock.runUntil(452);
  assert.equal(read(), 'again');
  socket.write('reply');
  clock.runUntil(526);
  assert.equal(raw.written.length, 0);
  clock.runUntil(528);
  assert.equal(Buffer.concat(raw.written).toString(), 'reply');
});

const HANDSHAKES = [
  ['wifi', 1],
  ['wifi', 2],
  ['slow4g', 1],
  ['slow4g', 2],
];

function uplink(name) {
  const clock = fakeClock();
  const { rttMs, upBitsPerSecond } = PROFILES[name];
  const up = new Lane({ bitsPerSecond: upBitsPerSecond, delayMs: rttMs / 2, clock });
  const connect = (openAt) => {
    const arrived = [];
    const writer = new LaneWriter(up, { openAt, deliver: () => arrived.push(clock.now()) });
    return { arrived, send: (bytes) => writer.send(Buffer.alloc(bytes), () => {}) };
  };
  return { clock, connect, rttMs, wireMs: (bytes) => (bytes * 8_000) / upBitsPerSecond };
}

const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 0.001, `${what}: ${actual}, not ${expected}`);

for (const [name, trips] of HANDSHAKES) {
  test(`${name}, a handshake of ${trips} round trips: a connection opening beside one in use does not delay it`, () => {
    const { clock, connect, rttMs, wireMs } = uplink(name);
    const inUse = connect(0);
    const opening = connect(trips * rttMs);
    opening.send(1_000);
    clock.runUntil(1);
    inUse.send(600);
    clock.runUntil(10_000);
    near(inUse.arrived[0], 1 + wireMs(600) + rttMs / 2, 'the one in use');
    near(opening.arrived[0], trips * rttMs + wireMs(1_000) + rttMs / 2, 'the one opening');
  });

  test(`${name}, a handshake of ${trips} round trips: a connection alone pays it once, and a later request does not`, () => {
    const { clock, connect, rttMs, wireMs } = uplink(name);
    const alone = connect(trips * rttMs);
    alone.send(1_000);
    clock.runUntil(5_000);
    near(alone.arrived[0], trips * rttMs + wireMs(1_000) + rttMs / 2, 'its first request');
    alone.send(600);
    clock.runUntil(10_000);
    near(alone.arrived[1], 5_000 + wireMs(600) + rttMs / 2, 'its second');
  });
}

test('a timer that ends a handshake a little late does not make it longer', () => {
  const clock = fakeClock();
  const late = { now: clock.now, at: (time, run) => clock.at(time + 1, run) };
  let arrived = null;
  new LaneWriter(lane(late), { openAt: 100, deliver: () => (arrived = clock.now()) }).send(Buffer.alloc(1_000), () => {});
  clock.runUntil(1_000);
  assert.equal(arrived, 152);
});

test('a small reply waits for the frame on the wire and nothing else of a big one', async () => {
  const clock = fakeClock();
  const slow = new Lane({ bitsPerSecond: PROFILES.slow4g.downBitsPerSecond, delayMs: 75, clock });
  const socket = new ShapedSocket(new FakeSocket(), { up: lane(clock), down: slow, handshakeMs: 0 });
  const turns = new Turns(socket, async () => {});
  const settle = () => new Promise((done) => setImmediate(done));
  const FRAME = 16_384;
  let bigFrames = 0;
  const nextOfBig = () =>
    turns.take(() => {
      bigFrames++;
      socket.write(Buffer.alloc(FRAME), nextOfBig);
    });
  nextOfBig();
  await settle();
  clock.runUntil(40);
  let smallWritten = false;
  let smallSentAt = null;
  turns.take(() => {
    smallWritten = true;
    socket.write(Buffer.alloc(1_000), () => (smallSentAt = clock.now()));
  });
  await settle();
  assert.equal(smallWritten, false, 'its turn comes when the frame has gone');
  for (let now = 41; now < 400; now++) {
    clock.runUntil(now);
    await settle();
  }
  const frameMs = (FRAME * 8_000) / 1_600_000;
  assert.ok(smallSentAt >= frameMs && smallSentAt <= frameMs + 5 + 2, `sent at ${smallSentAt}, one frame is ${frameMs}`);
  assert.ok(bigFrames >= 4, `the big one went on: ${bigFrames} frames`);
});

async function linkTo(t, answer, over = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'perf-test-'));
  const [targetSocket, linkSocket] = [join(dir, 'target'), join(dir, 'link')];
  const target = http.createServer(answer).listen(targetSocket);
  await once(target, 'listening');
  const agent = new http.Agent({ keepAlive: true });
  agent.createConnection = () => net.connect(targetSocket);
  const log = new EventEmitter();
  const profile = { rttMs: 0, downBitsPerSecond: 800_000, upBitsPerSecond: 80_000_000 };
  const link = createLink({
    profile,
    target: 'localhost:80',
    tls: makeCertificate(),
    agent,
    log: (e) => log.emit(e.type, e),
    ...over,
  });
  link.server.listen(linkSocket);
  await once(link.server, 'listening');
  const client = http2.connect('https://localhost', {
    createConnection: () => tls.connect({ path: linkSocket, ALPNProtocols: ['h2'], rejectUnauthorized: false }),
    settings: { initialWindowSize: 6_000_000 },
  });
  t.after(async () => {
    client.destroy();
    await link.close();
    target.closeAllConnections();
    target.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await once(client, 'connect');
  client.setLocalWindowSize(16_000_000);
  return { link, log, client };
}

test('over HTTP/2, a small reply goes in between the parts of a big one asked for first', async (t) => {
  const big = 1_000_000;
  const profile = { rttMs: 0, downBitsPerSecond: 80_000_000, upBitsPerSecond: 80_000_000 };
  const { link, client } = await linkTo(t, (req, res) => res.end(Buffer.alloc(req.url === '/big' ? big : 10)), { profile });
  const got = { '/big': 0, '/small': 0 };
  const ask = (path) => client.request({ ':path': path }).on('data', (chunk) => (got[path] += chunk.length));
  const first = ask('/big');
  await once(first, 'data');
  await once(ask('/small'), 'end');
  assert.equal(got['/small'], 10);
  assert.ok(got['/big'] < big / 2, `${got['/big']} bytes of the big reply came first`);
  await once(first, 'end');
  assert.equal(got['/big'], big);
  assert.deepEqual([link.counts().requests, link.counts().connections], [2, 1]);
});

test('the counts name the replies that said no, until the next mark', async (t) => {
  const { link, client } = await linkTo(t, (req, res) => {
    if (req.url === '/cut') return req.socket.destroy();
    res.writeHead(Number(req.url.slice(1, 4))).end();
  });
  for (const path of ['/200', '/304', '/404?x=1', '/500', '/cut']) await once(client.request({ ':path': path }).resume(), 'end');
  const failed = [
    { status: 404, path: '/404' },
    { status: 500, path: '/500' },
    { status: 502, path: '/cut' },
  ];
  assert.deepEqual(link.counts().failed, failed);
  assert.deepEqual(link.mark('next').failed, failed);
  assert.deepEqual(link.counts().failed, []);
});

test('a request the client gave up on is no failed reply', async (t) => {
  const { link, log, client } = await linkTo(t, (req, res) => setTimeout(() => res.end(), 300));
  const logged = once(log, 'request');
  const asked = client.request({ ':path': '/account/', ':method': 'POST' }).on('error', () => {});
  asked.write('half of it');
  await new Promise((done) => setTimeout(done, 50));
  asked.close(http2.constants.NGHTTP2_CANCEL);
  assert.equal((await logged)[0].aborted, true);
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(link.counts().failed, []);
});

test('over HTTP/2, about one frame of a big reply arrives ahead of a small one, not the three Node would buffer', async (t) => {
  const FRAME = 16_384;
  const asked = new EventEmitter();
  const profile = { rttMs: 0, downBitsPerSecond: 4_000_000, upBitsPerSecond: 80_000_000 };
  const { client } = await linkTo(
    t,
    (req, res) => {
      asked.emit(req.url);
      res.end(Buffer.alloc(req.url === '/big' ? 2_000_000 : 1_000));
    },
    { profile },
  );
  let big = 0;
  const ask = (path) => client.request({ ':path': path }).on('error', () => {});
  const first = ask('/big').on('data', (chunk) => (big += chunk.length));
  await once(first, 'data');
  const ahead = [];
  for (let i = 0; i < 6; i++) {
    const reached = once(asked, '/small').then(() => big);
    const small = ask('/small').resume();
    const before = await reached;
    await once(small, 'end');
    ahead.push(big - before);
  }
  assert.ok(median(ahead) < 2 * FRAME, `bytes ahead of each small reply: ${ahead}`);
});

test('a request the client cancels is logged as aborted, before its answer or in the middle of it', async (t) => {
  const target = new EventEmitter();
  const { log, client } = await linkTo(t, (req, res) => {
    if (req.url === '/never') target.emit('asked');
    else res.end(Buffer.alloc(req.url === '/big' ? 400_000 : 10));
  });
  const ask = (path) => client.request({ ':path': path }).on('error', () => {});
  const logged = async () => (await once(log, 'request'))[0];

  const whole = logged();
  ask('/ok').resume();
  assert.equal((await whole).aborted, false);

  const unanswered = logged();
  const never = ask('/never');
  await once(target, 'asked');
  never.close(http2.constants.NGHTTP2_CANCEL);
  assert.equal((await unanswered).aborted, true);

  const partial = logged();
  const big = ask('/big');
  await once(big, 'data');
  big.close(http2.constants.NGHTTP2_CANCEL);
  assert.equal((await partial).aborted, true);
});

test('with real dates, a reply a client may keep is dated now, and one it may not keeps the clock of the target', async (t) => {
  const date = 'Wed, 07 Oct 2026 02:00:00 GMT';
  const answer = (req, res) => {
    res.writeHead(200, { date, 'cache-control': req.url === '/kept' ? 'public, max-age=3600' : 'no-store' });
    res.end();
  };
  const dateOf = async (client, path) => (await once(client.request({ ':path': path }).resume(), 'response'))[0].date;
  const { client } = await linkTo(t, answer, { realDates: true });
  assert.ok(Math.abs(Date.parse(await dateOf(client, '/kept')) - Date.now()) < 60_000);
  assert.equal(await dateOf(client, '/live'), date);
  const { client: plain } = await linkTo(t, answer);
  assert.equal(await dateOf(plain, '/kept'), date);
});

test('the service worker is given the clock of the page, and no other file is touched', async (t) => {
  const answer = (_req, res) => res.end('globalThis.at = Date.now();');
  const { client } = await linkTo(t, answer, { workerClockMs: 3_600_000 });
  const bodyOf = async (path) => (await client.request({ ':path': path }).setEncoding('utf8').toArray()).join('');
  const at = (code) => vm.runInNewContext(`${code}; at`);
  assert.ok(Math.abs(at(await bodyOf('/sw.js')) - Date.now() - 3_600_000) < 60_000);
  assert.ok(Math.abs(at(await bodyOf('/app/app.js')) - Date.now()) < 60_000);
});

test('a HEAD request over HTTP/2 is answered, and is then no longer open', async (t) => {
  const { link, log, client } = await linkTo(t, (_req, res) => res.end());
  const logged = once(log, 'request');
  const [headers] = await once(client.request({ ':method': 'HEAD', ':path': '/' }).resume(), 'response');
  assert.equal(headers[':status'], 200);
  assert.equal((await logged)[0].aborted, false);
  assert.equal(link.counts().open, 0);
});

test('the link takes no target but this machine', () => {
  assert.deepEqual(loopbackTarget('127.0.0.1:8801'), { host: '127.0.0.1', port: '8801' });
  assert.deepEqual(loopbackTarget('localhost:80'), { host: 'localhost', port: '80' });
  assert.deepEqual(loopbackTarget('[::1]:8801'), { host: '::1', port: '8801' });
  for (const target of ['terminus.run:443', '127.0.0.1.example.com:80', 'localhost@example.com:81', '0.0.0.0:8801', '127.0.0.1', ''])
    assert.throws(() => createLink({ profile: PROFILES.wifi, target }), /use 127\.0\.0\.1/, target);
});

test('the two profiles are what docs/guides/performance.md says, and a wrong name is refused', () => {
  assert.deepEqual(PROFILES, {
    wifi: { rttMs: 20, downBitsPerSecond: 30_000_000, upBitsPerSecond: 15_000_000 },
    slow4g: { rttMs: 150, downBitsPerSecond: 1_600_000, upBitsPerSecond: 750_000 },
  });
  assert.throws(() => profileNamed('5g'), /wifi or slow4g/);
});

const RULES = parseHeaderRules('# note\n/assets/*\n  X-A: b\n/vendor/*\n  Cache-Control: public, max-age=31536000, immutable\n');

test('the edge answers for files as Cloudflare does: etag, cache rules, 304, compression', () => {
  assert.equal(cacheControlFor('/vendor/x.mjs', RULES), 'public, max-age=31536000, immutable');
  assert.equal(cacheControlFor('/assets/ui.js', RULES), 'public, max-age=0, must-revalidate');
  const body = Buffer.from('const a = 1;\n'.repeat(50));
  const file = { method: 'GET', path: '/assets/ui.js', status: 200, headers: { 'content-type': 'text/javascript' }, body, rules: RULES };
  const first = atEdge({ ...file, requestHeaders: { 'accept-encoding': 'gzip' } });
  assert.equal(first.headers['content-encoding'], 'gzip');
  assert.deepEqual(gunzipSync(first.body), body);
  const again = atEdge({ ...file, requestHeaders: { 'accept-encoding': 'gzip', 'if-none-match': first.headers.etag } });
  assert.equal(again.status, 304);
  assert.equal(again.body.length, 0);
});

test('a page the edge adds the visit counter to has no etag and is sent whole every time', () => {
  const body = Buffer.from('<p>terminus</p>'.repeat(50));
  for (const headers of [
    { 'content-type': 'text/html; charset=utf-8' },
    { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-cache', etag: 'W/"landing"' },
  ]) {
    const page = { method: 'GET', path: '/', status: 200, headers, body };
    assert.equal(atEdge({ ...page, requestHeaders: {} }).headers.etag, undefined);
    const again = atEdge({ ...page, requestHeaders: { 'if-none-match': 'W/"landing", *' } });
    assert.equal(again.status, 200);
    assert.deepEqual(again.body, body);
  }
});

test('a page that carries the visit counter itself keeps the etag the Worker gave it', () => {
  const body = Buffer.from('<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js"></script>'.repeat(5));
  const headers = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-cache', etag: 'W/"landing"' };
  const page = { method: 'GET', path: '/', status: 200, headers, body };
  assert.equal(atEdge({ ...page, requestHeaders: { 'accept-encoding': 'gzip' } }).headers.etag, 'W/"landing"');
  assert.equal(atEdge({ ...page, status: 304, body: Buffer.alloc(0), requestHeaders: {} }).status, 304, 'and the 304 the Worker answers');
});

test('the manifest is compressed and revalidated, and a woff2 font is not compressed', () => {
  const file = { method: 'GET', status: 200, headers: { 'content-type': 'application/octet-stream' }, body: Buffer.alloc(500, 'a') };
  const requestHeaders = { 'accept-encoding': 'gzip' };
  const manifest = atEdge({ ...file, path: '/manifest.webmanifest', requestHeaders });
  assert.equal(manifest.headers['content-type'], 'application/manifest+json');
  assert.equal(manifest.headers['content-encoding'], 'gzip');
  const again = { ...requestHeaders, 'if-none-match': manifest.headers.etag };
  assert.equal(atEdge({ ...file, path: '/manifest.webmanifest', requestHeaders: again }).status, 304);
  assert.equal(atEdge({ ...file, path: '/assets/inter.woff2', requestHeaders }).headers['content-encoding'], undefined);
});

test('the edge leaves API caching alone and compresses only what Cloudflare compresses', () => {
  const answer = { method: 'GET', path: '/api/me', status: 200, requestHeaders: { 'accept-encoding': 'br' } };
  const json = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
  const long = atEdge({ ...answer, headers: json, body: Buffer.from(JSON.stringify({ a: 'x'.repeat(500) })) });
  assert.equal(long.headers.etag, undefined);
  assert.equal(long.headers['content-encoding'], 'br');
  assert.equal(atEdge({ ...answer, headers: json, body: Buffer.from('{}') }).headers['content-encoding'], undefined);
  const tiles = { 'content-type': 'application/vnd.pmtiles', 'cache-control': 'public, max-age=86400' };
  assert.equal(atEdge({ ...answer, headers: tiles, body: Buffer.alloc(500) }).body.length, 500);
  const encodingOf = (status, bytes, accepts) => {
    const reply = atEdge({
      ...answer,
      status,
      headers: json,
      body: Buffer.alloc(bytes, 'a'),
      requestHeaders: { 'accept-encoding': accepts },
    });
    return reply.headers['content-encoding'];
  };
  assert.deepEqual([encodingOf(200, 48, 'gzip'), encodingOf(200, 47, 'gzip'), encodingOf(200, 49, 'br')], ['gzip', undefined, undefined]);
  assert.deepEqual([encodingOf(404, 500, 'gzip'), encodingOf(403, 500, 'gzip'), encodingOf(500, 500, 'gzip')], ['gzip', 'gzip', undefined]);
  assert.equal(encodingFor('gzip, deflate, br, zstd'), 'zstd');
  assert.equal(encodingFor('identity'), null);
});

const RUNS = [100, 90, 80, 70, 60, 50, 40, 30, 20, 1_000];
const RESULT = {
  client: 'web',
  path: { id: 'P10', name: 'landing page' },
  profile: 'slow4g',
  temp: 'cold',
  runs: RUNS,
  requests: 12,
  bytes: 34_567,
  commit: '7282d908',
  date: '2026-12-23T00:00:00.000Z',
  where: 'stub+link',
};

test('median and p90 are of the sorted runs, and leave the runs in order', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median(RUNS), 65);
  assert.equal(p90(RUNS), 100);
  const r = makeResult(RESULT);
  assert.deepEqual([r.median, r.p90, r.runs], [65, 100, RUNS]);
  assert.deepEqual(problemsIn(r), []);
});

test('a result with too few runs or a field missing is refused', () => {
  assert.throws(() => makeResult({ ...RESULT, runs: [1, 2, 3] }), /runs/);
  assert.throws(() => makeResult({ ...RESULT, client: 'windows', commit: undefined }), /client, commit/);
});

test('a run that was not measured is refused, not rounded to 0', () => {
  for (const bad of [null, undefined, NaN, Infinity, 0, -1, '5', false])
    assert.throws(() => makeResult({ ...RESULT, runs: [...RUNS.slice(1), bad] }), /runs/, String(bad));
});

test('times under a millisecond keep their microseconds, in the result and in the report', () => {
  const r = makeResult({ ...RESULT, runs: Array(10).fill(0.234_56) });
  assert.deepEqual([r.median, r.p90, r.runs[0]], [0.235, 0.235, 0.235]);
  assert.match(reportOf([r]), /0\.235 \/ 0\.235/);
});

test('a run taken while the processor was slowed is taken again, and a processor that stays slow is an error', async () => {
  let yardstickNow = 1;
  const speed = new SteadySpeed({ yardstick: () => yardstickNow, mostRetakes: 5 });
  let takes = 0;
  const measured = await speed.take(async () => {
    takes++;
    yardstickNow = takes <= 2 ? 1.9 : 1.02;
    return takes;
  });
  assert.equal(measured, 4);
  assert.ok(speed.yardstickMs >= 1 && speed.yardstickMs <= 1.02);
  yardstickNow = 1.9;
  await assert.rejects(
    speed.take(async () => 0),
    /full speed/,
  );
});

test('the report has a table per profile and temperature, in path order, from the latest result', () => {
  const older = makeResult({ ...RESULT, runs: RUNS.map((x) => x * 2), date: '2026-12-22T00:00:00.000Z' });
  const other = makeResult({ ...RESULT, client: 'android', path: { id: 'P2', name: 'start' } });
  const text = reportOf([makeResult(RESULT), older, other]);
  assert.match(text, /### slow4g, cold\n\n\| Path \| web \| android \|/);
  assert.match(text, /\| P10 landing page \| 65 \/ 100 \(12 req, 34\.6 kB\) \| {2}\|/);
  assert.ok(text.indexOf('P2 start') < text.indexOf('P10 landing'));
});

test('the Mac runner reads only whole marks from the log', () => {
  assert.deepEqual(parseMacMark('perf popover_card 12.3 warm at=1500.0'), { wait: 'popover_card', ms: 12.3, temp: 'warm', at: 1500 });
  assert.equal(parseMacMark('perf popover_card 12.3 tepid at=1500.0'), null);
  assert.equal(parseMacMark(''), null);
});

test('a Mac bench build is given absolute folders, whatever --out was: it refuses any other', () => {
  const bench = benchIn({ dir: 'build/mac', name: '8787', base: 'http://localhost:8787' });
  for (const path of [bench.app, bench.binary, bench.folder]) assert.ok(isAbsolute(path), path);
  assert.equal(benchIn({ dir: '/tmp/mac', name: '8787' }).folder, '/tmp/mac/state-8787');
});

test('the Mac runner counts what reached the link within the wait', () => {
  const at = (ms) => new Date(1_000 + ms).toISOString();
  const request = (began, durationMs, more = {}) => ({
    type: 'request',
    time: at(began + durationMs),
    durationMs,
    requestBytes: 10,
    responseBytes: 100,
    aborted: false,
    ...more,
  });
  const events = [
    { type: 'connect', time: at(0) },
    { type: 'connect', time: at(60) },
    { type: 'mark', time: at(0) },
    request(-20, 30),
    request(5, 20),
    request(10, 20, { aborted: true, responseBytes: undefined }),
    request(40, 30),
    request(45, 5_000, { aborted: true, responseBytes: undefined }),
    request(55, 10),
  ];
  assert.deepEqual(countIn(events, { from: 1_000, to: 1_050 }), { requests: 4, aborted: 1, connections: 1, bytes: 140 });
});

const cardLine = (ms, temp) => `12-23 04:30:01.123  4321  4321 I perf    : perf launch_first_card ${ms} ${temp}\n`;

test('the Android log gives the app’s own waits and the system’s Displayed time, and nothing else', () => {
  assert.deepEqual(readLine('12-23 04:30:01.123  4321  4321 I perf    : perf tab_switch 151 cold nearby'), {
    wait: 'tab_switch',
    ms: 151,
    temp: 'cold',
    detail: 'nearby',
  });
  assert.equal(readLine(cardLine(267, 'warm').trimEnd()).detail, null);
  const shown = (took) =>
    readLine(`I ActivityTaskManager: Displayed sh.rcn.terminus.dev/sh.rcn.terminus.ui.MainActivity for user 0: +${took}`).ms;
  assert.equal(shown('240ms'), 240);
  assert.equal(shown('1s42ms'), 1_042);
  assert.equal(readLine('I ActivityTaskManager: Fully drawn sh.rcn.terminus.dev/.ui.MainActivity: +303ms'), null);
  assert.equal(readLine('I SomethingElse: perf is fine'), null);
});

test('a wait split across two chunks of the log is still read, before or after it is asked for', async () => {
  const waits = new Waits();
  const line = cardLine(267, 'cold');
  waits.feed(line.slice(0, 50));
  const asked = waits.next({ wait: 'launch_first_card', temp: 'cold' }, 1_000);
  waits.feed(line.slice(50));
  assert.equal((await asked).ms, 267);
  assert.equal((await waits.next({ wait: 'launch_first_card' }, 1_000)).ms, 267);
});

test('an Android wait is placed on the Mac’s clock: it ended when its line arrived, and began its own length before', async () => {
  const waits = new Waits(() => 60_000);
  waits.feed(cardLine(267, 'cold'));
  const { from, to } = await waits.next({ wait: 'launch_first_card' }, 1_000);
  assert.deepEqual([from, to], [59_733, 60_000]);
});

test('an Android result names the commit the app was built from, and an app that is no benchmark build has none', () => {
  assert.equal(buildIn('\0perf build 5cf38910+edits\0'), '5cf38910+edits');
  assert.equal(buildIn('\0perf build 5cf38910\0'), '5cf38910');
  assert.equal(buildIn('\0perf build \0https://terminus.run\0'), null);
  const waits = new Waits();
  waits.feed('12-23 04:30:01.123  4321  4321 I perf    : perf build 5cf38910\n');
  assert.equal(waits.build, '5cf38910');
});

test('a request the server refuses or breaks spoils an Android run; the app’s own reports do not', () => {
  const asked = (path, status, more = {}) => ({ type: 'request', method: 'GET', path, status, ...more });
  assert.deepEqual(
    refusedIn([
      { type: 'connect', connection: 1 },
      asked('/api/me/next?lat=1', 401),
      asked('/api/me', 200),
      asked('/api/campus', 304),
      asked('/api/timings', 429),
      asked('/api/errors', 500),
      asked('/api/buses', undefined, { aborted: true, error: 'closed early' }),
      asked('/api/lines', undefined, { error: 'connect ECONNREFUSED' }),
    ]),
    ['GET /api/me/next answered 401', 'GET /api/lines answered connect ECONNREFUSED'],
  );
});

test('a launch that was meant to be cold and came warm is refused, not counted', async () => {
  const waits = new Waits();
  waits.feed(cardLine(31, 'warm'));
  await assert.rejects(waits.next({ wait: 'launch_first_card', temp: 'cold' }, 1_000), /came warm, not cold/);
});

test('waits forgotten before an action never answer for the next one, and a miss says what was seen', async () => {
  const waits = new Waits();
  waits.feed(cardLine(267, 'cold'));
  waits.forget();
  waits.feed('I perf    : perf tab_switch 90 warm now\n');
  await assert.rejects(waits.next({ wait: 'launch_first_card' }, 1), /the app said: tab_switch 90 warm now/);
});

test('the compile state is the one of the package asked about', () => {
  const dump =
    '[sh.rcn.other]\n  arm64: [status=verify] [reason=install]\n[sh.rcn.terminus.dev]\n  arm64: [status=speed-profile] [reason=cmdline]\n';
  assert.equal(dexoptStatus(dump, 'sh.rcn.terminus.dev'), 'speed-profile');
  assert.equal(dexoptStatus(dump, 'sh.rcn.absent'), 'unknown');
});

function fakeCanary() {
  const clock = fakeClock();
  const probes = [];
  const connect = () => new Promise((done, fail) => probes.push({ done, fail }));
  const wait = async (ms) => {
    clock.runUntil(clock.now() + ms);
    await new Promise((done) => setImmediate(done));
  };
  const canary = new Canary({ connect, now: clock.now, wait });
  const probe = async (at, answeredAt = null, failure = null) => {
    clock.runUntil(at);
    const probed = canary.probe();
    const { done, fail } = probes.at(-1);
    if (answeredAt === null) return;
    clock.runUntil(answeredAt);
    if (failure) fail(failure);
    else done();
    await probed;
  };
  return { canary, clock, probe, wait, answer: () => probes.at(-1).done() };
}

test('a stall is the time a new connection waited, and one interval either side of it', async () => {
  const { canary, probe } = fakeCanary();
  await probe(1_000, 1_050);
  await probe(5_000, 7_000);
  await probe(9_000, 9_001);
  assert.deepEqual(canary.stalls, [{ from: 5_000, to: 7_000 }]);
  assert.equal(await canary.stalledIn({ from: 900, to: 4_700 }), false);
  assert.equal(await canary.stalledIn({ from: 900, to: 4_800 }), true);
  assert.equal(await canary.stalledIn({ from: 5_500, to: 5_600 }), true);
  assert.equal(await canary.stalledIn({ from: 7_200, to: 8_000 }), true);
  assert.equal(await canary.stalledIn({ from: 7_300, to: 8_000 }), false);
});

test('a connection still unanswered is a stall already, and a calm canary has none', async () => {
  const { canary, clock, probe, wait, answer } = fakeCanary();
  await probe(1_000);
  assert.equal(await canary.stalledIn({ from: 0, to: 700 }), false);
  assert.equal(await canary.stalledIn({ from: 0, to: 1_010 }), true, 'waits until the probe is known to be slow');
  let calmAt = null;
  const calm = canary.calm().then(() => (calmAt = clock.now()));
  for (let i = 0; i < 20; i++) await wait(10);
  assert.equal(calmAt, null);
  const answeredAt = clock.now();
  answer();
  await calm;
  assert.ok(calmAt > answeredAt + 250, `calm at ${calmAt}, answered at ${answeredAt}`);
});

test('a canary that cannot connect counts that time as a stall, says why, and sees again once it connects', async () => {
  const { canary, probe } = fakeCanary();
  await probe(1_000, 1_001, new Error('refused'));
  assert.equal(canary.failure, 'refused');
  assert.match(canary.why(), /can't connect: refused/);
  assert.equal(await canary.stalledIn({ from: 800, to: 1_000 }), true);
  await probe(2_000, 2_001);
  assert.equal(canary.failure, null);
  assert.equal(canary.why(), '');
  assert.equal(await canary.stalledIn({ from: 1_600, to: 2_000 }), false);
});

test('a run timed on another clock, or with no times, is refused and not passed as clean', async () => {
  const clock = fakeClock();
  clock.runUntil(50_000);
  const wait = async (ms) => clock.runUntil(clock.now() + ms);
  const canary = new Canary({ connect: async () => {}, now: clock.now, wait });
  canary.stalls.push({ from: 50_000, to: 58_000 });
  clock.runUntil(60_000);
  assert.equal(await canary.stalledIn({ from: 51_000, to: 52_000 }), true);
  for (const span of [
    { from: 10, to: 20 },
    {},
    { from: 52_000, to: 51_000 },
    { from: 70_000, to: 80_000 },
    { from: 51_000, to: Number.NaN },
  ])
    await assert.rejects(canary.stalledIn(span), RangeError, JSON.stringify(span));
  const visit = async () => [{ id: 'P3', temp: 'cold', ms: 5 }];
  await assert.rejects(takeRuns({ runs: 2, visit, canary, say: quiet }), RangeError);
});

test('a canary whose connections never answer stops waiting for calm, and says so', async () => {
  const { canary, clock, probe } = fakeCanary();
  await probe(1_000);
  clock.runUntil(1_200);
  await assert.rejects(canary.calm(), /still stalling after 120 s/);
});

const stalledAt = (...times) => ({
  now: () => 0,
  calm: async () => {},
  stalledIn: async ({ from, to }) => times.some((at) => at >= from && at <= to),
});
const quiet = () => {};

test('only the paths a stall overlapped are taken again, and each says how often', async () => {
  let at = 0;
  const visit = async () => {
    at += 100;
    return [
      { id: 'P3', temp: 'cold', from: at, to: at + 10, ms: at },
      {
        id: 'P1',
        temp: 'cold',
        spans: [
          { from: at + 20, to: at + 25 },
          { from: at + 30, to: at + 40 },
        ],
        ms: at,
      },
    ];
  };
  const { parts } = await takeRuns({ runs: 3, visit, canary: stalledAt(235, 335), say: quiet });
  const byId = Object.fromEntries(parts.map((p) => [p.id, p]));
  assert.deepEqual([byId.P3.taken.map((t) => t.ms), byId.P3.retaken], [[100, 200, 300], 0]);
  assert.deepEqual([byId.P1.taken.map((t) => t.ms), byId.P1.retaken], [[100, 400, 500], 2]);
});

test('a path that stalls past the limit is lost, and the others are kept', async () => {
  let visits = 0;
  const visit = async () => {
    visits++;
    return [
      { id: 'P3', temp: 'cold', from: 0, to: 1, ms: 5 },
      { id: 'P5', temp: 'cold', from: 9, to: 9, ms: 5 },
    ];
  };
  const { parts } = await takeRuns({ runs: 2, visit, canary: stalledAt(9), mostRetakes: 4, say: quiet });
  const { whole, lost } = wholePaths(parts, 2);
  assert.equal(visits, 5);
  assert.deepEqual(
    whole.map((p) => p.id),
    ['P3'],
  );
  assert.deepEqual(lost, ['P5 cold: 0 of 2 runs, local connections stalled in 5 runs']);
});

test('a run that fails is taken again and counted, as a retake when connections were stalling', async () => {
  const failing = (times) => {
    let left = times;
    return async () => {
      if (left-- > 0) throw new Error('the app stopped');
      return [{ id: 'P3', temp: 'cold', from: 5, to: 6, ms: 5 }];
    };
  };
  const take = (times, canary) => takeRuns({ runs: 2, visit: failing(times), canary, say: quiet });
  const crashed = (await take(2, stalledAt())).parts[0];
  assert.deepEqual([crashed.taken.length, crashed.retried, crashed.retaken], [2, 2, 0]);
  const stalled = (await take(4, stalledAt(0))).parts[0];
  assert.deepEqual([stalled.taken.length, stalled.retried, stalled.retaken], [2, 0, 4]);
  assert.deepEqual(await take(3, stalledAt()), { parts: [], why: 'the app stopped' });
});

test('runs go on from the ones kept on an earlier lease, and being told to stop loses none', async () => {
  let ms = 0;
  const visit = async () => {
    if (++ms === 3) throw new StopTaking('out of time');
    return [{ id: 'P3', temp: 'cold', from: ms * 10, to: ms * 10, ms }];
  };
  let kept = [];
  const save = (parts) => (kept = JSON.parse(JSON.stringify(parts)));
  await assert.rejects(takeRuns({ runs: 4, visit, canary: stalledAt(10), save, say: quiet }), /out of time/);
  assert.deepEqual([kept[0].taken.map((t) => t.ms), kept[0].retaken], [[2], 1]);
  const { parts } = await takeRuns({ runs: 4, visit, canary: stalledAt(50), kept, save, say: quiet });
  assert.deepEqual([parts[0].taken.map((t) => t.ms), parts[0].retaken, parts[0].retried], [[2, 4, 6, 7], 2, 0]);
  assert.deepEqual(kept, parts);
  const again = await takeRuns({ runs: 4, visit: () => assert.fail('nothing is missing'), canary: stalledAt(), kept, say: quiet });
  assert.deepEqual(again.parts, parts);
});

test('a path that later runs stop measuring is given up, and the rest finish', async () => {
  let visits = 0;
  const visit = async () => {
    visits++;
    const run = (id) => ({ id, temp: 'cold', from: 0, to: 1, ms: 5 });
    return visits === 1 ? [run('P3'), run('P5')] : [run('P3')];
  };
  const { parts } = await takeRuns({ runs: 3, visit, canary: stalledAt(), say: quiet });
  const { whole, lost } = wholePaths(parts, 3);
  assert.equal(visits, 4);
  assert.deepEqual(
    whole.map((p) => p.id),
    ['P3'],
  );
  assert.deepEqual(lost, ['P5 cold: 1 of 3 runs, no run measured it 3 times in a row']);
});

test('runs that keep failing while connections stall say how the last one failed', async () => {
  const said = [];
  const stalling = {
    now: () => 0,
    calm: async () => {},
    stalledIn: async () => true,
    why: () => ", and the stall canary can't connect: refused",
  };
  const visit = async () => {
    throw new Error('no map_first_bus in 45 s');
  };
  const { why } = await takeRuns({ runs: 2, visit, canary: stalling, mostRetakes: 3, say: (text) => said.push(text) });
  assert.match(why, /stalled in 4 runs, and the stall canary can't connect: refused, the last ending: no map_first_bus in 45 s/);
  assert.equal(said.filter((text) => /again after a stall: no map_first_bus/.test(text)).length, 4);
});

test('when connections never calm down, the runs already taken are kept', async () => {
  let calms = 0;
  const canary = {
    ...stalledAt(),
    calm: async () => {
      if (++calms > 2) throw new Error('local connections were still stalling after 120 s');
    },
  };
  const visit = async () => [{ id: 'P3', temp: 'cold', from: 0, to: 1, ms: 5 }];
  const { parts } = await takeRuns({ runs: 5, visit, canary, say: quiet });
  assert.deepEqual([parts[0].taken.length, parts[0].why], [2, 'local connections were still stalling after 120 s']);
});

test('a sample one part of the job left short is refused, whatever the other parts took', async () => {
  let left = 2;
  const crashes = async () => {
    if (left-- <= 0) throw new Error('the app stopped');
    return [{ id: 'P5', profile: 'wifi', temp: 'cold', from: 0, to: 1, ms: 5 }];
  };
  const some = (await takeRuns({ runs: 5, visit: crashes, canary: stalledAt(), say: quiet })).parts;
  const path = (id, taken, more = {}) => ({
    id,
    profile: 'wifi',
    temp: 'cold',
    taken: Array(taken).fill({}),
    why: null,
    retaken: 1,
    retried: 0,
    ...more,
  });
  const { whole, lost } = wholePaths([...some, path('P5', 5), path('P3', 5), path('P3', 5, { retaken: 2, retried: 1 })], 10);
  assert.deepEqual(
    whole.map((p) => [p.id, p.taken.length, p.retaken, p.retried]),
    [['P3', 10, 3, 1]],
  );
  assert.deepEqual(lost, ['P5 wifi cold: 7 of 10 runs, the app stopped']);
});

test('a result may say how many runs were taken again, and one from before that still reads', () => {
  assert.equal(makeResult({ ...RESULT, retaken: 2, retried: 0 }).retaken, 2);
  assert.deepEqual(problemsIn(makeResult(RESULT)), []);
  assert.throws(() => makeResult({ ...RESULT, retaken: -1, retried: 'one' }), /retaken, retried/);
});

test('the iPhone runner reads the app’s own log lines and nothing else', () => {
  const said = 'perf launch_first_frame 2793.0 cold from=1000.5 until=3793.5 since_launched=793';
  assert.deepEqual(parseMark(said), {
    metric: 'launch_first_frame',
    ms: 2793,
    start: 'cold',
    from: 1000.5,
    until: 3793.5,
    since_launched: '793',
  });
  assert.equal(parseLogLine(JSON.stringify({ eventMessage: said })).ms, 2793);
  assert.equal(parseLogLine('Filtering the log data using "subsystem"'), null);
  assert.equal(parseLogLine('{"eventMessage":"something else"}'), null);
  assert.equal(parseLogLine('{cut off'), null);
});

test('traffic counts what reached the link in the wait, and the bytes answered by its end', () => {
  const at = (ms) => new Date(ms).toISOString();
  const request = (ended, durationMs, bytes) => ({ type: 'request', time: at(ended), durationMs, requestBytes: 100, responseBytes: bytes });
  const entries = [
    { type: 'connect', time: at(900) },
    { type: 'connect', time: at(1_010) },
    request(1_005, 50, 1),
    request(1_200, 100, 2_000),
    request(1_900, 700, 5_000),
    request(2_100, 20, 9_000),
    { type: 'mark', time: at(1_100) },
  ];
  assert.deepEqual(trafficBetween(entries, 1_000, 1_500), { requests: 2, connections: 1, bytes: 2_100 });
});

test('a path of several waits is their sum, and a summary keeps each wait', () => {
  const run = (ms) =>
    sumOfWaits({ open: { ms, requests: 0, connections: 0, bytes: 0 }, start: { ms: 100, requests: 8, connections: 4, bytes: 900 } });
  assert.equal(run(50).ms, 150);
  const summary = summaryOf([run(50), run(70), run(60)]);
  assert.deepEqual(summary.runs, [150, 170, 160]);
  assert.equal(summary.connections, 4);
  assert.deepEqual(summary.waits.open, { median: 60, p90: 70, requests: 0, connections: 0 });
  assert.equal('waits' in summaryOf([{ ms: 1, requests: 0, connections: 0, bytes: 0 }]), false);
});

test('an iPhone wait that came cold when warm was asked for, or the reverse, is refused', () => {
  const mark = parseMark('perf launch_first_card 3486.0 cold from=1000 until=4486 since_launched=886');
  assert.throws(() => startedAs(mark, 'warm'), /launch_first_card came cold, not warm/);
  assert.throws(() => startedAs({ ...mark, start: 'warm' }, 'cold'), /came warm, not cold/);
  const launched = sinceLaunched(startedAs(mark, 'cold'));
  assert.deepEqual([launched.ms, launched.from, launched.until], [886, 3600, 4486]);
});

test('a sum of waits is checked for stalls in each wait, not in the pauses between them', () => {
  const wait = (from, to) => ({ ms: to - from, from, to, requests: 0, connections: 0, bytes: 0 });
  assert.deepEqual(sumOfWaits({ open: wait(1, 5), start: wait(100, 130) }).spans, [
    { from: 1, to: 5 },
    { from: 100, to: 130 },
  ]);
});

const TABS = { profile: 'wifi', name: 'tabs', temp: 'cold' };
const OPEN = { profile: 'wifi', name: 'open', temp: 'cold' };

function keptIn(t, key = { commit: 'aaaa1111', build: 'b1' }) {
  const dir = mkdtempSync(join(tmpdir(), 'perf-kept-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, kept: new KeptRuns(dir, key) };
}

function visits(outcome = () => null) {
  let at = 0;
  return async () => {
    const visit = ++at;
    const err = outcome(visit);
    if (err) throw err;
    return ['P3', 'P5'].map((id) => ({ id, temp: 'cold', from: visit, to: visit, ms: visit }));
  };
}

test('iPhone runs carry on across leases, and a lease that ends stops the group at once', async (t) => {
  const { dir, kept } = keptIn(t);
  const gone = new Error('the lease is over');
  const isOver = (err) => err === gone;
  const first = { job: TABS, runs: 5, canary: stalledAt(), kept, say: quiet, isOver };
  const { over } = await takeJob({ ...first, visit: visits((n) => (n === 2 ? new Error('a tap missed') : n > 4 ? gone : null)) });
  assert.equal(over, gone);
  assert.equal(kept.of(TABS)[0].taken.length, 3);
  const next = new KeptRuns(dir, { commit: 'aaaa1111', build: 'b1' });
  assert.equal((await takeJob({ ...first, kept: next, visit: visits() })).over, null);
  assert.deepEqual(
    next.of(TABS).map((path) => [path.id, path.taken.map((run) => run.ms), path.retaken, path.retried]),
    [
      ['P3', [1, 3, 4, 1, 2], 0, 1],
      ['P5', [1, 3, 4, 1, 2], 0, 1],
    ],
  );
});

test('iPhone runs of another commit or build are not used again', async (t) => {
  const { dir, kept } = keptIn(t);
  await takeJob({ job: TABS, runs: 2, visit: visits(), canary: stalledAt(), kept, say: quiet });
  for (const key of [
    { commit: 'cccc2222', build: 'b1' },
    { commit: 'aaaa1111', build: 'b2' },
  ])
    assert.deepEqual(new KeptRuns(dir, key).of(TABS), []);
  assert.equal(new KeptRuns(dir, { commit: 'aaaa1111', build: 'b1' }).of(TABS).length, 2);
});

test('one iPhone group that fails is named with its reason, and the others are reported', async (t) => {
  const { kept } = keptIn(t);
  const take = { runs: 10, canary: stalledAt(), kept, say: quiet };
  await takeJob({ ...take, job: OPEN, visit: visits() });
  await takeJob({ ...take, job: TABS, visit: visits((n) => (n > 6 ? new Error('no tab_switch_now within 40 s') : null)) });
  const { whole, lost } = reportOfJobs({ jobs: [OPEN, TABS], kept, runs: 10 });
  assert.deepEqual(
    whole.map((path) => [path.id, path.job.name, path.taken.length]),
    [
      ['P3', 'open', 10],
      ['P5', 'open', 10],
    ],
  );
  assert.deepEqual(lost, [
    'wifi tabs cold: P3 cold: 6 of 10 runs, no tab_switch_now within 40 s',
    'wifi tabs cold: P5 cold: 6 of 10 runs, no tab_switch_now within 40 s',
  ]);
  const nothing = { profile: 'wifi', name: 'map', temp: 'warm' };
  assert.deepEqual(reportOfJobs({ jobs: [nothing], kept, runs: 10, whys: new Map([[nothing, 'the stub stopped']]) }).lost, [
    'wifi map warm: 0 of 10 runs, the stub stopped',
  ]);
  assert.match(reportOfJobs({ jobs: [OPEN], kept, runs: 4 }).lost[0], /a result needs 10 runs, not 4/);
});

test('a relaunch is measured only while the test account has the same card', () => {
  const at = (time) => Date.parse(`2026-12-23T${time}:00+08:00`);
  assert.deepEqual(['00:00', '10:00', '23:00'].map(at).map(sameCardAt), [true, true, true]);
  assert.deepEqual(['23:01', '23:20', '23:59'].map(at).map(sameCardAt), [false, false, false]);
});

test('a kept answer is made old without changing its day or what it says', () => {
  const now = Date.parse('2026-12-23T10:00:00+08:00');
  const kept = JSON.stringify({ label: 'D2', asOf: 'then', card: { title: 'D2 · 10:20', staleAt: 'later' } });
  assert.deepEqual(JSON.parse(agedAnswer(kept, 20, now)), {
    label: 'D2',
    asOf: '2026-12-23T01:40:00.000Z',
    card: { title: 'D2 · 10:20', staleAt: '2026-12-23T01:59:00.000Z' },
  });
  const at = (time) => Date.parse(`2026-12-23T${time}:00+08:00`);
  assert.deepEqual(
    ['00:00', '00:19', '00:20', '12:00'].map((t) => sameDayAt(at(t), 20)),
    [false, false, true, true],
  );
});

test('a visit can give a path up with the reason, and the others are taken to the end', async () => {
  let visits = 0;
  const visit = async () =>
    ++visits < 3 ? [{ id: 'P3' }, { id: 'P8' }] : [{ id: 'P3' }, { id: 'P8', why: 'it broke' }, { id: 'P9', why: 'P8 broke' }];
  const canary = { now: () => 0, calm: async () => {}, stalledIn: async () => false };
  const { parts } = await takeRuns({ runs: 5, visit, canary, say: quiet });
  const { whole, lost } = wholePaths(parts, 5);
  assert.deepEqual(
    whole.map(({ id }) => id),
    ['P3'],
  );
  assert.deepEqual(lost, ['P8: 2 of 5 runs, it broke', 'P9: 0 of 5 runs, P8 broke']);
  assert.equal(visits, 5);
});

const cold = (id, ms, from = ms) => ({ id, temp: 'cold', from, to: from, ms });
const copyOf = (value) => JSON.parse(JSON.stringify(value));

test('a visit that keeps failing with no message is given up, with a reason to print', async () => {
  let visits = 0;
  const visit = async () => {
    if (++visits > 20) throw new StopTaking('it never gave up');
    throw new AggregateError([new Error('ECONNREFUSED ::1'), new Error('ECONNREFUSED 127.0.0.1')]);
  };
  assert.deepEqual(await takeRuns({ runs: 2, visit, canary: stalledAt(), say: quiet }), {
    parts: [],
    why: 'a visit failed and gave no reason',
  });
  assert.equal(visits, 3);
});

test('visits that failed or stalled after the last good one are still counted when the runs go on later', async () => {
  const goOn = async (canary, outcome) => {
    let [visits, kept] = [0, []];
    const visit = async () => {
      const err = outcome(++visits);
      if (err) throw err;
      return [cold('P3', visits, 5)];
    };
    const save = (parts) => (kept = copyOf(parts));
    await assert.rejects(takeRuns({ runs: 3, visit, canary, save, say: quiet }), /out of time/);
    return (await takeRuns({ runs: 3, visit, canary, kept, save, say: quiet })).parts[0];
  };
  const failed = await goOn(stalledAt(), (n) =>
    n === 2 || n === 3 ? new Error('the app stopped') : n === 4 ? new StopTaking('out of time') : null,
  );
  assert.deepEqual([failed.taken.length, failed.retried, failed.retaken], [3, 2, 0]);
  const stalled = await goOn(stalledAt(0), (n) => (n === 2 ? new Error('no card') : n === 3 ? new StopTaking('out of time') : null));
  assert.deepEqual([stalled.taken.length, stalled.retried, stalled.retaken], [3, 0, 1]);
});

test('an iPhone run that failed just before the lease ended is still counted on the next lease', async (t) => {
  const { kept } = keptIn(t);
  const gone = new Error('the lease is over');
  const take = { job: TABS, runs: 3, canary: stalledAt(), kept, say: quiet, isOver: (err) => err === gone };
  const first = await takeJob({ ...take, visit: visits((n) => (n === 2 ? new Error('a tap missed') : n === 3 ? gone : null)) });
  assert.deepEqual([first.over, first.why], [gone, 'the lease is over']);
  assert.deepEqual(
    kept.of(TABS).map((path) => [path.taken.length, path.retried]),
    [
      [1, 1],
      [1, 1],
    ],
  );
  await takeJob({ ...take, visit: visits() });
  assert.deepEqual(
    kept.of(TABS).map((path) => [path.taken.length, path.retried]),
    [
      [3, 1],
      [3, 1],
    ],
  );
});

test('a visit that fails in a stall is a retake only for the paths still short of runs', async () => {
  let visits = 0;
  const visit = async () => {
    if (++visits === 3) throw new Error('no card');
    return [cold('P3', visits, 5), cold('P5', visits, visits === 2 ? 9 : 5)];
  };
  const { parts } = await takeRuns({ runs: 2, visit, canary: stalledAt(0, 9), say: quiet });
  assert.deepEqual(
    parts.map((path) => [path.id, path.taken.length, path.retaken]),
    [
      ['P3', 2, 0],
      ['P5', 2, 2],
    ],
  );
});

test('kept runs asked for again with fewer runs give that many, and the paths stay whole', async (t) => {
  const visit = async () => [cold('P3', 1)];
  const twelve = (await takeRuns({ runs: 12, visit, canary: stalledAt(), say: quiet })).parts;
  const { parts } = await takeRuns({ runs: 10, visit, canary: stalledAt(), kept: copyOf(twelve), say: quiet });
  assert.deepEqual([parts[0].taken.length, wholePaths(parts, 10).lost], [10, []]);
  const { kept } = keptIn(t);
  const take = { job: TABS, canary: stalledAt(), kept, say: quiet, visit: visits() };
  await takeJob({ ...take, runs: 12 });
  kept.keep(TABS, copyOf(kept.of(TABS)));
  const { whole, lost } = reportOfJobs({ jobs: [TABS], kept, runs: 10 });
  assert.deepEqual([whole.map((path) => path.taken.length), lost], [[10, 10], []]);
});

function twoClocks() {
  let [wall, steady] = [100_000, 0];
  const probes = [];
  const pass = async (ms) => {
    wall += ms;
    steady += ms;
    await new Promise((done) => setImmediate(done));
  };
  const canary = new Canary({
    connect: () => new Promise((done) => probes.push(done)),
    now: () => wall,
    elapsed: () => steady,
    wait: pass,
  });
  return { canary, pass, answer: () => probes.at(-1)(), stepBack: (ms) => (wall -= ms) };
}

test('a clock set back while a visit fails loses no runs', async () => {
  const { canary, pass, stepBack } = twoClocks();
  let visits = 0;
  const visit = async () => {
    await pass(5_000);
    if (++visits === 2) {
      stepBack(8_000);
      throw new Error('a tap missed');
    }
    return [cold('P3', visits, canary.now() - 1_000)];
  };
  const { parts } = await takeRuns({ runs: 3, visit, canary, say: quiet });
  assert.deepEqual([parts[0].taken.length, parts[0].retried], [3, 1]);
});

test('a stall is as long as the connection waited, whatever the clock was set to meanwhile', async () => {
  const { canary, pass, answer, stepBack } = twoClocks();
  await pass(10_000);
  const probed = canary.probe();
  await pass(3_000);
  stepBack(4_000);
  answer();
  await probed;
  assert.deepEqual(canary.stalls, [{ from: 106_000, to: 109_000 }]);
  assert.equal(await canary.stalledIn({ from: 108_900, to: 109_000 }), true);
  await pass(300);
  await canary.calm();
  stepBack(60_000);
  const quick = canary.probe();
  await pass(10);
  answer();
  await quick;
  assert.equal(canary.stalls.length, 1);
  await canary.calm();
});
