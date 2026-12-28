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
  isSameAccount,
  noteKeptDate,
  nameKeptAccount,
  onOtherAccount,
  send,
  serverNow,
  sgtDate,
  showAccountOf,
  signedOut as leaveForSignIn,
  startTiming,
  t,
} from '/account/dom.js';
import { Card, InSky, Message, Report, Say, signal, todayOld, todayTurnsAt, useRedrawAt } from '/account/preview.js';
import { fromEarlierDay, isStale, midnightAfter } from '/account/freshness.js';
import { JourneySkeleton, named } from '/account/journey.js';
import { Band, Celestial, Horizon, useNowSky, useSkyPhase } from '/account/sky.js';
import {
  Toast,
  campus,
  campusRefused,
  lists,
  loadCampus,
  forgetProfile,
  freeProfile,
  holdProfile,
  loadProfile,
  profile,
  reloadProfile,
  toast,
  toastText,
  walkSpeed,
} from '/account/profile.js';
import { SearchBox } from '/account/search-box.js';
import { ServicesSkeleton, WEEKDAYS as WEEKDAYS_LONG } from '/app/board.js';
import { PinnedSkeleton, SignSkeleton, StopSign, anyGuess, keepPinCount, pinAccount } from '/app/sign.js';
import { offlineNext, offlineTurnsAt } from '/app/offline.js';
import {
  asShown,
  beginPressed,
  believe,
  dropPressedSince,
  forgetPressed,
  holdPressed,
  isDayOff,
  isLost,
  isOurs,
  isOut,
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
import { mapAhead, preloadMap } from '/app/map-files.js';
import {
  FIX_FRESH_MS,
  FIX_GRACE_MS,
  FIX_KNOWN_WAIT_MS,
  FIX_LAST_MS,
  FIX_NEW_WAIT_MS,
  PULL_FRESH_MS,
  REFRESH_MS,
  fixQuery,
  fixToSend,
  isFresh,
  isKnown,
  isUsable,
  isWornOut,
  markWaitMs,
  refreshAgain,
  slowRetryMs,
  staleText,
} from '/app/timing.js';
import { PullToRefresh } from '/app/pull.js';
import { TABS, tabOf } from '/app/tabs.js';
import { local, perTab } from '/assets/storage.js';
import { DRAWER, arriving, move } from '/assets/motion.js';

const DAY_MS = 120_000;

const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const iPhone =
  !/Android/.test(navigator.userAgent) &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

const PLAN = { kind: 'plan' };
const target = store(PLAN);
const places = store([]);
profile.subscribe((p) => p && places.set(p.places.map(({ key, label }) => ({ key, label }))));
const me = store(null);
let isLive = false;
me.subscribe((m) => (m && !isLive ? nameKeptAccount : showAccountOf)(m));
const keepPins = () => {
  const p = profile.get();
  const account = pinAccount.get();
  if (p && account) keepPinCount(account, (p.pinnedStops ?? []).length);
};
me.subscribe((m) => {
  pinAccount.set(m?.accountTag ?? m?.email ?? null);
  keepPins();
});
profile.subscribe(keepPins);
const card = store({ text: t('Checking…'), loading: true });
const updated = store('');
const finding = store(false);
const banner = store(null);
const day = store(null);
const dayAt = store(null);
const side = store('awaited');
const undo = store(null);
const searching = store(false);
const tab = store(null);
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
  nearby: () => nearbyUpdated.get(),
  buses: () => busesModule.get()?.servicesShown?.(),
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
nearbyUpdated.subscribe((when) => (when ? endTiming : dropTiming)('tab_switch', 'nearby'));
settings.subscribe(({ status }) => {
  if (status === 'ready') endTiming('tab_switch', 'settings');
  else if (status === 'failed') dropTiming('tab_switch', 'settings');
});

function timeTab(next, from, at) {
  if (next !== 'now') for (const metric of CARD_WAITS) dropTiming(metric);
  dropTiming('tab_switch');
  if (from === null || location.hash !== `#${next}`) return;
  if (next === 'map') return void startTiming('map_first_frame', 'map_first_frame', at);
  startTiming('tab_switch', next, at);
  if (tabDrawn[next]()) endTiming('tab_switch', next);
}

const ADDED_MAX = 5;
const added = store([]);
let unsavedAdded = null;
function addedOwner() {
  const who = shownWho();
  return who?.accountTag ? { tag: who.accountTag, isAnonymous: who.email === null } : null;
}
function isAddedByShown(owner) {
  const who = shownWho();
  return Boolean(who?.accountTag) && (owner?.tag === who.accountTag || (owner?.isAnonymous === true && Boolean(who.email)));
}
function keptAdded() {
  const kept = local.json(ADDED_PLACES_KEY);
  if (Array.isArray(kept)) return { mine: { list: kept }, other: null };
  const all = [kept, kept?.other].filter((x) => x?.owner);
  const mine = all.find((x) => x.owner.tag === shownWho()?.accountTag) ?? all.find((x) => isAddedByShown(x.owner));
  const other = all.find((x) => x !== mine && !isAddedByShown(x.owner));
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
  if (owner && list.length && (was?.tag !== owner.tag || was.isAnonymous !== owner.isAnonymous)) keepAdded(list);
}
const favouriteNamed = (label) => places.get().find((p) => p.label.toLowerCase() === label.toLowerCase());
function addPlace(to, label) {
  const list = added.get();
  if (list.some((x) => x.to === to) || favouriteNamed(label)) return;
  keepAdded([{ to, label }, ...list].slice(0, ADDED_MAX));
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

const stillAsking = () => {
  const [account, check] = [accounts, checks];
  return () => account === accounts && check === checks;
};
const movedOn = () => new Error('the account changed');

async function read(path, early = undefined) {
  const at = stamp();
  const named = early ? null : accountNamed();
  const isStill = stillAsking();
  const res = await send(path, { asked: early, credentials: 'same-origin', headers: headersAt(at) });
  if (res.status === 401 && named === null && isLive && accountNamed()) return read(path);
  if (res.status === 401 && !isStill()) throw movedOn();
  if (res.status === 401) stopTabs();
  if (res.status === 401) await signedOut();
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  const cached = res.headers.get('x-terminus-cached');
  const asked = cached ? Number(res.headers.get('x-terminus-asked')) : at;
  const owner = res.headers.get('x-terminus-account') ?? named;
  return { data: await res.json(), cached: cached ? Number(cached) : null, asked, owner, isNamed: named !== null };
}

async function get(path, early = undefined) {
  const account = accounts;
  const { isNamed, ...answer } = await read(path, early);
  if (account !== accounts) throw movedOn();
  const wasNamed = accountNamed() !== null;
  nameKeptAccount({ accountTag: answer.owner });
  if (!wasNamed && accountNamed()) drawAdded();
  if (answer.owner === accountNamed()) return answer;
  if (isNamed || accountNamed() === null) throw movedOn();
  return get(path);
}

const onServerClock = (localMs) => localMs + serverNow() - Date.now();

function stale(cachedAt, failed = false) {
  if (cachedAt === null) {
    slowTries = 0;
    return void banner.set(null);
  }
  const at = clock(new Date(onServerClock(cachedAt)).toISOString());
  if (navigator.onLine) {
    banner.set(staleText(at, { online: true, failed }));
    retrySoon();
  } else banner.set(staleText(at, { online: false }));
}
function retrySoon() {
  clearTimeout(slowRetry);
  const wait = slowRetryMs(slowTries++);
  if (wait !== null) slowRetry = setTimeout(() => nowShown() && refresh({ timed: true }), wait);
}
let slowRetry = null;
let slowTries = 0;

const nowShown = () => document.visibilityState === 'visible' && tab.get() === 'now';

let markTimer = null;
let markAt = -Infinity;
function atMarks(a) {
  clearTimeout(markTimer);
  const wait = markWaitMs(a, { now: Date.now(), serverNow: serverNow(), markAt });
  if (wait === null) return;
  markTimer = setTimeout(() => {
    if (!nowShown() || pending) return;
    markAt = Date.now();
    refresh({ timed: true });
  }, wait);
}

function query(params = {}) {
  const q = new URLSearchParams(hour12() ? { h12: '1' } : {});
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined) q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
}

let lastFix = null;
let unreported = null;

async function locationState() {
  const state = await navigator.permissions
    ?.query({ name: 'geolocation' })
    .then((p) => p.state)
    .catch(() => null);
  return state ?? unreported;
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

const mayLocate = async () => Boolean(navigator.geolocation) && (await locationState()) === 'granted';

async function placeNow(early = null) {
  if (early?.place) lastFix = fixOf(early.place);
  if (!(await mayLocate())) return { sent: early ? lastFix : null, fresh: null };
  const known = early || isKnown(lastFix, Date.now());
  const sent = known ? lastFix : await locate({ maximumAge: FIX_LAST_MS, timeout: FIX_KNOWN_WAIT_MS });
  return { sent, fresh: isFresh(sent, Date.now()) ? null : newFix() };
}

async function placeSoon() {
  if (!(await mayLocate())) return null;
  const grace = new Promise((resolve) => setTimeout(() => resolve(undefined), FIX_GRACE_MS));
  return fixToSend(await Promise.race([newFix(), grace]), lastFix, Date.now());
}

const placeQuery = ({ sent }) => (sent ? fixQuery(sent, Date.now()) : {});

let generation = 0;

let lastPlan = null;
let planAt = 0;
let listNeeds = null;
let listFailures = 0;
let listFailedIn = 0;
let listAskedAt = 0;

let pending = 0;

let fetchedAt = 0;
let fetchedFor = null;

let following = 0;
function stopFollowing() {
  following = 0;
  finding.set(false);
}

async function refresh({ timed = false, back = false, launch = false } = {}) {
  if (timed && pending && !back) return;
  if (!launch && !isLive) askWho().catch(() => {});
  if (!launch) for (const metric of CARD_WAITS) dropTiming(metric);
  pending++;
  try {
    return await refreshNow({ timed, waiting: !timed || back, launch });
  } finally {
    pending--;
  }
}

const AHEAD_MS = 10_000;
let aheadTimer = null;
let isAhead = false;
function mapAheadSoon(ms = AHEAD_MS) {
  clearTimeout(aheadTimer);
  aheadTimer = null;
  if (isAhead || !fetchedAt || !nowShown()) return;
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
const isToday = (plan) => plan?.date === sgtDate(serverNow());

function showAnswer(to, { data, cached, asked, owner }) {
  if (cached !== null) data.refreshFailed = true;
  noteDrawn(owner);
  card.set({ a: data, failed: cached !== null });
  seen.set(seenKey(to), { data, asked, owner });
  stale(cached);
  if (cached === null) {
    endTiming('launch_fresh_card');
    endTiming('onboarding_first_card');
    fetchedAt = Date.now();
    fetchedFor = seenKey(to);
    atMarks(data);
    if (!aheadTimer) mapAheadSoon();
  } else dropCardWaits();
  updated.set(updatedAt(cached === null ? serverNow() : onServerClock(cached)));
  takePlaces(data);
}

function takePlaces(data) {
  if (JSON.stringify(data.places ?? []) !== JSON.stringify(places.get())) places.set(data.places ?? []);
}

function isRemoved(to, { data, asked }) {
  const key = data?.card?.actions?.find((x) => x.id === 'skipped')?.trip ?? data?.card?.step?.trip;
  const date = sgtDate(Date.parse(data?.asOf ?? 0));
  return to.kind === 'plan' && Boolean(key) && date === today() && isOut(key, date, asked);
}

async function askNext(to, fix, sentAt = Date.now(), asked = undefined) {
  const where = to.kind === 'place' ? { place: to.key } : to.kind === 'stop' ? { to: to.to } : {};
  const got = await get(`/api/me/next${query({ ...where, ...(fix && fixQuery(fix, sentAt)) })}`, asked);
  const pressAnswer = pressAnswers.get(seenKey(to));
  const next = got.cached !== null && got.asked < pressAnswer?.asked ? pressAnswer : got;
  if (next.data?.walkSpeedMs) walkSpeed.set(next.data.walkSpeedMs);
  if (next.cached !== null && isRemoved(to, next)) {
    takePlaces(next.data);
    throw Object.assign(new Error('the kept card is for a trip taken off today'), { isRemoved: true, label: next.data.dest?.label });
  }
  return next;
}

function askDayAt(fix, sentAt, asked = undefined) {
  listAskedAt = Date.now();
  return get(`/api/me/day${query(fix ? fixQuery(fix, sentAt) : {})}`, asked).catch(() => null);
}

function countListFailures(isLive, refreshed) {
  if (isLive) listFailures = 0;
  else if (listFailedIn !== refreshed) {
    listFailedIn = refreshed;
    listFailures++;
  }
}

function isListDue(isPlaced) {
  if (listFailures > 1) return Date.now() - listAskedAt >= DAY_MS;
  return !lastPlan || Date.now() - planAt >= DAY_MS || listNeeds === 'day' || (listNeeds === 'place' && isPlaced);
}

const nowWanted = () => document.visibilityState === 'visible' && (tab.get() ?? tabInAddress()) === 'now';

async function followFix({ mine, to, sent, sentAt, fresh, answers, heldDay }) {
  following = mine;
  finding.set(!isUsable(sent, sentAt));
  pending++;
  try {
    const fix = await fresh;
    if (following !== mine || !nowWanted()) return;
    if (!refreshAgain(sent, fix, sentAt)) return heldDay.send();
    heldDay.drop();
    const fixSentAt = Date.now();
    const nextAsked = askNext(to, fix, fixSentAt);
    answers.isSecondAsked = true;
    listNeeds = 'day';
    drawDay({ mine, answers, planAsked: askDayAt(fix, fixSentAt), nextAsked, isPlaced: true, isSecond: true }).catch(() => {});
    const next = await nextAsked;
    if (following !== mine || next.cached !== null) return;
    answers.second = true;
    showAnswer(to, next);
  } catch {
  } finally {
    pending--;
    heldDay.drop();
    if (following === mine) {
      stopFollowing();
      if (!answers.second) atMarks(card.get().a);
    }
  }
}

function takeEarly() {
  const early = globalThis.terminusAsked ?? null;
  globalThis.terminusAsked = null;
  return early;
}

const hasRows = (plan) => (plan?.items ?? []).length > 0;

function holdDay(send) {
  let isSettled = false;
  let settle;
  const asked = new Promise((resolve) => (settle = resolve));
  const once = (answer) => () => {
    if (isSettled) return;
    isSettled = true;
    settle(answer());
  };
  return { asked, send: once(send), drop: once(() => undefined) };
}

const shownOf = (plan) => plan && asShown({ ...plan.data, asked: plan.asked });

function showDay({ data, cached, asked, owner }, listAt) {
  noteDrawn(owner);
  const plan = { ...data, asked };
  if (cached === null) believe(plan);
  dayAt.set(listAt);
  day.set(plan);
  dropUntrue();
}

async function drawDay({ mine, answers, planAsked, nextAsked, isPlaced, isSecond = false }) {
  const plan = await planAsked;
  if (plan === undefined) return;
  const listAt = plan?.cached ? onServerClock(plan.cached) : serverNow();
  const isLive = plan?.cached === null;
  const usable = isLive || (plan !== null && isToday(plan.data));
  if (mine === generation && (isLive || isSecond || !answers.isSecondAsked)) countListFailures(isLive, mine);
  if (isSecond) {
    await nextAsked;
    if (!answers.second || (!isLive && day.get())) return;
    answers.secondDay = isLive;
  } else if (!isWide() || !hasRows(shownOf(plan))) await nextAsked;
  if (mine !== generation || (answers.secondDay && !isSecond)) return;
  if (!isLive) listNeeds = 'day';
  else if (isSecond || !answers.isSecondAsked) listNeeds = isPlaced ? null : 'place';
  if (plan) {
    lastPlan = plan;
    planAt = Date.now();
  }
  if (usable) showDay(plan, listAt);
  side.set((s) => (usable ? null : s && 'failed'));
}

async function refreshNow({ timed, waiting, launch }) {
  const mine = ++generation;
  stopFollowing();
  clearTimeout(markTimer);
  const to = target.get();
  const answers = { isSecondAsked: false, second: false, secondDay: false };
  try {
    const early = launch ? await takeEarly() : null;
    const { sent, fresh } = waiting ? await placeNow(early) : { sent: await placeSoon(), fresh: null };
    if (mine !== generation) return;
    const sentAt = early?.sentAt ?? Date.now();
    const isPlaced = isUsable(sent, sentAt);
    const askDay = !timed || isListDue(isPlaced);
    const heldDay = holdDay(() => askDayAt(sent, sentAt, early?.day));
    const isDayHeld = askDay && !early?.day && fresh !== null && !isPlaced;
    if (!askDay) heldDay.drop();
    else if (!isDayHeld) heldDay.send();
    const planAsked = askDay ? heldDay.asked : Promise.resolve(lastPlan);
    const nextAsked = askNext(to, sent, sentAt, early?.next).then(
      (answer) => ({ next: answer }),
      (err) => ({ next: null, failure: err }),
    );
    const dayDrawn = askDay ? drawDay({ mine, answers, planAsked, nextAsked, isPlaced }) : Promise.resolve();
    const followed = fresh ? followFix({ mine, to, sent, sentAt, fresh, answers, heldDay }) : Promise.resolve();
    const { next, failure } = await nextAsked;
    if (failure?.message === 'signed out') return stopFollowing();
    if (mine !== generation) return;
    const live = next?.cached === null;
    if (live && !answers.second) showAnswer(to, next);
    if (live) followed.then(() => mine === generation && endTiming('card_settled'));
    if (live && isDayHeld) return;
    heldDay.send();
    const plan = await planAsked;
    await dayDrawn;
    if (mine !== generation) return;
    if (live || answers.second) return;
    const standIn = to.kind === 'plan' && (!next || isStale(next.data)) ? shownOf(plan) : null;
    const fallback = offlineNext(standIn, serverNow());
    if (fallback) {
      card.set((c) => ({ offline: fallback, plan: standIn, date: today(), under: next?.data ?? c.a ?? c.under ?? null }));
      dropCardWaits();
      stale(plan.cached ?? planAt, !next);
      updated.set('');
      return;
    }
    if (failure?.isRemoved) return sayRemoved(failure, isToday(plan?.data) ? plan : null);
    if (!next) throw failure;
    if (fromEarlierDay(next.data)) {
      retrySoon();
      throw Object.assign(new Error('the only answer is from an earlier day'), { isEarlierDay: true });
    }
    showAnswer(to, next);
  } catch (err) {
    if (err.message === 'signed out' || mine !== generation) return;
    dropCardWaits();
    card.set((c) => {
      if (c.a) c.a.refreshFailed = true;
      if (c.a) return { ...c, failed: true };
      return isOldOffline(c) || (!navigator.onLine && err.isEarlierDay) ? { text: FROM_ANOTHER_DAY(), isFromAnotherDay: true } : c;
    });
    const onlyEarlier = !navigator.onLine && (err.isEarlierDay || card.get().isFromAnotherDay);
    if (updated.get() === t('Updating…')) updated.set(updatedAt(Date.parse(card.get().a.asOf)));
    banner.set(
      navigator.onLine
        ? t("Couldn't update. Trying again soon.")
        : onlyEarlier
          ? t("You're offline. This will update when you're back online.")
          : t("You're offline and nothing has been saved yet. This will update when you're back online."),
    );
  }
}

const isOldOffline = (c) => Boolean(c.offline) && c.date !== today();
const FROM_ANOTHER_DAY = () => t('The last update saved here is from another day.');

function sayRemoved({ label }, plan) {
  const step = isDayOff(plan && { ...plan.data, asked: plan.asked }) ? 'away' : plan ? 'over' : 'removed';
  card.set((c) => ({ offline: { step, label }, date: today(), under: c.a ?? c.under ?? null }));
  dropCardWaits();
  updated.set('');
  if (plan) return stale(plan.cached ?? planAt, true);
  banner.set(navigator.onLine ? t("Couldn't update. Trying again soon.") : t("You're offline. This will update when you're back online."));
}

const seen = new Map();
const seenKey = (to) => JSON.stringify(to);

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
const keptCard = async (to) => (to.kind === 'stop' ? null : kept('/api/me/next', keptQuery(to.kind === 'place' ? to.key : null)));
const isTheirs = (copy) =>
  copy?.owner ? copy.owner === (accountNamed() ?? copy.owner) : Boolean(copy) && (accountNamed() === null || Boolean(me.get()?.email));
const usableCard = (to, copy) => (copy && !isRemoved(to, copy) ? copy.data : null);

function drawKeptDay(copy) {
  if (day.get()) return;
  const plan = copy?.data ?? null;
  if (isToday(plan)) showDay(copy, copy.cached && onServerClock(copy.cached));
  side.set(isToday(plan) || (plan && !hasRows(plan)) ? null : 'awaited');
}

async function drawKept() {
  const to = target.get();
  const account = accounts;
  await beginPressed(() => accountChanged({ isHeard: false }));
  const [who, ...copies] = await Promise.all([kept('/api/me', '', { ignoreSearch: true }), keptCard(to), kept('/api/me/day', keptQuery())]);
  if (account !== accounts || unsureFrom !== null || isLive) return;
  const isUnclear = isWho(who?.data) && who.data.accountTag && !who.data.email && !who.owner;
  if (isWho(who?.data)) nowGuessed(who.data);
  else {
    nameKeptAccount({ accountTag: copies.find((copy) => copy?.owner)?.owner });
    drawAdded();
  }
  const [known, list] = copies.map((copy) => (isTheirs(copy) ? copy : null));
  if (!isUnclear) await readPressed([known, list]);
  if (account !== accounts) return;
  drawKnown(to, usableCard(to, known), known);
  drawKeptDay(list);
}

async function drawSeen() {
  const to = target.get();
  const account = accounts;
  const shown = seen.get(seenKey(to));
  if (usableCard(to, shown)) return drawKnown(to, shown.data, shown);
  const copy = await keptCard(to);
  if (account === accounts) drawKnown(to, isTheirs(copy) ? usableCard(to, copy) : null, copy);
}

function drawKnown(to, known, copy) {
  if (to !== target.get()) return;
  if (known?.card && !fromEarlierDay(known)) {
    noteDrawn(copy.owner);
    card.set({ a: known });
    updated.set(isStale(known) ? updatedAt(Date.parse(known.asOf)) : t('Updating…'));
  } else {
    card.set({ text: t('Checking…'), loading: true });
    updated.set('');
  }
}

function choose(to) {
  dropTiming('tab_switch', 'now');
  target.set(to);
  drawSeen();
  refresh();
}

function goSomewhere(d) {
  searching.set(false);
  focusChosen();
  const label = d.kind === 'stop' || d.kind === 'landmark' ? d.label : d.code;
  const fav = favouriteNamed(label);
  if (fav) return choose({ kind: 'place', key: fav.key });
  addPlace(d.code, label);
  choose({ kind: 'stop', to: d.code, label });
}

function goToStop({ code, name, place }) {
  if (!place) addPlace(code, name);
  target.set(place ? { kind: 'place', key: place } : { kind: 'stop', to: code, label: name });
  drawSeen();
  if (location.hash === '#map') history.pushState(null, '', '#now');
  showTab();
}

const nearbyShown = () => document.visibilityState === 'visible' && tab.get() === 'nearby';

let nearbyAsked = 0;
let nearbyPending = 0;
let nearbyAt = 0;
const NEARBY_KEEP_MS = 120_000;

const areBoardsKept = () => Boolean(nearby.get().stops) && Date.now() - nearbyAt < NEARBY_KEEP_MS;
const wasAllowedOnce = (state) => state === 'prompt' && unreported === 'granted';

async function placeForNearby({ timed, opening, state, mine }) {
  if (!navigator.geolocation) return { sent: null, fresh: null };
  if (state !== 'granted') {
    const found = opening && state !== 'denied' ? await newFix() : null;
    const last = wasAllowedOnce(state) && !isWornOut(lastFix, Date.now()) ? lastFix : null;
    return { sent: found ?? last, fresh: null };
  }
  if (timed) return { sent: await placeSoon(), fresh: null };
  const { sent, fresh } = await placeNow();
  if (sent || !fresh || mine !== nearbyAsked) return { sent, fresh };
  nearbyFinding.set(true);
  const soon = await Promise.race([fresh, new Promise((resolve) => setTimeout(resolve, FIX_GRACE_MS, null))]);
  return { sent: soon, fresh: soon ? null : fresh };
}

function askNearby(fix, sentAt = Date.now()) {
  const isStill = stillAsking();
  return api(`/api/me/nearby${query(fix ? fixQuery(fix, sentAt) : {})}`).catch((err) => {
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
  const show = ({ stops }) => {
    if (!stops?.length) return none(t('No campus bus stops near you.'));
    nearbyAt = Date.now();
    nearby.set({ stops });
    nearbyUpdated.set(updatedAt(serverNow()));
  };
  nearbyPending++;
  try {
    const state = await locationState();
    if (mine !== nearbyAsked) return;
    if (!['granted', 'denied'].includes(state)) dropTiming('tab_switch', 'nearby');
    const { sent, fresh } = await placeForNearby({ timed, opening, state, mine });
    if (mine !== nearbyAsked) return;
    nearbyFinding.set(false);
    const stateNow = sent ? state : await locationState();
    if (mine !== nearbyAsked) return;
    const mayAsk = sent !== null || (Boolean(navigator.geolocation) && stateNow === 'granted');
    if (!mayAsk && wasAllowedOnce(stateNow) && areBoardsKept()) return;
    if (!mayAsk)
      return none(t('Allow location for this site to see the buses near you.'), Boolean(navigator.geolocation) && stateNow !== 'denied');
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
async function followNearby({ mine, sent, sentAt, fresh, show }) {
  nearbyPending++;
  try {
    const fix = await fresh;
    if (mine !== nearbyAsked || !nearbyShown() || !refreshAgain(sent, fix, sentAt)) return;
    const second = await askNearby(fix);
    if (mine !== nearbyAsked) return;
    nearbySecond = mine;
    show(second);
  } catch {
  } finally {
    nearbyPending--;
  }
}

async function pullNow() {
  if (fetchedFor === seenKey(target.get()) && Date.now() - fetchedAt < PULL_FRESH_MS) return 'fresh';
  const asked = Date.now();
  await refresh();
  return fetchedAt >= asked ? 'updated' : 'failed';
}

async function pullNearby() {
  if (Date.now() - nearbyAt < PULL_FRESH_MS) return 'fresh';
  const asked = Date.now();
  await refreshNearby();
  return nearbyAt >= asked ? 'updated' : 'failed';
}

function pullTab() {
  if (tab.get() === 'now') return pullNow();
  if (tab.get() === 'nearby') return pullNearby();
  return busesModule.get()?.pullRefresh?.() ?? Promise.resolve('failed');
}
const pullable = () => tab.get() === 'now' || tab.get() === 'nearby' || (tab.get() === 'buses' && Boolean(busesModule.get()?.pullRefresh));

let accounts = 0;
const pressAnswers = new Map();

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
let checks = 0;
let checked = 0;

async function whoNow() {
  const mark = await markNow();
  const res = await send('/api/me', { credentials: 'same-origin', headers: headersAt(stamp()), timeoutMs: ACCOUNT_WAIT_MS }).catch(
    () => null,
  );
  const who = res?.ok ? await res.json().catch(() => null) : null;
  return { isSignedOut: res?.status === 401, found: isWho(who) && !isCopy(res) ? { who, mark } : null };
}

const isWho = (who) => who?.email !== undefined;
const isSameOrGrown = (was, who, isOnlyChange) =>
  Boolean(was && who) && (was.accountTag && who.accountTag ? was.accountTag === who.accountTag : isGrown(was, who, isOnlyChange));
const isGrown = (was, who, isOnlyChange) => Boolean(who.email) && (was.email ? was.email === who.email : isOnlyChange);

const people = new Map();
let isUnvouched = false;
const noteDrawn = (owner) => void (isUnvouched ||= !owner && !isLive && !me.get()?.email);
const shownWho = () => me.get() ?? (accountNamed() && { accountTag: accountNamed() });
const isDrawnForAnother = (who) => (shownWho() ? !isSameAccount(shownWho(), who) : isUnvouched && Boolean(who.accountTag));

let unsureFrom = null;
let lateWords = null;

function sayLate(account, say) {
  if (isStranger(account)) return;
  say();
  lateWords = { account, said: toastText.get() };
}

function nowGuessed(who) {
  people.set(accounts, who);
  me.set(who);
  drawAdded();
}

function nowKnown({ who, mark }) {
  people.set(accounts, who);
  if (lateWords && !isSamePerson(lateWords.account) && toastText.get() === lateWords.said) toastText.set(null);
  lateWords = null;
  const wasLive = isLive;
  isLive = true;
  me.set(who);
  drawAdded();
  claimAdded();
  keepPressed(mark);
  if (!wasLive && !push.get().on) setupPush();
}

const isSamePerson = (account) => [...people].every(([at, who]) => at <= account || isSameOrGrown(people.get(account), who, false));
const isStranger = (account) => account !== accounts && !isSamePerson(account);

async function askWho() {
  if (isLive || unsureFrom !== null) return;
  const mine = checks;
  const found = await askMe();
  if (mine !== checks || isLive) return;
  if (found.isKept) return me.get() || isDrawnForAnother(found.who) ? undefined : nowGuessed(found.who);
  if (!isDrawnForAnother(found.who)) return nowKnown(found);
  const hadProfile = profile.get() !== null;
  forgetAccount();
  nowKnown(found);
  showAgain(hadProfile);
}

let whoReads = 0;
async function askWhoAgain() {
  const mine = ++whoReads;
  if (!isLive || !me.get()?.accountTag || unsureFrom !== null) return;
  const isStill = stillAsking();
  try {
    const { data: who, cached } = await read('/api/me');
    if (mine !== whoReads || !isStill() || cached !== null || !isWho(who)) return;
    if (!isSameAccount(me.get(), who)) return void accountChanged({ isHeard: false });
    people.set(accounts, who);
    me.set(who);
    claimAdded();
  } catch {}
}

async function accountChanged({ isHeard = true } = {}) {
  const mine = ++checks;
  const isOnlyChange = isHeard && checked === mine - 1;
  unsureFrom ??= stamp();
  holdPressed();
  holdProfile();
  meAsked = null;
  const { isSignedOut, found } = await whoNow();
  if (mine !== checks) return;
  checked = mine;
  const isSame = isSameOrGrown(shownWho(), found?.who, isOnlyChange);
  if (isSame && !isOnlyChange) dropPressedSince(unsureFrom);
  unsureFrom = null;
  freeProfile();
  const hadProfile = profile.get() !== null;
  if (!isSame) forgetAccount();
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
  const isChecking = unsureFrom !== null;
  if (isChecking && !isNews) return;
  if (isChecking || me.get() || meAsked) accountChanged({ isHeard: false });
  else askWho().catch(() => {});
};

function forgetAccount() {
  const left = accounts++;
  generation++;
  fetchedFor = null;
  stopFollowing();
  forgetPressed();
  seen.clear();
  pressAnswers.clear();
  undo.set(null);
  dropUntrue();
  lastPlan = null;
  target.set(PLAN);
  isLive = isUnvouched = false;
  meAsked = null;
  me.set(null);
  nearbyAsked++;
  nearbyAt = 0;
  nearby.set({ loading: true });
  nearbyUpdated.set('');
  nearbyFinding.set(false);
  if (settings.get().status !== 'loading') settings.set({ status: 'idle', mod: null });
  forgetProfile((say) => sayLate(left, say));
  places.set([]);
  unsavedAdded = null;
  added.set([]);
  day.set(null);
  dayAt.set(null);
  side.set('awaited');
  card.set({ text: t('Checking…'), loading: true });
  updated.set('');
  banner.set(null);
}

function takeAnswer(to, a, from) {
  const key = seenKey(to);
  if (from < (pressAnswers.get(key)?.from ?? 0)) return;
  pressAnswers.set(key, { from, data: a, cached: Date.now(), asked: stamp(), owner: accountNamed() });
  seen.set(key, pressAnswers.get(key));
  if (key === seenKey(target.get())) card.set({ a });
}

async function outcomeOf(asked, one = null) {
  const from = one?.n ?? stamp();
  const to = one ? PLAN : target.get();
  const account = accounts;
  const { a, err } = await asked.then(
    (answer) => ({ a: answer }),
    (failure) => ({ err: failure }),
  );
  const isTaken = !err || err.replied === true;
  const isOver = one !== null && one.date !== today();
  if (account !== accounts) {
    if (!one || isStranger(account)) return 'stranger';
    if (isTaken || isOver || !isStillLost(one, planToday())) return 'gone';
    sayLate(account, () => sayLost(one));
    return 'gone';
  }
  if (one) settle(one, isTaken || isOver);
  if (a) takeAnswer(to, a, from);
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

const views = {};
let switches = 0;
let leaving = null;
const scrolled = {};

function markTab(next) {
  document.title = t('{0} · terminus', TABBAR.find((x) => x.id === next).label());
  document.body.classList.toggle('on-map', next === 'map');
  document.body.classList.toggle('on-settings', next === 'settings');
  document.body.classList.toggle('on-buses', next === 'buses');
  document.body.classList.toggle('on-nearby', next === 'nearby');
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

function fadeIn(node) {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  node.style.transformOrigin = `50% ${window.innerHeight / 2 - node.getBoundingClientRect().top}px`;
  const frames = reduce
    ? [{ opacity: 0 }, { opacity: 1 }]
    : [
        { opacity: 0, transform: 'scale(0.92)' },
        { opacity: 1, transform: 'none' },
      ];
  node.animate(frames, { duration: reduce ? 150 : 210, easing: 'cubic-bezier(0, 0, 0.2, 1)' });
}
const fadeOut = (node) =>
  node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 90, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' });

async function showTab(event) {
  const at = event?.timeStamp ?? performance.now();
  const next = tabInAddress();
  const from = tab.get();
  if (next === from) {
    switches++;
    leaving?.cancel();
    return;
  }
  const mine = ++switches;
  if (next === 'map') preloadMap();
  const animate = from !== null && document.visibilityState === 'visible';
  if (from !== null) scrolled[from] = window.scrollY;
  if (animate) {
    leaving?.cancel();
    const out = fadeOut(views[from]);
    leaving = out;
    await out.finished.catch(() => {});
    if (mine !== switches) return out.cancel();
    for (const n of TABS) views[n].hidden = n !== next;
    out.cancel();
  }
  for (const n of TABS) views[n].hidden = n !== next;
  tab.set(next);
  timeTab(next, from, at);
  markTab(next);
  window.scrollTo(0, scrolled[next] ?? 0);
  if (animate) fadeIn(views[next]);
  if (next === 'map') {
    loadTab(mapModule, '/app/map.js');
  } else if (next === 'buses') {
    loadTab(busesModule, '/app/buses.js');
  } else if (next === 'settings') {
    openSettings();
  } else if (next === 'nearby') {
    refreshNearby({ opening: true });
  } else if (from !== null) {
    refresh();
  }
}

let areStopped = false;
const signedOut = () => leaveForSignIn().finally(() => areStopped && !isLeaving() && location.reload());
function stopTabs() {
  if (isLive || areStopped) return;
  areStopped = true;
  window.removeEventListener('hashchange', showTab);
  switches++;
  nearbyAsked++;
  tab.set(null);
}

const importing = new Set();

async function loadTab(mod, path) {
  if ((mod.get() && !mod.get().failed) || importing.has(path)) return;
  importing.add(path);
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
  const account = accounts;
  const wasLive = isLive;
  try {
    await askWho();
    if (wasLive) askWhoAgain();
    const isHeld = profile.get() !== null;
    if (isHeld) reloadProfile().catch(() => {});
    const [mod, pages] = await Promise.all([
      importAgain('/account/settings.js'),
      importAgain('/account/settings-pages.js'),
      isHeld ? null : loadProfile(),
      loadCampus(),
    ]);
    if (account !== accounts || !me.get()) throw new Error('the account changed');
    settings.set({ status: 'ready', mod, pages });
    if (shared) pages.importOffer.set(shared);
    shared = null;
  } catch (err) {
    const isAnother = account !== accounts;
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
const push = store({ on: false, text: reminder, button: true });
let pushAccount = accounts;
me.subscribe((who) => {
  if (isStranger(pushAccount)) push.set({ on: false, text: reminder, button: true });
  if (who) pushAccount = accounts;
});

async function whileOn(account, asked) {
  const answer = await asked;
  if (account !== accounts) throw new Error('the account changed');
  return answer;
}

function b64urlBytes(s) {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

const PUSH_ACCOUNT_KEY = 'terminus.push-account';
const claimPush = () => local.set(PUSH_ACCOUNT_KEY, me.get()?.accountTag ?? '');
const isPushOurs = () => Boolean(me.get()?.accountTag) && local.get(PUSH_ACCOUNT_KEY) === me.get().accountTag;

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
  if (isNew) claimPush();
  sub ??= await whileOn(account, reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlBytes(key) }));
  await whileOn(account, api('/api/me/push', { method: 'POST', body: { subscription: sub.toJSON() } }));
  claimPush();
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

let pushTurn = 0;

async function setupPush() {
  if (!pushable || (iPhone && !standalone)) return;
  const turn = ++pushTurn;
  const perm = Notification.permission;
  if (perm === 'denied')
    return push.set({
      on: false,
      text: t('Allow notifications for this site in your browser settings.'),
      button: false,
    });
  let on = false;
  if (perm === 'granted') {
    const account = accounts;
    try {
      const reg = await navigator.serviceWorker.ready;
      if ((await whileOn(account, reg.pushManager.getSubscription())) && isPushOurs()) {
        await subscribe(account);
        on = true;
      }
    } catch {}
    if (account !== accounts || turn !== pushTurn) return;
  }
  push.set({ on, text: reminder, button: true });
}

async function togglePush() {
  const account = accounts;
  pushTurn++;
  try {
    if (push.get().on) {
      await unsubscribe(account);
      push.set({ on: false, text: reminder, button: true });
    } else if ((await whileOn(account, Notification.requestPermission())) === 'granted') {
      await subscribe(account);
      push.set({ on: true, text: reminder, button: true });
    } else {
      push.set({
        on: false,
        text: t('Allow notifications for this site in your browser settings.'),
        button: true,
      });
    }
  } catch (err) {
    if (account !== accounts) return;
    push.set({
      on: false,
      text:
        err.status === 400
          ? t("This browser can't get reminders. Try another browser.")
          : err.status
            ? t("Couldn't turn on notifications. {0}", err.message)
            : t("Couldn't turn on notifications. Try again in a minute."),
      button: true,
    });
  }
}

const SEARCH = '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.4-4.4"/>';
const CLOSE = '<path d="M6 6l12 12M18 6 6 18"/>';

function Notify() {
  const s = useStore(push);
  const [busy, setBusy] = useState(false);
  return html`
    <div class="trips">
      <section class="trips-group">
        <div class="card settings-list">
          <div class="field">
            <label for="notify-on">${t('Departure reminders')}<span class="field-sub">${s.text}</span></label>
            ${
              s.button &&
              html`<div class="field-control">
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
            </div>`
            }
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
        <li>${t('Open terminus from your Home Screen and sign in there once.')}</li>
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
      ${to.kind === 'stop' && !extra.some((x) => x.to === to.to) && chip(to.label, to)}
      </div>
      <button type="button" class="chip-search" aria-expanded=${String(open)} onClick=${() => searching.set(!open)}>
        <${Icon} paths=${SEARCH} />${t('Elsewhere')}
      </button>
    </div>
  `;
}

function Where() {
  const open = useStore(searching);
  const c = useStore(campus);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return;
    box.current?.focus();
    loadCampus().catch(() => {});
  }, [open]);
  if (!open) return null;
  const destinations = c?.destinations ?? [];
  return html`
    <div class="where-box">
      <${SearchBox}
        type="search"
        placeholder=${t('Stop, building or room')}
        aria-label=${t('Go somewhere else')}
        enterkeyhint="go"
        ctl=${box}
        source=${() => destinations}
        stopName=${(code) => destinations.find((d) => d.kind === 'stop' && d.code === code)?.label ?? code}
        onPick=${goSomewhere}
        onKeyDown=${(e) => {
          if (e.key !== 'Escape') return;
          searching.set(false);
          document.querySelector('.chip-search')?.focus();
        }}
      />
    </div>
  `;
}

const OFF_TODAY = {
  away: () => t('Not on campus today'),
  over: () => t('No more classes today'),
  removed: (label) => t('{0} removed from today', label?.split(' @ ')[0] ?? t('The trip home')),
};

function OfflineCard({ item, step, label }) {
  if (OFF_TODAY[step]) {
    const text = OFF_TODAY[step](label);
    return html`<div class="widget offline-plan"><h2 class="big">${text}</h2><${Say} text=${text} /></div>`;
  }
  if (step === 'home' || step === 'noLeave' || step === 'onBus') {
    const at = clock(item.startsAt);
    const when = step === 'home' ? at : t('starts {0}', at);
    const line = step === 'onBus' && item.line;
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

const STOP_SIGN = '<rect x="6" y="2.5" width="12" height="9.5" rx="2.5"/><path d="M12 12v9.5M9 21.5h6M9.5 7.25h5"/>';

function NearbyFoot({ stops }) {
  return anyGuess(stops) && html`<div class="nb-foot"><p>${t('~ is an estimate, not a live time.')}</p></div>`;
}

function NearbySigns({ stops }) {
  const p = useStore(profile);
  useEffect(() => {
    if (!profile.get()) loadProfile().catch(() => {});
  }, []);
  const names = stops.map((s) => s.stop.name).join(', ');
  return html`
    <div class="nearby">
      <${Say} text=${t('Buses near you: {0}', names)} />
      ${stops.map(
        (s) => html`<${StopSign}
          key=${s.stop.code}
          s=${s}
          pinned=${p ? (p.pinnedStops ?? []) : null}
          onStop=${(code) => (location.hash = `#buses/stop/${encodeURIComponent(code)}`)}
          onLine=${(svc, code) => (location.hash = `#buses/line/${encodeURIComponent(svc)}/${encodeURIComponent(code)}`)}
        />`,
      )}
      <${NearbyFoot} stops=${stops} />
    </div>
  `;
}

function NearbyArea() {
  const n = useStore(nearby);
  const when = useStore(nearbyUpdated);
  const looking = useStore(nearbyFinding);
  let body;
  if (n.stops) body = html`<${NearbySigns} stops=${n.stops} />`;
  else if (n.loading) body = html`<${Skeleton} said=${t('Checking…')} inner="nearby"><${SignSkeleton} /><${SignSkeleton} /><//>`;
  else
    body = html`<p class="hint nb-none" role="status">${n.text}</p>
      ${n.canAsk && html`<div><button type="button" class="btn small ghost" onClick=${() => refreshNearby({ opening: true })}>${t('Allow location')}</button></div>`}`;
  return html`
    <${Band}><h2 class="tab-title">${t('Nearby')}</h2><//>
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
    ? html`<${Card} a=${a} failed=${c.failed} sky onSend=${answered} onChoice=${refresh} onPlace=${(key) => choose({ kind: 'place', key })} />`
    : c.offline && !isOldOffline(c)
      ? html`<${InSky} sky><${OfflineCard} ...${offline} /><//>`
      : c.loading
        ? html`<${CardSkeleton} />`
        : html`<${InSky} sky><${Message} text=${c.offline ? FROM_ANOTHER_DAY() : c.text} /><//>`;
  return html`
    <section class=${c.loading ? 'card app-card loading' : 'card app-card'} onClickCapture=${(e) => e.target.closest('.widget button') && stopFollowing()}>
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
  const who = useStore(me);
  return html`
    <div class="card-foot">
      <div class="updated hint">${looking && when === t('Updating…') ? '' : when}${looking && html`<${Finding} after=${when !== '' && when !== t('Updating…')} />`}</div>
      <${Report} key=${`${accounts} ${JSON.stringify(to)}`} answer=${c.a ?? null} anonymous=${who?.anonymous === true} email=${who?.email ?? null} />
    </div>
  `;
}

const LAST_MARK = 23 * 60 + 55;
function soonOnCampus() {
  const sgt = new Date(serverNow() + 8 * 3600_000);
  const min = Math.ceil((sgt.getUTCHours() * 60 + sgt.getUTCMinutes() + 30) / 5) * 5;
  return min <= LAST_MARK ? min : null;
}
const hhmmOf = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
function campusDay(days) {
  const d = new Date(serverNow() + 8 * 3600_000 + days * 86_400_000);
  return { date: d.toISOString().slice(0, 10), weekday: d.getUTCDay() };
}
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => t(d));
const ALERT = '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5v.01"/>';

function GoLater() {
  const to = useStore(target);
  const list = useStore(places);
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState(0);
  const [at, setAt] = useState(0);
  const [msg, setMsg] = useState('');
  const [tries, setTries] = useState(0);
  const [sendingFor, setSendingFor] = useState(null);
  useEffect(() => {
    setOpen(false);
    setMsg('');
  }, [JSON.stringify(to)]);
  if (to.kind !== 'place' && to.kind !== 'stop') return null;
  if (!open) {
    return html`<button
      type="button"
      id="go-later"
      class="btn small ghost go-later"
      onClick=${() => {
        const soon = soonOnCampus();
        setDay(soon === null ? 1 : 0);
        setAt(soon ?? 9 * 60);
        setMsg('');
        setOpen(true);
      }}
    >${t('Go later at…')}</button>`;
  }
  const label = to.kind === 'place' ? (list.find((p) => p.key === to.key)?.label ?? '') : to.label;
  const days = [0, 1, 2].map((i) => ({ i, ...campusDay(i) }));
  const dayLabel = (d) => (d.i === 0 ? t('Today') : d.i === 1 ? t('Tomorrow') : WEEKDAYS[d.weekday]);
  const pick = (min) => {
    setMsg('');
    setAt(Math.min(LAST_MARK, Math.max(0, min)));
  };
  const earlier = () => pick(Math.ceil(at / 5) * 5 - 5);
  const later = () => pick(Math.floor(at / 5) * 5 + 5);
  const typed = (e) => {
    const [h, m] = e.currentTarget.value.split(':').map(Number);
    if (Number.isInteger(h) && Number.isInteger(m)) pick(h * 60 + m);
  };
  const showPicker = (e) => {
    try {
      e.currentTarget.showPicker?.();
    } catch {}
  };
  const submit = async (e) => {
    e.preventDefault();
    const { date } = days[day];
    const where = to.kind === 'place' ? { place: to.key } : { to: to.to, label: to.label };
    const account = accounts;
    setSendingFor(account);
    try {
      const from = stamp();
      const place = query(placeQuery(await whileOn(account, placeNow())));
      const a = await whileOn(account, api(`/api/me/once${place}`, { method: 'POST', body: { ...where, atMin: at, date } }));
      target.set(PLAN);
      takeAnswer(PLAN, a, from);
      refresh();
      focusChosen();
      const time = clock(`${date}T${hhmmOf(at)}:00+08:00`);
      if (day === 1) toast(t('Planned for tomorrow at {0}', time));
      else if (day > 1) toast(t('Planned for {0} at {1}', WEEKDAYS_LONG()[days[day].weekday], time));
    } catch (err) {
      if (account !== accounts) return;
      setMsg((err.status && err.message) || t("Couldn't add it. Check your connection."));
      setTries((n) => n + 1);
    } finally {
      setSendingFor((one) => (one === account ? null : one));
    }
  };
  return html`
    <form class="trips-group go-later-form" onSubmit=${submit}>
      <h3 class="eyebrow">${label ? t('Go later to {0}', label) : t('Go later at…')}</h3>
      <div class="card settings-list">
        <div class="settings-row inline">
          <span class="row-text"><span class="row-title" id="go-later-day">${t('Date')}</span></span>
          <div class="segmented" role="radiogroup" aria-labelledby="go-later-day">
            ${days.map(
              (d) => html`<label key=${d.i}>
                <input
                  type="radio"
                  name="go-later-day"
                  checked=${day === d.i}
                  onChange=${() => {
                    setMsg('');
                    setDay(d.i);
                  }}
                />
                <span>${dayLabel(d)}</span>
              </label>`,
            )}
          </div>
        </div>
        <div class="settings-row inline">
          <span class="row-text"><label class="row-title" for="go-later-at">${t('Be there by')}</label></span>
          <span class="stepper" role="group" aria-label=${t('Be there by')}>
            <button type="button" aria-label=${t('5 min earlier')} disabled=${at <= 0} onClick=${earlier}>−</button>
            <input id="go-later-at" class="stepper-time" type="time" step="300" required value=${hhmmOf(at)} onClick=${showPicker} onInput=${typed} />
            <button type="button" aria-label=${t('5 min later')} disabled=${at >= LAST_MARK} onClick=${later}>+</button>
          </span>
        </div>
      </div>
      ${msg && html`<p class="go-later-error" role="alert" key=${tries}><${Icon} paths=${ALERT} /><span>${msg}</span></p>`}
      <div class="sheet-actions">
        <button
          type="button"
          class="btn small ghost"
          onClick=${() => {
            setOpen(false);
            focusSoon(() => document.getElementById('go-later'));
          }}
        >${t('Cancel')}</button>
        <button type="submit" class="btn small accent" disabled=${sendingFor === accounts}>${t('Plan it')}</button>
      </div>
    </form>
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
    <${Band}><h2 class="tab-title">${t('Stops')}</h2><//>
    <div class="bt-find"><div class="bt-search"><span class="sk sk-field"></span></div></div>
    <div class="bt-home">
    <h3 class="bt-section eyebrow">${t('Pinned')}</h3>
    <${PinnedSkeleton} />
    <div class="bt-section"><h3 class="eyebrow">${t('Services')}</h3></div>
    <${ServicesSkeleton} />
    </div>
  <//>
`;

function BusesArea() {
  const mod = useStore(busesModule);
  const now = useStore(tab);
  if (mod?.failed) return html`<p class="hint">${t('Stops need a connection.')}</p>`;
  if (!mod) return html`<${StopsSkeleton} />`;
  return html`<${mod.BusesTab} visible=${now === 'buses'} locate=${async () => placeQuery(await placeNow())} />`;
}

function MapArea() {
  const mod = useStore(mapModule);
  const now = useStore(tab);
  if (mod?.failed) return html`<p class="hint">${t('The map needs a connection the first time.')}</p>`;
  if (!mod) return null;
  return html`<${mod.MapTab} visible=${now === 'map'} onGoTo=${goToStop} onSaved=${refresh} />`;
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
          <div class="settings-row set-account"><span class="avatar skel"></span><span class="row-text"><span class="row-title skel-line"></span><span class="row-sum skel-line short"></span></span></div>
          <${SkeletonRows} n=${4} />
          <${SkeletonRows} n=${3} />
          <${SkeletonRows} n=${1} />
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
  return html`<${Settings} me=${who} pages=${s.pages} onImported=${askWhoAgain} inApp sky Notify=${canNotify ? Notify : null} notifyOn=${notify.on} />`;
}

const TABBAR = [
  { id: 'now', href: '#now', label: () => t('Now'), icon: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>' },
  { id: 'nearby', href: '#nearby', label: () => t('Nearby'), icon: '<path d="M20.5 3.5 3.5 10.6l6.9 3 3 6.9 7.1-17Z"/>' },
  {
    id: 'buses',
    href: '#buses',
    label: () => t('Stops'),
    icon: STOP_SIGN,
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

function mapAgain(e) {
  if (tab.get() !== 'map' || location.hash !== '#map') return;
  e.preventDefault();
  const mod = mapModule.get();
  if (mod?.failed) loadTab(mapModule, '/app/map.js');
  else mod?.home();
}

function TabBar() {
  const now = useStore(tab) ?? tabInAddress();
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
            onClick=${x.id === 'map' ? mapAgain : undefined}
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

function railRoot() {
  const found = document.getElementById('rail');
  if (found) return found;
  const made = document.createElement('div');
  made.id = 'rail';
  document.body.insertBefore(made, document.body.querySelector(':scope > header') ?? document.body.firstChild);
  return made;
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
      <${Chips} />
      <${Where} />
      <${CardArea} />
      <${GoLater} />
      ${short && html`<div class="short-notices">${notices}</div>`}
      ${split ? html`<${NowSide} />` : html`<${Today} />`}
    </main>
    <main id="tab-nearby" class="wrap nearby-tab" hidden=${first !== 'nearby'} ref=${keep('nearby')}><h1 class="sr-only">${t('Nearby')}</h1><${NearbyArea} /></main>
    <main id="tab-buses" class="wrap buses-tab" hidden=${first !== 'buses'} ref=${keep('buses')}><h1 class="sr-only">${t('Stops')}</h1><${BusesArea} /></main>
    <main id="tab-map" class="map-tab" hidden=${first !== 'map'} ref=${keep('map')}><h1 class="sr-only">${t('Map')}</h1><${MapArea} /></main>
    <main id="tab-settings" class="wrap settings-tab" hidden=${first !== 'settings'} ref=${keep('settings')}><${SettingsArea} /></main>
    <${PullToRefresh} enabled=${pullable} refresh=${pullTab} />
    ${!rail && html`<${TabBar} />`}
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
  const shown = seen.get(seenKey(target.get()));
  if (card.get().a && shown && isRemoved(target.get(), shown)) drawSeen();
  await refresh();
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
  if (opening === 'now') await Promise.race([keptDrawn, new Promise((resolve) => setTimeout(resolve, KEPT_WAIT_MS))]);
  render(html`<${App} />`, document.getElementById('root'));
  render(html`<${Rail} />`, railRoot());
  endTiming('launch_first_frame');
  if (isArriving() && opening === 'now') arrive();
  window.addEventListener('hashchange', showTab);
  if (opening === 'now') showTab();
  if (opening === 'settings') openSettings();
  const said = perTab.get(SAY_KEY);
  if (said) toast(said, { error: true });
  perTab.remove(SAY_KEY);
  await keptDrawn;
  const first = refresh({ launch: true });
  try {
    await askWho();
  } catch (err) {
    if (err.message === 'signed out') return;
  }
  if (!isLive) setupPush();
  if (tab.get() === null) showTab();
  await first;
  document.addEventListener('visibilitychange', () => mapAheadSoon());
  setInterval(() => nowShown() && refresh({ timed: true }), REFRESH_MS);
  document.addEventListener('visibilitychange', () => nowShown() && refresh({ timed: true, back: true }));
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
