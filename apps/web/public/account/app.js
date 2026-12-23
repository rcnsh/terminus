import { Fill, MARK, Rich, html, render, store, useEffect, useInterval, useRef, useState, useStore } from '../assets/ui.js';
import { SAY_KEY, api, carryTiming, dropTiming, endTiming, forgetAccountHere, hour12, leaveAccount, startTiming, t } from './dom.js';
import { Card, Message, Report } from './preview.js';
import { Toast, campusRefused, loadCampus, loadProfile, saves, startDraft, startProfile, toast, walkSpeed } from './profile.js';
import { Livery } from './livery.js';
import { perTab } from '../assets/storage.js';

const parts = store(null);
let loading = null;
function loadParts() {
  loading ??= Promise.all([
    import('./settings.js'),
    import('./onboarding.js'),
    import('./settings-pages.js'),
    import('./search-box.js'),
    import('./search.js'),
  ]).then(([s, o]) => {
    parts.set({ Settings: s.Settings, Onboarding: o.Onboarding });
  });
  loading.catch(() => (loading = null));
  return loading;
}

const params = new URLSearchParams(location.search);
const NEXT = params.get('next') === '/app/' ? '/app/' : null;
const ADD = params.get('add') === '1';

const page = store({ view: 'loading', me: null, adding: false, error: null, checkNote: null, refusals: 0 });
const account = store({ status: 'ready' });
let hasHeldAccount = false;
let hasEnded = false;
const set = (patch) => page.set((s) => ({ ...s, ...patch }));

const ENDED_KEY = 'terminus.ended';

async function sessionEnded() {
  if (!hasHeldAccount || hasEnded) return;
  hasEnded = true;
  if (!perTab.get(ENDED_KEY) && perTab.set(ENDED_KEY, '1')) return leaveAccount();
  set({ view: 'ended' });
  await forgetAccountHere();
}

async function signOut() {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  await leaveAccount();
}

const startAdding = () => {
  set({ adding: true });
  window.scrollTo(0, 0);
};

const CHECK_WAIT_MS = 30_000;
const CHECK_RETRY_MS = 8_000;
const RETRY_STARTS_MS = CHECK_RETRY_MS + 2_000;
const FRAME_WAIT_MS = 10_000;
const TURNSTILE = 'https://challenges.cloudflare.com';
let config = null;
const signInConfig = () =>
  (config ??= api('/api/auth/config').catch((err) => {
    config = null;
    throw err;
  }));

const loadTurnstile = () =>
  new Promise((resolve, reject) => {
    if (window.turnstile) return resolve();
    const s = document.createElement('script');
    s.src = `${TURNSTILE}/turnstile/v0/api.js?render=explicit`;
    s.onload = resolve;
    s.onerror = () => {
      s.remove();
      reject(unreached());
    };
    document.head.append(s);
  });

const checkError = (message) => Object.assign(new Error(message), { isCheck: true });
const needsPerson = () => Object.assign(checkError(t('Complete the check above, then try again.')), { isAsking: true });
const unfinished = () => checkError(t("The check that you're a person hasn't finished yet. Try again in a moment."));
const unsupported = () => checkError(t("This browser can't run the check that you're a person. Update it, or use another one."));
const unreachedText = () =>
  t(
    "Couldn't reach the check that you're a person. Check your connection, or turn off ad or tracker blocking for this page, then try again.",
  );
const unreached = () => checkError(unreachedText());

function checkFailed(code, { hasFrame, hasBox }) {
  const said = /^(110[12]|4000)/.test(code)
    ? t("The check that you're a person isn't working on our side. Please try again later.")
    : code.startsWith('1106')
      ? t("The check that you're a person took too long. Try again.")
      : code === '200100'
        ? t("The check that you're a person failed. Make sure your device's clock is right, then try again.")
        : code === '200500' || !hasFrame
          ? unreachedText()
          : hasBox
            ? t(
                "That didn't pass. The check starts again in a few seconds. If it keeps failing, turn off ad or tracker blocking for this page, or try another browser.",
              )
            : t(
                "This browser didn't pass the check that you're a person. Turn off ad or tracker blocking for this page, or try another browser.",
              );
  return Object.assign(checkError(`${said} (${code})`), { isBoxed: hasBox });
}

const noteOf = (err) => (err.isAsking ? 'asking' : err.isBoxed ? 'failed' : null);

const themeShown = () =>
  document.documentElement.dataset.theme ?? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

function useTurnstile(box, follow) {
  const token = useRef(null);
  const widget = useRef(null);
  const asksPerson = useRef(false);
  const hasFrame = useRef(false);
  const hasBox = useRef(false);
  const isUnsupported = useRef(false);
  const failure = useRef(null);
  const retryTimer = useRef(null);
  const lastCode = useRef(null);
  const drawing = useRef(null);
  const waiting = useRef(null);

  const forgetFailure = () => {
    clearTimeout(retryTimer.current);
    failure.current = null;
  };

  const fails = (err) => {
    if (waiting.current) waiting.current.reject(err);
    else follow(noteOf(err), err.message, err.isBoxed);
  };

  const draw = async () => {
    const { turnstileSiteKey } = await signInConfig();
    if (!turnstileSiteKey) return;
    await loadTurnstile();
    if (!window.turnstile || !box.current) throw unreached();
    if (widget.current == null) startTiming('check_passed');
    widget.current ??= window.turnstile.render(box.current, {
      sitekey: turnstileSiteKey,
      action: 'signin',
      appearance: 'interaction-only',
      size: 'flexible',
      theme: themeShown(),
      language: window.i18n?.lang === 'zh' ? 'zh-CN' : 'en',
      'retry-interval': CHECK_RETRY_MS,
      callback: (v) => {
        token.current = v;
        endTiming('check_passed');
        asksPerson.current = false;
        forgetFailure();
        waiting.current?.resolve();
        follow('done', t('Check complete. Now try again.'));
      },
      'expired-callback': () => {
        token.current = null;
        follow('checking', t("Checking that you're a person…"));
      },
      'before-interactive-callback': () => {
        asksPerson.current = true;
        hasBox.current = true;
        dropTiming('check_passed');
        fails(needsPerson());
      },
      'after-interactive-callback': () => {
        asksPerson.current = false;
        follow('checking', t("Checking that you're a person…"));
      },
      'timeout-callback': () => {
        asksPerson.current = false;
        fails(checkFailed('110620', { hasFrame: true, hasBox: true }));
      },
      'unsupported-callback': () => {
        isUnsupported.current = true;
        fails(Object.assign(unsupported(), { isBoxed: hasBox.current }));
      },
      'error-callback': (code) => {
        if (code !== lastCode.current) console.error('Turnstile error', code);
        lastCode.current = code;
        asksPerson.current = false;
        forgetFailure();
        failure.current = checkFailed(String(code), { hasFrame: hasFrame.current, hasBox: hasBox.current });
        retryTimer.current = setTimeout(forgetFailure, RETRY_STARTS_MS);
        fails(failure.current);
        return true;
      },
    });
  };
  const drawOnce = () =>
    (drawing.current ??= draw().catch((err) => {
      drawing.current = null;
      throw err;
    }));

  useEffect(() => {
    const hear = (e) => e.origin === TURNSTILE && (hasFrame.current = true);
    window.addEventListener('message', hear);
    drawOnce().catch(() => {});
    return () => window.removeEventListener('message', hear);
  }, []);

  const restart = () => {
    forgetFailure();
    hasFrame.current = false;
    hasBox.current = false;
    if (widget.current != null) window.turnstile?.reset(widget.current);
  };
  const take = () => {
    const taken = token.current;
    token.current = null;
    return taken;
  };

  const passed = async () => {
    const { turnstileSiteKey } = await signInConfig();
    if (!turnstileSiteKey || token.current) return take();
    if (isUnsupported.current) throw unsupported();
    if (asksPerson.current) throw needsPerson();
    if (failure.current) {
      const err = failure.current;
      restart();
      throw err;
    }
    const timers = [];
    await new Promise((resolve, reject) => {
      waiting.current = { resolve, reject };
      timers.push(setTimeout(() => reject(unfinished()), CHECK_WAIT_MS));
      drawOnce().then(() => timers.push(setTimeout(() => hasFrame.current || reject(unreached()), FRAME_WAIT_MS)), reject);
    }).finally(() => {
      waiting.current = null;
      timers.forEach(clearTimeout);
    });
    return take();
  };
  return { restart, passed };
}

const refuse = (err) => set({ error: err.message, checkNote: noteOf(err), refusals: page.get().refusals + 1 });

let making = null;
const haveAccount = () =>
  account.get().status === 'ready' ? Promise.resolve() : (making ??= makeAccount().finally(() => (making = null)));
let makeAccount = async () => {};

async function createAccount(turnstile) {
  account.set({ status: 'making', isChecking: true });
  startTiming('start_account_ready');
  let token = null;
  try {
    token = await turnstile.passed();
    account.set({ status: 'making' });
    const made = await api('/api/auth/anon/web', { method: 'POST', body: { turnstile: token } });
    endTiming('start_account_ready');
    hasHeldAccount = true;
    set({ me: made.me });
    account.set({ status: 'ready' });
    startProfile(made.profile, made.profileVersion);
    loadCampus().catch(() => {});
    if (NEXT) navigator.serviceWorker?.register('/sw.js').catch(() => {});
  } catch (err) {
    dropTiming('start_account_ready');
    if (token) turnstile.restart();
    account.set({ status: 'failed', reason: err.message });
    if (err.isCheck) {
      set({ view: 'signin' });
      refuse(err);
    }
    throw err;
  }
}

function SignIn({ adding, behind = false }) {
  const box = useRef(null);
  const isGone = useRef(false);
  const turnstile = useTurnstile(box, (checkNote, line, isNews = false) => {
    if (isGone.current) return;
    if (isNews || page.get().error) set({ checkNote, error: line });
  });
  const [step, setStep] = useState('login');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const { error: refused, checkNote, refusals } = useStore(page);
  const [codeError, setCodeError] = useState('');
  const [busy, setBusy] = useState(false);
  const codeBox = useRef(null);
  const emailBox = useRef(null);
  const errorBox = useRef(null);
  const isWarning = checkNote === 'asking' || checkNote === 'failed';
  const sendLabel = adding ? t('Email me a code') : t('Email me a sign-in code');

  useEffect(() => {
    (step === 'sent' ? codeBox : emailBox).current?.focus();
  }, [step]);

  useEffect(
    () => () => {
      isGone.current = true;
      set({ error: null, checkNote: null, refusals: 0 });
    },
    [],
  );

  useEffect(() => {
    if (!refusals) return;
    const said = checkNote ? box.current : errorBox.current;
    said?.scrollIntoView({ block: 'center' });
    said?.focus({ preventScroll: true });
  }, [refusals]);

  const send = async (e) => {
    e.preventDefault();
    setError('');
    set({ error: null, checkNote: null });
    setBusy(true);
    let token = null;
    try {
      token = await turnstile.passed();
      await api('/api/auth/login', {
        method: 'POST',
        body: { email: email.trim(), turnstile: token, ...(NEXT ? { next: NEXT } : {}) },
      });
      setCode('');
      setCodeError('');
      setStep('sent');
    } catch (err) {
      if (isGone.current) return;
      if (err.isCheck) refuse(err);
      else setError(err.message);
    } finally {
      setBusy(false);
      if (token) turnstile.restart();
    }
  };

  const verify = async (value = code) => {
    setCodeError('');
    setBusy(true);
    try {
      await api('/api/auth/code', { method: 'POST', body: { email: email.trim(), code: value } });
      location.reload();
    } catch (err) {
      setCodeError(err.message);
      setBusy(false);
      codeBox.current?.select();
    }
  };

  const noEmail = async () => {
    startTiming('start_tap_next_screen');
    setError('');
    set({ error: null, checkNote: null });
    setBusy(true);
    try {
      await loadParts();
    } catch {
      dropTiming('start_tap_next_screen');
      return setError(t("Couldn't reach terminus. Check your connection."));
    } finally {
      setBusy(false);
    }
    if (!page.get().starting) startDraft();
    makeAccount = () => createAccount(turnstile);
    account.set({ status: 'making' });
    set({ view: 'onboarding', starting: true });
    endTiming('start_tap_next_screen');
    haveAccount().catch(() => {});
  };

  return html`
    <section class=${behind ? 'signin behind' : 'signin'} inert=${behind}>
      <${Livery} mark=${false} />
      <div class="signin-step" hidden=${step !== 'login'}>
        <div class="signin-intro">
          <h1>${adding ? t('Add an email') : t('Sign in to terminus')}</h1>
          <p class="hint">
            ${
              adding
                ? t("We'll send you a code. Your settings are kept. If this email already has an account, you'll be switched to it.")
                : t("Enter your email and we'll send you a code. No password, and the same code creates an account if you're new.")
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
            <div class="person-check">
              <div class="turnstile" ref=${box} tabindex="-1" role="group" aria-label=${t("Check that you're a person")}></div>
              ${checkNote && html`<p class=${isWarning ? 'form-error check-note' : 'hint check-note'} role=${isWarning ? 'alert' : 'status'} key=${isWarning}>${refused}</p>`}
            </div>
            <button type="submit" class="btn accent wide" disabled=${busy}>${busy ? t('Sending…') : sendLabel}</button>
          </form>
          <p class="form-error" id="login-error" role="alert" ref=${errorBox} tabindex="-1">${error || (checkNote ? '' : refused)}</p>
          ${
            !adding &&
            html`<p class="signin-alt">
              <${Fill}
                text=${t('No email? {0}', MARK)}
                parts=${[
                  html`<button type="button" class="link-btn" disabled=${busy} onClick=${noEmail}>${t('Use terminus in this browser only')}</button>`,
                ]}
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

      <div class="signin-step" id="sent-step" hidden=${step !== 'sent'}>
        <div class="signin-intro">
          <div class="sent-icon" aria-hidden="true">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></svg>
          </div>
          <h1>${t('Check your inbox')}</h1>
          <p class="hint" id="sent-hint"><${Fill} text=${t('We sent a code to {0}. Type it here, or open the link in the same email on this device. Both work once, for 15 minutes.', MARK)} parts=${[html`<strong>${email}</strong>`]} /></p>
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
              requestAnimationFrame(() => emailBox.current?.select());
            }}
          >${t('Use a different email')}</button>
        </div>
      </div>
    </section>
  `;
}

const latest = store({ a: null, load: null });

export function Preview({ me }) {
  const { a } = useStore(latest);
  const setA = (x) => latest.set({ a: x, load });
  const [failed, setFailed] = useState(false);
  const saved = useStore(saves);
  const asked = useRef(0);
  const load = async () => {
    const n = ++asked.current;
    try {
      const answer = await api(`/api/me/next${hour12() ? '?h12=1' : ''}`);
      if (n !== asked.current) return;
      if (answer?.walkSpeedMs) walkSpeed.set(answer.walkSpeedMs);
      setA(answer);
      setFailed(false);
    } catch {
      if (n !== asked.current) return;
      setA(null);
      setFailed(true);
    }
  };
  useEffect(() => {
    load();
  }, [saved]);
  useInterval(() => document.visibilityState === 'visible' && load(), 60_000);
  return html`
    <section class="side-preview">
      <p class="eyebrow">${t('Your widget right now')}</p>
      ${
        a
          ? html`<${Card} a=${a} onAnswer=${setA} onChoice=${load} chips />`
          : failed
            ? html`<${Message} text=${t('Preview unavailable right now.')}><button type="button" class="link-btn" onClick=${load}>${t('Try again')}</button><//>`
            : html`<${Message} text="…" quiet />`
      }
      <${Report} answer=${a} anonymous=${me.anonymous === true} email=${me.email ?? null} onAddEmail=${startAdding} />
    </section>
  `;
}

function Peek() {
  const { a, load } = useStore(latest);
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
      ${open && html`<div class="peek-card"><${Card} a=${a} onAnswer=${(x) => latest.set({ a: x, load })} onChoice=${load} chips /></div>`}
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
  const { view, me, adding, error, starting } = useStore(page);
  const p = useStore(parts);
  const state = useStore(account);
  if (view === 'loading') return null;
  if (view === 'ended')
    return html`<p class="hint">${t('You’re signed out.')} <button type="button" class="link-btn" onClick=${() => location.reload()}>${t('Sign in again')}</button></p>`;
  if (view === 'error') return html`<p class="hint">${t('Something went wrong. {0}', error)}</p>`;
  const { Onboarding, Settings } = p ?? {};
  if (view === 'signin' || view === 'onboarding')
    return html`
      ${(view === 'signin' || (starting && state.status !== 'ready')) && html`<${SignIn} key="signin" adding=${false} behind=${view === 'onboarding'} />`}
      ${p && (view === 'onboarding' || starting) && html`<div key="setup" hidden=${view !== 'onboarding'}><${Onboarding} onDone=${afterSetup} account=${state} ready=${haveAccount} /></div>`}
      <${Toast} />
    `;
  if (!p) return null;
  return html`
    ${adding && html`<${SignIn} adding=${true} />`}
    <div id="app" hidden=${adding}>
      <${Settings} me=${me} side=${html`<${Preview} me=${me} />`} Peek=${Peek} onAddEmail=${startAdding} onSignOut=${signOut} />
    </div>
    <${Toast} />
  `;
}

function afterSetup(failed = null) {
  const { me } = page.get();
  const adding = ADD && me.anonymous === true;
  if (NEXT && !adding) {
    if (failed) perTab.set(SAY_KEY, failed);
    carryTiming('onboarding_first_card');
    return location.replace(NEXT);
  }
  if (failed) toast(failed, { error: true });
  set({ view: 'settings', adding });
}

async function start() {
  let me;
  signInConfig().catch(() => {});
  try {
    me = await api('/api/me');
  } catch (err) {
    if (err.status === 401) {
      forgetAccountHere();
      perTab.remove(ENDED_KEY);
      set({ view: 'signin' });
      const warm = () => loadParts().catch(() => {});
      if (document.readyState === 'complete') warm();
      else addEventListener('load', warm, { once: true });
      return;
    }
    throw err;
  }
  hasHeldAccount = true;
  await Promise.all([loadProfile(), loadCampus(), loadParts()]);
  if (hasEnded) return;
  set({ me });
  if (me.onboarding === 'full') {
    if (NEXT) navigator.serviceWorker?.register('/sw.js').catch(() => {});
    return set({ view: 'onboarding' });
  }
  afterSetup();
}

render(html`<${AccountPage} />`, document.getElementById('root'));
render(html`<${Who} />`, document.getElementById('who'));
campusRefused.subscribe((refused) => refused && sessionEnded());

start().catch((err) => hasEnded || set({ view: 'error', error: err.message }));
