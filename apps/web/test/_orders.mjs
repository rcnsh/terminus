import fs from 'node:fs';
import NO_TRIP from '../../../fixtures/answers/skipped-undo.json' with { type: 'json' };
import CLASS_WALK from '../../../fixtures/answers/class-walk.json' with { type: 'json' };

const ALL = JSON.parse(fs.readFileSync(new URL('../../../fixtures/card-orders.json', import.meta.url), 'utf8'));
const hasList = (order) => order.includes('today list asked');
export const ORDERS = ALL.filter((o) => !hasList(o));
export const LIST_ORDERS = ALL.filter(hasList);
export const keptBefore = (at) => ({ headers: { 'x-terminus-cached': String(at - 1), 'x-terminus-asked': String(at - 1) } });
export const nameOf = (order) => order.map((x) => x.split(':')[0]).join(', ');

const TAPS = { save: 1, second: 2 };
const BUSES = { chosen: 1, second: 2 };
const BEST = 'best';
const SELECTED = { ...BUSES, [BEST]: TAPS.save };
const ELSEWHERE = ['there', 'kept'];
const NO_LIST = ['bare', 'taken', 'met', 'walk', 'idle', 'left', 'near'];
const NO_BUS = [...NO_LIST, 'moved'];
const WALK = JSON.parse(JSON.stringify(CLASS_WALK).replaceAll('CS2030 @ COM1', 'GEA1000 @ UTown'));
const DRIFTED = ['drift', 'met'];
const DRIFT_MS = 45_000;
const CLOSER_MS = 75_000;
const PAIR_MS = { 'pair before': -120_000, 'pair after': 120_000 };
const MADE_BEFORE_THE_END_MS = { left: 0, past: 0, near: 60_000, nearly: 60_000 };

export const readOrders = ORDERS.filter(
  (o) => !o.some((x) => x.startsWith('there asked')) && !o.some((x) => /^(refresh|newer|again) fails/.test(x)),
);
export const timedOrders = ORDERS.filter((o) => o.some((x) => Object.keys(MADE_BEFORE_THE_END_MS).some((how) => x.includes(` ${how}:`))));

const onBus = (answer, { to }) => ({ ...answer, leave: { ...answer.leave, svc: to.svc, stopCode: to.stop, board: to.board } });

function withoutList(answer, how, tapped) {
  const { compare: _list, ...card } = answer.card;
  if (how === 'taken' || how === 'met') return { ...onBus(answer, tapped), card };
  if (how === 'walk')
    return { ...answer, leave: WALK.leave, bus: null, card: { ...card, journey: WALK.card.journey, onFoot: WALK.card.onFoot } };
  if (how === 'idle')
    return { ...NO_TRIP, asOf: answer.asOf, places: answer.places, label: 'GEA1000', card: { ...NO_TRIP.card, title: 'GEA1000' } };
  return { ...answer, card };
}

export const endingBy = (answer, end, trip = answer.card.compare.trip) => {
  const { compare, ...card } = answer.card;
  const rows = compare.rows.map((r) => ({ ...r, keptUntil: r.to && (end === 'leave' ? r.leaveAt : r.to.board) }));
  return { ...answer, card: { ...card, compare: { ...compare, rows, trip } } };
};

const moved = (at, ms) => new Date(Date.parse(at) + ms).toISOString().replace('.000Z', 'Z');
const clock = (at) => `~${new Date(Date.parse(at) + 8 * 3_600_000).toISOString().slice(11, 16)}`;
const shifted = (row, ms) => ({
  ...row,
  to: { ...row.to, board: moved(row.to.board, ms) },
  leaveAt: moved(row.leaveAt, ms),
  keptUntil: moved(row.keptUntil, ms),
  journey: { ...row.journey, boardAt: moved(row.journey.boardAt, ms) },
});

export function pairedBy([side], answer) {
  const ms = PAIR_MS[side];
  if (!ms) return answer;
  const { compare } = answer.card;
  const first = compare.rows.findIndex((r) => r.selected);
  const { boardAt, bus } = compare.rows[first].journey;
  const to = { svc: bus.svc, stop: answer.leave.stopCode, board: boardAt };
  const row = shifted({ ...compare.rows[first], to, keptUntil: boardAt, selected: false, recommended: false }, ms);
  row.journey.bus = { ...bus, board: clock(row.journey.boardAt) };
  const rows = compare.rows.with(first + TAPS.save, row);
  return { ...answer, card: { ...answer.card, compare: { ...compare, rows } } };
}

function drifted(answer) {
  const { compare } = answer.card;
  const first = compare.rows.findIndex((r) => r.selected);
  const at = first + TAPS.save;
  const isBefore = Date.parse(compare.rows[at].journey.boardAt) < Date.parse(compare.rows[first].journey.boardAt);
  const rows = compare.rows.with(at, shifted(compare.rows[at], isBefore ? DRIFT_MS : -DRIFT_MS));
  return { ...answer, card: { ...answer.card, compare: { ...compare, rows } } };
}

function closer(answer) {
  const { compare } = answer.card;
  const first = compare.rows.findIndex((r) => r.selected);
  const { journey } = compare.rows[first];
  const isBefore = Date.parse(compare.rows[first + TAPS.save].journey.boardAt) < Date.parse(journey.boardAt);
  const board = moved(journey.boardAt, isBefore ? -CLOSER_MS : CLOSER_MS);
  const rows = compare.rows.with(first, { ...compare.rows[first], journey: { ...journey, boardAt: board } });
  return { ...answer, leave: { ...answer.leave, board }, card: { ...answer.card, compare: { ...compare, rows } } };
}

export function compared(still, name, how) {
  const answer = DRIFTED.includes(how) ? drifted(still) : how === 'closer' ? closer(still) : still;
  return shownAs(answer, name, how);
}

function shownAs(answer, name, how) {
  const list = answer.card.compare;
  const first = list.rows.findIndex((r) => r.selected);
  const row = BUSES[how] && list.rows[first + BUSES[how]];
  const tapped = list.rows[first + TAPS.save];
  const shown = how === BEST ? tapped : row;
  const rows = list.rows.map((r) => ({
    ...r,
    selected: r === shown,
    ...(how === BEST && { recommended: r === shown, to: r === shown ? null : r.to }),
  }));
  const chosen = shown ? { ...list, chosen: row ? row.to : null, rows } : list;
  const trip = how === 'moved' ? 'another' : ELSEWHERE.includes(name) ? 'place:home' : list.trip;
  const ends = Date.parse(tapped.keptUntil);
  const asOf = how in MADE_BEFORE_THE_END_MS ? new Date(ends - MADE_BEFORE_THE_END_MS[how]).toISOString() : answer.asOf;
  const card = NO_LIST.includes(how)
    ? withoutList({ ...answer, asOf }, how, tapped)
    : { ...(shown ? onBus(answer, shown) : answer), asOf, card: { ...answer.card, compare: { ...chosen, trip } } };
  const named = JSON.parse(JSON.stringify(card).replaceAll('GEA1000', `[${name}]`));
  return ELSEWHERE.includes(name) ? named : { ...named, dest: answer.dest };
}

export function notices(toastText) {
  const said = [];
  toastText.set(null);
  const stop = toastText.subscribe((now) => now && said.push(now.text));
  const kindOf = (text) => (text.startsWith("Couldn't change buses.") ? 'failed' : text.startsWith('That bus has gone') ? 'refused' : text);
  const isOutside = (text) => !/ is selected\.$|^Not confirmed yet/.test(text);
  return { stop, told: () => said.splice(0).filter(isOutside).map(kindOf) };
}

function blank(text) {
  const isFailing = document.querySelector('.banner-slot .offline') !== null;
  if (text.includes('Checking…')) return isFailing ? 'checking under a failure' : 'checking';
  return isFailing ? 'nothing' : 'nothing without a word';
}

export function readFrom(box, answer) {
  const { rows } = answer.card.compare;
  const first = rows.findIndex((r) => r.selected);
  const buttons = [...box.querySelectorAll('.bus-row')];
  const board = (i) => rows[first + i].journey.bus.board;
  const at = buttons.find((r) => r.getAttribute('aria-pressed') === 'true')?.textContent ?? '';
  const buses = box.querySelector('.buses')?.textContent ?? '';
  const note = box.querySelector('.choice-note')?.textContent ?? '';
  const saved = box.querySelector('.saved-times')?.textContent ?? '';
  const noted = box.querySelector('.choice-note')?.previousElementSibling;
  const named = /(\S+) is selected/.exec(`${note} ${saved}`)?.[1];
  const said = () => {
    if (buses.includes('Saving…')) return 'saving';
    if (buses.includes('Checking…')) return 'checking';
    if (note.startsWith("Couldn't change")) return 'failed';
    if (note.startsWith('Not confirmed')) return 'unsure';
    return note ? 'refused' : 'saved';
  };
  return {
    shown: /\[(\w+)\]/.exec(box.textContent)?.[1] ?? blank(box.textContent),
    said: said(),
    isOpen: buttons.length > 0 && buttons.every((r) => r.getAttribute('aria-disabled') !== 'true'),
    bus: [1, 2].find((i) => at.includes(board(i))) ?? 0,
    named: named && [0, 1, 2].findIndex((i) => named === board(i)),
    noted: noted?.matches('.bus-row') ? [0, 1, 2].findIndex((i) => noted.textContent.includes(board(i))) : null,
    tap: (name) => buttons.find((r) => r.textContent.includes(board(TAPS[name]))),
  };
}

const lineOf = ({ shown, said, isOpen }) => `${shown}, ${said}, ${isOpen ? 'open' : 'shut'}`;
const isSaveOf = (name) => ['save', 'second', 'button'].includes(name);

export async function faultsIn(script, page) {
  const order = script.filter((x) => !(x in PAIR_MS));
  const asked = { first: 0, kept: 0, checking: 0, nothing: 0 };
  const out = {};
  const cards = { first: 'old' };
  const faults = [];
  let count = 0;
  let tapped = 0;
  let off = null;
  let isAway = false;
  let last = page.read();
  const sent = (name, one) => {
    out[name] = one;
    asked[name] = ++count;
    if (TAPS[name]) tapped = TAPS[name];
  };
  const reads = (event, wanted = null) => {
    const now = page.read();
    const told = page.told();
    if (event !== 'button fails' && told.join() !== (wanted ?? '')) faults.push(`TOLD ${told.join(' and ') || 'nothing'} after ${event}`);
    if (now.named !== undefined && (NO_LIST.includes(cards[now.shown]) || now.named !== (SELECTED[cards[now.shown]] ?? 0)))
      faults.push(`NAMES ANOTHER BUS after ${event}`);
    if (now.noted !== null && now.noted !== tapped) faults.push(`NOTE UNDER ANOTHER BUS after ${event}`);
    const isElsewhere = isAway;
    isAway = order
      .slice(0, order.findIndex((x) => x.startsWith(event)) + 1)
      .findLast((x) => /^(there|back) asked/.test(x))
      ?.startsWith('there');
    if (isAway || isElsewhere) return (last = now);
    if (['failed', 'refused'].includes(now.said) && now.bus === tapped) faults.push(`NOT CHANGED OVER ITS OWN BUS after ${event}`);
    if (
      ['saving', 'checking', 'unsure'].includes(last.said) &&
      now.said === 'saved' &&
      now.bus !== tapped &&
      ![...NO_BUS, 'past'].includes(cards[now.shown])
    )
      faults.push(`CHANGED OVER ANOTHER BUS after ${event}`);
    if (now.shown !== last.shown && (!isSaveOf(now.shown) || isSaveOf(last.shown)) && asked[now.shown] < asked[last.shown])
      faults.push(`OLDER CARD after ${event}`);
    last = now;
    return now;
  };
  for (const line of order) {
    const [event, then] = line.split(': ');
    const [name, how] = event.split(' ');
    if (how === 'asked') {
      const one = await page.press(name);
      if (one) sent(name, one);
      else off ??= `${name} was not sent`;
      if (then && lineOf(reads(event)) !== then) off ??= `${line} => ${lineOf(last)}`;
      continue;
    }
    if (name === 'again') sent(name, page.newest());
    const one = out[name];
    if (!one || one.done) {
      off ??= `${name} is not on its way`;
      continue;
    }
    const before = page.newest();
    if (!['lost', 'landed', 'fails', 'refused', 'kept'].includes(how)) cards[name] = how;
    await page.answer(one, name, how);
    const now = reads(event, /, says (\w+)/.exec(then)?.[1]);
    const isHidden = ['moved', 'idle'].includes(cards[now.shown]);
    const wanted = then.replace(/, (says \w+|again)/g, '').replace(isHidden ? /saving|checking|unsure/ : null, 'saved');
    const hidden = now.said === 'saved' && now.bus === tapped && !now.isOpen;
    if (lineOf(now) !== wanted && !(hidden && wanted.startsWith(`${now.shown}, `) && wanted.endsWith('shut')))
      off ??= `${line} => ${lineOf(now)}`;
    const check = name === 'second' ? 'recheck' : 'check';
    if (['lost', 'landed'].includes(how) || (TAPS[name] && wanted.includes(', checking,'))) {
      if ((page.newest() === before) === order.some((x) => x.startsWith(`${check} `))) off ??= 'was not read back, or for nothing';
      if (page.newest() !== before) sent(check, page.newest());
    }
  }
  const now = order.findLast((x) => / (chosen|second):/.test(x));
  sent('fresh', await page.press('fresh'));
  cards.fresh = now ? / (\w+):/.exec(now)[1] : 'old';
  await page.answer(out.fresh, 'fresh', cards.fresh);
  const end = reads('fresh');
  if (end.shown !== 'fresh') faults.push('NO FRESH CARD');
  if (!end.isOpen) faults.push('LOCKED UNDER A FRESH CARD');
  if (!['saved', 'failed', 'refused'].includes(end.said)) faults.push('UNCONFIRMED UNDER A FRESH CARD');
  return [...(off ? [off] : []), ...faults];
}
