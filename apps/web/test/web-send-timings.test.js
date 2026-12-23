import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import classBus from '../../../fixtures/answers/class-bus.json' with { type: 'json' };
import { MAX_TIMING_SAMPLES, TIMING_CONNECTIONS, TIMING_METRICS, WEB_ONLY_METRICS } from '../../api/src/timings-contract.ts';
import { page, settle } from './_dom.mjs';
import { memoryStorage, read, useLang, web } from './_web.mjs';

const loaded = [];
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.includes('send-timings')) loaded.push(spec);
    return next(spec, ctx);
  },
});

page({ url: 'https://terminus.run/app/', html: '<div id="rail"></div><div id="root"></div>' });
useLang('en');
globalThis.sessionStorage = memoryStorage();
globalThis.requestAnimationFrame = (f) => setImmediate(f, 0);
globalThis.setInterval = () => 0;
globalThis.ResizeObserver = class {
  observe() {}
  disconnect() {}
};
const reports = { on: true };
globalThis.terminusErrorReports = reports;
const realTimeout = globalThis.setTimeout;
const alarms = [];
globalThis.setTimeout = (f, ms, ...args) => {
  if (ms <= 1_000 || ms === undefined) return realTimeout(f, ms, ...args);
  alarms.push({ f, ms });
  return 0;
};

let now = Date.parse('2026-10-09T01:00:00Z');
Date.now = () => now;
const later = (ms) => (now += ms);

const net = { said: null, cached: false, sent: [], fail: false, reply: null, control: null, transfers: [] };
const watching = new Set();
globalThis.PerformanceObserver = class {
  observe({ type }) {
    assert.equal(type, 'resource');
    watching.add(this);
  }
  takeRecords() {
    return net.transfers.map((transferSize) => ({ name: 'https://terminus.run/api/lines', startTime: performance.now(), transferSize }));
  }
  disconnect() {
    watching.delete(this);
  }
};
const LIVE = { ...classBus, asOf: new Date().toISOString(), card: { ...classBus.card, staleAt: null } };
const BODIES = { '/api/me/next': LIVE, '/api/me/day': { items: [] }, '/api/me': { email: 'a@u.nus.edu' } };
globalThis.fetch = async (path, init = {}) => {
  if (path === '/api/timings') {
    net.sent.push({ ...init, body: JSON.parse(init.body) });
    if (net.fail) throw new TypeError('offline');
    return new Response(null, { status: 204, headers: net.reply ? { 'x-terminus-timings': net.reply } : {} });
  }
  const headers = { ...(net.said ? { 'x-terminus-timings': net.said } : {}), ...(net.cached ? { 'x-terminus-cached': String(now) } : {}) };
  if (net.control) headers['cache-control'] = net.control;
  if (net.during) await net.during();
  return Response.json(BODIES[String(path).split('?')[0]] ?? {}, { headers });
};

const D = await web('account/dom.js');
const real = Math.random;
const take = (n, metric = 'tab_switch') => {
  for (let i = 0; i < n; i++) D.timings.push({ metric, ms: i + 0.4, start: 'warm', network: 'wifi' });
};
const hear = async (said, { cached = false, path = '/api/me/next' } = {}) => {
  Object.assign(net, { said, cached });
  await D.api(path);
  await settle();
};

test.beforeEach(() => {
  Math.random = () => 0.5;
  Object.assign(net, { said: null, cached: false, sent: [], fail: false, reply: null, control: null, transfers: [], during: null });
  D.timings.length = 0;
  reports.on = true;
  later(3_600_000);
});
test.after(() => (Math.random = real));

test('with no word from the server, or "off", the app sends nothing and never loads the sender', async () => {
  net.said = 'off';
  await web('app/app.js');
  await settle(20);
  await hear(null);
  await hear('off');
  assert.deepEqual(loaded, []);
  assert.deepEqual(net.sent, []);
  assert.equal(D.timingSwitch.on, false);
});

test("the service worker's copy and other routes never turn it on", async () => {
  await hear('on', { cached: true });
  await hear('on', { path: '/api/campus' });
  await hear('on', { path: '/api/menu' });
  assert.equal(D.timingSwitch.on, false);
  assert.deepEqual(loaded, []);
});

test('someone who turned crash reports off is never timed', async () => {
  reports.on = false;
  await hear('on');
  assert.equal(D.timingSwitch.on, false);
  assert.deepEqual(loaded, []);
});

test('the metrics, the batch and the connections are the ones the server takes', async () => {
  const S = await web('assets/send-timings.js');
  assert.deepEqual([...S.METRICS], [...TIMING_METRICS, ...WEB_ONLY_METRICS]);
  assert.equal(S.MOST, MAX_TIMING_SAMPLES);
  await hear('on');
  for (const network of ['wifi', 'cellular', 'ethernet', 'none', undefined])
    D.timings.push({ metric: 'tab_switch', ms: 1.6, start: 'cold', network, stop: 'PGP' });
  D.timings.push({ metric: 'home_stop', ms: 1, start: 'cold' });
  S.flush();
  const [{ body, credentials, keepalive }] = net.sent;
  assert.deepEqual([body.client, credentials, keepalive], ['web', 'omit', true]);
  assert.equal(body.samples.length, 5);
  for (const s of body.samples) {
    assert.deepEqual(Object.keys(s), ['metric', 'ms', 'start', 'connection']);
    assert.ok(TIMING_CONNECTIONS.includes(s.connection));
    assert.equal(s.ms, 2);
  }
  assert.deepEqual(body.samples.map((s) => s.connection).sort(), ['cellular', 'unknown', 'unknown', 'unknown', 'wifi']);
});

test('one batch a minute, a random 20 of what waits, the rest dropped', async () => {
  Math.random = real;
  const { flush } = await web('assets/send-timings.js');
  await hear('on');
  D.timings.length = 0;
  take(100);
  flush();
  assert.equal(net.sent[0].body.samples.length, 20);
  const picked = net.sent[0].body.samples.map((s) => s.ms);
  assert.equal(new Set(picked).size, 20, 'none twice');
  assert.ok(Math.max(...picked) - Math.min(...picked) > 20, 'neither the first 20 nor the last');
  assert.equal(D.timings.length, 0);
  take(3);
  later(59_999);
  flush();
  assert.equal(net.sent.length, 1);
  assert.equal(D.timings.length, 3, 'they wait for the next batch');
  later(1);
  flush();
  assert.equal(net.sent.length, 2);
});

test('the minute is counted across pages of this browser', async () => {
  const { flush } = await web('assets/send-timings.js');
  await hear('on');
  localStorage.setItem('terminus.timingsSent', String(now - 1_000));
  take(1);
  flush();
  assert.equal(net.sent.length, 0);
});

test('a batch that fails is dropped, not sent again', async () => {
  const { flush } = await web('assets/send-timings.js');
  await hear('on');
  net.fail = true;
  take(2);
  flush();
  await settle();
  later(60_000);
  flush();
  assert.equal(net.sent.length, 1);
});

test('"off", or crash reports turned off since, drops what waits; an answer that says nothing changes nothing', async () => {
  const { flush } = await web('assets/send-timings.js');
  await hear('on');
  take(2);
  await hear(null);
  assert.equal(D.timingSwitch.on, true);
  assert.equal(D.timings.length, 2);
  await hear('off');
  assert.equal(D.timings.length, 0);
  take(2);
  flush();
  assert.deepEqual(net.sent, []);
  await hear('on');
  take(2);
  reports.on = false;
  flush();
  assert.deepEqual([net.sent, D.timings], [[], []]);
});

test('"off" in the reply to a batch stops the sending and drops what waits; any other reply changes nothing', async () => {
  const { flush } = await web('assets/send-timings.js');
  await hear('on');
  for (const [reply, on] of [
    [null, true],
    ['on', true],
    ['off', false],
  ]) {
    take(1);
    net.reply = reply;
    flush();
    take(2);
    await settle();
    assert.deepEqual([D.timingSwitch.on, D.timings.length], [on, on ? 2 : 0], String(reply));
    D.timings.length = 0;
    later(60_000);
  }
  assert.equal(net.sent.length, 3);
  take(1);
  flush();
  assert.equal(net.sent.length, 3);
});

test('a batch goes when the page is put away, and on the minute', async () => {
  await hear('on');
  take(1);
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  assert.equal(net.sent.length, 1);
  take(1);
  dispatchEvent(new Event('pagehide'));
  assert.equal(net.sent.length, 1, 'both events of one leaving page make one batch');
  later(60_000);
  dispatchEvent(new Event('pagehide'));
  assert.equal(net.sent.length, 2);
  later(60_000);
  take(1);
  alarms.findLast((a) => /tick|flush/.test(String(a.f))).f();
  assert.equal(net.sent.length, 3);
  assert.ok(alarms.at(-1).ms <= 60_000);
});

test('one request in ten is timed, to the end of its body, and only while it is on', async () => {
  net.control = 'no-store';
  await hear('on');
  D.timings.length = 0;
  Math.random = () => 0.1;
  await hear('on');
  assert.deepEqual(D.timings, []);
  Math.random = () => 0.09;
  await hear('on');
  assert.deepEqual(
    D.timings.map((x) => `${x.metric} ${x.start}`),
    ['request_total warm'],
  );
  await hear('on', { cached: true });
  assert.equal(D.timings.length, 1, "the service worker's copy is no request");
  await hear('off');
  assert.deepEqual(D.timings, []);
});

test('no page reaches for the human check before the server says it is on', () => {
  for (const f of ['app/index.html', 'account/index.html', 'index.html', 'pair/index.html'])
    assert.ok(!read(f).includes('challenges.cloudflare.com'), f);
});

test('no page starts with the sender or keeps it for offline', () => {
  assert.ok(!read('sw.js').includes('send-timings'));
  for (const f of ['app/index.html', 'account/index.html', 'index.html']) assert.ok(!read(f).includes('send-timings'), f);
});

test("a reply counts as a request only when it surely crossed the network: not the browser's own copy, nor one it says nothing of", async () => {
  await hear('on');
  Math.random = () => 0;
  for (const [transfers, control, kept] of [
    [[300], 'private, max-age=30', 1],
    [[0], 'private, max-age=30', 0],
    [[], 'private, max-age=30', 0],
    [[undefined], 'private, max-age=30', 0],
    [[300, 0], 'private, max-age=30', 0],
    [[0], 'no-store', 1],
  ]) {
    D.timings.length = 0;
    Object.assign(net, { transfers, control });
    await hear('on', { path: '/api/lines' });
    assert.equal(D.timings.length, kept, `${transfers} ${control}`);
    assert.equal(watching.size, 0);
  }
  const Real = globalThis.PerformanceObserver;
  globalThis.PerformanceObserver = undefined;
  D.timings.length = 0;
  Object.assign(net, { transfers: [300], control: 'private, max-age=30' });
  await hear('on', { path: '/api/lines' });
  globalThis.PerformanceObserver = Real;
  assert.deepEqual(D.timings, []);
});

test('a request is not timed when the page was out of sight at any point in it', async () => {
  await hear('on');
  const look = (state) => {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  Math.random = () => 0;
  net.control = 'no-store';
  net.during = async () => {
    net.during = null;
    look('hidden');
    look('visible');
  };
  D.timings.length = 0;
  let replies = 0;
  Math.random = () => (replies++ ? 1 : 0);
  await hear('on');
  assert.deepEqual(D.timings, []);
  await settle(20);
  Math.random = () => 0;
  await hear('on');
  assert.equal(D.timings.length, 1);
});
