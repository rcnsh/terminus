# terminus API: how it works

A Cloudflare Worker that answers one question about the NUS internal shuttle
bus: **when is my bus, and should I run.**

Good NUS bus trackers already exist, but answering a three-second question
with one takes six taps: open the app, find the stop, pick the correct side of
the road, read a table, work out which service goes where you are going.

```
GET /api/next  ->  { "label": "D2 · 4 min",
                 "detail": "Opp KR MRT · right here · COM3 in ~6 min · crowding: low · or A1 in 9 min",
                 "alt":    "A1 · 9 min · Kent Ridge MRT",
                 "quality": "live", ... }
```

The server returns a pre-rendered string; clients render it without computing
anything. The widget, the menu bar, a web page and a notification all show the same
`label` and `detail`. The moment a client starts
formatting for itself, four interfaces begin to drift apart and there are four
places to fix every bug.

This document is about the API. The clients (Android, Mac, the website) are
the other folders in `apps/`; the Worker serves the website too, so `GET /` is
the landing page and `GET /docs` the API documentation. The OpenAPI spec lives
in [src/openapi.ts](../apps/api/src/openapi.ts) (the paths and schemas in
[src/openapi/](../apps/api/src/openapi)). worker.smoke.js fails if a route and
the spec drift apart; [test/openapi.test.js](../apps/api/test/openapi.test.js) calls
every operation, its success and its error cases, and fails when a status
isn't listed in its `responses`, a body doesn't fit its schema or carries a
key the schema doesn't name, an example or a golden answer doesn't fit, a
route's `security` says something other than whether it answers 401, or a
schema goes unused. Its schema checker (`test/_schema.mjs`) knows only the
parts of JSON Schema the spec uses.

The website's own pages (the landing page, `/status/`, `/privacy/` and the
full policy at `/privacy/policy/`, `/pair/`, and the not-found page) wear
the web app's sky: `assets/sky.css` is app.css's palette on an element,
`assets/sky-phase.js` puts the hour on `<html data-sky>` before the page is
drawn, and `assets/sky-page.js` draws the horizon and the night with the
app's own `sky.js` (web-sky.test.js keeps the colours and the hours the
same). The horizon's paint (the fills and strokes of its hills, flag, sign
and buses) is written once, in `assets/site.css`, for the app and the
site; which sun and lights show at an hour stays in each one's own sheet,
since the app puts the hour on `body.sky-<hour>` and the site on `<html
data-sky>`. A page asks for the horizon in its markup (`<div data-horizon>`,
with `data-low`, `data-stop`, `data-bus="<colour> <far> live"`,
`data-shuttle="no"` and `data-drive`) and the night with `<div
data-stars>`. The beta's pages (`data-site="beta"`) are under a
blueprint at every hour instead, so they're never taken for the real
site. The fonts are served from our own domain, so no third party sees
who opens a page; until they arrive, text is in Arial (Roboto on Android)
scaled to the real font's measured widths and line heights (`fonts.css`),
so nothing moves when they swap, and headings never fall back to Inter,
which is wider. An address the website doesn't have, asked for by a browser, gets
`/not-found/` with a 404 (`sitePage` in index.ts); anything else gets the
plain 404. `/docs` takes its bar's band from pagesky.ts, at Singapore's
hour.

On a wide screen the `/docs` page never scrolls: only Stoplight Elements
scrolls inside it, beside its menu. Under 768 px, where Elements turns its
menu into a drawer, the page itself scrolls. Chrome's toolbar lies over a
page rather than shrinking it and moves away only when the page scrolls, so
docs scrolling inside a fixed page end under the toolbar. Our bar and
Elements' own (76 + 60 px) stay fixed over the top, and `scroll-padding-top`
is their sum, so a menu entry scrolled into view stops below them. Elements'
mobile bar has no `z-index` and no `top`, so docs.ts gives it both: over the
sticky schema headings (z-index 10) and right under our bar. Elements leaves
64 px under the docs, and 40 more under the overview, for a box that scrolls
inside a tall screen; on a phone that is cut to 16 px. Inputs are 16 px,
since iOS Safari zooms in on a smaller one and stays zoomed. The menu drawer
is fixed and `100vh` tall, which Chrome measures with its toolbar hidden,
and it scrolls inside itself, so the toolbar never moves: the drawer ends
with padding as tall as the browser's bars (large viewport minus small) and
the phone's own bar, plus 16 px. The hills along the bar's foot are drawn
at their own size, 4000 px wide, so a wider bar shows more of them, not
bigger ones.

The landing page is sent with the current release's version (from
`latest.json`, read from R2 on every request, so a release shows at once) and, for someone with a live
session, Account in place of Sign in, both written in by `src/site/landing.ts`
so nothing changes once the page is up. It's `private, no-cache`, with a
weak ETag of its own made from the file's ETag and everything the Worker
fills in (`filledPage` in `src/site/page.ts`), so a browser gets a 304 only while its
copy is what it would be sent, never the file's own 304. The version carries its
English in `data-t`, which `i18n.js` words in Chinese. The page is filled
by string replacement rather than HTMLRewriter, so the tests and the dev
stub (Node, which has none) serve the same page; `landing.test.js` fails if
`index.html` loses the markup it fills. Once `PLAY_URL` in
`src/site/downloads.ts` is set, every Android button and link becomes
Google Play's (its badge in each language, lazy-loaded) and the APK install
step goes; until then it's null and the APK is offered.
English in `data-t`, which `i18n.js` words in Chinese. `landing.js` asks
for the version only when the Worker couldn't write it in, and closes "How
to install" on `pointerdown` elsewhere, since iOS sends no click for a tap
on plain text. A page that opens under the sky shows the sky's top colour
when pulled past its top (`sky-page.js`), changed only once scrolling
stops, since changing it mid-scroll repaints the page with a flicker.

---

## Quick start

```bash
pnpm install
pnpm test         # zero credentials, zero network
pnpm check        # the tests, then tsc --noEmit
cd apps/api
pnpm typecheck    # tsc --noEmit alone; only in apps/api
pnpm dev          # cf dev, needs .dev.vars for live data; only in apps/api
```

## Configuration

Copy `.dev.vars.example` to `.dev.vars` and fill in the values. They are not
included in this repository, and this repository doesn't explain how to obtain
them. **Never commit them.** `.dev.vars` is gitignored.

Auth is a **public / guest access-token flow**, the same one that lets uNivUS
show Bus Arrival without signing in. No NUSNET credentials are involved
anywhere, and nothing here should ever hold a personal NUS session or another
student's credentials.

| Variable | Purpose |
| --- | --- |
| `LTA_ACCOUNT_KEY` | LTA DataMall account key, for the public buses (free, from datamall.lta.gov.sg). Unset: accounts can turn public buses on and get the shuttle alone |
| `NEXTBUS_AUTH_BASE` | uNivUS auth host for the public token |
| `NEXTBUS_PROXY_BASE` | The uNivUS bus proxy, `https://inetapps.nus.edu.sg/univus/api/bus-proxy` |
| `NEXTBUS_PROXY_API_KEY` | Sent as `x-api-key` to the proxy |
| `NEXTBUS_APP_VERSION` | Current uNivUS release, e.g. `univus_android_2.59.2_140`. **Must track the Play Store**; KV `config:appVersion` overrides it (see below) |
| `NEXTBUS_HTD_API` / `NEXTBUS_APP_API` | The two auth headers for the token mint |
| `NEXTBUS_DEVICE_ID` | Optional; any 16 hex characters. Unset: one is made and kept in KV (`auth:deviceid`), so NUS sees one install |
| `NEXTBUS_REQUESTED_BY` / `NEXTBUS_SECURED_REQUEST` | Optional; the server does not require them |

The `NEXTBUS_*` names match `hewliyang/nus-nextbus-web`'s `.env.example`.

Deploy. The Worker's config is [cloudflare.config.ts](../apps/api/cloudflare.config.ts)
(the website directory is in [wrangler.config.ts](../apps/api/wrangler.config.ts), which
`cf` builds with). It names a D1 database, a KV namespace and an R2 bucket
(`terminus`, the beta's `terminus-beta`) for each site, so a new account creates those first
and puts their ids there. The beta's database is `terminus-beta-2`, which runs in Singapore beside
the Worker, as production's does. A database stays where it was made: `terminus-beta` runs in
Hong Kong and took 46 ms a statement from the Worker (seen 23 December 2026), so the beta no
longer uses it. Make a database with `cf d1 create` from a connection that enters Cloudflare
in Singapore, then check `meta.served_by_colo` on `cf d1 query <id> --sql "select 1"`. The recipe below covers the KV namespace and the
feed's secrets only:

```bash
pnpm exec cf kv namespaces create --title terminus   # put the id in cloudflare.config.ts
for k in NEXTBUS_AUTH_BASE NEXTBUS_APP_VERSION NEXTBUS_HTD_API NEXTBUS_APP_API NEXTBUS_PROXY_BASE NEXTBUS_PROXY_API_KEY; do
  pnpm exec cf workers secrets update "$k" --worker terminus --type secret_text --text "$(grep "^$k=" .dev.vars | cut -d= -f2-)"
done
pnpm run deploy
```

The other secrets are set the same way. A secret must be declared with
`bindings.secret()` or a `cf deploy` uploads a version without it.
Rate-limit counters are per namespace, and the beta has its own. Declared in
cloudflare.config.ts, besides the six above: `ALERT_EMAIL` (where outage
alerts and feedback go), `HEALTH_TOKEN` (the operator's `x-health-token`),
`FCM_SERVICE_ACCOUNT` (push to Android) and `VAPID_PRIVATE_KEY` (Web Push).
Not declared, so a site deploys without them: `APNS_KEY`, `APNS_KEY_ID` and
`APNS_TEAM_ID` (push to the iPhone app; see "APNs"), `LTA_ACCOUNT_KEY` (public
buses), `ANALYTICS_TOKEN` (the dashboard's Analytics Engine charts, with
`CF_ACCOUNT_ID`, which is in the config), `TIMELAPSE_TOKEN` (opens
`/api/timelapse/*` only), `SCRAPE_TOKEN` (opens `/api/admin/appversion`
only, for the weekly scrape; stable site only) and `HEARTBEAT_URL` (a healthchecks.io ping URL
the cron calls after every run, so a cron that stops is noticed; stable
site only, so the beta never pings for it). Two plain vars, not secrets,
are set in `cloudflare.config.ts`. One is `ETA_MODEL`, `shadow` on the stable site
(the arrival-time model runs beside the feed's times, answering no one; see
"The operator's switches") and `off` on the beta. Unset is off too. Another is
`TRIP_ROWS`, `on` on the beta and `off` on the stable site until the steps in
[releasing.md](agents/releasing.md) have been followed there: `on` reads today's
trips from D1 (see "The trip engine"). The last is `KV_COPIES`, `on` on the beta and
`off` on the stable site: `on` keeps a copy of two KV settings in D1 (ADR 0036; see
"The KV settings copied to D1"). `WEB_ANALYTICS_TOKEN`, each site's public Web
Analytics token, is set there too once there is one; without it the Worker
adds no visit counter (ADR 0037).
Everything in [src/types.ts](../apps/api/src/types.ts)'s `Env`
but KV is optional at run time: `/api/health` says what's missing.
The bindings not named above: `DB` (D1, the accounts; the public API runs
without it), `FILES` (R2, the app builds for `/download/*` and the map),
`ASSETS` (the website, absent in tests), `AE` (Analytics Engine; without
it logging does nothing) and `AE_DATASET` (the dataset the dashboard
queries, `terminus` when unset), `TRIPS`, `TIMELAPSE` and `FEED_GATE` (the
Durable Objects; without `FEED_GATE` the one-call-per-window limit holds
per data centre only), `TIMELAPSE_ENABLED`
(`on` lets the recorder poll; KV `config:timelapse` overrides it), and
`PUBLIC_ORIGIN` (the site's own origin, set on the beta;
`https://terminus.run` when unset).

## Endpoints

Every API route is under `/api` (since 3.0). What stays at the root is
for people or for what can't change: the pages (the site, `/docs`, the
pairing page `GET /pair`, and the two an email links to, `/auth/verify`
and `/auth/approve`, so a link already sent keeps working), the downloads
(the Mac's Sparkle feed is built into every copy) and the map's files.

The old root paths (before 3.0) aren't served. `movedApi` in
[src/site/site.ts](../apps/api/src/site/site.ts) answers them: a request with
`x-terminus-client` is an app from before 3.0, so it gets the 426
`config:minClient` gives (the app shows "update" rather than an error);
anything else (a script with an API key, a page open since before) gets a
308 to the same path under `/api`, which keeps the method and body. Once no
2.x app is left, these can go.

| Route | |
| --- | --- |
| `GET /docs` | API documentation (Stoplight Elements), with a live "Send API Request" panel. |
| `GET /api/openapi.json` | The OpenAPI 3.1 description the docs render. Source: [src/openapi.ts](../apps/api/src/openapi.ts). |
| `GET /api/next` | The answer. `?to=` names a stop or venue code; `?lat&lon` alone gives the next buses at your nearest stop. With neither it returns a "Set up" answer rather than inventing a destination. `?public=1` counts the public buses too, as an account's `publicBuses` does. |
| `GET /api/trip?to=<stop\|venue>&lat&lon` | The answer for a stop or venue code. Without coordinates, `&from=<stop>` sets the origin. |
| `GET /api/arrivals?stop=<code>` | One stop's board, through the same per-stop cache, with the stop across the road (`stop.opposite`, as `/api/me/nearby` gives it). See "Board rows" below. |
| `GET /api/buses?svc=<service>` | One service's live buses for the map: the stop each is at (within 40 m along its route) or the two it's between, where to draw it (the stop's dot, or a point on the route line between the stops), the road's heading there, crowding and the next stop; between stops, the stretch of route it's on. A bus away from its route is left out. One upstream call per service per 5 s; each bus with its number plate. |
| `GET /api/line?svc=<service>[&stop=<code>]` | One service's whole line, for the Stops tab's service page: its stops in route order (a loop's first stop listed again at the end, where its buses finish; a bus standing there is shown at the top), each with the other shuttle services there; its buses from `/api/buses`, each by index into that list (`at` a stop, or `after` the stop it passed); with `stop`, that stop's index and the service's board row there (a stopped row too); whether the service is running now, and if not why and when it's back (`running`, `stopped`, `resumesAt`); its buses out as `/api/lines` words them (`out`, null when the feed wasn't reached), which the list of services takes in place of its own, older count. One `/api/buses` read, plus one `/api/arrivals` read with `stop`, both through their caches. No times are worked out for the other stops. 400 for an unknown service or a stop it doesn't call at. |
| `GET /api/campus` | Stops (with the services that call there), each route's path along the roads, the services' colours, destination search data, and the residences for "Where do you live?" (PGP and UTown Residence, where most students live, first and marked `common`; the pickers show them in their own group), each with its walk to its nearest stop in metres (`walkM`) and in whole minutes at the normal pace (`walkMin`, never under 3: `walkM` starts at the building's edge, and the way down from a room is part of the walk). Some residences share their stops (UTown's colleges with UTown Residence, Sheares Hall with Kent Ridge Hall), so the profile keeps the code of the one picked beside the stops (`home.residence`, under "The planner" below) and a picker shows that one, looked up in this list (`residenceFor` in the website's `account/profile.js`); only for a profile whose `home` has no `residence` at all (a server from before it was kept) does a client fall back to the first residence with the saved stops. A pick saves the residence's stops with its code; stops chosen by hand, "Off campus" and the nearest stop save `residence: null`, and the server may then name a residence whose stops they are. A landmark's `detail` ("Food court") is in the request's language. Written once per isolate and language, with an ETag: a client revalidating gets a 304. The apps' saved copy keeps the old language's landmark `detail` after a language switch, until their next fetch. `fixtures/setup/` holds a copy of both languages' bodies and ETags (see "Setup's list is kept as files"). |
| `GET /map/campus.pmtiles` | The campus street map from R2, by byte range (PMTiles). Open, like the website. Each piece is kept in the edge cache under the file's ETag and its byte range, so R2 is read once per piece per data centre; the ETag itself is looked up at most every 5 minutes per data centre, so a new upload is seen within 5 minutes. Fonts and icons never change at their path (new icons get a new folder, like `v4`), so they're kept by path alone, with no look at R2. When R2 fails, cached pieces are still served (the last ETag R2 gave stays in the edge cache, and R2 is asked again every 30 s) and the rest are 503 with `Retry-After: 60`; 416 is only for a range past the file's end. |
| `GET /map/style.json?theme=&lang=` | The map's MapLibre style, light or dark, English or Chinese: Protomaps' map without its points of interest, every URL on this domain. |
| `GET /map/fonts/…`, `/map/sprites/…` | The map's label glyphs and icons, from R2. |
| `GET /download/android`, `/download/mac` | The current app downloads from R2, as `latest.json` there names them. `?abi=` picks an Android APK by CPU type; `/download/appcast.xml` is the Mac app's Sparkle feed, `/download/latest.json` the version list, `/download/releases/<version>/<file>` a versioned file. `latest.json` and the appcast are read from R2 on every request, so a release is live the moment it's uploaded. |
| `GET /api/stops/pairs` | Each stop with its opposite stop, and where the buses on each side go next. Cached hard. |
| `GET /api/health` | Graph age, how long the calendar lasts, the feed as the cron last saw it (`upstream`) and which config is present, never values (`config.pushAndroid`, `config.pushWeb` and `config.pushIos`: push set up with a usable key, or for APNs all four settings). 503, with the same body, when the feed is confirmed down, the cron has stopped or the calendar has run out. With the operator's `x-health-token`, `?probe=1` mints a real token and says what came back, and `?versions=1` says what the version updater would find today in the app stores (see "The version string is a kill switch"); without it both are ignored. |
| `GET /api/status.json` | Whether NUS's feed is up, as the 15-minute check saw it, and the last 20 outages, read from KV at most once a minute per isolate. Two failed checks in a row confirm an outage and two good ones end it, so a feed that answers every other time sends no emails by turns; the outage ends at the first of the two. Only a check between 07:00 and 23:30 Singapore time can confirm one (`OUTAGE_HOURS`): no bus runs outside it, and `feed` says `maintenance` instead, with no incident and no email. A refused uNivUS version (10009) is the exception: it confirms an outage at any hour, as it needs fixing before the buses run. `cause` says why the feed is down (`version` or `feed`), and the page says so. Failures at night still count, so a feed still failing at 07:00 is down from then, and an outage under way at 23:30 lasts until the feed answers. `feed` (like `/api/health` and the card's notice) follows the last check, though: one good check and it says `up` again, rather than "down" for 15 minutes with the feed back. A feed that answers the check but fails in between says `patchy`: each NUS breaker trip, on both sites, writes a `monitor:trip:<part>:<minute>` key to KV (an hour's TTL; `feed`, `arrivals` or `buses`, at most once a minute per isolate per part), and a passing check that counts trips in 3 or more distinct minutes of the last 15 (`PATCHY_MINUTES`), since the feed last started answering so an outage's own trips don't count after it, names the parts, in `patchy`: `arrivals` for the times at stops, `buses` for the map, both for a feed-wide trip. Not an outage: no incident and no email. On 9 December 2026 NUS answered a quarter of live-bus calls 503 all day, spread evenly over every service and hour, while the 15-minute check kept passing. The 503s came from the Cloudflare edge in front of NUS's bus proxy (`server: cloudflare`, body `The service is unavailable.`), and `probe_buses.py` from outside Cloudflare saw the same share, so NUS was failing for every client, uNivUS included, not throttling terminus. The [status page](../apps/web/public/status) shows it. |
| `GET /api/admin/stats` | The operator dashboard's data (`database`, its size with the size that alerts and D1's most; accounts, devices by app, sign-ups, reports, feed; answers and errors per day, and the timelapse recorder's polls by what they cost NUS, the daily active counts, the week's crash reports and the last day's `/api/me/next` times (`next`: median and 95th percentile, ms) and the requests made with each API key (`keys` by day, `keyRoutes` by route), from Analytics Engine when `ANALYTICS_TOKEN` and `CF_ACCOUNT_ID` are set; `collect`, the switches below; `eta`, arrival times scored; `model`, the arrival-time model's days in shadow, `eta/model/*.json` without their weight grids; `apiKeys.list`, every API key with its owner's email). Needs `x-health-token` (`HEALTH_TOKEN` or a passkey session); anything else gets a 404. |
| `GET /api/admin/appversion` | `{version}`: the uNivUS version string the Worker sends NUS (`config:appVersion`, else the `NEXTBUS_APP_VERSION` secret), for the weekly scrape. Needs `x-health-token`: the operator's, or `SCRAPE_TOKEN`, which opens this route and nothing else. 404 without one; 503 when the Worker has no version. |
| `POST /api/admin/collect` | `{name, on}`: turns one of the operator's statistics on or off (`active`, `eta`, `errors`, `legacy`, `settings`, `keys`, `timing`; see Analytics). Operator only, like `/api/admin/stats`. |
| `GET /api/admin/where?hint=` | Where the Worker and its Durable Objects run, for a location hint of `apac` or `apac-se`: see "Where the Durable Objects run". Operator only. |
| `POST /api/admin/crashes/dismiss` | `{fingerprint}`: hides a crash report from the dashboard until it's reported again (Analytics Engine can't delete one). Operator only. |
| `POST /api/admin/reports/delete` | `{id}`: deletes one user report ("This was wrong" or a stop suggestion) from D1 for good. Operator only. |
| `POST /api/errors` | A crash or error report from an app or the website: platform, version, OS, type, message, stack, `fatal`. No account or device id; scrubbed, then kept in Analytics Engine while `errors` is on, dropped otherwise. Always 204 for a well-formed report. Limited per IP (`RL_PUBLIC`). |
| `POST /api/timings` | How long an app or the website took over something the user waits for: client, version and 1 to 20 samples (a metric from a closed list, ms, cold or warm, the connection). No identifier. Kept in Analytics Engine while `timing` is on; 204 unread otherwise. Limited per IP, on a key of its own (`RL_PUBLIC`, `timings:`). See "The operator's switches". |
| `GET /api/admin/passkey/challenge` | A WebAuthn challenge for the operator's pages, signed with a key made from `HEALTH_TOKEN` (nothing stored), good for five minutes. With `?register=1` it needs `HEALTH_TOKEN` (checked before the browser makes a passkey) and lists the host's kept passkeys to exclude. See "Operator passkeys". |
| `POST /api/admin/passkey/register` | Keeps a new passkey and signs in. Needs `HEALTH_TOKEN` itself in `x-health-token` (a session won't do); 404 without it. |
| `POST /api/admin/passkey/signin` | Checks a passkey assertion and answers with an operator session (12 hours). |
| `GET /api/timelapse/days` | The days the timelapse recorder has kept (closed ones from R2; today's while it records, and any of the past week's still held by a recorder that hasn't written it to R2 yet) and what it's doing today. Needs `x-health-token`: the operator's, or `TIMELAPSE_TOKEN`, which opens `/api/timelapse/*` and nothing else. |
| `GET /api/timelapse/days/<date>` | One recorded day as gzipped JSON (see "The timelapse recorder"). A closed day never changes and is cached for a year; today's is built from what the recorder holds so far, `no-store` (503 if its recorder doesn't answer within 10 s). Needs `x-health-token` (operator or timelapse token). |
| `GET /account` | The account page ([apps/web](../apps/web)), served as static assets. |
| `POST /api/auth/login`, `/api/auth/code`, `/api/pair`, `/api/me/*` | Accounts. See below. `POST /api/me/feedback` is "Is this wrong?": the answer the user saw and what was wrong (a `reason` from the sheet's chips, `REASONS` in `src/ops/feedback.ts`, a note, or both), kept with the account for a year (`FEEDBACK_KEEP_DAYS`, the cron) and its note emailed to `ALERT_EMAIL`, without the address or the answer (they'd outlive the account in an inbox; the dashboard has both). It needs a reason or a note (feedback, `kind: other`, always a note), and an account with an email: an anonymous one gets 403. |

`/api/next`, `/api/trip`, `/api/arrivals`, `/api/buses`, `/api/line`, `/api/campus` and `/api/stops/pairs` need an API key
(made on the account page, sent as `x-api-key`, or as a bearer token) or a signed-in
session or device; without one they answer 401 with `WWW-Authenticate`. A key opens
these routes only: on `/api/me/*` it is not a session, and gets 401. A
bearer token starting `tk_` that is no key is still tried as a session:
sessions are random base64url, and about 1 in 262,144 starts that way. A
key's `last_used` is written at most every 10 minutes. They're
limited by who's asking: a signed-in account by account (`RL_ME`, `acct:`),
an API key by key (`RL_PUBLIC`, `key:`), and a request with neither by IP.
On campus Wi-Fi hundreds of students share one IP, and the map alone asks
for buses every 5 s. For `/api/buses` only, each isolate remembers who it let
in for 30 s (`recentCallerFor` in `src/accounts/access.ts`), so a poll doesn't
look the session up in D1 again: a session signed out or a key revoked can
still see the buses that long, and nothing else. `/api/health`, `/api/status.json`, `/api/admin/stats`,
`/api/timelapse/*` and `/download/*` stay limited by IP. `/map/*` is limited by IP only where it
reads R2 (`RL_MAP`, 300 a minute; past it, 429 with `Retry-After: 60`): a
piece already in the edge cache is never refused, since the file's last
known ETag stands in when its look at R2 would be over the limit, so a
lecture hall can open the map at once.
An IPv6 caller is limited by its /64 (`clientKey` in http.ts), since one
host usually owns a whole /64 and keying on the full address would give it
2^64 buckets; `::ffff:` addresses are keyed as the IPv4 they carry.

Every response gets the same hardening (`withSecurityHeaders`). The CSP
lists exactly what the site loads: the QR library from cdnjs
(`QR_LIB`, which the account page loads with SRI from its own copy of the
address; `test/http.test.js` keeps the two the same), the map's workers
(MapLibre starts them from its own same-origin file, so `worker-src 'self'`)
and Cloudflare Web Analytics; fonts are the site's own. No page has a frame, so
there is no `frame-src`: `default-src 'self'` covers it. `/docs` adds
Stoplight Elements from unpkg, pinned (`ELEMENTS`). The CDNs are allowed
for those files only, not their whole hosts: either serves any library ever
published, and an old one can be made to run a page's text as script. The
sign-in and pairing pages (`/auth/`, `/pair`) send no referrer, since their
URLs carry a token or a code. Nor does the 404 page when its address has a
query, which a mistyped link may carry one in: `sitePage` asks for
`no-referrer`, and `withSecurityHeaders` keeps that and no other policy.

When D1 can't be reached, checking the key or session behind a keyed
route is tried once more, then answered 503 with `Retry-After: 30`
(`callerOrDown` in access.ts); a D1 outage anywhere else under `/api/me` is a
503 too (`d1Unavailable`), so the apps try again rather than report a
fault. A fault in the query itself (a missing column, a bad binding, too
many variables) stays a 500, so a bug doesn't read as "try again".

Every 429 carries `Retry-After`, and every client waits it out, at most 5
minutes, sending nothing meanwhile (web `send()` in `account/dom.js`,
Android `Quiet`, Mac `Quiet`). A refused request still costs a Worker
request, so a client stuck in a loop must stop sending requests.

What the bill depends on, and the guards against it:

- Worker requests are what grows with use. Static files skip the Worker:
  everything under `/assets/` and `/vendor/`, and every script and style
  sheet (`*.js`, `*.css`), the favicons and the manifest anywhere else
  (`runWorkerFirst` in `cloudflare.config.ts`), but not `/sw.js`, which the
  Worker writes the shell's hashes into. Their headers are in
  `apps/web/public/_headers`, checked against `withSecurityHeaders` by a
  test, which also checks that no page or route of the Worker matches.
  So a page costs one Worker request, not one per module. `/vendor/`
  folders carry their version and are kept by browsers for a year
  (`immutable`); the fonts for a week; everything else is revalidated.
- `limits.cpuMs` (5 s) stops a request that loops from running on.
- The map's pieces come from the edge cache, so R2 is read once per piece
  per data centre.

### Board rows

`/api/arrivals`, `/api/me/nearby` and `/api/line` (`stop.row`) share one row per service
(`boardAt` in `src/answer/resolve.ts`): the next bus (`etaS`, `quality`), the ones
after it the feed knows (`later`), and

- `color`: the service's colour from `ROUTE_COLORS`, null for a public bus;
- `towards`: where it goes from this stop, by full name (`longName`, such as
  "Central Library" for CLB): the next stop, then the stop the route ends
  at. On a loop the stop after the last is the first, and the end is where
  it started (D1 at BIZ2 is just "COM 3"). One name when the two are the
  same; none at the end of a line that doesn't loop (K at PGP Foyer);
- `via`: the well-known places it passes from here, in order, up to three
  (`src/answer/via.ts`, hand-kept: the MRT stations, UTown, PGP, Kent Vale,
  Central Library, COM 3, BIZ, and Arts, Science and Engineering for
  their faculties' stops), each once and never the place you're at. For
  someone who doesn't know the routes yet: `towards` tells a regular which
  way a bus goes, `via` whether it goes past the MRT. The Android widget's
  "Show destinations" setting shows it; empty when it passes none;
- `crowd`: how full the bus in `etaS` is, from the feed, null without one;
- `endsAt`: when the service stops running today (`serviceEndsAt`), null
  when its hours are unknown or it isn't running;
- `running`: true on every row, unless asked for the stopped ones (below).

Times count from the request, as `scoreOptions` does: a cached or stale
answer's times are less its age (the feed's own reply already less its
age when it came, `stampLagS` in fms.ts), and a bus whose time passed more than a
minute ago (`BOARD_GONE_S`; the feed's times are whole minutes) is left
out. A live time from a stale feed is `stale`. The response's `asOf` is the
oldest fetch the board used (`boardAsOf`), so the apps' "Updated N ago" is
as old as the times are.

Rows come in the order every client shows them: running before not
running; within each, the campus buses before the public ones (`paid`), so
a 95 due in a minute still sits below an A1 due in fifteen; then live or
stale times before guesses, soonest first, then by name.

A service outside its hours (`inService`) with no time from the feed is
left off the board. With `?stopped=1` (`/api/arrivals`, `/api/me/nearby`,
`/api/me/stops`; `/api/line` always asks this way) it's listed after every running row, by name, with
`running: false`, no time (`quality: ended`), and

- `stopped`: why (`stoppedReason`): `ended` (it ran today and has
  finished), `notYet` (it starts later today) or `noService` (it doesn't run
  today: Sunday hours on a public holiday, as `inService` has it);
- `resumesAt`: its next opening (`serviceResumesAt`), looking up to 8 days
  ahead, null when none is found.

A service the feed still gives a time for stays a running row, whatever its
hours say: the feed is what's on the road. Unknown hours count as running.
The exception is a time at or after the service next opens
(`beforeOpening`): overnight NUS's feed lists times hours ahead that don't
match the published start (an A2 at 09:16 when its hours start at 07:15),
so such a time is dropped, and the row says when the hours open, as for a
service with no time. Within `FIRST_BUS_LEAD_S` (30 min) of now it is kept
as `scheduled` ("~15 min"), the first buses getting ready. A time before
the opening is a bus still out from the night before, and stays live. The
Now card and leave times read the feed through the same function.
The Now tab, the map and the widgets don't ask, so their boards are as
before. `/api/line` also says it for the service itself: `running`, `stopped`
and `resumesAt` at the top (null while it runs).

Only the feed's own times are given: a later bus the feed doesn't report
has no row of its own and no guessed time.

Each row also comes worded, in the request's language, so the Stops tab,
Nearby and the map say the same thing (they used to word these
themselves, and drifted):

- `eta`: `etaS` in words with `mins()` ("4 min", "now"), a `scheduled` or
  `stale` time marked "~6 min" ("约 6 分钟"); null when `etaS` is. Each `later` entry has
  its own `eta` the same way;
- `laterText`: up to two later buses in whole minutes, each `scheduled` or
  `stale` one marked, "then 12, ~20 min" ("之后 12、约 20 分钟"); null with none;
- `toText`: `towards` as "to A, B" ("经 A，开往 B"), "to A" ("开往 A"), or
  "Ends here" ("本站为终点站").

An estimate is never "now", which would pass for a bus at the stop: under
a minute it is "~1 min" (`etaText`). `laterText` isn't called `then`: an
object with a `then` field looks like a promise to `await`. On Nearby, a
place in `dest` of at most 12 characters (`ONE_LINE_PLACE`) has its spaces
made non-breaking, so "via" wraps alone rather than splitting the name.

## Personalisation

Per-user trips come from the account (`/api/me/next`): a NUSMods timetable
imported with `POST /api/me/import` (a profile keeps 100 classes a week; past that the
week's latest are left out and the answer's `dropped` says how many), plus classes entered by hand. Imported classes only
count in the weeks they run ([src/timetable/calendar.ts](../apps/api/src/timetable/calendar.ts), built from
NUSMods' semester dates and MOM's public holidays by
`scripts/data/fetch_calendar.py`). NUS's own days off, such as Well-Being Days,
aren't in either source: they're kept by hand in `data/nus-days.json` (add
one when NUS announces it, then deploy) and count as public holidays, so
classes don't run and the shuttles keep Sunday/PH hours. Neither the scrape
nor the cron's merge touches that file. [`src/config.ts`](../apps/api/src/config.ts) holds the cache
TTLs and tuning constants.

What the import (`src/timetable/nusmods.ts`) relies on from NUSMods:
- A share link is `.../timetable/sem-1/share?CS2040=TUT:W11,LEC:2&...`:
  each module maps to comma-separated `TYPE:classNo` pairs; `hidden` and
  `ta` are view state, not lessons. Special terms are `st-i` and `st-ii`,
  semesters 3 and 4. A module's lessons give `lessonType` in full
  ("Lecture"; the link abbreviates it) and times as `"HHMM"` strings.
- NUSMods' API no longer gives venue coordinates (0 of about 600 venues
  carried one), which is why `data/venues.json` maps each building to its
  stop, precomputed from uNivUS's venue coordinates. A venue is looked up
  by its full code, then the building before the `-` (`AS3-0307` is
  `AS3`), then that without its trailing digits.
- Module data changes a few times a semester, so each module's JSON is
  kept a day at the edge: a class importing the same modules costs NUSMods
  one fetch each. One import reads at most `MAX_MODULES` (15; a full load
  is 5 to 7), and a room more than 1.5 km from any stop (Duke-NUS, the
  hospital) is off campus.
- A module NUSMods has no timetable for is `missing`; one it couldn't be
  reached for is `failed`, and an import with any failed never replaces a
  working timetable.

The profile is one JSON document per account, with a version (`updated`,
which every save moves forward). `POST /api/me/once` and `POST /api/me/import`
change part of it: they save only if the version is still the one they read,
and otherwise read it again and redo the change (three tries, then 409), so
a one-off trip added on one phone isn't lost to a save from another.
`PUT /api/me/profile` replaces the whole document; the version is its `ETag`
(`GET /api/me/profile` sends it, `"0"` before the first save; a new account's
reply has it as `profileVersion`). A client that
sends it back as `If-Match` is refused with 412 if another device saved
since; without it the last save wins. The website and the apps send it:
each change made in Settings or setup is kept apart until it's saved, one
save at a time, and on a 412 the client reads the profile again and makes
only its own changes on that (three tries).

**Names are tidied one way** (`parseProfile`, `cutText` in `text.ts`). A venue
is its first 40 UTF-16 units; then, in every venue and in the name of every
class, favourite and one-off trip, any half of a surrogate pair without its
other half is dropped, each run of white space (JavaScript's `\s`) and
control characters (U+0000 to U+001F, U+007F) becomes one space, and both ends
are trimmed. So a character the cut goes through is left out whole. A name
over its limit is refused, not cut, except a one-off trip's in
`/api/me/once`, which is cut at 60. A name with nothing left is refused, there
too; one saved before is named by its place's code as the profile is read, as
the next save would be refused with it (`salvageProfile`). A profile saved with half a pair in it is
repaired as it is read (`fromStored`), whichever route sends it and in the copy
a join keeps, since Swift can't decode one at all.
The clients that check whether a save landed compare names by the same rule:
the website's `asKept`, the Mac's `ProfileLists`, the iPhone's
`ProfileDoc.asKept`, Android's `isSaved`.
Android also drops the halves from any profile it is given (`ProfileDoc`), as
one still in memory from before the server did would be sent with a "?" there,
and from every text it shortens itself before sending it (`String.cut`: a
place's name, a report's or a feedback note, a link's label, the phone's name
and a crash's message).

**The website reads the profile once before it says "Not saved"**
(`savedAfterAll` in `account/profile.js`), when the server may have made the
save without saying so: no reply, a reply it can't read, or any 5xx. If the
profile holds what was sent (`holds`: classes and trips in any order, names
tidied by the rule below, one-off trips of earlier days left out, and the
home's residence as the server keeps it for those stops, worked out from
the campus list when the page has it, so stops chosen by hand that the
server names a residence for still count),
it is saved. If not, or if the read fails, it is "Not saved", with the
save's reason. The save is never sent again; the page keeps the copy it
read, with its `ETag`. The read goes even when a 503's `Retry-After` has
quieted everything else, or it could never follow one. Any 4xx is a refusal
and gets no read. A browser says the same thing of a request that never left
and of one whose reply was lost, so the only one known not to have left is
one that got no reply at all while the browser said it was offline. The page
has no way to tell which account it is: if another tab has signed in as
someone else, the read, like the one after a 412, brings that account's
profile into this page.

A stored profile is at most 16 KB (`PROFILE_LIMITS.bytes`, 16,384 bytes of
the JSON as it is written, for every account). Every write goes through one
check (`profileText` in accounts.ts), in the Worker, so it costs no database
statement. Past it nothing is written and the reply is 413, with words that say
what to do: `PUT /api/me/profile`, `/api/me/once`, `/api/me/import` and
`/api/auth/app/merge`. 413 because the clients act on no code but 412 (read
again and redo), 401, and 429 or 5xx (try later): any other says "Not saved",
with the server's words, and the screen goes back to what is stored. Not 400:
the Mac app takes a 400 from the merge as done. A sign-in is never refused for
it: a device's setup too big to move stays on its own account, and an app
asks which to keep. 100 imported classes with 13 teaching weeks
each and a link of 15 modules come to 14.4 KB; the largest real profile was
2,807 bytes (65 profiles, December 2026).

The calendar keeps itself up to date without a deploy
([src/timetable/calendarsync.ts](../apps/api/src/timetable/calendarsync.ts)). `data/calendar.json` is
bundled at deploy time, and the scrape workflow refreshes it weekly, but a
bundled file only changes when someone deploys. So the cron also fetches the
same two sources once a week. The copy must pass checks:
- dates are real (2026-02-30 is refused), and every semester starts on a
  Monday inside its own academic year (two years in a row, 1 July of its
  first year to 31 July of its second);
- there are terms 1 to 4 and at least 4 semesters and 5 holidays;
- holiday names are plain letters, digits, spaces and ordinary punctuation,
  under 80 characters.

It is also compared with what's answered now (KV merged with the bundled
copy): a known semester moved by more than 3 days, or more than 3 future
holidays dropped at once, is refused and the old calendar kept. To accept a
real move, deploy a corrected `calendar.json`; being newer, it wins.

A copy that passes is merged over what's known and kept in KV
(`calendar:data`). Merging adds, except that a future holiday the newer copy
covers and no longer lists is removed, so one added upstream by mistake
doesn't stay. After a failure the cron tries again the next day, and the
error is in the Worker's logs as `cron calendar`. A failed KV read of the
kept copy fails the refresh too, since writing over it as if nothing were
kept would drop the years merged before.

Every request, and each wake of the Trip object, reads that copy at most every 10 minutes
per instance (a request behind its answer, once the instance has a copy under
6 hours old; on a new one, by the copy in D1 when that is on and under 45 minutes old)
and merges it with the bundled one; the newer wins where they
differ. A year a source drops is kept from the copy before, and a broken reply is
not merged.

`/api/health` says which is in use (`calendar.source`: `bundled` or `fetched`)
and how far it goes. The "calendar runs out soon" email only comes when even
the fetched copy is within 45 days of its end, that is when NUSMods doesn't
list the next academic year yet. The end is three weeks past the last
semester's exams, but never into the week the next academic year's first
semester would start (52 weeks after the last one), which Special Term II
ends a week before (a semester runs 17 weeks to its exams' end, a special
term 6, with no recess). Past the end, imported classes count every week
(failing open: a guessed class beats a timetable that goes blank because
nobody redeployed), except a timetable for a semester the data says has ended; a lesson
with its own dates keeps to them. A sem-1 link pasted then is read as the new
year's, with the old one to fall back on (`termsForImport`).

## Accounts

Sign-up is open; addresses on the `blocklist` table are refused. The account
page at `/account` signs in with an emailed code (or the link in the same
email) and stores one profile per user in D1: timetable, home stops, gap threshold and
favourites. A saved profile that no longer validates as a whole (a stop
dropped by the weekly scrape, say) is read back part by part
(`salvageProfile` in `accounts/profiles.ts`): whatever still holds is kept, so the next save
doesn't write defaults over the day's hours, usual times or one-off trips.
Request bodies are read with a hard cap as they arrive (`readCapped`, 64 KB
for JSON), whether or not they declare a length. Apps hold a device token (`Authorization: Bearer`), which they
get one of three ways:

- **`POST /api/auth/anon`** on first launch: an account with no email
  (`users.email` is NULL), so the app is useful before any sign-in. Limited
  per IP (`RL_ANON_IP`, 60 a minute) and for everyone (`RL_ANON`, 300 a minute;
  like every limiter here it is counted in each Cloudflare location, and
  only roughly, so "everyone" is everyone that location serves);
  the per-IP limit is its own, six times the one that holds guessing
  (`RL_AUTH`, 10), so a lecture theatre behind one address can all start. The
  cron deletes anonymous accounts unused for 60 days (`users.last_seen`). The reply also has what
  setup needs, so nothing more is asked for: `me` and `profile`, made by the
  functions behind `GET /api/me` and `GET /api/me/profile` (`meReply`,
  `profileReply`), and `profileVersion`, that route's `ETag` (`"0"`), for the
  first save's `If-Match`. A new account has nothing saved, so this costs no
  database trip. `POST /api/auth/anon/web` sends the same beside its cookie.
  `POST /api/auth/code` does too, with the account's own setup, read in the
  batch that signs it in (`signedInSetup`); one that can't be read is left out,
  since the code is spent and the cookie has to arrive. So the sixth digit goes
  straight from the sign-in page to `/app/`: the page keeps the account's clock
  on the device and leaves. Someone new, or not on the way to the app, has the
  page loaded again instead.
- **Old rows go in slices** ([src/ops/sweeps.ts](../apps/api/src/ops/sweeps.ts)).
  Cloudflare documents that one statement changing hundreds of thousands of
  rows, or hundreds of MB, exceeds D1's limits, and a flood of new accounts
  leaves that much to expire on one day. So each delete is a cron step of its
  own, at most 10 slices a run (`SLICES`), and the next run carries on. One that
  is refused or fails is counted on the dashboard as `clean-up: <its name>` and stops
  no other. "Whole day" below is one day's flood at the limits; accounts from
  earlier days can add to it, since nothing limits all accounts together.

  | Rows | Whole day's flood | Slice |
  | --- | --- | --- |
  | `magic_links` | 1,800: 60 emails a minute (the `known` and `new` shares, `RL_MAIL`), gone in 15 to 30 minutes | 1,000 |
  | `login_requests` | 1,800: 60 emails a minute (`app` and `app-known`), gone the same way | 1,000 |
  | `pair_codes` | 432,000: one an account, 300 accounts a minute (`RL_ANON`) | 5,000 |
  | `trip_days` | 432,000 of up to 40 KB, one an account | 1,000 |
  | `signin_mail` | a flood adds none: one row a share and UTC day, kept for today and yesterday | 1,000 |
  | `wrong_codes` | 87,001: one an address emailed a code (`known` and `app-known`, 30 a minute each; `new` and `app`, 300 a day each) and one for guesses with none waiting. All go at the end of the UTC day | 5,000 |
  | `inbox_mail` | 87,000, one an email asked for that its share let through, by the same limits; about 4,200 at once, as each is kept an hour | 5,000 |
  | `form_asks` | a flood adds none: one a minute, 21 at most | 1,000 |
  | `sessions`, web | 432,000, one a browser account | 1,000 |
  | `sessions`, device | 129,900 of up to 13.6 KB, about 1.8 GB: 60 pairings (`RL_PAIR`) and 30 app sign-ins (`app-known`) a minute, and 300 more (`app`) | 1,000 |
  | `trip_outcomes` | 13.8 million: 32 an account (`MAX_DAY_OUTCOMES`) | 5,000 |
  | `feedback` | 864,000 of up to 20 KB: 10 a day (`FEEDBACK_LIMITS.perDay`) from 86,400 accounts with an email | 1,000 |
  | `crowd_seen` | a flood adds none: one row a bus, stop and half-hour, as NUS lists them | 5,000 |

  The first eight go every run. The rest go once a Singapore day, since each
  reads its whole table (0.11 s for 2 million sessions on a Mac). KV
  `housekeeping:day` holds the day alone once all are done, or the day and the
  names of those done so far, so one with a backlog goes on every run while the
  others rest. A sign-in deletes no old row itself. Everything here and the unused accounts below share one limit:
  no slice starts later than 5 minutes into the run (`SWEEP_BUDGET_MS`).
  Measured in workerd on a Mac with the largest rows each can hold: at most
  1.4 s a slice, 8 s for all 10, and 1.3 s of CPU with the database's own.
- **Unused accounts go in slices** (`deleteIdleAccounts`, the cron's last step
  before its heartbeat), because Cloudflare documents that one statement
  changing hundreds of thousands of rows exceeds D1's limits. Each run of the 15-minute cron deletes up to
  9 slices of 500 (`IDLE_SWEEP`), oldest first, and stops at the first slice
  that isn't full; the next run carries on, with nothing to remember, since
  what is left is still unused. That is 300 accounts a minute, as many as
  `RL_ANON` lets in through one Cloudflare location. With none to delete it costs one lookup in
  `users_anon_idle`. A slice is one statement, so an account goes with all its
  rows (`ON DELETE CASCADE`) or not at all, and one used again in the meantime
  stays. After each slice the Trip objects of its accounts are cleared, 20 at
  once. A run cut between the two leaves at most 500 uncleared: such an object
  finds no account, sends nothing, and empties itself at midnight as every
  Trip object does. The accounts go first because a cleared object takes no
  trips until midnight, which would lose the day of someone who came back in
  between. The 5 minutes keep Trip objects that don't answer from holding the
  cron past its 15. An account's trip outcomes are gone by then: they go from
  35 days, at up to 50,000 a run, so 25 days clear more than the 47 million
  that would fill the database. Measured in workerd on a
  Mac: 4 to 80 ms a slice of accounts with one session each, 0.4 to 1.3 s with
  every store full (about 58 MB); D1's limit is 30 s. The Worker's own share of
  the CPU for a full run was at most 1.2 s, of the 5 it has (`limits.cpuMs`),
  and it makes about 4,500 of the 10,000 calls below. The cron clears each Trip
  object with one try, for the reason above; a person deleting their account
  gets two, so that their trips go at once and not at midnight.
- **One run of the cron may make 10,000 calls**, and past that Cloudflare
  refuses every one, the heartbeat too, which would report a working cron as
  dead. It counts each `fetch`, KV, R2 and D1 call (a batch is one), the edge
  cache's, and the first attempt of each call to a Durable Object, not the
  runtime's own retries ([limits](https://developers.cloudflare.com/workers/platform/limits/#subrequests),
  [retries](https://developers.cloudflare.com/durable-objects/best-practices/automatic-retries/),
  read on 25 December 2026). `runCron` counts them as they are made
  (`RequestTiming.sent`) and `keepingBack` refuses one that would use up what
  later work needs (`CALLS_KEPT`), with an `OutOfCalls` that the push code never
  takes for Apple or Google being down: everything leaves 100 for the heartbeat, and
  the term reminder's pushes, the one part with no limit of its own (a person
  can have any number of phones), leave 500 for what follows them, whose steps
  take 266 at most. A person the run can't finish waits for the next one. What
  can wait goes last and starts only what it has calls for (`callsLeft`): a
  slice of unused accounts needs 501, so none goes without its Trip objects
  being cleared. The worst run with one phone each, 800 people's trips to arm
  and 800 to remind, every kind of old row past its 10 slices, 4,500 unused
  accounts and a flood of sign-in emails to tell of, makes 7,875 calls, whether
  or not the Trip objects answer; the daily scores of arrival times would add
  about 200.
  The 266 is `RequestTiming.sent` after each step run alone at its worst
  (`cron-calls.test.js`): 4 for usage, 4 for settings, 60 for a day's scores
  and 146 for the arrival model, when yesterday is the only day recorded, and
  52 for the daily clean-up, when every part ends on its tenth slice.
  The count leaves three things out. Analytics Engine's rows: Cloudflare
  doesn't say whether they count, and takes 250 a run at most. The hops of a
  redirect, which do count: about 20 fetches a run could meet one, and web
  pushes follow none. And a D1 batch's statements beyond the first, if those
  count, which the docs don't say either: 4, in usage and settings. The 100 and
  the 500 cover them. A run filled by reminders ends at 9,766, too near the end
  to start a slice of accounts, which leaves 234. Whatever else a run does, it stops
  at 9,900, and the last 100 hold the hops, those 4 and a row for each step that
  failed. The one large lot of rows, usage and settings, goes once a day in
  the first run after midnight, ten hours before reminders may start, when a run
  makes under 6,000 calls.
- **Sign-in approved from the email** ([src/accounts/applogin.ts](../apps/api/src/accounts/applogin.ts),
  modelled on RFC 8628). `POST /api/auth/app/start {email, name}` returns
  `{request, poll, match, expires}` and emails a 6-digit code (in the subject
  too: filters hold back link-only mail) and a link. The code is digits from
  2 to 9 (`newEmailCode`), the web's sign-in email's too: with letters in it,
  an iPhone's keyboard offered a code from the email that didn't work (October
  2026). Nor does the email have any other number near it: it names the device
  without its model number (`mailDevice`). Clients still take the pairing
  code's letters. Typed into the app,
  `POST /api/auth/app/code {request, poll, code}` answers with the token; five
  wrong codes kill the request. Since a new code can be asked for every
  minute, ten an hour, an address also gets `WRONG_CODES_PER_DAY` (20) wrong
  codes a UTC day across all its codes, the web's too (D1 `wrong_codes`,
  migration 0023): then no code works until the next day, and the link still
  does. Nobody is told that this is why: the answer is any wrong code's.
  Uncapped, 1,200 guesses a day at 8⁶ codes would be 1 in 220; capped, 1 in
  13,000. Reading mail on another device, the link's
  page (`GET /auth/approve?r=`) asks for the number the app shows
  (`match`): typed right, it approves; a wrong one or "This wasn't me" kills
  it. Typed rather than picked from a few, so someone tapping whatever is
  offered lets a stranger in 1 time in 90, not 1 in 3; and "This wasn't me"
  stops app sign-ins to the address for 6 hours (`held:` in KV,
  `LOGIN_TTL.heldMs`), so a stranger can't keep asking until a guess lands.
  App sign-in emails have shares of their own (`app` and `app-known`, below), so
  using them up leaves the website's sign-in working.
  That page, like the Worker's other small pages (`page()` in me.ts), is
  laid out as the account page's sign-in is, with account.css: the
  livery under the header, the words, and from 900px the form beside
  them. The Android app takes the code in six boxes,
  one field underneath: a paste spreads over them, keeping only the code
  from around it (`codeEdit`, SignInCode.kt).
  The app polls `POST /api/auth/app/poll {request, poll}` every 3 s and gets
  `{status: 'approved', token, email, outcome}` once. The poll secret, the link
  and the code are all different, so the app that starts a request can't confirm it. Sent
  with the anonymous token, the device's account is kept (`added-email`) or
  folded into the email's account: dropped if it had no setup (`signed-in`),
  moved if the account had none (`moved-setup`), otherwise the app asks and
  calls `POST /api/auth/app/merge {anon, keep: 'account'|'device'}` (`choose`).
  The merge is one D1 batch: the kept setup and the anonymous account's
  removal land together or not at all, and only while that account and the
  session asking are both there. So the first answer to land settles it, also
  against one the user gave up on that lands later (`join.test.js`). The session
  notes which it was (`sessions.joined`, migration 0026: the answer and a hash of
  the old token), so the same answer sent again gets its 200, when a lost reply
  would otherwise leave an iPhone or an Android phone at the question. The other
  answer, or a caller without both tokens, gets the 400.
  Works on every client, including the Mac, which can't take universal
  links without a paid Apple team.
- **A pairing code** from `/api/me/pair-code`, made on the account page or in a
  signed-in app, redeemed with `POST /api/pair`. Any account can make one, an
  anonymous one too: that's how the iPhone signs in its watch. It works once,
  for 10 minutes, and a new code replaces the account's last. Making one
  deletes that account's codes and no others: a flood leaves hundreds of
  thousands of expired ones, which the cron clears and one request can't. `POST
  /api/pair/check` names the code's account by its masked address, or, for
  one without an email, says so (`anonymous: true`) in words the apps show
  in its place. Only the watch app (`ios-watch/<version>`) can check or
  redeem an anonymous account's code; to anything else it's a wrong code.
  With no address to show, nothing else would warn that a code sent as a
  link pairs your phone to a stranger's account. A guess is tried against every
  live code at once, so besides the per-IP limit (`RL_AUTH`, shared by
  `/api/pair` and `/api/pair/check`) there's one ceiling for everyone (`RL_PAIR`,
  60 a minute): an attacker with an IPv6 range can't spread guesses over
  thousands of addresses.

While a code is on screen, the website and the Mac say when it has been
used ("Paired", "Pixel 9 added") by reading the devices list again and
comparing it with the list read as the code was made: the website by how
many devices there are, the Mac by which. The Mac reads the list before
every code, since the one it holds may be older than a device that joined
another way. When that read fails, it makes no code and says why: with no
list to compare with, a device that paired before the next good read would
be listed but never announced.

A device added with a pairing code emails the account's owner: it's the one
way in that doesn't go through the inbox, and it's what lets a signed-in app
make codes (`/api/me/pair-code`). An anonymous account has no inbox, so
nothing is sent; the new device shows in its devices list, which every
device of the account can read. With no email to prove who owns the
account, the device that started it does: a device joined by code is
marked (`sessions.paired`, migration 0018; `SessionInfo.paired`) and can't
delete the account, give it an email, fold it into another
(`/api/auth/app/merge`), make codes or remove devices. The starting device
removes a paired one (`DELETE /api/me/devices/<id>`), so a lost watch is
cut off without deleting the account, and a watch can't cut off the phone
and keep it; a paired device signs only itself out. A paired device that
signs in with an email gets that account on its own and leaves this one
as it is. Adding an email to an anonymous account
signs all its devices out but the one adding it (`addEmailTo`), and signing
in to another account deletes it with them, so a paired watch is paired
again afterwards. The same batch ends everything else made on the account
before that opens it: its pairing code, and an app sign-in to that email
confirmed but not collected. Whoever held the account without an email keeps
no way in. Making a pairing code checks for the session again in the
statement that writes it (`SIGNED_IN`), so a request already under way can't
leave one behind. Its API keys stay: a key opens only the keyed routes, whose
answers are the same for every caller, and nothing of the account's. An app sign-in still waiting for its code stays: only
the inbox can finish it. Signing in from the email sends nothing more
(the owner has just used the inbox), and neither does removing a device
(`DELETE /api/me/devices/<id>`), which exposes nothing. API keys and signing out everywhere
stay on the account page; so does deleting an account, except an anonymous
one, which has no page and is deleted from its app. Deleting one with an email
also deletes the hashes of its address; the privacy pages say what those are and
how long they stay. Every place outside `users` that keeps an address, in any
form (a new one goes here, in `deleteAccount` and on the privacy pages):

| Where | Form | Kept | Goes with the account |
| --- | --- | --- | --- |
| `magic_links` | as typed | until used, or 15 minutes and the next sweep | yes |
| `login_requests` | as typed | 15 minutes and the next sweep | yes |
| `inbox_mail` | hash of the inbox and hash of the address | an hour and the next sweep | yes, by inbox |
| `wrong_codes` | hash of the address | until 00:00 UTC and the next sweep | yes |
| KV `held:` | hash of the inbox | 6 hours after "This wasn't me" | yes (`forgetHold`: tried again behind the reply if KV refuses, a second and a half later as KV takes one write a second for a key; a second refusal is logged, and the hold then ends by itself. The second try also takes a new hold made for that inbox in between, which is accepted) |
| `feedback.reply_to` | as typed; nothing has written it since a day in October 2026 | a year, with its report | yes |
| `blocklist` | as asked | until taken off by hand | no, so that it still gets no email |

The sweep runs every 15 minutes. A row for another spelling of the inbox
(`name+x@`) goes by its own time, except in `inbox_mail` and KV, which go by
inbox. A report's note can hold whatever its writer typed.

Apps send `x-terminus-client: <platform>[-<flavour>]/<version>` (for example
`android/1.4.0`, `ios/3.0.0`; the platforms are `android`, `mac` and `ios`),
stored per session for the dashboard. Without it, the routes that make a
device's session (`/api/auth/anon`, the app sign-in, `/api/pair`) take a
`platform` named in the body; otherwise the platform is guessed from the
User-Agent, which counts any CFNetwork client as the Mac: the iPhone app
always sends the header. Feedback and reports (`POST /api/me/feedback`)
name their own `platform`: those three, or `web`. The Apple Watch app is an
iPhone flavour (`ios-watch/<version>`), so its platform is `ios`;
`GET /api/me/devices` marks it `watch: true` from the stored header, and
the devices lists show a watch. `platform` stays `ios` there, so an app
that doesn't know `watch` shows it as an iPhone, as it always has.

**Oldest app still served.** KV `config:minClient` holds the oldest version
served per platform, as JSON: `{"android":"2.6.0","mac":"2.6.0"}`. A missing
key, a missing platform or JSON that won't parse means no minimum. Each
isolate in use reads it once a minute (`TTL.versionMemoMs`), so a change is
live there within about six (KV's nearby copy lasts 5 minutes,
`TTL.minClientNearS`), with no deploy. An isolate that has been quiet for up to an hour
(`TTL.minClientHeldMs`) answers one request by the minimum it holds and
reads the new one behind it, so an old app may be served once more. With
`KV_COPIES` on, a new isolate goes by the copy in D1 until its own read of KV
is back, if that copy was checked under 4 minutes ago (`TTL.minClientCopyMs`):
at most 5 minutes behind KV with the minute the copier's read can be old, as
far as KV's nearby copy can be. Older, missing or unreadable, and it waits for
KV. On the routes an
app reaches with its token (the bus answers, and `/api/me/*` once signed in), a
request whose `x-terminus-client` names that platform with an older version
gets HTTP 426 and `{"error": "Update terminus to keep using it.", "update":
true}` (the error in Chinese for `zh`). Versions compare by number, and a
pre-release comes before its release: `2.6.0-beta.3` is older than `2.6.0`.
A request without the header (the website, API keys), or with a version that
can't be read, is never refused. Sign-in, pairing and signing out answer
before the check, and an outdated app may still `DELETE /api/me/push` and
`DELETE /api/me`, so it can stop its pushes or delete its account. The apps
take a 426 as "update required": they stop polling, hold back for half
an hour before asking again, and offer the update (Play or the website on Android, Sparkle on the Mac).

```bash
pnpm exec cf kv keys put config:minClient --namespace-id <KV id in cloudflare.config.ts> --body '{"android":"2.6.0","mac":"2.6.0"}'
```

- `GET /api/me/next` is the widget's one call. It picks the destination from the
  timetable (see `nextTripFor` in [src/timetable/profile.ts](../apps/api/src/timetable/profile.ts)) or from
  `?place=`/`?to=`, and returns the usual answer plus `dest` and `places`.
  A `place` or `to` that names nothing it knows is ignored: the answer is
  the timetable's.
- `GET /api/me/nearby` lists departures at up to three stops near you, plus the
  nearest one's opposite stop when it isn't among them (so up to
  four; in a residence or a building, its own stops with the walk by the
  paths, as `/api/me/next` takes them), each with
  its service's colour (`color`, as on the buses and the map). Each row
  (as on `/api/arrivals`; see "Board rows") has the next bus in `etaS` and the ones after it
  the feed knows in `later`, each with its own quality. Each bus has `at`,
  its clock time to the minute (`nearbyRow`). Nearby shows them as a
  board, a column each for the next three buses, in minutes, the next one
  large. It doesn't weigh the walk to the stop: every
  bus is shown as it comes, whoever is asking. The
  shuttle feed gives two a service, so the third is the service's next
  estimate, a headway after the second (`departures.ts`, `nearbyRow`,
  `NEARBY_LATER`), `scheduled` and shown with "~", never past the
  service's last bus or for a public bus. With its hours unknown it is
  guessed all the same, as every estimate is, up to a day ahead. Each stop has
  `via` too: the places most of its buses pass first (each row's first
  two, the most shared first, up to three), and `viaText` ("to UTown,
  Science, Kent Ridge MRT"), the heading the widget puts over each side
  of the road.
- The profile's `pinnedStops` are the stops pinned to the Stops tab, in the
  user's order (its home shows them all, each with its first three rows; the
  star on a stop's board or its Nearby sign pins it): up to 8, each a shuttle stop or a public stop of its own
  (LTA's code), repeats dropped. A pinned stop gone from a new scrape is
  dropped on read, with the other pins kept.
- The profile comes with `limits` wherever it's sent (GET and PUT
  `/api/me/profile`, the import, the merge): the most pinned stops (8), places
  (12) and home stops (3), the longest class and favourite names (60, 24),
  the home walk's range (0 to 30 minutes) and the list sizes, all from
  `PROFILE_LIMITS`, the numbers `parseProfile` enforces. The apps size their
  fields and pickers from it instead of keeping copies; sent back with the
  profile, it's ignored.
- On a day with no classes (or none left), `/api/me/next` says so (`mode: free`)
  with the next class, and no bus: a bus you have no reason to take reads
  like advice. Departures near you are `/api/me/nearby`.

### The trip engine

`/api/me/next` also says where today's trip is, the same on every device:
`card.phase` is `idle`, `due` (5 min before the leave-by), `heading`,
`waiting` (at the boarding stop), `riding`, `missed` or `arrived`. The
phase comes from the answer and the day's signals: `POST /api/me/signal` with
`boarded`, `missed`, `skipped`, `left`, `arrived`, `location`, `reset`,
`away` or `back`, for the trip in progress or the `trip` key a card action or `/api/me/day`
names. Clients show `card.actions` as buttons and never decide them.
A `boarded` that comes again while its ride is on keeps the record it has
(`applySignal`), so an app or a network that sends one tap twice loses nothing.

[src/answer/phase.ts](../apps/api/src/answer/phase.ts) decides it:
`tripPhase` runs the rules (`phaseAt`, in order, the first that holds
wins) and gives the verdict the planner words, and the moment the phase
next changes by itself (`changesAt` on the trip). Every rule compares the
time only through its `Clock`, which notes each moment it's asked about,
so a transition's time is declared with its condition: the next change is
the first noted moment at which the same rules say something else (the
trip, its phase, or whether the bus has gone). The time goes forward; the
answer, the feed and where the request is stay as they are now. So a
request with a location counts the moments only a location makes a change
(waiting at the stop from `WAIT_EARLY_MS` before the leave-by, still at the
change stop after the second bus left) in the card's `nextChangeAt`. The
Trip object has no location, so it wakes at `wakesAt`: the same rules from
nowhere, on what the request planned and read. A phone at the stop is
`waiting` until its bus goes, but the object still owes the phones "due"
and "Leave now", and never wakes for a moment only a location sees. The
object plans from where the timetable puts you, so its leave-by can be
earlier than a phone's by the stop: a request that saves a plan made from
its location has the object wake at once, to work out its own. Feed reads
for the bus you're on come through `Lookups`, asked only when a rule needs
them; later moments reuse what was read now and take anything not read as
the plan's times, so working out the next change costs no feed call.

The signals live in a Durable Object per user (`Trip` in
[src/push/tripdo.ts](../apps/api/src/push/tripdo.ts), reached through
[src/answer/trip.ts](../apps/api/src/answer/trip.ts), bound as `TRIPS`, keyed by user id, created
in Asia with `locationHint: 'apac'`). It's
only touched on a day with classes and keeps only that day: its signals
(`DayRecord.trips`), the bus each trip's plan is for (`plans`), the wake
pending for push (`watch`), and push's own bookkeeping (who to push to,
the wake owed, what was last pushed). A location is never kept: it's
reduced to what it means, arrived. An alarm deletes everything at the
next Singapore midnight. A request reads
the day once and sends everything it changes in one `POST /update`
(`updateTrip`): a signal, or a reached trip, a plan and
a watch.

Routes change the day first, then answer through the rider's answer
([src/answer/rider.ts](../apps/api/src/answer/rider.ts)), which decides
what each kind of caller saves and who is nudged. A **request** is
logged, saves everything the answer changes (arrived, the plan, a watch)
in `waitUntil` after the response, and, for a tap (a signal, a step,
"Not on campus"), nudges every device but the one that asked. A **wake**
(the Trip object's) isn't logged and keeps only the plans, through the
object's own save; it nudges every device. A **reword** (the
same answer in another language or clock, for an iPhone) saves nothing.
The nudge is built from the card in that one place; the wake adds only
what it alone knows (urgent, Live Activity starts, its language). A
signal's change to the day is one pure function (`applySignal` in
`src/answer/signal.ts`, apart from trip.ts's storage): from the answer planned before it (not logged), the day and a
plate lookup, the trip's new record and its outcome. The route saves the
record, then the outcome in D1, and only then answers. The outcome goes in
the same D1 batch as the trip choices the answer reads, ahead of them
(`prefsAfter`), so they include it.

The object writes only what changed and sets its alarm only when
the time moves. Each trip has a revision in the day (`revs`, `tripRev`),
moved on by every write to its plan, step or signal. A plan comes with the
revision it was worked out from (`basis`), and the object drops a plan
whose trip has changed since, or that comes with none: a step or signal from another device while
the request waited for the feed stays. A wake saves its plans the same way,
then compares each trip's stored revision with the one it expects; when the
trip moved on, it pushes nothing from that card and wakes again
`MIN_WAKE_GAP_MS` later, from the new day. The tap that moved it on has
already nudged the other devices, and notes that card as pushed in the
same object (`pushed`, except time to go or a missed bus, which the wake
pushes loudly), so that wake doesn't push it again. Deleting an account empties it at once (`clearTrip`, tried
twice), and so does signing an anonymous account into another one, or the
cron deleting an idle one (tried once). An emptied object keeps only a `gone` mark until
midnight and refuses every write, so a `/api/me/next` already under way when
the account went can't store its trip again.

The object copies its record to a row in D1
([src/answer/triprow.ts](../apps/api/src/answer/triprow.ts), `trip_days`, one
an account; ADR 0032), as D1 is always awake and an idle object takes about
250 ms to wake (seen on the beta, 23 December 2026). The object stays the only
one that changes a day. It keeps the record and a rising `rev` in one storage
write, marked `owed`, then sends the row: one write at a time, always the
latest record, and the newest date, then the highest `rev`, wins, so a write
that lands late never puts an older one back. A write that fails or takes over
1 s is tried again after 1, 4 and 15 s while the object is in memory, and at its
next contact or wake after that. A failed read of the object's own storage
fails that one write, not the ones after it. With `TRIP_ROWS` off it never sets
an alarm for a row. With it on, nothing else would ask the object, so a failed
write also books a wake 5 minutes on (`rowAt`), again after each failure until
the row is written or midnight: that wake only sends the row and calls no feed.
An arrival is saved after the card's reply, so it is the change that needs this.
With `TRIP_ROWS` on a wake sends the row before it pushes, as the phone it wakes
asks for the card; with it off the push goes first. The row goes with the
record at midnight, with the account (`ON DELETE CASCADE`; nothing is written
for an account that has gone), and any left behind at the cron's next run.

With `TRIP_ROWS` on, `/api/me/next`, `/api/me/day`, `/api/me/once` and the
`location` signal read that row in the session's query, joined on the session's
own user and today's date, and don't ask the object (`knownDay`). The other
signals change the object, so they still ask it first: its wake then overlaps
the reads after it (waking it later made "I've left" 160 ms slower in a model
with the beta's delays). With no row for today they
ask it, then save what it said, "nothing" included, as `rev` 0, which any row
of the object's own beats: so only the first card of a day waits. A tap (a
signal, a step, "Not on campus") changes the object and, while the answer is
worked out, asks it whether the row is written (`POST /rowed`,
`dayRowCurrent`). It is answered, and other devices are told, only then, so the
next card anywhere has it. When the object can't write the row, the Worker
marks it unknown (`null`, at the `rev` the object couldn't write, so an older
write that lands late can't undo it) and cards ask the object until it writes
that `rev` or a later one. When the object doesn't say (no answer in 3 s), the
mark is at the Worker's own time, which no `rev` the object has used beats,
though the row may well have been written. So a card that asked the object,
got a day and found its `rev` 0 copy refused asks the object, after replying,
to send the row again under a new `rev` (`POST /rowed` with `again`): the card
after that reads the row. When the mark can't be written either the tap fails,
as it does when the object can't be reached, though the object has kept it: cards can show the day from before the
tap until the row is written, 5 minutes on at the latest once D1 answers, or the
tap is repeated. What a card saves after its reply (the plan, a watch) reaches the row
a little after it reaches the object: a card read in between works its plan out
again, and the object refuses that copy by its revision. The export reads the
object.

A trip that changes buses goes `riding` (the first bus, its ride ending at
the change), `waiting` (at the change stop, `phaseText` "Change buses",
the second bus as the leave-by to catch), then `riding` again on the
second, with no phase of its own, so an app that knows nothing of changes
still shows each part right. The plan and the `boarded` record are the
first bus with the second in `change` (`Plan.change`); phase.ts
says which part you're on, from the clock, and from the feed while it still
has the first bus on its way to the change. Off the first bus, the second
bus's time is read from the feed at the change stop, and that time decides
when it has left: a bus still due there keeps you at the change. The same
bus only (within `SAME_BUS_MS`), so a later one never keeps the trip
waiting; but a guessed time (`estimated`) stands for the first bus within a
headway of it, and with nothing in the feed it's taken to have left only a
headway after the guess (`secondLeavesMs`). Boarding a later first bus that
gets to the change after the planned second bus makes the second a guess
from when you get there (`laterChange`). Still at the
change stop `ASSUME_MS` after the second bus left: missed, and the answer
is the next way there from where you are. The Trip object wakes at the
change and once the second bus has gone (`changesAt`).

### One plan, and push

- **One plan, everywhere** ([src/answer/plan.ts](../apps/api/src/answer/plan.ts)). The Worker saves the bus a trip is for in the
  day's record (`DayRecord.plans`): from the moment the trip is due, or
  earlier when it was planned from the phone's location (`Plan.located`).
  Every device then says that bus (the card, the notifications, Today in
  `/api/me/day`). A device without a location
  (the widget, the background refresh, the Mac, the web) shows the phone's
  plan rather than one of its own from where the timetable puts you; a
  located answer replaces it. The same service from the same stop within
  three minutes is the same bus (live times move a little each answer), so
  it isn't saved again, unless its time was an estimate and is now live.
  For a class whose plan was made from the phone's location, from 15
  minutes before its leave-by (at the stop, and the heads-up), the bus you
  were told stays the plan while it still gets you there on time, even if a
  fresh answer would prefer another; only one that would now make you late
  gives way, or one whose stop the phone is now too far from to reach
  before its bus has gone (the straight line with the stop's detour, and
  `WALK.dwellS`): a plan made from one stray fix a kilometre off. The plan freezes at its leave-by, or when its bus
  leaves if that comes first: after that the answer would name later buses
  (and, from a moving bus, other stops), but the trip, the card and the ride
  stay about this one, until a miss, when the card shows the next way there.
  A plan made without a location (a wake, the widget, a one-off added from
  an app that sent none) is only where the timetable puts you: a located
  answer replaces it past its leave-by too, until its bus leaves or while
  the phone is at its stop. Where the located answer is a walk, the plan is
  deleted (`plans: { key: null }`), so Today doesn't keep its bus. The
  card's `title` names the kept plan's bus, as the journey, the button and
  Today do.
- **Earlier bus, Later bus** ([src/answer/step.ts](../apps/api/src/answer/step.ts), ADR 0013). Before you
  set off on a trip by bus (a class, home, a favourite, a stop or room),
  `card.step` offers the bus before and after the one shown. Every bus that
  gets you there comes from `departures()` in leave.ts: each service from
  each stop, its departures from `departures.ts`, a trip that changes
  buses by its first bus. With no leave-by of its own, the bus shown is
  found among them by which departure it is (the live bus's plate, or the
  nth estimate after its anchor), not by time: an estimate's card time is
  the middle of its window, the step's its start. They're ordered by when you'd leave, and a step
  keeps the arrival moving the same way. "Later" stops at the last bus
  that gets a class's room no more than `STEP.lateMaxS` (20 min) late, or
  on any other trip one leaving at most `STEP.laterMaxS` (an hour) after the
  best; "Earlier" at the first bus you can still catch. POST /api/me/step
  keeps the choice in the day's record (`DayRecord.steps`, by trip key;
  `place:<key>` and `to:<code>` for a favourite or a stop asked for) and
  drops the trip's plan, so the chosen bus becomes it and every device, the
  leave reminder and Today follow. With no live times the buses it steps
  between fall a headway apart from the chosen one, so it stays put as the
  clock moves; with none chosen, a class's windows end at its latest bus,
  as its leave-by's do, so the steps are the windows either side of its
  own. A class's buses are counted from a few hours before its latest
  bus, so one days ahead steps on its own day. When the feed no longer
  lists that bus, the next of the same
  service from the same stop; once it leaves before any bus of that
  service you can still catch (you didn't set off for it), the choice
  lapses and the trip is back on the best bus. Past the leave-by with
  nothing said, you may not have set off: "Later bus" stays while there's
  one ("Earlier bus" is always empty), and from a plan kept past its
  leave-by it's the answer's own bus, until the plan's bus leaves. The steps go once you say you've left, are
  at the stop or on the bus. A step is never to the bus already shown.
  `ENDS_EARLY_MIN` stays 30 for every class: a tutorial that lets out at
  :50 shows the trip home early, and "Later bus" is how to wait.
- **"At the stop"** means at the plan's boarding stop from 15 minutes before
  its leave-by (`WAIT_EARLY_MS`): not hours before at a stop you live by, and
  not at a stop you're riding past. The headline is then the bus ("D2 at
  9:41"), never "Leave by" or "Leave now".
- **Home since the last class.** Once a trip home after a class is over
  (seen home, or with no location its bus's arrival plus `HOME_GRACE_MS`,
  10 min: `DayState.homeBy`; the bus you said you caught, else the
  planned one), whatever comes next today
  starts from home, however short the gap (`homeAfter` in profile.ts), and
  Today keeps that trip home, done. A one-off added after you got home is
  planned from there, not from the class. With no bus planned for the trip
  home, `HOME_BY_MIN` after the class still says you're home.
- **The next trip isn't planned from a missed class.** One whose last record is `missed`
  isn't where the next trip is planned from (`DayState.missed`), on the card
  or in Today: without a location, from the class before or from home.
- **The card asks no questions.** It has none in it (the apps can still
  send `boarded`, `missed` and `arrived` signals). Three minutes
  after the departure, only a location says what happened:
  - at the boarding stop: `missed`, and the next way there;
  - on the bus (`seenOnBus` in trip.ts): within 60 m of its road between
    the boarding and alighting stops, and further from the boarding stop
    than a brisk walk (1.5 × `WALK.speedMs`) since it left plus a rough
    fix's error (`MAX_FIX_ACC_M`), along the road and in a straight line.
    Where the line passes the fix more than once (a road used both ways),
    none of those places may be within that walk. The phase is `riding`
    (`TripView.assumed`), and the plan is saved with `seen`, so devices
    without a location (the widget, the Mac, push) follow;
  - anything else, including no location or a rough one: unknown. The
    answer is the next way there, the phase `heading` (never `due`: you
    may be on board), and the card's line says only that the plan's bus
    has left ("The 09:06 has left · next D2 09:16"; `TripView.gone`).
    That is true whether you caught it or not, so nothing is asked. The
    card says so in `card.gone`, and its `phaseText` is "If you missed
    it, here's the next way there.", so the headline's "Leave in 2 min"
    for the next bus reads right on every client. Notifications never say
    "Leave now" then: Android's leave notification and live update and
    the web's push are titled with the line, quietly, and the Mac clears
    its "Leave now". The Trip object pushes (quietly) when `gone` changes,
    though the phase stays `heading`, so the phones update.

  A short ride may never be seen: by the time the bus is beyond a walk,
  you're nearly there, and the destination ends the trip. A location in
  your residence ends a trip home, and at the destination ends the trip
  (`reached`, recorded as `arrived` for every device). Nothing is recorded
  as an outcome for a seen ride. The `location` signal older Android apps
  still send is answered like `/api/me/next` from there and records nothing.
- **The ride from the feed.** Boarding records the plate of the bus due at
  the boarding stop within five minutes; while riding, the same plate in the
  alighting stop's arrivals gives the arrival (quality `live`). Without a
  plate, the arrival is an estimate, marked `~`. Once that arrival has
  passed with nothing saying you're there (you caught the bus after it, or
  it's late), the card never shows the past time: the next bus of the
  service due at your stop is the guess, marked `~`, or with nothing due
  only where to get off; ten minutes after the arrival (`RIDE_GRACE_MS`)
  you're taken to be there.
- **Outcomes** ([src/accounts/outcomes.ts](../apps/api/src/accounts/outcomes.ts), `trip_outcomes`, 35
  days): what was said (boarded, missed, arrived, from older apps' taps or
  the phone reaching the destination) and "Not going",
  with the day it happened (`at` is that day's start, never the moment:
  migration 0012);
  three misses of one class in 30 days suggest a bus earlier (`ArriveBy.oneEarlier`);
  three skips in a row offer to stop reminders (`card.remind: false`). Choices
  are `trip_prefs`; a turned-down suggestion waits 30 days.
- **Push** ([src/push/push.ts](../apps/api/src/push/push.ts), [src/push/tripdo.ts](../apps/api/src/push/tripdo.ts)).
  When push is set up (`pushEnabled`: `FCM_SERVICE_ACCOUNT` or
  `VAPID_PRIVATE_KEY` usable, or APNs's settings all there), a card served on a class day asks the
  Trip object to wake at the trip's `wakesAt` (phase.ts): only when its
  phase, `gone` or the trip itself changes (due, leave-by, the bus taken to
  have gone, the change of buses, the ride's end, the class's trip over,
  the last class ending for the trip home, and with no location, home by
  its bus's arrival and `HOME_GRACE_MS` or `HOME_BY_MIN` after the class,
  or the day resting first, when the planner drops the trip home),
  not at `staleAt`. A trip whose phase won't change again by itself (a long
  gap's way home once its bus has gone, there early for a class) wakes it
  when the plan moves on (`refreshAt`), for the next trip's "due". At each wake it works out the card
  again, nudges the user's devices (`sessions.push_token`) if the phase
  changed, and schedules the next wake; with no device taking
  push it stops. The day's `watch` is the wake pending, absent once it
  stops, and a card asks again only when none is pending or its own is
  sooner, by any amount (`needsWatch`), so a push is never late: the
  leave-by moves by seconds with each refresh, and a later one needs
  nothing, since the object plans its next wake afresh each time it wakes. A nudge is a data message, `{kind: 'card', phase}`, high
  priority for due and missed, reminders on or off (Android starts the live
  notification from them, which it may do from the background only for a
  high-priority message); the app fetches /api/me/next
  itself. A tap nudges the user's other devices at once. The object's single
  alarm is the sooner of the next wake and midnight (`deleteAt`).
  - A phase counts as pushed once a device got it (or none could be sent
    to); when every send failed, the next wake tries again. It's saved as
    soon as the send is done, so an alarm the platform runs again after a
    later failure doesn't push it twice. A wake
    reads its devices, the profile and the trip choices in one D1 batch
    (`loadWake`), so a late alarm isn't made later by reading them in turn. One that
    throws (D1, the feed) is tried again after 30 s, doubling up to 8 min.
    The wake owed is kept as `waking` until the wake is done, so an alarm
    the platform runs again still wakes.
  - The wake's last writes hold the object like a POST: an `/update` asking
    for a sooner wake, or a `/clear`, that came in meanwhile stands.
  - At the Worker's compatibility date `deleteAll()` leaves the alarm (from
    2026-02-24 it removes it too), so
    `/clear` and midnight delete it first; a SQLite object's `deleteAll()`
    inside its own alarm has failed without that.
  - A POST to the object runs under `blockConcurrencyWhile`: it reads the
    day, waits for its body and writes the day back, and two devices'
    changes at once would otherwise put back a copy from before the other.
    A day keeps at most `MAX_DAY_TRIPS` (32) trips, `STEP.maxTrips` (20)
    steps, and the newest `MAX_DAY_PLANS` (40) plans and `MAX_DAY_REVS` (64)
    counts of changes, so the record and its row in D1 stay under 42 KB.
  - A Live Activity's end, or a trip's end, that didn't go (APNs paused)
    fails the wake, so it's tried again rather than leaving a finished trip
    on the Lock Screen.
  - FCM's OAuth token is signed by the Worker from `FCM_SERVICE_ACCOUNT`
    (RS256, WebCrypto) and kept in KV for 50 minutes; each isolate keeps
    it too, one read back from KV only for the part of its life certainly
    left.
  - Each call to Firebase has a 5 s limit, and each device is sent to on
    its own, so one that fails or hangs doesn't keep the push from the
    rest. A token is dropped only when FCM says it's unregistered (404,
    `UNREGISTERED`), names it as the bad value, or says the registration
    token isn't valid (FCM's usual words for one); any other 400 is logged
    with FCM's code and the token kept.
  - The Worker's calls to the Trip object time out after 3 s
    (`TRIP_TIMEOUT_MS`): the card is answered without its trip state, as
    when the object fails. A request to it reads only the object's own
    storage: the calendar is for its wakes, and a KV read here would hold
    up the first answer after the object left memory.
  - A push secret that's set but won't parse turns that push off; it's
    logged once per isolate, and `/api/health` says which push is usable
    (`config.pushAndroid`, `config.pushWeb`, `config.pushIos`).

### APNs: push to the iPhone app

[src/push/apns.ts](../apps/api/src/push/apns.ts), sent by push.ts beside FCM and Web Push.
`fixtures/live-activity.json` holds the server's Live Activity state
(`liveActivityState`) for every golden answer the iPhone shows one for
(`TripPrefs.tripPhases`); `apns.test.js` writes it and the iPhone's tests hold
`ContentState.of` to it, so the Lock Screen doesn't flip between the app's
state and the server's. Re-record it with `UPDATE_GOLDEN=1 pnpm test`.

- **Tokens.** The app sends `POST /api/me/push` with `{token}`:
  - `apns:<hex>`: the device token from
    `didRegisterForRemoteNotificationsWithDeviceToken`, as lower- or
    upper-case hex (stored lower case), in `sessions.push_token` like any
    other device's;
  - `apnsla:<hex>`: the trip Live Activity's push token
    (`Activity.pushTokenUpdates`), in `sessions.live_token` (migration 0015);
  - `apnsstart:<hex>`: the token that starts a Live Activity by push
    (`Activity.pushToStartTokenUpdates`, iOS 17.2 and later), sent only
    while the app's Live Activity setting is on, in `sessions.start_token`
    (migration 0016);
  - any of them with `:sandbox` on the end from a development build (Xcode,
    `aps-environment` development), which goes to
    `api.sandbox.push.apple.com` instead of `api.push.apple.com`. A token
    from one host is refused by the other (`BadDeviceToken`), and dropped.

  Hex of 32 to 255 bytes; anything else starting `apns` is a 400. A session
  keeps its latest of each; the same token on another session moves there
  (an `apns:` one leaves that session none of the three);
  `DELETE /api/me/push` forgets them all. Registering also notes the language
  the iPhone's notifications are worded in (`sessions.push_lang`): the
  account's choice, else the request's. With the `apns:` token the app
  sends `alerts`, whether its leave alerts are on (`sessions.push_alerts`,
  1 or 0; NULL from a build that doesn't say, which is pushed as before),
  and `live`, whether its Live Activity setting is on: `false` forgets its
  `apnsstart:` token, so nothing starts one by push (left out, nothing
  changes), and `activity`, whether a Live Activity of its runs: `false`
  (it ended on the phone) forgets its `apnsla:` token, so the server no
  longer counts one running there, and `h12`, whether it shows 12-hour
  times (`sessions.push_h12`, migration 0017; NULL when not said). The app
  sends one registration at a time, so an older one can't bring back a
  start token after a newer one turned the setting off. The data export
  lists all six for each device (`push`, `liveActivityPush`,
  `liveActivityStartPush`, `pushLanguage`, `pushAlerts`, `pushClock`).
- **Secrets and vars.** `APNS_KEY` (the .p8 from the Apple developer
  account, PEM, an ES256 key), `APNS_KEY_ID` (its 10-character id) and
  `APNS_TEAM_ID`, as Worker secrets; `APNS_TOPIC`, the bundle id, is a var
  in cloudflare.config.ts: `sh.rcn.terminus` on the stable Worker,
  `sh.rcn.terminus.beta` on the beta. One key serves both Workers and both
  hosts. Set them from `apps/api`, the key from its file on standard input,
  never echoed nor in a command's arguments (which other processes can
  read). `cf workers secrets update` takes a value only as `--text`, so the
  key goes in with Wrangler's `secret put`, which reads a piped value from
  stdin:

  ```bash
  pnpm exec wrangler secret put APNS_KEY --name terminus < AuthKey_XXXXXXXXXX.p8
  pnpm exec cf workers secrets update APNS_KEY_ID --worker terminus --type secret_text --text XXXXXXXXXX
  pnpm exec cf workers secrets update APNS_TEAM_ID --worker terminus --type secret_text --text YYYYYYYYYY
  ```

  and again with `--name terminus-beta` and `--worker terminus-beta` for
  the beta. Locally they go in
  `.dev.vars`. They aren't declared in the config, so a Worker deploys
  without them; with any of the four missing APNs is off: tokens are still
  taken and stored, sends are skipped (logged once per isolate), and
  `/api/health` says `config.pushIos: false`.
- **The provider token** is a JWT, `{alg: ES256, kid}` and `{iss: team,
  iat}`, signed with WebCrypto (the .p8 imported as pkcs8). Apple wants it
  reused, not minted per push, and refuses one over an hour old, so it's
  kept for 50 minutes (`JWT_REUSE_S`) in the isolate and in KV
  (`apns:jwt:<key id>`), shared by every isolate. A 403
  `ExpiredProviderToken` or `InvalidProviderToken` takes a newer one
  another isolate signed, else signs a new one, and sends once more; but
  Apple refuses a token renewed within 20 minutes of the last
  (`TooManyProviderTokenUpdates`), so one signed less than
  `RESIGN_GAP_S` (20 minutes) ago, by any isolate (the KV entry keeps its
  `iat`), isn't signed again. Then, or when the new one is refused too
  (a wrong key, key id or team), APNs pauses as after a 5xx (see
  Errors), rather than every send signing and writing KV again.
- **HTTP/2: unverified here.** APNs accepts only HTTP/2, and Cloudflare's
  docs don't say which HTTP version a Worker's `fetch` uses to another
  host. What there is: a Cloudflare engineer answering workerd issue
  #4841 said deployed Workers' requests go through Cloudflare's proxy
  stack, which "(apparently)" upgrades to HTTP/2, so APNs from `fetch`
  works in production but not under workerd locally (no HTTP/2 there,
  no plans for it); and Workers libraries for APNs (cloudflare-apns2) use
  plain `fetch` to Apple. That is observed behaviour, not a documented
  guarantee, and terminus hasn't sent a real push yet. So: from `cf dev`
  or the dev stub nothing reaches a phone, and the first real check is a
  push from the beta Worker to a development build. If Apple ever
  refuses the connection, the send fails (logged `apns send failed`;
  counted failed, no token dropped) and APNs pauses as after a 5xx, so
  the rest of the delivery doesn't each wait out the 5 s again. The way
  out then is a small relay that speaks HTTP/2 to Apple (for instance on a small VPS), which the
  Worker calls with the same request and its own shared secret; nothing
  in Cloudflare sends APNs for us.
- **Requests.** `POST https://<host>/3/device/<hex>`, with
  `apns-topic` (the bundle id; `<bundle id>.push-type.liveactivity` for a
  Live Activity), `apns-push-type`, `apns-priority`, `apns-expiration` and,
  for alerts, `apns-collapse-id` (`card` or `term`, as Android's
  collapse key), 5 s per call. `time-sensitive` breaks through a Focus
  only with the app's Time Sensitive Notifications capability; without it
  iOS treats it as `active`. A Live Activity push carries a `timestamp`, so
  the phone drops one that arrives after a newer one, and priority 10 only
  when the phase changed: Apple budgets those. A start sets
  `input-push-token: 1`, which iOS 18 needs to send the new activity's
  update token (iOS 17 sends it anyway). Apple says not to rely on a device
  token's length (32 bytes today), and an activity's is longer.
- **What an iPhone is sent**, where Android gets its data message:
  - time to look (due, missed, a tap on another device): an `alert` with
    the card's words (title `card.phaseText`, else its heading or title;
    body `card.line`), `mutable-content: 1` so the notification service
    extension can re-word it from `/api/me/next`, `thread-id`, and `kind`
    and `phase` beside `aps` as Android's data has them. Due and missed are
    `time-sensitive` with a sound, priority 10; anything else is `passive`,
    priority 5. Worded in each iPhone's language (`push_lang`): the card
    the push is about is worded again for an iPhone in the other language
    (`answerIn`: the Trip object's card, or a tap's answer from the same
    moment, its arrivals from the edge cache, nothing saved); with no card
    to word it from, the phase's words (`pushTitle`, `pushOpen` in
    i18n.ts). `push_lang` follows the account: saving the profile with a
    language sets every iPhone's to it, once the save has been answered
    (`refreshPushLang`, `waitUntil`); back to following each device, the
    saving iPhone's is its own, and another's catches up when it next
    registers (each launch). Likewise in each iPhone's clock (`push_h12`)
    unless the account chose one (`clock`): the Trip object's card is worded
    in 12-hour times when any iPhone said so (not the latest one's, which
    would alternate between two phones and change the Live Activity each
    time), and worded again for an iPhone with the other clock; one that
    hasn't said gets the card as worded.
  - nothing to show (an idle card, reminders off for the trip), an iPhone
    whose leave alerts are off (`push_alerts` 0: as Android, which shows
    its own notification only with them on, it gets no alert, due and
    missed included), or, with its Live Activity running, a quiet change
    the activity already shows:
    a `background` push, `{aps: {content-available: 1}, kind, phase}`,
    priority 5, which wakes the app to fetch the card.
  - the semester's reminder: an `alert` in the iPhone's language, with
    `kind: 'term'` and the four words beside `aps`.
  - its Live Activity, when it has one: a `liveactivity` push with every
    phase change (priority 10), and when only what it shows moved (a later
    bus, a new arrival time) or another device's tap changed it (priority
    5; the Trip object's `pushed.live`), in the iPhone's language: the
    card worded again for an iPhone in the other language, as for an
    alert (`updateLive` with the answer and `answerIn`). `event`
    is `update`, or `end` once there, with no trip left, or with no class
    left today (the last state sent, ended; `dismissal-date` ten minutes
    on); `stale-date` is the card's `staleAt`. An end Apple took forgets
    the `apnsla:` token, as the app's `activity: false` would: it no longer
    counts as running, so the next trip's can be started by push.
  - its Live Activity started, when it has none running (no `live_token`)
    and an `apnsstart:` token: at the moments Android's live notification
    starts from a push, the Trip object's due and missed (`startLive`), a
    `liveactivity` push to that token, priority 10, with `event: start`,
    `attributes-type: TripAttributes`, `attributes: {trip}` (the trip the
    app names its activity by: the card's first button's trip, else
    `timing.classAt`; `liveActivityTrip`), the `content-state`, an `alert`
    with the card's words (Apple wants one with a start; a sound only with
    the iPhone's leave alerts on, whose own alert goes as before) and
    `input-push-token: 1`. In the iPhone's language only: with no card
    worded in it, no start. Once per trip and phone: the Trip object keeps
    the trip and the sessions it started one on, or saw one running on
    (`pushed.started`), so an activity the user ended isn't brought back
    for the same trip, and one iPhone's running activity doesn't stop
    another's start. A start that didn't go (Apple out of reach) is kept
    pending (`started.retry`), and each later wake while the trip is due or
    missed sends only the starts again (`retryLiveStart`): the alert that
    went with it isn't repeated. The
    started activity's own token then comes as `apnsla:`, and updates go
    as above. "Turn off" on the activity turns the setting off on the
    phone, which then registers with `live: false`.
  - With APNs off, an iPhone isn't counted as a device that takes push
    (`audienceQuery`), so a Trip object with nothing else to tell stops
    waking; with APNs on, the read that counts devices also gives the
    latest iPhone's language and whether a Live Activity runs, so a user
    without an iPhone costs no further read.
- **The Live Activity's `content-state`** (`liveActivityState`, the
  `LiveActivityState` type), from `/api/me/next`'s answer and card. Every
  key is always present, null when it doesn't apply; times are whole
  epoch seconds (`Int`, read with `Date(timeIntervalSince1970:)`; not
  `Date`, which a default decoder counts from 2001):

  | Key | Type | What |
  | --- | --- | --- |
  | `phase` | string | `idle`, `due`, `heading`, `waiting`, `riding`, `missed`, `arrived` (card.phase) |
  | `phaseText` | string or null | "On your way" (card.phaseText) |
  | `headline` | string | "D2 · 09:42" (card.title) |
  | `line` | string | The trip in one line (card.line) |
  | `glance` | string | 12 characters at most, for the Dynamic Island (card.glance) |
  | `to` | string or null | Where to, short: "GEA1000" |
  | `svc` | string or null | The bus to catch, or the one you're on |
  | `color` | string or null | Its colour, `#rrggbb` |
  | `stop` | string or null | Where to board it |
  | `off` | string or null | Where to get off |
  | `leaveAt` | int or null | When to set off; null on the bus or there |
  | `departAt` | int or null | When the bus leaves `stop` (on the bus: when it left) |
  | `arriveAt` | int or null | When you get there; with `departAt`, the ride's progress |
  | `estimated` | bool | A timetable guess: show "~" |
  | `gone` | bool | The planned bus has left and nothing says you're on it: never "Leave now" |
  | `late` | bool | A class you'll be late for |
  | `staleAt` | int or null | Out of date from then (also the push's `stale-date`) |
- **Errors.** 410 (`Unregistered`), or 400 `BadDeviceToken` or
  `DeviceTokenNotForTopic`, drops the token: a device token takes its
  Live Activity's with it, a Live Activity's goes alone. Any other 400 is
  our message's fault: logged with Apple's reason, the token kept. A 429
  or 5xx, no answer at all (the 5 s timeout, a refused or reset
  connection) or a provider token Apple keeps refusing stops the
  delivery's other iPhones and pauses APNs in the isolate for a minute,
  doubling each time to 15 minutes; the Trip object's wakes in that time
  send nothing to Apple, and try again after it.

The planner ([src/timetable/profile.ts](../apps/api/src/timetable/profile.ts), `nextTripFor`):

- A class stays the target until 15 minutes after it starts (you may still
  be on the bus), unless you've reached it. A skipped class is left out.
- An hour after the last class, with no location, you're taken to be home.
- Outside your day, a location on campus but not at home gets the trip home.
- On the trip home, `card.warning` says "Last D2 from UTown in 18 min" from
  45 minutes before the service's published end (`data/service-hours.json`;
  for a public bus, its route's last bus in `data/public.json`, so a 151
  is warned by the direction it is taken in).
- In a gap longer than `gapHours` the trip is home, until `GAP_RETURN_MIN`
  (an hour) before the next class. Not when the next class is at the home
  stop: "Home" is no trip then.
- Outside `dayStartMin` to `dayEndMin` the answer rests. A class that ends
  late keeps the day open `EVENING_GRACE_MIN` (45) after it, and one
  starting near or before the day's start opens it `MORNING_LEAD_MIN` (90)
  early. In the morning the rest says when the day starts, since "Done for
  today" at 05:00 beside "Next: ..., today 10:00" reads as a contradiction.
- The next class is looked for up to `LOOKAHEAD_DAYS` (120) ahead, a whole
  semester break. Dates are worded by hand ("Mon 28 Sep"), not with
  `Intl`, whose output varies by runtime.
- "On time" needs `ON_TIME_SLACK_S` (3 minutes) spare. Past
  `MAX_VENUE_WALK_S` (20 minutes' walk) from its stop, a venue isn't
  really the stop's (off campus, bad data), so no lateness is given.
- Home is stops, and the residence picked. Exact coordinates of where
  someone lives are more than the planner needs and not something to keep;
  an older client's `lat`/`lon` in `home` is accepted and dropped.
- `home.residence` is the code of the residence picked, since several
  share their stops and the stops alone cannot say which. The server
  decides it (rule 1) wherever `home` is parsed: `parseProfile` on every
  read and write, and `salvageProfile` for a profile that no longer
  validates, both through `homeResidence` in residences.ts. A residence
  fits when its stops and the home stops are the same set, in any order.
  The code sent or stored is kept when it is a known residence that fits;
  otherwise (none, null, an unknown code, one that does not fit) it is the
  first residence in `/api/campus` order that fits, and null when none
  does (off campus, stops chosen by hand). A code that does not fit is
  never refused, because an app from before the field changes the stops
  and may send the old code back; only a `residence` that is neither a
  string nor null is a 400. A profile saved before the code was kept gets
  the same answer each time it is read, with no migration, so every reply
  that carries a profile with a home carries `home.residence`. The planner
  reads only the stops. `GET /api/me/export` gives the profile as it is
  stored, so one not saved since has no `residence` there.

A location comes as `lat`/`lon`, with `acc`: how far out it may be, in
metres, its accuracy plus a walking pace times its age (the apps and the web
app work this out, `Locator.uncertaintyM`). Over 200 m (`MAX_FIX_ACC_M`) the
fix is dropped and the answer follows the timetable: a cell-tower fix, or a
precise one from ten minutes ago, planned the trip from the wrong side of
campus and said so with confidence. Every location is rounded to four
decimal places, about 11 metres (what the privacy policy promises), as it is read (`roundCoord` in http.ts,
used by `coordsFrom` and `fixOf`), whoever sends it: the apps round too,
but a script with an API key needn't. A missing `lat` is no location, not 0:
`Number('')` and `Number(null)` are 0, which would put the caller in the
Gulf of Guinea with "no stop nearby" instead of falling back to `?from=` or
the home stop (`numParam`).

`GET /api/me/day` is today's timeline, worked out with the same planner. A
class you're on the bus to carries `onBus` (the bus, where to get off, the
arrival) instead of a leave-by that has passed. Each row comes worded:
`title` (the class, or "Home, from UTown") and `line`, its second line
("Leave by ~09:38 · D2 from PGP", with "~5 min late" when it will be; "On
the D2 · off at UTown · arrive 09:52"; "Not going"), null once it's done or
with nothing to say yet (`dayLine` in `src/timetable/day.ts`). Apps send it the same
`lat`/`lon` as `/api/me/next`, and the next class is planned from there, so Today
and the card agree even on the first load, when both are asked at once and
the card's plan isn't saved yet. (Without it, Today planned from the home
stop and its walk from Settings, the card from where you were, and they
differed by a few minutes until the next refresh.) Later classes are planned
from the class or home before them, with a copy of that stop's arrivals up to
120 s old when the edge cache holds one (`TTL.laterArrivalsMs`,
`withKeptArrivals`, ADR 0035). Each still needs those arrivals however far off
it is: a guessed bus is counted on from the last one the feed lists.

Card v2 adds `phase`, `phaseText`, `glance` (12 characters, for a menu bar
or a tile), `line` (one line, for a notification), `actions`, `warning` and
`nextChangeAt` (when the card changes by itself). A leave-by counts there
no sooner than 30 s ahead (`LEAVE_GAP_MS`): a late bus keeps sliding it a
few seconds past now, and clients refetching at it would poll every few
seconds; they say "Leave now" themselves once `leave.at` passes. The glance
is never a minute count, which a menu bar left unrefreshed would freeze:
outside a trip it is the headline bus and its clock time ("D2 09:41", "~"
for an estimate or an old reading), the label's own words when there's no
time.

The card also has its headline and the line above it worded: `title`, the
departure as a clock time ("D2 · 09:42", "~09:42" for an estimate),
which stays true until the bus leaves, or the label when there's no time
(`titleOf`); `heading`, from `dest.why` ("Next class · X", "Long gap ·
Home", "Heading home", "Going to X"), null with no destination; and
`remindAt`, when the apps post the leave reminder: `leave.at` less `DUE_MS`
(five minutes, when the trip turns `due`), only for a class with reminders
on, before the trip is under way and before the class starts, else null
(`remindAtOf`). The apps used to hard-code the five minutes and the
class-only rule. While riding, `ride` names the bus and its colour and lists
the stops from boarding to getting off, with the board and arrival times (the
arrival live when the bus's plate is known), for a progress bar. v1
fields are unchanged. `notice` is a line above the answer while the monitor
has NUS's feed down ("NUS's live bus times have been down since 9:14 AM"),
on an answer that is an estimate or has no time (the feed may be back
before the next check, and a day with no bus needs no notice). Each isolate reads the monitor's state from KV at most once a
minute (`feedDownSince`), and a card waits for that read only when it is one
that could carry the notice: a live or resting card is sent without it.

`journey` is the trip as steps, which the apps and the web
(`account/journey.js`) draw as a line down the card, as on a route map.
It says when to leave, the walk to the stop, the
bus with its colour and time, the ride, where you get off and when you get
there, and a backup bus (the other bus on a trip; for a class, the sooner
bus to go now on). A class takes the leave-by's bus, any other trip the
headline bus, from the answer's `bus` and `altBus` legs and the leave-by's
`walkS` and `rideS`. On foot the whole way it's the walk alone, so the
card draws a walk the same way: `bus`, `boardAt` and `ride` are null, `walk`
is the whole walk (from the answer's `foot`, or a class's leave-by to its
room) and `why` is the bus it beats ("D1 would be 16 min") or "Services
ended for the night". A kept plan with a bus still shows its bus. It's null
on the bus, once there and with no time to give; at the stop it has no walk. When where you're going is a walk
from its stop (a class's room, a room or building searched for by its code,
a food court), `walkEnd` is that walk and `arrive` is when you reach the place
itself, with `arriveStop` the bus's arrival at the stop; the detail line's
"LT3 in ~14 min" counts the walk too. Each bus leg carries the walk from the
stop it gets you off at (`endWalkS`), as a food court's stops are different
walks from it, and walking the whole way is weighed against the bus all the
way to the place ("Walk · 8 min"). The answer's own times (`arriveAt`, a
leg's `arrive`) stay at the stop. A class's leave-by already aims at the
room (`leave.arrive` is there): the answer's `endWalk` (kept off the
response) says which, so the walk is never added twice. Apps count down to `leave.at` and `journey.boardAt` themselves.

The journey's lines come worded too (`worded` in `src/answer/card.ts`), so the
web, the apps' cards and the widgets say the same: `title` ("To
GEA1000 @ UTown · starts 10:00", "To COM 3 · arrive by 19:00" for a one-off trip or a
usual time, which `dest.place` marks and the heading calls "Going to COM 3"), `place` ("GEA1000"), `byText` ("by
~09:36", null at the stop), `walkText` ("5 min walk"), `rideText` ("10 min
ride · off at Opp NUSS"), `walkEndText` ("2 min walk"), `arriveText`
("Arrive ~09:51 · 9 min early"), `arriveWhere` ("2 min walk from UTown" or
"at UTown"), `backupText` ("Or go now: R2 at 09:06 from PGP" for a class,
only when it gets there sooner than the planned bus,
"Or A1 at 09:09 from PGP" for a trip, `why` on foot) and `summary`, one line
for a compact widget, most needed first ("arrive ~09:51 · R2 ~09:42 at
PGP", "Walk to PGP · A1 09:09", "A1 09:09 at PGP", "8 min walk · D1 would
be 16 min"). Only the countdowns ("Leave in 4 min") are the apps' own.

`upcoming` is the next class on its own card, under Done for today, a day
with no classes, and You're home: when ("Tomorrow · Tue"), what ("CS2030
at 10:00"), where ("At COM1 · get off at COM 3"), and why today has none
when it's a break. It's the timetable alone, with no bus or leave-by:
tomorrow's buses aren't known, and a guess there would read as a plan.
`detail` still says the same in a line, for the widgets and the Mac. The
route moves it from the answer into the card (`profile.ts` `upcomingClass`).
- A route in `ME_ROUTES` marked `readsProfile` gets the account's profile
  from the same D1 query as the session (`authenticate`'s `withProfile`, a
  `LEFT JOIN profiles` on the session's own user): one round trip to D1
  before the answer, not two. Other routes read the session alone.
- Tokens are stored as SHA-256 hashes. A web session lasts 30 days from its
  last use: `GET /api/me` pushes the expiry back 30 days, and sends the cookie
  again, once fewer than 23 days are left. The expiry comes with the
  session, so a visit with more left writes nothing. However much it's used, a web
  session of an account with an email ends 180 days after sign-in (one with
  no email keeps it: it has no other way back in). Device tokens last until
  revoked, or 90 days unused. A token that isn't one, sent to `/api/me/*`
  or `/api/auth/logout`, costs a D1 read, so those are capped per IP
  (`RL_AUTH`, `badtoken:`); no token at all is just signed out.
- Sign-in emails: one a minute and ten an hour per inbox, web and app
  together, and four shares for everyone
  ([src/accounts/mailshare.ts](../apps/api/src/accounts/mailshare.ts), ADR 0038):
  `known` (the website's form, an address with an account), `new` (the form,
  any other address), and the same two for `/api/auth/app/start`, `app-known` and
  `app`. Each has 30 a minute
  (`RL_MAIL`, a key each), and `new` and `app` a number a UTC day too
  (`MAILS_PER_DAY`, 300 each, 50 on the beta), counted in D1's `signin_mail`
  (migration 0022) and checked in the statement that stores the link or the
  request. One function takes an email for all of them (`takeEmail`), in one
  D1 batch: it claims the inbox (`inbox_mail`, migration 0024: a row for each
  email asked for in the last hour, by a hash of the address as typed and one of
  the inbox), stores the link or
  request if it got the claim and the day has room, and counts it. So of
  requests arriving together for one inbox, whatever their `+tags` and
  whichever route, one goes on, and only that one spends the share's minute
  (`takeShare`). When the share refuses, the link, its count and the claim are
  all taken back. Only an email handed to the mail service and not refused by it
  spends an inbox's minute and ten; anything else counts, if at all, against the
  address as typed, or anyone could keep a person from their inbox with requests
  for `name+x@` that send nothing (ADR 0038 has the rule and a table). So a claim
  holds the inbox for 30 s (`UNDECIDED_MS`), and the send makes that the hour
  behind the reply (`noteSent`). A limiter that
  throws is counted as a refusal, and the form answers it with the 502 of a send
  that failed. The claim still stands for the two D1 trips a refusal
  takes, so refusals sent back to back for `name+x@` could keep a person out.
  Once a share for new addresses is full, each isolate therefore refuses it for
  5 s (`FULL_FOR_MS`) without claiming anything or asking the limiter; asking
  first would let requests at once for one inbox spend the share for nothing.
  The shares for people with an account are always asked, so they open again
  with their minute. With the day
  spent, a new address is refused before any of this is written. ADR 0038 lists
  what this lets someone tell. An email turned away is counted in the same table as the shares (`noteRefused`), at most 30 a
  minute, with no address.
- An app past the minute's emails gets a 429 and is told to try again in a
  minute. A new address past the day's is told until when (08:00, 00:00 UTC) and
  the other two ways in, and an address with an account never meets that cap.
  So while new addresses are turned away `/api/auth/app/start` says who has an
  account; ADR 0038 has why, and the price. That 429's `retry-after` is 1: the
  apps and the website keep from every route under `/api/auth/` and
  `/api/pair` for as long as it says (up to 300 s; 60 when missing or 0), and
  the ways in it offers are there.
- The form's reply is the same 200 whatever the address is, emailed or not,
  and it makes no account: the code or link does, when it proves the address.
  Its `busy` is worked out from how often the form is used, whatever the
  address and whatever came of it (`form_asks`, migration 0025: a count for
  each minute): true once this minute and the last add up to more than 30
  (`MAILS_PER_MINUTE`, a share's limit), for five minutes after
  (`MAIL_BUSY_MINUTES`), and while the new addresses' day is spent. A share
  can't be full with fewer, so whoever is refused is already told, and going
  by the refusals themselves would tell the next to ask what became of the
  last. Thirty people who all have room are told too. While it is true the reply goes
  out as soon as the checks are read and the email is sent behind it, so the
  time taken doesn't say whether one was sent; a send that fails then is
  only logged. The page then says a code may not come and how else to get
  in: in this browser only, or an app paired with a code. It shows these on
  `busy` and not after a 429, when it holds back its own sign-in requests
  for a minute.
- An email Cloudflare refuses to send (`send` throws) is counted too
  (`notSent`, `failed` in `signin_mail`). Its link goes, the inbox is free
  again, and the day's count is given back, so a short outage can't use up
  the day for new people. It stays in the ten an hour of the address as typed: it
  spent one of the share's minute, and one account whose address Cloudflare
  refuses could otherwise spend them all. One that got no answer in time
  (`MailTimeout`) may have gone, so it counts as sent, for the inbox and the day.
  One never handed over because its claim took over five seconds is counted in
  `failed` the same way, and in `late` too (migration 0027), so the operator is
  told which of the two it was.
- The 15-minute cron reads the day's emails (`checkSignInMail` in
  `src/ops/monitor.ts`: one D1 read, two just after 00:00 UTC, so that a flood
  ending before it is still told; no call to NUS or LTA) and tells the
  operator when 20 or more were refused or could not be sent that UTC day
  (`SIGNIN_FLOOD`) and the last was within its 15 minutes. After that it tells
  of each share once a day, when that one alone passes 20, so in five emails a
  day at most (KV
  `monitor:signin-mail` holds the day and the shares told of), so an alert about
  new people hides no later flood against people with an account. The beta logs it.
  When Cloudflare's emails have run out the alert can't go either: each run
  tries it again, and the dashboard shows the count meanwhile. Its
  Overview warns of any refused or failed today and its Accounts page lists the
  day's by share (`signInMail` in `/api/admin/stats`).
- The checks before an email (the blocklist, the inbox's room, the share's day)
  are one D1 trip, for the form the one that counts the request; for an app the hold after "This wasn't me" is read beside it
  from KV, and they are judged in a fixed order: hold, room, day. A guess
  at a code is one D1 batch (`redeemCode`, `enterCode`): it counts the guess
  against the address, or against the empty address when no code is waiting,
  and spends one of the code's five tries. So with a code waiting, without
  one, and with the day's wrong codes used up, the words, the trips and the
  counted row are the same, and guessing doesn't say whether an address was
  emailed. The emailed code's hash sits with its link
  (`magic_links.code_hash`). The
  emailed code's wrong guesses are counted on the link's row
  (`magic_links.code_tries`, migration 0009), five at most. Over all of
  these sits Cloudflare's own quota for the account, a number of emails a
  day (`cf email-sending limits get`): once it is spent every send fails,
  the route answers 502, and the log line names Cloudflare's code (`sign-in
  email failed Error E_DAILY_LIMIT_EXCEEDED`, from `sendFailure`, which
  never logs the error's message).
- Every email (sign-in, a device added, feedback, the operator's alerts) is
  plain text with an HTML version from `src/site/mail.ts`, built with react-email
  (written with htm, as the sources have no JSX build step). Mail clients
  keep little CSS (Gmail drops `<style>` in places, Outlook renders with
  Word), so every style is inline and the layout is tables, in site.css's
  light colours. The plain text
  is written where each is sent and stays the one the tests read. `mail.ts`
  is loaded with `import()` (`mail` in accounts.ts): React and its renderer
  are most of the Worker's size, and most requests send no email.
- `POST /auth/verify`, `/auth/approve`, `/api/auth/logout`,
  `/api/auth/login`, `/api/auth/code` and `/api/auth/anon/web`, and any
  other change sent with the session cookie and no bearer token, are refused
  when `Sec-Fetch-Site` says another site sent them. So no page elsewhere
  can sign a visitor in to an account it holds a link or code for, or out of
  theirs. A browser that sends no `Sec-Fetch-Site` (Safari before 16.4) gets
  less: `/api/auth/anon/web`, `/api/auth/login` and `/api/auth/code` take
  only a JSON body, which a form cannot send, and `/api/auth/logout` refuses
  an `Origin` that is not its own. `POST /auth/verify` and `POST
  /auth/approve` stay open to such a browser: their own pages are served
  `no-referrer`, so their forms post `Origin: null`, the same as a form
  elsewhere can. The second acts on the app sign-in its form names, not on
  the visitor's session. Another subdomain of terminus.run (the beta) counts
  as the same site, so the Lax cookie goes with its POSTs; this check is
  what stops those. JSON bodies need exactly `application/json`: a type that
  only mentions it (`text/plain; x=application/json`) needs no preflight
  from another page.
- The link's page names the account by its whole address: a masked one
  (`f•••@u.nus.edu`) can't be told from a forwarded link to someone else's
  account at the same domain, which would sign the visitor in to it.
- A sign-in (link, code, pairing code or app request) is spent in the same
  D1 batch as the account changes and the new session, each statement
  guarded by "not spent yet" (`Live` in accounts.ts). A failure part way
  changes nothing, so the same link or code works again (a code has five
  tries, and each one spends one), and of two racing attempts only one gets a
  session. An app poll that fails this way answers
  `pending`, and the next poll finishes it.
- A sender decides how long a request's body takes, so on the sign-in, approval
  and pairing routes the time is read once the body has arrived (`onArrival` in
  `me.ts`), and by a claim on an inbox in the line before it. By the time a
  request came in, one opened before a code, link, approval or pairing code
  ended could still use it afterwards, and wrong codes could count for the day
  before (`held-expiry.test.js`). The routes under `/api/me` check the session
  before the body, so a request opened before its device was signed out can
  still do its one thing afterwards. So does `/api/auth/app/merge`, but its
  batch asks for the session again, so after a sign-out it joins nothing
  (`join.test.js`); only a session that ran out meanwhile can still join, and
  that takes both tokens. Cloudflare documents that it ends requests
  that take too long, with a 408, but not after how long.
- Cloudflare may stop a request's work once its client has gone, unless
  `waitUntil` was given it. So what follows a claim is given to it as well as
  awaited (`evenIfAbandoned` in `src/afterwards.ts`): claiming an inbox, sending
  the email and any undo (or ten requests dropped halfway would keep a person
  from their email for an hour, sending none), clearing the trip of an account
  just joined or deleted, the email about a paired device, and the hold after
  "This wasn't me". A sign-in is given only from the batch that spends it. An
  app that leaves before that can poll again; finishing the whole of an
  abandoned poll would spend the approval on a token nobody receives. Deleting an
  account is finished too, however late: whoever leaves while it is slow and
  signs in again before it lands loses the new sign-in and what was saved since.
  They did ask for the delete, so it is left like that.
- An email send that hasn't finished in 20 s (`MAIL_TIMEOUT_MS`) counts as
  failed, and its link or app request is deleted. The Email binding can't
  cancel the send, so one that finishes later still arrives, with a dead
  link and code; the limit is long so that stays rare.
- Signing out everywhere also deletes the account's pairing codes, unspent
  sign-in links and app sign-ins not yet collected, so nothing made just
  before it can still become a new session.
- The link in the email opens a page with a button, and only the button's
  POST uses up the link. Outlook's link scanner opens links before the user
  does, so a GET that spent the token would break NUS addresses.
- The web cookie is `__Host-tm_s`: the prefix pins it to this exact host
  over HTTPS, so a sibling `*.terminus.run` or `*.rcn.sh` site can't set or
  shadow it. That holds only for the exact name, so the Worker reads it as
  exactly (`onlyCookie` in `src/cookies.ts`, the one reader of every cookie):
  only a space or a tab before a name is dropped. `trim()` also drops
  U+00A0, U+2000 and U+FEFF, which Chromium keeps in a name, and such a name
  is an ordinary one that a sibling can set for the whole domain. A header
  that gives one name two values is read as giving none: a browser that
  knows the prefix never sends one, and browsers send the longer path first and then the
  older cookie, so neither the first nor the last is sure to be ours.
  Devices are named to the account page by a prefix of their
  token hash, enough to revoke one and useless for signing in.
- Addresses are plain (`normalizeEmail`): a `,`, `<` or `>` in the local
  part is refused, since "x,blocked@example.com" is a different string from
  a blocked address but could still reach it. So is a name that starts or ends
  with a dot or has two in a row, and a last label over 63 letters: no such
  address can be mailed as written (RFC 5321), and Cloudflare documents that it
  throws on an invalid one, so it gets the 400 before anything is claimed for
  it. A few old Japanese phone addresses have such dots. Cooldowns, budgets and the
  blocklist go by inbox (`inboxKey`: dots and `+tags` at Gmail are one
  inbox); mail goes to the address as typed. Pairing codes leave out 0/O,
  1/I/L and U, and every character is equally likely (rejection sampling).
- The operator's feedback mails (`OPERATOR_MAILS_PER_DAY`) are a soft cap in
  KV, which isn't atomic; each code's tries, the day's wrong codes, an inbox's
  emails, a day's reports and an account's API keys are counted in the same D1 statement that
  writes, so requests at once can't all pass. An inbox over its budget is refused
  before the global ceiling is taken, so it spends nothing of everyone's.
- An email that fails to send deletes its link or app request, so the
  cooldown isn't held by a message that never went. Sign-in emails put the
  code first, in the subject too: a lone link under "Sign in to ..." is the
  shape of a phishing mail, and filters treat it as one. A device's name
  goes into emails, so it keeps only letters, digits and a little
  punctuation, never a link or a line break.
- `last_seen` is rewritten at most hourly (`touchMs`), or at once when the
  app's `x-terminus-client` changes, so the dashboard's versions are
  current. A failed write is logged: the cron deletes anonymous accounts by
  `last_seen`, so one that kept failing would lose accounts in use. That
  statement (`DELETE_IDLE_SQL`) names its index (`INDEXED BY users_anon_idle`): D1's planner
  otherwise takes the UNIQUE email index and reads every anonymous account.
- Every profile save's version is later than the one it replaces, even
  within a millisecond, so a conditional write never mistakes one for
  another. One-off trips are dropped once their day has passed. An import
  with any module NUSMods didn't return replaces nothing, and imports are
  limited per account (`import:` on `RL_AUTH`): each can fetch 15 modules.
- Trip keys from a client become stored rows (signals, outcomes, choices),
  so only the profile's own trips and a trip home are taken, and an
  account keeps at most `MAX_PREFS` (48) trip choices, the oldest going
  first (the largest real timetable, 18 classes, answered both ways is 36).
  Answering a suggestion either way starts its count again, so the
  same days can't suggest it twice.
- What one account with no email can make D1 hold, at its worst, in bytes
  (`test/account-size.test.js` drives every route to it):

  | Table | Holds | What bounds it |
  | --- | --- | --- |
  | `trip_days` | 39,921 | trips, plans, steps and counts a day (see "Push") |
  | `profiles` | 16,467 | `PROFILE_LIMITS.bytes` |
  | `trip_prefs` | 15,744 | `MAX_PREFS` |
  | `sessions` | 13,594 each | `MAX_PUSH_TOKEN` (2,048 characters), `KEY_LENGTH` of a web push key |
  | `api_keys` | 2,122 | `MAX_KEYS`, web sessions only |
  | `users`, `pair_codes` | 210 | one row each |

  About 88 KB in all. Two more grow by count and are held by it: a row of
  about 210 bytes in `trip_outcomes` for each trip said "not going" to in a
  day, at most `MAX_DAY_OUTCOMES` (32, the same as `MAX_DAY_TRIPS`) a day,
  counted inside the statement that writes one so requests arriving together
  cannot pass it, and kept 35 days, about 240 KB; and a session for each
  watch paired, at most `MAX_WATCHES` (5) on an account with no email,
  counted inside the statement that pairs it, so a sixth is told its code is
  wrong or has expired. An account with an email pairs as many as it likes.
  Feedback needs an email. A sign-in request an account with no email starts
  (`login_requests`, about 860 bytes) is gone after 15 minutes and is held by
  the apps' 30 emails a minute.
- A place code longer than `PROFILE_LIMITS.placeCode` (24), or with a space
  at either end, is refused: a code padded with spaces is otherwise a known
  place, and it goes into every trip key. A room code longer than
  `PROFILE_LIMITS.venue` (40) is no room (`resolveTo`): any building code
  followed by any number of digits used to pass, and the whole of it became a
  one-off trip's label, copied into every trip choice and the day's record
  (1.6 MB for one account). The label worked out for a one-off trip is cut to
  `PROFILE_LIMITS.label` as a sent one is. A push token is at most `MAX_PUSH_TOKEN` (2,048 characters) and a web
  push key `KEY_LENGTH`, whose base64 may also hold spaces.
- `/api/me/day`'s plan is kept up to a minute per user (`dayCached`), keyed
  by everything it's worked out from (profile, today's record, clock,
  language, rough location), since a phone, a Mac and a tab each ask every
  30 s or so.
- A capped feedback report answers 429 with `Retry-After: 60`, not a day:
  every client holds back all its requests until then. "This wasn't me"
  answers app sign-ins to the address with a refusal other than 429, which
  the apps would take as "wait" and hold back pairing too, the way in it
  points them to.
- Emailed links use the Worker's own site (`emailOrigin`, after
  `linkOrigin`), whatever hostname the request came in on (a workers.dev
  preview); only local development uses the request's origin.
- The website asks for no human check (ADR 0034): the rate limits hold both its
  ways in. The sign of a flood of sign-in emails is the logged line `sign-in
  emails are at their overall limit: mail:new`. `/api/auth/config` answers
  `{ "turnstileSiteKey": null }` for older sign-in pages, which ask it first,
  and a `turnstile` field they send is ignored.

Setup and deploys: `pnpm run deploy` (and `deploy:beta`) first runs
`scripts/deploy/predeploy.mjs`, which refuses a tree with unmerged files, conflict
markers or changes not committed in `apps/api` or `apps/web/public` (a deploy
ships the files on disk, not the commit), then runs `pnpm check`. Only then
does it apply the database's pending migrations, and deploy. The code reads columns from
recent migrations (`magic_links.code_tries` from 0009, `feedback.reply_to`
from 0010, `feedback.reason` from 0014), so a Worker deployed to a database without them answers 500.
By hand, the same first step is:

```bash
pnpm exec cf d1 migrations apply <database id from cloudflare.config.ts>
```

**Migrations must be additive (expand, then contract).** The migration runs
while the old Worker is still serving, and if the deploy after it fails, the
old Worker keeps serving on the new schema. So a migration may only add:
new tables, new indexes, new columns that are nullable or have a `DEFAULT`.
Renaming or dropping a table or column (0002 renamed one; 0006 rebuilt
`users` and the five tables that reference it), or adding `NOT NULL` without a default, breaks the running code. Do those in steps, one deploy each:

1. **Expand.** Add the new column or table; deploy code that writes both the
   old and the new and reads the new, falling back to the old.
2. **Backfill** the new from the old, in a later migration or a one-off
   statement.
3. **Contract.** Once no deployed code reads the old, a later migration drops
   it.

The beta takes each step first. Old migration files are never edited:
D1 records them by name and won't run one again. `test/deploy.test.js`
checks all of this: migrations are numbered 0001 up with no gap, an
`ALTER TABLE` neither drops nor renames nor adds a `NOT NULL` column without
a `DEFAULT` (a contract step says so with a `-- contract:` line; 0002 and 0006
predate the rule), and each migration listed in
`test/fixtures/migrations.sha256` still has its hash. Once a new migration has
been applied to both databases, append its line (from `apps/api/migrations`,
`shasum -a 256 <file> >> ../test/fixtures/migrations.sha256`). The same
test loads `cloudflare.config.ts` in both modes and checks the beta shares no
database, KV, bucket, rate-limit namespace, dataset, Worker or domain with
the stable site, and that the release and map scripts upload to each site's
bucket.

Each Worker answers on two addresses: terminus.run, which people see and
the apps call, and terminus.rcn.sh, the old one, which apps before 3.3.0
(betas before 3.2.1-beta.2) call and which apps before 3.6.0 fall back to when terminus.run can't be reached
(the beta's likewise). A page a browser opens on the old
address is sent to the same path on the new one (`movedPage` in
`src/site/site.ts`): a GET or HEAD asking for HTML, outside `/download/`,
`/.well-known/`, `/map/` and `/robots.txt`. Anything asking for JSON, the
apps included, is answered where it is. The 301 carries `max-age=86400`, so
search engines move the old address's pages over but a browser asks again
after a day, and moving back is an edit to `MOVED`, not something browsers
keep for good.

`/.well-known/` holds what each platform checks before a link opens the
app, so both addresses serve it. Android's is a static file,
`assetlinks.json`, with the stable and beta apps' signing keys. The
iPhone's, `apple-app-site-association`, is the Worker's
(`appSiteAssociation` in `src/site/site.ts`): `application/json`, cached an
hour, naming `<APPLE_TEAM_ID>.sh.rcn.terminus` (`.beta` on the beta) for
`/pair` and `/pair/`, so a pairing link (`/pair?code=…`) opens the app,
which claims `applinks:` on both of its site's addresses. Apple's CDN
fetches it from each one and follows no redirect. `APPLE_TEAM_ID` isn't
secret in itself, but the stable Worker has it set as a secret; the beta
has none, so there the path is a 404 and universal links are off.

The redirect runs only with `MOVE_PAGES` set to `on`, as both Workers
have it in `cloudflare.config.ts`. Links handed to people (sign-in and
new-device emails, the "create a key" error) come from `linkOrigin`:
`LINK_ORIGIN` if set, else the site's own. If a network refuses
terminus.run, turn the redirect off and set `LINK_ORIGIN` to the old
address.

Email goes out through Cloudflare Email Sending from `EMAIL_FROM`. That
needs the Workers Paid plan and the sender's domain onboarded under Email
Service > Email Sending in the dashboard: terminus.run is, and the old
address, login@terminus.rcn.sh, stays an allowed sender. Replies, and any
other mail to terminus.run, reach the operator through Email Routing's
catch-all (dashboard only, not in this repo). Sending uses its own
subdomain, cf-bounce.terminus.run, so the two don't share records. The
privacy contact, privacy@terminus.run, arrives the same way, so it goes
with the domain if the project changes hands.

### The web app

`/app/` is terminus as an installable web app, meant for iPhones: the answer
card, chips for favourites, and Today; Nearby; the Stops tab; the campus
map; and Settings. It uses the same routes as the account page, with the session cookie.

- **How the pages are built.** Preact components with htm templates
  (`assets/ui.js`, Preact vendored by `scripts/vendor/vendor-preact.sh`), loaded as
  written: no build step, so the service worker keeps exact files and the
  API's tests import the plain modules (`search.js`, `offline.js`). htm needs
  no `eval`, so the CSP stays `script-src 'self'`. State several parts share
  is a `store()`: the profile and `/api/campus` (`account/profile.js`), and in
  the app what the card is for, the card, Today and the push switch (top of
  `app/app.js`). The tabs are shown and hidden by the fade itself, not by
  Preact, so it can swap them between its halves; MapLibre is driven
  directly inside the Map tab's effects. With no bundler the browser finds
  a module's imports only once it has it, one round trip per level, so
  every page with modules (`/app/`, `/account/`, the landing page, status,
  privacy, not-found) lists every module it starts with as `modulepreload`
  links (kept right by `web-sw.test.js`). What isn't needed at first loads
  with `import()`: the map and Settings in the app, and Settings and setup
  on the account page once someone is signed in. Those `import()` every
  module they need at once, not just the top one, and touching or hovering
  the Map tab asks for `map.js` and MapLibre together (`app/map-files.js`,
  the one place MapLibre's and PMTiles' versions are written). How the
  files load, and why a failed one is asked for at a new address:
  ADRs 0021 and 0030. To a Chinese reader (the
  language cookie, else `Accept-Language`) the Worker sends each page with a
  `Link` header naming `zh.js`, which the browser would otherwise find only once
  `i18n.js` had run. A store holds one value: it's set to a new
  object, never changed in place, and tells its subscribers from a copy of
  the list, since one may unsubscribe while told. Each page has one
  status line for screen readers (`announce` in `ui.js`), in the page from
  the start, since a live region speaks only a change; parts that redraw
  often say a short line there when their meaning changes, rather than
  being live regions read out whole on every redraw, and it's emptied
  before it's filled so the same words twice are still heard. Markup set
  as HTML (`Rich`, `Icon`, the map's button) is only our own constants,
  never data. A failed request shows the server's own words when it
  answered (`err.status`), never the browser's ("Failed to fetch").

- **Fonts.** The landing and account pages don't preload Inter and Space
  Grotesk: at 71 kB they held back the first paint on a slow connection. A
  first visit paints in the size-matched fallbacks (`assets/fonts.css`) and
  swaps once; a returning one has them before its first paint.

- **Tabs.** Now, Map and Settings are three views of one page (`#map`,
  `#settings` in the address, so Back and a reload keep the tab). Switching
  fades through as the Android app does (Web Animations: out in 90 ms, in
  over 210 ms from a 0.92 zoom; a plain short fade with reduced motion), and
  Now and Settings come back where they were scrolled to. The tab changes
  only once the old one has faded out, so an address that returns to that
  tab meanwhile (Back, or its button) stops the fade and drops the switch;
  otherwise the screen would end on the other tab with the address on this
  one. A change to a third tab meanwhile stops the fade before it and
  starts its own, so one fade runs at a time (web-tab-back.test.js).
- **The map's sheet** (`rise` and `sink` in app/map.js) slides up in 280 ms
  and away in 200 ms, or fades in 150 ms with reduced motion. What slides
  away is a copy (`.map-sheet.leaving`: inert, without ids), since Preact has
  already taken the sheet out; it starts from where a drag or an unfinished
  slide left the sheet. A bus's sheet that becomes a stop's is taken out and
  put in within one draw (`isSwap`), so nothing slides. What the camera must
  clear is measured at rest (`atRest`), never mid-slide.
- **When Now asks again** (`app/timing.js`, tested by web-timing.test.js).
  Every 30 s while Now is on screen, with Today at most every 2 minutes
  (`DAY_MS`: each is an answer per class on the server), and sooner at the
  card's marks (`nextChangeAt`, `refreshAt`): never under 5 s from now nor
  30 s after the last refresh a mark brought (a leave-by a late bus keeps
  sliding would ask every 5 s; the Mac app and the trip engine wait 30 s
  too), and a mark the answer already got past doesn't count. A timed
  refresh waits for one on its way; the page shown again asks anyway, as
  that call may have hung while the phone slept, and a refresh that ends
  after a newer one started is dropped. After the service worker's kept
  copy came instead, it tries again in 8 s, then 16 s, while Now is on
  screen, and then leaves it to the timed refresh: a struggling server
  isn't helped by more. Back online, only the tabs on screen ask. The card
  goes with where the phone is only when location is already allowed, and how
  depends on whether someone is waiting (a launch, a return to the app, a tab,
  a chip, a pull; ADR 0033 says why):
  - *Someone is.* It is asked for at once with the place known: the page's last
    fix, else the browser's own copy, under 10 minutes old, or with none
    (`placeNow`). When that is over a minute old, a new fix (8 s at most) is
    asked for too, and one more `next` goes with it when the first went without
    a place (or with one the API drops, over 200 m) or it's over 50 m away
    (`followFix`). Today's list always has the place its card has: a second
    `next` takes a second `day` with it, and a first one without a usable place
    goes alone, its `day` held until the fix comes, fails or is given up
    (`holdDay`), or until that `next` fails. Until then the line under a card asked for
    without a usable place says "Finding where you are…". Another request, a
    button on the card, or leaving the tab drops it.
  - *Nobody is* (the 30 s refresh, a mark). It waits up to 1.5 s for the fix and
    asks once: walking, two requests a refresh would bring the same answer.
    Today's list goes with it every two minutes (`DAY_MS`), and sooner when it
    is behind the card (`listNeeds`): one asked for without a place goes again
    with the first `next` that has a usable one, and one that failed, came from
    a kept copy or never reached the page goes again with the next `next`. After a
    second failure in a row it goes every two minutes instead, until one is fresh
    (`listFailures`): a server that is down is asked for the list six times in ten
    minutes. A kept copy doesn't say what place it was made for, so none counts as
    fresh, and a second `day` answered from one never replaces a list already there.
  - *What the list costs.* A `day` asks NUS for arrivals at the stop every later
    class today starts from (`dayPlan`), which a `next` doesn't. With three
    classes left that is two calls more, at most once in 120 s: until then a
    later class is answered from the kept copy (ADR 0035). Counted on the fake feed on 23 December 2026, three
    classes left, 3.12.2 against this rule (`next` / `day` / arrivals calls; LTA
    none in every row):

    | | 3.12.2 | Now | The extra calls |
    | --- | --- | --- | --- |
    | Opened, place fresh or under 50 m off | 1/1/4 | 1/1/4 | |
    | Opened, no place or one too vague, a fix in 0.3 s | 1/1/4 | 2/1/4 | |
    | The same, a fix in 6 s | 2/2/4 | 2/1/4 | |
    | Opened, place 100 s old and 400 m off, a fix in 0.3 s | 1/1/4 | 2/2/6 | the stops by the old place |
    | The same, a fix in 6 s | 2/2/4 | 2/2/6 | the stops by the old place |
    | Opened, a fix only after 9 s, then one refresh | 2/1/5 | 2/2/5 | |
    | Back after 60 s, 400 m on, a fix in 0.3 s | 2/0/3 | 3/1/4 | the stop by the old place |
    | The same, a fix in 3 s | 3/1/6 | 3/1/4 | |
    | Opened ten times in two minutes, 60 m on each time | 12/1/14 | 14/2/13 | |
    | Walking for 150 s with the page open | 6/2/19 | 6/2/17 | |
    | Open for ten minutes | 21/5/52 | 21/5/50 | |
    | The same, every `day` from a kept copy | 21/5/52 | 21/6/52 | |
    | The same, every `day` failing | 21/21/42 | 21/6/42 | |

    What bounds it: a new fix is asked for only when the place known is over a
    minute old, so the second pair goes at most once a minute, and only for someone who
    opened the page or tapped, over 50 m on.
    `web-feed-calls.test.js` replays the page's requests through the Worker with
    three classes left and pins the counts.

  The browser's copy is asked for with `timeout: 100`, not 0: on a new page
  Chromium asks its browser process for the position it holds, 0.2 ms away, and
  a timeout of 0 fires first (seen on 23 December 2026). `acc` is the
  accuracy plus a walk's worth of the fix's age. The Stops tab and "Go later"
  send the place known, and a new fix there waits for their next request.
- **Now in a wide window keeps its two panes from the first frame.** At 800 and
  over, the last day plan kept decides (`drawKeptDay`): today's with rows shows
  them, an earlier day's with rows or none kept shows "Today" over three
  skeleton rows, and one with nothing in it means one column. The two kept
  copies are read before the first draw, for 50 ms at most. The day's answer is
  drawn when it comes, before the card or after it. An empty one waits for the
  card, so the page becomes one column once. One that fails takes the
  skeleton away and keeps the panes: the line under it ("Updated …") moves to
  the top of its column, as `NowSide` sets the list's height and the space under
  it (`--side-h`, `--side-gap`) to nothing. Narrower, Today is under
  the card, so it waits for it.
- **The sky and Today start from the horizon's measured place.** `useSkyEnd`
  (`account/sky.js`) sets `--sky-end` and `--sky-top`: the sky is painted down
  to the horizon, and at 800 and over Today and the line under it start just
  below. "Couldn't update", the search box and the install hint come and go
  above the card, and in a page no taller than its window they move the horizon
  without resizing the body. So it watches the size of everything above the
  horizon and what joins or leaves the tab, as well as the horizon and the body.
- **The first launch asks early** (`app/early.js`). With no service worker in
  control, the app's modules take a second or more to come on a slow
  connection. This small script, not a module, runs before them and sends the
  launch's own `next` and `day`: with the browser's copy of the place, the clock
  and the language, as the app would. With no usable place but one on its way,
  it sends `next` alone. It leaves the replies on their way and the
  place it used in `terminusAsked`, which the launch's refresh takes over once
  (`takeEarly`), so nothing is worked out twice and nothing can be sent twice.
  A page the service worker controls has its modules already, and the script
  does nothing.
- **The last card, on reopening.** The service worker's copy of the card is
  drawn at once. Once old (`isStale` in `account/preview.js`: past its
  `staleAt`, from an earlier day in Singapore by its `asOf`, or with no card),
  it is marked so, whatever it was (a trip, a ride, "You're here", no classes):
  the heading and title in the muted ink, "Updating times…" for the rest, no
  countdown or ride progress, and under it when it is from. A card that ages on
  an open page is drawn the same (`OldCard`). The next trip's place is held with
  bars (`JourneySkeleton`), shaped like the kept trip or, with none, like the
  usual one, so the fresh card doesn't push Today down. One from an earlier
  day isn't shown, nor is that day's plan: a dimmed class that isn't today's
  would still be read. Offline with nothing newer, the page says so. If the fresh answer fails, today's kept plan answers when
  it has something left (`offlineNext`); otherwise the old card stays and says
  "These times are old" until an answer comes. How far this device's clock is
  out is worked out from the kept reply itself (its `Date` against
  `x-terminus-cached`, `noteKeptDate`), until this visit's first live reply.
- **Old times in Today.** The rows go to the muted ink, time and title too,
  when the list was answered 15 minutes ago or more, or when the Next card is
  old and the list was answered before that card went old (`todayOld` in
  `account/preview.js`). A card goes old at its `staleAt` or at the midnight
  in Singapore that ends the day it was answered, whichever comes first
  (`goesOldAt`), so last night's card says nothing about a list answered after
  midnight. `dayAt` is when the server answered the list, by the server's
  clock; a kept copy brings its own time (`x-terminus-cached`). A favourite's
  card beside the list says nothing about it. Under the line that answers from
  the kept plan, the old answer still counts (`under`). `Today` redraws at the
  next of the two moments, and a card when it goes old, by the server's clock
  (`useRedrawAt`). A reply can move that clock back while the page waits, so a
  timer that fires early waits again. It never waits longer than 2^31 - 1 ms
  (24.8 days): a browser fires a longer timer at once, so with the device's
  clock a month behind it would spin.
- **What was last pressed stays** (`app/pressed.js`). A × in Today, its Undo,
  and the card's "Not going", "Not on campus today", "Back on campus" and
  "Undo" are each noted when pressed, with the time the server answered. For a
  class, the newest press that did not fail decides over any list asked for
  before that answer (`asShown`); a list asked for after it is believed. So
  the list itself is never edited: a removal that fails is forgotten and the
  row is where it was, and a row an undo brings back goes by the order it was
  removed from, then by its start.
  - *A day off is a press of its own* (`stateOf`). It hides the rows that are
    on the list and "Back on campus" shows those again, as on the server: a
    class removed on its own before it stays off. The press remembers the day's
    rows, since the lists after it have none.
  - *A press ends* when a live list asked for after its answer says otherwise
    (`believe`): the class was put back on the phone, or the removal never
    arrived. A list asked for while a day off may have been in force says
    nothing about an undo, whichever day press came last.
  - *A failure is said when it shows* (`isLost`): the press failed, nothing
    pressed since asks for something else, and the screen is not as it asked.
    Of two removals of one class that both fail, the last to fail says so. The
    words go once the screen is as asked after all (`dropUntrue`): a removal
    whose reply was lost but which the server took, at the next list. Once its
    day is over in Singapore a failure says nothing and brings nothing back.
  - *A class not on any list yet* ("Not going" before the first list) gets its
    row from the card (`rowOf`), and one taken off from a notification from the
    list on screen or kept, so its undo has something to show.
  - *A press belongs to the day of its list.* The server reads a key as
    today's, and `home:…` and "Not on campus today" fit any day, so a list or a
    card from an earlier day in Singapore takes no presses: past midnight its
    buttons go, and one pressed before the page is drawn again sends nothing
    and asks for the new day instead. The page knows the day from its
    last five answers (`noteServerDate`), so moving the device's clock near
    midnight can make it wrong until new ones have come.
  - *Reopened with nothing newer*, the kept card is not shown when it is for a
    class taken off. The kept list answers with what is left, and with nothing
    left the card says "Not on campus today" or "No more classes today", as the
    server would (`sayRemoved`): the first only when the day off is what took
    the classes away (`isDayOff`), the second when each was removed on its own.
    A press from yesterday says nothing today.
  Each press is also kept beside the kept answers (`/app/pressed/…` in the
  worker's data cache), for a page closed before the next list. One still
  waiting for its answer then counts as answered when the page opens again.
  The worker notes a "Not going" on a notification the same way. The
  notification carries the mark it was shown under (below): with another one
  current, or none, the tap sends nothing and opens the app.
- **When something was asked for** is one count for the page and its worker
  (`stamp` in `app/pressed.js`): the device's clock, but always past the last
  one given, so putting the clock back leaves the order right. The last one is
  in `localStorage` (`terminus.last-asked`), which every tab shares, and is
  also read from what is kept. The page sends it with each request the worker
  handles (`x-terminus-asked`; the server ignores it), and the worker writes it
  on the copy it keeps. A request without it, as the account page sends, takes
  the next number of the same count (`nextAsked`). An older answer never replaces a newer copy, one write
  at a time for each path (`keepAnswer`). A copy over 30 s "newer" is not one
  that overtook this answer, as the page waits 20 s for one, so it is
  replaced: a count from a clock that was fast can't hold a copy for good.
- **The answer to a press is the newest card there is.** The worker keeps it in
  place of the card it had (`pressAnswer` in `sw.js`): for `/api/me/signal`,
  `/api/me/step` and `/api/me/once`, under the plan, the favourite or the stop
  the press was for. It counts as asked for when it arrived, so a card asked
  for earlier never replaces it, and a copy in another language goes. When the
  replies to two presses cross, the later press's card stays. The page holds
  to the same (`pressAnswers` in `app/app.js`) if a copy could not be written.
- **Whose the kept answers are.** A random mark in the worker's lasting
  storage (`/whose` in `state-v1`) stands for the account signed in, and is
  replaced before and after every request that changes it (`forgetData`). Each
  answer and press is kept with the mark from *before* its request went out.
  It is written only if that mark is still the current one, and read, by the
  worker or the page, only under it. So nothing rests on what one worker
  remembers: an answer that an older worker brings home after a newer one
  changed the account is refused, and one written in that instant is never
  read.
  - *Forgetting never needs a write* (`forgetData`), since storage may be
    full. From its first step the worker takes no mark as current. It deletes
    the answers, then writes a new mark; if it can't, it deletes the old one,
    and failing that too, it goes on taking none as current until one is
    written.
  - *With no mark* that can be written (`openData`), requests go to the server
    and their answers to the page. Nothing is kept, and nothing kept is read.
  - *A change no worker saw* (a page opened with a hard reload has none):
    `apiTagged` tells the worker. And if `/api/me` names another email than the
    copy kept under the mark, the worker forgets everything and tells the pages.
  - *Two accounts without an email* can't be told apart that way, only by the
    worker seeing the change.
- **When the account changes in another tab.** Signing in or out drops the
  kept answers and presses, and the worker then tells open pages (`account`).
  The word says only that something changed: the page reads the mark, then asks
  `/api/me` who is signed in (`accountChanged`). The same email is the same
  person, and so is an email where there was none, since a sign-in from an
  account without one always joins it (`foldingFor`), if that was the only
  change and the page heard of it. Then the presses stand and are kept again
  under the new mark, but for any made between two changes. For anyone else, or
  no answer in 4 s, the list, the card, the places and the presses go and the
  page asks again; signed out, it goes to sign in.
  - *Not knowing is a state of its own* (`me` is null). No press is written
    and the account from before is not assumed. The page asks again with each
    refresh; the presses made meanwhile are kept once it knows. If a press
    from before then fails and its class is back, that is said. The words go
    if the account turns out to be another.
  - *While a change is being worked out* only `accountChanged` says who is
    signed in. A refresh then doesn't ask (`askWho`): its answer could come
    first and pass the presses of the account between to the new one.
  - *Settings* closes and loads afresh for anyone else (`forgetProfile`). A
    late answer about the earlier profile is dropped. Until the page knows who
    it is, nothing about a profile is asked or sent (`holdProfile`): an edit
    then goes for the same person and is dropped for anyone else.
  - *A save lost over a change* is said, whether it had been sent or not, unless
    another account is known by then (`sayLate`); the words go if it turns out
    to be another. One whose reply was lost is first looked for on the server.
  - *A page that missed the word* finds the mark replaced when it goes to keep
    its next press. It keeps nothing and asks.
- **Pull to refresh** (`app/pull.js`, numbers tested by web-pull.test.js).
  On Now, Nearby and the Stops tab, by touch only: the sky stretches, and
  the horizon's own bus (or one in the tab's first service's colour)
  drives to your stop, then pulls away while the tab fetches. One fetch a
  pull, of what the tab asks for anyway, and none when its times are
  under 15 s old (`PULL_FRESH_MS`, the API's arrivals cache): the pill
  says "Up to date", on Stops with when the timed refresh brings new
  times. The Android app does the same by the same numbers. The page has
  `overscroll-behavior-y: none`: Chrome's own pull reloads the page and
  Safari's bounce fights this one.
- **Saving a change** (`edit` in `account/profile.js`). A tap that says it all
  is sent at once. One of a run (a stepper, a time) waits 400 ms for the next,
  or goes when its field is left, the page changes or the browser hides it. One
  `PUT` is in flight at a time, so ten quick taps make two. A change that
  saves says nothing: the control already shows it. The toast says "Saving…"
  after a second with no reply, until nothing is left to send, never over a
  message with an "Undo", nor for 4 s over a "Not saved" (`lostShows`):
  another change saving does not hide that one was lost. After those 4 s the
  next save clears it. The app's own edits (the language
  it follows) and pins, whose star says it, don't say "Saving…" either; a failure
  is always said, and takes back only what was in that save.
- **Starting without an email** (`account/app.js`, `onboarding.js`). The tap on
  "Use terminus in this browser only" shows setup's first step at once and makes
  the account behind it; the page doesn't reload. No account is made before the
  tap.
  - *One account a page.* A page that has held an account never shows the form
    again: signing out, or word that its session ended (`campusRefused`, from
    the service worker), forgets it and reloads (`leaveAccount`), so the next
    account made in the tab starts from empty memory. The service worker drops
    its kept answers before it sends that word, so the reload can't find the
    old account in them. And the page reloads for it once at most: the mark
    `terminus.ended` in the tab's storage outlives the reload, and goes when
    the form is next shown. With the mark there, or storage blocked, the page
    says "You’re signed out." with a button instead (`sessionEnded`).
  - *What is chosen meanwhile* is a queue of changes on an empty draft
    (`startDraft`). The reply's `profile` and `profileVersion` become the base
    (`startProfile`) and the queue goes in one `PUT`. `/api/campus` is asked for
    then too, two steps before the list is needed.
  - *A failure* leaves the step and the choices, and says "Couldn't create your
    account." with "Try again" on whichever step is open. It never tries by
    itself: a lost reply may have made an account. Import, the last button and
    "Skip setup" need the account, so they wait for it, or try again after a
    failure. The last two leave setup, so while they wait the button tapped says "Starting…" and the
    rest is dimmed and inert: the reply never ends setup under someone still
    using it. Any of the three still waiting after 3 s says "Still making your
    account…" under the step line (`.ob-wait`). An import that ends after its
    step was left moves nothing.
  - *Steps don't wait for their saves* (`saveSoon`). One that was lost, and that
    one read of the profile doesn't show as made, goes
    again with the next; one the server refused is said. If the last save fails,
    the app opens anyway and says "Not saved." there (`SAY_KEY` in
    `sessionStorage`).
- **Settings** is the account page's own: the `Settings` component in
  `account/settings.js`, its pages in `account/settings-pages.js`. The
  account page draws it after sign-in and setup, with its widget preview; the
  app draws it the first time Settings opens, without the preview (Now has the
  card) and with Sign out or Add an email in Account. Both read and change one
  copy of the profile (`account/profile.js`), which the map's "Save as place"
  changes too, so a place saved on the map is in Settings at once. A copy
  Nearby, Stops or the map has loaded is shown at once, the first time Settings
  opens too; with none, Settings waits for it. It's fetched afresh behind each
  opening (it may have changed on another device), unless a change here is still
  waiting to be saved.
- **Settings' pages.** A list in three short cards with headings: Your day
  (Your trips, Timetable, Favourites, Notifications in the app), Account
  (Account, Devices) and Display (Language and time, and Appearance, whose
  Auto/Light/Dark switch is on its row, with no page). Links under the list
  open About and Send feedback, and go to Privacy and Status. Each row has a line
  saying what's set, opening its page. The page is in the address (`#trips`
  on the account page, `#settings/trips` in the app), so the browser's Back
  returns to the list. On a phone the page slides in over the list; from
  900 px wide they sit side by side. On a phone, in the app (web and
  Android), the list's title and each page's sit in the same slim band of
  the hour's sky, ending on the low hills, so opening a page doesn't change
  the top; it turns with the phone's clock each minute, whatever tab is on
  screen. The installed app on an iPhone, which has
  no browser swipe, goes back on a swipe from the left edge. "Notify me when
  to leave" is under Notifications. Send feedback posts a note to `/api/me/feedback`
  as `kind: 'other'`; a wrong answer is better reported from under the card,
  which attaches it. The page is laid out as a message (From, the note, a
  counter and Send). Under it, "A better stop for a building" takes
  a building (or a room in it), the stop you use and why, as `kind: 'stop'`
  with `venue` and `stop`: kept as feedback with the reason `better-stop`
  and the suggestion as its `context`, and emailed with the entry for
  `data/src/venue-stops.json`, ready to check and paste. A building the
  table doesn't know, or the stop (or its opposite stop) it has already, is refused. Feedback needs a note, a wrong-answer report a reason or a
  note, and both an account with an email, so the operator's inbox only gets reports that
  say something, from someone who can be answered; an anonymous account is
  asked to sign in instead. (`reply_to` on old feedback rows is from when an
  anonymous account could type an address; nothing writes it now. The data
  export and the dashboard still read it, so they rely on migration 0010.)
- **12- or 24-hour times.** The profile's `clock` (`auto`, `12`, `24`)
  is the account's choice, set in Language and time or in setup. The server
  words every card in it (`hour12()` in next.ts: the profile's choice, else
  the request's `?h12=1`) and says which on the card (`card.h12`). Each
  client keeps a copy (web `dom.js` `hour12()`, Android `Clock`, Mac
  `Clock`) so the times it writes itself, and the widgets, match; `auto`
  follows the device.
- **Which language a reply is in.** The profile's `lang`, when set, wins
  over the request's (`useProfileLang`): `?lang=`, then the website's
  `terminus-lang` cookie, then `Accept-Language` (any `zh*` is Chinese),
  else English. It rides in an AsyncLocalStorage set once per request, so
  formatters call `m()` rather than pass a language down; outside a
  request (tests, the cron) it's English. Every `/api`
  reply says what it was written in (`Content-Language`, from `index.ts`).
  An app that switches language asks again at once, before its debounced
  profile save reaches the account, so that reply is in the old language.
  Android keeps today's list with the language it says (`Store.dayLang`),
  fetches it again while that differs from the app's, and reloads the card
  and the list once the save has landed (`langSaved`).
- **Now.** A search button at the end of the chips opens "Go somewhere
  else" (account/search-box.js, ranked by search.js, over `/api/campus`'s
  destinations); a pick shows its card under a chip of its own. "Is this
  wrong?" under the card opens a bottom sheet (account/preview.js
  `Report`, a modal `<dialog>`): the answer it's about, the reasons as
  chips, a note, and who the reply goes to. The chips are the card's
  `reasons` (`reasonsOf` in card.ts), only those that fit what the card
  has: "Bus never came" a bus to catch, "Wrong stop" that or the bus
  you're on, "Times were off" and "Walk is longer" any trip (a walk is
  weighed against a bus), "Wrong class" always; a card without `reasons` (from an older server) offers them all. It sends to
  `/api/me/feedback` and then says so in the sheet, which is the only
  confirmation; Android's sheet is the same. When the card has `fromNus` (a shuttle's live NUS
  time, decided in card.ts), picking "Bus never came" or "Times were off"
  adds a note that those times are NUS's, and Send reads "Send anyway".
- **Nearby** (app/app.js `NearbyArea`, ADR 0017). A tab of its own: the
  stops around you as their signs (`/api/me/nearby`), asked for when the
  tab opens and every 30 s while it's on screen, never otherwise. It is asked
  for with the place known, as Now is, and once more when a new fix is far from
  it. With none known it waits for a fix, 1.5 s at most, under "Finding where
  you are…", then asks with none: the server answers with the home stop, or
  says what is missing. Opening the tab asks for location when that isn't
  decided; a poll never does. Without the permission it says "Allow
  location…" and sends nothing, on opening or on a refresh: people who
  refuse it cost NUS no calls here (rule 2). The phones do ask then. A browser that doesn't report
  permissions counts as not decided until its first fix or refusal. A stop's
  name opens its board in the Stops tab, a row its service's line there,
  and the star on its sign pins it. Any other stop is on the Stops tab,
  from the tab bar. Which tab an address opens is `app/tabs.js`. A sign
  (`app/sign.js`, also the Stops tab's pinned stops) marks an estimate
  "~" in both languages, since in a column of figures "约" reads as part
  of the next; a screen reader hears "about", and an estimate is never
  "Arriving" or "now", only "~1 min". The star shows only once the pins
  are known, so it can't read wrong or unpin. Before they are, the Stops
  tab draws as many shapes as this browser last saw pinned for this
  account (`keptPinCount`, in `localStorage`).
- **Stops tab** (app/buses.js). Its home is the search, then the pinned
  stops in one card, a page each, as Nearby's signs (`/api/me/stops`,
  refreshed every 15 s while the home is on screen), then every service in
  `/api/campus` `routes`, which opens its line (`/api/line`). A pinned stop
  with nothing running lists the services that call there as a board lists
  them when they've stopped (`?stopped=1`): greyed words, the badge in its
  colour, why and when each starts again, each opening its line. The card is
  as tall as the tallest answer so far, or the page on screen when taller; a
  skeleton never holds it open. A stop opens its own page
  (`#buses/stop/<code>`), a service its line (`#buses/line/<svc>/<stop>`).
  The stops around you aren't here: they're the Nearby tab's (ADR 0014, 0017).
  The services' counts of buses out (`/api/lines`) are asked for at most
  once a minute, since each ask reads every service from NUS; a count a
  service's own page got since is shown instead of the list's older one.
  Each answer keeps `at` (when this browser fetched it, for fetching
  again), `got` (the same on the server's clock) and `asOf` (when the
  feed's answer is from, only for "Updated 5 s ago"): times are counted
  down from `got`, never `asOf`, as the server has counted them to its
  own now (`aged`). Older than two refreshes, they're faded, a long-due
  bus has no time and a live one says "Last known". A pinned stop whose
  page is open beside the home isn't asked for as a card (rule 2: each
  stop once per 15 s); its card takes the page's times (`withBoard`, as
  Android does), keeping its own words, its later timetable guesses
  counted on past as many as the board shows, in whole seconds toward
  zero as the apps count. A call that ends after a newer one never puts
  back older times.
- **What the browser keeps.** The website's modules read and write
  `localStorage` and `sessionStorage` through `assets/storage.js` (`local`,
  `perTab`): blocked storage (private browsing, site data off) reads as
  null and a write returns false, so each choice just isn't remembered.
  The classic scripts in `<head>` (`i18n.js`, `theme.js`, `errors.js`)
  can't import it and keep one read and one write of their own.
- **Theme.** Appearance's switch chooses light, dark or the device's own, for this
  browser only (`localStorage` `terminus-theme`). `assets/theme.js`, in every
  page's `<head>`, sets `<html data-theme>` before the page draws; `site.css`
  has the dark colours under both the device's dark mode (unless
  `data-theme="light"`) and `data-theme="dark"`. The map follows it too.
  Now's sky is drawn by Now's tab, up behind the header, so it fades and
  zooms with its hills when the tab changes; its ink reads at 4.5:1 over
  every hour's sky (large words at 3:1), and small coloured words sit on
  a chip of their own. `html` and `body` both have `overflow-x: clip`:
  on `body` alone CSS hands it to the window as `hidden`, and a Settings
  page mid-slide widens the window.
- **Calls to the API** (`account/dom.js` `send()`, `api()`). A read gives up
  after 20 s and a write after 60 s (an import or a save can be slow on a
  phone, and the server may finish it after the page gave up): Wi-Fi that
  drops everything, a lecture theatre's or a captive portal's, would
  otherwise leave "Checking…" up for minutes under a pile of hung calls. A
  reply that isn't a JSON object (a portal's sign-in page, a proxy's error)
  or a body cut off part way counts as no answer; only a 204 stands for
  `{}`. A 429, or a 503 with `Retry-After` (one without is a proxy's, a
  plain failure), quiets its scope until then: sign-in, sign-out and
  pairing are their own scope, so a 429 from the app's polling never stops
  a sign-out. The API's errors are lowercase phrases for API users; the
  page shows them as sentences.
- **The device's clock** can be off by minutes, and every countdown
  compares the server's times with it. Each reply's `Date` header, minus
  this clock when it arrived, is a reading of the error; `Date` is whole
  seconds and read late, so a reading is at most the truth, and the
  largest of the last few is the guess (`skewOf`), ignored under 3 s. A
  reply the service worker kept says nothing about now. `serverNow()` is
  used wherever a server time meets now; the clock style is kept in
  `localStorage` (`terminus.clock`) so the first paint has it.
- **Signing out here** (`forgetAccountHere()`, also on a 401 from a session
  ended elsewhere) drops what this browser kept of the account: the places
  searched for, the pinned stops' count, the account's language as last
  applied, and the push subscription, waiting at most 2 s for the push
  service. The look (language, theme, clock) is the browser's
  and stays. `/account/?next=` only ever goes back to `/app/`, never to
  another address.
- **Guards in Settings.** A NUSMods link shared to the app only fills the
  import box: any page could link there, so the person presses Import. "Pick
  the stop nearest me" finds it in the browser and never sends the location.
  Where a slow reply could land after a newer one (the preview after a save,
  the choices after an Undo), only the newest asked for is drawn. A class
  row finds its class by what it is, not its place, since every save
  answers with the server's copy sorted its own way. A language is saved to
  the account first, and only then applied: applying reloads the page, which
  would hide a failed save, and the next load would follow the account's
  old choice anyway. A pairing code is checked for use every 4 s while the
  page is visible, at once when it's shown again, and counts down by the
  server's clock. A problem stays in its toast until closed; a plain
  message lasts 4 s and never replaces one with Undo.
- **Screen readers.** The card's parts tick, but only one line speaks
  (`Say`): the card in a sentence, minute by minute at most, and not while
  its tab or the browser tab is hidden. The search box says how many
  results half a second after typing stops, not at every letter; it
  replaces `<datalist>`, which listed everything at once and couldn't say
  where a room takes you. "Is this wrong?" keeps a reason picked earlier
  only while the answer on screen still offers it.
- **Small looks with a reason** (`account.css`). On the dark theme's orange
  a switch's knob is dark (white was 2.3:1). A stop's sign is never
  inverted: a near-white plate in the dark glared off every stop. Settings'
  list pane is at least 20rem and wider when the card's trip line needs it,
  as its stops don't shrink. The page's fade-in fills `backwards`, not
  `both`: a transform kept after it would pin the widget's bar (`.peek`) to
  `#app` instead of the screen. Windows' contrast themes get the system's
  colours for what's on.

- **Timing marks** (`account/dom.js`, `assets/send-timings.js`; the server's
  side is in [analytics.md](analytics.md#app-and-website-timings-switch-timing-rows-clienttiming)).
  `startTiming` notes when a wait begins, and `endTiming` ends it on the first
  animation frame after the state that shows the content. The wait is dropped
  when the page is hidden, when a request it needs fails or when the user goes
  elsewhere, so a number is always a wait someone sat through. Finished ones are kept in memory
  (`timings`, 200 at most) and as `performance.measure` entries of the same
  name, which DevTools and `scripts/perf/web.mjs` read. They live in `dom.js`,
  not a module of their own, because a module is one more request on every
  launch.

  | Metric | From | Until |
  | --- | --- | --- |
  | `launch_first_frame` | the navigation's start | the tabs and the first tab's skeleton drawn |
  | `launch_first_card` | the navigation's start | a card on Now that isn't old, kept or fresh |
  | `card_settled` | the navigation's start | the second answer drawn, or no second one to come. Never sent |
  | `launch_old_card` | the navigation's start | the kept card, marked old. Never sent (`NEVER_SENT`) |
  | `launch_fresh_card` | the navigation's start | the card from this launch's own answer |
  | `start_tap_next_screen` | "Use terminus in this browser only" | setup's first step |
  | `start_account_ready` | the same tap | the new account's reply. Never sent: the apps only log theirs |
  | `onboarding_first_card` | setup's last tap, or Skip setup | the first card asked for after it |
  | `tab_switch` | the address changing to the tab's | Now: a card. Nearby: "Updated hh:mm". Stops: the counts of buses. Settings: its rows |
  | `map_first_frame` | the address changing to the map's | the first frame with the route lines |
  | `map_first_bus` | choosing a service | "3 buses on D2" |
  | `profile_save` | the last change made | the reply to the last save |
  | `request_total` | asking the API | the reply's last byte; one request in ten, at random |

  - `start` is `cold` for the first of its kind since the page loaded, each tab
    being a kind, and `warm` after. It is decided as the wait starts, so one that
    was dropped makes the next `warm`; one begun again before its end keeps its
    own.
  - Once a request has failed, the next try ends nothing: its time would be the
    retry timer's. The service worker's copy in place of a live answer counts as a
    failure for the waits for a fresh card, since the page can't tell a slow
    network from a failed one. Live buses that are not available or out of date
    count as one for `map_first_bus`.
  - A page opened out of sight keeps no wait from before it was looked at.
    Chromium says so itself (`visibility-state` performance entries); elsewhere
    `assets/errors.js`, the first script of `/app/` and `/account/`, notes it
    (`terminusOpenedHidden`). With neither, no such wait is kept.
  - `request_total` counts only replies that crossed the network, and none during
    which the page was hidden. A `no-store` reply did, unless it has
    `x-terminus-cached`. Any other must have a `transferSize` above 0 in its
    Resource Timing entry, and one with no entry is left out. `transferSize` alone
    won't do: through the service worker, Chromium gives 0 for a live reply too
    (seen on 23 December 2026). So live `/api/campus` replies, which are not
    `no-store`, are never counted once the service worker controls the page.
  - The waits for a card end only on an answer to the launch's own request, or to
    the same one asked again when a better location comes. Asking again for any
    other reason (another place, a button on the card, a pull) drops them.
  - `app/early.js` may have asked for a launch's card and day before the app's own
    code was here (see "The first launch"). `request_total` then starts when it
    asked.
  - Nearby's wait ends on its first boards, wherever they are for. It is timed
    only when location is already allowed or refused: until then the wait would
    hold the browser's question. A browser that doesn't say which
    (`navigator.permissions`) times none.
  - A launch on another tab times no card, and a link into a tab's own pages
    (`#buses/stop/…`) times no tab.
  - The day plan shown offline isn't a card here.
  - `onboarding_first_card` runs across a page load. `carryTiming` leaves the
    metric's name and its starting time in `sessionStorage`, and the next page
    takes them out as it starts.
  - A tab is timed to the frame it is put on the page, where its fade starts.

  **Sending.** Every live `/api/me` answer says whether timings are wanted
  (`x-terminus-timings`). `on` loads the sender with `import()`; until then
  nobody downloads it, and it is not in `SHELL_FILES`. The reply to a batch says it
  too. `off` from either stops the sending and drops what waits.
  An answer that doesn't say changes nothing. A batch goes on a timer or as the
  page is put away, at most one a minute for the whole browser
  (`terminus.timingsSent` in `localStorage` holds when), of a random 20 when
  more wait. It has no cookie and is never tried again. "Send crash and performance reports"
  turned off silences this too.

  **The service worker** passes a live reply through as it came. In the copy it
  keeps, it adds `x-terminus-cached` and takes `x-terminus-timings` out, so the
  page can tell a copy by the first and could learn nothing from it by the
  second. It leaves the `POST` alone. Going from a page it controls to another
  address, Chromium often loses a request made on the way out, whether by
  `fetch` with `keepalive` or `sendBeacon` (seen on 23 December 2026), so that
  batch may be lost; hiding or closing the app sends it.

- **Install.** `/manifest.webmanifest` has `start_url` `/app/`, the icons in
  `assets/icons` (drawn by `apps/android/store/render.swift`), and a share
  target that opens Settings with a shared NUSMods link ready to import. On an
  iPhone in Safari, the page explains Add to Home Screen, since iOS never
  offers it. A web app on the Home Screen has its own cookies, so it signs in
  once by itself. The sign-in code is typed there; the emailed link would open
  in Safari. `/account/?next=/app/` comes back to the app after sign-in, and
  `/account/?add=1&next=/app/` adds an email from the app's Settings.
  Setup on the way to the app installs `/sw.js` while it's filled in, so the app
  opens from its kept shell the first time too, and its last screen fades out
  while the last save is on its way: it comes back if the save fails or takes
  over a second.
  Opening `/app/` with no session cookie is redirected there by the Worker
  (`signInFirst()`, on `Sec-Fetch-Dest: document`, or `Sec-Fetch-Mode:
  navigate`: a navigation Chromium passes through a service worker has the
  destination `empty`), so the app never flashes
  up before sign-in; the service worker's own fetch of `/app/` still gets
  the page. A session ended elsewhere still reaches the app, whose first 401
  sends it on (`signedOut()` in `dom.js`). Each start asks `/api/me`,
  which renews the session with the same token, so the installed app
  stays signed in.
  *The tabs don't wait for `/api/me`.* The bar listens as soon as it is drawn, so
  a tab tapped before the answer opens at once, with its requests; only Settings
  asks for the profile once the answer is in. With no tap, a launch at
  `#nearby`, `#buses` or `#map` still asks for that tab's content after the
  answer, so a browser whose session has ended sends no more than it must. If the
  answer is 401, `stopTabs()` in `app.js` turns the bar and the open tab off
  before the account is forgotten: nothing more is asked for or drawn on the way
  to the sign-in page. A shared NUSMods link opens on Settings from the first
  frame.
- **Opening and offline.** `/sw.js` opens the app from its kept shell without
  asking the network, and fetches an update behind it, for the next launch
  (ADR 0030). The shell is `SHELL_FILES`: the page, every module it starts
  with and every one a tab loads later (`web-sw.test.js` fails if one is
  missing). The Worker writes the shell's id and each file's hash at the top of
  `/sw.js` (`src/site/shell.ts`, from `SHELL_HASHES`, which
  `cloudflare.config.ts` works out at deploy), and marks `/app/` with the id
  (`x-terminus-shell`). An install keeps nothing until every file matches, and
  takes unchanged ones from the shell before it, else from the browser's own
  cache. `state-v1` holds which shell each open page got, so a page never
  mixes two deploys, and an old shell goes once its pages are closed. Pages
  outside `/app/` get the live files. `signed-out` is a mark: while it's there,
  a launch asks the server first (at most 1 s), whose redirect to the sign-in
  page then comes before the app shows. `assets/zh.js` is kept
  only once a page asks for it (or the browser is set to Chinese), and the
  map's cache drops an old MapLibre or PMTiles once a new one is kept. `/api/me`, `/api/me/next` and `/api/me/day` are
  also network-first, and the last good reply is kept (one per route, place
  and `to`, so a searched stop's card never stands in for the plan's). When the network
  is down, the kept reply comes back with `x-terminus-cached` (when it was
  fetched), and the page dims the card and says so. Signing out, deleting the
  account or a 401 empties the kept replies, and a reply fetched before
  that isn't kept after it (`dataGeneration`). Those replies wait 4 s for
  the network on a slow connection, and a 5xx counts as no network. The
  cache key is built with `String(params)`, since `URLSearchParams.size`
  is undefined on Safari before 17. `/api/campus` comes from its copy at
  once and is checked in the background, with its ETag, once the copy is
  an hour old (the API's max-age); a change replaces it and tells the
  pages, a 401 there is passed on, only JSON is kept (a captive portal's
  200 would break the map for an hour), and offline a copy in the other
  language beats none. The campus map file is kept whole, since the Cache
  API can't keep a 206, then served in the ranges MapLibre asks for and
  checked weekly. Until then the map's own range requests go straight to the
  network, and the whole file is fetched once the map has drawn (the page
  says so with `keep-map`), with `no-store`: Chromium holds a range request
  back while a cacheable download of the same address is on its way (seen on
  23 December 2026). With Data Saver on it isn't fetched, so there is no
  map offline. The weekly check waits while the browser says it is on mobile
  data; one that doesn't say checks as before.
  *Ahead of the first visit* (`mapAhead` in `app/map-files.js`): once a launch's
  own card has been in front for 10 s with no API request on its way, the page
  asks for the whole file, the style and the map's code, at low priority and
  once per page load. Only where `navigator.connection.type` is `wifi` or
  `ethernet`, Data Saver is off, setup is done and there is no copy checked this
  week. Safari, Firefox and Chrome on a computer don't say what they are on, so
  they fetch nothing ahead. A visit to the map meanwhile takes its own pieces
  from the network and waits for no one; the whole file is still fetched once.
  Mediabunny is the dashboard's and never kept.
- **Offline, all day.** Once the kept answer has gone stale (its bus has
  left, or 15 minutes have passed) and the network is still down, every app
  falls back to the day plan it kept from `/api/me/day`: the next class's
  leave-by and how ("Leave by ~13:38 · walk"), "Leave now" once that has
  passed, then the trip home. The rule is the same on all three
  (`app/offline.js`, `OfflineDay.kt`, `OfflineDay.swift`): skip what was done
  or taken off when the plan was fetched, a class 15 minutes after it starts,
  and a trip home at its end (or an hour after it starts); only a plan for
  today counts. All three are tested against `fixtures/offline-day.json`
  on the `/api/me/day` golden. The Android widget's background refresh fetches
  `/api/me/day` hourly to keep the plan current, and arms a redraw alarm (no
  network needed) for the moment the offline line next changes.
- **Push.** `POST /api/me/push` with `{subscription}` keeps the browser's Web Push
  subscription on the session as `web:` plus its JSON, next to where an
  Android session keeps its FCM token. So the Trip object's nudges reach both,
  through `push.ts` and `webpush.ts`. Each push is VAPID-signed with
  `VAPID_PRIVATE_KEY` (a P-256 JWK; `scripts/deploy/vapid-key.mjs` makes one) and
  its payload encrypted with aes128gcm, using WebCrypto only. Make the key once,
  from `apps/api`: `node scripts/deploy/vapid-key.mjs > ../../.private/vapid-private-key.json`,
  then `pnpm exec cf workers secrets update VAPID_PRIVATE_KEY --worker terminus
  --type secret_text --text "$(cat ../../.private/vapid-private-key.json)"`.
  Changing it drops every web app's subscription until each subscribes again.
  A push service answering 401 or 403 is refusing our VAPID signature (RFC 8292
  §2, §4.2: another key than the browser subscribed with, or a token its clock
  reads as expired), so the push counts as failed and the subscription is kept,
  to be renewed with the current key when the app next opens; only 404 or 410
  drops it (RFC 8030 §7.3). Only
  subscriptions on browsers' push services are kept (FCM, Mozilla, Apple,
  Windows): the Worker POSTs to the endpoint, so any other host is refused.
  Each push has a `Topic`, so a newer nudge replaces one not yet delivered,
  and follows no redirect. A 404 or 410 forgets the subscription; anything
  else keeps it. A 401 or 403 is the push service refusing our VAPID
  signature (a key the browser didn't subscribe with, or a clock that reads
  the token as expired): the browser's side is still good, and the web app
  renews it with the current key when next opened. A VAPID key that won't
  parse is logged once per isolate by the secret's name only, since a parse
  error can quote the value.
  On an iPhone push works only from the Home Screen, so Safari shows the
  install card instead. Every open sends the subscription again (it
  belongs to this sign-in, and a browser can replace it), and one made
  with another server key is replaced.
- **Every day, whether or not the app is open.** A Trip object only watches
  once a request asks it to. The Android app asks from its background
  refresh, but a Home Screen web app makes no requests unless it's opened. So
  from 06:00 Singapore time the cron (`armTrips` in monitor.ts) asks the Trip
  object of every user with a push address to watch the day, 400 users a
  run, 20 at a time; each 15-minute run carries on after the last user the
  one before armed (`trips:armed` in KV holds the date and that user, then
  the date alone when the day is done). A Trip object that doesn't take the
  request goes on `trips:retry`, and later runs that day ask only those again. It works out the card, wakes at each
  change and pushes, and on a day without classes it stops. A new subscription also refreshes the card, so a Trip object that
  woke before the subscription existed is asked again; one only sent again at a
  launch doesn't, as the launch's own request has asked.
- **What a push shows.** A web push must show a notification (iOS insists).
  So the web app isn't pushed an idle card, or a trip with reminders off. The
  service worker fetches `/api/me/next` and words the notification as the Android
  app does: the ride, or the next way there after a missed bus; otherwise
  when to leave. Nothing asks what happened. Its one button, before you've
  left, is the card's "Not going": the service worker posts
  `/api/me/signal` `{kind: 'skipped'}` itself, without opening the app (the
  Android notification has the same button). A tap elsewhere opens the app.
  The card gets 8 s (`PUSH_CARD_MS`); past that the notification is the
  plain "Your trip has changed", since a browser allows a push only so
  long and iOS may end a subscription that shows nothing. A worker can't
  read `localStorage`, and `cookieStore` isn't in every browser, so it
  takes the site's language from the cookie `i18n.js` also sets.
- **A new semester.** In the week before semester 1 or 2 starts
  (`semesterSoon` in calendar.ts), from 10:00 Singapore time, the cron
  (`remindTerm` in monitor.ts) pushes each device of a user whose imported
  timetable is an older semester's: `{kind: 'term', title, body, zhTitle,
  zhBody}`, worded by the server in both languages, since the device picks
  its own. Android from 2.5.0 (`fetchesNotice`, by the session's
  `x-terminus-client`) is sent only `{kind: 'term'}` and fetches the words
  from `GET /api/me/notice`, so they don't pass through Google; older versions
  can only show what they're sent. Web pushes are encrypted for the browser
  and keep the words. Anyone who has already imported the new semester, or has never
  imported one, is skipped. It goes once per semester, 400 users a run, with
  `term:reminded` in KV marking the semester and the last user reached, as
  `trips:armed` does. The mark is saved before the batch is sent, so a mark
  that can't be saved sends nothing rather than the batch every run. A user
  no device took (push itself failing, say) goes on `term:retry` and is
  tried again on the next runs, up to eight attempts in all
  (`REMIND_TRIES`), while the batches carry on, so one
  phone that can't be reached holds up no one. Each run stamps the mark
  with its time and the list it leaves with the same, so a list that
  couldn't be saved is set aside rather than sent to again. A retried
  user's profile is read afresh: imported since, they're skipped; with a
  new language, they're told in it. The run starts a person only with calls
  left for all their phones at the worst (`whoFits`: 6 a person and 7 a phone,
  a refused token renewed at each), since someone with one push sent isn't
  tried again. The number of phones comes with the profiles, in the same query.
  Whoever doesn't fit waits first on `term:retry`, at no cost to their tries,
  and while more than a batch waits no new people are read, so the list never
  overflows. More than 1,142 phones fit in no run (`MOST_CALLS_A_PERSON`), and
  that person isn't reminded. A tap opens the timetable settings on the web, and the
  app on Android. The Mac app has no push, so it isn't told.

**When a class really ends.** NUS classes end about half an hour before the
timetable's end time, to leave time to get to the next one. `endOf` takes
NUSMods classes (tagged `nusmods` by `classesOn`, never stored) as ending
`ENDS_EARLY_MIN` (30) minutes early, never less than 15 minutes after they
start: the trip home, gaps long enough to go home in, `/api/me/day`'s `endsAt`
and "In CS2030 till ~11:30" all follow. Classes entered by hand, usual times
and one-off trips end when they say.

**Taking something off today.** Every `/api/me/day` entry not done yet is
`removable`. The apps take it off with `skipped` and its key (swipe on
Android, × in the web app and on the Mac), then show Undo for a few seconds
(Android in a bar at the foot of the screen, the others where the entry was),
which sends `reset`. It's the same whatever the entry is: a timetabled class,
one entered by hand, a usual time or a one-off trip is skipped for today only
(deleting a weekly one is in Settings), and a trip home skipped means staying:
`nextTripFor` plans no trip home after the last class, and in a long gap plans the
next class from where you are. Skipped entries aren't listed; a skipped trip
home isn't an outcome.

**More than class trips.** Today's trips are `classesOn(profile)`:
the imported and hand-entered classes, plus two kinds that are planned the
same way (leave-by, push, "Not going"):

- `profile.usual`: a favourite at a usual time, `{place, day, atMin}`,
  kept apart from `places` so an older app rewriting the places can't drop it.
  The apps no longer add them (a place you go every week is added to the
  timetable by hand); ones already saved are listed in Timetable, where they
  can be removed, and go with their place when it's removed.
- `profile.once`: a one-off trip on a date, `{date, arriveByMin, to, label}`,
  added with `POST /api/me/once` and dropped once its date has passed. A
  date that doesn't exist (2026-02-30) is refused, since it would never
  pass; so is a lesson's date range with one. The clients send the phone's
  `lat`, `lon` and `acc` with it, as for `/api/me/next`, so the plan it
  answers with starts from where you are, not where the timetable puts you.

Each counts as an hour there, for what the planner does next. On an idle trip
the card also offers `away` ("Not on campus today"), which records every trip
left today as skipped with `away: true` (not as outcomes, so a day away never
suggests dropping a class); the free card then says so and offers `back`.
The Android widget's buttons (Timetable, Nearby, and the places you use most,
counted on the phone) switch the widget in place: `WidgetModes.kt`.

## How it works

**Direction is resolved by route order, not by distance.** This is the most
important algorithm here. NUS stops come in directional pairs metres apart,
`X` and `Opp X`. That gap is inside GPS error near dense buildings, so picking
the nearer stop is wrong roughly half the time, and it is the wrong answer
that makes you miss a bus you can see. Instead
[`resolve.ts`](../apps/api/src/answer/resolve.ts) checks whether the destination is
downstream of each candidate in the scraped route sequence, and scores walking
and riding in the same unit (seconds) so the trade-off is legible. On a loop
route both sides technically reach the destination; the wrong side loses on hop
count rather than on a special case.

**Which stops are tried.** With a location, a few stops in range
(`WALK.tripRadiusM`, a 7-minute walk) that have a bus to the destination, at
most `WALK.maxCandidates`: the likeliest to get you there soonest, not the
nearest. A stop a minute further on, or across the road, often has the bus
that goes straight there, where the nearest has one going the long way round
its loop. Which is settled from the route data alone, before any fetch
(`likelyTripS`): the walk to the stop, half a headway's wait, the ride and
the walk on, with walking weighted. The places go in this order (`likeliest`
in `candidateStops`):

- The stop of a bus you chose ("Earlier bus", "Later bus") keeps its place,
  and so does the stop you're standing at, or else the nearest, however
  likely the others look: its bus may be the one pulling in, and it's the one
  you're most likely walking to, which mustn't drop out of the answer on the
  way.
- Then the stops by how sure their shuttles are, with the time known
  (`runsAt`): one running when you'd ride it (now, or by a class's latest
  board) before one running now but not for the class (the one to go by now),
  before one just outside its hours, when the feed may still list a bus:
  about to start, or stopped so lately that its last bus may still be out.
- Then a stop with only a public bus there: turning public buses on adds to
  the answer and never takes a shuttle that has buses out of it.
- Last, a stop whose shuttles aren't running. It's never left out for that:
  the hours are a table kept by hand, and where a place is spare the feed is
  still asked.
- Among stops as sure as each other, the one with the shortest likely trip.

Two more rules keep a place from going to waste:

- A stop where you'd only catch shuttles you can catch at another, a shorter
  walk away, isn't one. That's a further stop up the line, and the next stop
  down the line when the walk on to it takes twice the bus's usual ride or
  more, so that no bus missed at the nearer stop could be caught there. Never
  past the terminal down the line: a run starts there whatever has pulled in.
- Apart from the nearest, the stops none of whose shuttles call at the
  destination itself (they pass a stop near it, see "Where to get off") take
  one place between them, so a stop with a bus there has a place whenever
  there is one.

The likely trip only orders the stops for the places: none is ruled out for
looking slow, since a bus's gap can be twice its headway and a stop's feed can
be down. Over a grid of start points 80 m apart outside the residences, every
stop as the destination and four sets of bus timings (38,000 trips on a
weekday morning), against the best trip from any stop within 800 m: the
nearest three stops within 450 m miss a trip over a minute quicker on 12.7%,
these rules on 7.1% (6.4% against 12.6% on a Sunday), asking about as many
stops an answer (2.12 either way). What's left is a stop
past the range, or a bus that happened to come first at a stop that looked
less likely. Walking to the stop the answer names, that stop stays in the
answer all the way on all but 1 walk in 100; with the nearest three it was all
but 1 in 500.

With no destination (the next buses where you are), where a change of bus can
start, and for a usual stop, it's the stops within `WALK.maxRadiusM`: those
aren't picked by their likely trip. In a residence it's the residence's own stops
(`residenceStops`).
Without a location, the stop the trip starts
from, the stop across the road from it (a crossing further), and, from home,
every home stop. Going home, any home stop is home: a bus to PGP gets you
there as well as one to PGP Foyer, and the leave-by's `toCode` says which
it calls at, so the ride is followed to that stop. The alternative is
another service, or the same one from another stop only when it gets you
there within `WALK.mentionWithinS` of the best: across the road it's usually
the same bus the wrong way round the loop.

**Where to get off.** At the destination stop, or across the road from it
(`off`, with the walk back across in the ride). Going to a stop itself, also
at any stop within `WALK.nearStopM` (400 m) of it by the routed walk
(`nearStopWalks`): a bus that passes close by but doesn't call there gets you
there too. The A2 from Opp KR MRT passes Ventus, 292 m from CLB, and reaches
IT, across from CLB, only on its next run from Kent Ridge Bus Terminal. The
callers pass those stops as `endWalkByStopS`, the walk on from each, as a food
court's several stops are: the ride ends at the stop (`off` names it), the walk
on is the trip's end walk (the card's `walkEnd`), and the ranking counts it as
walking. Choosing where to get off weighs it too (`Target.costS`), and a bus
to a stop with a walk on no shorter than from where you stand isn't one. Home,
a room and a place have their own stops and get none nearby. A stop nearby is
somewhere to get off, never somewhere you already are: standing at Ventus, a
bus to CLB is still one to catch. Which of these stops are asked about is in
"Which stops are tried".

**Changing buses.** Where no single bus goes there, even from a stop a
short walk away, the answer is a trip on two shuttles
([`transfer.ts`](../apps/api/src/answer/transfer.ts)): the first to a stop the second
calls at, getting off there or crossing to the stop across the road. One
change at most, never onto the same service or onto a public bus. Which
change stops to ask about is settled from the route data alone, before any
fetch: each route is ranked by an estimate of the whole trip (half a
headway's wait for each bus, plus `TRANSFER.changeBufferS` to get off and
cross), and at most `TRANSFER.maxFetch` stops are fetched for them beyond
those the answer fetches anyway, all in the one round, through the same
15-second cache. Where no single bus goes, the stops near you that a change
starts from stand in for the one the answer would have had. `scoreOptions`
then times each route on the live arrivals: the first bus as any other, the
second the first one you can catch once the first gets you there, a headway
on from the last the feed lists when it lists none that late. The trip is
as sure as its less sure bus (`worseOf`), so a guessed second bus makes the
whole of it `scheduled` and never ranks it over a measured single bus. A
change counts as `TRANSFER.worthS` of the trip when ranking, as a fare does.
`TRANSFER.mode` `'noDirect'` offers a change only where no single bus
goes; `'beats'` would also offer one where a single bus goes there but a
change is faster by that much, once the answers have been watched
(`docs/analytics.md`, "Changing buses"); `'off'` never does.

The answer keeps one bus in every field clients already read: `bus`,
`departsAt`, `leave.svc`/`stop`/`board` are the first bus, and `arriveAt`,
`toStop` and `leave.arrive` the end of the trip. The second bus is in
`change` (`BusChange` in the API docs), and the detail says it ("change at
Kent Vale to P"), so an app that doesn't know about `change` still tells you
to change. For a class, the leave-by (`forTransfer` in `leave.ts`) works
back from the room: the latest second bus that gets you there on time, then
the latest first bus that gets you to it, and the arrival forwards from that
first bus; a change must leave you `TRANSFER.worthS` more time at home than
a single bus to be the one.

**A loop's run ends at its terminal.** The shuttle loops start and end at
theirs (KRB, COM3, Kent Vale), where the feed lists the run that ends under an
`-E` berth; a public loop ends at its interchange, which can be off campus
between its last campus stop and its first. Riding on past it is the next run,
so it costs a headway (`reach().through`). Rides are `RIDE.secondsPerHop` a
stop, but no faster than `RIDE.longHopMs` over a long
stretch: route P's stops are kilometres apart.

**Every time counts from now.** A stop's arrivals count from when they were
fetched, less the reply's own age (`stampLagS`; see "What the feed looks
like"); `scoreOptions` counts each option from the request (`fromMs`), so a
cached or stale answer's bus is compared with a walk that starts now, and
with another stop's fresher times, on one clock. A stale answer's `asOf`
stays its fetch time. The card is made with the request's now too.

**Operating hours bound every guess.** No guess is more than a day ahead,
unless asked for up to a later time (a class's leave-by, which lines up on
its latest board however far off), and with a service's hours unknown that
is the only bound. A headway guess stepped on from the
last bus the feed lists is an instant, a headway after the bus before it,
and is dropped once it's after the service stops (`serviceEndsAt`): that was
the last bus. With no live time to step from, a guess is a bus due somewhere
in a window a headway wide, from when you can be at the stop, and cut at the
close, since a bus may still come before it. The card shows the window's
middle (half a headway's wait) and the leave-by counts on its end (a whole
headway), so the two read the same guess. For a class the windows end at
the latest you can board, or meet at the close when the class is after it:
the last bus before the close is a headway before it. Before the service
starts, or after it has stopped for the day, the first bus is due within a
headway of the start, and the windows run on from it; for a class, after
that first one they are the windows that end at the latest you can board,
as once the service runs, so its leave-by doesn't move when it starts. The
first one's window runs on to the first of those, so they meet with no
gap: it's at least a headway, and may hold the second bus too. For a class, a
service that starts before the class is kept: at 06:30 the 08:00 class's
bus is one of the D2's from 07:15, not "Services ended". The wait for it to start doesn't count against it when
walking is weighed. With no live times and too late for the usual bus, the
leave-by boards when you can be at the stop, and counts on a bus by the end
of that headway, or by the close.

**Headways are measured, by the hour.** The feed says nothing about a
shuttle's headway, so `data/headways.json` holds the gaps the buses keep:
the median between two buses at a stop on the recorder's days (one bus
running alone counts by its lap), by period (term, exam weeks or vacation),
kind of day (weekday, Saturday, Sunday and public holidays) and SGT hour.
Term is the rest of a semester: the teaching weeks, recess and reading
week (reading week ran like the teaching weeks, within half a minute). The
exam weeks are their own period: in both of semester 1's (Nov to Dec 2026)
the A and D lines ran 2 to 4 minutes sparser at 07:00, 09:00 and 13:00,
denser at 16:00, and D2 every 15 minutes from 20:00 against term's 11; K, R1
and R2 didn't change.
`headwayFor(graph, svc, atMs)` reads the hour asked about, else the nearest hour
measured that day (the quiet early and late hours run like their neighbours,
not like the day's median), else the service's usual one. In the exam weeks,
a kind of day with none measured reads term time's. Any other period with no
days measured, or a day past the calendar, is the longer of
`DEFAULT_HEADWAY_S` and the usual one, so the vacation isn't guessed busier
than term time. The usual one is term time's median, or every period's for
a service term never measured.
Costs with no time (riding on past a terminal, a change's half-wait in
`transfer.ts`) use the usual one. In term the A and D lines run about every
7 minutes on a weekday, 10 to 15 in the late evening and 15 to 30 at
weekends; R1 and R2 every 20, K 40, P an hour. In the vacation the A and D
lines run about every 10 minutes on a weekday (15 to 20 mid-morning and
mid-afternoon, 30 from 20:00) and 20 on a Saturday, D2 every 30 on a Sunday;
K, R1 and R2 as in term. Only days recorded on the line this deploy has
count (`linesOf` in `eta.ts`), so a refreshed route drops its service's
older days: P's redrawn line left it measured only from 2026-12-10, in the
vacation. Refresh it with
`scripts/data/measure_headways.mjs` over the recorder's day files from R2
(`timelapse/YYYY-MM-DD.json.gz`); nothing in it calls NUS. A median is kept
only from at least `MIN_GAPS` (20) gaps; a gap under 30 s is a bunch and one
over 2 h a break in service, and neither counts. Hours are kept only under a
day that has its own median, and the exam weeks and the vacation are each measured on their own days. Every guess
comes from [`departures.ts`](../apps/api/src/answer/departures.ts), and each
estimate counts the headway in force at the bus before it, stepping on
from the last live bus: the card, the leave-by and Nearby guess the same
buses across an hour, where D2 goes from 7 to 11 minutes at 20:00.
With no live times, estimates either side of a bus already chosen meet at
it, so the chosen bus stays among them as the clock moves on. They line
up as far back as the start of that day's service: after a start, they
meet at the chosen bus whatever the feed listed before it, so a leave-by
for tomorrow morning doesn't move when tonight's live times run out. The window
you reach the stop in is one of them, cut at when you get there, so
"Earlier" still has the bus before the chosen one; its bus may already
have gone, so no leave-by counts on it.

**The walk the whole way follows the paths.** With a location, out by the
stops near you and on by the routed walks between stops (`walks.json`); the
straight line with its detour only for a stop or room within
`WALK.maxRadiusM`. A room that close is walked to directly rather than by its
stop. A place with several stops is walked to by whichever makes it shortest
(`wholeWalk`). Walking is free: a public bus has to beat it by
`PUBLIC.fareWorthS` as well.

**A minute in the heat counts for more than a minute at the stop.** In every
choice that trades walking for waiting or riding, each second on foot counts
`WALK.sunWeight` (1.5) times: walking the whole way against the bus
(`walkVerdict`, whose walks are the whole walk and the bus's walks to its stop,
across the road at a change and on to the place or from a stop nearby), one stop against another
(`scoreOptions`, `confidence`) and, for a class, which bus to leave for
(`leaveBy`). Most people would rather wait five minutes in a shelter than walk
in the sun and arrive a little sooner. Only the choice is weighted: every time
shown is real. A profile's `preferBus` off sets the weight to 1.

**In a residence, the walk is from the building, then from your room.** A
location inside a residence's outline ([`residences.ts`](../apps/api/src/answer/residences.ts))
starts from that residence's own stops, at the path distance from the
building or from the fix, whichever is longer. When the residence is one your
home stops serve, the walk to the nearest of them is your own `homeWalkMin`
(the lift, the stairs, the far block, which a phone indoors can't see), even
with the fix within `WALK.atStopM` of the stop, and its other stops are as
much further as the paths say. The same walk counts on
the card, in walking the whole way, and on the Nearby tab. Nothing about
where someone lives is stored: home is still just stops, and you count as
home when your location is inside a residence (OpenStreetMap's outline)
that one of your home stops serves.

**In a building, the walk is by the paths from it too.** Within
`WALK.atVenueM` of a building's point on the room map, and nearer it than to
any stop, you're in it (`buildingStops` in [`walk.ts`](../apps/api/src/answer/walk.ts)): the
stops are its `out` in `venues.json`, every stop within `WALK.maxRadiusM` with
the routed walk from the building (`scripts/data/walk_routes.py`), and the far
side of each one's road. The straight line with a stop's usual detour
undersells a walk across a hill or a road with no crossing: from MD6, PGP is
508 m that way and 771 m by the paths. A building `venue-stops.json` covers
walks out only by its listed stops, since the paths can be wrong as well:
from LT21, PGP is 400 m away in a straight line but nobody walks it, so the
walk home goes by S17 and the bus from S17 wins. The same stops count for the
bus, in walking the whole way, and on the Nearby tab. Outside every building
and residence it's the straight line with the stop's detour, as before.

**How `walk_routes.py` measures a walk.** Stops and buildings join the
OpenStreetMap path network at every path node within `ENTRY_M` (40 m), not
only the nearest: mapped footpaths often stop short of the road or the door,
and with one node a stop 76 m from the library routed as 294 m. Anything
over `SNAP_MAX_M` (120 m) from every path is off the map. Steps count 1.6
times their length (`STEPS_FACTOR`), and a routed walk is never shorter than
the straight line. A building's point is its rooms' mean on NUSMods' map, to
5 decimal places (about a metre); bare room numbers ("1001") and one- or
two-letter codes are skipped, since `venueToStop` drops trailing digits and
"E" would catch "E9". A building whose walk comes out over twice the last
run's (when that was above 40 m) keeps the last figures, because NUSMods
has put the code somewhere else; a room further than twice its building's
walk (counting that walk as at least 60 m) takes the building's walk and no
position. A building has at most `MAX_VENUE_STOPS` (2) stops, four with
those across the road, so leaving a class never fans out into many feed
fetches. Each stop's `detour` is the median ratio of routed to straight
walks to it from at least 3 buildings over 40 m away, else the median over
all stops, held between 1 and 2. A residence is served by its nearest stop
by path and any other within 150 m of that, two at most. The
building-to-stop table it starts from is `data/src/venues-base.json`, so a
run never reads back what an earlier one wrote; `--check` compares with keys
sorted, except a `stops` list, whose order (nearest first) means something.

**A room can have more than one stop.** A building between two stops is
served by both (`stops` in `venues.json`, from `scripts/data/walk_routes.py`): its
own stop, and one more when the walk to it is at most `VENUE_EXTRA_M` (100 m)
longer than to the nearest, never a stop and its opposite stop (the
resolver adds that itself). Where the map's nearest stop is the wrong one,
`data/src/venue-stops.json` lists the stops students use instead, by hand:
path length can't see a climb or a road with no crossing (LT21 is left from
S17 and LT27, not University Hall, though the hall is 70 m nearer by path).
The listed stops replace the map's choice entirely, and the first becomes the
building's stop for imports and search. A room uNivUS lists on its own
(`COM1-0208`) takes its building's stops, walked from the room where NUSMods
places it; one uNivUS puts at a stop its building doesn't use keeps that
stop alone. To fix a building: add it to `venue-stops.json` with a `why`, run
`python3 scripts/data/walk_routes.py`, and commit both (`venue-stops.test.js`
fails while `venues.json` is stale). A trip reads its room's stops from `venueStops()` each time, not from the stop
its timetable was saved with. Leaving a class without a location starts from
every one of them (`originAlso`), each with the room's own walk to it
(`originWalkByStopS`), so the planner takes whichever bus is quicker counting
the walk; going to a class arrives at whichever is quicker, with the walk on
from the stop the bus gets you to (`endWalkByStopS`, `ArriveBy.walkByStopS`),
as for a food court. Standing at a room's other stop is not "You're there":
it can be 300 m from the room.

**The Worker runs in Singapore.** `placement.region` in
`cloudflare.config.ts` (`aws:ap-southeast-1`, both sites) runs every request
in the data centre nearest Singapore, wherever it came in. An answer makes
several round trips in a row (D1 in APAC, the feed gate in Asia, NUS's feed
in Singapore); run where a request enters, a student on a VPN through
Frankfurt would pay each of them across the world, seconds in all, against one
hop for the request itself. So nearly every request shares one data
centre's edge cache, and one set of rate-limit counters (they count per
data centre). Static files skip the Worker and are still served near the
user; the cron and the Durable Objects aren't placed. Placement only
affects `fetch`.

**What never changes between deploys is built once per isolate, on first
use.** `/api/campus` (per language), `/api/stops/pairs`, the map styles,
the OpenAPI spec (per origin, eight at most; past that the origin asked
for longest ago goes, so made-up hosts can't grow it) and the `/docs` page (per sky phase). Built
at module scope instead, every cold start would pay for them whatever it
was started for.

**What is the same for everyone has an ETag** (`sendTagged` in
[src/http.ts](../apps/api/src/http.ts)): the campus, the stop pairs, the
map styles, the OpenAPI spec, the status and `latest.json`. It is a hash of
the body, so a copy past its `max-age` that is still right costs a 304 and
no bytes. An answer about a person has none and stays `no-store`; the
profile's ETag is its version, for `If-Match`.

**Every page of the website has one of its own, never its file's**
(`filledPage` in `src/site/page.ts`): a weak ETag made from the file's ETag,
the page's security headers and what the Worker puts in the page. The headers
are in it because a 304 leaves a browser with the CSP it kept, so a page that
answered with its file's ETag would keep an old CSP until its HTML changed.
`/app/` also has the shell's id in it (`x-terminus-shell`), or a deploy that
changed only a module would leave a returning browser the old id, and the next
install would fetch the page again. The file server is asked without the
browser's `If-None-Match`, or it would answer that 304 itself. A page with
nothing to put in is sent as the file's own bytes. `/docs`, the 404 page and
the sign-in pages have no ETag, so they are never a 304. What `markBeta` adds
is not in the ETag: change its markup and the beta's pages change for a
returning browser only when their files do.

**The Worker can add the visit counter itself** (ADR 0037). While Cloudflare
Web Analytics adds its script at the edge, a page is changed on the way and
loses its ETag: on 23 December 2026 `/`, `/app/` and `/account/` each arrived
367 bytes longer than the Worker sends them, and every visit sent the whole
page. With `WEB_ANALYTICS_TOKEN` set, `src/site/page.ts` puts the script at
the end of each page's body, except under `/admin`, `/auth/` and `/pair`, and
on the 404 page when the address has a query: a mistyped link may still carry
its code. Cloudflare's file server decodes an address and takes repeated
slashes as one, and answers `//pair/` or `/%70air/` with a redirect to
`/pair/` (seen in workerd on 25 December 2026; `/PAIR/` is a 404). The Worker
passes that on (`redirect: 'manual'` in `wholeFile`): followed, the page would
be served at an address our own rules by path don't know. The script is in the
kept shell's id as well, so an installed app takes the new page.

**What an isolate remembers is bounded, through
[src/memo.ts](../apps/api/src/memo.ts).** `Lru` keeps a fixed number of
entries and drops the one used longest ago, so a full memo keeps its hot
entries rather than starting again. `onceEvery(windowMs, maxKeys)` lets a
log line or note through once per key per window (a failed stop, a
breaker trip, a DataMall stop with unplaced buses); a clock gone backwards
counts as a new window. The crowd sightings already sent to D1 (5,000) and the
transfer routes per graph (500) are `Lru`s too. A KV read an isolate repeats on every
request (`config:appVersion`, `config:minClient`, the collector switches,
the monitor's records, the fetched calendar) goes through `kvMemo(ttlMs,
read, heldMs)`: one read per binding per window, shared by the requests that
arrive while it is under way, dropped if it fails, and cleared at once
where the isolate writes the key itself. A read costs 170 to 190 ms when
KV's nearby copy has lapsed too, so three of them are held past their
window: the request gets the value the isolate has, and it is read again
behind the answer (`outliveRequest`, a `waitUntil` that
[src/afterwards.ts](../apps/api/src/afterwards.ts) carries to where there is
no `ctx`). They are `config:minClient` for up to an hour, whether the feed is
down (the card's notice) for up to 10 minutes, and the calendar for up to 6
hours. KV keeps its nearby copy of the first for 5 minutes and of the calendar
for an hour (`cacheTtl`), a minute for everything else: longer for the feed's
token would also keep "there is none", and mint another. A new isolate, or one quiet for longer than that, waits for the real
value; so does code outside a request (the cron, a Durable Object). With
`KV_COPIES` on, a new isolate answers an account's request by the copies in D1
of `config:minClient` (under 4 minutes old) and the calendar (under 45)
instead, and the KV read finishes behind the answer. They come in the
session's own statement (`COPIES_COLUMN`; asked again without them if the table
can't be read), so no route makes another D1 trip,
and only while the isolate holds no value for them. A request with an API key
or no session, and the feed's own keys, still wait for KV.
`kv-copies-read.test.js` leaves KV hanging and sees the answers arrive.
An API request starts the reads it will need as it arrives (`readEarly` in
[src/index.ts](../apps/api/src/index.ts)), so they run beside each other and the session lookup, and
each is waited for only where its value is used: signing up reads nothing
it waits for, and a page reads nothing at all. The feed's token and device
id are read early too (`readFeedAuthEarly` in [src/feeds/auth.ts](../apps/api/src/feeds/auth.ts)),
used only within 5 s, and only if they are good: an early read that finds
nothing is followed by the same read as ever, so it can neither mint a token
nor make up a device id. `kv-reads.test.js` pins the reads of a new isolate
and a warm one.
`config:appVersion` is never held past its minute: an isolate acting on an
old version would mint a token for it, over the good one in KV, or make a
call NUS refuses. State tied to one deployment's bindings is kept
per binding (`perScope`, keyed by `env.KV`), so a test's fresh env starts
clean with no reset hook.

The Worker has two cron triggers, told apart by the event's own schedule
(`CRONS`, `runScheduled` in [src/ops/monitor.ts](../apps/api/src/ops/monitor.ts)).
The one every 15 minutes does all the work called "the cron" in these docs. The one
every 2 minutes only copies `config:minClient` from KV to D1 (ADR 0036): it calls
nothing but KV and D1, and does nothing with `KV_COPIES` off. A site has that
trigger only while its `KV_COPIES` is on (`copyTriggers` in
`cloudflare.config.ts`): a Worker from before it runs the whole cron on any
trigger, so it must never be left running on this one. A schedule the code
doesn't know does nothing.

The cron handler awaits its run rather than leaving it to `waitUntil`: a
run that outlived the handler could be cut off partway, with the
trigger's history still saying it succeeded. An unhandled error is logged
with its route's path only, since a query can hold coordinates.

**Fetch-on-demand with a 15-second edge cache; no poll loop.** Workers has no
long-lived process and Cron Triggers bottom out at one-minute granularity. One
reader accepts an older copy: a later class in Today's list, up to 120 s
(ADR 0035). It asks the same way when there is none that young, and what it
fetches is kept for everyone. The
cache entry is keyed on the **resolved stop code**, not the request URL:
`getLastKnownLocation` jitters the coordinates on every call and the tile
appends a cache-buster, so a URL-keyed cache would never hit. The one
exception is the timelapse recorder (below): one bounded, switchable poller
of live bus positions, through the same cache. It is not a pattern for
anything else (CLAUDE.md, rule 2).

The cache is one Cloudflare data centre's, shared by its isolates, so on
its own "one call per stop per 15 s" would hold per data centre: traffic
spread across many (a botnet) would multiply it. So a miss asks the **feed
gate** first ([src/feeds/feedgate.ts](../apps/api/src/feeds/feedgate.ts), `FEED_GATE`): one
Durable Object per key (`arrivals/<stop>`, `buses/<service>`,
`public/<LTA stop>`), in Asia. The first to ask in a window may call the
feed and hands its answer back; anyone else in that window, from any data
centre, gets that answer or waits up to `GATE_WAIT_MS` for it, and never
calls the feed. A failed call holds its window too. Nothing to share yet
(`GateBusy`) serves the stale answer, and neither quiets the key nor trips
the breaker, since it says nothing of the next call. An unreachable or slow
gate is skipped, leaving the data centre's own limits: failing shut would
take every answer down with it. A claim that reaches the gate after its
caller stopped waiting gets nothing rather than the window, since that
caller is already fetching on its own and would never hand an answer back;
a waiter lets go of its timer once the answer comes. The gate keeps its claim and answer in
storage, since an idle object may leave memory between windows; it is
billed only while it answers. Within a data centre, concurrent misses
in one isolate share a fetch (the in-flight map), and the isolate fetching
leaves a marker beside the key (`<key>/pending`, a path of its own: the
cache never sees a `#fragment`, so that would be the answer's own entry),
lasting past the slowest fetch (four timeouts and 10 s): other isolates serve their
stale answer until it's done rather than fetch too. The marker is written as
the fetch starts, not before it; an isolate that misses it in those few ms
fetches too and meets this one at the feed gate, which lets one call the
feed. Once the answer itself is found missing or old, the breakers, the
key's failure memo and the marker are looked up side by side, all of them
before the gate is asked; the breakers' reason counts before the key's own.
The answer doesn't wait for the cache writes after the fetch (the
answer itself, a failure's memo, the breaker): they finish under
`waitUntil`, and until they land the isolate keeps the settled fetch in its
in-flight map and the marker stays up, so nobody fetches again for want of
a write. The marker is ended after its own write has landed, so a slow
write can't leave it behind, and by writing `done` over it for a second:
`cache.delete` can throw "Unable to delete cached response" on Cloudflare
([workerd #2575](https://github.com/cloudflare/workerd/issues/2575); 669
times on the stable site in the week to 23 December 2026), and a marker
left up made other isolates serve an old answer for up to 30 s after the
fetch was over. A cold key with nothing stale is fetched by
whoever asks. The beta's keys live on their own host
(`beta.terminus.internal`, `scopeCache()`), since the cache may be the
zone's and both sites share one: the beta's breaker never quiets the
stable site.

**Under failure, less load, not more.** A NUS host answering 429 or 5xx,
not answering at all (a timeout, a failed connection, the body included:
`timedFetch` reads it under the same timeout; workerd throws a plain `Error`
for a refused connection or failed DNS lookup, not Node's `TypeError`, so any
thrown error is no answer), or a refused version or key
(10009, 10000), opens the feed's breaker for `breakerS`, every stop and
service with it. A 5xx from the arrivals or live-bus endpoint itself is the
exception: it opens only that endpoint's breaker (`breaker/shuttle-service`,
`breaker/active-bus`), since NUS can fail one while the other works. On
9 December 2026 `active-bus` answered the stable site 503 all day; the
timelapse recorder's polls kept the one shared breaker open most of each
hour and took every stop's arrivals down with it, while the beta, with no
poller, was fine. A 429, a refusal or no answer still quiets both. A host that hangs is treated as down at once: left to each
key's `failMemoS`, every stop and service would hold a connection for the
whole timeout, again and again. A failed token mint is memoised
for `failMemoS`, so the next stops wait rather than each mint. Any other
refusal gets one retry: with another isolate's newer token if there is one
(memo, then KV), else a fresh mint, but at most one per `remintGapS` in a
data centre; with neither, no retry. So a code that keeps coming back costs
one call per key per `failMemoS`.

Each failed call for a stop or a service, other than the gate having
nothing to share yet or a version already switched away from, is logged
with its reason (`noteFailure` in `fms.ts`, credentials blanked; for an
HTTP error, NUS's `server` header and the first 100 characters of its
body, tags stripped, from `refusalDetail`; kept out of the error's message, which `causeOf` reads for a refusal code) and
written to Analytics Engine as an `error` row: route `feed arrivals` or
`feed buses`, the reason in `blob3`. A failure that doesn't open the
breaker leaves no other trace, so this is where to look when a site says
"No live data" while the feed is up. The same failure is noted at most
once per 10 minutes per stop or service, and none is noted when no call
was made (a mint memo, `MintQuiet`).

A best-effort write that fails leaves the answer as it is, and is logged
and written as an `error` row too (`noteLost` in
[src/besteffort.ts](../apps/api/src/besteffort.ts)), once per 10 minutes
per route: `edge cache write` and `edge cache read` (the answer, the
failure memos, the breaker, the pending marker), `feed failure note` (a
failure note that threw), `breaker note` (the beta's `monitor:seen`, or a
`monitor:trip:` minute),
`calendar load` and `calendar retry mark`. An Analytics Engine row the
dataset refuses is only logged (`analytics row <kind> lost`), once per 10
minutes per kind, since counting it would need another row.

**The KV settings copied to D1.** With `KV_COPIES` on, `kv_copies` holds the text of
`config:minClient` and `calendar:data` as KV last gave it, or NULL for a key KV
does not have, and when KV was asked (`checked`; ADR 0036,
[src/kvcopies.ts](../apps/api/src/kvcopies.ts)). A cron trigger of its own copies the
minimum every 2 minutes, the 15-minute cron copies both, and `refreshCalendar`
copies a calendar as it writes it. A copy never replaces one checked later.
When KV or D1 fails, the row keeps its old `checked` and so grows too old to be
used, and the failure is logged like any cron step's, as `cron minimum version copy`
or `cron kv copies`. With the switch off nothing is read for a copy or written.

**KV holds small, slow-changing state; arrivals stay in the edge cache.** The guest token
and device id, the `config:appVersion` override and the `config:timelapse`
switch, the fetched calendar (`calendar:data`), the monitor's view of the
NUS feed and its incidents, of DataMall (`monitor:public`) and of the
version updater's tries (`monitor:autoversion`), the cron's place in its
batches (`trips:armed`, `term:reminded`), the operator's passkeys
(`operator:passkeys`), sign-in codes and a few
short-lived marks. KV writes are rate-limited and propagation is eventual,
which is wrong for 15-second data: arrivals and live buses live in the edge
cache.

**The stop graph is static and bundled.** Stop locations, route order and
operating hours change a few times a year. `pnpm scrape` rebuilds
`data/stops.json` from the bus proxy's `bus-stops` and `pickup-point` calls.
The proxy has no `ServiceDescription`, so the route codes to fetch come from
the existing graph plus `KNOWN_ROUTES` in the script; a new service with an
unlisted code needs adding there. The **scrape stop graph** workflow
(`.github/workflows/scrape.yml`) runs the same scrape every Monday at 03:00
UTC, started by a `workflow_dispatch` from the actions-cron Worker
(rcnsh/actions-cron) because GitHub's own schedule starts runs hours late. It
runs in three jobs: `scrape` holds the feed and DataMall secrets (and
`TERMINUS_SCRAPE_TOKEN`, below) and runs only the repo's
standard-library Python, then `setup_files.mjs` (below) with Node and no
installed package, in a step that is given no secret; `test` runs the test suite and `check_scraped.py`
on the scraped files, with no secrets; `commit` is the only job that can
push, runs no npm code, and fast-forwards `main` to a commit of just the
data files on top of the commit that was scraped and tested. `test` and
`commit` unpack the scrape's files outside the checkout, check their hashes
there and copy in only the files `DATA` names, so nothing the scrape job
uploads can land anywhere else in the checkout, `.git` included. If `main`
moved during the run, nothing is pushed and the run says to run it again. A
deploy then puts the data live. A fourth job, `heartbeat`, holds only the
`HC_SCRAPE_URL` repository secret (a healthchecks.io ping URL) and runs only
curl: it pings on success, a commit skipped because nothing changed
included, and `/fail` on anything else, so a scrape that fails or stops
running is noticed. Without the secret it skips the ping.

The scrape sends NUS the uNivUS version the stable Worker sends, which the
cron keeps up with new releases (see "The version string is a kill
switch"): with the `TERMINUS_SCRAPE_TOKEN` repository secret, which matches
the stable Worker's `SCRAPE_TOKEN`, `scrape_stops.py` reads it from
`GET /api/admin/appversion` on terminus.run. When that doesn't answer it
falls back to the `NEXTBUS_APP_VERSION` repository secret, which only
changes by hand. Either way the run's log says which it sent (never the
value), so a scrape that fell back is plain to see. The feed probes
(`probe_buses.py`, `probe_arrivals.py`) do the same.

The scrapers that send keys (`scrape_stops.py`, `scrape_lta.py`) refuse
every redirect, since urllib re-sends every header to wherever one points;
the others follow https redirects only. Each caps the bytes it reads per
reply, and `scrape_lta.py` the pages per dataset. `route_shapes.py` asks
only overpass-api.de. `check_scraped.py` compares with HEAD: a stop moved
over 100 m, a changed stop order on an existing route, any item lost from a
list under 20, a name with odd characters or a web address, a moved
semester or more than 3 future holidays gone all fail, and such a change is
committed by hand.

The scrapers' thresholds, and why:
- `scrape_lta.py`: a public stop within `SAME_SHELTER_M` (20 m) of a shuttle
  stop is its shelter (the measured ones are under 12 m apart; the next is
  24 m away across the stop's name). Public stops within `RADIUS_M` (200 m)
  are kept: the terminal's on Clementi Road, the NUH stops, those opposite
  the terminal, but not Pasir Panjang Road or the AYE, 250 m and more away.
  BusRoutes, DataMall's largest dataset, is about 26,000 rows (53 pages of
  500, about 200 KB each); `MAX_PAGES` (200) stops a server answering in a
  loop. A trimmed loop keeps its closing stop so the graph sees a loop; one
  that doesn't end at its terminal goes back round by the rest of the route.
  A service with one campus stop is dropped, and so is a stop no kept
  service calls at. A day whose two times are both `-` (95B, 96A and other
  weekday-only services at weekends) is written as null, which the Worker
  reads as "not today"; left out it would mean "hours unknown, assume
  running", and a guessed bus would show all weekend. A day with only one
  time missing is unknown and left out.
- `route_shapes.py` asks only the Overpass project's own instance, since its
  answer is committed to `main` unreviewed. Car-park aisles and
  drive-throughs cost 3 times their length, and each metre a stop sits off
  the road costs 3 (`OFF_ROAD_COST_PER_M`); the road node for each stop is
  chosen to make the whole route shortest (Viterbi). Each leg is simplified
  on its own, so every stop stays a vertex. A leg over 2.5 times the straight
  line and over 400 m longer (`ODD_RATIO`, `ODD_EXTRA_M`) is a wrong turn in
  the map data, and the script refuses to write it.
- The scrapers write only when something other than `generated` changed, so
  the weekly workflow never commits a refresh that only moves the timestamp.
- `check_scraped.py` allows stops within 1.25–1.35° N and 103.74–103.84° E
  (Kent Ridge, Bukit Timah and between). A list may shrink by at most 10%
  (`MAX_DROP`); one under 20 items may lose none, since 10% of eight routes
  would let one vanish unseen. Re-surveyed stops have moved up to 87 m
  (UHALL, September 2026), so `MAX_MOVE_M` is 100. Semesters start on a
  Monday, so a real change moves one by a week or more, and `MAX_SHIFT_DAYS`
  (3) catches any. A year has about a dozen holidays, so at most 3 future
  ones may vanish in one scrape; past years roll off each January, so only
  this year's terms must be there. Names may hold letters (Chinese too),
  digits, spaces and everyday punctuation (no `<`, `:` or control
  characters), the same rules as `valid()` in calendarsync.ts.

**Setup's list is kept as files for the apps to ship.** `fixtures/setup/`
has `campus-en.json` and `campus-zh.json`, byte for byte what
`GET /api/campus` sends; `campus-en.etag` and `campus-zh.etag`, its `ETag`s
with their quotes and no newline, so an app can ask with `If-None-Match` and
get a 304 while its copy is current; and `profile.json`, the `profile` a new
account's reply carries. `scripts/data/setup_files.mjs` writes them with the
functions the routes use (`campusReply`, `profileReply`), and
`setup-files.test.js` compares them with the script and with the routes'
own replies. They are formatted by nothing, since a changed byte changes the
`ETag`, and the Worker doesn't serve them: `/api/campus` still needs an
account or an API key. Every weekly scrape that changed a stop or a route
line would have changed them (all six from 19 October to 7 December 2026
changed `/api/campus`), so the scrape writes them itself, after the data,
and they are hashed, tested and committed with it: they are in
`scrape.yml`'s `DATA` and `release-lib.sh`'s `SCRAPE_DATA`.

**Route lines follow the roads.** `scripts/data/route_shapes.py` routes each
service stop to stop along OpenStreetMap's drivable roads (one-way streets
respected, each stop joined on the side the bus drives) into
`data/shapes.json`; the weekly scrape runs it after the stop graph and
`check_scraped.py` checks the result. Each shape records the stops it was
made for: a route whose stops changed since is drawn as straight lines
until the next run. The NUS feed has no route shapes of its own.

**The street map is one file on R2.** `scripts/map-tiles.sh`, run by the
**map tiles** workflow, cuts the campus (about 3.3 MB) from the Protomaps
build of OpenStreetMap, from zoom 12 up (the clients never zoom out past
13), and uploads it, with Noto Sans glyphs and the light
and dark icons, under `map/` in each site's R2 bucket (stable and
beta have their own; the workflow does both by default).

Protomaps' Noto Sans has no Chinese, so on the Chinese map every Chinese
name drew as empty space on Android (the web draws Chinese in the device's
own fonts, `localIdeographFontFamily`). The
script fills each range Protomaps leaves empty from Noto Sans SC (noto-cjk
at `NOTO_CJK_TAG`), turned into glyphs by Stadia Maps' `build_pbf_glyphs`
(`GLYPHS_VERSION`); the tool and both fonts are checked against SHA-256s
in the script. They go into the same three fonts, so the style names no
other. A client downloads only the ranges its labels use.

Android draws the Chinese ranges (U+4E00 to U+9FFF) from the phone's own font
and downloads the rest (`PhoneLetters`, `MapLetters`): campus labels in
Chinese span up to 76 ranges of about 90 kB each. MapLibre asks for a range
by its URL, `PhoneLetters` answers in its place, and the file it makes is what
the server would have sent: each letter at 24 px as a distance field, placed by
Noto Sans SC's ascent so it sits where the downloaded one did. A phone draws a
range only if its font has a sample of the everyday characters in it;
otherwise the range is downloaded as before. A range drawn once is kept in the
cache folder, for this build of the app and of Android only, since either can
change the letters. A kept file is used only if it is whole and for the range
asked (`MapLetters.isWhole`); otherwise the range is drawn again and the file
replaced, as MapLibre draws no streets at all while it holds one cut short.

On the English map a name starting with a Chinese character isn't taken as
English: the label is the place's own name instead (`withLatinNames` in
`src/map/map.ts`). OpenStreetMap had 联邦西道 as the English name of
Commonwealth Avenue West in December 2026, and that one road made Android
download three Chinese ranges (0.28 MB compressed) for an English reader.

A range is kept for 30 days by its URL, at the edge, in the apps' map
caches and in the web app's service worker, so changed fonts need a new
URL: the style's glyphs URL ends `?v=` and `GLYPHS` in `src/map/map.ts`, bumped
when the fonts on R2 change (v2 brought the Chinese), and the edge keeps the
versioned range apart from the old.

How `src/map/map.ts` serves it:
- A piece over 32 MB goes straight from R2, uncached (the whole file is
  about 4 MB). What it learnt of the file (ETag, size) is kept at the edge
  for 30 days though trusted for 5 minutes, since an older look still
  serves when R2 may not be read or fails.
- Cloudflare weakens an ETag when it compresses a body, so `If-None-Match`
  with `W/` matches too; `If-Match` compares strongly, and failing it (or
  `If-Unmodified-Since`) is 412, not 304.
- A glyph range must be written as MapLibre writes it (`512-767`, no
  padding) and a `?v=` other than `GLYPHS` is the old URL, so made-up
  paths can't fill the cache or cost an R2 read. A malformed escape is a
  404, not an error.

Every client's MapLibre parses these files natively, so what goes up is
pinned in `scripts/map-tiles.lock`: the build date, bbox and minzoom, the
`pmtiles` version, the cut's SHA-256 and size, the basemaps-assets commit,
the noto-cjk tag and `build_pbf_glyphs` version, and one SHA-256 over the sorted `<sha256>  <path>` lines of the 776 font and
icon files. `pmtiles extract` is deterministic for a given build and
version, so a normal run cuts the locked build again and refuses to upload
unless every value matches. `--update` takes the newest build and rewrites
the lock without uploading; the owner commits it, then uploads within a few
days, since Protomaps keeps a build only about a week (once it's gone, R2
keeps serving the last upload). The workflow's manual run builds and checks
without the token, then uploads in a separate step that downloads nothing;
its twice-yearly schedule only runs `--check`, which fails as a reminder
when a newer build exists.

The script's modes: `--check`, `--update`, `--dry-run` (builds the locked
files into `build/map`), none (build, check, upload) and `--upload` (uploads
`build/map` as it is once it matches, downloading nothing: the workflow's
second step); `CHANNEL=beta|both` picks the bucket. Zoom 12 is a level to
spare: with 512-pixel tiles every client stops at 13, and the world-wide
levels below would be a quarter of the file, downloaded by every phone and
Mac for offline use and never drawn. It uses `pmtiles` from the PATH only
at `PMTILES_VERSION` (another version cuts the same tiles into other
bytes, which the lock refuses), else downloads that release and checks its
hash; `build_pbf_glyphs` is the Intel build on a Mac, run by Rosetta. A cut
outside 1 to 20 MB, or fewer than 300 glyph ranges filled with Chinese
(the CJK ideographs alone are 82), stops it. The tiles go up last, once
everything they draw with is there, eight files at a time. Fonts and icons
stay at the lock's basemaps-assets commit unless `ASSETS_COMMIT=<sha>` is
given to `--update`; they keep their paths, so changed icons go in a new
folder (`sprites/v5`, with `SPRITES` in map.ts) and changed fonts need
`GLYPHS` bumped. Map data © OpenStreetMap contributors, ODbL.

**Public buses are more services at the same stops** ([`public.ts`](../apps/api/src/answer/public.ts),
[`lta.ts`](../apps/api/src/feeds/lta.ts), `data/public.json`). Singapore's public buses stop
at the shuttles' shelters along Kent Ridge Crescent and Lower Kent Ridge
Road, and a 95 or 151 is often the first bus to a stop the shuttle also
serves. `scripts/data/scrape_lta.py` takes LTA DataMall's stops, routes and
services, keeps the stops within 200 m of a shuttle stop (the campus, not
Pasir Panjang Road or the AYE) and trims each public service to its stops
there; the weekly scrape runs it, with the `LTA_ACCOUNT_KEY` secret, and
`check_scraped.py` checks the result. The script also decides which public
stops are a shuttle stop's shelter: within 20 m (`SAME_SHELTER_M`), the
nearest, one per shuttle stop, kept as `merged` in the file. `withPublic()`
builds a second graph from it, `GRAPH_PUBLIC`: a merged stop is the shuttle
stop, which gains a `publicCode`; any other is a stop of its own under
LTA's five-digit code. Everything built from `GRAPH` alone (the map, the
search, the stop pairs) is untouched, and so are the golden answers: the
public graph is used only when a profile's `publicBuses` is on (off by
default, a switch in every client's Settings), when `?public=1` is sent, or
for `/api/arrivals` at a stop only public buses call at.

Three things about public buses are their own. A two-way service is two
routes, `151/1` and `151/2`, and shows as `151` (`svcName()`); LTA's
arrivals name each bus's destination, which tells the directions apart at
the one stop both call at. Ride time comes from metres along the route
(`along`, from LTA's distances), not a count of stops: a public route's
campus stops can be a long way round the island apart (the 95 goes out to
Holland Village between Opp Kent Ridge MRT and Kent Ridge MRT). And a fare
counts: a public bus is the headline only when it beats the free bus by
`PUBLIC.fareWorthS`, and otherwise is the alternative; its leg carries
`paid: true`, the detail says "public bus", and the clients draw a `$` on
its badge. Only a time LTA marks `Monitored` as `1`, `true` or `"1"` is
`live`; any other value (0, `false`, missing, renamed) is the operator's timetable, `scheduled`, so
a change in how the field is written can't pass a timetabled time off as
live. The leave-by keeps a timetabled time estimated too
(`leave.estimated`). A leave-by from a stale feed, or a plan an earlier
answer kept for the trip, carries `stale: true` and is never drawn as
live. A plan kept for a device without a location shows this answer's
times when it has that same bus. A day both of
whose LTA times are "-" is `null` in `serviceHours`, "not running today":
95B, 96A and the other weekday-only services aren't guessed at weekends.

`normalizePublic()` reads only zoned times (DataMall sends `+08:00`; one
without a zone would be read as UTC on a Worker, 8 h out) within a week.
`publicProblem()` checks the reply by value: each service needs its
`NextBus`, each slot an `EstimatedArrival` that is a zoned time or the
empty slot's `""`, and where both directions of a service call (Kent Ridge
Terminal), each bus its `DestinationCode`. A service the graph doesn't know
or a bus already gone is not a problem.

A shelter both feeds answer for is asked of both (`collectArrivals`), and
`StopArrivals.feeds` keeps each feed's own state, so the shuttle feed being
down reads as "no data" for the shuttles and not as "no bus", while the 95
stays live, and the other way round. DataMall is called like NUS is: one
call per stop per 15 s through the edge cache (`edgecache.ts`, which both
feeds now use), a failed stop not asked again for `failMemoS`, a refused
key (401), a 429, a 5xx or no answer at all (a timeout, a failed
connection) opening its breaker for `breakerS`. The stable cron probes it once a
run for `/api/status.json` (`publicFeed`) and `/api/health` (the beta reads its own
trips instead; see "The beta's checks" below); it raises no alerts, since
the shuttle is the product and this is extra. LTA has no live train feed,
so the MRT is not here; nor are live public buses on the map, which the
per-stop feed cannot give without polling every stop. Contains information
from LTA DataMall accessed via the Singapore Open Data Licence.

**Failures show in `quality`.** A time is `live` (from the feed now),
`stale` (from the feed's last good answer), `scheduled` (a headway guess
inside operating hours, or, for a public bus, LTA's timetable) or `unknown`
(no time at all: the feed couldn't be reached); `ended` means the services
have stopped. A measured time (`live` or `stale`, `isMeasured`) always
ranks ahead of a guess, whatever the minutes say. A stale answer keeps its
**original** `asOf` timestamp. A three-minute-
old answer labelled as such beats a spinner, and beats an empty tile that
reads as "no buses". Only a real arrival becomes `stale`; a headway guess
from an old answer stays `scheduled`. A stale bus's leg (`bus`, `altBus`) is
`estimated`, as a guess's is, so its times are drawn with a `~`. Arrival times count from when they were
fetched, so a bus that has left since then (by the walk to it) is never
offered as catchable.

A bus is catchable once you can reach the stop with `WALK.boardBufferS` to
spare (`readyS` in `resolve.ts`, used by the leave-by too). Located within
`WALK.atStopM` of a stop, on its side of the road (no nearer its opposite),
you are at it (`here`): no walk, no buffer, and a bus the feed had as
arriving stays catchable for `WALK.dwellS` after the reading. Otherwise GPS
drift plus the buffer plus a cached reading's age add up to most of a
minute, and the bus pulling in is passed over for the one after it.

**Some answer is always given.** A located request with no stop in range
whose bus goes there gets the nearest shuttle stop, however far
(`candidateStops`), and when no candidate reaches the destination the
nearest one is kept, so the answer can still offer a walk rather than a
blank card. The user's home stops (`preferStops`) join the candidates
whenever they're within `WALK.maxRadiusM`, so a dense cluster of nearer
stops can't push out the one they use. A destination code that is no stop
(a food court's) is never asked of either feed, which would only refuse it
and cost NUS a retry (`collectArrivals`); a stop whose fetch failed gets an
entry marked `available: false`, so "the feed couldn't be reached" stays
apart from "no bus is coming", which gets a headway guess. A request with
no location and no origin is "Set up" (`needsSetupAnswer`), not "No buses
running", which would be a claim about the network. At the destination
(either side of its road, a food court's other stop, or in the room
itself), the answer is "You're here", `quality: live` though no feed was
read (`arrivedAnswer`); a room's other stops don't count, as one can be
300 m from it. "Cross the road" is said whenever the stop to board isn't
the nearest stop (`nearestStop`, any stop, one no bus there calls at
included): that is the answer that saves the bus, and the one that looks
wrong.

**The ranking's two overrides.** `scoreOptions` sorts measured times before
guesses, then by cost to the place itself. Two cases are then put back: a
measured change of bus over a guessed single bus, and a live public bus
over a guessed free one, each stand only when they beat it by what the
change (`TRANSFER.worthS`) or the fare (`PUBLIC.fareWorthS`) is worth.
Otherwise the single or free bus is the answer; one with no time at all
(`unknown`) can't be compared, so it never takes the place back. The
alternative (`pickAlt`) after a change is the single bus it beat, and
after a single bus never a change. Changes are shuttle-only: a public
bus's fare and its LTA feed would each need rules of their own.

**How sure the stop is (`confidence`).** The margin, as the options are
ranked, between the best option and the best at another stop: 0.5 plus
the margin over 600 s, between 0.5 and a ceiling. The ceiling is 0.97,
0.85 for a change of bus (two rides priced by `RIDE.secondsPerHop` and a
wait that is a guess unless the second bus is in the feed), and 0.5 when
the berth is ambiguous, which no margin earns back. Without coordinates
it is at most 0.75 (the stop is exact, where you are an assumption), and
with no option at another stop at most 0.9.

**A bus often packed is a bus to leave earlier for**
([`crowd.ts`](../apps/api/src/answer/crowd.ts)). At peak times a packed bus
can pass a stop without room for you. Crowding is counted as the Worker
answers, never by polling: a bus with a plate and a crowd level due at a
stop someone asked about within 2 minutes (`NEAR_S`; its crowd is what
you'd board into) is tallied once per stop and SGT half hour
(`crowd_seen` stops repeats, pruned by the cron after `KEEP_SEEN_DAYS`),
into `crowd_stats` by service, stop, kind of day and half hour. A group
says nothing until it has `MIN_SAMPLES` (10) sightings; packed half the
time or more (`OFTEN_PACKED`) is "often busy", and a class's leave-by
takes the bus before unless `fullBusMargin` is off, when it only warns.
The risk is read for up to 8 stops while the feeds are asked, and an
isolate keeps what it read for five minutes (`RISK_KEPT_MS`, by kind of
day and stops, 200 at most): the counts are everyone's and move by one
sighting at a time, so a class's answer needn't wait for D1 again. A failed
tally or lookup is logged and the answer goes on without it.

**Small rules in `src/answer`, by name.**

- `MAX_AGE_MS` (15 min): a card is dimmed from then even if nothing else
  says so. `DEPARTED_GRACE_MS` (30 s): a bus shown leaving at 09:42 may
  still be at the stop at 09:42:20. The journey's walk is left out under
  45 s. With no bus the glance is the walk's own words, which a 12-character
  cut of "No bus · walk 27 min" would garble. `shortClock` makes "9:38p",
  and `clockAt` puts a no-break space before AM/PM so a line never ends
  between them.
- The answer's `label` is capped at 40 characters, but a small
  home-screen widget shows about 12 to 16.
  `isoSeconds` writes whole-second ISO times: Swift's default
  `ISO8601DateFormatter` rejects the `.000` `toISOString` adds. The whole
  walk is worded "walking 18 min", since "walk" reads as the walk to a bus.
  The answer is logged synchronously and swallows its own errors, so it
  needs no `waitUntil`; answers nobody asked for (`log: false`: wakes,
  `/api/me/day`'s leave-bys) aren't logged, as they would cost rows and
  count as answers.
- `phase.ts`: `AT_STOP_M` (80 m) is at the boarding stop; `CHANGE_GRACE_MS`
  (30 s) after the second bus's time it has left with you on it; a guessed
  second bus leaves within a headway of its time (`secondLeavesMs`), not
  cut at the close, or a time `laterChange` pushed past it would wait for
  the next morning. `changesOf` tries at most `MAX_MOMENTS` (64) moments,
  far more than a day's trip has; a later moment that would need a feed
  read this request didn't make throws `NotPlanned` and counts as a change,
  and any other error fails the request rather than passing for one.
- `next.ts`: `ON_CAMPUS_M` (500 m from a stop) is on campus in the evening,
  when the answer is the way home; "Undo" stays `UNDO_MS` (10 min) after
  "Not going"; the last-bus warning shows from `LAST_BUS_WARN_MS` (45 min)
  before the last bus, and on a trip that changes buses counts whichever
  bus stops first. A room's walk over `MAX_VENUE_WALK_S` is taken as no
  walk. A ride on a public bus reads the alighting stop's arrivals from
  LTA, so it never costs NUS a call that can't list it. Times are 12-hour
  when the account chose so, else when the client asks (`?h12=1`).
- `leave.ts`: a leave-by within `NOW_S` (60 s) is "now". A class's leave-by
  looks at the two days before its latest board first (`LOOKBACK_MS`), as
  only its last two buses matter, and the whole time only when they aren't
  both there. `departures` counts at most `MAX_DEPARTURES` (150, a day's
  worth) a service and stop, from `CLASS_LOOKBACK_MS` (3 h) before a
  class's latest bus. `withSteps` looks `STEP_WALK_MS` (30 min, more than
  any walk to a stop) past the latest leave-by.
- `departures.ts`: no bus is looked for over a day ahead (`PROJECT_MS`)
  unless asked up to a later time. A guess steps by at least a minute
  (`headwayMs`), and the headway is read once an hour, since a class days
  ahead asks for hundreds of windows; Singapore is a whole number of
  hours ahead of UTC, so the hours line up. A chosen bus more than a day
  ago lines up nothing. A departure's `id` is the live bus's plate
  (`<plate>@2` for its pass after next when the feed lists both, its place
  in the list without a plate), else the nth estimate after its anchor
  (`<plate>+n`, `reach+n`, `opens@<ms>+n`), the same for every caller of
  one board, so the card's bus is found among the steps.
- `hours.ts`: in `data/service-hours.json` only a well-formed `[open,
  close]` replaces the scrape's hours, `null` or `[null, null]` says "does
  not run", and anything else (`["", ""]`, a typo) leaves the hours unset,
  which counts as running: a half-filled template must not make a Worker
  that reports no buses ever. A window that closes before it opens crosses
  midnight, and its small hours belong to the next day.
- `transfer.ts` times at most `ROUTES_MAX` (8) routes an answer. `trip.ts`
  keeps a day that has only revisions left (a signal undone), since a plan
  from revision 0 would be dropped against the stored one; a Trip object
  that fails or is slow loses only the phase.
- `residences.ts`: an outline counts `GPS_MARGIN_M` (30 m) around it, how
  far off a phone's fix is indoors, measured on a flat earth (fine at this
  scale); a residence whose first point is 1.5 km off is skipped unread.
  `residenceList` sorts names by code unit, not `localeCompare`, which
  starts ICU. `walk.ts`: the paces are 1.1 m/s slow, `WALK.speedMs`
  normal, 1.5 m/s fast.
- `graph.ts`: `data/opposites.json` pairs stops across a road the scrape
  can't pair by name ("Opp NUSS" and "AS 5"); a listed pair unpairs each
  stop's old opposite, so pairs stay mutual. Its `nearby` list is stops
  close enough for a location to put you at the wrong one, offered by
  Nearby in place of each other but kept apart for routing
  (`oppositeOrPartner`; `oppositeOf` says `across` only for a real
  opposite). `via.ts`: when a line passes more places than `VIA_MAX` (3)
  holds, the higher `rank` is kept (an MRT, then where people live, then
  the rest); a line's own list (`lineVia`) never names its ends.

## What the feed looks like

`test/fixtures/` holds real captured responses and `test/fixtures/README.md`
records what they establish. Three findings changed the code:

**The list key depends on who wraps it.** The feed itself lists arrivals
under `shuttles` (the raw `connectx-ShuttleService-COM3.json`, and the bus
proxy's `data`); `bus.hewliyang.com`'s proxy, where most stop fixtures come
from, puts them under `timings` in an `etas` envelope. `normalize()` returned
an empty array on those captures until a fixture proved it, and now reads
both (`ARRIVAL_LIST_KEYS`).

**Crowding is a headcount, not a bucket.** In hewliyang's captures,
`arrivalTime_capacity` / `arrivalTime_ridership` against 88-seat buses, so
`88/88` means "you are not getting on this one" rather than a vague "high".
The raw feed has `passengers` per row and `px` per arrival instead, `"-"`
when unknown; `normalize()` reads either. Some vehicles report nothing, and
an absent field is not an empty bus.

**A terminus reports the same service under two berth codes.** COM3 is the
D1/D2 terminus and returns both `COM3-D2-S` (a run starting there) and
`COM3-D2-E` (a run ending there); mid-route stops like `UHALL-OPP` and `UHC`
carry a bare code. This is a second direction problem underneath the
`X` / `X-OPP` one, and it is the dangerous kind, because both berths belong to
the same physical stop, so choosing the right stop does not save you. Nothing
orders the two: when no bus is waiting to depart, the terminating arrival is
the sooner of the two, so taking the earliest ETA hands you a bus that ends
its run as you board. `normalize()` reads the `-E` suffix and marks such
a row `ends: true`, and `resolveBerths()` drops those rows, so nothing past
the normaliser knows how the feed spells it; `berth` itself is opaque, only
compared. Where several berths exist and no suffix separates them, the answer caps
`confidence` at 0.5 and says "direction unconfirmed" rather than guessing.

Also: `arrivalTime_ts` looks like an absolute arrival time and would be better
than relative minutes across a cache TTL, but real rows carry timestamps
minutes in the past alongside a positive `arrivalTime`. It is not used.

The times count from the reply's own `TimeStamp`, not from when we asked.
NUS works a stop's arrivals out every 35 to 40 s, all its services at
once, and serves that same reply until the next: `eta_s` doesn't count
down in between. `scripts/probes/probe_arrivals.py` measured it (22 Oct 2026, a
weekday morning, COM3, UTown, KR MRT and PGP polled every 5 s for 10
min): a reply was a median of 20 s old when it came, up to 55 s, and
counted from its TimeStamp a bus's arrival moved a median of 3 s from one
update to the next, against 32 s counted from our call. So
`fetchArrivals` takes the reply's age (`stampLagS`) off every time, never
below 0, and the times count from the call (`fetchedAt`) as everything
downstream reads them. `fetchedAt` itself stays the call's time: the
cache's freshness is decided from it, and an older one would send every
request to NUS. A TimeStamp that's missing, unreadable, ahead of us or
more than `MAX_STAMP_LAG_S` (90 s) behind is taken as no age. The same
probe is why the 15 s cache (`TTL.arrivalsMs`) stays: it already beats
NUS's own cycle, so a shorter one would add calls and no fresher times.

`normalize()` and `normalizeBuses()` treat anything they can't read as
missing, never as zero: an `arrivalTime` that is negative or looks like a
clock time ("-3", "12:30") is no time; `eta_s` is a number or a string of
digits (a decimal point allowed, rounded to whole seconds), so a blank, `false` or `[]` there is no time rather than "arriving
now"; a time more than a week away (`MAX_ETA_S`: an epoch, a changed unit)
is no time; and a live bus with a blank or null latitude, longitude or
direction has no position or heading, rather than sitting at latitude 0 or
heading north. Service names are read as the graph spells them ("d2" and
"D 2" are D2), since everything downstream compares them exactly.

The list itself is found under the names the feed has used (`shuttles`,
`activebus`, ...), or failing those, any array of rows. Only rows: the
shuttle reply carries `hints`, a list of strings, beside its `shuttles`,
and with `shuttles` gone that would otherwise be read as an empty board.

A reply the feed calls OK but that can't be read is a failure, never an
empty board. With no list at all (`hasList`), or a list whose rows lost
what `normalize()` reads, the fetch throws. That is checked by value, row
by row (`arrivalsProblem`): no row names a service, or none names a service
we know, or not one row reads. A row reads when its first time is there
and is one it can read, or is the feed's own "no bus" ("-", or an empty
`_etas`); a missing time (renamed, null) or one it can't (a clock time, a
word, more than a week away) doesn't. When only some rows don't read,
those services alone are no data (`arrivalsUnread`, `StopArrivals.unread`):
`unknown` on the card, never the "no bus" headway guess, which would hand
the headline to another service while the bus that's really next is
missing. The rest of the board stays live, so one odd value doesn't take a
stop down, or, at the probe's stop, put the feed-down notice on every
card. The Worker logs which services didn't read. `busesProblem` throws when no row has a plate or a position,
or when there are rows and not one bus can be read from them (positions
null, swapped or in another format; plates blank), unless they're all at
0, 0, the feed's "no fix yet". Read as it was, every
service would have "no bus", every card a headway guess, the map "No D2
buses running", and the monitor's probe a healthy feed. Thrown, it is the
feed being down: the last answer while it's under five minutes old, then
"No live data", the monitor's email after two checks, and the feed-down
notice on the card. How far away the times are is not checked: after
midnight every real arrival is the next morning's, hours away.

### Reader details

What `fms.ts` and `lta.ts` read, beyond the above, which the code relies on
and nothing else records:

- The envelope can nest more than one level deep (`etas` inside `result`
  inside `data` on some endpoints), so `unwrap()` loops over
  `WRAPPER_KEYS`, at most eight times, rather than looking one key up.
- Raw ConnectX gives each arrival both `eta` (whole minutes) and `eta_s`
  (seconds). `eta_s` wins: minutes rounded back to seconds turn 24055
  into 24060.
- One payload can report the same service, time, plate and berth twice
  under two shapes; `normalize()` keeps the first.
- A service name the graph doesn't know passes as the feed spells it: a
  new route arrives before the weekly scrape adds it.
- The proxy reports a refusal at HTTP 200 with a `code` other than
  `00000`. Any other HTTP status is the host itself saying no (busy,
  down), which no token fixes, so it isn't retried.
- `TimeStamp` comes zoned (`2026-10-22T09:58:41+08:00`) or bare, and a
  bare one is Singapore time.
- `tryVersion()` mints a token and makes one `shuttle-service` call,
  since a 10009 can come from either.
- A response body cut short can leave a JWT without its last part, which
  `failureReason()` blanks on top of `redactDetail()`.
- `active-bus` answers `{ActiveBusCount, TimeStamp, activebus: [{vehplate,
  lat, lng, speed, direction, loadInfo: {occupancy, crowdLevel, capacity,
  ridership}}]}`. `RawBus.heading` is degrees clockwise from north, null
  when the feed leaves it out; `speed` is km/h, 0 when standing.
- `getBuses()` has no stale race: the map polls every few seconds and
  would rather wait for fresh positions than draw a stale jump.
- DataMall's `Load` is `SEA` (seats), `SDA` (standing) or `LSD` (limited
  standing). Its gateway's maintenance page comes as HTML with a 200, and
  is reported as non-JSON. A bus more than a minute past is gone; one
  just due shows as now. A bus of a known service that matches neither
  direction (a short working) is left out, and logged once an hour per
  stop.
- Google Play's uNivUS page is one large script blob; the app's own
  versionName sits just before its target and minimum SDK levels, as
  `[[["2.59.2"]],[[[35]],[[[23,"6.0"]]]]]` (`versionFromPlay`). Other
  version strings on the page belong to reviews. `appversion.ts` guesses
  versionCodes only under a name newer than ours: a page still showing
  our name hasn't caught up, and guessing would spend NUS calls on
  nothing.
- A connection that fails throws whatever the runtime throws: a TypeError
  in Node, a plain Error in workerd ("Network connection lost.",
  "internal error; reference = ..."). `timedFetch`'s signal is its own, so
  any throw but its timeout is the connection (`UpstreamUnreachable`).
- `bus-stops` rows are `{name, caption, ShortName, latitude, longitude}`:
  `name` is the code (`COM3`), `caption` the label (`COM 3`), and
  `ShortName`, already shortened as a widget wants (`Opp KR MRT`), is the
  display name `scrape_stops.py` keeps.
- `pickup-point`'s `seq` is not a dense index: a route's last stop comes as
  32767, an int16 sentinel, so stops are sorted by it and never read as
  1..N. A code in `KNOWN_ROUTES` with no pickup points is skipped, so an
  extra code costs one request.
- The proxy publishes no hours; they're kept by hand in
  `data/service-hours.json` and merged over the graph at load.
- `scrape_stops.py` logs only a redirect's status, never its target or the
  base URL, and sends the version token only over https (or to localhost).
  `TERMINUS_ORIGIN` points it at another Worker.

## Data flow, confirmed

As of uNivUS 2.59.2 (2026-09-28). On 2026-09-05 uNivUS stopped
calling ConnectX directly and moved bus data behind a proxy on its own host:

```
1. POST myizaac2.nus.edu.sg/univus-public/mobile/get-access-token
     headers X-HTD-API, X-APP-API ; body {deviceid, ipaddr, version}
     -> a 24h PUBLIC-domain guest JWT (+ userid)

2. POST inetapps.nus.edu.sg/univus/api/bus-proxy/shuttle-service
     headers x-api-key, Authorization: Bearer <JWT>
     body    {token, userid, domain, deviceid, ipaddr, version, busstopname}
     -> {code: "00000", data: {TimeStamp, name, shuttles: [...], hints}}
```

The guest JWT from step 1 is accepted by the proxy directly, with no seed token,
refresh endpoint or buswidget hop. `data` is the old `ShuttleServiceResult`
contents, so `normalize()` is unchanged. Like every uNivUS endpoint, failure
comes back at HTTP 200 with a non-`"00000"` code; `fms.ts` retries once with a
fresher token (at most one mint a minute) and otherwise reports the stop
unavailable. Any other HTTP status is the host saying no, and isn't retried.

The retired ConnectX path (`fms.connectx.com.sg/apiy/NUSETA`, `nextbus_token2`
as a query param) now answers `{"result":false,"error":4}` to everything.

**The version string is a kill switch.** When NUS ships a new uNivUS, requests
carrying the old `version` start failing with code `10009` "We have a new
release of uNivUS", and every answer degrades to `quality: unknown`. The fix
is the current Play Store build's `univus_android_<versionName>_<versionCode>`
([uNivUS on Google Play](https://play.google.com/store/apps/details?id=sg.edu.nus.univus)),
written to KV. No deploy is needed, and it's live within a minute:

```bash
pnpm exec cf kv keys put config:appVersion --namespace-id <KV id in cloudflare.config.ts> --body univus_android_2.60.0_141
```

`config:appVersion` overrides the `NEXTBUS_APP_VERSION` secret, which is only
the fallback while the key is unset; a malformed value is ignored. Tokens
remember the version they were minted with, so the next call mints a new one.
Usually nobody has to: on a 10009 the cron check runs
[`src/feeds/appversion.ts`](../apps/api/src/feeds/appversion.ts), which reads the new version from
NUS's refusal if it names one, or takes the versionName from uNivUS's page
on Google Play (the one just before the SDK levels: a review's version string
appears earlier in the page). Play doesn't show the versionCode, so it guesses the next
`CODE_GUESSES` (10) after ours, lowest first: builds that never reach Play use
codes up (2.59.2 was 140, 2.60.3 was 144). It tries them with NUS (a token and
one bus call each, three at most per check), writes the one NUS accepts to
`config:appVersion`, and emails to say so. Each candidate is tried once, and
Play is read at most hourly while NUS keeps refusing. If nothing works, the usual "feed is down" email follows, saying what
it tried, with the command above and NUS's full response. After a switch, the
isolates still sending the old version (for up to `versionMemoMs`) are refused
too; a refusal of a version `config:appVersion` no longer holds opens neither
the breaker nor the mint memo, nor quiets its stop or service for
`failMemoS`, so it doesn't stop the isolates already
sending the new one, and that isolate forgets its old version. To see what it would
find today, without calling NUS: `GET /api/health?versions=1` with the
`x-health-token` header. The weekly scrape reads the version the Worker
settled on from `/api/admin/appversion`, so it follows without anyone
touching its secrets.

## Operator passkeys

The dashboard (`/admin/`, its Timelapse section included) opens with a passkey
(`src/accounts/passkey.ts`, `apps/web/public/admin/passkey.js`). Adding one needs
`HEALTH_TOKEN`, typed once on that device; signing in with it answers an
operator session, `op1.<expiry ms>.<HMAC>`, which the pages send in
`x-health-token` where the token went and which `isOperator()` accepts for
12 hours. Only `POST /api/admin/passkey/register` insists on the token
itself, so a session can't add passkeys.

- Nothing is stored but the passkeys, in KV `operator:passkeys` (id, host,
  algorithm, SPKI public key, name). The challenge (its expiry, 16 random
  bytes, a MAC) and the session are signed with a key made from
  `HEALTH_TOKEN`, so there's no KV read-after-write to wait on, and
  rotating the token ends every session at once.
- A passkey belongs to the host it was made on (the WebAuthn rpId):
  terminus.run, terminus.rcn.sh and the beta each want their own.
- The browser hands over the public key as SPKI (`getPublicKey()`), so no
  CBOR is read; attestation is `none`, since the token is what vouches for
  a new passkey. User verification is required. ES256 (DER signatures
  turned into raw r‖s for WebCrypto), Ed25519 and RS256 are accepted.
- To remove a lost device's passkey, edit `operator:passkeys` in KV; to
  remove every passkey and session, delete the key and rotate
  `HEALTH_TOKEN`. Scripts and `curl` still send `HEALTH_TOKEN` as before.
- Each MAC carries a label (`challenge`, `session`), so a challenge never
  passes as a session or back, and a session is exactly `op1.<expiry>.<mac>`:
  anything after the MAC, however well signed, is no session.
  `?register=1` checks the token before the browser makes a passkey, so a
  mistyped token never leaves one on the device that the server won't know.
- Each new passkey gets a random user id, so a second one never replaces
  the first in a password manager.

The dashboard keeps its session in the tab's `sessionStorage` only, and
refreshes the stats every minute while the tab is in front (at once when it
comes back after longer), keeping what's drawn until they arrive. A reply
asked for under a session since locked or replaced is dropped. Each section
has its own address (`#/answers`), opened by 1–9 and 0; `r` refreshes, `/`
searches. Week-on-week figures are the 7 full Singapore days to yesterday
against the 7 before, so a morning's few hours don't read as a drop. Series
keep their colours in a fixed order (`--s1` to `--s5`, checked for
colour-blind separation) when another hides.

## Auth, confirmed

```
POST https://myizaac2.nus.edu.sg/univus-public/mobile/get-access-token
X-HTD-API: <key>
X-APP-API: <key>

{"deviceid": "<16 hex>", "ipaddr": "127.0.0.1", "version": "univus_android_2.59.2_140"}
```

returns `{"code":"00000","data":{"token","userid","domain","username"}}`. The
token is a 24-hour RS256 JWT with `domain: PUBLIC` and `iss: HTD`; its `jti` is
the device id you sent and its `aud` is the issued `userid`. No NUSNET
credentials are involved at any point.

Four things that will bite you:

- **The response has no `expires_in`.** The lifetime is only in the JWT `exp`
  claim, so `auth.ts` decodes the token to find it.
- **`userid` is reissued on every mint**, even for an unchanged device id, so
  it travels with the token in a `Session` rather than sitting in config.
- **A rejection is HTTP 200.** `{"code":"10000","msg":"Invalid API KEY"}` comes
  back with a 200 status line, so anything checking `res.ok` sails straight
  past it.
- **Do not send `X-Forwarded-Proto`.** It makes the NUS load balancer
  intermittently answer 400 "Contradictory scheme headers" (2 of 6 mints in a
  direct A/B, 0 of 6 without).

A new mint doesn't end the device's earlier tokens: on 2026-11-01 a token
still worked after a second one was minted for the same device id.

What else `auth.ts` relies on:

- `ipaddr` is not what the mint checks: probing with it left out entirely
  gave the same "Invalid API KEY" as a bad key, so a Worker, which has no
  LAN address, sends `127.0.0.1` (the app sends its own; an emulator says
  `10.0.2.15`). There is no request signing to reproduce.
- The real `NEXTBUS_AUTH_BASE` carries a path prefix
  (`/univus-public/mobile`), so `authUrl` appends `/get-access-token`
  unless the base already ends with it; used as it stands, it posts to the
  directory. A wrong path answers HTML with a 200, which the mint reports
  as non-JSON with the first bytes of the body.
- Minting a fresh token on every call draws intermittent 400s, so
  `/api/health?probe=1` goes through the ordinary cached path.
- Cloudflare strips `X-Forwarded-Proto` from Worker subrequests anyway.
- `jwtExpMs` decodes the JWT and doesn't verify it: we are its bearer, not
  its audience, and a forged expiry would only cost an early refresh.
- `force` skips both the isolate's memo and KV: clearing the memo alone
  would read the same refused token straight back out of KV.
- One mint per isolate at a time (`inflight`, keyed by version): on a cold
  cache `/api/trip` fetches several stops at once, and each minting its
  own token meant one failed mint left that stop "unknown". A forced
  caller that joins a mint under way still gets a fresh token.
- The device id comes from `NEXTBUS_DEVICE_ID`, else KV `auth:deviceid`,
  kept per namespace once read. A failed KV read throws rather than making
  an id up, which would mint for one device, call as another and overwrite
  the stored one. A newly made id isn't remembered in the isolate: when two
  isolates both find none, only the last write is kept, and the next call
  reads back the winner.
- `UpstreamRejected.detail` keeps up to 2 KB of NUS's refusal, the best
  clue to what a new uNivUS release changed. `redactDetail` blanks the
  envelope's token, user and device ids, any JWT, any field named like a
  key or password, and a value cut short before its closing quote, since
  it goes to the logs and the operator's email.

The 15-minute cron renews the token on both sites while the kept one is
still good but has under `tokenRenewShare` (half) of its lifetime left,
read from the JWT's `iat` and `exp` (12 hours of a 24-hour token; a token
without `iat` counts as `tokenDefaultS`) (`renewToken` in `fms.ts`,
`renewAhead` in `auth.ts`), after the health check and only when that
check passed. That's two mints a day rather than one, but they happen
before the first request after a quiet spell, which would otherwise mint
for itself, and with hours to spare. NUS's auth host refuses every mint
with HTTP 400 for a while at times (about an hour on 2026-11-03, while
calls with a token already held kept working); a renewal that starts with
only a few runs to go can fall wholly inside such a spell and leave the
site with no token. On the beta, with little traffic, the first request is
usually someone opening the app. It is bounded so it can't grow into a
poller. With no token, one already expired, one for another version or KV
it can't read, it leaves the mint to the next request. A renewal that fails
leaves the kept token in use and is tried again each run until that token
runs out, except one NUS refused for its version or key (10009, 10000):
`auth:renewRefused` marks that token until it runs out and no renewal
tries again, so a new uNivUS release costs one refused mint. Once the
token is gone the next request mints, or the version search takes over.
One that works sets `auth:renewed` for 12 hours: at most two a day,
whatever the token's lifetime.

The feed's secrets are its three API keys (`X-HTD-API`, `X-APP-API`, the
proxy's `x-api-key`); the rest of its settings are URLs, the version, the
optional device id and two optional headers. `.dev.vars.example` also has
`LTA_ACCOUNT_KEY`, DataMall's key, which is as secret as the three.

## Analytics

Every answer someone asks for (`/api/next`, `/api/trip`, `/api/me/next`) writes one
decision row, plus one row per timed arrival (eight at most,
`MAX_ARRIVAL_ROWS`), to a Workers Analytics Engine dataset. Answers the server works out for itself are not logged
(`log: false`): the Trip object's wakes, and each class's leave-by on
`/api/me/day`. They would cost rows and count as answers on the dashboard. Two purposes: checking whether the direction
algorithm is right, which nothing else measures, and inter-stop
travel times from the feed's own predictions (`plate` is the join key), a
check on `RIDE.secondsPerHop`. Each kind's columns are declared once,
in `ROWS` (`src/analytics-rows.ts`), which writes every row and builds
every query that reads them; queries and what each kind holds are in
[docs/analytics.md](analytics.md).

Each `/api/me/next` also writes a `next` row (`logNextTook`): how many ms
passed from the request reaching the Worker to its answer built, with or
without a bus in it. The dashboard shows the last day's median and 95th
percentile; it's how the time to open the app is watched.

A Trip object's wake that works out a card writes one `tripwake` row
instead (`logTripWake`): the gap since its last wake, the age of the oldest
arrivals it read, how far the leave-by moved, how late the alarm ran and
whether it pushed, with no user, trip or stop. It tells whether a pushed
card that was stale is the wake schedule's doing or the cache's, before
either is changed.

Logging is a no-op without the binding and swallows its own errors. A logging
failure never fails an answer.

A cron step that fails (the feed check, the calendar, arming trips, ...) is
logged and also written as an `error` row with the route `cron <step>` and
why, so it shows with the errors on the dashboard; it sends no email. The
dashboard asks for the ten routes with the most errors and, apart from them,
for every cron step that failed, so neither busy routes nor many failing steps
can hide one. The clean-up's steps are named `clean-up: <part>`, and the
Overview puts those in one line with each part and its count. The cron's
handler waits for every step, so a long run isn't cut off partway while the
trigger's history says it succeeded. The monitor never acts on a KV read
that failed: it changes no state, sends nothing and writes no incident, and
the next run carries on. Its state is saved before an alert is emailed (an
email that fails, or takes over 15 s, is sent again the next run). KV takes
one write a second to a key, so the state is written once a run: a delivered
alert is noted under `monitor:alerted`, and the next run clears it from the
state. Each run puts the outage list right if an earlier write of it failed.

**The database's size.** D1 holds 10 GB at most (`DB_MAX_BYTES`), which
Cloudflare doesn't raise, and a full database takes no writes. D1 says its size
(`size_after`, free pages left out, so it falls when rows go) with every
answer, so watching it costs no call: every run of the 15-minute cron reads it
from the clean-up's answers (`checkDatabaseSize`), or with one small read
(`readSize`) when every one of those failed, and `/api/admin/stats` from
its own counts, shown under Accounts. Past 2 GB (`DB_ALERT_BYTES`) the
operator is emailed, again each week it stays there (KV
`monitor:database-alert`, read only past 2 GB), and the Overview says so; the
beta's goes to its log. Why 2 GB: it is about 115,000 accounts with a full
profile, against 0.3 MB in December 2026, so ordinary growth reaches it
slowly. New accounts alone, 300 a minute (`RL_ANON`) with every store full (93 KB
each), fill the other 8 GB in 4.8 hours, those with a full profile alone in 26.
The email works that out from what is left (`newAccountsFill`): 18 minutes at
9.5 GB. It is not the fastest a flood can go, and the email says so: nothing
limits all accounts together. `RL_ANON` counts new accounts only, and `RL_ME`
(120 a minute) counts each account by itself, so accounts made earlier fill it
as fast as D1 can write. One minute of 3,000 of them saving one full profile
each (16 KB) is 49 MB, against the 28 MB of 300 full new accounts, and about
30,500 such saves fill the last 0.5 GB. A day of new accounts with nothing in
them is about 130 MB, far too little for an alert, so they can be there already.
Each limit also counts in every Cloudflare location by itself. The size is read
every run, not with the daily clean-up alone, because new accounts alone can
fill the whole 10 GB in 6 hours.

The health check asks NUS for `COM3` (`PROBE_STOP`), served by several
routes almost all day, and LTA for the Central Library's shelter
(`PUBLIC_PROBE`, 16181), where the 95 and 151 call all day. One failed
check is often a blip (NUS answers some requests with a 400), which is why
it takes two. The public feed's state has no alerts: the shuttle is the
product. Its cron steps each run on their own, so a KV failure doesn't stop
D1 cleanup or the reverse; the healthchecks.io ping (`HEARTBEAT_URL`, the
stable site only) goes last, after steps that failed too (those are on the
dashboard), so it only notices a cron that stopped or a run that died.
`armTrips` and `remindTerm` take at least one user a batch, since an empty
batch would never finish the day, and a retry list keeps everything a run
asked that failed, up to two batches. The term reminder retries only a
send that failed: a user with no device it could go to would fail every
time. Retried users' profiles are read 50 at a time (D1 binds at most 100
values).

**The beta's checks.** Only the stable Worker's cron asks NUS and LTA (one
stop each, past the cache). Both Workers run the cron, and the beta asking
too would double that scheduled load for a site few people use. Instead,
whenever a request on the beta opens a feed's breaker, other than the
live-bus breaker alone (the map's buses failing says nothing of the times
at stops), the failure (with NUS's code, response and the version string it
refused) is noted in the beta's KV (`monitor:seen`, `monitor:seen-public`; at most once a minute per
isolate; [`src/feeds/feedwatch.ts`](../apps/api/src/feeds/feedwatch.ts)). The beta's cron reads a
note from the last 15 minutes as a failed check (`sawTrip`) and runs the same
state machine on it, so its status page, the card's "down since" notice and
`/api/health` follow its own traffic, and a note from a version since switched
away from doesn't count. With no traffic there is nothing to note and the
feeds read as up. A refused version (10009) runs the automatic update as on
the stable site, so the beta keeps its own `config:appVersion` current; that
tries a few candidates with NUS, only while NUS is refusing the beta. The
beta emails no one: its alerts go to its logs as `beta: terminus: ...`, with
the fix commands naming the beta's KV namespace (`KV_NAMESPACE_IDS`, kept in
step with `cloudflare.config.ts` by a test), and each run while its feed is
down is counted on its dashboard as the error `cron feed down`.

**The operator's switches.** Seven statistics are collected only once
turned on, on the dashboard (`src/ops/collect.ts`, KV `config:collect:<name>`,
off when unset or unreadable):

- `active` ([`src/ops/usage.ts`](../apps/api/src/ops/usage.ts)): the first cron run after
  Singapore midnight counts accounts with a session used in the last 1, 7
  and 30 days, in all, by app and devices by version, and writes only the
  totals (KV `usage:day` marks the day done). D1 alone only knows "now";
  these rows give the dashboard its month.
- `eta` ([`src/ops/eta.ts`](../apps/api/src/ops/eta.ts)): the cron scores the oldest closed
  recording day of the last 28 not yet scored its current way (`ETA_V`, kept in the file's R2
  metadata), one a run, by joining its `arrival` rows
  (read back through Analytics Engine's SQL API) with the timelapse file:
  `passingsOf` reads when each plate passed 25 m before each stop along its
  line, interpolated between readings (gaps over 2 minutes and impossible
  speeds skipped; a one-way route's first stop is a start, not an arrival).
  Each reading is measured from the bus's last good one: one far back or
  too far ahead (a bus placed on the far side of the road) is passed over,
  until three in a row agree with each other (two, with no good one in the
  last two minutes). A stop is passed once: after a step back (A1 and A2
  reversing out of KRB), the bus driving on doesn't pass it again.
  `scoreEtas` gives each prediction its plate's first arrival, counting one
  cached answer once, and none for a bus leaving its first stop (the `-S`
  berth, whose arrival says nothing about when it leaves). The result is `eta/YYYY-MM-DD.json` in the downloads
  bucket, read for the last 14 days by the dashboard. A day recorded on a
  route line this deploy doesn't have is skipped for that service. It makes
  no call to NUS.
  With the `ETA_MODEL` var `shadow` as well, the next step
  ([`src/ops/etashadow.ts`](../apps/api/src/ops/etashadow.ts)) answers the same day's
  predictions with the arrival-time model ([`src/ops/etamodel.ts`](../apps/api/src/ops/etamodel.ts):
  segment times from earlier days, the feed's usual error, a check against
  where the bus is, a blend), oldest day first, built only from the 28 days before, and keeps the errors,
  with the share over 5 minutes off and the feed's misses by cause, as
  `eta/model/YYYY-MM-DD.json` and the day's segment times as
  `eta/segments/YYYY-MM-DD.json`. Nobody is shown its times;
  [eta-model.md](eta-model.md) has the design and what it needs first.
- `errors` ([`src/ops/apperrors.ts`](../apps/api/src/ops/apperrors.ts)): `POST /api/errors`.
  The Android app saves an uncaught crash to a file and sends it on the next
  start, and sends at once, as not fatal, a failure that ends a widget
  redraw or a widget or alert broadcast (`CrashReports.caught`; a network
  failure there isn't one); the Mac and iPhone apps send MetricKit's crash diagnostics and
  saved Objective-C exceptions on the next launch; the website's
  `/assets/errors.js` reports uncaught errors and rejections from its own
  scripts, five a page at most. None sends a token, cookie or device id,
  and each has a switch (Settings, Account; the website's account page) to
  stop. The server scrubs the message and stack (`scrub()`), fingerprints
  the top five frames without line numbers, and for the website fills in
  its own `API_VERSION`.
- `legacy` ([`src/ops/legacy.ts`](../apps/api/src/ops/legacy.ts)): after each request, the
  Worker checks whether it used the old address, an API path from before
  3.0, or was an app refused with 426 (`config:minClient`), and if so, in
  `waitUntil`, writes one row each: what, the app and version (or
  `browser`, `other`), and the route with no query and ids as `:id`. Most
  requests use none, so most never read the switch.
- `settings` ([`src/ops/settings.ts`](../apps/api/src/ops/settings.ts)): with the active
  counts, once a Singapore day (KV `settings:day`), the profiles of the
  accounts used in 30 days are counted per setting and value
  (`settingsOf`: a missing setting is its default, a list is `some` or
  `none`, never its contents), with Android phones and web apps that have a
  push address. Only the totals are written.
- `keys` ([`src/ops/keyuse.ts`](../apps/api/src/ops/keyuse.ts)): each request to a keyed
  route made with an API key writes, in `waitUntil`, one row: the key's id,
  the route (KEYED's paths hold no ids) and `ok` or `limited` (its rate
  limit refused it), indexed by the key's id so Analytics Engine samples
  each key apart. The dashboard joins the id to `api_keys` for the name
  and the owner's email, so a revoked key's rows are only counted.

- `timing` ([`src/ops/timings.ts`](../apps/api/src/ops/timings.ts)): `POST
  /api/timings`. A client sends nothing until told to: every `/api/me` and
  `/api/me/*` answer carries `x-terminus-timings: on` or `off`, which all
  the clients already fetch, so finding out costs no request and changes no
  body. The header is what the isolate last knew, refreshed in `waitUntil`
  (KV at most once a minute), so no answer waits for it; the first from a
  new isolate has none, which means "as before", and a client that has never
  seen one doesn't send. Only a live answer counts, not one kept offline by
  the service worker or an app. While it is `on`, those answers also carry
  `x-terminus-protocol`, the HTTP version the request came by, which Android
  sends back with each sample taken after it: its HTTP client can't say. On `off` the client drops what it holds; the
  reply to a batch carries the header too. A batch is 1 to 20 samples, one a
  minute at most, sent once with no retry: a 400 or a 429 drops it. With more
  than 20 waiting, a client keeps a random 20, not the first or the last.

### Where a request's time goes

Every request gets a `RequestTiming` ([`src/timing.ts`](../apps/api/src/timing.ts)),
kept in an `AsyncLocalStorage` as the request's language is, so requests an
isolate answers at the same time never mix. Handlers don't pass it on:
`withTimedBindings` gives an `env` whose bindings count and time every call,
and `edgeCache()` is `caches.default` doing the same. A run of the cron gets one
too, for its count of calls alone. The phases:

- `auth`: looking up the session or the API key.
- `d1`: waiting on D1, wherever it was called from. A batch counts each of
  its statements.
- `gate`: the edge cache, the feed gate and the feed behind it, and the
  placed buses and the day plan kept in the edge cache.
- One for each other kind of call (`CALLS`):

  | Name | What it waits for |
  | --- | --- |
  | `kv` | KV `get`, `getWithMetadata`, `list` |
  | `kvput` | KV `put`, `delete` |
  | `trip` | the Trip object, its answer read |
  | `gatedo` | the FeedGate object |
  | `cache` | the edge cache's `match` |
  | `cacheput` | the edge cache's `put`, `delete` |
  | `feed` | NUS (a token, arrivals, live buses) and LTA, the body read |
  | `limit` | the rate limiters |
  | `r2` | R2; its body too, when the Worker reads it rather than streams it |
  | `assets` | the website's files |
  | `other` | email, push notifications, NUSMods, the calendar, Google Play, the timelapse recorder, Analytics Engine's SQL, the heartbeat |

- `compute`: the total less any time waiting on `d1`, `gate` or a call above.
- `total`: from the request reaching the Worker to its answer.

What overlaps what:

- `auth` holds the `d1` of the session's lookup. What it adds to that,
  hashing the token, is in `compute`.
- `gate` holds the `cache`, `gatedo` and `feed` of the shuttle and public
  feeds, and on a new isolate the `kv` and `kvput` of the token NUS needs.
  `cache` is also outside it for the map's files and a failed token mint,
  and `gate` is longer than the calls in it by what it computes, and by
  waiting on a call another request on the isolate had already started:
  that call is counted by the request that started it.
- Two kinds side by side each count their time, so the kinds can add up to
  more than the total. Two calls of one kind side by side count it once.

`compute` still holds a wait in one case: a KV read shared by two requests
on a new isolate (the calendar, the switches) is counted by the first alone.
The KV reads a request starts as it arrives (`readEarly`) count as waited
for from then on, and overlap `auth`: a request that turns out not to need
one still shows it.
And a call given up on (the Trip object after 3 s, a feed slower than
`staleRaceMs` with an old answer to give) goes on being timed until the
answer leaves.

Work the user doesn't wait for (`waitUntil`: a session's `last_seen`, the
crowd tally, an answer put in the edge cache or the gate, pushes to the
other devices) runs in `inBackground`: it is counted, not timed. A clock in
a deployed Worker moves only when I/O ends, so pure CPU time shows as 0
until the next I/O; the dev stub's clock has no such gap.

There is one wrapper for each binding, kept for as long as the isolate
(`wrappedOnce`), because the memos (the NUS token, the version, the
switches, `failureNotes`) are kept by the binding object itself. The cron,
the Trip object and the timelapse recorder take their `env` through
`withTimedBindings` too, though nothing of theirs is timed: with a raw `env`
they would keep memos of their own, and a token renewed by one would be
used stale by the other, one more call to NUS. A Durable Object's calls are
its own, never the request's that asked it.

The header, `Server-Timing`, is in ms. `d1`'s description is its statements;
the other kinds are there only when called and waited for, and theirs is how
many such calls:

```
auth;dur=9, d1;dur=17;desc="4", gate;dur=112, trip;dur=8;desc="1", cache;dur=3;desc="5", gatedo;dur=9;desc="1", feed;dur=96;desc="1", limit;dur=1;desc="1", compute;dur=6, total;dur=152
```

`cold` at the end marks the first request the isolate served, whose memos
are all empty.

`first()` in the wrapper reads its row through D1's `all()`: the two send
the same query, and `first()` throws away the `meta` that says how long the
SQL took and where. The request row keeps both.

What a route's header says is decided in `API_ROUTES`
([`src/routes.ts`](../apps/api/src/routes.ts)); a test fails for a route in
the spec without a decision.

- Phases: the bus answers, the static data and most of `/api/me/*`, which
  tell a signed-in caller about their own request.
- The total only: the routes that handle a secret or an identifier for a
  signed-in caller (API keys, devices, sessions, pairing codes, push
  tokens), `/api/errors`, and any answer that isn't a success.
- Nothing: signing in, codes, app sign-in, pairing, signing out, the
  operator's and the timelapse's routes, `/api/health` (it takes the
  operator's token), and every 401, 403 and 429. Those answers are worded
  alike whether or not an address is blocked or has an account or a code is
  live, but the work behind them differs, and the Worker's own clock would
  show it without the network's noise.

Each request also writes the same numbers to Analytics Engine as a
`request` row, for every route, those with no header too: only the operator
reads them ([analytics.md](analytics.md)). So does a page, a download or a
map file that read R2 or the website's files, under a label that names no
path (`siteLabel`); those have no header.

A test reads a request's numbers with `timingOf(res)`, on any route, header
or not. After `ctx.settle()`, `timingOf(res).statements` and
`timingOf(res).calls` (`calls.kv`, `calls.trip`, `calls.feed`, …) count the
background's too; `waitedCalls` leaves them out, as the header and the row
do. `bindings.test.js` holds them against what the bindings saw.
`timingOf(res).d1Trips` is how often the user waited for D1: a batch is one
trip however many statements it holds, and the background's are left out.
`d1-trips.test.js` pins the trips and statements of each account route, so
a query added in series fails there.

### Where the Durable Objects run

Every object is asked for with `locationHint: 'apac'`, which may not mean
Singapore, where the Worker is placed and D1 lives. Cloudflare has a
narrower `apac-se`, for Singapore and Indonesia ([changelog, 19 June
2026](https://developers.cloudflare.com/changelog/post/2026-06-19-apac-ne-apac-se-location-hints/),
[the hints](https://developers.cloudflare.com/durable-objects/reference/data-location/#provide-a-location-hint)).
A hint is a best effort, counts only when an object is first created, and an
object doesn't move afterwards.

`GET /api/admin/where?hint=apac` (or `apac-se`;
[`src/ops/where.ts`](../apps/api/src/ops/where.ts)) measures it. It asks one
FeedGate and one Trip object, named `placement probe <hint>`, which no stop,
service or account can be: a gate's names have a `/`, a trip's is a UUID.

- `worker.colo` is where the request ran, `worker.ingress` where it came in
  (`request.cf.colo`). `placement` is `remote` when they differ, as the
  answer's `cf-placement` header says too.
- Each object's `colo` is where it runs. Neither it nor a placed Worker can
  ask the runtime, so both read `colo=` from
  `https://www.cloudflare.com/cdn-cgi/trace`
  ([`src/whereabouts.ts`](../apps/api/src/whereabouts.ts)).
- `firstMs` is the first round trip, with the object's start in it (on the
  first run ever, its creation); `pingsMs` the ten after, one at a time, and
  `meanMs` their mean. A deployed Worker's clock may move in whole ms.

An object answers `/probe/ping` and `/probe/where` before it looks at its
storage, so a probe claims no feed window, sets no alarm and keeps nothing.
An object that is missing or doesn't answer in 8 s is `null`.

## Known weaknesses

- **A room's other stops are used by the account's trips only** (`/api/me/next`,
  `/api/me/day`). The public `/api/next?to=` and `/api/trip?to=` keep one stop per
  building: they count no walk from the stop to the room, so a second stop
  would look as near as the first. On the bus, the arrival line counts the
  walk from the room's usual stop, not the one you get off at. And path
  length can't tell an easy walk from a hard one: a stop the map wrongly
  prefers needs an entry in `data/src/venue-stops.json`, found by someone
  who walks it: the apps' Send feedback page asks for these.

- `RIDE.secondsPerHop` is a **guessed constant** and the ranking inherits its
  error. It separates a 2-hop ride from a 14-hop ride, which is the case that
  matters; it does not reliably separate 4 hops from 5. `stop.confidence`
  reports which situation you are in: below ~0.6, the answer is little better
  than a coin flip. The feed's own predictions are the way to check it
  ([docs/analytics.md](analytics.md)).
- For a shuttle, `quality: 'scheduled'` has no timetable behind it. It means
  "inside operating hours, feed gave nothing, here is a headway estimate".
  (For a public bus it is LTA's own timetable.) It is the weakest rung that
  still gives a time, and it is labelled as such; only `unknown`, with no
  time at all, is weaker.
- The `-E` rule rests on one captured stop's arrivals. `stops.json` has `-E`
  berths at all three shuttle termini (`KRB-A1-E`, `KRB-A2-E`, `COM3-D1-E`,
  `COM3-D2-E`, `KV-P-E`), but only COM3's arrivals are in the fixtures.
  `resolveBerths()` drops every row that ends here rather than preferring
  `-S`, since route P starts at a bare `KV`. If a terminus spells its berths
  differently in the arrivals, it falls through to the ambiguous branch and
  caps confidence, which is the safe direction to fail, but it wants a
  second terminus in the fixtures to confirm.
- Most stop fixtures come from `bus.hewliyang.com`'s proxy, not the feed
  directly: the rows are passthrough, the envelope is his. One raw ConnectX
  `ShuttleService` body (`connectx-ShuttleService-COM3.json`) confirms the
  rows. There's no capture of the current bus proxy's reply yet; `normalize()`
  is tested on both shapes it replaced.

## Clients

The Android widget and app ([apps/android](../apps/android)), the Mac menu bar app
([apps/macos](../apps/macos)), the iPhone app and widgets ([apps/ios](../apps/ios), not
released yet) and the website ([apps/web](../apps/web)) all use `/api/me/next`.
The Android app, the web app and the Mac (in a window of its own) also have
the campus map: `/api/campus`, `/api/buses`, `/api/arrivals` and `/map/*`. The Stops
tab (web, Android and iPhone) opens a service's whole line with `/api/line`. The apps
download `campus.pmtiles` once and read it from disk, since MapLibre Native
fails the whole style when one streamed piece fails. The Mac's MapLibre is
built from source (`scripts/vendor/vendor-maplibre-mac.sh`; no macOS build is
published), and its Metal renderer draws the style's background layer over
the street map's fills, so the Mac drops that layer when the street map is
there.
For local work, `node scripts/dev/dev-stub.mjs` runs this Worker with a fake bus
feed and a seeded test account.

The apps call terminus.run (the beta's: beta.terminus.run), the address
people see, and open links there: the project's own domain, which goes with
it if someone else takes it over. Android has it as `API_BASE`, `LINK_BASE`
and `SITE` in BuildConfig; the Mac as `Api.base`, `Api.linkBase` and
`Api.site`, with `TerminusAPI` and `TerminusSite` in the beta's
Info.plist; the iPhone the same, from `TERMINUS_API` and `TERMINUS_SITE`
in `project.yml`. The Mac's Sparkle feed is there too.

No app has a backup address built in. The old address was one until
3.6.0; it's the owner's, so it doesn't go with the project, and an app
shouldn't send its token to an address that might one day answer for
someone else. The code stays: with a second address in `SERVERS` (Android)
or `TerminusBackup` (the Mac and the iPhone), a request that can't reach the chosen address at all goes once to
the other, inside the same deadline (`Servers.order`): only when the server
was never reached (no DNS answer, a refused connection, a TLS handshake cut
off), so it can't arrive
twice; a GET also after any other reset. Once the backup has answered, it
goes first for 10 minutes, so a refused address doesn't slow every request.
Only an address built in for the app's own site has a backup (`Servers.own`):
the dev stub, a `TERMINUS_API_BASE` or `-PapiBase` of any other spelling, and
the other channel's site have none, are nobody's backup, and say what an app
says offline when they don't answer.
On the iPhone a request goes to the server its token came from
(`TokenStore.home`), noted as the token is issued, saved or read, not to the
one chosen since. The site's token is in the keychain under `site`, as it
always was, and any address but the app's own keeps one under its own name.
So after a change in the developer menu the old account
gives up its alerts where it has them, and the new server never sees its token.
Apps before 3.3.0 call the old address, and apps before 3.6.0 fall back
to it, so it stays on the Worker; if the
project changes hands, a small proxy on rcn.sh passing every request to
terminus.run keeps them working until they're gone.

Settings, About has a developer menu, always there in debug and beta
builds, and in a stable release after seven taps on the version. It shows
diagnostics for a bug report (`Diagnostics.kt` with `ui/DeveloperSettings.kt`,
`Diagnostics.swift`): the server and how far the device's clock is from it,
what the alerts and push depend on (notification and, on Android,
exact-alarm permission, battery optimisation, the last push), the last
answer and the next background refresh, and the last 50 requests to our
server (`RequestLog`, in memory: method, path without its query, status,
time taken), so no place is ever in it. Copy diagnostics puts it all on the
clipboard as English text, times in Singapore's; nothing leaves the device
otherwise.

With more than one server built in, which is a debug build, the menu also
picks the server (`Servers.kt`, `Servers.swift`, one file for the iPhone and the Mac): the site's
address or the dev stub (Android: `localhost:8787` through `adb
reverse`, or `10.0.2.2:8787` from the emulator; Mac: `localhost:8787`).
Nothing can add a server: a saved choice that isn't
built in (dropped by a later version, or written by another app into the
Mac's preferences) is ignored on every read, and the default used. The
stub keeps its own sign-in, so a real token never goes to it over plain
HTTP: Android keeps each server's token under its address and restarts the
app (`Store.sessionFor`: the one in use is `token`, whose server is
`token-of`; the others are `token-site` and `token-at <address>`); the Mac keeps a token per folder
(`terminus`, `terminus-beta`, `terminus-dev`, inside `AppData.support`, which
is a temporary folder for any process that isn't terminus, a test run above
all; such a process keeps its settings in a file there too, `AppData.settings`,
where terminus itself uses its own preferences) and relaunches; the iPhone keeps the site's token and the stub's under
their own keychain accounts (`TokenStore`). The site's addresses are one server with one token, so a
saved choice of the old address, dropped in 3.6.0, falls back to
terminus.run still signed in.

An Android build made with `-PapiBase` talks to that address alone
(`FIXED_SERVER`): it has no server to choose, and a choice saved by another
build is ignored. Installed over a build signed in elsewhere, it starts
signed out, and that session is back when a build for its server is. A
debug build older than `token-of` said nothing of whose token it kept: it is
taken for the stub's if the stub was chosen in the menu, otherwise the
site's. So the token of an older build made with `-PapiBase` is filed as the
site's: the next build for that stub starts signed out, and a debug build
that does talk to the site sends it there, where a stub's token is worth
nothing and is refused. A stub's token that such a build had put aside
(`token-local`) is not read any more and goes with the next change of
session. Each happens once for an install, in debug builds only, and the
developer pairs with the stub again. A release has one server and none of
this: its session is read where it always was.

### How setup moves

The welcome screen, setup and the first look at Now move as one sequence on
the iPhone, Android and the website. The Mac's setup is a window of its own
and stays as it is. The three share one set of numbers, so they stay alike:
change one here and in all three. Times are in milliseconds, distances in
points, dp or CSS pixels.

Three curves, as `cubic-bezier`: **out** `(0.23, 1, 0.32, 1)` for what
arrives or leaves, **in-out** `(0.77, 0, 0.175, 1)` for what moves and stays
on screen, **drawer** `(0.32, 0.72, 0, 1)` for the sky and the tab bar. A
piece that "arrives" goes from clear to opaque while it moves from the offset
given to its place; one that "leaves" does the reverse. A list of pieces
starts one after another, each later by the gap given.

**Welcome to setup** (about 0.8 s). Both screens are drawn at once, setup
over the welcome screen, neither with a background of its own.

| Piece | Motion | Lasts | Starts | Curve |
| --- | --- | --- | --- | --- |
| Livery stripes | each pulls back along its own slope to the leading edge, the lowest service stripe first, the accent line last | 360 | 0, gap 12 | in-out |
| App icon | leaves, 40 towards the leading edge, shrinking to 0.95 | 180 | 0 | out |
| Language switch | fades out | 140 | 0 | out |
| Name, tagline, badges, buttons | leave as one, 48 towards the leading edge | 200 | 0 | out |
| Step line's track | grows from its leading end | 460 | 180 | out |
| Step line's marker | arrives, growing from 0.6 | 260 | 180 | out |
| Step line's other stops | arrive, growing from 0.6 | 260 | 300, gap 80 | out |
| Step names | fade in | 220 | 220, gap 80 | out |
| "Skip setup" | fades in | 220 | 320 | out |
| The step's blocks (title, line under it, each group) | arrive from 56 on the trailing side | 420 | 270, gap 45 | out |
| Bottom buttons | arrive from 24 below | 380 | 320 | out |

**Step to step** (about 0.6 s). `d` is 1 going on and -1 going back.

| Piece | Motion | Lasts | Starts | Curve |
| --- | --- | --- | --- | --- |
| The old step | leaves as one, 48 against `d` | 170 | 0 | out |
| The new step's blocks | arrive from 72 on the side of `d` | 400 | 50, gap 45 | out |
| Step line's fill and marker | travel to the new stop | 380 | 0 | in-out |
| A stop just passed | takes the accent colour | 160 | 140 | ease |
| Step names | change colour | 200 | 0 | ease |
| Bottom buttons | stay where they are; a changed label or look cross-fades | 200 | 0 | ease |
| "Back" | slides in from the leading edge, or out to it | 260 | 0 | out |

**Setup, or a sign-in, to Now** (about 1.2 s).

| Piece | Motion | Lasts | Starts | Curve |
| --- | --- | --- | --- | --- |
| Setup | leaves as one, 16 downwards | 200 | 0 | out |
| Now's sky, with its horizon | comes down from above the window, by its own height | 560 | 0 | drawer |
| The sky's words (name, chips, each line of the head) | arrive from 12 below | 320 | 260, gap 40 | out |
| The card's parts under the horizon | arrive from 24 below | 380 | 320, gap 55 | out |
| Tab bar | comes up from below the window | 420 | 320 | drawer |
| The road's bus | drives in from the leading edge, wheels turning | 800 | 420 | out |

Now is whatever it would have been: the card, its skeleton while the card
loads, or "No timetable yet".

**Welcome to sign-in or pairing, and back**: the new page slides in over the
old from the trailing edge while the old moves 30% of the width the other
way, 420 on the drawer curve (the iPhone's own push does this).

**Inside a step.** A pressed button, tile or chip shrinks to 0.97 (140,
out). A chosen tile's fill and outline change over 180, and its tick grows
from 0.7 (220, out). What a choice adds under it ("Your stops", the walk, the
imported classes row by row) arrives from 10 below (260, out, gap 45); the
tiles "All halls and colleges" adds arrive from 8 below (220, gap 30). A
permission's "On" arrives growing from 0.9 (220, out).

**Rules.** Nothing waits for motion: every control takes a tap while it
moves, and a tap ends what is still moving at its end state. The one wait is
for a double tap, not for motion: a step's buttons take no tap for 300 after
the step changes. With reduced motion asked for, the iPhone makes every row
above a 180 cross-fade with no movement (Back and the button beside it change
places at once, and nothing shrinks under a press), and the website moves
nothing and cuts straight across, as the rest of the site does (with
Android's animations off, nothing moves there either).
Only the first look at Now after setup or a sign-in moves; opening the app
never does.

**On the website** the moves are Web Animations, asked for through
`assets/motion.js`. What leaves is a picture: the form or the step is gone
from the page at the tap, so an inert copy of it (`ghostOf`) is laid over
where it was, on `body`, and removed once it has moved off. The steps sit in
a card there, so the card's frame fades in (200, from 180), and when the new
step is taller or shorter the card's height changes over 380 (in-out) with
the buttons riding its bottom edge; a step change while that is still going
ends it and starts again from the height the card has reached. The step that
comes puts its buttons where the last one's were, so for 300 after a step
change they take no tap: the second tap of a double tap would otherwise skip a
step, or end setup. Setup and sign-in end on another page, so the account page
leaves word for the app in the tab's `sessionStorage` (`terminus.arriving`,
good for 10 s and read once), and only when setup has just ended or a code
has just signed someone in: an account that passes through the account page
on its way to the app (the landing page's Web tile, an emailed link opened in
a new tab) has left no screen, and opens the app like any other visit. The
app starts every piece on the page's one clock, and for 1.3 s a piece drawn
late (the card in place of its skeleton) joins at the point the others have
reached. The step line's marker is a box two thirds of the line wide, moved
by its own width, so the line clips what reaches past its end
(`overflow-x: clip`); without that a finger can drag the page sideways.

**On the iPhone** it is in `UI/Motion.swift`. A screen that arrives is a
stage (`stages(arriving:)`), and each piece on it says when it comes
(`arrives(_:)`, in the order given, with the offset and times its `pieces`
set). `RootView` shows the three screens in one stack and keeps a
`ScreenTrail`: a screen arrives only within 2 s of the one before it, so
opening the app, or changing its language, moves nothing. The welcome screen
stays drawn under setup until its livery has gone (`Leaves`), and setup's own
background comes only then. A piece drawn after its stage began (the card in
place of its skeleton) waits only for what is left of its start. Setup's first
step is a piece of setup's own stage (`stages(arriving:within:)`), so a
profile that loads late puts the step where its skeleton was in one frame,
and the skeleton arrives as the step's blocks would, never over the screen
that is still leaving. A step's buttons take no tap for 300 after the step
changes (`StepTaps`). The tab bar
is the system's, which cannot be moved: at the bottom of a compact width it
is hidden until 320 and then fades in as the system does it, and at the top
of a regular width it stays, since hiding it there would move the page under
it. The pages for sign-in and pairing use the system's own push. In a debug build `TERMINUS_SLOW=5` makes every one of these moves
five times as long, to look at it frame by frame.

**On Android** it is in `SetupMotion.kt` (the numbers above, as plain Kotlin
with its own tests) and `Moves.kt` (the one clock every piece reads); how
they work is under "Setup's moves" in the Android app's list below.

### The Android app

How `apps/android` behaves where the code alone doesn't say why
(`Api.kt`, `Store.kt`, `LeaveAlerts.kt`, `LiveService.kt`, `Push.kt`,
`MapFiles.kt`, `Buses.kt`, `MapData.kt` and their neighbours):

- **Reading answers** (`Api.kt`). Each part of the card is read on its own
  (`lenient`): a malformed part is left out and the rest still shows. A
  reply that isn't the shape this version reads at all is a `ParseError`
  ("unexpected response"), never taken for the network failing
  ("Offline"); a 200 that isn't JSON is one too. An error page without the
  API's own `error` (an HTML page from in front of the Worker) shows a
  plain sentence, not "HTTP 502". The API's lower-case errors become
  sentences (`sentence()`), keeping "terminus" lower case and ending
  Chinese with a full-width stop.
- **The kept card** (`KeptCard.kt`). The last answer to the plan shows from
  the first frame: as it is while it's good, marked old once its `staleAt`
  has passed or when it has no `card`, and
  not at all once its `asOf` is on an earlier day in Singapore: a skeleton
  then, on a launch or a return to an app left open overnight. The day
  plan is shown only on its own date. Old by the server's clock, whose
  skew is kept with the answer. Widgets keep their own rule
  (`widget/Staleness.kt`) and don't know about earlier days: past its
  `staleAt` a trip or a ride is its title in muted ink over "Times may be out
  of date", with no time to get off, next stop or bus on the road
  (`WidgetFace.kt`), and after a failed refresh it says both why and that it's
  old ("Offline · These times are old"). An old card
  ends no launch time but its own, `launch_old_card` (logged only), since
  nobody can act on it. Whatever its phase (a ride, "You're here", a free
  day), it is its title in muted ink over "Updating times…", then "These
  times are old" if the refresh fails: `KeptCard.aged` takes out
  everything that reads as now, whether it aged on screen or was kept.
  Today's rows go to muted ink, time and title, with the old card above them:
  when the list was answered before that card went old (its `staleAt`, or the
  midnight that ended its day if that came first), or 15 minutes ago
  or more, whatever the card (`KeptCard.todayOld`; the card counts only while
  Next is chosen). `UiState.dayAt` is when the server answered the list, by
  its clock, so a kept copy keeps its own age, and only an answer resets it.
  A list more than a minute ahead of the clock was kept by a phone that ran
  fast and has been put right: how old it is can't be known, so its time is
  forgotten (`Store.dayFetchedAt`, `UiState.onlyTodays`), it counts as old, and
  it is asked for again with the next card.
  At midnight in Singapore an earlier day's card, list and line about a class
  leave the open screen, as they do when the app is opened
  (`UiState.withoutEarlierDay`), on the minute that also turns the sky, counted by
  the server's clock. `MainScreen` draws from that alone, so a reply about
  yesterday that lands after midnight, or a tab opened again, never shows
  yesterday under "Today". Today's come with the next request, within 30
  seconds, over the lines that stand for them.
  The large widget's list follows the same rule each time it is drawn, but
  lasts 3 hours, not 15 minutes, as on the iPhone. The widget's refresh reads
  that list again only once it is an hour old (`WIDGET_REFETCH_MS`), so 15
  minutes would leave it grey about four fifths of the time it shows, on a day
  simulated with the server's own answers. While there are classes it came
  back within 75 minutes there; the 2 hours to spare (`WIDGET_LATE_MS`) are for
  Android holding back alarms on an idle phone. On an evening with nothing left
  to plan the next refresh can be 5 hours away, and the list does go grey. The
  kept answer, day and boards go when a token is
  written or removed (`Store`).
- **A launch asks before it draws** (`LaunchAsk`). `MainActivity.onCreate`
  asks for the card before the first screen is composed, and the Now tab's
  own first ask is skipped when that one was made, so there is one request
  however soon the reply lands. It asks only when the launch opens on Now:
  a link to Nearby doesn't, and an app Android ended and restores does so
  only if the card was on screen when it was left (`onSaveInstanceState`).
  Nothing goes with no account or during setup. A re-created activity (a
  new font size) keeps its view model and asks nothing ahead. Leaving the
  app before the first screen forgets the early ask, so coming back asks
  as any return does.
- **The list's place** (`DayAsk`). `/api/me/day` is asked with the
  position its card was asked with, so the two never disagree. When it's
  due (none yet, over 2 minutes old, another language) it goes beside
  `/api/me/next`; a first request with no usable position holds it for
  the fix, and it then goes once, with the second request, or with no
  position when the fix fails. A second request always takes the list
  with it. A list that failed, or was worked out with no position or
  over 50 m from the card's, goes again with the next card that has a
  usable one, a timed refresh's included; one that keeps failing goes
  less and less often with those (`restMs`, up to 5 minutes). The list
  makes the server ask NUS about the stop each later class leaves from,
  so a move asks once per 50 m at most, never more often than the card,
  and a request on its way isn't replaced for less. The list's position
  is held in memory only (`Store.dayAt`), so a kept list goes again on a
  cold start. A changed destination or phase asks again only if the list
  didn't go with that card. A timed refresh sends the app's own fix
  while it is under a minute old, whatever the system holds: a more
  accurate one makes the server ask NUS about more stops, for a refresh
  nobody is waiting for.
- **Today beside the card** (`UiState.today`). At 800 dp and over the first
  frame takes one column or two from the last day plan kept: today's own
  rows, a skeleton of three when an earlier day had some or none is kept,
  and one column when the kept day was empty. An empty answer gives the
  pane up in the frame of the card's answer; a failed one keeps the pane
  but takes no room in it, so "Updated … · Is this wrong?" moves to the top,
  where the heading would be. Rows that come later go above it. A place's card, which asks for no day, has no
  pane to wait in.
- **Deadlines.** A fast request (widgets, a push, an alarm's broadcast,
  the live notification: anything inside the ~10 s a broadcast or a push
  handler gets) has 2 s to connect, 7 s to read and 9 s in all
  (`FAST_DEADLINE_MS`), across both addresses (`Servers.order`). The Worker
  gives each NUS call up to 5 s and a cold `/api/me/next` mints a guest
  token first, which usually fits in 7 s; the rare re-mint and retry
  (~20 s) is left to the next refresh. The exchange runs in `blocking()`,
  which disconnects on cancellation, so a DNS lookup (no timeout of its
  own) can't outlive the deadline.
- **What the engine sends again.** `HttpEngine` repeats a request by
  itself when a connection it reused turns out to be cut before any
  reply, whatever the method, so one tap could make two accounts. It
  must rewind the body to do that, and a body in fixed-length mode can't
  be rewound (`UploadDataProvider.rewind`), so a POST the server would
  act on twice goes that way (`harmlessTwice`): a cut one fails once and
  the person tries again. Those are making an account, pairing, signing
  in, merging, importing and feedback. A new route goes once
  until it is on the list. A signal, a step, a choice, a
  one-off trip, the push token, a pairing code, checking one and signing
  out leave the server as one would, so the engine may repeat them
  ("On the bus" too: the server keeps the ride when it comes again).
  Loading times and crash reports may be repeated too: at worst a sample
  counts twice. The write waits for the connection when a request goes
  once, so it runs inside the same timer. A cut PUT may still go two or
  three times: `If-Match` lets only the first change anything, and the
  rest get 412. After a 412, a reply that never came or couldn't be read, or
  any 5xx (the database can give up after it wrote), `saveChanges`
  reads the profile: if it is what was sent, as the server keeps it
  (`isSaved`: classes and usual times sorted, names tidied, past
  one-off trips gone), the save counts as done, so nothing is applied
  twice and nobody is told "Not saved" of a change that was. A lost save
  is never sent again, and except after a 412 that one read ends it: when the
  save isn't there, `ProfileSaver` holds what was read, with its `ETag`, so
  the screen shows what the server has, and "Not saved" gives the save's own
  error. If the read fails too, it keeps what it had. An account that
  changed during the read gets none of it.
  A "Not going" whose reply is cut partway is not sent again either: when
  the list fetched after the failure no longer has the class
  (`DoubtedSkip`), "Couldn't remove it" goes and the card is asked for once.
- **Several classes taken off Today at once** (`Leaving.kt`). Classes whose
  removal failed come back where they were, in whatever order the failures
  arrive (`putBack`), as on the Mac: each removal remembers the whole list, with
  the rows still on their way out, and a row that came with a later list is
  placed by its start. A failure that arrives once the day has changed puts
  nothing back and says nothing.
  Lists are numbered as they are asked for, by the app and the widget's
  refresh from one count in the app's settings (`Store.numberNextDay`), so a
  restart goes on from it and the clock has no part. A class stays out of
  every list while its removal is being sent, and after that out of any asked
  for before the server took it (`listed`), so one already on its way can't
  bring it back.
  Every press on a class goes into one log in the app's settings
  (`KEY_DAY_OUT`), wherever it was made: its row, the card, or "Not going" in
  the leave notification (`LeaveAlerts.press`), which may run with the app
  closed. A press takes its place when it is made (`press`), from a count that
  only rises (`KEY_DAY_PRESSES`), and counts once the server took it (`taken`);
  an undo on the row counts at once. The newest press that counts decides, so
  the order of the replies has no part: one that is taken drops those before
  it, whose own replies then find nothing to change, and one that fails goes
  and leaves it to the one before. A failure is said only for the newest press.
  Each entry holds the first list number that can know of it, and goes when a
  list with that number or a later one is kept, or with its day. A list numbered
  lower than the one kept is dropped, and the app shows the kept one instead.
  "Skip every trip left today" is a press on `EVERY_TRIP`, for every trip still
  to come, since a list on its way may hold trips the screen has not seen, and
  "Back on campus" is the next one on it. That pair stands apart from a class's
  own presses: "Back on campus" leaves a class removed on its own out, and a
  class undone after the skip shows alone. Such an undo stays in the log for as
  long as an older skip does, answered or not.
  The widget and the next start read the kept list through the log
  (`keptDay`). The open screen does too (`showKept`, after a press, and
  `listed`, which forgets a press the log has dropped), and also hides a class
  whose removal is still being sent. So an undone class shows at once, with or
  without a new list. A list from after the removal lacks it, so a removal
  keeps the class's row as the server sent it (`KEY_DAY_ROWS`, for that day
  only), and an undo that stands puts it back by its start time (`withUndone`)
  until a list that knows of the undo is kept. An undo not answered yet does so
  only for lists asked for before it was pressed: one lost with the app must
  not show the class all day. Nor does an undo from before the last skipped day
  (`KEY_DAY_SKIP`), however late its answer. A class goes back before those it
  clashes with, as it was (`aheadOf`). After any answer to a press in the app a
  new list is asked for, and one on its way is dropped. A press in the
  notification redraws the widget; an open screen shows it with its next list
  or press. The notification's button carries the day of its class and a mark
  of the session it was posted for: a press on another day, or left from
  another account, records nothing, and the second is not sent either. The line
  about a class ("removed from today", "Couldn't remove") goes with its day.
- **A phone with no space left.** WorkManager cannot open its database
  then, and by default it ends the app a moment after launch. `TerminusApp`
  gives it a handler that reports the failure instead (so its own startup
  initializer is off in the manifest): the app opens, shows and fetches as
  usual, and only background work waits for the next start with space.
  Map files and lists that can't be kept are used from memory
  (`MapFiles.wrote`).
  Everything that ends in a token (making an account, pairing, signing in
  by code or link, choosing which setup to keep) goes through
  `TokenRoom.before`: with under 256 kB free, or when the Keystore key
  can't be made, nothing is asked, so no account is made and no code or
  approval is used up, and the app says there is no space left.
- **Holding back** (`Quiet`, `Outdated`). After a 429, every request on the
  phone (the app, its widgets, the live notification) waits out
  `Retry-After`, at most 5 minutes; sign-in, pairing and code routes have
  limits of their own, so a 429 from one holds back only those. A 503's
  `Retry-After` only slows the polling loops. The wait goes by the time
  since boot (the clock can be changed) and is kept in the settings by the
  wall clock, so a process started for a widget or a push honours it.
  After a 426 nothing `Outdated.gated` goes out for half an hour, as on
  the Mac, then one request checks whether the minimum has come down; the
  hold is kept per version, so an update ends it.
- **Where you are.** Coordinates go out at four decimals (about 11 m:
  enough to tell PGP from PGP Foyer, no more precise in URLs that pass
  through logs). `Locator` uses no Play services: the last known fix of
  the fused, network and GPS providers that could be least wrong now, its
  accuracy plus 1.3 m/s of walking since it was taken (`acc`); a fix that
  gives no accuracy counts as 1 km, so it never beats one that does.
  `PlacedAsk` decides when a request goes (the location ADR): with someone
  waiting, at once with the newest place under 10 minutes old, or with
  none; when that place is over a minute old or missing a new fix is asked
  for at the same time, and `FirstFix.reload` says whether it is worth one
  more request (usable, and over 50 m from the one sent, or the one sent
  was none or worse than the API's 200 m). There is never a third, and a
  chip, a button on the card, a pull or leaving the tab drops the second.
  A pull while the fix is awaited asks again rather than saying "up to
  date". A poll still waits up to 1.5 s for the fix and sends one request,
  so walking doesn't double them. Nearby with no place at all holds its
  first request for those 1.5 s, since it has nothing to show without one.
  While the location question is open Nearby asks for nothing.
- **Asking for location again** (`LocationDialog` in `ui/LocationAsk.kt`,
  for Nearby's card and the location row of setup's last step, both
  through `rememberLocationAsk`). Android says the same after a first
  dialog closed with Back as once it has stopped asking: not allowed, and
  nothing to explain (`shouldShowRequestPermissionRationale` false). So
  the card or the row opens the app's settings page only when no dialog
  came up (the app was never paused during the ask), after a refusal that
  followed one Android would explain, or when a second ask in a row comes
  back the same way. Anything else is asked again. The last of these is
  there because the pause alone can't be trusted: Android's own
  `Activity.requestPermissions`
  answers at once, with no pause, only where its
  `permissionRequestShortCircuitEnabled` flag is on (read in the Android
  37 sources, December 2026); elsewhere it starts the permission screen
  even when that shows nothing, and apps report being paused and resumed
  by it. Not yet checked on a phone. Setup's row (`PermissionsStep`) also
  reads the permission again each time the app is resumed, so allowing it
  in the system's settings ticks the row.
- **How long things take** (`Waits.kt`, `ui/Drawn.kt`). A `Wait` begins with
  the tap or launch and ends when a frame with the content has been drawn:
  `WhenDrawn` sits beside that content and asks for the frame's commit
  callback. `card_settled` (logged only) runs from the same start to the
  second answer, or to the fix that needed none; a card asked for once has
  none. `start_account_ready` (logged only) is the tap on Get started to
  the account's reply; the tap's own wait ends on the first step drawn. A tab's content counts once its fade in starts, and a fresh
  card only if it was asked for after the wait began, so a card already on
  its way when the user tapped ends nothing. A map wait ends on a frame
  MapLibre has drawn: `map_first_bus` on the first with one of the
  chosen service's buses in it. A wait holds only the app's own time, so
  it is dropped when a request it needs fails or its answer was asked
  for too early (else the next poll would end it), when its screen is
  left or shows something else (a Settings page, a stop), when the
  session ends, and when the activity pauses: for a permission question
  or Home. `map_first_bus` is dropped too when the user moves the map
  before the buses are drawn, since they may then be out of sight until
  the map is moved back: maplibre-compose's `cameraMoveReason` turns to
  `Gesture` as the finger lands, while its `CameraMoved` event comes only
  during animations (seen December 2026, 0.21.0). Only the first frame and a save on its way outlive a change
  of screen. A wait is `cold` until its content has been on screen once
  in that process; the launch counts as Now's first. A launch is cold
  when the process was made for it (the activity within 500 ms of the
  process being ready, timed from the process starting) and warm when a
  widget or a push had started it, or the app was only behind. Debug
  builds log each one (`perf …`), which the benchmark reads
  ([performance.md](performance.md#android)).
- **Sending them** (`Timings.kt`). Waits with a name on the server's list,
  and one request's time in ten, wait in memory for the operator's `timing`
  switch ("The operator's switches"): kept while no answer has said either
  way, dropped on `off`, sent on `on`, at most 20 a minute, picked at random
  when there are more. A batch goes out when a new time comes in, never on a
  timer or a wake-up of its own, and a failed one is gone. The connection
  is `wifi`, `cellular` or `unknown`. The crash report switch in Settings
  turns this off as well. A request counts once its answer has come whole
  (a 304 too), and only if the app was in front from start to end.
- **The phone's clock** (`ServerClock`). Every countdown compares the
  server's times with the server's now: the skew comes from the `Date`
  header of a reply fresh from the server (not a cached one), and under
  3 s is taken as none (Date's one-second resolution and the trip).
  Alarms go by the phone's clock, through `toDevice`.
- **The token** (`Store`). Encrypted with an Android Keystore key and
  decrypted once per process: the widget reads it on every draw. Written
  with `commit()`, not `apply()`, so a process killed right after pairing
  can't lose a token the server already issued. When the key is gone (a
  restore, a reset of secure storage) the phone signs out once and says
  why, rather than retrying on every draw. An answer, day plan or board is
  kept only if it was asked with the token still stored (`sentWith`), and an
  answer or day plan only if it wasn't asked before the one kept
  (`askedAtMs`; the day plan's number), so a slow widget refresh
  never overwrites the app's newer answer and a sign-out mid-request
  leaves no old account's places behind. Language, theme, New
  to NUS, crash reports, the intent key and the server chosen survive a
  sign-out (`Store.clear`). `intentKey` marks the app's own intents
  (widgets, shortcuts): `MainActivity` is exported.
- **The profile** (`Profile.kt`) is kept as the server's JSON, so fields
  this version doesn't know survive a save. Saves send `If-Match`; on a 412
  only this phone's changes are made again on the server's profile
  (`saveChanges`), and a change to a class that has gone meanwhile is
  dropped (`missed`) rather than landing on a neighbour. The class whose
  stop is being changed in Settings is kept as the class itself
  (`classKey`: its JSON but for the stop, and which of several alike it
  is), not as its row number. Removing a class there moves the ones alike
  after it up by one, so the key is made again for the list without it
  (`classKeyWithout`): the picker stays with its own class through any
  other's removal, a twin's included, and closes only when its own is
  removed. A removal made on another device has no such count to go by, so
  with several classes alike but for the stop the picker can then land on
  another of them.
  `ProfileSaver` sends a tap at once and a run (the steppers) 400 ms after
  its last step or when its page is left, with one save in flight: changes
  made meanwhile go together in the next. In Settings a change
  that saves says nothing; it says "Saving…" after a second with no reply,
  until nothing is waiting, and "Not saved. …" for 4 s when it fails (`SaveNotes`), never
  over a message with an Undo on it. While "Not saved" shows, a change
  that saves says nothing, so it can't hide the one that was lost. Pins,
  favourites kept from the map, setup and what the app saves by itself
  speak up only when they fail.
  Reading the account (`readAccount`) asks for `/api/me` and the profile
  together and uses `/api/me` first, whichever comes first: it says
  whether setup is unfinished, and a 401 signs the phone out with nothing
  of the profile used. Each reply is used only while the token it was
  asked with is the one kept, and a profile asked for before a change on
  the phone is not shown over it (`ProfileSaver.takes`).
- **A sign-in that is left** (`AccountViewModel`). Back, Cancel and "Use a
  different email" drop the request: one still being asked for is given
  up, and its reply starts no wait for an email. A code or a poll on its
  way is let finish, since the server may already have spent the approval
  on it: the wait for the email is never cancelled, and stops when its
  request is no longer the one kept. What a late reply brings is ended on
  the server (`Session.giveBack`, a `LogoutWorker` as for signing out) and
  says nothing on the screen, unless it ended the phone's own account
  (`cameLate`: any outcome but `choose` and `created`, with that account's
  token still the one kept): then the phone signs in with it, as the only
  one that still works. The iPhone and the Mac do the same. Leaving the
  "Two setups" question keeps the phone's setup and ends the email's
  sign-in the same way (`leaveQuestion`), as on the iPhone and the Mac. An
  answer already sent is let finish first, as it may have ended the phone's
  own account: taken, it signs the phone in though the page has closed;
  if it fails, the email's sign-in is ended then, with nothing said.
  Signing out leaves a sign-in as Back does. Unlike the other two, the phone
  doesn't look up whether an answer whose reply was lost joined the
  accounts, and a 401 while a reply is out still signs it out.
- **What setup asks.** The apps ask for home, classes and permissions. Pace,
  packed buses and the clock start at the profile's defaults (normal, on,
  the device's own) and change in Settings. Android's row for exact alarms
  shows only once reminders are on, on a phone that doesn't allow them yet.
- **Setup before the account.** "Get started" shows "Where do you live?" in
  the next frame, drawn from the copy of `/api/campus` and the empty
  profile shipped in the APK (`fixtures/setup/`, bundled by the Gradle
  build), and makes the account behind it (`AccountMaker`): only at the
  tap, one call at a time, never retried by itself. While the welcome
  screen shows, one `HEAD /favicon.svg` opens the connection. What is
  chosen before the reply waits in `ProfileSaver` and goes in one save on
  the profile the reply carries, with its `profileVersion`; an older
  server's reply has none, so it is asked for. The last button, Skip setup
  and an import wait for the account, and try again after a failure, which
  leaves the step and its choices as they are. While a leave waits
  (`SetupLeave`) the button that was tapped says "Starting…" and the rest
  of the step is dimmed and takes no tap, so a leave can't fire over a step
  someone has moved on to; it stays so until setup is off the screen. When
  the account fails, the step scrolls to the line that says so. After
  3 s of any of these waits (`AccountMaker.made`) one line under the steps
  says "Still making your account…". The phone's own Back still leaves the
  app. The list is then checked by
  its ETag like any kept copy. Until setup ends nothing asks for the plan,
  the day or `/api/me` (`needsSetup` holds back the widgets' refresh too).
  The last tap sends what's unsaved: `next` and `day` go beside it when
  that is only the "onboarding seen" mark, and after it otherwise.
- **Setup's moves** (`SetupMotion.kt`, `Moves.kt`). The numbers of "How
  setup moves" are in `SetupMotion`, plain Kotlin with its own tests; a
  `Piece` says how far along it is at a time in milliseconds. One clock
  (`Moves`) runs the move in progress and every piece reads it while it is
  drawn, in a `graphicsLayer`, so a move composes nothing again and starting
  the next one puts the one before at its end. `App` names the screen that
  shows (`Showing`) and starts the move from the last one to it
  (`SetupMotion.between`) in the composition that draws the new screen, so
  the new screen is first drawn in the frame it always was and the waits
  (`start_tap_next_screen`, `onboarding_step`, `onboarding_first_card`) mean
  what they did. That frame draws two screens: on a debug build in the
  emulator it took about 150 to 200 ms after "Get started" against 135,
  with the same time spent composing (December 2026). The screen that leaves
  stays composed only until it is gone (`Moves.leaving`), with the values it
  last had and taking no input; a tap on one that leaves over the new screen
  (Back from sign-in or pairing) ends the move. A part that stops taking
  input (`inert`) gives up the focus only when it holds it, so the heading
  of the step that comes keeps the focus it asks for. The tabs' `Scaffold`
  has no background of its own, so the leaving screen shows under Now; the page
  colour is the `Surface` behind every screen. Setup's steps overlap the
  same way inside `OnboardingScreen`, and the buttons under them are one row
  outside the steps: the step on screen says what the row shows (`StepBar`),
  so the row stays where it is and only its label and look change. The last
  screen is remembered, not saved, so a launch, a restored process and an
  activity made again (a new language or text size) start no move; a
  rotation or a resized window is handled in place and a move in progress
  carries on. With animations off (`animationsOff()`) no move starts and
  nothing shrinks under a press. Adding an email from Settings, giving up a
  sign-in, signing out, setup asked for from the tabs and setup that ends on
  another tab are cuts. In a wide window the road's bus is cut off at the
  sky's leading edge until it drives in, since the rail sits beside the sky.
  Under 600 wide the app stays upright, so a phone has no rotation to
  handle.
- **Leave alerts** (`LeaveAlerts.kt`). The server says when (`remindAt`).
  An exact alarm two minutes before fetches a fresh answer, and that
  answer decides: with exact alarms allowed the heads-up posts at
  `remindAt` (so "5 min before you leave" is true); without,
  it posts as the check lands, since an inexact post after an inexact
  check could miss the leave time. With nothing to say yet (no bus) it
  checks every couple of minutes until 10 minutes past `remindAt`, then
  counts the trip done. A last alarm at the leave time turns it into
  "Leave now". One heads-up per trip, the trip known by its action's key
  (`4:600:UTOWN`, which stays put while the leave time moves), else a
  class's start, else `remindAt`; afterwards the same notification follows
  the trip only while it's showing, and with push trusted no follow-up
  alarm is set. `exactAlarm()` wakes the phone only for the alerts, the
  live notification and the server's `refreshAt`; a widget redraw waits
  for the screen. The alarm's check fetches `/api/me/next` right in the
  receiver (its idle allowance is seconds) and may start the live
  notification, which a normal-priority push can't.
- **The live notification** (`LiveService`) refreshes every 30 s, 2 min
  with the screen off, backing off 1, 2, 4, then 8 minutes while refreshes
  fail; the API's per-stop cache means it costs NUS nothing more than the
  app open. Android lets it start from the background only from a
  high-priority push (due, missed), an exact alarm or boot, so between
  trips it stops and sets an exact alarm for the next reminder or
  `refreshAt` (never the card's `nextChangeAt`, which moves at every
  departure). It goes to the foreground before any fetch and stops rather
  than crash when Android refuses that. On Android 16 QPR1 (API 36.1) it
  is a Live Update with the card's glance as the status-bar chip; check
  `SDK_INT` before `SDK_INT_FULL`, which throws on 12 to 15. On the bus
  it's a `ProgressStyle` bar (`RideStyle`), its position the clock's
  estimate, redrawn a second after each stop.
- **Push** (`Push.kt`). Firebase is set up in code, so the phone works
  without Play services or the config file. A push carries no words, so
  none pass through Google: a `term` push fetches `/api/me/notice`. The
  token is sent again every 12 hours (the server drops one FCM stopped
  delivering to, and nothing tells the phone), and push is relied on alone
  only with a token taken and a push heard within a day; otherwise the
  alarms keep step too. A push for a trip phase starts the live
  notification first, inside the seconds a high-priority message allows.
- **The map's files** (`MapFiles.kt`). `/api/campus` and the style are
  used from the kept copy at once, whatever its age, and checked in the
  background once over an hour old (their `max-age`), one check of each at
  a time. The campus, which the map, Stops, Settings and "Elsewhere" search
  all read, is checked by its ETag and a changed one shows at once;
  the style has no ETag, and a restyle shows one open later. A check that
  fails leaves the kept copy, and the next open checks again. The map file
  is checked weekly by ETag;
  a newer one waits for an unmetered network, the first doesn't. Each
  version gets a file name of its own, since MapLibre keeps a file's
  header and directories by URL, and old ones go once no map shows them;
  a file kept from before versions had names (`campus.pmtiles`, no size)
  is still read. A download needs 16 MB spare, must match its
  Content-Length and start with a PMTiles v3 header (not a Wi-Fi login
  page), and isn't tried at the other address once its body has started.
  The style and the map file are also fetched ahead of the first Map tap,
  once a process (`MapAhead`): signed in with setup finished, this
  launch's answer on the Now tab for 10 s, no API request on its way, no
  map file kept or its week up, an unmetered network and Battery Saver
  off. The network is checked again before the map file and with every
  64 kB of it: a map nobody is waiting for (ahead of a tap, or a weekly
  renewal) stops once the network is metered, and the part is deleted. A
  tap meanwhile waits for the same download (`keepTilesOnce`,
  `keptStyle`), and one that fails is left for the next launch or tap.
- **The map** (`MapData.kt`). MapLibre Native limits only the camera's
  centre, so `PanLimit` keeps the centre half a screen inside the map
  file's extent (`MAP_BOUNDS` in map.ts) and zooms out only until the
  screen is full, allowing the part under an open sheet to show past the
  edge (the web's `underSheet`); the Mac's `PanLimit` is the same.
  `coreExtent` frames campus by its stops and the whole line of every
  service that stays on it, as the Mac's and iPhone's `coreBounds` and the
  web's `campusBounds`. Slides time on `elapsedRealtime`, which runs on while
  the phone sleeps, so a map left asleep reads as stale.
- **The map's sheet** (`ui/OpenSheets.kt`) slides on the web's numbers. The
  last stop or bus stays drawn while it leaves (`drawn`), and each opening is
  a new sheet (`opened`), so one opened during the slide starts afresh. One
  dragged off is already below the edge and isn't seen leaving.
  A leaving sheet, like the closing Elsewhere search, takes no taps or keys
  and is hidden from TalkBack (`outOfReach`).
- **Today's rows** (`ui/TodaySlots.kt`). A removed class and its Undo line
  are one slot, so one fades into the other in place. A line whose time is up
  stays in the list as `folding` until it has shrunk away.
- **The Stops tab** (`Buses.kt`). Times count down from when the phone got
  the answer, on the server's clock, never from the feed's `asOf` (the
  server already took that off); once an answer is 30 s old (a refresh
  missed) a live time reads "Last known", as the web's `aged()`. A pinned
  stop whose page is open takes the page's times and keeps its own
  answer's timetable guesses for the buses after them, counted rather
  than matched by time, as the iPhone and the web do; its own answer is
  asked again after 2 minutes. `/api/lines` reads every service from NUS,
  so it's asked when the list comes on screen and at most once a minute
  (`LinesPoll`).
- **Pull to refresh** (`Pull.kt`, drawn by `ui/BusPull.kt`; the web's
  pull runs on the same numbers). An answer under 15 s old isn't asked
  for again (the API keeps arrivals 15 s): the pull plays and says when
  the next update comes.
- **Language** (`Lang.kt`). On Android 13 and later a choice is the
  system's per-app language; on 12 every entry point (the activity, the
  widgets, the notifications) wraps its context. The account's `lang` is
  applied only when it changed since last applied, so it never overrides
  a later choice made on the phone.
- **Smaller rules.** Favourites on the widget rank by uses that halve
  every 14 days, counted only on the phone (`Destinations`). The app
  icon's shortcuts are four (Pixel's launcher shows four), Nearby last
  (`Shortcuts`). The theme is the app's night mode, so Android applies it
  from launch (`Theme`). Ink on a service's colour is white or near-black
  by WCAG contrast (white on A2 or K was under 3.5:1; `Ink`). Crash
  reports are written in the crash and sent at the next start, a 5xx kept
  for the start after. A signed-out session is ended on the server by a
  `LogoutWorker` with up to ten tries, the token in the job, not the
  settings, with the server it is of: it goes there, or nowhere when this
  build does not know that server. A job with no server in it (from 3.12.2 or
  before) is the site's.

### The iPhone app

`apps/ios/Sources/App`, by area; the controls it draws itself, and why, are
in [ADR 0024](adr/0024-iphone-hand-made-controls.md).

- **Refreshing (rule 2).** Every loop runs only while its screen is on
  screen and the app active. Now's answer every 30 s (`AppModel.pollS`),
  with today's list beside it, from the same place, when that is due (`dayDue`: none yet, two
  minutes old, in another language, failed last time, or last asked with no
  usable place when the card now has one, or from over 50 m away), or after it
  when the answer changed
  the trip; while the last answer failed, the answer alone.
  Nearby is asked at the same pace; the Stops tab's pinned stop showing and the one
  either side in one `/me/stops` request every 15 s (`BusPinned.window`,
  not again within `BusesModel.minGapS`, 10 s), an open page's board or
  line every 15 s, the lines' buses out (`/api/lines`, which reads every
  service from NUS) at most once a minute (`BusLines.pollS`). Wide, a stop
  open beside the home is asked for by its page alone (`stopBeside`), and
  by `/me/stops` only every 5 minutes for its card's timetable guesses
  (`guessGapS`). The map: buses every 5 s while a pill is on, a stop's
  times every 15 s while its sheet is open, your dot every 20 s, each
  doubling on failure up to a minute and never sooner than a 429's or
  503's `Retry-After` (`MapModel.pollDelay`). A pull within 15 s of the
  last answer (`Pull.freshS`, the edge cache's arrivals TTL) asks nothing
  and says when the next timed refresh is. A board, line or buses-out
  request isn't cancelled with the page or tab that made it: what replaces
  it skips the stop as just asked (the tab, for a minute), so that answer is
  the one it shows; a request
  cancelled because the session went counts as not asked
  (`BusAsk.cancelled`).
- **The day beside the card.** At 800 points and over, Now's first frame
  takes its columns from the last day plan kept (`DayPane`): two when it had
  rows or there is none, one when it was empty. Today's rows are drawn; with an
  earlier day's, or none, the "Today" heading stands over three skeleton rows,
  so the card doesn't move when the day comes. An empty day becomes one column
  with the card's own answer if that is still to come. A day request that fails
  takes the skeleton away and leaves the columns, with the line about the
  answer ("Updated…") at the top of the empty one. Narrower than that, today is
  under the card and pushes nothing.
- **Reopening.** The app keeps the plan's own answer and today's list, and
  opens on them. An answer is old once its `staleAt` has passed, when it has
  no card, or when its `asOf` is from an earlier day in Singapore
  (`KeptAnswer.swift`), by the server's clock: the difference between the two
  clocks is kept beside the answer (`KeptClock`) and read before it, so a
  phone set wrong judges its own card rightly. One old but from today is drawn
  as a card that aged on screen is, whatever it says: a ride, "You're here" and
  a free day too. Only the heading and title stay, muted, over "Updating
  times…", with nothing that reads as current, and the foot says when it's
  from. An earlier day's is not shown, nor is an
  earlier day's list, on opening, on coming back or at midnight in Singapore
  with Now on screen (`endDays`, by the server's clock): it names a class and a
  time that aren't today's, and muted ink doesn't stop a glance from trusting
  it. A list of yesterday's that lands after midnight isn't shown either.
  Today's come with the next refresh, within 30 seconds. When the fresh answer fails and today's list has nothing left, the old
  card stays and says "These times are old". All of it is deleted at sign-out,
  on a refused token and when a new one is written. This is the app's rule
  alone: `isOld`, which the widgets and the watch read, is only `staleAt`'s.
- **Old times in Today.** The list has a time of its own (`day.at`, the
  server's clock when it was answered, kept by the setter of
  `Shared.lastDay`). Its rows are muted, words and sizes as they were, from 15
  minutes after that, or from the moment the Next card went old when the list
  came before it (`TodayAge`): a new card doesn't freshen old times, nor does an
  old one age a new list. A card goes old at its `staleAt` or at the midnight in
  Singapore that ends the day it was answered, whichever comes first
  (`wentOldAt`), so last night's card, on screen until the new day's arrives,
  says nothing about a list answered after midnight. A list with no known time is old, and so is one from
  the future: a phone's fast clock was put right, so its real age can't be
  told. Its time is then forgotten (`Shared.lastDayAt`), or the list would
  look new once the clock caught up. A minute's grace (`clockSlip`) covers
  what the clock moves between two answers. The list keeps the difference
  between the two clocks from when it came (`day.skew`), since a widget starts
  not knowing it. Another chip's
  card says nothing about it, and removing a class leaves its time alone.
  The large widget follows the same rule whenever it is drawn, but its list
  lasts 3 hours, not 15 minutes. Its timeline has an entry for the moment the
  list turns old (`WidgetTiming.listTurnsOld`), whichever chip is chosen, so it
  goes grey then though no reload came, and one a second after midnight
  (`WidgetTiming.dayEnd`), which leaves yesterday's list out. The app reads
  that list again at most once an hour (`widgetRefetch`), in a background
  refresh, so 15 minutes would leave it grey nearly always. The 2 hours to
  spare (`widgetLateness`) are for iOS, which only promises not to run a
  refresh early: developers report runs from half an hour to six hours late,
  and three to eight a day for an app opened daily. A judgement, not a
  measurement of terminus.
- **A removal that fails.** Classes come back where they were, in whatever
  order the failures arrive (`putBack`): each removal remembers the whole
  list, with the rows still on their way out, and a row that came with a later
  list is placed by its start. Once the list is another day's, the class is not
  put back and nothing is said; the note of a removal, its Undo with it, goes
  with its day.
- **A list asked for before a removal.** Each list is numbered as it is asked
  for (`dayAsks`). A class being removed stays out of every list of that day
  (`gone`), and once the server has taken the removal, out of those asked for
  before that, or a late one would bring it back and, if the next failed, keep
  it there. "Not going" on the card counts the same once it is answered, for
  the day it was pressed on: today, though the list still held is last night's
  (`listDate`). An undo lets the class back in, and so does a removal that
  fails: it returns as the newest list has it (`newestList`). Removed, undone
  and removed again, it goes by its newest removal (`newestRemoval`), whichever
  reply comes last, and a late reply's card doesn't replace a newer press's,
  whichever buttons the two were, an alert's "Not going" included
  (`newestCardFrom`). Nor does a card the background or a widget asked for
  before a press was answered: each such answer adds one to a count all the
  app's processes share (`WidgetStore.pressCards`), and a card that lands on
  another count than it left on gives way to the press's, which the reminders
  are then set by. A removal that fails after its undo says nothing. An undo
  shows the class at once, though the newest list has lost it: a removal keeps
  its row (`takenOut`), and an undo that stands puts it back into every list
  asked for before the undo was pressed, then before the server took it
  (`putBack`). A list asked for in between shows what the server says, as an
  undo may never reach it. The undo
  only sets the removal aside until the server has taken it (`undone`): if it
  fails, the class goes out again, from the same lists as before, and says so
  unless it was removed again since. "Not on campus today", once the server has
  taken it, leaves every trip of that day that isn't over out of the lists
  asked for before that (`skipped`), except a class put back since it was
  pressed. A removal that fails after it stays out and says nothing. "Back on
  campus" brings the trips back as the newest list has them.
- **The list kept for the widgets and the next start** (`KeptDay`). It is kept
  as the server sent it, with the classes to leave out beside it
  (`Shared.outOfLastDay`, each with its day); the large widget and a start both
  read it through `WidgetStore.day()`, which drops them. A class goes in once
  the server has taken its removal, or "Not going" on the card or an alert, not
  before: a removal lost with the app must not hide a class. It comes out at an
  undo, and goes in again if that fails, or with a list asked for since. The
  undone class's own row is kept beside the list, as the server sent it
  (`Shared.backInLastDay`, in `day-back.json`), and put in while the list lacks
  it, under the same limits as on the screen. A
  skipped day goes in as one entry (`DayPlan.everyTrip`), with one for each
  class put back since (`sinceSkipped`), so "Back on campus" after a restart
  still knows which classes were removed one by one. The app's lists and the
  background's (`TripSync.keepDay`) share one numbering (`KeptDay.ask`), so
  neither replaces one asked for after it. They are the only two that write it:
  the widgets and the watch ask for no list. The numbers last as long as the
  app, as its requests do; the classes left out stay on disk and are changed
  there one at a time, so a restart between two removals brings neither back.
  The list keeps its age, and the widgets are drawn again only when the classes
  they show change.
- **When the card is asked for.** Coming back, on `willEnterForeground`, if
  Now is the screen that will show (`AppModel.askOnReturn`): iOS makes the
  scene active about 290 ms later. The first refresh of the active screen
  (`poll`) takes that request over, sent or answered, so a return still sends
  one. A launch asks once its scene is active: there the two come together, and
  asking on the first of them only put the first frame off (714 to 990 ms on
  Wi-Fi in the simulator, 2026-12-24, with the card no sooner). An app woken in
  the background (a push, a refresh, a widget, a Live Activity's button) asks
  for nothing by this. A link opened with the app changes what is asked for
  before it goes, or takes its place. A request left over from before the app
  went away is joined, and asked again if it failed.
  Only an app in front may start a Live Activity, so the active screen gives
  `LiveTrip` the plan once more; one already running is left as it is.
  Leaving the app or changing tab or account forgets the return, so the next
  time Now shows it asks. A reply is used only under the token it was asked
  with: `checkToken` looks at the keychain as each card and list lands, not
  only before it is asked for.
- **Coming back to Nearby, Stops or the map.** Their loops run while
  `InFront.open`: the scene is active, or is on its way back from the
  background, which is about 290 ms sooner. Control Centre and a launch are as `scenePhase` has them. With the
  location question still open Nearby waits for the active scene, since iOS may
  ignore a question asked before. Nearby's request from before the app went
  away is joined, and asked again if it failed.
- **One account at a time.** Wherever a new token takes another's place with
  no sign-out between (adding an email, a pairing code), `forgetAccount` drops
  what sign-out drops: the card, the list and its Undo, the chips, Nearby, the
  pinned stops, requests waiting for a fix, the widgets' copies, reminders and
  the Live Activity, and the old token gives up its push registration. Setup
  is tied to its own account (`OnboardingModel.stillIn`): once another is in,
  its choices are never sent, and `setupID` gives the new account a setup of
  its own. The app also looks, before a card or Nearby is asked for, on a
  change of tab, on coming back and before a background refresh, whether the
  token it holds is still the one in the keychain (`checkToken`). One that is
  gone signs the phone out, one that has changed brings its own account, and a
  keychain that is only locked changes nothing. A token refused in the
  background signs the phone out as one refused on screen does; refused in a
  widget, which can't, it takes the kept answer, list and place with it.
  What is on the phone says whose it is, by a SHA-256 of the token, never the
  token (`Owner`): one mark for what the widgets share (the answer, the list,
  Nearby, each widget's choice, the place), one for what the app itself holds.
  With another token in the keychain the kept files read as empty and the next
  write deletes them first (`Kept`); an app opened on another account's mark,
  or on none in the keychain, starts over (`openAccount`) and drops the search
  chips too. Unmarked files are an older version's and still open once. A
  button pressed under a replaced token sends nothing (`AppModel.token`), nor
  does "Not going" on an alert from before the account changed
  (`accountSince`). An answer that comes after the account has changed is
  dropped with its failure, so one account's error or download is never shown
  to the next, and a pairing code asked for by the last one never goes to the
  watch. The watch marks its own files the same way.
  A new token counts only once the keychain has it (`TokenStore.save` says
  whether it does). Refused, `signedIn` changes nothing, the account already
  here stays whole, and setup, the pairing screen or the email sheet says
  "Couldn't save. Try again." The token is dropped there and then: trying
  again is a new request, and the account or code it came from stays spent.
- **Pinned cards.** Stops opens on the pins in the profile Settings has read,
  if it has, and asks for their times at once, beside reading the profile
  again. A pinned stop's card is its own `/me/stops` answer
  with its page's board merged in (`BusPinned.filled`, as Android's
  `PinnedStop.withBoard` and the web's `withBoard`): each card row takes
  the board's row for the same service and way (`towards`), else the
  service's first row left, so a way the board lacks never takes the other
  way's row; it gets the board's times, crowding and running state but
  keeps its own words ("via UTown"), then the card's later buses the board
  doesn't cover (`guessesAfter`: counted, not matched by time, and only
  the timetable guesses past them). The merge always starts from the
  card's own answer, never an earlier merge, whose guesses would come
  round again.
- **Settings** reads its parts (the account, the profile, the trip choices,
  the devices) together, when its tab opens and when the app comes back to
  it. The profile alone is also read behind a card (`SettingsModel.prepare`),
  once a launch and then at most hourly: so the tab opens on it, a language or
  clock changed on another device reaches this phone, and Stops has its pins.
  The campus the phone keeps is read into memory at the same time, with no
  request, so the first tab that needs it doesn't wait for the file.
  `LaunchRequestsTests` pins what a launch and a return ask for; a request
  added to either fails it.
- **Sessions.** `AppModel.session` moves on with every sign-in and
  sign-out, and an answer for an older session is dropped, in every model.
  `MapModel` and `SettingsModel` outlive the tabs, so both are reset on
  sign-in and sign-out. Woken by a push or a background refresh before
  the phone's first unlock, the keychain can't be read: that isn't signed
  out, and `AppModel` looks again once it can. A 401 for this phone's own
  token signs it out; one for a token already replaced doesn't.
- **Saving the profile.** Settings and setup share one `ProfileSaver`
  each. An edit shows at once. In Settings one tap that says it all is sent at
  once; the steppers and the time fields wait 0.4 s after the last, or until
  the page is left, so a run of them is one save (`Change`). Setup's all wait,
  or go when the step is left. Settings says "Saving…" after a second with no
  answer, until nothing is left to save, and nothing for a save that worked.
  It never goes over another message (one may hold an "Undo"), and not for an edit the app makes itself;
  "Not saved" keeps its 4 s until the choice that failed is made again and
  saved, whatever else saves meanwhile (`ProfileSaver.Lost`);
  one save is in flight at a time and is never cancelled
  (whether it saved is known only from its answer); changes made meanwhile
  are replayed on what it saved. A failure takes back only the changes in that
  save, says why, and sends the ones made since. It sends the ETag as `If-Match` and on a 412
  reads the profile again and makes its changes on that
  (`ProfileDoc.missed` says so when a class it changed was changed
  elsewhere). When the server may have saved it without saying so (no reply,
  one cut short, any 5xx: `Api.mayHaveSaved`) the profile is read once, never
  again, and the save is not sent again. On that read, or on the 412's, the
  profile may already hold what was sent (`ProfileDoc.holds`, which allows for
  the server sorting classes, tidying names ("Names are tidied one way" above),
  dropping one-off trips of earlier days, and naming the residence itself
  when the home sent had none, or naming none when it is a server from before
  `home.residence`): then it was saved, and a tap on a stepper is not counted
  twice. If it doesn't, the save failed, and what was read is what the app
  shows and starts the next save from; if the read fails too, it keeps what it
  had and gives the save's reason. Pinned stops follow the same rule
  (`Api.changeProfile`). Changes belong to the token they were made
  under and go with no other. An answer after a sign-out or `reset()` is dropped. Before a
  NUSMods import, whose answer replaces the timetable, what's waiting is
  saved; Settings holds later saves until the import answers and then
  replays them on it (`adopt`, with the ETag the import answered), and
  setup takes no edits meanwhile. The
  profile is kept as JSON, so fields this version doesn't know survive.
  The account's language and clock follow the account: one chosen on
  another device is applied here, one picked here before the account had
  one goes to it (`followAccount`); `TERMINUS_LANG` pins this phone's.
- **Location.** Only while the app is in use (`Locator`). When someone is
  waiting (a launch, a return, a chip, a pull), the card is asked for at once
  with the known place: the system's last fix, under 10 minutes old, its `acc`
  grown by 1.3 m/s since. If that is over 60 s old, or there is none, a new fix
  is asked for in the same moment, 6 s at most, and the card asked for once more
  when it is 50 m from the one sent or the one sent was none or too vague (`acc`
  over 200 m, `MAX_FIX_ACC_M`) (`now`, `refreshAgain`). With none, or a vague
  one, the foot says "Finding where you are…" until then. Today's list always
  goes with a place the card was asked from: beside the first request when it
  has one, and again beside the second; held for the fix when it has none, then
  sent alone if the fix fails. It is asked for again with any card asked from
  over 50 m from where the list was (`dayDue`), so once per 50 m walked and
  never more often than the card. One that comes before its own card waits for
  it (`dayWaiting`), and one that fails takes the old place's list with it.
  There is never a third
  request, and a chip, a button on the card, a new refresh, leaving the tab or
  signing out drops the second; an older answer never replaces a newer one. The
  30 s poll, which nobody waits for, waits up to 1.5 s for the fix and asks once
  (`soonFix`): otherwise someone walking would ask twice a poll. Nearby does the
  same, but with no known place waits those 1.5 s before its first request.
  Stops sends the known place, and a new fix serves its next poll. Why: the
  location ADR.
- **Setup** opens at the tap. The welcome screen opens the connection (one
  `HEAD` for a static file) and reads the bundled campus; "Get started" draws
  the first step from `fixtures/setup` (the campus in both languages and a new
  account's profile, in the app target alone) and makes the account behind it
  (`OnboardingModel.haveAccount`). Its reply carries the profile and its ETag;
  what was chosen meanwhile is kept in the saver (`awaitsAccount`), applied to
  it and sent in one save. A server that doesn't send the profile is asked for
  it. Steps never wait; the import, the last button and "Skip setup" do. A
  failure is said under the step with "Try again" and nothing retries by
  itself, since a lost reply may have made an account. Nothing is stored before
  the reply, so an app closed then starts at the welcome screen. During setup
  the app asks for no card, day, account or map profile. At the end, a save of
  nothing but the "seen" mark goes beside the card and the day; anything else
  is saved first while Now shows its skeleton, and a failed save is said there.
  The campus a phone has not kept is the bundled one, checked with its ETag as
  soon as there is an account.
  A leave ("Skip setup", the last button) that has to wait for the account
  says "Starting…" on its own button, and the rest of setup is dimmed and
  takes no tap until the account is there or has failed (`leaving`), so it
  can't fire later behind a step the user walked on to. After 3 s, a leave or
  an import says "Still making your account…" under the step line.
- **Sign-in and pairing.** Codes are six characters from
  `23456789ABCDEFGHJKMNPQRSTVWXYZ` (no 0/O, 1/I/L), as `PAIR_ALPHABET`. A paste
  can bring words or land after typed text: the code is the last six-character
  word that could be one, else the last six letters and digits
  (`SignInCode.edit`). The email sign-in asks every 3 s for 15 minutes and
  stops on any 4xx but 429. The server gives the sign-in once, to the code or
  to a poll, and tells the other "expired", so neither reply says so while the
  other is still on its way, and one that comes after the sign-in is dropped. A
  sign-in that has to end on the server (`SignOuts`, the watch's too) is tried
  five times over about an hour, at once and then 5, 60, 600 and 3,600 s later,
  holding off while sign-in is rate limited, for as long as the app is alive;
  signing out with the keychain unreadable ends the one the app held. Every
  sign-in the server gives is either kept or ended that way: one the keychain
  won't take, setup's account when it comes after setup was left, and the
  account a pairing replaces included. It belongs to the visit it was asked for
  in (`AppModel.visit`): signing out, or leaving the page for Get started,
  drops one still on its way, "Two setups" included, and signs its token out
  (`giveUp`). Closing the email sheet alone doesn't, since the server may have
  joined the two accounts by then. A poll that is out is always let finish, as
  its answer may be the only copy of the sign-in. Coming back to the app starts
  another only once none is out, at once if the one that was out brings
  nothing. A sign-in it brings after its request was dropped (`cameLate`) is
  signed out on the server, unless it ended the phone's own (any outcome but
  `choose` and `created`) and nobody has signed in or out since: then it is
  used, as the only one that still works. Closing the page at "Two setups"
  keeps the phone's setup and ends the email's sign-in, as does a question that
  comes once the page has closed; an answer already sent is let finish. If that
  answer's reply is lost, the accounts may have been joined: the app asks `GET
  /api/me` with the phone's own token (`settle`), signs in to the email's
  account if that is refused, ends the email's sign-in if it isn't and the page
  has closed, and ends nothing while it can't tell; signing out ends it at
  once. With two emails tried, the first sign-in to finish wins and the other
  is ended (`endHeld`). A question nobody has answered isn't finished: a newer
  sign-in, or a newer question, takes its place, while one whose answer is out
  stays and the newer question is ended. An email still being sent when a
  sign-in comes, or when the page closes, is dropped (`dropSending`). While a
  poll, a code or the answer to "Two setups" is out, and until its account is
  looked up, a 401 doesn't sign the phone out (`signInsOut`): the server may
  just have ended the old sign-in for the new one, and coming back asks for the
  card and the sign-in together. With none out, the next 401 does. A pairing
  link (`/pair?code=`, from terminus.run, the beta, or the stub in a debug
  build) shows whose account it is and waits for a yes, so a link can't quietly
  pair the phone to a stranger's account. During setup a link asks the same,
  whether or not setup's account has been made: a yes leaves that account and
  its choices behind (`AppModel.pairedWith`) and opens the other one, and
  "Pairing…" or why it failed shows under the step line until the next step.
  The newest link is the one asked about, though an earlier one's check answers
  last. A second link's question waits for the first alert to close
  (`alertClosed`), since SwiftUI otherwise leaves the first on screen, still
  answering for its own code. Setup for an account with an email can't be left
  that way, and says so; a phone already set up ignores the link. That is
  looked at when the link opens, when its question is due and when Pair is
  pressed (`WelcomeModel.phone`), and a question on screen goes once the phone
  is in use. It belongs to the visit it was asked in (`AppModel.visit`): each
  sign-in, sign-out and Get started begins another, the account setup makes for
  itself does not. A yes already given stands if setup ends meanwhile. With a
  pairing and an email sign-in both on their way, the first whose account is on
  the phone stays: the phone is in use from then on, and the late one's token
  is signed out and the person told which of the two it was and how to have the
  other (`emailFirst`, `pairedFirst`), on Now for 10 s (`longNoteS`) or under
  setup's step line. The pairing code is used up by then, so it asks for a new
  link or code. The welcome screen's livery has the services' colours built in
  (as `ROUTE_COLORS`), since it shows before there's an account. After this
  phone signs in with an email, which ends the setup's other sessions, a watch
  that was signed in gets a fresh pairing code unasked
  (`WatchLink.accountChanged`); one signed out by its own Sign out doesn't.
- **The map's files** (`MapFiles`, as the Mac's and Android's). One folder
  per server, out of the backup, fetched on the API's session
  (`Api.session`) and so on its open connection. `/api/campus` is kept per language (the
  server words it in the one asked in) and read once by `CampusStore` for
  every reader; a copy of any age shows at once, one over an hour old is
  checked in the background with its ETag. So is the style, kept per theme
  and language (it has no ETag): a restyle shows one open later. It is kept
  only once it parses (a Wi-Fi sign-in page answers
  200 too), and written to a new file name each time, since MapLibre
  doesn't reload a style URL it already shows. The street map is
  downloaded whole, checked weekly by ETag, and kept only if it starts a
  PMTiles v3 header and is over 64 KB; each download gets its own name
  (`campus-<id>.pmtiles`, recorded in `campus.pmtiles.json`), since
  MapLibre keeps a file's header and directories by URL, and the old file
  goes once a style naming the new one has loaded. A style that fails to
  load drops the file only when the file itself fails that check.
- **The map ahead of time** (`MapAhead`). Once a launch, when the fresh card
  has been on screen for 10 s, the app fetches the street map and the style in
  the current theme and language, so the first Map tap finds them. It needs an
  account past setup, no API request in flight, no Low Power Mode, and no map
  file kept or its weekly check due. The requests refuse mobile data, a hotspot
  and Low Data Mode (`allowsExpensiveNetworkAccess`,
  `allowsConstrainedNetworkAccess`), even if the network changes midway, and
  run at the lowest priority. A Map tap joins the download and raises it; if it
  fails, the tap's own goes on any connection. The weekly check of a kept file
  always waits for an unmetered one. There is no background session: closing
  the app ends it, and the next launch tries again.
- **The map's star** changes at the tap, as a pin does. `MapModel` has a
  `ProfileSaver` of its own, so a favourite saved, removed or put back is one
  `PUT` with the ETag it holds, and a second tap waits for the first's answer
  and is made on what it saved. A failure puts the star back and says why, as
  the website's star does: "Not saved." with the server's reason, or "Not
  saved. Check your connection." without one. A favourite is found by its
  stop, not its key, which another device's change may have moved. With no
  ETag it reads first (`ProfileWire.readingFirst`), and a read asked for
  before a tap is dropped, as it would draw the star as it was. An account
  change drops the taps waiting with the account.
- **Drawing the map** (`CampusMapView`, with its layers built by
  `MapLayers.swift`, which the Mac compiles too: ADR 0039). Stop names come from a source of
  their own: a tile waits for every layer from its source, and the names
  wait for their font, which offline may never come. An invisible copy of
  each dot is placed before the names, so no name covers a stop. Routes
  are drawn in `/api/campus`'s order (a dictionary's changes per launch),
  and a stop's services are kept as `" A1 D2 "` so `K` never matches
  inside another code. MapLibre Native limits only the camera's centre, so
  `PanLimit` limits the centre to the map less half the screen, further
  by what a sheet hides, and the zoom to where the screen is still full of
  map (the same as Android's and the Mac's). Buses slide on
  `CLOCK_MONOTONIC_RAW`, which counts sleep, so an answer from before the
  phone slept is stale (`Slides.staleS`, 15 s) and every bus jumps.
- **Push, the Live Activity, reminders and the background refresh.** Push
  tokens are sent again every 12 hours (`Push.resend`), since the server
  drops one Apple stopped delivering to and nothing tells the phone.
  Between times each goes again only when it, or a setting sent with it, has
  changed since it was last taken (`Push.Registration.key`); one
  send at a time, so an older one can't register a token after a newer one
  turned the setting off. A push is a nudge: the app fetches
  `/api/me/next` and `TripSync` brings the widgets (reloaded only when
  what they show changes, `shownKey`), the Live Activity and the reminders
  in line. The notification delegate is on the main actor: iOS's
  completion handler throws when called from any other thread. The Live
  Activity (`LiveTrip`, iPhone only) is started only by the open app or by
  the server's push-to-start; a stale one is updated, never ended, since
  nothing could start it again; steps run one at a time, a step overtaken
  by a later answer skipped; one no push can reach is ended by the app once
  its trip is over; a finished trip lingers 10 minutes, as
  `LIVE_DISMISS_S`. Reminders are local notifications scheduled from each
  answer; their category is registered at launch, since a pushed alert can
  carry it on a phone that has never scheduled one; with permission not yet
  known (a background launch) they're asked about, not cleared. The
  background refresh is asked for at the moment the kept answer next
  changes, no sooner than iOS's 15 minutes, and only while a widget shows
  it (counted at most every 10 minutes).
- **Crash reports** (`CrashReports.swift`). An uncaught Objective-C
  exception is written to disk as the app dies (no network) with its first
  frame in the app; MetricKit reports the same crash later as SIGABRT, and
  the report whose stack holds that frame address is dropped, which only
  the same launch's crash can match, since the app loads at a new address
  each launch. A report is dropped on any answer from the server, kept on a
  5xx or none. The launch and each MetricKit delivery ask for a send; one
  runs at a time (`OneAtATime`), and one asked for meanwhile runs once the
  first ends, so a report still being posted isn't posted twice. The OS is
  sent as its major version only. The Mac compiles this same file (ADR
  0039); `Platform` at its top holds what the two do differently.
- **Timings** (`Sources/App/Timings`). `Timings` marks the start and the end
  of each path a user waits for. Views and models say `begin` and `reached`;
  `PathClock` pairs them and holds the rules, tested without a screen. An end
  is the second display-link tick after the content was set, since the first
  can come before SwiftUI has drawn it, and nothing runs for a path that
  isn't open. The first time a path ends in a process is cold; one dropped
  before it ended doesn't count as a time, unless its content then came on
  screen (a question covered it), which makes the next one warm. Every
  `NextAnswer` carries when it was asked for (`asked`, `distantPast` for a
  kept one), and a card counts only if that is after the event that should
  have produced it: after setup, the last save; for a fresh card, the launch.
  An old card ends `launch_first_card` no more than a skeleton does, since nobody can
  act on it; a debug build logs it as `launch_old_card`, which is never sent.
  Nor is `card_settled`, the end of the launch's search for a place: its second
  answer, or the fix's failure.
  A path never outlives what began it: a request it needs that fails drops it,
  and so does leaving its tab. A return to Stops with no counts kept or on their
  way, and none due for up to a minute, isn't timed. Clearing the session, leaving the app, anything
  that covers it and asking for a permission drop every open path. The last
  has its own call because iOS 27 says the app is inactive only once its
  location question is answered (simulator, 2026-12-23). One over two minutes
  isn't counted. A launch starts at the kernel's
  process start. One iOS prewarmed isn't counted, since that start can be
  long before the tap, nor is one in the background, opened more than 3 s
  after `didFinishLaunching`. The map's first bus is the first frame in which
  MapLibre reports a bus of the chosen service on screen: it draws what it is
  given some frames later. Moving the map drops that path, as does a second
  with the buses given and none in view. A save counts only if the user made
  it (`ProfileSaver.edit(by:)`), not the ones the app makes itself, and runs from
  the last change to the answer. A debug build writes each path to the
  unified log for the benchmark runner (`PerfLog`,
  [performance.md](performance.md)); a release build has no such line.
- **Sending timings** (`TimingSender`, the contract under "The operator's
  switches"). `Api.send` hands it each answer's `x-terminus-timings`, and it
  sends only while the last from `/api/me*` was `on`; nothing the app keeps
  goes through there. The reply to a batch is heard the same way. Until a
  first header, up to 100 samples wait in memory. The server takes one batch
  a minute, so the first waits until 20 samples are there or the app goes to
  the background, and a short visit sends its tabs and its map, not only its
  launch; iOS is asked for the seconds that request takes. A visit that ends
  in a crash before then sends none. No batch goes while an
  opening's frame and cards are still to come, two minutes at most. It has no
  timer: the next sample or answer after the minute sends the next batch. The connection is watched (`NWPathMonitor`) only once switched on,
  so samples from before that take the first one it reports. One answered
  request in ten is a `request_total`, cold for the process's first, unless
  the app was away for any of it. The crash
  report switch (Settings, Account) stops it, and widgets, the notification
  service and the watch have no sender.
- **Links** (`Links`): `terminus://plan`, `place/<key>`,
  `to/<code>?label=…` and the tabs, as Android's. `to` only from the
  app's own widgets, which carry `WidgetStore.linkKey`, so another app
  can't add places with names of its choosing.

Its shared code, widgets and watch (how the widgets reload:
[ADR 0025](adr/0025-iphone-widgets-draw-ahead.md); how it reads answers and
the server's clock: [ADR 0026](adr/0026-apple-apps-read-answers-leniently.md)):

- **What its parts share.** The app, its widgets and Live Activity, and
  the notification service build `Sources/Shared` and share the latest
  answer, the day plan, the board of buses near you and the settings they
  all read through the app group (`Shared`, `TerminusGroup` in Info.plist;
  the beta has its own). The token is in the keychain with the group as
  its access group, readable after the first unlock (so a widget or a push
  in the night can use it) and never backed up to another phone
  (`AfterFirstUnlockThisDeviceOnly`). Before that first unlock the
  keychain answers nothing at all, which isn't "signed out": the answer
  isn't cached, and a widget asks again in 5 minutes. A build without the
  group entitlement keeps the token in the app's own keychain, which the
  extensions can't read. The site's token is under the account `site`,
  the stub's under its address.
- **Sideloaded** (`scripts/sideload.sh`, `SIDELOAD.md`): the Sideload
  configuration has the stable servers, the signer's own bundle IDs and
  group (a free team can't use `sh.rcn.terminus`), and no push or Time
  Sensitive entitlement. For an .ipa the script builds it unsigned, then
  signs it ad hoc, inside out (the frameworks, the extensions, the watch
  app's complications and the watch app, then the app), with the group
  alone, so the group rides in the binary for the installer to re-sign. AltStore and SideStore rename the group for
  the installer's team ("group.sh.rcn.terminus.sideload.ABCDE12345") and
  write the new name under `ALTAppGroups` in each Info.plist: the app
  uses the built group unless it can't be opened and a renamed one can
  (`Shared.chooseGroup`), and never another app's group that happens to
  open.
- **Deadlines.** A request has 15 s, 8 s from a widget or the
  notification service (`Api(fast:)`), which have seconds, not ten; a
  try at the backup address fits inside the same deadline. In a debug
  build the app hands its `TERMINUS_*` overrides to its extensions
  through the app group (`dev.` keys), since they aren't launched with
  the app's environment; a release build reads none. After a 429 every
  process of the app waits out `Retry-After` (`Quiet`, kept in the app
  group by the wall clock, sign-in apart from the rest); a 503's
  `Retry-After` only slows the polling loops. After a 426 nothing with a
  token goes out for half an hour (`Outdated`), then one request asks
  again in case the minimum came down. `RequestLog` is per
  process: the widgets' and the notification service's requests aren't
  in the app's.
- **The notification service** words a push's alert on the phone, so no
  words pass through Apple: it fetches `/api/me/next` (and the semester's
  reminder from `/api/me/notice` for `kind: term`) and says it as the leave
  reminder and Android's notification do, keeping the answer for the
  widgets. Whatever can't be fetched in time keeps the server's fallback
  words. A trip's alert that arrives while this phone's leave alerts are
  off (the server hadn't heard yet) can't be taken back, so it comes
  passive, with no sound. A push that says it's time removes the local
  heads-up and marks it gone for the trip, so the next answer doesn't
  schedule it again.
- **Leave reminders** (`TripReminders`, acted on by `TripSync`) are local
  notifications scheduled ahead from each answer, so they go on time with
  the app closed: a heads-up at the card's `remindAt` and "Leave now" at
  the leave-by. The server decides which trips get one. The heads-up goes
  once per trip, keyed by the trip and the campus day it leaves (a weekly
  class has the same key every week); one swiped away also cancels "Leave
  now"; with the bus gone and nothing known, neither (you may be on it).
  One that fires after its times went stale still goes, and says so. The
  heads-up without the "Not going" button has a category of its own, so a
  dismissal is still heard.
- **The Live Activity**'s state is built from the answer rule for rule as
  the server's `liveActivityState` builds it, since the app and the
  server's pushes update the same activity in turn and any field built
  differently would flip on the Lock Screen; `SystemTests` checks every
  golden against `fixtures/live-activity.json` (written by apns.test.js).
  With no push to end it (sideloaded, or APNs off), the app ends one an
  arrived trip after `LIVE_DISMISS_S`, as the server does, and one nothing
  has updated an hour after its bus or leave-by. Its Turn off is a
  `LiveActivityIntent` built into the app as well as the widgets: it runs
  in the app's process, the only one that can end the activity and tell
  the server. Its background tint is a fixed colour per appearance, since
  iOS resolves a light-or-dark tint as light even on a dark Lock Screen.
- **Where the phone was**, rounded to about 11 m as sent, is kept in the
  app group for a widget or a push to plan from, for two hours at most and
  then deleted. A stop link from a widget (`terminus://to/<code>`) carries
  this phone's widget key (`k`), so only its own widgets can add a place
  to the app's tabs.
- **Words.** The widget intents' titles are looked up by the system in
  the phone's language, from `Widgets.strings` (`LocalizedStringResource`),
  not through `L`, which follows the app's own choice. The destination
  search ranks as `fixtures/search.json` holds every client to (the web's
  `account/search.js` is the reference), comparing by UTF-16 code units as
  JavaScript does; the profile's length limits are UTF-16 units too, so a
  name is cut by units and a flag or emoji is kept whole or not at all.
  "This iPad" against "this phone" goes by the model's name, which any
  thread and the extensions can read.
- **Colours** are the site's (`assets/site.css`), with `warn` a shade
  darker than the web's so small text reads on its tint; a service's badge
  takes white or the ink, whichever has more WCAG contrast on it. watchOS
  has no colour that follows the appearance and a watch is always dark, so
  there each colour is its dark one (`canImport(UIKit)` can't tell, as the
  watch has a UIKit without dynamic colours). The sky (`SkyDraw`) is the
  web's `sky.js` and `daylight.js` and Android's `NightSky.kt` scene, from
  the same numbers: dawn from 6:30, day from 8:30, golden hour from 4:30 PM,
  dusk from 6:45 PM, night from 7:40 PM, by the phone's clock.
- **The watch's hand-off** (ADR 0016): a pairing code lives 10 minutes on
  the server, so one older than that (a transfer that waited for a watch
  left off) isn't tried, nor one tried already, since the application
  context stays until replaced and is read again at each start. A code that
  comes while another is being redeemed waits its turn: the server has
  already replaced the one in flight with it. Sign out pressed on the watch
  meanwhile holds (`signOuts`): the token that then comes is signed out, its
  failure isn't shown, and a code already waiting is dropped, but one sent
  after that is used. Being signed out by the server doesn't stop a pairing.

### The Mac app

Beyond what the other clients share (why it lives in the menu bar and
refreshes as it does: [ADR 0027](adr/0027-mac-menu-bar-app.md); how it reads
answers: [ADR 0026](adr/0026-apple-apps-read-answers-leniently.md)):

- **Opening the popover** asks for a new answer, unless the loop's own
  request for the same thing is under 10 s old (`AppModel.Flight`): it is
  joined, not cancelled and asked again.
- **Where you are** (`Here`, `Locator`; the rule is the location ADR's). When
  someone is waiting (a launch, opening the popover, a tab, the refresh
  button), the request goes at once with the newest place the app or macOS
  holds, under 10 minutes old, or with none. A place over a minute old, or
  none, also asks macOS for a new fix, given 5 s; one within 200 m and over 50
  m away, or the first usable one, asks for the same card or boards once more,
  and for today's list with it, so the two never start from different places.
  With no place, or one worse than 200 m, the list waits for the fix: it goes
  with the second request, or alone once the fix has failed; then the first
  card asked for from a known place, a poll's included, brings the list along
  once more. A list asked for from an older place is dropped. A list goes on
  screen only with a plan's card from its own place (both within 50 m, or both
  with none): one that comes before its card waits for it. If that card fails,
  the list shows anyway under a card kept from the last run, whose place isn't
  known, or over an earlier list from the same place. Under a card answered in
  this run from another place, or with none, it waits for the next card from
  there, as the two would start from different places, and while there is no
  list for today the one from the card's own place is asked for once. The list from one place never stays
  under a card from another that failed on the way or has its own list coming
  (`listIsForElsewhere`): it goes, and the card's own is asked for with the
  next refresh. Walking on without a failure keeps the last list for its two
  minutes, and so does the reply to a button on the card, which has no place,
  when the list asked for after it fails. A list kept from the last run, whose
  place isn't known, stays under a card with no place. On a favourite or Nearby
  the list is asked for from the place the plan's card had. A chip, a button on
  the card, a refresh or signing out drops that second request. The header says
  "Finding where you are…" meanwhile, when the first request had no place or a
  rough one.
  Nearby with no place waits up to 1.5 s for the fix before asking. A poll,
  waking up and a save in Settings, which nobody waits for, send one
  request, with the place the app last used while it is recent (10 minutes,
  2 with the popover open) and else with a new fix, waited for up to 5 s; if
  that fails, with the last while it is under 10 minutes old, or with none.
  They leave alone a newer place macOS may hold: a more accurate one makes
  the server look at more stops, so NUS would be asked more. Opening the
  popover ends that wait, and the request goes with the newest place known.
- **Today's list** is asked for beside the card when it is due, and after it
  when the last refresh failed, so an outage costs one request a round. A
  refresh ends at the card, so a slow list holds up no choice. A list that
  fails is asked for again with the next refresh, then after one minute, then
  every two, and at once after a button on the card.
  A card asked for before a button was pressed and arriving after the button's
  own is dropped (`cardsTaken`), and asked for once more. So is the answer to
  a press that arrives after a later press's (`overtaken`): which of the two
  the server worked out last isn't known.
- **What is kept between launches** (`Kept`). The plan's last answer
  (`next.json`) and today's list (`day.json`) sit beside the token, mode
  0600, replaced whole and left out of backups, each with the server clock's
  skew, when it came, its language and whose it is: a SHA-256 of the token,
  never the token. One that is another account's, or that names nobody (an
  older version's, so dropped once after the update), isn't shown. Every
  write or removal of the token deletes them first (`TokenStore.write`:
  signing out, deleting the account, a refused token, a new one), and a reply
  to a token no longer held isn't kept. At launch the skew is taken up first; then today's card shows at
  once, as an old card (muted, no times, "Updating times…", "These times are
  old" once a refresh fails) when it is past its `staleAt`. One from an
  earlier day isn't shown, nor is one opened on after midnight, a
  favourite's included. An old card looks the same whatever it was for (a
  ride, arrived, in class, off hours) and however it got old: its title and
  what it is for stay, with the bus icon; the phase, warnings, notices and
  "Leave now" go, and "Updated" gives the card's own `asOf`, not the last
  refresh's time. A kept answer never counts as asked for (`planFetched`
  stays nil) and never reaches `LeaveNotifier`. The menu bar's text goes by
  the same rule: a card's `glance` shows from the first frame while the card
  isn't old, kept or not, and the bus icon stands alone from its `staleAt`
  until a newer answer, whether or not a refresh has failed (then the
  timetable's next class, if there is one). It is a clock time and never
  counts down, so it can name a minute that has gone: a bus's for up to 30 s
  after it leaves, a leave-by or "Off 09:55" until `staleAt`, 15 minutes
  after the answer at most.
  One clock (`startClock`) turns the header, the card's box, the menu bar and
  Today's list old together, at the `staleAt` of the plan or the card on
  screen, and the list again at its 15 minutes; it sets its wait again
  whenever either card changes.
- **Another account's token** (`AppModel.forgetAccount`). Pairing, starting
  without an email, a sign-in by link or code and signing out all drop what the
  last account had in memory at that moment: its cards, list, boards, places,
  an undo or report half made, its reminder and the profile held for setup; the
  language is looked up again. Only the places added on this Mac stay when
  someone who began without an email signs in. A token file removed or replaced
  by something other than the app counts too: each refresh, and each button
  that sends something about what is on screen, compares the token it has just
  read with the last one used (`heldToken`). Settings, setup and the map window
  take their token through it too (`currentToken`), so what is typed or pressed
  under one account is never sent with another's token. At launch, a kept file
  that names another account says the same (`Kept.isAnotherAccounts`). Then the
  kept files go as well (`startOver`), with the places added on this Mac, a
  place picked, the setup still to do, the mark of having no email and the last
  class a reminder was for. A launch that finds no token clears those too, and
  so does pairing, starting, or a sign-in that does not carry the account's own
  token. A button pressed then, or once the file is gone, sends nothing and
  refreshes; a refresh still waiting for a place when the account changes asks
  nothing, and whatever noticed has the new account's card asked for at once.
  "Sign out of this Mac?" and "Delete this account?" act only on the account
  they were opened for (`session`): left open in Settings, they close. The
  street map and the campus copy are nobody's, and the theme, the leave alerts
  switch and the clock's skew are this Mac's.
- **Today's place** (`AppModel.todayShows`): the first frame takes the last
  day kept. Today's rows show at once; with none kept, or an earlier day's
  that had rows, three skeleton rows hold the place; a day kept with none
  leaves none. A day that turns out empty lets go in the same frame as the
  card. Classes whose removal failed come back where they were, in whatever
  order the failures arrive (`putBack`): each removal remembers the whole list,
  with the rows still on their way out, and a row that came with a later list
  is placed by its start. A class stays out of every list asked for before the
  server took its removal, and out of any while that is being sent
  (`goneBefore`), even one put aside for its card (`dayAhead`) and used after
  a newer list: what counts is when the list on screen was asked for
  (`dayAsked`); undoing it, or a removal that fails, lets it back in, and an
  undo that fails puts it out again. A removal that fails after its undo was
  pressed says nothing, as the class is back where the person put it. One that fails after the whole
  day was skipped brings nothing back and says nothing either. Skipping every trip left today, on the
  card, does the same to each row that can be removed (`awayBefore`), from the
  server's answer until a list asked for after it, except a class put back
  since the skip was pressed (`newestUndo`, `awayPress`): the server marks only
  classes with no record of their own, so that one shows alone. An undo puts the
  row back at the press, on screen and in the list kept. A list asked for before
  the server answered the undo may not have the class, so it goes in there too
  (`putBack`, the row as the removal found it); the first one asked for after
  that, or after a skip pressed later, decides. If the undo fails, a row no list
  had goes again. Both presses count only on the day
  they were pressed (the day in Singapore for the card's skip, the list's own
  for a row): answered after midnight, they leave the new day's list alone (a
  way home has the same key every day). Removed
  again after an undo, it goes by its newest removal alone (`newestRemoval`),
  whichever reply arrives last. The list kept on disk leaves out the same
  classes and is written again at each removal, undo and failure (`keepDay`),
  so one that was removed isn't back at the next launch, online or not.
- **Old times in Today** (`AppModel.isListOld`). A list is old 15 minutes after
  the server answered it, or once the plan's card is old and the list was
  answered before that card went old (`wentOldAt`): its `staleAt` or the
  midnight in Singapore that ended its day, whichever came first. Its times and titles are then in the
  secondary colour its "Leave by" lines always have; rows that are over or
  skipped stay as they are. The time travels with the list
  (`DayPlan.answeredAt`): on the server's clock, kept in `day.json`'s `at`,
  unchanged while the list waits for its card or a class is removed. A fresh
  list that waits for its card leaves the old one on screen, still muted, until
  the card comes or fails. A list from an earlier day is never shown under
  Today: the clock turns at midnight in Singapore too (`catchUpClock`), so one
  on screen then goes as it would at a launch.
- **Waiting on the server** (`Quiet`, `Outdated` in `Api.swift`). A 429's
  `Retry-After` gates every request of its kind: sign-in and pairing
  (`/api/auth/…`, `/api/pair`, `/api/me/pair-code`) wait apart from
  everything else, as the server limits them apart, so a mistyped code
  doesn't stop the menu bar. A 503's `Retry-After` gates nothing; only the
  polling loops (the refresh, the map's) wait it out. Either is honoured
  for 1 s to 5 minutes. A 426 stops every request the server would refuse
  (`Outdated.gated`, `KEYED` in `accounts.ts`: not signing in or out,
  downloads, `DELETE /api/me` or `DELETE /api/me/push`) for 30 minutes,
  then one asks again in case `config:minClient` was lowered. Each app
  keeps its own copy of `KEYED`; `outdated-routes.test.js` fails when one
  misses a route.
- **Saving the profile** (`SetupModel.edit`): a change shows at once and is
  sent at once; a stepper or a time waits 0.4 s for the next one, or until its
  page is left. One save is in flight at a time, and changes made meanwhile go
  together in the next. Each is one `PUT` with the `If-Match` of the last read,
  save or import; on a 412 the profile is read and only the change made again
  (three tries). A save that times out, loses its connection, has its reply
  cut partway or gets a 5xx may have landed, so the profile is read once, at
  once, before anything is said, and the save is never sent again: if it is
  what was sent, it counts as saved, whatever order the server put the classes
  and one-off trips in, with the names of classes and favourites tidied as it
  tidies them ("Names are tidied one way" above), with whichever residence
  the server names for home stops sent with none (`home.residence`, which a
  server from before it leaves out), and leaving out
  its `limits` and one-off trips of days gone by (`ProfileLists.landed`). If
  it isn't, what was read is what the window then holds. If that read fails,
  the window goes back to what it held and the reason said is the save's. A
  4xx, or a request that never left, is not read after. A failure puts back what failed and still sends what waited. The foot of the
  Settings window says "Saving…" after a second, until the save is done, and
  "Not saved." with the reason for four, which neither "Saving…" nor another
  choice's save cuts short; a save that worked says nothing. Setup says only the last. One that fails after Done
  is said in the popover (`notSaved`) until it has been open once, with a
  button to Settings. A choice made again and saved is no longer a failure
  (`Lost`), but another choice saving does not clear it. An import replaces the
  profile, so edits are refused while one runs and waiting saves go first. The
  language, set outside these windows, still reads before it saves
  (`Api.changeProfile`).
- **Starting without an email**: the popover shows its main screen at the tap
  and makes the account behind it; if that fails the start screen comes back
  with the reason. The reply's profile and `me` are what the first window to
  open, setup or Settings, starts from (a later one asks the server, as
  something may have been saved since), and its language is followed, so
  neither is asked for. Opening
  the popover on the start screen sends one `HEAD /favicon.svg` to open the
  connection. `build.sh` ships the campus list from `fixtures/setup/`
  (`Support/setup-files.sh`); with none kept it is used at once and checked
  with its ETag like any old copy.
- **Signing in by email**: the request is polled every 3 s for its 15
  minutes; a code typed meanwhile ends it. The server gives the sign-in once,
  to the code or to a poll, and tells the other "expired", so neither reply
  says the request has expired while the other is still on its way. A signed-in Mac that adds an email
  sends the token it holds at the press, whatever its own mark of having no
  email says, and the server decides whether the two accounts join. A request
  belongs to the account it was asked for under, or to none. Once that changes
  (terminus started without an email, a pairing, signing out, another
  account's token on disk), the request, a code on its way and the question of
  which setup to keep are dropped (`dropSignIn`, from `forgetAccount`), and a
  sign-in that still arrives is signed out again: the server was never told of
  the new account, so finishing would replace it without a question. Dropped
  while the account stays ("Use a different email"), a sign-in that still
  arrives is kept if it ended the Mac's own (`cameLate`: any outcome but
  `choose` and `created`), as it is then the only one that works; a 401 while
  a reply is out (`signInsOnTheirWay`) isn't taken as signed out. A poll that
  is out is let finish for the same reason: the server may just have given it
  the sign-in. Every sign-in the Mac is given and doesn't keep, one that can't
  be written to disk and the Mac's own on signing out included, is ended on the
  server (`giveBack`); while the server is busy or can't be reached that is
  tried again, five times over about an hour, until terminus quits. Before each
  try the token is compared with the one in `device-token` then, and the Mac's
  own is never ended (`end`): another copy of terminus may have signed in with
  it meanwhile. Only signing out ends the Mac's own. A token
  file that can't be read doesn't block signing in: the new one takes its place
  (`writePrivately` renames over it, so a link there is replaced, never
  followed), and while terminus runs the token it last used is written again
  (`heldToken`). Only a file that is locked stays, and is named in the reason
  (`TokenStore.inTheWay`). Signing out with the file unreadable ends the
  sign-in last used (`lastToken`). An
  account or a pairing that arrives after a sign-in has finished is dropped
  the same way, and so is the answer to that question once its account has been
  left. "Delete this account?" drops the request as soon as it is pressed, waits
  for a code, a poll or an answer still on its way, and only then sends the
  delete; no email can be asked for until that is answered. If the Mac's setup has gone to an email's account meanwhile, the Mac
  signs in to that account and says nothing was deleted (`deleteError`): the
  server lets only the account page delete an account with an email. That goes
  for an answer whose reply was lost too, once the Mac's own token is refused.
  A delete whose own reply was lost may have worked: once a second press, a
  refresh or an email asked for gets a 401, it did, so the Mac resets as after a
  delete, signs in to nothing and says nothing (`signedOut`). The Mac remembers
  one lost reply at a time (`lostReply`) and asks `GET /api/me` whether its account is still there before it sends
  anything that could blur which of two was meant (`isStillThere`). A code or a
  poll whose reply was lost may have been the one that signed in: when the
  request turns out to have expired, the Mac asks the same before it says so.
  Only the request still without an answer counts (`unanswered`): a poll that
  fails after its code was accepted notes nothing, so it can't hide a lost
  answer.
  A card, a list or a button's answer asked for after the note, with nothing
  about signing in still out, shows the account is there, and the note goes
  (`stillAnswers`); a lost answer's stays until the question is settled, as
  only what is done with the email's sign-in depends on it.
  If its own token is refused, then or at any later press or refresh, the setup
  is under that email, and the reason says to sign in with it again. Asking for
  a code for another email then stops there, as that would make a new account. The
  question of which setup to keep can be cancelled, which keeps this Mac's setup and ends the new
  sign-in; it goes by itself when the email's account turns out to be gone. An
  answer whose reply was lost, or got a 5xx, may have joined the accounts
  (`lostReply`), so Cancel then asks `GET /api/me` with the Mac's own
  token first. If that is refused and the email's works, the Mac signs in to
  the email's account; if neither can be asked, the question stays, with the
  reason. While it is open and unanswered, its sign-in is also in
  `question-token` beside the token, as private as that. Changing the language
  or the server settles the question before terminus restarts itself
  (`settleQuestion`); after any other quit, an update or a crash, the next
  launch ends that sign-in (`endLeftQuestion`), so quitting waits for nothing.
  Four ways are left for a sign-in to stay behind on the server: terminus quits
  before `giveBack` gets through; the server can't be reached for all of its
  tries; a reply that carries a sign-in is lost, so the Mac never learns it;
  and terminus quits with the question open and isn't opened again, or quits
  after an answer whose reply was lost, as that sign-in may be the only one
  left. Each shows as a device on the account page, and ends when the person
  removes it there. The email is then asked for again, from the new account. The
  places added on this Mac go when the server made a new account (`created`).
  While a signed-in Mac adds an email, a 401 isn't taken as signed out, as the
  merge can remove the anonymous account just before the new token is handed
  over (#159); that holds only for the token the sign-in was started with. If
  the new token can't be written, the old one may have ended: the Mac says so,
  and the next 401 brings the start screen with the same reason
  (`signInNotKept`), where signing in again opens the joined account. It says
  the same, and sends nothing, when a locked token file can't be read as
  an email is asked for or the account deleted. The
  device name sent is the Mac's model (`macModelName`: the device tree's
  product name, else the family from `hw.model`, at most 40 characters), never
  the name its owner gave it.
- **The map's files** (`MapFiles`, `CampusStore`). `/api/campus` is kept per
  language (`campus-en.json`, `campus-zh.json`), used at once whatever its
  age, and asked about with its ETag once over an hour old (its
  `max-age`), one check at a time; every reader shares one parse, and a
  changed copy reaches each in place. The street map is downloaded whole,
  checked weekly by ETag, and kept only if it starts a PMTiles v3 header
  and is over 64 KB (a Wi-Fi sign-in page answers 200 too), excluded from
  backups. Each download gets a name of its own (`campus-<id>.pmtiles`,
  named in `campus.pmtiles.json`), because MapLibre keeps a file's header
  and directories once read; the old file goes once a style reading the
  new one has loaded, and a file MapLibre can't read is dropped only if it
  fails that check again. Styles are kept per theme and language, only
  once they parse as a style, used at once whatever their age and asked for
  again in the background once over an hour old (a restyle shows one open
  later), and shown under a new file name each time,
  since MapLibre doesn't reload a URL it shows. The folder sits beside the
  token's, so the beta and a local build keep their own.
- **The street map ahead of time** (`AppModel.fetchMapSoon`,
  `TilesKeeper`): 10 s after a fresh answer, once per launch, the map file
  and the style of the current theme and language are fetched if no file is
  kept or its weekly check is due. Only signed in with setup finished, online,
  awake and unlocked, with no answer on its way and Low Power Mode off, and
  only over an unmetered connection: the requests refuse expensive and
  constrained networks, as the weekly check of a kept file always does.
  Wired counts as unmetered. It has the lowest priority; opening the map
  joins it and raises that. The bench build does it only when told
  (`map ahead`).
- **The map window** (`MapModel`, `PanLimit`, `Slides` in `MapData.swift`,
  which is the iPhone's file through a link (ADR 0039),
  as the phone's `MapData.kt`) polls only while it's on screen: buses every
  5 s, the open stop every 15 s, your dot every 20 s (never asking for
  permission), each doubling on failure up to a minute. MapLibre Native
  limits only the camera's centre, so `PanLimit` keeps the centre half a
  window inside the map file's extent (`MAP_BOUNDS`) and zooms out only
  until the window is full of map; `keepOnMap` brings the camera back after
  a zoom out by an edge, guarded so the move it starts can't restart itself.
  Its fit to bounds always passes a completion block: on macOS MapLibre calls
  it without a check when the camera is already there, and crashes on none.
  Buses slide along their line at 100 m/s, 1 to 4 s, on
  `CLOCK_MONOTONIC_RAW` (it counts sleep, so an answer from before one is
  stale); they jump after 15 s without an answer, past 1.5 km, when behind,
  or with Reduce Motion. A bus at a stop sits 22 points to the left of its
  dot, the kerb side. The layers are built by `MapLayers.swift`, the
  iPhone's file through a link, given the Mac's look: line casings in the
  paper colour at full strength where the iPhone's are ink at 0.6 in light,
  and stop names from the stops' own source where the iPhone gives them
  one apart.
- **Crash reports** (`CrashReports.swift`, the iPhone's file through a
  link, with the Mac's side in its `Platform`; `MacCrashes.swift`).
  `NSApplicationCrashOnExceptions` is set, or AppKit would log an exception on the main thread and carry on
  half-broken. An uncaught exception is written to disk as the app dies;
  its first own frame is marked so MetricKit's later SIGABRT report of the
  same crash is dropped. MetricKit hands over the iPhone app's crashes too
  (they share a bundle id), so a stack naming `dyld_sim` or `UIKitCore` is
  ignored. A report is dropped on any answer (2xx or 4xx) and kept for the
  next launch on a 5xx or none. The launch and each MetricKit delivery ask
  for a send; one runs at a time (`OneAtATime`), and one asked for
  meanwhile runs once the first ends, so a report still being posted isn't
  posted twice.
- **Leave reminders** (`LeaveNotifier`): the heads-up goes once per trip
  per Singapore day (a weekly class has the same key every week), and a
  leave-by that moves later doesn't bring it back. Each is due on the
  server's clock. When the refreshes stop, pending reminders keep their
  words and add when they were last checked.
- **Debug and test hooks**: `TERMINUS_OPEN=setup|settings|map|popover`
  opens that window at launch (for a menu bar item hidden behind the
  notch); `TERMINUS_SNAPSHOT=<dir>` renders every screen to PNGs, swapping
  the native controls `ImageRenderer` can't draw for look-alikes, and
  drawing the buttons in a window where they must look real.
- **Timing marks** (`Marks.swift`, `MarkViews.swift`). `Marks` notes when a
  wait begins (`Wait` lists them) and when its screen is useful. `shown`
  ends a wait on the first display refresh after Core Animation's commit
  (`NextFrame`); a frame over a second late means a sleeping screen, and the
  wait is dropped. Launch waits count from the process's start. A wait is
  cold the first time it is taken in a process, warm after that, and one
  taken while timings are off counts as taken. A wait never outlives what
  began it: signing out, a sleeping or locked Mac, a closed popover or
  window and a sign-in that fails or is cancelled each drop the waits still
  running. `Stopwatch` refuses any time begun before the Mac last slept or
  locked, so a save and a request, which their callers time (`took`), follow
  the same rule. A sign-in begins a wait only from the open popover of a Mac
  with no account. The map's first frame is the first with a route line in
  it, and its first bus the first frame with a bus of the chosen service,
  both asked of MapLibre: it draws what it is given a few frames later. The
  wait for a bus is dropped when the user moves or zooms the map, by hand or
  with its buttons, and on a frame that finds the camera still and none of
  the service's buses in view: by then nobody is waiting for them. SwiftUI
  keeps a closed window's views, so a reopened Settings window is marked when
  it becomes visible. A reopened map gets a new map view, since MapLibre's draws
  no more frames once its window has closed (`MapWindow.reopened`; 6.31.0 on
  macOS 27, December 2026), with the camera, the line and the sheet as they
  were. A debug build logs each wait (`perf <wait> <ms> <cold|warm> at=<ms>`,
  subsystem `sh.rcn.terminus.perf`, level info).
- **Sent timings** (`Timings.swift`): `POST /api/timings`, only while the
  last `/api/me` answer, or the reply to a batch, said
  `x-terminus-timings: on`. A batch goes a minute
  after its first sample, at most 20, a random 20 of more, and never twice.
  `off` empties the queue, and marks then do nothing in a release build.
  Turning crash reports off turns these off too. On the Mac
  `launch_first_frame` is the menu bar item, `launch_first_card` the first
  card that isn't old, kept or fresh, in the popover or as the menu bar's
  text, `launch_fresh_card` the first answer from the server,
  `start_tap_next_screen` and
  `onboarding_first_card` a start without an email or with a code,
  `tab_switch` a tab in the popover, `map_first_frame`, `map_first_bus` and
  `profile_save` as named, and `request_total` one request in ten, leaving
  out answers that came from the URL cache. A wired
  Mac's connection is `unknown`. The other waits stay in the log, among them
  `launch_old_card` (an old kept card on screen) and `card_settled` (the
  second answer by location, or the end of looking for one) and
  `start_account_ready` (the tap to the account's reply).
- **The bench build** (`Bench.swift`, debug builds only) is on when the
  bundle's Info.plist has `TerminusBench`, a folder. The token, the map files
  and the crash reports go there, and the keychain service is the bundle id.
  It exits with 78 unless that id is `sh.rcn.terminus.bench` or starts with
  `sh.rcn.terminus.bench.`, and `TERMINUS_API_BASE` is on this Mac. A
  request to any other address, a redirect's or MapLibre's included, fails
  before it is sent (`ThisMacOnly`). It never
  creates a `CLLocationManager` (`TERMINUS_BENCH_LOCATION=undecided|fix|nofix`
  stands in), asks to notify, starts Sparkle, changes the login item or the
  Dock icon. It takes commands on standard input (`popover`, `tab nearby`,
  `map`, `save`, `quit`, …) and quits when that closes.
  [performance.md](performance.md) has the runner.

### Live buses on the map

`/api/buses` shows each bus at a stop or between two (`src/map/buses.ts`). The feed
gives a position, a speed and a heading every 15–20 s per bus (the reply's
own time stamp changes that often, for every bus at once, however often
it's asked): too far apart, and too noisy, to draw a bus where it really
is. So each bus is placed on its route line, the route's road shape from
`data/shapes.json` with each stop's distance along it, only to tell where
it is in the route:

- Within 40 m of one of its stops, measured along the line (so never the
  opposite stop), it's at that stop (`at`), drawn at the stop's
  dot. Stops are at least 136 m apart along every route, so a bus is never
  within 40 m of two. Several at one stop get a `slot` each, 0 for the one
  furthest on.
- Otherwise it's between the stop it passed and the next, drawn halfway
  along the line between them; with several there, spread evenly, in the
  order they're in (a third and two thirds for two). Two close together can
  swap places in the feed, so on the same stretch they keep the order they
  were last shown in, and a bus is never drawn behind where it was last
  shown on that stretch (one coming into the feed ahead of it, or the one
  ahead leaving, would otherwise push it back). Its `stretch` is that part
  of the line, from the stop it passed (`last`) to the next, in metres
  along the line: on a long stretch the midpoint can be hundreds of metres
  from the bus, so a tapped bus shows the whole stretch as where it is.
- Before a route's first stop it's at the first; past a one-way route's
  last, at the last. A bus more than 50 m from its line (the depot, a
  detour), or on a service with no line, isn't shown.

`heading` is the way the road runs at the place it's drawn, and `nextStop`
the stop after the one it's at, or the one it's heading to. `upcoming`
lists the stops still ahead, `nextStop` first, to where the line ends
(round a loop, back at its first stop), and `towards` is that end: the
map's bus sheet says "Towards COM 3" and lists the stops from these, so no
client walks the route itself.

The hard part is the side of the road. Most of D1, D2 and K, and parts of
the others, use one road both ways, and the two directions of the line are
0–12 m apart, often drawn on the very same points. A bus's GPS can't tell
them apart, and a bus drawn on the wrong side shows the wrong next stop,
kilometres round the route.

So each bus has a track: where along the line it was last placed, and when.
A bus drives forward along its route, so a new position counts only where
the bus could have driven to since (from 50 m back, for GPS error, to
100 m + 20 m/s ahead), and the other side of the road is never one of
them. Among those places, a stretch running the way it's heading comes
first, then the least distance driven. A position a little behind the
track leaves the bus where it was, so `along` never goes back. One up to
500 m behind (`HOLD_BACK_M`), with nowhere ahead it could be, holds it
where it was for up to 2 minutes (`HOLD_BACK_MS`), or as long as its track
lasts at the end of a loop: A1 and A2 leave Kent Ridge Bus Terminal along
the road they came in by before they join the start of their line. An A1
was seen waiting there over two minutes, and without the hold was drawn
261 m back.

A track lasts ten minutes from the last time the feed reported the bus,
moved or not: a bus standing still at a terminus for longer keeps its side
(the feed was seen repeating one standing bus's exact position every 15 s
for 20 minutes).
A bus with no track (just appeared, or nobody watched the service for ten
minutes) is placed by its heading when moving; standing, by the stop it's
at, if it's within 30 m of one stop and 5 m nearer it than its opposite
stop; otherwise on the nearer side. A stretch counts as the way a bus is
heading within 60°. A track that started wrong gives way when the bus is
seen moving the other way twice in a row; one odd heading doesn't move it.
A tracked bus that strays more than 50 m off its line for under 30 s (a GPS
jump) stays at its last place; longer (`HOLD_OFF_MS`: the depot, a
detour), its track is dropped and it's left out of the answer until it's
back on its line.

The tracks live in the edge cache with the placed answer, keyed by service
(`trackedBuses`). Each feed update is placed once per data centre, and every
Worker instance there returns that answer and places the next update from
those tracks. Kept in each instance's memory instead, a request landing on
another instance would place a standing bus afresh, often on the wrong side.

The older NextBus API (`nnextbus.nus.edu.sg`) still answers, behind a
password NUS hasn't given us, and almost certainly reads the same 20-second
positions.

Clients draw a bus at a stop just beside its dot, on the kerb side (left
of the way it's going: buses drive on the left), so the dot stays in sight,
and the ones behind it (`slot` 1, 2) one bus further back along the road
each. The offset is in pixels at full size (zoom 17) and shrinks with the
bus's icon as the map zooms out (web `BUS_SIZE` in map.js, Android
`busSize`, Mac `iconScale`). When a
bus's place changes, it slides there along the route line at a steady 100 m a
second, so a longer stretch takes longer: from 1 s for a short hop to
4 s, done before the next answer, 5 s on (a typical slide, half of a
421 m stretch, takes about 2 s); with reduced motion, after 15 s without an answer, or to a place
it can't reach along the line (behind it, or over 1.5 km on), it jumps.
On a loop it slides on past the line's start, as the API places it. Clients
take that from `/api/campus`'s `loop`, not from where the line ends: A1's and
A2's lines end some 40 m from where they start at KRB.
A tapped bus is ringed. Between stops, its `stretch` is drawn over the
route, wider, with the rest of the route faded well back. Its card says
where it is ("At COM 3", or "Next: COM 3" between stops) and where it's
going ("Towards Kent Ridge MRT"), with the stops ahead from `upcoming`.

On the web (`app/map.js`) a pill's buses are asked for every 5 s while the
tab is on screen, one poll at a time, given up after 10 s, and after
failures the wait doubles to a minute, never before the server's
`Retry-After`. How old the last answer is goes by `Date.now()`, which
counts a device's sleep where `performance.now()` doesn't in some
browsers. Buses are symbol icons, not circles, so each has its own pixel
offset that turns with the road. A stop's `services` property is
`" A1 D2 "`, spaces round each, so K never matches inside another code.
The first view frames the stops and the whole line of each service that
stays on campus, leaving out P's to the Botanic Gardens, the same rule as
the apps (`coreBounds` in MapData.swift). With location already allowed and
a fix within 3 km of a stop, the map then opens on the nearest stop at zoom
17, as the apps do. The browser may take seconds to give that fix, so it is
dropped once the map has been used (`isMapUsed`: a service or stop picked,
the map moved by hand, "Back to campus"), or the map would jump away from
what was just opened (web-map-start.test.js). A move by hand is a
`movestart` with an `originalEvent`, a `wheel` or a `boxzoomstart`:
MapLibre's `movestart` carries no `originalEvent` for a mouse wheel's notch
or a shift-drag box zoom (6.11.2 in Chromium, December 2026), nor for a
resize, a new style or the map's own moves, which don't count. The same
three stop a picked service's line being fitted again when the window
changes size. The Map tab pressed again before the map is built moves
nothing, so it doesn't count either. The view stays on the map file
(`maxBounds`); with a sheet open the limit reaches past the file on the
sheet's side (`underSheet`), so a line fitted beside the sheet isn't
pushed behind it. MapLibre adds the camera's padding (a sheet's) to a
fit's own, so `fitLine` takes it off, and keeps padding from one move to
the next, so every side is always given; `load` never comes again once a
source takes new data, so the code waits for `idle`. A stop opened from a
bus's sheet pushes a history step of its own (`BACK_MARK`), so a phone's
Back returns to the bus as Escape does. For a keyboard or screen reader
the stops are also a list (`StopList`) that opens a stop on Open or
Enter, not on picking, since on Windows and Linux the arrow keys pick as
they move. Route lines and buses have an edge (dark on the light map, the
page's colour on the dark) so a pale line still stands out at 3:1.

### The timelapse recorder

A day of every shuttle, for a timelapse video
([`src/map/timelapse.ts`](../apps/api/src/map/timelapse.ts),
[`src/map/timelapsedo.ts`](../apps/api/src/map/timelapsedo.ts)). It is the **only poller of
the NUS feed** and the one scheduled exception to "excessive calls to NUS are prohibited"
(CLAUDE.md, rule 2; the limits in [agents/feeds.md](agents/feeds.md)). Answers fetch because someone asked; the only other
scheduled reads are the stable cron's health check (one stop from NUS and one from
LTA every 15 minutes, past the cache; the beta's cron asks neither) and each push user's Trip object
(a card at most every 30 s, through the cache). It is bounded on every side:

- **Rate.** Each service's live buses (`active-bus`, the map's call; the feed
  has no call for every service at once) once per `TIMELAPSE.pollMs`, 30 s
  by default and never below `MIN_POLL_MS`, 15 s (`pollInterval()` enforces
  it). The services are spread across the interval: with eight running, one
  every 3.75 s rather than all at once. Arrivals are never polled.
- **Path.** Through `getBuses()`, exactly as `/api/buses`
  asks: the 5 s edge cache, one fetch in flight per service, `failMemoS`
  after a failure and the feed's or live buses' breaker after a refusal or 5xx. When the map has just
  asked for a service, the poll is a cache hit and costs NUS nothing. With
  the breaker open the poll is skipped, not retried. A stale answer (the
  feed failing) is not recorded.
- **Hours.** Only inside `TIMELAPSE.hours`, 06:30 to 00:30 Singapore time.
  The window crosses midnight, so a day is the date its window opened, until
  it closes the next morning. Within it, only services inside their own
  operating hours (`inService`, on the same calendar as the rest of the
  Worker, so a holiday known only from KV runs holiday hours), checked
  again before each poll. No service
  is asked again within `pollMs` of its last ask, across rounds too (a round
  with fewer services has shorter slots). After `idleRounds` rounds
  in a row (3 minutes) in which every running service answered and no bus was out
  anywhere, it stops: for the
  day if it has seen buses and no service is still inside its hours
  (service is over), else for `idleSleepMs` (15 minutes): before the first
  bus of the morning, or a gap while services are still running, after
  which it asks again. Ending the day on a gap would lose the rest of it. A round in which any
  service failed (an outage, the breaker, one service refused) doesn't count
  towards that, and starts the count again.
- **Back-off.** A round in which no service it asked answered is a failing
  feed. The next round then waits 2, 4, then 8 times `pollMs` (four minutes
  at most), and the first round that gets an answer brings it back. The
  failure memo is shorter than a round, so without this an outage would be
  asked at the full rate all day. Each service's `asked` time is saved
  before its request, so an alarm that throws afterwards, which the platform
  runs again within seconds, doesn't ask again. A poll that throws after
  its request (placing the buses, storage) counts as a failed poll and the
  round moves on, so one service failing every time can't stall the day.
- **Kill switch.** KV `config:timelapse` set to `off` (or `on`) wins.
  Otherwise the `TIMELAPSE_ENABLED` var applies: `on` for the stable site,
  `off` for the beta (so the two never poll twice), and off when unset or
  when KV can't be read (it may hold an `off`). The
  switch is read once a round, so `off` stops it within 30 s, without a
  deploy. On again, the cron restarts it within 15 minutes.

At the defaults that is at most 17,280 polls a day (8 services × 2 a
minute × 18 hours), and the code holds it there: `pollInterval()`
lengthens the interval when `stops.json` has more routes (the weekly
scrape commits it unattended), so that services × ceil(window ÷
interval) stays within `TIMELAPSE.maxPollsPerDay`. A day already running
takes the longer interval from its next round after such a deploy. The services' real hours make it about 13,300 on a
weekday, 9,000 on a Saturday and 6,700 on a Sunday or holiday. Each poll
is one `active-bus` call, plus at most one retry on a rejection that a
token might fix, with a token minted at most once a minute. The map alone, with one
person watching one service, asks for it every 5 s: six times this rate.
Every poll writes an Analytics Engine row saying what it cost (`upstream`,
`error`, `hit`, `stale`, `failed`, `skipped`; analytics.md), and a `retry`
row for each request past the first. A request
that reached NUS and failed is `error`, so an outage doesn't hide the load. The dashboard shows the
real requests to NUS per day.

**How it runs.** One `TimelapseRecorder` Durable Object per Singapore day,
named by its date, created in Asia (`locationHint: 'apac'`), so the edge
cache it reads is likely the one Singapore's map users fill. The 15-minute
cron (`ensureRecorder`) starts the day's recorder inside the window with
the switch on, and does nothing if it is already running. From then on the
object's own alarm is its clock, since a cron can't run more often than
once a minute. It never runs inside a user's request, so it can't slow or
fail one.

**What it keeps.** Each poll that brought a new reading is one row in the
object's SQLite storage: milliseconds since the row before (it can be
negative: a cached answer can be a moment older than the last row), the
service, and four whole numbers per bus. Those are the plate's index in a
day's list of plates, latitude and longitude in steps of 1/100,000 of a
degree (about 1.1 m) from a fixed point by campus, and metres along the
route line. That is the bus's own place on the line from its track
(`placeBuses`, the same placement the map uses), not the stop or
midpoint the map draws it at; `-1` off the line. The recorder keeps the
tracks in its own storage (`tracks:<service>`), not the edge cache: the
map's tracks there don't come back to the Durable Object between polls,
and placed afresh every 30 s, a bus on a road its line takes both ways
lands on the far side now and then (docs/eta-backtest.md, round 5). A poll with no buses is a
row with none; a failed poll is no row. The route lines and stops are kept
with the day, so the replay draws each `along` on the line it was measured
on. A deploy that changes a line mid-day is caught by a fingerprint of each
line kept with the day (`lineKeys`): from then on that service's positions
are kept without metres along, and the replay leaves those buses out rather
than draw them on the wrong line.

**At the close** the object writes the day to R2 (the site's downloads
bucket) as `timelapse/YYYY-MM-DD.json.gz` (`DayFile`), deletes everything,
its alarm included, and costs nothing from then on. If anything on the
way fails (R2, or the object's own storage) it keeps the day and tries
again 10 minutes later, for a week after the close; meanwhile
`/api/timelapse/days` still lists it (the recorders of the past week are asked
too). Past the week the day is given up and the storage deleted. Once a
day, at the cron's first run after the window opens, the recorders of the
past eight days are asked to start: one holding a day whose alarm is gone
(the platform's retries of a throwing alarm ran out) is woken to close it,
and one holding nothing does nothing. The eighth day covers a day whose
retries ran to a week after its close, later than the last morning that
asked it. Asking about a day nobody recorded
creates no storage. `/download/*`
serves only release files, so the days are reachable only through
`/api/timelapse/days`, with the operator token or `TIMELAPSE_TOKEN`. The second
opens these routes and nothing else, so a machine left to render the videos
unattended (`scripts/dev/render-timelapse.mjs`) never holds the dashboard's
key. Nothing runs the renderer on a schedule; it is run by hand from a
checkout. Its selectors and button words are in `render-timelapse-ui.mjs`,
which `apps/web/test/web-render-timelapse.test.js` checks against the drawn
page, so a markup change fails the tests rather than the next unattended
render. It moves the timeline's handles with their keys (an arrow is a
minute, Shift ten), reading the time from `aria-valuetext`, the end first,
since each handle stops a minute short of the other; a time before 06:00 is
the next morning. A handle that stays put for two presses is at its limit (a
slow redraw only takes longer, up to 15 s a press). `/api/timelapse/days`
answers 404 without a good token, so a 401, 403 or 404 ends its wait at once.

**Replaying it.** The dashboard's Timelapse section (`/admin/#/timelapse`,
[`timelapse.js`](../apps/web/public/admin/timelapse/timelapse.js), loaded when
it's opened) reads a day with
[`replay.js`](../apps/web/public/admin/timelapse/replay.js). The timelapse
token signs in to the dashboard too, and opens this section alone: the
API answers it nothing else. Mediabunny starts its workers from blob:
URLs, so the dashboard's CSP allows blob: workers (`cspFor()` in
`src/http.ts`); a hash route never reaches the server, so the dashboard's page
(`/admin/`) has it, and no other. MapLibre starts its worker from its own file
when that is on the page's origin (`/vendor/`), so `worker-src 'self'` is
enough everywhere else. The section's state, its map (drawn into an off-screen
`#stage` on `body`) and an export in progress live in its module, so
an export keeps going while another section is open. The API's tests
read it with the same module. Between two readings a bus moves along its
route line from one `along` to the next (forward past the end of a loop),
not in a straight line. Readings more than 2 minutes apart are not joined:
the bus fades out after the first and in before the next. A reading
further on than a bus could have driven fades out and in too, but stays
in the count of buses out throughout (`countBySvc`), so a service with
one bus out doesn't blink to none at every jump (a one-way route's end).
Before any of that, a reading the bus is back from within the next two is
left out (`withoutFarSide`): the recorder placed it on the far side of a
road its line takes both ways, and D1 and D2 have hundreds of those a day
(the tests replay two D1 buses recorded on 2026-10-27, 10:31 to 10:35: PD804L
read on the outbound side while driving back, PD539C read at the loop's end
as it left the terminal).
A step back of more than 150 m counts as away too, so a bus at a loop's
terminal read at the line's end instead of its start doesn't slide back
round. A bus that stays away has gone there, and fades across.
After its last reading a bus stays for one poll, then fades. The page draws the map
at the video's exact size with `preserveDrawingBuffer` and no label fades.
For each frame it sets the time, gives the buses' GeoJSON source their
places, waits for the map's `idle`, and draws the map and the overlay
(clock, date, buses per service, wordmark, map credit) onto one canvas. A
frame the map hasn't finished in 5 s is taken as it is (a tile that never
came), and a setup whose style never loads gives up after a minute rather
than hold every later one. The map is its own, not the app's `map.js`,
which has stores, sheets and live polling: this one is fixed to the video's
size and never moves. With the overlay
off (`--clean` in `render-timelapse.mjs`) only the map credit is drawn and the
campus is centred, for footage cut into another video
(`marketing/videos/`).
Mediabunny then encodes that canvas, H.264 in MP4 (`fastStart:
'in-memory'`) or VP9 in WebM where the browser can't do H.264. Awaiting
each frame's `add()` respects the encoder's backpressure, so the video is
the same however fast the machine is. Mediabunny is vendored
(`scripts/vendor/vendor-mediabunny.sh`, MPL-2.0 with its licence), and the service
worker never keeps it.

## Layout

```
src/index.ts               Router
src/config.ts              Cache TTLs and tuning constants
src/openapi.ts             OpenAPI 3.1 spec: the overview and the common errors;
                           src/openapi/ its paths, schemas, shared parts and the
                           Elements docs page
src/http.ts                JSON responses, query parsing, CORS, security headers and
                           the CSP, timedFetch (upstream calls under a timeout)
src/types.ts               Env (bindings and secrets) and the API's shared types
src/async-hooks.d.ts       Types for node:async_hooks, the one Node API used
src/geo.ts                 Distance (a leaf module)
src/kvcopies.ts            Two KV settings copied to D1 (`kv_copies`)
src/cookies.ts             The one reader of the Cookie header (`onlyCookie`)
src/i18n.ts                Every server string in English and Chinese
src/origin.ts              Which Worker this is: stable or beta (isBeta); emailed links' origin (linkOrigin)

src/feeds/fms.ts           ShuttleService client + defensive response normalisation
src/feeds/lta.ts           LTA DataMall client: the public buses at a stop
src/feeds/edgecache.ts     Fetch through the edge cache, stale on failure, breaker: both feeds
src/feeds/feedgate.ts      One feed call per key per window across every data centre (FeedGate)
src/feeds/auth.ts          Public token, lazy refresh, KV + in-memory memo
src/feeds/feedwatch.ts     The beta's feed checks, from the breakers its own traffic opened
src/feeds/appversion.ts    Finding the new uNivUS version when NUS refuses the old one

src/answer/resolve.ts      Haversine, directional pairing, downstream reachability, scoring
src/answer/departures.ts   A service's buses from a stop: feed rows, berths, live times, estimates
src/answer/hours.ts        Operating hours and day kinds; the headway by the hour (headwayFor)
src/answer/transfer.ts     Changing buses: which change stops to fetch, the two-bus trip
src/answer/via.ts          The places a bus passes, by names a new student knows (hand-kept)
src/answer/format.ts       label/detail strings, the degrade ladder
src/answer/public.ts       Public buses in the graph (GRAPH_PUBLIC), route keys, ride metres
src/answer/next.ts         /api/me/next's answer: the plan, free days, riding, the trip's phase
src/answer/trip.ts         Trip plans, and the per-user Durable Object with today's signals
src/answer/triprow.ts      The copy of today's trip record in D1
src/answer/phase.ts        A trip's phase now, and when it next changes by itself
src/answer/answer.ts       The answer engine: stops near you, their arrivals, the best bus
src/answer/card.ts         The card every client shows, worded once
src/answer/leave.ts        When to set off; src/clock.ts clock times and lateness
src/answer/plan.ts         Which bus a trip is about: one plan for every device
src/answer/rider.ts        The rider's answer: answers for a request, a wake or a reword, saves
                           what each should, and nudges the rider's devices
src/answer/crowd.ts        Full buses: a packed bus can pass a stop
src/answer/walk.ts         Walking along campus paths (data/walks.json), and out of a building
                           by its paths (buildingStops)
src/answer/graph.ts        The stop graph, with hand-kept fixes
src/answer/residences.ts, landmarks.ts  Halls and named places served by several stops

src/timetable/calendar.ts  NUS teaching weeks and public holidays
src/timetable/calendarsync.ts  The calendar fetched weekly by the cron into KV, between deploys
src/timetable/nusmods.ts   NUSMods share URL -> classes; a room's stops (venueStops)
src/timetable/profile.ts   Profile validation and the where-next planner
src/timetable/day.ts       /api/me/day, today's timeline

src/accounts/accounts.ts   Sign-in codes and links, sessions, anonymous accounts, pairing codes (D1)
src/accounts/applogin.ts   App sign-in approved from the email
src/accounts/mailshare.ts  Sign-in emails' shares: what each may send, and what was turned away
src/accounts/passkey.ts    Passkeys and sessions for the operator's pages
src/accounts/access.ts     API keys, and who may call the keyed routes
src/accounts/me.ts         /api/auth, /api/pair and /api/me routes
src/accounts/outcomes.ts   What happened to each planned trip, and what it suggests

src/push/tripdo.ts         The Trip object's wakes and push
src/push/push.ts           FCM to Android; src/push/webpush.ts Web Push to the web app

src/map/campus.ts          /api/campus: stops, route lines and colours, destination search
src/map/buses.ts           /api/buses: live buses placed on their route, next stop; /api/line's stops and buses
src/map/timelapse.ts       The timelapse recorder's rules, day file and /api/timelapse/days
src/map/timelapsedo.ts     The recorder's Durable Object: one per Singapore day
src/map/map.ts             /map/*: the street map file, its style, fonts and icons
src/map/pairs.ts           /api/stops/pairs

src/analytics-rows.ts      Every Analytics Engine row's columns (ROWS), writeRow, and COL for queries
src/ops/analytics.ts       Analytics Engine logging: decisions and arrivals, errors
                           (logError, logCronError), timelapse polls (logPoll), Trip wakes
                           (logTripWake)
src/ops/collect.ts         The dashboard's switches for six statistics, off until turned on
src/ops/usage.ts           Daily active counts; src/ops/eta.ts the feed's arrival times scored
                           against the timelapse; src/ops/apperrors.ts crash reports (/api/errors)
src/ops/legacy.ts          Requests on the old address and paths, by app version and route;
                           src/ops/settings.ts how many accounts have each setting, daily;
                           src/ops/keyuse.ts requests made with each API key
src/ops/etamodel.ts        The arrival-time model (pure); src/ops/etashadow.ts runs it in shadow
                           beside eta.ts when ETA_MODEL is shadow (docs/eta-model.md)
src/ops/dbsize.ts          The database's size, the most D1 allows and when to alert
src/ops/sweeps.ts          Which old rows the cron deletes, in slices, and when
src/ops/monitor.ts         The cron: feed health, incidents, housekeeping, arming trips,
                           the new-semester reminder
src/ops/admin.ts           /api/admin/stats; src/ops/feedback.ts "Is this wrong?" reports

src/site/landing.ts        The landing page, with the version and Account written in
src/site/page.ts           The other pages; the visit counter, and a filled page's ETag
src/site/pagesky.ts        The hour's sky on /docs's bar
src/site/seo.ts            robots.txt, the sitemap and /llms.txt (a guide for AI agents); the beta asks not to be crawled
src/site/mail.ts           Every email's HTML (react-email), beside its plain text
src/site/downloads.ts      /download/*: app files and the Mac appcast from R2
src/site/site.ts           The old address's redirects (movedPage, movedApi); the beta's marks

data/                      Bundled JSON: stops.json, shapes.json, public.json,
                           calendar.json, walks.json, venues, rooms, landmarks, residences
migrations/                D1 schema
scripts/                   dev-stub.mjs, the scrapers, probes and render-timelapse.mjs
test/                      *.test.js, worker.smoke.js, fixtures/ (captures, golden answers)
```

`fms.ts` is the only file that touches the raw FMS shape, through
`normalize()`, `normalizeBuses()` and their helpers. The shape is undocumented
and has changed before, so they are tolerant and everything downstream
assumes a clean `Arrival[]`. When the feed shifts, only that file needs
editing, and `arrivalsProblem()` makes sure the shift is
noticed (an alert) rather than read as an empty board. The same goes for
`normalizeBuses()` with `busesProblem()`, and `normalizePublic()` in
`lta.ts` with `publicProblem()`.

The test doubles in `test/_stubs.mjs` and `test/_d1.mjs` copy the platform
where code relies on it: a cached Response body reads once, the cache ignores
a URL's `#fragment`, `waitUntil` promises are collected (`settle()` waits for
them), a failed `fetch` throws a plain `Error` as workerd does, a hung fetch
keeps the event loop open (`AbortSignal.timeout` doesn't on Node 22), a
Durable Object `transaction` is all or nothing, `blockConcurrencyWhile` runs
one call at a time, `deleteAll` leaves the alarm, D1 runs each `batch` whole
and one at a time, and a statement counts changed rows only for UPDATE and
DELETE … RETURNING. `dev-stub.mjs` runs the Worker on the same doubles.

## Prior art

- **NextBus NUS** — third-party iOS app, actively maintained, moved to the
  uNivUS API after the NUS NextBus retirement on 29 May 2026. Already does
  direction routing sorted by travel time, per-leg ETA, fuzzy venue search,
  calendar matching. iOS-only, which is why it does not solve this problem.
- **NavUS** — older; Dijkstra over a venue graph plus a Telegram bot.
- **[hewliyang/nus-nextbus-web](https://github.com/hewliyang/nus-nextbus-web)**
  — unmaintained SvelteKit PWA, now at `bus.hewliyang.com`. The single most
  useful reference, because its public `.env.example` documents the exact auth
  surface.

## Acceptable use

This reads the public guest-token endpoint the uNivUS app itself uses to
show Bus Arrival without a sign-in (a guest JWT plus the app's
`x-api-key`; no NUSNET account). On request, that's at most one call per
stop per 15 seconds, and one per service per 5 seconds for live buses while
someone has the map open. On a schedule: the 15-minute health check (one
stop), each push user's Trip object (through the same caches), and the
timelapse recorder, each service's bus positions at most once per 30
seconds inside fixed hours, behind a kill switch. Public buses come from
LTA DataMall, one call per stop per 15 seconds, plus one stop per health
check. By hand only, the two probe workflows (`scripts/probes/probe_buses.py`,
`scripts/probes/probe_arrivals.py`) measure the feed: a few services or stops
every 5 seconds at most, for 10 (buses) or 15 (arrivals) minutes at most, with their own guest
token. Use it in line with the
every 5 seconds at most, for 15 minutes at most, with their own guest
token (no `NEXTBUS_DEVICE_ID`, so each mints with a fresh random device id
and a refusal can't touch the Worker's). Their report is the run's summary
and one annotation, readable through the API without the logs. The
`record buses` workflow, run by hand after a deploy, reads only terminus:
it records `/api/buses` for a few minutes with a throwaway anonymous
account (`scripts/probes/record_buses.mjs`), and a bus that switches sides
of the road or jumps fails the run. Use it in line with the
[NUS Acceptable Use Policy for IT Resources](https://nus.edu.sg/registrar/docs/info/registration-guides/aup-form.pdf).
Do not commit captured credentials, do not use NUSNET credentials with it, and
do not raise the request rate.
