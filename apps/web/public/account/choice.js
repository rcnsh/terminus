import { store } from '../assets/ui.js';
import { api, hour12 } from './dom.js';

const STEP_WAIT_MS = 20_000;
const SAME_BUS_MS = 3 * 60_000;

export const stepTo = ({ trip, to }, place = {}) => {
  const q = String(new URLSearchParams({ ...place, ...(hour12() && { h12: '1' }) }));
  return api(`/api/me/step${q && `?${q}`}`, { method: 'POST', body: { trip, to }, timeoutMs: STEP_WAIT_MS });
};

export const isSending = (one) => one?.state === 'saving' || one?.state === 'checking';

const isSameTarget = (a, b) => (a && b ? a.svc === b.svc && a.stop === b.stop && a.board === b.board : !a && !b);

const listFor = (one, a) => (a?.card?.compare?.trip === one.trip ? a.card.compare : null);

export function judged(one, a) {
  const list = listFor(one, a);
  return !list || isSameTarget(list.chosen, one.to) ? null : { ...one, state: 'failed', why: null };
}

export function rowOf(rows, { to }) {
  const others = rows.filter((r) => !r.selected);
  if (!to) return others.find((r) => r.recommended) ?? null;
  const off = (r) => Math.abs(Date.parse(r.to.board) - Date.parse(to.board));
  const near = others.filter((r) => r.to?.svc === to.svc && r.to.stop === to.stop && off(r) <= SAME_BUS_MS);
  return near.sort((a, b) => off(a) - off(b))[0] ?? null;
}

const isShown = (one, a) => {
  const list = listFor(one, a);
  return list !== null && isSameTarget(list.chosen, one.to);
};

export function keepChoice({ send, readBack, shown, stamp }) {
  const tried = store(null);
  let since = 0;

  async function choose({ trip, to, was = null }) {
    if (isSending(tried.get())) return;
    let one = { trip, to, was, state: 'saving' };
    tried.set(one);
    const isMine = () => tried.get() === one;
    const turn = (more) => tried.set((one = { ...one, ...more }));
    const isLost = (more) => (listFor(one, shown()) ? turn(more) : tried.set(null));
    let a = null;
    try {
      a = await send(one);
      if (!isMine()) return;
      if (!a && isShown(one, shown())) return tried.set(null);
    } catch (err) {
      if (!isMine()) return;
      if (err.isOtherAccount) return tried.set(null);
      if (err.status && err.status < 500) return isShown(one, shown()) ? tried.set(null) : isLost({ state: 'failed', why: err.message });
    }
    if (!a) {
      since = stamp();
      turn({ state: 'checking' });
      a = await readBack().catch(() => null);
      if (!isMine()) return;
    }
    if (a) return tried.set(judged(one, a));
    isLost({ state: 'unsure' });
  }

  return {
    tried,
    isShown: (one) => isShown(one, shown()),
    choose,
    heard(a, asked) {
      const one = tried.get();
      if (!one || one.state === 'saving') return;
      const list = listFor(one, a);
      if (!list) return void (one.state === 'checking' && asked <= since ? null : tried.set(null));
      if (isSameTarget(list.chosen, one.to)) return void tried.set(null);
      if (one.state !== 'failed') return void (asked > since && tried.set(judged(one, a)));
      if (one.why !== null && !isSameTarget(list.chosen, one.was)) tried.set(null);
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
