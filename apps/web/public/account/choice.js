import { store } from '../assets/ui.js';
import { api, hour12, t } from './dom.js';

const STEP_WAIT_MS = 20_000;
const SAME_BUS_MS = 3 * 60_000;

export const stepTo = ({ trip, to }, place = {}) => {
  const q = String(new URLSearchParams({ ...place, ...(hour12() && { h12: '1' }) }));
  return api(`/api/me/step${q && `?${q}`}`, { method: 'POST', body: { trip, to }, timeoutMs: STEP_WAIT_MS });
};

export const isSending = (one) => one?.state === 'saving' || one?.state === 'checking';

const isSameTarget = (a, b) => (a && b ? a.svc === b.svc && a.stop === b.stop && a.board === b.board : !a && !b);
const apart = (a, b) => Math.abs(Date.parse(a.board) - Date.parse(b.board));
const isSameBus = (a, b) => Boolean(a && b) && a.svc === b.svc && a.stop === b.stop && apart(a, b) <= SAME_BUS_MS;

export function rowOf(rows, { to }) {
  const others = rows.filter((r) => !r.selected);
  if (!to) return others.find((r) => r.recommended) ?? null;
  return others.filter((r) => isSameBus(r.to, to)).sort((a, b) => apart(a.to, to) - apart(b.to, to))[0] ?? null;
}

const listFor = (one, a) => (a?.card?.compare?.trip === one.trip ? a.card.compare : null);

const isShown = (one, a) => {
  const list = listFor(one, a);
  return list !== null && isSameTarget(list.chosen, one.to);
};

const isByPlace = (trip) => /^(place|to):/.test(trip);
const hasEnded = ({ trip, to, leaveAt }, { asOf }) => Boolean(to) && Date.parse(isByPlace(trip) ? leaveAt : to.board) <= Date.parse(asOf);

function busOn(a) {
  const bus = a?.card?.journey?.bus ? (a.leave?.svc ? a.leave : a.bus) : null;
  return bus && { svc: bus.route ?? bus.svc, stop: bus.stopCode, board: bus.board };
}

function isSameTrip({ trip }, { card }) {
  if (card?.compare) return card.compare.trip === trip;
  return isByPlace(trip) || Boolean(card?.tripId?.endsWith(`/${trip}`));
}

const canTell = (one, a) => !hasEnded(one, a) && isSameTrip(one, a) && (one.to !== null || isSameBus(busOn(a), one.was));

export function saysWithoutList(one, a, why) {
  if (one.to && isSameBus(busOn(a), one.to)) return null;
  return why ?? (canTell(one, a) ? t("Couldn't change buses.") : null);
}

export const told = new WeakSet();

export function keepChoice({ send, readBack, shown, stamp, tell }) {
  const tried = store(null);
  let since = 0;

  function fails(one, a, why = null) {
    const list = listFor(one, a);
    const isOver = one.state !== 'saving' && why === null && !list?.chosen && hasEnded(one, a);
    if (list) return tried.set(isOver ? null : { ...one, state: 'failed', why });
    const said = told.has(one) && one.state === 'failed' ? null : saysWithoutList(one, a, why);
    tried.set(null);
    if (said) tell(said);
  }
  const judge = (one, a) => (isShown(one, a) ? tried.set(null) : fails(one, a));

  async function choose({ trip, to, was = null, leaveAt = null }) {
    if (isSending(tried.get())) return;
    let one = { trip, to, was, leaveAt, state: 'saving' };
    tried.set(one);
    const isMine = () => tried.get() === one;
    const turn = (state) => tried.set((one = { ...one, state }));
    let a = null;
    try {
      a = await send(one);
      if (!isMine()) return;
      if (!a && isShown(one, shown())) return tried.set(null);
    } catch (err) {
      if (!isMine()) return;
      if (err.isOtherAccount) return tried.set(null);
      if (err.status && err.status < 500) return isShown(one, shown()) ? tried.set(null) : fails(one, shown(), err.message);
    }
    if (!a) {
      since = stamp();
      turn('checking');
      a = await readBack().catch(() => null);
      if (!isMine()) return;
    }
    if (a) judge(one, a);
    else turn('unsure');
  }

  return {
    tried,
    isShown: (one) => isShown(one, shown()),
    choose,
    heard(a, asked) {
      const one = tried.get();
      if (!one || one.state === 'saving') return;
      if (isShown(one, a)) return void tried.set(null);
      if (one.state !== 'failed') return void (asked > since && fails(one, a));
      const list = listFor(one, a);
      if (!list) fails(one, a, one.why);
      else if (one.why !== null && !isSameTarget(list.chosen, one.was)) tried.set(null);
    },
    forget: () => isSending(tried.get()) || tried.set(null),
    dropped: () => tried.set(null),
  };
}

export function keepLink() {
  const isCut = () => navigator.onLine === false;
  const link = store(isCut() ? 'offline' : null);
  window.addEventListener('offline', () => link.set('offline'));
  window.addEventListener('online', () => link.set((was) => was && 'saved'));
  return {
    link,
    fresh: () => link.set(isCut() ? 'offline' : null),
    old: () => link.set(isCut() ? 'offline' : 'saved'),
  };
}
