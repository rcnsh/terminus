import {
  Bar,
  Icon,
  Skeleton,
  focusSoon,
  html,
  reducedMotion,
  store,
  useEffect,
  useLayoutEffect,
  useMedia,
  useMemo,
  useRef,
  useState,
  useStore,
} from '/assets/ui.js';
import { dropTiming, endTiming, quietMs, send, serverNow, signedOut, startTiming, t } from '/account/dom.js';
import {
  campus as campusStore,
  haversineM,
  loadCampus,
  placeMax,
  profile,
  reloadProfile,
  restorePlace,
  saveNow,
  stopsNear,
  toast,
  withPlace,
  withoutPlace,
} from '/account/profile.js';
import { WALKER, walkingTo } from '/account/journey.js';
import { MAPLIBRE, PMTILES, focusOnceShown, hasFailed, hasLines, isDark, isDrawn, styleUrl } from '/app/map-files.js';
import {
  CHEVRON_DOWN,
  Chip,
  Dest,
  NEXT,
  Row,
  Starts,
  WaitingRows,
  aged,
  colorOf,
  etaText,
  splitBoard,
  stoppedWords,
  svcVars,
  useTurns,
} from '/app/board.js';
import { MARK, NAME_LIFT, centrePoint, fitBounds, stepAside, namedMark, showPoint } from '/app/visible.js';

const BUSES_MS = 5_000;
const BUSES_MAX_MS = 60_000;
export const busesWaitMs = (fails, quiet = 0) => Math.max(quiet, Math.min(BUSES_MAX_MS, BUSES_MS * 2 ** fails));
const ARRIVALS_MS = 15_000;
const ARRIVALS_OLD_MS = 2 * ARRIVALS_MS;
export const slideMs = (m) => Math.max(1_000, Math.min(4_000, (m / 100) * 1_000));
const SLIDE_MAX_M = 1_500;
const STALE_MS = 15_000;
const BUSES_TIMEOUT_MS = 10_000;
const AT_STOP_SIDE_PX = 22;
const AT_STOP_STEP_PX = 26;
const NEAR_CAMPUS_M = 3_000;
export const BOUNDS = [
  [103.755, 1.28],
  [103.83, 1.332],
];
const FIRST_PADDING = { top: 70, bottom: 30, left: 30, right: 30 };
const CLOSE_ZOOM = 17;
const LINE_MAX_ZOOM = 16.5;
const NAME_SIZE = 14;
const BESIDE = '(min-width: 700px)';

const campusData = store(null);
const selected = store(null);
const status = store(null);
const aside = store(null);
const sheet = store(null);
let opener = null;
let aim = null;
let framed = '';
let goal = null;
let isMapUsed = false;

const BACK_MARK = 'mapBack';
let onEntry = false;
let skipPop = false;
const atEntry = () => Boolean(history.state?.[BACK_MARK]);
function dropEntry() {
  if (!onEntry) return;
  onEntry = false;
  if (!atEntry()) return;
  skipPop = true;
  history.back();
}
function onPop(e) {
  const was = onEntry;
  onEntry = Boolean(e.state?.[BACK_MARK]);
  if (skipPop) {
    skipPop = false;
    return;
  }
  if (was && !onEntry) {
    if (location.hash === '#map') toBus();
    return;
  }
  if (onEntry && !sheet.get()?.from) dropEntry();
}
window.addEventListener('popstate', onPop);
if (history.state?.[BACK_MARK]) {
  onEntry = true;
  dropEntry();
}

function openSheet(what) {
  const was = sheet.get();
  if (what) isMapUsed = true;
  if (!what?.from) dropEntry();
  else if (!atEntry()) {
    history.pushState({ ...history.state, [BACK_MARK]: true }, '');
    onEntry = true;
  }
  if (what && !was) {
    const f = document.activeElement;
    opener = f && f !== document.body && !f.closest('.map-sheet') ? f : null;
  }
  sheet.set(what);
  markStop();
  if (what) aimAt(spotOf(what));
  else if (aim?.at) aimAt(null);
  if (!what && was) {
    const back = opener;
    opener = null;
    focusSoon(() => (back?.isConnected ? back : (document.getElementById('map-stops') ?? map?.getCanvas())));
  }
}

function spotOf(what) {
  const s = what.stop ? campusData.get()?.stops.find((x) => x.code === what.stop) : (glides.get(what.bus)?.to ?? shown.get().get(what.bus));
  return s?.lat == null ? null : { at: [s.lon, s.lat], keep: what.stop ? namedMark(s.name, NAME_SIZE) : MARK };
}

function openClose(what) {
  openSheet(what);
  if (aim) aim.zoom = CLOSE_ZOOM;
}

function showStop(code, from = null) {
  openClose(from ? { stop: code, from } : { stop: code });
}

function unfold(open) {
  const now = sheet.get();
  if (now?.stop && Boolean(now.open) !== open) sheet.set({ ...now, open });
}

function back() {
  if (atEntry() && sheet.get()?.from) history.back();
  else toBus();
}
function toBus() {
  const from = sheet.get()?.from;
  const to = from && shown.get().has(from.bus) ? from : null;
  if (to) openClose(to);
  else openSheet(null);
}
const shown = store(new Map());

let ml = null;
let map = null;
let visible = false;

const STREETS = 'protomaps';
let haveStreetsFailed = false;
let busTimer = null;
let watchId = null;
let mePoint = null;
let glides = new Map();
let lastAnswer = -Infinity;
let dimmed = false;
let glide = null;
let building = null;
let libFails = 0;
let styled = null;
let protocolAdded = false;
let fit = null;

const pageInk = () => (isDark() ? '#f2efeb' : '#1c1917');
const pagePaper = () => (isDark() ? '#1a1816' : '#ffffff');
const pageBrand = () => (isDark() ? '#fb923c' : '#c2410c');
const edgeOf = () => (isDark() ? pagePaper() : '#57534e');

async function getJSON(path, timeoutMs) {
  const res = await send(path, { credentials: 'same-origin', headers: { 'accept-language': window.i18n?.header ?? 'en' }, timeoutMs });
  if (res.status === 401) await signedOut();
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return res.json();
}

async function allowed() {
  if (!navigator.geolocation) return false;
  const state = await navigator.permissions
    ?.query({ name: 'geolocation' })
    .then((p) => p.state)
    .catch(() => null);
  return state === 'granted';
}

function ensureMap(container) {
  building ??= build(container).catch((err) => {
    building = null;
    throw err;
  });
  return building;
}

async function build(container) {
  const href = `${MAPLIBRE}maplibre-gl.css`;
  if (![...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => l.getAttribute('href') === href)) {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = href;
    document.head.append(css);
  }
  const again = libFails ? `?retry=${libFails}` : '';
  const libs = Promise.all([import(`${MAPLIBRE}maplibre-gl.mjs${again}`), import(`${PMTILES}${again}`)]).catch((err) => {
    libFails += 1;
    throw err;
  });
  const [[maplibre, { Protocol }], data] = await Promise.all([libs, loadCampus()]);
  ml = maplibre;
  campusData.set(data);
  if (!protocolAdded) ml.addProtocol('pmtiles', new Protocol({ metadata: true }).tile);
  protocolAdded = true;

  fit = campusBounds(data);
  map = new ml.Map({
    container,
    style: (styled = styleUrl()),
    bounds: fit,
    fitBoundsOptions: { padding: FIRST_PADDING },
    maxBounds: BOUNDS,
    minZoom: 13,
    maxZoom: 19,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    attributionControl: { compact: true },
    localIdeographFontFamily: "'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans SC', sans-serif",
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new ml.NavigationControl({ showCompass: false }), 'bottom-right');
  map.addControl(
    {
      onAdd() {
        this.box = document.createElement('div');
        this.box.className = 'maplibregl-ctrl maplibregl-ctrl-group';
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'map-recentre';
        b.title = t('Back to campus');
        b.setAttribute('aria-label', t('Back to campus'));
        b.innerHTML =
          '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M3,9.5L12,4l9,5.5zM6,12.5v5M10,12.5v5M14,12.5v5M18,12.5v5M3,20.5h18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        b.onclick = toCampus;
        this.box.append(b);
        return this.box;
      },
      onRemove() {
        this.box.remove();
      },
    },
    'bottom-right',
  );
  map.on('style.load', addLayers);
  map.once('idle', () => navigator.serviceWorker?.controller?.postMessage({ kind: 'keep-map' }));
  map.on('error', ({ error, sourceId }) => {
    console.error(error);
    if (!map.getSource('routes')) dropTiming('map_first_frame');
    if (sourceId !== STREETS) return;
    haveStreetsFailed = true;
    map.triggerRepaint();
  });
  const restyle = () => {
    if (styleUrl() === styled) return;
    styled = styleUrl();
    map.setStyle(styled);
  };
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', restyle);
  document.addEventListener('themechange', restyle);
  map.on('click', onClick);
  const movedByHand = () => {
    aim = null;
    isMapUsed = true;
  };
  map.on('movestart', (e) => {
    if (e.originalEvent) movedByHand();
  });
  map.on('moveend', giveWay);
  map.on('wheel', movedByHand);
  map.on('boxzoomstart', movedByHand);
  map.on('resize', () => {
    framed = '';
    reframe(0, goal);
  });
  for (const layer of ['stops', 'stop-on', 'stop-names', 'stop-on-name', 'buses']) {
    map.on('mouseenter', layer, () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', layer, () => (map.getCanvas().style.cursor = ''));
  }
  startOnMe();
  followMe();
}

function toCampus() {
  if (!map) return;
  isMapUsed = true;
  aimAt({ bounds: fit });
}

export function home() {
  openSheet(null);
  if (selected.get()) choose(null);
  toCampus();
}

export function campusBounds(data) {
  const core = new Set(data.stops.filter((s) => s.core).map((s) => s.code));
  if (!core.size) return boundsOf(data.stops.map((s) => [s.lon, s.lat]));
  const lines = Object.values(data.routes ?? {}).filter((r) => r.seq?.length && r.seq.every((code) => core.has(code)));
  return boundsOf([...data.stops.filter((s) => core.has(s.code)).map((s) => [s.lon, s.lat]), ...lines.flatMap((r) => r.line)]);
}

function boundsOf(points) {
  const lons = points.map((p) => p[0]);
  const lats = points.map((p) => p[1]);
  return [
    [Math.min(...lons), Math.min(...lats)],
    [Math.max(...lons), Math.max(...lats)],
  ];
}

async function startOnMe() {
  if (isMapUsed || !(await allowed())) return;
  navigator.geolocation.getCurrentPosition(
    (p) => {
      if (isMapUsed) return;
      const { latitude: lat, longitude: lon } = p.coords;
      const best = stopsNear(lat, lon)[0];
      if (best && best.d < NEAR_CAMPUS_M) map.jumpTo({ center: [best.s.lon, best.s.lat], zoom: 17 });
    },
    () => {},
    { maximumAge: 60_000, timeout: 8_000 },
  );
}

async function followMe() {
  if (watchId !== null || !(await allowed()) || !visible) return;
  if (watchId !== null) return;
  watchId = navigator.geolocation.watchPosition(
    (p) => {
      mePoint = { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [p.coords.longitude, p.coords.latitude] } };
      map.getSource('me')?.setData(mePoint);
    },
    () => {},
    { maximumAge: 15_000, enableHighAccuracy: true },
  );
}

function hide() {
  visible = false;
  dropTiming('map_first_frame');
  dropTiming('map_first_bus');
  clearTimeout(busTimer);
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
}

function linesDrawn() {
  if (visible && !(map.getSource('routes') && map.isSourceLoaded('routes'))) return;
  map.off('render', linesDrawn);
  if (visible) hasLines.set(true);
  endTiming('map_first_frame');
}

function streetsDrawn() {
  if (!visible || !map.getSource(STREETS) || !map.isSourceLoaded(STREETS)) return;
  if (haveStreetsFailed && !hasLines.get()) return;
  map.off('render', streetsDrawn);
  isDrawn.set(true);
}

function resume() {
  visible = true;
  map.off('render', linesDrawn);
  map.on('render', linesDrawn);
  map.off('render', streetsDrawn);
  if (!isDrawn.get()) map.on('render', streetsDrawn);
  map.resize();
  if (selected.get()) pollBuses();
  followMe();
}

const empty = { type: 'FeatureCollection', features: [] };

const routesOf = (campus) => ({
  type: 'FeatureCollection',
  features: Object.entries(campus.routes).map(([svc, r]) => ({
    type: 'Feature',
    properties: { svc, color: r.color },
    geometry: { type: 'LineString', coordinates: r.line },
  })),
});

const stopsOf = (campus) => ({
  type: 'FeatureCollection',
  features: campus.stops.map((s) => ({
    type: 'Feature',
    properties: { code: s.code, name: s.name, services: ` ${s.services.join(' ')} ` },
    geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
  })),
});

campusStore.subscribe((c) => {
  if (!c || !campusData.get() || c === campusData.get()) return;
  campusData.set(c);
  map?.getSource('routes')?.setData(routesOf(c));
  map?.getSource('stops')?.setData(stopsOf(c));
});

function addLayers() {
  const campus = campusData.get();
  const ink = pageInk();
  const paper = pagePaper();
  map.addSource('routes', { type: 'geojson', data: routesOf(campus) });
  map.addSource('stops', { type: 'geojson', data: stopsOf(campus) });
  map.addSource('buses', { type: 'geojson', data: empty });
  map.addSource('me', { type: 'geojson', data: mePoint ?? empty });
  map.addSource('stretch', { type: 'geojson', data: empty });

  const width = ['interpolate', ['linear'], ['zoom'], 13, 1.5, 16, 4, 18, 7];
  map.addLayer({
    id: 'route-casing',
    type: 'line',
    source: 'routes',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': edgeOf(), 'line-width': ['interpolate', ['linear'], ['zoom'], 13, 3, 16, 7, 18, 11], 'line-opacity': 0.9 },
  });
  map.addLayer({
    id: 'routes',
    type: 'line',
    source: 'routes',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': width },
  });
  map.addLayer({
    id: 'route-on',
    type: 'line',
    source: 'routes',
    filter: ['==', ['get', 'svc'], ''],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 13, 3, 16, 6, 18, 9] },
  });
  map.addLayer({
    id: 'stretch-casing',
    type: 'line',
    source: 'stretch',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': paper, 'line-width': ['interpolate', ['linear'], ['zoom'], 13, 7, 16, 13, 18, 18] },
  });
  map.addLayer({
    id: 'stretch',
    type: 'line',
    source: 'stretch',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 13, 5, 16, 9, 18, 13] },
  });
  map.addLayer({
    id: 'stops',
    type: 'circle',
    source: 'stops',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 2.5, 16, 5.5, 18, 8],
      'circle-color': paper,
      'circle-stroke-color': ink,
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 13, 1, 16, 2],
    },
  });
  map.addLayer({
    id: 'stop-names',
    type: 'symbol',
    source: 'stops',
    minzoom: 15,
    layout: {
      'text-field': ['get', 'name'],
      'text-font': ['Noto Sans Medium'],
      'text-size': ['interpolate', ['linear'], ['zoom'], 15, 11, 18, 14],
      'text-variable-anchor': ['top', 'bottom', 'right', 'left'],
      'text-radial-offset': 0.9,
      'text-optional': true,
      'text-max-width': 8,
    },
    paint: { 'text-color': ink, 'text-halo-color': paper, 'text-halo-width': 2.5 },
  });
  map.addLayer({
    id: 'stop-on',
    type: 'circle',
    source: 'stops',
    filter: isStop('=='),
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 9, 16, 11.5, 18, 14],
      'circle-color': pageBrand(),
      'circle-stroke-color': paper,
      'circle-stroke-width': 2,
    },
  });
  map.addLayer({
    id: 'stop-on-dot',
    type: 'circle',
    source: 'stops',
    filter: isStop('=='),
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 3, 16, 4, 18, 5],
      'circle-color': ink,
      'circle-stroke-color': paper,
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 13, 2.5, 18, 4],
    },
  });
  if (!map.hasImage('stop-mark')) map.addImage('stop-mark', { width: 16, height: 16, data: new Uint8Array(16 * 16 * 4) });
  map.addLayer({
    id: 'stop-marks',
    type: 'symbol',
    source: 'stops',
    minzoom: 15,
    layout: {
      'icon-image': 'stop-mark',
      'icon-size': ['interpolate', ['linear'], ['zoom'], 15, 0.6, 18, 1],
      'icon-allow-overlap': true,
    },
    paint: { 'icon-opacity': 0 },
  });
  map.addLayer({
    id: 'me-halo',
    type: 'circle',
    source: 'me',
    paint: { 'circle-radius': 14, 'circle-color': '#2b7bf3', 'circle-opacity': 0.18 },
  });
  map.addLayer({
    id: 'me',
    type: 'circle',
    source: 'me',
    paint: { 'circle-radius': 6.5, 'circle-color': '#2b7bf3', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2.5 },
  });
  if (!map.hasImage('heading')) map.addImage('heading', arrow('#ffffff'), { pixelRatio: 2 });
  paintBus();
  const bus = (id, image) => ({
    id,
    type: 'symbol',
    source: 'buses',
    layout: {
      'icon-image': image,
      'icon-size': BUS_SIZE,
      'icon-rotate': ['get', 'heading'],
      'icon-rotation-alignment': 'map',
      'icon-offset': ['get', 'offset'],
      'icon-allow-overlap': true,
      'icon-ignore-placement': image !== 'bus',
    },
  });
  map.addLayer({ ...bus('bus-on', 'bus-on'), filter: ['==', ['get', 'id'], ''] });
  map.addLayer(bus('buses', 'bus'));
  map.addLayer(bus('bus-heading', 'heading'));
  map.addLayer({
    id: 'stop-on-name',
    type: 'symbol',
    source: 'stops',
    filter: isStop('=='),
    layout: {
      'text-field': ['get', 'name'],
      'text-font': ['Noto Sans Medium'],
      'text-size': NAME_SIZE,
      'text-anchor': 'bottom',
      'text-offset': [0, -NAME_LIFT / NAME_SIZE],
      'text-max-width': 20,
      'text-allow-overlap': true,
    },
    paint: { 'text-color': ink, 'text-halo-color': paper, 'text-halo-width': 3 },
  });
  highlight();
  markStop();
  dim(dimmed);
  markOpen(openBus);
  drawBuses(frameAt(performance.now()));
}

const BUS_SIZE = ['interpolate', ['linear'], ['zoom'], 13, 0.64, 17, 1];
const busSize = (zoom) => Math.max(0.64, Math.min(1, 0.64 + ((zoom - 13) * 0.36) / 4));

function paintBus() {
  const paper = pagePaper();
  const color = colorOf(selected.get());
  const size = 60;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  for (const [r, fill] of [...(isDark() ? [] : [[29.5, edgeOf()]]), [27, paper], [22, color]]) {
    g.fillStyle = fill;
    g.beginPath();
    g.arc(size / 2, size / 2, r, 0, Math.PI * 2);
    g.fill();
  }
  const image = g.getImageData(0, 0, size, size);
  if (map.hasImage('bus')) map.updateImage('bus', image);
  else map.addImage('bus', image, { pixelRatio: 2 });
  const ringSize = 80;
  const rc = document.createElement('canvas');
  rc.width = rc.height = ringSize;
  const rg = rc.getContext('2d');
  rg.strokeStyle = pageInk();
  rg.lineWidth = 5;
  rg.beginPath();
  rg.arc(ringSize / 2, ringSize / 2, 33, 0, Math.PI * 2);
  rg.stroke();
  const ring = rg.getImageData(0, 0, ringSize, ringSize);
  if (map.hasImage('bus-on')) map.updateImage('bus-on', ring);
  else map.addImage('bus-on', ring, { pixelRatio: 2 });
}

function arrow(fill) {
  const size = 32;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = fill;
  g.beginPath();
  g.moveTo(16, 6);
  g.lineTo(24, 20);
  g.lineTo(16, 16.5);
  g.lineTo(8, 20);
  g.closePath();
  g.fill();
  return g.getImageData(0, 0, size, size);
}

function dim(on) {
  dimmed = on;
  if (!map?.getLayer('buses')) return;
  for (const id of ['buses', 'bus-heading', 'bus-on']) map.setPaintProperty(id, 'icon-opacity', on ? 0.4 : 1);
}

const isStop = (is) => [is, ['get', 'code'], sheet.get()?.stop ?? ''];

function markStop() {
  if (!map?.getLayer('stop-on')) return;
  for (const id of ['stop-on', 'stop-on-dot', 'stop-on-name']) map.setFilter(id, isStop('=='));
  map.setFilter('stop-names', isStop('!='));
}

function highlight() {
  if (!map?.getLayer('routes')) return;
  const svc = selected.get();
  map.setFilter('route-on', ['==', ['get', 'svc'], svc ?? '']);
  map.setPaintProperty('routes', 'line-opacity', svc ? 0.18 : 0.9);
  map.setPaintProperty('route-casing', 'line-opacity', svc ? 0.3 : 0.9);
  const on = svc ? ['in', ` ${svc} `, ['get', 'services']] : true;
  map.setPaintProperty('stops', 'circle-opacity', svc ? ['case', on, 1, 0.35] : 1);
  map.setPaintProperty('stops', 'circle-stroke-opacity', svc ? ['case', on, 1, 0.35] : 1);
  map.setPaintProperty('stop-names', 'text-opacity', svc ? ['case', on, 1, 0.4] : 1);
}

function choose(svc) {
  isMapUsed = true;
  if (svc) startTiming('map_first_bus');
  else dropTiming('map_first_bus');
  selected.set(svc);
  clearTimeout(busTimer);
  cancelAnimationFrame(glide);
  shown.set(new Map());
  glides = new Map();
  const over = sheet.get();
  if (over?.stop) sheet.set({ ...over, line: Boolean(svc), open: !svc && over.open });
  const line = svc && campusData.get()?.routes[svc]?.line;
  aimAt(line ? { bounds: boundsOf(line) } : over?.stop ? spotOf(over) : null);
  drawBuses([]);
  dim(false);
  highlight();
  if (map) paintBus();
  status.set(null);
  if (!svc) return;
  say(t('Finding {0} buses…', svc));
  pollBuses();
}

function aimAt(next) {
  aim = next;
  framed = '';
  map?.stop();
  goal = null;
  requestAnimationFrame(() => reframe());
}

function reframe(duration = 600, headed = null) {
  if (!map || !visible) return;
  const { size, covers, sheet: under } = coversOnMap();
  if (!(size.width > 0 && size.height > 0)) return;
  const now = JSON.stringify([size, covers]);
  const to = aim && now !== framed ? (cameraFor(aim, size, covers, under) ?? headed) : null;
  framed = now;
  if (to) {
    map.setMaxBounds(underSheet(size, under, to.zoom));
    map.easeTo({ ...to, duration });
    goal = to;
  } else if (!aim && !under) map.setMaxBounds(BOUNDS);
  giveWay();
}

function openMark() {
  const open = sheet.get();
  return open?.stop ? spotOf(open) : null;
}

function giveWay() {
  if (!map || !framed || map.isMoving()) return;
  const mark = openMark();
  const says = document.querySelector('.map-status');
  if (!mark || !says) return void aside.set(null);
  if (!says.offsetParent) return;
  const { size, sheet: under, onMap } = coversOnMap();
  const { across, beside } = reach(size, under);
  const free = { left: beside, right: size.width, bottom: size.height - across };
  aside.set(stepAside(onMap(atRest(says)), map.project(mark.at), mark.keep, free));
}

function say(text, isCount = false) {
  if (text !== status.get()?.text) status.set({ text, isCount });
}

function cameraFor(what, size, covers, under) {
  if (what.bounds)
    return fitBounds(size, covers, what.bounds, { minZoom: leastZoom(size, under), maxZoom: LINE_MAX_ZOOM, mark: openMark() });
  const c = map.getCenter();
  const from = goal ?? { center: [c.lng, c.lat], zoom: map.getZoom() };
  const { zoom } = what;
  what.zoom = null;
  return zoom
    ? centrePoint(size, covers, what.at, Math.max(from.zoom, zoom), what.keep)
    : showPoint(size, covers, from, what.at, what.keep);
}

function reach(size, under) {
  if (!under) return { across: 0, beside: 0 };
  return under.right - under.left > size.width - 2 ? { across: size.height - under.top, beside: 0 } : { across: 0, beside: under.right };
}

function leastZoom(size, under) {
  const { across, beside } = reach(size, under);
  const y = (lat) => (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2;
  const [[west, south], [east, north]] = BOUNDS;
  const tall = (size.height - across) / ((y(south) - y(north)) * 512);
  const wide = (size.width - beside) / (((east - west) / 360) * 512);
  return Math.max(13, Math.log2(Math.max(tall, wide)));
}

function underSheet(size, under, zoom) {
  const { across, beside } = reach(size, under);
  const deg = (px) => (px * 360) / (512 * 2 ** zoom);
  const [[west, south], [east, north]] = BOUNDS;
  return [
    [west - deg(beside), south - deg(across)],
    [east, north],
  ];
}

function atRest(el) {
  const within = el.offsetParent.getBoundingClientRect();
  const left = within.left + el.offsetLeft;
  const top = within.top + el.offsetTop;
  return { left, top, right: left + el.offsetWidth, bottom: top + el.offsetHeight };
}

function coversOnMap() {
  const box = map.getContainer().getBoundingClientRect();
  const size = { width: box.width, height: box.height };
  const seen = (el) => el.offsetWidth > 2 && el.offsetHeight > 2;
  const onMap = (r) => ({
    left: Math.round(r.left - box.left),
    top: Math.round(r.top - box.top),
    right: Math.round(r.right - box.left),
    bottom: Math.round(r.bottom - box.top),
  });
  const over = (sel) => [...document.querySelectorAll(sel)].filter(seen).map((el) => onMap(el.getBoundingClientRect()));
  const covers = over('.map .maplibregl-ctrl-bottom-right > .maplibregl-ctrl');
  const top = Math.max(0, ...over('.map-top > *').map((r) => r.bottom));
  if (top) covers.push({ left: 0, top: 0, right: size.width, bottom: top });
  const el = document.querySelector('.map-sheet:not(.leaving)');
  const under = el && seen(el) ? onMap(atRest(el)) : null;
  if (under) covers.push(under);
  return { size, covers, sheet: under, onMap };
}

let busFails = 0;
let busPolling = false;

async function pollBuses() {
  clearTimeout(busTimer);
  const svc = selected.get();
  if (!svc || !visible || busPolling) return;
  busPolling = true;
  let got;
  try {
    got = await pollOnce(svc);
  } finally {
    busPolling = false;
  }
  if (got === 'signed out') return;
  if (svc !== selected.get()) return void pollBuses();
  busFails = got === 'ok' ? 0 : busFails + 1;
  if (visible && document.visibilityState === 'visible') busTimer = setTimeout(pollBuses, busesWaitMs(busFails, quietMs('/api/buses')));
}

async function pollOnce(svc) {
  try {
    const data = await getJSON(`/api/buses?svc=${encodeURIComponent(svc)}`, BUSES_TIMEOUT_MS);
    if (svc !== selected.get()) return 'moved on';
    const old = data.available && data.stale === true;
    if (!data.available) say(t('Live buses aren’t available right now.'));
    else if (old) say(t('Bus positions may be out of date'));
    else if (!data.buses.length) say(t('No {0} buses running right now.', svc));
    else say(data.buses.length === 1 ? t('1 bus on {0}', svc) : t('{0} buses on {1}', data.buses.length, svc), true);
    if (data.available && !old && data.buses.length) endTiming('map_first_bus');
    else dropTiming('map_first_bus');
    dim(old);
    moveTo(data.buses.map((b) => ({ ...b, svc, color: colorOf(svc) })));
    return 'ok';
  } catch (err) {
    if (err.message === 'signed out') return 'signed out';
    if (svc !== selected.get()) return 'moved on';
    dropTiming('map_first_bus');
    say(navigator.onLine ? t('Live buses aren’t available right now.') : t('Live buses need a connection.'));
    if (Date.now() - lastAnswer > STALE_MS) dim(true);
    return 'failed';
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && visible && selected.get()) pollBuses();
});

function moveTo(buses) {
  const now = performance.now();
  const wall = Date.now();
  const stale = wall - lastAnswer > STALE_MS;
  lastAnswer = wall;
  const reduce = reducedMotion();
  const route = campusData.get()?.routes[selected.get()];
  const path = pathOf(route?.line, route?.loop);
  shown.set(new Map(buses.map((b) => [b.id, b])));
  const next = new Map();
  for (const raw of buses) {
    const b = { ...raw, offset: raw.at ? [-AT_STOP_SIDE_PX, AT_STOP_STEP_PX * raw.slot] : [0, 0] };
    const g = glides.get(b.id);
    const from = g ? positionAt(g, now) : null;
    const d = !reduce && !stale && from && path ? aheadBy(path, from, b) : null;
    next.set(b.id, d ? { from, to: b, start: now, path, d, ms: slideMs(d) } : { from: null, to: b, start: now });
  }
  glides = next;
  cancelAnimationFrame(glide);
  const step = (ms) => {
    drawBuses(frameAt(ms));
    if ([...glides.values()].some((g) => g.from && ms - g.start < g.ms)) glide = requestAnimationFrame(step);
  };
  glide = requestAnimationFrame(step);
}

function frameAt(now) {
  return [...glides.values()].map((g) => positionAt(g, now));
}

export function positionAt(g, now) {
  if (!g.from) return g.to;
  const k = Math.max(0, Math.min(1, (now - g.start) / g.ms));
  if (k === 1) return g.to;
  const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
  const { from, to, path, d } = g;
  const at = pointAt(path, from.along + d * e);
  const [a, b] = [pointAt(path, from.along), pointAt(path, to.along)];
  return {
    ...to,
    along: path.loop ? (((from.along + d * e) % path.total) + path.total) % path.total : from.along + d * e,
    lat: at.lat + (from.lat - a.lat) * (1 - e) + (to.lat - b.lat) * e,
    lon: at.lon + (from.lon - a.lon) * (1 - e) + (to.lon - b.lon) * e,
    heading: at.bearing,
    offset: [from.offset[0] + (to.offset[0] - from.offset[0]) * e, from.offset[1] + (to.offset[1] - from.offset[1]) * e],
  };
}

const paths = new WeakMap();

export function pathOf(line, loop) {
  if (!line || line.length < 2) return null;
  let p = paths.get(line);
  if (!p) {
    const cum = [0];
    for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + haversineM(line[i - 1][1], line[i - 1][0], line[i][1], line[i][0]));
    p = { line, cum, total: cum[cum.length - 1], loop: Boolean(loop) };
    paths.set(line, p);
  }
  return p;
}

export function aheadBy(path, f, b) {
  if (f.along == null || b.along == null || path.total <= 0 || f.along > path.total + 1 || b.along > path.total + 1) return null;
  let d = b.along - f.along;
  if (path.loop && d < -path.total / 2) d += path.total;
  return d > 0 && d <= SLIDE_MAX_M ? d : null;
}

export function pointAt(path, m) {
  const { line, cum, total } = path;
  m = path.loop ? ((m % total) + total) % total : Math.max(0, Math.min(total, m));
  let lo = 0,
    hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= m) lo = mid;
    else hi = mid;
  }
  const [aLon, aLat] = line[lo];
  const [bLon, bLat] = line[hi];
  const seg = cum[hi] - cum[lo];
  const k = seg > 0 ? (m - cum[lo]) / seg : 0;
  return { lat: aLat + (bLat - aLat) * k, lon: aLon + (bLon - aLon) * k, bearing: bearing(aLat, aLon, bLat, bLon) };
}

function bearing(aLat, aLon, bLat, bLon) {
  const r = Math.PI / 180;
  const y = Math.sin((bLon - aLon) * r) * Math.cos(bLat * r);
  const x = Math.cos(aLat * r) * Math.sin(bLat * r) - Math.sin(aLat * r) * Math.cos(bLat * r) * Math.cos((bLon - aLon) * r);
  return (((Math.atan2(y, x) / r) % 360) + 360) % 360;
}

let openBus = null;

function markOpen(b) {
  openBus = b;
  if (!map?.getSource('stretch')) return;
  map.setFilter('bus-on', ['==', ['get', 'id'], b?.id ?? '']);
  const route = campusData.get()?.routes[b?.svc];
  const path = b?.stretch && pathOf(route?.line, route?.loop);
  const line = path ? sliceOf(path, b.stretch.from, b.stretch.to) : null;
  map
    .getSource('stretch')
    .setData(line ? { type: 'Feature', properties: { color: b.color }, geometry: { type: 'LineString', coordinates: line } } : empty);
  map.setPaintProperty('route-on', 'line-opacity', line ? 0.2 : 1);
}

function sliceOf(path, a, b) {
  if (!(b > a) || a < 0 || b > path.total + 1) return null;
  const end = (m) => {
    const p = pointAt(path, Math.min(m, path.total));
    return [p.lon, p.lat];
  };
  const inner = path.line.filter((_, i) => path.cum[i] > a && path.cum[i] < b);
  return [end(a), ...inner, end(b)];
}

function drawBuses(buses) {
  map?.getSource('buses')?.setData({
    type: 'FeatureCollection',
    features: buses.map((b) => ({
      type: 'Feature',
      properties: { id: b.id, svc: b.svc, color: b.color, heading: b.heading ?? 0, offset: b.offset ?? [0, 0] },
      geometry: { type: 'Point', coordinates: [b.lon, b.lat] },
    })),
  });
}

const tapSlop = () => (window.matchMedia('(pointer: coarse)').matches ? 24 : 10);

function onClick(e) {
  const r = tapSlop();
  const around = (n) => [
    [e.point.x - n, e.point.y - n],
    [e.point.x + n, e.point.y + n],
  ];
  let best = null;
  for (const f of map.queryRenderedFeatures(around(r), { layers: ['buses', 'stops'] })) {
    const p = f.layer.id === 'buses' ? drawnAt(f) : map.project(f.geometry.coordinates);
    const d = Math.hypot(p.x - e.point.x, p.y - e.point.y) - (f.layer.id === 'buses' ? 12 : 0);
    if (d <= r && (!best || d < best.d)) best = { f, d };
  }
  if (!best) {
    const [name] = map.queryRenderedFeatures(around(4), { layers: ['stop-on-name', 'stop-on', 'stop-names'] });
    if (name) best = { f: name };
  }
  if (!best) return openSheet(null);
  if (best.f.layer.id === 'buses') return openSheet({ bus: best.f.properties.id });
  const { code } = best.f.properties;
  const now = sheet.get();
  openSheet(now?.stop === code ? { ...now, line: false } : { stop: code });
}

function drawnAt(f) {
  const p = map.project(f.geometry.coordinates);
  const o = f.properties.offset;
  const [ox, oy] = typeof o === 'string' ? JSON.parse(o) : (o ?? [0, 0]);
  const k = busSize(map.getZoom());
  const r = ((f.properties.heading - map.getBearing()) * Math.PI) / 180;
  return { x: p.x + k * (ox * Math.cos(r) - oy * Math.sin(r)), y: p.y + k * (ox * Math.sin(r) + oy * Math.cos(r)) };
}

const SvcTag = ({ svc, onClick }) =>
  html`<button type="button" class="svc-tag" style=${svcVars(colorOf(svc))} aria-label=${t('Show {0} on the map', svc)} onClick=${onClick}>${svc}</button>`;

function Pills() {
  const campus = useStore(campusData);
  const svc = useStore(selected);
  if (!campus) return null;
  return html`
    <div class="app-chips map-pills" role="group" aria-label=${t('Show a service and its buses')}>
      ${Object.keys(campus.routes)
        .sort()
        .map(
          (s) => html`
            <button type="button" key=${s} style=${svcVars(colorOf(s))} aria-pressed=${String(s === svc)} aria-label=${t('{0}: show its line and live buses', s)} onClick=${() => choose(s === svc ? null : s)}>
              <span class="dot"></span>${s}
            </button>
          `,
        )}
    </div>
  `;
}

function StopList() {
  const campus = useStore(campusData);
  const [code, setCode] = useState('');
  const stops = useMemo(() => [...(campus?.stops ?? [])].sort((a, b) => a.name.localeCompare(b.name)), [campus]);
  if (!campus) return null;
  const open = () => code && showStop(code);
  return html`
    <form
      class="map-stops"
      onSubmit=${(e) => {
        e.preventDefault();
        open();
      }}
    >
      <label class="sr-only" for="map-stops">${t('Stops on this map')}</label>
      <select
        id="map-stops"
        value=${code}
        onChange=${(e) => setCode(e.currentTarget.value)}
        onKeyDown=${(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          open();
        }}
      >
        <option value="">${t('Open a stop…')}</option>
        ${stops.map((x) => html`<option value=${x.code} key=${x.code}>${x.name}</option>`)}
      </select>
      <button type="submit" class="btn accent">${t('Open')}</button>
    </form>
    <p class="sr-only">${t("The Buses tab has every stop's buses in words.")}</p>
  `;
}

function Status() {
  const svc = useStore(selected);
  const { text, isCount } = useStore(status) ?? {};
  const by = useStore(aside);
  const box = useRef(null);
  useEffect(() => {
    const sized = new ResizeObserver(giveWay);
    sized.observe(box.current);
    return () => sized.disconnect();
  }, []);
  useLayoutEffect(giveWay, [text]);
  const moved = by && !isCount ? { transform: `translate(${Math.round(by.x)}px, ${Math.round(by.y)}px)` } : null;
  return html`<div class=${svc ? 'map-note' : 'sr-only'}><div class=${text ? `map-status${by && isCount ? ' hides' : ''}` : ''} style=${moved} role="status" ref=${box}>${text ?? ''}</div></div>`;
}

const DRAG = { start: 12, open: 24, close: 96, flick: 0.8 };
const SLIDE = 'cubic-bezier(0.32, 0.72, 0, 1)';
const BELOW = 'translateY(calc(100% + 24px))';

let isSwap = false;

function rise(el) {
  el.closest('.map-tab').querySelector('.map-sheet.leaving')?.remove();
  if (isSwap) return null;
  return reducedMotion()
    ? el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: 'ease-out' })
    : el.animate([{ transform: BELOW }, { transform: 'none' }], { duration: 280, easing: SLIDE });
}

function sink(el) {
  isSwap = true;
  queueMicrotask(() => {
    isSwap = false;
  });
  const now = getComputedStyle(el);
  const from = { transform: now.transform, opacity: now.opacity };
  const copy = el.cloneNode(true);
  copy.classList.add('leaving');
  copy.inert = true;
  copy.setAttribute('aria-hidden', 'true');
  copy.removeAttribute('aria-labelledby');
  for (const part of copy.querySelectorAll('[id]')) part.removeAttribute('id');
  el.closest('.map-tab').append(copy);
  copy.querySelector('.sheet-scroll').scrollTop = el.querySelector('.sheet-scroll').scrollTop;
  const gone = reducedMotion()
    ? copy.animate([from, { ...from, opacity: 0 }], { duration: 150, easing: 'ease-out', fill: 'forwards' })
    : copy.animate([from, { ...from, transform: BELOW }], { duration: 200, easing: SLIDE, fill: 'forwards' });
  const remove = () => copy.remove();
  gone.finished.then(remove, remove);
}

function Frame({ id, title, sub, lead, facts, onHandle, footer, children, box }) {
  const head = useRef(null);
  const drag = useRef(null);
  const dragged = useRef(false);
  const rising = useRef(null);
  useEffect(() => {
    if (head.current) focusOnceShown(head.current);
  }, [id]);
  useLayoutEffect(() => {
    const el = box.current;
    const tab = el?.closest('.map-tab');
    if (!tab) return;
    const sized = new ResizeObserver(() => {
      tab.style.setProperty('--sheet-h', `${el.offsetHeight}px`);
      reframe();
    });
    sized.observe(el);
    rising.current = rise(el);
    return () => {
      sink(el);
      sized.disconnect();
      tab.style.removeProperty('--sheet-h');
      requestAnimationFrame(() => reframe());
    };
  }, []);
  const handle = onHandle
    ? html`
        <div
          class="sheet-grab live"
          aria-hidden="true"
          onClick=${() => {
            if (dragged.current) dragged.current = false;
            else onHandle(null);
          }}
        ></div>
      `
    : html`<div class="sheet-grab" aria-hidden="true"></div>`;
  const follow = (dy) => {
    const el = box.current;
    if (!el) return;
    rising.current?.finish();
    el.classList.toggle('dragging', dy != null);
    el.style.transform = dy ? `translateY(${dy}px)` : '';
  };
  const grab = {
    onPointerDown: (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      dragged.current = false;
      drag.current = { id: e.pointerId, y: e.clientY, moved: false, trail: [{ y: e.clientY, t: e.timeStamp }] };
    },
    onPointerMove: (e) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      if (e.pointerType === 'mouse' && !(e.buttons & 1)) {
        drag.current = null;
        return;
      }
      const dy = e.clientY - d.y;
      if (!d.moved) {
        if (Math.abs(dy) < DRAG.start) return;
        d.moved = true;
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {}
      }
      d.trail.push({ y: e.clientY, t: e.timeStamp });
      while (d.trail.length > 2 && e.timeStamp - d.trail[0].t > 100) d.trail.shift();
      follow(Math.max(0, dy));
    },
    onPointerUp: (e) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      drag.current = null;
      if (!d.moved) return;
      dragged.current = true;
      const dy = e.clientY - d.y;
      const first = d.trail[0];
      const speed = e.timeStamp > first.t ? (e.clientY - first.y) / (e.timeStamp - first.t) : 0;
      const down = dy > DRAG.close || (dy > DRAG.open && speed > DRAG.flick);
      if (down && !onHandle?.(false)) return openSheet(null);
      follow(null);
      if (dy < -DRAG.open) onHandle?.(true);
    },
    onPointerCancel: () => {
      drag.current = null;
      follow(null);
    },
  };
  return html`
    <section
      class="map-sheet"
      aria-labelledby="sheet-title"
      ref=${box}
      onKeyDown=${(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        back();
      }}
    >
      <div class="sheet-scroll">
        <div class="sheet-top" ...${grab}>
          ${handle}
          <div class="sheet-head">
            ${lead}
            <div class="sheet-titles"><h2 id="sheet-title" tabindex="-1" ref=${head}>${title}</h2>${sub && html`<p class="hint">${sub}</p>`}</div>
            <button type="button" class="sheet-close" aria-label=${t('Close')} onClick=${() => openSheet(null)}>×</button>
          </div>
          ${facts && html`<div class="sheet-facts">${facts}</div>`}
        </div>
        <div class="sheet-body">${children}</div>
      </div>
      ${footer && html`<div class="sheet-foot sheet-actions">${footer}</div>`}
    </section>
  `;
}

function Summary({ stop, board, svc }) {
  const rows = board?.list ?? [];
  const r = rows.find((x) => (svc ? x.svc === svc : x.next));
  if (!board)
    return html`<span class="sum-bus" aria-hidden="true"><span class="svc-tag bt-chip sk"></span><${Bar} w="7rem" /></span><span class="sr-only">${t('Checking…')}</span>`;
  if (!r) {
    const note = board.isLost ? t("Couldn't update") : board.text;
    const words = svc && !stop.services.includes(svc) ? t('Doesn’t stop here') : (note ?? t(svc ? 'No times right now' : 'Buses here'));
    return html`<span class="sum-bus">${svc && html`<${Chip} svc=${svc} cls="bt-chip" />`}<span class="sum-to">${words}</span></span>`;
  }
  const when =
    r.running === false
      ? stoppedWords(r)[0]
      : r.etaS == null
        ? r.quality === 'unknown'
          ? t('No live times')
          : t('No time yet')
        : (r.eta ?? etaText(r.etaS, r.quality));
  return html`<span class="sum-bus"><${Chip} svc=${r.svc} color=${r.color} paid=${r.paid} cls="bt-chip" /><span class="sum-to">${r.running !== false || r.towards?.length ? html`<${Dest} r=${r} /> · ` : ''}<span class="sum-at">${when}</span></span></span>`;
}

function SectionBand({ text, open = true, onToggle, controls }) {
  if (!onToggle) return html`<h3 class="sheet-band">${text}</h3>`;
  return html`
    <button type="button" class="sheet-band" aria-expanded=${String(open)} aria-controls=${open ? controls : undefined} onClick=${onToggle}>
      ${text}<${Icon} paths=${CHEVRON_DOWN} class="chev" />
    </button>
  `;
}

function CrowdMeter({ crowd }) {
  const word = { low: t('Seats'), medium: t('Busy'), high: t('Packed') }[crowd];
  if (!word) return null;
  return html`<span class=${`bus-crowd ${crowd}`}><span class="bars" aria-hidden="true"><i></i><i></i><i></i></span>${word}</span>`;
}

const AHEAD_SHOWN = 4;

function StopStrip({ b, all, onStop }) {
  const ahead = stopsAhead(b);
  const rows = [];
  if (b.at) rows.push({ key: `at-${b.at.code}`, code: b.at.code, name: b.at.name, kind: 'here', said: t('here') });
  else if (b.stretch) {
    rows.push({
      key: `last-${b.stretch.last.code}`,
      code: b.stretch.last.code,
      name: b.stretch.last.name,
      kind: 'passed',
      said: t('passed'),
    });
    rows.push({ key: 'bus', name: t('On its way'), kind: 'bus' });
  }
  const shownAhead = all || hiddenAhead(b) <= 1 ? ahead : ahead.slice(0, AHEAD_SHOWN + 1);
  shownAhead.forEach((s, i) =>
    rows.push({ key: `${i}-${s.code}`, code: s.code, name: s.name, kind: i === 0 ? 'next' : 'stop', said: i === 0 ? t('next') : null }),
  );
  const fades = shownAhead.length < ahead.length;
  const grey = 'var(--line-strong)';
  const svc = 'var(--svc)';
  return html`
    <ol class="bus-strip" id="bus-strip" style=${svcVars(colorOf(b.svc))}>
      ${rows.map((r, i) => {
        const top = i === 0 ? 'transparent' : rows[i - 1].kind === 'passed' ? grey : svc;
        const bottom = i === rows.length - 1 && !fades ? 'transparent' : r.kind === 'passed' ? grey : svc;
        const rail = html`<span class="rail" aria-hidden="true">${r.kind === 'bus' || r.kind === 'here' ? html`<span class="marker"><${Icon} paths=${CHEVRON_DOWN} /></span>` : html`<span class="dot"></span>`}</span>`;
        const name = html`<span class="name">${r.name}${r.said && html`<span class="sr-only">, ${r.said}</span>`}</span>`;
        return html`
          <li key=${r.key} class=${`bus-stop ${r.kind}`} style=${`--top:${top};--bottom:${bottom}`}>
            ${
              r.kind === 'bus'
                ? html`<div class="bus-row">${rail}${name}</div>`
                : html`
                  <button type="button" class="bus-row" onClick=${() => onStop(r.code)}>
                    ${rail}${name}<span class="sr-only">. ${t('Show this stop')}</span><${Icon} paths=${NEXT} class="go" />
                  </button>
                `
            }
          </li>
        `;
      })}
      ${fades && html`<li key="fade" class="bus-stop fade" aria-hidden="true"><span class="rail"></span></li>`}
    </ol>
  `;
}

function stopsAhead(b) {
  const ahead = b.upcoming;
  return b.at && ahead[0]?.code === b.at.code ? ahead.slice(1) : ahead;
}

const hiddenAhead = (b) => Math.max(0, stopsAhead(b).length - (AHEAD_SHOWN + 1));

function BusSheet({ id, box, stops = false, all: allAtFirst = false }) {
  const buses = useStore(shown);
  const campus = useStore(campusData);
  const b = buses.get(id);
  const [open, setOpen] = useState(stops);
  const [all, setAll] = useState(allAtFirst);
  useEffect(() => {
    if (!b) openSheet(null);
  }, [b]);
  useEffect(() => {
    markOpen(b ?? null);
  }, [b?.id, b?.stretch?.from, b?.stretch?.to, b?.svc]);
  useEffect(() => () => markOpen(null), []);
  if (!b) return null;
  const more = hiddenAhead(b);
  const tile = html`<span class="sheet-tile bus-svc" style=${svcVars(colorOf(b.svc))} aria-hidden="true">${b.svc}</span>`;
  const where = b.at ? t('At {0}', b.at.name) : b.nextStop ? t('Next: {0}', b.nextStop.name) : null;
  const head = b.towards ? t('Towards {0}', b.towards.name) : where;
  const title = head ? html`<span class="sr-only">${t('{0} bus', b.svc)} </span>${head}` : t('{0} bus', b.svc);
  const sub = b.towards ? where : null;
  const stop = stopOfBus(campus, b);
  const go = (code) => showStop(code, { bus: id, stops: open, all });
  const onStop = (code) => {
    if (campus?.stops.some((x) => x.code === code)) go(code);
  };
  const facts = html`
    <div class="bus-info">
      ${b.plate && html`<span class="plate">${b.plate}</span>`}
      ${b.moving != null && html`<span class="bus-moving"><span class="dot" aria-hidden="true"></span>${b.moving ? t('Moving') : t('Stopped')}</span>`}
      <${CrowdMeter} crowd=${b.crowd} />
    </div>
  `;
  const footer =
    stop && html`<button type="button" class="btn small ghost" onClick=${() => go(stop.code)}>${t('Show {0}', stop.name)}</button>`;
  return html`
    <${Frame} id=${`bus-${id}`} title=${title} sub=${sub} lead=${tile} facts=${facts} onHandle=${(up) => {
      const next = up ?? !open;
      if (next !== open) setOpen(next);
      return next !== open;
    }} footer=${footer} box=${box}>
      <${SectionBand} text=${t('Stops ahead')} open=${open} onToggle=${() => setOpen(!open)} controls="bus-strip" />
      ${open && html`<${StopStrip} b=${b} all=${all} onStop=${onStop} />`}
      ${open && more > 1 && html`<button type="button" class="sheet-more" aria-expanded=${String(all)} aria-controls="bus-strip" onClick=${() => setAll(!all)}>${all ? t('Show fewer') : t('Show {0} more stops', more)}</button>`}
    <//>
  `;
}

export function stopOfBus(campus, b, name = (b.at ?? b.nextStop)?.name) {
  if (!name || !campus || b.lat == null || b.lon == null) return null;
  let best = null;
  let bestM = Infinity;
  for (const s of campus.stops) {
    if (s.name !== name || !s.services?.includes(b.svc)) continue;
    const m = haversineM(b.lat, b.lon, s.lat, s.lon);
    if (m < bestM) [best, bestM] = [s, m];
  }
  return best;
}

const PEEK_ROWS = 3;
const PIN = '<path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11Z"/><circle cx="12" cy="10" r="2.3"/>';
const STAR =
  '<path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>';

function StopSheet({ code, open, line, box, onGoTo, onSaved, active }) {
  const beside = useMedia(BESIDE);
  const campus = useStore(campusData);
  const picked = useStore(selected);
  const p = useStore(profile);
  const stop = campus?.stops.find((s) => s.code === code);
  const [board, setBoard] = useState(null);
  const [all, setAll] = useState(false);
  const [saveMsg, setSaveMsg] = useState(null);
  const [saving, setSaving] = useState(false);
  const [asked, setAsked] = useState(false);
  const last = useRef(null);

  useEffect(() => {
    setSaveMsg(null);
    setAll(false);
    reloadProfile()
      .catch(() => {})
      .finally(() => setAsked(true));
  }, [code]);

  const pub = p?.publicBuses === true;
  const known = Boolean(p) || asked;
  useEffect(() => {
    setBoard(null);
    if (!active || !known) return;
    let timer = null;
    let gone = false;
    let heardAt = 0;
    const again = () => {
      clearTimeout(timer);
      if (!gone && !document.hidden) timer = setTimeout(load, ARRIVALS_MS);
    };
    const back = () => {
      clearTimeout(timer);
      if (!gone && !document.hidden) load();
    };
    const load = async () => {
      if (Date.now() - heardAt > ARRIVALS_OLD_MS) setBoard((was) => (was?.list && !was.isLost ? null : was));
      try {
        const data = await getJSON(`/api/arrivals?stop=${encodeURIComponent(code)}${pub ? '&public=1' : ''}&stopped=1`);
        if (gone) return;
        const list = data.available || data.board.some((r) => r.running === false) ? data.board : [];
        const text = data.available ? t('No buses due') : t('No times right now');
        heardAt = Date.now();
        const got = serverNow();
        last.current = { code, got, list: data.board, starts: data.starts };
        setBoard(list.length ? { got, list, starts: data.starts, text: data.available ? null : text } : { text });
      } catch (err) {
        if (gone || err.message === 'signed out') return;
        setBoard({
          ...(last.current?.code === code && last.current),
          text: navigator.onLine ? t("Couldn't load the times. Trying again.") : t('Live times need a connection.'),
          isLost: true,
        });
      }
      again();
    };
    load();
    document.addEventListener('visibilitychange', back);
    return () => {
      gone = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', back);
    };
  }, [code, active, pub, known]);

  const now = useTurns(board?.starts);
  if (!stop) return null;
  const same = p?.places.find((x) => x.to === stop.code);
  const save = async () => {
    setSaving(true);
    setSaveMsg(null);
    try {
      if (!profile.get()) await reloadProfile();
      if (same) {
        let removed = null;
        await saveNow((x) => {
          removed = withoutPlace(x, same.key) ?? removed;
        });
        onSaved?.();
        if (removed) {
          const undo = () =>
            saveNow((x) => restorePlace(x, removed)).then(
              () => onSaved?.(),
              (err) => err.isMoved || toast(t('Not saved. Check your connection.'), { error: true }),
            );
          toast(t('{0} removed from favourites', same.label), { action: { label: t('Undo'), run: undo } });
        }
      } else {
        const keep = { isFull: profile.get().places.length >= placeMax() };
        if (!keep.isFull) await saveNow((x) => withPlace(x, stop.code, stop.name, keep));
        if (keep.isFull) setSaveMsg(t("You can't add more favourites. Remove one in Settings first."));
        else onSaved?.();
      }
    } catch (err) {
      if (err.isMoved) return;
      setSaveMsg(err.status ? t('Not saved. {0}', err.message) : t('Not saved. Check your connection.'));
    } finally {
      setSaving(false);
    }
  };
  const { running, stopped } = splitBoard(board?.list?.map((r) => aged(r, board.got, now)) ?? [], now);
  const rows = board?.isLost ? [] : running;
  const unlisted = stop.services.filter((svc) => !board?.list || !stopped.some((r) => r.svc === svc));
  const more = beside ? rows.length - PEEK_ROWS : 0;
  const pick = (svc) => choose(svc === selected.get() ? null : svc);
  const folded = !beside && !open;
  const services = new Set(board?.list ? board.list.map((r) => r.svc) : stop.services).size;
  const followed = picked && (line || stop.services.includes(picked)) ? picked : null;
  const sub = stop.longName && stop.longName !== stop.name ? stop.longName : null;
  const onHandle = (up) => {
    const next = up ?? folded;
    if (next === !folded) return false;
    unfold(next);
    return true;
  };
  const tile = html`<span class="sheet-tile stop-tile" aria-hidden="true"><${Icon} paths=${PIN} /></span>`;
  const footer = html`
    <button type="button" class="btn small accent" onClick=${() => onGoTo({ code: stop.code, name: stop.name, place: same?.key ?? null })}>${t('Go there')}</button>
    <a class="btn small ghost icon" href=${walkingTo(stop)} target="_blank" rel="noopener" aria-label=${t('Walking directions')} title=${t('Walking directions')}><${Icon} paths=${WALKER} /></a>
    <button type="button" class=${`btn small ghost icon${same ? ' on' : ''}`} disabled=${saving} onClick=${save} aria-pressed=${Boolean(same)} aria-label=${same ? t('Remove from favourites') : t('Add to favourites')} title=${same ? t('Remove from favourites') : t('Add to favourites')}><${Icon} paths=${STAR} /></button>
    ${saveMsg && html`<p class="hint" role="alert">${saveMsg}</p>`}
  `;
  return html`
    <${Frame} id=${`stop-${code}`} title=${stop.name} sub=${sub} lead=${tile} footer=${folded && line ? null : footer} onHandle=${beside ? null : onHandle} box=${box}>
      ${
        beside
          ? html`<${SectionBand} text=${t('Buses here')} />`
          : html`
            <button type="button" key="unfold" class=${folded ? 'sheet-summary' : 'sheet-band'} aria-expanded=${String(!folded)} aria-controls=${folded ? undefined : 'sheet-board'} onClick=${() => unfold(folded)}>
              ${
                folded
                  ? html`<${Summary} stop=${stop} board=${board && { ...board, list: [...rows, ...stopped] }} svc=${followed} /><span class="sum-more">${line || services < 2 ? t('Show arrivals') : t('All {0} services', services)}</span>`
                  : html`${t('Buses here')}<${Icon} paths=${CHEVRON_DOWN} class="chev" />`
              }
            </button>
          `
      }
      ${
        !folded &&
        !board &&
        html`
        <${Skeleton} said=${t('Checking…')} cls="sheet-board"
          ><${WaitingRows} services=${beside && stop.services.length - PEEK_ROWS > 1 ? stop.services.slice(0, PEEK_ROWS) : stop.services}
        /><//>
      `
      }
      ${
        !folded &&
        board?.text &&
        !rows.length &&
        html`
        <div class="sheet-note">
          <div class="hint">${board.text}</div>
          ${(!board.list || board.isLost) && unlisted.length > 0 && html`<div class="svc-tags">${unlisted.map((svc) => html`<${SvcTag} svc=${svc} key=${svc} onClick=${() => choose(svc)} />`)}</div>`}
        </div>
      `
      }
      ${
        !folded &&
        rows.length + stopped.length > 0 &&
        html`
        <div class="sheet-board" id="sheet-board">
          ${(all || more <= 1 ? rows : rows.slice(0, PEEK_ROWS)).map((r) => html`<${Row} key=${r.svc} r=${r} picked=${r.svc === picked} onPick=${pick} />`)}
          <${Starts} key=${`starts ${code}`} starts=${board.starts} rows=${stopped} now=${now} alone=${board.isLost ? !unlisted.length : !rows.length} picked=${picked} onPick=${pick} />
        </div>
        ${more > 1 && html`<button type="button" class="sheet-more" aria-expanded=${String(all)} aria-controls="sheet-board" onClick=${() => setAll(!all)}>${all ? t('Show fewer') : t('Show {0} more', more)}</button>`}
      `
      }
    <//>
  `;
}

export function MapTab({ visible: on, stop = null, onShown, onGoTo, onSaved }) {
  const container = useRef(null);
  const sheetBox = useRef(null);
  const top = useRef(null);
  const open = useStore(sheet);
  const [state, setState] = useState(map ? 'ready' : 'idle');

  useEffect(() => {
    if (!on || !stop || state !== 'ready') return;
    if (campusData.get()?.stops.some((s) => s.code === stop)) showStop(stop);
    onShown();
  }, [on, stop, state]);

  useEffect(() => {
    if (!on) return hide();
    if (map) return resume();
    visible = true;
    setState('loading');
    ensureMap(container.current)
      .then(() => {
        setState('ready');
        if (visible) resume();
      })
      .catch((err) => {
        dropTiming('map_first_frame');
        setState(visible && err.message !== 'signed out' ? 'failed' : 'idle');
      });
  }, [on]);

  useLayoutEffect(() => hasFailed.set(state === 'failed'), [state]);

  useEffect(() => {
    if (!on && !map) setState('idle');
  }, [on]);

  useEffect(() => {
    const sized = new ResizeObserver(() => reframe());
    sized.observe(top.current);
    return () => sized.disconnect();
  }, []);

  return html`
    <div id="map" class="map" role="region" aria-label=${t('Campus map')} ref=${container}>
      ${state === 'failed' && html`<p class="map-empty hint">${t('The map needs a connection the first time.')}</p>`}
    </div>
    <div class="map-top" ref=${top}>
      <${Pills} />
      <${StopList} />
      <${Status} />
    </div>
    ${open?.stop && html`<${StopSheet} code=${open.stop} open=${Boolean(open.open)} line=${Boolean(open.line)} box=${sheetBox} onGoTo=${onGoTo} onSaved=${onSaved} active=${on} />`}
    ${open?.bus && html`<${BusSheet} key=${open.bus} id=${open.bus} stops=${open.stops} all=${open.all} box=${sheetBox} />`}
  `;
}
