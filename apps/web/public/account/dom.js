import { local, perTab } from '../assets/storage.js';

export const t = (en, ...args) => (window.i18n ? window.i18n.t(en, ...args) : en.replace(/\{(\d+)\}/g, (_, i) => String(args[i] ?? '')));
export const locale = () => window.i18n?.locale;

export const sentences = (parts) => parts.filter(Boolean).join(window.i18n?.lang === 'zh' ? '。' : '. ');

export function locationError(err) {
  if (err?.code === 1) return t('Location is off for this site. Choose your stop instead.');
  if (err?.code === 3) return t('Finding your location took too long. Choose your stop instead.');
  return t("Couldn't find your location. Choose your stop instead.");
}

const QUIET_MOST_MS = 300_000;
const quietUntil = { app: 0, auth: 0, anonymous: 0 };
const scopeOf = (path) => (path === '/api/auth/anon/web' ? 'anonymous' : /^\/api\/(auth|pair)(\/|$|\?)/.test(path) ? 'auth' : 'app');

export const quietMs = (path) => Math.min(QUIET_MOST_MS, Math.max(0, quietUntil[scopeOf(String(path))] - Date.now()));

const CARRIED_KEY = 'terminus.carried';
const LONGEST_MS = 120_000;
const MOST_WAITING = 200;
const started = new Map();
const timedBefore = new Set();
export const timings = [];
const NEVER_SENT = new Set(['launch_old_card', 'card_settled', 'start_account_ready']);
export const timingSwitch = { on: false };
let sender = null;
let lastHidden = openedHidden() ? performance.now() : -Infinity;

function openedHidden() {
  const states = performance.getEntriesByType('visibility-state');
  return states.some(({ name }) => name === 'hidden') || (globalThis.terminusOpenedHidden ?? !states.length);
}

const hiddenSince = (at) => document.visibilityState === 'hidden' || lastHidden > at;

export function startTiming(metric, kind = metric, at = performance.now()) {
  if (hiddenSince(at)) return;
  const open = started.get(metric);
  started.set(metric, { kind, at, start: open?.kind === kind ? open.start : coldOrWarm(kind) });
}

export function dropTiming(metric, kind = null) {
  if (kind === null || started.get(metric)?.kind === kind) started.delete(metric);
}

export function endTiming(metric, kind = metric) {
  const start = started.get(metric);
  if (start?.kind !== kind) return;
  requestAnimationFrame(() => {
    if (started.get(metric) !== start) return;
    started.delete(metric);
    keepTiming(metric, start.start, start.at);
  });
}

export function carryTiming(metric) {
  const start = started.get(metric);
  if (start) perTab.set(CARRIED_KEY, JSON.stringify([metric, performance.timeOrigin + start.at]));
}

function coldOrWarm(kind) {
  const start = timedBefore.has(kind) ? 'warm' : 'cold';
  timedBefore.add(kind);
  return start;
}

function keepTiming(metric, start, from) {
  const end = performance.now();
  const ms = end - from;
  if (!(ms >= 0 && ms <= LONGEST_MS)) return;
  if (!NEVER_SENT.has(metric)) timings.push({ metric, ms, start, network: navigator.connection?.type });
  if (timings.length > MOST_WAITING) timings.splice(Math.floor(Math.random() * timings.length), 1);
  try {
    performance.measure(metric, { start: Math.max(0, from), end, detail: { ms, start } });
  } catch {}
}

export const isCopy = (res) => Boolean(res.headers?.get('x-terminus-cached'));

function readTimingSwitch(path, res) {
  const said = /^\/api\/me(\/|\?|$)/.test(path) && !isCopy(res) && res.headers?.get('x-terminus-timings');
  if (!said) return;
  timingSwitch.on = said === 'on' && globalThis.terminusErrorReports?.on === true;
  if (!timingSwitch.on) timings.length = 0;
  else sender ??= import('../assets/send-timings.js').then((m) => m.start()).catch(() => {});
}

function watchNetwork(path, res, from) {
  if (/no-store/.test(res.headers.get('cache-control'))) return () => true;
  if (!globalThis.PerformanceObserver) return () => false;
  const { href } = new URL(path, location.href);
  const seen = [];
  const watch = new PerformanceObserver((list) => seen.push(...list.getEntries()));
  watch.observe({ type: 'resource', buffered: true });
  return () => {
    seen.push(...watch.takeRecords());
    watch.disconnect();
    const mine = seen.filter(({ name, startTime }) => name === href && startTime >= from);
    return mine.length > 0 && mine.every(({ transferSize }) => transferSize > 0);
  };
}

function timeRequest(path, res, start, from) {
  if (!timingSwitch.on || !res.ok || isCopy(res) || Math.random() >= 0.1) return;
  const crossedNetwork = watchNetwork(path, res, from);
  res
    .clone()
    .arrayBuffer()
    .then(
      () => crossedNetwork() && !hiddenSince(from) && keepTiming('request_total', start, from),
      () => crossedNetwork(),
    )
    .catch(() => {});
}

const [carried, carriedAt] = perTab.json(CARRIED_KEY) ?? [];
if (carried) {
  perTab.remove(CARRIED_KEY);
  startTiming(carried, carried, carriedAt - performance.timeOrigin);
}
globalThis.document?.addEventListener('visibilitychange', () => {
  lastHidden = performance.now();
  if (document.visibilityState === 'hidden') started.clear();
});

const SEND_TIMEOUT_MS = 20_000;

const WRITE_TIMEOUT_MS = 60_000;

export function timeout(ms) {
  if (AbortSignal.timeout) return AbortSignal.timeout(ms);
  const c = new AbortController();
  setTimeout(() => c.abort(), ms);
  return c.signal;
}

export const unreachable = () => new Error(t("Couldn't reach terminus. Check your connection."));
export const unreadable = () => Object.assign(unreachable(), { replied: true });

let inFlight = 0;
let quieted = [];
export const isAsking = () => inFlight > 0;
const QUIET_WAIT_MS = 10_000;
export const whenQuiet = () =>
  isAsking()
    ? Promise.race([new Promise((done) => quieted.push(done)), new Promise((done) => setTimeout(done, QUIET_WAIT_MS))])
    : Promise.resolve();

export async function send(path, options) {
  inFlight++;
  try {
    return await sendNow(path, options);
  } finally {
    inFlight--;
    if (!isAsking()) for (const done of quieted.splice(0)) done();
  }
}

const ACCOUNT_KEY = 'terminus.account';
const ACCOUNT_HEADER = 'x-terminus-account';
let shown;
let said;
let isTold = false;
let asking = null;
let drops = 0;
export const onOtherAccount = { run: () => {} };
export const onRenewalBlocked = { run: () => {} };
export const onSessionEnded = { run: () => {} };

function heardWho() {
  clearTimeout(asking?.timer);
  asking?.heard();
  asking = null;
}

function askingWho() {
  if (shown !== undefined || asking) return;
  let heard;
  const answer = new Promise((done) => (heard = done));
  asking = { answer, heard, timer: setTimeout(heardWho, SEND_TIMEOUT_MS) };
}

function show(account) {
  const words = account ?? '';
  shown = account;
  heardWho();
  if (words === said) return;
  said = words;
  isTold = local.get(ACCOUNT_KEY) === words || local.set(ACCOUNT_KEY, words);
}

export const showNobody = () => show(null);
export function nameNobody() {
  shown = null;
  said = local.get(ACCOUNT_KEY) ?? '';
  isTold = true;
  heardWho();
}
export const wasPairedHere = () => Boolean(local.get(ACCOUNT_KEY));
export const accountNamed = () => shown ?? null;
export function nameKeptAccount(me) {
  if (shown !== undefined || !me?.accountTag) return;
  shown = me.accountTag;
  heardWho();
}
export function showAccountOf(me) {
  if (me?.accountTag) return show(me.accountTag);
  shown = said = undefined;
  if (!me) drops++;
  heardWho();
}

export const isSameAccount = (was, who) => Boolean(was.accountTag) && was.accountTag === who.accountTag;

function heardFromTabs(words, isNews = false) {
  if (isTold && said !== undefined && words !== null && words !== said) onOtherAccount.run(said, isNews);
}
globalThis.window?.addEventListener?.('storage', (e) => {
  if (e.key !== ACCOUNT_KEY) return;
  const isNews = e.newValue !== null && e.newValue !== shown;
  if (said !== undefined) heardFromTabs(e.newValue, isNews);
  else if (isNews && (shown || asking)) onOtherAccount.run('', isNews);
});
globalThis.document?.addEventListener('visibilitychange', () => document.hidden || heardFromTabs(local.get(ACCOUNT_KEY)));

const isWhoAsk = (path, method) => method === 'GET' && path === '/api/me';
const namesAccount = (path, method) => !isWhoAsk(path, method) && /^\/api\/(me|auth|pair)(\/|\?|$)/.test(path);

async function noteRefused(res, account) {
  const refused = await res.json().catch(() => null);
  if (refused?.otherAccount === true && account === (shown ?? null)) onOtherAccount.run(said ?? '');
}

const accountLeft = () => Object.assign(unreachable(), { isOtherAccount: true });

async function sendNow(path, { timeoutMs = SEND_TIMEOUT_MS, asked = null, evenIfQuiet = false, ...init } = {}) {
  const scope = scopeOf(String(path));
  if (!evenIfQuiet && Date.now() < quietUntil[scope])
    throw Object.assign(new Error(t('terminus is busy. Try again in a minute.')), { status: 429 });
  const method = init.method ?? 'GET';
  const isNamed = namesAccount(String(path), method);
  if (isNamed && method !== 'GET' && shown === undefined && asking) {
    const before = drops;
    await asking.answer;
    if (before !== drops) throw accountLeft();
  }
  const account = isNamed ? (shown ?? null) : undefined;
  const dropsThen = drops;
  const isStillHere = shown ? holdAccount() : () => true;
  if (account) init.headers = { ...init.headers, [ACCOUNT_HEADER]: account };
  if (isWhoAsk(String(path), method)) askingWho();
  const start = coldOrWarm('request_total');
  const sentAt = asked?.from ?? performance.now();
  const request = (renew) => {
    if (renew) init.headers = { ...init.headers, 'x-terminus-renew': '1' };
    return fetch(path, { ...init, signal: timeout(timeoutMs) });
  };
  const res = await (asked?.reply ?? (isWhoAsk(String(path), method) ? changeSession(request, { renewing: true }) : request())).catch(
    (err) => {
      if (isWhoAsk(String(path), method)) heardWho();
      throw ['TimeoutError', 'AbortError', 'TypeError'].includes(err?.name) ? unreachable() : err;
    },
  );
  if (isWhoAsk(String(path), method) && !res.ok) heardWho();
  if (res.status === 412 && account !== undefined) noteRefused(res.clone(), account);
  if (res.status === 401 && (dropsThen !== drops || !isStillHere())) throw accountLeft();
  if (res.status === 401 && account && account === shown) onSessionEnded.run();
  noteServerDate(res);
  readTimingSwitch(String(path), res);
  timeRequest(String(path), res, start, sentAt);
  if (res.status === 429 || (res.status === 503 && res.headers.has('retry-after'))) {
    const s = Number(res.headers.get('retry-after'));
    quietUntil[scope] = Date.now() + Math.min((Number.isFinite(s) && s > 0 ? s : 60) * 1000, QUIET_MOST_MS);
  }
  return res;
}

export const SAY_KEY = 'terminus.say';

const ARRIVING_KEY = 'terminus.arriving';
const ARRIVING_FRESH_MS = 10_000;
export const arriveSoon = () => perTab.set(ARRIVING_KEY, String(Date.now()));
export function isArriving() {
  const left = Number(perTab.get(ARRIVING_KEY));
  perTab.remove(ARRIVING_KEY);
  return Date.now() - left < ARRIVING_FRESH_MS;
}
export const ADDED_PLACES_KEY = 'added-places';
export const PIN_COUNT_KEY = 'pinned-count';
export const PUSH_KEY = 'terminus.push-account';
export const PUSH_ON = '+';
const LANG_APPLIED_KEY = 'terminus-lang-applied';

const importFails = new Map();
export async function importAgain(path) {
  const fails = importFails.get(path) ?? 0;
  try {
    return await import(fails ? `${path}?retry=${fails}` : path);
  } catch (err) {
    importFails.set(path, fails + 1);
    throw err;
  }
}

let leaving = false;
let askedToEnd = null;
export const isLeaving = () => leaving;

export function holdAccount() {
  const account = shown;
  const words = (isTold && said) || local.get(ACCOUNT_KEY);
  return () => {
    if (shown && shown !== account) return false;
    const heard = local.get(ACCOUNT_KEY);
    return !heard || heard === words || heard === account;
  };
}

export async function forgetAccountHere(isOver = true, isStillHere = holdAccount()) {
  if (!isStillHere()) return;
  leaving = true;
  if (isOver || (askedToEnd && askedToEnd === shown)) showNobody();
  for (const k of [ADDED_PLACES_KEY, PIN_COUNT_KEY, LANG_APPLIED_KEY]) local.remove(k);
  const push = local.get(PUSH_KEY);
  if (push) local.set(PUSH_KEY, push.replace(PUSH_ON, ''));
  const unsubscribe = (async () => {
    const reg = await navigator.serviceWorker?.getRegistration('/app/');
    const subscription = isStillHere() ? await reg?.pushManager?.getSubscription() : null;
    if (isStillHere()) await subscription?.unsubscribe();
  })().catch(() => {});
  await Promise.race([unsubscribe, new Promise((r) => setTimeout(r, 2000))]);
  leaving = isStillHere();
}

export async function leaveAccount(isOver = true, isStillHere = holdAccount()) {
  await forgetAccountHere(isOver, isStillHere);
  if (isStillHere()) location.reload();
}

const isUnknownHere = () =>
  api('/api/me').then(
    () => false,
    (err) => err.status === 401,
  );

export async function changeSession(work, { pairing = false, renewing = false, starting = false } = {}) {
  let started = false;
  try {
    const options = renewing ? { mode: 'shared', ifAvailable: true } : {};
    return await navigator.locks.request('pair-device', options, (lock) => {
      started = true;
      return work(renewing && Boolean(lock));
    });
  } catch (err) {
    if (started) throw err;
    if (starting) throw new Error(t('This browser cannot keep your timetable. Try another browser.'));
    if (pairing) throw new Error(t('This browser cannot pair safely. Try another browser.'));
    const result = await work();
    if (renewing && result.ok) onRenewalBlocked.run();
    return result;
  }
}

export async function endHere(path, method, isStillHere = holdAccount()) {
  const account = shown;
  try {
    await changeSession(() => {
      if (account !== shown || !isStillHere()) throw accountLeft();
      return api(path, { method });
    });
  } catch (err) {
    if (err.status || err.isOtherAccount || !isStillHere()) throw err;
    askedToEnd = account;
    if (!(await isUnknownHere())) throw err;
  }
}

export async function unpair(isStillHere = holdAccount()) {
  await endHere('/api/auth/logout', 'POST', isStillHere);
  await leaveAccount(true, isStillHere);
}

export async function signedOut() {
  const isStillHere = holdAccount();
  await forgetAccountHere(false, isStillHere);
  if (isStillHere()) globalThis.location?.replace('/account/?next=/app/');
  throw new Error('signed out');
}

export async function api(path, opts) {
  return (await apiTagged(path, opts)).data;
}

const CHANGES_ACCOUNT = new Set(['POST /api/auth/anon/web', 'POST /api/pair/web', 'POST /api/auth/logout', 'DELETE /api/me']);

async function tellWorker() {
  const reg = await navigator.serviceWorker?.getRegistration('/app/');
  reg?.active?.postMessage({ kind: 'account' });
}

export async function apiTagged(
  path,
  { method = 'GET', body, ifMatch, evenIfQuiet = false, timeoutMs = method === 'GET' ? SEND_TIMEOUT_MS : WRITE_TIMEOUT_MS } = {},
) {
  const res = await send(path, {
    method,
    timeoutMs,
    evenIfQuiet,
    headers: {
      'accept-language': window.i18n?.header ?? 'en',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(ifMatch ? { 'if-match': ifMatch } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    credentials: 'same-origin',
  });
  if (res.ok && CHANGES_ACCOUNT.has(`${method} ${path}`) && !navigator.serviceWorker?.controller) await tellWorker().catch(() => {});
  const text = await res.text().catch(() => {
    if (res.ok) throw unreadable();
    return null;
  });
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {}
  if (!res.ok)
    throw Object.assign(new Error(sentence(data?.error) || t("Couldn't reach terminus. Try again in a moment.")), {
      status: res.status,
      isOtherAccount: data?.otherAccount === true,
      preview: data?.preview,
    });
  if (data === null || typeof data !== 'object') throw unreadable();
  return { data, etag: res.headers?.get('etag') ?? null, isKept: isCopy(res) };
}

export function sentence(text) {
  if (typeof text !== 'string' || !text) return '';
  const s = text[0].toUpperCase() + text.slice(1);
  if (/[.!?。！？]$/.test(s)) return s;
  return /[\u4e00-\u9fff]/.test(s) ? `${s}。` : `${s}.`;
}

const CLOCK_KEY = 'terminus.clock';
let clockPref = local.get(CLOCK_KEY) ?? 'auto';

export function setClockPref(v) {
  clockPref = v === '12' || v === '24' ? v : 'auto';
  local.set(CLOCK_KEY, clockPref);
}

const browserHour12 = () => new Intl.DateTimeFormat(locale() ?? [], { hour: 'numeric' }).resolvedOptions().hour12 === true;
export const hour12 = () => (clockPref === '12' ? true : clockPref === '24' ? false : browserHour12());

const clockOpts = () =>
  hour12() ? { hour: 'numeric', minute: '2-digit', hour12: true } : { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };

const spaced = (s) => s.replace(/([上下]午)(\d)/, '$1 $2');

export const clockIn = (date, timeZone) => spaced(date.toLocaleTimeString(locale() ?? 'en-US', { ...clockOpts(), timeZone }));

export const clock = (iso) => clockIn(new Date(iso), 'Asia/Singapore');

const SKEW_MIN_MS = 3_000;
const SKEW_SAMPLES = 5;
let skewSamples = [];
let skewMs = 0;

export function skewSample(date, localMs) {
  const server = date ? Date.parse(date) : NaN;
  return Number.isFinite(server) ? server - localMs : null;
}

export function skewOf(samples) {
  if (!samples.length) return 0;
  const most = Math.max(...samples);
  return Math.abs(most) < SKEW_MIN_MS ? 0 : most;
}

export function noteServerDate(res, localMs = Date.now()) {
  if (!res?.headers || res.headers.get('x-terminus-cached')) return;
  const s = skewSample(res.headers.get('date'), localMs);
  if (s === null) return;
  skewSamples = [...skewSamples, s].slice(-SKEW_SAMPLES);
  skewMs = skewOf(skewSamples);
}

export function noteKeptDate(res) {
  const keptAt = Number(res.headers.get('x-terminus-cached'));
  const s = keptAt ? skewSample(res.headers.get('date'), keptAt) : null;
  if (s !== null && !skewSamples.length) skewMs = skewOf([s]);
}

export const isComposing = (e) => e.isComposing || e.keyCode === 229;

export const serverNow = () => Date.now() + skewMs;

export const sgtDate = (ms) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);

export function inkOn(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
  if (!m) return '#fff';
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const n = parseInt(m[1], 16);
  const lum = 0.2126 * lin(((n >> 16) & 255) / 255) + 0.7152 * lin(((n >> 8) & 255) / 255) + 0.0722 * lin((n & 255) / 255);
  return 1.05 / (lum + 0.05) >= (lum + 0.05) / 0.061 ? '#fff' : '#1c1917';
}
