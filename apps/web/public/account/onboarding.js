import { IN_OUT, arriving, ghostOf, leaving, move, moveEach, whenStill } from '../assets/motion.js';
import {
  Skeleton,
  announce,
  html,
  reducedMotion,
  store,
  widthOf,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useStore,
} from '../assets/ui.js';
import { dropTiming, inkOn, startTiming, t } from './dom.js';
import {
  campus,
  homeWithStop,
  pendingText,
  pendingVenues,
  limit,
  loadCampus,
  profile,
  ResidenceOptions,
  residenceFor,
  residencesByName,
  notSavedText,
  saveNow,
  saveSoon,
  sendKept,
  stopName,
  toast,
} from './profile.js';
import { ImportReview, isBusy, newImporter } from './importing.js';

const EXIT_MS = 200;
const DOUBLE_TAP_MS = 300;
const SAVE_SHOWS_MS = 1_000;
const LEAVE_SHOWS_MS = 150;
const WAIT_SHOWS_MS = 3_000;
const UNWIND_MS = 500;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

const STEPS = [Home, TimetableStep, Apps];

const stepInHistory = () => history.state?.setupStep ?? 0;
const setupDepth = () => stepInHistory() + (history.state?.setupFirst ? 1 : 0);
const pushStep = (step) => history.pushState({ ...history.state, setupStep: step }, '');
let unwinding = null;
export function dropSteps() {
  const steps = setupDepth();
  if (!steps) return;
  if (!unwinding) {
    unwinding = new Promise((done) => window.addEventListener('popstate', done, { once: true })).then(() => (unwinding = null));
    history.go(-steps);
  }
  return Promise.race([unwinding, pause(UNWIND_MS)]);
}

let isOver = true;
window.addEventListener('popstate', () => isOver && dropSteps());
window.addEventListener('pageshow', (e) => e.persisted && isOver && setupDepth() && location.reload());

const shown = (err) => Object.assign(err, { shown: true });
const notImported = (text, isSaid) => Object.assign(new Error(text), { shown: isSaid || !text });
const quietly = (work) => work.catch((err) => err.shown || toast(err.message, { error: true }));

const lookOf = (button) => {
  const { backgroundColor, color, borderTopColor } = getComputedStyle(button);
  return { backgroundColor, color, borderColor: borderTopColor };
};

const blocksOf = (page) => [...page.children].filter((el) => !el.matches('.ob-actions') && el.offsetHeight > 0);

function setupArrives(section) {
  const line = section.querySelector('.ob-line');
  const page = section.querySelector('.ob-page');
  const fade = { opacity: [0, 1] };
  move(line, { transform: ['scaleX(0)', 'none'] }, { lasts: 460, starts: 180, pseudo: '::before' });
  const [first, ...rest] = line.querySelectorAll('.ob-stop');
  move(line.querySelector('.ob-marker'), arriving(0, 0, 0.6), { lasts: 260, starts: 180, pseudo: '::before' });
  move(first, fade, { lasts: 100, starts: 400 });
  moveEach(rest, arriving(0, 0, 0.6), { lasts: 260, starts: 300, gap: 80 });
  moveEach(line.querySelectorAll('.ob-name'), fade, { lasts: 220, starts: 220, gap: 80 });
  move(section.querySelector('.ob-top .link-btn'), fade, { lasts: 220, starts: 320 });
  moveEach(blocksOf(page), arriving(56), { lasts: 420, starts: 270, gap: 45 });
  move(page.querySelector('.ob-actions'), arriving(0, 24), { lasts: 380, starts: 320 });
}

export function welcomeLeaves() {
  const shown = document.querySelector('.welcome');
  if (!shown?.animate) return;
  const box = shown.getBoundingClientRect();
  const ghost = ghostOf(shown);
  ghost.classList.add('welcome-ghost');
  Object.assign(ghost.style, { top: `${box.top + window.scrollY}px`, left: `${box.left + window.scrollX}px`, width: `${box.width}px` });
  document.body.append(ghost);
  const [accent, ...stripes] = ghost.querySelectorAll('.livery path');
  const played = [
    ...moveEach(
      [...stripes, accent],
      { transform: ['none', 'translate(-420px, 105px)'] },
      { lasts: 360, gap: 12, curve: IN_OUT, keeps: 'both' },
    ),
    move(ghost.querySelector('.welcome-step'), leaving(-48), { lasts: 200, keeps: 'both' }),
  ];
  if (played.some(Boolean)) whenStill(played).then(() => ghost.remove());
  else ghost.remove();
}

function stepLeaves(page, d, losesBack) {
  if (!page?.animate || reducedMotion()) return;
  const box = page.getBoundingClientRect();
  const barTop = page.querySelector('.ob-actions').getBoundingClientRect().top;
  const ghost = ghostOf(page);
  ghost.classList.add('ob-ghost');
  Object.assign(ghost.style, {
    top: `${box.top}px`,
    left: `${box.left + window.scrollX}px`,
    width: `${box.width}px`,
    height: `${Math.min(box.bottom, window.innerHeight) - box.top}px`,
  });
  const actions = ghost.querySelector('.ob-actions');
  actions.style.top = `${barTop - box.top}px`;
  const back = losesBack ? actions?.querySelector('.ob-back') : null;
  for (const el of actions?.children ?? []) if (el !== back) el.style.visibility = 'hidden';
  document.body.append(ghost);
  const blocks = [...ghost.children].filter((el) => el !== actions);
  const played = [
    ...moveEach(blocks, leaving(-48 * d), { lasts: 170, keeps: 'both' }),
    move(back, leaving(-12), { lasts: 260, keeps: 'both' }),
  ];
  whenStill(played).then(() => ghost.remove());
}

function buttonsOf(page) {
  const actions = page.querySelector('.ob-actions');
  const next = actions.querySelector('.ob-next');
  return { top: actions.getBoundingClientRect().top, left: next.getBoundingClientRect().left, look: lookOf(next) };
}

function stepArrives(page, { d, buttons, hadBack }) {
  const actions = page.querySelector('.ob-actions');
  const next = actions.querySelector('.ob-next');
  const now = buttonsOf(page);
  moveEach(blocksOf(page), arriving(72 * d), { lasts: 400, starts: 50, gap: 45 });
  const risen = buttons.top - now.top;
  if (risen) move(actions, { transform: [`translateY(${risen}px)`, 'none'] }, { lasts: 380, curve: IN_OUT });
  const widened = buttons.left - now.left;
  if (widened) move(next, { marginLeft: [`${widened}px`, '0px'] }, { lasts: 260 });
  const looks = Object.keys(now.look).filter((key) => now.look[key] !== buttons.look[key]);
  if (looks.length)
    move(next, Object.fromEntries(looks.map((key) => [key, [buttons.look[key], now.look[key]]])), { lasts: 200, curve: 'ease' });
  if (!hadBack) move(actions.querySelector('.ob-back'), arriving(-12), { lasts: 260 });
}

export function Onboarding({
  pages,
  onDone,
  draft,
  onBack,
  account = { status: 'ready' },
  ready = async () => {},
  arriving: fromWelcome = false,
}) {
  const [step, setStep] = useState({ n: 0, dir: 1 });
  const [leaving, setLeaving] = useState(false);
  const [startedBy, setStartedBy] = useState(null);
  const [isSlow, setSlow] = useState(false);
  const [needing, setNeeding] = useState(0);
  const [isLong, setLong] = useState(false);
  const ending = useRef(false);
  const pressed = useRef(null);
  const pendingWalk = useRef(null);
  const page = useRef(null);
  const section = useRef(null);
  const stepped = useRef(null);
  const justStepped = useRef(false);
  const justArrived = useRef(fromWelcome);
  const holding = useRef(null);
  const said = useRef(null);
  const [plans] = useState(() => (draft ? (draft.plan ??= store(planSaved())) : store(planSaved())));
  const plan = useStore(plans);
  const { n } = step;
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
    pressed.current = document.activeElement;
    plan.importer.cancel();
    startTiming('onboarding_first_card');
    setStartedBy(button);
    try {
      const saved = await plan.importer.settled();
      if (saved && !saved.isSaved) throw notImported(saved.error, stepInHistory() === shownStep.current);
      await waitForAccount();
    } catch (err) {
      dropTiming('onboarding_first_card');
      ending.current = false;
      setStartedBy(null);
      showStepInHistory();
      throw err;
    }
    const walk = pendingWalk.current?.();
    const save = saveNow((x) => {
      walk?.(x);
      x.seen = [...new Set([...(x.seen ?? []), 'onboarding'])];
    }).then(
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
      setSlow(true);
      setLeaving(false);
      failed = await save;
      await leave();
    }
    await dropSteps();
    isOver = true;
    window.scrollTo({ top: 0 });
    onDone(failed && notSavedText(failed));
  };

  const saveHomeOnBack = () => {
    const walk = draft && pendingWalk.current?.();
    if (walk) saveSoon(walk);
    else sendKept();
  };

  const go = (to, d) => {
    if (d < 0) saveHomeOnBack();
    stepped.current = { d, buttons: buttonsOf(page.current), hadBack: Boolean(onBack) || shownStep.current > 0 };
    stepLeaves(page.current, d, !onBack && to === 0);
    justStepped.current = true;
    clearTimeout(holding.current);
    holding.current = setTimeout(() => (justStepped.current = false), DOUBLE_TAP_MS);
    setStep({ n: to, dir: d });
  };

  const showStepInHistory = () => {
    const to = stepInHistory();
    if (ending.current) return;
    if (onBack && !history.state?.setupFirst) {
      saveHomeOnBack();
      return onBack();
    }
    if (to === shownStep.current) return;
    if (to > shownStep.current) history.go(shownStep.current - to);
    else go(to, -1);
  };
  const onPop = useRef(null);
  onPop.current = showStepInHistory;

  const goBack = () => {
    if (justStepped.current || ending.current) return;
    if (n === 0) return history.back();
    const isOnEntry = stepInHistory() === n;
    go(n - 1, -1);
    if (isOnEntry) history.back();
  };

  const nav = {
    pages,
    pendingWalk,
    next: async (work) => {
      if (work) await work();
      else sendKept();
      if (ending.current || !nav.isShown()) return;
      if (n + 1 >= STEPS.length) return finish('last');
      pushStep(n + 1);
      go(n + 1, 1);
    },
    isShown: () => Boolean(page.current) && shownStep.current === n,
    back: n > 0 || onBack ? goBack : null,
    draft,
    isSecondTap: () => justStepped.current,
    haveAccount,
    waitForAccount,
    saysWait,
    said,
    plan,
    changePlan: (change) => plans.set((was) => ({ ...was, ...change })),
    isStarting: startedBy === 'last',
    saysStarting: isSlow && startedBy === 'last',
    trouble:
      account.status === 'failed' &&
      html`<div class="ob-trouble" role="alert"><p class="form-error">${t("Couldn't start. {0}", account.reason)}</p><button type="button" class="btn small ghost" onClick=${() => quietly(waitForAccount())}>${t('Try again')}</button></div>`,
  };

  useLayoutEffect(() => {
    if (onBack) history.pushState({ ...history.state, setupFirst: true, setupStep: 0 }, '');
    if (fromWelcome) setupArrives(section.current);
    setTimeout(() => (justArrived.current = false), DOUBLE_TAP_MS);
  }, []);

  useLayoutEffect(() => {
    const popped = () => onPop.current();
    isOver = false;
    const restored = history.scrollRestoration;
    history.scrollRestoration = 'manual';
    window.addEventListener('popstate', popped);
    return () => {
      window.removeEventListener('popstate', popped);
      history.scrollRestoration = restored;
      isOver = true;
      dropSteps();
    };
  }, []);

  useLayoutEffect(() => {
    const from = stepped.current;
    stepped.current = null;
    window.scrollTo({ top: 0 });
    if (from && page.current) stepArrives(page.current, from);
  }, [n]);

  useEffect(() => {
    page.current?.querySelector('h1')?.focus({ preventScroll: true });
  }, [n]);

  useLayoutEffect(() => {
    if (startedBy || plan.importer.state.get().preview || document.activeElement !== document.body) return;
    pressed.current?.focus({ preventScroll: true });
  }, [startedBy]);

  useLayoutEffect(() => {
    if (!startedBy) return setSlow(false);
    if (leaving) return;
    const timer = setTimeout(setSlow, LEAVE_SHOWS_MS, true);
    return () => clearTimeout(timer);
  }, [startedBy, leaving]);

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
  const offersSkip = n + 1 < STEPS.length || startedBy === 'skip';
  return html`
    <section ref=${section} class=${`onboard${leaving ? ' leaving' : ''}${isSlow ? ' starting' : ''}`} aria-busy=${startedBy ? 'true' : undefined} onClickCapture=${(e) => justArrived.current && e.stopPropagation()}>
      <div class="ob-top">
        <${StepLine} n=${n} />
        <button type="button" class=${`link-btn${startedBy === 'skip' ? ' is-starting' : ''}${offersSkip ? '' : ' is-spare'}`} disabled=${Boolean(startedBy) || !offersSkip} onClick=${() => quietly(finish('skip'))}>${isSlow && startedBy === 'skip' ? t('Starting…') : t('Skip setup')}</button>
      </div>
      <p class="ob-wait hint" role="status" hidden=${!saysWhy}>${saysWhy ? t('Still starting…') : ''}</p>
      <div class="ob-page" ref=${page} inert=${Boolean(startedBy)}>
        <${Step} key=${n} nav=${nav} />
      </div>
    </section>
  `;
}

const STOPS = () => [t('Your stop'), t('Classes'), t('Apps')];

function StepLine({ n }) {
  const stops = STOPS();
  return html`
    <ol class="ob-line" style=${{ '--done': n / (stops.length - 1), '--at': n }} aria-label=${t('Step {0} of {1}', n + 1, stops.length)}>
      ${stops.map((label, i) => html`<li key=${i} class=${i < n ? 'passed' : i === n ? 'here' : ''} aria-current=${i === n ? 'step' : undefined}><span class="ob-stop"></span><span class="ob-name">${label}</span></li>`)}
      <li class="ob-marker" aria-hidden="true"></li>
    </ol>
  `;
}

function Heading({ text, sub }) {
  return html`<h1 tabindex="-1">${text}</h1>${sub && html`<p class="ob-sub">${sub}</p>`}`;
}

function Actions({ nav, next = t('Continue'), isLater = false, onNext, onImport, isImporting = false, button = null }) {
  const [busy, setBusy] = useState(false);
  const label = useRef(null);
  useLayoutEffect(() => {
    if (nav.said.current !== null && nav.said.current !== next) move(label.current, { opacity: [0, 1] }, { lasts: 200, curve: 'ease' });
    nav.said.current = next;
  }, [next]);
  return html`
    ${nav.trouble}
    <div class="ob-actions">
      ${nav.back && html`<button type="button" class="link-btn ob-back" onClick=${nav.back}>${t('Back')}</button>`}
      <button
        type="button"
        ref=${button}
        class=${`btn ob-next ${isLater ? 'ghost' : 'accent'}${nav.isStarting ? ' is-starting' : ''}`}
        disabled=${busy || isImporting}
        onClick=${async (e) => {
          if (nav.isSecondTap() || e.detail > 1) return;
          if (onImport) return onImport();
          setBusy(true);
          try {
            await nav.next(onNext);
          } catch (err) {
            setBusy(false);
            if (!err.shown) toast(err.message, { error: true });
          }
        }}
      ><span ref=${label}>${nav.saysStarting ? t('Starting…') : next}</span></button>
    </div>
  `;
}

function planSaved() {
  const { share } = profile.get() ?? {};
  return { share: share ?? '', imported: share || null, notes: [], importer: newImporter() };
}

function TimetableStep({ nav }) {
  const { trips = [], manual = [] } = useStore(profile);
  const { plan, changePlan } = nav;
  const { HowToCopy, LinkField } = nav.pages;
  const { share, imported, importer, failed = '' } = plan;
  const { step, preview } = useStore(importer.state);
  const isImporting = isBusy(step);
  const [hint, setHint] = useState('');
  const box = useRef(null);
  const button = useRef(null);
  const wasAsked = useRef(false);
  useLayoutEffect(importer.enter, []);
  useEffect(() => {
    if (wasAsked.current && !preview && document.activeElement === document.body) button.current.focus();
    wasAsked.current = Boolean(preview);
  }, [preview]);
  const typed = share.trim();
  const isReady = imported !== null && typed === imported;

  const say = (text, isError = false) => {
    setHint(isError ? '' : text);
    changePlan({ failed: isError ? text : '' });
  };
  const change = (text) => {
    importer.cancel();
    changePlan({ share: text });
    say('');
  };
  const finishImport = async (work) => {
    say('');
    try {
      const done = await work;
      if (!done) return;
      const { link, notes, profile: doc } = done;
      const left = pendingVenues(doc).length;
      const text = [done.text, ...notes, left ? pendingText(left) : ''].join(' ').trim();
      changePlan({ share: link, imported: link, notes });
      if (!nav.isShown()) return toast(text);
      announce(text);
    } catch (err) {
      if (err.shown) return;
      say(err.message, true);
      if (err.isAway) toast(err.message, { error: true });
    }
  };
  const runImport = (link) => {
    if (!link || link === imported) return;
    if (box.current === document.activeElement) box.current.parentNode.focus();
    finishImport(importer.start(link, nav.waitForAccount));
  };
  const take = (link) => {
    change(link);
    runImport(link);
  };
  const pending = typed && !isReady && !failed;
  const next = isImporting ? t('Importing…') : pending ? t('Import') : isReady ? t('Continue') : t("I'll do this later");
  return html`
    <${Heading} text=${t('Your timetable')} sub=${t('Paste your NUSMods share link.')} />
    <${LinkField}
      id="ob-share"
      inSetup=${!failed}
      value=${share}
      box=${box}
      canImport=${typed !== '' && !isReady}
      isImporting=${isImporting}
      isSaving=${step === 'saving'}
      onText=${change}
      onLink=${take}
      onImport=${() => runImport(typed)}
      onSay=${say}
    />
    <p class=${failed ? 'form-error' : 'hint'} role="status">${failed || hint}</p>
    ${
      isReady
        ? html`<${Saved} plan=${plan} />
    <${Week} classes=${[...trips, ...manual]} pages=${nav.pages} />`
        : html`<${HowToCopy} />`
    }
    <${ImportReview} importer=${importer} onConfirm=${() => finishImport(importer.confirm())} />
    <${Actions} nav=${nav} next=${next} isLater=${!isReady && !pending} isImporting=${isImporting} button=${button} onImport=${pending && (() => runImport(typed))} />
  `;
}

function Saved({ plan }) {
  const left = pendingVenues(useStore(profile)).length;
  if (plan.imported === null) return null;
  return html`
    <div class="ob-saved">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="m8 12.3 2.7 2.7L16 9.5" /></svg>
      <div>
        <strong>${t('Timetable saved')}</strong>
        ${left > 0 && html`<p class="ob-left">${pendingText(left)}</p><p>${t('You can choose stops later in Settings → Timetable.')}</p>`}
        ${plan.notes.map((note) => html`<p class="ob-note" key=${note}>${note}</p>`)}
      </div>
    </div>
  `;
}

const ROW_GAP_MS = 45;
const fromMonday = (day) => (day + 6) % 7;

function Week({ classes, pages: { DAYS, clockMin } }) {
  useStore(campus);
  const rows = [...classes].sort((a, b) => fromMonday(a.day) - fromMonday(b.day) || a.arriveByMin - b.arriveByMin);
  return html`
    <ul class="ob-week">
      ${rows.map(
        (
          c,
          i,
        ) => html`<li key=${i} class=${rows[i - 1]?.day === c.day ? 'same-day' : ''} style=${{ animationDelay: `${i * ROW_GAP_MS}ms` }}>
          <span class="ob-day">${DAYS[c.day]}</span>
          <span class="ob-at">${clockMin(c.arriveByMin)}</span>
          <span class="ob-what"><span class="ob-class"><strong>${c.label}</strong>${c.venue && !c.label.includes(c.venue) && html`<span class="hint">${c.venue}</span>`}</span>
          <span class="ob-chip">${stopName(c.to)}</span></span>
        </li>`,
      )}
    </ul>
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
  const { HomeStopField, NearestStop, QUIET, dropLookup, locateStop, useOneColumn } = nav.pages;
  const c = useStore(campus);
  const residences = useMemo(() => residencesByName(c), [c]);
  const home = profile.get().home;
  const current = home?.stops ?? [];
  const previous = nav.draft?.home;
  const [stop, setStop] = useState(previous?.stop ?? current[0] ?? '');
  const [walk, setWalk] = useState(previous?.walk ?? String(profile.get().homeWalkMin ?? 5));
  const [picked, setPicked] = useState(() => (previous ? previous.picked : residenceFor(home)));
  const [mode, setMode] = useState(previous ? previous.mode : picked ? 'hall' : current.length ? 'off' : null);
  const [pickedHere, setPickedHere] = useState(previous?.pickedHere ?? false);
  const [walkGiven] = useState(() => previous?.walkGiven ?? { now: walk });
  useLayoutEffect(() => {
    if (nav.draft) nav.draft.home = { stop, walk, walkGiven, picked, pickedHere, mode };
  }, [stop, walk, picked, pickedHere, mode]);
  const picker = useRef(null);
  const walkBox = useRef(null);
  const firstMode = useRef(mode);
  useEffect(() => {
    if (mode === firstMode.current) return;
    firstMode.current = null;
    picker.current?.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
  }, [mode]);
  const [msg, setMsg] = useState('');
  const [said, setSaid] = useState(QUIET);
  const openSearch = useRef(null);
  const range = limit('homeWalkMin', { min: 0, max: 30 });
  const pick = (r) => {
    dropLookup();
    setSaid(QUIET);
    setPickedHere(true);
    setPicked(r);
    setMode(r ? 'hall' : 'off');
    if (!r) {
      if (picked) saveStop(stop);
      return setMsg('');
    }
    setStop(r.stops[0]);
    setWalk(String(r.walkMin));
    walkGiven.now = String(r.walkMin);
    saveSoon((x) => {
      x.home = { stops: [...r.stops], residence: r.code };
      x.homeWalkMin = r.walkMin;
    });
    setMsg(t("Stops for {0} added. The app won't direct you home when you're already there.", r.name));
  };
  const isHere = useRef(true);
  useEffect(() => () => void (isHere.current = false), []);
  const saveStop = (code) => {
    const walkToo = nav.pendingWalk.current?.();
    saveSoon((x) => {
      x.home = code ? homeWithStop(x.home, code) : null;
      walkToo?.(x);
    });
  };
  const chooseStop = (code) => {
    if (!isHere.current) return;
    setStop(code);
    saveStop(code);
  };
  const locate = () => locateStop(setSaid, chooseStop);
  const pickStop = (code) => {
    dropLookup();
    setSaid(QUIET);
    chooseStop(code);
  };
  const common = residences.filter((r) => r.common);
  const others = residences.filter((r) => !r.common);
  const walkOf = (r) => t('{0} min walk', r.walkMin);
  const [box, isOne] = useOneColumn([
    {
      of: 'strong',
      lines: 3,
      rows: [...residences.map((r) => r.name), t('All {0} halls and colleges', residences.length)].map((x) => [x]),
    },
    { of: '.hint', lines: 2, rows: residences.map((r) => [`${stopName(r.stops[0])} · `, walkOf(r)]) },
  ]);
  const tiles = isOne ? [] : others.slice(0, SHOWN);
  if (picked && !picked.common && !tiles.includes(picked)) tiles.push(picked);
  const chosen = mode === 'hall' && picked ? picked.code : mode;
  const first = common[0]?.code ?? tiles[0]?.code ?? 'more';
  const tabStop = (key) => (key === (chosen ?? first) ? 0 : -1);
  const tile = (r) =>
    html`<${Tile} key=${r.code} on=${mode === 'hall' && picked === r} tab=${tabStop(r.code)} onClick=${() => pick(r)}><strong>${r.name}</strong><span class="hint">${`${stopName(r.stops[0])} · `}<span class="ob-walk">${walkOf(r)}</span></span><//>`;
  const asSaved = picked && !pickedHere && [...picked.stops].sort().join() === [...current].sort().join();
  const pickedStops = asSaved ? current : picked?.stops;
  const yours = picked ? pickedStops : stop ? [stop] : [];
  const [signs, isOneSign] = useOneColumn([{ of: '.plate-name', lines: 3, rows: yours.map((code) => [stopName(code)]) }]);
  const takeWalk = () => {
    const v = walk.trim() === '' ? NaN : Number(walk);
    if (walk === walkGiven.now || !(Number.isInteger(v) && v >= range.min && v <= range.max)) return null;
    walkGiven.now = walk;
    return (x) => void (x.homeWalkMin = v);
  };
  const saveWalk = () => {
    if (walk.trim() === '' || !walkBox.current.validity.valid)
      throw new Error(t('Enter the walk as a whole number from {0} to {1}.', range.min, range.max));
    const change = takeWalk();
    if (change) saveSoon(change);
    else sendKept();
  };
  useLayoutEffect(() => {
    nav.pendingWalk.current = takeWalk;
    return () => {
      nav.pendingWalk.current = null;
    };
  });
  return html`
    <${Heading} text=${t('Where do you live?')} />
    <div>${
      c
        ? html`<div role="radiogroup" ref=${box} class=${isOne ? 'ob-choices one' : 'ob-choices'} aria-label=${t('Where you live')} onKeyDown=${arrowKeys}>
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
    }</div>
    ${
      mode === 'more' &&
      html`<label for="ob-residence" ref=${picker}>${t('Residence')}</label>
      <select id="ob-residence" value=${picked?.code ?? ''} onChange=${(e) => pick(residences.find((x) => x.code === e.currentTarget.value) ?? null)}>
        <option value="">${t('Choose')}</option>
        <${ResidenceOptions} residences=${residences} />
      </select>`
    }
    ${
      mode === 'off' &&
      html`<label for="ob-stop" ref=${picker}>${t('Home stop')}</label>
      <${HomeStopField} id="ob-stop" label=${t('Home stop')} value=${stop} onPick=${pickStop} opener=${openSearch} />
      <div class="ob-nearest"><${NearestStop} said=${said} locate=${locate} openSearch=${openSearch} /></div>`
    }
    <p class="hint" role="status">${msg}</p>
    ${
      yours.length > 0 &&
      html`<p class="eyebrow ob-label">${t('Your stops')}</p>
      <div class=${isOneSign ? 'ob-signs one' : 'ob-signs'} ref=${signs}>${yours.map((code) => html`<${StopSign} code=${code} key=${code} />`)}</div>`
    }
    <label for="ob-walk">${t('Walk from home to that stop')}</label>
    <div class="row tight">
      <input id="ob-walk" ref=${walkBox} type="number" min=${range.min} max=${range.max} step="1" aria-describedby="ob-walk-unit" value=${walk} onInput=${(e) => setWalk(e.currentTarget.value)} />
      <span id="ob-walk-unit">${t('minutes')}</span>
    </div>
    <p class="hint">${t("Used when your location isn't available, and as the shortest walk to your stop when you're in your residence.")}</p>
    <${Actions} nav=${nav} onNext=${saveWalk} />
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
    <${Saved} plan=${nav.plan} />
    <${Actions} nav=${nav} next=${t('Start using terminus')} />
  `;
}
