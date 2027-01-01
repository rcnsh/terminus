import { store } from '/assets/ui.js';
import { local } from '/assets/storage.js';
import { serverNow, sgtDate } from '/account/dom.js';

const PATH = '/app/pressed/';
const DATA = 'data-v3';
const STATE = 'state-v1';
const MARK = '/whose';
const LAST_KEY = 'terminus.last-asked';
const KEEP_MS = 2 * 86_400_000;
const DAY = 'day';

export const pressed = store([]);
const wished = new Map();

let last = 0;
const noteTime = (at) => void (last = Math.max(last, at || 0));
export function stamp() {
  noteTime(Number(local.get(LAST_KEY)));
  last = Math.max(Date.now(), last + 1);
  local.set(LAST_KEY, String(last));
  return last;
}

export const today = () => sgtDate(serverNow());

const isNews = (one, asked) => one.known === null || asked < one.known;
const on = (date) => pressed.get().filter((one) => one.date === date);
const ownOf = (key, date) => on(date).findLast((one) => !one.isAll && one.keys.includes(key));

function daysOff({ date, asked }) {
  const days = on(date).filter((one) => one.isAll);
  const over = days.findLast((one) => one.isBack && !isNews(one, asked))?.n ?? 0;
  return days.filter((one) => !one.isBack && one.n > over);
}
const wasDayOff = (key, plan) => daysOff(plan).some((one) => one.rows.some((x) => x.key === key));

function stateOf({ key, removable }, plan) {
  const own = ownOf(key, plan.date);
  const isOwnOff = own?.isBack === false;
  let state = plan.items.some((x) => x.key === key) ? 'on' : isOwnOff ? 'removed' : wasDayOff(key, plan) ? 'day off' : 'gone';
  if (own && isNews(own, plan.asked)) state = isOwnOff ? 'removed' : 'on';
  for (const one of on(plan.date)) {
    if (!one.isAll || one.n < (own?.n ?? 0) || !isNews(one, plan.asked)) continue;
    if (!one.isBack && removable && state === 'on') state = 'day off';
    if (one.isBack && state === 'day off') state = 'on';
  }
  return state;
}

export const isOut = (key, date, asked) => stateOf({ key, removable: true }, { date, asked, items: [{ key }] }) !== 'on';

function putIn(items, row, order) {
  const place = order.indexOf(row.key);
  const isBefore = (x) => {
    const at = place < 0 ? -1 : order.indexOf(x.key);
    return at < 0 ? Date.parse(x.startsAt) < Date.parse(row.startsAt) : at < place;
  };
  const at = items.indexOf(items.filter(isBefore).at(-1)) + 1;
  return [...items.slice(0, at), row, ...items.slice(at)];
}

export function knownRows(plan) {
  let items = plan?.items ?? [];
  for (const one of on(plan?.date))
    for (const row of one.rows) if (!items.some((x) => x.key === row.key)) items = putIn(items, row, one.order);
  return items;
}

export function isDayOff(list) {
  const plan = list ?? { date: today(), items: [], asked: 0 };
  if (on(plan.date).findLast((one) => one.isAll)?.isBack !== false) return false;
  const rows = knownRows(plan).filter((x) => x.removable);
  return !rows.length || rows.some((x) => stateOf(x, plan) === 'day off');
}

const isOver = (until) => until !== null && serverNow() >= until;

function offRow(key, plan) {
  const own = ownOf(key, plan.date);
  const listed = plan.removed?.find((x) => x.key === key);
  const isOwn = Boolean(own) && isNews(own, plan.asked);
  const row = (isOwn && own.rows.find((x) => x.key === key)) || listed;
  const until = isOwn ? own.until : Date.parse(listed?.until);
  if (!row || (isOwn && own.isBack) || isOver(until)) return null;
  return { row: { ...row, isOff: true, until }, order: isOwn ? own.order : [] };
}

export function takenOff(plan) {
  if (plan?.date !== today()) return [];
  const pressedKeys = on(plan.date).flatMap((one) => (one.isAll ? [] : one.keys));
  const keys = new Set([...(plan.removed ?? []).map((x) => x.key), ...pressedKeys]);
  return [...keys].filter((key) => stateOf({ key }, plan) !== 'on').flatMap((key) => offRow(key, plan) ?? []);
}

export const withTakenOff = (plan) =>
  takenOff(plan).reduce((items, { row, order }) => putIn(items, row, order), asShown(plan)?.items ?? []);

export const asShown = (plan) => plan?.items && { ...plan, items: knownRows(plan).filter((it) => stateOf(it, plan) === 'on') };

function wish(one) {
  for (const key of one.isAll ? [DAY] : one.keys) if (!(wished.get(key)?.n > one.n)) wished.set(key, one);
}

export function press({ isBack = false, isAll = false, rows = [], keys = rows.map((x) => x.key), order = [], date = today() }) {
  const one = { n: stamp(), known: null, until: null, isBack, isAll, keys, rows, order, date };
  wish(one);
  pressed.set((list) => [...list, one]);
  keep(one.n);
  return one;
}

export function settle({ n }, isTaken, until = null) {
  const known = stamp();
  pressed.set((list) => (isTaken ? list.map((x) => (x.n === n ? { ...x, known, until } : x)) : list.filter((x) => x.n !== n)));
  keep(n);
}

export function believe({ items, date, asked }) {
  const isListed = (key) => items.some((x) => x.key === key);
  const isContradicted = (one) =>
    !isNews(one, asked) && one.keys.some((key) => (one.isBack ? !isListed(key) && !daysOff({ date, asked }).length : isListed(key)));
  const over = on(date).filter((one) => !one.isAll && isContradicted(one));
  if (!over.length) return;
  pressed.set((list) => list.filter((one) => !over.includes(one)));
  for (const { n } of over) keep(n);
}

function isWanted(key) {
  const own = wished.get(key);
  const all = wished.get(DAY);
  return all && !all.isBack && all.n > (own?.n ?? 0) ? false : own?.isBack;
}

function isDayLost(isBack, plan) {
  if (wished.get(DAY)?.isBack !== isBack) return false;
  const rows = knownRows(plan).filter((x) => x.removable);
  const isShown = (x) => stateOf(x, plan) === 'on';
  if (!isBack) return !rows.length || rows.some((x) => isShown(x) && isWanted(x.key) === false);
  return !rows.some(isShown) || rows.some((x) => stateOf(x, plan) === 'day off');
}

export function isLost({ isAll, isBack, keys }, plan) {
  if (isAll) return isDayLost(isBack, plan);
  const isShown = (key) => (plan ? asShown(plan).items.some((x) => x.key === key) : !isBack && !isOut(key, today(), 0));
  return keys.some((key) => isWanted(key) === isBack && isShown(key) !== isBack);
}

export function isStillLost(one, plan) {
  wish(one);
  return isLost(one, plan);
}

function rowOf({ dest, timing, leave, card }, key) {
  if (dest?.why !== 'class' || !timing?.classAt) return [];
  const { label } = dest;
  return [
    {
      kind: 'class',
      key,
      label,
      title: label,
      line: card.line,
      status: 'later',
      startsAt: timing.classAt,
      endsAt: null,
      removable: true,
      leave,
    },
  ];
}

export function pressFor({ id, trip }, list, answer) {
  const plan = list?.date === today() ? list : null;
  const all = knownRows(plan);
  const order = all.map((x) => x.key);
  if (id === 'away') return press({ isAll: true, rows: all.filter((x) => x.removable && stateOf(x, plan) !== 'gone'), order });
  if (id === 'back') return press({ isAll: true, isBack: true });
  if (id !== 'skipped' && id !== 'reset') return null;
  const isOne = (x) => x.key === trip;
  const row = all.some(isOne) ? all.filter(isOne) : (plan?.removed ?? []).filter(isOne);
  return press({ isBack: id === 'reset', keys: [trip], rows: row.length || id === 'reset' ? row : rowOf(answer, trip), order });
}

const markKept = async () => (await (await caches.open(STATE)).match(MARK))?.text() ?? null;
export async function markNow() {
  try {
    const kept = await markKept();
    if (kept !== null) return kept;
    const mark = crypto.randomUUID();
    await (await caches.open(STATE)).put(MARK, new Response(mark));
    return mark;
  } catch {
    return null;
  }
}

let whose = null;
let hasMoved = () => {};
export const isOurs = (mark) => whose !== null && mark === whose;
export async function beginPressed(onMoved) {
  hasMoved = onMoved;
  whose = await markNow();
}

let writing = Promise.resolve();
function keep(n) {
  writing = writing
    .then(async () => {
      const files = await caches.open(DATA);
      const one = pressed.get().find((x) => x.n === n);
      if (!one) return void (await files.delete(PATH + n));
      const mark = whose;
      if (mark === null) return;
      if ((await markKept()) !== mark) return hasMoved();
      await files.put(PATH + n, Response.json({ ...one, whose: mark }));
    })
    .catch(() => {});
}

const isLongOver = ({ date }) => Math.abs(serverNow() - Date.parse(date)) > KEEP_MS;

export async function readPressed(copies) {
  try {
    if (whose === null) return;
    if ((await markKept()) !== whose) return hasMoved();
    const files = await caches.open(DATA);
    const urls = (await files.keys()).map(({ url }) => url).filter((url) => new URL(url).pathname.startsWith(PATH));
    const oneAt = async (url) => (await files.match(url))?.json();
    const read = await Promise.all(urls.map(async (url) => ({ url, one: await oneAt(url).catch(() => null) })));
    const lists = await copies;
    if (whose === null) return;
    for (const { url, one } of read) if (!isOurs(one?.whose) || isLongOver(one)) await files.delete(url);
    const had = new Set(pressed.get().map(({ n }) => n));
    const found = read.map(({ one }) => one).filter((one) => isOurs(one?.whose) && !isLongOver(one) && !had.has(one.n));
    for (const at of [...lists.map((x) => x?.asked), ...found.flatMap(({ n, known }) => [n, known])]) noteTime(at);
    if (!found.length) return;
    const loadedAt = stamp();
    const filled = found.map((one) => {
      const plan = one.rows.length || one.isAll ? null : lists.find((x) => x?.data?.date === one.date)?.data;
      const rows = plan ? plan.items.filter((x) => one.keys.includes(x.key)) : one.rows;
      return { ...one, known: one.known ?? loadedAt, until: one.until ?? 0, rows, order: plan ? plan.items.map((x) => x.key) : one.order };
    });
    filled.forEach(wish);
    pressed.set((list) => [...list, ...filled].sort((a, b) => a.n - b.n));
    for (const { n, known } of found) if (known === null) keep(n);
  } catch {}
}

export const holdPressed = () => void (whose = null);

export function keepPressed(mark) {
  if (mark === whose) return;
  whose = mark;
  for (const { n } of pressed.get()) keep(n);
}

function dropPressed(isDropped) {
  const gone = pressed.get().filter(isDropped);
  pressed.set((list) => list.filter((one) => !gone.includes(one)));
  for (const { n } of gone) keep(n);
}
export const dropPressedSince = (at) => dropPressed(({ n }) => n >= at);
export function forgetPressed() {
  wished.clear();
  dropPressed(() => true);
}
