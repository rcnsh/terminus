import {
  Bar,
  Fill,
  Icon,
  MARK,
  Rich,
  Skeleton,
  announce,
  focusSoon,
  html,
  render,
  store,
  useEffect,
  useLayoutEffect,
  useMedia,
  useRef,
  useShort,
  useState,
  useStore,
} from '/assets/ui.js';
import {
  ADDED_PLACES_KEY,
  PUSH_KEY,
  PUSH_ON,
  SAY_KEY,
  accountNamed,
  api,
  clock,
  dropTiming,
  endTiming,
  hour12,
  importAgain,
  isArriving,
  isAsking,
  isCopy,
  isLeaving,
  noteKeptDate,
  nameKeptAccount,
  onOtherAccount,
  send,
  sentence,
  serverNow,
  showAccountOf,
  signedOut as leaveForSignIn,
  startTiming,
  t,
} from '/account/dom.js';
import {
  accountNow,
  confirmAccount,
  dropAccount,
  endCheck,
  isAccountNow,
  isConfirmed,
  isDrawnForAnother,
  isStranger,
  isUnsure,
  me,
  movedOn,
  noteAccount,
  noteDrawn,
  onAccountDropped,
  shownWho,
  startCheck,
  stillAsking,
  whileOn,
} from '/account/active-account.js';
import { keepChoice, keepLink, stepTo } from '/account/choice.js';
import { Busy, Card, InSky, Message, Report, Say, signal, todayOld, todayTurnsAt, useRedrawAt } from '/account/preview.js';
import { goesOldAt, isStale, midnightAfter } from '/account/freshness.js';
import { JourneySkeleton, named } from '/account/journey.js';
import { Band, Celestial, Horizon, useNowSky, useSkyPhase } from '/account/sky.js';
import {
  Toast,
  campus,
  campusRefused,
  lists,
  loadCampus,
  loadProfile,
  profile,
  reloadProfile,
  sayLate,
  saves,
  toast,
  toastText,
  walkSpeed,
} from '/account/profile.js';
import { SearchBox } from '/account/search-box.js';
import { BUS, SignSkeleton, StopSign, anyGuess, keepPinCount, pinAccount } from '/app/sign.js';
import { offlineNext, offlineTurnsAt } from '/app/offline.js';
import {
  asShown,
  beginPressed,
  dropPressedSince,
  forgetPressed,
  holdPressed,
  isLost,
  isOurs,
  isStillLost,
  keepPressed,
  knownRows,
  markNow,
  press,
  pressed,
  pressFor,
  readPressed,
  settle,
  stamp,
  today,
} from '/app/pressed.js';
import { PIN } from '/app/board.js';
import { MapWait, drawnOrFailed, giveFocus, mapAhead, noteFocus, preloadMap } from '/app/map-files.js';
import {
  FIX_FRESH_MS,
  FIX_GRACE_MS,
  FIX_KNOWN_WAIT_MS,
  FIX_LAST_MS,
  FIX_NEW_WAIT_MS,
  LAST_MINUTE,
  PULL_FRESH_MS,
  REFRESH_MS,
  fixQuery,
  fixToSend,
  hhmmOf,
  isFresh,
  isKnown,
  isUsable,
  isWornOut,
  minuteOf,
  minuteToday,
  refreshAgain,
  suggestedMinute,
} from '/app/timing.js';
import { FROM_ANOTHER_DAY, PLAN, isAdjusted, isOldOffline, isSameDest, keepNow, withEnds } from '/app/now.js';
import { PullToRefresh } from '/app/pull.js';
import { TABS, mapStopOf, tabOf } from '/app/tabs.js';
import { local, perTab } from '/assets/storage.js';
import { DRAWER, arriving, move } from '/assets/motion.js';

const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const iPhone =
  !/Android/.test(navigator.userAgent) &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

const places = store([]);
profile.subscribe((p) => {
  if (!p) return;
  const list = p.places.map(({ key, label }) => ({ key, label }));
  const home = places.get().find((x) => x.key === '_home');
  if (p.home?.stops.length && home) list.unshift(home);
  places.set(list);
});
me.subscribe((m) => (m && !isConfirmed() ? nameKeptAccount : showAccountOf)(m));
const keepPins = () => {
  const p = profile.get();
  const account = pinAccount.get();
  if (p && account) keepPinCount(account, (p.pinnedStops ?? []).length);
};
me.subscribe((m) => {
  pinAccount.set(m?.accountTag ?? null);
  keepPins();
});
profile.subscribe(keepPins);
const current = keepNow({
  ask: (what, params, early) => get(`/api/me/${what}${query(params)}`, early),
  place: { now: (early) => placeNow(early), soon: () => placeSoon() },
  clock: {
    now: () => Date.now(),
    serverNow,
    later(run, ms) {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  },
  page: {
    isShown: () => nowShown(),
    isWanted: () => nowWanted(),
    isWide: () => isWide(),
    isOnline: () => navigator.onLine,
    keptCard: async (to) => theirs(await keptCard(to)),
  },
  on: {
    asking() {
      if (!isConfirmed()) askWho().catch(() => {});
      for (const metric of CARD_WAITS) dropTiming(metric);
    },
    fresh(data, asked) {
      wire.fresh();
      choiceHeard(target.get(), data, asked);
      endTiming('launch_fresh_card');
      endTiming('onboarding_first_card');
      hasFreshCard = true;
      if (!aheadTimer) mapAheadSoon();
    },
    old: () => dropCardWaits(),
    settled: () => endTiming('card_settled'),
    drew: noteDrawn,
    answer: (a) => a?.walkSpeedMs && walkSpeed.set(a.walkSpeedMs),
    places: (a) => takePlaces(a),
    list: () => dropUntrue(),
  },
});
const { to: target, card, updated, finding, banner, day, dayAt, side } = current;
const wire = keepLink();
const choice = keepChoice({
  send: sendChoice,
  readBack: () => current.readBack(choiceFor),
  shown: () => current.cardFor(choiceFor),
  stamp,
  tell: (text) => toast(text, { error: true }),
});
const picks = { ...choice, link: wire.link };
const refresh = () => current.refresh();
let hasFreshCard = false;
const undo = store(null);
const searching = store(false);
const NO_ENDS = { from: null, arriveBy: null };
const draft = store(NO_ENDS);
const changing = store(null);
const tab = store(null);
const picked = store(null);
const nearby = store({ loading: true });
const nearbyUpdated = store('');
const nearbyFinding = store(false);
const busesModule = store(null);
const mapModule = store(null);
const settings = store({ status: 'idle', mod: null });
let shared = null;

const CARD_WAITS = ['launch_old_card', 'launch_first_card', 'launch_fresh_card', 'card_settled', 'onboarding_first_card'];
const hasCard = () => !isStale(card.get().a);
const tabDrawn = {
  now: hasCard,
  buses: () => nearbyUpdated.get(),
  settings: () => settings.get().status === 'ready',
};
card.subscribe(({ a }) => {
  if (!a) return;
  if (isStale(a)) return void endTiming('launch_old_card');
  dropTiming('launch_old_card');
  endTiming('launch_first_card');
  endTiming('tab_switch', 'now');
});
function dropCardWaits() {
  dropTiming('launch_old_card');
  dropTiming('launch_fresh_card');
  dropTiming('card_settled');
  dropTiming('onboarding_first_card');
  if (hasCard()) return;
  dropTiming('launch_first_card');
  dropTiming('tab_switch', 'now');
}
nearbyUpdated.subscribe((when) => (when ? endTiming : dropTiming)('tab_switch', 'buses'));
settings.subscribe(({ status }) => {
  if (status === 'ready') endTiming('tab_switch', 'settings');
  else if (status === 'failed') dropTiming('tab_switch', 'settings');
});

function timeTab(next, from, at) {
  if (next !== 'now') for (const metric of CARD_WAITS) dropTiming(metric);
  dropTiming('tab_switch');
  if (from === null || (location.hash !== `#${next}` && location.hash !== '#nearby')) return;
  if (next === 'map') return void startTiming('map_first_frame', 'map_first_frame', at);
  startTiming('tab_switch', next, at);
  if (tabDrawn[next]()) endTiming('tab_switch', next);
}

const ADDED_MAX = 5;
const added = store([]);
let unsavedAdded = null;
function addedOwner() {
  const who = shownWho();
  return who?.accountTag ? { tag: who.accountTag } : null;
}
const isAddedByShown = (owner) => Boolean(owner) && owner.tag === shownWho()?.accountTag;
function keptAdded() {
  const kept = local.json(ADDED_PLACES_KEY);
  if (Array.isArray(kept)) return { mine: { list: kept }, other: null };
  const all = [kept, kept?.other].filter((x) => x?.owner);
  const mine = all.find((x) => isAddedByShown(x.owner));
  const other = all.find((x) => x !== mine);
  return { mine, other: other && { owner: other.owner, list: other.list } };
}
function readAdded() {
  const list = keptAdded().mine?.list;
  return Array.isArray(list) ? list.filter((x) => typeof x?.to === 'string' && typeof x?.label === 'string').slice(0, ADDED_MAX) : [];
}
function keepAdded(list) {
  added.set(list);
  const owner = addedOwner();
  const isWhole = Boolean(owner) || !local.json(ADDED_PLACES_KEY)?.owner;
  const other = keptAdded().other ?? undefined;
  const isSaved = isWhole && local.set(ADDED_PLACES_KEY, JSON.stringify(owner ? { owner, list, other } : list));
  unsavedAdded = isSaved ? null : { owner, list, isWhole };
}
function drawAdded() {
  const mine = !unsavedAdded?.owner || isAddedByShown(unsavedAdded.owner) ? unsavedAdded : null;
  const held = mine?.list ?? [];
  const kept = mine?.isWhole ? [] : readAdded().filter((x) => !held.some((y) => y.to === x.to));
  const list = [...held, ...kept].slice(0, ADDED_MAX);
  if (mine && addedOwner()) keepAdded(list);
  else added.set(list);
}
function claimAdded() {
  if (unsavedAdded) return;
  const owner = addedOwner();
  const was = keptAdded().mine?.owner;
  const list = readAdded();
  if (owner && list.length && was?.tag !== owner.tag) keepAdded(list);
}
const favouriteNamed = (label) => places.get().find((p) => p.label.toLowerCase() === label.toLowerCase());
function addPlace(to, label, codes = []) {
  if (favouriteNamed(label)) return;
  const list = added.get();
  const rest = list.filter((x) => !codes.includes(x.to));
  const next = rest.some((x) => x.to === to) ? rest : [{ to, label }, ...rest].slice(0, ADDED_MAX);
  if (next.length !== list.length || next[0] !== list[0]) keepAdded(next);
}
const focusChosen = () => focusSoon(() => document.querySelector('.app-chips button[aria-pressed="true"]'));

function removeAdded(x) {
  keepAdded(added.get().filter((y) => y.to !== x.to));
  const now = target.get();
  if (now.kind === 'stop' && now.to === x.to) choose({ kind: 'plan' });
  focusChosen();
}

const headersAt = (at) => ({
  'accept-language': window.i18n?.header ?? 'en',
  ...(navigator.serviceWorker?.controller ? { 'x-terminus-asked': String(at) } : {}),
});

async function read(path, early = undefined) {
  const at = stamp();
  const named = early ? null : accountNamed();
  const isStill = stillAsking();
  const res = await send(path, { asked: early, credentials: 'same-origin', headers: headersAt(at) });
  if (res.status === 401 && named === null && isConfirmed() && accountNamed()) return read(path);
  if (res.status === 401 && !isStill()) throw movedOn();
  if (res.status === 401) stopTabs();
  if (res.status === 401) await signedOut();
  if (!res.ok) {
    const { status } = res;
    const { error, missingPlaces } = (status === 400 && (await res.json().catch(() => null))) || {};
    throw Object.assign(new Error(sentence(error) || `HTTP ${status}`), { status, missingPlaces });
  }
  const cached = res.headers.get('x-terminus-cached');
  const asked = cached ? Number(res.headers.get('x-terminus-asked')) : at;
  const owner = res.headers.get('x-terminus-account') ?? named;
  return { data: await res.json(), cached: cached ? Number(cached) : null, asked, owner, isNamed: named !== null };
}

async function get(path, early = undefined) {
  const account = accountNow();
  const { isNamed, ...answer } = await read(path, early);
  if (!isAccountNow(account)) throw movedOn();
  const wasNamed = accountNamed() !== null;
  nameKeptAccount({ accountTag: answer.owner });
  if (!wasNamed && accountNamed()) drawAdded();
  if (answer.owner === accountNamed()) return answer;
  if (isNamed || accountNamed() === null) throw movedOn();
  return get(path);
}

const nowShown = () => document.visibilityState === 'visible' && tab.get() === 'now';

function query(params = {}) {
  const q = new URLSearchParams(hour12() ? { h12: '1' } : {});
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined) q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
}

let lastFix = null;
let unreported = null;
const isRefused = store(false);

async function locationState() {
  const state = await navigator.permissions
    ?.query({ name: 'geolocation' })
    .then((p) => p.state)
    .catch(() => null);
  const known = state ?? unreported;
  isRefused.set(known === 'denied');
  return known;
}

function locationChanged() {
  locationState();
  if (nowShown()) refresh();
}

const fixOf = (p) => ({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy, at: p.timestamp });

const locate = (options) =>
  new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (p) => {
        unreported = 'granted';
        lastFix = fixOf(p);
        resolve(lastFix);
      },
      (err) => {
        if (err?.code === 1) unreported = 'denied';
        resolve(null);
      },
      options,
    );
  });
const newFix = () => locate({ maximumAge: FIX_FRESH_MS, timeout: FIX_NEW_WAIT_MS });
const preciseFix = () => locate({ maximumAge: 0, timeout: FIX_NEW_WAIT_MS, enableHighAccuracy: true });

const mayLocate = async () => Boolean(navigator.geolocation) && (await locationState()) === 'granted';

async function placeNow(early = null, nearby = false) {
  if (early?.place) lastFix = fixOf(early.place);
  if (!(await mayLocate())) return { sent: early ? lastFix : null, fresh: null };
  const known = early || isKnown(lastFix, Date.now());
  const sent = known ? lastFix : await locate({ maximumAge: FIX_LAST_MS, timeout: FIX_KNOWN_WAIT_MS });
  if (nearby && sent && !isUsable(sent, Date.now())) return { sent: null, fresh: preciseFix() };
  return { sent, fresh: isFresh(sent, Date.now()) ? null : newFix() };
}

async function placeSoon(fresh = newFix) {
  if (!(await mayLocate())) return null;
  const grace = new Promise((resolve) => setTimeout(() => resolve(undefined), FIX_GRACE_MS));
  return fixToSend(await Promise.race([fresh(), grace]), lastFix, Date.now());
}

const placeKnown = async () => ((await mayLocate()) && isKnown(lastFix, Date.now()) ? fixQuery(lastFix, Date.now()) : {});
const placeQuery = ({ sent }) => (sent ? fixQuery(sent, Date.now()) : {});

const AHEAD_MS = 10_000;
let aheadTimer = null;
let isAhead = false;
function mapAheadSoon(ms = AHEAD_MS) {
  clearTimeout(aheadTimer);
  aheadTimer = null;
  if (isAhead || !hasFreshCard || !nowShown()) return;
  aheadTimer = setTimeout(() => {
    aheadTimer = null;
    if (me.get()?.onboarding !== null) return;
    if (isAsking()) return mapAheadSoon(1_000);
    isAhead = true;
    mapAhead();
  }, ms);
}

tab.subscribe(() => mapAheadSoon());
me.subscribe(() => mapAheadSoon());

const updatedAt = (ms) => t('Updated {0}', clock(new Date(ms).toISOString()));
const isWide = () => window.matchMedia('(min-width: 800px)').matches;
function takePlaces(data) {
  if (JSON.stringify(data.places ?? []) !== JSON.stringify(places.get())) places.set(data.places ?? []);
}

const nowWanted = () => document.visibilityState === 'visible' && (tab.get() ?? tabInAddress()) === 'now';

function takeEarly() {
  const early = globalThis.terminusAsked ?? null;
  globalThis.terminusAsked = null;
  return early;
}

function keptQuery(place = null) {
  const q = new URLSearchParams(place ? { place } : {});
  if (hour12()) q.set('h12', '1');
  q.set('lang', window.i18n?.header ?? 'en');
  return `?${q}`;
}

async function kept(path, query = '', options = undefined) {
  if (!('caches' in window)) return null;
  try {
    const res = await caches.match(`${location.origin}${path}${query}`, options);
    if (!isOurs(res?.headers.get('x-terminus-whose'))) return null;
    noteKeptDate(res);
    return {
      data: await res.json(),
      cached: Number(res.headers.get('x-terminus-cached')) || null,
      asked: Number(res.headers.get('x-terminus-asked')),
      owner: res.headers.get('x-terminus-account'),
    };
  } catch {
    return null;
  }
}
const keptCard = async (to) =>
  to.kind === 'stop' || isAdjusted(to) ? null : kept('/api/me/next', keptQuery(to.kind === 'place' ? to.key : null));
const isTheirs = (copy) => (copy?.owner ? copy.owner === (accountNamed() ?? copy.owner) : Boolean(copy) && accountNamed() === null);
const theirs = (copy) => (isTheirs(copy) ? copy : null);

async function drawKept() {
  const to = target.get();
  const account = accountNow();
  await beginPressed(() => accountChanged({ isHeard: false }));
  const [who, ...copies] = await Promise.all([kept('/api/me', '', { ignoreSearch: true }), keptCard(to), kept('/api/me/day', keptQuery())]);
  if (!isAccountNow(account) || isUnsure() || isConfirmed()) return;
  if (isWho(who?.data)) nowGuessed(who.data);
  else {
    nameKeptAccount({ accountTag: copies.find((copy) => copy?.owner)?.owner });
    drawAdded();
  }
  const [known, list] = copies.map(theirs);
  await readPressed([known, list]);
  if (isAccountNow(account)) current.kept(to, known, list);
}

function closeSearch() {
  searching.set(false);
  draft.set(NO_ENDS);
  changing.set(null);
}

function choose(to) {
  closeSearch();
  dropTiming('tab_switch', 'now');
  current.choose(to);
}

const endsOf = (to) => ({ from: to.from ?? null, arriveBy: to.arriveBy ?? null });

function changeStart({ trip }) {
  if (changing.get()) return closeSearch();
  closeSearch();
  const to = target.get();
  const { place: key, to: code, label, arriveBy } = trip ?? {};
  changing.set(to.kind === 'plan' ? { ...(key ? { kind: 'place', key } : { kind: 'stop', to: code, label }), arriveBy } : to);
}

function startAt(from) {
  const to = changing.get();
  focusChosen();
  if (to.kind === 'stop') addPlace(to.to, to.label);
  choose(withEnds(to, { ...endsOf(to), from }));
}

function openSearch() {
  changing.set(null);
  draft.set(endsOf(target.get()));
  searching.set(true);
}

function setEnds(part) {
  const to = target.get();
  if (searching.get()) draft.set({ ...draft.get(), ...part });
  else current.choose(withEnds(to, { ...endsOf(to), ...part }));
}

function endOf(d) {
  if (d.kind === 'place') return { kind: 'place', key: d.key, label: d.label };
  const label = d.kind === 'stop' || d.kind === 'landmark' ? d.label : d.code;
  const fav = favouriteNamed(label);
  return fav ? { kind: 'place', key: fav.key, label: fav.label } : { kind: 'stop', to: d.code, label };
}

function goSomewhere(d) {
  const ends = draft.get();
  const end = endOf(d);
  focusChosen();
  if (end.kind === 'stop') addPlace(end.to, end.label, d.codes);
  choose(withEnds(end.kind === 'place' ? { kind: 'place', key: end.key } : end, ends));
}

function goToStop({ code, name, place }) {
  closeSearch();
  if (!place) addPlace(code, name);
  current.aim(place ? { kind: 'place', key: place } : { kind: 'stop', to: code, label: name });
  if (location.hash === '#map') history.pushState(null, '', '#now');
  showTab();
}

let showingNearby = false;
const nearbyShown = () => document.visibilityState === 'visible' && tab.get() === 'buses' && showingNearby;
function showNearby(show, opening = false) {
  if (show === showingNearby) return;
  showingNearby = show;
  if (show && nearbyShown() && (opening || Date.now() - nearbyAt >= PULL_FRESH_MS)) refreshNearby({ opening });
  if (!show) {
    if (nearbyFollowing !== nearbyAsked) nearbyAsked++;
    nearbyFinding.set(false);
  }
}

let nearbyAsked = 0;
let nearbyPending = 0;
let nearbyPrompt = null;
let nearbyAt = 0;
const NEARBY_KEEP_MS = 120_000;

const areBoardsKept = () => Boolean(nearby.get().stops) && Date.now() - nearbyAt < NEARBY_KEEP_MS;
const wasAllowedOnce = (state) => state === 'prompt' && unreported === 'granted';

async function placeForNearby({ timed, opening, state, mine }) {
  if (!navigator.geolocation) return { sent: null, fresh: null };
  if (state !== 'granted') {
    if (opening && state !== 'denied') nearbyPrompt ??= newFix().finally(() => (nearbyPrompt = null));
    const found = state === 'denied' ? null : await nearbyPrompt;
    const last = wasAllowedOnce(state) && !isWornOut(lastFix, Date.now()) ? lastFix : null;
    return { sent: found ?? last, fresh: null };
  }
  if (timed) return { sent: await placeSoon(lastFix && !isUsable(lastFix, Date.now()) ? preciseFix : newFix), fresh: null };
  const { sent, fresh } = await placeNow(null, true);
  if (sent || !fresh || mine !== nearbyAsked) return { sent, fresh };
  nearbyFinding.set(true);
  const soon = await Promise.race([fresh, new Promise((resolve) => setTimeout(resolve, FIX_GRACE_MS))]);
  if (soon) return { sent: soon, fresh: null };
  return { sent: (await mayLocate()) ? fixToSend(soon, lastFix, Date.now()) : null, fresh };
}

function askNearby(fix, sentAt = Date.now()) {
  const isStill = stillAsking();
  return api(`/api/me/nearby${query(fix && !isWornOut(fix, sentAt) ? fixQuery(fix, sentAt) : {})}`).catch((err) => {
    if (err.status !== 401) throw err;
    if (!isStill()) throw movedOn();
    stopTabs();
    return signedOut();
  });
}

async function refreshNearby({ timed = false, opening = false } = {}) {
  if (timed && nearbyPending) return;
  const mine = ++nearbyAsked;
  nearbyFinding.set(false);
  const none = (text, canAsk = false) => {
    if (timed && areBoardsKept()) return;
    nearby.set({ text, canAsk });
    nearbyUpdated.set('');
    nearbyAt = 0;
  };
  const show = ({ stops, origin }) => {
    if (!stops?.length) return none(t('No campus bus stops near you.'));
    nearbyAt = Date.now();
    nearby.set({ stops: origin ? stops : stops.map((s) => ({ ...s, walkS: null })), home: origin?.kind === 'home' ? origin : null });
    nearbyUpdated.set(updatedAt(serverNow()));
  };
  nearbyPending++;
  try {
    const state = await locationState();
    if (mine !== nearbyAsked) return;
    if (!['granted', 'denied'].includes(state)) dropTiming('tab_switch', 'buses');
    const { sent, fresh } = await placeForNearby({ timed, opening, state, mine });
    if (mine !== nearbyAsked) return;
    nearbyFinding.set(false);
    const stateNow = sent ? state : await locationState();
    if (mine !== nearbyAsked) return;
    const mayAsk = sent !== null || (Boolean(navigator.geolocation) && stateNow === 'granted');
    if (!mayAsk && wasAllowedOnce(stateNow) && areBoardsKept()) return;
    if (!mayAsk) return none(t('Use your location to see stops near you.'), Boolean(navigator.geolocation) && stateNow !== 'denied');
    const sentAt = Date.now();
    if (fresh) followNearby({ mine, sent, sentAt, fresh, show });
    const first = await askNearby(sent, sentAt);
    if (mine === nearbyAsked && nearbySecond !== mine) show(first);
  } catch (err) {
    if (err.message === 'signed out' || mine !== nearbyAsked || nearbySecond === mine) return;
    none(err.status === 400 ? err.message : t('Nearby needs a connection.'));
  } finally {
    nearbyPending--;
  }
}

let nearbySecond = 0;
let nearbyFollowing = null;
async function followNearby({ mine, sent, sentAt, fresh, show }) {
  nearbyFollowing = mine;
  nearbyPending++;
  try {
    const fix = await fresh;
    if (mine !== nearbyAsked || !refreshAgain(sent, fix, sentAt)) return;
    if (!nearbyShown()) {
      nearbyAt = 0;
      nearbyAsked++;
      return;
    }
    const second = await askNearby(fix);
    if (mine !== nearbyAsked) return;
    nearbySecond = mine;
    show(second);
  } catch {
  } finally {
    if (nearbyFollowing === mine) nearbyFollowing = null;
    nearbyPending--;
  }
}

async function pullNearby() {
  if (Date.now() - nearbyAt < PULL_FRESH_MS) return 'fresh';
  const asked = Date.now();
  await refreshNearby();
  return nearbyAt >= asked ? 'updated' : 'failed';
}

function pullTab() {
  if (tab.get() === 'now') return current.pulled();
  if (nearbyShown() && busesModule.get()?.route.get().kind === 'home') return pullNearby();
  return busesModule.get()?.pullRefresh?.() ?? Promise.resolve('failed');
}
const pullable = () => tab.get() === 'now' || (tab.get() === 'buses' && Boolean(busesModule.get()?.pullRefresh));

const planToday = () => (day.get()?.date === today() ? day.get() : null);
const isShown = (key) => Boolean(asShown(planToday())?.items.some((x) => x.key === key));

let lost = null;
function sayLost(one) {
  toast(one.isBack ? NOT_PUT_BACK() : NOT_REMOVED(), { error: true });
  lost = { one, said: toastText.get() };
}
function unsayLost() {
  if (lost && toastText.get() === lost.said) toastText.set(null);
  lost = null;
}
function dropUntrue() {
  const bar = undo.get();
  if (bar && (bar.date !== today() || isShown(bar.it.key) === Boolean(bar.undo))) undo.set(null);
  if (!lost || (lost.one.date === today() && isLost(lost.one, planToday()))) return;
  unsayLost();
}

const ACCOUNT_WAIT_MS = 4_000;

async function whoNow() {
  const mark = await markNow();
  const res = await send('/api/me', { credentials: 'same-origin', headers: headersAt(stamp()), timeoutMs: ACCOUNT_WAIT_MS }).catch(
    () => null,
  );
  const who = res?.ok ? await res.json().catch(() => null) : null;
  return { isSignedOut: res?.status === 401, found: isWho(who) && !isCopy(res) ? { who, mark } : null };
}

const isWho = (who) => typeof who?.accountTag === 'string';

function nowGuessed(who) {
  noteAccount(who);
  drawAdded();
}

function nowKnown({ who, mark }) {
  const wasConfirmed = isConfirmed();
  confirmAccount(who);
  drawAdded();
  claimAdded();
  keepPressed(mark);
  if (!wasConfirmed && !push.get().on) setupPush();
}

async function askWho() {
  if (isConfirmed() || isUnsure()) return;
  const isStill = stillAsking();
  const found = await askMe();
  if (!isStill() || isConfirmed()) return;
  if (found.isKept) return me.get() || isDrawnForAnother(found.who) ? undefined : nowGuessed(found.who);
  if (!isDrawnForAnother(found.who)) return nowKnown(found);
  const hadProfile = profile.get() !== null;
  dropAccount();
  nowKnown(found);
  showAgain(hadProfile);
}

let whoReads = 0;
async function askWhoAgain() {
  const mine = ++whoReads;
  if (!isConfirmed() || !me.get()?.accountTag || isUnsure()) return;
  const isStill = stillAsking();
  try {
    const { data: who, cached } = await read('/api/me');
    if (mine !== whoReads || !isStill() || cached !== null || !isWho(who)) return;
    if (isDrawnForAnother(who)) return void accountChanged({ isHeard: false });
    noteAccount(who);
    claimAdded();
  } catch {}
}

async function accountChanged({ isHeard = true } = {}) {
  const check = startCheck({ isHeard, stamp });
  holdPressed();
  meAsked = null;
  const { isSignedOut, found } = await whoNow();
  const hadProfile = profile.get() !== null;
  const ended = endCheck(check, found?.who);
  if (!ended) return;
  if (ended.unseenSince !== null) dropPressedSince(ended.unseenSince);
  if (isSignedOut) return isLeaving() ? undefined : signedOut().catch(() => {});
  if (found) nowKnown(found);
  await showAgain(hadProfile);
}

function showAgain(hadProfile) {
  if (settings.get().status !== 'loading' && tab.get() === 'settings') openSettings();
  else if (hadProfile) reloadProfile().catch(() => {});
  if (nearbyShown()) refreshNearby();
  return refresh();
}

const shownAccountLeft = (_, isNews = false) => {
  const isChecking = isUnsure();
  if (isChecking && !isNews) return;
  if (isChecking || me.get() || meAsked) accountChanged({ isHeard: false });
  else askWho().catch(() => {});
};

onAccountDropped(() => {
  forgetPressed();
  undo.set(null);
  dropUntrue();
  closeSearch();
  choice.dropped();
  current.dropped();
  meAsked = null;
  nearbyAsked++;
  nearbyAt = 0;
  nearby.set({ loading: true });
  nearbyUpdated.set('');
  nearbyFinding.set(false);
  if (settings.get().status !== 'loading') settings.set({ status: 'idle', mod: null });
  places.set([]);
  unsavedAdded = null;
  added.set([]);
  endChoosing(true);
});

async function outcomeOf(asked, one = null) {
  const from = one?.n ?? stamp();
  const to = one ? PLAN : target.get();
  const account = accountNow();
  const { a, err } = await asked.then(
    (answer) => ({ a: answer }),
    (failure) => ({ err: failure }),
  );
  const isTaken = !err || err.replied === true;
  const isOver = one !== null && one.date !== today();
  if (!isAccountNow(account)) {
    if (!one || isStranger(account)) return 'stranger';
    if (isTaken || isOver || !isStillLost(one, planToday())) return 'gone';
    sayLate(account, () => sayLost(one));
    return 'gone';
  }
  if (one) settle(one, isTaken || isOver);
  if (a && !isAdjusted(to) && current.took(to, { data: a, from, owner: accountNamed() })) {
    wire.fresh();
    choiceHeard(to, a, from);
  }
  if (!one) return isTaken ? 'taken' : 'failed';
  dropUntrue();
  if (isTaken) return 'taken';
  return !isOver && isLost(one, planToday()) ? 'failed' : 'gone';
}

const NOT_REMOVED = () => t("Couldn't remove that. Check your connection.");
const NOT_PUT_BACK = () => t("Couldn't put that back. Check your connection.");

async function answered(asked, action = null) {
  const one = action && pressFor(action, day.get(), card.get().a);
  if (one) dropUntrue();
  const outcome = await outcomeOf(asked, one);
  if (outcome === 'stranger') return;
  if (!one && outcome === 'failed') return asked;
  if (outcome === 'failed') sayLost(one);
  if (one || outcome === 'taken') refresh();
}

let choiceFor = PLAN;
const choiceHeard = (dest, a, asked) => isSameDest(dest, choiceFor) && choice.heard(a, asked);
async function sendChoice(one) {
  const [from, dest, account] = [stamp(), target.get(), accountNow()];
  choiceFor = dest;
  const data = await stepTo(one, await placeKnown());
  if (!isAccountNow(account)) throw movedOn({ isOtherAccount: true });
  const isDrawn = !isAdjusted(dest) && current.took(dest, { data, from, owner: accountNamed() });
  if (isDrawn) wire.fresh();
  if (isDrawn || choice.isShown(one)) current.chose(dest);
  return isDrawn ? data : null;
}

const UNDO_MS = 20_000;
let undoTimer = null;
function showUndo(value) {
  undo.set(value);
  holdUndo(false);
  announce(value.text, { again: true });
}
function holdUndo(held) {
  clearTimeout(undoTimer);
  if (!held && undo.get()) undoTimer = setTimeout(() => undo.set(null), UNDO_MS);
}
const focusUndo = (key) =>
  focusSoon(
    () =>
      document.querySelector(`.today-item.removed[data-key="${CSS.escape(key)}"] .undo-today`) ??
      document.querySelector(`.today-item.removed[data-key="${CSS.escape(key)}"]`),
  );

async function removeFromToday(it) {
  const { items, date } = asShown(day.get());
  if (date !== today()) return refresh();
  const at = items.findIndex((x) => x.key === it.key);
  const row = { it, at, before: items[at + 1]?.key ?? null, date };
  const trip = { rows: [it], order: knownRows(day.get()).map((x) => x.key), date };
  const removal = press(trip);
  dropUntrue();
  focusUndo(it.key);
  const name = it.kind === 'home' ? t('The trip home') : it.label.split(' @ ')[0];
  const putBack = async () => {
    undo.set(null);
    if (date !== today()) return refresh();
    const back = press({ ...trip, isBack: true });
    dropUntrue();
    focusSoon(() => document.querySelector(`.remove-today[data-key="${CSS.escape(it.key)}"]`) ?? document.getElementById('today-title'));
    const outcome = await outcomeOf(signal({ kind: 'reset', trip: it.key }), back);
    if (outcome === 'failed') {
      showUndo({ ...row, text: NOT_PUT_BACK(), undo: putBack });
      focusUndo(it.key);
    }
    if (outcome !== 'stranger') refresh();
  };
  showUndo({ ...row, text: t('{0} removed from today', name), undo: putBack });
  const outcome = await outcomeOf(signal({ kind: 'skipped', trip: it.key }), removal);
  if (outcome === 'failed') {
    const lost = document.activeElement?.closest?.('.today-item.removed');
    showUndo({ ...row, before: it.key, text: NOT_REMOVED() });
    if (lost) focusUndo(it.key);
  }
  if (outcome !== 'stranger') refresh();
}

const choosing = store(null);
async function chooseStop(lesson) {
  const account = accountNow();
  const opener = document.activeElement;
  const isHeld = profile.get() !== null;
  const [pages] = await Promise.all([
    importAgain('/account/settings-pages.js'),
    isHeld ? reloadProfile().catch(() => {}) : loadProfile(),
    loadCampus(),
  ]);
  if (!isAccountNow(account)) return;
  if (pages.isPlacing(lesson)) return toast(t('Saving…'));
  if (pages.isPending(lesson)) return choosing.set({ account, lesson, Dialog: pages.ChooseStopDialog, opener });
  pages.sayClassChanged();
  refresh();
}
const asksForStop = () => Boolean(card.get().a?.card?.choose || day.get()?.items.some((x) => x.choose));
saves.subscribe(() => nowShown() && asksForStop() && refresh());

function endChoosing(isOver) {
  if (!choosing.get()) return;
  const { opener } = choosing.get();
  choosing.set(null);
  focusSoon(() => (!isOver && opener !== document.body && opener?.isConnected ? opener : document.getElementById('today-title')), {
    preventScroll: isOver,
  });
}

function Choosing() {
  const c = useStore(choosing);
  return c && html`<${c.Dialog} account=${c.account} lesson=${c.lesson} onClose=${endChoosing} />`;
}

const views = {};
let switches = 0;
let onScreen = null;
const scrolled = {};
let leftAt = null;

function markTab(next) {
  document.title = t('{0} · terminus', TABBAR.find((x) => x.id === next).label());
  document.body.classList.toggle('on-map', next === 'map');
  document.body.classList.toggle('on-settings', next === 'settings');
  document.body.classList.toggle('on-buses', next === 'buses');
}

let meAsked = null;
const askMe = () =>
  (meAsked ??= markNow()
    .then(async (mark) => ({ mark, ...(await read('/api/me')) }))
    .then(({ mark, data: who, cached }) => {
      if (!isWho(who)) throw new Error('no account in the answer');
      if (cached !== null) meAsked = null;
      return { mark, who, isKept: cached !== null };
    })
    .catch((err) => {
      meAsked = null;
      throw err;
    }));

const tabInAddress = () => tabOf(location.hash);
const mapStop = store(null);
function takeMapStop() {
  if (!location.hash.startsWith('#map/')) return;
  mapStop.set(mapStopOf(location.hash));
  history.replaceState(history.state, '', '#map');
}

const PASSING_MS = 120;
const MAP_WAIT_MS = 600;
const after = (ms) => new Promise((done) => setTimeout(done, ms));

function showView(next) {
  if (onScreen !== null && onScreen !== next) scrolled[onScreen] = window.scrollY;
  for (const n of TABS) {
    views[n].hidden = n !== next;
    views[n].inert = false;
  }
  views.map.classList.remove('coming');
  if (onScreen === next) return;
  onScreen = next;
  markTab(next);
  window.scrollTo(0, scrolled[next] ?? 0);
}

async function mapDraws() {
  await loadTab(mapModule, '/app/map.js');
  if (!mapModule.get()?.failed) await drawnOrFailed();
}

async function showTab(event) {
  const at = event?.timeStamp ?? performance.now();
  takeMapStop();
  const next = tabInAddress();
  if (next === picked.get()) return;
  if (onScreen !== null && next !== onScreen && leftAt !== null) window.scrollTo(0, leftAt);
  const mine = ++switches;
  noteFocus();
  const replaces = onScreen !== null && document.visibilityState === 'visible';
  picked.set(next);
  if (next === 'map') preloadMap();
  if (replaces) {
    views[onScreen].inert = next !== onScreen;
    await after(PASSING_MS);
    if (mine !== switches) return;
  }
  const from = tab.get();
  const waitsForMap = replaces && next === 'map' && onScreen !== 'map';
  if (waitsForMap) {
    views.map.classList.add('coming');
    views.map.inert = true;
    views.map.hidden = false;
  } else showView(next);
  if (next !== from) openTab(next, from, at);
  if (!waitsForMap) return;
  await Promise.race([mapDraws(), after(MAP_WAIT_MS)]);
  if (mine !== switches) return;
  showView('map');
  giveFocus();
}

function openTab(next, from, at) {
  tab.set(next);
  timeTab(next, from, at);
  if (next === 'map') {
    loadTab(mapModule, '/app/map.js');
  } else if (next === 'buses') {
    loadTab(busesModule, '/app/buses.js');
  } else if (next === 'settings') {
    openSettings();
  } else if (from !== null) {
    refresh();
  }
}

let areStopped = false;
const signedOut = () => leaveForSignIn().finally(() => areStopped && !isLeaving() && location.reload());
function stopTabs() {
  if (isConfirmed() || areStopped) return;
  areStopped = true;
  window.removeEventListener('hashchange', showTab);
  switches++;
  nearbyAsked++;
  tab.set(null);
  picked.set(null);
}

const importing = new Map();

function loadTab(mod, path) {
  if (mod.get() && !mod.get().failed) return;
  if (!importing.has(path)) importing.set(path, importTab(mod, path));
  return importing.get(path);
}

async function importTab(mod, path) {
  mod.set(null);
  try {
    const found = await importAgain(path);
    if (!areStopped) mod.set(found);
  } catch {
    if (path === '/app/map.js') dropTiming('map_first_frame');
    else dropTiming('tab_switch', 'buses');
    mod.set({ failed: true });
  } finally {
    importing.delete(path);
  }
}

async function openSettings() {
  const s = settings.get();
  if (s.status === 'ready') {
    reloadProfile().catch(() => {});
    askWhoAgain();
    lists.set((n) => n + 1);
    if (shared) s.pages.importOffer.set(shared);
    shared = null;
    return;
  }
  if (s.status === 'loading') return;
  settings.set({ status: 'loading', mod: null });
  const account = accountNow();
  const wasConfirmed = isConfirmed();
  try {
    await askWho();
    if (wasConfirmed) askWhoAgain();
    const isHeld = profile.get() !== null;
    if (isHeld) reloadProfile().catch(() => {});
    const [mod, pages] = await Promise.all([
      importAgain('/account/settings.js'),
      importAgain('/account/settings-pages.js'),
      isHeld ? null : loadProfile(),
      loadCampus(),
    ]);
    if (!isAccountNow(account) || !me.get()) throw movedOn();
    settings.set({ status: 'ready', mod, pages });
    if (shared) pages.importOffer.set(shared);
    shared = null;
  } catch (err) {
    const isAnother = !isAccountNow(account);
    settings.set({ status: isAnother || err.message === 'signed out' ? 'idle' : 'failed', mod: null });
    if (isAnother && tab.get() === 'settings') openSettings();
  }
}

function sharedLink() {
  const q = new URLSearchParams(location.search);
  const text = [q.get('url'), q.get('text'), q.get('title')].filter(Boolean).join(' ');
  return text.match(/https:\/\/nusmods\.com\/timetable\/\S+/)?.[0] ?? null;
}

const pushable = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const reminder = t('5 min before you leave');
const pushOff = { on: false, text: reminder, blocked: false };
const push = store(pushOff);
let pushAccount = accountNow();
me.subscribe((who) => {
  if (isStranger(pushAccount)) push.set(pushOff);
  if (who) pushAccount = accountNow();
});

function b64urlBytes(s) {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

const claimPush = (choice = '') => local.set(PUSH_KEY, (me.get()?.accountTag ?? '') + choice);
const isPushChosen = () => Boolean(me.get()?.accountTag) && local.get(PUSH_KEY) === me.get().accountTag + PUSH_ON;
const isPushOurs = () => isPushChosen() || (Boolean(me.get()?.accountTag) && local.get(PUSH_KEY) === me.get().accountTag);

async function subscribe(account) {
  const reg = await navigator.serviceWorker.ready;
  const { key } = await api('/api/me/push/key');
  let sub = await whileOn(account, reg.pushManager.getSubscription());
  const was = sub?.options?.applicationServerKey;
  if (was && String(new Uint8Array(was)) !== String(b64urlBytes(key))) {
    await whileOn(account, sub.unsubscribe());
    sub = null;
  }
  const isNew = !sub;
  if (isNew && !isPushChosen()) claimPush();
  sub ??= await whileOn(account, reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlBytes(key) }));
  await whileOn(account, api('/api/me/push', { method: 'POST', body: { subscription: sub.toJSON() } }));
  claimPush(PUSH_ON);
  if (isNew) refresh();
}

async function unsubscribe(account) {
  const reg = await navigator.serviceWorker.ready;
  const sub = await whileOn(account, reg.pushManager.getSubscription());
  await whileOn(account, sub?.unsubscribe());
  await whileOn(
    account,
    api('/api/me/push', { method: 'DELETE' }).catch(() => {}),
  );
}

const pushBlocked = { text: t('Allow notifications for this site in your browser settings.'), blocked: true };
let pushTurn = 0;

function recheckPush() {
  if (!pushable || !me.get()) return;
  const { on, blocked } = push.get();
  const perm = Notification.permission;
  if ((perm === 'denied') !== blocked || (on && !blocked && perm !== 'granted')) setupPush();
}

async function setupPush() {
  if (!pushable || (iPhone && !standalone)) return;
  const turn = ++pushTurn;
  const perm = Notification.permission;
  if (perm === 'default' && isPushChosen()) claimPush();
  const isChosen = isPushChosen();
  if (perm === 'denied') return push.set({ ...(isChosen ? pushBlocked : pushOff), on: isChosen, blocked: true });
  if (push.get().blocked) push.set({ ...pushOff, on: isChosen });
  let on = false;
  if (perm === 'granted') {
    const account = accountNow();
    try {
      const reg = await navigator.serviceWorker.ready;
      const isThere = await whileOn(account, reg.pushManager.getSubscription());
      if (isChosen || (isThere && isPushOurs())) {
        await subscribe(account);
        on = true;
      }
    } catch {}
    if (!isAccountNow(account) || turn !== pushTurn) return;
  }
  push.set({ ...pushOff, on });
}

async function togglePush() {
  const account = accountNow();
  pushTurn++;
  try {
    if (push.get().on) {
      claimPush();
      await unsubscribe(account);
      push.set({ ...pushOff, blocked: Notification.permission === 'denied' });
    } else if ((await whileOn(account, Notification.requestPermission())) === 'granted') {
      await subscribe(account);
      push.set({ ...pushOff, on: true });
    } else {
      push.set(Notification.permission === 'denied' ? { ...pushBlocked, on: false } : pushOff);
    }
  } catch (err) {
    if (!isAccountNow(account)) return;
    push.set({
      on: false,
      text:
        err.status === 400
          ? t("This browser can't get reminders. Try another browser.")
          : err.status
            ? t("Couldn't turn on notifications. {0}", err.message)
            : t("Couldn't turn on notifications. Try again in a minute."),
      blocked: false,
    });
  }
}

const SEARCH = '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.4-4.4"/>';
const CLOSE = '<path d="M6 6l12 12M18 6 6 18"/>';

function Notify() {
  const s = useStore(push);
  const [busy, setBusy] = useState(false);
  const wasBlocked = useRef(s.blocked);
  useEffect(() => {
    recheckPush();
    return () => !push.get().on && push.set({ ...push.get(), text: reminder });
  }, []);
  useEffect(() => {
    if (wasBlocked.current && !s.blocked && Notification.permission === 'granted') toast(t('Notifications allowed'));
    wasBlocked.current = s.blocked;
  }, [s.blocked]);
  return html`
    <div class="trips">
      <section class="trips-group">
        <div class="card settings-list">
          <div class="field">
            <label for="notify-on">${t('Departure reminders')}<span class="field-sub" aria-live="polite">${s.text}</span></label>
            <div class="field-control">
              <input
                id="notify-on"
                class="switch"
                type="checkbox"
                role="switch"
                checked=${s.on}
                disabled=${busy}
                onChange=${async () => {
                  setBusy(true);
                  await togglePush();
                  setBusy(false);
                }}
              />
            </div>
          </div>
        </div>
      </section>
    </div>
  `;
}

function InstallHint() {
  const shown = useRef(null);
  const hidden = useStore(installDismissed);
  if (shown.current === null) {
    const dismissed = local.get('install-dismissed') === '1';
    const safari = /Safari/.test(navigator.userAgent) && !/CriOS|FxiOS|EdgiOS/.test(navigator.userAgent);
    shown.current = iPhone && safari && !standalone && !dismissed;
  }
  if (!shown.current || hidden) return null;
  const share = '<path d="M12 3v12"/><path d="m7 8 5-5 5 5"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/>';
  return html`
    <section class="card install">
      <h2>${t('Add terminus to your Home Screen')}</h2>
      <ol class="install-steps">
        <li>
          <${Fill}
            text=${t('Tap {0} in Safari.', MARK)}
            parts=${[
              html`<span class="ios-share" role="img" aria-label=${t('the Share button')}><${Icon} paths=${share} size="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></span>`,
            ]}
          />
        </li>
        <li><${Rich} text=${t('Choose <strong>Add to Home Screen</strong>.')} /></li>
        <li>${t('Open it from your Home Screen and pair it with a code from Settings, Devices here.')}</li>
      </ol>
      <button
        type="button"
        class="btn small ghost"
        onClick=${() => {
          installDismissed.set(true);
          local.set('install-dismissed', '1');
        }}
      >${t('Not now')}</button>
    </section>
  `;
}
const installDismissed = store(false);

function Chips() {
  const short = useShort();
  const to = useStore(target);
  const list = useStore(places);
  const extra = useStore(added);
  const open = useStore(searching);
  const same = (a, b) => a.kind === b.kind && (a.kind !== 'place' || a.key === b.key) && (a.kind !== 'stop' || a.to === b.to);
  const chip = (label, value) => html`
    <button type="button" aria-pressed=${String(same(value, to))} onClick=${() => choose(value)}>${label}</button>
  `;
  return html`
    <div class="app-chips" role="group" aria-label=${t('Where to')}>
      <div class="chips-scroll">
      ${short && html`<a class="brand" href="/app/"><img src="/assets/mark.svg" alt="" /><span class="wordmark">termi<b>nus</b></span></a>`}
      ${chip(t('Next'), { kind: 'plan' })}
      ${list.map((p) => chip(p.label, { kind: 'place', key: p.key }))}
      ${extra.map(
        (x) => html`<span class="chip-added" key=${x.to}>
          ${chip(x.label, { kind: 'stop', to: x.to, label: x.label })}
          <button type="button" class="chip-x" aria-label=${t('Remove {0}', x.label)} onClick=${() => removeAdded(x)}>
            <${Icon} paths=${CLOSE} />
          </button>
        </span>`,
      )}
      ${to.kind === 'stop' && !extra.some((x) => x.to === to.to) && chip(to.label, { kind: 'stop', to: to.to, label: to.label })}
      </div>
      <button type="button" class="chip-search" aria-expanded=${String(open)} onClick=${() => (open ? closeSearch() : openSearch())}>
        <${Icon} paths=${SEARCH} />${t('Elsewhere')}
      </button>
    </div>
  `;
}

const isEscape = (e) => e.key === 'Escape';

function EndSearch({ label, ctl, onPick, onCancel }) {
  const c = useStore(campus);
  const saved = useStore(places);
  useEffect(() => {
    ctl.current?.focus();
    loadCampus().catch(() => {});
  }, []);
  const destinations = c?.destinations ?? [];
  const favourites = () => saved.map((p) => ({ kind: 'place', code: p.label, label: p.label, key: p.key }));
  return html`
    <${SearchBox}
      type="search"
      placeholder=${t('Stop, building or room')}
      aria-label=${label}
      enterkeyhint="go"
      ctl=${ctl}
      source=${() => destinations}
      pinned=${favourites}
      suggestions=${favourites}
      stopName=${(code) => destinations.find((d) => d.kind === 'stop' && d.code === code)?.label ?? code}
      onPick=${onPick}
      onKeyDown=${(e) => isEscape(e) && onCancel()}
    />
  `;
}

function ArriveBy({ value, onSet, onCancel }) {
  const [at, setAt] = useState(() => (value ? minuteOf(value) : suggestedMinute(serverNow())));
  const [tries, setTries] = useState(0);
  const input = useRef(null);
  useEffect(() => input.current?.focus(), []);
  const pick = (min) => {
    setTries(0);
    setAt(Math.min(LAST_MINUTE, Math.max(0, min)));
  };
  const typed = (e) => {
    const [h, m] = e.currentTarget.value.split(':').map(Number);
    if (Number.isInteger(h) && Number.isInteger(m)) pick(h * 60 + m);
  };
  const showPicker = (e) => {
    try {
      e.currentTarget.showPicker?.();
    } catch {}
  };
  const submit = (e) => {
    e.preventDefault();
    const ms = minuteToday(at, serverNow());
    if (ms <= serverNow()) return setTries((n) => n + 1);
    onSet(ms);
  };
  return html`
    <form class="card trip-by" onSubmit=${submit} onKeyDown=${(e) => isEscape(e) && onCancel()}>
      <label class="trip-k" for="trip-by">${t('Arrive by')}</label>
      <span class="stepper" role="group" aria-label=${t('Arrive by')}>
        <button type="button" aria-label=${t('5 min earlier')} disabled=${at <= 0} onClick=${() => pick(Math.ceil(at / 5) * 5 - 5)}>−</button>
        <input id="trip-by" class="stepper-time" type="time" required ref=${input} value=${hhmmOf(at)} onClick=${showPicker} onInput=${typed} />
        <button type="button" aria-label=${t('5 min later')} disabled=${at >= LAST_MINUTE} onClick=${() => pick(Math.floor(at / 5) * 5 + 5)}>+</button>
      </span>
      <span class="trip-by-ends">
        <button type="button" class="btn small ghost" onClick=${onCancel}>${t('Cancel')}</button>
        <button type="submit" class="btn small accent">${t('Done')}</button>
      </span>
      ${tries > 0 && html`<p class="trip-error" role="alert" key=${tries}>${t('Choose a later time today.')}</p>`}
    </form>
  `;
}

function useOrigin() {
  const c = useStore(card);
  const refused = useStore(isRefused);
  const shown = isStale(c.a) ? null : c.a;
  useRedrawAt(shown && goesOldAt(shown));
  const origin = refused ? shown?.origin : null;
  const had = useRef(true);
  if (shown) had.current = Boolean(origin);
  return { origin, isAwaited: refused && !shown && Boolean(c.a ? !c.failed : c.loading) && had.current };
}

function OriginRow() {
  const { origin, isAwaited } = useOrigin();
  const isOpen = useStore(changing) !== null;
  useEffect(() => {
    if (isOpen && !origin && !isAwaited) closeSearch();
  }, [isOpen, origin, isAwaited]);
  if (isAwaited) return html`<div class="origin" aria-hidden="true"><${Bar} w="7rem" /></div>`;
  if (!origin) return null;
  return html`
    <button type="button" class="origin" aria-expanded=${String(isOpen)} onClick=${() => changeStart(origin)}>
      <${Icon} paths=${PIN} /><span>${origin.text}</span> <strong>${t('Change')}</strong>
    </button>
  `;
}

const StartSearch = ({ ctl, onPick, onCancel }) => html`
  <div class="trip-start">
    <span class="trip-k" aria-hidden="true">${t('From')}</span>
    <${EndSearch} key="from" label=${t('From')} ctl=${ctl} onPick=${(d) => onPick(endOf(d))} onCancel=${onCancel} />
    <button type="button" class="trip-x" aria-label=${t('Cancel')} onClick=${onCancel}><${Icon} paths=${CLOSE} /></button>
  </div>
`;

function Where() {
  const { origin } = useOrigin();
  const moving = useStore(changing);
  const open = useStore(searching);
  const to = useStore(target);
  const drafted = useStore(draft);
  const { from, arriveBy } = open ? drafted : endsOf(to);
  useStore(card);
  const [editing, setEditing] = useState(null);
  const start = useRef(null);
  const end = useRef(null);
  useEffect(() => setEditing(null), [open, JSON.stringify(to)]);
  if (moving) {
    const cancel = () => {
      closeSearch();
      focusSoon(() => document.querySelector('.origin'));
    };
    return html`
      <div class="where-box">
        <${StartSearch} ctl=${start} onPick=${startAt} onCancel=${cancel} />
        ${moving.from && html`<button type="button" class="link-btn" onClick=${() => startAt(null)}>${t('Use automatic start')}</button>`}
        <p class="hint">${t('Allow location for this site in your browser settings.')}</p>
      </div>
    `;
  }
  if (!open && to.kind === 'plan') return null;
  const back = (id) => {
    setEditing(null);
    if (open) end.current?.focus();
    else focusSoon(() => document.getElementById(id));
  };
  const change = (part, id) => {
    setEnds(part);
    back(id);
  };
  const clear = (part, id, label) => html`
    <button type="button" class="trip-x" aria-label=${label} onClick=${() => change(part, id)}><${Icon} paths=${CLOSE} /></button>
  `;
  const pills = html`
    <div class="trip-ends">
      ${
        (open || !origin) &&
        html`<span class="trip-pill">
        <button type="button" id="trip-from" onClick=${() => setEditing('from')}><span class="trip-k">${t('From')}</span> <strong>${from?.label ?? current.searchFrom() ?? t('Choose start')}</strong></button>
        ${from && clear({ from: null }, 'trip-from', t('Use automatic start'))}
      </span>`
      }
      <span class="trip-pill">
        <button type="button" id="trip-arrive" onClick=${() => setEditing('by')}>${arriveBy ? t('Arrive by {0}', clock(new Date(arriveBy).toISOString())) : t('Arrive by')}</button>
        ${arriveBy && clear({ arriveBy: null }, 'trip-arrive', t('Clear arrival time'))}
      </span>
    </div>
  `;
  return html`
    <div class="where-box">
      ${
        editing === 'from'
          ? html`<${StartSearch} ctl=${start} onPick=${(end) => change({ from: end }, 'trip-from')} onCancel=${() => back('trip-from')} />`
          : editing === 'by'
            ? html`<${ArriveBy} value=${arriveBy} onSet=${(ms) => change({ arriveBy: ms }, 'trip-arrive')} onCancel=${() => back('trip-arrive')} />`
            : pills
      }
      ${
        open &&
        html`<div class="trip-start">
          <span class="trip-k" aria-hidden="true">${t('To')}</span>
          <${EndSearch}
            key="to"
            label=${t('To')}
            ctl=${end}
            onPick=${goSomewhere}
            onCancel=${() => {
              closeSearch();
              document.querySelector('.chip-search')?.focus();
            }}
          />
        </div>`
      }
    </div>
  `;
}

const OFF_TODAY = {
  away: () => t('Not on campus today'),
  over: () => t('No more campus trips today'),
  removed: (label) => t('{0} removed from today', label?.split(' @ ')[0] ?? t('The trip home')),
};

function OfflineCard({ item, step, label }) {
  if (OFF_TODAY[step]) {
    const text = OFF_TODAY[step](label);
    return html`<div class="widget offline-plan"><h2 class="big">${text}</h2><${Say} text=${text} /></div>`;
  }
  if (step === 'home' || step === 'noLeave' || step === 'onBus' || step === 'lesson') {
    const at = clock(item.startsAt);
    const when = step === 'home' ? at : t('starts {0}', at);
    const line = (step === 'onBus' || step === 'lesson') && item.line;
    return html`
      <div class="widget offline-plan">
        <div class="where">${when}</div>
        <h2 class="big">${item.title}</h2>
        ${line && html`<div class="detail">${line}</div>`}
        <${Say} text=${[`${when} ${item.title}`, line].filter(Boolean).join('. ')} />
      </div>
    `;
  }
  const l = item.leave;
  const how = l ? (l.svc ? t('{0} from {1}', named(l), l.stop ?? item.fromName) : t('walk')) : null;
  const where = `${item.title} · ${t('starts {0}', clock(item.startsAt))}`;
  const line = step === 'leaveBy' && item.line;
  const big = line || (step === 'leaveBy' ? t('Leave by {0}', t('~{0}', clock(l.at))) : t('Leave now'));
  return html`
    <div class="widget offline-plan">
      <div class="where">${where}</div>
      <h2 class="big">${big}</h2>
      ${!line && how && html`<div class="detail">${how.charAt(0).toUpperCase() + how.slice(1)}</div>`}
      <${Say} text=${`${where}. ${big}`} />
    </div>
  `;
}

function NearbyFoot({ stops }) {
  return anyGuess(stops) && html`<div class="nb-foot"><p>${t('~ is an estimate, not a live time.')}</p></div>`;
}

const NearHome = ({ home }) => html`
  <header class="nb-home">
    <div><h2>${home.text}</h2><p>${home.why}</p></div>
    <${Icon} paths=${PIN} />
  </header>
`;

function NearbySigns({ stops, home, selected, onStop, onLine }) {
  const p = useStore(profile);
  const names = stops.map((s) => s.stop.name).join(', ');
  return html`
    <div class="nearby">
      <${Say} text=${home ? t('Buses near home: {0}', names) : t('Buses near you: {0}', names)} />
      ${home && html`<${NearHome} home=${home} />`}
      ${stops.map(
        (s) => html`<${StopSign}
          key=${s.stop.code}
          s=${s}
          pinned=${p ? (p.pinnedStops ?? []) : null}
          selected=${selected === s.stop.code}
          onStop=${onStop}
          onLine=${onLine}
        />`,
      )}
      <${NearbyFoot} stops=${stops} />
    </div>
  `;
}

function NearbyArea(props) {
  const n = useStore(nearby);
  const when = useStore(nearbyUpdated);
  const looking = useStore(nearbyFinding);
  let body;
  if (n.stops) body = html`<${NearbySigns} ...${props} stops=${n.stops} home=${n.home} />`;
  else if (n.loading) body = html`<${Skeleton} said=${t('Checking…')} inner="nearby"><${SignSkeleton} /><${SignSkeleton} /><//>`;
  else
    body = html`<p class="hint nb-none" role="status">${n.text}</p>
      ${n.canAsk && html`<div><button type="button" class="btn small ghost" onClick=${() => refreshNearby({ opening: true })}>${t('Continue')}</button></div>`}`;
  return html`
    <div class="nb-tab">${body}${when && html`<p class="hint nb-updated">${when}${looking && html`<${Finding} after />`}</p>`}${!when && looking && html`<p class="hint nb-finding"><${Finding} /></p>`}</div>
  `;
}

function CardSkeleton() {
  return html`
    <${Skeleton} said=${t('Checking…')} quiet cls="widget">
      <div class="journey sk-card">
        <div class="sky-head">
          <${Celestial} />
          <div class="where"><${Bar} w="62%" /></div>
          <h2 class="lead"><${Bar} w="78%" h="0.8em" /></h2>
          <div class="steps-under"><span class="under"><${Bar} w="10rem" /></span><span class="sk round sk-tag"></span></div>
        </div>
        <${Horizon} />
      </div>
      <${JourneySkeleton} sky />
    <//>
  `;
}

const BARS_SHOW_MS = 150;
const HEAD_MS = 280;
let arrivesUntil = 0;

const headHeight = () => views.now.querySelector('.app-card .sky-head')?.offsetHeight ?? 0;
const skyParts = () =>
  [...views.now.querySelectorAll('.app-card .celestial :is(.moon, .star)')].map((el) => {
    const { height, width, top } = getComputedStyle(el);
    return { el, at: el.matches('.star') ? { top } : { height, width } };
  });

function useSkyFromBars(waits) {
  const since = useRef(0);
  const before = useRef(null);
  if (waits) since.current ||= Date.now();
  else if (since.current) {
    if (Date.now() - since.current >= BARS_SHOW_MS || Date.now() < arrivesUntil)
      before.current = { height: headHeight(), parts: skyParts() };
    since.current = 0;
  }
  useLayoutEffect(() => {
    const from = before.current;
    if (!from) return;
    before.current = null;
    const eases = (el, frames) => move(el, frames, { lasts: HEAD_MS, curve: DRAWER });
    const horizon = views.now.querySelector('.app-card .horizon');
    if (horizon) {
      const { marginTop } = getComputedStyle(horizon);
      eases(horizon, { marginTop: [`${(parseFloat(marginTop) || 0) + from.height - headHeight()}px`, marginTop] });
    }
    skyParts().forEach(({ el, at }, i) => {
      const was = from.parts[i]?.at;
      if (was) eases(el, Object.fromEntries(Object.entries(at).map(([p, to]) => [p, [was[p], to]])));
    });
  });
}

function CardArea() {
  const c = useStore(card);
  const bar = useStore(undo);
  const a =
    c.a?.card && bar?.undo
      ? { ...c.a, card: { ...c.a.card, actions: c.a.card.actions.filter((x) => !(x.id === 'reset' && x.trip === bar.it.key)) } }
      : c.a;
  const now = serverNow();
  useRedrawAt(c.offline ? Math.min(midnightAfter(now), c.plan ? offlineTurnsAt(c.plan, now) : Infinity) : null);
  const offline = c.plan ? (offlineNext(c.plan, now) ?? { step: 'over' }) : c.offline;
  useSkyFromBars(!a && !c.offline && Boolean(c.loading));
  useNowSky(useSkyPhase());
  const body = a
    ? html`<${Card} a=${a} failed=${c.failed} sky onSend=${answered} onChoice=${refresh} onPlace=${(key) => choose({ kind: 'place', key })} onChooseStop=${chooseStop} picks=${picks} />`
    : c.offline && !isOldOffline(c, today())
      ? html`<${InSky} sky><${OfflineCard} ...${offline} /><//>`
      : c.loading
        ? html`<${CardSkeleton} />`
        : html`<${InSky} sky><${Message} text=${c.offline ? FROM_ANOTHER_DAY() : c.text} /><//>`;
  return html`
    <section class=${c.loading ? 'card app-card loading' : 'card app-card'} onClickCapture=${(e) => e.target.closest('.widget button') && !e.target.closest('.compare, .bus-row[aria-pressed="true"]') && current.pressing()}>
      ${body}
      <${CardFoot} />
    </section>
  `;
}

const Finding = ({ after = false }) => html`${after && ' · '}<span class="finding">${t('Finding where you are…')}</span>`;

function CardFoot() {
  const c = useStore(card);
  const to = useStore(target);
  const when = useStore(updated);
  const looking = useStore(finding);
  return html`
    <div class="card-foot">
      <div class="updated hint">${looking && when === t('Updating…') ? '' : when}${looking && html`<${Finding} after=${when !== '' && when !== t('Updating…')} />`}</div>
      <${Report} key=${`${accountNow()} ${JSON.stringify(to)}`} answer=${c.a ?? null} />
    </div>
  `;
}

function useDay() {
  useStore(pressed);
  return asShown(useStore(day));
}

function todayRows(plan, bar) {
  const rows = (plan?.items ?? []).map((it) => ({ it }));
  if (bar?.it && bar.date === plan?.date) {
    const next = bar.before === null ? rows.length : rows.findIndex((r) => r.it.key === bar.before);
    rows.splice(next >= 0 ? next : Math.min(bar.at, rows.length), 0, { note: bar });
  }
  return rows;
}

const TODAY_AWAITED = [
  ['4.2em', '62%', '78%'],
  ['4.2em', '48%', '66%'],
  ['4.2em', '56%', '72%'],
];

const TodayAwaited = () => html`
  <section class="today" aria-busy="true">
    <h2 class="label">${t('Today')}</h2>
    <div class="today-list" aria-hidden="true">
      ${TODAY_AWAITED.map(([at, title, sub], i) => html`<div class="today-item" key=${i}><span class="at"><${Bar} w=${at} /></span><span class="what"><span class="title"><${Bar} w=${title} /></span><span class="sub"><${Bar} w=${sub} /></span></span></div>`)}
    </div>
  </section>
`;

function useTodayOld() {
  const listAt = useStore(dayAt);
  const { a, under } = useStore(card);
  const next = useStore(target).kind === 'plan' ? (a ?? under ?? null) : null;
  const now = serverNow();
  useRedrawAt(todayTurnsAt(listAt, now, next));
  return todayOld(listAt, now, next);
}

function Today({ awaited = null }) {
  const plan = useDay();
  const bar = useStore(undo);
  const old = useTodayOld();
  useRedrawAt(midnightAfter(serverNow()));
  const takesPresses = plan?.date === today();
  const rows = todayRows(plan, bar?.date === today() ? bar : null);
  if (!rows.length) return awaited === 'awaited' && html`<${TodayAwaited} />`;
  return html`
    <section class=${old ? 'today old' : 'today'} aria-labelledby="today-title">
      <h2 class="label" id="today-title" tabindex="-1">${t('Today')}</h2>
      <ol class="today-list">
        ${rows.map(({ it, note }) => {
          if (note) {
            return html`
              <li
                class="today-item removed"
                key=${`removed:${note.it.key}`}
                data-key=${note.it.key}
                tabindex="-1"
                onMouseEnter=${() => holdUndo(true)}
                onMouseLeave=${() => holdUndo(false)}
                onFocusIn=${() => holdUndo(true)}
                onFocusOut=${() => holdUndo(false)}
              >
                <span class="at">${clock(note.it.startsAt)}</span>
                <span class="what"><span class="title">${note.text}</span></span>
                ${note.undo && html`<button type="button" class="linkish undo-today" onClick=${note.undo}>${t('Undo')}</button>`}
              </li>
            `;
          }
          const { title, line: sub } = it;
          return html`
            <li class=${`today-item ${it.status}`} key=${it.key}>
              <span class="at">${clock(it.startsAt)}</span>
              <span class="what"><span class="title">${title}</span>${sub && html`<span class="sub">${sub}</span>`}</span>
              ${it.removable && takesPresses && html`<button type="button" class="remove-today" data-key=${it.key} aria-label=${t('Remove {0} from today', title)} onClick=${() => removeFromToday(it)}>×</button>`}
              ${it.choose && takesPresses && html`<${Busy} class="linkish choose-today" aria-label=${`${it.choose.label}, ${title}`} onClick=${() => chooseStop(it.choose.lesson)}>${it.choose.label}<//>`}
            </li>
          `;
        })}
      </ol>
    </section>
  `;
}

function Banner() {
  const text = useStore(banner);
  useEffect(() => {
    document.body.classList.toggle('is-offline', text !== null);
  }, [text]);
  return html`<div class="banner-slot" role="status">${text !== null && html`<p class="offline">${text}</p>`}</div>`;
}

const StopsSkeleton = () => html`
  <${Skeleton} said=${t('Loading…')}>
    <${Band}><h2 class="tab-title">${t('Buses')}</h2><//>
    <div class="bt-find"><div class="bt-search"><span class="sk sk-field"></span></div></div>
    <${SignSkeleton} />
  <//>
`;

function BusesArea() {
  const mod = useStore(busesModule);
  const now = useStore(tab);
  if (mod?.failed) return html`<p class="hint">${t('Buses need a connection.')}</p>`;
  if (!mod) return html`<${StopsSkeleton} />`;
  return html`<${mod.BusesTab} Nearby=${NearbyArea} showNearby=${showNearby} visible=${now === 'buses'} locate=${async () => placeQuery(await placeNow())} />`;
}

function MapArea() {
  const mod = useStore(mapModule);
  const now = useStore(tab);
  const stop = useStore(mapStop);
  if (mod?.failed) return html`<p class="hint">${t('The map needs a connection the first time.')}</p>`;
  return html`
    ${mod && html`<${mod.MapTab} visible=${now === 'map'} stop=${stop} onShown=${() => mapStop.set(null)} onGoTo=${goToStop} onSaved=${refresh} />`}
    <${MapWait} visible=${now === 'map'} />
  `;
}

const SkeletonRows = ({ n }) => html`
  <div class="set-group">
    ${Array.from({ length: n }, (_, i) => html`<div class="settings-row set-item" key=${i}><span class="set-ico skel"></span><span class="row-text"><span class="row-title skel-line"></span><span class="row-sum skel-line short"></span></span></div>`)}
  </div>
`;

function SettingsSkeleton() {
  const wide = useMedia('(min-width: 800px)');
  useEffect(() => {
    document.body.classList.add('set-sky');
    return () => document.body.classList.remove('set-sky');
  }, []);
  return html`
    <div class="settings skeleton" aria-busy="true">
      <div class="settings-side">
        <${Band}><h1 class="settings-title">${t('Settings')}</h1><//>
        <div class="settings-groups" aria-hidden="true">
          <${SkeletonRows} n=${4} />
          <${SkeletonRows} n=${3} />
          <${SkeletonRows} n=${2} />
        </div>
      </div>
      ${
        wide &&
        html`<div class="settings-pages" aria-hidden="true">
        <div class="settings-page">
          <${Band}><div class="page-head"><h2 class="skel-line title"></h2></div><//>
          <div class="skel-block" style="height: 132px"></div>
          <div class="skel-block" style="height: 180px"></div>
        </div>
      </div>`
      }
      <p class="sr-only" role="status">${t('Loading…')}</p>
    </div>
  `;
}

function SettingsArea() {
  const s = useStore(settings);
  const who = useStore(me);
  const p = useStore(profile);
  const notify = useStore(push);
  if (s.status === 'failed') return html`<p class="hint">${t('Settings need a connection.')}</p>`;
  if (s.status !== 'ready' || !p) return html`<${SettingsSkeleton} />`;
  const Settings = s.mod.Settings;
  const canNotify = pushable && !(iPhone && !standalone);
  return html`<${Settings} me=${who} pages=${s.pages} onImported=${askWhoAgain} inApp sky Notify=${canNotify ? Notify : null} notifyOn=${notify.on && !notify.blocked} />`;
}

const TABBAR = [
  { id: 'now', href: '#now', label: () => t('Now'), icon: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>' },
  {
    id: 'buses',
    href: '#buses',
    label: () => t('Buses'),
    icon: BUS,
  },
  {
    id: 'map',
    href: '#map',
    label: () => t('Map'),
    icon: '<path d="M9 4 3.5 6v14L9 18l6 2 5.5-2V4L15 6 9 4Z"/><path d="M9 4v14M15 6v14"/>',
  },
  {
    id: 'settings',
    href: '#settings',
    label: () => t('Settings'),
    icon: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  },
];

function busesHome(e) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
  const buses = busesModule.get();
  if (isWide()) {
    if (buses?.resume) {
      e.preventDefault();
      buses.resume(tab.get() === 'buses');
    }
    return;
  }
  scrolled.buses = 0;
  buses?.home?.();
  if (tab.get() === 'buses') window.scrollTo(0, 0);
}

function mapAgain(e) {
  if (tab.get() !== 'map' || location.hash !== '#map') return;
  e.preventDefault();
  const mod = mapModule.get();
  if (mod?.failed) loadTab(mapModule, '/app/map.js');
  else mod?.home();
}

function TabBar() {
  const now = useStore(picked) ?? tabInAddress();
  return html`
    <nav class="tabbar" aria-label=${t('Tabs')}>
      ${TABBAR.map(
        (x) => html`
          <a
            href=${x.href}
            data-tab=${x.id}
            key=${x.id}
            aria-current=${now === x.id ? 'page' : undefined}
            onPointerDown=${x.id === 'map' ? preloadMap : undefined}
            onPointerEnter=${x.id === 'map' ? preloadMap : undefined}
            onClick=${x.id === 'map' ? mapAgain : x.id === 'buses' ? busesHome : undefined}
          >
            <${Icon} paths=${x.icon} />
            <span>${x.label()}</span>
          </a>
        `,
      )}
    </nav>
  `;
}

function useNowSplit() {
  const wide = useMedia('(min-width: 800px)');
  const awaited = useStore(side);
  const plan = useDay();
  const bar = useStore(undo);
  const split = wide && (awaited !== null || todayRows(plan, bar).length > 0);
  useLayoutEffect(() => {
    document.body.classList.toggle('now-split', split);
  }, [split]);
  return split;
}

function NowSide() {
  const box = useRef(null);
  const awaited = useStore(side);
  useLayoutEffect(() => {
    const el = box.current;
    const tab = el?.closest('main');
    const foot = tab?.querySelector('.app-card > .card-foot');
    if (!el || !tab) return;
    const place = () => {
      tab.style.setProperty('--side-h', `${el.offsetHeight}px`);
      tab.style.setProperty('--side-gap', el.offsetHeight ? '12px' : '0px');
      tab.style.setProperty('--foot-h', `${foot?.offsetHeight ?? 0}px`);
    };
    place();
    const seen = new ResizeObserver(place);
    seen.observe(el);
    if (foot) seen.observe(foot);
    return () => {
      seen.disconnect();
      tab.style.removeProperty('--side-h');
      tab.style.removeProperty('--side-gap');
      tab.style.removeProperty('--foot-h');
    };
  }, []);
  return html`<div class="now-side" ref=${box}><${Today} awaited=${awaited} /></div>`;
}

function Rail() {
  return useMedia('(min-width: 800px)') ? html`<${TabBar} />` : null;
}

function App() {
  const first = useRef(tabInAddress()).current;
  const keep = (name) => (node) => node && (views[name] = node);
  const split = useNowSplit();
  const rail = useMedia('(min-width: 800px)');
  const short = useShort();
  const notices = html`<${InstallHint} /><${Banner} />`;
  return html`
    <main class=${split ? 'wrap app-main split' : 'wrap app-main'} id="tab-now" hidden=${first !== 'now'} ref=${keep('now')}>
      <h1 class="sr-only">${t('Now')}</h1>
      ${!short && notices}
      ${!short && html`<${OriginRow} />`}
      <${Chips} />
      <${Where} />
      <${CardArea} />
      ${short && html`<div class="short-notices"><${OriginRow} />${notices}</div>`}
      ${split ? html`<${NowSide} />` : html`<${Today} />`}
    </main>
    <main id="tab-buses" class="wrap buses-tab" hidden=${first !== 'buses'} ref=${keep('buses')}><h1 class="sr-only">${t('Buses')}</h1><${BusesArea} /></main>
    <main id="tab-map" class="map-tab" hidden=${first !== 'map'} ref=${keep('map')}><h1 class="sr-only">${t('Map')}</h1><${MapArea} /></main>
    <main id="tab-settings" class="wrap settings-tab" hidden=${first !== 'settings'} ref=${keep('settings')}><${SettingsArea} /></main>
    <${PullToRefresh} enabled=${pullable} refresh=${pullTab} />
    ${!rail && html`<${TabBar} />`}
    <${Choosing} />
    <${Toast} />
  `;
}

const KEPT_WAIT_MS = 50;
const ARRIVAL_MS = 1_300;

function arrive() {
  arrivesUntil = Date.now() + ARRIVAL_MS;
  const at = document.timeline?.currentTime ?? null;
  const now = views.now;
  const moved = new WeakSet();
  const isNew = (el) => Boolean(el) && !moved.has(el) && Boolean(moved.add(el));
  const each = (els, frames, { starts, gap, ...rest }) =>
    els.filter((el) => el?.offsetHeight > 0).forEach((el, i) => isNew(el) && move(el, frames, { ...rest, starts: starts + i * gap, at }));
  const after = (el) => (el ? [...el.parentNode.children].slice([...el.parentNode.children].indexOf(el) + 1) : []);
  const settle = () => {
    const card = now.querySelector('.app-card');
    const horizon = card?.querySelector('.horizon');
    const sky = parseFloat(getComputedStyle(now, '::before').height) || 0;
    if (isNew(horizon)) move(horizon, { transform: [`translateY(${-sky}px)`, 'none'] }, { lasts: 560, curve: DRAWER, at });
    const words = [
      document.querySelector('body > .nav'),
      now.querySelector('.app-chips'),
      ...now.querySelectorAll('.sky-head > :not(.celestial)'),
    ];
    each(words, arriving(0, 12), { lasts: 320, starts: 260, gap: 40 });
    const under = [];
    for (let el = horizon ?? card; el && el !== now; el = el.parentNode) under.push(...after(el));
    each(under, arriving(0, 24), { lasts: 380, starts: 320, gap: 55 });
    const bus = horizon?.querySelector('.coming');
    const parked = bus?.transform.baseVal[0]?.matrix.e ?? 0;
    if (isNew(bus)) move(bus, { translate: [`${-parked - 44}px 0`, '0 0'] }, { lasts: 800, starts: 420, at });
  };
  const wide = window.matchMedia('(min-width: 800px)').matches;
  move(now, { transform: ['translateY(-100%)', 'none'] }, { lasts: 560, curve: DRAWER, pseudo: '::before', at });
  move(
    document.querySelector('.tabbar'),
    { transform: [wide ? 'translateX(-100%)' : 'translateY(100%)', 'none'] },
    { lasts: 420, starts: 320, curve: DRAWER, at },
  );
  settle();
  const redrawn = new MutationObserver(settle);
  redrawn.observe(now, { childList: true, subtree: true });
  setTimeout(() => redrawn.disconnect(), ARRIVAL_MS);
}

async function pressedElsewhere() {
  await readPressed([{ data: day.get(), asked: day.get()?.asked }]);
  await current.pressedElsewhere();
}

async function start() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  navigator.serviceWorker?.addEventListener('message', (e) => {
    if (e.data?.kind === 'refresh') pressedElsewhere();
    if (e.data?.kind === 'account') accountChanged(e.data);
  });
  campusRefused.subscribe((refused) => refused && signedOut().catch(() => {}));
  onOtherAccount.run = shownAccountLeft;
  shared = sharedLink();
  if (shared) history.replaceState(null, '', '/app/#settings');
  const opening = tabInAddress();
  markTab(opening);
  startTiming('launch_first_frame', 'launch_first_frame', 0);
  if (opening === 'now') {
    startTiming('launch_first_card', 'launch_first_card', 0);
    startTiming('launch_fresh_card', 'launch_fresh_card', 0);
    startTiming('launch_old_card', 'launch_old_card', 0);
    startTiming('card_settled', 'card_settled', 0);
  }
  const keptDrawn = drawKept();
  const drawn = Promise.all([keptDrawn, locationState()]);
  if (opening === 'now') await Promise.race([drawn, new Promise((resolve) => setTimeout(resolve, KEPT_WAIT_MS))]);
  render(html`<${App} />`, document.getElementById('root'));
  render(html`<${Rail} />`, document.getElementById('rail'));
  endTiming('launch_first_frame');
  if (isArriving() && opening === 'now') arrive();
  window.addEventListener('hashchange', showTab);
  window.navigation?.addEventListener('navigate', (e) => (leftAt = e.navigationType === 'traverse' ? window.scrollY : null));
  if (opening === 'now') showTab();
  if (opening === 'settings') openSettings();
  const said = perTab.get(SAY_KEY);
  if (said) toast(said, { error: true });
  perTab.remove(SAY_KEY);
  await keptDrawn;
  const first = current.opened(takeEarly());
  try {
    await askWho();
  } catch (err) {
    if (err.message === 'signed out') return;
  }
  if (!isConfirmed()) setupPush();
  if (tab.get() === null) showTab();
  await first;
  document.addEventListener('visibilitychange', () => mapAheadSoon());
  document.addEventListener('visibilitychange', recheckPush);
  const perm = navigator.permissions?.query({ name: 'notifications' });
  perm?.then((s) => s.addEventListener('change', recheckPush)).catch(() => {});
  const mayFind = navigator.permissions?.query({ name: 'geolocation' });
  mayFind?.then((s) => s.addEventListener('change', locationChanged)).catch(() => {});
  setInterval(current.tick, REFRESH_MS);
  document.addEventListener('visibilitychange', current.cameBack);
  setInterval(() => nearbyShown() && refreshNearby({ timed: true }), REFRESH_MS);
  document.addEventListener('visibilitychange', () => nearbyShown() && refreshNearby());
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && tab.get() === 'settings' && askWhoAgain());
  window.addEventListener('online', () => {
    askWho().catch(() => {});
    if (nowShown()) refresh();
    if (nearbyShown()) refreshNearby();
    if (tab.get() === 'map' && mapModule.get()?.failed) loadTab(mapModule, '/app/map.js');
    if (tab.get() === 'buses' && busesModule.get()?.failed) loadTab(busesModule, '/app/buses.js');
    if (tab.get() === 'settings' && settings.get().status === 'failed') openSettings();
  });
}

start();
