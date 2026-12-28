import { Fill, MARK, Rich, html, render, store, useEffect, useInterval, useRef, useState, useStore } from '../assets/ui.js';
import {
  SAY_KEY,
  api,
  apiTagged,
  arriveSoon,
  carryTiming,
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
  setClockPref,
  showAccountOf,
  signOut,
  startTiming,
  t,
} from './dom.js';
import { Card, Message, Report } from './preview.js';
import {
  Toast,
  campusRefused,
  loadCampus,
  loadProfile,
  profile,
  saves,
  settleProfile,
  startDraft,
  startProfile,
  toast,
  walkSpeed,
} from './profile.js';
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
    parts.set({ Settings: s.Settings, pages, Onboarding: o.Onboarding, signInLeaves: o.signInLeaves });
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
const ADD = params.get('add') === '1';

const page = store({ view: 'loading', me: null, adding: false, error: null });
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
  set({ view: 'signin' });
  window.scrollTo(0, 0);
}

async function sessionEnded() {
  if (!hasHeldAccount || hasEnded) return;
  hasEnded = true;
  if (!perTab.get(ENDED_KEY) && perTab.set(ENDED_KEY, '1')) return leaveAccount();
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

const startAdding = () => {
  set({ adding: true });
  window.scrollTo(0, 0);
};

let making = null;
const haveAccount = () =>
  account.get().status === 'ready' ? Promise.resolve() : (making ??= createAccount().finally(() => (making = null)));

async function createAccount() {
  account.set({ status: 'making' });
  startTiming('start_account_ready');
  try {
    const made = await api('/api/auth/anon/web', { method: 'POST', body: {} });
    endTiming('start_account_ready');
    hasHeldAccount = true;
    isMeKept = false;
    set({ me: made.me });
    rememberSetup(page.get().view === 'signin' ? 'paused' : 'active');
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

let cameFromSignIn = false;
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

function OtherWays({ adding, busy, error, onNoEmail, startLabel }) {
  return html`
    <div class="signin-other">
      <h2>${t('If no code comes')}</h2>
      ${
        adding
          ? html`<p class="signin-alt">${t('Your settings are kept. Use terminus as you are and add your email later.')}</p>`
          : html`<p class="signin-alt"><button type="button" class="link-btn" disabled=${busy} onClick=${onNoEmail}>${startLabel}</button></p>
            <p class="hint small">${t('Start now and add your email later.')}</p>
            <p class="form-error" role="alert">${error}</p>
            <p class="signin-alt">${t('Or use the Android, iPhone or Mac app')}</p>
            <p class="hint small">${t('Tap “Pair with a code instead”. The code comes from a device that’s already signed in: Settings, then Add a device.')}</p>`
      }
    </div>
  `;
}

function SignIn({ adding }) {
  const resume = hasProgress(useStore(profile));
  const startLabel = resume ? t('Resume setup') : t('Use terminus in this browser only');
  const [step, setStep] = useState('login');
  const [turnedAway, setTurnedAway] = useState(false);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [codeError, setCodeError] = useState('');
  const [busy, setBusy] = useState(false);
  const codeBox = useRef(null);
  const emailBox = useRef(null);
  const shown = useRef(step);
  shown.current = step;
  const sendLabel = adding ? t('Email me a code') : t('Email me a sign-in code');

  useEffect(() => {
    (step === 'sent' ? codeBox : emailBox).current?.focus();
  }, [step]);

  const send = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (draft) await settleSetup();
      const asked = await api('/api/auth/login', {
        method: 'POST',
        body: { email: email.trim(), ...(NEXT ? { next: NEXT } : {}) },
      });
      setTurnedAway(asked.busy === true);
      setCode('');
      setCodeError('');
      setStep('sent');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const verify = async (value = code) => {
    setCodeError('');
    setBusy(true);
    try {
      const signedIn = await api('/api/auth/code', { method: 'POST', body: { email: email.trim(), code: value } });
      const resumes = draft && signedIn.profile && !signedIn.profile.seen?.includes('onboarding');
      if (resumes) rememberSetup('active', signedIn.me);
      else perTab.remove(SETUP_KEY);
      if (resumes || !NEXT || !signedIn.me || signedIn.me.onboarding === 'full') return location.reload();
      setClockPref(signedIn.profile.clock);
      arriveSoon();
      location.replace(NEXT);
    } catch (err) {
      setCodeError(err.message);
      setBusy(false);
      codeBox.current?.select();
    }
  };

  const noEmail = async () => {
    startTiming('start_tap_next_screen');
    setError('');
    setBusy(true);
    try {
      await needParts();
    } catch {
      dropTiming('start_tap_next_screen');
      if (shown.current === step) setError(t("Couldn't reach terminus. Check your connection."));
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
    parts.get().signInLeaves();
    cameFromSignIn = true;
    set({ view: 'onboarding' });
    endTiming('start_tap_next_screen');
    haveAccount().catch(() => {});
  };

  return html`
    <section class="signin">
      <${Livery} mark=${false} />
      <div class="signin-step" hidden=${step !== 'login'}>
        <div class="signin-intro">
          <h1>${adding ? t('Add an email') : t('Sign in to terminus')}</h1>
          <p class="hint">
            ${
              adding
                ? t("If this email already has saved settings, they'll replace the ones here.")
                : t("New here? We'll create an account for you.")
            }
          </p>
        </div>
        <div class="signin-form">
          <form onSubmit=${send}>
            <label for="login-email">${t('Email')}</label>
            <input
              id="login-email"
              ref=${emailBox}
              type="email"
              autocomplete="email"
              placeholder="you@u.nus.edu"
              required
              aria-invalid=${error ? 'true' : undefined}
              aria-describedby="login-error"
              value=${email}
              onInput=${(e) => setEmail(e.currentTarget.value)}
            />
            <button type="submit" class="btn accent wide" disabled=${busy}>${busy ? t('Sending…') : sendLabel}</button>
          </form>
          <p class="form-error" id="login-error" role="alert">${error}</p>
          ${
            !adding &&
            html`<p class="signin-alt">
              <${Fill}
                text=${t('No email? {0}', MARK)}
                parts=${[html`<button type="button" class="link-btn" disabled=${busy} onClick=${noEmail}>${startLabel}</button>`]}
              />
            </p>`
          }
          ${
            adding &&
            html`<button
            type="button"
            class="btn ghost wide"
            onClick=${() => {
              if (NEXT) return location.assign(NEXT);
              set({ adding: false });
            }}
          >${t('Cancel')}</button>`
          }
          <${Rich} as="p" class="hint small" text=${t('By continuing you agree to the <a href="/privacy">privacy policy</a>.')} />
        </div>
      </div>

      <div class="signin-step sent-step" id="sent-step" hidden=${step !== 'sent'}>
        <div class="signin-intro">
          <div class="sent-icon" aria-hidden="true">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></svg>
          </div>
          <h1>${t('Check your inbox')}</h1>
          <p class="hint" id="sent-hint"><${Fill} text=${turnedAway ? t('Sign-in emails are busy, so a code may not reach {0}. If it does, type it here, or open the link in the same email on this device. Both work once, for 15 minutes.', MARK) : t('We sent a code to {0}. Type it here, or open the link in the same email on this device. Both work once, for 15 minutes.', MARK)} parts=${[html`<strong>${email}</strong>`]} /></p>
        </div>
        <div class="signin-form">
          <form
            onSubmit=${(e) => {
              e.preventDefault();
              verify();
            }}
          >
            <label for="code-input">${t('Code')}</label>
            <input
              id="code-input"
              ref=${codeBox}
              class="code-input"
              autocomplete="one-time-code"
              inputmode="numeric"
              spellcheck="false"
              maxlength="7"
              placeholder="472958"
              required
              aria-invalid=${codeError ? 'true' : undefined}
              aria-describedby="code-error sent-hint code-auto"
              value=${code}
              onInput=${(e) => {
                const v = e.currentTarget.value.replace(/\D/g, '').slice(0, 6);
                e.currentTarget.value = v;
                setCode(v);
                if (v.length === 6 && !busy) verify(v);
              }}
            />
            <p class="hint small" id="code-auto">${t('It signs you in as soon as the sixth digit is typed.')}</p>
            <button type="submit" class="btn accent wide" disabled=${busy}>${t('Sign in')}</button>
          </form>
          <p class="form-error" id="code-error" role="alert">${codeError}</p>
          ${turnedAway && html`<${OtherWays} adding=${adding} busy=${busy} error=${error} onNoEmail=${noEmail} startLabel=${startLabel} />`}
          <p class="hint small">
            <${Fill}
              text=${t('No email after a minute? Check spam, or {0}.', MARK)}
              parts=${[
                html`<button
                  type="button"
                  class="link-btn"
                  onClick=${() => {
                    setStep('login');
                    setError('');
                  }}
                >${t('send another')}</button>`,
              ]}
            />
          </p>
          <button
            type="button"
            class="btn ghost wide"
            onClick=${() => {
              setStep('login');
              setError('');
              requestAnimationFrame(() => emailBox.current?.select());
            }}
          >${t('Use a different email')}</button>
        </div>
      </div>
    </section>
  `;
}

const latest = store({ a: null, failed: false });
let asks = 0;

function showLatest(a) {
  if (a?.walkSpeedMs) walkSpeed.set(a.walkSpeedMs);
  latest.set({ a, failed: false });
}

async function loadLatest() {
  const n = ++asks;
  try {
    const a = await api(`/api/me/next${hour12() ? '?h12=1' : ''}`);
    if (n === asks) showLatest(a);
  } catch {
    if (n === asks) latest.set({ a: null, failed: true });
  }
}

async function showPressed(asked) {
  const n = asks;
  const a = await asked.catch((err) => {
    if (err.replied) return null;
    throw err;
  });
  if (!a || n !== asks) return loadLatest();
  asks++;
  showLatest(a);
}

export function Preview({ me }) {
  const { a, failed } = useStore(latest);
  const saved = useStore(saves);
  useEffect(() => {
    loadLatest();
  }, [saved]);
  useInterval(() => document.visibilityState === 'visible' && loadLatest(), 60_000);
  return html`
    <section class="side-preview">
      <p class="eyebrow">${t('Your widget right now')}</p>
      ${
        a
          ? html`<${Card} a=${a} onSend=${showPressed} onChoice=${loadLatest} chips />`
          : failed
            ? html`<${Message} text=${t('Preview unavailable right now.')}><button type="button" class="link-btn" onClick=${loadLatest}>${t('Try again')}</button><//>`
            : html`<${Message} text="…" quiet />`
      }
      <${Report} answer=${a} anonymous=${me.anonymous === true} email=${me.email ?? null} onAddEmail=${startAdding} />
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
  if (!a) return null;
  return html`
    <div class=${open ? 'peek open' : 'peek'} onClick=${(e) => e.target === e.currentTarget && setOpen(false)}>
      ${open && html`<div class="peek-card"><${Card} a=${a} onSend=${showPressed} onChoice=${loadLatest} chips /></div>`}
      <button type="button" class="peek-bar" aria-expanded=${open} onClick=${() => setOpen(!open)}>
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
    <span class="hint hide-sm">${me.email ?? t('No email')}</span>
    <a class="btn small accent open-app" href="/app/">${t('Open the app')}</a>
    ${
      me.anonymous === true
        ? html`<button type="button" class="btn small ghost" id="add-email" onClick=${startAdding}>${t('Add an email')}</button>`
        : html`<button type="button" class="btn small ghost" id="logout" onClick=${signOut}>${t('Sign out')}</button>`
    }
  `;
}

function AccountPage() {
  const { view, me, adding, error } = useStore(page);
  const p = useStore(parts);
  const state = useStore(account);
  if (view === 'loading') return null;
  if (view === 'ended')
    return html`<p class="hint">${t('You’re signed out.')} <button type="button" class="link-btn" onClick=${() => location.reload()}>${t('Sign in again')}</button></p>`;
  if (view === 'error') return html`<p class="hint">${t('Something went wrong. {0}', error)}</p>`;
  const { Onboarding, Settings, pages } = p ?? {};
  if (view === 'signin') return html`<${SignIn} adding=${false} /><${Toast} />`;
  if (!p) return null;
  if (view === 'onboarding')
    return html`<${Onboarding} pages=${pages} onDone=${afterSetup} draft=${draft} onBack=${draft && pauseSetup} account=${state} ready=${haveAccount} arriving=${cameFromSignIn} /><${Toast} />`;
  return html`
    ${adding && html`<${SignIn} adding=${true} />`}
    <div id="app" hidden=${adding}>
      <${Settings} me=${me} pages=${pages} onImported=${askAgain} side=${html`<${Preview} me=${me} />`} Peek=${Peek} onAddEmail=${startAdding} onSignOut=${signOut} />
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
  const { me } = page.get();
  const adding = ADD && me.anonymous === true;
  if (NEXT && !adding) {
    if (failed) perTab.set(SAY_KEY, failed);
    carryTiming('onboarding_first_card');
    if (fromSetup) arriveSoon();
    return location.replace(NEXT);
  }
  if (failed) toast(failed, { error: true });
  set({ view: 'settings', adding });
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
      forgetAccountHere();
      perTab.remove(ENDED_KEY);
      perTab.remove(SETUP_KEY);
      set({ view: 'signin' });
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
    if (me.anonymous) {
      draft = {};
      if (previous === 'paused') return pauseSetup();
    }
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
