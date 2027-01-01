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
const isOfOneService = (a, b) => Boolean(a && b) && a.svc === b.svc && a.stop === b.stop;
const apart = (a, b) => (isOfOneService(a, b) ? Math.abs(Date.parse(a.board) - Date.parse(b.board)) : Infinity);

function busesOf(rows) {
  const isLike = (a, b) => a.journey.bus.svc === b.journey.bus.svc && a.journey.bus.stop === b.journey.bus.stop;
  return rows.map((r) => {
    const like = r.to ? null : rows.find((x) => x.to && isLike(x, r));
    return like ? { ...like.to, board: r.journey.boardAt } : r.to;
  });
}

function isBusOf({ bus, before }, now, othersNow = []) {
  const off = apart(now, bus);
  const isNearest = before.every((x) => isSameTarget(x, bus) || apart(x, now) > off) && othersNow.every((x) => apart(x, bus) > off);
  return off <= SAME_BUS_MS && isNearest;
}

export function rowOf(rows, one) {
  if (!one.to) return rows.find((r) => r.recommended && !r.selected) ?? null;
  const buses = busesOf(rows);
  const isTapped = (i) =>
    isBusOf(
      one,
      buses[i],
      buses.filter((_, j) => j !== i),
    );
  return rows.find((r, i) => !r.selected && isTapped(i)) ?? null;
}

const listFor = (one, a) => (a?.card?.compare?.trip === one.trip ? a.card.compare : null);

function busOn(a) {
  const bus = a?.card?.journey?.bus ? (a.leave?.svc ? a.leave : a.bus) : null;
  return bus && { svc: bus.route ?? bus.svc, stop: bus.stopCode, board: bus.board };
}

const isShown = (one, a) => {
  const list = listFor(one, a);
  if (!list || isSameTarget(list.chosen, one.to)) return list !== null;
  const others = busesOf(list.rows).filter((_, i) => !list.rows[i].selected);
  return one.to !== null && isBusOf(one, busOn(a), others);
};

const hasEnded = ({ keptUntil }, { asOf }) => Date.parse(keptUntil) <= Date.parse(asOf);

function isSameTrip({ trip }, { card }) {
  if (card?.compare) return card.compare.trip === trip;
  return /^(place|to):/.test(trip) || Boolean(card?.tripId?.endsWith(`/${trip}`));
}

const canTell = (one, a) => !hasEnded(one, a) && isSameTrip(one, a) && (one.to !== null || isBusOf(one, busOn(a)));

export function saysWithoutList(one, a, why) {
  if (one.to && isBusOf(one, busOn(a))) return null;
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

  async function choose({ trip, to, was = null, keptUntil = null, rows = [] }) {
    if (isSending(tried.get())) return;
    const before = busesOf(rows);
    const bus = to ?? before[rows.findIndex((r) => r.selected)] ?? was;
    let one = { trip, to, was, keptUntil, bus, before, state: 'saving' };
    tried.set(one);
    const isMine = () => tried.get() === one;
    const turn = (state) => tried.set((one = { ...one, state }));
    let a = null;
    try {
      a = await send(one);
      if (!isMine()) return;
    } catch (err) {
      if (!isMine()) return;
      if (err.isOtherAccount) return tried.set(null);
      if (err.status && err.status < 500) return isShown(one, shown()) ? tried.set(null) : fails(one, shown(), err.message);
    }
    if (!a) {
      if (isShown(one, shown())) return tried.set(null);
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
