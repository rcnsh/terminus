import { html, store, useEffect, useMemo, useRef, useStore } from '/assets/ui.js';
import { busesAt, busesOut, clockAt, countBySvc, decodeDay, timeOn } from '/admin/timelapse/replay.js';
import { MAPLIBRE, PMTILES } from '/app/map-files.js';
import { inkOn } from '/account/dom.js';

const MEDIABUNNY = '/vendor/mediabunny%401.61.3/mediabunny.min.mjs';
const FPS = 30;
const PRESETS = {
  story: { w: 1080, h: 1920, label: 'Stories' },
  wide: { w: 1920, h: 1080, label: 'Landscape' },
};
const SETTLE_MS = 5_000;
const DRAWN_MS = 60_000;
const THEMES = {
  dark: { paper: '#0f0e0d', ink: '#f2efeb', muted: '#a39d97', casing: '#0f0e0d' },
  light: { paper: '#fafaf9', ink: '#1c1917', muted: '#6b6560', casing: '#ffffff' },
};

const EMPTY = {
  days: null,
  recording: null,
  date: '',
  day: null,
  stale: false,
  loading: false,
  scrub: 0,
  playing: false,
  job: null,
  note: '',
};

const view = store({
  ...EMPTY,
  preset: 'story',
  theme: 'dark',
  overlay: true,
  seconds: 60,
  from: null,
  to: null,
  preparing: false,
});

let session = { token: () => null, signedOut: () => {} };
let picks = 0;

export function connect(s) {
  session = s;
}

export function forget() {
  const { job } = view.get();
  if (job?.running) job.cancel.abort();
  if (job?.url) URL.revokeObjectURL(job.url);
  picks++;
  view.set((v) => ({ ...v, ...EMPTY }));
}

async function api(path) {
  const t = session.token();
  if (!t) {
    session.signedOut();
    return null;
  }
  const res = await fetch(path, { headers: { 'x-health-token': t } }).catch(() => null);
  if (!res) throw new Error("Couldn't reach terminus.");
  if (res.status === 404 && path === '/api/timelapse/days') {
    session.signedOut();
    return null;
  }
  if (!res.ok) throw new Error(res.status === 404 ? 'Nothing was recorded that day.' : `The server answered ${res.status}.`);
  return res;
}

async function loadDays() {
  try {
    const res = await api('/api/timelapse/days');
    if (!res) return;
    const { days, recording } = await res.json();
    view.set((v) => ({ ...v, days, recording, note: '' }));
    const { date, stale, loading, job } = view.get();
    if (days.length && !date) await pick(days[0].date);
    else if (stale && !loading && !job?.running) await fetchDay(date);
  } catch (err) {
    view.set((v) => ({ ...v, note: err.message }));
  }
}

async function pick(date) {
  view.set((v) => ({ ...v, date, day: null, scrub: 0, from: null, to: null }));
  await fetchDay(date);
}

async function fetchDay(date) {
  const mine = ++picks;
  const open = !view.get().days?.find((d) => d.date === date)?.closed;
  view.set((v) => ({ ...v, stale: true, loading: true, note: '', playing: false }));
  try {
    const res = await api(`/api/timelapse/days/${date}`);
    if (!res) return;
    const file = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).json();
    const day = decodeDay(file);
    if (mine !== picks) return;
    const was = range();
    const at = was && headIn(was);
    view.set((v) => ({ ...v, day, loading: false }));
    const now = range();
    if (was && now) view.set((v) => ({ ...v, scrub: Math.min(1, Math.max(0, (at - now.a) / (now.b - now.a))) }));
    await setUp();
    await preview();
    if (mine === picks) view.set((v) => ({ ...v, stale: open }));
  } catch (err) {
    if (mine === picks) view.set((v) => ({ ...v, loading: false, note: `Couldn't load ${date}: ${err.message}` }));
  }
}

function range() {
  const { day, from, to } = view.get();
  if (!day) return null;
  const a = from == null ? day.start : Math.max(day.start, from);
  const b = to == null ? day.end : Math.min(day.end, to);
  return b > a ? { a, b } : null;
}

const headIn = (r) => r.a + (r.b - r.a) * view.get().scrub;

function windowOf(day) {
  return { a: Math.min(day.start, timeOn(day.date, '06:30')), b: Math.max(day.end, timeOn(day.date, '00:30')) };
}

function play() {
  const v = view.get();
  if (v.playing) return stop();
  if (!range() || v.job?.running) return;
  const from = v.scrub >= 1 ? 0 : v.scrub;
  const t0 = performance.now();
  view.set((x) => ({ ...x, playing: true, scrub: from }));
  const tick = () => {
    const now = view.get();
    if (!now.playing) return;
    const scrub = Math.min(1, from + (performance.now() - t0) / (now.seconds * 1000));
    view.set((x) => ({ ...x, scrub, playing: scrub < 1 }));
    preview().catch(() => {});
    if (scrub < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function stop() {
  if (view.get().playing) view.set((x) => ({ ...x, playing: false }));
}

let ml = null;
let map = null;
let shape = '';
const composite = document.createElement('canvas');
const overlay = document.createElement('canvas');
const mark = new Image();
mark.src = '/assets/mark.svg';
const stage = document.createElement('div');
stage.id = 'stage';
stage.setAttribute('aria-hidden', 'true');
document.body.append(stage);

const sizeOf = () => PRESETS[view.get().preset];
const scaleOf = ({ w, h }) => Math.min(w, h) / 1080;
const styleUrl = () => `/map/style.json?theme=${view.get().theme}&lang=en`;

let setting = null;

function setUp() {
  const run = (setting ?? Promise.resolve()).catch(() => {}).then(prepare);
  setting = run;
  view.set((v) => ({ ...v, preparing: true }));
  run
    .finally(() => {
      if (setting !== run) return;
      setting = null;
      view.set((v) => ({ ...v, preparing: false }));
    })
    .catch(() => {});
  return run;
}

function whileVisible(ms, late) {
  let timer = null;
  const wait = () => {
    clearTimeout(timer);
    if (!document.hidden) timer = setTimeout(late, ms);
  };
  document.addEventListener('visibilitychange', wait);
  wait();
  return () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', wait);
  };
}

const mapEvent = (event) =>
  new Promise((ok, fail) => {
    const stopWaiting = whileVisible(60_000, () => {
      stopWaiting();
      fail(new Error(`The map did not finish loading (${event}).`));
    });
    map.once(event, () => {
      stopWaiting();
      ok();
    });
  });

async function prepare() {
  const { day, theme, overlay: words } = view.get();
  if (!day) return;
  const { w, h } = sizeOf();
  stage.style.width = `${w}px`;
  stage.style.height = `${h}px`;
  for (const c of [composite, overlay]) {
    c.width = w;
    c.height = h;
  }
  const want = `${w}x${h} ${theme} ${day.date} ${words}`;
  if (shape === want && map) return;
  const was = shape;
  shape = '';
  if (!ml) {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = `${MAPLIBRE}maplibre-gl.css`;
    document.head.append(css);
    const [maplibre, { Protocol }] = await Promise.all([import(`${MAPLIBRE}maplibre-gl.mjs`), import(PMTILES)]);
    ml = maplibre;
    ml.addProtocol('pmtiles', new Protocol({ metadata: true }).tile);
  }
  await Promise.all([
    document.fonts.load('700 100px "Space Grotesk"'),
    document.fonts.load('500 40px Inter'),
    mark.decode().catch(() => {}),
  ]);
  const f = framing(day, w, h, words);
  if (!map) {
    map = new ml.Map({
      container: stage,
      style: styleUrl(),
      bounds: f.bounds,
      fitBoundsOptions: { padding: f.padding },
      interactive: false,
      attributionControl: false,
      pixelRatio: 1,
      canvasContextAttributes: { preserveDrawingBuffer: true, antialias: true },
      fadeDuration: 0,
      localIdeographFontFamily: "'PingFang SC', 'Noto Sans SC', sans-serif",
    });
    map.on('style.load', () => addLayers());
    await mapEvent('load');
  } else {
    map.resize();
    if (!was.includes(` ${theme} `)) {
      map.setStyle(styleUrl());
      await mapEvent('style.load');
    } else {
      addLayers();
    }
    map.fitBounds(f.bounds, { padding: f.padding, duration: 0 });
  }
  shape = want;
  await settled();
}

function framing(day, w, h, words) {
  const core = day.stops.filter((s) => s.core);
  const lons = core.map((s) => s.lon);
  const lats = core.map((s) => s.lat);
  const bounds = [
    [Math.min(...lons), Math.min(...lats)],
    [Math.max(...lons), Math.max(...lats)],
  ];
  const padding = !words
    ? { top: h * 0.08, bottom: h * 0.08, left: w * 0.06, right: w * 0.06 }
    : h > w
      ? { top: h * 0.24, bottom: h * 0.08, left: w * 0.06, right: w * 0.06 }
      : { top: h * 0.08, bottom: h * 0.08, left: w * 0.3, right: w * 0.05 };
  return { bounds, padding };
}

const empty = { type: 'FeatureCollection', features: [] };

function addLayers() {
  const { day, theme } = view.get();
  if (!map || !day) return;
  const k = scaleOf(sizeOf());
  const c = THEMES[theme];
  for (const id of ['buses', 'stops', 'routes', 'route-casing']) if (map.getLayer(id)) map.removeLayer(id);
  for (const id of ['buses', 'stops', 'routes']) if (map.getSource(id)) map.removeSource(id);
  map.addSource('routes', {
    type: 'geojson',
    data: {
      type: 'FeatureCollection',
      features: Object.entries(day.routes).map(([svc, r]) => ({
        type: 'Feature',
        properties: { svc, color: r.color },
        geometry: { type: 'LineString', coordinates: r.line },
      })),
    },
  });
  map.addSource('stops', {
    type: 'geojson',
    data: {
      type: 'FeatureCollection',
      features: day.stops.map((s) => ({
        type: 'Feature',
        properties: { code: s.code },
        geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
      })),
    },
  });
  map.addSource('buses', { type: 'geojson', data: empty });
  map.addLayer({
    id: 'route-casing',
    type: 'line',
    source: 'routes',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': c.casing, 'line-width': 9 * k, 'line-opacity': 0.8 },
  });
  map.addLayer({
    id: 'routes',
    type: 'line',
    source: 'routes',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': 4.5 * k, 'line-opacity': 0.55 },
  });
  map.addLayer({
    id: 'stops',
    type: 'circle',
    source: 'stops',
    paint: { 'circle-radius': 3.5 * k, 'circle-color': c.paper, 'circle-stroke-color': c.ink, 'circle-stroke-width': 1.5 * k },
  });
  map.addLayer({
    id: 'buses',
    type: 'circle',
    source: 'buses',
    paint: {
      'circle-radius': 10 * k,
      'circle-color': ['get', 'color'],
      'circle-opacity': ['get', 'alpha'],
      'circle-stroke-color': c.paper,
      'circle-stroke-width': 3 * k,
      'circle-stroke-opacity': ['get', 'alpha'],
    },
  });
}

function settled() {
  return new Promise((ok) => {
    let timer = null;
    const done = () => {
      clearTimeout(timer);
      map.off('idle', done);
      ok();
    };
    map.on('idle', done);
    timer = setTimeout(done, SETTLE_MS);
    map.triggerRepaint();
  });
}

function drawn(cancel) {
  return new Promise((ok, fail) => {
    const end = (finish) => {
      stopWaiting();
      map.off('idle', done);
      cancel.removeEventListener('abort', stop);
      finish();
    };
    const done = () => end(ok);
    const stop = () => end(() => fail(cancel.reason));
    const stopWaiting = whileVisible(DRAWN_MS, () => end(() => fail(new Error('The map did not finish drawing a frame.'))));
    map.on('idle', done);
    cancel.addEventListener('abort', stop);
    map.triggerRepaint();
  });
}

async function frameAt(t, ready = settled) {
  const { day } = view.get();
  if (!map?.getSource('buses')) throw new Error("The map isn't ready yet. Try again in a moment.");
  const buses = busesAt(day, t);
  const done = ready();
  map.getSource('buses').setData({
    type: 'FeatureCollection',
    features: buses.map((b) => ({
      type: 'Feature',
      properties: { color: b.color, alpha: b.alpha },
      geometry: { type: 'Point', coordinates: [b.lon, b.lat] },
    })),
  });
  await done;
  drawOverlay(t, countBySvc(buses));
  const g = composite.getContext('2d');
  g.drawImage(map.getCanvas(), 0, 0, composite.width, composite.height);
  g.drawImage(overlay, 0, 0);
}

function drawOverlay(t, counts) {
  const { day, theme } = view.get();
  const { w, h } = sizeOf();
  const k = scaleOf({ w, h });
  const c = THEMES[theme];
  const story = h > w;
  const g = overlay.getContext('2d');
  g.clearRect(0, 0, w, h);
  if (!view.get().overlay) return credit(g, w, h, k, c);

  const wash = story ? g.createLinearGradient(0, 0, 0, h * 0.3) : g.createLinearGradient(0, 0, w * 0.36, 0);
  wash.addColorStop(0, `${c.paper}f0`);
  wash.addColorStop(0.7, `${c.paper}b0`);
  wash.addColorStop(1, `${c.paper}00`);
  g.fillStyle = wash;
  g.fillRect(0, 0, story ? w : w * 0.36, story ? h * 0.3 : h);

  const x = 64 * k;
  let y = (story ? 210 : 230) * k;
  g.textBaseline = 'alphabetic';
  g.fillStyle = c.ink;
  g.font = `700 ${170 * k}px "Space Grotesk", sans-serif`;
  g.fillText(clockAt(t), x - 6 * k, y);
  y += 64 * k;
  const date = new Date(day?.date ? `${day.date}T12:00:00+08:00` : t).toLocaleDateString('en-SG', {
    timeZone: 'Asia/Singapore',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const out = `${total} ${total === 1 ? 'bus' : 'buses'} out`;
  g.font = `500 ${40 * k}px Inter, sans-serif`;
  g.fillStyle = c.muted;
  if (story) g.fillText(`${date} · ${out}`, x, y);
  else {
    g.fillText(date, x, y);
    y += 54 * k;
    g.fillText(out, x, y);
  }

  y += 40 * k;
  const chipH = 58 * k;
  const gap = 12 * k;
  let cx = x;
  g.font = `700 ${30 * k}px "Space Grotesk", sans-serif`;
  for (const svc of day.services) {
    const n = counts[svc] ?? 0;
    const label = `${svc}  ${n}`;
    const chipW = g.measureText(label).width + 36 * k;
    if (story && cx + chipW > w - x) {
      cx = x;
      y += chipH + gap;
    }
    g.globalAlpha = n ? 1 : 0.35;
    g.fillStyle = day.routes[svc].color;
    g.beginPath();
    g.roundRect(cx, y, chipW, chipH, chipH / 2);
    g.fill();
    g.fillStyle = inkOn(day.routes[svc].color);
    g.fillText(label, cx + 18 * k, y + chipH / 2 + 11 * k);
    g.globalAlpha = 1;
    if (story) cx += chipW + gap;
    else y += chipH + gap;
  }

  const size = 46 * k;
  const by = h - 56 * k;
  g.font = `700 ${size}px "Space Grotesk", sans-serif`;
  const nus = g.measureText('nus').width;
  g.font = `400 ${size}px "Space Grotesk", sans-serif`;
  const termi = g.measureText('termi').width;
  const right = w - 56 * k;
  const left = right - nus - termi;
  g.fillStyle = c.ink;
  g.fillText('termi', left, by);
  g.font = `700 ${size}px "Space Grotesk", sans-serif`;
  g.fillText('nus', left + termi, by);
  if (mark.complete && mark.naturalWidth) g.drawImage(mark, left - size * 1.25, by - size * 0.95, size, size);
  credit(g, w, h, k, c);
}

function credit(g, w, h, k, c) {
  g.font = `400 ${20 * k}px Inter, sans-serif`;
  g.fillStyle = c.muted;
  g.fillText('Map data © OpenStreetMap contributors', 56 * k, h - 56 * k);
}

let drawing = null;
let wanted = null;

async function preview() {
  const r = range();
  if (!r || !map || setting || view.get().job?.running) return;
  wanted = headIn(r);
  if (drawing) return;
  try {
    while (wanted !== null) {
      const t = wanted;
      wanted = null;
      drawing = frameAt(t);
      await drawing;
    }
  } finally {
    drawing = null;
    wanted = null;
  }
}

function visibleTime() {
  let before = 0;
  let since = null;
  const spent = () => before + (since === null ? 0 : performance.now() - since);
  const turn = () => {
    before = spent();
    since = document.hidden ? null : performance.now();
  };
  turn();
  document.addEventListener('visibilitychange', turn);
  return { spent, stop: () => document.removeEventListener('visibilitychange', turn) };
}

async function unlessCancelled(cancel, work) {
  cancel.throwIfAborted();
  let stop = null;
  const cancelled = new Promise((_, fail) => {
    stop = () => fail(cancel.reason);
    cancel.addEventListener('abort', stop);
  });
  try {
    return await Promise.race([work, cancelled]);
  } finally {
    cancel.removeEventListener('abort', stop);
  }
}

async function exportVideo() {
  const r = range();
  if (!r) return view.set((v) => ({ ...v, note: 'Pick an end time after the start time.' }));
  const { w, h } = sizeOf();
  const { seconds, date, preset } = view.get();
  const frames = Math.max(1, Math.round(seconds * FPS));
  const prev = view.get().job;
  if (prev?.url) URL.revokeObjectURL(prev.url);
  const job = {
    running: true,
    cancel: new AbortController(),
    done: 0,
    total: frames,
    eta: null,
    url: null,
    error: null,
    codec: null,
    size: 0,
  };
  view.set((v) => ({ ...v, job, note: '', playing: false }));
  const update = (patch) => view.set((v) => (v.job === job ? { ...v, job: Object.assign(job, patch) } : v));

  const cancel = job.cancel.signal;
  const until = (work) => unlessCancelled(cancel, work);
  const time = visibleTime();
  let output = null;
  try {
    await until(setting);
    await until(drawing?.catch(() => {}));
    const { BufferTarget, CanvasSource, Mp4OutputFormat, Output, QUALITY_HIGH, WebMOutputFormat, canEncodeVideo } = await until(
      import(MEDIABUNNY),
    );
    const opts = { width: w, height: h, frameRate: FPS, quality: QUALITY_HIGH };
    const avc = await until(canEncodeVideo('avc', opts));
    if (!avc && !(await until(canEncodeVideo('vp9', opts)))) throw new Error('This browser can encode neither H.264 nor VP9 video.');
    update({ codec: avc ? 'H.264 MP4' : 'VP9 WebM' });
    output = new Output({
      format: avc ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(),
      target: new BufferTarget(),
    });
    const source = new CanvasSource(composite, { codec: avc ? 'avc' : 'vp9', quality: QUALITY_HIGH });
    output.addVideoTrack(source, { frameRate: FPS });
    await until(output.start());
    for (let i = 0; i < frames; i++) {
      await frameAt(r.a + ((r.b - r.a) * i) / Math.max(1, frames - 1), () => drawn(cancel));
      await until(source.add(i / FPS, 1 / FPS));
      if (i % 5 === 4 || i === frames - 1) {
        update({ done: i + 1, eta: (time.spent() / (i + 1)) * (frames - i - 1) });
      }
    }
    await until(output.finalize());
    const blob = new Blob([output.target.buffer], { type: avc ? 'video/mp4' : 'video/webm' });
    const name = `terminus-${date}-${preset}${view.get().overlay ? '' : '-clean'}.${avc ? 'mp4' : 'webm'}`;
    update({ running: false, url: URL.createObjectURL(blob), size: blob.size, name, took: time.spent() });
  } catch (err) {
    if (output && output.state !== 'canceled' && output.state !== 'finalized') await output.cancel().catch(() => {});
    update({ running: false, ...(cancel.aborted ? { done: 0 } : { error: err.message ?? String(err) }) });
  } finally {
    time.stop();
    if (view.get().stale) loadDays();
  }
}

const mins = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
};
const mb = (n) => (n < 1_048_576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1_048_576).toFixed(1)} MB`);
const dayName = (date) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
const count = (n) => n.toLocaleString('en-GB');

const MIN = 60_000;
const SGT_MS = 8 * 3_600_000;
const SLICES = 108;
const LENGTHS = [30, 60, 90];

function Recording({ r }) {
  if (!r) return null;
  const words = {
    polling: 'recording',
    resting: 'resting, no buses just now',
    off: 'switched off',
    done: 'finished for the day',
    idle: 'not started',
  };
  const live = r.enabled && r.state === 'polling';
  return html`<p class=${live ? 'rec live' : 'rec'}>${`Today: ${r.enabled ? (words[r.state] ?? r.state) : 'switched off'}${r.samples ? ` · ${count(r.samples)} readings so far` : ''}`}</p>`;
}

function Progress({ job }) {
  if (!job) return null;
  if (job.error) return html`<p class="bad job">${`The export stopped: ${job.error}`}</p>`;
  if (job.running) {
    return html`
      <div class="job">
        <div class="bar"><div style=${{ width: `${(job.done / job.total) * 100}%` }}></div></div>
        <div class="meta">${`Frame ${job.done} of ${job.total}${job.codec ? ` · ${job.codec}` : ''}${job.eta != null ? ` · about ${mins(job.eta)} left` : ''}`}</div>
        <button class="btn ghost small" type="button" onClick=${() => job.cancel.abort()}>Cancel</button>
        <p class="hint">Keep this tab in view. The export pauses while it is hidden.</p>
      </div>
    `;
  }
  if (job.url) {
    return html`
      <div class="job done">
        <div class="meta">${`Ready: ${job.codec} · ${mb(job.size)} · ${job.total} frames in ${mins(job.took)}`}</div>
        <a class="btn accent" href=${job.url} download=${job.name}>Download the video</a>
      </div>
    `;
  }
  return html`<p class="hint job">Cancelled.</p>`;
}

function Seg({ label, value, options, onPick, disabled }) {
  return html`
    <div class="seg" role="group" aria-label=${label}>
      ${options.map(
        ([key, text]) =>
          html`<button type="button" class=${value === key ? 'on' : ''} aria-pressed=${value === key} disabled=${disabled} onClick=${() => value !== key && onPick(key)}>${text}</button>`,
      )}
    </div>
  `;
}

function ticksOf(win) {
  const step = 3 * 3_600_000;
  const out = [win.a];
  for (let t = Math.ceil((win.a + SGT_MS) / step) * step - SGT_MS; t < win.b; t += step) {
    if (t - win.a > 40 * MIN && win.b - t > 40 * MIN) out.push(t);
  }
  return [...out, win.b];
}

const PLAY = html`<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5v11l9.5-5.5z" /></svg>`;
const PAUSE = html`<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 2.5h3v11h-3zM9.5 2.5h3v11h-3z" /></svg>`;

function Timeline({ v, r, busy, set }) {
  const box = useRef(null);
  const drag = useRef(null);
  const { day } = v;
  const win = windowOf(day);
  const counts = useMemo(() => busesOut(day, win.a, win.b, SLICES), [day, win.a, win.b]);
  const most = Math.max(1, ...counts);
  const span = win.b - win.a;
  const pct = (t) => `${((t - win.a) / span) * 100}%`;
  const live = v.days?.some((d) => d.date === day.date && !d.closed);
  const head = r.a + (r.b - r.a) * v.scrub;

  const timeAt = (e) => {
    const rect = box.current.getBoundingClientRect();
    const k = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    return Math.round((win.a + k * span) / MIN) * MIN;
  };
  const move = (what, t) => {
    const now = range();
    if (!now) return;
    if (what === 'from') set({ from: Math.max(day.start, Math.min(t, now.b - MIN)), scrub: 0 });
    else if (what === 'to') set({ to: Math.min(day.end, Math.max(t, now.a + MIN)), scrub: 1 });
    else set({ scrub: Math.max(0, Math.min(1, (t - now.a) / (now.b - now.a))) });
  };
  const down = (e) => {
    if (busy || e.button !== 0) return;
    stop();
    const under = document.elementsFromPoint(e.clientX, e.clientY).map((el) => el.closest('[data-grip]')?.dataset.grip);
    drag.current = under.find((g) => g === 'from' || g === 'to') ?? 'head';
    e.currentTarget.setPointerCapture(e.pointerId);
    move(drag.current, timeAt(e));
  };
  const dragTo = (e) => drag.current && move(drag.current, timeAt(e));
  const up = () => (drag.current = null);
  const key = (what) => (e) => {
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
    const now = range();
    if (!step || busy || !now) return;
    e.preventDefault();
    stop();
    const at = what === 'from' ? now.a : what === 'to' ? now.b : now.a + (now.b - now.a) * view.get().scrub;
    move(what, Math.floor(at / MIN) * MIN + step * (e.shiftKey ? 10 : 1) * MIN);
  };
  const edge = (t, room = 0.04) => ((t - win.a) / span < room ? 'grip at-a' : (win.b - t) / span < room ? 'grip at-b' : 'grip');
  const near = (r.b - r.a) / span < 0.07;
  const slider = (what, label, t) => ({
    'data-grip': what,
    role: 'slider',
    tabindex: busy ? -1 : 0,
    'aria-label': label,
    'aria-valuemin': 0,
    'aria-valuemax': 100,
    'aria-valuenow': Math.round(((t - win.a) / span) * 100),
    'aria-valuetext': clockAt(t),
    style: { left: pct(t) },
    onKeyDown: key(what),
  });

  return html`
    <div class=${busy ? 'timeline busy' : 'timeline'}>
      <p class="cap">Buses out through the day. Drag the orange handles to choose what the video covers.</p>
      <button class="play" type="button" disabled=${busy} aria-label=${v.playing ? 'Pause the preview' : 'Play the preview'} onClick=${play}>
        ${v.playing ? PAUSE : PLAY}
      </button>
      <div class="track" ref=${box} onPointerDown=${down} onPointerMove=${dragTo} onPointerUp=${up} onPointerCancel=${up}>
        <div class="bars">
          ${counts.map((n, i) => {
            const t = win.a + ((i + 0.5) * span) / SLICES;
            if (t < day.start || t > day.end) return html`<i class="none"></i>`;
            return html`<i class=${t < r.a || t > r.b ? 'out' : ''} style=${{ height: `${Math.max(4, (n / most) * 100)}%` }}></i>`;
          })}
        </div>
        ${
          live
            ? html`<div class="now" style=${{ left: pct(day.end) }}>
                ${Math.abs(head - day.end) > span * 0.04 ? html`<span>now</span>` : null}
              </div>`
            : null
        }
        <div class=${near ? edge(r.a, 0.08) : edge(r.a)} ...${slider('from', 'Start of the video', r.a)}>
          <span>${near ? `${clockAt(r.a)}–${clockAt(r.b)}` : clockAt(r.a)}</span>
        </div>
        <div class=${edge(r.b)} ...${slider('to', 'End of the video', r.b)}>${near ? null : html`<span>${clockAt(r.b)}</span>`}</div>
        <div class="head" ...${slider('head', 'Moment shown in the preview', head)}><span>${clockAt(head)}</span></div>
      </div>
      <div class="ticks">${ticksOf(win).map((t) => html`<span style=${{ left: pct(t) }}>${clockAt(t)}</span>`)}</div>
    </div>
  `;
}

function Studio() {
  const v = useStore(view);
  const canvas = useRef(null);
  useEffect(() => {
    if (canvas.current && composite.parentNode !== canvas.current) canvas.current.replaceChildren(composite);
  });
  const busy = Boolean(v.job?.running);
  const set = (patch, redraw = 'frame') => {
    view.set((x) => ({ ...x, ...patch }));
    const failed = (err) => view.set((x) => ({ ...x, note: err.message }));
    if (redraw === 'setup') setUp().then(preview).catch(failed);
    else preview().catch(failed);
  };
  const setup = (patch) => {
    stop();
    set(patch, 'setup');
  };
  const length = (seconds) => {
    stop();
    view.set((x) => ({ ...x, seconds }));
  };
  const r = range();

  if (v.days && !v.days.length) {
    return html`<${Recording} r=${v.recording} /><p>No days recorded yet. The recorder runs from 06:30 to 00:30 Singapore time while it's switched on.</p>`;
  }
  const { w, h } = PRESETS[v.preset];
  const custom = !LENGTHS.includes(v.seconds);
  const faster = r ? Math.round((r.b - r.a) / (v.seconds * 1000)) : 0;
  return html`
    <${Recording} r=${v.recording} />
    <div class="tl-bar">
      <select aria-label="Day" value=${v.date} disabled=${busy} onChange=${(e) => pick(e.currentTarget.value)}>
        ${(v.days ?? []).map((d) => html`<option value=${d.date}>${`${dayName(d.date)} · ${d.closed ? mb(d.bytes) : 'recording'}`}</option>`)}
      </select>
      <span class="sep"></span>
      <${Seg}
        label="Shape of the video"
        value=${v.preset}
        options=${Object.entries(PRESETS).map(([key, p]) => [key, p.label])}
        disabled=${busy}
        onPick=${(preset) => setup({ preset })}
      />
      <${Seg}
        label="Map"
        value=${v.theme}
        options=${[
          ['dark', 'Dark map'],
          ['light', 'Light map'],
        ]}
        disabled=${busy}
        onPick=${(theme) => setup({ theme })}
      />
      <${Seg}
        label="Overlay"
        value=${v.overlay ? 'on' : 'off'}
        options=${[
          ['on', 'Clock and counts'],
          ['off', 'Map only'],
        ]}
        disabled=${busy}
        onPick=${(k) => setup({ overlay: k === 'on' })}
      />
      <span class="sep"></span>
      <span class="len">
        <${Seg} label="Length of the video" value=${custom ? null : v.seconds} options=${LENGTHS.map((s) => [s, `${s} s`])} disabled=${busy} onPick=${length} />
        <label class="secs">
          <input
            type="number"
            min="2"
            max="600"
            step="1"
            placeholder="Other"
            aria-label="Other length, in seconds"
            value=${custom ? v.seconds : ''}
            disabled=${busy}
            onChange=${(e) => {
              const n = Math.round(Number(e.currentTarget.value));
              if (n) length(Math.max(2, Math.min(600, n)));
              else e.currentTarget.value = custom ? v.seconds : '';
            }}
          />
          s
        </label>
      </span>
    </div>
    <div class=${`theatre ${v.preset}`}>
      ${v.loading ? html`<p class="hint">Loading the day…</p>` : null}
      <div class="screen" ref=${canvas}></div>
      ${v.day && r ? html`<${Timeline} v=${v} r=${r} busy=${busy} set=${set} />` : null}
    </div>
    <div class="export">
      <div class="what">
        <strong>${r ? `${v.seconds} s video of ${clockAt(r.a)} to ${clockAt(r.b)}` : v.day ? 'Nothing recorded to export' : 'Choose a day'}</strong>
        <span class="hint">${`${w} × ${h} · ${count(Math.round(v.seconds * FPS))} frames at ${FPS} a second${faster > 1 ? ` · ${count(faster)} times faster than real time` : ''}`}</span>
      </div>
      ${busy ? null : html`<button class="btn accent" type="button" disabled=${v.loading || v.preparing || !r || !v.day} onClick=${exportVideo}>Export the video</button>`}
      <${Progress} job=${v.job} />
    </div>
  `;
}

export function Timelapse() {
  const v = useStore(view);
  useEffect(() => {
    loadDays();
  }, []);
  return html`
    <div class="timelapse">
      ${v.note && html`<p class="bad">${v.note}</p>`}
      ${v.days ? html`<${Studio} />` : html`<p class="hint">Loading…</p>`}
    </div>
  `;
}
