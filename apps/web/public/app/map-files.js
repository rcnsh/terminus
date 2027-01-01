import { t } from '/account/dom.js';
import { html, store, useEffect, useState, useStore } from '/assets/ui.js';

export const MAPLIBRE = '/vendor/maplibre-gl%406.11.2/';
export const PMTILES = '/vendor/pmtiles%404.5.0/pmtiles.mjs';

const TILES = '/map/campus.pmtiles';
const TILES_CHECK_MS = 7 * 86_400_000;

export const isDark = () => window.theme?.dark() ?? window.matchMedia('(prefers-color-scheme: dark)').matches;
export const styleUrl = () => `/map/style.json?theme=${isDark() ? 'dark' : 'light'}&lang=${window.i18n?.lang === 'zh' ? 'zh' : 'en'}`;

const GIVE_UP_MS = 15_000;

export const hasLines = store(false);
export const isDrawn = store(false);
export const hasFailed = store(false);

export const drawnOrFailed = () =>
  new Promise((done) => {
    const check = () => {
      if (!isDrawn.get() && !hasFailed.get()) return;
      for (const end of ends) end();
      done();
    };
    const ends = [isDrawn, hasFailed].map((x) => x.subscribe(check));
    check();
  });

let had = null;
let refused = null;

export function noteFocus() {
  had = document.activeElement;
  refused = null;
}

export function focusOnceShown(el) {
  el.focus({ preventScroll: true });
  refused = el.closest('[inert]') && el;
}

export function giveFocus() {
  const now = document.activeElement;
  if (refused?.isConnected && (now === had || now === document.body)) refused.focus({ preventScroll: true });
  refused = null;
}

export function MapWait({ visible }) {
  const isWhole = useStore(isDrawn);
  const isFailed = useStore(hasFailed);
  return !isWhole && !isFailed && html`<${Waiting} visible=${visible} />`;
}

function Waiting({ visible }) {
  const isUsable = useStore(hasLines);
  const [isLate, setLate] = useState(false);
  useEffect(() => {
    if (!visible) return;
    const giveUp = setTimeout(() => setLate(true), GIVE_UP_MS);
    return () => clearTimeout(giveUp);
  }, [visible]);
  if (isLate && isUsable) return null;
  return html`<p class="map-wait hint" role="status">${isLate ? t('The map needs a connection the first time.') : t('Loading…')}</p>`;
}

let hinted = false;

export function preloadMap() {
  if (hinted) return;
  hinted = true;
  const add = (rel, href, as) => {
    const link = document.createElement('link');
    link.rel = rel;
    link.href = href;
    if (as) link.as = as;
    document.head.append(link);
  };
  for (const href of ['/app/map.js', `${MAPLIBRE}maplibre-gl.mjs`, `${MAPLIBRE}maplibre-gl-shared.mjs`, PMTILES])
    add('modulepreload', href);
  add('preload', `${MAPLIBRE}maplibre-gl.css`, 'style');
}

const isUnmetered = () => ['wifi', 'ethernet'].includes(navigator.connection?.type) && !navigator.connection.saveData;

export async function mapAhead() {
  const worker = navigator.serviceWorker?.controller;
  if (!worker || !isUnmetered()) return;
  const kept = await caches.match(TILES).catch(() => null);
  if (kept && Date.now() - Number(kept.headers.get('x-terminus-kept') ?? 0) <= TILES_CHECK_MS) return;
  worker.postMessage({ kind: 'keep-map' });
  preloadMap();
  for (const path of [`${MAPLIBRE}maplibre-gl-worker.mjs`, styleUrl()]) fetch(path, { priority: 'low' }).catch(() => {});
}
