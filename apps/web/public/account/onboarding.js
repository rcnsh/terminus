import { Skeleton, html, reducedMotion, widthOf, useEffect, useMemo, useRef, useState, useStore } from '../assets/ui.js';
import { browserHour12, dropTiming, inkOn, locationError, startTiming, t } from './dom.js';
import {
  campus,
  importTimetable,
  limit,
  loadCampus,
  profile,
  ResidenceOptions,
  residencesByName,
  saveNow,
  saveSoon,
  stopName,
  stopsNear,
  toast,
} from './profile.js';
import { CLOCKS, StopSelect } from './settings-pages.js';

const EXIT_MS = 240;
const SAVE_SHOWS_MS = 1_000;
const WAIT_SHOWS_MS = 3_000;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

const STEPS = [Welcome, TimetableStep, Home, Apps];

const shown = (err) => Object.assign(err, { shown: true });
const quietly = (work) => work.catch((err) => err.shown || toast(err.message, { error: true }));

export function Onboarding({ onDone, account = { status: 'ready' }, ready = async () => {} }) {
  const [step, setStep] = useState({ n: 0, dir: 1, out: null });
  const [leaving, setLeaving] = useState(false);
  const [startedBy, setStartedBy] = useState(null);
  const [needing, setNeeding] = useState(0);
  const [isLong, setLong] = useState(false);
  const ending = useRef(false);
  const card = useRef(null);
  const { n, dir, out } = step;
  const shownStep = useRef(n);
  shownStep.current = n;

  const leave = () => {
    setLeaving(true);
    return pause(reducedMotion() ? 0 : EXIT_MS);
  };

  const haveAccount = () => ready().catch((err) => Promise.reject(shown(err)));
  const saysWait = () => {
    setNeeding((k) => k + 1);
    return () => setNeeding((k) => k - 1);
  };
  const waitForAccount = () => haveAccount().finally(saysWait());

  const finish = async (button) => {
    if (ending.current) return;
    ending.current = true;
    startTiming('onboarding_first_card');
    setStartedBy(button);
    try {
      await waitForAccount();
    } catch (err) {
      dropTiming('onboarding_first_card');
      ending.current = false;
      setStartedBy(null);
      throw err;
    }
    const save = saveNow((x) => (x.seen = [...new Set([...(x.seen ?? []), 'onboarding'])])).then(
      () => null,
      (err) => {
        dropTiming('onboarding_first_card');
        return err;
      },
    );
    const left = leave();
    const quick = await Promise.race([save, pause(SAVE_SHOWS_MS)]);
    let failed = quick;
    if (quick !== undefined) await left;
    else {
      setLeaving(false);
      failed = await save;
      await leave();
    }
    window.scrollTo({ top: 0 });
    onDone(failed && (failed.status ? t('Not saved. {0}', failed.message) : t('Not saved. Check your connection.')));
  };

  const go = (to, d) => {
    if (reducedMotion()) return setStep({ n: to, dir: d, out: null });
    setStep((s) => ({ ...s, out: d > 0 ? 'fwd' : 'back' }));
    setTimeout(() => setStep({ n: to, dir: d, out: null }), 160);
  };

  const nav = {
    next: async (work) => {
      if (work) await work();
      if (ending.current || shownStep.current !== n) return;
      if (n + 1 >= STEPS.length) return finish('last');
      go(n + 1, 1);
    },
    back: n > 0 ? () => go(n - 1, -1) : null,
    haveAccount,
    waitForAccount,
    saysWait,
    isStarting: startedBy === 'last',
    trouble:
      account.status === 'failed' &&
      html`<div class="ob-trouble" role="alert"><p class="form-error">${t("Couldn't create your account. {0}", account.reason)}</p><button type="button" class="btn small ghost" onClick=${() => quietly(waitForAccount())}>${t('Try again')}</button></div>`,
  };

  useEffect(() => {
    card.current?.querySelector('h1')?.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' });
  }, [n]);

  const isWaiting = needing > 0 && account.status === 'making';
  const saysWhy = isWaiting && isLong;
  useEffect(() => {
    if (!isWaiting) return;
    const timer = setTimeout(setLong, WAIT_SHOWS_MS, true);
    return () => {
      clearTimeout(timer);
      setLong(false);
    };
  }, [isWaiting]);

  const Step = STEPS[n];
  const cls = out ? `ob-card ob-out-${out}` : `ob-card ob-in-${dir > 0 ? 'fwd' : 'back'}`;
  return html`
    <section class=${`onboard${leaving ? ' leaving' : ''}${startedBy ? ' starting' : ''}`} aria-busy=${startedBy ? 'true' : undefined}>
      <div class="ob-top">
        <span class="ob-count">${n ? t('Step {0} of {1}', n, STEPS.length - 1) : t('Welcome')}</span>
        <button type="button" class=${startedBy === 'skip' ? 'link-btn is-starting' : 'link-btn'} disabled=${Boolean(startedBy)} onClick=${() => quietly(finish('skip'))}>${startedBy === 'skip' ? t('Starting…') : t('Skip setup')}</button>
      </div>
      <${StepLine} n=${n} />
      <p class="ob-wait hint" role="status" hidden=${!saysWhy}>${saysWhy ? t('Still making your account…') : ''}</p>
      <div
        class=${cls}
        key=${n}
        ref=${card}
        inert=${Boolean(startedBy)}
        onAnimationEnd=${(e) => !out && e.currentTarget.classList.remove('ob-in-fwd', 'ob-in-back')}
      >
        <${Step} nav=${nav} />
      </div>
    </section>
  `;
}

const STOPS = () => [t('Classes'), t('Your stop'), t('Apps')];

function StepLine({ n }) {
  const stops = STOPS();
  return html`
    <ol class="ob-line" style=${{ '--done': Math.max(0, n - 1) / (stops.length - 1) }} aria-label=${n ? t('Step {0} of {1}', n, stops.length) : t('Setup progress')}>
      ${stops.map((label, i) => html`<li key=${i} class=${i + 1 < n ? 'passed' : i + 1 === n ? 'here' : ''} aria-current=${i + 1 === n ? 'step' : undefined}><span class="ob-stop"></span>${label}</li>`)}
    </ol>
  `;
}

function Heading({ text, sub }) {
  return html`<h1 tabindex="-1">${text}</h1>${sub && html`<p class="ob-sub">${sub}</p>`}`;
}

function Actions({ nav, next = t('Continue'), skip, onNext }) {
  const [busy, setBusy] = useState(false);
  return html`
    ${nav.trouble}
    <div class="ob-actions">
      ${nav.back && html`<button type="button" class="btn ghost" onClick=${nav.back}>${t('Back')}</button>`}
      <span class="ob-grow"></span>
      ${skip && html`<button type="button" class="link-btn" onClick=${() => quietly(nav.next())}>${skip}</button>`}
      <button
        type="button"
        class=${nav.isStarting ? 'btn accent is-starting' : 'btn accent'}
        disabled=${busy}
        onClick=${async () => {
          setBusy(true);
          try {
            await nav.next(onNext);
          } catch (err) {
            setBusy(false);
            if (!err.shown) toast(err.message, { error: true });
          }
        }}
      >${nav.isStarting ? t('Starting…') : next}</button>
    </div>
  `;
}

function Welcome({ nav }) {
  const [picked, setPicked] = useState(null);
  const shown = picked ?? (browserHour12() ? '12' : '24');
  return html`
    <img class="ob-mark" src="/assets/mark.svg" alt="" />
    <${Heading} text=${t('Welcome to terminus')} sub=${t('It tells you when to leave for class, and which bus to catch.')} />
    <fieldset class="theme-choice ob-clock">
      <legend>${t('Show times as')}</legend>
      ${CLOCKS().map(
        (c) => html`
          <label class="check" key=${c.value}>
            <input type="radio" name="ob-clock" value=${c.value} checked=${shown === c.value} onChange=${() => setPicked(c.value)} />
            ${' '}${t('{0} ({1})', c.label, c.eg)}
          </label>
        `,
      )}
    </fieldset>
    <${Actions} nav=${nav} next=${t('Get started')} onNext=${picked ? () => saveSoon((x) => (x.clock = picked)) : undefined} />
  `;
}

function TimetableStep({ nav }) {
  const p = profile.get();
  const [share, setShare] = useState(p.share ?? '');
  const trips = p.trips?.length ?? 0;
  const [imported, setImported] = useState(trips > 0);
  const [msg, setMsg] = useState(trips ? (trips === 1 ? t('1 class already imported.') : t('{0} classes already imported.', trips)) : '');
  const doImport = async () => {
    setMsg(t('Importing…'));
    await nav.waitForAccount();
    const r = await importTimetable(share.trim());
    setImported(true);
    const n = r.profile.trips.length;
    const text = n === 1 ? t('Imported 1 class for {0}.', r.term) : t('Imported {0} classes for {1}.', n, r.term);
    setMsg(text);
    toast(text);
  };
  return html`
    <${Heading} text=${t('Your timetable')} sub=${t('Paste your NUSMods share link.')} />
    <label for="ob-share">${t('NUSMods share link')}</label>
    <input id="ob-share" type="url" placeholder="https://nusmods.com/timetable/sem-1/share?…" value=${share} onInput=${(e) => setShare(e.currentTarget.value)} />
    <p class="hint">${t('In NUSMods: Timetable, then Share/Sync, then Copy link.')}</p>
    <p class="hint" role="status">${msg}</p>
    <${Actions}
      nav=${nav}
      skip=${t("I'll do this later")}
      onNext=${async () => {
        if (share.trim() && (!imported || share.trim() !== profile.get().share)) {
          try {
            await doImport();
          } catch (err) {
            setMsg(err.shown ? '' : err.message);
            throw err;
          }
        }
      }}
    />
  `;
}

const SHOWN = 4;

const TILES_SHOWN = 8;

function ListAwaited({ nav }) {
  const [error, setError] = useState(null);
  const load = async () => {
    setError(null);
    try {
      await nav.haveAccount();
      await loadCampus();
    } catch (err) {
      if (!err.shown) setError(err.message);
    }
  };
  const failed = Boolean(nav.trouble);
  useEffect(nav.saysWait, []);
  useEffect(() => {
    if (!failed) load();
  }, [failed]);
  if (failed) return null;
  if (error)
    return html`<div class="ob-trouble" role="alert"><p class="form-error">${error}</p><button type="button" class="btn small ghost" onClick=${load}>${t('Try again')}</button></div>`;
  return html`
    <${Skeleton} said=${t('Loading…')} inner="ob-tiles">
      ${Array.from({ length: TILES_SHOWN }, (_, i) => html`<span class="ob-tile" key=${i}><span class="sk-line" style=${{ width: widthOf(['62%', '48%', '71%'], i) }}><span class="sk"></span></span></span>`)}
    <//>
  `;
}

function Home({ nav }) {
  const c = useStore(campus);
  const residences = useMemo(() => residencesByName(c), [c]);
  const current = profile.get().home?.stops ?? [];
  const [stop, setStop] = useState(current[0] ?? '');
  const [walk, setWalk] = useState(String(profile.get().homeWalkMin ?? 5));
  const [picked, setPicked] = useState(() => residences.find((r) => r.stops[0] === current[0]) ?? null);
  const [mode, setMode] = useState(picked ? 'hall' : current.length ? 'off' : null);
  const [msg, setMsg] = useState('');
  const range = limit('homeWalkMin', { min: 0, max: 30 });
  const stopsMax = limit('homeStops', 3);
  const pick = (r) => {
    setPicked(r);
    setMode(r ? 'hall' : 'off');
    if (!r) return;
    setStop(r.stops[0]);
    setWalk(String(r.walkMin));
    setMsg(t("Stops for {0} added. The app won't direct you home when you're already there.", r.name));
  };
  const locate = () => {
    if (!navigator.geolocation) return setMsg(t('This browser cannot share its location.'));
    setMsg(t('Finding the nearest stop…'));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const s = stopsNear(coords.latitude, coords.longitude)[0].s;
        setStop(s.code);
        setMsg(t('Picked {0}. Change it if you use a different stop.', s.name));
      },
      (err) => setMsg(locationError(err)),
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  };
  const common = residences.filter((r) => r.common);
  const others = residences.filter((r) => !r.common);
  const tiles = others.slice(0, SHOWN);
  if (picked && !picked.common && !tiles.includes(picked)) tiles.push(picked);
  const chosen = mode === 'hall' && picked ? picked.code : mode;
  const first = common[0]?.code ?? tiles[0]?.code ?? 'more';
  const tabStop = (key) => (key === (chosen ?? first) ? 0 : -1);
  const tile = (r) =>
    html`<${Tile} key=${r.code} on=${mode === 'hall' && picked === r} tab=${tabStop(r.code)} onClick=${() => pick(r)}><strong>${r.name}</strong><//>`;
  const yours = mode === 'hall' && picked ? picked.stops : stop ? [stop] : [];
  return html`
    <${Heading} text=${t('Where your day starts')} sub=${t('Only your bus stops are saved.')} />
    ${
      c
        ? html`<div role="radiogroup" aria-label=${t('Where you live')} onKeyDown=${arrowKeys}>
      ${
        common.length > 0 &&
        html`<p class="eyebrow ob-label">${t('Most common')}</p>
        <div class="ob-tiles ob-common">${common.map(tile)}</div>
        <p class="eyebrow ob-label">${t('Elsewhere')}</p>`
      }
      <div class=${common.length ? 'ob-tiles ob-rest' : 'ob-tiles'}>
        ${tiles.map(tile)}
        <${Tile} on=${mode === 'more'} tab=${tabStop('more')} onClick=${() => setMode('more')}><strong>${t('All {0} halls and colleges', residences.length)}</strong><//>
        <${Tile} on=${mode === 'off'} tab=${tabStop('off')} onClick=${() => pick(null)}><strong>${t('Off campus')}</strong><span class="hint">${t('Choose your stop')}</span><//>
      </div>
    </div>`
        : html`<${ListAwaited} nav=${nav} />`
    }
    ${
      mode === 'more' &&
      html`<label for="ob-residence">${t('Where do you live?')}</label>
      <select id="ob-residence" value=${picked?.code ?? ''} onChange=${(e) => pick(residences.find((x) => x.code === e.currentTarget.value) ?? null)}>
        <option value="">${t('Choose')}</option>
        <${ResidenceOptions} residences=${residences} />
      </select>`
    }
    ${
      mode === 'off' &&
      html`<label for="ob-stop">${t('Home stop')}</label>
      <${StopSelect} id="ob-stop" aria-label=${t('Home stop')} value=${stop} onChange=${setStop} blank=${t('Choose a stop')} />
      <button type="button" class="link-btn locate" onClick=${locate}>${t('Pick the stop nearest me')}</button>`
    }
    <p class="hint" role="status">${msg}</p>
    ${
      yours.length > 0 &&
      html`<p class="eyebrow ob-label">${t('Your stops')}</p>
      <div class="ob-signs">${yours.map((code) => html`<${StopSign} code=${code} key=${code} />`)}</div>`
    }
    <label for="ob-walk">${t('Walk from home to that stop')}</label>
    <div class="row tight">
      <input id="ob-walk" type="number" min=${range.min} max=${range.max} step="1" aria-describedby="ob-walk-unit" value=${walk} onInput=${(e) => setWalk(e.currentTarget.value)} />
      <span id="ob-walk-unit">${t('minutes')}</span>
    </div>
    <p class="hint">${t('Used when the app does not have your location.')}</p>
    <${Actions}
      nav=${nav}
      onNext=${() =>
        saveSoon((x) => {
          const v = walk.trim() === '' ? NaN : Number(walk);
          if (mode === 'hall' && picked) x.home = { stops: [...picked.stops] };
          else if (stop) x.home = { stops: [stop, ...current.filter((code) => code !== stop)].slice(0, stopsMax) };
          if (Number.isInteger(v) && v >= range.min && v <= range.max) x.homeWalkMin = v;
        })}
    />
  `;
}

const Tile = ({ on, tab = -1, onClick, children }) => html`
  <button type="button" role="radio" aria-checked=${String(on)} tabindex=${tab} class=${on ? 'ob-tile on' : 'ob-tile'} onClick=${onClick}>${children}</button>
`;

function arrowKeys(e) {
  const k = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
  if (!k) return;
  const radios = [...e.currentTarget.querySelectorAll('[role="radio"]')];
  const i = radios.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault();
  const next = radios[(i + k + radios.length) % radios.length];
  next.click();
  next.focus();
}

function StopSign({ code }) {
  const c = useStore(campus);
  const s = c?.stops.find((x) => x.code === code);
  return html`
    <div class="stop-sign">
      <div class="plate"><span class="plate-name">${stopName(code)}</span></div>
      <div class="sign-services">
        ${(s?.services ?? []).map((svc) => {
          const color = c?.routes?.[svc]?.color ?? '#8a939c';
          return html`<span class="svc-tag" key=${svc} style=${`--svc:${color};--svc-ink:${inkOn(color)}`}>${svc}</span>`;
        })}
      </div>
    </div>
  `;
}

function Apps({ nav }) {
  const app = (href, title, text) => html`<a class="ob-app" href=${href}><strong>${title}</strong><span class="hint">${text}</span></a>`;
  return html`
    <${Heading} text=${t('Get the app')} />
    <div class="ob-apps">${app('/download/android', 'Android', t('App and home-screen widgets'))}${app('/download/mac', 'Mac', t('Menu bar app, Apple silicon'))}</div>
    <${Actions} nav=${nav} next=${t('Go to my account')} />
  `;
}
