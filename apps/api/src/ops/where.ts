import type { Env } from '../types.ts';
import { isOperator } from './admin.ts';
import { ingressOf } from './analytics.ts';
import { json } from '../http.ts';
import { PROBE_PING, PROBE_WHERE, runningColo } from '../whereabouts.ts';

export const PROBE_HINTS = ['apac', 'apac-se'] as const;
export type ProbeHint = (typeof PROBE_HINTS)[number];

export const PINGS = 10;
const PROBE_TIMEOUT_MS = 8_000;

export const probeName = (hint: ProbeHint): string => `placement probe ${hint}`;

interface Placed {
  colo: string | null;
  firstMs: number;
  pingsMs: number[];
  meanMs: number;
}

const tenths = (ms: number): number => Math.round(ms * 10) / 10;

async function placed(ns: DurableObjectNamespace | undefined, hint: ProbeHint): Promise<Placed | null> {
  if (!ns) return null;
  const stub = ns.get(ns.idFromName(probeName(hint)), { locationHint: hint });
  const ask = async (path: string): Promise<{ res: Response; ms: number }> => {
    const from = performance.now();
    const res = await stub.fetch(`https://probe.internal${path}`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return { res, ms: performance.now() - from };
  };
  try {
    const first = await ask(PROBE_PING);
    const { colo } = await (await ask(PROBE_WHERE)).res.json<{ colo: string | null }>();
    const pings: number[] = [];
    for (let i = 0; i < PINGS; i++) pings.push((await ask(PROBE_PING)).ms);
    return { colo, firstMs: tenths(first.ms), pingsMs: pings.map(tenths), meanMs: tenths(pings.reduce((a, b) => a + b, 0) / PINGS) };
  } catch (err) {
    console.error('placement probe failed', err instanceof Error ? err.message : String(err));
    return null;
  }
}

export async function handleWhere(req: Request, url: URL, env: Env, nowMs: number): Promise<Response> {
  if (!(await isOperator(env, req, nowMs))) return json({ error: 'not found' }, 404);
  if (req.method !== 'GET') return json({ error: 'method not allowed' }, 405, { allow: 'GET' });
  const hint = PROBE_HINTS.find((h) => h === url.searchParams.get('hint'));
  if (!hint) return json({ error: 'hint must be apac or apac-se' }, 400);
  const colo = await runningColo();
  const ingress = ingressOf(req) || null;
  const placement = colo && ingress ? (colo === ingress ? 'local' : 'remote') : null;
  const feedGate = await placed(env.FEED_GATE, hint);
  const trip = await placed(env.TRIPS, hint);
  return json({ hint, worker: { colo, ingress, placement }, objects: { feedGate, trip } }, 200, { 'cache-control': 'no-store' });
}
