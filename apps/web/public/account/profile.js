import { html, store, useStore } from '../assets/ui.js';
import {
  api,
  apiTagged,
  dropTiming,
  endTiming,
  hour12,
  onRenewalBlocked,
  serverNow,
  setClockPref,
  sgtDate,
  startTiming,
  t,
  unreadable,
} from './dom.js';
import { accountNow, applyLate, isAccountNow, isUnsure, movedOn, onAccountDropped, untilSure } from './active-account.js';

export const profile = store(null);
profile.subscribe((p) => p && setClockPref(p.clock));
export const campus = store(null);
export const lastImport = store(null);
export const walkSpeed = store(1.3);
export const saves = store(0);
export const lists = store(0);
export const toastText = store(null);

onRenewalBlocked.run = () => toast(t('This browser cannot renew your session. Pair another device before it expires.'), { error: true });

const TOAST_MS = 4_000;
const SAVING_SHOWS_MS = 1_000;
const RUN_MS = 400;

let toastTimer = null;
let lostTimer = null;
let lostToast = null;
let waitsToast = null;
const lostShows = () => Boolean(lostTimer && toastText.get()?.error);
function sayLost(text) {
  lostToast = toast(text, { error: true });
  clearTimeout(lostTimer);
  lostTimer = setTimeout(() => (lostTimer = null), TOAST_MS);
}
export function toast(text, { error = false, action = null, ms = action ? TOAST_MS * 1.5 : TOAST_MS } = {}) {
  if (!error && !action && toastText.get()?.action) return null;
  const shown = action ? { text, error, action } : { text, error };
  toastText.set(shown);
  clearTimeout(toastTimer);
  if (!error && ms !== null) toastTimer = setTimeout(() => toastText.set(null), ms);
  return shown;
}

export function Toast() {
  const now = useStore(toastText);
  const last = now ?? Toast.last ?? { text: '' };
  Toast.last = last;
  return html`
    <div class=${`toast${now ? ' show' : ''}${last.error ? ' error' : ''}${last.action ? ' has-action' : ''}`}>
      <p role="status">${now ? now.text : ''}</p>
      ${
        now?.action &&
        html`<button
        type="button"
        class="toast-action"
        onClick=${() => {
          toastText.set(null);
          now.action.run();
        }}
      >${now.action.label}</button>`
      }
      ${now?.error && html`<button type="button" class="toast-close" aria-label=${t('Close')} onClick=${() => toastText.set(null)}>×</button>`}
      ${!now && html`<p aria-hidden="true">${last.text}</p>`}
    </div>
  `;
}

const SAVE_TRIES = 3;

let saveTimer = null;
let confirmed = null;
let pending = [];
let sending = null;
let importing = null;
let noAccount = false;
const keeping = new WeakSet();
const awaited = new WeakSet();
const own = new WeakSet();
const onSaved = new WeakMap();
let savingTimer = null;
let savingToast = null;
let edits = 0;
let sendsAgain = false;

const moved = (isSaved) => movedOn({ isMoved: true, isSaved });

async function askFor(account, opts, path = '/api/me/profile') {
  if (isUnsure()) await untilSure();
  if (!isAccountNow(account)) throw moved(false);
  const reply = await apiTagged(path, opts);
  if (!isAccountNow(account)) throw moved(opts?.method === 'PUT');
  return reply;
}

const loaded = ({ data, etag }) => {
  confirmed = { doc: data, etag };
  return data;
};

function withChanges(doc, changes) {
  const next = structuredClone(doc);
  for (const change of changes) change(next);
  return next;
}

const IN_ANY_ORDER = new Set(['trips', 'manual', 'usual', 'once']);
const HAS_VENUE = new Set(['trips', 'manual']);
const VENUE_MAX = 40;
const wholeText = (text) => text.replace(/\p{Surrogate}/gu, '');
// oxlint-disable-next-line no-control-regex
const GAPS = /[\s\x00-\x1f\x7f]+/g;
const oneLine = (text) => wholeText(text).replace(GAPS, ' ').trim();
const venueKept = (venue) => oneLine((venue ?? '').slice(0, VENUE_MAX));
const spelled = (value) =>
  JSON.stringify(value, (_, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v));

const stopSet = (stops) => [...stops].sort().join();

function residenceKept({ stops, residence }) {
  const fitting = campus.get().residences.filter((r) => stopSet(r.stops) === stopSet(stops));
  return (fitting.find((r) => r.code === residence) ?? fitting[0])?.code ?? null;
}

function asKept(key, value, today) {
  if (key === 'home' && value && campus.get()) return spelled({ stops: value.stops, residence: residenceKept(value) });
  if (!Array.isArray(value)) return spelled(value ?? null);
  const rows = value
    .filter((row) => key !== 'once' || row.date >= today)
    .map((row) => {
      if (typeof row?.label !== 'string') return spelled(row);
      const venue = HAS_VENUE.has(key) ? { venue: venueKept(row.venue) } : {};
      return spelled({ ...row, label: oneLine(row.label), ...venue });
    });
  return spelled(IN_ANY_ORDER.has(key) ? rows.sort() : rows);
}

export const holds = (doc, sent, today) =>
  Object.keys(sent).every((key) => key === 'limits' || asKept(key, doc[key], today) === asKept(key, sent[key], today));

export function startDraft() {
  confirmed = null;
  pending = [];
  noAccount = true;
  profile.set({ places: [], trips: [], pinnedStops: [], seen: [] });
}

export function startProfile(doc, etag) {
  noAccount = false;
  profile.set(withChanges(loaded({ data: doc, etag }), pending));
  sendSave().catch(() => {});
}

export const notSavedText = (err) => (err?.status ? t('Not saved. {0}', err.message) : t('Not saved. Check your connection.'));
const sayNotSaved = (err) => sayLost(notSavedText(err));

export const sayLate = (account, say) =>
  applyLate(account, () => {
    say();
    const said = toastText.get();
    return () => toastText.get() === said && toastText.set(null);
  });

onAccountDropped((left) => {
  const isLost = Boolean(saveTimer || pending.length);
  edits++;
  clearTimeout(saveTimer);
  saveTimer = confirmed = sending = importing = null;
  pending = [];
  saidEnough();
  profile.set(null);
  lastImport.set(null);
  if (isLost) sayLate(left, sayNotSaved);
});

export async function loadProfile() {
  profile.set(loaded(await askFor(accountNow())));
  return profile.get();
}

const busy = () => Boolean(saveTimer || sending || pending.length || importing);

export async function reloadProfile() {
  if (busy()) return;
  const mine = edits;
  const r = await askFor(accountNow());
  if (!busy() && mine === edits) profile.set(loaded(r));
}

const isIn = (doc, change) => spelled(withChanges(doc, [change])) === spelled(doc);
const changesNothing = (change) => isIn(profile.get(), change);

function isSaved(change) {
  const saved = sending ? sending.from : confirmed?.doc;
  return Boolean(saved) && isIn(saved, change) && changesNothing(change);
}

export function onlyNew(...changes) {
  const fresh = changes.filter((change) => !isSaved(change));
  return (x) => fresh.forEach((change) => change(x));
}

export function livesIn(r) {
  const move = (x) => (x.home = { stops: [...r.stops], residence: r.code });
  const isHome = isSaved(move);
  return (x) => {
    if (!isHome) move(x);
    x.homeWalkMin = r.walkMin;
  };
}

export function edit(change, { run = false, quiet = false, saved = null } = {}) {
  if (!saved && changesNothing(change)) {
    sendWaiting();
    return sendKept();
  }
  startTiming('profile_save');
  if (quiet) own.add(change);
  if (saved) onSaved.set(change, saved);
  record(change);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(sendWaiting, RUN_MS);
  if (!run) sendWaiting();
}

function sendWaiting() {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  sendSave().catch(() => {});
}
globalThis.document?.addEventListener('focusout', sendWaiting);
globalThis.document?.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && sendWaiting());
globalThis.addEventListener?.('hashchange', sendWaiting);

function sayIfSlow(changes) {
  if (!changes.some((c) => !awaited.has(c) && !own.has(c))) return;
  savingTimer ??= setTimeout(() => {
    savingToast = lostShows() ? null : toast(t('Saving…'), { ms: null });
  }, SAVING_SHOWS_MS);
}

function saidEnough() {
  clearTimeout(savingTimer);
  if (savingToast && toastText.get() === savingToast) toastText.set(null);
  savingTimer = savingToast = null;
}

function record(change) {
  const next = structuredClone(profile.get());
  change(next);
  profile.set(next);
  pending.push(change);
  if (sending) sendsAgain = true;
  edits++;
}

const isProfile = (doc) => !Array.isArray(doc) && Object.keys(doc).length > 0;
export const mayHaveSaved = (err, wasOnline = true) => (err.status ? err.status >= 500 : err.replied || wasOnline);

async function putProfile(account, doc, etag) {
  const reply = await askFor(account, { method: 'PUT', body: doc, ifMatch: etag ?? undefined });
  if (!isProfile(reply.data)) throw unreadable();
  return loaded(reply);
}

async function savedAfterAll(account, sent) {
  const read = await askFor(account, { evenIfQuiet: true }).catch(() => null);
  if (!read || !isProfile(read.data)) return null;
  const doc = loaded(read);
  return holds(doc, sent, sgtDate(serverNow())) ? doc : null;
}

async function isLateLost({ sent, wasOnline }, err) {
  if (err.isMoved) return !err.isSaved;
  return !(sent && mayHaveSaved(err, wasOnline) && (await savedAfterAll(accountNow(), sent)));
}

function sendSave() {
  if (noAccount || sending || importing || !pending.length) return sending?.done ?? Promise.resolve(null);
  const changes = pending;
  pending = [];
  sendsAgain = false;
  let waiting = false;
  const batch = { changes };
  const account = accountNow();
  sayIfSlow(changes);
  batch.done = (async () => {
    try {
      let saved = null;
      for (let tries = 1; !saved; tries++) {
        if (!confirmed) loaded(await askFor(account));
        batch.from ??= confirmed.doc;
        const sent = withChanges(confirmed.doc, changes);
        const wasOnline = navigator.onLine !== false;
        Object.assign(batch, { sent, wasOnline });
        try {
          saved = await putProfile(account, sent, confirmed.etag);
        } catch (err) {
          if (!isAccountNow(account)) throw err;
          const isOutdated = err.status === 412 && !err.isOtherAccount && tries < SAVE_TRIES;
          if (isOutdated) confirmed = null;
          else if (mayHaveSaved(err, wasOnline)) saved = await savedAfterAll(account, sent);
          if (!isOutdated && !saved) throw err;
        }
      }
      profile.set(withChanges(saved, pending));
      if (waitsToast && toastText.get() === waitsToast) toastText.set(null);
      waitsToast = null;
      if (!pending.length) {
        if (savingTimer && !lostTimer && lostToast && toastText.get() === lostToast) toastText.set(null);
        saidEnough();
        endTiming('profile_save');
      }
      saves.set((n) => n + 1);
      for (const change of changes) onSaved.get(change)?.();
      return saved;
    } catch (err) {
      if (!isAccountNow(account)) {
        if (await isLateLost(batch, err)) sayLate(account, () => sayNotSaved(err));
        throw moved();
      }
      dropTiming('profile_save');
      saidEnough();
      const again = mayWork(err) ? changes.filter((c) => keeping.has(c)) : [];
      waiting = again.length > 0 && !sendsAgain;
      pending = [...again, ...pending];
      if (confirmed) profile.set(withChanges(confirmed.doc, pending));
      const isLost = changes.some((c) => !again.includes(c) && (!awaited.has(c) || keeping.has(c)));
      if (isLost || waiting) sayNotSaved(err);
      if (waiting && !isLost) waitsToast = lostToast;
      throw err;
    } finally {
      if (isAccountNow(account)) sending = null;
      if (!saveTimer && !waiting) sendSave().catch(() => {});
    }
  })();
  sending = batch;
  return batch.done;
}

export async function settleProfile() {
  sendWaiting();
  while (!noAccount && busy()) await (importing ? importing.catch(() => {}) : sendSave());
}

export function saveSoon(change) {
  if (changesNothing(change)) return sendKept();
  awaited.add(change);
  keeping.add(change);
  record(change);
  sendSave().catch(() => {});
}

export function sendKept() {
  if (sending) sendsAgain = true;
  else sendSave().catch(() => {});
}

const mayWork = (err) => !err.status || err.status === 429 || err.status >= 500;

export async function saveNow(mine) {
  clearTimeout(saveTimer);
  saveTimer = null;
  const account = accountNow();
  awaited.add(mine);
  record(mine);
  for (;;) {
    if (!isAccountNow(account)) throw moved();
    if (sending?.changes.includes(mine)) return sending.done;
    if (sending) await sending.done.catch(() => {});
    else if (importing) await importing.catch(() => {});
    else sendSave().catch(() => {});
  }
}

export const pendingVenues = (doc) => (doc.unresolved ?? []).filter((u) => !u.skipped);
export const pendingText = (n) => (n === 1 ? t('1 class needs a stop') : t('{0} classes need a stop', n));

async function settleSaves() {
  clearTimeout(saveTimer);
  saveTimer = null;
  while (importing) await importing.catch(() => {});
  sendKept();
  while (sending) await sending.done.catch(() => {});
}

const askImport = (account, step, body) => askFor(account, { method: 'POST', body }, `/api/me/import/${step}${hour12() ? '?h12=1' : ''}`);

export async function previewImport(account, share, isWanted) {
  await settleSaves();
  if (!isWanted()) throw moved(false);
  const { data } = await askImport(account, 'preview', { share });
  if (!data.review || !Array.isArray(data.groups)) throw unreadable();
  return data;
}

export async function applyImport(account, share, review) {
  await settleSaves();
  const run = (async () => {
    try {
      const { data, etag } = await askImport(account, 'apply', { share, review });
      if (!data.profile) throw unreadable();
      confirmed = { doc: data.profile, etag };
      profile.set(withChanges(data.profile, pending));
      lastImport.set({ term: data.term, needsReimport: data.needsReimport === true });
      return data;
    } finally {
      if (isAccountNow(account)) importing = null;
      if (!saveTimer) sendSave().catch(() => {});
    }
  })();
  importing = run;
  return run;
}

let campusAsked = null;
export async function loadCampus() {
  if (campus.get()) return campus.get();
  campusAsked ??= api('/api/campus').finally(() => (campusAsked = null));
  campus.set(await campusAsked);
  return campus.get();
}

export const campusRefused = store(false);

navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.kind !== 'campus') return;
  if (e.data.status === 401) campusRefused.set(true);
  else if (!e.data.status && campus.get())
    api('/api/campus').then(
      (c) => campus.set(c),
      () => {},
    );
});

export const stopsByName = (c = campus.get()) =>
  (c?.stops ?? []).map(({ code, name, lat, lon }) => ({ code, name, lat, lon })).sort((a, b) => a.name.localeCompare(b.name));

export const residencesByName = (c = campus.get()) =>
  [...(c?.residences ?? [])].sort((a, b) => Number(b.common === true) - Number(a.common === true) || a.name.localeCompare(b.name));

export function ResidenceOptions({ residences }) {
  const option = (r) => html`<option value=${r.code} key=${r.code}>${r.name}</option>`;
  const common = residences.filter((r) => r.common);
  if (!common.length) return residences.map(option);
  return html`
    <optgroup label=${t('Most common')}>${common.map(option)}</optgroup>
    <optgroup label=${t('Other residences')}>${residences.filter((r) => !r.common).map(option)}</optgroup>
  `;
}

export function stopName(code) {
  const c = campus.get();
  return c?.stops.find((s) => s.code === code)?.name ?? c?.destinations?.find((d) => d.code === code)?.label ?? code;
}

export function haversineM(aLat, aLon, bLat, bLon) {
  const r = (d) => (d * Math.PI) / 180;
  const s = Math.sin(r(bLat - aLat) / 2) ** 2 + Math.cos(r(aLat)) * Math.cos(r(bLat)) * Math.sin(r(bLon - aLon) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function stopsNear(lat, lon) {
  return stopsByName()
    .map((s) => ({ s, d: haversineM(lat, lon, s.lat, s.lon) }))
    .sort((a, b) => a.d - b.d);
}

export const residenceFor = (home) => residencesByName().find((r) => r.code === home?.residence) ?? null;

export function homeWithStop(home, code) {
  const rest = residenceFor(home) ? [] : (home?.stops ?? []).slice(1).filter((s) => s !== code);
  const stops = code ? [code, ...rest] : rest;
  return stops.length ? { stops, residence: null } : null;
}

export const limit = (key, fallback) => profile.get()?.limits?.[key] ?? fallback;

export const pinMax = () => limit('pinnedStops', 8);

export const placeMax = () => limit('places', 12);

export async function togglePin(code) {
  if (!profile.get()) await reloadProfile().catch(() => {});
  if (!profile.get()) return toast(t("Couldn't pin that. Check your connection."), { error: true });
  const pins = profile.get().pinnedStops ?? [];
  if (pins.includes(code)) {
    edit(
      (p) => {
        p.pinnedStops = (p.pinnedStops ?? []).filter((c) => c !== code);
      },
      { quiet: true },
    );
  } else if (pins.length >= pinMax()) {
    toast(t('You can pin up to {0} stops.', pinMax()), { error: true });
  } else {
    edit(
      (p) => {
        p.pinnedStops = [...(p.pinnedStops ?? []), code];
      },
      { quiet: true },
    );
  }
}

export function withPlace(p, to, label, keep = {}) {
  const same = p.places.find((x) => x.to === to);
  keep.isFull = !same && p.places.length >= (p.limits?.places ?? 12);
  if (same) return same;
  if (keep.isFull) return null;
  label = wholeText(label.slice(0, 24));
  let key =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 24) || 'place';
  if (keep.key && !p.places.some((x) => x.key === keep.key)) key = keep.key;
  while (p.places.some((x) => x.key === key)) key = `${key.slice(0, 21)}-${Math.floor(Math.random() * 90 + 10)}`;
  keep.key = key;
  p.places.push({ key, label, to });
  return null;
}

export function withoutPlace(p, key) {
  const index = p.places.findIndex((x) => x.key === key);
  if (index < 0) return null;
  const [place] = p.places.splice(index, 1);
  const usual = (p.usual ?? []).filter((u) => u.place === key);
  p.usual = (p.usual ?? []).filter((u) => u.place !== key);
  return { index, place, usual };
}

export function restorePlace(p, { index, place, usual }) {
  if (p.places.length >= (p.limits?.places ?? Infinity) || p.places.some((x) => x.to === place.to || x.key === place.key)) return;
  p.places.splice(Math.min(index, p.places.length), 0, place);
  if (usual.length) p.usual = [...(p.usual ?? []), ...usual];
}
