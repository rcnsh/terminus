import {
  stoppedParam,
  publicParam,
  coordParams,
  errorResponse,
  ok,
  created,
  jsonBody,
  RETRY_AFTER,
  slowDown,
  BAD_TOKEN_429,
  langParam,
  h12Param,
  KEYED_ERRORS,
  DOWNLOADS_OFF,
} from './parts.ts';
import { DEFAULT_PROFILE, profileReply } from '../timetable/profile.ts';
import { COLLECTORS } from '../ops/collect.ts';

const TOO_BIG = errorResponse(
  'The profile would be over 16 KB (16,384 bytes) as it is stored. Nothing was saved: the profile is as it was.',
  { error: 'that is too much to save: remove some classes or favourites, or shorten their names, then try again' },
);

const IMPORT_NOTHING = errorResponse(
  'Nothing to import: no classes in the link for that semester, or only ones outside the shuttle network, online, without a venue or with teaching weeks the profile cannot hold. `missing` lists the modules NUSMods has none for.',
  {
    error: 'Nothing imported: CS9999 has no classes in Sem 1 2026/27. Your timetable was not changed.',
    missing: ['CS9999'],
  },
);
const IMPORTS_429 = {
  ...errorResponse('Too many imports from this account this minute (each can ask NUSMods for 15 modules), or too many requests.'),
  headers: RETRY_AFTER,
};
const NUSMODS_DOWN = errorResponse('NUSMods did not answer for some modules (`failed`), so nothing was changed. Try again in a minute.', {
  error: 'NUSMods didn’t respond for CS2030. Nothing was changed. Try again in a minute.',
  failed: ['CS2030'],
});
const BAD_LINK = 'Not a NUSMods share link, no modules in it, more than 15, or a code that is not a module.';
const SHARE_LINK = { type: 'string', format: 'uri', maxLength: 2000 };

const ANSWERED_ACCOUNT = {
  'x-terminus-account': {
    description: 'The `accountTag` of the account this answer is for. Sent only when the request is signed in by the cookie.',
    required: false,
    schema: { type: 'string', example: '5d0c3e1f9a2b47c801234567' },
  },
};

const SETUP = {
  me: { $ref: '#/components/schemas/Me' },
  profile: { $ref: '#/components/schemas/Profile' },
  profileVersion: {
    type: 'string',
    description: 'The `ETag` GET /api/me/profile sends for this profile. Send it as `If-Match` on the first PUT /api/me/profile.',
  },
};

const newAccount = (first: Record<string, unknown>, kind: 'web' | 'device', example: Record<string, unknown>) =>
  created(
    {
      type: 'object',
      required: [...Object.keys(first), 'me', 'profile', 'profileVersion'],
      properties: {
        ...first,
        ...SETUP,
      },
    },
    {
      ...example,
      me: {
        kind,
        devices: 1,
        hasRestoreTicket: false,
        ...(kind === 'web' && { sessionTag: 'b3f7c51be7d1a41301234567', accountTag: '5d0c3e1f9a2b47c801234567' }),
        needsReimport: false,
        reimportReason: null,
        term: null,
        onboarding: 'full',
      },
      profile: profileReply(DEFAULT_PROFILE),
      profileVersion: '"0"',
    },
  );

const WRONG_CODE = errorResponse('Wrong, spent or expired code.', { error: 'that code is wrong or has expired' });
const SETUP_FULL = errorResponse('The setup already has 5 devices (or, from a watch, 5 watches). The code or ticket is not spent.', {
  error: 'that timetable is already on 5 devices, the most there can be; remove one in Devices first',
});
const PAIRING_429 = {
  ...errorResponse('Too many attempts from this IP, or too many pairing attempts for everyone this minute.'),
  headers: RETRY_AFTER,
};
const ON_THE_IPHONE = errorResponse('From an Apple Watch, which cannot manage the setup.', { error: 'do this on your iPhone' });
const DEVICE_PLATFORM = {
  type: ['string', 'null'],
  enum: ['android', 'ios', 'mac', 'web', null],
  description: '`web` for a browser. Null for an app that has not said.',
};

const nearbyStop = (): Record<string, unknown> => ({
  type: 'object',
  properties: {
    stop: {
      type: 'object',
      properties: { code: { type: 'string' }, name: { type: 'string' }, longName: { type: 'string' } },
    },
    opposite: { type: ['string', 'null'] },
    oppositeAcross: { type: 'boolean' },
    oppositeName: { type: ['string', 'null'] },
    distM: { type: ['integer', 'null'], description: 'Only on /api/me/nearby. Null when `origin.kind` is `home`.' },
    walkS: {
      type: ['integer', 'null'],
      description:
        'Seconds on foot at your pace, from where you are. Null when the request had no location close enough to use: on /api/me/nearby, whenever `origin.kind` is `home`.',
    },
    available: { type: 'boolean' },
    via: {
      type: 'array',
      items: { type: 'string' },
      example: ['UTown', 'S 17', 'KR MRT'],
      description:
        'Which way this stop’s buses go, by the stops worth naming (by their plate names): the ones most of its buses (`board[].via`) pass first, the most shared first, up to three. Empty when they pass none.',
    },
    viaText: {
      type: ['string', 'null'],
      example: 'to UTown, S 17, KR MRT',
      description: '`via` in words (Chinese "往 UTown、S 17 方向"). Null when `via` is empty.',
    },
    board: { type: 'array', items: { $ref: '#/components/schemas/NearbyRow' } },
  },
});

export function paths(): Record<string, unknown> {
  const collectSwitches = Object.fromEntries(COLLECTORS.map((c) => [c, { type: 'boolean' }]));
  return {
    '/api/arrivals': {
      get: {
        tags: ['Stops'],
        summary: 'Arrivals at one stop',
        description:
          'Lists the next arrivals for every service at one stop. There is no destination, so walking time and route direction are not considered. Uses a 15-second cache per stop. `stop.opposite` is the stop across the road (or one easily mistaken for it), whose board is a second `/api/arrivals` call away. Each row says where the service goes from here (`towards`), how full its next bus is (`crowd`) and when the service stops running today (`endsAt`). `etaS` already counts from the moment of the request, also when the times are cached or stale: do not add it to `asOf`, which says how old the times are.',
        operationId: 'getArrivals',
        parameters: [
          {
            name: 'stop',
            in: 'query',
            required: true,
            description:
              'Stop code, case-insensitive. A public stop of its own (LTA’s five-digit code, such as `16009` for Kent Ridge Terminal on Clementi Road) lists its public buses.',
            schema: { type: 'string' },
            example: 'COM3',
          },
          publicParam,
          stoppedParam,
          langParam,
        ],
        responses: {
          '200': {
            description: "The stop's board.",
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/StopBoard' },
                example: {
                  stop: {
                    code: 'YIH',
                    name: 'YIH',
                    longName: 'Yusof Ishak House',
                    opposite: 'YIH-OPP',
                    oppositeAcross: true,
                    oppositeName: 'Opp Yusof Ishak House',
                  },
                  board: [
                    {
                      svc: 'K',
                      etaS: 180,
                      quality: 'live',
                      ambiguousBerth: false,
                      next: true,
                      later: [
                        { etaS: 900, quality: 'live', eta: '15 min' },
                        { etaS: 1500, quality: 'scheduled', eta: '~25 min' },
                      ],
                      color: '#2b9ad6',
                      towards: ['Central Library', 'Prince George’s Park Foyer'],
                      via: ['CLB', 'Opp SDE 3', 'Kent Vale'],
                      crowd: 'low',
                      endsAt: '2026-09-28T15:04:00.000Z',
                      running: true,
                      eta: '3 min',
                      laterText: 'then 15, ~25 min',
                      toText: 'to Central Library, Prince George’s Park Foyer',
                    },
                    {
                      svc: 'D1',
                      etaS: 420,
                      quality: 'live',
                      ambiguousBerth: false,
                      later: [],
                      color: '#ec4fa0',
                      towards: ['Central Library', 'COM 3'],
                      via: ['CLB', 'AS 5', 'BIZ 2'],
                      crowd: 'high',
                      endsAt: '2026-09-28T15:00:00.000Z',
                      running: true,
                      eta: '7 min',
                      laterText: null,
                      toText: 'to Central Library, COM 3',
                    },
                  ],
                  asOf: '2026-09-28T01:14:02.000Z',
                  available: true,
                },
              },
            },
          },
          '400': errorResponse('Unknown stop code.', { error: 'unknown stop', stop: 'NARNIA' }),
          ...KEYED_ERRORS,
        },
      },
    },
    '/api/buses': {
      get: {
        tags: ['Stops'],
        summary: 'Live buses on one service',
        description:
          'Which stop each bus on a service is at, or which two stops it is between, how full it is and the stop it reaches next. Positions come from the live feed through a 5-second cache per service. The feed gives a new position only every 15 to 20 seconds, too far apart to draw a bus where it is, so each bus is shown at a stop or between two. Within 40 metres of one of its stops, measured along its route, it is at that stop (`at`), with `lat` and `lon` the stop’s own; a map draws it just beside the stop, and several there side by side by `slot`. Otherwise it is halfway between the stop it passed and its next one, on the route line, or spread evenly between them when there are several (a third and two thirds of the way for two), except that a bus is never moved back between the same two stops, so the spacing can be uneven after another joins or leaves; `stretch` gives that part of the route, so a map can show the bus is somewhere along it. On a road the route uses both ways, its side follows from where it has been: a bus only moves forward along its route, so it keeps its side and its next stop only moves on. A bus away from its route (such as one parked at the depot) is left out. `plate` is the bus’s number plate, as painted on it; `id` stays the same for a bus while it runs, so a map can move it from one place to the next.',
        operationId: 'getBuses',
        parameters: [
          {
            name: 'svc',
            in: 'query',
            required: true,
            description: 'Service code, case-insensitive.',
            schema: { type: 'string' },
            example: 'D2',
          },
        ],
        responses: {
          '200': {
            description:
              "The service's buses. `available` is false when the live feed could not be reached, which is not the same as no buses running.",
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Buses' },
                example: {
                  svc: 'D2',
                  color: '#8e44c9',
                  buses: [
                    {
                      id: '3f9a1c0b7e21',
                      plate: 'PD726D',
                      lat: 1.29497,
                      lon: 103.77349,
                      along: 1834.2,
                      heading: 92,
                      moving: true,
                      crowd: 'low',
                      at: null,
                      slot: 0,
                      stretch: { from: 1410.5, to: 2257.9, last: { code: 'LT13', name: 'LT13' } },
                      nextStop: { code: 'COM3', name: 'COM 3' },
                      upcoming: [{ code: 'COM3', name: 'COM 3' }],
                      towards: { code: 'COM3', name: 'COM 3' },
                    },
                  ],
                  asOf: '2026-10-02T01:14:02.000Z',
                  available: true,
                  stale: false,
                },
              },
            },
          },
          '400': errorResponse('Unknown service.', { error: 'unknown service', svc: 'Z9' }),
          ...KEYED_ERRORS,
        },
      },
    },
    '/api/line': {
      get: {
        tags: ['Stops'],
        summary: 'One service’s line',
        description:
          'A service’s whole line, for a page about it: its stops in route order (a loop’s first stop listed again at its end, where its buses finish), each with the other shuttle services that call there, and its buses placed on that list, each at a stop (`at`, an index into `stops`) or between two (`after`: between `stops[after]` and the next; a bus at a loop’s first stop is at the top, `at: 0`, never at its end). The buses are the same ones as `/api/buses`, placed the same way, from the same 5-second cache. With `stop`, `stop.row` is the service’s board row at that stop, as on `/api/arrivals?stopped=1`, through the same 15-second cache. `running`, `stopped` and `resumesAt` say whether the service is running now, and if not, why and when it starts again: it runs inside its hours, and whenever one of its buses is out on the line. No times are worked out for the other stops: only the live feed’s own are given.',
        operationId: 'getLine',
        parameters: [
          {
            name: 'svc',
            in: 'query',
            required: true,
            description: 'Service code, case-insensitive. Shuttle services only.',
            schema: { type: 'string' },
            example: 'D1',
          },
          {
            name: 'stop',
            in: 'query',
            description: 'A stop on the service, case-insensitive: adds `stop`, with its index in `stops` and the service’s row there.',
            schema: { type: 'string' },
            example: 'YIH',
          },
          langParam,
        ],
        responses: {
          '200': {
            description:
              'The line. `available` is false when the live feed could not be reached; `buses` is then empty, which is not the same as no buses running.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Line' },
                example: {
                  svc: 'D1',
                  color: '#ec4fa0',
                  endsAt: '2026-10-07T15:00:00.000Z',
                  running: true,
                  stopped: null,
                  resumesAt: null,
                  stops: [
                    { code: 'COM3', name: 'COM 3', longName: 'COM 3', services: ['D2'] },
                    { code: 'HSSML-OPP', name: 'Opp HSSML', longName: 'Opp HSSML', services: ['A2', 'R2'] },
                  ],
                  buses: [
                    { id: '3f9a1c0b7e21', plate: 'PD418C', crowd: 'low', at: 6, after: null },
                    { id: '9be0d4a1c377', plate: 'PD562E', crowd: null, at: null, after: 1 },
                  ],
                  out: { out: 2, outText: '2 out', stale: false },
                  stop: {
                    code: 'YIH',
                    index: 8,
                    row: {
                      svc: 'D1',
                      etaS: 240,
                      quality: 'live',
                      ambiguousBerth: false,
                      later: [],
                      color: '#ec4fa0',
                      towards: ['Central Library', 'COM 3'],
                      via: ['CLB', 'AS 5', 'BIZ 2'],
                      crowd: 'low',
                      endsAt: '2026-10-07T15:00:00.000Z',
                      running: true,
                      eta: '4 min',
                      laterText: null,
                      toText: 'to Central Library, COM 3',
                    },
                  },
                  available: true,
                  asOf: '2026-10-07T05:14:02.000Z',
                },
              },
            },
          },
          '400': errorResponse('Unknown service, or a stop the service does not call at.', {
            error: 'stop not on this service',
            svc: 'D1',
            stop: 'PGP',
          }),
          ...KEYED_ERRORS,
        },
      },
    },
    '/api/lines': {
      get: {
        tags: ['Stops'],
        summary: 'How many buses each service has out',
        description:
          'For a list of every service: how many of its buses are on the road now, counted as GET /api/buses places them, and in words for the request’s language. Each service is read through the same 5-second cache as /api/buses, and the answer may be up to 30 seconds old; ask at most once a minute. A service whose live feed could not be reached is null, which is not the same as none out.',
        operationId: 'getLines',
        parameters: [langParam],
        responses: {
          '200': ok(
            {
              type: 'object',
              required: ['lines', 'asOf'],
              properties: {
                lines: {
                  type: 'object',
                  description: 'Keyed by service code.',
                  additionalProperties: { oneOf: [{ $ref: '#/components/schemas/LineOut' }, { type: 'null' }] },
                },
                asOf: { type: 'string', format: 'date-time' },
              },
            },
            {
              lines: { A1: { out: 3, outText: '3 out', stale: false }, K: { out: 0, outText: 'None out', stale: false }, P: null },
              asOf: '2026-08-27T01:00:00.000Z',
            },
          ),
          ...KEYED_ERRORS,
        },
      },
    },
    '/api/campus': {
      get: {
        tags: ['Stops'],
        summary: 'Campus map and destinations',
        description:
          "Returns stop positions (`lat` and `lon`) and each route's path along the roads, plus a destination search list: every stop, named buildings and NUSMods rooms, each mapped to the stop an import would use. The data only changes when the API is redeployed, and responses are cached for an hour. Send the `ETag` back as `If-None-Match` to get a 304 when nothing has changed. Credit the source as given in `attribution`.",
        operationId: 'getCampus',
        parameters: [langParam],
        responses: {
          '200': {
            description: 'Map geometry and destinations.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Campus' },
                example: {
                  attribution:
                    'Route lines and walking distances contain data © OpenStreetMap contributors, available under the Open Database License (https://www.openstreetmap.org/copyright).',
                  stops: [
                    {
                      code: 'AS5',
                      name: 'AS 5',
                      longName: 'AS 5',
                      opposite: 'NUSS-OPP',
                      lat: 1.293619,
                      lon: 103.771475,
                      services: ['A1', 'D1', 'R1'],
                      core: true,
                    },
                  ],
                  routes: {
                    A1: {
                      seq: ['KRB', 'LT13', 'AS5', 'BIZ2', 'TCOMS-OPP', 'PGP', 'KR-MRT'],
                      loop: true,
                      color: '#d32f2f',
                      line: [
                        [103.77438, 1.29464],
                        [103.77421, 1.29475],
                      ],
                      shaped: true,
                      name: 'Loop from KR Bus Ter',
                      via: 'via AS 5, PGP, KR MRT',
                    },
                  },
                  destinations: [
                    { code: 'AS5', label: 'AS 5', stopCode: 'AS5', kind: 'stop' },
                    { code: 'COM1', label: 'School of Computing (COM1)', stopCode: 'COM3', kind: 'building' },
                  ],
                  residences: [{ code: 'UTR', name: 'UTown Residence', stops: ['UTOWN'], walkM: 222, walkMin: 3, common: true }],
                },
              },
            },
          },
          '304': { description: 'Nothing has changed since the `ETag` sent as `If-None-Match`.' },
          ...KEYED_ERRORS,
        },
      },
    },
    '/api/status.json': {
      get: {
        tags: ['Service'],
        summary: 'Feed status',
        security: [],
        description:
          "Whether NUS's live feed is answering, as the 15-minute check last saw it, and the last 20 confirmed outages. An outage is confirmed only between 07:00 and 23:30 Singapore time, except when NUS refuses the uNivUS version. What the status page at /status shows.",
        operationId: 'getStatus',
        responses: {
          '200': ok({
            type: 'object',
            properties: {
              feed: {
                type: 'string',
                enum: ['up', 'down', 'maintenance', 'patchy', 'unknown'],
                description:
                  "'maintenance': not answering between 23:30 and 07:00 Singapore time, when no shuttle runs. Not an outage, so it has no incident. 'patchy': answering, but some calls failed in at least 3 of the last 15 minutes, so for a minute at a time stops or the map fall back to estimates. Not an outage either.",
              },
              patchy: {
                type: 'array',
                items: { type: 'string', enum: ['arrivals', 'buses'] },
                description:
                  "What is patchy when `feed` is 'patchy', empty otherwise: 'arrivals', the stops' times; 'buses', the buses on the map.",
              },
              since: { type: ['string', 'null'], format: 'date-time' },
              cause: {
                type: ['string', 'null'],
                enum: ['version', 'feed', null],
                description: "Why the feed is down, null otherwise. 'version': NUS wants a newer uNivUS version string, at any hour.",
              },
              checkedAt: { type: ['string', 'null'], format: 'date-time' },
              checking: { type: 'boolean', description: 'False when the checks have stopped running.' },
              publicFeed: {
                type: 'string',
                enum: ['up', 'down', 'unknown'],
                description: 'LTA DataMall, for the public buses. Extra to the shuttle feed: it has no incidents and raises no alerts.',
              },
              publicSince: { type: ['string', 'null'], format: 'date-time' },
              incidents: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    start: { type: 'string', format: 'date-time' },
                    end: { type: ['string', 'null'], format: 'date-time' },
                    cause: {
                      type: 'string',
                      enum: ['version', 'feed'],
                      description: "'version': NUS wanted a newer uNivUS version string.",
                    },
                  },
                },
              },
            },
          }),
          '304': { description: 'Your copy is current (`If-None-Match`).' },
        },
      },
    },
    '/api/health': {
      get: {
        tags: ['Service'],
        summary: 'Health',
        security: [],
        description:
          'Returns stop graph details, how long the academic calendar lasts, what the 15-minute check last saw of the NUS feed (`upstream`), and which settings are configured (whether each is set, never its value): `pushAndroid`, `pushWeb` and `pushIos` say whether push to the Android app (Firebase), to the web app (Web Push) and to the iPhone app (APNs) is set up. For the operator only (the operator token in the `x-health-token` header), `probe=1` also checks that the upstream auth token works, and `versions=1` reads which uNivUS version Google Play lists; without the token both are ignored. Answers 503, with the same body, when the NUS feed is confirmed down, the monitor has stopped running, or the calendar data has run out.',
        operationId: 'getHealth',
        parameters: [
          {
            name: 'probe',
            in: 'query',
            description: 'Operator only: send `1` to check the upstream auth token (uses the cached token when there is one). Adds `auth`.',
            schema: { type: 'string', enum: ['1'] },
          },
          {
            name: 'versions',
            in: 'query',
            description:
              'Operator only: send `1` to read the uNivUS version from Google Play (no NUS calls), as the automatic version update would. Adds `versions`.',
            schema: { type: 'string', enum: ['1'] },
          },
        ],
        responses: {
          '200': {
            description: 'Service status: healthy.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Health' },
                example: {
                  ok: true,
                  now: '2026-09-28T01:14:02.000Z',
                  sgt: '09:14 day1',
                  graph: {
                    generated: '2026-09-28T13:27:41Z',
                    source: 'uNivUS bus proxy via scripts/data/scrape_stops.py',
                    stops: 33,
                    services: ['A1', 'A2', 'D1', 'D2', 'K', 'P', 'R1', 'R2'],
                  },
                  calendar: { through: '2027-08-08', daysLeft: 314, source: 'fetched' },
                  config: {
                    auth: true,
                    proxy: true,
                    publicBuses: true,
                    analytics: true,
                    accounts: true,
                    email: true,
                    alerts: true,
                    pushAndroid: true,
                    pushWeb: true,
                    pushIos: true,
                  },
                  upstream: { up: true, since: '2026-09-27T22:00:00.000Z', checkedAt: '2026-09-28T01:00:00.000Z', cronStale: false },
                },
              },
            },
          },
          '503': {
            description:
              'Unhealthy: the NUS feed is confirmed down, the monitor has stopped running, or the calendar data has run out. The same body, with `ok: false`.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Health' } } },
          },
        },
      },
    },
    '/api/auth/anon': {
      post: {
        tags: ['Account'],
        summary: 'Start without an account',
        description:
          "An app's first launch: creates an account and returns a device token for it, so the app can use `/api/me` " +
          'straight away. Making or revoking API keys is done from the account page (a device token gets 403). `me` and `profile` are what `GET /api/me` and `GET /api/me/profile` say for it, so setup needs neither. ' +
          'Deleted after 150 days unused.',
        operationId: 'anon',
        requestBody: jsonBody(
          {
            type: 'object',
            properties: { name: { type: 'string', maxLength: 40 }, platform: { type: 'string', enum: ['android', 'mac', 'ios'] } },
          },
          { name: 'Pixel 8', platform: 'android' },
        ),
        responses: {
          '201': newAccount({ token: { type: 'string' } }, 'device', { token: 'k3Jx…' }),
          '429': { ...errorResponse('Too many new accounts, from this IP or overall.'), headers: RETRY_AFTER },
        },
      },
    },
    '/api/auth/anon/web': {
      post: {
        tags: ['Account'],
        summary: 'Start without an account, in a browser',
        description:
          'The website\'s "Use terminus in this browser only": the same account as `/api/auth/anon`, as a web session cookie, with the same `me`, `profile` and `profileVersion`. The browser is listed as a device, by a coarse name read from `User-Agent` ("Safari on Mac"). Takes a JSON body only, which may be empty.',
        operationId: 'anonWeb',
        requestBody: jsonBody({ type: 'object' }, {}),
        responses: {
          '201': newAccount({ ok: { type: 'boolean' } }, 'web', { ok: true }),
          '403': errorResponse('The request came from another site.'),
          '429': { ...errorResponse('Too many new accounts, from this IP or overall.'), headers: RETRY_AFTER },
          '503': {
            ...errorResponse('The account database could not be reached. Try again after `Retry-After` seconds.'),
            headers: RETRY_AFTER,
          },
        },
      },
    },
    '/api/pair': {
      post: {
        tags: ['Account'],
        summary: 'Pair an app',
        description:
          'Exchanges a 6-character code from `/api/me/pair-code` for a device token on the setup the code is from. Send the token as ' +
          '`Authorization: Bearer <token>` on `/api/me` routes. It lasts until the device is removed or unpaired, or goes 150 days unused. Use it at once: until activation or its first ordinary request the device is not listed and does not keep the setup, and an unused place can be reclaimed after a minute on a full setup, or swept after a day. A code works once, for 10 minutes. ' +
          'Before replacing a setup, require `activate: true` in this reply. The app saves the new token separately, activates it with `GET /api/me?activate=1`, switches to it and ends its old one with `/api/auth/logout?replaced=1`, which deletes the setup it leaves if no other device is on it. ' +
          'A setup holds 5 devices, browsers included. ' +
          'From the watch app (`x-terminus-client: ios-watch/<version>`) a code works only if an iPhone made it. The watch then belongs to that iPhone: it ends when the iPhone is removed or unpaired, and is not one of the 5.',
        operationId: 'pair',
        requestBody: jsonBody(
          {
            type: 'object',
            required: ['code'],
            properties: {
              code: { type: 'string' },
              name: { type: 'string', maxLength: 40, description: 'Shown in the device list.' },
              platform: {
                type: 'string',
                enum: ['android', 'mac', 'ios'],
                description: 'The app’s platform, used when the request has no `x-terminus-client` header.',
              },
            },
          },
          { code: 'K7QX4M', name: 'Pixel 8', platform: 'android' },
        ),
        responses: {
          '200': ok(
            {
              type: 'object',
              required: ['token', 'activate'],
              properties: {
                token: { type: 'string' },
                activate: { type: 'boolean', description: 'The server supports activation for this device. False for an Apple Watch.' },
              },
            },
            { token: 'k3Jx…', activate: true },
          ),
          '400': WRONG_CODE,
          '409': SETUP_FULL,
          '429': PAIRING_429,
        },
      },
    },
    '/api/pair/web': {
      post: {
        tags: ['Account'],
        summary: 'Pair a browser',
        description:
          'Exchanges a code for a web session cookie on the setup the code is from, as `/api/pair` does for an app. The browser is listed by a coarse name read from `User-Agent`. ' +
          'A session the browser already had is ended by its first request with the new cookie, so a lost reply leaves the old one working. If no other device was on that setup, it is deleted then. Make a request with the new cookie at once, as `/api/pair` says of a token. Serialise pairing, Start, deletion and logout across tabs. Pairing holds the exclusive Web Lock through the first request with the new cookie. Takes a JSON body only.',
        operationId: 'pairWeb',
        requestBody: jsonBody({ type: 'object', required: ['code'], properties: { code: { type: 'string' } } }, { code: 'K7QX4M' }),
        responses: {
          '200': ok({ type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } } }, { ok: true }),
          '400': WRONG_CODE,
          '403': errorResponse('The request came from another site.'),
          '409': SETUP_FULL,
          '429': PAIRING_429,
        },
      },
    },
    '/api/pair/check': {
      post: {
        tags: ['Account'],
        summary: 'Whose code it is',
        description:
          'Checks a pairing code without spending it, and names the device that made it, to confirm before pairing. Send the token or cookie you have, if any: `paired` is then true when you are already on the setup the code is from. ' +
          'To the watch app, a code an iPhone did not make is a wrong code.',
        operationId: 'pairCheck',
        requestBody: jsonBody({ type: 'object', required: ['code'], properties: { code: { type: 'string' } } }, { code: 'K7QX4M' }),
        responses: {
          '200': ok(
            {
              type: 'object',
              required: ['name', 'platform', 'paired'],
              properties: {
                name: { type: 'string', description: 'The device that made the code, as the device list names it.' },
                platform: DEVICE_PLATFORM,
                paired: { type: 'boolean', description: 'You are already on the setup this code is from.' },
              },
            },
            { name: 'Pixel 8', platform: 'android', paired: false },
          ),
          '400': WRONG_CODE,
          '429': PAIRING_429,
        },
      },
    },
    '/api/restore': {
      post: {
        tags: ['Account'],
        summary: 'Rejoin after a restore from a backup',
        description:
          'A phone restored from a backup trades the ticket in it (from `/api/me/restore-ticket`) for a token of its own on the same setup, as one more of its 5 devices, and a ticket of its own to keep instead. The phone the ticket is from keeps working. ' +
          'Use the token at once. Until its first request the phone is not listed and does not keep the setup, asking again with the same ticket replaces it, and an unused place on a full setup can be reclaimed after a minute. The first authenticated request consumes the original ticket unless it discards the unsaved token with logout. Send one request at a time.',
        operationId: 'restore',
        requestBody: jsonBody(
          {
            type: 'object',
            required: ['ticket'],
            properties: {
              ticket: { type: 'string' },
              name: { type: 'string', maxLength: 40, description: 'Shown in the device list.' },
              platform: {
                type: 'string',
                enum: ['android', 'ios'],
                description: 'The app’s platform, used when the request has no `x-terminus-client` header.',
              },
            },
          },
          { ticket: 'r8Qm…', name: 'Pixel 9', platform: 'android' },
        ),
        responses: {
          '200': ok(
            { type: 'object', required: ['token', 'ticket'], properties: { token: { type: 'string' }, ticket: { type: 'string' } } },
            { token: 'k3Jx…', ticket: 'w2Fd…' },
          ),
          '400': errorResponse(
            'No ticket, one already used, one whose phone is no longer paired (start again), or not from an iPhone or Android app: `only a phone can use a restore ticket`.',
            { error: 'that restore ticket no longer works' },
          ),
          '409': SETUP_FULL,
          '429': PAIRING_429,
        },
      },
    },
    '/api/me/next': {
      get: {
        tags: ['Account'],
        summary: 'Next bus to where you are going',
        description:
          'The next bus for you, ready to display. With no `place` or `to`, the destination comes from your timetable:\n\n' +
          '- before your first class: that class, from home\n' +
          '- between classes: the next one, from the previous room unless a return home was recorded\n' +
          '- no campus trips today, or none left to plan: `mode: free`, nothing to catch (departures near you are on `/api/me/nearby`)\n' +
          '- none left, and a class today that has no stop: `mode: free` with `card.choose`, to choose its stop\n' +
          '- outside your day hours (default 06:00-18:00, stretched for early or late classes): `mode: rest`, no bus; but with a home stop set and a location on campus away from home, the trip home (`mode: trip`)\n\n' +
          'To show other buses for the same trip, use `card.compare`. Looking changes nothing. To choose one, send its `to` to POST /api/me/step. ' +
          'A search with `to` or `place` starts at the supplied location, the last class or commitment today, or home, in that order. Override it with `from` or `fromPlace`. A deadline plans this search only and creates no timetable entry or reminder. ' +
          'Show `places` as buttons. With a home stop, Home comes first. Ask for `place=_home` to head back now from your location or the last class or commitment today. Without either, the card asks for location. ' +
          '`card` has every line worded for display (the headline `title`, the `heading` above it, the trip as steps in `journey`), and `remindAt`, when to post the leave reminder: show the strings as they are, and count down only to the times given.',
        operationId: 'meNext',
        parameters: [
          ...coordParams,
          {
            name: 'place',
            in: 'query',
            description: 'Key from `places`, including `_home` for the way home.',
            schema: { type: 'string' },
            example: '_home',
          },
          {
            name: 'to',
            in: 'query',
            description:
              'Any stop code, place (a `landmark` code from `/api/campus`, such as a food court) or NUSMods venue code, case-insensitive. One that names nothing known is ignored, as an unknown `place` is.',
            schema: { type: 'string' },
            example: 'COM3',
          },
          {
            name: 'from',
            in: 'query',
            description: 'Starting stop, landmark or room code for a search. Overrides coordinates. Omit fromPlace.',
            schema: { type: 'string' },
            example: 'PGP',
          },
          {
            name: 'fromPlace',
            in: 'query',
            description:
              'Start a search at this favourite key. Use _home for the saved home and its walk. Overrides coordinates. Omit from.',
            schema: { type: 'string' },
            example: 'mrt',
          },
          {
            name: 'arriveBy',
            in: 'query',
            description: 'Optional deadline for a search, in Unix milliseconds at a whole minute later today in Singapore.',
            schema: { type: 'integer', format: 'int64', multipleOf: 60_000 },
            example: 1_788_401_700_000,
          },
          h12Param,
          langParam,
        ],
        responses: {
          '200': { ...ok({ $ref: '#/components/schemas/MeAnswer' }), headers: ANSWERED_ACCOUNT },
          '400': errorResponse(
            'Unknown or conflicting search endpoints, or an invalid arrival deadline. Missing favourites are listed in missingPlaces.',
            { error: 'choose one starting point', missingPlaces: ['gym'] },
          ),
          '401': errorResponse('No valid session.'),
        },
      },
    },
    '/api/me/nearby': {
      get: {
        tags: ['Account'],
        summary: 'Departures near you',
        description:
          "Upcoming buses at up to three stops within walking range, nearest first, plus the nearest stop's opposite stop " +
          "(across the road, or a stop easily mistaken for it) when it isn't one of them. `opposite` is each stop's opposite or partner stop, if it has one. Each departure has its service's `color`. Without coordinates, or with `acc` over 200 m, starts from your first home stop, and `origin` says so.",
        operationId: 'meNearby',
        parameters: [...coordParams, stoppedParam, langParam],
        responses: {
          '200': ok({
            type: 'object',
            required: ['origin', 'stops', 'asOf'],
            properties: {
              origin: {
                description: 'Where these stops were measured from. Show the reply’s own origin, not the one you asked with.',
                oneOf: [
                  {
                    type: 'object',
                    title: 'Where you are',
                    required: ['kind'],
                    properties: { kind: { type: 'string', enum: ['here'] } },
                  },
                  {
                    type: 'object',
                    title: 'Your home stop',
                    required: ['kind', 'label', 'text', 'why'],
                    properties: {
                      kind: { type: 'string', enum: ['home'] },
                      label: { type: 'string', example: 'Near home' },
                      text: { type: 'string', example: 'Near home · PGP', description: '`label` with the home stop’s name.' },
                      why: {
                        type: 'string',
                        example: 'Location unavailable',
                        description: 'Why your location was not used: none was sent, or it was only approximate (`acc` over 200 m).',
                      },
                    },
                  },
                ],
              },
              stops: {
                type: 'array',
                items: nearbyStop(),
              },
              asOf: {
                type: 'string',
                format: 'date-time',
                description:
                  'When the oldest times on these boards were fetched (a cached or `stale` answer’s original fetch time), so "updated N ago" is true.',
              },
            },
          }),
          '400': errorResponse('No coordinates and no home set.'),
          '401': errorResponse('No valid session.'),
        },
      },
    },
    '/api/me/stops': {
      get: {
        tags: ['Account'],
        summary: 'Your pinned stops’ boards',
        description:
          'The boards of the stops asked for (usually the pinned stop on screen), each as GET /api/me/nearby shows a stop, through the same per-stop cache. With `lat` and `lon`, each says your walk to it. Unknown codes are left out.',
        operationId: 'meStops',
        parameters: [
          {
            name: 'codes',
            in: 'query',
            required: true,
            description: 'Stop codes, comma-separated, at most 8.',
            schema: { type: 'string' },
            example: 'UTOWN,KR-MRT',
          },
          ...coordParams,
          stoppedParam,
          langParam,
        ],
        responses: {
          '200': ok({
            type: 'object',
            properties: {
              stops: { type: 'array', items: nearbyStop() },
              asOf: { type: 'string', format: 'date-time', description: 'When the oldest times on these boards were fetched.' },
            },
          }),
          '400': errorResponse('No codes, or more than 8.', { error: 'codes is required' }),
          '401': errorResponse('No valid session.'),
        },
      },
    },
    '/api/me/day': {
      get: {
        tags: ['Account'],
        summary: "Today's timeline",
        description:
          'Today’s classes, usual trips and one-offs, with their starting points, leave times and status. ' +
          'A class you are on the bus to has `onBus` (`svc`, `off`, `arrive`, `estimated`) ' +
          'in place of a leave-by; between two buses of a change it has neither, only the `line`. Anything not done yet is `removable`: POST /api/me/signal `{kind: "skipped", trip: key}` takes it off today (a class, ' +
          'a usual time or a one-off), `reset` puts it back. `items` leaves out entries taken off; `removed` has those that can still be put back. ' +
          'With `lat` and `lon`, the next class is planned from there, as GET /api/me/next plans it, so the two give the same leave-by; later ' +
          'classes are planned from the class or home before them. The apps fetch it again once it is two minutes old (the phone apps sooner if you move) while it is on screen, and keep the last copy for when they are offline. ' +
          'A class with no stop yet is a `lesson` in its place by time: no origin, no leave time, never `next`, and `choose` to pick its stop. `note` says why a day has nothing in it.',
        operationId: 'meDay',
        parameters: [...coordParams, h12Param, langParam],
        responses: {
          '200': {
            ...ok({
              type: 'object',
              properties: {
                date: { type: 'string' },
                dayStart: { type: 'string' },
                dayEnd: { type: 'string' },
                items: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['kind', 'key', 'label', 'title', 'line', 'status', 'startsAt', 'endsAt', 'removable'],
                    properties: {
                      kind: {
                        type: 'string',
                        enum: ['class', 'lesson'],
                        example: 'class',
                        description:
                          '`class` is a trip. `lesson` is only information: it has `reason` and `choose`, and no `from`, `to`, `leave` or `timing`.',
                      },
                      reason: { type: 'string', enum: ['stop'], description: 'Why a `lesson` is not a trip. `stop`: it has no stop yet.' },
                      choose: {
                        oneOf: [{ $ref: '#/components/schemas/ChooseStop' }, { type: 'null' }],
                        description: 'On a `lesson`: the button that picks its stop. Null once the class is over.',
                      },
                      key: { type: 'string', example: '4:600:UTOWN', description: 'The trip’s key, for POST /api/me/signal.' },
                      label: { type: 'string' },
                      title: {
                        type: 'string',
                        example: 'GEA1000 @ UTown',
                        description: 'The class or commitment as shown in Today.',
                      },
                      line: {
                        type: ['string', 'null'],
                        example: 'Leave by ~09:38 · D2 from PGP',
                        description:
                          'The row’s second line: the leave-by and how ("Leave by ~09:38 · D2 from PGP", "Leave by 13:39 · walk", with "~5 min late" when it will be), the bus you are on ("On the D2 · off at UTown · arrive 09:52"), or the second bus you are waiting for at a change ("P ~09:35 at Kent Vale"). Null once done, and with nothing to say yet. Show it as it is.',
                      },
                      status: {
                        type: 'string',
                        enum: ['done', 'next', 'later'],
                        description: '`next` is the first unfinished trip. Entries taken off today are omitted.',
                      },
                      from: { type: ['string', 'null'] },
                      fromName: { type: ['string', 'null'] },
                      to: { type: 'string' },
                      toName: { type: 'string' },
                      startsAt: { type: 'string', format: 'date-time' },
                      endsAt: { type: ['string', 'null'], format: 'date-time' },
                      venue: { type: 'string' },
                      leave: {
                        oneOf: [{ $ref: '#/components/schemas/Leave' }, { type: 'null' }],
                        description: 'As `leave` on GET /api/me/next.',
                      },
                      onBus: {
                        type: ['object', 'null'],
                        properties: {
                          svc: { type: 'string' },
                          off: { type: ['string', 'null'] },
                          arrive: { type: ['string', 'null'], format: 'date-time' },
                          estimated: {
                            type: 'boolean',
                            description: '`arrive` is not from the bus’s live time. Show it with a `~`.',
                          },
                        },
                      },
                      timing: {
                        oneOf: [{ $ref: '#/components/schemas/Timing' }, { type: 'null' }],
                        description: 'As `timing` on GET /api/me/next; for a `later` class, by leaving at `leave.at`.',
                      },
                      removable: { type: 'boolean' },
                    },
                  },
                },
                removed: {
                  type: 'array',
                  description:
                    'Entries taken off today one at a time ("Not going", on any device), while each can still be put back. Entries taken off by "Not on campus today" are not here: `back` restores those.',
                  items: {
                    type: 'object',
                    required: ['kind', 'key', 'label', 'title', 'line', 'status', 'startsAt', 'endsAt', 'removable', 'until'],
                    properties: {
                      kind: { type: 'string', enum: ['class'] },
                      key: { type: 'string', example: '4:600:UTOWN', description: 'For POST /api/me/signal `{kind: "reset", trip: key}`.' },
                      label: { type: 'string' },
                      title: { type: 'string', example: 'GEA1000 @ UTown' },
                      line: { type: 'null' },
                      status: { type: 'string', enum: ['later'] },
                      startsAt: { type: 'string', format: 'date-time' },
                      endsAt: { type: ['string', 'null'], format: 'date-time' },
                      venue: { type: 'string' },
                      removable: { type: 'boolean' },
                      until: {
                        type: 'string',
                        format: 'date-time',
                        example: '2026-08-27T01:10:00Z',
                        description:
                          'When the undo ends: ten minutes after it was taken off, or midnight if sooner. Take the button away then.',
                      },
                    },
                  },
                },
                note: { type: ['string', 'null'] },
              },
            }),
            headers: ANSWERED_ACCOUNT,
          },
        },
      },
    },
    '/api/me/signal': {
      post: {
        tags: ['Account'],
        summary: 'Say what you plan for a trip',
        description:
          'A plan for today, as card actions offer: `skipped` (not going today), `away` ("Not on campus today", ' +
          'on an idle trip: every class left today) and `back` (undoes it), and `reset` (undo). Nothing asks what ' +
          'happened: no answer is taken as on the planned bus a few minutes after it leaves. `trip` is the key from a card action ' +
          'or /me/day; without it, the trip in progress. Recorded for the day on every device, and answered with the new `/api/me/next`. ' +
          'Deleted at the end of the day. `reset` puts back one trip, until the `until` given with the undo. ' +
          'One already put back is left as it is.',
        operationId: 'meSignal',
        parameters: [h12Param, langParam],
        requestBody: jsonBody(
          {
            type: 'object',
            required: ['kind'],
            properties: {
              kind: { type: 'string', enum: ['skipped', 'reset', 'away', 'back'] },
              trip: { type: 'string' },
              lat: { type: 'number' },
              lon: { type: 'number' },
              acc: {
                type: 'number',
                minimum: 0,
                description: 'How far out `lat` and `lon` may be, in metres, as on `/api/me/next`: past 200 m they are treated as none.',
              },
            },
          },
          { kind: 'skipped', trip: '4:600:UTOWN' },
        ),
        responses: {
          '200': ok({ $ref: '#/components/schemas/MeAnswer' }),
          '400': errorResponse('Unknown kind, or a `trip` that is not one of today’s.', { error: 'no such trip today' }),
          '409': errorResponse('No trip in progress to say that about, or `reset` after its `until`.', {
            error: 'Too late to undo. GEA1000 is still removed from today.',
          }),
          '503': errorResponse('Trip tracking is not available.'),
        },
      },
    },
    '/api/me/step': {
      post: {
        tags: ['Account'],
        summary: 'Step to an earlier or later bus',
        description:
          'Takes another bus for a trip in place of the recommended one, until the trip ends: `trip` is `card.compare.trip` and `to` is the row’s own `to`, unchanged. Null goes back to the recommended bus. ' +
          'Kept for the day on every device; the leave reminder, widgets and Live Activity follow it. When the feed no longer lists that bus, the next of the same service from the same stop. ' +
          'Answered with the new `/api/me/next` for that trip (a favourite or a stop asked for, by its key), from `lat` and `lon` (with `acc`) when given; the location is not kept.',
        operationId: 'meStep',
        parameters: [h12Param, langParam],
        requestBody: jsonBody(
          {
            type: 'object',
            required: ['trip', 'to'],
            properties: {
              trip: { type: 'string', maxLength: 80 },
              to: { oneOf: [{ $ref: '#/components/schemas/StepTarget' }, { type: 'null' }] },
              lat: { type: 'number' },
              lon: { type: 'number' },
              acc: {
                type: 'number',
                minimum: 0,
                description: 'How far out `lat` and `lon` may be, in metres, as on `/api/me/next`: past 200 m they are treated as none.',
              },
            },
          },
          { trip: '4:600:UTOWN', to: { svc: 'D2', stop: 'COM3', board: '2026-10-07T01:52:00Z' } },
        ),
        responses: {
          '200': ok({ $ref: '#/components/schemas/MeAnswer' }),
          '400': errorResponse('No `trip` or `to`, or a `trip` that is not one of today’s.', { error: 'no such trip today' }),
          '409': errorResponse('The daily limit of active bus choices has been reached.', {
            error: 'too many bus choices today, reset another trip first',
          }),
          '503': errorResponse('Trip tracking is not available.'),
        },
      },
    },
    '/api/me/push': {
      post: {
        tags: ['Account'],
        summary: 'Register this device for push',
        description:
          'An app sends its Firebase Cloud Messaging token; the web app its Web Push subscription (`PushSubscription.toJSON()`, subscribed with the key from GET /api/me/push/key). ' +
          "The iPhone app sends `apns:` and its APNs device token in hex (`apns:<hex>`), and while a trip's Live Activity runs, that activity's push token as `apnsla:<hex>`, and from iOS 17.2 with its Live Activity setting on, the token that starts one as `apnsstart:<hex>`; a development build adds `:sandbox` to any of them (`apns:<hex>:sandbox`), so it is sent through Apple's sandbox. " +
          'A device keeps its latest of each; DELETE forgets them all. These are taken even while APNs is not set up on the server: the iPhone is pushed once it is. ' +
          "When the trip's phase changes, an app gets a data message `{kind: 'card', phase}` and should fetch `/api/me/next`. " +
          'The web app gets the same as an encrypted payload `{kind, phase, urgent, account}`, only when there is something to show; `account` is the `accountTag` of the account it is for. ' +
          "An iPhone gets an alert with the card's words (`aps.alert` with `mutable-content: 1`, so its notification service extension may re-word it from /api/me/next, `interruption-level` time-sensitive when it's time to go, passive otherwise) and `kind` and `phase` beside `aps`; " +
          'when there is nothing to show (no trip), its Live Activity already shows a quiet change, or it registered with `alerts: false`, a background push (`content-available: 1`) with the same `kind` and `phase`. ' +
          'Its Live Activity is sent `liveactivity` pushes, `event` `update` or `end` with the trip as `content-state`; one for an earlier trip ends when the next trip isn’t due yet, if the iPhone can start another by push. With none running, one is started once the trip is due (`event: start` to its `apnsstart:` token, once per trip and iPhone, and never for a trip in `ended`; see docs/internals/notifications.md). ' +
          "The week before a semester starts, a device whose account imported an older semester's timetable is sent the reminder to import the new one. " +
          "The Android app gets only `{kind: 'term'}` and fetches the words from GET /api/me/notice; the web app gets `{kind: 'term', title, body, zhTitle, zhBody}`, a notification to show as it is; an iPhone gets an alert in its language with the same fields beside `aps`. " +
          'A push address lives on one session; one the push service no longer knows is dropped.',
        operationId: 'mePushRegister',
        requestBody: jsonBody(
          {
            type: 'object',
            properties: {
              token: {
                type: 'string',
                maxLength: 2048,
                description:
                  'An FCM registration token; or from an iPhone `apns:<hex>` (its device token), `apnsla:<hex>` (its Live Activity token) or `apnsstart:<hex>` (the token that starts its Live Activity), with `:sandbox` from a development build.',
              },
              alerts: {
                type: 'boolean',
                description:
                  'With an `apns:` token: whether the leave alerts are on on this iPhone. With `false`, the trip is pushed to it only silently (a background push, no alert); left out, as by an older build, alerts as before.',
              },
              live: {
                type: 'boolean',
                description:
                  'With an `apns:` token: whether the Live Activity setting is on on this iPhone. With `false`, its `apnsstart:` token is forgotten, so no Live Activity is started by push; left out, nothing changes.',
              },
              activity: {
                type: 'boolean',
                description:
                  'With an `apns:` token: whether a Live Activity of this iPhone runs. With `false` (it ended on the phone), its `apnsla:` token is forgotten, so a later trip can start a new one; left out, nothing changes.',
              },
              h12: {
                type: 'boolean',
                description:
                  'With an `apns:` token: whether this iPhone shows 12-hour times. Its notifications and Live Activity are worded so, unless the account chose a clock; left out, as the card pushed.',
              },
              ended: {
                type: 'array',
                maxItems: 32,
                items: { type: 'string', example: '2026-08-27/4:600:UTOWN' },
                description:
                  'With an `apns:` token: the `card.tripId` of every trip whose Live Activity was ended or dismissed on this iPhone. None is started by push for them on this iPhone. It is the whole list and replaces the one this iPhone sent before, so an empty one clears it; left out, nothing changes. Only today’s are kept, until midnight.',
              },
              subscription: {
                type: 'object',
                required: ['endpoint', 'keys'],
                properties: {
                  endpoint: { type: 'string', format: 'uri' },
                  keys: { type: 'object', properties: { p256dh: { type: 'string' }, auth: { type: 'string' } } },
                },
              },
            },
          },
          { token: 'fcm-registration-token' },
        ),
        responses: {
          '200': ok({ type: 'object', properties: { ok: { type: 'boolean' } } }),
          '400': errorResponse(
            'No token, a malformed `apns:`, `apnsla:` or `apnsstart:` token, or a subscription that is not an https endpoint with keys.',
          ),
          '503': errorResponse('A subscription, but web push is not set up on this server.'),
        },
      },
      delete: {
        tags: ['Account'],
        summary: 'Stop push to this device',
        operationId: 'mePushForget',
        responses: { '200': ok({ type: 'object', properties: { ok: { type: 'boolean' } } }) },
      },
    },
    '/api/me/push/key': {
      get: {
        tags: ['Account'],
        summary: 'Web Push public key',
        description: "The server's VAPID public key (uncompressed P-256, base64url): the web app's `applicationServerKey`.",
        operationId: 'mePushKey',
        responses: {
          '200': ok({ type: 'object', properties: { key: { type: 'string' } } }),
          '503': errorResponse('Web push is not set up on this server.'),
        },
      },
    },
    '/api/me/notice': {
      get: {
        tags: ['Account'],
        summary: 'The new semester’s reminder',
        description:
          'The week before a semester starts, the reminder to import its timetable, for an account whose timetable is from an earlier semester; otherwise null. The Android app fetches it when a push says only `kind: term`, so the words do not travel through Firebase. Both languages, unless the account chose one in Settings.',
        operationId: 'meNotice',
        responses: {
          '200': ok(
            {
              type: 'object',
              properties: {
                notice: {
                  type: ['object', 'null'],
                  properties: {
                    title: { type: 'string' },
                    body: { type: 'string' },
                    zhTitle: { type: 'string' },
                    zhBody: { type: 'string' },
                  },
                },
              },
            },
            {
              notice: {
                title: 'Sem 1 2026/27 starts Mon 10 Aug',
                body: 'Import your new timetable from NUSMods, so your plans are right from the first day.',
                zhTitle: '2026/27 第 1 学期将于 8 月 10 日（周一）开始',
                zhBody: '从 NUSMods 导入新课表，让第一天起的行程安排都准确无误。',
              },
            },
          ),
          '401': errorResponse('No valid session.'),
        },
      },
    },
    '/api/me/feedback': {
      post: {
        tags: ['Account'],
        summary: 'Report a wrong answer',
        description:
          'Sends the answer you were looking at, with what was wrong (a reason from the list, a note, or both), for checking against what the buses did. `contact` is an optional line saying how to reach you. Kept with your account for 30 days and deleted with it. Only the sending session can export the contact line. The operator is emailed the reason, the app and its version, never your note, the answer or the contact line. Up to ten a day.',
        operationId: 'sendFeedback',
        requestBody: jsonBody(
          {
            type: 'object',
            required: ['platform'],
            properties: {
              kind: {
                type: 'string',
                enum: ['wrong', 'other'],
                default: 'wrong',
                description: 'A wrong answer, or a note about anything.',
              },
              reason: {
                type: 'string',
                enum: ['never-came', 'times-off', 'wrong-stop', 'walk-longer', 'wrong-class'],
                description:
                  'What was wrong with the answer, as the apps offer it: the bus never came, the times were off, the wrong stop, a longer walk, the wrong class. Only with kind wrong.',
              },
              note: {
                type: 'string',
                maxLength: 1000,
                description: 'What was wrong, or what you would like. Required unless there is a reason.',
              },
              contact: {
                type: ['string', 'null'],
                maxLength: 100,
                description:
                  'How to reach you: a Telegram handle, an email, anything. One line: a line break becomes a space. Not checked.',
              },
              platform: {
                type: 'string',
                enum: ['android', 'mac', 'ios', 'web'],
                description: 'The app sending it: the Android app, the Mac app, the iPhone app, or the website.',
              },
              appVersion: { type: 'string', maxLength: 20 },
              context: { type: 'object', description: 'The answer as shown (a /me/next response), up to 16,000 bytes of JSON.' },
            },
          },
          {
            kind: 'wrong',
            reason: 'never-came',
            note: 'Waited 20 min at COM3',
            contact: '@kentridge',
            platform: 'web',
            context: { label: 'D2 · 4 min' },
          },
        ),
        responses: {
          '201': created({ type: 'object', properties: { ok: { type: 'boolean' }, id: { type: 'string' } } }),
          '400': errorResponse('Missing or invalid field (no reason and an empty note, too); the message names it.'),
          '401': errorResponse('No valid session.'),
          '409': errorResponse('Ten reports already today.', { error: "that's a lot of reports for one day; thanks, try again tomorrow" }),
          '429': {
            ...errorResponse('Too many requests from this account, or over 10 reports a minute from this IP.'),
            headers: RETRY_AFTER,
          },
        },
      },
    },
    '/api/me/keys': {
      get: {
        tags: ['Account'],
        summary: 'Your API keys',
        description: 'Names, last four characters and dates. A key itself is only ever shown when it is made.',
        operationId: 'listKeys',
        responses: {
          '200': ok({
            type: 'object',
            properties: {
              keys: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    name: { type: 'string' },
                    hint: { type: 'string' },
                    created: { type: 'integer' },
                    lastUsed: { type: ['integer', 'null'] },
                  },
                },
              },
            },
          }),
          '401': errorResponse('No valid session.'),
        },
      },
      post: {
        tags: ['Account'],
        summary: 'Make an API key',
        description:
          'From the account page only (a signed-in browser). Up to five per account. The response is the only time the key is shown.',
        operationId: 'createKey',
        requestBody: jsonBody(
          { type: 'object', required: ['name'], properties: { name: { type: 'string', maxLength: 40 } } },
          { name: 'My script' },
        ),
        responses: {
          '201': created({
            type: 'object',
            properties: {
              key: { type: 'string', example: 'tk_…' },
              id: { type: 'string' },
              name: { type: 'string' },
              hint: { type: 'string' },
              created: { type: 'integer', description: 'Epoch milliseconds.' },
              lastUsed: { type: 'null', description: 'Never used yet.' },
            },
          }),
          '400': errorResponse('No name.'),
          '403': errorResponse('Not from the account page.'),
          '409': errorResponse('Five keys already.'),
        },
      },
    },
    '/api/me/profile': {
      get: {
        tags: ['Account'],
        summary: 'Your setup',
        description:
          'The `ETag` header is the profile’s version (`"0"` before it is first saved). Send it back as `If-Match` on PUT to save only if no other device saved since.',
        operationId: 'getProfile',
        responses: {
          '200': {
            ...ok({ $ref: '#/components/schemas/Profile' }),
            headers: {
              ETag: { description: 'The profile’s version, for `If-Match` on PUT /api/me/profile.', schema: { type: 'string' } },
            },
          },
          '401': errorResponse('No valid session.'),
        },
      },
      put: {
        tags: ['Account'],
        summary: 'Replace your setup',
        description:
          'Replaces the whole profile. Missing fields are reset to their defaults. Optional: send `If-Match` with the `ETag` from the GET the edit started from, ' +
          'and the save happens only if the profile is still that version (412 otherwise: read it again and redo the edit). Without it, the last save wins. ' +
          'The new version comes back as `ETag`. `home.residence` in the reply is the residence kept for the home stops, which is the one sent only when its stops are those.',
        operationId: 'putProfile',
        parameters: [
          {
            name: 'If-Match',
            in: 'header',
            required: false,
            schema: { type: 'string', example: '"1767225600000"' },
            description: 'The `ETag` of the profile this edit started from.',
          },
        ],
        requestBody: jsonBody({ $ref: '#/components/schemas/Profile' }),
        responses: {
          '200': {
            ...ok({ $ref: '#/components/schemas/Profile' }),
            headers: { ETag: { description: 'The profile’s new version.', schema: { type: 'string' } } },
          },
          '400': errorResponse('Invalid field; the message names it.'),
          '401': errorResponse('No valid session.'),
          '412': errorResponse('Sent with If-Match, and another device saved the profile since.'),
          '413': TOO_BIG,
        },
      },
    },
    '/api/me/once': {
      post: {
        tags: ['Account'],
        summary: 'Add a one-off trip',
        description:
          '"Science library at 14:00 today": `place` (a key from `places`, including `_home`) or `to` (a stop, place or room code), `atMin` (minutes past midnight, Singapore time), and optionally `label` ' +
          "and `date` (today by default, up to a week ahead). Kept in the profile's `once` and planned like a class that day, with its leave-by " +
          'and "Not going". Choosing `place: "_home"` saves `home: true` on that trip. A stop code alone schedules a visit to the stop. Answers with the new /me/next, planned from `lat` and `lon` when given, as /me/next is. ' +
          'A save from another device at the same moment is kept: the trip is added to it.',
        operationId: 'meOnce',
        parameters: [...coordParams, h12Param, langParam],
        requestBody: jsonBody(
          {
            type: 'object',
            required: ['atMin'],
            properties: {
              place: { type: 'string' },
              to: { type: 'string' },
              atMin: { type: 'integer' },
              label: { type: 'string' },
              date: { type: 'string', format: 'date' },
            },
          },
          { to: 'CLB', atMin: 840, label: 'Science library' },
        ),
        responses: {
          '200': ok({ $ref: '#/components/schemas/MeAnswer' }),
          '400': errorResponse(
            'Unknown place, a `label` with nothing to show once tidied, a time already past, a date that is not today or in the next week, or too many.',
          ),
          '409': errorResponse('Other devices kept saving the profile meanwhile; try again.'),
          '413': TOO_BIG,
        },
      },
    },
    '/api/me/import': {
      post: {
        tags: ['Account'],
        summary: 'Import a NUSMods timetable',
        description:
          'Replaces `trips` and `profile.unresolved` from a NUSMods share link, retaining stop choices and skips for matching lessons in the same term, and `term` with the semester they were read for. Newly mapped venues respect existing placements and skips. A changed end time keeps unambiguous choices, using teaching weeks to distinguish separate stops. Hand-entered classes in `manual` are kept: one already placed there by hand is not listed in `unresolved` again, and takes the lesson’s new end time if that has moved. When several lessons or placed classes could be the one that moved, the placed ones stay as they are and the lessons are listed. ' +
          'An import that would leave out a module NUSMods did not answer for (502), or that finds neither matched nor unresolved classes (422), changes nothing. The new profile’s version comes back as `ETag`.',
        operationId: 'meImport',
        requestBody: jsonBody(
          { type: 'object', required: ['share'], properties: { share: { type: 'string', format: 'uri' } } },
          { share: 'https://nusmods.com/timetable/sem-1/share?CS2030=LEC:1,LAB:08' },
        ),
        responses: {
          '200': {
            ...ok({
              type: 'object',
              required: ['profile', 'unresolved', 'missing', 'online', 'outsideNetwork', 'term', 'needsReimport', 'reimportReason'],
              properties: {
                profile: { $ref: '#/components/schemas/Profile' },
                unresolved: {
                  type: 'array',
                  description:
                    'Classes whose venue could not be matched to a stop, to place by hand. Hybrid placeholders have no reliable location. Excludes lessons already placed in `manual` or skipped in the profile.',
                  items: { $ref: '#/components/schemas/Unresolved' },
                  example: [{ module: 'FE5214', venue: 'E-Hybrid_B', day: 3, arriveByMin: 540, endMin: 600 }],
                },
                missing: {
                  type: 'array',
                  items: { type: 'string' },
                  example: ['CS9999'],
                  description: 'Modules NUSMods has no timetable for in that semester (a typo, or not offered then).',
                },
                outsideNetwork: {
                  type: 'integer',
                  minimum: 0,
                  example: 1,
                  description: 'Duke-NUS lessons excluded from shuttle planning and stop review.',
                },
                online: { type: 'integer', minimum: 0, description: 'Online or TBA lessons, which have no stop and are left out.' },
                term: { type: 'string', example: 'Sem 1 2026/27', description: 'The semester the classes were read for, in words.' },
                needsReimport: {
                  type: 'boolean',
                  description: 'As on GET /api/me, after this import: true when the link was for a semester that has ended.',
                },
                reimportReason: { type: ['string', 'null'], example: null },
                dropped: {
                  type: 'integer',
                  minimum: 1,
                  description:
                    'Classes beyond `limits.trips` across matched and unresolved lessons, unresolved lessons left out to fit the profile size limit, or lessons with teaching weeks the profile cannot hold. Matched classes take priority.',
                },
              },
            }),
            headers: {
              ETag: { description: 'The profile’s new version, for `If-Match` on PUT /api/me/profile.', schema: { type: 'string' } },
            },
          },
          '400': errorResponse(BAD_LINK),
          '409': errorResponse('Other devices kept saving the profile meanwhile; try again.'),
          '413': TOO_BIG,
          '422': IMPORT_NOTHING,
          '429': IMPORTS_429,
          '502': NUSMODS_DOWN,
        },
      },
    },
    '/api/me/import/preview': {
      post: {
        tags: ['Account'],
        summary: 'Preview a NUSMods import',
        description:
          'What importing a share link would add, change, remove and keep, compared with the saved timetable by the rules the import itself follows. Saves nothing. Show it when `needsConfirmation` is true, then send its `review` to POST /api/me/import/apply. A preview needs no cancelling.',
        operationId: 'meImportPreview',
        parameters: [h12Param, langParam],
        requestBody: jsonBody(
          { type: 'object', required: ['share'], properties: { share: SHARE_LINK } },
          { share: 'https://nusmods.com/timetable/sem-1/share?CS1010S=LAB:1&XX9999=LEC:1' },
        ),
        responses: {
          '200': ok({ $ref: '#/components/schemas/ImportPreview' }),
          '400': errorResponse(BAD_LINK),
          '413': TOO_BIG,
          '422': IMPORT_NOTHING,
          '429': IMPORTS_429,
          '502': NUSMODS_DOWN,
        },
      },
    },
    '/api/me/import/apply': {
      post: {
        tags: ['Account'],
        summary: 'Apply a previewed import',
        description:
          'Asks NUSMods about the link again, where a preview may use an answer up to a day old, and saves the import only if it is exactly what was previewed, onto the same saved timetable. If another device changed the timetable meanwhile, or NUSMods answers differently, nothing is saved and the 409 carries a new `preview` to review. Other settings, such as the language, can change in between. ' +
          'After a lost reply, send the same request again: `alreadyApplied` is then true and nothing is written twice. It is also true when the timetable already matched the preview.',
        operationId: 'meImportApply',
        parameters: [h12Param, langParam],
        requestBody: jsonBody(
          {
            type: 'object',
            required: ['share', 'review'],
            properties: { share: SHARE_LINK, review: { $ref: '#/components/schemas/ImportPreview/properties/review' } },
          },
          {
            share: 'https://nusmods.com/timetable/sem-1/share?CS1010S=LAB:1&XX9999=LEC:1',
            review: '0f3a5c7e9b1d2f4a6c8e0b1d.1b2c3d4e5f60718293a4b5c6.a1b2c3d4e5f6a7b8c9d0e1f2',
          },
        ),
        responses: {
          '200': {
            ...ok({
              type: 'object',
              required: ['alreadyApplied', 'profile', 'unresolved', 'term', 'needsReimport', 'reimportReason'],
              properties: {
                alreadyApplied: { type: 'boolean', description: 'The saved timetable was already this import, so nothing was written.' },
                profile: { $ref: '#/components/schemas/Profile' },
                unresolved: {
                  type: 'array',
                  description: 'The classes still to be given a stop: `profile.unresolved` without the skipped ones.',
                  items: { $ref: '#/components/schemas/Unresolved' },
                },
                term: { type: ['string', 'null'], example: 'Sem 1 2026/27', description: 'The semester the timetable is for, in words.' },
                needsReimport: {
                  type: 'boolean',
                  description: 'As on GET /api/me, after this import: true when the link was for a semester that has ended.',
                },
                reimportReason: { type: ['string', 'null'], example: null },
              },
            }),
            headers: {
              ETag: { description: 'The profile’s version, for `If-Match` on PUT /api/me/profile.', schema: { type: 'string' } },
            },
          },
          '400': errorResponse(`${BAD_LINK} Or no \`review\` from a preview.`),
          '409': errorResponse(
            'The timetable or the import is not the one that was reviewed: nothing was saved, and `preview` is what the link would do now. Without `preview`, other devices kept saving the profile meanwhile; try again.',
          ),
          '413': TOO_BIG,
          '422': IMPORT_NOTHING,
          '429': IMPORTS_429,
          '502': NUSMODS_DOWN,
        },
      },
    },
    '/api/me': {
      get: {
        tags: ['Account'],
        summary: 'Who you are signed in as',
        description:
          'The first thing every page and app asks. `kind` is how this request signed in: a browser (`web`) or an app (`device`). `needsReimport` (with `reimportReason`) says the timetable is from an old term or semester. ' +
          '`onboarding` is the first-time setup step to show, or null. In a browser this returns `sessionTag`, so a tab can recognise the same session after a reload, and `accountTag`, to send as `x-terminus-account`. `devices` counts this device and other fully installed devices, including browsers and excluding Apple Watches. At 1, unpairing is refused. Warn that deletion revokes any API keys. A phone without a ticket (`hasRestoreTicket` is false) can ask for a new one.',
        operationId: 'me',
        parameters: [
          {
            name: 'activate',
            in: 'query',
            schema: { type: 'string', enum: ['1'] },
            example: '1',
            description:
              'Activate a saved app pairing token before switching to it. Its place cannot be reclaimed. Until its first ordinary request it cannot let the last installed device unpair.',
          },
          {
            name: 'x-terminus-renew',
            in: 'header',
            schema: { type: 'string', enum: ['1'] },
            example: '1',
            description: 'Request browser cookie renewal while holding the shared Web Lock for session changes. Omit during pairing.',
          },
        ],
        responses: {
          '200': ok({ $ref: '#/components/schemas/Me' }),
          '401': errorResponse('No valid session.'),
        },
      },
      delete: {
        tags: ['Account'],
        summary: 'Delete everything',
        description:
          'Deletes the setup and everything kept for it, today’s trip included, on every device. Any device but an Apple Watch can.',
        operationId: 'deleteMe',
        responses: {
          '200': ok({ type: 'object', properties: { ok: { type: 'boolean' } } }),
          '401': errorResponse('No valid session.'),
          '403': ON_THE_IPHONE,
        },
      },
    },
    '/api/me/export': {
      get: {
        tags: ['Account'],
        summary: 'Download your data',
        description:
          'Everything kept for the account, as a JSON file: the account and its dates, the profile, devices (with their app, version, push address, an iPhone’s Live Activity push address and the language its notifications are worded in), API keys (name, last four characters and dates, never the key), feedback, and today’s trip. ' +
          'Signed in by the cookie, it must name the account, unlike other reads: in `x-terminus-account`, or as `?account=` for a link. Naming none, or another one, is refused with 412.',
        operationId: 'meExport',
        responses: {
          '200': ok({
            type: 'object',
            properties: {
              created: { type: ['string', 'null'], format: 'date-time' },
              lastSeen: { type: ['string', 'null'], format: 'date-time' },
              startedIn: { type: ['string', 'null'], description: 'Where the account was made: the website, or an app.' },
              profile: {
                type: ['object', 'null'],
                description: 'The profile as saved (see GET /api/me/profile); null before the first save.',
              },
              today: { type: ['object', 'null'], description: 'Today’s trip as the server keeps it.' },
              sessions: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    kind: { type: 'string', enum: ['web', 'device'] },
                    name: { type: ['string', 'null'] },
                    platform: { type: ['string', 'null'] },
                    app: { type: ['string', 'null'], description: 'The app and its version, as it last said.' },
                    push: {
                      type: ['object', 'null'],
                      properties: { service: { type: 'string', enum: ['firebase', 'web', 'apple'] }, address: {} },
                    },
                    liveActivityPush: {
                      type: ['object', 'null'],
                      description: 'An iPhone’s: the push address of its trip Live Activity, while one runs.',
                      properties: { service: { type: 'string', enum: ['apple'] }, address: { type: 'string' } },
                    },
                    liveActivityStartPush: {
                      type: ['object', 'null'],
                      description:
                        'An iPhone’s: the push address that starts its trip Live Activity once the trip is due, while its Live Activity setting is on.',
                      properties: { service: { type: 'string', enum: ['apple'] }, address: { type: 'string' } },
                    },
                    pushLanguage: {
                      type: ['string', 'null'],
                      enum: ['en', 'zh', null],
                      description: 'An iPhone’s: the language its notifications are worded in.',
                    },
                    pushAlerts: {
                      type: ['boolean', 'null'],
                      description: 'An iPhone’s: whether its leave alerts are on, as it last said (null: not said).',
                    },
                    pushClock: {
                      type: ['string', 'null'],
                      enum: ['12', '24', null],
                      description: 'An iPhone’s: whether it shows 12- or 24-hour times, as it last said (null: not said).',
                    },
                    created: { type: 'string', format: 'date-time' },
                    lastSeen: { type: 'string', format: 'date-time' },
                    expires: { type: ['string', 'null'], format: 'date-time' },
                  },
                },
              },
              apiKeys: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    endsWith: { type: 'string' },
                    created: { type: 'string', format: 'date-time' },
                    lastUsed: { type: ['string', 'null'], format: 'date-time' },
                  },
                },
              },
              feedback: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    created: { type: 'string', format: 'date-time' },
                    kind: { type: 'string' },
                    reason: { type: ['string', 'null'], description: 'What was wrong, from the list in POST /api/me/feedback.' },
                    note: { type: 'string' },
                    contact: {
                      type: ['string', 'null'],
                      description: 'The contact line, or null if omitted or exported from another session.',
                      example: '@kentridge',
                    },
                    platform: { type: 'string' },
                    appVersion: { type: ['string', 'null'] },
                    answer: { type: ['object', 'null'], description: 'The answer sent with the report.' },
                  },
                },
              },
            },
          }),
          '401': errorResponse('No valid session.'),
        },
      },
    },
    '/api/me/pair-code': {
      post: {
        tags: ['Account'],
        summary: 'Make a pairing code',
        description:
          'A 6-character code for `/api/pair` and `/api/pair/web`, to show with a QR code of `/pair?code=<code>`, or to hand to an Apple Watch. It works once, for 10 minutes, and ends when the device that made it is removed or unpaired. A new code from any device of the setup replaces the one before. Any device but an Apple Watch can make one.',
        operationId: 'pairCode',
        responses: {
          '200': ok({
            type: 'object',
            required: ['code', 'issuedAt', 'expires'],
            properties: {
              code: { type: 'string', example: 'K7QX4M' },
              issuedAt: {
                type: 'integer',
                description: 'Epoch milliseconds. Devices created earlier joined with another code.',
                example: 1_791_000_000_000,
              },
              expires: { type: 'integer', description: 'Epoch milliseconds.', example: 1_791_000_600_000 },
            },
          }),
          '401': errorResponse('No valid session.'),
          '403': ON_THE_IPHONE,
        },
      },
    },
    '/api/me/restore-ticket': {
      post: {
        tags: ['Account'],
        summary: 'Get a ticket for a restored phone',
        description:
          'A secret for this phone to keep where its backup reaches, so that a phone restored from the backup can rejoin the setup with `/api/restore`. The token itself must stay out of backups. One restore consumes it when the new phone first authenticates. It also expires if this phone leaves, goes 150 days unused or requests a new ticket. Keep it until `/api/me` reports `hasRestoreTicket: false`. iPhone and Android apps only.',
        operationId: 'restoreTicket',
        responses: {
          '200': ok({ type: 'object', required: ['ticket'], properties: { ticket: { type: 'string' } } }, { ticket: 'r8Qm…' }),
          '401': errorResponse('No valid session.'),
          '403': errorResponse('Not a phone: a Mac, a browser or an Apple Watch.', { error: 'only a phone can keep a restore ticket' }),
        },
      },
    },
    '/api/me/keys/{id}': {
      delete: {
        tags: ['Account'],
        summary: 'Revoke an API key',
        description:
          'From the account page only. The key stops working at once, except on `/api/buses`, which remembers who is asking for up to 30 seconds and may let it through until then.',
        operationId: 'revokeKey',
        parameters: [
          { name: 'id', in: 'path', required: true, description: 'The `id` from `GET /api/me/keys`.', schema: { type: 'string' } },
        ],
        responses: {
          '200': ok({ type: 'object', properties: { ok: { type: 'boolean' } } }),
          '403': errorResponse('Not from the account page.'),
          '404': errorResponse('No such key.'),
        },
      },
    },
    '/api/me/devices': {
      get: {
        tags: ['Account'],
        summary: 'Your devices',
        description:
          'The apps and browsers on the setup, oldest first, and their Apple Watches. A new device appears at its first ordinary request, or one minute after activation if installation stalls. One unused for 150 days is gone from the list. `current` is the device asking.',
        operationId: 'listDevices',
        responses: {
          '200': ok(
            {
              type: 'object',
              required: ['devices'],
              properties: {
                devices: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['id', 'name', 'platform', 'watch', 'phone', 'created', 'lastSeen', 'current'],
                    properties: {
                      id: { type: 'string' },
                      name: {
                        type: 'string',
                        description:
                          'The name the app gave, or for a browser what `User-Agent` said, in the language of the request ("Safari on Mac"). A plain word for its kind when there is none.',
                      },
                      platform: DEVICE_PLATFORM,
                      installing: {
                        type: 'boolean',
                        example: true,
                        description:
                          'The app activated its token but has not finished pairing. It can be removed and does not count towards unpairing.',
                      },
                      watch: { type: 'boolean', description: 'An Apple Watch (its `platform` is `ios`). Not one of the 5 devices.' },
                      phone: {
                        type: ['string', 'null'],
                        description: 'For a watch, the `id` of the iPhone it belongs to. Null otherwise.',
                      },
                      created: { type: 'integer', description: 'Epoch milliseconds.' },
                      lastSeen: { type: 'integer', description: 'Epoch milliseconds, to about an hour.' },
                      current: { type: 'boolean' },
                    },
                  },
                },
              },
            },
            {
              devices: [
                {
                  id: '5d0c3e1f9a2b47c8',
                  name: 'iPhone 17',
                  platform: 'ios',
                  watch: false,
                  phone: null,
                  created: 1_791_000_000_000,
                  lastSeen: 1_791_400_000_000,
                  current: true,
                },
                {
                  id: 'b3f7c51be7d1a413',
                  name: 'Apple Watch',
                  platform: 'ios',
                  watch: true,
                  phone: '5d0c3e1f9a2b47c8',
                  created: 1_791_000_060_000,
                  lastSeen: 1_791_400_000_000,
                  current: false,
                },
                {
                  id: '9be0d4a1c3773f9a',
                  name: 'MacBook',
                  platform: 'mac',
                  installing: true,
                  watch: false,
                  phone: null,
                  created: 1_791_100_000_000,
                  lastSeen: 1_791_300_000_000,
                  current: false,
                },
              ],
            },
          ),
          '401': errorResponse('No valid session.'),
        },
      },
    },
    '/api/me/devices/{id}': {
      delete: {
        tags: ['Account'],
        summary: 'Remove another device',
        description:
          'Ends another device’s session, and with an iPhone its watches. Any device but an Apple Watch can. The device asking leaves with `/api/auth/logout` instead.',
        operationId: 'removeDevice',
        parameters: [
          { name: 'id', in: 'path', required: true, description: 'The `id` from `GET /api/me/devices`.', schema: { type: 'string' } },
        ],
        responses: {
          '200': ok({ type: 'object', properties: { ok: { type: 'boolean' } } }),
          '400': errorResponse('The device asking.', { error: 'this is the device you are using: unpair it instead' }),
          '403': ON_THE_IPHONE,
          '404': errorResponse('No such device.'),
        },
      },
    },
    '/api/auth/logout': {
      post: {
        tags: ['Account'],
        summary: 'Unpair this device',
        description:
          'Ends this session (a browser’s, or a device token) and clears the cookie. An iPhone’s watches end with it. The last device, excluding Watches, cannot unpair. Use DELETE /api/me for deliberate deletion. After confirming a replacement, an app retires its previous token with `replaced=1`, deleting that setup if it was the last device. Answers 200 when the session had already ended.',
        operationId: 'logout',
        parameters: [
          {
            name: 'discard',
            in: 'query',
            schema: { type: 'string', enum: ['1'] },
            example: '1',
            description: 'App bearer token only. Release an abandoned installation. A fully installed last device remains protected.',
          },
          {
            name: 'replaced',
            in: 'query',
            schema: { type: 'string', enum: ['1'] },
            example: '1',
            description: 'App bearer token only. Allow cleanup of a replaced setup or an abandoned setup attempt.',
          },
        ],
        responses: {
          '200': ok({ type: 'object', properties: { ok: { type: 'boolean' } } }),
          '403': errorResponse('The form was posted from another site.'),
          '409': errorResponse('This is the last device. Its session stays active.', { error: 'only this device has your timetable now' }),
          '429': BAD_TOKEN_429,
        },
      },
    },
    '/docs': {
      get: {
        tags: ['Service'],
        summary: 'This documentation',
        description: 'The HTML page that renders `/api/openapi.json`.',
        operationId: 'docs',
        security: [],
        responses: { '200': { description: 'The documentation page.', content: { 'text/html': {} } } },
      },
    },
    '/api/openapi.json': {
      get: {
        tags: ['Service'],
        summary: 'This description',
        description: 'The OpenAPI 3.1 description of the API, with `servers` set to the site that served it.',
        operationId: 'openapi',
        security: [],
        responses: { '200': ok({ type: 'object' }), '304': { description: 'Your copy is current (`If-None-Match`).' } },
      },
    },
    '/api/admin/appversion': {
      get: {
        tags: ['Service'],
        summary: 'The uNivUS version the feed takes',
        description:
          'The version string this server sends NUS, which it keeps up with new uNivUS releases on its own, for the weekly scrape of the stop graph. Needs the operator token, or the scrape token (which opens this route and nothing else), in `x-health-token`: answers 404 without one.',
        operationId: 'adminAppVersion',
        security: [{ operator: [] }],
        responses: {
          '200': ok(
            {
              type: 'object',
              required: ['version'],
              properties: { version: { type: 'string', description: 'As uNivUS sends it: `univus_android_<versionName>_<versionCode>`.' } },
            },
            { version: 'univus_android_2.60.3_144' },
          ),
          '404': errorResponse('No operator or scrape token, or the wrong one.'),
          '503': errorResponse('This server has no version to send.', { error: 'the NUS feed is not configured' }),
        },
      },
    },
    '/api/admin/stats': {
      get: {
        tags: ['Service'],
        summary: 'The operator dashboard’s data',
        description:
          'Counts of accounts, devices and feedback, the feed’s state and recent incidents, and (when configured) answers and errors per day. Answers 404 without the operator token.',
        operationId: 'adminStats',
        security: [{ operator: [] }],
        responses: {
          '200': ok({
            type: 'object',
            properties: {
              now: { type: 'string', format: 'date-time' },
              feed: {
                type: ['object', 'null'],
                properties: {
                  up: { type: 'boolean' },
                  since: { type: 'string', format: 'date-time' },
                  checkedAt: { type: 'string', format: 'date-time' },
                },
              },
              incidents: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    start: { type: 'string', format: 'date-time' },
                    end: { type: ['string', 'null'], format: 'date-time' },
                    cause: { type: 'string' },
                  },
                },
              },
              analytics: {
                type: ['object', 'null'],
                description:
                  'Answers and errors per day, answers by quality, and the other totals from Analytics Engine; null when it is not configured.',
                properties: {
                  error: { type: 'string', description: 'Why Analytics Engine could not be read; sent alone.' },
                  crashTextsFailed: {
                    type: 'boolean',
                    description: 'True when the messages and stacks in `appErrors` could not be read, and are empty.',
                  },
                  appErrorsUnlisted: {
                    type: 'array',
                    description: 'The week’s crashes past the 25 in `appErrors`, added up by platform.',
                    items: {
                      type: 'object',
                      required: ['platform', 'errors', 'n', 'fatal'],
                      properties: {
                        platform: { type: 'string' },
                        errors: { type: 'integer', description: 'How many different crashes.' },
                        n: { type: 'integer', description: 'How many reports.' },
                        fatal: { type: 'integer', description: 'How many of the reports closed the app.' },
                      },
                    },
                  },
                },
                example: {
                  crashTextsFailed: false,
                  appErrorsUnlisted: [{ platform: 'android', errors: 3, n: 6, fatal: 2 }],
                },
              },
              database: {
                type: 'object',
                description: 'How much the database holds.',
                properties: {
                  bytes: { type: ['integer', 'null'], description: 'Its size now; null when D1 did not say.' },
                  alertBytes: { type: 'integer', description: 'The size at which the operator is emailed.' },
                  maxBytes: { type: 'integer', description: 'The most a D1 database can hold.' },
                },
              },
              accounts: { type: 'object', additionalProperties: { type: 'integer' } },
              devices: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { platform: { type: ['string', 'null'] }, total: { type: 'integer' }, active7: { type: 'integer' } },
                },
              },
              clients: {
                type: 'array',
                description:
                  'App versions, from the version each device last sent: devices used in the last 7 days (`n`), 30 and 90. A device is signed out after 150 days unused.',
                items: {
                  type: 'object',
                  properties: {
                    client: { type: ['string', 'null'] },
                    n: { type: 'integer' },
                    d30: { type: 'integer' },
                    d90: { type: 'integer' },
                  },
                },
              },
              apiKeys: {
                type: 'object',
                description:
                  'How many API keys there are (`total`), how many were used in the last 7 days (`used7d`), and the 500 most lately used keys, most lately used first.',
                properties: {
                  total: { type: 'integer' },
                  used7d: { type: 'integer' },
                  list: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        id: { type: 'string' },
                        name: { type: 'string' },
                        hint: { type: 'string', description: 'The key’s last four characters.' },
                        created: { type: 'string', format: 'date-time' },
                        lastUsed: { type: ['string', 'null'], format: 'date-time' },
                      },
                    },
                  },
                },
              },
              feedback: {
                type: 'object',
                description: 'Reports in the last week, and the latest 25 with their notes, contact lines and answers.',
              },
              collect: {
                type: 'object',
                description: 'Which of the extra statistics are being collected: set with POST /api/admin/collect.',
                properties: collectSwitches,
              },
            },
          }),
          '404': errorResponse('No operator token, or the wrong one.'),
        },
      },
    },
    '/api/admin/collect': {
      post: {
        tags: ['Service'],
        summary: 'Turn one of the operator’s statistics on or off',
        description:
          'The switches for the optional statistics: `active` (how many accounts used it each day, by app and version, counted from the sessions already kept), `errors` (crash and error reports from the apps and the website, POST /api/errors), and `timing` (how long the apps and the website take to open and respond, POST /api/timings). Each is off until turned on. Answers every switch. Answers 404 without the operator token.',
        operationId: 'adminCollect',
        security: [{ operator: [] }],
        requestBody: jsonBody({
          type: 'object',
          required: ['name', 'on'],
          properties: {
            name: { type: 'string', enum: COLLECTORS },
            on: { type: 'boolean' },
          },
        }),
        responses: {
          '200': ok({ type: 'object', properties: collectSwitches }),
          '400': errorResponse('No such switch, or `on` is not true or false.'),
          '404': errorResponse('No operator token, or the wrong one.'),
        },
      },
    },
    '/api/admin/crashes/dismiss': {
      post: {
        tags: ['Service'],
        summary: 'Hide a crash from the operator’s dashboard',
        description:
          'Analytics Engine cannot delete a report, so this hides one crash, by its fingerprint, from `appErrors` in GET /api/admin/stats until a report of it comes in after now. Answers 404 without the operator token.',
        operationId: 'adminDismissCrash',
        security: [{ operator: [] }],
        requestBody: jsonBody({
          type: 'object',
          required: ['fingerprint'],
          properties: { fingerprint: { type: 'string', pattern: '^[0-9a-f]{1,32}$', example: '18b32d7aae56' } },
        }),
        responses: {
          '204': { description: 'Hidden.' },
          '400': errorResponse('No fingerprint, or not one.'),
          '404': errorResponse('No operator token, or the wrong one.'),
        },
      },
    },
    '/api/admin/reports/delete': {
      post: {
        tags: ['Service'],
        summary: 'Delete a user’s report from the operator’s dashboard',
        description:
          'Deletes one “This was wrong” report, by the `id` in `feedback.latest` of GET /api/admin/stats, for good. Answers 204 whether or not it was still there, and 404 without the operator token.',
        operationId: 'adminDeleteReport',
        security: [{ operator: [] }],
        requestBody: jsonBody({
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string', pattern: '^[\\w-]{1,64}$', example: '0b9f3c2e-5d1a-4c7e-9a8b-2f6d4e1c3a70' } },
        }),
        responses: {
          '204': { description: 'Deleted, or already gone.' },
          '400': errorResponse('No id, or not a report’s.'),
          '404': errorResponse('No operator token, or the wrong one.'),
        },
      },
    },
    '/api/errors': {
      post: {
        tags: ['Service'],
        summary: 'Report a crash or an error in an app or the website',
        description:
          'What broke, never who it broke for: no account, session, device or install id is asked for or kept. The message and stack are scrubbed of URL queries, email addresses, home folder names, IP addresses, coordinates, long numbers and token-like strings before they are kept, for three months. Each app has a switch to stop sending them. Answers 204 whether or not the report was kept (it is dropped while the operator has `errors` off).',
        operationId: 'reportError',
        security: [],
        requestBody: jsonBody({
          type: 'object',
          required: ['platform', 'version', 'type'],
          properties: {
            platform: { type: 'string', enum: ['android', 'mac', 'ios', 'web'] },
            version: { type: 'string', maxLength: 32, description: 'The app’s version, e.g. `3.1.0`.' },
            os: {
              type: 'string',
              maxLength: 40,
              description: 'The system or browser and its major version, e.g. `Android 15`, `macOS 26`, `Chrome 140`.',
            },
            type: {
              type: 'string',
              maxLength: 120,
              description: 'The error’s type, e.g. `java.lang.IllegalStateException` or `TypeError`.',
            },
            message: { type: 'string', description: 'The error’s message; the first 300 characters are kept.' },
            stack: { type: 'string', description: 'The stack trace; the first 40 lines are kept, up to 3,000 characters.' },
            fatal: { type: 'boolean', description: 'true for a crash that ended the app.' },
          },
        }),
        responses: {
          '204': { description: 'Received.' },
          '400': errorResponse('Not a report: platform, version or type missing or not allowed.'),
          '429': { ...errorResponse('Too many requests from this address.'), headers: RETRY_AFTER },
        },
      },
    },
    '/api/timings': {
      post: {
        tags: ['Service'],
        summary: 'Send how long an app or the website took',
        description:
          'For terminus’s own apps and website: a few times from one launch, such as how long until the first card. Never an account, session, device or install id, a stop, a place or free text; any other field is ignored. Send only while the last live `/api/me` or `/api/me/*` answer, or answer from here, carried `x-terminus-timings: on`; `off` means drop what is waiting. While it is `on`, those `/api/me` answers also carry `x-terminus-protocol` (`http1`, `http2` or `http3`): the HTTP version the request came by, to send back as a sample’s `protocol`. While the operator has `timing` off, answers 204 without reading the body. One sample outside the limits refuses the whole batch.',
        operationId: 'sendTimings',
        security: [],
        requestBody: jsonBody({ $ref: '#/components/schemas/ClientTimings' }),
        responses: {
          '204': {
            description: 'Received, or dropped because timings are off.',
            headers: {
              'x-terminus-timings': {
                description: 'Whether timings are being collected: stop sending on `off`.',
                schema: { type: 'string', enum: ['on', 'off'] },
              },
            },
          },
          '400': errorResponse(
            'An unknown client, metric, start, connection or protocol, a version or time outside its limits, or no samples or over 20.',
          ),
          '429': { ...errorResponse('Too many requests from this address.'), headers: RETRY_AFTER },
        },
      },
    },
    '/api/admin/passkey/challenge': {
      get: {
        tags: ['Service'],
        summary: 'A passkey challenge, for the operator’s pages',
        description:
          'A fresh WebAuthn challenge (base64url, good for five minutes), the relying party id (this request’s host: each address keeps its own passkeys) and the COSE algorithms accepted. With `register=1`, for adding a passkey: needs the operator token itself in `x-health-token` (answers 404 without it, before any passkey is made), and lists the passkeys kept for this host in `exclude`. Answers 404 when the operator token is not configured on the server.',
        operationId: 'passkeyChallenge',
        security: [],
        parameters: [
          {
            name: 'register',
            in: 'query',
            description: 'Set to `1` for a challenge to add a passkey with.',
            schema: { type: 'string', enum: ['1'] },
          },
        ],
        responses: {
          '200': ok(
            {
              type: 'object',
              required: ['challenge', 'rpId', 'algs'],
              properties: {
                challenge: { type: 'string' },
                rpId: { type: 'string' },
                algs: { type: 'array', items: { type: 'integer' } },
                exclude: {
                  type: 'array',
                  items: { type: 'string' },
                  description: 'With `register=1`: the ids of the passkeys kept for this host.',
                },
              },
            },
            { challenge: 'AAABkx3T9QBp2kq0Vf8mX7c1n4WbQe5yRzLhJtU0', rpId: 'terminus.run', algs: [-8, -7, -257] },
          ),
          '404': errorResponse('The operator token is not configured; or, with `register=1`, not sent.'),
        },
      },
    },
    '/api/admin/passkey/register': {
      post: {
        tags: ['Service'],
        summary: 'Add a passkey for the operator’s pages',
        description:
          'Keeps a new passkey, made with a challenge from `/api/admin/passkey/challenge`, and answers with an operator session, as signing in does. Needs the operator token itself in `x-health-token` (a session will not do): answers 404 without it. `key` is the public key as the browser gives it (`getPublicKey()`, SPKI) and `alg` its COSE algorithm; the user must have been verified (a fingerprint, a face or the device’s PIN).',
        operationId: 'passkeyRegister',
        security: [{ operator: [] }],
        requestBody: jsonBody({
          type: 'object',
          required: ['id', 'key', 'alg', 'clientData', 'authData'],
          properties: {
            id: { type: 'string', description: 'The credential id, base64url.' },
            key: { type: 'string', description: 'The public key, SPKI, base64url.' },
            alg: { type: 'integer', enum: [-8, -7, -257] },
            clientData: { type: 'string', description: '`clientDataJSON`, base64url.' },
            authData: { type: 'string', description: '`getAuthenticatorData()`, base64url.' },
            name: { type: 'string', maxLength: 60, description: 'What the device is, for telling passkeys apart.' },
          },
        }),
        responses: {
          '201': { ...ok({ $ref: '#/components/schemas/OperatorSession' }), description: 'Kept; signed in.' },
          '400': errorResponse('Something missing, or a kind of key not accepted.'),
          '403': errorResponse('The challenge ran out, or the passkey was not made for this site, or without verifying the user.'),
          '404': errorResponse('No operator token, or the wrong one.'),
          '409': errorResponse('Twenty passkeys are kept already.'),
          '503': errorResponse(
            'The passkeys kept already could not be read, so nothing was changed. The error says whether to try again or repair the stored list.',
          ),
        },
      },
    },
    '/api/admin/passkey/signin': {
      post: {
        tags: ['Service'],
        summary: 'Sign in to the operator’s pages with a passkey',
        description:
          'Checks a WebAuthn assertion for a challenge from `/api/admin/passkey/challenge` against the passkeys kept for this host, and answers with an operator session: sent in `x-health-token`, it opens what the operator token does (except adding a passkey) for 12 hours. Changing the operator token ends every session.',
        operationId: 'passkeySignIn',
        security: [],
        requestBody: jsonBody({
          type: 'object',
          required: ['id', 'clientData', 'authData', 'signature'],
          properties: {
            id: { type: 'string', description: 'The credential id, base64url.' },
            clientData: { type: 'string', description: '`clientDataJSON`, base64url.' },
            authData: { type: 'string', description: '`authenticatorData`, base64url.' },
            signature: { type: 'string', description: 'The signature, base64url.' },
          },
        }),
        responses: {
          '200': ok({ $ref: '#/components/schemas/OperatorSession' }),
          '400': errorResponse('Something missing.'),
          '403': errorResponse('Not a passkey kept for this site, or the challenge ran out, or the signature does not check.'),
          '404': errorResponse('The operator token is not configured.'),
        },
      },
    },
    '/map/style.json': {
      get: {
        tags: ['Map'],
        summary: 'The street map’s style',
        description:
          'A MapLibre style: the Protomaps light or dark map without its points of interest, with every URL on this site. Open, like the website.',
        operationId: 'mapStyle',
        security: [],
        parameters: [
          { name: 'theme', in: 'query', schema: { type: 'string', enum: ['light', 'dark'], default: 'light' } },
          {
            name: 'lang',
            in: 'query',
            description: 'Street and place names in English or Chinese.',
            schema: { type: 'string', enum: ['en', 'zh'], default: 'en' },
          },
        ],
        responses: { '200': ok({ type: 'object' }), '304': { description: 'Your copy is current (`If-None-Match`).' } },
      },
    },
    '/map/campus.pmtiles': {
      get: {
        tags: ['Map'],
        summary: 'The street map',
        description: 'A PMTiles extract around NUS. Read in parts with `Range` requests, as the PMTiles library does.',
        operationId: 'mapTiles',
        security: [],
        responses: {
          '200': { description: 'The whole file.', content: { 'application/vnd.pmtiles': {} } },
          '206': { description: 'The range asked for.', content: { 'application/vnd.pmtiles': {} } },
          '304': { description: 'Your copy is current (`If-None-Match`).' },
          '404': errorResponse('No street map uploaded yet.'),
          '416': { description: 'The range starts past the end of the file.' },
          '429': slowDown('Too many reads of parts not yet cached, from one IP. Wait for `Retry-After`.'),
          '503': {
            ...errorResponse('The file could not be read just now (parts already cached are still served). Wait for `Retry-After`.'),
            headers: RETRY_AFTER,
          },
        },
      },
    },
    '/map/fonts/{fontstack}/{range}.pbf': {
      get: {
        tags: ['Map'],
        summary: 'Map fonts',
        description: 'Glyphs for the map’s labels, as the style’s `glyphs` URL asks for them.',
        operationId: 'mapFont',
        security: [],
        parameters: [
          {
            name: 'fontstack',
            in: 'path',
            required: true,
            schema: { type: 'string', enum: ['Noto Sans Regular', 'Noto Sans Medium', 'Noto Sans Italic'] },
          },
          { name: 'range', in: 'path', required: true, schema: { type: 'string' }, example: '0-255' },
        ],
        responses: {
          '200': { description: 'The glyphs.', content: { 'application/x-protobuf': {} } },
          '304': { description: 'Your copy is current (`If-None-Match`).' },
          '404': errorResponse('No such font or range.'),
          '429': slowDown('Too many reads of files not yet cached, from one IP. Wait for `Retry-After`.'),
          '503': { ...errorResponse('Could not be read just now. Wait for `Retry-After`.'), headers: RETRY_AFTER },
        },
      },
    },
    '/map/sprites/v4/{sprite}': {
      get: {
        tags: ['Map'],
        summary: 'Map icons',
        description: 'The style’s sprite sheet and its index.',
        operationId: 'mapSprite',
        security: [],
        parameters: [
          {
            name: 'sprite',
            in: 'path',
            required: true,
            schema: {
              type: 'string',
              enum: ['light.json', 'light.png', 'light@2x.json', 'light@2x.png', 'dark.json', 'dark.png', 'dark@2x.json', 'dark@2x.png'],
            },
          },
        ],
        responses: {
          '200': { description: 'The sheet or its index.', content: { 'image/png': {}, 'application/json': {} } },
          '304': { description: 'Your copy is current (`If-None-Match`).' },
          '404': errorResponse('Not uploaded.'),
          '429': slowDown('Too many reads of files not yet cached, from one IP. Wait for `Retry-After`.'),
          '503': { ...errorResponse('Could not be read just now. Wait for `Retry-After`.'), headers: RETRY_AFTER },
        },
      },
    },
    '/download/latest.json': {
      get: {
        tags: ['Downloads'],
        summary: 'The latest release',
        description: 'The version, and the file and SHA-256 of each app, as the apps’ update checks read it.',
        operationId: 'latest',
        security: [],
        responses: {
          '200': ok({ type: 'object' }),
          '304': { description: 'Your copy is current (`If-None-Match`).' },
          '404': errorResponse('No release yet.'),
          '503': DOWNLOADS_OFF,
        },
      },
    },
    '/download/android': {
      get: {
        tags: ['Downloads'],
        summary: 'The Android app',
        description: 'The latest APK. The SHA-256 is in the `x-sha256` header.',
        operationId: 'downloadAndroid',
        security: [],
        parameters: [
          {
            name: 'abi',
            in: 'query',
            description: 'A CPU type other than arm64.',
            schema: { type: 'string', enum: ['armeabi-v7a', 'x86_64'] },
          },
        ],
        responses: {
          '200': { description: 'The APK.', content: { 'application/vnd.android.package-archive': {} } },
          '404': errorResponse('No release yet.'),
          '503': DOWNLOADS_OFF,
        },
      },
    },
    '/download/mac': {
      get: {
        tags: ['Downloads'],
        summary: 'The Mac app',
        description: 'The latest disk image. The SHA-256 is in the `x-sha256` header.',
        operationId: 'downloadMac',
        security: [],
        responses: {
          '200': { description: 'The disk image.', content: { 'application/x-apple-diskimage': {} } },
          '404': errorResponse('No release yet.'),
          '503': DOWNLOADS_OFF,
        },
      },
    },
    '/download/appcast.xml': {
      get: {
        tags: ['Downloads'],
        summary: 'The Mac app’s update feed',
        description: 'The Sparkle appcast the Mac app checks for updates.',
        operationId: 'appcast',
        security: [],
        responses: {
          '200': { description: 'The feed.', content: { 'application/xml': {} } },
          '404': errorResponse('No release yet.'),
          '503': DOWNLOADS_OFF,
        },
      },
    },
    '/download/releases/{version}/{file}': {
      get: {
        tags: ['Downloads'],
        summary: 'A release’s file',
        description:
          'Any release’s APKs, disk image or zip, by version: `terminus-<version>.apk` (also `-armv7`, `-x86_64`), `.dmg` or `.zip`.',
        operationId: 'releaseFile',
        security: [],
        parameters: [
          { name: 'version', in: 'path', required: true, schema: { type: 'string' }, example: '2.0.4' },
          { name: 'file', in: 'path', required: true, schema: { type: 'string' }, example: 'terminus-2.0.4.apk' },
        ],
        responses: { '200': { description: 'The file.' }, '404': errorResponse('No such file.'), '503': DOWNLOADS_OFF },
      },
    },
  };
}
