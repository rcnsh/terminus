const { id: SHELL_ID, hashes } = self.terminusShell;
const SHELL = `shell-${SHELL_ID}`;
const APP = '/app/';
const STATE = 'state-v1';
const OPEN_PAGES = '/open-pages';
const MARK = '/whose';
const WHOSE = 'x-terminus-whose';
const OWNER = '/whose-account';
const ACCOUNT_HEADER = 'x-terminus-account';
const SIGNED_OUT = 'signed-out';
const DATA = 'data-v3';
const MAP = 'map-v1';
const TILES = '/map/campus.pmtiles';
const TILES_CHECK_MS = 7 * 86_400_000;
const SHELL_FILES = [
  '/app/',
  '/app/app.js',
  '/app/early.js',
  '/app/offline.js',
  '/app/pressed.js',
  '/app/map-files.js',
  '/app/timing.js',
  '/app/now.js',
  '/app/pull.js',
  '/app/tabs.js',
  '/app/buses.js',
  '/app/map.js',
  '/app/visible.js',
  '/app/board.js',
  '/app/sign.js',
  '/app/app.css',
  '/assets/tabbar.css',
  '/assets/ui.js',
  '/assets/storage.js',
  '/assets/motion.js',
  '/vendor/preact-10.29.8/preact.mjs',
  '/vendor/preact-10.29.8/hooks.mjs',
  '/vendor/preact-10.29.8/htm.mjs',
  '/account/dom.js',
  '/account/preview.js',
  '/account/choice.js',
  '/account/journey.js',
  '/account/freshness.js',
  '/account/sky.js',
  '/account/daylight.js',
  '/account/active-account.js',
  '/account/profile.js',
  '/account/search.js',
  '/account/search-box.js',
  '/account/settings.js',
  '/account/settings-pages.js',
  '/account/importing.js',
  '/account/account.css',
  '/assets/site.css',
  '/assets/errors.js',
  '/assets/theme.js',
  '/assets/i18n.js',
  '/assets/sky-phase.js',
  '/assets/stars.js',
  '/assets/fonts.css',
  '/assets/fonts/inter-latin.woff2',
  '/assets/fonts/space-grotesk-latin.woff2',
  '/assets/mark.svg',
  '/favicon.svg',
  '/assets/icons/icon-192.png',
];
const ZH = '/assets/zh.js';
const HASH = new Map([...SHELL_FILES, ZH].map((path, i) => [path, hashes[i]]));
const ME = '/api/me';
const DATA_PATHS = new Set(['/api/me', '/api/me/next', '/api/me/day']);
const PRESS_PATHS = new Set(['/api/me/signal', '/api/me/step', '/api/me/once']);
const WAYS_IN = ['/api/auth/anon/web', '/api/pair/web'];
const NEW_ACCOUNT = [...WAYS_IN.map((path) => ['POST', path]), ['POST', '/api/auth/logout'], ['DELETE', '/api/me']];

self.addEventListener('install', (event) => {
  event.waitUntil(installShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(takeOver().then(() => self.clients.claim()));
});

const isShell = (name) => name.startsWith('shell-');

async function installShell() {
  const had = await Promise.all((await caches.keys()).filter(isShell).map((name) => caches.open(name)));
  const readsChinese = /^zh/i.test(self.navigator.language ?? '') || (await caches.match(ZH));
  const paths = readsChinese ? [...SHELL_FILES, ZH] : SHELL_FILES;
  const files = await Promise.all(paths.map(async (path) => [path, await fileOfThisShell(path, had)]));
  const cache = await caches.open(SHELL);
  await Promise.all(files.map(([path, res]) => cache.put(path, res)));
}

async function fileOfThisShell(path, had) {
  for (const cache of had) {
    const kept = await cache.match(path);
    if (kept && (await isOfThisShell(path, kept))) return kept;
  }
  for (const cache of ['force-cache', 'reload']) {
    const res = await fetch(path, { cache, credentials: 'same-origin' });
    if (res.ok && (await isOfThisShell(path, res))) return res;
  }
  throw new Error(`${path} is not the one this shell was made with`);
}

async function isOfThisShell(path, res) {
  if (path === APP) return res.headers.get('x-terminus-shell') === SHELL_ID;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await res.clone().arrayBuffer()));
  return Array.from(digest.subarray(0, 8), (b) => b.toString(16).padStart(2, '0')).join('') === HASH.get(path);
}

const LOADING_MS = 60_000;
let opened = null;
const readOpened = () =>
  (opened ??= caches
    .open(STATE)
    .then((cache) => cache.match(OPEN_PAGES))
    .then((res) => (res ? res.json() : { shell: null, pages: {} })));

async function saveOpened(state, windows) {
  const open = new Set(windows.map(({ id }) => id));
  for (const [id, { at }] of Object.entries(state.pages)) if (!open.has(id) && Date.now() - at > LOADING_MS) delete state.pages[id];
  await (await caches.open(STATE)).put(OPEN_PAGES, new Response(JSON.stringify(state)));
}

const isApp = (url) => Boolean(url) && new URL(url).pathname === APP;

async function noteOpened(id) {
  if (!id) return;
  const state = await readOpened();
  state.shell = SHELL;
  state.pages[id] = { shell: SHELL, at: Date.now() };
  await saveOpened(state, await self.clients.matchAll({ type: 'window' }));
}

async function shellBefore(names) {
  const name = names.find((n) => isShell(n) && n !== SHELL);
  const app = name && (await keptIn(name, '/app/app.js'));
  return app && (await isOfThisShell('/app/app.js', app)) ? SHELL : name;
}

async function takeOver() {
  const names = await caches.keys();
  const state = await readOpened();
  const before = state.shell ?? (await shellBefore(names));
  const windows = await self.clients.matchAll({ type: 'window' });
  if (before) for (const { id, url } of windows) if (isApp(url)) state.pages[id] ??= { shell: before, at: Date.now() };
  state.shell = SHELL;
  await saveOpened(state, windows);
  await markNow();
  const wanted = new Set([SHELL, DATA, MAP, STATE, SIGNED_OUT, ...Object.values(state.pages).map(({ shell }) => shell)]);
  await Promise.all(names.filter((name) => !wanted.has(name)).map((name) => caches.delete(name)));
}

async function shellFor(event) {
  const { pages } = await readOpened();
  if (pages[event.clientId]) return pages[event.clientId].shell;
  if (isApp(event.request.referrer)) return SHELL;
  const page = event.clientId ? await self.clients.get(event.clientId) : null;
  return isApp(page?.url) ? SHELL : null;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (NEW_ACCOUNT.some(([m, p]) => req.method === m && url.pathname === p)) {
    event.respondWith(changeAccount(req, url.pathname));
    return;
  }
  if (req.method === 'POST' && PRESS_PATHS.has(url.pathname)) return void event.respondWith(pressAnswer(req));
  if (req.method !== 'GET') return;
  if (DATA_PATHS.has(url.pathname)) {
    event.respondWith(networkFirst(req, event));
    return;
  }
  if (url.pathname === APP) {
    if (req.mode === 'navigate') event.respondWith(orNetwork(req, appPage(req, event)));
  } else if (HASH.has(url.pathname)) event.respondWith(orNetwork(req, shellFile(req, url.pathname, event)));
  else if (url.pathname === TILES) event.respondWith(tiles(req, event));
  else if (url.pathname.startsWith('/vendor/') || url.pathname.startsWith('/map/fonts/') || url.pathname.startsWith('/map/sprites/'))
    event.respondWith(cacheFirst(req));
  else if (url.pathname === '/api/campus') event.respondWith(campusKept(req, event));
  else if (url.pathname === '/map/style.json') event.respondWith(networkThenKept(req, event));
});

const SLOW_MS = 4_000;
const SIGNED_OUT_WAIT_MS = 1_000;

async function soonest(network, kept, event, wait = SLOW_MS) {
  event?.waitUntil(network.catch(() => {}));
  let timer;
  const slow = new Promise((ok) => {
    timer = setTimeout(ok, wait);
  });
  const first = await Promise.race([network.catch(() => {}), slow]);
  clearTimeout(timer);
  return first ?? (await kept()) ?? network;
}

async function cacheFirst(req) {
  const cache = await caches.open(MAP);
  const url = new URL(req.url);
  url.searchParams.delete('retry');
  const kept = await cache.match(url.href);
  if (kept) return kept;
  const res = await fetch(req);
  if (res.ok) {
    await cache.put(url.href, res.clone());
    await dropOtherVersions(cache, url.href);
  }
  return res;
}

const vendored = (url) => /^\/vendor\/([^/@]+)@([^/]+)\//.exec(decodeURIComponent(new URL(url).pathname));

async function dropOtherVersions(cache, url) {
  const mine = vendored(url);
  if (!mine) return;
  for (const req of await cache.keys()) {
    const v = vendored(req.url);
    if (v && v[1] === mine[1] && v[2] !== mine[2]) await cache.delete(req);
  }
}

async function networkThenKept(req, event, keep = (cache, res) => cache.put(req, res)) {
  const cache = await caches.open(MAP);
  const network = (async () => {
    const res = await fetch(req);
    if (res.ok) await keep(cache, res.clone());
    return res;
  })();
  return soonest(network, () => cache.match(req, { ignoreVary: true }), event);
}

const CAMPUS_FRESH_MS = 3_600_000;

async function keepCampus(cache, req, res) {
  if (!/json/i.test(res.headers.get('content-type') ?? '')) return false;
  const body = await res.text();
  try {
    JSON.parse(body);
  } catch {
    return false;
  }
  const headers = new Headers(res.headers);
  headers.set('x-terminus-cached', String(Date.now()));
  await cache.put(req, new Response(body, { status: 200, headers }));
  return true;
}

async function campusKept(req, event) {
  const cache = await caches.open(MAP);
  const kept = await cache.match(req);
  if (!kept) return networkThenKept(req, event, (c, res) => keepCampus(c, req, res));
  if (Date.now() - Number(kept.headers.get('x-terminus-cached') ?? 0) >= CAMPUS_FRESH_MS)
    event.waitUntil(recheckCampus(req, cache, kept.clone()));
  return kept;
}

const campusChecking = new Map();

function recheckCampus(req, cache, kept) {
  const lang = req.headers.get('accept-language') ?? '';
  if (campusChecking.has(lang)) return campusChecking.get(lang);
  const check = (async () => {
    const before = timesForgotten;
    const etag = kept.headers.get('etag');
    const headers = new Headers(req.headers);
    if (etag) headers.set('if-none-match', etag);
    const res = await fetch(new Request(req.url, { headers, credentials: 'same-origin', cache: 'no-store' }));
    if (res.status === 304 || (res.ok && etag && res.headers.get('etag') === etag)) {
      res.body?.cancel();
      return keepCampus(cache, req, kept);
    }
    if (res.status === 401) {
      if (before !== timesForgotten) return undefined;
      await forgetData();
      return tellPages({ kind: 'campus', status: 401 });
    }
    if (!res.ok || !(await keepCampus(cache, req, res))) return undefined;
    return tellPages({ kind: 'campus' });
  })()
    .catch(() => {})
    .finally(() => campusChecking.delete(lang));
  campusChecking.set(lang, check);
  return check;
}

async function tellPages(message) {
  for (const w of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) w.postMessage(message);
}

let tilesBlob = null;
let tilesFetching = null;

async function tiles(req, event) {
  const cache = await caches.open(MAP);
  const kept = await cache.match(TILES);
  if (!kept) return fetch(req);
  if (isDue(kept) && navigator.onLine && !isMetered()) event.waitUntil(keepTiles(cache, kept.headers.get('etag')));
  tilesBlob ??= { etag: kept.headers.get('etag'), blob: await kept.blob() };
  const { blob, etag } = tilesBlob;
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get('range') ?? '');
  const headers = { 'content-type': 'application/vnd.pmtiles', 'accept-ranges': 'bytes', ...(etag ? { etag } : {}) };
  if (!m) return new Response(blob, { headers: { ...headers, 'content-length': String(blob.size) } });
  const start = Number(m[1]);
  const end = m[2] ? Math.min(Number(m[2]), blob.size - 1) : blob.size - 1;
  if (start >= blob.size || end < start) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${blob.size}` } });
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    headers: { ...headers, 'content-range': `bytes ${start}-${end}/${blob.size}`, 'content-length': String(end - start + 1) },
  });
}

self.addEventListener('message', (event) => {
  if (event.data?.kind === 'keep-map') event.waitUntil(keepMap());
  if (event.data?.kind === 'account') event.waitUntil(forgetData().then(() => tellPages({ kind: 'account' })));
});

const isMetered = () => self.navigator.connection?.saveData === true || self.navigator.connection?.type === 'cellular';
const isDue = (kept) => Date.now() - Number(kept.headers.get('x-terminus-kept') ?? 0) > TILES_CHECK_MS;

async function keepMap() {
  const cache = await caches.open(MAP);
  const kept = await cache.match(TILES);
  if (!kept && !self.navigator.connection?.saveData) await keepTiles(cache, null);
  if (kept && isDue(kept) && !isMetered()) await keepTiles(cache, kept.headers.get('etag'));
}

function keepTiles(cache, etag) {
  tilesFetching ??= (async () => {
    try {
      const res = await fetch(TILES, { cache: 'no-store', priority: 'low', headers: etag ? { 'if-none-match': etag } : {} });
      const kept = await cache.match(TILES);
      const body = res.status === 200 ? res : res.status === 304 && kept;
      if (body) {
        const headers = new Headers(body.headers);
        headers.set('x-terminus-kept', String(Date.now()));
        await cache.put(TILES, new Response(await body.blob(), { headers }));
        if (body === res) tilesBlob = null;
      }
    } catch {
    } finally {
      tilesFetching = null;
    }
  })();
  return tilesFetching;
}

let isMarkOver = false;
async function markKept() {
  try {
    const mark = await (await keptIn(STATE, MARK))?.text();
    return isMarkOver ? null : (mark ?? null);
  } catch {
    return null;
  }
}
const isCurrent = async (mark) => mark !== null && (await markKept()) === mark;

async function newMark() {
  const mark = crypto.randomUUID();
  try {
    await (await caches.open(STATE)).put(MARK, new Response(mark));
    isMarkOver = false;
    return mark;
  } catch {}
  try {
    await (await caches.open(STATE)).delete(MARK);
    isMarkOver = false;
  } catch {
    isMarkOver = true;
  }
  return null;
}
let marking = null;
const markNow = async () => (await markKept()) ?? (marking ??= newMark().finally(() => (marking = null)));

async function openData() {
  try {
    const [cache, mark] = await Promise.all([caches.open(DATA), markNow()]);
    return { cache, mark };
  } catch {
    return { cache: null, mark: null };
  }
}

const endSignedOut = () => caches.delete(SIGNED_OUT).catch(() => {});

let timesForgotten = 0;

async function forgetData() {
  timesForgotten++;
  isMarkOver = true;
  await Promise.allSettled([caches.delete(DATA), caches.open(SIGNED_OUT)]);
  return newMark();
}

const jsonIn = (res) => res.json().catch(() => null);
const isEmpty = async (cache) => (await cache.keys()).length === 0;

async function ownerOf(mark) {
  const res = await keptIn(STATE, OWNER);
  return res?.headers.get(WHOSE) === mark ? res.text() : null;
}
const keepOwner = async (mark, owner) => (await caches.open(STATE)).put(OWNER, new Response(owner, { headers: { [WHOSE]: mark } }));

async function whoKept(cache, mark) {
  const res = await cache.match(ME, { ignoreSearch: true });
  return res?.headers.get(WHOSE) === mark ? jsonIn(res) : null;
}

async function accountOf(cache, mark) {
  const owner = await ownerOf(mark);
  if (owner) return owner;
  return (await whoKept(cache, mark))?.accountTag ?? null;
}

async function keptAccount() {
  const { cache, mark } = await openData();
  return mark === null ? null : accountOf(cache, mark);
}

async function isFromPageLeft(req) {
  const named = req.headers.get(ACCOUNT_HEADER);
  const kept = named ? await keptAccount().catch(() => null) : null;
  return kept !== null && kept !== named;
}

async function noteRefused(req, res, mark) {
  if (res.status !== 412) return;
  await inTurn(WHOSE, async () => {
    if (!(await isCurrent(mark))) return;
    const kept = await keptAccount().catch(() => null);
    if (kept !== null && kept !== req.headers.get(ACCOUNT_HEADER)) return;
    await forgetData();
    await tellPages({ kind: 'account', isHeard: false });
  });
}

let undecided = 0;

async function changeAccount(req, path) {
  undecided++;
  try {
    return await changedAccount(req, path);
  } finally {
    undecided--;
  }
}

async function changedAccount(req, path) {
  const isLeft = await isFromPageLeft(req);
  const isWayIn = WAYS_IN.includes(path);
  const isLogout = path === '/api/auth/logout';
  const forgotten = isLeft || isWayIn || isLogout ? Promise.resolve() : forgetData();
  const forget = () => forgotten.then(forgetData);
  const res = await fetch(req).catch(async (err) => {
    await forget();
    throw err;
  });
  if (isLogout && res.status === 409) return res;
  const isStale = res.status === 412 ? !isLeft && (!isWayIn || req.headers.has(ACCOUNT_HEADER)) : res.ok || !isWayIn;
  if (isStale) await forget();
  if (res.ok && isWayIn) await endSignedOut();
  if (res.ok) await tellPages({ kind: 'account' }).catch(() => {});
  return res;
}

const OUT_OF_ORDER_MS = 30_000;
const keeping = new Map();

function inTurn(key, work) {
  const kept = (keeping.get(key) ?? Promise.resolve()).then(work).catch(() => {});
  keeping.set(key, kept);
  return kept;
}

function keepAnswer(cache, key, res) {
  const askedAt = Number(res.headers.get('x-terminus-asked'));
  return inTurn(key, async () => {
    const newerBy = Number((await cache.match(key))?.headers.get('x-terminus-asked') ?? 0) - askedAt;
    const isOutOfOrder = newerBy > 0 && newerBy <= OUT_OF_ORDER_MS;
    if (!isOutOfOrder && (await isCurrent(res.headers.get(WHOSE)))) await cache.put(key, res);
  });
}

const isUnkept = (params) => ['from', 'fromPlace', 'arriveBy'].some((k) => params.has(k));

function keyOf(req, pathname, params) {
  const keyed = new URLSearchParams();
  for (const k of ['place', 'to', 'h12']) if (params.get(k)) keyed.set(k, params.get(k));
  const lang = (req.headers.get('accept-language') ?? '').split(',')[0].trim().slice(0, 16);
  if (lang) keyed.set('lang', lang);
  const query = String(keyed);
  return `${new URL(req.url).origin}${pathname}${query ? `?${query}` : ''}`;
}

function copyOf(res, body, { asked, mark, owner }) {
  const headers = new Headers(res.headers);
  headers.set('x-terminus-cached', String(Date.now()));
  headers.set('x-terminus-asked', String(asked));
  headers.set(WHOSE, mark);
  if (owner) headers.set(ACCOUNT_HEADER, owner);
  headers.delete('x-terminus-timings');
  return new Response(body, { status: 200, headers });
}

let newestAsked = 0;
const nextAsked = async (cache) => (newestAsked = Math.max(Date.now(), (await lastAsked(cache)) + 1, newestAsked + 1));

let presses = 0;
const lastPressKept = new Map();
let preparing = Promise.resolve();

async function preparePress(req) {
  const [{ cache, mark }, body] = await Promise.all([openData(), req.json()]);
  if (mark === null) return null;
  const params = new URL(req.url).searchParams;
  const [, kind, to] = /^(place|to):(.+)$/.exec(body.trip ?? '') ?? [];
  if (kind) params.set(kind, to);
  return { cache, mark, key: keyOf(req, '/api/me/next', params), owner: req.headers.get(ACCOUNT_HEADER) };
}

async function pressAnswer(req) {
  const n = ++presses;
  const own = req.clone();
  preparing = preparing.then(() => preparePress(own)).catch(() => null);
  const ready = await preparing;
  const res = await fetch(req);
  if (ready) await noteRefused(own, res, ready.mark);
  if (!res.ok || !ready || n < (lastPressKept.get(ready.key) ?? 0)) return res;
  lastPressKept.set(ready.key, n);
  await keepPressAnswer(ready, res.clone()).catch(() => {});
  return res;
}

async function keepPressAnswer({ cache, mark, key, owner }, res) {
  const isTheirs = await inTurn(WHOSE, () => belongs({ accountTag: owner }, false, { cache, mark }));
  if (isTheirs !== 'yes') return;
  const body = await res.arrayBuffer();
  await keepAnswer(cache, key, copyOf(res, body, { asked: await nextAsked(cache), mark, owner }));
  for (const { url } of await cache.keys()) if (url !== key && isSameCard(url, key)) await cache.delete(url);
}

function isSameCard(a, b) {
  const [one, other] = [new URL(a), new URL(b)];
  return one.pathname === other.pathname && ['place', 'to'].every((k) => one.searchParams.get(k) === other.searchParams.get(k));
}

async function unkept(req) {
  const res = await fetch(req);
  if (res.status === 401 && (await markKept()) === null) await forgetData();
  return res;
}

const yesIf = (is, otherwise) => (is ? 'yes' : otherwise);

async function belongs(who, isMe, { cache, mark }) {
  const tag = who.accountTag;
  const owner = await ownerOf(mark);
  if (owner && tag) return yesIf(owner === tag, 'no');
  const was = await whoKept(cache, mark);
  if (!isMe && !tag) return yesIf(!owner && !was?.accountTag, 'unsure');
  const isTheirs = was && isMe ? was.accountTag === tag : !owner && (!tag || (await isEmpty(cache)));
  if (isTheirs && tag) await keepOwner(mark, tag);
  return yesIf(isTheirs, isMe ? 'no' : 'unsure');
}

let confirmed = { mark: null, asked: 0 };
const isOutdated = ({ mark, asked }) => confirmed.mark === mark && asked < confirmed.asked;
const confirm = (mark, asked) => void (isOutdated({ mark, asked }) || (confirmed = { mark, asked }));

async function keepLive(res, body, { cache, key, hasCopy, named, isLate, asked, mark }) {
  if (!(await isCurrent(mark))) return;
  const isMe = new URL(key).pathname === ME;
  const who = isMe ? await jsonIn(new Response(body)) : { accountTag: res.headers.get(ACCOUNT_HEADER) ?? named };
  if (!who) return;
  const owner = who.accountTag;
  const isTheirs = await belongs(who, isMe, { cache, mark });
  if (isTheirs === 'no') {
    if (isOutdated({ mark, asked })) return;
    const now = await forgetData();
    if (now !== null) await startFor(who, now, hasCopy && key, copyOf(res, body, { asked, mark: now, owner })).catch(() => {});
    if (owner) confirm(now, asked);
    await tellPages({ kind: 'account', isHeard: false }).catch(() => {});
  } else if (isTheirs === 'yes') {
    if (owner) confirm(mark, asked);
    if (hasCopy && !isLate()) await keepAnswer(cache, key, copyOf(res, body, { asked, mark, owner }));
  }
  await endSignedOut();
}

async function startFor({ accountTag }, mark, key, copy) {
  if (accountTag) await keepOwner(mark, accountTag);
  if (key) await keepAnswer(await caches.open(DATA), key, copy);
}

async function networkFirst(req, event) {
  const { cache, mark } = await openData();
  if (mark === null) return unkept(req);
  const askedAt = Number(req.headers.get('x-terminus-asked')) || (await nextAsked(cache));
  newestAsked = Math.max(newestAsked, askedAt);
  const url = new URL(req.url);
  const key = keyOf(req, url.pathname, url.searchParams);
  const hasCopy = !isUnkept(url.searchParams);
  const pressBefore = lastPressKept.get(key);
  const named = req.headers.get(ACCOUNT_HEADER);
  const copyHere = async () => {
    if (!hasCopy) return null;
    const copy = await cache.match(key);
    const isOurs = copy?.headers.get(WHOSE) === mark && (!named || (await accountOf(cache, mark)) === named) && (await isCurrent(mark));
    return isOurs && !undecided ? copy : null;
  };
  const network = (async () => {
    const res = await fetch(req);
    if (res.status >= 500) return (await copyHere()) ?? res;
    if (res.status === 401 && !isOutdated({ mark, asked: askedAt }) && (await isCurrent(mark))) await forgetData();
    await noteRefused(req, res, mark);
    if (!res.ok) return res;
    const body = await res.clone().arrayBuffer();
    const isLate = () => lastPressKept.get(key) !== pressBefore;
    await inTurn(WHOSE, () => keepLive(res, body, { cache, key, hasCopy, named, isLate, asked: askedAt, mark }));
    return res;
  })();
  return soonest(network, copyHere, event);
}

const orNetwork = (req, answer) => Promise.resolve(answer).catch(() => fetch(req));

const keptIn = async (shell, path) => (await caches.open(shell)).match(path);

async function appPage(req, event) {
  const kept = await keptIn(SHELL, APP);
  if (!kept) return fetch(req);
  event.waitUntil(noteOpened(event.resultingClientId));
  if (!(await caches.has(SIGNED_OUT))) return kept;
  const asked = await soonest(fetch(req), async () => kept, event, SIGNED_OUT_WAIT_MS);
  return asked.type === 'opaqueredirect' || asked.redirected ? asked : kept;
}

async function shellFile(req, path, event) {
  const shell = await shellFor(event);
  const kept = shell && (await keptIn(shell, path));
  if (kept) return kept;
  const res = await fetch(req).catch(() => null);
  if (!res || res.status >= 500) return (await keptIn(SHELL, path)) ?? res ?? Response.error();
  if (shell === SHELL && res.ok && (await isOfThisShell(path, res))) event.waitUntil(keep(path, res.clone()));
  return res;
}

const keep = async (path, res) => (await caches.open(SHELL)).put(path, res);

const HOUR12 = new Intl.DateTimeFormat([], { hour: 'numeric' }).resolvedOptions().hour12 === true;
const PUSH_CARD_MS = 8_000;

self.addEventListener('push', (event) => {
  let nudge = {};
  try {
    nudge = event.data?.json() ?? {};
  } catch {}
  event.waitUntil(nudge.kind === 'term' ? notifyTerm(nudge) : notifyFromCard(Boolean(nudge.urgent), accountIn(nudge)));
});

async function isChinese() {
  let chosen = null;
  try {
    chosen = (await self.cookieStore?.get('terminus-lang'))?.value ?? null;
  } catch {}
  return chosen === 'zh' || (chosen !== 'en' && /^zh/i.test(self.navigator.language ?? ''));
}

async function notifyTerm(n) {
  const zh = await isChinese();
  return self.registration.showNotification((zh ? n.zhTitle : n.title) ?? 'terminus', {
    body: (zh ? n.zhBody : n.body) ?? '',
    tag: 'term',
    icon: '/assets/icons/icon-192.png',
    data: { url: '/app/#settings/timetable' },
  });
}

const accountIn = ({ account }) => (typeof account === 'string' && account ? account : null);
const naming = (account) => (account ? { [ACCOUNT_HEADER]: account } : {});

const sgtToday = () => new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);

async function notifyFromCard(urgent, account) {
  const date = sgtToday();
  const whose = await markNow();
  let a = null;
  try {
    const res = await fetch(`/api/me/next${HOUR12 ? '?h12=1' : ''}`, {
      credentials: 'same-origin',
      headers: naming(account),
      signal: AbortSignal.timeout?.(PUSH_CARD_MS),
    });
    a = res.ok ? await res.json() : null;
  } catch {}
  if (!a?.card) {
    const body = (await isChinese()) ? '你的行程有变化。打开 terminus 查看。' : 'Your trip has changed. Open terminus to see it.';
    return self.registration.showNotification('terminus', { body, tag: 'trip', icon: '/assets/icons/icon-192.png' });
  }
  const c = a.card;
  let title;
  let body;
  if (c.phase === 'riding' || c.phase === 'missed' || c.gone) {
    title = c.line ?? a.label;
    body = a.detail ?? '';
  } else {
    const gone = c.phase !== 'waiting' && a.leave?.at && Date.now() >= Date.parse(a.leave.at);
    title = (gone ? c.phaseText : null) ?? c.leaveBy ?? c.glance ?? a.label;
    body = c.catch ?? a.dest?.label ?? '';
  }
  const where = c.journey?.title ?? (a.arrived ? null : c.heading) ?? a.dest?.label ?? '';
  const skip = c.phase !== 'riding' && c.phase !== 'missed' ? c.actions?.find((x) => x.id === 'skipped') : null;
  return self.registration.showNotification(title, {
    body: where && where !== body ? `${body}\n${where}` : body,
    tag: 'trip',
    renotify: urgent,
    silent: !urgent,
    icon: '/assets/icons/icon-192.png',
    actions: skip ? [{ action: 'skipped', title: skip.label }] : [],
    data: { url: '/app/', trip: skip?.trip ?? null, whose, account, date },
  });
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { trip, whose, account, date } = event.notification.data ?? {};
  if (event.action === 'skipped' && trip) event.waitUntil(skipTrip(trip, whose, account, date));
  else event.waitUntil(openApp(event.notification.data?.url));
});

async function lastAsked(cache) {
  const times = (await cache.keys()).map(async (req) => {
    const pressedAt = /^\/app\/pressed\/(\d+)$/.exec(new URL(req.url).pathname)?.[1];
    return Number(pressedAt ?? (await cache.match(req))?.headers.get('x-terminus-asked') ?? 0);
  });
  return Math.max(0, ...(await Promise.all(times)));
}

async function keepSkipped(trip, { cache, mark }) {
  const n = await nextAsked(cache);
  const date = sgtToday();
  const one = { n, known: null, isBack: false, isAll: false, keys: [trip], rows: [], order: [], date, whose: mark };
  if (await isCurrent(mark)) await cache.put(`/app/pressed/${n}`, new Response(JSON.stringify(one)));
}

async function skipTrip(trip, whose, account, date) {
  if (date !== sgtToday()) return openApp();
  const from = await openData();
  if (from.mark === null || from.mark !== whose) return openApp();
  try {
    const res = await fetch(`/api/me/signal${HOUR12 ? '?h12=1' : ''}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', ...naming(account) },
      body: JSON.stringify({ kind: 'skipped', trip }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch {
    return openApp();
  }
  await keepSkipped(trip, from).catch(() => {});
  for (const w of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) w.postMessage({ kind: 'refresh' });
}

async function openApp(url = '/app/') {
  const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const app = open.find((w) => new URL(w.url).pathname.startsWith('/app'));
  if (app) {
    if (url !== '/app/' && 'navigate' in app) return app.navigate(url).then((w) => w?.focus());
    app.postMessage({ kind: 'refresh' });
    return app.focus();
  }
  return self.clients.openWindow(url);
}
