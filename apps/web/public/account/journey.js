import { Bar, Fill, Icon, MARK, html, useEffect, useState } from '../assets/ui.js';
import { clock, inkOn, sentences, serverNow, t } from './dom.js';
import { journeyForDisplay } from './freshness.js';
import { Celestial, Horizon } from './sky.js';

export const WALKER =
  '<circle cx="13" cy="4" r="2" fill="currentColor"/><path d="M12 8l-2 6-3 7M10 14l3 3v4M7 12l2-4h3l2 3 3 1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>';

export const PIN = '<path d="M20 10c0 5-8 12-8 12s-8-7-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>';

export function walkingTo(s) {
  const apple = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent);
  return apple
    ? `https://maps.apple.com/?daddr=${s.lat},${s.lon}&dirflg=w`
    : `https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lon}&travelmode=walking`;
}

export function secondsToLeave(a, j, now) {
  if (a.card.phase === 'waiting') return null;
  const at = a.leave ? Date.parse(a.leave.at) : null;
  if (at == null || j.leave == null || now >= at) return null;
  return Math.floor((at - now) / 1000);
}

export function leaveIn(a, j, now) {
  if (a.card.phase === 'waiting') return a.card.leaveBy ?? t('Leave now');
  const left = secondsToLeave(a, j, now);
  if (left === null) return a.card.onFoot?.headline ?? t('Leave now');
  if (left >= 120) return t('Leave in {0} min', Math.round(left / 60));
  if (left >= 60) return t('Leave in {0} min {1} s', Math.floor(left / 60), left % 60);
  return t('Leave in {0} s', Math.max(1, left));
}

export function leaveTime(a, j, now) {
  const left = secondsToLeave(a, j, now);
  if (left === null) return null;
  if (left >= 120) return t('{0} min', Math.round(left / 60));
  if (left >= 60) return t('{0} min {1} s', Math.floor(left / 60), left % 60);
  return t('{0} s', Math.max(1, left));
}

function LeaveHead({ a, j, now, late }) {
  const text = leaveIn(a, j, now);
  const time = leaveTime(a, j, now);
  const at = time ? text.indexOf(time) : -1;
  if (late || at < 0) return html`<h2 class=${`lead${late || (time || a.card.onFoot?.headline ? '' : ' go')}`}>${text}</h2>`;
  return html`<h2 class="lead">${text.slice(0, at)}<span class="go">${time}</span>${text.slice(at + time.length)}</h2>`;
}

export function spokenJourney(a, now) {
  const j = a.card.journey;
  const left = secondsToLeave(a, j, now);
  const head =
    a.card.phase === 'waiting' || left === null
      ? leaveIn(a, j, now)
      : left < 600
        ? t('Leave in {0} min', Math.max(1, Math.round(left / 60)))
        : (a.card.leaveBy ?? t('Leave in {0} min', Math.round(left / 300) * 5));
  const saysWalk = Boolean(a.card.onFoot?.headline);
  const walk = saysWalk ? backup(j) : walkText(j);
  const how = j.bus ? `${named(j.bus)} ${t('from {0}', j.bus.stop)} ${j.bus.board}` : walk;
  const arrival = a.card.late || saysWalk ? arrive(j) : null;
  return sentences([to(a, j), head, how, j.change?.changeText, j.change && secondBus(j.change), arrival]);
}

export const by = (a, j, now) => (a.card.phase !== 'waiting' && a.leave && j.leave && now < Date.parse(a.leave.at) ? j.byText : null);

export const to = (a, j) => j.title;
export const startsAt = (a) => t(a.dest?.place ? 'arrive by {0}' : 'starts {0}', clock(a.timing.classAt));
export const arrive = (j) => j.arriveText;
export const arriveWhere = (j) => j.arriveWhere;
export const walkText = (j) => j.walkText;
export const walkEndText = (j) => j.walkEndText;
export const rideText = (j) => j.rideText;
export const backup = (j) => (j.bus ? null : j.backupText);

export function busIn(j, now) {
  if (!j.boardAt) return null;
  const left = Math.floor((Date.parse(j.boardAt) - now) / 1000);
  if (left <= 0) return null;
  if (left >= 120) return t('in {0} min', Math.round(left / 60));
  return left >= 60 ? t('in {0} min {1} s', Math.floor(left / 60), left % 60) : t('in {0} s', left);
}

const crowdOf = (a) => (a.card.kind !== 'class' ? a.card.crowd : null);

const LiveTags = ({ live, crowd }) =>
  html`${live && html`<span class="tag live"><span class="dot"></span>${t('Live')}</span>`}${crowd && html`<span class="tag">${crowd}</span>`}`;

export const Badge = ({ bus }) =>
  html`<span class="bus-badge" style=${{ background: bus.color, color: inkOn(bus.color) }}>${bus.svc}${bus.paid ? html`<span class="fare" role="img" aria-label=${t('Public bus, fare applies')}>$</span>` : ''}</span>`;
export const named = (bus) => (bus.paid ? `${bus.svc} ($)` : bus.svc);
const secondBus = (c) => `${named(c.bus)} ${t('from {0}', c.stop)} ${c.bus.board}`;

function useNow(a, j) {
  const [now, setNow] = useState(serverNow());
  useEffect(() => {
    const soon = [a.leave?.at, j.boardAt]
      .filter(Boolean)
      .map(Date.parse)
      .filter((x) => x > now);
    const next = soon.length ? Math.min(...soon) : null;
    const id = setTimeout(() => setNow(serverNow()), next != null && next - now < 150_000 ? 1_000 : 15_000);
    return () => clearTimeout(id);
  }, [now, a.leave?.at, j.boardAt]);
  return now;
}

const dueIn = (j, now) => (j.boardAt ? Math.floor((Date.parse(j.boardAt) - now) / 1000) : 0);

function onTheRoad(j, now) {
  if (!j.bus) return {};
  return { stop: true, bus: { color: j.bus.color, live: j.live, far: Math.max(0, dueIn(j, now)) / 900 } };
}

export function roadWords(j, left, stop) {
  const n = Math.max(1, Math.round(left / 60));
  if (left <= 0) return t('from {0}', stop);
  if (!j.live) return t('reaches {0} in about {1} min', stop, n);
  return left < 45 ? t('arriving at {0}', stop) : t('reaches {0} in {1} min', stop, n);
}

function RoadLine({ j, now }) {
  const text = roadWords(j, dueIn(j, now), MARK);
  return html`<div class="road-line"><${Badge} bus=${j.bus} /><span><${Fill} text=${text} parts=${[html`<strong>${j.bus.stop}</strong>`]} /></span></div>`;
}

export function Journey({ a, sky = false, lead = null, steps = null }) {
  const j = journeyForDisplay(a);
  const now = useNow(a, j);
  const late = a.card.late ? ' late' : '';
  const top = (head) =>
    sky
      ? html`<div class="sky-head"><${Celestial} />${lead}${head}</div><${Horizon} ...${onTheRoad(j, now)} shuttle=${false} />${j.bus && html`<${RoadLine} j=${j} now=${now} />`}`
      : html`${lead}${head}`;
  return html`
    <div class="journey">
      <${Steps} a=${a} j=${j} now=${now} late=${late} top=${top} />
      ${a.card.estimate && html`<div class="small-print">${a.card.estimate}</div>`}
      ${j.bus && !j.live && a.card.quality && html`<div class="note">${a.card.quality}</div>`}
      ${a.card.onFoot && html`<${WalkButton} onFoot=${a.card.onFoot} to=${a.card.walkTo} />`}
      ${steps}
    </div>
  `;
}

export function WalkButton({ onFoot, to: end }) {
  const words = html`<${Icon} paths=${end ? WALKER : PIN} />${onFoot.button}`;
  return end
    ? html`<a class="btn accent wide walk-go" href=${walkingTo(end)} target="_blank" rel="noopener">${words}</a>`
    : html`<a class="btn accent wide walk-go" href=${`/app/#map/stop/${encodeURIComponent(onFoot.stop.code)}`}>${words}</a>`;
}

const place = (j) => j.place ?? j.to.split(' @ ')[0];

function Steps({ a, j, now, late, top }) {
  const b = backup(j);
  const under = [by(a, j, now), j.slack].filter(Boolean).join(' · ');
  const crowd = crowdOf(a);
  const soon = busIn(j, now);
  return html`
    ${top(html`
      <div class="where">${to(a, j)}</div>
      <${LeaveHead} a=${a} j=${j} now=${now} late=${late} />
      ${
        (under || j.live || crowd) &&
        html`<div class="steps-under">
        ${under && html`<span class=${`under${late}`}>${under}</span>`}
        <${LiveTags} live=${j.live} crowd=${crowd} />
      </div>`
      }
    `)}
    <ol class="line">
      ${
        j.walk &&
        html`<${LinePoint} time=${j.leave ?? t('now')} dot="start" line="walk" below=${walkText(j)}><strong>${t('Leave')}</strong><//>`
      }
      ${
        j.bus &&
        html`<${LinePoint}
        time=${j.bus.board}
        dot=${j.walk ? 'stop' : 'start'}
        line="ride"
        color=${j.bus.color}
        below=${j.change ? j.change.firstRideText : (rideText(j) ?? '')}
        ><span class="bus-line"><strong>${j.bus.stop}</strong><${Badge} bus=${j.bus} />${soon && html`<small>${soon}</small>`}</span><//
      >`
      }
      ${
        j.change &&
        html`<${LinePoint} time=${j.change.bus.board} dot="stop" line="ride" color=${j.change.bus.color} below=${[j.change.changeText, j.change.rideText].join(' · ')}
        ><span class="bus-line"><strong>${j.change.stop}</strong><${Badge} bus=${j.change.bus} /></span><//
      >`
      }
      ${j.bus && j.walkEnd && html`<${LinePoint} time=${j.arriveStop ?? ''} dot="stop" line="walk" below=${walkEndText(j)}><strong>${j.toStop}</strong><//>`}
      <${LinePoint} time=${j.arrive ?? ''} dot="end" late=${Boolean(late)}><strong>${!j.bus || j.walkEnd ? place(j) : j.toStop}</strong><//>
    </ol>
    ${
      b &&
      html`<p class="backup-line">
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4.5" y="3" width="15" height="15" rx="3"/><path d="M4.5 11h15M8 21v-3M16 21v-3"/><circle cx="8.5" cy="14.5" r="1" fill="currentColor"/><circle cx="15.5" cy="14.5" r="1" fill="currentColor"/></svg
      ><span>${b}</span>
    </p>`
    }
  `;
}

const LinePoint = ({ time, dot, line = null, color = null, below = '', late = false, children }) => html`
  <li class=${['pt', dot, line, late ? 'late' : ''].filter(Boolean).join(' ')} style=${color ? { '--ride': color } : undefined}>
    <span class="time">${time}</span>
    <span class="rail" aria-hidden="true"></span>
    <span class="what">${children}${below && html`<small>${below}</small>`}</span>
  </li>
`;

const ANY_TRIP = { walk: true, bus: true };

const pointsOf = (j) =>
  [
    j.walk && { line: 'walk', what: '4rem', below: '6rem' },
    j.bus && { line: 'ride', what: '7rem', below: '5.5rem' },
    j.change && { line: 'ride', what: '7rem', below: '9rem' },
    j.bus && j.walkEnd && { line: 'walk', what: '5.5rem', below: '6rem' },
    { line: null, what: '5.5rem', below: null },
  ]
    .filter(Boolean)
    .map((point, i) => ({ ...point, dot: point.line === null ? 'end' : i === 0 ? 'start' : 'stop' }));

const SkPoint = ({ dot, line, what, below }) => html`
  <li class=${['pt', dot, line].filter(Boolean).join(' ')}>
    <span class="time"><${Bar} w="3.2rem" /></span>
    <span class="rail"></span>
    <span class="what"><strong><${Bar} w=${what} /></strong>${below && html`<small><${Bar} w=${below} /></small>`}</span>
  </li>
`;

export const StepSkeleton = () => html`
  <div class="compare" aria-hidden="true"><span class="btn small sk">…</span></div>
`;

export function JourneySkeleton({ j, sky = false, print = false, steps = false }) {
  const trip = j ?? ANY_TRIP;
  const points = pointsOf(trip);
  return html`
    <div class="journey sk-card" aria-hidden="true">
      ${sky && trip.bus && html`<div class="road-line"><span class="bus-badge sk">R2</span><${Bar} w="52%" /></div>`}
      <ol class="line">${points.map((p) => html`<${SkPoint} ...${p} />`)}</ol>
      ${trip.backupText && html`<p class="backup-line"><${Bar} w="64%" /></p>`}
      ${print && html`<div class="small-print"><${Bar} w="88%" /></div>`}
      ${steps && html`<div class="step-row"><${StepSkeleton} /></div>`}
    </div>
  `;
}
