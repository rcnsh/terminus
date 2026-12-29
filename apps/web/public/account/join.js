import { html, useEffect, useRef, useState } from '../assets/ui.js';
import {
  accountNamed,
  api,
  apiTagged,
  arriveSoon,
  changeSession,
  isSameAccount,
  setClockPref,
  showAccountOf,
  t,
  unreachable,
  whenQuiet,
} from './dom.js';

const CODE_LENGTH = 6;
export const codeIn = (text) =>
  (text ?? '')
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .slice(0, CODE_LENGTH);
export const isWhole = (code) => code.length === CODE_LENGTH;

const ASK_AGAIN_MS = [1_000, 3_000];
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

async function askWho() {
  try {
    const { data, isKept } = await apiTagged('/api/me');
    if (!isKept) return data;
  } catch (err) {
    if (err.status === 401) return null;
    throw err;
  }
  throw unreachable();
}

export async function whoIsHere() {
  for (const ms of ASK_AGAIN_MS) {
    const who = await askWho().catch(() => undefined);
    if (who !== undefined) return who;
    await pause(ms);
  }
  return askWho();
}

const hasMoved = (was, who) => Boolean(who?.accountTag) && !(was && isSameAccount(was, who));
const asUnsure = (err) => Object.assign(err, { isUnsure: true });
const unfinished = () => Object.assign(new Error(t('Pairing didn’t finish. Get a new code and try again.')), { isSpent: true });

let pairing = null;
export const pairWith = (code, was) => (pairing ??= pairInTurn(code, was).finally(() => (pairing = null)));

async function pairInTurn(code, was) {
  await whenQuiet();
  return changeSession(() => join(code, was), { pairing: true });
}

async function join(code, was) {
  const now = await whoIsHere();
  const same = was && now ? isSameAccount(was, now) && was.sessionTag === now.sessionTag : was === now;
  if (!same || accountNamed() !== (was?.accountTag ?? null)) {
    location.reload();
    throw unreachable();
  }
  const lost = await api('/api/pair/web', { method: 'POST', body: { code } }).then(
    () => null,
    (err) => {
      if (err.status) throw err;
      return err;
    },
  );
  const who = await whoIsHere().catch((err) => {
    throw asUnsure(lost ?? err);
  });
  if (hasMoved(was, who)) return who;
  throw lost ? asUnsure(lost) : unfinished();
}

export async function openPaired(who) {
  showAccountOf(who);
  const profile = await api('/api/me/profile').catch(() => null);
  if (profile) setClockPref(profile.clock);
  arriveSoon();
  location.replace(who.onboarding === 'full' ? '/account/?next=/app/' : '/app/');
}

export function PairWithCode({ code: given = '', identify, hasTimetable, onBack }) {
  const [code, setCode] = useState(given);
  const [maker, setMaker] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const box = useRef(null);
  const heading = useRef(null);
  const isBusy = useRef(false);
  const isUnsure = useRef(false);

  const during = async (work) => {
    if (isBusy.current) return;
    isBusy.current = true;
    setError('');
    setBusy(true);
    try {
      if (await work()) return;
    } catch (err) {
      isUnsure.current ||= err.isUnsure === true;
      setError(err.message);
      if (err.status === 400 || err.isSpent) setMaker(null);
    }
    isBusy.current = false;
    setBusy(false);
  };

  const arrivedAfterAll = async (was) => {
    if (!isUnsure.current) return false;
    const now = await whoIsHere();
    if (!hasMoved(was, now)) return false;
    await openPaired(now);
    return true;
  };

  const check = (typed) =>
    during(async () => {
      const was = await identify();
      if (await arrivedAfterAll(was)) return true;
      const device = await api('/api/pair/check', { method: 'POST', body: { code: typed } });
      setMaker({ ...device, was });
    });

  const pair = () =>
    during(async () => {
      if (await arrivedAfterAll(maker.was)) return true;
      await openPaired(await pairWith(code, maker.was));
      return true;
    });

  const cancel = () => {
    setError('');
    setMaker(null);
  };

  useEffect(() => {
    if (isWhole(given)) check(given);
  }, []);
  useEffect(() => {
    if (maker) heading.current?.focus();
    else if (!busy) {
      box.current?.focus();
      if (code) box.current?.select();
    }
  }, [maker, busy]);

  const problem = html`<p class="form-error" id="pair-error" role="alert">${error}</p>`;

  if (maker?.paired)
    return html`
      <div class="join">
        <h1 tabindex="-1" ref=${heading}>${t('Already paired')}</h1>
        <p class="hint">${t('This browser already shares a timetable with {0}.', maker.name)}</p>
        <a class="btn accent wide" href="/app/">${t('Open terminus')}</a>
      </div>
    `;

  if (maker)
    return html`
      <div class="join">
        <h1 tabindex="-1" ref=${heading}>${t('Pair with {0}?', maker.name)}</h1>
        ${hasTimetable() && html`<p class="hint">${t('Pairing replaces the timetable in this browser.')}</p>`}
        <p class="careful">${t('Only use a code you made yourself. Someone else’s would put this browser on their timetable.')}</p>
        ${problem}
        <button type="button" class="btn accent wide" disabled=${busy} onClick=${pair}>${busy ? t('Pairing…') : hasTimetable() ? t('Replace and pair') : t('Pair')}</button>
        <button type="button" class="btn ghost wide" disabled=${busy} onClick=${cancel}>${t('Cancel')}</button>
      </div>
    `;

  return html`
    <form
      class="join"
      onSubmit=${(e) => {
        e.preventDefault();
        check(code);
      }}
    >
      <h1>${t('Pair with a code')}</h1>
      <p class="hint" id="pair-how">${t('Type the code from a device that has your timetable: Settings, Devices, then Add a device.')}</p>
      <label for="pair-code">${t('Pairing code')}</label>
      <input
        id="pair-code"
        ref=${box}
        class="code-input"
        autocomplete="off"
        autocapitalize="characters"
        spellcheck="false"
        maxlength="7"
        required
        readonly=${busy}
        aria-invalid=${error ? 'true' : undefined}
        aria-describedby="pair-error pair-how"
        value=${code}
        onInput=${(e) => {
          const typed = codeIn(e.currentTarget.value);
          e.currentTarget.value = typed;
          setCode(typed);
          if (isWhole(typed) && typed !== code) check(typed);
        }}
      />
      ${problem}
      <button type="submit" class="btn accent wide" disabled=${busy || !isWhole(code)}>${busy ? t('Checking…') : t('Continue')}</button>
      ${onBack && html`<button type="button" class="btn ghost wide" disabled=${busy} onClick=${onBack}>${t('Back')}</button>`}
    </form>
  `;
}
