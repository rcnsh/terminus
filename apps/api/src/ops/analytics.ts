import type { Answer, Env } from '../types.ts';
import { analyticsEnabled, writeRow } from '../analytics-rows.ts';
import type { RowFields } from '../analytics-rows.ts';
import { CALLS, called, timed } from '../timing.ts';
import type { Call, Took } from '../timing.ts';

export { analyticsEnabled };

export function logAnswer(env: Env, quality: Answer['quality']): void {
  writeRow(env, 'answer', { quality });
}

export function logNextTook(env: Env, tookMs: number): void {
  writeRow(env, 'next', { tookMs: Math.max(0, Math.round(tookMs)) });
}

export function logError(env: Env, path: string): void {
  const parts = path.split('/');
  const route = parts.slice(0, parts[1] === 'api' ? 4 : 3).join('/') || '/';
  writeRow(env, 'error', { route });
}

export function logCronError(env: Env, step: string, reason?: string): void {
  writeRow(env, 'error', reason ? { route: `cron ${step}`, reason } : { route: `cron ${step}` });
}

export type PollOutcome = 'upstream' | 'error' | 'hit' | 'stale' | 'failed' | 'skipped' | 'retry';

export function logPoll(env: Env, outcome: PollOutcome, svc: string, buses: number): void {
  writeRow(env, 'timelapse', { outcome, svc, buses });
}

export type ActiveRow = RowFields<'active'> & { scope: 'all' | 'app' | 'version' };

export function logActive(env: Env, row: ActiveRow): void {
  writeRow(env, 'active', row);
}

export interface AppErrorRow {
  platform: string;
  version: string;
  fingerprint: string;
  type: string;
  message: string;
  stack: string;
  os: string;
  fatal: boolean;
}

export function logAppError(env: Env, r: AppErrorRow): void {
  writeRow(env, 'apperror', { ...r, n: 1, fatal: r.fatal ? 1 : 0 });
}

export type ClientTimingRow = RowFields<'clienttiming'>;

export function logClientTiming(env: Env, r: ClientTimingRow): void {
  writeRow(env, 'clienttiming', r);
}

const METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'POST', 'PUT', 'DELETE']);

const callFields = ({ ms, calls }: Took) =>
  Object.fromEntries(CALLS.flatMap((c) => [[`${c}Ms`, ms[c]] as const, [`${c}Calls`, String(calls[c])] as const])) as Record<
    `${Call}Ms`,
    number
  > &
    Record<`${Call}Calls`, string>;

const nthBand = (nth: number): string => (nth <= 1 ? '1' : nth <= 10 ? '2-10' : nth <= 100 ? '11-100' : '101+');

const COLO = /^[A-Z]{3}$/;

export function ingressOf(req: Request): string {
  const colo = (req.cf as IncomingRequestCfProperties | undefined)?.colo;
  return typeof colo === 'string' && COLO.test(colo) ? colo : '';
}

export function logRequest(env: Env, route: string, req: Request, status: number, took: Took): void {
  writeRow(env, 'request', {
    route,
    method: METHODS.has(req.method) ? req.method : 'other',
    status: status === 429 ? '429' : `${Math.floor(status / 100)}xx`,
    totalMs: took.totalMs,
    authMs: took.authMs,
    d1Ms: took.d1Ms,
    gateMs: took.gateMs,
    computeMs: took.computeMs,
    statements: took.statements,
    ...callFields(took),
    sqlMs: took.sqlMs === null ? -1 : Math.round(took.sqlMs * 100) / 100,
    cold: took.nth === 1 ? 1 : 0,
    isolateS: took.isolateS,
    isolateNth: nthBand(took.nth),
    d1Region: took.d1Region,
    d1Colo: took.d1Colo,
    ingress: ingressOf(req),
  });
}

export async function aeSql(env: Env, q: string, fetchImpl: typeof fetch = fetch): Promise<Record<string, unknown>[]> {
  const res = await called('other', () =>
    fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/analytics_engine/sql`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.ANALYTICS_TOKEN}` },
      body: q,
    }),
  );
  if (!res.ok) throw new Error(`Analytics Engine answered ${res.status}`);
  return ((await timed('other', () => res.json())) as { data: Record<string, unknown>[] }).data;
}

export function aeTime(s: unknown): number {
  const text = String(s);
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text.replace(' ', 'T')}Z`);
}
