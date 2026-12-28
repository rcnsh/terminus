import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { page, settle } from './_dom.mjs';
import { web } from './_web.mjs';

const { html, render } = await web('assets/ui.js');

const DATE = '2026-11-06';
const js = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
const STUBS = {
  'maplibre-gl.mjs': js('export const addProtocol = () => {}; export class Map { constructor() { return globalThis.testMap; } }'),
  'pmtiles.mjs': js('export class Protocol { tile() {} }'),
  'mediabunny.min.mjs': js(`
    export class BufferTarget { buffer = new ArrayBuffer(8); }
    export class CanvasSource { async add() { globalThis.testFrames.push(globalThis.testMap.drawn); } }
    export class Mp4OutputFormat {}
    export class WebMOutputFormat {}
    export const QUALITY_HIGH = 1;
    const held = (step) => globalThis.testHold?.(step);
    export const canEncodeVideo = async () => (await held('encode'), true);
    export class Output {
      constructor({ target }) { this.target = target; }
      addVideoTrack() {}
      async start() { await (this.busy = held('start')); }
      async finalize() { this.state = 'finalizing'; await (this.busy = held('finalize')); this.state = 'finalized'; }
      async cancel() { await this.busy; if (this.state !== 'finalized') this.state = 'canceled'; }
    }`),
};
registerHooks({
  resolve(spec, ctx, next) {
    const stub = STUBS[spec.split('/').at(-1)];
    return stub ? { url: stub, shortCircuit: true } : next(spec, ctx);
  },
});

function longTimers(t) {
  const { setTimeout: set, clearTimeout: clear } = globalThis;
  const waiting = new Map();
  let now = 0;
  globalThis.setTimeout = (fn, ms = 0, ...args) => {
    if (ms < 1_000) return set(fn, ms, ...args);
    const id = {};
    waiting.set(id, { fn, at: now + ms });
    return id;
  };
  globalThis.clearTimeout = (id) => waiting.delete(id) || clear(id);
  t.after(() => Object.assign(globalThis, { setTimeout: set, clearTimeout: clear }));
  return (ms) => {
    now += ms;
    for (const [id, { fn, at }] of waiting)
      if (at <= now) {
        waiting.delete(id);
        fn();
      }
  };
}

function fakeMap() {
  const idle = new Set();
  let queued = false;
  let data = null;
  const map = {
    drawn: null,
    stuck: false,
    on: (event, fn) => event === 'idle' && idle.add(fn),
    off: (_event, fn) => idle.delete(fn),
    once: (_event, fn) => setImmediate(fn),
    getSource: () => ({ setData: (d) => (data = d) }),
    getLayer: () => null,
    getCanvas: () => null,
    triggerRepaint() {
      queued = true;
      setImmediate(map.render);
    },
    render() {
      if (!queued || map.stuck || document.hidden) return;
      queued = false;
      map.drawn = data;
      for (const fn of idle) fn();
    },
  };
  for (const name of ['addLayer', 'addSource', 'removeLayer', 'removeSource', 'resize', 'fitBounds']) map[name] = () => {};
  return map;
}

function dayFile(lastedMs = 3_640_000) {
  const file = {
    v: 1,
    date: DATE,
    t0: Date.parse(`${DATE}T08:00:00+08:00`),
    pollMs: 30_000,
    origin: [103.77, 1.29],
    q: 100_000,
    routes: {
      D2: {
        color: '#8e44c9',
        line: [
          [103.77, 1.29],
          [103.78, 1.3],
        ],
        loop: false,
      },
    },
    services: ['D2'],
    plates: ['PD1'],
    samples: [
      [0, 0, 0, 0, 0, 10],
      [lastedMs, 0, 0, 500, 500, 600],
    ],
    stops: [{ code: 'A', lat: 1.29, lon: 103.77, core: true }],
  };
  return new Response(new Blob([JSON.stringify(file)]).stream().pipeThrough(new CompressionStream('gzip')));
}

function studio() {
  const w = page({ url: 'https://terminus.run/admin/#/timelapse', html: '<div id="root"></div>' });
  globalThis.Image = w.Image;
  Object.defineProperty(document, 'fonts', { value: { load: async () => [] }, configurable: true });
  w.HTMLCanvasElement.prototype.getContext = () =>
    new Proxy({}, { get: (_, k) => () => (k === 'measureText' ? { width: 10 } : { addColorStop() {} }), set: () => true });
  globalThis.testMap = fakeMap();
  globalThis.testFrames = [];
  return w;
}

async function exporting(t, query, under = () => testFrames.length >= 10) {
  studio();
  let hidden = false;
  Object.defineProperty(document, 'hidden', { get: () => hidden, configurable: true });
  globalThis.fetch = async (url) =>
    String(url) === '/api/timelapse/days'
      ? Response.json({ days: [{ date: DATE, closed: true, bytes: 1_000 }], recording: null })
      : dayFile();
  const pass = longTimers(t);
  const { Timelapse, connect, forget } = await web(`admin/timelapse/timelapse.js?${query}`);
  connect({ token: () => 'token', signedOut() {} });
  const root = document.getElementById('root');
  t.after(() => render(null, root));
  render(html`<${Timelapse} />`, root);
  const until = async (ok, what) => {
    for (let i = 0; i < 400 && !ok(); i++) await settle();
    assert.ok(ok(), `${what}: ${root.textContent.slice(-300)}`);
  };
  const start = () => root.querySelector('.export button.accent');
  await until(() => start() && !start().disabled && testMap.drawn, 'the day is ready to export');
  const box = root.querySelector('input[type="number"]');
  box.value = '2';
  box.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
  start().click();
  await until(under, 'the export is under way');
  return {
    pass,
    until,
    forget,
    text: () => root.querySelector('.job')?.textContent ?? '',
    cancel: () => [...root.querySelectorAll('.job button')].find((b) => b.textContent === 'Cancel').click(),
    failed: () => root.querySelector('.job.bad')?.textContent ?? null,
    ready: () => Boolean(root.querySelector('.job .meta')?.textContent.startsWith('Ready')),
    hide: (on) => {
      hidden = on;
      document.dispatchEvent(new Event('visibilitychange'));
      if (!on) testMap.render();
    },
  };
}

test('an export in a hidden tab waits, and every frame of the video is a map drawn for it', async (t) => {
  const s = await exporting(t, 'hidden');
  s.hide(true);
  await settle(10);
  const kept = testFrames.length;
  assert.ok(kept < 60, 'hidden before the last frame');
  for (let i = 0; i < 5; i++) {
    s.pass(120_000);
    await settle(10);
  }
  assert.equal(testFrames.length, kept, 'no frame is recorded while the map cannot draw');
  assert.equal(s.failed(), null, 'and a hidden tab is no failure');
  s.hide(false);
  await s.until(s.ready, 'the export carries on');
  assert.equal(testFrames.length, 60);
  assert.equal(new Set(testFrames).size, 60, 'none repeats the map before it');
});

test('an export stops with a reason when a visible map never finishes drawing', async (t) => {
  const s = await exporting(t, 'stuck');
  testMap.stuck = true;
  await settle(10);
  const kept = testFrames.length;
  assert.ok(kept < 60, 'stuck before the last frame');
  s.pass(20_000);
  await settle(10);
  assert.equal(testFrames.length, kept, 'a slow map is waited for');
  assert.equal(s.failed(), null);
  s.pass(40_000);
  await s.until(s.failed, 'the export stops');
  assert.equal(s.failed(), 'The export stopped: The map did not finish drawing a frame.');
  assert.equal(testFrames.length, kept);
});

test('the time an export says it has left and took leaves out the time its tab was hidden', async (t) => {
  const real = performance.now.bind(performance);
  let away = 0;
  performance.now = () => real() + away;
  t.after(() => delete performance.now);
  const s = await exporting(t, 'hidden-time');
  s.hide(true);
  await settle(10);
  const kept = testFrames.length;
  assert.ok(kept < 50, 'hidden well before the last frame');
  away = 3_600_000;
  testMap.on('idle', () => (testMap.stuck = testFrames.length === kept + 6));
  s.hide(false);
  await s.until(() => testMap.stuck, 'the export carries on');
  await settle(10);
  assert.match(s.text(), /about \d+ s left/);
  testMap.stuck = false;
  testMap.triggerRepaint();
  await s.until(s.ready, 'the export ends');
  assert.match(s.text(), /60 frames in \d+ s/);
});

test('Cancel ends an export at once while it waits for the map, in view or hidden', async (t) => {
  for (const hidden of [false, true]) {
    const s = await exporting(t, `cancel-${hidden}`);
    testMap.stuck = true;
    if (hidden) s.hide(true);
    await settle(10);
    s.cancel();
    await s.until(() => s.text() === 'Cancelled.', 'it says so');
    assert.equal(s.failed(), null);
  }
});

test('Cancel, or a lock, while an export is set up or finished off ends it at once and leaves no video behind', async (t) => {
  const { createObjectURL } = URL;
  let made = 0;
  URL.createObjectURL = () => `blob:${++made}`;
  t.after(() => {
    URL.createObjectURL = createObjectURL;
    delete globalThis.testHold;
  });
  for (const step of ['encode', 'start', 'finalize'])
    for (const how of ['cancel', 'forget']) {
      let release = null;
      globalThis.testHold = (at) => at === step && new Promise((ok) => (release = ok));
      const s = await exporting(t, `${how}-${step}`, () => release);
      await s.until(() => release, `the export waits to ${step}`);
      s[how]();
      if (how === 'cancel') await s.until(() => s.text() === 'Cancelled.', `${step}: it says so`);
      release();
      await settle(20);
      assert.equal(s.text(), how === 'cancel' ? 'Cancelled.' : '', `${step} ${how}`);
      assert.equal(made, 0, `${step} ${how}`);
    }
});

async function reopening(t, query, days) {
  studio();
  const asked = [];
  const server = { days, day: () => dayFile() };
  globalThis.fetch = async (url) => {
    if (String(url) === '/api/timelapse/days') return Response.json({ days: server.days, recording: null });
    asked.push(String(url).split('/').at(-1));
    return server.day();
  };
  const { Timelapse, connect } = await web(`admin/timelapse/timelapse.js?${query}`);
  connect({ token: () => 'token', signedOut() {} });
  const root = document.getElementById('root');
  t.after(() => render(null, root));
  const until = async (ok, what) => {
    for (let i = 0; i < 400 && !ok(); i++) await settle();
    assert.ok(ok(), `${what}: ${root.textContent.slice(-300)}`);
  };
  return {
    asked,
    server,
    until,
    root,
    open: () => render(html`<${Timelapse} />`, root),
    leave: () => render(null, root),
    at: (grip) => root.querySelector(`[data-grip="${grip}"]`)?.getAttribute('aria-valuetext'),
    ready: () => root.querySelector('.export button.accent')?.disabled === false,
    said: () => root.querySelector('.timelapse > p.bad')?.textContent ?? null,
  };
}

test('a day still recording is fetched again when the Timelapse is reopened, until it has closed', async (t) => {
  const tl = await reopening(t, 'open-day', [{ date: DATE, closed: false, bytes: null }]);
  tl.open();
  await tl.until(tl.ready, 'the day is loaded');
  await settle(10);
  assert.equal(tl.at('to'), '09:00');
  tl.root.querySelector('[data-grip="from"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  await settle(10);
  assert.equal(tl.at('from'), '08:01');
  for (let i = 0; i < 5; i++) {
    tl.root.querySelector('[data-grip="head"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await settle();
  }
  const head = tl.at('head');
  assert.ok(head > '08:01', head);

  tl.leave();
  tl.server.day = () => dayFile(7_240_000);
  tl.server.days = [{ date: DATE, closed: true, bytes: 1_000 }];
  tl.open();
  await tl.until(() => tl.at('to') === '10:00' && tl.ready(), 'the later buses are there');
  await settle(10);
  assert.equal(tl.at('from'), '08:01', 'the chosen start is kept');
  assert.equal(tl.at('head'), head, 'and so is the time in the preview');
  assert.deepEqual(tl.asked, [DATE, DATE]);

  tl.leave();
  tl.open();
  await settle(20);
  assert.deepEqual(tl.asked, [DATE, DATE], 'a closed day does not change');
});

test('a day that failed to load is tried again when the Timelapse is reopened', async (t) => {
  const tl = await reopening(t, 'failed-day', [{ date: DATE, closed: true, bytes: 1_000 }]);
  tl.server.day = () => new Response('', { status: 503 });
  tl.open();
  await tl.until(tl.said, 'it says so');
  assert.equal(tl.said(), `Couldn't load ${DATE}: The server answered 503.`);
  tl.leave();
  tl.server.day = () => dayFile();
  tl.open();
  await tl.until(tl.ready, 'the day is loaded');
  assert.equal(tl.said(), null);
  assert.deepEqual(tl.asked, [DATE, DATE]);
});

test('reopening the Timelapse during an export leaves the day being exported alone', async (t) => {
  const tl = await reopening(t, 'export-day', [{ date: DATE, closed: false, bytes: null }]);
  tl.open();
  await tl.until(tl.ready, 'the day is loaded');
  await settle(10);
  tl.root.querySelector('.export button.accent').click();
  await tl.until(() => testFrames.length >= 5, 'the export is under way');
  tl.leave();
  tl.open();
  await settle(20);
  assert.deepEqual(tl.asked, [DATE]);
  tl.server.day = () => dayFile(7_240_000);
  [...tl.root.querySelectorAll('.job button')].find((b) => b.textContent === 'Cancel').click();
  await tl.until(() => /Cancelled/.test(tl.root.textContent), 'it stops');
  await tl.until(() => tl.at('to') === '10:00', 'and the day still recording is fetched again');
  assert.deepEqual(tl.asked, [DATE, DATE]);
});

test('the map has a minute in view to load, and time in a hidden tab does not count', async (t) => {
  const tl = await reopening(t, 'map-load', [{ date: DATE, closed: true, bytes: 1_000 }]);
  const pass = longTimers(t);
  let hidden = true;
  Object.defineProperty(document, 'hidden', { get: () => hidden, configurable: true });
  let loaded = null;
  testMap.once = (_event, fn) => (loaded = fn);
  tl.open();
  await tl.until(() => loaded, 'the map is loading');
  pass(600_000);
  await settle(10);
  assert.doesNotMatch(tl.root.textContent, /did not finish loading/);
  hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  pass(59_000);
  await settle(10);
  assert.doesNotMatch(tl.root.textContent, /did not finish loading/);
  pass(1_000);
  await tl.until(() => /The map did not finish loading \(load\)/.test(tl.root.textContent), 'it says so');
});
