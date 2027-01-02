import { t } from './dom.js';

const KINDS = { timetable: 0, place: 1, class: 2, service: 3, stop: 4, landmark: 5, building: 6, room: 7 };
const kindRank = (kind) => KINDS[kind] ?? 8;
const GROUP = {
  timetable: t('In your timetable'),
  place: t('Your favourites'),
  class: t('Your classes'),
  service: t('Services'),
  stop: t('Stops'),
  landmark: t('Food & places'),
  building: t('Buildings'),
  room: t('Rooms'),
  places: t('Places'),
};
const MAX = 8;
const PLACE_KINDS = ['landmark', 'building', 'room'];
const SHORT_LIST = 3;

export const plain = (s) =>
  /^[ -\-/-_a-~]*$/.test(s)
    ? s
    : s
        .replace(/[\uff01-\uff5e]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
        .replace(/[\u2018-\u201b\u02bc\u2032\u00b4`]/g, "'")
        .replace(/[\u201c-\u201f\u2033]/g, '"')
        .replace(/[\u2010-\u2015\u2212]+/g, '-')
        .replace(/[\u3002\uff61]/g, '.')
        .replace(/\s/g, ' ')
        .replace(/([^ ])\.(?= |$)/g, '$1');

const fold = (s) => plain(s).toLowerCase();
const norm = (s) => fold(s).replace(/[\s\-_]+/g, '');
const WORDS = /[\s()·,/&-]+/;
const bareWords = (s) =>
  fold(s)
    .split(WORDS)
    .map((w) => w.replace(/['"._]/g, ''))
    .filter(Boolean);

export function score(d, query) {
  const q = fold(query).trim();
  if (!q) return -1;
  const names = [d.code, d.label, ...(d.aliases ?? [])].map(fold);
  const nq = norm(q);
  const codes = nq ? [d.code, ...(d.codes ?? [])].map(norm) : [];
  if (names.some((n) => n === q) || codes.includes(nq)) return 0;
  if (names.some((n) => n.startsWith(q)) || codes.some((c) => c.startsWith(nq))) return 1;
  if (names.some((n) => n.split(WORDS).some((w) => w && w.startsWith(q)))) return 2;
  if (names.some((n) => n.includes(q))) return 3;
  return -1;
}

export function scoreBare(d, query) {
  const q = bareWords(query).join(' ');
  if (!q) return -1;
  const starts = [d.code, d.label, ...(d.aliases ?? []), ...(d.codes ?? [])].map((name) =>
    bareWords(name).findIndex((_, i, words) => words.slice(i).join(' ').startsWith(q)),
  );
  if (starts.includes(0)) return 4;
  return starts.some((i) => i > 0) ? 5 : -1;
}

export function rank(dests, query, max = MAX) {
  const q = plain(query).trim();
  const shown = dests.filter((d) => d.kind !== 'room' || q.length >= 2);
  const scored = (by) => shown.map((d) => ({ d, s: by(d, q) })).filter((x) => x.s >= 0);
  const found = scored(score);
  return (found.length ? found : scored(scoreBare))
    .sort((a, b) => a.s - b.s || kindRank(a.d.kind) - kindRank(b.d.kind) || a.d.label.length - b.d.label.length)
    .slice(0, max)
    .map((x) => x.d);
}

const walkMin = (m, speedMs) => Math.max(1, Math.round(m / speedMs / 60));

export function metaOf(d, stopName, speedMs = 1.3) {
  if (d.kind === 'timetable' || d.kind === 'service') return d.detail;
  if (d.kind === 'stop') return t('Bus stop');
  if (d.kind === 'place' && !d.stopCode) return '';
  if (d.kind === 'landmark' || ((d.kind === 'place' || d.kind === 'class') && d.stops))
    return `${d.detail ? `${d.detail} · ` : ''}${t('{0} stop', d.stops.map(stopName).join(t(' or ')))}`;
  if (d.kind === 'place' || d.kind === 'class') return t('{0} stop', stopName(d.stopCode));
  const code = d.label !== d.code ? `${d.code} · ` : '';
  return `${code}${t('{0} stop', stopName(d.stopCode))}${d.walkM != null ? t(', {0} min walk', walkMin(d.walkM, speedMs)) : ''}`;
}

export function grouped(list) {
  const isPlace = (d) => PLACE_KINDS.includes(d.kind);
  const places = list.filter(isPlace);
  const isShared = places.length <= SHORT_LIST && new Set(places.map((d) => d.kind)).size > 1;
  const groups = new Map();
  for (const d of list) {
    const kind = isShared && isPlace(d) ? 'places' : Object.hasOwn(GROUP, d.kind) ? d.kind : '?';
    if (!groups.has(kind)) groups.set(kind, { kind, name: GROUP[kind] ?? t('Other places'), rows: [] });
    groups.get(kind).rows.push(d);
  }
  return [...groups.values()];
}

export const samePlace = (pin, d) =>
  pin.code === d.code && (pin.kind === d.kind || (pin.kind === 'timetable' && (d.kind === 'stop' || d.kind === 'landmark')));

export function results(query, { source, suggestions, pinned = () => [] }) {
  const q = query.trim();
  if (!q) return suggestions();
  const top = rank(pinned(), q);
  return [...top, ...rank(source(), q).filter((d) => !top.some((x) => samePlace(x, d)))].slice(0, MAX);
}

export const pickedText = (d) => (d.kind === 'room' || d.label === d.code ? d.code : d.label);

export const pickedStop = (d) => (d.kind === 'landmark' ? d.code : d.stopCode);

export function busesTabIndex(c) {
  if (!c) return [];
  const byCode = new Map(c.stops.map((s) => [s.code, s]));
  const longName = (code) => byCode.get(code)?.longName ?? byCode.get(code)?.name ?? code;
  const services = Object.entries(c.routes)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([svc, r]) => {
      const first = longName(r.seq[0]);
      return {
        kind: 'service',
        code: svc,
        label: svc,
        detail: r.loop ? t('Loop from {0}', first) : t('{0} to {1}', first, longName(r.seq.at(-1))),
      };
    });
  return [...services, ...stopIndex(c)];
}

export function stopIndex(c) {
  const aliases = new Map((c.destinations ?? []).filter((d) => d.kind === 'stop').map((d) => [d.code, d.aliases ?? []]));
  return c.stops.map((s) => ({
    kind: 'stop',
    code: s.code,
    stopCode: s.code,
    label: s.longName ?? s.name,
    aliases: [s.name.toLowerCase(), ...(aliases.get(s.code) ?? [])],
  }));
}
