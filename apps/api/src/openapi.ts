import { BAD_TOKEN_429, RETRY_AFTER, errorResponse, slowDown } from './openapi/parts.ts';
import { paths } from './openapi/paths.ts';
import { components } from './openapi/components.ts';
import { type Tagged, tagged } from './http.ts';
import { Lru } from './memo.ts';

export { docsPage, docsPageFor } from './openapi/docs.ts';

export const API_VERSION = '3.12.2';

export function openApiSpec(origin: string): Record<string, unknown> {
  return withCommonErrors({
    openapi: '3.1.0',
    info: {
      title: 'terminus API',
      version: API_VERSION,
      description: [
        'Arrival times for the NUS internal shuttle buses, returned as short text ready to display.',
        '',
        'Every endpoint is under `/api`, apart from `/map/*`, `/download/*`, the two pages a sign-in email links to (`/auth/verify` and `/auth/approve`) and these docs. ' +
          'Before version 3.0 the endpoints had no `/api` in front; an old path now redirects to the new one (308), or answers an app from before 3.0 with 426.',
        '',
        '`/api/next` and `/api/trip` return a `label` (for example `D2 · 4 min`) and a one-line `detail`. Clients ' +
          'show these as they are instead of formatting times themselves, so every client shows the same text.',
        '',
        'NUS stops come in pairs on opposite sides of the road, often a few metres apart (`KR-MRT` and ' +
          '`KR-MRT-OPP`), which is within GPS error. The API picks the side using the route order rather ' +
          'than distance: it checks which stop has a bus that goes on to your destination, and tells you ' +
          'when you need to cross the road.',
        '',
        'Every answer has a `quality` field. When the upstream feed is down, the API returns the last cached ' +
          'answer with its original `asOf` time, or says that live times are unavailable.',
        '',
        'The answers need an API key: sign in at /account, create one under API keys, and send it in the ' +
          '`x-api-key` header (or as a bearer token). A signed-in session or a paired device works too. Without one they answer 401. Each key ' +
          'is limited to 60 requests a minute, and a request with no valid key to 60 a minute from its IP address. Arrivals are cached for 15 seconds per stop, so repeated requests ' +
          'for the same stop do not reach the NUS feed. Please do not poll many stops in bulk.',
        '',
        'A signed-in account (a browser session or a device token) may make 120 requests a minute to the answers, and another 120 to the `/api/me` routes, ' +
          'shared by all its devices. Over a limit, the answer is 429 with `Retry-After`. A device token that is not valid answers 401, and too many of those from one IP address 429.',
        '',
        'A browser shares one session cookie between its tabs, so a request signed in by the cookie says which account it is for: send the `accountTag` from GET /api/me ' +
          'as `x-terminus-account`. A request that changes anything, or ends or replaces the session, is refused with 412 unless it names the account the cookie is for, ' +
          'so a page left open on one account never acts on another. The forms on the two pages a sign-in email links to (`/auth/verify` and `/auth/approve`) are not checked, since a plain form cannot send a header. Nor is POST /api/auth/app/start: it is for apps, which send a token, but a session cookie sent without one counts as the caller’s session, whatever account the header names. ' +
          'A read under `/api/me/` is checked when it names an account, and GET /api/me/export must name one, in the header or, for a link, as `?account=`. Bearer tokens belong to one account and need not send it.',
        '',
        'When the account database cannot be reached for a moment, any call that needs a key or a session answers 503 with ' +
          '`Retry-After`: wait that long and try again.',
      ].join('\n'),
    },
    servers: [{ url: origin }],
    security: [{ apiKey: [] }, { bearer: [] }, { cookie: [] }],
    tags: [
      { name: 'Answers', description: 'Next-bus answers as ready-to-display text.' },
      { name: 'Stops', description: 'Per-stop arrivals and static campus data.' },
      { name: 'Service', description: 'Health and configuration.' },
      { name: 'Account', description: 'Sign in on the account page, or pair a device with a code from it.' },
      { name: 'Map', description: 'The campus street map, for MapLibre. Open, like the website.' },
      { name: 'Downloads', description: 'The apps, and what their update checks read.' },
    ],
    paths: paths(),
    components: components(),
  });
}

const ACCOUNTS_DOWN_503 = {
  ...errorResponse('The account database could not be reached just now. Wait for `Retry-After` and try again.'),
  headers: RETRY_AFTER,
};
const NO_SESSION_401 = errorResponse('No valid session: sign in first.', { error: 'sign in first' });
const ACCOUNT_429 = {
  ...errorResponse(
    'Too many requests from this account (over 120 a minute, across its devices); or, with a token that is no session, too many tries from this IP. Wait for `Retry-After`.',
  ),
  headers: RETRY_AFTER,
};
const OTHER_ACCOUNT_412 =
  'The account named in `x-terminus-account` is not the one this session is for, or a request signed in by the cookie that had to name one did not. Nothing was changed.';
const OTHER_ACCOUNT_EXAMPLE = {
  error: 'nothing was changed, because this page is not for the account this browser is signed in to. Reload the page, then try again',
  otherAccount: true,
};
const ACCOUNT_PARAMETER = {
  name: 'x-terminus-account',
  in: 'header',
  required: false,
  schema: { type: 'string', example: '5d0c3e1f9a2b47c801234567' },
  description:
    'The `accountTag` from GET /api/me. Signed in by the cookie, a request other than a GET must send it, and so must GET /api/me/export unless `account` is in the address. Refused with 412 if it is not this session’s account.',
};
const ACCOUNT_IN_ADDRESS = {
  name: 'account',
  in: 'query',
  required: false,
  schema: { type: 'string', example: '5d0c3e1f9a2b47c801234567' },
  description: 'The `accountTag`, for a link that cannot send `x-terminus-account`. Signed in by the cookie, one of the two is required.',
};
const NAMES_ITS_ACCOUNT = new Set(['/api/auth/logout', '/api/auth/code', '/api/auth/anon/web']);
const CROSS_SITE = 'The request came from another site with this browser’s session cookie.';

const UPDATE_REQUIRED_426 = errorResponse(
  'The app is older than the oldest version still served (`x-terminus-client` names it). It should ask the user to update, and stop asking until then. ' +
    'A request without that header (the website, API keys) is never refused this way.',
  { error: 'Update terminus to keep using it.', update: true },
);

type Operation = { security?: Record<string, unknown>[]; parameters?: unknown[]; responses: Record<string, { description: string }> };

function withCommonErrors(spec: Record<string, unknown>): Record<string, unknown> {
  const paths = spec.paths as Record<string, Record<string, Operation>>;
  for (const [path, ops] of Object.entries(paths)) {
    const session = path === '/api/me' || path.startsWith('/api/me/') || path === '/api/auth/app/merge';
    const signIn = path.startsWith('/api/auth/') || path.startsWith('/auth/') || path.startsWith('/api/pair');
    const limitedByIp =
      ['/api/health', '/api/status.json'].includes(path) ||
      path.startsWith('/api/admin/') ||
      path.startsWith('/download/') ||
      path.startsWith('/api/timelapse/');
    for (const [method, op] of Object.entries(ops)) {
      const r = op.responses;
      const needs = !Array.isArray(op.security) || op.security.length > 0;
      if (needs || signIn) r['503'] ??= ACCOUNTS_DOWN_503;
      const asksWho = path === '/api/me' && method === 'get';
      if ((session && path !== '/api/auth/app/merge' && !asksWho) || NAMES_ITS_ACCOUNT.has(path)) {
        const inAddress = path === '/api/me/export' ? [ACCOUNT_IN_ADDRESS] : [];
        op.parameters = [...(op.parameters ?? []), ACCOUNT_PARAMETER, ...inAddress];
        const outdated = r['412'];
        r['412'] = outdated
          ? { ...outdated, description: `${outdated.description} Or: ${OTHER_ACCOUNT_412}` }
          : errorResponse(OTHER_ACCOUNT_412, OTHER_ACCOUNT_EXAMPLE);
      }
      if (session) {
        r['401'] ??= NO_SESSION_401;
        r['429'] ??= path === '/api/auth/app/merge' ? BAD_TOKEN_429 : ACCOUNT_429;
        if (method !== 'get' && op.security?.some((s) => 'cookie' in s)) {
          r['403'] = r['403'] ? { ...r['403'], description: `${r['403'].description} Or: ${CROSS_SITE}` } : errorResponse(CROSS_SITE);
        }
      }
      if (limitedByIp) r['429'] ??= slowDown('Too many requests from this IP. Wait for `Retry-After`.');
      const updatable = !signIn && !(method === 'delete' && (path === '/api/me' || path === '/api/me/push'));
      if (updatable && (op.security === undefined || op.security.some((s) => 'bearer' in s))) r['426'] ??= UPDATE_REQUIRED_426;
    }
  }
  return spec;
}

const specMemo = new Lru<string, Promise<Tagged>>(8);

export function openApiTagged(origin: string): Promise<Tagged> {
  let spec = specMemo.get(origin);
  if (spec === undefined) specMemo.set(origin, (spec = tagged(JSON.stringify(openApiSpec(origin)))));
  return spec;
}
