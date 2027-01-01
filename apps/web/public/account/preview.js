import { Icon, announce, focusSoon, html, store, useEffect, useId, useInterval, useRef, useState, useStore } from '../assets/ui.js';
import { api, holdAccount, hour12, sentences, serverNow, t } from './dom.js';
import { isSending, rowOf, told } from './choice.js';
import { fromEarlierDay, goesOldAt, isStale, midnightAfter, walkOverAt } from './freshness.js';
import { toast } from './profile.js';
import { Badge, Journey, JourneySkeleton, PIN, StepSkeleton, WalkButton, named, spokenJourney, startsAt, walkText } from './journey.js';
import { Celestial, Horizon, NightSky } from './sky.js';

export const showsTiming = (a) =>
  Boolean(a.timing?.text) && !a.card?.ride && !a.detail?.toLowerCase().includes(a.timing.text.toLowerCase());

const LIST_OLD_MS = 15 * 60_000;

export function todayOld(listAt, now, next) {
  if (listAt === null || now - listAt >= LIST_OLD_MS) return true;
  if (next === null || !isStale(next, now)) return false;
  const cardOldAt = goesOldAt(next);
  return cardOldAt === null || listAt < cardOldAt;
}

export function todayTurnsAt(listAt, now, next) {
  const ahead = [listAt === null ? null : listAt + LIST_OLD_MS, goesOldAt(next)].filter((at) => at !== null && at > now);
  return ahead.length ? Math.min(...ahead) : null;
}

const SHORTEST_WAIT_MS = 50;
const LONGEST_WAIT_MS = 2 ** 31 - 1;
const waitUntil = (at) => Math.min(LONGEST_WAIT_MS, Math.max(0, at - serverNow()) + SHORTEST_WAIT_MS);

export function useRedrawAt(at) {
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!Number.isFinite(at)) return;
    let timer;
    const wait = () => {
      timer = setTimeout(() => (serverNow() < at ? wait() : redraw((n) => n + 1)), waitUntil(at));
    };
    wait();
    return () => clearTimeout(timer);
  }, [at]);
}

export const leaveHead = (a) => (a.card.phase !== 'waiting' && serverNow() >= Date.parse(a.leave.at) ? t('Leave now') : a.card.leaveBy);

export const leaveText = (a) => [leaveHead(a), a.card.leaveVia].filter(Boolean).join(' · ');

function useNowEvery(ms) {
  const [now, setNow] = useState(serverNow());
  useInterval(() => setNow(serverNow()), ms);
  return now;
}

function Countdown({ at }) {
  const now = useNowEvery(1_000);
  const left = Math.floor((Date.parse(at) - now) / 1000);
  const text =
    left > 60
      ? t('Leaves in {0} min {1} s', Math.floor(left / 60), left % 60)
      : left > 0
        ? t('Leaves in {0} s', left)
        : t('Left {0} min ago', Math.max(1, Math.ceil(-left / 60)));
  return html`<div class=${left > 0 ? 'countdown' : 'countdown gone'}>${text}</div>`;
}

export function Say({ text }) {
  const mark = useRef(null);
  useEffect(() => {
    if (document.hidden || mark.current?.parentElement?.closest('[hidden]')) return;
    announce(text);
  }, [text]);
  return html`<span hidden ref=${mark}></span>`;
}

function spoken(a, now) {
  const c = a.card;
  if (isStale(a)) return null;
  if (a.mode === 'rest' || a.mode === 'free' || a.arrived)
    return sentences([c?.choose ? `${c.heading} ${a.label}` : a.label, c?.upcoming ? `${c.upcoming.when} ${c.upcoming.title}` : a.detail]);
  if (c?.journey) return spokenJourney(a, now);
  if (c?.kind === 'class') {
    const head = c.phase !== 'waiting' && now >= Date.parse(a.leave.at) ? t('Leave now') : c.leaveBy;
    return sentences([`${a.dest.label} · ${startsAt(a)}`, head, c.catch, c.late ? c.arrive : null]);
  }
  return sentences([a.card?.title ?? a.label, a.detail]);
}

function SayCard({ a }) {
  return html`<${Say} text=${spoken(a, useNowEvery(5_000))} />`;
}

export const signal = (body) => api(`/api/me/signal${hour12() ? '?h12=1' : ''}`, { method: 'POST', body });

function LeaveBy({ a, late }) {
  const now = useNowEvery(1_000);
  const left = a.card.phase === 'waiting' ? 0 : Math.floor((Date.parse(a.leave.at) - now) / 1000);
  return html`
    <h2 class=${`big${late}`}>${leaveHead(a)}</h2>
    ${left > 0 && html`<div class="countdown">${left >= 120 ? t('in {0} min', Math.round(left / 60)) : left >= 60 ? t('in {0} min {1} s', Math.floor(left / 60), left % 60) : t('in {0} s', left)}</div>`}
  `;
}

function ClassPlan({ a }) {
  const c = a.card;
  const late = c.late ? ' late' : '';
  return html`
    <div class="where">${`${a.dest.label} · ${startsAt(a)}`}</div>
    <${LeaveBy} a=${a} late=${late} />
    <div class=${`catch${late}`}>${c.catch}</div>
    ${c.arrive && html`<div class=${`arrive${late}`}>${c.arrive}</div>`}
    ${c.estimate && html`<div class="small-print">${c.estimate}</div>`}
  `;
}

function Phase({ a }) {
  const c = a.card ?? {};
  return html`
    ${c.notice && html`<div class="notice">${c.notice}</div>`}
    ${c.phaseText && html`<div class="phase">${c.phaseText}</div>`}
    ${c.ride && html`<${Ride} ride=${c.ride} />`}
    ${c.warning && html`<div class="warning">${c.warning}</div>`}
  `;
}

function Ride({ ride }) {
  const [now, setNow] = useState(serverNow());
  const board = Date.parse(ride.board);
  const arrive = Date.parse(ride.arrive);
  useEffect(() => {
    if (serverNow() >= arrive) return;
    const timer = setInterval(() => {
      const at = serverNow();
      setNow(at);
      if (at >= arrive) clearInterval(timer);
    }, 5_000);
    return () => clearInterval(timer);
  }, [ride.board, ride.arrive]);
  const hops = ride.stops.length - 1;
  const done = Math.min(1, Math.max(0, (now - board) / Math.max(1, arrive - board)));
  const passed = Math.floor(done * hops);
  const next = ride.stops[passed + 1]?.name;
  const left = Math.max(0, hops - passed);
  const off = ride.stops[hops].name;
  const text =
    !next || left === 0
      ? t('Getting off at {0}', off)
      : left === 1
        ? t('Next: {0}, where you get off', off)
        : t('Next: {0} · {1} stops to go', next, left);
  return html`
    <div class="ride-progress">
      <progress max="100" value=${Math.round(done * 100)} aria-label=${t('Ride progress')}></progress>
      <div class="detail">${text}</div>
      ${ride.change && html`<div class="detail">${ride.change.text}</div>`}
    </div>
  `;
}

async function sayFailed(work) {
  const isStillHere = holdAccount();
  try {
    await work();
  } catch (err) {
    if (!err.isOtherAccount && isStillHere()) toast(err.message, { error: true });
  }
}

export function Busy({ onClick, class: cls, children, disabled = false, ...props }) {
  const [busy, setBusy] = useState(false);
  return html`
    <button
      type="button"
      class=${cls}
      disabled=${busy || disabled}
      onClick=${async () => {
        setBusy(true);
        await sayFailed(onClick);
        setBusy(false);
      }}
      ...${props}
    >${children}</button>
  `;
}

const SKIPS = new Set(['skipped', 'away']);
const endOf = (x) => (x.until ? Date.parse(x.until) : Infinity);
const actionsOf = (a) => (fromEarlierDay(a) ? [] : (a.card?.actions ?? []).filter((x) => serverNow() < endOf(x)));
export const undoEnds = (a) => a?.card?.actions?.find((x) => x.id === 'reset')?.until ?? null;
export function hasNoUndoFor(a, trip, until) {
  const actions = a?.card?.actions;
  if (!actions) return false;
  const isBack = actions.some((x) => x.id === 'skipped' && x.trip === trip);
  return isBack || !actions.some((x) => x.id === 'reset') || Date.parse(undoEnds(a)) < Date.parse(until);
}
const MENU_GAP = 8;
const MENU_ROOM = 140;

function openMenuAt(menu, button) {
  const r = button.getBoundingClientRect();
  const { clientWidth, clientHeight } = document.documentElement;
  const isAbove = r.top > MENU_ROOM;
  const isTrailing = (r.left + r.right) / 2 > clientWidth / 2;
  menu.style.top = isAbove ? 'auto' : `${r.bottom + MENU_GAP}px`;
  menu.style.bottom = isAbove ? `${clientHeight - r.top + MENU_GAP}px` : 'auto';
  menu.style.left = isTrailing ? 'auto' : `${r.left}px`;
  menu.style.right = isTrailing ? `${clientWidth - r.right}px` : 'auto';
}

const chevron = html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>`;

function SkipMenu({ skips, press }) {
  const id = `skip-${useId()}`;
  const button = useRef(null);
  const menu = useRef(null);
  const [busy, setBusy] = useState(false);
  const choose = async (x) => {
    menu.current.hidePopover();
    setBusy(true);
    await sayFailed(() => press(x));
    setBusy(false);
  };
  useEffect(() => {
    const el = menu.current;
    const place = () => openMenuAt(el, button.current);
    const follow = (isOpen) => {
      const change = isOpen ? 'addEventListener' : 'removeEventListener';
      window[change]('scroll', place, { passive: true });
      window[change]('resize', place);
    };
    const toggled = (e) => {
      const isOpen = e.newState === 'open';
      if (isOpen) place();
      follow(isOpen);
    };
    el.addEventListener('beforetoggle', toggled);
    return () => {
      follow(false);
      el.removeEventListener('beforetoggle', toggled);
    };
  }, []);
  return html`
    <button type="button" class="btn small ghost skip" popovertarget=${id} disabled=${busy} ref=${button}>${skips[0].label}${chevron}</button>
    <div class="skip-menu" id=${id} popover="auto" ref=${menu}>
      ${skips.map((x) => html`<button type="button" key=${x.id} disabled=${busy} onClick=${() => choose(x)}>${x.label}</button>`)}
    </div>
  `;
}

function Skips({ a, onSend, onChoice }) {
  useRedrawAt(midnightAfter(serverNow()));
  const skips = actionsOf(a).filter((x) => SKIPS.has(x.id));
  const press = async (x) => (fromEarlierDay(a) ? onChoice?.() : onSend(signal({ kind: x.id, trip: x.trip }), x));
  if (skips.length > 1 && typeof HTMLElement.prototype.showPopover === 'function')
    return html`<${SkipMenu} skips=${skips} press=${press} />`;
  return skips.map((x) => html`<${Busy} key=${x.id} class="btn small ghost" onClick=${() => press(x)}>${x.label}<//>`);
}

function Actions({ a, onSend, onChoice, hasSkips = true }) {
  const all = actionsOf(a);
  useRedrawAt(Math.min(midnightAfter(serverNow()), ...all.map(endOf)));
  const list = all.filter((x) => !SKIPS.has(x.id));
  const skips = hasSkips && all.length > list.length;
  return html`
    ${
      (list.length > 0 || skips) &&
      html`<div class="actions">
      ${list.map(
        (x, i) => html`<${Busy}
          key=${x.id}
          class=${`btn small ${i === 0 && x.id !== 'reset' ? 'accent' : 'ghost'}`}
          onClick=${() => (fromEarlierDay(a) ? onChoice?.() : onSend(signal({ kind: x.id, trip: x.trip }), x))}
        >${x.label}<//>`,
      )}
      ${skips && html`<${Skips} a=${a} onSend=${onSend} onChoice=${onChoice} />`}
    </div>`
    }
  `;
}

const UpcomingCard = ({ u }) => html`
  <div class="upcoming">
    <p class="eyebrow">${u.when}</p>
    <strong>${u.title}</strong>
    <span>${u.where}</span>
  </div>
`;

function DayDone({ a, night, sky, onPlace, onChooseStop, children }) {
  const places = onPlace ? (a.places ?? []) : [];
  const u = a.card?.upcoming ?? null;
  const sub = u ? u.off : a.detail || null;
  const ask = onChooseStop && !fromEarlierDay(a) && a.card?.choose;
  return html`
    <div class=${sky ? 'widget day-done open' : 'widget day-done'}>
      <div class=${sky ? 'done-panel sky-head' : night ? 'done-panel night' : 'done-panel'}>
        ${sky ? html`<${Celestial} />` : night && html`<${NightSky} />`}
        ${a.card?.choose && html`<div class="where">${a.card.heading}</div>`}
        <h2 class="done-label">${a.label}</h2>
        ${sub && html`<div class="done-detail">${sub}</div>`}
        ${ask && html`<${Busy} class="btn choose-stop" onClick=${() => onChooseStop(ask.lesson)}><${Icon} paths=${PIN} />${ask.label}<//>`}
        ${sky && u && html`<${UpcomingCard} u=${u} />`}
      </div>
      ${sky && html`<${Horizon} />`}
      ${!sky && u && html`<${UpcomingCard} u=${u} />`}
      ${places.length > 0 && html`<p class="eyebrow going">${t('Going somewhere anyway?')}</p>`}
      ${
        places.length > 0 &&
        html`<div class="place-tiles">
        ${places.map(
          (x) =>
            html`<button type="button" class="place-tile" key=${x.key} onClick=${() => onPlace(x.key)}><strong>${x.label}</strong><span>${t('Plan a trip')}</span></button>`,
        )}
      </div>`
      }
      ${children}
    </div>
  `;
}

export const InSky = ({ sky, children }) => (sky ? html`<div class="sky-head"><${Celestial} />${children}</div><${Horizon} />` : children);

const Chips = ({ a }) => html`
  <div class="chips">${[t('Timetable'), t('Nearby'), ...(a.places ?? []).slice(0, 2).map((p) => p.label)].map((x) => html`<span>${x}</span>`)}</div>
`;

const OldCard = ({ a, sky, failed, j = a.card?.journey, onFoot = a.card?.onFoot, to = onFoot && a.card.heading, children }) => html`
  <div class="widget old">
    <${InSky} sky=${sky}>
      <div class="where">${(a.arrived || to ? null : a.card?.heading) ?? '\u00a0'}</div>
      <h2 class="big">${to || (a.card?.title ?? a.label)}</h2>
      <div class="detail">${failed ? t('These times are old') : t('Updating times…')}</div>
    <//>
    ${!failed && html`<${JourneySkeleton} j=${j} sky=${sky} print=${Boolean(a.card?.estimate)} steps=${!j} />`}
    ${onFoot && serverNow() < walkOverAt(a) && html`<${WalkButton} onFoot=${onFoot} to=${a.card.walkTo} />`}
    ${children}
  </div>
`;

const leaves = (r, j) => ((!r.leaveAt || Date.parse(r.leaveAt) > serverNow()) && j.leave) || t('Now');
const spokenBus = (r, j) =>
  sentences([
    r.label,
    `${t('Leave')} ${leaves(r, j)}`,
    `${named(j.bus)} ${j.bus.board}`,
    j.bus.stop,
    `${t('Arrive')} ${j.arrive}`,
    j.slack,
    walkText(j),
    r.onward,
  ]);

const More = ({ parts }) => {
  const text = parts.filter(Boolean).join(' · ');
  return text && html`<small class="more">${text}</small>`;
};

const NO_PICKS = { tried: store(null), link: store(null), choose: () => {}, forget: () => {} };
const PENDING = { saving: 'Saving…', checking: 'Checking…' };

function sayChoice({ state, why }, rows) {
  if (state === 'unsure') return t('Not confirmed yet. Checking again when the times refresh.');
  return withSelected(why ?? t("Couldn't change buses."), rows);
}

function withSelected(said, rows) {
  const { bus } = rows.find((r) => r.selected).journey;
  return t('{0} {1} at {2} is selected.', said, named(bus), bus.board);
}

function ChoiceNote({ choice, rows, isOutside = false }) {
  const note = useRef(null);
  const text = sayChoice(choice, rows);
  useEffect(() => {
    const isShown = note.current.getClientRects().length > 0 && !note.current.closest('[inert]');
    const isBeside = isShown && !isOutside;
    if (isBeside) note.current.scrollIntoView({ block: 'nearest' });
    const say = () => {
      if (told.has(choice)) return;
      told.add(choice);
      if (isBeside) announce(text, { again: true, isKept: true });
      else toast(text, { error: true });
    };
    if (isShown) say();
    else queueMicrotask(say);
  }, [choice]);
  return html`<p class="choice-note" ref=${note}>${text}</p>`;
}

function SavedTimes({ link, isPending, rows }) {
  const text = isPending ? t("Can't change buses.") : withSelected(t("Can't change buses."), rows);
  const title = link === 'offline' ? t('Offline · saved times') : t('Saved times');
  useEffect(() => announce(`${title}. ${text}`), [title]);
  return html`<div class="saved-times"><strong>${title}</strong><span>${text}</span></div>`;
}

function Buses({ list, rows, choice, busy, link, onChoose }) {
  const isOff = busy || Boolean(link);
  const tried = choice && rowOf(rows, choice);
  const pending = isSending(choice) ? t(PENDING[choice.state]) : null;
  const note = choice && !pending ? html`<${ChoiceNote} choice=${choice} rows=${rows} />` : null;
  const reset = list.reset && !rows.some((r) => r.recommended && !r.selected);
  const isReset = Boolean(reset && choice && !choice.to);
  const choose = ({ to, keptUntil }) => isOff || onChoose({ trip: list.trip, to, keptUntil, was: list.chosen, rows: list.rows });
  const same = (of) => (rows.every((r) => of(r) === of(rows[0])) ? of(rows[0]) : null);
  const stop = same((r) => r.journey.bus.stop);
  const walk = stop && same((r) => walkText(r.journey));
  return html`
    <div class="buses" role="group" aria-label=${t('Compare buses')}>
      ${link && html`<${SavedTimes} link=${link} isPending=${Boolean(choice) && choice.state !== 'failed'} rows=${rows} />`}
      ${!tried && !isReset && note}
      ${walk && html`<p class="detail">${walk}</p>`}
      <div class="bus-heads" aria-hidden="true"><span>${t('Leave')}</span><span>${stop}</span><span>${t('Arrive')}</span></div>
      ${rows.map((r) => {
        const j = r.journey;
        const label = (r === tried && pending) || r.label;
        return html`
        <button type="button" class=${r === tried && pending ? 'bus-row tried' : 'bus-row'} aria-pressed=${r.selected} aria-busy=${r === tried && Boolean(pending)} aria-label=${spokenBus({ ...r, label }, j)} aria-disabled=${isOff} onClick=${() => !r.selected && choose(r)}>
          <span><strong>${leaves(r, j)}</strong><small>${label}</small></span>
          <span><strong><${Badge} bus=${j.bus} /> ${j.bus.board}</strong></span>
          <span class=${r.late ? 'late' : ''}><strong>${j.arrive}</strong><small>${j.slack}</small></span>
          <${More} parts=${[!stop && j.bus.stop, !walk && walkText(j), r.onward]} />
        </button>
        ${r === tried && note}
      `;
      })}
      ${reset && html`<button type="button" class="btn small ghost" aria-disabled=${isOff} aria-busy=${isReset && Boolean(pending)} onClick=${() => choose({ to: null })}>${(isReset && pending) || list.reset}</button>${isReset && note}`}
    </div>
  `;
}

const openAt = (list, at) => list.rows.filter((r) => r.selected || Date.parse(r.leaveAt) > at);

function offerOf(a) {
  const list = a.card?.compare;
  const at = serverNow();
  const rows = list ? openAt(list, at) : [];
  return rows.length > 1 || list?.reset ? { list, rows, at, to: a.dest?.label } : null;
}

function heldOffer(a, choice, last) {
  const list = a.card?.compare;
  if (!choice || !last) return null;
  if (list?.trip === choice.trip) return { list, rows: openAt(list, last.at) };
  return choice.state !== 'failed' && last.list.trip === choice.trip && last.to === a.dest?.label ? last : null;
}

export function Card({
  a,
  onSend,
  onChoice,
  onPlace = null,
  onChooseStop = null,
  chips = false,
  sky = false,
  failed = false,
  picks = NO_PICKS,
}) {
  const choice = useStore(picks.tried);
  const cut = useStore(picks.link);
  useRedrawAt(isStale(a) ? null : goesOldAt(a));
  useRedrawAt(a.card?.onFoot ? walkOverAt(a) : null);
  const [show, expand] = useState(null);
  const last = useRef(null);
  const offer = offerOf(a);
  if (offer) last.current = offer;
  const { list, rows } = offer ?? heldOffer(a, choice, last.current) ?? { list: null, rows: [] };
  const trip = list?.trip ?? a.dest?.label;
  const open = show === trip;
  useRedrawAt(Math.min(...rows.map((r) => Date.parse(r.leaveAt)).filter((at) => at > serverNow())));
  const hasSteps = list !== null;
  const mine = hasSteps && choice?.trip === trip ? choice : null;
  const isOver = !offer || isStale(a);
  const link = cut ?? (failed || a.refreshFailed || mine?.state === 'unsure' ? 'saved' : null);
  const isLost = mine !== null && !isSending(mine);
  const showBuses = () => {
    if (open) picks.forget();
    expand(open ? null : trip);
  };
  const skips = html`<${Skips} a=${a} onSend=${onSend} onChoice=${onChoice} />`;
  const beside = !open && isSending(mine) ? t(PENDING[mine.state]) : list?.choice;
  const steps =
    hasSteps &&
    html`
    <div class="step-row">
      <div class="compare">
        <button type="button" class="btn small ghost" aria-expanded=${open} onClick=${showBuses}>${t('Compare buses')}${beside && html`<small>${beside}</small>`}${chevron}</button>
      </div>
      ${skips}
    </div>
    ${isLost && !open && html`<${ChoiceNote} choice=${mine} rows=${rows} isOutside />`}
    ${open && html`<${Buses} list=${list} rows=${rows} choice=${mine} busy=${isOver || isSending(choice)} link=${link} onChoose=${picks.choose} />`}
  `;
  const actionsBut = (hasSkips) => html`<${Actions} a=${a} onSend=${onSend} onChoice=${onChoice} hasSkips=${hasSkips} />`;
  const actions = actionsBut(!hasSteps);
  const row = html`${chips && html`<${Chips} a=${a} />`}<${SayCard} a=${a} />`;
  if (isStale(a))
    return html`<${OldCard} a=${a} sky=${sky} failed=${failed}>${
      mine
        ? html`${steps}${actions}`
        : hasSteps && !failed
          ? html`<div class="step-row"><${StepSkeleton} />${skips}</div>${actions}`
          : actionsBut(true)
    }${row}<//>`;
  if (a.mode === 'rest' || a.mode === 'free' || a.arrived)
    return html`<${DayDone} a=${a} night=${a.mode === 'rest'} sky=${sky} onPlace=${onPlace} onChooseStop=${onChooseStop}>${actionsBut(true)}${row}<//>`;
  if (a.card?.journey) {
    return html`<div class="widget"><${Journey} a=${a} sky=${sky} lead=${html`<${Phase} a=${a} />`} steps=${steps} />${actions}${row}</div>`;
  }
  if (a.card?.kind === 'class') {
    return html`<div class="widget"><${InSky} sky=${sky}><${Phase} a=${a} /><${ClassPlan} a=${a} /><//>${steps}${actions}${row}</div>`;
  }
  const where = a.card?.heading ?? t('Next bus');
  const timed = a.departsAt && a.quality !== 'unknown' && a.quality !== 'ended';
  const big = a.card?.title;
  const crowd = a.card?.crowd && !a.detail?.toLowerCase().includes(a.card.crowd.toLowerCase()) ? a.card.crowd : null;
  const notes = [a.card?.quality, crowd].filter(Boolean).join(' · ');
  return html`
    <div class="widget">
      <${InSky} sky=${sky}>
        <${Phase} a=${a} />
        <div class="where">${where}</div>
        <h2 class="big">${big}</h2>
        ${timed && html`<${Countdown} at=${a.departsAt} />`}
        <div class="detail">${a.detail}</div>
        ${a.leave && a.card && html`<div class="leave">${leaveText(a)}</div>`}
        ${showsTiming(a) && html`<span class=${`ontime ${a.timing.status}`}>${a.timing.text}</span>`}
      <//>
      ${notes && html`<div class="note">${notes}</div>`}
      ${steps}${actions}${row}
    </div>
  `;
}

export const Message = ({ text, children, cls = 'widget', quiet = false }) => html`
  <div class=${cls}><div class="detail">${text}</div>${children}${!quiet && html`<${Say} text=${text} />`}</div>
`;

export const REPORT_REASONS = [
  ['never-came', 'Bus never came'],
  ['times-off', 'Times were off'],
  ['wrong-stop', 'Wrong stop'],
  ['walk-longer', 'Walk is longer'],
  ['wrong-class', 'Wrong class'],
];

const NUS_REASONS = new Set(['never-came', 'times-off']);

export const CONTACT_MAX = 100;
export const contactIn = (typed) => (typed.trim() ? { contact: typed.trim() } : {});

export const reasonsFor = (card) => (card ? REPORT_REASONS.filter(([key]) => card.reasons.includes(key)) : REPORT_REASONS);

export function Report({ answer }) {
  const [open, setOpen] = useState(false);
  const [picked, setReason] = useState(null);
  const [note, setNote] = useState('');
  const [contact, setContact] = useState('');
  const [msg, setMsg] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [reported, setReported] = useState(null);
  const dialog = useRef(null);
  const opener = useRef(null);
  const offered = reasonsFor(reported?.card);
  const reason = offered.some(([key]) => key === picked) ? picked : null;
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  const close = () => setOpen(false);
  const ready = !sending && (reason !== null || note.trim() !== '');
  const send = async (e) => {
    e.preventDefault();
    if (!ready) return;
    setSending(true);
    setMsg('');
    try {
      await api('/api/me/feedback', {
        method: 'POST',
        body: {
          kind: 'wrong',
          reason: reason ?? undefined,
          note: note.trim(),
          ...contactIn(contact),
          platform: 'web',
          context: reported ?? undefined,
        },
      });
      setSent(true);
      setReason(null);
      setNote('');
      focusSoon(() => dialog.current?.querySelector('.report-sent h2'));
    } catch (err) {
      setMsg(err.message);
    } finally {
      setSending(false);
    }
  };
  const line = reported?.card?.line || reported?.label || '';
  const aboutNus = reported?.card?.fromNus === true && NUS_REASONS.has(reason);
  const body = sent
    ? html`<div class="report-sent">
        <div class="report-tick" aria-hidden="true">✓</div>
        <h2 tabindex="-1" id="report-title">${t('Thanks, it’s sent')}</h2>
        <button type="button" class="btn report-send" onClick=${close}>${t('Done')}</button>
      </div>`
    : html`<form onSubmit=${send}>
          <h2 id="report-title">${t('What was wrong?')}</h2>
          ${line && html`<div class="report-quote"><span class="report-quote-line">${line}</span></div>`}
          <div class="report-chips" role="group" aria-labelledby="report-title">
            ${offered.map(
              ([key, label]) => html`<button
                type="button"
                key=${key}
                class="report-chip"
                aria-pressed=${String(reason === key)}
                onClick=${() => setReason(reason === key ? null : key)}
              >${t(label)}</button>`,
            )}
          </div>
          <div role="status">${
            aboutNus &&
            html`<div class="report-nus">
              <strong>${t('Bus times come from NUS')}</strong>
              <p>${t('We can’t fix late or missing buses.')}</p>
            </div>`
          }</div>
          <textarea
            class="report-note"
            rows="3"
            maxlength="1000"
            aria-label=${t('Your note')}
            placeholder=${t('What happened?')}
            value=${note}
            onInput=${(e) => setNote(e.currentTarget.value)}
          ></textarea>
          <label class="report-contact-label" for="report-contact">${t('How can we reach you? (optional)')}</label>
          <input id="report-contact" class="report-contact" maxlength=${CONTACT_MAX} autocomplete="off" value=${contact} onInput=${(e) => setContact(e.currentTarget.value)} />
          <button type="submit" class="btn accent report-send" disabled=${!ready}>${sending ? t('Sending…') : aboutNus ? t('Send anyway') : t('Send')}</button>
          <p class="hint report-error" role="status">${msg}</p>
        </form>`;
  return html`
    <button
      type="button"
      class="link-btn report-open"
      ref=${opener}
      aria-haspopup="dialog"
      onClick=${() => {
        setReported(answer);
        setMsg('');
        setSent(false);
        setOpen(true);
      }}
    >${t('Is this wrong?')}</button>
    <dialog
      class="report-sheet"
      ref=${dialog}
      aria-labelledby="report-title"
      onClose=${() => {
        setOpen(false);
        focusSoon(() => opener.current);
      }}
      onClick=${(e) => e.target === e.currentTarget && close()}
    >
      <div class="report-inner">
        <div class="report-grab" aria-hidden="true"></div>
        ${open && !sent && html`<button type="button" class="report-cancel" onClick=${close}>${t('Cancel')}</button>`}
        ${open && body}
      </div>
    </dialog>
  `;
}
