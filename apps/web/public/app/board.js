import { Bar, Icon, html, useEffect, useId, useReducer, useState, widthOf } from '/assets/ui.js';
import { clock, inkOn, serverNow, sgtDate, t } from '/account/dom.js';
import { campus } from '/account/profile.js';

export const colorOf = (svc) => campus.get()?.routes[svc]?.color ?? '#8a939c';
export const svcVars = (color) => `--svc:${color};--svc-ink:${inkOn(color)}`;

const SEAT = '<path d="M6 20v-5.5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2V20M8 12.5V6a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v6.5"/>';
const PEOPLE =
  '<circle cx="8.5" cy="7.5" r="2.8"/><circle cx="16" cy="7.5" r="2.8"/><path d="M3.5 20v-1.5a4 4 0 0 1 4-4h2a4 4 0 0 1 4 4V20M14 14.5h3a4 4 0 0 1 4 4V20"/>';

export const mins = (s) => Math.max(1, Math.round(s / 60));

const approx = (quality) => quality === 'scheduled' || quality === 'stale';

export const etaText = (etaS, quality) => (approx(quality) ? t('~{0}', t('{0} min', mins(etaS))) : t('{0} min', mins(etaS)));

export function Crowd({ crowd }) {
  if (!crowd) return null;
  const word = { low: t('Seats'), medium: t('Busy'), high: t('Packed') }[crowd];
  if (!word) return null;
  return html`<span class=${`bt-crowd ${crowd}`}><${Icon} paths=${crowd === 'low' ? SEAT : PEOPLE} />${word}</span>`;
}

export function Quality({ r }) {
  if (r.etaS == null) return null;
  if (r.quality === 'live') return html`<span class="bt-live"><span class="dot"></span>${t('Live')}</span>`;
  if (r.quality === 'scheduled') return html`<span class="bt-sched">${t('Estimate')}</span>`;
  if (r.quality === 'stale') return html`<span class="bt-stale">${t('Last known')}</span>`;
  return null;
}

export function Big({ r }) {
  if (r.etaS == null) return html`<span class="bt-big none">${r.quality === 'unknown' ? t('No live times') : t('No time yet')}</span>`;
  const parts = (r.eta ?? etaText(r.etaS, r.quality)).split(/(\d+)/).filter(Boolean);
  if (!parts.some((x) => /^\d+$/.test(x))) return html`<span class="bt-big now">${r.eta}</span>`;
  return html`<span class="bt-big">${parts.map((x) => (/^\d+$/.test(x) ? x : html`<small>${x}</small>`))}</span>`;
}

const minutesSaid = (s) => (Math.round(s / 60) === 1 ? t('1 minute') : t('{0} minutes', Math.round(s / 60)));

export const endsHere = (r) => Boolean(r.ends) && r.etaS != null;

function saidWhere(b) {
  if (endsHere(b)) return t('Ends here');
  const end = b.towards?.at(-1);
  return b.dest ? b.dest.replaceAll('\u00a0', ' ') : end ? t('to {0}', end) : b.toText;
}

const saidBus = (b) => (b.paid ? t('Public bus {0}, fare applies', b.svc) : t('Bus {0}', b.svc));

export function saidRow(b) {
  const buses = [b, b.later?.[0], b.later?.[1]].map((bus, i) => {
    if (bus?.etaS == null) return null;
    if (bus.quality === 'live' && bus.etaS < 45) return i ? t('then {0}', t('Arriving')) : t('Arriving');
    const m = minutesSaid(Math.max(bus.etaS, bus.quality === 'live' ? 0 : 60));
    const w = approx(bus.quality)
      ? i === 0 && bus.quality === 'scheduled'
        ? t('about {0}, estimated', m)
        : t('about {0}', m)
      : i === 0
        ? t('{0}, live', m)
        : m;
    return i ? t('then {0}', w) : w;
  });
  const times = buses.filter(Boolean);
  if (!times.length) times.push(b.quality === 'unknown' ? t('No live times') : t('No time yet'));
  return [saidBus(b), saidWhere(b), ...times].join(t(', '));
}

export const THEN_MAX = 2;

export const thenText = (r) =>
  r.laterText ??
  (r.later?.length
    ? t(
        'then {0} min',
        r.later
          .slice(0, THEN_MAX)
          .map((x) => (approx(x.quality) ? t('~{0}', mins(x.etaS)) : mins(x.etaS)))
          .join(t(', ')),
      )
    : '');

export function Dest({ r }) {
  return (endsHere(r) ? null : r.towards.at(-1)) ?? t('Ends here');
}

export function ShortDest({ b }) {
  const end = b.towards?.at(-1);
  const words = endsHere(b) ? t('Ends here') : b.dest || (end ? t('to {0}', end) : b.toText);
  const i = b.destPlace && !endsHere(b) ? words.indexOf(b.destPlace) : -1;
  if (i < 0) return html`<span class="nb-to" aria-hidden="true">${words}</span>`;
  return html`<span class="nb-to" aria-hidden="true">${words.slice(0, i)}<b>${b.destPlace}</b>${words.slice(i + b.destPlace.length)}</span>`;
}

const NextStop = ({ r }) =>
  r.towards?.length === 2 && !endsHere(r) ? html`<span class="bt-next">${t('Next stop {0}', r.towards[0])}</span>` : null;

export const LiveDot = () => html`<span class="dot bt-dot" role="img" aria-label=${t('Live')}></span>`;

export function Chip({ svc, color, paid, cls = '' }) {
  return html`<span class=${`svc-tag ${cls}`} style=${svcVars(color ?? colorOf(svc))}>${svc}${paid && html`<span class="fare" role="img" aria-label=${t('Public bus, fare applies')}>$</span>`}</span>`;
}

const WEEKDAYS = () => [t('Sunday'), t('Monday'), t('Tuesday'), t('Wednesday'), t('Thursday'), t('Friday'), t('Saturday')];

const whyStopped = (r) => {
  if (r.quality === 'unknown') return t('No live times');
  return r.stopped === 'notYet' ? t('Not running yet') : r.stopped === 'noService' ? t('No service today') : t('Stopped for today');
};

export function stoppedWords(r, now = serverNow()) {
  const { resumesAt } = r;
  const first = whyStopped(r);
  if (!resumesAt) return [first, null];
  const at = Date.parse(resumesAt);
  const time = clock(resumesAt);
  const day = sgtDate(at);
  if (day === sgtDate(now)) return [first, t('Starts at {0}', time)];
  if (day === sgtDate(now + 86_400_000)) return [first, t('Back tomorrow at {0}', time)];
  return [first, t('Back {0} at {1}', WEEKDAYS()[new Date(at + 8 * 3600_000).getUTCDay()], time)];
}

export const NEXT = '<path d="m9 6 6 6-6 6"/>';
export const PIN = '<path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11Z"/><circle cx="12" cy="10" r="2.3"/>';
export const PUSHPIN =
  '<g transform="rotate(42 12 12)" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"><path d="M12 15v7"/><path d="M7.5 3.5h9L16 10l2.5 3v2h-13v-2L8 10Z"/></g>';

function look(r, cls, chevron, picked) {
  const on = picked === true;
  return {
    cls: `${cls}${chevron ? ' go' : ''}${on ? ' picked' : ''}`,
    style: on ? svcVars(r.color ?? colorOf(r.svc)) : undefined,
    pressed: picked == null ? undefined : String(on),
    chev: chevron ? html`<${Icon} paths=${NEXT} class="bt-go" />` : null,
  };
}

const COUNTED_FROM_MS = 30_000;
const isNewDay = (got, now) => sgtDate(got) < sgtDate(now);
export const hasPassed = (at, now) => Date.parse(at) <= now;

export function stoppedOn(x, got, now) {
  if (!x.stopped || !isNewDay(got, now)) return x;
  return { ...x, stopped: x.resumesAt && sgtDate(Date.parse(x.resumesAt)) === sgtDate(now) ? 'notYet' : 'noService' };
}

export function byHours(r, now) {
  const hours = r?.offHours ?? [];
  const i = hours.findLastIndex(({ from }) => hasPassed(from, now));
  if (i < 0 || (i === 0 && r.running === false)) return r;
  const { until } = hours[i];
  if (hasPassed(until, now)) return { ...r, endsAt: hours[i + 1]?.from ?? null };
  const noTimes = { etaS: null, eta: null, later: [], laterText: null, crowd: null, ends: false };
  return { ...r, ...noTimes, running: false, stopped: 'ended', quality: 'unknown', resumesAt: until, endsAt: null };
}

export function aged(raw, got, now, oldMs = COUNTED_FROM_MS) {
  const r = byHours(raw, now);
  const isOld = now - got > oldMs;
  const noTime = isOld ? 'unknown' : 'scheduled';
  if (r?.running === false) {
    if (!hasPassed(r.resumesAt, now)) return stoppedOn(r, got, now);
    return { ...r, running: true, quality: noTime };
  }
  if (!r || (!isOld && (now - got <= COUNTED_FROM_MS || r.etaS == null))) return r;
  const s = (now - got) / 1000;
  const on = (x) => ({ ...x, etaS: x.etaS - s, eta: null, ...(isOld && x.quality === 'live' && { quality: 'stale' }) });
  const later = r.later?.map(on).filter((x) => x.etaS > 0);
  const row = { ...on(r), old: isOld, laterText: null, later };
  const goesWhileLive = r.quality === 'live' && oldMs > COUNTED_FROM_MS && r.etaS * 1000 <= oldMs;
  if (r.etaS != null && row.etaS > (goesWhileLive ? 0 : -60)) return { ...row, etaS: Math.max(0, row.etaS) };
  const next = later?.shift();
  return { ...row, etaS: next?.etaS ?? null, quality: next?.quality ?? noTime, crowd: null, ends: false };
}

const startsAt = (r) => Date.parse(r.resumesAt) || Number.MAX_SAFE_INTEGER;
const isStopped = (r, now) => r.running === false && !hasPassed(r.resumesAt, now);

export function splitBoard(raw, now) {
  const board = raw.map((r) => byHours(r, now));
  const starts = (r) => (r.running === false ? { ...r, running: true, quality: 'scheduled' } : r);
  return {
    running: board.filter((r) => !isStopped(r, now)).map(starts),
    stopped: board.filter((r) => isStopped(r, now)).sort((a, b) => startsAt(a) - startsAt(b)),
  };
}

const LONGEST_TIMER_MS = 2 ** 31 - 1;

export function useTurns(starts) {
  const [, redraw] = useReducer((n) => n + 1, 0);
  const now = serverNow();
  const next = starts?.words.map((w) => Date.parse(w.from)).find((from) => from > now);
  useEffect(() => {
    if (!next) return;
    const timer = setTimeout(redraw, Math.min(next - serverNow() + 50, LONGEST_TIMER_MS));
    return () => clearTimeout(timer);
  }, [next]);
  return now;
}

export const CHEVRON_DOWN = '<path d="m6 9 6 6 6-6"/>';

function StartRow({ r, said, onPick, picked }) {
  const on = picked === true;
  const body = html`
    <span class="sr-only">${said}</span>
    <span class="svc-col" aria-hidden="true"><${Chip} svc=${r.svc} color=${r.color} paid=${r.paid} /></span>
    <span class="st-words"><${ShortDest} b=${r} /><span class="st-time" aria-hidden="true">${r.resumesAt && clock(r.resumesAt)}</span></span>
  `;
  if (r.paid) return html`<div class="st-row">${body}</div>`;
  return html`<button type="button" class=${`st-row${on ? ' picked' : ''}`} style=${on ? svcVars(r.color ?? colorOf(r.svc)) : undefined} aria-pressed=${picked == null ? undefined : String(on)} onClick=${() => onPick(r.svc)}>${body}</button>`;
}

export function Starts({ starts, rows, now, alone, onPick, picked }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const words = starts?.words.findLast((w) => Date.parse(w.from) <= now) ?? starts?.words[0];
  if (!rows.length || !words) return null;
  const dayOf = (r) => words.days.find(({ until }) => !until || Date.parse(r.resumesAt) < Date.parse(until));
  const shown = alone || open;
  return html`
    ${starts.note && html`<p class="st-note">${starts.note}</p>`}
    ${
      !alone &&
      html`<button type="button" class="st-more" aria-expanded=${String(open)} aria-controls=${open ? id : undefined} onClick=${() => setOpen(!open)}>
        <span>${words.title}</span><${Icon} paths=${CHEVRON_DOWN} class="chev" />
      </button>`
    }
    ${
      shown &&
      html`<div class=${alone ? 'starts' : 'starts opened'} id=${id}>
        ${words.days.map((day) => {
          const mine = rows.filter((r) => dayOf(r) === day);
          return (
            mine.length > 0 &&
            html`<div class="st-head" aria-hidden="true" key=${day.label}><span>${starts.heading}</span><span>${day.label}</span></div>
              ${mine.map((r) => {
                const said = [saidBus(r), saidWhere(r), starts.heading, day.label, r.resumesAt && clock(r.resumesAt)];
                return html`<${StartRow} key=${`${r.svc} ${r.toText}`} r=${r} said=${said.filter(Boolean).join(t(', '))} onPick=${onPick} picked=${picked === undefined ? undefined : r.svc === picked} />`;
              })}`
          );
        })}
      </div>`
    }
  `;
}

export function Row({ r, onPick, chevron = false, picked }) {
  const cls = `bt-row run${r.old ? ' old' : ''}`;
  const live = r.quality === 'live' && r.etaS != null;
  const body = html`
    <${Chip} svc=${r.svc} color=${r.color} paid=${r.paid} cls="bt-chip" />
    <span class="bt-text">
      <span class="bt-dir"><${Dest} r=${r} /></span>
      <span class="bt-meta"><${NextStop} r=${r} />${!live && html`<${Quality} r=${r} />`}<${Crowd} crowd=${r.crowd} /></span>
    </span>
    <span class="bt-at">${live && html`<${LiveDot} />`}<${Big} r=${r} /></span>
    <span class="bt-then">${thenText(r)}</span>
  `;
  if (r.paid) return html`<div class=${cls}>${body}</div>`;
  const l = look(r, cls, chevron, picked);
  return html`<button type="button" class=${l.cls} style=${l.style} aria-pressed=${l.pressed} onClick=${() => onPick(r.svc)}>${body}${l.chev}</button>`;
}

export const WaitingRows = ({ services, n = 3, chevron = false }) =>
  (services?.length ? services : Array.from({ length: n }, () => null)).map(
    (svc, i) => html`
      <div class=${`bt-row run${chevron ? ' go' : ''}`} key=${svc ?? i}>
        ${svc ? html`<${Chip} svc=${svc} cls="bt-chip" />` : html`<span class="svc-tag bt-chip sk"></span>`}
        <span class="bt-text"><span class="bt-dir"><${Bar} w=${widthOf(['62%', '48%', '56%', '42%'], i)} /></span><span class="bt-meta"><${Bar} w="6.5rem" /><span class="sk round sk-pill"></span></span></span>
        <span class="bt-at"><span class="bt-big"><${Bar} w=${widthOf(['3.4rem', '3rem', '3.8rem'], i)} h="0.62em" /></span></span>
        <span class="bt-then"><${Bar} w="5.5rem" /></span>
        ${chevron && html`<${Icon} paths=${NEXT} class="bt-go sk-go" />`}
      </div>
    `,
  );

export const ServicesSkeleton = ({ n = 6 }) => html`
  <div class="card bt-services">
    ${Array.from(
      { length: n },
      (_, i) => html`<div class="bt-service" key=${i}>
        <span class="bt-service-chip"><span class="svc-tag bt-chip sk"></span></span>
        <span class="bt-service-text"
          ><span class="bt-service-name"><${Bar} w=${widthOf(['70%', '58%', '64%', '52%', '66%', '60%'], i)} /></span
          ><span class="bt-service-via"><${Bar} w=${widthOf(['50%', '62%', '44%', '56%', '48%', '40%'], i)} /></span
        ></span>
        <span class="bt-out"><${Bar} w="2.8rem" /></span>
        <${Icon} paths=${NEXT} class="bt-go sk-go" />
      </div>`,
    )}
  </div>
`;
