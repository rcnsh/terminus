import { CALLS } from './timing.ts';
import type { Took } from './timing.ts';

export type Exposure = 'phases' | 'total' | 'none';

export const API_ROUTES: ReadonlyMap<string, Exposure> = new Map([
  ['/api/next', 'phases'],
  ['/api/trip', 'phases'],
  ['/api/arrivals', 'phases'],
  ['/api/buses', 'phases'],
  ['/api/lines', 'phases'],
  ['/api/line', 'phases'],
  ['/api/campus', 'phases'],
  ['/api/stops/pairs', 'phases'],
  ['/api/status.json', 'phases'],
  ['/api/openapi.json', 'phases'],
  ['/api/auth/config', 'phases'],
  ['/api/errors', 'total'],
  ['/api/timings', 'total'],

  ['/api/me', 'phases'],
  ['/api/me/next', 'phases'],
  ['/api/me/day', 'phases'],
  ['/api/me/nearby', 'phases'],
  ['/api/me/stops', 'phases'],
  ['/api/me/profile', 'phases'],
  ['/api/me/once', 'phases'],
  ['/api/me/import', 'phases'],
  ['/api/me/signal', 'phases'],
  ['/api/me/step', 'phases'],
  ['/api/me/choice', 'phases'],
  ['/api/me/choices', 'phases'],
  ['/api/me/notice', 'phases'],
  ['/api/me/history', 'phases'],
  ['/api/me/feedback', 'phases'],
  ['/api/me/export', 'phases'],
  ['/api/me/push/key', 'phases'],
  ['/api/me/push', 'total'],
  ['/api/me/pair-code', 'total'],
  ['/api/me/keys', 'total'],
  ['/api/me/keys/{id}', 'total'],
  ['/api/me/devices', 'total'],
  ['/api/me/devices/{id}', 'total'],
  ['/api/me/sessions', 'total'],

  ['/api/auth/login', 'none'],
  ['/api/auth/code', 'none'],
  ['/api/auth/anon', 'none'],
  ['/api/auth/anon/web', 'none'],
  ['/api/auth/app/start', 'none'],
  ['/api/auth/app/poll', 'none'],
  ['/api/auth/app/code', 'none'],
  ['/api/auth/app/merge', 'none'],
  ['/api/auth/logout', 'none'],
  ['/api/pair', 'none'],
  ['/api/pair/check', 'none'],

  ['/api/health', 'none'],
  ['/api/admin/stats', 'none'],
  ['/api/admin/appversion', 'none'],
  ['/api/admin/collect', 'none'],
  ['/api/admin/where', 'none'],
  ['/api/admin/crashes/dismiss', 'none'],
  ['/api/admin/reports/delete', 'none'],
  ['/api/admin/passkey/challenge', 'none'],
  ['/api/admin/passkey/register', 'none'],
  ['/api/admin/passkey/signin', 'none'],
  ['/api/timelapse/days', 'none'],
  ['/api/timelapse/days/{date}', 'none'],
]);

const WITH_ID = [...API_ROUTES.keys()]
  .filter((r) => r.endsWith('}'))
  .map((route) => ({ route, prefix: route.slice(0, route.indexOf('{')) }));

export const UNKNOWN_ROUTE = 'other';

export function routeLabel(path: string): string {
  if (API_ROUTES.has(path)) return path;
  return WITH_ID.find(({ prefix }) => path.startsWith(prefix))?.route ?? UNKNOWN_ROUTE;
}

const REFUSED: ReadonlySet<number> = new Set([401, 403, 429]);

const SITE_ROUTES = ['/map/', '/download/'];

export const siteLabel = (path: string): string =>
  path === '/' ? path : `${SITE_ROUTES.find((prefix) => path.startsWith(prefix)) ?? '/page/'}*`;

export function exposureOf(route: string, status: number): Exposure {
  const allowed = API_ROUTES.get(route) ?? 'none';
  if (allowed === 'none' || REFUSED.has(status)) return 'none';
  return (status >= 200 && status < 300) || status === 304 ? allowed : 'total';
}

export function serverTiming(exposure: Exposure, t: Took): string | null {
  if (exposure === 'none') return null;
  const total = `total;dur=${t.totalMs}`;
  if (exposure === 'total') return total;
  const bindings = CALLS.filter((c) => t.calls[c] > 0).map((c) => `${c};dur=${t.ms[c]};desc="${t.calls[c]}"`);
  return [
    `auth;dur=${t.authMs}`,
    `d1;dur=${t.d1Ms};desc="${t.statements}"`,
    `gate;dur=${t.gateMs}`,
    ...bindings,
    `compute;dur=${t.computeMs}`,
    total,
    ...(t.nth === 1 ? ['cold'] : []),
  ].join(', ');
}
