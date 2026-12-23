import { timingSwitch, timings } from '../account/dom.js';
import { local } from './storage.js';

export const EVERY_MS = 60_000;
export const MOST = 20;
export const METRICS = new Set([
  'launch_first_frame',
  'launch_first_card',
  'launch_fresh_card',
  'start_tap_next_screen',
  'onboarding_first_card',
  'tab_switch',
  'map_first_frame',
  'map_first_bus',
  'profile_save',
  'request_total',
  'check_passed',
]);
const SENT_KEY = 'terminus.timingsSent';
let lastSent = 0;
let running = false;

function waitMs() {
  const since = Date.now() - Math.max(lastSent, Number(local.get(SENT_KEY)));
  return since >= 0 && since < EVERY_MS ? EVERY_MS - since : 0;
}

function randomFew(list) {
  const few = [];
  while (list.length && few.length < MOST) few.push(...list.splice(Math.floor(Math.random() * list.length), 1));
  return few;
}

export function flush() {
  if (!timingSwitch.on || !globalThis.terminusErrorReports?.on) timings.length = 0;
  if (!timings.length || waitMs() > 0) return;
  const samples = randomFew(timings.splice(0).filter(({ metric }) => METRICS.has(metric))).map(({ metric, ms, start, network }) => ({
    metric,
    ms: Math.round(ms),
    start,
    connection: network === 'wifi' || network === 'cellular' ? network : 'unknown',
  }));
  if (!samples.length) return;
  lastSent = Date.now();
  local.set(SENT_KEY, String(lastSent));
  fetch('/api/timings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'omit',
    keepalive: true,
    body: JSON.stringify({ client: 'web', version: 'web', samples }),
  })
    .then((res) => {
      if (res.headers.get('x-terminus-timings') !== 'off') return;
      timingSwitch.on = false;
      timings.length = 0;
    })
    .catch(() => {});
}

function tick() {
  flush();
  setTimeout(tick, waitMs() || EVERY_MS);
}

export function start() {
  if (running) return;
  running = true;
  setTimeout(tick, waitMs() || EVERY_MS);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush());
  addEventListener('pagehide', flush);
}
