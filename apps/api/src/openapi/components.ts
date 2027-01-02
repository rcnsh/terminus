import { quality } from './parts.ts';
import {
  MAX_TIMING_MS,
  MAX_TIMING_SAMPLES,
  TIMING_CLIENTS,
  TIMING_CONNECTIONS,
  TIMING_METRICS,
  TIMING_PROTOCOLS,
  TIMING_STARTS,
} from '../timings-contract.ts';

export function components(): Record<string, unknown> {
  return {
    securitySchemes: {
      apiKey: {
        type: 'apiKey',
        in: 'header',
        name: 'x-api-key',
        description: 'A key from the account page (API keys). Starts with `tk_`. Opens the answer routes (Answers and Stops) only.',
      },
      bearer: {
        type: 'http',
        scheme: 'bearer',
        description:
          'A device token (from `/api/pair`, `/api/restore` or `/api/auth/anon`), on every route that takes a bearer token. On the answer routes (Answers and Stops) an API key works too; on `/api/me` routes it does not: an API key opens only the answers.',
      },
      cookie: { type: 'apiKey', in: 'cookie', name: '__Host-tm_s', description: 'Set by `/api/auth/anon/web` and `/api/pair/web`.' },
      operator: {
        type: 'apiKey',
        in: 'header',
        name: 'x-health-token',
        description: 'The operator token (HEALTH_TOKEN), or a session from signing in with a passkey, for the dashboard.',
      },
    },
    schemas: {
      Quality: quality,
      ClientTimings: {
        type: 'object',
        required: ['client', 'version', 'samples'],
        properties: {
          client: { type: 'string', enum: [...TIMING_CLIENTS] },
          version: {
            type: 'string',
            pattern: '^\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}(-beta\\.\\d{1,3})?$',
            description: 'The app’s version, e.g. `3.13.0` or `3.13.0-beta.1`. For `web` the server fills in its own.',
          },
          samples: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_TIMING_SAMPLES,
            items: {
              type: 'object',
              required: ['metric', 'ms', 'start'],
              properties: {
                metric: { type: 'string', enum: [...TIMING_METRICS], description: 'What was timed.' },
                ms: { type: 'number', minimum: 0, maximum: MAX_TIMING_MS, description: 'How long it took. Kept to the whole ms.' },
                start: {
                  type: 'string',
                  enum: [...TIMING_STARTS],
                  description:
                    '`cold` the first time this was timed (for a tab, that tab) since the app’s process or the page started, `warm` after that. ' +
                    'For opening the app, `cold` only when its process or the page started for it.',
                },
                connection: { type: 'string', enum: [...TIMING_CONNECTIONS], description: '`unknown` when left out.' },
                protocol: {
                  type: 'string',
                  enum: [...TIMING_PROTOCOLS],
                  description:
                    'The HTTP version of the last `/api/me` or `/api/me/*` answer before this, as its `x-terminus-protocol` said. `unknown` when left out.',
                },
              },
            },
          },
        },
        example: {
          client: 'android',
          version: '3.13.0',
          samples: [
            { metric: 'launch_first_frame', ms: 412, start: 'cold', connection: 'wifi' },
            { metric: 'launch_first_card', ms: 690, start: 'cold', connection: 'wifi', protocol: 'http2' },
          ],
        },
      },
      Answer: {
        type: 'object',
        required: ['label', 'detail', 'alt', 'stop', 'quality', 'asOf', 'arrivals'],
        properties: {
          label: {
            type: 'string',
            maxLength: 40,
            description: 'The headline, e.g. `D2 · 4 min`. Display verbatim.',
            example: 'D2 · 4 min',
          },
          detail: { type: 'string', description: 'One line of supporting detail. Display verbatim.' },
          alt: { type: ['string', 'null'], description: 'A second option using a different bus or stop, or null if there is none.' },
          stop: {
            type: 'object',
            description: 'Where to board.',
            required: ['code', 'name', 'confidence'],
            properties: {
              code: { type: 'string' },
              name: { type: 'string' },
              confidence: {
                type: 'number',
                minimum: 0,
                maximum: 1,
                description: 'How sure the API is that this is the right stop. Below ~0.6, treat it as a guess.',
              },
            },
          },
          quality: { $ref: '#/components/schemas/Quality' },
          asOf: {
            type: 'string',
            format: 'date-time',
            description: 'When the data was fetched. On a `stale` answer this is the original fetch time.',
          },
          arrivals: { type: 'array', items: { $ref: '#/components/schemas/Arrival' }, description: 'Raw arrivals at the boarding stop.' },
          departsAt: {
            type: ['string', 'null'],
            format: 'date-time',
            description:
              'When the bus leaves the boarding stop. Count down from this rather than re-showing `label` later. With `quality` `scheduled` it is an estimate, and with `stale` an old reading. ' +
              'Null or absent with no bus to count down to: no time known, nothing running, quicker on foot, already on the bus, already there, or `mode` is `rest` or `free`.',
          },
          arriveAt: {
            type: ['string', 'null'],
            format: 'date-time',
            description: 'When you reach the destination stop, by bus or on foot.',
          },
          arrived: {
            type: 'boolean',
            description: 'Already at the destination (either side of the road), so there is no bus or countdown.',
          },
          leave: {
            oneOf: [{ $ref: '#/components/schemas/Leave' }, { type: 'null' }],
            description:
              'The latest time to set off. On `/api/me/next` for a class, the latest that still gets you there on time; otherwise, for the bus in `departsAt`. ' +
              'When you will be late whatever you do, `at` is now, or, when the first bus waits for the service to start, when to leave for that one. Null or absent when you should go now, as when the bus is only known to come within its usual gap. Once `at` has passed, show "Leave now". ' +
              'Released apps before 3.13.0, which name themselves in `x-terminus-client`, get the bus here at the stop (phase `waiting`) even with no time to set off, with `at` the time of the answer.',
          },
          steps: {
            type: ['object', 'null'],
            description:
              'On `/api/me/next`, a trip by bus: the bus before and after the one in `leave` (or, with no `leave`, the headline bus), for "Earlier bus" and "Later bus". ' +
              'Clients show `card.step`, which has these and their words. Absent on any other answer.',
            required: ['trip', 'earlier', 'later', 'moved'],
            properties: {
              trip: { type: 'string', description: 'The trip to send with a step to POST /api/me/step.' },
              earlier: {
                oneOf: [{ $ref: '#/components/schemas/StepTarget' }, { type: 'null' }],
                description: 'Null at the first bus you can still catch.',
              },
              later: {
                oneOf: [{ $ref: '#/components/schemas/StepTarget' }, { type: 'null' }],
                description:
                  'Null past the last bus offered: one more than 20 min late for a class, or leaving over an hour after the best bus for any other trip.',
              },
              moved: { type: 'boolean', description: 'The bus is one the user stepped to, not the best one.' },
            },
          },
          bus: {
            oneOf: [{ $ref: '#/components/schemas/BusLeg' }, { type: 'null' }],
            description:
              'The headline bus as a leg: where, when, and how long the walk and the ride take. Absent when the answer is to walk or nothing runs.',
          },
          altBus: {
            oneOf: [{ $ref: '#/components/schemas/BusLeg' }, { type: 'null' }],
            description: 'The bus in `alt`, the same way.',
          },
          foot: {
            type: 'object',
            required: ['s', 'why'],
            description: 'The answer is to walk the whole way. Absent otherwise.',
            properties: {
              s: { type: 'integer', description: 'Seconds on foot to the place itself (a room, a building, a food court).' },
              why: {
                type: ['string', 'null'],
                description:
                  'Why not a bus ("D1 would be 16 min", "Services ended for the night", "No bus goes there from here"). Null for a short walk with nothing to board.',
              },
            },
          },
        },
      },
      BusRow: {
        type: 'object',
        description:
          'One bus in `card.compare`. Draw it from its `journey`, which is worded like the main card’s. Hide it once `leaveAt` passes, unless it is the selected one.',
        required: ['label', 'to', 'selected', 'recommended', 'leaveAt', 'keptUntil', 'late', 'stale', 'onward', 'journey'],
        properties: {
          label: { type: 'string', example: 'Later', description: 'Recommended, Selected, Earlier or Later, in the answer’s language.' },
          to: {
            oneOf: [{ $ref: '#/components/schemas/StepTarget' }, { type: 'null' }],
            description: 'Send this as `to` in POST /api/me/step to choose the bus. Null for the recommended one.',
          },
          selected: { type: 'boolean', example: false, description: 'True for the one row the card itself shows.' },
          recommended: { type: 'boolean', example: false },
          leaveAt: {
            type: ['string', 'null'],
            format: 'date-time',
            example: '2026-08-27T01:44:40Z',
            description: 'When to leave for it. Null when the selected bus has no leave time.',
          },
          keptUntil: {
            type: ['string', 'null'],
            format: 'date-time',
            example: '2026-08-27T01:47:10Z',
            description:
              'When a choice of this bus ends and the card follows the recommendation again, if its times stay the same. This is when the bus boards for a class and for `place=_home`, and when to leave for it on any other trip, or up to three minutes after that for a bus with no live time. It is worked out from the times in this reply. If the live time moves, the end can move with it or stay where it was. It ends sooner if the bus moves by more than three minutes, if the rider walks away from the stop, or for a class with no location if nothing asks for the card in the five minutes before leaving and no phone gets alerts. Null when `to` is.',
          },
          late: { type: 'boolean', example: false, description: 'True if it reaches the class after the start.' },
          stale: { type: 'boolean', example: false, description: 'True if its times come from an old reading.' },
          onward: {
            type: ['string', 'null'],
            example: 'off at TCOMS · 4 min walk',
            description: 'Any change, where to get off and the walk after, in one line.',
          },
          journey: { $ref: '#/components/schemas/MeAnswer/allOf/1/properties/card/properties/journey' },
        },
      },
      StepTarget: {
        type: 'object',
        description: 'A departure to send unchanged to POST /api/me/step.',
        required: ['svc', 'stop', 'board'],
        properties: {
          svc: {
            type: 'string',
            example: 'D2',
            description: 'The service, as the graph names it (`151/1` for one direction of a public bus).',
          },
          stop: { type: 'string', example: 'UTOWN', description: 'The code of the stop it goes from.' },
          board: { type: 'string', format: 'date-time', description: 'When it leaves that stop.' },
        },
      },
      Leave: {
        type: 'object',
        description: 'When to set off, and on which bus: `leave` on GET /api/me/next and on /me/day’s rows.',
        required: ['at', 'estimated', 'svc', 'stop', 'board', 'arrive'],
        properties: {
          at: { type: 'string', format: 'date-time' },
          svc: {
            type: ['string', 'null'],
            description: 'The bus this time is for. For a class it can differ from the headline bus. Null when walking.',
          },
          stop: { type: ['string', 'null'], description: 'Where to board it, short name.' },
          board: {
            type: ['string', 'null'],
            format: 'date-time',
            description: 'When that bus leaves the stop. With `estimated`, when you reach the stop. Null when walking.',
          },
          arrive: {
            type: ['string', 'null'],
            format: 'date-time',
            description: 'When you get there by leaving at `at`: the venue for a class, otherwise the stop.',
          },
          off: {
            type: 'string',
            description:
              'Where to get off, when the bus does not stop at the destination itself: across the road from it (e.g. `Opp NUSS` for AS 5), or, going to a stop, a stop nearby (e.g. `Ventus` for CLB). `arrive` includes the walk back across the road, but not the walk on from a stop nearby (`endWalkS`). Absent otherwise.',
          },
          stopCode: { type: 'string', description: 'Stop code of `stop`. Absent when walking.' },
          offCode: { type: 'string', description: 'Stop code of `off`. Absent without `off`.' },
          toStop: {
            type: 'string',
            example: 'UTown',
            description:
              'Where you get off, short name: the destination stop this bus calls at (for a place with several stops, the one it calls at), or `off`. Absent when walking.',
          },
          toCode: { type: 'string', description: 'Stop code of `toStop`. Absent when walking.' },
          paid: { type: 'boolean', enum: [true], description: 'The bus is a public one, with a fare. Absent for a shuttle.' },
          route: {
            type: 'string',
            description:
              'For a public two-way service, its route in the graph (`151/1`), which `svc` (`151`) cannot name. Absent otherwise.',
          },
          estimated: {
            type: 'boolean',
            description: 'Based on the usual gap between buses, or on a timetable, rather than a live time. Show it with a `~`.',
          },
          stale: {
            type: 'boolean',
            enum: [true],
            description:
              'The bus time is from an older reading: live times a few minutes old, or the plan an earlier answer kept for this trip. Not live now: do not mark it live, and show it with a `~`. Absent otherwise.',
          },
          walkS: { type: 'integer', description: 'Seconds on foot to `stop`. Absent when walking.' },
          rideS: { type: 'integer', description: 'Seconds on the bus. Absent when walking.' },
          endWalkS: {
            type: 'integer',
            description:
              'Without a class to aim at: seconds on foot from where you get off to the place itself (a room, a building, a food court) or, going to a stop, from a stop nearby to it, which `arrive` does not count. A class’s `arrive` is already at its room. Absent otherwise.',
          },
          change: {
            $ref: '#/components/schemas/BusChange',
            description:
              'A trip that changes buses: the second bus. `svc`, `stop`, `stopCode`, `board`, `walkS` and `rideS` are then the first bus; `arrive`, `toStop`, `toCode`, `off` and `offCode` the end of the trip. Absent on one bus.',
          },
        },
      },
      BusChange: {
        type: 'object',
        description: 'The second bus of a trip that changes buses: where the first drops you, where the second goes from, and when.',
        required: ['svc', 'from', 'fromCode', 'stop', 'stopCode', 'reach', 'board', 'rideS', 'estimated'],
        properties: {
          svc: { type: 'string', example: 'P' },
          from: { type: 'string', example: 'Kent Vale', description: 'Where the first bus drops you, short name.' },
          fromCode: { type: 'string', example: 'KV' },
          stop: { type: 'string', description: 'Where the second bus goes from: `from`, or the stop across the road from it.' },
          stopCode: { type: 'string' },
          crossS: { type: 'integer', description: 'Seconds on foot across the road from `from` to `stop`. Absent at the same stop.' },
          reach: { type: ['string', 'null'], format: 'date-time', description: 'When the first bus gets to `from`. Null with no time.' },
          board: { type: ['string', 'null'], format: 'date-time', description: 'When the second bus leaves `stop`. Null with no time.' },
          rideS: { type: 'integer', description: 'Seconds on the second bus.' },
          estimated: { type: 'boolean', description: 'The second bus’s time is not a live one. Show it with a `~`.' },
        },
      },
      Timing: {
        type: 'object',
        description: 'Whether you will make a class: `timing` on GET /api/me/next and on /me/day’s rows.',
        properties: {
          status: { type: 'string', enum: ['on-time', 'tight', 'late'] },
          text: { type: 'string', example: 'Arrive 09:52 · 8 min early' },
          classAt: { type: 'string', format: 'date-time' },
          reachAt: {
            type: 'string',
            format: 'date-time',
            description:
              'When you reach the class on the headline bus, or on foot. On a `later` row of /me/day, when you reach it by leaving at `leave.at`.',
          },
        },
      },
      JourneyBus: {
        type: 'object',
        required: ['svc', 'color', 'stop', 'board'],
        properties: {
          svc: { type: 'string' },
          color: { type: 'string', description: 'The service’s colour as painted on the bus, `#rrggbb`.' },
          stop: { type: 'string', description: 'Where to board, short name.' },
          board: { type: 'string', description: 'When it leaves ("4:05 PM", "~4:05 PM").' },
          paid: {
            type: 'boolean',
            enum: [true],
            description: 'A public bus, with a fare. Absent for a shuttle. Clients mark it, so the user knows there is a fare.',
          },
        },
      },
      BusLeg: {
        type: 'object',
        required: ['svc', 'stop', 'stopCode', 'walkS', 'rideS', 'board', 'arrive', 'estimated'],
        properties: {
          svc: { type: 'string' },
          stop: { type: 'string', description: 'Where to board, short name.' },
          stopCode: { type: 'string' },
          walkS: { type: 'integer', description: 'Seconds on foot to the stop.' },
          rideS: { type: 'integer', description: 'Seconds on the bus.' },
          board: { type: ['string', 'null'], format: 'date-time', description: 'When the bus leaves the stop. Null with no time.' },
          arrive: {
            type: ['string', 'null'],
            format: 'date-time',
            description: 'When you reach the destination stop. Null with no time.',
          },
          estimated: {
            type: 'boolean',
            description:
              'Not a live time: based on the usual gap between buses or a timetable, or an old reading while the feed is down. Show it with a `~`.',
          },
          off: {
            type: 'string',
            description:
              'Where to get off, when the bus does not stop at the destination itself: across the road from it, or, going to a stop, a stop nearby. Absent otherwise.',
          },
          toStop: { type: 'string', description: 'Where you get off, short name: the destination stop this bus calls at, or `off`.' },
          endWalkS: {
            type: 'integer',
            description:
              'Seconds on foot from where you get off to the place itself (a room, a building, a food court) or, going to a stop, from a stop nearby to it, which `arrive` does not count. Absent otherwise.',
          },
          paid: {
            type: 'boolean',
            enum: [true],
            description: 'A public bus (95, 151, …), with a fare, unlike the free shuttle. Absent for a shuttle.',
          },
          route: {
            type: 'string',
            description:
              'For a public two-way service, its route in the graph (`151/1`), which `svc` (`151`) cannot name. Absent otherwise.',
          },
          change: {
            $ref: '#/components/schemas/BusChange',
            description:
              'Where no single bus goes there: the bus to change to. The fields above are then the first bus, except `arrive`, `toStop` and `off`, which are the end of the trip. Absent on one bus.',
          },
        },
      },
      Arrival: {
        type: 'object',
        required: ['svc', 'etaS', 'crowd', 'plate', 'berth'],
        properties: {
          svc: { type: 'string', example: 'D2' },
          etaS: { type: ['integer', 'null'], description: 'Seconds until arrival. `null` means no bus, never 0.' },
          crowd: { type: ['string', 'null'], enum: ['low', 'medium', 'high', null] },
          plate: { type: ['string', 'null'], example: 'PD726D', description: 'Null for a public bus: LTA does not publish plates.' },
          berth: {
            type: ['string', 'null'],
            description:
              'The feed’s own code for the stop. At a terminus it tells the departing run from the terminating one; compare it, but don’t read meaning into its format. Null for a public bus.',
          },
          ends: {
            type: 'boolean',
            enum: [true],
            description: 'The bus ends its run at this stop and can’t be boarded here. Absent otherwise.',
          },
          scheduled: {
            type: 'boolean',
            enum: [true],
            description:
              'The time is from the operator’s timetable, not a bus on the road (a public bus LTA reports as unmonitored). Absent for a live time.',
          },
        },
      },
      BoardRow: {
        type: 'object',
        required: [
          'svc',
          'etaS',
          'quality',
          'ambiguousBerth',
          'later',
          'color',
          'towards',
          'via',
          'crowd',
          'endsAt',
          'running',
          'eta',
          'laterText',
          'toText',
        ],
        properties: {
          svc: { type: 'string' },
          etaS: {
            type: ['integer', 'null'],
            description:
              'Seconds from the request until the bus arrives, counted from now even when the feed’s answer is older (a bus whose time passed over a minute ago is left out).',
          },
          eta: {
            type: ['string', 'null'],
            example: '~6 min',
            description:
              '`etaS` in words, in the request’s language: "4 min", "now" under 45 seconds, and a `~` on a `scheduled` or `stale` time ("~6 min", Chinese "约 6 分钟"). Null when `etaS` is. Show it as it is.',
          },
          laterText: {
            type: ['string', 'null'],
            example: 'then 12, ~20 min',
            description:
              'The next few buses after this one, up to two, in whole minutes, each `scheduled` one marked `~`: "then 12, ~20 min" (Chinese "之后 12、约 20 分钟"). Null when `later` is empty.',
          },
          toText: {
            type: 'string',
            example: 'to Central Library, Prince George’s Park Foyer',
            description:
              '`towards` in words: "to A, B" (Chinese "经 A，开往 B"), "to A" with one name (Chinese "开往 A"), or "Ends here" (Chinese "本站为终点站") at the end of the line. A client that sets the next stop in bold finds it as `towards[0]`.',
          },
          quality: {
            allOf: [{ $ref: '#/components/schemas/Quality' }],
            description:
              'With `running: false`, `ended`, or `unknown` when its live data has not been read since it closed, so its last bus may still be on the way.',
          },
          ambiguousBerth: {
            type: 'boolean',
            description: 'True when the direction of this service at this stop could not be confirmed.',
          },
          paid: { type: 'boolean', enum: [true], description: 'A public bus, with a fare. Absent for a shuttle.' },
          next: {
            type: 'boolean',
            enum: [true],
            description:
              'Only on `/api/arrivals`: the next bus a rider can board here, for a client with room for one. The soonest by the minute shown, a shuttle before a public bus in the same minute, never one that ends here or has stopped. One without a time only when no other has one. Absent on every other row, and on all of them when nothing can be boarded.',
          },
          ends: {
            type: 'boolean',
            enum: [true],
            description:
              'The bus in `etaS` ends its run here and can’t be boarded, and the feed has no other for this service. `towards` still says where the service goes from here. Absent otherwise.',
          },
          later: {
            type: 'array',
            description:
              'The buses after the one in `etaS`, soonest first, as far as the feed knows them (usually one more for a shuttle, up to two for a public bus). Each has its own quality: a timetabled one is `scheduled`.',
            items: {
              type: 'object',
              required: ['etaS', 'quality', 'eta'],
              properties: {
                etaS: { type: 'integer' },
                quality: { $ref: '#/components/schemas/Quality' },
                eta: { type: 'string', example: '~15 min', description: '`etaS` in words, as the row’s `eta`.' },
                at: {
                  type: 'string',
                  format: 'date-time',
                  description: 'Only on `/api/me/nearby` and `/api/me/stops`: when it arrives, rounded to the minute, as the row’s `at`.',
                },
              },
            },
          },
          color: {
            type: ['string', 'null'],
            description: 'The colour of the service, as on the buses (#rrggbb). Null for a public bus.',
          },
          towards: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Where the service goes from this stop, by full name: the next stop, then the stop the route ends at (for a loop, the stop it started from). One name when they are the same, none at the end of the line. Place names stay English in every language.',
            example: ['Central Library', 'Prince George’s Park Foyer'],
          },
          via: {
            type: 'array',
            items: { type: 'string' },
            description:
              'The stops worth naming that the service passes from this stop, in order, up to three (the MRT stations, UTown, PGP, Kent Vale, Central Library, COM 3, BIZ 2, AS 5, S 17 and Opp SDE 3), for someone who does not know the routes yet, each by the name on its plate, in both languages. One place once (the MRT’s two sides of the road are one), never the place this stop is. Empty when it passes none: show `toText` then.',
            example: ['CLB', 'AS 5', 'BIZ 2'],
          },
          crowd: {
            type: ['string', 'null'],
            enum: ['low', 'medium', 'high', null],
            description: 'How full the bus in `etaS` is, from the live feed. Null when it gives none, or there is no bus.',
          },
          endsAt: {
            type: ['string', 'null'],
            format: 'date-time',
            description: 'When the service stops running today. Null when it is outside its hours now, or its hours are not known.',
          },
          running: {
            type: 'boolean',
            description:
              'False only on a row for a service outside its hours, listed with `?stopped=1`: no time (`etaS` null, `quality` `ended` or `unknown`), no crowding, after every running row.',
          },
          stopped: {
            type: 'string',
            enum: ['ended', 'notYet', 'noService'],
            description:
              'Only when `running` is false: `ended` (it ran today and has finished), `notYet` (it starts later today) or `noService` (it does not run today; Sunday hours on a public holiday).',
          },
          resumesAt: {
            type: ['string', 'null'],
            format: 'date-time',
            description: 'Only when `running` is false: when it next starts, looking up to 8 days ahead. Null when no start is found.',
          },
          offHours: {
            allOf: [{ $ref: '#/components/schemas/OffHours' }],
            description:
              'Only with `?stopped=1`: the next two times the service does not run. When it is not running now, the first one holds now. When a bus in this row is due after its hours end, the first `from` is a minute after the last of them. From a `from` until its `until`, with no newer reply, list the row as one with `running: false`, `quality: unknown` and `resumesAt` at that `until`.',
          },
        },
      },
      NearbyRow: {
        description:
          'A `BoardRow` on `/api/me/nearby` and `/api/me/stops`, with each bus’s clock time. Every bus is shown as it comes, without weighing the walk to the stop. `later` has two buses where it can: when the feed gives fewer for a shuttle, the rest are guessed a headway apart after the last, `scheduled` (never past the service’s last bus; never for a public bus).',
        allOf: [
          { $ref: '#/components/schemas/BoardRow' },
          {
            type: 'object',
            required: ['at', 'dest', 'destPlace'],
            properties: {
              destPlace: {
                type: ['string', 'null'],
                example: 'UTown',
                description:
                  'The place named in `dest`, for a client that sets it apart from the words around it ("to", "via"). Null when `dest` names none ("Ends here").',
              },
              dest: {
                type: 'string',
                example: 'via UTown',
                description:
                  'Where it is going, short, for a row beside its times: "to PGP Foyer" (the stop’s short name, as on its plate), or for a loop the first stop worth naming it passes from here (`via`): "via UTown" (Chinese "经 UTown"); with none, where the loop ends, or at its first stop its next stop. A two-way public bus says where the direction calling here goes. "Ends here" at the end of the line.',
              },
              at: {
                type: ['string', 'null'],
                format: 'date-time',
                example: '2026-08-27T08:25:00Z',
                description: 'When the bus in `etaS` arrives, rounded to the minute, for a clock time. Null when `etaS` is.',
              },
            },
          },
        ],
      },
      OffHours: {
        type: 'array',
        description:
          'When a service does not run, from its operating hours alone, soonest first. It says nothing of its buses: a late one can still be out. It lets a page with no connection show when the service closes and next starts. Empty when its hours are not known.',
        items: {
          type: 'object',
          required: ['from', 'until'],
          properties: {
            from: { type: 'string', format: 'date-time', description: 'When its hours end. In the past when they already have.' },
            until: {
              type: ['string', 'null'],
              format: 'date-time',
              description: 'When it next starts, up to 8 days later. Null when no start is found.',
            },
          },
        },
      },
      Starts: {
        type: 'object',
        description:
          'The words for listing a stop’s services outside their hours, in the request’s language. Only with `?stopped=1`, when the board has a service whose hours are known. They cover the services that are not running now and, by each row’s `offHours`, those that close later. A row’s `resumesAt` is when the service’s operating hours begin, and its first bus can reach this stop later. Once that time passes the service is due to be running: with no newer reply, show its row as one with no time.',
        required: ['heading', 'words'],
        properties: {
          heading: { type: 'string', example: 'Service starts', description: 'The heading over the start times (Chinese "开始运营").' },
          note: {
            type: 'string',
            example: 'No live data for some services',
            description:
              'Live data is missing for a service in the list, though not for the whole stop: its last bus may still be on the way. Show it with the list.',
          },
          words: {
            type: 'array',
            minItems: 1,
            description:
              'What to say now and as time passes, soonest first, so that midnight, each closing and each start need no new request: use the last one whose `from` is not in the future.',
            items: {
              type: 'object',
              required: ['from', 'title', 'days'],
              properties: {
                from: { type: 'string', format: 'date-time' },
                title: {
                  type: 'string',
                  example: '3 services finished for today',
                  description:
                    'How many services are not running and why, for the row that opens the list: finished for today, start later, not running today or not running now. It says they have finished only when live data for every one of them has been read since it closed. Empty while every service runs.',
                },
                days: {
                  type: 'array',
                  description:
                    'The days the services start again, soonest first. A row belongs to the first day whose `until` is after its `resumesAt`.',
                  items: {
                    type: 'object',
                    required: ['label', 'until'],
                    properties: {
                      label: { type: 'string', example: 'Tomorrow', description: '"Today", "Tomorrow" or the day of the week.' },
                      until: {
                        type: ['string', 'null'],
                        format: 'date-time',
                        description: 'The midnight that ends the day. Null on the last one, for rows with no `resumesAt`.',
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      StopBoard: {
        type: 'object',
        required: ['stop', 'board', 'asOf', 'available'],
        properties: {
          stop: {
            type: 'object',
            required: ['code', 'name', 'longName', 'opposite', 'oppositeAcross', 'oppositeName'],
            properties: {
              code: { type: 'string' },
              name: { type: 'string' },
              longName: { type: 'string', description: 'The name in full (Yusof Ishak House for YIH), for where there is room for it.' },
              opposite: {
                type: ['string', 'null'],
                description: 'The code of the stop across the road, or one easily mistaken for it. Null when it has none.',
              },
              oppositeAcross: {
                type: 'boolean',
                description:
                  'True when `opposite` is across the road; false for a stop that is only near (Prince George’s Park and its Foyer), or none.',
              },
              oppositeName: { type: ['string', 'null'], description: 'The full name of `opposite`, null when there is none.' },
            },
          },
          board: { type: 'array', items: { $ref: '#/components/schemas/BoardRow' } },
          starts: { $ref: '#/components/schemas/Starts' },
          asOf: {
            type: 'string',
            format: 'date-time',
            description:
              'When the times on the board were fetched: a cached or `stale` answer’s original fetch time, so "updated N ago" is true.',
          },
          available: { type: 'boolean', description: 'False when the upstream feed could not be reached.' },
        },
      },
      LineOut: {
        type: 'object',
        required: ['out', 'outText', 'stale'],
        properties: {
          out: { type: 'integer', description: 'Buses on the road now.' },
          outText: { type: 'string', description: '"3 out", "None out" (Chinese "3 辆在路上", "暂无巴士").' },
          stale: { type: 'boolean', description: 'The feed did not answer just now; this is how many there were last time.' },
        },
      },
      Line: {
        type: 'object',
        required: [
          'svc',
          'color',
          'endsAt',
          'running',
          'stopped',
          'resumesAt',
          'quality',
          'offHours',
          'stops',
          'buses',
          'out',
          'available',
          'asOf',
        ],
        properties: {
          svc: { type: 'string' },
          color: { type: ['string', 'null'] },
          endsAt: {
            type: ['string', 'null'],
            format: 'date-time',
            description: 'When the service stops running today. Null when it is outside its hours now, or its hours are not known.',
          },
          running: {
            type: 'boolean',
            description:
              'Whether the service is running now: inside its hours, as a board row’s `running` (unknown hours count as running), or with a bus out on the line whatever the hours say.',
          },
          stopped: {
            type: ['string', 'null'],
            enum: ['ended', 'notYet', 'noService', null],
            description: 'Why it is not running, as on a board row. Null while it runs.',
          },
          resumesAt: {
            type: ['string', 'null'],
            format: 'date-time',
            description: 'When it next starts, as on a board row. Null while it runs, or when no start is found in 8 days.',
          },
          quality: {
            type: ['string', 'null'],
            enum: ['ended', 'unknown', 'live', 'stale', null],
            description:
              'What live data says of a service that is not running, before a page says what `stopped` does. `ended`: its buses, and the times at `stop` when one is asked for, have been read since it closed, and no bus is out or due. `unknown`: one of them has not, so its last bus may still be on the way; say there are no live times, and keep `resumesAt`. `live` or `stale`: a bus of it is still due at `stop`, so say nothing of it having stopped. Null while it runs.',
          },
          offHours: {
            allOf: [{ $ref: '#/components/schemas/OffHours' }],
            description:
              'The next eight times the service does not run, also while it runs or has a late bus out. When it is outside its hours now, the first one holds now. With no newer reply, once its buses are too old to show, a page says there are no live times and that it starts again at that `until`.',
          },
          stops: {
            type: 'array',
            description: 'The stops in route order. A loop’s first stop is listed again at its end, where its buses finish.',
            items: {
              type: 'object',
              required: ['code', 'name', 'longName', 'services'],
              properties: {
                code: { type: 'string' },
                name: { type: 'string' },
                longName: {
                  type: 'string',
                  description: 'The name in full (Yusof Ishak House for YIH), for where there is room for it.',
                },
                services: { type: 'array', items: { type: 'string' }, description: 'The other shuttle services that call at this stop.' },
              },
            },
          },
          buses: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'plate', 'crowd', 'at', 'after'],
              properties: {
                id: { type: 'string', description: 'The same as on `/api/buses`.' },
                plate: { type: 'string' },
                crowd: { type: ['string', 'null'], enum: ['low', 'medium', 'high', null] },
                at: { type: ['integer', 'null'], description: 'The index in `stops` of the stop the bus is at; null between stops.' },
                after: {
                  type: ['integer', 'null'],
                  description:
                    'Between stops: the index in `stops` of the stop it passed. It is on its way to the next one in `stops`. Null at a stop.',
                },
              },
            },
          },
          stop: {
            type: 'object',
            description: 'Only with `?stop=`.',
            required: ['code', 'index', 'row'],
            properties: {
              code: { type: 'string' },
              index: { type: 'integer', description: 'Its place in `stops`.' },
              row: {
                oneOf: [{ $ref: '#/components/schemas/BoardRow' }, { type: 'null' }],
                description:
                  'The service’s row on the stop’s board, as `/api/arrivals?stopped=1` gives it: a service outside its hours has a row with `running: false`.',
              },
            },
          },
          out: {
            oneOf: [{ $ref: '#/components/schemas/LineOut' }, { type: 'null' }],
            description:
              'Its buses out, as its entry on `/api/lines`, so a list of services can show the count this page shows. Null as there.',
          },
          available: { type: 'boolean', description: 'False when the live feed could not be reached.' },
          asOf: {
            type: 'string',
            format: 'date-time',
            description:
              'How old the oldest thing on the page is: the buses, or the `stop` row when its board was kept or stale. For "Updated 5 s ago"; the row’s `etaS` already counts from the request.',
          },
        },
      },
      Buses: {
        type: 'object',
        required: ['svc', 'color', 'buses', 'asOf', 'available', 'stale'],
        properties: {
          svc: { type: 'string' },
          color: { type: ['string', 'null'] },
          buses: {
            type: 'array',
            items: {
              type: 'object',
              required: [
                'id',
                'plate',
                'lat',
                'lon',
                'along',
                'heading',
                'moving',
                'crowd',
                'at',
                'slot',
                'stretch',
                'nextStop',
                'upcoming',
                'towards',
              ],
              properties: {
                id: { type: 'string', description: 'Stable for a bus while it runs.' },
                plate: { type: 'string', example: 'PD726D', description: 'The bus’s number plate, as painted on it.' },
                lat: {
                  type: 'number',
                  description: 'Where to draw the bus: the stop’s own position when it is at a stop, else a point on its route line.',
                },
                lon: { type: 'number' },
                along: {
                  type: 'number',
                  description:
                    'Metres along the service’s route line in `/api/campus` (`routes[svc].line`) of that place (at a stop, the stop’s place on the line), so a map can move the bus along the road from one place to the next. It does not go back between answers, except past the start of a loop, or when a bus first placed on the wrong side of the road is put right.',
                },
                heading: {
                  type: ['integer', 'null'],
                  description: 'The way the road runs there, the way the bus is going: degrees clockwise from north.',
                },
                moving: { type: 'boolean' },
                crowd: { type: ['string', 'null'], enum: ['low', 'medium', 'high', null] },
                at: {
                  type: ['object', 'null'],
                  description: 'The stop the bus is at (within 40 metres of it along its route), or null between stops.',
                  properties: { code: { type: 'string' }, name: { type: 'string' } },
                },
                slot: {
                  type: 'integer',
                  minimum: 0,
                  description: 'At a stop, its place among the buses there: 0 for the one in front, then 1, 2 behind it. 0 between stops.',
                },
                stretch: {
                  type: ['object', 'null'],
                  description:
                    'Between stops, the part of its route line the bus is somewhere on: from the stop it passed (`last`) to its next stop, in metres along the line (`from`, `to`). Null at a stop.',
                  required: ['from', 'to', 'last'],
                  properties: {
                    from: { type: 'number' },
                    to: { type: 'number' },
                    last: { type: 'object', properties: { code: { type: 'string' }, name: { type: 'string' } } },
                  },
                },
                nextStop: {
                  type: ['object', 'null'],
                  properties: { code: { type: 'string' }, name: { type: 'string' } },
                },
                upcoming: {
                  type: 'array',
                  description:
                    'The stops still ahead of the bus on its line, in order: `nextStop` first, then on to where the line ends (round a loop, back to its first stop). Empty past the end of a line that does not loop.',
                  items: { type: 'object', properties: { code: { type: 'string' }, name: { type: 'string' } } },
                },
                towards: {
                  type: 'object',
                  description: 'Where the bus’s line ends: the first stop of a loop, the last stop of a line that does not loop.',
                  properties: { code: { type: 'string' }, name: { type: 'string' } },
                },
              },
            },
          },
          asOf: { type: 'string', format: 'date-time' },
          available: { type: 'boolean' },
          stale: { type: 'boolean', description: 'True when the feed failed and these are the last positions known.' },
        },
      },
      Campus: {
        type: 'object',
        required: ['attribution', 'stops', 'routes', 'destinations', 'residences'],
        properties: {
          attribution: { type: 'string', description: 'Credit line for the route lines and `walkM`.' },
          stops: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                code: { type: 'string' },
                name: { type: 'string' },
                longName: { type: 'string' },
                opposite: { type: ['string', 'null'], description: 'The stop across the road, if any.' },
                lat: { type: 'number' },
                lon: { type: 'number' },
                services: { type: 'array', items: { type: 'string' }, description: 'The services that stop here.' },
                core: { type: 'boolean', description: 'False for the few stops far off the main campus cluster.' },
              },
            },
          },
          routes: {
            type: 'object',
            description: 'Keyed by service code.',
            additionalProperties: {
              type: 'object',
              properties: {
                seq: { type: 'array', items: { type: 'string' }, description: 'Stop codes in route order.' },
                loop: {
                  type: 'boolean',
                  description:
                    'True when the service runs round and starts again where it began. A bus on a loop goes on past the start of `line` (its `along` starts again from 0); the two ends of `line` need not meet.',
                },
                color: { type: 'string', description: "The service's colour, as on the buses." },
                line: {
                  type: 'array',
                  items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
                  description: 'The path to draw, as [lon, lat] pairs (GeoJSON LineString coordinates).',
                },
                shaped: {
                  type: 'boolean',
                  description:
                    'True when `line` follows the roads (OpenStreetMap); false when it is straight lines between stops, because the stops changed since the road shapes were last made.',
                },
                name: {
                  type: 'string',
                  example: 'Loop from KR Bus Ter',
                  description:
                    'How it runs, by its stops’ plate names, in the request’s language: "Loop from KR Bus Ter" (Chinese "KR Bus Ter 环线"), "Kent Vale to PGP" ("Kent Vale 至 PGP").',
                },
                via: {
                  type: ['string', 'null'],
                  example: 'via AS 5, PGP, KR MRT',
                  description:
                    'The stops worth naming on its way (as a board row’s `via`), up to three, in the order it reaches them, an MRT kept first when there are more; never its own ends. Chinese "经 AS 5、PGP、KR MRT". Null when it passes none.',
                },
              },
            },
          },
          residences: {
            type: 'array',
            description:
              'On-campus residences and the stops that serve each, for picking home stops: the common ones first, then by name. Outlines are not included.',
            items: {
              type: 'object',
              properties: {
                code: { type: 'string' },
                name: { type: 'string' },
                stops: { type: 'array', items: { type: 'string' } },
                walkM: { type: 'integer', description: 'Metres on foot from the residence to its nearest stop (the first in `stops`).' },
                walkMin: {
                  type: 'integer',
                  minimum: 3,
                  example: 3,
                  description:
                    'That walk in whole minutes at the normal pace (1.3 m/s), never under 3, for the way out of the building: what picking the residence sets `homeWalkMin` to.',
                },
                common: {
                  type: 'boolean',
                  description: 'Where most students live (PGP, UTown Residence). Pickers show these in their own group at the top.',
                },
              },
            },
          },
          destinations: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                code: { type: 'string' },
                label: { type: 'string' },
                stopCode: { type: 'string', description: 'The stop to route to for this destination.' },
                kind: {
                  type: 'string',
                  enum: ['stop', 'landmark', 'building', 'room'],
                  description: '`landmark`: a named place such as a food court, served by every stop in `stops`.',
                },
                stops: {
                  type: 'array',
                  items: { type: 'string' },
                  description: 'Landmarks only: every stop that serves it. Send its `code` as `to` and the quicker one is used.',
                },
                detail: { type: 'string', description: 'Landmarks only: what it is, in the request’s language, e.g. "Food court".' },
                walkM: { type: 'integer', description: 'Metres on foot from `stopCode`, along campus paths. Absent for a stop.' },
                aliases: { type: 'array', items: { type: 'string' }, description: 'Other names people search for, lower case.' },
                codes: {
                  type: 'array',
                  items: { type: 'string' },
                  description: 'Other codes for the same place, where it has any. One saved earlier still works as `to`.',
                },
              },
            },
          },
        },
      },
      WeekRule: {
        oneOf: [
          { type: 'array', maxItems: 20, items: { type: 'integer', minimum: 1, maximum: 20 } },
          {
            type: 'object',
            required: ['start', 'end'],
            properties: {
              start: { type: 'string', format: 'date' },
              end: { type: 'string', format: 'date' },
              weekInterval: { type: 'integer', minimum: 1, maximum: 10 },
              weeks: { type: 'array', maxItems: 30, items: { type: 'integer', minimum: 1, maximum: 30 } },
            },
          },
        ],
      },
      ImportPreview: {
        type: 'object',
        description: 'What importing a link would do to the saved timetable, worded for the rider. Nothing has been saved.',
        required: ['review', 'needsConfirmation', 'title', 'action', 'term', 'groups'],
        properties: {
          review: {
            type: 'string',
            pattern: '^[0-9a-f]{24}(\\.[0-9a-f]{24}){2}$',
            description:
              'Stands for this link, what NUSMods answered and the timetable it was compared with. Send it unchanged to POST /api/me/import/apply.',
          },
          needsConfirmation: {
            type: 'boolean',
            description:
              'Ask the rider before applying. True when a saved class would be removed or changed, or when the import is incomplete: a module or class NUSMods does not have, or a class that cannot be saved. False when every class in the link is accounted for and classes are only added. A class that needs a stop, is online, has no venue yet or is outside the shuttle network is reported in its own group, so it is accounted for and does not make an import incomplete.',
          },
          title: { type: 'string', description: 'The heading of the confirmation.' },
          action: { type: 'string', description: 'The label of the button that applies it.' },
          term: { type: 'string', description: 'The semester the classes were read for, in words.' },
          groups: {
            type: 'array',
            description:
              'In the order to show them, without empty ones. A saved or imported class is in one group only. One that goes online or loses its venue takes a trip away, so the trip is in `removed` and the class in `online` or `venueTba`. Classes are counted, not modules, except in `missing`.',
            items: {
              type: 'object',
              required: ['kind', 'count', 'title', 'text', 'classes'],
              properties: {
                kind: {
                  type: 'string',
                  enum: [
                    'missing',
                    'notFound',
                    'dropped',
                    'removed',
                    'changed',
                    'added',
                    'needsStop',
                    'online',
                    'venueTba',
                    'outsideNetwork',
                    'kept',
                    'manual',
                  ],
                  description:
                    '`missing`: modules NUSMods has no classes for that semester. `notFound`: classes in the link that NUSMods does not list. `dropped`: classes that cannot be saved, saved ones included: over a profile limit, or with teaching weeks the profile cannot hold. `removed`: saved classes the link does not have, all of them when it is for another semester. `changed`: saved classes that move or change, by hand ones included when their end time follows the lesson. `needsStop`: every class still to be given a stop, new or saved. `online` and `venueTba`: every class held online or without a venue yet, new or saved. They are saved in `listOnly`. `outsideNetwork`: not saved. `kept`: imported classes that stay as they are, with their chosen stops and skips. `manual`: classes added by hand that stay as they are.',
                },
                count: { type: 'integer', minimum: 1 },
                title: { type: 'string' },
                text: { type: ['string', 'null'], description: 'A line under the title, such as the modules concerned.' },
                classes: {
                  type: 'array',
                  description: 'The classes counted. Empty for the groups that are only counted or named in `text`.',
                  items: {
                    type: 'object',
                    required: ['name', 'when', 'where'],
                    properties: {
                      name: { type: 'string' },
                      when: { type: 'string' },
                      where: { type: ['string', 'null'], description: 'The venue, with the stop if the rider chose it.' },
                      note: { type: 'string', description: 'What it was before a change, or that it is skipped.' },
                    },
                  },
                },
              },
            },
          },
        },
        example: {
          review: '0f3a5c7e9b1d2f4a6c8e0b1d.1b2c3d4e5f60718293a4b5c6.a1b2c3d4e5f6a7b8c9d0e1f2',
          needsConfirmation: true,
          title: 'Replace imported classes?',
          action: 'Replace',
          term: 'Sem 1 2026/27',
          groups: [
            {
              kind: 'missing',
              count: 1,
              title: '1 module not found',
              text: 'XX9999 has no classes in Sem 1 2026/27',
              classes: [],
            },
            {
              kind: 'removed',
              count: 1,
              title: 'Remove 1 class',
              text: 'MA2001',
              classes: [{ name: 'MA2001', when: 'Wed 09:00–11:00', where: 'LT19' }],
            },
            {
              kind: 'kept',
              count: 1,
              title: 'Keep 1 class',
              text: 'CS1010S',
              classes: [{ name: 'CS1010S', when: 'Mon 10:00–12:00', where: 'COM3-0120' }],
            },
          ],
        },
      },
      Unresolved: {
        type: 'object',
        description: 'A class whose venue matched no nearby stop.',
        required: ['module', 'venue', 'day', 'arriveByMin'],
        example: { module: 'FE5214', venue: 'E-Hybrid_B', day: 3, arriveByMin: 540, endMin: 600, weeks: [3, 4, 5] },
        properties: {
          module: { type: 'string' },
          weeks: { $ref: '#/components/schemas/Class/properties/weeks' },
          venue: { type: 'string' },
          day: { type: 'integer', minimum: 0, maximum: 6 },
          arriveByMin: { type: 'integer' },
          endMin: { type: 'integer' },
          skipped: { type: 'boolean', enum: [true], description: 'In the profile only. The student chose to skip this lesson.' },
          offCampus: {
            type: 'boolean',
            enum: [true],
            description: 'The mapped walk exceeds 1,500 m. Known locations outside the network are excluded before matching.',
          },
        },
      },
      ListOnly: {
        type: 'object',
        description: 'A class with nowhere to travel to: held online, or with no venue on NUSMods yet. Today lists it. It is never a trip.',
        required: ['kind', 'module', 'day', 'arriveByMin'],
        example: { kind: 'online', module: 'CS1010S', day: 2, arriveByMin: 840, endMin: 960, weeks: [1, 3, 5] },
        properties: {
          kind: { type: 'string', enum: ['online', 'venueTba'] },
          module: { type: 'string' },
          day: { type: 'integer', minimum: 0, maximum: 6 },
          arriveByMin: { type: 'integer', description: 'Its start, in minutes past midnight.' },
          endMin: { type: 'integer', description: 'Its end as NUSMods gives it.' },
          weeks: { $ref: '#/components/schemas/Class/properties/weeks' },
        },
      },
      SavedClasses: {
        type: ['object', 'null'],
        readOnly: true,
        description:
          'What the import saved, in words: every class it put in `trips`, `unresolved` and `listOnly`, each in one group, so the groups add up to the number in `title`. Classes added by hand are not in it. Null with nothing imported. ' +
          'Only with `?lessons=1`, and written for each such reply, in its language and clock, from the profile as it now is: choosing a stop moves that class into `campus`. Show it as it comes. Never stored, and ignored when sent back.',
        required: ['title', 'groups'],
        properties: {
          title: { type: 'string' },
          groups: {
            type: 'array',
            description: 'In the order to show them, without empty ones.',
            items: {
              type: 'object',
              required: ['kind', 'count', 'title', 'text', 'classes'],
              properties: {
                kind: {
                  type: 'string',
                  enum: ['campus', 'needsStop', 'online', 'venueTba', 'skipped'],
                  description:
                    '`campus`: classes with a stop, which get trips. `needsStop`: classes whose stop is still to choose. `online` and `venueTba`: classes in `listOnly`. `skipped`: classes without a stop that the rider skipped.',
                },
                count: { type: 'integer', minimum: 1 },
                title: { type: 'string' },
                text: {
                  type: ['string', 'null'],
                  description: 'A line under the title. For `campus`, the first few classes with their stops.',
                },
                classes: {
                  type: 'array',
                  description: 'The classes counted, in the order of the week from Monday. Empty for `campus`: they are in `trips`.',
                  items: {
                    type: 'object',
                    required: ['name', 'when', 'where'],
                    properties: {
                      name: { type: 'string' },
                      when: { type: 'string' },
                      where: { type: 'string', description: 'The venue, or that it is online or has none yet.' },
                      weeks: { type: 'string', description: 'The teaching weeks it runs in. Left out when it runs in all of them.' },
                      choose: {
                        $ref: '#/components/schemas/ChooseStop',
                        description: 'Only in `needsStop`: the button that picks its stop.',
                      },
                    },
                  },
                },
              },
            },
          },
        },
        example: {
          title: '4 classes in Sem 1 2026/27',
          groups: [
            { kind: 'campus', count: 2, title: '2 campus trips', text: 'CS1010S at COM 3 · MA2001 at BIZ 2', classes: [] },
            {
              kind: 'needsStop',
              count: 1,
              title: '1 class needs a stop',
              text: null,
              classes: [
                {
                  name: 'GEA1000',
                  when: 'Thu 11:00–13:00',
                  where: 'E-Hybrid_B',
                  choose: {
                    label: 'Choose a stop',
                    lesson: { module: 'GEA1000', venue: 'E-Hybrid_B', day: 4, arriveByMin: 660, endMin: 780 },
                  },
                },
              ],
            },
            {
              kind: 'online',
              count: 1,
              title: '1 class online',
              text: 'No trip needed',
              classes: [{ name: 'CS1010S', when: 'Tue 14:00–16:00', where: 'Online', weeks: 'Weeks 1, 3, 5' }],
            },
          ],
        },
      },
      ChooseStop: {
        type: 'object',
        description:
          'A class with no stop yet. Show `label` on a button that opens the stop choice for `lesson`, the row of `profile.unresolved` with the same five fields.',
        required: ['label', 'lesson'],
        properties: {
          label: { type: 'string', example: 'Choose a stop' },
          lesson: {
            type: 'object',
            required: ['module', 'venue', 'day', 'arriveByMin'],
            example: { module: 'GEA1000', venue: 'E-Hybrid_B', day: 4, arriveByMin: 660, endMin: 780 },
            properties: {
              module: { type: 'string' },
              venue: { type: 'string' },
              day: { type: 'integer', minimum: 0, maximum: 6 },
              arriveByMin: { type: 'integer' },
              endMin: { type: 'integer' },
            },
          },
        },
      },
      Class: {
        type: 'object',
        required: ['day', 'arriveByMin', 'to', 'label'],
        properties: {
          day: { type: 'integer', minimum: 0, maximum: 6, description: '0 = Sunday.' },
          arriveByMin: { type: 'integer', minimum: 0, maximum: 1439, description: 'Class start, minutes past midnight SGT.' },
          endMin: { type: 'integer', maximum: 1440, description: 'Class end, minutes past midnight SGT. After `arriveByMin`.' },
          to: { type: 'string', description: 'Destination: a stop code, or a place code (a `landmark` in `/api/campus`).' },
          label: {
            type: 'string',
            minLength: 1,
            maxLength: 60,
            description: 'Saved on one line: line breaks and control characters become spaces.',
          },
          venue: {
            type: 'string',
            maxLength: 40,
            description:
              'The NUSMods room, such as `COM1-0212`. Longer is cut to 40 characters (UTF-16 units), leaving out a character the cut would split.',
          },
          chosenStop: {
            type: 'boolean',
            enum: [true],
            example: true,
            description:
              'For imported lessons, send true when the rider picks a stop. The server keeps an explicit choice even if it matches the current or a previous venue default.',
          },
          weeks: {
            description:
              'From NUSMods: the teaching weeks the class runs in, or the dates it runs between (real dates, `start` not after `end`; every `weekInterval` weeks, or only the `weeks` of the range counted from `start`). ' +
              'Absent: every teaching week of the semester in `term`. A class in `manual`, entered by hand, runs every week whatever this says.',
            oneOf: [
              { $ref: '#/components/schemas/WeekRule' },
              {
                type: 'object',
                required: ['anyOf'],
                description:
                  'The same lesson has several schedules. It runs on any matching schedule. A null entry means every teaching week.',
                example: { anyOf: [[1, 2], { start: '2026-10-05', end: '2026-10-26' }] },
                properties: {
                  anyOf: {
                    type: 'array',
                    minItems: 1,
                    items: { oneOf: [{ type: 'null' }, { $ref: '#/components/schemas/WeekRule' }] },
                  },
                },
              },
            ],
          },
        },
      },
      Profile: {
        type: 'object',
        properties: {
          home: {
            type: ['object', 'null'],
            description: 'Null when no home is set (an empty `stops` is saved as null).',
            example: { stops: ['UTOWN'], residence: 'TEMBUSU' },
            properties: {
              stops: {
                type: 'array',
                maxItems: 3,
                items: { type: 'string' },
                description: 'Usual boarding stops near home, best first. Repeats are dropped.',
              },
              residence: {
                type: ['string', 'null'],
                example: 'TEMBUSU',
                description:
                  'The residence picked: a `code` from `/api/campus` `residences`, which a picker shows as chosen. Several residences share their stops (UTown’s colleges, Kent Ridge Hall and Sheares Hall), so the stops alone do not say which. ' +
                  'Optional on write; anything but a string or null is a 400. A residence fits when its stops and `stops` are the same set, in any order. ' +
                  'The code sent is kept when it is a known residence that fits; otherwise (absent, null, unknown, or not fitting, which is never an error) it is the first residence in `/api/campus` order that fits, ' +
                  'and null when none does (off campus, or stops chosen by hand). Always present in a reply when `home` is not null, for profiles saved before it was kept too.',
              },
              lat: {
                type: 'number',
                deprecated: true,
                writeOnly: true,
                description: 'Accepted from older clients and ignored: never kept or returned.',
              },
              lon: { type: 'number', deprecated: true, writeOnly: true, description: 'As `lat`: ignored.' },
            },
          },
          gapHours: {
            type: 'number',
            minimum: 0.5,
            maximum: 12,
            default: 2,
            deprecated: true,
            description: 'Kept for compatibility with older clients. Has no effect on planning.',
          },
          dayStartMin: {
            type: 'integer',
            minimum: 0,
            maximum: 1439,
            default: 360,
            description:
              'Start of your day, minutes past midnight SGT; before `dayEndMin`. Earlier, `/api/me/next` rests, unless a class starts early, or you have a home stop set and are on campus away from home (then it gives the trip home).',
          },
          dayEndMin: {
            type: 'integer',
            minimum: 0,
            maximum: 1439,
            default: 1080,
            description:
              'End of your day; after `dayStartMin`. Later, `/api/me/next` rests, unless a class runs late, or you have a home stop set and are on campus away from home (then it gives the trip home).',
          },
          walkPace: {
            type: 'string',
            enum: ['slow', 'normal', 'fast'],
            default: 'normal',
            description: 'How fast you walk: 1.1, 1.3 or 1.5 m/s. Scales every walk except `homeWalkMin`.',
          },
          publicBuses: {
            type: 'boolean',
            default: false,
            description:
              'Count the public buses (95, 151, 96 and others) at the campus’s stops too, on `/api/me/next` and `/api/me/nearby`. They have a fare, so one is the answer only when it clearly saves time over the free shuttle, and its leg carries `paid: true`. Off until the user turns it on.',
          },
          preferBus: {
            type: 'boolean',
            default: true,
            description:
              'Prefer the bus to walking: when choosing between walking and the bus, or between stops, a minute on foot counts as 1.5 minutes waiting or riding. Times shown are not changed. Off, they count the same.',
          },
          seen: {
            type: 'array',
            maxItems: 20,
            items: { type: 'string', pattern: '^[a-z0-9-]{1,32}$' },
            description: 'One-time screens already shown, e.g. `onboarding`. Repeats are dropped.',
          },
          pinnedStops: {
            type: 'array',
            maxItems: 8,
            uniqueItems: true,
            default: [],
            items: { type: 'string' },
            description:
              'Stops pinned in Buses, in the order to show them: shuttle stop codes, or LTA’s five-digit code for a public stop of its own. Repeats are dropped.',
          },
          homeWalkMin: {
            type: 'integer',
            minimum: 0,
            maximum: 30,
            default: 5,
            description:
              'Minutes from home to your nearest home stop. Counts when a trip starts from home without a location, and as the least walk to your home stops when the location is inside the residence they serve (the lift and the stairs count, the outline cannot tell which floor you are on).',
          },
          lang: {
            type: 'string',
            enum: ['auto', 'en', 'zh'],
            default: 'auto',
            description:
              "The language terminus writes in: answers, cards and errors. `auto` follows each request's `Accept-Language` (any `zh*` is Simplified Chinese); `?lang=en|zh` on a request overrides it, and a set `lang` here overrides both.",
          },
          clock: {
            type: 'string',
            enum: ['auto', '12', '24'],
            default: 'auto',
            description:
              'Clock times in answers and cards, 12-hour ("6:36 PM") or 24-hour ("18:36"). `auto` follows each request (`?h12=1` for 12-hour); `12` or `24` here overrides it, so every device shows the same.',
          },
          trips: { type: 'array', items: { $ref: '#/components/schemas/Class' }, description: 'From the NUSMods import.' },
          unresolved: {
            type: 'array',
            maxItems: 100,
            items: { $ref: '#/components/schemas/Unresolved' },
            description:
              'Lessons without stops, excluded from trips. Keep for later, mark skipped, clear the skip to restore, or move to trips with the chosen stop and original weeks in the same save.',
          },
          listOnly: {
            type: 'array',
            maxItems: 100,
            items: { $ref: '#/components/schemas/ListOnly' },
            description: 'From the NUSMods import: classes online or without a venue yet. Send them back as they are.',
          },
          manual: { type: 'array', items: { $ref: '#/components/schemas/Class' }, description: 'Entered by hand. Kept on re-import.' },
          places: {
            type: 'array',
            maxItems: 12,
            description:
              "Favourites: one-tap destinations. The apps set `label` to the name of what was picked (a stop, a food court, or a building's code).",
            items: {
              type: 'object',
              required: ['key', 'label', 'to'],
              properties: {
                key: { type: 'string', pattern: '^[a-z0-9-]{1,24}$' },
                label: { type: 'string', maxLength: 24, description: 'Saved on one line, as a class’s `label`.' },
                to: { type: 'string' },
              },
            },
          },
          usual: {
            type: 'array',
            maxItems: 30,
            description:
              'Favourites with a usual time ("Gym, Tuesdays 18:00"): each is a trip on that day like a class, arriving by `atMin`, then an hour there. One whose place is gone is ignored.',
            items: {
              type: 'object',
              required: ['place', 'day', 'atMin'],
              properties: {
                place: { type: 'string', description: "A favourite's key." },
                day: { type: 'integer', minimum: 0, maximum: 6 },
                atMin: { type: 'integer', minimum: 0, maximum: 1439 },
              },
            },
          },
          once: {
            type: 'array',
            maxItems: 10,
            description:
              'One-off trips, planned like a class on their date only. Past dates are dropped on save. POST /api/me/once adds one.',
            items: {
              type: 'object',
              required: ['date', 'arriveByMin', 'to', 'label'],
              properties: {
                home: {
                  type: 'boolean',
                  const: true,
                  example: true,
                  description: 'Set only for a trip to Home. A meeting at the same stop omits this.',
                },
                date: { type: 'string', format: 'date' },
                arriveByMin: { type: 'integer', minimum: 0, maximum: 1439 },
                to: { type: 'string' },
                label: { type: 'string', maxLength: 60 },
              },
            },
          },
          share: { type: ['string', 'null'], maxLength: 2000, description: 'The NUSMods share link last imported.' },
          term: {
            type: ['object', 'null'],
            description:
              'The semester `trips` were imported for, set by the import. Null before the first. Imported classes run only in its teaching weeks, and it is how terminus knows the timetable is out of date. ' +
              'Send it back as it came: a PUT without it clears it.',
            required: ['acadYear', 'semester'],
            properties: {
              acadYear: { type: 'string', pattern: '^\\d{4}/\\d{4}$', example: '2026/2027' },
              semester: { type: 'integer', minimum: 1, maximum: 4, description: '3 and 4 are the special terms.' },
            },
          },
          limits: {
            type: 'object',
            readOnly: true,
            description:
              'Sent with the profile (GET and PUT /api/me/profile, a new account, the import): the limits the server enforces, so an app’s fields and pickers stop where it does. Ignored when sent back.',
            required: ['pinnedStops', 'label', 'places', 'placeLabel', 'homeStops', 'homeWalkMin', 'trips', 'usual', 'once'],
            properties: {
              pinnedStops: { type: 'integer', example: 8, description: 'Most stops in `pinnedStops`.' },
              label: { type: 'integer', example: 60, description: 'Longest name of a class or a one-off trip, in characters.' },
              places: { type: 'integer', example: 12, description: 'Most favourites.' },
              placeLabel: { type: 'integer', example: 24, description: 'Longest name of a favourite, in characters.' },
              homeStops: { type: 'integer', example: 3, description: 'Most home stops.' },
              homeWalkMin: {
                type: 'object',
                properties: { min: { type: 'integer', example: 0 }, max: { type: 'integer', example: 30 } },
                description: 'The range of `homeWalkMin`, inclusive.',
              },
              trips: { type: 'integer', example: 100, description: 'Most classes in `trips`, and in `manual`.' },
              usual: { type: 'integer', example: 30, description: 'Most usual times.' },
              once: { type: 'integer', example: 10, description: 'Most one-off trips.' },
            },
          },
          lessons: { $ref: '#/components/schemas/SavedClasses' },
        },
      },
      Me: {
        type: 'object',
        required: ['kind', 'devices', 'hasRestoreTicket', 'needsReimport', 'reimportReason', 'term', 'onboarding'],
        properties: {
          kind: { type: 'string', enum: ['web', 'device'] },
          devices: {
            type: 'integer',
            description:
              'This device and other fully installed devices, including browsers and excluding Apple Watches. At most 5. At 1 this device cannot unpair.',
            example: 2,
          },
          hasRestoreTicket: { type: 'boolean', example: false, description: 'This session has an outstanding phone backup ticket.' },
          needsReimport: { type: 'boolean' },
          reimportReason: { type: ['string', 'null'] },
          term: { type: ['string', 'null'], example: 'Sem 1 2026/27' },
          sessionTag: {
            type: 'string',
            description: 'Opaque browser session identifier for resuming setup. Cannot authenticate requests.',
          },
          accountTag: {
            type: 'string',
            description:
              'Opaque account identifier, in a browser only, to send as `x-terminus-account`. The same for every session of the account. Cannot authenticate requests.',
          },
          onboarding: { type: ['string', 'null'] },
        },
      },
      MeAnswer: {
        allOf: [
          { $ref: '#/components/schemas/Answer' },
          {
            type: 'object',
            required: ['mode', 'dest', 'places'],
            properties: {
              mode: {
                type: 'string',
                enum: ['trip', 'rest', 'free'],
                description:
                  '`rest` outside your day hours: no bus, and `detail` names your next class. Show a rest state, not a bus. With a home stop set and a location on campus away from home, it is `trip` instead: the way home. ' +
                  '`free` on a day with no campus trips, or none left to plan (and for a new account with no timetable yet): nothing to catch, so no bus in the headline; `card.upcoming` has the next class. ' +
                  'With a class still to come or under way today that has no stop, `card.choose` asks for it instead.',
              },
              warning: {
                type: ['string', 'null'],
                example: 'Last D2 from UTown in 18 min',
                description:
                  'On the way home near the end of service: the last bus is soon. Absent or null otherwise. Also in `card.warning`.',
              },
              card: {
                type: 'object',
                description:
                  'The answer worded for display, the same on every app: headline parts, the phase of the trip, `actions` (buttons), `warning`, and `notice`, ' +
                  'a line to show above the answer while NUS’s live bus times are down ("NUS’s live bus times have been down since 9:14 AM"), or null. Show its strings as they are.',
                properties: {
                  kind: {
                    type: 'string',
                    enum: ['class', 'trip', 'rest', 'arrived', 'setup', 'free'],
                    description:
                      'What the card is: a class with a leave-by, any other trip, resting outside your day, there already, nothing to start from (`setup`), or a day with nothing to catch (`free`).',
                  },
                  tripId: {
                    type: ['string', 'null'],
                    example: '2026-08-27/4:600:UTOWN',
                    description:
                      'Names this trip on this service day, the same through every phase and bus. A trip home that runs past midnight keeps the day it began. Compare it whole. Null with no trip.',
                  },
                  title: {
                    type: 'string',
                    example: 'D2 · 09:42',
                    description:
                      'The headline. With a bus to count down to, its service and departure as a clock time ("D2 · 09:42", "~09:42" for an estimate, Chinese "约 09:42"), which stays true until the bus leaves; otherwise `label` as it is ("Walk · 8 min", "No campus trips today").',
                  },
                  heading: {
                    type: ['string', 'null'],
                    example: 'Next class · CS2030 @ COM1',
                    description:
                      'The small line above the card, from `dest.why`: "Next class · X", "Heading home" or "Going to X" (Chinese "下一节课 · X", "回家", "去 X"). Once you are there, the destination’s name ("X"), except early for a class, still your next one. With `choose`, when that class starts ("Thu · 11:00"). Null with no other destination (`rest`, `free`).',
                  },
                  remindAt: {
                    type: ['string', 'null'],
                    format: 'date-time',
                    example: '2026-08-27T01:31:40Z',
                    description:
                      'When to post the leave reminder: `leave.at` less five minutes (when the trip turns `due`). Null when there is none to post: not a class, no leave-by, the trip under way or over (any phase but `idle` and `due`), or the class has started. ' +
                      'Schedule it on the device; at `leave.at` the reminder becomes "Leave now".',
                  },
                  staleAt: {
                    type: ['string', 'null'],
                    format: 'date-time',
                    description:
                      'Dim the answer from this instant: the bus has gone, the plan has moved on, or it is 15 minutes old. Null: never on its own.',
                  },
                  crowd: {
                    type: ['string', 'null'],
                    example: 'Crowding: medium',
                    description: 'How full the headline bus is, in words.',
                  },
                  quality: {
                    type: ['string', 'null'],
                    example: 'Estimated time',
                    description:
                      'What is less than live about the times: "Estimated time", "Live times are a few minutes old", "No live data". Null when they are live.',
                  },
                  leaveBy: {
                    type: ['string', 'null'],
                    example: 'Leave by ~09:36',
                    description:
                      'The leave-by. Say "Leave now" once `leave.at` passes, except at the stop (phase `waiting`), where it is the bus to wait for ("D2 at 09:41"), shown as it is.',
                  },
                  leaveVia: {
                    type: ['string', 'null'],
                    example: 'catch the 09:38 D2 at PGP',
                    description: 'After the leave-by on trips that are not classes. A public bus is "95 ($)".',
                  },
                  catch: {
                    type: ['string', 'null'],
                    example: 'Catch the ~09:42 R2 at PGP',
                    description: 'Class only: the bus to catch, or "Walk there".',
                  },
                  arrive: {
                    type: ['string', 'null'],
                    example: 'Arrive ~09:51 · 9 min early',
                    description: 'Class only: when you get there and how early or late.',
                  },
                  catchLine: {
                    type: ['string', 'null'],
                    description: 'Class only: `catch` and `arrive` on one line, for a widget or notification.',
                  },
                  late: { type: 'boolean', description: 'Class only: the arrival misses the start.' },
                  estimate: {
                    type: ['string', 'null'],
                    description: 'Class only: label for an estimated leave time when quality does not already say it is estimated.',
                  },
                  fromNus: {
                    type: 'boolean',
                    enum: [true],
                    description:
                      'The headline bus is a shuttle and its time is NUS’s live one, with a leave-by that is not an estimate. The “Is this wrong?” sheet then says that a bus that never came or times that were off are NUS’s. Absent otherwise: a public bus, an estimate, an old reading, no live times or a walk.',
                  },
                  reasons: {
                    type: 'array',
                    items: { type: 'string', enum: ['never-came', 'times-off', 'wrong-stop', 'walk-longer', 'wrong-class'] },
                    example: ['never-came', 'times-off', 'wrong-stop', 'walk-longer', 'wrong-class'],
                    description:
                      'The reasons the “Is this wrong?” sheet offers for this card, in its order, as `POST /api/me/feedback` takes them. One only fits what the card has: `never-came` a bus to catch; `wrong-stop` that or the bus you’re on; `walk-longer` a trip; `times-off` and `wrong-class` any of these. Empty on a card with no bus or trip, where the sheet asks only for a note.',
                  },
                  phase: {
                    type: 'string',
                    enum: ['idle', 'due', 'heading', 'waiting', 'riding', 'missed', 'arrived'],
                    description: 'Where the trip is. `idle` with no trip in progress.',
                  },
                  phaseText: {
                    type: ['string', 'null'],
                    example: 'On your way',
                    description: 'A few words on the phase, above the answer. Null when idle or there.',
                  },
                  glance: {
                    type: 'string',
                    maxLength: 12,
                    example: 'D2 09:41',
                    description:
                      'For a watch face, the menu bar or a tile. Never a minute count, which would freeze while nothing refreshes: outside a trip, the headline bus and its clock time ("D2 09:41", "D2 ~9:41a" 12-hour); in a trip, its phase ("Leave ~09:36", "By ~10:36a" where "Leave" does not fit, "Off 09:51"); otherwise a word or two ("Set up", "No classes").',
                  },
                  line: {
                    type: 'string',
                    example: 'Leave by ~09:36 · R2 from PGP',
                    description: 'One line, for a collapsed notification or a compact widget.',
                  },
                  actions: {
                    type: 'array',
                    description: 'Buttons to show, in order. Send `id` and `trip` to POST /api/me/signal.',
                    items: {
                      type: 'object',
                      required: ['id', 'label', 'trip'],
                      properties: {
                        id: { type: 'string', enum: ['skipped', 'reset', 'away', 'back'] },
                        label: { type: 'string', example: 'Not going' },
                        trip: { type: 'string', example: '4:600:UTOWN' },
                      },
                    },
                  },
                  warning: { type: ['string', 'null'], example: 'Last D2 from UTown in 18 min' },
                  nextChangeAt: {
                    type: ['string', 'null'],
                    format: 'date-time',
                    description:
                      'When this card is next expected to change by itself (the next phase, or going stale): fetch again then. A leave-by counts here no sooner than 30 s ahead, so a late bus sliding it does not mean polling every few seconds.',
                  },
                  ride: {
                    type: ['object', 'null'],
                    description:
                      'On the bus: the stops from boarding to getting off, and the board and arrival times, for a progress bar. Null otherwise.',
                    required: ['svc', 'color', 'stops', 'board', 'arrive', 'estimated'],
                    properties: {
                      svc: { type: 'string', example: 'R2' },
                      color: { type: 'string', example: '#34a853', description: 'The service’s colour, `#rrggbb`.' },
                      stops: {
                        type: 'array',
                        items: { type: 'object', properties: { code: { type: 'string' }, name: { type: 'string' } } },
                      },
                      board: { type: 'string', format: 'date-time' },
                      arrive: { type: 'string', format: 'date-time' },
                      estimated: { type: 'boolean', description: 'The arrival is not from a live time. Show it with a `~`.' },
                      change: {
                        type: 'object',
                        description:
                          'On the first bus of a trip that changes buses: the bus to change to. `stops` then end where you change. Absent otherwise.',
                        required: ['svc', 'color', 'stop', 'board', 'text'],
                        properties: {
                          svc: { type: 'string', example: 'P' },
                          color: { type: 'string', description: 'The service’s colour, `#rrggbb`.' },
                          stop: { type: 'string', example: 'Kent Vale', description: 'Where it goes from.' },
                          board: { type: ['string', 'null'], format: 'date-time', description: 'When it leaves. Null with no time.' },
                          text: {
                            type: 'string',
                            example: 'Then P at 09:42 from Kent Vale',
                            description: 'Show under the progress bar, as it is.',
                          },
                        },
                      },
                    },
                  },
                  gone: {
                    type: 'boolean',
                    description:
                      'The planned bus has left and nothing says whether you are on it: `line` says it has gone and gives the next way there. Notify with that line, quietly, never "Leave now".',
                  },
                  walkTo: {
                    type: ['object', 'null'],
                    description:
                      'Where to walk to now, for a maps app: the stop to catch the bus at, or, on foot the whole way, the end of the walk itself (the home stop chosen, the room, the building, the food court). Null on the bus, at the stop, once there, with nothing to catch, and when the end of a walk has no known position.',
                    properties: { name: { type: 'string' }, lat: { type: 'number' }, lon: { type: 'number' } },
                  },
                  onFoot: {
                    type: 'object',
                    description:
                      'The whole trip is a walk. Absent when it takes a bus, even one with a walk as long, and when there is no trip.',
                    required: ['headline', 'button', 'stop'],
                    properties: {
                      headline: {
                        type: ['string', 'null'],
                        example: 'Walk 24 min',
                        description:
                          'Show in place of "Leave now". Null when the walk has a time to be there by: count down to `leave.at`, then say "Leave now".',
                      },
                      button: {
                        type: 'string',
                        example: 'Walking directions to KR MRT',
                        description:
                          'The button under the card. It opens `walkTo` in a maps app, walking. Without `walkTo` it reads "Find a stop near E3-06-12" and shows `stop` on the map.',
                      },
                      stop: {
                        type: 'object',
                        example: { code: 'KR-MRT', name: 'KR MRT', lat: 1.29482, lon: 103.784413 },
                        description:
                          'The stop at or nearest the end of the walk. Show it on the map when `walkTo` is null or no maps app opens.',
                        required: ['code', 'name', 'lat', 'lon'],
                        properties: {
                          code: { type: 'string' },
                          name: { type: 'string' },
                          lat: { type: 'number' },
                          lon: { type: 'number' },
                        },
                      },
                    },
                  },
                  notice: { type: ['string', 'null'] },
                  h12: { type: 'boolean', description: 'The card’s times are 12-hour. Write any time you show yourself the same way.' },
                  journey: {
                    type: ['object', 'null'],
                    description:
                      'The trip as steps, for apps that draw it (a line from you to the destination, or a list of steps): walk to the stop, take the bus, get there, and walk on when the destination is a room or building away from the stop. ' +
                      'On foot the whole way it is the walk alone: `bus`, `boardAt` and `ride` are null, `walk` is the whole walk and `why` says why not a bus. ' +
                      'Null on the bus, once there, and with no time to give. Count down to `leave.at` and `boardAt` yourself; show the strings as they are.',
                    required: [
                      'leave',
                      'walk',
                      'bus',
                      'boardAt',
                      'ride',
                      'off',
                      'to',
                      'toStop',
                      'arrive',
                      'walkEnd',
                      'arriveStop',
                      'slack',
                      'live',
                      'backup',
                      'why',
                      'change',
                      'title',
                      'place',
                      'byText',
                      'walkText',
                      'rideText',
                      'walkEndText',
                      'arriveText',
                      'arriveWhere',
                      'backupText',
                      'summary',
                    ],
                    properties: {
                      leave: { type: ['string', 'null'], description: 'When to set off ("4:01 PM", "~4:01 PM"). Null when it is now.' },
                      walk: {
                        type: ['string', 'null'],
                        description: 'The walk to the stop ("3 min"). Null at the stop. On foot, the whole walk there.',
                      },
                      bus: {
                        oneOf: [{ $ref: '#/components/schemas/JourneyBus' }, { type: 'null' }],
                        description: 'The bus to catch. Null on foot.',
                      },
                      boardAt: {
                        type: ['string', 'null'],
                        format: 'date-time',
                        description: 'When the bus leaves, to count down to. Null on foot.',
                      },
                      ride: { type: ['string', 'null'], description: 'Time on the bus ("3 min"). Null on foot.' },
                      off: {
                        type: ['string', 'null'],
                        description:
                          'Where to get off, when that is across the road from the destination or, going to a stop, a stop nearby.',
                      },
                      to: { type: 'string', description: 'Where you are going ("GEA1000 @ UTown").' },
                      toStop: {
                        type: 'string',
                        description:
                          'The stop you get off at ("UTown"), short enough for the end of a line. On foot the whole way, the end of the walk.',
                      },
                      arrive: {
                        type: ['string', 'null'],
                        description: 'When you get there ("4:08 PM"): to the room or building itself when `walkEnd` is set.',
                      },
                      walkEnd: {
                        type: ['string', 'null'],
                        description:
                          'The walk from `toStop` to where you are going ("2 min"): a class’s room, a building or room searched for, a food court. Null when the destination is the stop.',
                      },
                      arriveStop: {
                        type: ['string', 'null'],
                        description: 'When the bus gets to `toStop` ("4:06 PM"). The same as `arrive` when `walkEnd` is null.',
                      },
                      slack: { type: ['string', 'null'], description: 'A class only: "3 min early", "2 min late".' },
                      live: { type: 'boolean', description: 'The bus’s time is live, not an estimate.' },
                      backup: { type: 'null', deprecated: true, description: 'Always null. Use the rows in Compare buses.' },
                      why: { type: ['string', 'null'], description: 'On foot: why not a bus ("D1 would be 16 min"). Null with a bus.' },
                      change: {
                        type: ['object', 'null'],
                        description:
                          'A trip that changes buses: off `bus` at `from`, across the road to `stop` when it is not the same stop, and on to the second bus. ' +
                          '`bus` is then the first bus, and `ride` and `rideText` name the change too ("14 min, then P"), for an app that draws one bus; one that draws both uses `firstRide` and `firstRideText` for the first. Null on one bus and on foot.',
                        required: [
                          'from',
                          'stop',
                          'reach',
                          'walk',
                          'wait',
                          'bus',
                          'boardAt',
                          'ride',
                          'firstRide',
                          'firstRideText',
                          'changeText',
                          'rideText',
                        ],
                        properties: {
                          from: { type: 'string', example: 'Kent Vale', description: 'Where the first bus drops you.' },
                          stop: { type: 'string', description: 'Where the second bus goes from: `from`, or the stop across the road.' },
                          reach: {
                            type: 'string',
                            example: '09:37',
                            description: 'When the first bus gets to `from` ("~09:37" for an estimate).',
                          },
                          walk: { type: ['string', 'null'], description: 'The walk across the road ("1 min"). Null at the same stop.' },
                          wait: {
                            type: ['string', 'null'],
                            example: '5 min',
                            description: 'The wait there for the second bus. Null under a minute.',
                          },
                          bus: { $ref: '#/components/schemas/JourneyBus' },
                          boardAt: { type: 'string', format: 'date-time', description: 'When the second bus leaves, to count down to.' },
                          ride: { type: 'string', example: '14 min', description: 'Time on the second bus.' },
                          firstRide: { type: 'string', example: '14 min', description: 'Time on the first bus.' },
                          firstRideText: {
                            type: 'string',
                            example: '14 min ride · off at Kent Vale',
                            description: 'The first bus’s step, in place of `rideText`.',
                          },
                          changeText: {
                            type: 'string',
                            example: 'Change at Kent Vale · 5 min wait',
                            description: 'The change as a step.',
                          },
                          rideText: {
                            type: 'string',
                            example: '14 min ride',
                            description: 'The second bus’s step, with where to get off when that is across the road or a stop nearby.',
                          },
                        },
                      },
                      title: {
                        type: 'string',
                        example: 'To GEA1000 @ UTown · starts 10:00',
                        description:
                          'Where to, with a class’s start ("To X · starts 10:00"; Chinese "去 X · 10:00 开始", "回家" for home).',
                      },
                      place: {
                        type: 'string',
                        example: 'GEA1000',
                        description: 'Where you are going, short enough for the end of a line: `to` without its " @ " part.',
                      },
                      byText: {
                        type: ['string', 'null'],
                        example: 'by ~09:36',
                        description: 'Under the leave countdown, until it is time to go. Null when `leave` is, and at the stop.',
                      },
                      walkText: {
                        type: ['string', 'null'],
                        example: '5 min walk',
                        description: '`walk` as a step: the walk to the stop, or the whole walk on foot. Null when `walk` is.',
                      },
                      rideText: {
                        type: ['string', 'null'],
                        example: '10 min ride · off at Opp NUSS',
                        description: '`ride` as a step, with where to get off when that is across the road or a stop nearby. Null on foot.',
                      },
                      walkEndText: {
                        type: ['string', 'null'],
                        example: '2 min walk',
                        description: '`walkEnd` as a step, from `toStop` to the place. Null when `walkEnd` is.',
                      },
                      arriveText: {
                        type: ['string', 'null'],
                        example: 'Arrive ~09:51 · 9 min early',
                        description: 'When you get there, with a class’s slack. Null when `arrive` is.',
                      },
                      arriveWhere: {
                        type: 'string',
                        example: '2 min walk from UTown',
                        description: 'Under the arrival: the walk on from `toStop`, or "at UTown".',
                      },
                      backupText: {
                        type: ['string', 'null'],
                        example: 'D1 would be 16 min',
                        description: 'On foot: `why`. Null with a bus.',
                      },
                      summary: {
                        type: 'string',
                        example: 'arrive ~09:51 · R2 ~09:42 at PGP',
                        description:
                          'The trip on one line, most needed first, for a compact widget: a class’s arrival then its bus ("arrive ~09:51 · R2 ~09:42 at PGP"), the walk to the stop then the bus ("Walk to PGP · A1 09:09"), the bus at the stop ("A1 09:09 at PGP"), or on foot the walk and why ("8 min walk · D1 would be 16 min").',
                      },
                    },
                  },
                  step: {
                    type: ['object', 'null'],
                    description:
                      'Buttons to step to the bus before or after the one shown, on a trip by bus (a class, home, a favourite, a stop or room) until you set off (past the leave-by, `earlier` is null, and only while there is a later bus or `moved`): ' +
                      'show `earlierLabel` and `laterLabel` beside the bus, greyed out where `earlier` or `later` is null, and `bestLabel` once `moved`. ' +
                      'Send `trip` and the bus (`earlier` or `later` as it is, or null for `bestLabel`) to POST /api/me/step. Null otherwise.',
                    required: ['trip', 'earlier', 'later', 'moved', 'earlierLabel', 'laterLabel', 'bestLabel'],
                    properties: {
                      trip: { type: 'string', example: '4:600:UTOWN' },
                      earlier: { oneOf: [{ $ref: '#/components/schemas/StepTarget' }, { type: 'null' }] },
                      later: { oneOf: [{ $ref: '#/components/schemas/StepTarget' }, { type: 'null' }] },
                      moved: { type: 'boolean', description: 'The bus is one the user stepped to: show `bestLabel`.' },
                      earlierLabel: { type: 'string', example: 'Earlier bus' },
                      laterLabel: { type: 'string', example: 'Later bus' },
                      bestLabel: { type: 'string', example: 'Best bus' },
                    },
                  },
                  compare: {
                    type: ['object', 'null'],
                    description:
                      'Every bus the rider could take for this trip, for Compare buses. Looking changes nothing. To choose, send the row’s `to` with `trip` to POST /api/me/step. Null when there is nothing to compare.',
                    required: ['trip', 'rows', 'chosen', 'choice', 'reset', 'backup'],
                    properties: {
                      trip: { type: ['string', 'null'], example: '4:600:UTOWN' },
                      rows: {
                        type: 'array',
                        minItems: 1,
                        description: 'In the order they leave, with the bus on the card among them.',
                        items: { $ref: '#/components/schemas/BusRow' },
                      },
                      backup: { type: 'null', deprecated: true, description: 'Always null. Use the rows in Compare buses.' },
                      chosen: {
                        oneOf: [{ $ref: '#/components/schemas/StepTarget' }, { type: 'null' }],
                        description:
                          'The `to` of the choice in force, as it was sent. Null while the card follows the recommendation. When a reply to POST /api/me/step is lost, compare this with what was sent to see whether it was saved.',
                      },
                      choice: {
                        type: ['string', 'null'],
                        example: 'Your choice',
                        description:
                          'Set while the card follows a bus the rider chose, even when that bus is also the recommended one. Show it on the card beside Compare buses.',
                      },
                      reset: {
                        type: ['string', 'null'],
                        example: 'Use recommendation',
                        description:
                          'The button that sends null to follow the recommendation again, set whenever `choice` is. Leave it out when a visible row other than the selected one is recommended, since choosing that row does the same.',
                      },
                    },
                  },
                  upcoming: {
                    type: ['object', 'null'],
                    description:
                      'On a `rest` or `free` card, and at home: the next class, for a card of its own. From the timetable alone, with no bus, since later buses are not known yet. ' +
                      'Null with no class coming, and on every other kind of card. Show the strings as they are.',
                    required: ['when', 'title', 'where', 'off'],
                    properties: {
                      when: {
                        type: 'string',
                        example: 'Tomorrow · Tue',
                        description: '"Today", "Tomorrow · Tue", a weekday, or a date ("Mon 28 Sep").',
                      },
                      title: { type: 'string', example: 'CS2030 at 10:00' },
                      where: {
                        type: 'string',
                        example: 'At COM1 · get off at COM 3',
                        description:
                          'The room and the stop to get off at, or the stop alone when the room is at it. "Needs a stop" for a class with none yet.',
                      },
                      off: {
                        type: ['string', 'null'],
                        description:
                          'A line to show above it: why today has no campus trips, when it is a break ("Recess week", a holiday), or that your classes still need stops.',
                      },
                    },
                  },
                  choose: {
                    $ref: '#/components/schemas/ChooseStop',
                    description:
                      'On a `free` card led by a class with no stop yet: the button that picks its stop, under `heading` (its day and time). Left out otherwise.',
                  },
                  overlap: {
                    type: 'object',
                    description:
                      'For a trip with a time to be there by: the time to leave is before the scheduled end of another class today, an online one too. ' +
                      'It follows the bus on the card, so it changes or goes with a bus chosen in `compare`. Show both strings as they are, beside the journey. ' +
                      'Left out when nothing overlaps, when the class has no end time or is skipped, once `leave.at` has passed, after a missed bus, ' +
                      'and on a trip with no time to be there by.',
                    required: ['title', 'text'],
                    properties: {
                      title: { type: 'string', example: 'CS1010S ends at 12:00' },
                      text: {
                        type: 'string',
                        example: "You'd need to leave 18 min before the end.",
                        description:
                          'Whole minutes from the minute in `journey.leave`, or in `leaveBy` while `phase` is `waiting`, which gives the bus’s time.',
                      },
                    },
                  },
                },
              },
              searchFrom: {
                type: ['string', 'null'],
                description: 'Automatic origin label for Elsewhere, before any manual override. Null when a start is needed.',
                example: 'COM 3',
              },
              walkSpeedMs: {
                type: 'number',
                description:
                  'The user’s walking speed in metres a second, from their walking pace (1.1, 1.3 or 1.5). For walk times an app works out itself from metres, such as `walkM` in search results.',
              },
              dest: {
                type: ['object', 'null'],
                properties: {
                  to: { type: 'string' },
                  label: { type: 'string' },
                  why: { type: 'string', enum: ['class', 'home', 'place'] },
                  place: {
                    type: 'boolean',
                    description:
                      'A one-off trip or a favourite at its usual time with `why: class`, or a search with an arrival deadline with `why: place`.',
                  },
                },
              },
              places: {
                type: 'array',
                description: 'Home when configured, followed by your favourites. Pass the key as `place`.',
                example: [{ key: '_home', label: 'Home' }],
                items: { type: 'object', properties: { key: { type: 'string' }, label: { type: 'string' } } },
              },
              refreshAt: {
                type: 'string',
                format: 'date-time',
                description:
                  'Planned answers only: the next moment the plan changes by itself (a class starts, ends or comes near, the day starts or ends). Refresh then, and when `departsAt` passes.',
              },
              timing: {
                oneOf: [{ $ref: '#/components/schemas/Timing' }, { type: 'null' }],
                description:
                  'For a class: whether you will make it, counting the walk from the stop to the venue, or on foot the whole walk.',
              },
            },
          },
        ],
      },
      OperatorSession: {
        type: 'object',
        required: ['session', 'expires'],
        properties: {
          session: { type: 'string', description: 'Send it in `x-health-token`, as the operator token.' },
          expires: { type: 'string', format: 'date-time' },
        },
      },
      Health: {
        type: 'object',
        required: ['ok', 'now', 'sgt', 'graph', 'calendar', 'config', 'upstream'],
        properties: {
          ok: { type: 'boolean', description: 'False when the answer is a 503.' },
          now: { type: 'string', format: 'date-time' },
          sgt: { type: 'string', example: '09:14 day1', description: 'Singapore time and weekday (0 = Sunday).' },
          graph: {
            type: 'object',
            properties: {
              generated: { type: 'string', description: 'When the stop graph was scraped.' },
              source: { type: 'string' },
              stops: { type: 'integer' },
              services: { type: 'array', items: { type: 'string' } },
            },
          },
          calendar: {
            type: 'object',
            description:
              'The academic calendar: the last day it covers, and whether it is the copy bundled at deploy or one the weekly check fetched since.',
            properties: {
              through: { type: 'string', format: 'date' },
              daysLeft: { type: 'integer', description: 'Whole days until then; 0 or less is unhealthy.' },
              source: { type: 'string', enum: ['bundled', 'fetched'] },
            },
          },
          config: {
            type: 'object',
            description: 'Whether each setting is configured, never its value.',
            properties: {
              auth: { type: 'boolean', description: 'The NUS feed’s guest sign-in.' },
              proxy: { type: 'boolean', description: 'The NUS feed itself.' },
              publicBuses: { type: 'boolean', description: 'LTA DataMall, for the public buses.' },
              analytics: { type: 'boolean' },
              accounts: { type: 'boolean', description: 'The account database.' },
              email: { type: 'boolean', description: 'Reports and alerts can be emailed to the operator.' },
              alerts: { type: 'boolean', description: 'Feed alerts are emailed to the operator.' },
              pushAndroid: { type: 'boolean' },
              pushWeb: { type: 'boolean' },
              pushIos: { type: 'boolean', description: 'APNs, to the iPhone app: its key, key id, team id and topic are all set.' },
            },
            additionalProperties: { type: 'boolean' },
          },
          upstream: {
            type: ['object', 'null'],
            description:
              'The NUS feed as the 15-minute check last saw it. Null before its first run. `cronStale`: the checks have stopped.',
            properties: {
              up: { type: 'boolean' },
              since: { type: 'string', format: 'date-time' },
              checkedAt: { type: 'string', format: 'date-time' },
              cronStale: { type: 'boolean' },
            },
          },
          auth: {
            type: 'object',
            description: 'Operator only, with `probe=1`: whether a guest token for the NUS feed can be had (never the token).',
            properties: {
              ok: { type: 'boolean' },
              cached: { type: 'boolean' },
              domain: { type: 'string' },
              expiresIn: { type: 'string', example: '23h' },
              reason: { type: 'string' },
            },
          },
          versions: {
            type: 'object',
            description:
              'Operator only, with `versions=1`: the uNivUS version sent now, what Google Play lists, and the versions an automatic update would try.',
            properties: {
              current: { type: 'string' },
              play: { type: ['string', 'null'] },
              errors: { type: 'array', items: { type: 'string' } },
              wouldTry: { type: 'array', items: { type: 'string' } },
            },
          },
        },
      },
      Error: {
        type: 'object',
        required: ['error'],
        properties: {
          error: { type: 'string' },
          missingPlaces: {
            type: 'array',
            items: { type: 'string' },
            description: 'On a refused search, the requested favourite keys that no longer exist.',
          },
          update: { type: 'boolean', description: 'True with a 426: the app must be updated before it is served again.' },
          preview: {
            $ref: '#/components/schemas/ImportPreview',
            description: 'With a 409 from POST /api/me/import/apply: what the link would do now, to review again.',
          },
          otherAccount: {
            type: 'boolean',
            description: 'True with a 412 about `x-terminus-account`: the request is not for the account this session is signed in to.',
          },
        },
        additionalProperties: true,
      },
    },
  };
}
