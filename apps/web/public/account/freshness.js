import { serverNow, sgtDate, t } from './dom.js';

export const midnightAfter = (ms) => Date.parse(`${sgtDate(ms + 86_400_000)}T00:00:00+08:00`);

export const fromEarlierDay = (a, now = serverNow()) => Boolean(a?.asOf) && now >= midnightAfter(Date.parse(a.asOf));

export function goesOldAt(a) {
  const times = [a?.card?.staleAt && Date.parse(a.card.staleAt), a?.asOf && midnightAfter(Date.parse(a.asOf))].filter(Boolean);
  return times.length ? Math.min(...times) : null;
}

export const isStale = (a, now = serverNow()) => !a?.card || now >= (goesOldAt(a) ?? Infinity);

const joined = (text) => text.replace(/([\u4e00-\u9fff]) 约/g, '$1约').replace(/约 (?=[\u4e00-\u9fff])/g, '约');

const isRough = (time) => time.startsWith(t('~{0}', ''));

const roughly = (time) => (time && !isRough(time) ? joined(t('~{0}', time)) : time);

function roughlyIn(text, time) {
  if (!text || !time || isRough(time)) return text;
  const at = text.search(new RegExp(`(?:^|\\D)${time}`));
  if (at < 0) return text;
  const from = text.indexOf(time, at);
  return joined(`${text.slice(0, from)}${t('~{0}', time)}${text.slice(from + time.length)}`);
}

const roughBus = (bus) => bus && { ...bus, board: roughly(bus.board) };

const roughJourney = (j) => ({
  ...j,
  live: false,
  leave: roughly(j.leave),
  bus: roughBus(j.bus),
  arrive: roughly(j.arrive),
  arriveStop: roughly(j.arriveStop),
  byText: roughlyIn(j.byText, j.leave),
  arriveText: roughlyIn(j.arriveText, j.arrive),
  backupText: roughlyIn(j.backupText, j.backup?.board),
  change: j.change && { ...j.change, bus: roughBus(j.change.bus) },
});

export function asTrusted(a) {
  const j = a.card?.journey;
  if (!a.refreshFailed || !j?.live) return a;
  const leaveBy = roughlyIn(a.card.leaveBy, a.card.phase === 'waiting' ? j.bus?.board : j.leave);
  return { ...a, card: { ...a.card, leaveBy, journey: roughJourney(j) } };
}
