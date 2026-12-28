import { CALLS } from './timing.ts';
import type { Took } from './timing.ts';

export type Exposure = 'phases' | 'total' | 'none';

export type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

export type Limit =
  | 'ip'
  | 'login'
  | 'code'
  | 'anon'
  | 'everyAnon'
  | 'appStart'
  | 'appPoll'
  | 'appCode'
  | 'approve'
  | 'pair'
  | 'everyPair'
  | 'badToken';

export type OpenCaller = 'anyone' | 'anyoneOrApp';
export type OwnCaller = 'session' | 'web';

interface OpenOperation {
  caller: OpenCaller;
  namesAccount: boolean;
  limits: readonly Limit[];
}

interface SessionEndingOperation {
  caller: 'anyoneOrSession' | 'app';
  namesAccount: boolean;
}

export interface OwnOperation {
  caller: OwnCaller;
  asksWho?: true;
  followedAsLink?: true;
  leaving?: true;
  saysAccount?: true;
  readsProfile?: true;
  readsDay?: true;
}

export type Operation = OpenOperation | SessionEndingOperation | OwnOperation;
export type Caller = Operation['caller'];

export interface RoutePolicy extends Partial<Record<Method, Operation>> {
  timing: Exposure;
  keyed?: true;
  perIp?: true;
  setsSession?: true;
  readsEarly?: 'card' | 'feed';
}

const ROUTES = {
  '/api/next': { timing: 'phases', keyed: true, readsEarly: 'feed' },
  '/api/trip': { timing: 'phases', keyed: true, readsEarly: 'feed' },
  '/api/arrivals': { timing: 'phases', keyed: true, readsEarly: 'feed' },
  '/api/buses': { timing: 'phases', keyed: true, readsEarly: 'feed' },
  '/api/lines': { timing: 'phases', keyed: true, readsEarly: 'feed' },
  '/api/line': { timing: 'phases', keyed: true, readsEarly: 'feed' },
  '/api/campus': { timing: 'phases', keyed: true },
  '/api/stops/pairs': { timing: 'phases', keyed: true },
  '/api/status.json': { timing: 'phases', perIp: true },
  '/api/openapi.json': { timing: 'phases' },
  '/api/errors': { timing: 'total', perIp: true },
  '/api/timings': { timing: 'total' },

  '/api/me': {
    timing: 'phases',
    GET: { caller: 'session', asksWho: true, readsProfile: true },
    DELETE: { caller: 'session', leaving: true },
  },
  '/api/me/next': {
    timing: 'phases',
    readsEarly: 'card',
    GET: { caller: 'session', saysAccount: true, readsProfile: true, readsDay: true },
  },
  '/api/me/day': {
    timing: 'phases',
    readsEarly: 'feed',
    GET: { caller: 'session', saysAccount: true, readsProfile: true, readsDay: true },
  },
  '/api/me/nearby': { timing: 'phases', readsEarly: 'feed', GET: { caller: 'session', readsProfile: true } },
  '/api/me/stops': { timing: 'phases', readsEarly: 'feed', GET: { caller: 'session', readsProfile: true } },
  '/api/me/profile': { timing: 'phases', GET: { caller: 'session', readsProfile: true }, PUT: { caller: 'session' } },
  '/api/me/once': { timing: 'phases', POST: { caller: 'session', readsDay: true } },
  '/api/me/import': { timing: 'phases', POST: { caller: 'session' } },
  '/api/me/signal': { timing: 'phases', readsEarly: 'card', POST: { caller: 'session', readsProfile: true, readsDay: true } },
  '/api/me/step': { timing: 'phases', readsEarly: 'card', POST: { caller: 'session', readsProfile: true } },
  '/api/me/choice': { timing: 'phases', POST: { caller: 'session', readsProfile: true } },
  '/api/me/choices': { timing: 'phases', GET: { caller: 'session' } },
  '/api/me/notice': { timing: 'phases', GET: { caller: 'session', readsProfile: true } },
  '/api/me/history': { timing: 'phases', DELETE: { caller: 'session' } },
  '/api/me/feedback': { timing: 'phases', POST: { caller: 'session' } },
  '/api/me/export': { timing: 'phases', GET: { caller: 'session', followedAsLink: true } },
  '/api/me/push/key': { timing: 'phases', GET: { caller: 'session' } },
  '/api/me/push': { timing: 'total', POST: { caller: 'session' }, DELETE: { caller: 'session', leaving: true } },
  '/api/me/pair-code': { timing: 'total', POST: { caller: 'session' } },
  '/api/me/keys': { timing: 'total', GET: { caller: 'session' }, POST: { caller: 'web' } },
  '/api/me/keys/{id}': { timing: 'total', DELETE: { caller: 'web' } },
  '/api/me/devices': { timing: 'total', GET: { caller: 'session' } },
  '/api/me/devices/{id}': { timing: 'total', DELETE: { caller: 'session' } },
  '/api/me/sessions': { timing: 'total', DELETE: { caller: 'web' } },

  '/api/auth/config': { timing: 'phases', perIp: true, GET: { caller: 'anyone', namesAccount: false, limits: [] } },
  '/api/auth/login': { timing: 'none', setsSession: true, POST: { caller: 'anyone', namesAccount: false, limits: ['login'] } },
  '/api/auth/code': { timing: 'none', setsSession: true, POST: { caller: 'anyone', namesAccount: true, limits: ['code'] } },
  '/api/auth/anon': { timing: 'none', POST: { caller: 'anyone', namesAccount: false, limits: ['anon', 'everyAnon'] } },
  '/api/auth/anon/web': { timing: 'none', setsSession: true, POST: { caller: 'anyone', namesAccount: true, limits: ['anon'] } },
  '/api/auth/app/start': { timing: 'none', POST: { caller: 'anyoneOrApp', namesAccount: false, limits: ['appStart'] } },
  '/api/auth/app/poll': { timing: 'none', POST: { caller: 'anyone', namesAccount: false, limits: ['appPoll'] } },
  '/api/auth/app/code': { timing: 'none', POST: { caller: 'anyone', namesAccount: false, limits: ['appPoll', 'appCode'] } },
  '/api/auth/app/merge': { timing: 'none', POST: { caller: 'app', namesAccount: false } },
  '/api/auth/logout': { timing: 'none', setsSession: true, POST: { caller: 'anyoneOrSession', namesAccount: true } },
  '/auth/verify': {
    timing: 'none',
    perIp: true,
    setsSession: true,
    GET: { caller: 'anyone', namesAccount: false, limits: [] },
    POST: { caller: 'anyone', namesAccount: false, limits: [] },
  },
  '/auth/approve': {
    timing: 'none',
    setsSession: true,
    GET: { caller: 'anyone', namesAccount: false, limits: ['ip'] },
    POST: { caller: 'anyone', namesAccount: false, limits: ['approve'] },
  },
  '/api/pair': { timing: 'none', POST: { caller: 'anyone', namesAccount: false, limits: ['pair', 'everyPair'] } },
  '/api/pair/check': { timing: 'none', POST: { caller: 'anyone', namesAccount: false, limits: ['pair', 'everyPair'] } },

  '/api/health': { timing: 'none', perIp: true },
  '/api/admin/stats': { timing: 'none', perIp: true },
  '/api/admin/appversion': { timing: 'none', perIp: true },
  '/api/admin/collect': { timing: 'none', perIp: true },
  '/api/admin/where': { timing: 'none', perIp: true },
  '/api/admin/crashes/dismiss': { timing: 'none', perIp: true },
  '/api/admin/reports/delete': { timing: 'none', perIp: true },
  '/api/admin/passkey/challenge': { timing: 'none' },
  '/api/admin/passkey/register': { timing: 'none' },
  '/api/admin/passkey/signin': { timing: 'none' },
  '/api/timelapse/days': { timing: 'none' },
  '/api/timelapse/days/{date}': { timing: 'none' },
} as const satisfies Record<`/${string}`, RoutePolicy>;

type Routes = typeof ROUTES;

export type OperationKey<C extends Caller> = {
  [P in keyof Routes]: {
    [M in keyof Routes[P] & Method]: Routes[P][M] extends { caller: C } ? `${M} ${P}` : never;
  }[keyof Routes[P] & Method];
}[keyof Routes];

export const ROUTE_POLICIES: ReadonlyMap<string, RoutePolicy> = new Map(Object.entries(ROUTES));

const METHODS: readonly Method[] = ['GET', 'POST', 'PUT', 'DELETE'];

export const ACCOUNT_OPERATIONS = [...ROUTE_POLICIES].flatMap(([path, policy]) =>
  METHODS.flatMap((method) => {
    const operation = policy[method];
    return operation ? [{ method, path, operation }] : [];
  }),
);

export const API_ROUTES: ReadonlyMap<string, Exposure> = new Map(
  [...ROUTE_POLICIES].filter(([path]) => path.startsWith('/api/')).map(([path, { timing }]) => [path, timing]),
);

const WITH_ID = [...ROUTE_POLICIES.keys()]
  .filter((r) => r.endsWith('}'))
  .map((route) => ({ route, prefix: route.slice(0, route.indexOf('{')) }));

export const UNKNOWN_ROUTE = 'other';

export function routeLabel(path: string): string {
  if (ROUTE_POLICIES.has(path)) return path;
  return WITH_ID.find(({ prefix }) => path.startsWith(prefix))?.route ?? UNKNOWN_ROUTE;
}

export const policyOf = (path: string): RoutePolicy | undefined => ROUTE_POLICIES.get(path);

export function operationAt(method: string, path: string): { key: string; operation: Operation; rest: string } | null {
  const route = routeLabel(path);
  const operation = METHODS.includes(method as Method) ? policyOf(route)?.[method as Method] : undefined;
  if (!operation) return null;
  return { key: `${method} ${route}`, operation, rest: route === path ? '' : path.slice(route.indexOf('{')) };
}

export const isOwn = (operation: Operation): operation is OwnOperation => operation.caller === 'session' || operation.caller === 'web';

export const isOpen = (operation: Operation): operation is OpenOperation =>
  operation.caller === 'anyone' || operation.caller === 'anyoneOrApp';

export const namesAccount = (operation: Operation): boolean => (isOwn(operation) ? !operation.asksWho : operation.namesAccount);

export const isMePath = (path: string): boolean => path === '/api/me' || path.startsWith('/api/me/');

const ACCOUNT_PATHS: ReadonlySet<string> = new Set(ACCOUNT_OPERATIONS.map(({ path }) => path));

export const isAccountPath = (path: string): boolean => ACCOUNT_PATHS.has(path) || path.startsWith('/api/auth/') || isMePath(path);

const PER_IP_UNDER = ['/api/admin/passkey/', '/api/timelapse/', '/download/'];

export const limitedPerIp = (path: string): boolean =>
  policyOf(path)?.perIp === true || PER_IP_UNDER.some((prefix) => path.startsWith(prefix));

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
