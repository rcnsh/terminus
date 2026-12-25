import type { Env } from '../types.ts';
import { collectingMemo } from './collect.ts';
import { clientKey, json } from '../http.ts';
import { logClientTiming } from './analytics.ts';
import { readJson } from '../accounts/me.ts';
import { API_VERSION } from '../openapi.ts';
import {
  MAX_TIMING_MS,
  MAX_TIMING_SAMPLES,
  TIMING_CLIENTS,
  TIMING_CONNECTIONS,
  TIMING_METRICS,
  TIMING_PROTOCOLS,
  TIMING_STARTS,
} from '../timings-contract.ts';

export const TIMINGS_HEADER = 'x-terminus-timings';
export const PROTOCOL_HEADER = 'x-terminus-protocol';

const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}(-beta\.\d{1,3})?$/;

export interface TimingSample {
  metric: (typeof TIMING_METRICS)[number];
  ms: number;
  start: (typeof TIMING_STARTS)[number];
  connection: (typeof TIMING_CONNECTIONS)[number];
  protocol: (typeof TIMING_PROTOCOLS)[number];
}

const oneOf = <T extends string>(allowed: readonly T[], v: unknown): T | undefined => allowed.find((a) => a === v);

function parseSample(raw: unknown): TimingSample | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  const metric = oneOf(TIMING_METRICS, s.metric);
  const start = oneOf(TIMING_STARTS, s.start);
  const connection = s.connection === undefined ? 'unknown' : oneOf(TIMING_CONNECTIONS, s.connection);
  const protocol = s.protocol === undefined ? 'unknown' : oneOf(TIMING_PROTOCOLS, s.protocol);
  if (!metric || !start || !connection || !protocol) return null;
  if (typeof s.ms !== 'number' || !(s.ms >= 0 && s.ms <= MAX_TIMING_MS)) return null;
  return { metric, start, connection, protocol, ms: Math.round(s.ms) };
}

function parseSamples(raw: unknown): TimingSample[] | null {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_TIMING_SAMPLES) return null;
  const samples = raw.map(parseSample).filter((s) => s !== null);
  return samples.length === raw.length ? samples : null;
}

const lastKnown = new WeakMap<object, boolean>();

function protocolOf(req: Request): TimingSample['protocol'] | undefined {
  const major = /^HTTP\/(\d)/.exec((req.cf as IncomingRequestCfProperties | undefined)?.httpProtocol ?? '')?.[1];
  return oneOf(TIMING_PROTOCOLS, `http${major}`);
}

export function sayWhetherTimed(req: Request, env: Env, ctx: ExecutionContext, res: Response): void {
  const known = lastKnown.get(env.KV);
  if (known !== undefined) res.headers.set(TIMINGS_HEADER, known ? 'on' : 'off');
  const protocol = known && protocolOf(req);
  if (protocol) res.headers.set(PROTOCOL_HEADER, protocol);
  ctx.waitUntil(collectingMemo(env, 'timing').then((on) => lastKnown.set(env.KV, on)));
}

export async function handleClientTimings(req: Request, env: Env, nowMs: number): Promise<Response> {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405, { allow: 'POST' });
  const on = await collectingMemo(env, 'timing', nowMs);
  const said = { [TIMINGS_HEADER]: on ? 'on' : 'off' };
  if (!on) return new Response(null, { status: 204, headers: said });
  if (env.RL_PUBLIC && !(await env.RL_PUBLIC.limit({ key: `timings:${clientKey(req)}` })).success)
    return json({ error: 'too many requests, slow down' }, 429, { 'retry-after': '60' });
  const body = await readJson(req);
  const client = oneOf(TIMING_CLIENTS, body?.client);
  const version = client === 'web' ? API_VERSION : body?.version;
  const samples = parseSamples(body?.samples);
  if (!client || typeof version !== 'string' || !VERSION.test(version) || !samples)
    return json({ error: 'timings need client, version and 1 to 20 samples, each with metric, ms and start as documented' }, 400);
  for (const s of samples) logClientTiming(env, { client, version, ...s });
  return new Response(null, { status: 204, headers: said });
}
