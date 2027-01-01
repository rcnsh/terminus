import fs from 'node:fs';

export const ORDERS = JSON.parse(fs.readFileSync(new URL('../../../fixtures/card-orders.json', import.meta.url), 'utf8'));
export const keptBefore = (at) => ({ headers: { 'x-terminus-cached': String(at - 1), 'x-terminus-asked': String(at - 1) } });
export const nameOf = (order) => order.map((x) => x.split(':')[0]).join(', ');

const TAPS = { save: 1, second: 2 };
const BUSES = { chosen: 1, second: 2 };
const ELSEWHERE = ['there', 'kept'];
const NO_BUS = ['bare', 'moved'];

export function compared(answer, name, how) {
  const list = answer.card.compare;
  const first = list.rows.findIndex((r) => r.selected);
  const row = BUSES[how] && list.rows[first + BUSES[how]];
  const chosen = row ? { ...list, chosen: row.to, rows: list.rows.map((r) => ({ ...r, selected: r === row })) } : list;
  const trip = how === 'moved' ? 'another' : ELSEWHERE.includes(name) ? 'place:home' : list.trip;
  const compare = how === 'bare' ? undefined : { ...chosen, trip };
  const card = { ...answer, card: { ...answer.card, compare } };
  const named = JSON.parse(JSON.stringify(card).replaceAll('GEA1000', `[${name}]`));
  return ELSEWHERE.includes(name) ? named : { ...named, dest: answer.dest };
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
    tap: (name) => buttons.find((r) => r.textContent.includes(board(TAPS[name]))),
  };
}

const lineOf = ({ shown, said, isOpen }) => `${shown}, ${said}, ${isOpen ? 'open' : 'shut'}`;
const isSaveOf = (name) => ['save', 'second', 'button'].includes(name);

export async function faultsIn(order, page) {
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
  const reads = (event) => {
    const now = page.read();
    if (now.named !== undefined && (cards[now.shown] === 'bare' || now.named !== (BUSES[cards[now.shown]] ?? 0)))
      faults.push(`NAMES ANOTHER BUS after ${event}`);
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
      !NO_BUS.includes(cards[now.shown])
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
    if (!['lost', 'fails', 'refused', 'kept'].includes(how)) cards[name] = how;
    await page.answer(one, name, how);
    const now = reads(event);
    const isMoved = cards[now.shown] === 'moved';
    const wanted = then.replace(', again', '').replace(isMoved ? /saving|checking/ : null, 'saved');
    const hidden = now.said === 'saved' && now.bus === tapped && !now.isOpen;
    if (lineOf(now) !== wanted && !(hidden && wanted.startsWith(`${now.shown}, `) && wanted.endsWith('shut')))
      off ??= `${line} => ${lineOf(now)}`;
    if (how === 'lost' || (TAPS[name] && wanted.includes(', checking,'))) {
      if (page.newest() === before) off ??= 'was not read back';
      else sent(name === 'second' ? 'recheck' : 'check', page.newest());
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
