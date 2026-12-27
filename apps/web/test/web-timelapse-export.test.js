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
    export const canEncodeVideo = async () => true;
    export class Output {
      constructor({ target }) { this.target = target; }
      addVideoTrack() {}
      async start() {}
      async finalize() { this.state = 'finalized'; }
      async cancel() { this.state = 'canceled'; }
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

function dayFile() {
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
      [3_640_000, 0, 0, 500, 500, 600],
    ],
    stops: [{ code: 'A', lat: 1.29, lon: 103.77, core: true }],
  };
  return new Response(new Blob([JSON.stringify(file)]).stream().pipeThrough(new CompressionStream('gzip')));
}

async function exporting(t, query) {
  const w = page({ url: 'https://terminus.run/admin/#/timelapse', html: '<div id="root"></div>' });
  globalThis.Image = w.Image;
  let hidden = false;
  Object.defineProperty(document, 'hidden', { get: () => hidden, configurable: true });
  Object.defineProperty(document, 'fonts', { value: { load: async () => [] }, configurable: true });
  w.HTMLCanvasElement.prototype.getContext = () =>
    new Proxy({}, { get: (_, k) => () => (k === 'measureText' ? { width: 10 } : { addColorStop() {} }), set: () => true });
  globalThis.testMap = fakeMap();
  globalThis.testFrames = [];
  globalThis.fetch = async (url) =>
    String(url) === '/api/timelapse/days'
      ? Response.json({ days: [{ date: DATE, closed: true, bytes: 1_000 }], recording: null })
      : dayFile();
  const pass = longTimers(t);
  const { Timelapse, connect } = await web(`admin/timelapse/timelapse.js?${query}`);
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
  await until(() => testFrames.length >= 10, 'the export is under way');
  return {
    pass,
    until,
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
