import { Rich, html, render, store, useEffect, useInterval, useLayoutEffect, useRef, useState, useStore } from '../assets/ui.js';
import {
  SAY_KEY,
  api,
  apiTagged,
  arriveSoon,
  carryTiming,
  changeSession,
  dropTiming,
  endTiming,
  forgetAccountHere,
  hour12,
  importAgain,
  isSameAccount,
  leaveAccount,
  nameKeptAccount,
  onOtherAccount,
  onSessionEnded,
  showAccountOf,
  startTiming,
  t,
  unreachable,
  wasPairedHere,
} from './dom.js';
import { keepChoice, keepLink, stepTo } from './choice.js';
import { Card, Message, Report, hasNoUndoFor, signal, undoEnds } from './preview.js';
import {
  Toast,
  campusRefused,
  endToast,
  loadCampus,
  loadProfile,
  profile,
  sayRemoved,
  saves,
  settleProfile,
  startDraft,
  startProfile,
  toast,
  toastText,
  walkSpeed,
} from './profile.js';
import { PairWithCode, whoIsHere } from './join.js';
import { Livery } from './livery.js';
import { perTab } from '../assets/storage.js';
import './search-box.js';
import '../assets/motion.js';

const parts = store(null);
let loading = null;
function loadParts() {
  loading ??= Promise.all([
    importAgain('/account/settings.js'),
    importAgain('/account/onboarding.js'),
    importAgain('/account/settings-pages.js'),
  ]).then(([s, o, pages]) => {
    parts.set({ Settings: s.Settings, pages, Onboarding: o.Onboarding, welcomeLeaves: o.welcomeLeaves });
  });
  loading.catch(() => (loading = null));
  return loading;
}

const markReloaded = (isReloaded) => history.replaceState({ ...history.state, isReloaded }, '');
async function needParts() {
  try {
    await loadParts();
    if (history.state?.isReloaded) markReloaded(false);
  } catch (err) {
    if (err?.name !== 'SyntaxError' || history.state?.isReloaded) throw err;
    markReloaded(true);
    location.reload();
    await new Promise(() => {});
  }
}

const params = new URLSearchParams(location.search);
const NEXT = params.get('next') === '/app/' ? '/app/' : null;

const page = store({ view: 'loading', me: null, isRemoved: false, error: null });
let shownMe = null;
let isMeKept = false;
function showMe(me) {
  shownMe = me;
  if (isMeKept) nameKeptAccount(me);
  else showAccountOf(me);
}
page.subscribe(({ me }) => me && me !== shownMe && showMe(me));
const account = store({ status: 'ready' });
let hasHeldAccount = false;
let hasEnded = false;
const set = (patch) => page.set((s) => ({ ...s, ...patch }));

const ENDED_KEY = 'terminus.ended';
const SETUP_KEY = 'terminus.setup';

function rememberSetup(state, me = page.get().me) {
  if (me?.sessionTag) perTab.set(SETUP_KEY, JSON.stringify({ tag: me.sessionTag, state }));
  else perTab.remove(SETUP_KEY);
}

function pauseSetup() {
  rememberSetup('paused');
  set({ view: 'welcome' });
  window.scrollTo(0, 0);
}

async function sessionEnded() {
  if (!hasHeldAccount || hasEnded) return;
  hasEnded = true;
  if (!perTab.get(ENDED_KEY) && perTab.set(ENDED_KEY, '1')) return leaveAccount(false);
  set({ view: 'ended' });
  await forgetAccountHere();
}

const MOVED_KEY = 'terminus.moved';
const MOVED_AGAIN_MS = 10_000;

function accountMoved(shown) {
  const [from, at] = perTab.json(MOVED_KEY) ?? [];
  if (from === shown && Date.now() - at < MOVED_AGAIN_MS) return;
  perTab.set(MOVED_KEY, JSON.stringify([shown, Date.now()]));
  location.reload();
}

let meAsks = 0;
let meAnswered = 0;

async function askAgain() {
  if (hasEnded || !(isMeKept || (page.get().view === 'settings' && shownMe.accountTag))) return;
  const mine = ++meAsks;
  const was = shownMe;
  try {
    const { data: me, isKept } = await apiTagged('/api/me');
    if (isKept || hasEnded || mine < meAnswered || !isSameAccount(was, shownMe)) return;
    meAnswered = mine;
    if (!isSameAccount(was, me)) return accountMoved('');
    isMeKept = false;
    if (page.get().me) set({ me });
    else showMe(me);
  } catch (err) {
    if (err.status === 401 && mine > meAnswered) await sessionEnded();
  }
}
window.addEventListener('online', askAgain);
document.addEventListener('visibilitychange', () => document.hidden || askAgain());

let making = null;
const haveAccount = () =>
  account.get().status === 'ready' ? Promise.resolve() : (making ??= createAccount().finally(() => (making = null)));

async function createAccount() {
  account.set({ status: 'making' });
  startTiming('start_account_ready');
  try {
    const made = await changeSession(() => api('/api/auth/anon/web', { method: 'POST', body: {} }), { starting: true });
    endTiming('start_account_ready');
    hasHeldAccount = true;
    isMeKept = false;
    set({ me: made.me });
    rememberSetup(page.get().view === 'welcome' ? 'paused' : 'active');
    account.set({ status: 'ready' });
    startProfile(made.profile, made.profileVersion);
    loadCampus().catch(() => {});
    if (NEXT) navigator.serviceWorker?.register('/sw.js').catch(() => {});
  } catch (err) {
    dropTiming('start_account_ready');
    account.set({ status: 'failed', reason: err.message });
    throw err;
  }
}

let cameFromWelcome = false;
let draft = null;

function hasProgress(doc) {
  return draft && (draft.home?.stop || draft.plan?.get().share || doc?.home?.stops?.length || doc?.trips?.length || doc?.manual?.length);
}

async function settleSetup() {
  await making?.catch(() => {});
  for (;;) {
    await settleProfile();
    const plan = draft?.plan;
    if (!plan?.get().isImporting) return;
    await new Promise((done) => {
      const stop = plan.subscribe((p) => p.isImporting || (stop(), done()));
    });
  }
}

async function identify() {
  if (draft) await settleSetup();
  if (isMeKept) {
    await askAgain();
    if (isMeKept) throw unreachable();
  }
  if (account.get().status === 'failed' && (await whoIsHere())) {
    accountMoved('');
    throw unreachable();
  }
  return page.get().me;
}

function Welcome({ isRemoved }) {
  const resume = hasProgress(useStore(profile));
  const [isPairing, setPairing] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const isHere = useRef(true);
  useEffect(() => () => void (isHere.current = false), []);

  const begin = async () => {
    startTiming('start_tap_next_screen');
    setError('');
    setBusy(true);
    try {
      if (!draft) await changeSession(() => {}, { starting: true });
    } catch (err) {
      dropTiming('start_tap_next_screen');
      if (isHere.current) setError(err.message);
      setBusy(false);
      return;
    }
    try {
      await needParts();
    } catch {
      dropTiming('start_tap_next_screen');
      if (isHere.current) setError(t("Couldn't reach terminus. Check your connection."));
      return;
    } finally {
      setBusy(false);
    }
    if (!draft) {
      draft = {};
      startDraft();
      account.set({ status: 'making' });
    }
    rememberSetup('active');
    parts.get().welcomeLeaves();
    cameFromWelcome = true;
    set({ view: 'onboarding', isRemoved: false });
    endTiming('start_tap_next_screen');
    haveAccount().catch(() => {});
  };

  return html`
    <section class="welcome">
      <${Livery} mark=${false} />
      <div class="welcome-step">
        ${
          isPairing
            ? html`<${PairWithCode} identify=${identify} hasTimetable=${() => Boolean(resume)} onBack=${() => setPairing(false)} />`
            : html`<h1>${t('Welcome to terminus')}</h1>
              ${
                isRemoved
                  ? html`<p class="welcome-notice" role="status">${t('This browser is no longer paired. It was removed on another device, or not used for 150 days.')}</p>`
                  : html`<p class="hint">${t('No account, no email.')}</p>`
              }
              <button type="button" class="btn accent wide" disabled=${busy} onClick=${begin}>${resume ? t('Resume setup') : t('Start')}</button>
              <button type="button" class="btn ghost wide" disabled=${busy} onClick=${() => setPairing(true)}>${t('Pair with a code')}</button>
              <p class="form-error" role="alert">${error}</p>
              <${Rich} as="p" class="hint small" text=${t('By continuing you agree to the <a href="/privacy">privacy policy</a>.')} />`
        }
      </div>
    </section>
  `;
}

const latest = store({ a: null, failed: false });
let asks = 0;
let shown = 0;
let saved = 0;
const stamp = () => ++asks;
const wire = keepLink();
const choice = keepChoice({
  async send(one) {
    const asked = stamp();
    const a = await stepTo(one);
    return showSaved(a, asked, one) ? a : null;
  },
  async readBack() {
    const n = stamp();
    try {
      return await readLatest(n);
    } catch (err) {
      if (n > shown) wire.old();
      throw err;
    }
  },
  shown: () => latest.get().a,
  stamp,
  tell: (text) => toast(text, { error: true }),
});
const picks = { ...choice, link: wire.link };

function showLatest(a, place) {
  shown = place;
  if (a?.walkSpeedMs) walkSpeed.set(a.walkSpeedMs);
  latest.set({ a, failed: false });
}

function showSaved(a, asked, one = null) {
  const isCrossed = asks > asked;
  const isNewest = asked > saved;
  if (isNewest) {
    saved = asked;
    showLatest(a, stamp());
    wire.fresh();
    dropUntrue(a, asked);
  }
  if (isCrossed && (isNewest || !one || choice.isShown(one))) loadLatest();
  return isNewest;
}

function showKept(kept) {
  latest.set(({ a }) => ({ a: { ...(a ?? kept), refreshFailed: true }, failed: false }));
  wire.old();
}

async function readLatest(n = stamp()) {
  const { data: a, isKept } = await apiTagged(`/api/me/next${hour12() ? '?h12=1' : ''}`);
  if (isKept) {
    if (n > shown) showKept(a);
    return null;
  }
  if (n < shown) return null;
  showLatest(a, n);
  wire.fresh();
  dropUntrue(a, n);
  choice.heard(a, n);
  return a;
}

async function loadLatest() {
  const n = stamp();
  try {
    await readLatest(n);
  } catch {
    if (n === asks) latest.set(({ a }) => ({ a: navigator.onLine === false ? a : null, failed: true }));
  }
}

let presses = 0;
let removed = null;
function unsayTaken() {
  if (removed && toastText.get() === removed.said) endToast();
  removed = null;
}
function dropUntrue(a, asked) {
  if (removed && asked > removed.at && hasNoUndoFor(a, removed.trip, removed.until)) unsayTaken();
}
async function showPressed(pressed, action) {
  const asked = stamp();
  const label = latest.get().a?.dest?.label;
  const mine = ++presses;
  unsayTaken();
  const a = await pressed.catch((err) => {
    if (err.replied) return null;
    throw err;
  });
  if (!a) return loadLatest();
  if (showSaved(a, asked)) choice.heard(a, asked);
  const until = action?.id === 'skipped' && mine === presses && undoEnds(a);
  if (!until) return;
  const { trip } = action;
  removed = { said: sayRemoved(label, Date.parse(until), () => putBack(trip)), trip, until, at: asks };
}

const putBack = (trip) =>
  showPressed(signal({ kind: 'reset', trip }), { id: 'reset', trip }).catch((err) => {
    if (!err.isOtherAccount) toast(err.message, { error: true });
  });

export function Preview() {
  const { a, failed } = useStore(latest);
  const saved = useStore(saves);
  useEffect(() => {
    loadLatest();
  }, [saved]);
  useInterval(() => document.visibilityState === 'visible' && loadLatest(), 60_000);
  useEffect(() => {
    window.addEventListener('online', loadLatest);
    return () => window.removeEventListener('online', loadLatest);
  }, []);
  return html`
    <section class="side-preview">
      <p class="eyebrow">${t('Your widget right now')}</p>
      ${
        a
          ? html`<${Card} a=${a} onSend=${showPressed} onChoice=${loadLatest} picks=${picks} chips />`
          : failed
            ? html`<${Message} text=${t('Preview unavailable right now.')}><button type="button" class="link-btn" onClick=${loadLatest}>${t('Try again')}</button><//>`
            : html`<${Message} text="…" quiet />`
      }
      <${Report} answer=${a} />
    </section>
  `;
}

export function Peek() {
  const { a } = useStore(latest);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const key = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [open]);
  const bar = useRef(null);
  useLayoutEffect(() => {
    document.documentElement.style.setProperty('--peek-h', `${bar.current?.offsetHeight ?? 0}px`);
  });
  if (!a) return null;
  return html`
    <div class=${open ? 'peek open' : 'peek'} onClick=${(e) => e.target === e.currentTarget && setOpen(false)}>
      ${open && html`<div class="peek-card"><${Card} a=${a} onSend=${showPressed} onChoice=${loadLatest} picks=${picks} chips /></div>`}
      <button ref=${bar} type="button" class="peek-bar" aria-expanded=${open} onClick=${() => setOpen(!open)}>
        <span class="peek-text"><span class="eyebrow">${t('Your widget right now')}</span><span class="peek-title">${a.card?.line ?? a.card?.title ?? a.label}</span></span>
        <svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d=${open ? 'm6 9 6 6 6-6' : 'm6 15 6-6 6 6'} /></svg>
      </button>
    </div>
  `;
}

function Who() {
  const { view, me } = useStore(page);
  if (view !== 'settings' || !me) return null;
  return html`
    <a class="btn small accent open-app" href="/app/">${t('Open the app')}</a>
  `;
}

function AccountPage() {
  const { view, me, isRemoved, error } = useStore(page);
  const p = useStore(parts);
  const state = useStore(account);
  if (view === 'loading') return null;
  if (view === 'ended')
    return html`<p class="hint">${t('This browser is no longer paired.')} <button type="button" class="link-btn" onClick=${() => location.reload()}>${t('Start again')}</button></p>`;
  if (view === 'error') return html`<p class="hint">${t('Something went wrong. {0}', error)}</p>`;
  const { Onboarding, Settings, pages } = p ?? {};
  if (view === 'welcome') return html`<${Welcome} isRemoved=${isRemoved} /><${Toast} />`;
  if (!p) return null;
  if (view === 'onboarding')
    return html`<${Onboarding} pages=${pages} onDone=${afterSetup} draft=${draft} onBack=${draft && pauseSetup} account=${state} ready=${haveAccount} arriving=${cameFromWelcome} /><${Toast} />`;
  return html`
    <div id="app">
      <${Settings} me=${me} pages=${pages} onImported=${askAgain} side=${html`<${Preview} />`} Peek=${Peek} />
    </div>
    <${Toast} />
  `;
}

function afterSetup(failed = null) {
  perTab.remove(SETUP_KEY);
  draft = null;
  showAccount(failed, true);
}

function showAccount(failed, fromSetup) {
  if (NEXT) {
    if (failed) perTab.set(SAY_KEY, failed);
    carryTiming('onboarding_first_card');
    if (fromSetup) arriveSoon();
    return location.replace(NEXT);
  }
  if (failed) toast(failed, { error: true });
  set({ view: 'settings' });
}

async function start() {
  if (history.state?.setupStep || history.state?.setupFirst)
    await importAgain('/account/onboarding.js').then(
      (o) => o.dropSteps(),
      () => {},
    );
  let me;
  try {
    ({ data: me, isKept: isMeKept } = await apiTagged('/api/me'));
  } catch (err) {
    if (err.status === 401) {
      const isRemoved = wasPairedHere();
      forgetAccountHere();
      perTab.remove(ENDED_KEY);
      perTab.remove(SETUP_KEY);
      set({ view: 'welcome', isRemoved });
      const warm = () => loadParts().catch(() => {});
      if (document.readyState === 'complete') warm();
      else addEventListener('load', warm, { once: true });
      return;
    }
    throw err;
  }
  hasHeldAccount = true;
  showMe(me);
  await Promise.all([loadProfile(), loadCampus(), needParts()]).finally(() => void askAgain());
  if (hasEnded) return;
  me = shownMe;
  set({ me });
  const saved = perTab.json(SETUP_KEY);
  const previous = me.sessionTag && saved?.tag === me.sessionTag && !profile.get().seen?.includes('onboarding') && saved.state;
  if (me.onboarding === 'full' || previous) {
    if (NEXT) navigator.serviceWorker?.register('/sw.js').catch(() => {});
    draft = {};
    if (previous === 'paused') return pauseSetup();
    rememberSetup('active');
    return set({ view: 'onboarding' });
  }
  perTab.remove(SETUP_KEY);
  showAccount(null, false);
}

render(html`<${AccountPage} />`, document.getElementById('root'));
render(html`<${Who} />`, document.getElementById('who'));
campusRefused.subscribe((refused) => refused && sessionEnded());
onOtherAccount.run = accountMoved;
onSessionEnded.run = sessionEnded;

start().catch((err) => hasEnded || set({ view: 'error', error: err.message }));
