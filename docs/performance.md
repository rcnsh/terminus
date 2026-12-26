# Measuring performance

`scripts/perf/` times every path a user waits for, against the dev stub (a
fake feed: rule 2 holds, and nothing here ever calls NUS, LTA or
terminus.run). Use it before and after a change meant to make something
faster. Nothing in CI asserts on a time: `apps/api/test/perf-harness.test.js`
tests the link's maths, the stall canary and the retaking of runs with fake
clocks.

What CI does hold still, on the API's side: `apps/api/test/d1-trips.test.js`
pins how often each account route waits for D1 and its statements,
`apps/api/test/trip-waits.test.js` how often it waits for the Trip object, and
`apps/api/scripts/deploy/bundle-size.mjs`, after the dry run, fails when the
Worker's bundle passes `MAX_KIB` (2,625 KiB on 23 December 2026, of which
about 1,200 are react-dom, prettier and the HTML parsers behind the emails).
A trip or a megabyte costs what the network and the isolate make of it, so a
change to either is a reason to measure, not a time.

On Android, `LaunchRequestsTest` holds what each kind of launch asks for: the
card, the day and the account once each, and nothing during setup.

## Running it

`pnpm install`, `pnpm exec playwright install chromium-headless-shell`, and
the street map in `dev/map/` ([dev-stub.md](agents/dev-stub.md)). Each runner
starts and stops its own stub and links on ports 8801 to 8809, so run one at
a time, with nothing heavy beside it. `PERF_PORT=8870` moves them to 8870 to
8878, and `api.mjs --port N` moves its own to N to N + 8.

```bash
node scripts/perf/api.mjs                       # every API route, about two minutes
node scripts/perf/web.mjs --profile wifi        # the web app, about 5 min
node scripts/perf/web.mjs --profile slow4g      # about 8 min
node scripts/perf/mac.mjs                       # the Mac app, both profiles
node scripts/perf/android.mjs --agent-device <command> --serial <serial>   # the Android app, about an hour (Android, below)
node scripts/perf/report.mjs build/perf         # Markdown tables from result files
```

Results go to `build/perf/` (not in git; `--out` moves them), each link's log
to `logs/` beside them. `--runs N` takes more runs than 10. `web.mjs` also takes `--group
landing|firstRun|app|app.old|map|map.ahead|firstRun.nofix|app.nofix` and `--temp cold|warm` for a
part of it; `api.mjs --only <text>` takes the routes
whose name has that text, and `--profile none|wifi|slow4g` a part of its run.

`pnpm test` holds what a page asks for, counted from its files and its import
graph with no browser: `apps/web/test/web-weight.test.js` pins the files and the
kB of JS and CSS of a first visit to `/app/`, `/account/` and the landing page,
and of the shell kept for later, and that a returning visit to `/app/` needs
none. It also pins, to the byte, the two fonts a first visit loads and the
MapLibre and PMTiles files the map's first opening does.
A change that moves one sets the new number there, so it's seen in review.
`web-sw-worker.test.js` holds that a returning launch's files come from the kept
shell with no network wait.

## Where a run's time goes

Nearly all of a run is the waits it measures and the quiet each of them
needs first, so the way to wait less is to take less: the part your change
touches (`--group`, `--unit`, `--only`, `--profile`, `--temp`), the same
part before and after. Every runner prints how long each of its jobs took.

`api.mjs` and `web.mjs` were timed on 25 December 2026, with other builds
running on the Mac (load 7 to 23). The apps' runners were read, not run.

**`api.mjs`**, 100 to 160 s:

| Part | Seconds | What fills it |
| --- | --- | --- |
| in process, cold and warm | 26 to 78 | 60 batches of 10 tries for each of 38 routes, twice. A batch taken while the processor was slow is taken again ("API" below): on a busy pass a route's 60 took 81 to 258 |
| `wifi` | 32 | two links at a time, cold (19 s) then warm (12 s). A cold case is ten runs in 0.67 s, then 0.35 s before the canary can vouch for the last |
| `slow4g` | 41 | eight links at once, five cold and three warm. A cold case is ten runs of 0.46 s: two round trips of handshake, one for the answer |

The `slow4g` links were four cold and four warm and took 50 s, the warm
ones idle after 21 s. With five and three, every median is within 0.4%
(cold) and 0.8% (warm) of what it was; two runs of the old split differed
by 0.3% and 0.9%.

Through the link nothing puts the stub's clock or the accounts back, so
some answers have the size of whenever their case came up, and the split
decides when that is. The times don't follow it; `bytes`, `bodyBytes` and
`compressedBodyBytes` do:

- An answer with arrivals or buses in it follows the clock: `/api/next`,
  `/api/trip`, `/api/buses`, `/api/arrivals`, `/api/line`, `/api/me/next`,
  `/api/me/nearby`, `/api/me/stops`, `/api/me/step`. The body of
  `/api/next`, cold on `slow4g`, is 1,516 bytes in a run of
  `--profile slow4g` alone, where it was 1,303 with four and four, and 1,526
  in a whole run. Its ten runs can end as the answer changes (nine of 1,516,
  then one of 1,303): `bodyBytes` is the first run's, `bytes` the mean of
  the ten.
- `/api/me/export` is 1,324 bytes while its account has a push token and
  1,270 without. `POST` and `DELETE /api/me/push` take their runs on that
  account on two other links at the same moment, and the one that ends last
  decides. Both splits gave both sizes.
- A whole run starts its links when the in-process part ends, which the
  Mac's load decides. Two whole runs of one commit differed in the body of
  14 of `wifi`'s 76 results and 16 of `slow4g`'s, and of none of the 76 in
  process, where each `cold` run starts from a reset and the `warm` ones
  from the last of them.

So a change in these routes' bytes through the link, between two runs or
against a result from before the split, says nothing about the Worker.
Compare their times there, and their sizes in process (`--profile none`).

**`web.mjs`** without `map`: 114 s on `wifi`, four browsers at once, and
117 to 123 s on `slow4g`, eight at once. `map` runs after them, one browser
at a time, and wasn't timed (no `dev/map/` there). Seconds for ten runs,
cold then warm, with `+` where the ten are split between browsers:

| Group | `wifi` | `slow4g` |
| --- | --- | --- |
| `landing` | 14, 16 | 32, 28 |
| `firstRun` | 39, 45 | 36 + 43, 68 |
| `app` | 43, 52 | 47 + 47, 75 |
| `app.old` | 26, 20 | 57, 37 |
| `firstRun.nofix` | 40, 46 | 38 + 53, 68 |
| `app.nofix` | 12 + 12 + 15, 43 | 18 + 21 + 24, 54 |

- On `wifi`, half of a job is the link being quiet for 300 ms before each
  tap and each new page (0.32 s a time, 70 times in ten cold visits of
  `app`), a third is the waits it measures, and a tenth the canary, 0.36 s
  a visit. On `slow4g` half is the waits it measures and two fifths the
  quiet, which takes 0.3 to 0.6 s there. A browser starts once a job, in
  0.1 to 0.5 s.
- On `slow4g` the jobs add up to 746 s, 93 s over eight browsers at best.
  They take longer because the longest, the warm visits of `app` and of
  both `firstRun`s, don't all start first. Starting the longest first would
  save about 20 s and isn't done: it changes which jobs run beside which,
  and a busy Mac can't show that the times stay where they were.
- As a `slow4g` run starts, eight links ask the stub for the 45 files of
  `/app/` in the same moment, probably more connections than its queue
  takes (128, `kern.ipc.somaxconn`). Some are reset, the link answers 502,
  and four or five first visits are taken again (in both runs).

**The apps' runners**, from their code:

- **Android**, 50 to 55 minutes: twenty jobs (ten units, two profiles),
  each of which installs the app again and compiles it, and most sign in
  through the screen, before the first run. A tap is the link quiet for
  300 ms, a `simlock adb` call to set the location and an `agent-device`
  one to press. `widget` waits for an alarm set 17 to 24 s ahead, twice a
  run, which leaves time to open the app again and send it Home first.
- **iPhone**: a cold run is a new process, started by five calls to
  `simlock simctl` (0.2 s each at least, timed with `list devices`) and
  handed back to `agent-device` by two of its own. `openKnown` waits 70 s
  a run, 12 minutes a profile, for the fix to be that old: name the other
  groups with `--group` unless the change is about location at a launch.
- **Mac**, about half an hour: 120 visits a profile, each a new process.
  Before each tap the link is quiet for 300 ms and the runner waits 300 ms
  more (`SETTLE_MS`), 15 times in a visit of `app`. Without `--bin` it
  builds the bench app first.

Before shortening one of these waits, time the job with a device in hand
and show the paths' times didn't move.

## The link

`scripts/perf/link.mjs` stands between a client and the stub, and every
client goes through it:

```bash
node scripts/perf/link.mjs --profile slow4g --listen 8802 --target 127.0.0.1:8801 --log build/perf/link.jsonl
```

| Profile | Round trip | Down | Up | Why |
| --- | --- | --- | --- | --- |
| `wifi` | 20 ms | 30 Mbit/s | 15 Mbit/s | campus Wi-Fi on a good day |
| `slow4g` | 150 ms | 1.6 Mbit/s | 750 kbit/s | Lighthouse's Slow 4G: a student at a bus stop |

- Each direction is delayed by half the round trip, and its bandwidth is
  shared by all the connections of one link.
- A new connection pays for its handshake. Without `--tls` it speaks plain
  HTTP/1.1 and holds the first byte for 2 round trips, standing in for TCP
  and TLS 1.3 (the apps, curl). With `--tls` it holds 1 round trip for TCP,
  and the real TLS handshake and HTTP/2 run over the slow link (browsers, as
  production is HTTP/2 or 3).
- A handshake holds up its own connection only. What a new connection has to
  send takes its place in the shared bandwidth when the hold ends, not when it
  was handed over, so a connection already in use sends past it at full speed.
  A client that opens a connection while it uses another (Chromium opens two
  spare ones when the first handshake takes about 300 ms) waits no longer for
  its replies.
- It also does what Cloudflare's edge does and the stub does not: compresses
  what [Cloudflare compresses](https://developers.cloudflare.com/speed/optimization/content/compression/)
  (zstd, else Brotli, else gzip, by `Accept-Encoding`), gives static files an
  `ETag`, the `Cache-Control` from `apps/web/public/_headers` or the default,
  and answers 304. HTML has no `ETag` and is sent whole every time: measured
  in production, `/`, `/app/`, `/account/` and `/privacy/` arrive without
  one, as Web Analytics changes them on the way. A page that carries the
  visit counter itself (`WEB_ANALYTICS_TOKEN` given to the stub, ADR 0037)
  keeps the Worker's `ETag` and its 304s. `--raw` turns all of this off.
- Replies on one HTTP/2 connection take turns, one frame (16 kB, HTTP/2's
  default) at a time, and nothing waits in a buffer behind the frame being
  sent. So a small reply beside a big one costs its own time plus what is
  left of one frame: up to 82 ms on `slow4g` and 4.4 ms on `wifi`, half that
  on average. They share evenly: the browser's own priorities aren't
  followed, as Cloudflare's edge would.
- The target must be this machine (`127.0.0.1`, `[::1]` or `localhost`), so
  a typo can't measure a real server.
- The stub writes its own address into `/map/style.json` and redirects; the
  link replaces it with the address the client used, so nothing goes round it.
- With `--tls`, the first line printed has the certificate's `spki`. Pass it
  to Chromium as `--ignore-certificate-errors-spki-list=<spki>`.
  Playwright's `ignoreHTTPSErrors` alone isn't enough: Chromium then neither
  registers a service worker nor caches as it would for a good certificate.

- `--real-dates` gives each reply a client may keep the time of this Mac in
  `Date`, as Cloudflare's edge does, instead of the stub's. Without it, a
  client whose stub runs at a fixed date thinks what it kept is months old
  and asks again. The Mac runner turns it on. Android and the web app read the
  clock from every reply, so there it would undo the fixed date.

Not modelled: DNS, packet loss, TCP slow start, HTTP/3, the phone's radio
waking up.

**The log** has a JSON line per event: `connect` and `disconnect` (with how
many requests the connection carried), `request` (`connection`, `reused`,
`method`, `path`, `status`, `requestBytes`, `responseBytes`, `bodyBytes`
before compression, `ttfbMs`, `durationMs`, `aborted`: the
client gave up before the whole reply was sent), and `mark`. Times
start when the whole request has reached the link, so what the client sees is
about a round trip more.

**Runs.** `--control <port or socket path>` opens an unshaped control
server. `POST /mark?run=<name>` labels everything after it and answers with
the counts since the last mark (`connections`, `requests`, `upBytes`,
`downBytes`, on the wire and TLS included, `open`, the requests in flight, and
`failed`, the `status` and `path` of each reply of 400 or more). `GET /counts` reads them without a mark, and `POST /drop` closes
every connection, so that the next request pays a handshake again. Or start
one link per run.

## Stalls

Now and then this Mac holds up every new connection to `127.0.0.1` and
`::1`, mostly for 2 to 8 s. The cause isn't known. It comes in bursts, and
more of them the more new connections the Mac opens: up to one every 13 s
with 25 or more a second, and none in 90 s with 5. A run that opens a
connection in a burst gains those seconds, and they aren't the client's.

`scripts/perf/canary.mjs` watches for them. While a runner works, it opens a
connection of its own every 250 ms, and one not answered in 100 ms is a
stall. That is often enough, as a burst lasts seconds, and rare enough not
to bring one on. IPv4 alone will do: `::1` stalls at the same moments.

`takeRuns()` in `scripts/perf/runs.mjs` takes a sample with it. The runner
gives it a `visit`, which measures one or more paths once and returns
`{ id, temp, from, to, … }` for each (`spans` for a sum of several waits),
in `Date.now()` time:

```js
const canary = await startCanary();
const { parts, why } = await takeRuns({ runs: 10, visit, canary });
const { whole, lost } = wholePaths(parts, 10);
canary.stop();
```

- A path whose time overlaps a stall, give or take 250 ms, is thrown away
  and taken again; the other paths of that visit count. The next visit
  starts once connections are answered again.
- `retaken` in a result is how many of its runs were thrown away for a
  stall, and `retried` how many visits failed (the app crashed, a wait never
  ended) and were made again. Neither is among `runs`. A visit that fails
  during a stall is a retake, and only for the paths still short of runs
  then: a path that already had them all isn't charged for it.
- A path gives up after 3 stalled runs for each one asked for (at least 10),
  after 3 failed visits in a row, or when 3 visits in a row come back
  without it. It is then printed as `NOT MEASURED` with the reason, the
  exit status is 1, and the other paths are still written. A path with
  fewer runs than asked for is never written.
- The times a visit returns must be `Date.now()` on this Mac, within the
  canary's life. A span on another clock (a phone's, `performance.now()`)
  or with no times can't be checked against a stall, so `takeRuns()` throws
  a `RangeError` instead of passing it as clean: turn a device's time into
  the Mac's before returning it.
- How long a connection waited, and how long ago the last stall ended, the
  canary reads from `performance.now()`, which the Mac setting its clock
  can't move. Only where a stall lies comes from `Date.now()`, so that it
  can be set beside a run's times.
- A canary that can't connect at all can't vouch for a run either: that
  time counts as a stall, and the reason printed says the canary couldn't
  connect. If connections stay stalled for two minutes the runner stops
  waiting, keeps what it has and says so.
- `takeRuns()` hands `save` what it has after every visit. Given back as
  `kept`, a later call goes on from there: a run split over two device
  leases. A visit that throws `StopTaking` ends it at once, with nothing
  lost: the visits that failed or stalled since the last good one are
  counted too. Kept runs asked for again with fewer `runs` give the first
  that many.

A visit that finds a path can't be measured, and has the others, gives that
path as `{ id, temp, why }`: it is given up there, and the rest go on.

Failed visits are counted together unless the runner says which path failed. To
have each path counted by itself, throw an error with `failedPath` set to its name
(`Object.assign(new Error(why), { failedPath: 'P8 cold' })`), the same name each time.
Then the visits stop at the third failure of one path, not at three failures of
different ones. A visit that comes back sets every count to 0, and errors with no
`failedPath` keep a count of their own: three in a row stop the visits. `takeRuns()`
can't tell what else was measured, so either way it stops them all. To lose only the
path, the runner counts too, and at the third failure returns it with `why`
instead of throwing, as `Steps` in `web-runs.mjs` does.

`api.mjs` (its runs through the link), `mac.mjs`, `web.mjs`, `android.mjs` and `ios.mjs` do this. So as not to
bring a burst on, a runner opens no local connection a real client wouldn't:
the link keeps its connections to the stub, and the runner's own requests
share one.

## Results

`scripts/perf/results.mjs` holds the schema and the maths. Make each result
with `makeResult()`, which works out `median` and `p90` (nearest rank) and
refuses one with a field missing, fewer than 10 runs, or a run that isn't a
number above 0 (one that was never measured), and save them with
`writeResults(dir, name, results)`: one file per run of a client, holding a
list.

| Field | |
| --- | --- |
| `client` | `web`, `android`, `ios`, `mac`, `api` |
| `path` | `{ id, name }`, the ids below |
| `profile` | `wifi`, `slow4g`, or `none` with no link |
| `temp` | `cold` or `warm` |
| `runs` | ms to the microsecond, in the order taken, 10 or more, each above 0 |
| `median`, `p90` | ms |
| `requests`, `bytes` | per run, from the link, when the end condition was met |
| `commit`, `date`, `where` | `+edits` after the commit when the tree was dirty; `where` is e.g. `stub+link` |
| `notes` | free text |
| `retaken`, `retried` | left out, or how many runs were taken again: "Stalls" above |

A runner may add its own fields. The web's: `lcp`, `cls`, `totalBlockingMs`
(long tasks over 50 ms, in the last page of the path), P1's `waits` and
`appMs`: `{ runs, median, p90 }`, what the app's own mark said for the same
wait in the same runs, where it has one
(Timing marks, under [The web app](internals.md#the-web-app)), and `clock`, the
time the stub and the page started at.

## The paths

An app runner uses the same id for the same wait, and writes its own start
and end condition in its section below.

### Web

A Pixel 7 screen in headless Chromium, location allowed and at PGP for the
signed-in paths. A tap's time is its `click` event; the end is the first
animation frame in which the condition holds and the content can be read: at
half its opacity or more, every fade around it included. Before each tap the
link has been quiet for 300 ms, as if the user had read the screen first.

**The app's own marks end earlier where content fades in.** They end on the frame
the content is put on the page, where its fade starts; the runner waits for half
its opacity. So `appMs` is shorter than the path, always by about as much: 48 ms
for Now (P4.now) and for setup's first screen (P2), 67 ms for the "Saved" toast P6 used to end on, and 11
to 14 ms for Settings and Nearby, warm on wifi (P4.settings, P4.nearby). For the
launches, the map and Stops the two agree within about 2 ms. Timings sent by real
visitors are the app's marks: add the difference before setting one beside a path
here.

It is always 10:00 in Singapore on a teaching Wednesday when a profile's runs
start, with the stub's class at 10:50. So the card is the same at 03:00 and at
15:00. The day is the next such Wednesday after today in
`apps/api/data/calendar.json` (`teachingWednesday()`): weeks 1 to 13 of semester
1 or 2, no public holiday. Its answers hardly depend on which one it is: on 13
and 20 January and 14 April 2027 the card, the day, Nearby, the profile and the
counts of buses were the same but for the date, and only where the fake buses
stood differed (P5b's bytes). The stub starts there (`STUB_NOW`), and
`shiftClock` moves the page's `Date` and its location fixes' times to match,
and the link moves the service worker's (`--worker-clock`), which no page script
reaches: the app compares when a reply was kept with the date on it.
Playwright's own clock isn't used, because it replaces `performance.now()`,
timers and animation frames too. The day has to be still to come: replies carry
the stub's date, and a browser counts a file dated months ago as old and asks
for it again. With no such day left, the runner stops and says to fetch the
calendar. `--real-dates` with a past day gives the same times and requests, but
it moves the app's own clock from that day to today after a few replies (seen on
23 December 2026: from 7 October).

The map paths run one browser at a time, after the rest: four at once made them
10 to 23% slower on wifi.

**Cold** is a new browser context: nothing cached, no service worker. Tabs
and later taps are then the first of that visit, after the service worker has
finished installing. **Warm** is a returning visit: the same context, visited
twice before, service worker and caches kept, on a new page and a new
connection.

| Id | From | Until |
| --- | --- | --- |
| P1 | the sum of the waits of a first visit: opening `/app/`, P2, and the taps on Get started, Continue ×2 and Go to my account, with nothing typed or chosen | each next step's button drawn; the last until `.app-card` shows a card that isn't the skeleton |
| P2 | tapping "Use terminus in this browser only" | `Welcome` and its button drawn |
| P3 | opening `/app/`, signed in | a card, kept or fresh, not the skeleton nor one marked old |
| P3.old | opening `/app/`, signed in, the kept card made 20 minutes older | a card, the old one or a fresh one |
| P3b.old | the same | as P3b |
| P3b | opening `/app/`, signed in | a card from a live answer: "Updated hh:mm" under it, and no line above it saying that an older update is shown |
| P4.now | tapping Now, from another tab | the card |
| P4.nearby | tapping Nearby | "Updated hh:mm" under the stops |
| P4.stops | tapping Stops | a number of buses out beside a service |
| P4.settings | tapping Settings | the rows, not the skeleton |
| P5 | tapping Map | the first frame drawing over 1,000 indices: the route lines (the bare background draws 24) |
| P5b | tapping a service's pill, streets drawn | "3 buses on D2" |
| P5c | tapping Map | the first frame drawing over 10,000 indices: the streets (about 65,000) |
| P5.ahead, P5c.ahead | tapping Map for the first time, 11 s after a launch, the browser saying it is on Wi-Fi (`map.ahead`) | as P5 and P5c |
| P6 | switching "Allow for packed buses" | the server's answer (until December 2026, the "Saved" toast) |
| P8 | tapping the KR MRT favourite | its card, from a live answer as in P3b |
| P10 | opening `/` | its largest paint |
| P1.nofix | as P1 | as P1 |
| P3b.nofix | as P3b | as P3b |
| P4.nearby.nofix | tapping Nearby | "Updated hh:mm" under the stops, or words in their place |
| P4.now.nofix | tapping Now, from Nearby | the card |

- In P1 and P2, warm is someone signed out who has been here before.
- P6 is a switch, which every client saves at the tap. At 3.12.2 the apps
  waited 400 ms for more changes first, and the baseline's P6 includes it.
- `map.ahead` isn't in a run unless asked for: it waits 11 s before each tap.
- P8: the web has no button that starts a trip. The server follows one by
  itself, so planning a trip is the nearest a tap comes.
- `.nofix`: location is allowed, but no fix ever comes, as on a phone whose GPS
  is cold. The runner grants the permission and sets no position, which leaves
  `getCurrentPosition` pending until the app's own 8 s limit and
  `watchPosition` for good. Setting no position through the browser's debugger
  won't do: it fails at once.
- P5b taps D2, A1, K and R1 in turn, by the run's number, so every profile and
  temperature has the same mix.
- P5 and P5c, cold: `bytes` holds what had come by the end of the path. The
  service worker downloads the whole map file (3.4 MB) after the map has drawn,
  so P5b, cold, can share the link with it.
- A path fails when its page throws, answers other than 200 or 304, paints
  nothing or never reaches its end. What follows it on the same page isn't
  tried. `NOT MEASURED` comes with the reason ("Stalls" above).
- It fails too when any of the site's own files or answers is 400 or more
  during it, the service worker's requests included. Only 401 from `/api/me`
  and `/api/me/*` in P1 and P2 is expected: nobody is signed in yet, and warm, the
  kept app asks for its card before it goes to the sign-in page. This is read from the
  link, as Playwright has no `response` event for a stylesheet that was refused
  (seen on 23 December 2026).
- A visit is one pass through a group's paths. One that fails is taken again in
  a new browser, so a crash costs nothing but time. A path that fails three times with no visit finished in
  between is given up, with those after it on its page. Warm, a new browser first
  makes its two visits again; those finish no count, as a path may fail only warm.
- A stall anywhere in a visit to the map takes all three of its paths again, so
  that P5b keeps its mix of services.

### API

Each route's id is its method and path. `none` is the Worker's own time in
process: `cold` with the edge cache and the feed gates emptied before each
run, `warm` with them as the run before left them. These are fractions of a
millisecond, less than what else the Mac is doing adds, so each of the 60
runs is the quickest of 10 in a row, and the runs go round all the routes in
turn. macOS can also move the runner to a slower core, where everything takes
about twice as long: a fixed piece of work timed around each run shows it,
and the run is taken again until the processor is at full speed, or the
runner gives up and saves nothing. That work's time is in each result as
`yardstickMs`: compare a pair only when theirs are within a few per cent.
Even so, a route can differ by a fifth between two identical runs, so a
change under a quarter shows nothing. Through the link, `cold`
is a new connection for each run and `warm` one kept connection. The runner
prints the routes in the spec that it has no case for.

The stub's clock starts at 10:00 on Wednesday 7 October 2026, in term
(`WEDNESDAY_10AM_IN_TERM` in `stack.mjs`), so the answers don't depend on
when it is run. It runs on from there, and each reset
before a `cold` run puts it back.

### Android

`scripts/perf/android.mjs` drives the real app on an emulator, with the stub
and the link on the Mac. The app times itself (`Waits.kt`, how it works in
[internals.md](internals.md#the-android-app)) and logs a line per wait, which
the runner reads:

```
perf tab_switch 151 cold Nearby
```

**The benchmark build** is the stable debug app made like a release: R8 and
resource shrinking on, not debuggable (a debuggable app runs its code
slower), signed with the debug key. The stub's address is the only server it
knows, the developer menu included, and Gradle refuses to build it for
anything but `http://localhost:<port>`. A release build has no `perf` lines;
a plain debug build has them, but its times mean little.

It also holds the commit it was built from (`+edits` when the tree was
dirty) and logs it as it starts: `perf build 5cf38910`. A result's `commit`
is that one, whatever the checkout has moved to since, so build again after
each commit. The runner refuses an APK without it before touching the
device.

```bash
cd apps/android
./gradlew :app:assembleStableDebug -Pbenchmark -PapiBase=http://localhost:8787
```

**On a leased emulator**, from a wiped device:

1. `pnpm install`, `apps/android/local.properties`, the street map in
   `dev/map/`, and the build above.
2. `device_open` a `Pixel 9` from the Simlock host (the `emulators` skill).
   Note the `agent-device` command it returns and the serial
   (`simlock adb devices`).
3. From the root of the worktree:

   ```bash
   node scripts/perf/android.mjs --agent-device <command> --serial <emulator-NNNN> --port 8840
   ```

`device_open` also names the one folder `agent-device` installs from. When
that isn't this checkout's root, pass it as `--install-from`.

It uses `--port` for the stub and the one after it for the link, and does
the rest itself: maps the device's 8787 and the stub's own port to the link
before the app is installed, installs, grants permissions, sets the location
providers, compiles, signs in and places the widget. Pass `--port` whenever
another runner is going: without it, it takes 8840 and 8841.

A full run takes 50 to 55 minutes, so it may not fit a 60-minute lease.
The runner stops by itself after `--minutes` (55) with exit code 3; run
the same command on the next lease and it goes on from the runs it had,
as long as the APK is the same file. Given another, even one built from
the same commit with other edits, it refuses: `--again` measures anew,
`--out` puts the results elsewhere.
The runner copies the APK to `measured.apk` in `--out` as it starts, and
installs and names that copy, so a build made during a run changes nothing
until the next one.
`--unit` and `--profile`, repeatable, take a part of it. A unit that can't be
set up or a path that can't be finished is printed as `NOT MEASURED`, the
rest go on, and the exit status is 1; the same command tries only those
again. A unit reinstalls the app, so units don't affect each other:

| Unit | Paths |
| --- | --- |
| `start.verify` | `start.cold.verify`, `start.warm.verify`, P3, P3b |
| `start.speed-profile` | `start.cold.speed-profile`, `start.warm.speed-profile` |
| `start.old` | `P3.old`, `P3b.old` |
| `app` | P4, P6, P8 |
| `app.nofix` | `P3b.nofix`, `P4.nearby.nofix`, `P4.now.nofix`, `P4.now.fresh.nofix` |
| `map` | P5, P5b, P5c |
| `map.ahead` | `P5.ahead`, `P5c.ahead` |
| `firstRun` | P1, P2, `P2.frame`, `P5.first`, `P5c.first` |
| `firstRun.nofix` | `P1.nofix` |
| `widget` | P7 |

A wait starts at the tap reaching the app (or as below) and ends once the
frame showing the content has been drawn.

| Id | From | Until |
| --- | --- | --- |
| `start.cold.*` | Android starting the process | its own `Displayed` time: the app's first frame. `card` in the result is the saved card's frame, from the process starting |
| `start.warm.*` | the activity starting again, after Home | the app's next frame (Android logs no `Displayed` for it) |
| P1 | the sum of the waits of a first run: opening the app, P2, and the taps on I'll do this later ×2 and Start using terminus | each next step drawn; the last until the first card asked for after that tap |
| P2 | tapping Get started | the picker for where you live, with its places |
| `P2.frame` | tapping Get started | the first frame of the next screen, skeleton or not |
| P3 | opening the app, signed in | a card, saved or fresh |
| P3b | opening the app, signed in | a card asked for since |
| `P3.old` | opening the app, its kept card 20 minutes old | the old card (`launch_old_card`), or in a build without that mark the first card |
| `P3b.old` | the same | a card asked for since |
| P4.nearby, P4.stops, P4.settings, P4.now | tapping the tab | its content, saved or fresh: the stops, a number of buses out, the rows, the card |
| `P4.now.fresh`, `P4.nearby.nofix` | tapping the tab | an answer asked for since |
| P5 | tapping Map | the first frame that draws more than the background: the route lines |
| P5b | tapping a service's pill, streets drawn | the first map frame with one of that service's buses in it |
| P5c | tapping Map | the first whole frame with the street map in its style |
| P6 | switching "Allow for packed buses" | the server's answer ("Saved" on screen in the builds that said it; 3.12.2 also waited 400 ms for more changes) |
| P7 | the refresh alarm reaching the app | the widget's new content handed to the home screen |
| P8 | tapping the KR MRT favourite | its card, asked for since |

- **Cold** is a process that has just been killed and no connection open:
  the runner force-stops the app and drops the link's connections. For P4,
  P5, P6 and P8 it is the first time in that process, for P1 and P2 an app
  with its data cleared. For P7 the alarm itself starts the process
  (`am stop-app` ends it but keeps its alarms), timed from that start.
- **Warm** is the same process and its connections: the app opened again
  from the home screen, the tab's second visit, onboarding again after
  "Delete this account". The app says which one each wait was, and the
  runner refuses a cold launch that came warm. P4.now and `P4.now.fresh`
  are only ever warm: the launch has already shown that tab.
- P5 and P5c have the map's files on the phone already. `P5.first` and
  `P5c.first` are the first map ever on it, and download them.
  `P5.ahead` and `P5c.ahead` are the first map ever too, tapped once the app
  has fetched the files by itself, which a build without that never does.
- The phone's Wi-Fi is set to count as metered, so nothing is fetched ahead
  behind another path; `map.ahead` alone has it unmetered.
- A tab's times include the 90 ms before its fade in starts, when nothing of
  it can be seen yet.
- P8: there is no button that starts a trip; the server follows one by
  itself. The live notification isn't measured.
- **Location.** A path has a fix at PGP, set through Android's test
  providers before every tap. With `.nofix` the providers are on and never
  give one, so the app waits its 1.5 s and asks without.
- **Compile state.** `verify` is an app just installed: none of its code
  compiled ahead. `speed-profile` has the baseline profile in the APK
  compiled, as Play's installs do and others get when the phone is next
  idle. Only `start.*` has both; everything else is `verify`, the slower.
- **Connections.** The app keeps an idle connection, and the link never
  closes one (reused after 31 s idle in its log), so a warm path has no
  handshake however long the last pause was. Cloudflare does close them
  after a while, so some warm waits in production pay what a cold one does.
- `requests`, `connections` and `bytes` are read when the log line reaches
  the runner, up to about 100 ms after the frame, so a path that draws
  before its answer counts whatever had arrived by then.
- The device reaches the link over the Mac's loopback, so a stalled
  connection spoils a run: "Stalls" above. A wait is placed on the Mac's
  clock by when its log line arrived, less its length.
- A run in which the server refuses a request (400 or more), the app's own
  `/api/timings` and `/api/errors` apart, is taken again.
- Before each run the stub's clock goes back to 10:00 on Wednesday
  7 October 2026 and the account's class to 10:50, so every run of a path
  gets the same answers, at any hour. The app takes its clock from the
  replies, so the device keeps the real date; only the colour of its sky
  goes by the device's hour.

**The APK's size** is held by CI: after `:app:assembleStableRelease`,
`:app:checkStableReleaseSize` (and the beta's) reads the arm64 APK and fails
when it, its dex, its native libraries or its resources are past
`largestApkKb` in `app/build.gradle.kts`. It counts bytes as stored in the
APK, in units of 1,000. After an increase you mean, such as a new MapLibre,
raise the number and say why in the commit.

**What an emulator can say.** Requests, connections and the time spent
waiting for the network carry over. Time on the processor doesn't: this one
borrows a fast Mac's, so a start-up that takes 0.3 s here takes several
times that on a cheap phone, and `verify` against `speed-profile` shows
which way it goes, not how far. The GPU is the Mac's too: P5 and P5c say
what is asked for and in which order. Frames are 16.7 ms apart, so ignore a
difference smaller than one.

### iPhone

An iPhone 17 Pro simulator, driven by `agent-device`, with the times read
from the app's own log. On a Mac with [Simlock](agents/dev-stub.md) and T3's
device tools:

1. `pnpm install`, the street map in `dev/map/`, and
   `apps/ios/scripts/bench-build.sh` (two minutes from nothing). It builds
   `Debug`, since only a debug build obeys `TERMINUS_API_BASE`, compiled as a
   release is: `SWIFT_OPTIMIZATION_LEVEL=-O
   SWIFT_COMPILATION_MODE=wholemodule ENABLE_DEBUG_DYLIB=NO`. The runner
   refuses any other build. This one exits as it starts unless
   `TERMINUS_API_BASE` is a server on this Mac, so it can't reach
   terminus.run (`BenchServer`; a release has none of it). Build it again
   after each commit: the runner refuses one from another commit or edit.
2. `device_open` on `simlock:ios:iPhone 17 Pro`. It answers with an
   `agent-device` command and the one folder it installs from: the repo's
   root, where the runner runs it. When it names another folder (the
   thread started in another checkout), pass it as `--install-from`.
3. ```bash
   node scripts/perf/ios.mjs --agent-device <that command> --profile wifi
   node scripts/perf/ios.mjs --agent-device <that command> --profile slow4g
   ```
4. `device_close` with `shutdown: true`.

The runner sets a wiped simulator up by itself: the server in its launchd
before the app is installed, the app, the location permission, a widget on
the home screen. It launches the app once without timing it, since the first
launch after an install takes seconds more. It uninstalls the app when it
ends. `--stub-port` and `--link-port` move it from 8801 and 8802,
`--udid` names the simulator when more than one is running, and `--group` and `--temp` take a part:
`setup`, `open`, `openOld`, `openKnown`, `tabs` (P4, P6 and P8), `map`, `mapFirst`, `mapAhead`, `live`,
`widgets`, and `setup.nofix`, `open.nofix`, `tabs.nofix`.

A lease lasts 60 minutes and its end wipes the simulator, so each run is
kept in `ios-runs/<commit>-<build>/` as it ends. Run the same command with
the next lease and it carries on. Another commit or build starts again, as
does `--again`, since the commit is the server's too. A group that fails is
printed as `NOT MEASURED` with its reason, the others are measured and
written, and the exit status is 1. `--report` does the same from the runs
kept so far. Keep other builds off the Mac.

**Stalls** are watched for as in "Stalls" above. The simulator shares this
Mac's clock, so the app's own times are checked as they are.

**The clock.** Each group has a stub of its own, starting at 10:00 on
Wednesday 7 October 2026 as the API's does, with its clock and the class
50 minutes away (20 for `live`) put back before every run. The `open` groups
run on the real time instead: a relaunch reads its kept card by
the phone's own clock until the first answer comes, takes one from October
for an old one and doesn't show it. The class is still 50 minutes away, so
from 00:00 to 23:00 in Singapore the card is the same, and the runner refuses
to start those groups in the last hour of the day. Take a before and an
after of them in the same kind of week: term and vacation differ by a few
hundred bytes.

**Cold** is a new process with the link's connections dropped first; the
app's files are kept, unless the path says otherwise. For a tab, the map, a
save or a trip it's the first of that process, on whatever connections the
launch left open. **Warm** is the same process, later. The runner refuses a wait that came cold when warm was asked for, or
the reverse. For a launch, warm is
the app brought back from the home screen, timed from
`willEnterForeground`. For P1 and P2, warm is someone signing out and
starting again in the same process, so the list of homes is still in memory.

A tap's time is when the app hears it. An end is the second display-link
tick after the content was set: a frame that has it has been drawn.

| Id | From | Until |
| --- | --- | --- |
| start | `didFinishLaunching` | the first frame |
| P1 | the sum of the waits of a first run, on a cleared app: the launch (cold only), Get started, I'll do this later ×2 and Start using terminus, with nothing chosen | the welcome, the list of homes, each next step; the last until a card whose answer was asked for after setup's last save |
| P2 | tapping Get started | "Where do you live?" with its list of homes |
| P2.question | the same tap | "Where do you live?", with or without its list |
| P3 | `didFinishLaunching`, signed in | a card, kept or fresh |
| P3b | `didFinishLaunching`, signed in | a card whose answer was asked for since the launch |
| P3.old | as P3, the kept card 20 minutes old | the kept card marked old, or the fresh one if that comes first |
| P3b.old | as P3b, the kept card 20 minutes old | the same |
| P3b.known | as P3b, the last fix 70 s old and no new one to be had | the same |
| P4.nearby | tapping Nearby | the stops |
| P4.stops | tapping Stops, no stop pinned | a number of buses out beside a service |
| P4.settings | tapping Settings | the profile's settings; the app reads it behind the launch's card, so it's nearly always there |
| P4.now | tapping Now | the card |
| P5 | tapping Map, its files kept | MapLibre's first frame after the style loaded and the routes were added |
| P5c | tapping Map, its files kept | `mapViewDidFinishRenderingMap(fullyRendered: true)` on a style that reads the street map |
| P5.first, P5c.first | tapping Map as on a new phone: no street map, style, fonts, icons or compiled shaders kept | the same, all of it downloaded in between (3.4 MB) |
| P5.ahead, P5c.ahead | the same, once the app has fetched the street map and the style on its own | the same |
| P5b | tapping a service's pill | the first frame with one of its buses in it |
| P6 | tapping a walking pace | the server's answer (until December 2026, "Saved" drawn) |
| P6.shown | the same tap | the new pace shown: all the user sees of a save |
| P7 | the app asking WidgetKit to reload, its kept answer thrown away | the small Next bus widget's timeline handed over |
| P7.provider | WidgetKit asking the widget for a timeline | the same |
| P8 | tapping the KR MRT favourite | its card, asked for since the tap |
| P8.live | switching Live Activity on, a class due | ActivityKit taking the activity |

- `P1`, `P3b`, `P4.nearby` and `P4.now` are also taken with `.nofix` after
  the id: location allowed, and none to be had. Nearby waits up to 1.5 s for
  one; the card goes without. Everywhere else the last fix is seconds old, at PGP. Each run checks
  the app's own `location_wait` line, and is taken again if it was wrong.
- `openOld` makes the kept card old by changing two times in the app's kept
  answer (`next.json` in its group folder) between runs: when it was said and
  when it goes stale. `openKnown` clears the simulator's location after a
  launch and waits 70 s, so the app asks with a known place and looks for a
  new one; ten runs take a quarter of an hour. The simulator doesn't always
  keep its last place once the location is cleared: a run where the app had
  none is taken again, and the job is given up after three in a row ("the
  last fix was gone").
- **A cold launch without the automation.** `agent-device` turns
  accessibility and automation on, and both stay on. iOS then loads their
  bundles into each app that starts: a saved card came 0.80 s after `didFinishLaunching` instead of
  0.42 s, and 1.05 s when `agent-device` did the launching (2026-12-23, load
  25 to 38). So the runner turns the three settings off
  (`com.apple.Accessibility`) and launches with `simctl` before every cold
  launch, which gives the time from before it ever attached. Where taps
  follow, `agent-device` attaches again and reads the screen once before the
  first of them: otherwise its bundles load during that tap, which made P5
  343 ms instead of 130.
- **A tab's first visit without the automation.** Attached, `agent-device`
  still slows each tab's first drawing: Nearby 219 ms against 140, Stops 169
  against 150, Settings 148 against 128 (seven launches each way,
  2026-12-23). So cold P4 changes tab before it attaches, by a Darwin
  notification the bench build listens for (`tab-nearby`, `tab-buses`,
  `tab-settings`, `tab-now`), which does what the tab bar's own binding does.
  Warm visits, which it doesn't slow, are tapped. P6, P8 and the map's cold
  paths are tapped with it attached and weren't compared this way.
- P5b taps D2, A1, A2 and D1 in turn, by the run's number. D1's first bus is
  the slowest every time (468 ms on Wi-Fi where the others take 189 to 222),
  so P5b's p90 is D1, not a slow run. It's where the phone is, not the
  service: the map opens at the nearest stop (PGP here), D1 doesn't pass it,
  and its buses come into view only as the camera moves to its line. From
  COM3, which it passes, D1 takes 229 ms and D2 273 (slow 4G, medians of
  five; from PGP 434 and 259).
- **On a return the card's request leaves at `willEnterForeground`**, before
  the scene is active, so a warm P3b starts with it; a cold one still waits for
  the active scene. `OpeningTests` holds that and one request an opening,
  without a clock.
- **Two starts for a launch, never mixed.** `start`, `P3` and `P3b` start at
  `didFinishLaunching`, and leave out the system's own part of a launch.
  `start.process`, `P3.process` and `P3b.process` start at the process's
  start as the kernel has it. Compare each only with itself.
- At 3.12.2, P6 includes the 0.4 s the app waited for more changes before it
  saved. A tap is now saved at once.
- Before it taps a pace, the runner waits 0.7 s for the Settings pane to
  finish sliding in. The pane is drawn at once now, with no request for the
  runner to wait out, and a tap on a button that is still moving misses.
- P7 is a real widget on the home screen, run by WidgetKit. The runner puts
  the app in the background, tells it to reload (a Darwin notification only a
  debug build started with `TERMINUS_BENCH=1` listens for) and brings it
  forward, so the home screen is showing as it asks. Cold ends the widget's
  process first. It leaves out the drawing, which iOS does in its own
  process, and iOS's budget: with the app in front, a reload waits until the
  home screen shows. Buses near you and the larger sizes aren't measured.
- P8: as on the web, nothing on the iPhone starts a trip. The server follows
  one by itself, and the Live Activity starts with any answer in a trip.
- Requests, connections and bytes are those between a path's start and end.
  A request counts once it has all reached the link, its bytes once answered.
  `connections` is a field of its own: the app speaks plain HTTP/1.1 to the
  link, which charges two round trips for each, and opens more of them than
  it would over HTTP/2.
- `waits` splits P1, and `notes` has the Mac's load while the runs were taken.

A simulator runs the app on the Mac's processor and disk, far faster than a
phone's, and draws the map with the Mac's GPU. So the round trips, requests
and connections carry over to a phone and the milliseconds don't: on
`slow4g` most of a path is round trips, on `wifi` most is the Mac.

### Mac

```bash
node scripts/perf/mac.mjs                                         # build, then every path on both profiles
node scripts/perf/mac.mjs --stub 8860 --links 8861                # on other ports
node scripts/perf/mac.mjs --links 8802,8803,8804,8805             # four apps at once: quicker, and slower results
node scripts/perf/mac.mjs --profile slow4g --group map            # a part: app, relaunch, map, mapFirst, firstRun, pair
```

`--bin <folder>` takes a bench build already made, and `--runs` is as for the
others. One app runs at a time, and both profiles take about half an hour.
`--links` runs one per port given, but six at once nearly double what is
mostly processor time (P3 on wifi was 313 ms alone and 566 ms with six). The number is in each
result's `notes`: compare only results with the same one.

The stub's clock starts where the API's does, and each run begins with a
class 50 minutes away, so the card is the same one at any time of day.

**The bench build** runs beside an installed terminus without touching it
(how: "Timing marks" under The Mac app in [internals.md](internals.md)). It is the
app compiled with release optimisation and `DEBUG`, signed ad hoc, in a
bundle of its own per port (`sh.rcn.terminus.bench.<port>`). Its token, map
files and crash reports go in `build/perf/mac/state-<port>`. What macOS
keeps by bundle id (preferences, the HTTP cache, MapLibre's cache) goes
under that id in `~/Library`, and the runner deletes it after each job; the
graphics driver's compiled shaders stay until the end of the run. It
exits at once unless its server is on this Mac, refuses a redirect to any
other, and never asks for a permission, starts Sparkle or adds a login item.

**The screen.** The Mac must be awake and unlocked, as a hidden window draws
nothing; the runner keeps it awake. It never takes the keyboard or the
mouse: the app is driven over its standard input, and its windows are
nearly transparent and let clicks through. A bus appears in the menu bar for
each app running.

**Cold** is the first time in a new process, with the link's connections
dropped just before. **Warm** is the second time in that process. Files kept
from an earlier launch (the map, the HTTP cache) are there in both, except
in the `.first` paths. A path ends on the display's first refresh after the
view with the content was committed; the map's paths end when MapLibre says
the frame is rendered.

| Id | From | Until |
| --- | --- | --- |
| start.cold | process start, popover closed | the menu bar item shows an answer's text, a kept one's if it isn't old |
| P3 | process start, the popover opened as soon as the item exists | the popover shows a card |
| P3b | the same | today's list is under it |
| P3.fresh | the same | an answer that came since |
| P3.old | the same, the kept card made 20 minutes old | the old card (`launch_old_card`), or the first card when the fresh one came before the popover opened or the build keeps none |
| P3b.old | the same | an answer that came since |
| P3.popover | opening the popover, the app idle | a card, kept or fresh |
| P3.popover.fresh | the same | an answer that came after opening |
| P4.nearby, P4.now | choosing Nearby, or Next, in the popover | its stops, or its card, kept or fresh |
| P4.settings | opening the Settings window | the rows have the profile |
| P5 | opening the map window, its files on disk | the first frame with route lines in it |
| P5c | the same | everything rendered, streets included |
| P5.first, P5c.first | the same, with no map file or cache on disk | the same |
| P5.ahead, P5c.ahead | the same, the file and style fetched ahead on command (`map ahead`) | the same |
| P5b | choosing a service's pill | the first frame with one of its buses in it |
| P6 | switching "Allow for packed buses" | the server's answer ("Saved" at the window's foot in the builds that said it) |
| P8 | choosing the KR MRT favourite | its card, kept or fresh |
| P2 | "Use terminus without an email" | the popover's signed-in screen |
| P1 | the sum of a first run's waits: process start to the sign-in screen, and that tap | a card |
| P2.pair, P1.pair | the same with a pairing code, from the code's last character | the same |

- **Location.** The rows down to P3.popover.fresh, and P4.nearby cold, are
  taken three times. Plain is macOS not having asked yet, `.fix` is allowed
  with a location at once, and `.nofix` is allowed with none coming, which
  the app gives up on after 5 s. The bench build stands in for macOS's
  answer, so nothing is asked. A real fix falls between the two.
- **Feed calls** (rule 2). `node scripts/perf/mac-feeds.mjs --bin <folder>`
  counts what one build makes the stub ask NUS and LTA (`/__stub/feeds`) in
  eight cases, each on a stub of its own: a relaunch with a location at once
  (`fix`), with one 200 m away and a new one a second later (5 minutes old,
  so too rough to trust, `old`; 90 s old, `moved`), with the first after
  2.5 s (`late`), with none until the poll at 30 s (`found`), with none
  (`nofix`), Nearby with none, and five minutes of an open popover walking at
  1.3 m/s (`walk`). `next` and `day` are the latitudes those two were asked
  with, in order (how many, for the walk).
  Run it for two builds and compare. A case uses two ports of its own, so
  they all run at once; `--case` picks some.
- `aborted` and `connections` are extra fields: the requests cut off, and
  the connections opened, before the wait ended. `bytes` counts headers and
  bodies.
- On wifi, P4.nearby and P8 cold end at about 125 ms or about 525 ms, at
  random, though the answer arrives as fast each time. Why isn't known. Their
  median is whichever came more often: compare the runs.
- The popover fades in over 0.18 s. The paths end on its first frame.
- P5 and P5c warm show a window SwiftUI kept, so they are only the time to
  put it back on screen.
- P1 and P2 are cold only: a second first run needs signing out.
- No Mac equivalent: P4.stops (no Stops tab) and P10. P8 is choosing a
  place, as on the web: nothing on the Mac starts a trip.
- Not measured: signing in by email, which waits for a person; the Dock icon
  and focus a window brings; the click on the menu bar item itself, as the
  bench shows the popover in a panel of its own.
- This Mac is far faster than a student's, so processor time hardly shows
  and round trips do. On wifi most of P3, P5 and the warm paths is the
  processor, so those move with what else is running.

## What the numbers can say

They compare with each other: the same path before and after a change, on the
same Mac. Never quote one as what a phone does.

- The stub answers at once. In production each feed read waits for NUS, each
  D1 query and Durable Object call crosses a network, and a Worker may start
  cold. Its Worker time (Node, an in-memory D1) compares only with itself.
- The Mac's processor is far faster than a phone's, so time spent in
  JavaScript hardly shows. WebGL is the other way round: it runs in software
  here, so P5 and P5c cost more than on a phone.
- Location comes at once or, in `.nofix`, never; a real fix is in between.
- Network-bound paths repeat to within a few per cent. On wifi, what the
  processor does is most of P3, P5 and P5c, and those move by a fifth or
  more with what else the Mac is doing: compare medians taken back to back,
  and look at requests and bytes first, which hardly move.

## Baseline

terminus 3.12.2 with only the timing marks and the harness added, taken on 23 December 2026 on one Mac
(18 threads, the VPN off, one runner at a time) against the dev stub through the link. Ten runs a cell; no run
was retaken for a stall. The tables are `node scripts/perf/report.mjs <results folder>`.

A path that opens a connection while another is sending reads too slow here: that day the link queued what the
first was sending behind the new one's handshake. "Final" takes 3.12.2 again on the link as it is now, and
compares with that.

### Live, for scale

What the stub can't show, read from the beta and production on the same day (Worker time from `Server-Timing` and
the `request` rows, median unless marked; one throwaway account, deleted after):

| What | ms |
| --- | --- |
| Production `GET /api/me/next`, a day of real requests (24) | 421, p95 1,219 |
| Beta `GET /api/me` | 91 |
| Beta `GET /api/me/profile` / `PUT` | 92 / 168 |
| Beta `GET /api/me/choices` | 135 |
| Beta `GET /api/campus` | 46 |
| Beta `GET /api/arrivals`, the feed asked | 332, p90 1,130 |
| Beta `GET /api/buses`, the feed asked | 499, p90 679 |
| One D1 statement from the beta's Worker (its database was in Hong Kong) | 46 |
| One KV read that has lapsed from the nearby copy | 170 to 190 |
| An isolate's first call to a Durable Object | about 200 |
| NUS's feed, one call | 62 to 90 |

### Through the link

Median / p90 in ms, then requests and kB per run.

#### wifi, cold

| Path | web | android | ios | mac | api |
| --- | --- | --- | --- | --- | --- |
| DELETE /api/me |  |  |  |  | 64 / 65 (1 req, 1.0 kB) |
| DELETE /api/me/push |  |  |  |  | 64 / 64 (1 req, 0.8 kB) |
| GET /api/arrivals?stop=PGP |  |  |  |  | 65 / 66 (1 req, 1.5 kB) |
| GET /api/auth/config |  |  |  |  | 63 / 65 (1 req, 0.8 kB) |
| GET /api/buses?svc=D2 |  |  |  |  | 64 / 65 (1 req, 1.5 kB) |
| GET /api/campus |  |  |  |  | 68 / 68 (1 req, 16.8 kB) |
| GET /api/health |  |  |  |  | 64 / 65 (1 req, 1.1 kB) |
| GET /api/line?svc=D2&stop=PGP |  |  |  |  | 64 / 65 (1 req, 1.7 kB) |
| GET /api/lines |  |  |  |  | 64 / 65 (1 req, 1.0 kB) |
| GET /api/me |  |  |  |  | 64 / 65 (1 req, 1.0 kB) |
| GET /api/me/choices |  |  |  |  | 64 / 65 (1 req, 0.9 kB) |
| GET /api/me/day |  |  |  |  | 64 / 66 (1 req, 1.4 kB) |
| GET /api/me/devices |  |  |  |  | 64 / 65 (1 req, 1.0 kB) |
| GET /api/me/export |  |  |  |  | 64 / 64 (1 req, 1.6 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 64 / 66 (1 req, 1.9 kB) |
| GET /api/me/next |  |  |  |  | 65 / 66 (1 req, 2.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 65 / 67 (1 req, 2.4 kB) |
| GET /api/me/next?place=mrt |  |  |  |  | 64 / 65 (1 req, 2.1 kB) |
| GET /api/me/notice |  |  |  |  | 63 / 65 (1 req, 0.9 kB) |
| GET /api/me/profile |  |  |  |  | 64 / 64 (1 req, 1.3 kB) |
| GET /api/me/push/key |  |  |  |  | 64 / 65 (1 req, 1.0 kB) |
| GET /api/me/stops?codes=PGP,UTOWN |  |  |  |  | 64 / 66 (1 req, 2.1 kB) |
| GET /api/next?from=PGP&to=UTOWN |  |  |  |  | 65 / 66 (1 req, 1.4 kB) |
| GET /api/status.json |  |  |  |  | 64 / 64 (1 req, 1.1 kB) |
| GET /api/stops/pairs |  |  |  |  | 64 / 65 (1 req, 2.6 kB) |
| GET /api/trip?from=PGP&to=UTOWN |  |  |  |  | 64 / 66 (1 req, 1.4 kB) |
| GET /map/style.json |  |  |  |  | 64 / 65 (1 req, 4.6 kB) |
| P1 fresh install to first card | 1758 / 1767 (94 req, 221.3 kB) | 552 / 592 (8 req, 25.8 kB) | 1150 / 1195 (11 req, 29.6 kB) | 319 / 400 (3 req, 3.1 kB) |  |
| P1.nofix fresh install to first card, no location fix | 3270 / 3275 (126.5 req, 244.1 kB) | 2026 / 2062 (9 req, 27.6 kB) | 2692 / 2832 (9 req, 27.1 kB) |  |  |
| P1.pair first run with a pairing code, to the first card |  |  |  | 327 / 338 (4.5 req, 4.6 kB) |  |
| P2 start without an email | 230 / 232 (28 req, 22.6 kB) | 250 / 291 (6 req, 23.3 kB) | 287 / 300 (8 req, 24.9 kB) | 72 / 75 (2 req, 1.2 kB) |  |
| P2.frame start without an email, first frame of the next screen |  | 59 / 60 (2 req, 2.6 kB) |  |  |  |
| P2.pair pairing code to the next screen |  |  |  | 70 / 74 (2 req, 1.3 kB) |  |
| P2.question start without an email, to the first question |  |  | 196 / 234 (5 req, 5.2 kB) |  |  |
| P3 relaunch to a card on screen | 208 / 212 (42 req, 190.7 kB) | 141 / 149 (3 req, 5.3 kB) | 278 / 292 (0 req, 0.0 kB) | 245 / 263 (3 req, 5.2 kB) |  |
| P3.fix relaunch to a card in the popover, location at once |  |  |  | 277 / 324 (4 req, 6.4 kB) |  |
| P3.nofix relaunch to a card in the popover, no location in 5 s |  |  |  | 10406 / 10518 (3 req, 5.3 kB) |  |
| P3.popover open the popover to a card |  |  |  | 65 / 71 (0 req, 0.0 kB) |  |
| P3.popover.fix open the popover to a card, location at once |  |  |  | 68 / 69 (0 req, 0.0 kB) |  |
| P3.popover.fresh open the popover to a fresh card |  |  |  | 133 / 140 (1 req, 2.4 kB) |  |
| P3.popover.fresh.fix open the popover to a fresh card, location at once |  |  |  | 135 / 143 (1 req, 2.4 kB) |  |
| P3.popover.fresh.nofix open the popover to a fresh card, no location in 5 s |  |  |  | 5250 / 5363 (1 req, 2.4 kB) |  |
| P3.popover.nofix open the popover to a card, no location in 5 s |  |  |  | 59 / 62 (0 req, 0.0 kB) |  |
| P3.process relaunch to a card on screen, from process start |  |  | 554 / 565 (0 req, 0.0 kB) |  |  |
| P3b relaunch to a fresh card | 208 / 212 (42 req, 190.9 kB) | 238 / 256 (3 req, 5.3 kB) | 393 / 399 (6 req, 8.4 kB) | 303 / 311 (4 req, 7.7 kB) |  |
| P3b.fix relaunch to today's list, location at once |  |  |  | 302 / 325 (4 req, 7.7 kB) |  |
| P3b.nofix relaunch to a fresh card, no location fix | 1721 / 1785 (72 req, 211.1 kB) | 1681 / 1702 (3 req, 5.3 kB) | 1869 / 1897 (7 req, 9.4 kB) | 10419 / 10518 (3 req, 5.3 kB) |  |
| P3b.process relaunch to a fresh card, from process start |  |  | 671 / 676 (6 req, 8.4 kB) |  |  |
| P3b.process.nofix relaunch to a fresh card, from process start, no location fix |  |  | 2152 / 2171 (7 req, 9.4 kB) |  |  |
| P4.nearby open Nearby | 183 / 183 (1 req, 1.3 kB) | 167 / 183 (1 req, 2.1 kB) | 162 / 184 (2 req, 3.3 kB) | 122 / 138 (1 req, 2.0 kB) |  |
| P4.nearby.nofix open Nearby, no location fix | 8148 / 8149 (0 req, 0.0 kB) | 1601 / 1615 (1 req, 2.1 kB) | 1703 / 1782 (2 req, 3.4 kB) |  |  |
| P4.now back to Now | 183 / 183 (2 req, 2.5 kB) |  | 50 / 63 (1 req, 2.4 kB) | 24 / 27 (0 req, 0.0 kB) |  |
| P4.now.nofix back to Now, no location fix | 182 / 183 (0 req, 0.0 kB) |  | 78 / 86 (0 req, 0.0 kB) |  |  |
| P4.settings open Settings | 182 / 183 (3 req, 23.2 kB) | 151 / 161 (4 req, 5.2 kB) | 123 / 130 (2 req, 2.5 kB) | 260 / 265 (4 req, 4.5 kB) |  |
| P4.stops open Stops | 216 / 217 (4 req, 18.3 kB) | 151 / 168 (1 req, 1.3 kB) | 147 / 152 (2 req, 2.5 kB) |  |  |
| P5 map first frame (route lines) | 446 / 462 (12 req, 1121.8 kB) | 206 / 240 (0 req, 0.0 kB) | 114 / 114 (1 req, 1.4 kB) | 315 / 319 (0 req, 0.0 kB) |  |
| P5.first first map ever on this phone, first frame |  | 186 / 216 (5 req, 501.9 kB) | 372 / 380 (6 req, 84.4 kB) | 191 / 195 (2 req, 21.5 kB) |  |
| P5b pick a service to its live buses | 83 / 218 (1 req, 0.9 kB) | 188 / 219 (1 req, 1.7 kB) | 207 / 435 (1 req, 1.6 kB) | 100 / 105 (1 req, 1.6 kB) |  |
| P5c map streets drawn | 1700 / 1708 (14 req, 3927.2 kB) | 258 / 283 (0 req, 0.0 kB) | 180 / 181 (1 req, 1.4 kB) | 341 / 349 (0 req, 0.0 kB) |  |
| P5c.first first map ever on this phone, streets drawn |  | 1249 / 1301 (10 req, 3835.7 kB) | 1413 / 1430 (8 req, 3557.3 kB) | 1429 / 1436 (8 req, 3572.4 kB) |  |
| P6 save a profile change | 499 / 500 (1 req, 1.3 kB) | 430 / 431 (1 req, 2.2 kB) | 460 / 465 (1 req, 2.1 kB) | 511 / 522 (2 req, 3.5 kB) |  |
| P6.shown a profile change shown |  |  | 42 / 44 (0 req, 0.0 kB) |  |  |
| P7 refresh alarm to the widget redrawn |  | 97 / 98 (1 req, 2.7 kB) | 355 / 363 (2 req, 3.5 kB) |  |  |
| P7.provider widget reload, the provider's own time |  |  | 96 / 98 (2 req, 3.5 kB) |  |  |
| P8 plan a trip to a favourite | 51 / 52 (2 req, 2.1 kB) | 57 / 59 (1 req, 2.3 kB) | 66 / 83 (1 req, 2.1 kB) | 110 / 116 (1 req, 2.1 kB) |  |
| P8.live switch the Live Activity on |  |  | 36 / 37 (0 req, 0.0 kB) |  |  |
| P10 landing page largest paint | 172 / 176 (24 req, 235.4 kB) |  |  |  |  |
| POST /api/auth/anon |  |  |  |  | 64 / 65 (1 req, 0.8 kB) |
| POST /api/auth/anon/web |  |  |  |  | 64 / 64 (1 req, 0.9 kB) |
| POST /api/auth/login |  |  |  |  | 64 / 66 (1 req, 0.9 kB) |
| POST /api/me/import |  |  |  |  | 65 / 65 (1 req, 1.6 kB) |
| POST /api/me/pair-code |  |  |  |  | 63 / 64 (1 req, 0.9 kB) |
| POST /api/me/push |  |  |  |  | 64 / 65 (1 req, 0.9 kB) |
| POST /api/me/signal |  |  |  |  | 66 / 67 (1 req, 1.6 kB) |
| POST /api/me/step |  |  |  |  | 65 / 67 (1 req, 2.4 kB) |
| POST /api/pair |  |  |  |  | 64 / 65 (1 req, 0.9 kB) |
| POST /api/pair/check |  |  |  |  | 64 / 65 (1 req, 0.9 kB) |
| PUT /api/me/profile |  |  |  |  | 65 / 66 (1 req, 2.0 kB) |
| start launch to the first frame, from didFinishLaunching |  |  | 278 / 292 (0 req, 0.0 kB) |  |  |
| start.cold process start to the menu bar text |  |  |  | 190 / 301 (2 req, 3.8 kB) |  |
| start.cold.fix process start to the menu bar text, location at once |  |  |  | 215 / 222 (3 req, 4.1 kB) |  |
| start.cold.nofix process start to the menu bar text, no location in 5 s |  |  |  | 5275 / 5437 (2 req, 3.8 kB) |  |
| start.cold.speed-profile cold start, speed-profile |  | 145 / 190 (3 req, 5.3 kB) |  |  |  |
| start.cold.verify cold start, verify |  | 165 / 195 (3 req, 5.3 kB) |  |  |  |
| start.process launch to the first frame, from process start |  |  | 554 / 565 (0 req, 0.0 kB) |  |  |

#### wifi, warm

| Path | web | android | ios | mac | api |
| --- | --- | --- | --- | --- | --- |
| DELETE /api/me |  |  |  |  | 25 / 26 (1 req, 1.0 kB) |
| DELETE /api/me/push |  |  |  |  | 24 / 24 (1 req, 0.8 kB) |
| GET /api/arrivals?stop=PGP |  |  |  |  | 25 / 26 (1 req, 1.5 kB) |
| GET /api/auth/config |  |  |  |  | 24 / 25 (1 req, 0.8 kB) |
| GET /api/buses?svc=D2 |  |  |  |  | 24 / 25 (1 req, 1.5 kB) |
| GET /api/campus |  |  |  |  | 28 / 29 (1 req, 16.8 kB) |
| GET /api/health |  |  |  |  | 25 / 25 (1 req, 1.1 kB) |
| GET /api/line?svc=D2&stop=PGP |  |  |  |  | 25 / 25 (1 req, 1.7 kB) |
| GET /api/lines |  |  |  |  | 25 / 26 (1 req, 1.0 kB) |
| GET /api/me |  |  |  |  | 25 / 26 (1 req, 1.0 kB) |
| GET /api/me/choices |  |  |  |  | 24 / 25 (1 req, 0.9 kB) |
| GET /api/me/day |  |  |  |  | 25 / 26 (1 req, 1.4 kB) |
| GET /api/me/devices |  |  |  |  | 23 / 25 (1 req, 1.0 kB) |
| GET /api/me/export |  |  |  |  | 25 / 26 (1 req, 1.6 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 25 / 26 (1 req, 1.9 kB) |
| GET /api/me/next |  |  |  |  | 26 / 27 (1 req, 2.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 26 / 27 (1 req, 2.4 kB) |
| GET /api/me/next?place=mrt |  |  |  |  | 26 / 26 (1 req, 2.1 kB) |
| GET /api/me/notice |  |  |  |  | 23 / 26 (1 req, 0.9 kB) |
| GET /api/me/profile |  |  |  |  | 25 / 26 (1 req, 1.3 kB) |
| GET /api/me/push/key |  |  |  |  | 24 / 25 (1 req, 1.0 kB) |
| GET /api/me/stops?codes=PGP,UTOWN |  |  |  |  | 25 / 26 (1 req, 2.1 kB) |
| GET /api/next?from=PGP&to=UTOWN |  |  |  |  | 25 / 25 (1 req, 1.3 kB) |
| GET /api/status.json |  |  |  |  | 25 / 26 (1 req, 1.1 kB) |
| GET /api/stops/pairs |  |  |  |  | 24 / 25 (1 req, 2.6 kB) |
| GET /api/trip?from=PGP&to=UTOWN |  |  |  |  | 25 / 26 (1 req, 1.3 kB) |
| GET /map/style.json |  |  |  |  | 25 / 26 (1 req, 4.6 kB) |
| P1 fresh install to first card | 1642 / 1660 (124 req, 35.4 kB) | 244 / 251 (6 req, 8.0 kB) | 373 / 381 (10 req, 11.6 kB) |  |  |
| P1.nofix fresh install to first card, no location fix | 3143 / 3162 (121 req, 35.0 kB) | 1744 / 1761 (6 req, 8.7 kB) | 1893 / 1919 (7 req, 8.8 kB) |  |  |
| P2 start without an email | 215 / 222 (28 req, 7.2 kB) | 120 / 121 (5 req, 6.4 kB) | 93 / 98 (7 req, 7.0 kB) |  |  |
| P2.frame start without an email, first frame of the next screen |  | 53 / 55 (2 req, 1.7 kB) |  |  |  |
| P2.question start without an email, to the first question |  |  | 93 / 97 (7 req, 7.0 kB) |  |  |
| P3 relaunch to a card on screen | 157 / 160 (30 req, 11.7 kB) | 23 / 26 (1 req, 2.6 kB) | 60 / 68 (0 req, 0.0 kB) |  |  |
| P3.popover open the popover to a card |  |  |  | 26 / 28 (0 req, 0.0 kB) |  |
| P3.popover.fix open the popover to a card, location at once |  |  |  | 25 / 72 (0 req, 0.0 kB) |  |
| P3.popover.fresh open the popover to a fresh card |  |  |  | 54 / 59 (1 req, 2.4 kB) |  |
| P3.popover.fresh.fix open the popover to a fresh card, location at once |  |  |  | 57 / 97 (1 req, 2.4 kB) |  |
| P3.popover.fresh.nofix open the popover to a fresh card, no location in 5 s |  |  |  | 5161 / 5265 (1 req, 2.4 kB) |  |
| P3.popover.nofix open the popover to a card, no location in 5 s |  |  |  | 22 / 41 (0 req, 0.0 kB) |  |
| P3b relaunch to a fresh card | 191 / 192 (33 req, 14.5 kB) | 54 / 57 (1 req, 2.6 kB) | 358 / 361 (4 req, 5.8 kB) |  |  |
| P3b.nofix relaunch to a fresh card, no location fix | 1690 / 1692 (33 req, 14.7 kB) | 944 / 949 (1 req, 2.5 kB) | 1872 / 2206 (5 req, 6.8 kB) |  |  |
| P4.nearby open Nearby | 183 / 183 (1 req, 1.2 kB) | 150 / 152 (1 req, 2.1 kB) | 96 / 97 (1.5 req, 2.3 kB) | 29 / 33 (0.5 req, 0.2 kB) |  |
| P4.nearby.nofix open Nearby, no location fix | 8149 / 8149 (0 req, 0.0 kB) | 1577 / 1600 (1 req, 2.1 kB) | 103 / 780 (2 req, 3.8 kB) |  |  |
| P4.now back to Now | 182 / 183 (3 req, 2.8 kB) | 152 / 152 (1 req, 2.6 kB) | 64 / 67 (1 req, 2.4 kB) | 23 / 29 (0.5 req, 0.2 kB) |  |
| P4.now.fresh back to Now, a fresh card |  | 152 / 152 (1 req, 2.6 kB) |  |  |  |
| P4.now.fresh.nofix back to Now, a fresh card, no location fix |  | 1560 / 1566 (1 req, 2.5 kB) |  |  |  |
| P4.now.nofix back to Now, no location fix | 182 / 183 (0 req, 0.0 kB) | 161 / 186 (0 req, 0.0 kB) | 97 / 98 (0 req, 0.0 kB) |  |  |
| P4.settings open Settings | 183 / 183 (6 req, 1.4 kB) | 150 / 168 (4 req, 5.2 kB) | 63 / 63 (2 req, 2.5 kB) | 28 / 30 (0 req, 0.0 kB) |  |
| P4.stops open Stops | 183 / 184 (2 req, 0.9 kB) | 152 / 167 (0 req, 0.0 kB) | 96 / 97 (1 req, 1.4 kB) |  |  |
| P5 map first frame (route lines) | 414 / 417 (2 req, 0.6 kB) | 161 / 169 (0 req, 0.0 kB) | 47 / 48 (2 req, 1.5 kB) | 39 / 43 (0 req, 0.0 kB) |  |
| P5b pick a service to its live buses | 158 / 284 (1 req, 1.2 kB) | 159 / 199 (1 req, 1.6 kB) | 110 / 223 (1 req, 1.6 kB) | 50 / 52 (1 req, 1.5 kB) |  |
| P5c map streets drawn | 1010 / 1028 (2 req, 0.6 kB) | 234 / 290 (0 req, 0.0 kB) | 47 / 48 (2 req, 1.5 kB) | 39 / 43 (0 req, 0.0 kB) |  |
| P6 save a profile change | 499 / 499 (1 req, 1.4 kB) | 429 / 431 (1 req, 2.2 kB) | 454 / 464 (1 req, 2.1 kB) | 468 / 483 (2 req, 3.5 kB) |  |
| P6.shown a profile change shown |  |  | 43 / 47 (0 req, 0.0 kB) |  |  |
| P7 refresh alarm to the widget redrawn |  | 39 / 40 (1 req, 2.4 kB) | 54 / 56 (1 req, 2.4 kB) |  |  |
| P7.provider widget reload, the provider's own time |  |  | 35 / 36 (1 req, 2.4 kB) |  |  |
| P8 plan a trip to a favourite | 49 / 50 (2 req, 2.2 kB) | 51 / 52 (1 req, 2.3 kB) | 66 / 67 (1 req, 2.1 kB) | 34 / 41 (1 req, 2.0 kB) |  |
| P8.live switch the Live Activity on |  |  | 10 / 11 (0 req, 0.0 kB) |  |  |
| P10 landing page largest paint | 132 / 132 (19 req, 19.4 kB) |  |  |  |  |
| POST /api/auth/anon |  |  |  |  | 25 / 26 (1 req, 0.8 kB) |
| POST /api/auth/anon/web |  |  |  |  | 24 / 25 (1 req, 0.9 kB) |
| POST /api/auth/login |  |  |  |  | 26 / 26 (1 req, 0.9 kB) |
| POST /api/me/import |  |  |  |  | 25 / 26 (1 req, 1.6 kB) |
| POST /api/me/pair-code |  |  |  |  | 24 / 24 (1 req, 0.9 kB) |
| POST /api/me/push |  |  |  |  | 24 / 25 (1 req, 0.9 kB) |
| POST /api/me/signal |  |  |  |  | 25 / 27 (1 req, 1.6 kB) |
| POST /api/me/step |  |  |  |  | 26 / 27 (1 req, 2.4 kB) |
| POST /api/pair |  |  |  |  | 24 / 25 (1 req, 0.9 kB) |
| POST /api/pair/check |  |  |  |  | 24 / 25 (1 req, 0.9 kB) |
| PUT /api/me/profile |  |  |  |  | 25 / 26 (1 req, 2.0 kB) |
| start launch to the first frame, from didFinishLaunching |  |  | 59 / 68 (0 req, 0.0 kB) |  |  |
| start.warm.speed-profile warm start, speed-profile |  | 16 / 25 (1 req, 2.6 kB) |  |  |  |
| start.warm.verify warm start, verify |  | 23 / 26 (1 req, 2.6 kB) |  |  |  |

#### slow4g, cold

| Path | web | android | ios | mac | api |
| --- | --- | --- | --- | --- | --- |
| DELETE /api/me |  |  |  |  | 459 / 460 (1 req, 1.0 kB) |
| DELETE /api/me/push |  |  |  |  | 459 / 460 (1 req, 0.8 kB) |
| GET /api/arrivals?stop=PGP |  |  |  |  | 461 / 462 (1 req, 1.5 kB) |
| GET /api/auth/config |  |  |  |  | 458 / 459 (1 req, 0.8 kB) |
| GET /api/buses?svc=D2 |  |  |  |  | 462 / 463 (1 req, 1.5 kB) |
| GET /api/campus |  |  |  |  | 539 / 540 (1 req, 16.8 kB) |
| GET /api/health |  |  |  |  | 459 / 460 (1 req, 1.1 kB) |
| GET /api/line?svc=D2&stop=PGP |  |  |  |  | 463 / 464 (1 req, 1.6 kB) |
| GET /api/lines |  |  |  |  | 460 / 462 (1 req, 1.1 kB) |
| GET /api/me |  |  |  |  | 460 / 461 (1 req, 1.0 kB) |
| GET /api/me/choices |  |  |  |  | 459 / 459 (1 req, 0.9 kB) |
| GET /api/me/day |  |  |  |  | 461 / 462 (1 req, 1.4 kB) |
| GET /api/me/devices |  |  |  |  | 459 / 460 (1 req, 1.0 kB) |
| GET /api/me/export |  |  |  |  | 463 / 464 (1 req, 1.7 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 464 / 465 (1 req, 1.9 kB) |
| GET /api/me/next |  |  |  |  | 467 / 469 (1 req, 2.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 468 / 469 (1 req, 2.4 kB) |
| GET /api/me/next?place=mrt |  |  |  |  | 465 / 466 (1 req, 2.1 kB) |
| GET /api/me/notice |  |  |  |  | 459 / 459 (1 req, 0.9 kB) |
| GET /api/me/profile |  |  |  |  | 461 / 463 (1 req, 1.3 kB) |
| GET /api/me/push/key |  |  |  |  | 459 / 460 (1 req, 1.0 kB) |
| GET /api/me/stops?codes=PGP,UTOWN |  |  |  |  | 465 / 466 (1 req, 2.1 kB) |
| GET /api/next?from=PGP&to=UTOWN |  |  |  |  | 461 / 462 (1 req, 1.4 kB) |
| GET /api/status.json |  |  |  |  | 459 / 460 (1 req, 1.1 kB) |
| GET /api/stops/pairs |  |  |  |  | 467 / 468 (1 req, 2.6 kB) |
| GET /api/trip?from=PGP&to=UTOWN |  |  |  |  | 461 / 463 (1 req, 1.4 kB) |
| GET /map/style.json |  |  |  |  | 477 / 478 (1 req, 4.6 kB) |
| P1 fresh install to first card | 4803 / 4814 (91 req, 220.2 kB) | 1522 / 1542 (7 req, 25.2 kB) | 2356 / 2439 (11 req, 29.6 kB) | 579 / 596 (2 req, 2.4 kB) |  |
| P1.nofix fresh install to first card, no location fix | 6281 / 6294 (119 req, 239.2 kB) | 2714 / 2741 (6 req, 24.2 kB) | 4028 / 4064 (9 req, 27.1 kB) |  |  |
| P1.pair first run with a pairing code, to the first card |  |  |  | 612 / 647 (2 req, 3.4 kB) |  |
| P2 start without an email | 960 / 974 (28 req, 22.7 kB) | 1110 / 1139 (6 req, 23.3 kB) | 1163 / 1300 (8 req, 24.9 kB) | 206 / 209 (1 req, 0.9 kB) |  |
| P2.frame start without an email, first frame of the next screen |  | 193 / 199 (1 req, 1.7 kB) |  |  |  |
| P2.pair pairing code to the next screen |  |  |  | 201 / 204 (1 req, 1.0 kB) |  |
| P2.question start without an email, to the first question |  |  | 747 / 1035 (2 req, 2.1 kB) |  |  |
| P3 relaunch to a card on screen | 1649 / 1658 (39 req, 189.7 kB) | 148 / 162 (0 req, 0.7 kB) | 276 / 291 (0 req, 0.0 kB) | 716 / 730 (4 req, 5.1 kB) |  |
| P3.fix relaunch to a card in the popover, location at once |  |  |  | 712 / 740 (4 req, 5.1 kB) |  |
| P3.nofix relaunch to a card in the popover, no location in 5 s |  |  |  | 10537 / 10665 (2 req, 3.8 kB) |  |
| P3.popover open the popover to a card |  |  |  | 63 / 99 (0 req, 0.0 kB) |  |
| P3.popover.fix open the popover to a card, location at once |  |  |  | 62 / 64 (0 req, 0.0 kB) |  |
| P3.popover.fresh open the popover to a fresh card |  |  |  | 530 / 573 (1 req, 2.4 kB) |  |
| P3.popover.fresh.fix open the popover to a fresh card, location at once |  |  |  | 532 / 538 (1 req, 2.4 kB) |  |
| P3.popover.fresh.nofix open the popover to a fresh card, no location in 5 s |  |  |  | 5567 / 5790 (1 req, 2.4 kB) |  |
| P3.popover.nofix open the popover to a card, no location in 5 s |  |  |  | 64 / 96 (0 req, 0.0 kB) |  |
| P3.process relaunch to a card on screen, from process start |  |  | 560 / 575 (0 req, 0.0 kB) |  |  |
| P3b relaunch to a fresh card | 1649 / 1658 (39 req, 189.7 kB) | 646 / 675 (2 req, 4.1 kB) | 807 / 821 (3 req, 4.6 kB) | 868 / 875 (5 req, 6.7 kB) |  |
| P3b.fix relaunch to today's list, location at once |  |  |  | 862 / 881 (5 req, 6.6 kB) |  |
| P3b.nofix relaunch to a fresh card, no location fix | 3137 / 3160 (67 req, 208.7 kB) | 1830 / 1851 (3 req, 5.2 kB) | 2018 / 2032 (6 req, 7.9 kB) | 10687 / 10815 (3 req, 5.3 kB) |  |
| P3b.process relaunch to a fresh card, from process start |  |  | 1090 / 1102 (3 req, 4.6 kB) |  |  |
| P3b.process.nofix relaunch to a fresh card, from process start, no location fix |  |  | 2294 / 2316 (6 req, 7.9 kB) |  |  |
| P4.nearby open Nearby | 301 / 302 (1 req, 1.2 kB) | 220 / 244 (1 req, 2.1 kB) | 315 / 343 (1 req, 1.9 kB) | 529 / 533 (1 req, 2.0 kB) |  |
| P4.nearby.nofix open Nearby, no location fix | 8148 / 8150 (0 req, 0.0 kB) | 1748 / 1749 (1 req, 2.1 kB) | 1853 / 1871 (1 req, 2.0 kB) |  |  |
| P4.now back to Now | 182 / 183 (0 req, 0.2 kB) |  | 57 / 73 (0 req, 0.0 kB) | 20 / 23 (0 req, 0.0 kB) |  |
| P4.now.nofix back to Now, no location fix | 182 / 183 (0 req, 0.0 kB) |  | 84 / 90 (0 req, 0.0 kB) |  |  |
| P4.settings open Settings | 416 / 416 (3 req, 23.0 kB) | 151 / 168 (2 req, 3.0 kB) | 124 / 129 (0 req, 0.0 kB) | 657 / 665 (3 req, 3.4 kB) |  |
| P4.stops open Stops | 550 / 565 (4 req, 18.3 kB) | 206 / 238 (1 req, 1.3 kB) | 289 / 302 (2 req, 2.5 kB) |  |  |
| P5 map first frame (route lines) | 2410 / 2427 (12 req, 403.9 kB) | 203 / 315 (0 req, 0.0 kB) | 113 / 114 (1 req, 0.0 kB) | 312 / 316 (0 req, 0.0 kB) |  |
| P5.first first map ever on this phone, first frame |  | 333 / 336 (3 req, 48.7 kB) | 780 / 797 (2 req, 6.1 kB) | 815 / 823 (2 req, 21.5 kB) |  |
| P5b pick a service to its live buses | 240 / 266 (1 req, 0.9 kB) | 357 / 370 (1 req, 1.7 kB) | 250 / 402 (1 req, 1.6 kB) | 493 / 504 (1 req, 1.6 kB) |  |
| P5c map streets drawn | 20727 / 20729 (14 req, 3927.4 kB) | 245 / 382 (0 req, 0.0 kB) | 180 / 180 (1 req, 1.4 kB) | 340 / 344 (0 req, 0.0 kB) |  |
| P5c.first first map ever on this phone, streets drawn |  | 19699 / 19716 (10 req, 3835.7 kB) | 19156 / 19165 (8 req, 3557.3 kB) | 19367 / 19379 (8 req, 3572.4 kB) |  |
| P6 save a profile change | 649 / 649 (1 req, 1.4 kB) | 575 / 576 (1 req, 2.2 kB) | 594 / 607 (1 req, 2.1 kB) | 1054 / 1068 (2 req, 3.5 kB) |  |
| P6.shown a profile change shown |  |  | 39 / 47 (0 req, 0.0 kB) |  |  |
| P7 refresh alarm to the widget redrawn |  | 499 / 501 (1 req, 2.7 kB) | 766 / 774 (2 req, 3.5 kB) |  |  |
| P7.provider widget reload, the provider's own time |  |  | 511 / 519 (2 req, 3.5 kB) |  |  |
| P8 plan a trip to a favourite | 199 / 199 (2 req, 2.2 kB) | 192 / 200 (1 req, 2.3 kB) | 216 / 233 (1 req, 2.1 kB) | 516 / 522 (1 req, 2.1 kB) |  |
| P8.live switch the Live Activity on |  |  | 36 / 39 (0 req, 0.0 kB) |  |  |
| P10 landing page largest paint | 1062 / 1072 (24 req, 235.3 kB) |  |  |  |  |
| POST /api/auth/anon |  |  |  |  | 458 / 459 (1 req, 0.8 kB) |
| POST /api/auth/anon/web |  |  |  |  | 459 / 459 (1 req, 0.9 kB) |
| POST /api/auth/login |  |  |  |  | 460 / 461 (1 req, 0.9 kB) |
| POST /api/me/import |  |  |  |  | 463 / 464 (1 req, 1.6 kB) |
| POST /api/me/pair-code |  |  |  |  | 459 / 459 (1 req, 0.9 kB) |
| POST /api/me/push |  |  |  |  | 459 / 459 (1 req, 0.9 kB) |
| POST /api/me/signal |  |  |  |  | 464 / 465 (1 req, 1.6 kB) |
| POST /api/me/step |  |  |  |  | 469 / 470 (1 req, 2.4 kB) |
| POST /api/pair |  |  |  |  | 460 / 461 (1 req, 0.9 kB) |
| POST /api/pair/check |  |  |  |  | 458 / 459 (1 req, 0.9 kB) |
| PUT /api/me/profile |  |  |  |  | 469 / 470 (1 req, 2.0 kB) |
| start launch to the first frame, from didFinishLaunching |  |  | 276 / 291 (0 req, 0.0 kB) |  |  |
| start.cold process start to the menu bar text |  |  |  | 600 / 603 (2 req, 3.8 kB) |  |
| start.cold.fix process start to the menu bar text, location at once |  |  |  | 622 / 627 (2 req, 3.8 kB) |  |
| start.cold.nofix process start to the menu bar text, no location in 5 s |  |  |  | 5474 / 5553 (2 req, 3.8 kB) |  |
| start.cold.speed-profile cold start, speed-profile |  | 145 / 171 (0 req, 0.7 kB) |  |  |  |
| start.cold.verify cold start, verify |  | 169 / 193 (0 req, 0.7 kB) |  |  |  |
| start.process launch to the first frame, from process start |  |  | 560 / 575 (0 req, 0.0 kB) |  |  |

#### slow4g, warm

| Path | web | android | ios | mac | api |
| --- | --- | --- | --- | --- | --- |
| DELETE /api/me |  |  |  |  | 159 / 160 (1 req, 1.0 kB) |
| DELETE /api/me/push |  |  |  |  | 159 / 160 (1 req, 0.8 kB) |
| GET /api/arrivals?stop=PGP |  |  |  |  | 161 / 162 (1 req, 1.5 kB) |
| GET /api/auth/config |  |  |  |  | 158 / 159 (1 req, 0.8 kB) |
| GET /api/buses?svc=D2 |  |  |  |  | 161 / 162 (1 req, 1.5 kB) |
| GET /api/campus |  |  |  |  | 239 / 239 (1 req, 16.8 kB) |
| GET /api/health |  |  |  |  | 159 / 160 (1 req, 1.1 kB) |
| GET /api/line?svc=D2&stop=PGP |  |  |  |  | 163 / 163 (1 req, 1.7 kB) |
| GET /api/lines |  |  |  |  | 160 / 161 (1 req, 1.0 kB) |
| GET /api/me |  |  |  |  | 160 / 160 (1 req, 1.0 kB) |
| GET /api/me/choices |  |  |  |  | 159 / 160 (1 req, 0.9 kB) |
| GET /api/me/day |  |  |  |  | 161 / 162 (1 req, 1.4 kB) |
| GET /api/me/devices |  |  |  |  | 159 / 160 (1 req, 1.0 kB) |
| GET /api/me/export |  |  |  |  | 162 / 163 (1 req, 1.7 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 165 / 166 (1 req, 1.9 kB) |
| GET /api/me/next |  |  |  |  | 167 / 168 (1 req, 2.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 168 / 169 (1 req, 2.4 kB) |
| GET /api/me/next?place=mrt |  |  |  |  | 165 / 166 (1 req, 2.1 kB) |
| GET /api/me/notice |  |  |  |  | 158 / 160 (1 req, 0.9 kB) |
| GET /api/me/profile |  |  |  |  | 161 / 161 (1 req, 1.3 kB) |
| GET /api/me/push/key |  |  |  |  | 159 / 160 (1 req, 1.0 kB) |
| GET /api/me/stops?codes=PGP,UTOWN |  |  |  |  | 165 / 165 (1 req, 2.1 kB) |
| GET /api/next?from=PGP&to=UTOWN |  |  |  |  | 161 / 162 (1 req, 1.3 kB) |
| GET /api/status.json |  |  |  |  | 159 / 161 (1 req, 1.1 kB) |
| GET /api/stops/pairs |  |  |  |  | 167 / 168 (1 req, 2.6 kB) |
| GET /api/trip?from=PGP&to=UTOWN |  |  |  |  | 161 / 162 (1 req, 1.3 kB) |
| GET /map/style.json |  |  |  |  | 177 / 178 (1 req, 4.6 kB) |
| P1 fresh install to first card | 3520 / 3530 (118 req, 36.0 kB) | 808 / 835 (6 req, 8.0 kB) | 946 / 961 (9 req, 11.6 kB) |  |  |
| P1.nofix fresh install to first card, no location fix | 5021 / 5034 (116 req, 34.3 kB) | 2308 / 2333 (7 req, 9.8 kB) | 2461 / 2512 (7 req, 8.8 kB) |  |  |
| P2 start without an email | 875 / 878 (27 req, 6.0 kB) | 537 / 570 (5 req, 6.4 kB) | 383 / 402 (6 req, 7.0 kB) |  |  |
| P2.frame start without an email, first frame of the next screen |  | 186 / 187 (1 req, 1.7 kB) |  |  |  |
| P2.question start without an email, to the first question |  |  | 382 / 402 (6 req, 7.0 kB) |  |  |
| P3 relaunch to a card on screen | 721 / 724 (30 req, 11.8 kB) | 22 / 24 (1 req, 2.6 kB) | 66 / 73 (0 req, 0.0 kB) |  |  |
| P3.popover open the popover to a card |  |  |  | 22 / 29 (0 req, 0.0 kB) |  |
| P3.popover.fix open the popover to a card, location at once |  |  |  | 22 / 23 (0 req, 0.0 kB) |  |
| P3.popover.fresh open the popover to a fresh card |  |  |  | 194 / 202 (1 req, 2.4 kB) |  |
| P3.popover.fresh.fix open the popover to a fresh card, location at once |  |  |  | 192 / 195 (1 req, 2.4 kB) |  |
| P3.popover.fresh.nofix open the popover to a fresh card, no location in 5 s |  |  |  | 5341 / 5463 (1 req, 2.4 kB) |  |
| P3.popover.nofix open the popover to a card, no location in 5 s |  |  |  | 27 / 83 (0 req, 0.0 kB) |  |
| P3b relaunch to a fresh card | 888 / 906 (33 req, 14.5 kB) | 198 / 202 (1 req, 2.6 kB) | 502 / 506 (2 req, 3.4 kB) |  |  |
| P3b.nofix relaunch to a fresh card, no location fix | 2401 / 2408 (34 req, 14.9 kB) | 775 / 803 (1 req, 2.5 kB) | 2016 / 2038 (5 req, 6.8 kB) |  |  |
| P4.nearby open Nearby | 301 / 319 (1 req, 1.2 kB) | 151 / 167 (1 req, 2.1 kB) | 97 / 97 (0 req, 0.0 kB) | 22 / 24 (0 req, 0.0 kB) |  |
| P4.nearby.nofix open Nearby, no location fix | 8149 / 8150 (0 req, 0.0 kB) | 1721 / 1724 (1 req, 2.1 kB) | 772 / 797 (1 req, 1.4 kB) |  |  |
| P4.now back to Now | 182 / 183 (0 req, 0.2 kB) | 153 / 172 (1 req, 2.6 kB) | 64 / 64 (0 req, 0.0 kB) | 18 / 21 (0 req, 0.0 kB) |  |
| P4.now.fresh back to Now, a fresh card |  | 189 / 192 (1 req, 2.6 kB) |  |  |  |
| P4.now.fresh.nofix back to Now, a fresh card, no location fix |  | 1687 / 1698 (1 req, 2.5 kB) |  |  |  |
| P4.now.nofix back to Now, no location fix | 182 / 183 (0 req, 0.0 kB) | 153 / 185 (0 req, 0.0 kB) | 81 / 97 (0 req, 0.0 kB) |  |  |
| P4.settings open Settings | 303 / 304 (3 req, 1.1 kB) | 150 / 164 (3 req, 3.7 kB) | 47 / 63 (0 req, 0.0 kB) | 29 / 32 (0 req, 0.0 kB) |  |
| P4.stops open Stops | 317 / 317 (1 req, 0.4 kB) | 150 / 152 (0 req, 0.0 kB) | 96 / 97 (0 req, 0.0 kB) |  |  |
| P5 map first frame (route lines) | 423 / 432 (1 req, 0.2 kB) | 169 / 184 (0 req, 0.0 kB) | 47 / 48 (0 req, 0.0 kB) | 33 / 39 (0 req, 0.0 kB) |  |
| P5b pick a service to its live buses | 317 / 372 (1 req, 0.9 kB) | 267 / 304 (1 req, 1.6 kB) | 202 / 206 (1 req, 1.6 kB) | 188 / 199 (1 req, 1.5 kB) |  |
| P5c map streets drawn | 1022 / 1045 (1 req, 0.2 kB) | 243 / 285 (0 req, 0.0 kB) | 47 / 48 (0 req, 0.0 kB) | 33 / 38 (0 req, 0.0 kB) |  |
| P6 save a profile change | 649 / 650 (1 req, 1.4 kB) | 574 / 575 (1 req, 2.2 kB) | 588 / 600 (1 req, 2.1 kB) | 751 / 765 (2 req, 3.5 kB) |  |
| P6.shown a profile change shown |  |  | 43 / 49 (0 req, 0.0 kB) |  |  |
| P7 refresh alarm to the widget redrawn |  | 180 / 183 (1 req, 2.4 kB) | 198 / 200 (1 req, 2.4 kB) |  |  |
| P7.provider widget reload, the provider's own time |  |  | 178 / 180 (1 req, 2.4 kB) |  |  |
| P8 plan a trip to a favourite | 199 / 199 (2 req, 2.2 kB) | 185 / 186 (1 req, 2.3 kB) | 216 / 216 (1 req, 2.1 kB) | 16 / 18 (0 req, 0.0 kB) |  |
| P8.live switch the Live Activity on |  |  | 11 / 12 (0 req, 0.0 kB) |  |  |
| P10 landing page largest paint | 744 / 748 (19 req, 19.4 kB) |  |  |  |  |
| POST /api/auth/anon |  |  |  |  | 158 / 159 (1 req, 0.8 kB) |
| POST /api/auth/anon/web |  |  |  |  | 158 / 159 (1 req, 0.9 kB) |
| POST /api/auth/login |  |  |  |  | 159 / 161 (1 req, 0.9 kB) |
| POST /api/me/import |  |  |  |  | 164 / 164 (1 req, 1.6 kB) |
| POST /api/me/pair-code |  |  |  |  | 159 / 160 (1 req, 0.9 kB) |
| POST /api/me/push |  |  |  |  | 160 / 161 (1 req, 0.9 kB) |
| POST /api/me/signal |  |  |  |  | 164 / 165 (1 req, 1.6 kB) |
| POST /api/me/step |  |  |  |  | 168 / 169 (1 req, 2.4 kB) |
| POST /api/pair |  |  |  |  | 160 / 160 (1 req, 0.9 kB) |
| POST /api/pair/check |  |  |  |  | 158 / 159 (1 req, 0.9 kB) |
| PUT /api/me/profile |  |  |  |  | 169 / 170 (1 req, 2.0 kB) |
| start launch to the first frame, from didFinishLaunching |  |  | 66 / 73 (0 req, 0.0 kB) |  |  |
| start.warm.speed-profile warm start, speed-profile |  | 20 / 23 (1 req, 2.6 kB) |  |  |  |
| start.warm.verify warm start, verify |  | 22 / 24 (1 req, 2.6 kB) |  |  |  |

#### none, cold

| Path | api |
| --- | --- |
| DELETE /api/me | 0.107 / 0.139 (1 req, 0.0 kB) |
| DELETE /api/me/push | 0.051 / 0.065 (1 req, 0.0 kB) |
| GET /api/arrivals?stop=PGP | 0.146 / 0.186 (1 req, 1.9 kB) |
| GET /api/auth/config | 0.015 / 0.016 (1 req, 0.0 kB) |
| GET /api/buses?svc=D2 | 0.177 / 0.231 (1 req, 1.9 kB) |
| GET /api/campus | 0.050 / 0.063 (1 req, 106.2 kB) |
| GET /api/health | 0.030 / 0.035 (1 req, 0.6 kB) |
| GET /api/line?svc=D2&stop=PGP | 0.301 / 0.366 (1 req, 2.2 kB) |
| GET /api/lines | 0.773 / 0.948 (1 req, 0.4 kB) |
| GET /api/me | 0.064 / 0.093 (1 req, 0.1 kB) |
| GET /api/me/choices | 0.058 / 0.069 (1 req, 0.0 kB) |
| GET /api/me/day | 0.149 / 0.197 (1 req, 0.9 kB) |
| GET /api/me/devices | 0.056 / 0.065 (1 req, 0.1 kB) |
| GET /api/me/export | 0.123 / 0.144 (1 req, 1.3 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 | 0.344 / 0.455 (1 req, 4.6 kB) |
| GET /api/me/next | 0.665 / 0.802 (1 req, 4.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 | 0.777 / 0.978 (1 req, 4.3 kB) |
| GET /api/me/next?place=mrt | 0.430 / 0.564 (1 req, 3.4 kB) |
| GET /api/me/notice | 0.055 / 0.072 (1 req, 0.0 kB) |
| GET /api/me/profile | 0.064 / 0.078 (1 req, 0.7 kB) |
| GET /api/me/push/key | 0.055 / 0.069 (1 req, 0.1 kB) |
| GET /api/me/stops?codes=PGP,UTOWN | 0.374 / 0.450 (1 req, 5.7 kB) |
| GET /api/next?from=PGP&to=UTOWN | 0.179 / 0.267 (1 req, 1.5 kB) |
| GET /api/status.json | 0.020 / 0.028 (1 req, 0.4 kB) |
| GET /api/stops/pairs | 0.054 / 0.065 (1 req, 7.8 kB) |
| GET /api/trip?from=PGP&to=UTOWN | 0.174 / 0.233 (1 req, 1.5 kB) |
| GET /map/style.json | 0.012 / 0.014 (1 req, 60.0 kB) |
| POST /api/auth/anon | 0.064 / 0.077 (1 req, 0.1 kB) |
| POST /api/auth/anon/web | 0.060 / 0.074 (1 req, 0.0 kB) |
| POST /api/auth/login | 0.606 / 0.811 (1 req, 0.1 kB) |
| POST /api/me/import | 0.119 / 0.156 (1 req, 1.0 kB) |
| POST /api/me/pair-code | 0.059 / 0.081 (1 req, 0.0 kB) |
| POST /api/me/push | 0.066 / 0.082 (1 req, 0.0 kB) |
| POST /api/me/signal | 0.766 / 0.977 (1 req, 1.2 kB) |
| POST /api/me/step | 0.738 / 0.898 (1 req, 4.3 kB) |
| POST /api/pair | 0.085 / 0.107 (1 req, 0.1 kB) |
| POST /api/pair/check | 0.030 / 0.035 (1 req, 0.1 kB) |
| PUT /api/me/profile | 0.087 / 0.107 (1 req, 0.7 kB) |

#### none, warm

| Path | api |
| --- | --- |
| DELETE /api/me | 0.096 / 0.111 (1 req, 0.0 kB) |
| DELETE /api/me/push | 0.045 / 0.055 (1 req, 0.0 kB) |
| GET /api/arrivals?stop=PGP | 0.066 / 0.072 (1 req, 1.9 kB) |
| GET /api/auth/config | 0.013 / 0.014 (1 req, 0.0 kB) |
| GET /api/buses?svc=D2 | 0.050 / 0.060 (1 req, 1.9 kB) |
| GET /api/campus | 0.044 / 0.052 (1 req, 106.2 kB) |
| GET /api/health | 0.025 / 0.029 (1 req, 0.6 kB) |
| GET /api/line?svc=D2&stop=PGP | 0.091 / 0.098 (1 req, 2.2 kB) |
| GET /api/lines | 0.168 / 0.182 (1 req, 0.4 kB) |
| GET /api/me | 0.057 / 0.069 (1 req, 0.1 kB) |
| GET /api/me/choices | 0.050 / 0.056 (1 req, 0.0 kB) |
| GET /api/me/day | 0.115 / 0.127 (1 req, 0.9 kB) |
| GET /api/me/devices | 0.051 / 0.058 (1 req, 0.1 kB) |
| GET /api/me/export | 0.114 / 0.137 (1 req, 1.3 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 | 0.191 / 0.246 (1 req, 4.6 kB) |
| GET /api/me/next | 0.485 / 0.576 (1 req, 4.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 | 0.564 / 0.678 (1 req, 4.3 kB) |
| GET /api/me/next?place=mrt | 0.290 / 0.342 (1 req, 3.4 kB) |
| GET /api/me/notice | 0.046 / 0.053 (1 req, 0.0 kB) |
| GET /api/me/profile | 0.057 / 0.066 (1 req, 0.7 kB) |
| GET /api/me/push/key | 0.047 / 0.054 (1 req, 0.1 kB) |
| GET /api/me/stops?codes=PGP,UTOWN | 0.222 / 0.244 (1 req, 5.7 kB) |
| GET /api/next?from=PGP&to=UTOWN | 0.086 / 0.105 (1 req, 1.5 kB) |
| GET /api/status.json | 0.017 / 0.019 (1 req, 0.4 kB) |
| GET /api/stops/pairs | 0.047 / 0.053 (1 req, 7.8 kB) |
| GET /api/trip?from=PGP&to=UTOWN | 0.085 / 0.095 (1 req, 1.5 kB) |
| GET /map/style.json | 0.010 / 0.012 (1 req, 60.0 kB) |
| POST /api/auth/anon | 0.055 / 0.066 (1 req, 0.1 kB) |
| POST /api/auth/anon/web | 0.054 / 0.060 (1 req, 0.0 kB) |
| POST /api/auth/login | 0.560 / 0.677 (1 req, 0.1 kB) |
| POST /api/me/import | 0.104 / 0.125 (1 req, 1.0 kB) |
| POST /api/me/pair-code | 0.053 / 0.059 (1 req, 0.0 kB) |
| POST /api/me/push | 0.058 / 0.064 (1 req, 0.0 kB) |
| POST /api/me/signal | 0.576 / 0.658 (1 req, 1.2 kB) |
| POST /api/me/step | 0.551 / 0.640 (1 req, 4.3 kB) |
| POST /api/pair | 0.077 / 0.089 (1 req, 0.1 kB) |
| POST /api/pair/check | 0.026 / 0.030 (1 req, 0.1 kB) |
| PUT /api/me/profile | 0.077 / 0.101 (1 req, 0.7 kB) |

## Final

The `perf` branch against terminus 3.12.2, both taken on 24 December 2026 on the Mac the baseline used (the VPN
off, one runner at a time, a client's 3.12.2 run and then its new one back to back). Ten runs a cell, medians in
ms, and no run was retaken for a stall.

- **3.12.2 was taken again**, so the left-hand numbers are not the tables under "Baseline". When those were
  taken, a new connection's handshake on the link held up the connections already sending, which it no longer
  does ("The link"), so a path that opens a connection while another is in use read slower than it was. The new
  3.12.2 runs are `d54d912b` with that one fix (`d4f7dad8`), driven by its own harness.
- **The new runs** are commit `c9f74a4c` for the API, the website, the Mac and Android and `5b6f18fb` for the
  iPhone. Only the iPhone runner changed between the two.
- A cell with one number is a path only the new harness takes. Its "before" is the path beside it: `P3b` for
  `P3b.old`, the Mac's `P3` for its `P3.fresh` (3.12.2's first card was a fresh one), and `P5c.first` (or the
  web's cold `P5c`) for `P5c.ahead`.
- The iPhone runs were taken twice. The first sitting ran beside another project's jobs, each using a whole
  core; these are the second, with the Mac quiet. Most rows agree within 5% between the sittings. The ones that
  don't are the paths that end within a frame or two of a tap, which moved by a frame (17 ms) in both versions,
  and the paths with two modes named under the iPhone's table.
- **The API through the stub is level:** of 228 results none moves by both 5% and 5 ms, because the stub's D1 and
  KV are in memory. What changed for the API is under "Live, after" below.

### Before and after

3.12.2 → `perf`.

#### Web

| Path | | slow 4G | Wi-Fi |
| --- | --- | --- | --- |
| P1 fresh visit to first card | cold | 4,822 → 2,722 | 1,792 → 1,447 |
| P1 fresh visit to first card | warm | 3,573 → 1,908 | 1,694 → 1,361 |
| P1.nofix fresh visit to first card, no location fix | cold | 6,312 → 2,824 | 3,293 → 1,553 |
| P1.nofix fresh visit to first card, no location fix | warm | 5,062 → 2,004 | 3,189 → 1,452 |
| P2 start without an email | cold | 977 → 82 | 238 → 82 |
| P2 start without an email | warm | 887 → 82 | 236 → 82 |
| P3 relaunch to a card on screen | cold | 1,653 → 1,522 | 225 → 195 |
| P3 relaunch to a card on screen | warm | 727 → 40 | 166 → 36 |
| P3.old relaunch to a card on screen, the kept one 20 minutes old | cold | 40 | 40 |
| P3.old relaunch to a card on screen, the kept one 20 minutes old | warm | 38 | 35 |
| P3b relaunch to a fresh card | cold | 1,653 → 1,522 | 225 → 195 |
| P3b relaunch to a fresh card | warm | 908 → 555 | 203 → 122 |
| P3b.nofix relaunch to a fresh card, no location fix | cold | 3,151 → 1,525 | 1,733 → 261 |
| P3b.nofix relaunch to a fresh card, no location fix | warm | 2,409 → 555 | 1,711 → 172 |
| P3b.old relaunch to a fresh card, the kept one 20 minutes old | cold | 543 | 122 |
| P3b.old relaunch to a fresh card, the kept one 20 minutes old | warm | 541 | 121 |
| P4.nearby open Nearby | cold | 318 → 318 | 183 → 184 |
| P4.nearby open Nearby | warm | 318 → 317 | 183 → 183 |
| P4.nearby.nofix open Nearby, no location fix | cold | 8,149 → 1,917 | 8,148 → 1,784 |
| P4.nearby.nofix open Nearby, no location fix | warm | 8,149 → 1,917 | 8,148 → 1,784 |
| P4.now back to Now | cold | 182 → 182 | 182 → 182 |
| P4.now back to Now | warm | 182 → 182 | 182 → 182 |
| P4.now.nofix back to Now, no location fix | cold | 182 → 182 | 180 → 182 |
| P4.now.nofix back to Now, no location fix | warm | 182 → 182 | 182 → 182 |
| P4.settings open Settings | cold | 416 → 182 | 182 → 182 |
| P4.settings open Settings | warm | 305 → 182 | 182 → 182 |
| P4.stops open Stops | cold | 566 → 414 | 224 → 200 |
| P4.stops open Stops | warm | 316 → 182 | 191 → 182 |
| P5 map first frame (route lines) | cold | 2,445 → 2,360 | 438 → 444 |
| P5 map first frame (route lines) | warm | 422 → 408 | 406 → 405 |
| P5.ahead first map visit on Wi-Fi, ten seconds after a launch | cold | 640 | 445 |
| P5b pick a service to its live buses | cold | 282 → 284 | 115 → 258 |
| P5b pick a service to its live buses | warm | 330 → 292 | 184 → 169 |
| P5c map streets drawn | cold | 20,753 → 4,048 | 1,674 → 1,027 |
| P5c map streets drawn | warm | 974 → 971 | 938 → 948 |
| P5c.ahead the same, to the streets | cold | 1,872 | 1,045 |
| P6 save a profile change | cold | 649 → 265 | 499 → 99 |
| P6 save a profile change | warm | 649 → 265 | 499 → 99 |
| P8 plan a trip to a favourite | cold | 199 → 199 | 65 → 53 |
| P8 plan a trip to a favourite | warm | 199 → 199 | 50 → 50 |
| P10 landing page largest paint | cold | 1,060 → 792 | 178 → 136 |
| P10 landing page largest paint | warm | 758 → 744 | 138 → 138 |

- `P5b` on Wi-Fi has two modes, about 100 ms and about 260 ms, in both versions, and ten runs can land mostly in
  either. Thirty runs a side gave 114 → 116 cold and 98 → 98 warm: level.
- `P5.ahead` and `P5c.ahead` were taken cold only. The warm job stops with "Cannot redefine property:
  connection", because the runner adds its script to one browser context twice.

#### Android

| Path | | slow 4G | Wi-Fi |
| --- | --- | --- | --- |
| P1 fresh install to first card | cold | 1,528 → 822 | 598 → 425 |
| P1 fresh install to first card | warm | 808 → 301 | 262 → 170 |
| P1.nofix fresh install to first card, no location fix | cold | 2,775 → 496 | 2,017 → 425 |
| P1.nofix fresh install to first card, no location fix | warm | 2,334 → 287 | 1,744 → 166 |
| P2 start without an email | cold | 1,092 → 38 | 242 → 30 |
| P2 start without an email | warm | 536 → 22 | 122 → 22 |
| P2.frame start without an email, first frame of the next screen | cold | 192 → 38 | 58 → 30 |
| P2.frame start without an email, first frame of the next screen | warm | 188 → 22 | 55 → 22 |
| P3 relaunch to a card on screen | cold | 194 → 153 | 198 → 164 |
| P3 relaunch to a card on screen | warm | 26 → 23 | 24 → 24 |
| P3.old relaunch to a card on screen, the kept one old | cold | 155 | 163 |
| P3b relaunch to a fresh card | cold | 695 → 531 | 290 → 199 |
| P3b relaunch to a fresh card | warm | 201 → 198 | 56 → 56 |
| P3b.nofix relaunch to a fresh card, no location fix | cold | 1,862 → 539 | 1,688 → 196 |
| P3b.nofix relaunch to a fresh card, no location fix | warm | 762 → 196 | 956 → 60 |
| P3b.old relaunch to a fresh card, the kept one old | cold | 549 | 214 |
| P4.nearby open Nearby | cold | 218 → 234 | 166 → 167 |
| P4.nearby open Nearby | warm | 152 → 152 | 149 → 159 |
| P4.nearby.nofix open Nearby, no location fix | cold | 1,749 → 1,752 | 1,606 → 1,616 |
| P4.nearby.nofix open Nearby, no location fix | warm | 1,723 → 1,722 | 1,572 → 1,587 |
| P4.now back to Now | warm | 161 → 168 | 153 → 170 |
| P4.now.fresh back to Now, a fresh card | warm | 188 → 188 | 153 → 170 |
| P4.now.fresh.nofix back to Now, a fresh card, no location fix | warm | 1,688 → 188 | 1,553 → 172 |
| P4.now.nofix back to Now, no location fix | warm | 168 → 174 | 153 → 172 |
| P4.settings open Settings | cold | 151 → 151 | 150 → 151 |
| P4.settings open Settings | warm | 150 → 150 | 150 → 150 |
| P4.stops open Stops | cold | 205 → 218 | 165 → 166 |
| P4.stops open Stops | warm | 149 → 152 | 150 → 150 |
| P5 map first frame (route lines) | cold | 216 → 236 | 228 → 242 |
| P5 map first frame (route lines) | warm | 186 → 202 | 167 → 190 |
| P5.ahead first map open, its files fetched ahead, first frame | cold | 292 | 313 |
| P5.first first map ever on this phone, first frame | cold | 365 → 370 | 218 → 218 |
| P5b pick a service to its live buses | cold | 340 → 366 | 226 → 241 |
| P5b pick a service to its live buses | warm | 276 → 292 | 173 → 177 |
| P5c map streets drawn | cold | 292 → 290 | 307 → 316 |
| P5c map streets drawn | warm | 283 → 314 | 268 → 295 |
| P5c.ahead first map open, its files fetched ahead, streets drawn | cold | 1,529 | 424 |
| P5c.first first map ever on this phone, streets drawn | cold | 19,712 → 18,348 | 1,300 → 1,215 |
| P6 save a profile change | cold | 575 → 202 | 431 → 52 |
| P6 save a profile change | warm | 574 → 202 | 430 → 52 |
| P7 refresh alarm to the widget redrawn | cold | 510 → 512 | 106 → 104 |
| P7 refresh alarm to the widget redrawn | warm | 188 → 188 | 45 → 41 |
| P8 plan a trip to a favourite | cold | 192 → 193 | 60 → 58 |
| P8 plan a trip to a favourite | warm | 186 → 185 | 52 → 52 |
| start.cold.speed-profile cold start, speed-profile | cold | 181 → 159 | 180 → 154 |
| start.cold.verify cold start, verify | cold | 225 → 189 | 250 → 191 |
| start.warm.speed-profile warm start, speed-profile | warm | 22 → 20 | 21 → 18 |
| start.warm.verify warm start, verify | warm | 26 → 23 | 24 → 24 |

- Nearby with no fix is no faster by design: it waits up to 1.5 s for a place either way, and shows the list's
  outline meanwhile.
- The map paths and "back to Now" on Wi-Fi read 6 to 13% slower. Two runs of one build differ by as much here:
  the emulator draws a frame every 17 ms and these paths end within a frame or two of the tap. Level.

#### iPhone

| Path | | slow 4G | Wi-Fi |
| --- | --- | --- | --- |
| P1 fresh install to first card | cold | 2,467 → 1,074 | 1,143 → 994 |
| P1 fresh install to first card | warm | 934 → 392 | 368 → 294 |
| P1.nofix fresh install to first card, no location fix | cold | 3,789 → 1,051 | 2,687 → 967 |
| P1.nofix fresh install to first card, no location fix | warm | 2,482 → 394 | 1,872 → 287 |
| P2 start without an email | cold | 1,316 → 100 | 278 → 98 |
| P2 start without an email | warm | 382 → 45 | 89 → 46 |
| P2.question start without an email, to the first question | cold | 1,020 → 100 | 218 → 98 |
| P2.question start without an email, to the first question | warm | 382 → 45 | 88 → 45 |
| P3 relaunch to a card on screen, from didFinishLaunching | cold | 280 → 282 | 272 → 294 |
| P3 relaunch to a card on screen, from didFinishLaunching | warm | 66 → 70 | 68 → 76 |
| P3.old relaunch to a card on screen, the kept one 20 min old | cold | 254 | 260 |
| P3.process relaunch to a card on screen, from process start | cold | 553 → 553 | 550 → 569 |
| P3b relaunch to a fresh card, from didFinishLaunching | cold | 798 → 812 | 384 → 396 |
| P3b relaunch to a fresh card, from didFinishLaunching | warm | 498 → 247 | 355 → 103 |
| P3b.nofix relaunch to a fresh card, from didFinishLaunching, no location fix | cold | 2,019 → 804 | 1,867 → 396 |
| P3b.nofix relaunch to a fresh card, from didFinishLaunching, no location fix | warm | 2,028 → 247 | 1,873 → 103 |
| P3b.old relaunch to a fresh card, the kept one 20 min old | cold | 824 | 396 |
| P3b.process relaunch to a fresh card, from process start | cold | 1,072 → 1,086 | 658 → 670 |
| P3b.process.nofix relaunch to a fresh card, from process start, no location fix | cold | 2,294 → 1,079 | 2,141 → 672 |
| P4.nearby open Nearby | cold | 307 → 339 | 160 → 165 |
| P4.nearby open Nearby | warm | 96 → 96 | 96 → 96 |
| P4.nearby.nofix open Nearby, no location fix | cold | 1,865 → 1,894 | 1,727 → 1,751 |
| P4.nearby.nofix open Nearby, no location fix | warm | 105 → 96 | 113 → 96 |
| P4.now back to Now | cold | 58 → 58 | 53 → 54 |
| P4.now back to Now | warm | 64 → 64 | 65 → 69 |
| P4.now.nofix back to Now, no location fix | cold | 91 → 91 | 93 → 94 |
| P4.now.nofix back to Now, no location fix | warm | 97 → 393 | 97 → 706 |
| P4.settings open Settings | cold | 124 → 129 | 128 → 126 |
| P4.settings open Settings | warm | 63 → 63 | 63 → 63 |
| P4.stops open Stops | cold | 290 → 295 | 146 → 152 |
| P4.stops open Stops | warm | 96 → 96 | 96 → 96 |
| P5 map first frame (route lines) | cold | 113 → 122 | 113 → 130 |
| P5 map first frame (route lines) | warm | 47 → 47 | 47 → 47 |
| P5.ahead map first frame, its file fetched ahead | cold | 222 | 130 |
| P5.first map first frame, first ever | cold | 780 → 479 | 271 → 347 |
| P5b pick a service to its live buses | cold | 249 → 250 | 206 → 191 |
| P5b pick a service to its live buses | warm | 202 → 202 | 68 → 79 |
| P5c map streets drawn | cold | 180 → 180 | 180 → 180 |
| P5c map streets drawn | warm | 47 → 47 | 48 → 47 |
| P5c.ahead map streets drawn, its file fetched ahead | cold | 1,680 | 622 |
| P5c.first map streets drawn, first ever | cold | 19,164 → 18,856 | 1,397 → 1,364 |
| P6 save a profile change | cold | 594 → 230 | 457 → 62 |
| P6 save a profile change | warm | 590 → 226 | 463 → 59 |
| P6.shown a profile change shown | cold | 44 → 46 | 42 → 43 |
| P6.shown a profile change shown | warm | 43 → 34 | 42 → 42 |
| P7 widget reload, asked to ready | cold | 767 → 769 | 347 → 353 |
| P7 widget reload, asked to ready | warm | 198 → 201 | 54 → 60 |
| P7.provider widget reload, the provider's own time | cold | 513 → 517 | 97 → 99 |
| P7.provider widget reload, the provider's own time | warm | 178 → 181 | 35 → 38 |
| P8 plan a trip to a favourite | cold | 216 → 233 | 66 → 83 |
| P8 plan a trip to a favourite | warm | 216 → 216 | 66 → 82 |
| P8.live switch the Live Activity on | cold | 38 → 36 | 36 → 36 |
| P8.live switch the Live Activity on | warm | 11 → 12 | 10 → 12 |
| start launch to the first frame, from didFinishLaunching | cold | 280 → 281 | 271 → 294 |
| start launch to the first frame, from didFinishLaunching | warm | 66 → 70 | 68 → 76 |
| start.process launch to the first frame, from process start | cold | 553 → 553 | 550 → 569 |

- `P3b.known` has no number. The simulator forgets its last place once its location is cleared, so the runner
  never found the app holding one. A unit test covers that launch.
- `P5.first` has two modes in both versions: the first frame comes before three of the map's files arrive
  (about 165 ms in 3.12.2, 130 ms now) or after them (about 380 ms and 340 ms). Ten runs land mostly in one or
  the other by chance, so compare the modes, not the medians.
- 3.12.2's `P2` on slow 4G has two modes, about 1.0 s and 1.3 s, by whether one more request lands before the
  next screen: its median was 993, 1,163 and 1,316 ms in three sittings, and `P1` moved with it (2,157 to
  2,467). The new `P2` waits for no request, so it has one.
- `P5c.ahead` on Wi-Fi read 846 ms in the first sitting and 622 in this one.
- A cold launch's first frame is 23 ms later on Wi-Fi (19 in the first sitting) and level on slow 4G. The first
  frame of a return is 4 to 8 ms later, and the fresh card after it about 250 ms sooner.
- `P5` cold and `P8` on Wi-Fi read one frame later. The same build read `P8` warm at 66 ms in the first sitting
  and 82 in this one, so that is the frame it lands on, not the app.
- `P4.now.nofix` warm is not the same wait in the two versions. 3.12.2's mark ended at the card it had kept, and
  it asked for no new one within 1.6 s. The new mark ends at the fresh card, which follows the app's try for a
  place (up to 1.5 s; the simulator says it has none after about 0.7 s).
- Settings, and the widget path taken with Settings open, count more requests in their window: the same four
  requests, now sent together, so more of them land before the mark. The link's logs show the same totals.

#### Mac

| Path | | slow 4G | Wi-Fi |
| --- | --- | --- | --- |
| P1 first run without an email, to the first card | cold | 606 → 644 | 331 → 336 |
| P1.pair first run with a pairing code, to the first card | cold | 642 → 646 | 367 → 362 |
| P2 start without an email to the next screen | cold | 222 → 35 | 76 → 33 |
| P2.pair pairing code to the next screen | cold | 221 → 217 | 78 → 75 |
| P3 relaunch to a card in the popover | cold | 742 → 266 | 251 → 272 |
| P3.fix relaunch to a card in the popover, location at once | cold | 739 → 270 | 314 → 263 |
| P3.fresh relaunch to a fresh card | cold | 609 | 272 |
| P3.fresh.fix relaunch to a fresh card, location at once | cold | 613 | 263 |
| P3.fresh.nofix relaunch to a fresh card, no location in 5 s | cold | 627 | 270 |
| P3.nofix relaunch to a card in the popover, no location in 5 s | cold | 10,637 → 267 | 10,454 → 270 |
| P3.old.fix relaunch to the old card, 20 minutes old, location at once | cold | 245 | 273 |
| P3.popover open the popover to a card | cold | 65 → 60 | 66 → 64 |
| P3.popover open the popover to a card | warm | 37 → 29 | 34 → 32 |
| P3.popover.fix open the popover to a card, location at once | cold | 43 → 72 | 64 → 64 |
| P3.popover.fix open the popover to a card, location at once | warm | 31 → 31 | 23 → 29 |
| P3.popover.fresh open the popover to a fresh card | cold | 543 → 135 | 138 → 139 |
| P3.popover.fresh open the popover to a fresh card | warm | 213 → 208 | 59 → 63 |
| P3.popover.fresh.fix open the popover to a fresh card, location at once | cold | 524 → 130 | 131 → 139 |
| P3.popover.fresh.fix open the popover to a fresh card, location at once | warm | 201 → 209 | 53 → 62 |
| P3.popover.fresh.nofix open the popover to a fresh card, no location in 5 s | cold | 5,682 → 123 | 5,189 → 140 |
| P3.popover.fresh.nofix open the popover to a fresh card, no location in 5 s | warm | 5,249 → 202 | 5,237 → 64 |
| P3.popover.nofix open the popover to a card, no location in 5 s | cold | 61 → 63 | 64 → 73 |
| P3.popover.nofix open the popover to a card, no location in 5 s | warm | 26 → 30 | 35 → 30 |
| P3b relaunch to today's list | cold | 894 → 266 | 309 → 272 |
| P3b.fix relaunch to today's list, location at once | cold | 890 → 270 | 316 → 263 |
| P3b.nofix relaunch to today's list, no location in 5 s | cold | 10,787 → 267 | 10,454 → 273 |
| P3b.old.fix relaunch to a fresh card, the kept one 20 minutes old, location at once | cold | 627 | 273 |
| P4.nearby open Nearby | cold | 550 → 527 | 150 → 136 |
| P4.nearby open Nearby | warm | 40 → 28 | 33 → 28 |
| P4.nearby.fix open Nearby, location at once | cold | 540 | 143 |
| P4.nearby.nofix open Nearby, no location in 5 s | cold | 2,045 | 1,696 |
| P4.now back to Next | cold | 29 → 25 | 30 → 31 |
| P4.now back to Next | warm | 30 → 23 | 31 → 32 |
| P4.settings open Settings | cold | 665 → 657 | 271 → 257 |
| P4.settings open Settings | warm | 36 → 29 | 35 → 32 |
| P5 map first frame (route lines) | cold | 318 → 319 | 320 → 314 |
| P5 map first frame (route lines) | warm | 41 → 69 | 39 → 67 |
| P5.ahead first map ever, its files fetched ahead, first frame | cold | 320 | 314 |
| P5.first first map ever, first frame | cold | 834 → 583 | 203 → 173 |
| P5b pick a service to its live buses | cold | 507 → 508 | 106 → 105 |
| P5b pick a service to its live buses | warm | 195 → 199 | 54 → 55 |
| P5c map streets drawn | cold | 345 → 346 | 348 → 340 |
| P5c map streets drawn | warm | 41 → 87 | 39 → 84 |
| P5c.ahead first map ever, its files fetched ahead, streets drawn | cold | 1,514 | 405 |
| P5c.first first map ever, streets drawn | cold | 19,389 → 19,169 | 1,458 → 1,426 |
| P6 save a profile change | cold | 1,066 → 510 | 525 → 101 |
| P6 save a profile change | warm | 763 → 209 | 481 → 62 |
| P8 plan a trip to a favourite | cold | 526 → 513 | 126 → 118 |
| P8 plan a trip to a favourite | warm | 30 → 26 | 31 → 35 |
| start.cold process start to the menu bar text | cold | 612 → 154 | 209 → 159 |
| start.cold.fix process start to the menu bar text, location at once | cold | 644 → 163 | 224 → 162 |
| start.cold.nofix process start to the menu bar text, no location in 5 s | cold | 5,402 → 158 | 5,278 → 159 |

- `P5` and `P5c` warm were 40 ms in 3.12.2 because a reopened map window was frozen: it showed its last picture
  and drew nothing. It now gets a new map, which is the 67 to 87 ms.
- `P3` is now the kept card, drawn without waiting for the network, so it takes about 270 ms on either link:
  476 ms sooner on slow 4G and 21 ms later on Wi-Fi.
- The popover rows under 100 ms move by a few ms either way, inside their own spread (compare the p90s below).

### Live, after

Read from the beta on 24 December 2026, the way "Live, for scale" was (Worker time, median and p95 of 21 calls a
route; four throwaway accounts, deleted after). The beta's database moved from Hong Kong to Singapore on
23 December, which production's already was: the middle column is 3.12.2's code after that move, so only the
step from the middle column to the last is the code's, and only that step is a forecast for production.

| Route | 23 Dec | Database moved | Now | Now, p95 |
| --- | --- | --- | --- | --- |
| `GET /api/me` | 91 | 24 | 9 | 12 |
| `GET /api/me/profile` | 92 | 24 | 9 | 13 |
| `PUT /api/me/profile` | 168 | 32 | 18 | 34 |
| `GET /api/me/choices` | 135 | 34 | 13 | 19 |
| `GET /api/me/day` | 53 | 19 | 16 | 37 |
| `GET /api/me/next`, no timetable | 49 | 12 | 10 | 18 |
| `GET /api/me/next?to=PGP` | 56 | 19 | 7 | 16 |
| `GET /api/campus` | 46 | 12 | 11 | 16 |
| `GET /api/stops/pairs` | 46 | 9 | 8 | 14 |

- `POST /api/auth/anon` took 15 ms (p95 26) over the beta's 43 calls that day, from its `request` rows.
- `GET /api/me` called every six and a half minutes took 167 ms the first time, before the two-minute refresh
  had run, and 6 to 23 ms the eight times after.
- The KV copies in D1 and the Trip object's rows are switched on for the beta and off for production
  (ADRs 0032 and 0036), so production gets their part only when they are switched on there.
- Not read live: Nearby, which asks the feed, and `/api/me/next` at production's mix of timetables. The beta's
  cards are mostly for accounts with no timetable (p50 11 ms, p95 705 over 117 that day), so production's p95
  of 1,219 ms has no measured "after" yet.

### Through the link, after

Median / p90 in ms, then requests and kB per run.

#### wifi, cold

| Path | web | android | ios | mac | api |
| --- | --- | --- | --- | --- | --- |
| DELETE /api/me |  |  |  |  | 65 / 66 (1 req, 1.0 kB) |
| DELETE /api/me/push |  |  |  |  | 66 / 67 (1 req, 0.8 kB) |
| GET /api/arrivals?stop=PGP |  |  |  |  | 67 / 68 (1 req, 1.5 kB) |
| GET /api/auth/config |  |  |  |  | 65 / 66 (1 req, 0.8 kB) |
| GET /api/buses?svc=D2 |  |  |  |  | 67 / 69 (1 req, 1.5 kB) |
| GET /api/campus |  |  |  |  | 69 / 70 (1 req, 16.8 kB) |
| GET /api/health |  |  |  |  | 67 / 68 (1 req, 1.1 kB) |
| GET /api/line?svc=D2&stop=PGP |  |  |  |  | 68 / 70 (1 req, 1.6 kB) |
| GET /api/lines |  |  |  |  | 66 / 69 (1 req, 1.0 kB) |
| GET /api/me |  |  |  |  | 66 / 67 (1 req, 1.0 kB) |
| GET /api/me/choices |  |  |  |  | 66 / 67 (1 req, 0.9 kB) |
| GET /api/me/day |  |  |  |  | 66 / 68 (1 req, 1.4 kB) |
| GET /api/me/devices |  |  |  |  | 66 / 68 (1 req, 1.0 kB) |
| GET /api/me/export |  |  |  |  | 67 / 69 (1 req, 1.6 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 66 / 67 (1 req, 1.9 kB) |
| GET /api/me/next |  |  |  |  | 67 / 68 (1 req, 2.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 67 / 69 (1 req, 2.4 kB) |
| GET /api/me/next?place=mrt |  |  |  |  | 67 / 68 (1 req, 2.1 kB) |
| GET /api/me/notice |  |  |  |  | 67 / 67 (1 req, 0.9 kB) |
| GET /api/me/profile |  |  |  |  | 65 / 67 (1 req, 1.3 kB) |
| GET /api/me/push/key |  |  |  |  | 66 / 67 (1 req, 1.0 kB) |
| GET /api/me/stops?codes=PGP,UTOWN |  |  |  |  | 66 / 67 (1 req, 2.0 kB) |
| GET /api/next?from=PGP&to=UTOWN |  |  |  |  | 66 / 69 (1 req, 1.4 kB) |
| GET /api/status.json |  |  |  |  | 65 / 67 (1 req, 1.1 kB) |
| GET /api/stops/pairs |  |  |  |  | 67 / 69 (1 req, 2.7 kB) |
| GET /api/trip?from=PGP&to=UTOWN |  |  |  |  | 67 / 68 (1 req, 1.4 kB) |
| GET /map/style.json |  |  |  |  | 67 / 68 (1 req, 4.8 kB) |
| P1 fresh install to first card | 1447 / 1453 (35 req, 170.3 kB) | 425 / 442 (6 req, 7.8 kB) | 994 / 1034 (6 req, 7.5 kB) | 336 / 368 (4 req, 4.2 kB) |  |
| P1.nofix fresh install to first card, no location fix | 1553 / 1568 (34 req, 169.9 kB) | 425 / 432 (5.5 req, 7.4 kB) | 967 / 994 (5 req, 6.4 kB) |  |  |
| P1.pair first run with a pairing code, to the first card |  |  |  | 362 / 420 (5 req, 7.1 kB) |  |
| P2 start without an email | 82 / 82 (3 req, 25.4 kB) | 30 / 34 (1 req, 1.6 kB) | 98 / 105 (1 req, 1.5 kB) | 33 / 41 (0 req, 0.0 kB) |  |
| P2.frame start without an email, first frame of the next screen |  | 30 / 34 (1 req, 1.6 kB) |  |  |  |
| P2.pair pairing code to the next screen |  |  |  | 75 / 81 (1 req, 1.0 kB) |  |
| P2.question start without an email, to the first question |  |  | 98 / 108 (1 req, 1.5 kB) |  |  |
| P3 relaunch to a card on screen, from didFinishLaunching | 195 / 197 (40 req, 198.3 kB) | 164 / 175 (4 req, 7.0 kB) | 295 / 308 (0 req, 0.0 kB) | 272 / 291 (3 req, 5.3 kB) |  |
| P3.fix relaunch to a card in the popover, location at once |  |  |  | 263 / 274 (3 req, 5.2 kB) |  |
| P3.fresh relaunch to a fresh card |  |  |  | 272 / 291 (3 req, 5.3 kB) |  |
| P3.fresh.fix relaunch to a fresh card, location at once |  |  |  | 263 / 274 (3 req, 5.2 kB) |  |
| P3.fresh.nofix relaunch to a fresh card, no location in 5 s |  |  |  | 270 / 330 (2 req, 3.8 kB) |  |
| P3.nofix relaunch to a card in the popover, no location in 5 s |  |  |  | 270 / 330 (2 req, 3.8 kB) |  |
| P3.old relaunch to a card on screen, the kept one 20 min old | 40 / 41 (0 req, 0.0 kB) | 163 / 206 (4 req, 6.8 kB) | 260 / 261 (0 req, 0.0 kB) |  |  |
| P3.old.fix relaunch to the old card, 20 minutes old, location at once |  |  |  | 273 / 277 (3 req, 5.3 kB) |  |
| P3.popover open the popover to a card |  |  |  | 64 / 72 (0 req, 0.0 kB) |  |
| P3.popover.fix open the popover to a card, location at once |  |  |  | 64 / 72 (0 req, 0.0 kB) |  |
| P3.popover.fresh open the popover to a fresh card |  |  |  | 139 / 147 (1 req, 2.4 kB) |  |
| P3.popover.fresh.fix open the popover to a fresh card, location at once |  |  |  | 139 / 144 (1 req, 2.4 kB) |  |
| P3.popover.fresh.nofix open the popover to a fresh card, no location in 5 s |  |  |  | 140 / 164 (1 req, 2.4 kB) |  |
| P3.popover.nofix open the popover to a card, no location in 5 s |  |  |  | 73 / 97 (0 req, 0.0 kB) |  |
| P3.process relaunch to a card on screen, from process start |  |  | 569 / 585 (0 req, 0.0 kB) |  |  |
| P3b relaunch to a fresh card, from didFinishLaunching | 195 / 197 (40 req, 198.3 kB) | 199 / 219 (4 req, 7.0 kB) | 396 / 407 (3 req, 5.1 kB) | 272 / 291 (3 req, 5.3 kB) |  |
| P3b.fix relaunch to today's list, location at once |  |  |  | 263 / 274 (3 req, 5.2 kB) |  |
| P3b.nofix relaunch to a fresh card, from didFinishLaunching, no location fix | 261 / 296 (44 req, 250.0 kB) | 196 / 210 (3 req, 5.3 kB) | 396 / 415 (2 req, 3.7 kB) | 273 / 359 (2 req, 3.8 kB) |  |
| P3b.old relaunch to a fresh card, the kept one 20 min old | 122 / 123 (3 req, 7.1 kB) | 214 / 278 (4 req, 6.8 kB) | 397 / 408 (3 req, 5.1 kB) |  |  |
| P3b.old.fix relaunch to a fresh card, the kept one 20 minutes old, location at once |  |  |  | 273 / 277 (3 req, 5.3 kB) |  |
| P3b.process relaunch to a fresh card, from process start |  |  | 670 / 685 (3 req, 5.1 kB) |  |  |
| P3b.process.nofix relaunch to a fresh card, from process start, no location fix |  |  | 672 / 689 (2 req, 3.7 kB) |  |  |
| P4.nearby open Nearby | 184 / 186 (1 req, 1.2 kB) | 167 / 183 (1 req, 2.0 kB) | 165 / 183 (2 req, 3.3 kB) | 136 / 144 (1 req, 2.0 kB) |  |
| P4.nearby.fix open Nearby, location at once |  |  |  | 143 / 167 (1 req, 1.9 kB) |  |
| P4.nearby.nofix open Nearby, no location fix | 1785 / 1785 (1 req, 1.2 kB) | 1616 / 1623 (1 req, 2.1 kB) | 1751 / 1792 (2 req, 3.4 kB) | 1696 / 1728 (1 req, 2.0 kB) |  |
| P4.now back to Now | 182 / 184 (2 req, 2.4 kB) |  | 54 / 72 (1 req, 2.4 kB) | 31 / 34 (0 req, 0.0 kB) |  |
| P4.now.nofix back to Now, no location fix | 182 / 183 (0 req, 0.0 kB) |  | 94 / 103 (1 req, 2.4 kB) |  |  |
| P4.settings open Settings | 182 / 183 (4 req, 1.1 kB) | 151 / 169 (4 req, 5.2 kB) | 126 / 131 (3 req, 3.5 kB) | 257 / 264 (4 req, 4.5 kB) |  |
| P4.stops open Stops | 200 / 200 (3 req, 17.9 kB) | 167 / 180 (1 req, 1.3 kB) | 152 / 158 (2 req, 2.5 kB) |  |  |
| P5 map first frame (route lines) | 444 / 453 (12 req, 496.9 kB) | 242 / 318 (0 req, 0.0 kB) | 130 / 147 (1 req, 1.4 kB) | 314 / 321 (0 req, 0.0 kB) |  |
| P5.ahead map first frame, its file fetched ahead | 445 / 478 (4 req, 91.7 kB) | 313 / 385 (5 req, 129.6 kB) | 130 / 330 (4 req, 2.4 kB) | 314 / 326 (3 req, 31.5 kB) |  |
| P5.first map first frame, first ever |  | 218 / 233 (5 req, 608.3 kB) | 347 / 347 (7 req, 85.6 kB) | 173 / 183 (2 req, 5.9 kB) |  |
| P5b pick a service to its live buses | 258 / 273 (1 req, 0.9 kB) | 241 / 284 (1 req, 1.7 kB) | 191 / 435 (1 req, 1.6 kB) | 105 / 108 (1 req, 1.6 kB) |  |
| P5c map streets drawn | 1027 / 1127 (14 req, 589.2 kB) | 316 / 388 (0 req, 0.0 kB) | 180 / 197 (1 req, 1.4 kB) | 340 / 346 (0 req, 0.0 kB) |  |
| P5c.ahead map streets drawn, its file fetched ahead | 1045 / 1081 (6 req, 183.9 kB) | 424 / 492 (5 req, 175.8 kB) | 622 / 630 (7 req, 178.4 kB) | 405 / 413 (6 req, 176.6 kB) |  |
| P5c.first map streets drawn, first ever |  | 1215 / 1249 (7 req, 3555.9 kB) | 1364 / 1380 (9 req, 3558.5 kB) | 1426 / 1433 (8 req, 3556.7 kB) |  |
| P6 save a profile change | 99 / 99 (1 req, 1.3 kB) | 53 / 69 (1 req, 2.3 kB) | 62 / 66 (1 req, 2.1 kB) | 101 / 105 (1 req, 2.1 kB) |  |
| P6.shown a profile change shown |  |  | 43 / 49 (1 req, 2.1 kB) |  |  |
| P7 widget reload, asked to ready |  | 104 / 118 (1 req, 2.8 kB) | 353 / 361 (5 req, 6.9 kB) |  |  |
| P7.provider widget reload, the provider's own time |  |  | 99 / 102 (5 req, 6.9 kB) |  |  |
| P8 plan a trip to a favourite | 53 / 66 (2 req, 2.1 kB) | 58 / 58 (1 req, 2.3 kB) | 83 / 83 (1 req, 2.1 kB) | 118 / 131 (1 req, 2.1 kB) |  |
| P8.live switch the Live Activity on |  |  | 36 / 40 (0 req, 0.0 kB) |  |  |
| P10 landing page largest paint | 136 / 140 (24 req, 235.6 kB) |  |  |  |  |
| POST /api/auth/anon |  |  |  |  | 66 / 67 (1 req, 1.4 kB) |
| POST /api/auth/anon/web |  |  |  |  | 67 / 67 (1 req, 1.5 kB) |
| POST /api/auth/login |  |  |  |  | 67 / 68 (1 req, 0.9 kB) |
| POST /api/me/import |  |  |  |  | 66 / 67 (1 req, 1.6 kB) |
| POST /api/me/pair-code |  |  |  |  | 65 / 66 (1 req, 0.9 kB) |
| POST /api/me/push |  |  |  |  | 65 / 66 (1 req, 0.9 kB) |
| POST /api/me/signal |  |  |  |  | 67 / 69 (1 req, 1.6 kB) |
| POST /api/me/step |  |  |  |  | 68 / 69 (1 req, 2.4 kB) |
| POST /api/pair |  |  |  |  | 65 / 67 (1 req, 0.9 kB) |
| POST /api/pair/check |  |  |  |  | 65 / 66 (1 req, 0.9 kB) |
| PUT /api/me/profile |  |  |  |  | 67 / 68 (1 req, 2.0 kB) |
| start launch to the first frame, from didFinishLaunching |  |  | 295 / 307 (0 req, 0.0 kB) |  |  |
| start.cold process start to the menu bar text |  |  |  | 159 / 185 (0 req, 0.0 kB) |  |
| start.cold.fix process start to the menu bar text, location at once |  |  |  | 162 / 206 (0 req, 0.0 kB) |  |
| start.cold.nofix process start to the menu bar text, no location in 5 s |  |  |  | 159 / 190 (0 req, 0.0 kB) |  |
| start.cold.speed-profile cold start, speed-profile |  | 154 / 182 (4 req, 7.0 kB) |  |  |  |
| start.cold.verify cold start, verify |  | 191 / 218 (4 req, 7.0 kB) |  |  |  |
| start.process launch to the first frame, from process start |  |  | 569 / 585 (0 req, 0.0 kB) |  |  |

#### wifi, warm

| Path | web | android | ios | mac | api |
| --- | --- | --- | --- | --- | --- |
| DELETE /api/me |  |  |  |  | 26 / 28 (1 req, 1.0 kB) |
| DELETE /api/me/push |  |  |  |  | 28 / 28 (1 req, 0.8 kB) |
| GET /api/arrivals?stop=PGP |  |  |  |  | 28 / 29 (1 req, 1.5 kB) |
| GET /api/auth/config |  |  |  |  | 26 / 27 (1 req, 0.8 kB) |
| GET /api/buses?svc=D2 |  |  |  |  | 27 / 27 (1 req, 1.5 kB) |
| GET /api/campus |  |  |  |  | 30 / 32 (1 req, 16.8 kB) |
| GET /api/health |  |  |  |  | 27 / 28 (1 req, 1.1 kB) |
| GET /api/line?svc=D2&stop=PGP |  |  |  |  | 28 / 30 (1 req, 1.7 kB) |
| GET /api/lines |  |  |  |  | 27 / 28 (1 req, 1.0 kB) |
| GET /api/me |  |  |  |  | 28 / 29 (1 req, 1.0 kB) |
| GET /api/me/choices |  |  |  |  | 26 / 27 (1 req, 0.9 kB) |
| GET /api/me/day |  |  |  |  | 30 / 30 (1 req, 1.4 kB) |
| GET /api/me/devices |  |  |  |  | 25 / 29 (1 req, 1.0 kB) |
| GET /api/me/export |  |  |  |  | 28 / 29 (1 req, 1.6 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 29 / 31 (1 req, 1.9 kB) |
| GET /api/me/next |  |  |  |  | 29 / 32 (1 req, 2.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 28 / 30 (1 req, 2.4 kB) |
| GET /api/me/next?place=mrt |  |  |  |  | 30 / 30 (1 req, 2.1 kB) |
| GET /api/me/notice |  |  |  |  | 27 / 29 (1 req, 0.9 kB) |
| GET /api/me/profile |  |  |  |  | 28 / 29 (1 req, 1.3 kB) |
| GET /api/me/push/key |  |  |  |  | 28 / 28 (1 req, 1.0 kB) |
| GET /api/me/stops?codes=PGP,UTOWN |  |  |  |  | 30 / 31 (1 req, 2.1 kB) |
| GET /api/next?from=PGP&to=UTOWN |  |  |  |  | 28 / 29 (1 req, 1.3 kB) |
| GET /api/status.json |  |  |  |  | 26 / 26 (1 req, 1.1 kB) |
| GET /api/stops/pairs |  |  |  |  | 28 / 29 (1 req, 2.7 kB) |
| GET /api/trip?from=PGP&to=UTOWN |  |  |  |  | 27 / 27 (1 req, 1.3 kB) |
| GET /map/style.json |  |  |  |  | 28 / 29 (1 req, 4.8 kB) |
| P1 fresh install to first card | 1361 / 1378 (36 req, 23.9 kB) | 170 / 176 (5 req, 7.0 kB) | 294 / 300 (5 req, 7.1 kB) |  |  |
| P1.nofix fresh install to first card, no location fix | 1452 / 1460 (33 req, 23.6 kB) | 166 / 173 (4 req, 5.6 kB) | 287 / 306 (4 req, 6.0 kB) |  |  |
| P2 start without an email | 82 / 82 (1 req, 1.1 kB) | 23 / 24 (1 req, 1.6 kB) | 46 / 50 (1 req, 1.5 kB) |  |  |
| P2.frame start without an email, first frame of the next screen |  | 23 / 24 (1 req, 1.6 kB) |  |  |  |
| P2.question start without an email, to the first question |  |  | 45 / 50 (1 req, 1.5 kB) |  |  |
| P3 relaunch to a card on screen, from didFinishLaunching | 36 / 41 (0 req, 0.0 kB) | 24 / 27 (1 req, 2.6 kB) | 77 / 89 (1 req, 2.3 kB) |  |  |
| P3.old relaunch to a card on screen, the kept one 20 minutes old | 35 / 40 (0 req, 0.0 kB) |  |  |  |  |
| P3.popover open the popover to a card |  |  |  | 32 / 33 (0 req, 0.0 kB) |  |
| P3.popover.fix open the popover to a card, location at once |  |  |  | 29 / 33 (0 req, 0.0 kB) |  |
| P3.popover.fresh open the popover to a fresh card |  |  |  | 63 / 67 (1 req, 2.4 kB) |  |
| P3.popover.fresh.fix open the popover to a fresh card, location at once |  |  |  | 62 / 67 (1 req, 2.4 kB) |  |
| P3.popover.fresh.nofix open the popover to a fresh card, no location in 5 s |  |  |  | 64 / 67 (1 req, 2.4 kB) |  |
| P3.popover.nofix open the popover to a card, no location in 5 s |  |  |  | 30 / 33 (0.5 req, 0.2 kB) |  |
| P3b relaunch to a fresh card, from didFinishLaunching | 122 / 123 (3 req, 7.1 kB) | 56 / 62 (1 req, 2.6 kB) | 103 / 108 (1 req, 2.3 kB) |  |  |
| P3b.nofix relaunch to a fresh card, from didFinishLaunching, no location fix | 172 / 174 (2 req, 6.4 kB) | 60 / 61 (1 req, 2.6 kB) | 103 / 117 (1 req, 2.3 kB) |  |  |
| P3b.old relaunch to a fresh card, the kept one 20 minutes old | 121 / 123 (3 req, 7.2 kB) |  |  |  |  |
| P4.nearby open Nearby | 183 / 185 (1 req, 1.2 kB) | 159 / 169 (1 req, 2.0 kB) | 96 / 97 (1.5 req, 2.3 kB) | 28 / 42 (0.5 req, 0.2 kB) |  |
| P4.nearby.nofix open Nearby, no location fix | 1784 / 1784 (2 req, 8.6 kB) | 1587 / 1588 (1 req, 2.0 kB) | 96 / 97 (1 req, 1.4 kB) |  |  |
| P4.now back to Now | 182 / 183 (2 req, 2.4 kB) | 170 / 185 (1 req, 2.6 kB) | 69 / 81 (1 req, 2.4 kB) | 32 / 33 (0.5 req, 0.2 kB) |  |
| P4.now.fresh back to Now, a fresh card |  | 171 / 185 (1 req, 2.6 kB) |  |  |  |
| P4.now.fresh.nofix back to Now, a fresh card, no location fix |  | 172 / 185 (1 req, 2.6 kB) |  |  |  |
| P4.now.nofix back to Now, no location fix | 182 / 183 (0 req, 0.0 kB) | 172 / 185 (1 req, 2.6 kB) | 706 / 764 (1 req, 2.4 kB) |  |  |
| P4.settings open Settings | 182 / 182 (4 req, 1.1 kB) | 151 / 167 (4 req, 5.2 kB) | 63 / 63 (4 req, 4.4 kB) | 32 / 36 (0 req, 0.0 kB) |  |
| P4.stops open Stops | 182 / 183 (1 req, 0.6 kB) | 150 / 180 (0 req, 0.0 kB) | 96 / 97 (1 req, 1.4 kB) |  |  |
| P5 map first frame (route lines) | 405 / 523 (1 req, 7.4 kB) | 190 / 222 (0 req, 0.0 kB) | 47 / 48 (2 req, 1.5 kB) | 67 / 75 (0 req, 0.0 kB) |  |
| P5b pick a service to its live buses | 169 / 260 (1 req, 0.9 kB) | 177 / 218 (1 req, 1.6 kB) | 79 / 222 (1 req, 1.6 kB) | 55 / 67 (1 req, 1.5 kB) |  |
| P5c map streets drawn | 948 / 965 (1 req, 7.4 kB) | 295 / 368 (0 req, 0.0 kB) | 47 / 48 (2 req, 1.5 kB) | 84 / 98 (0 req, 0.0 kB) |  |
| P6 save a profile change | 99 / 114 (1 req, 1.3 kB) | 52 / 55 (1 req, 2.3 kB) | 59 / 60 (1 req, 2.1 kB) | 62 / 65 (1 req, 2.1 kB) |  |
| P6.shown a profile change shown |  |  | 42 / 43 (1 req, 2.1 kB) |  |  |
| P7 widget reload, asked to ready |  | 41 / 46 (1 req, 2.5 kB) | 60 / 62 (1 req, 2.4 kB) |  |  |
| P7.provider widget reload, the provider's own time |  |  | 38 / 40 (1 req, 2.4 kB) |  |  |
| P8 plan a trip to a favourite | 50 / 66 (2 req, 2.1 kB) | 53 / 55 (1 req, 2.3 kB) | 82 / 83 (1 req, 2.1 kB) | 35 / 42 (1 req, 0.3 kB) |  |
| P8.live switch the Live Activity on |  |  | 12 / 13 (0 req, 0.0 kB) |  |  |
| P10 landing page largest paint | 138 / 140 (19 req, 19.3 kB) |  |  |  |  |
| POST /api/auth/anon |  |  |  |  | 27 / 29 (1 req, 1.4 kB) |
| POST /api/auth/anon/web |  |  |  |  | 28 / 29 (1 req, 1.5 kB) |
| POST /api/auth/login |  |  |  |  | 29 / 30 (1 req, 0.9 kB) |
| POST /api/me/import |  |  |  |  | 28 / 29 (1 req, 1.6 kB) |
| POST /api/me/pair-code |  |  |  |  | 28 / 29 (1 req, 0.9 kB) |
| POST /api/me/push |  |  |  |  | 27 / 28 (1 req, 0.9 kB) |
| POST /api/me/signal |  |  |  |  | 28 / 29 (1 req, 1.6 kB) |
| POST /api/me/step |  |  |  |  | 27 / 29 (1 req, 2.4 kB) |
| POST /api/pair |  |  |  |  | 26 / 28 (1 req, 0.9 kB) |
| POST /api/pair/check |  |  |  |  | 28 / 29 (1 req, 0.9 kB) |
| PUT /api/me/profile |  |  |  |  | 28 / 30 (1 req, 2.0 kB) |
| start launch to the first frame, from didFinishLaunching |  |  | 76 / 89 (1 req, 2.3 kB) |  |  |
| start.warm.speed-profile warm start, speed-profile |  | 18 / 23 (1 req, 2.6 kB) |  |  |  |
| start.warm.verify warm start, verify |  | 24 / 27 (1 req, 2.6 kB) |  |  |  |

#### slow4g, cold

| Path | web | android | ios | mac | api |
| --- | --- | --- | --- | --- | --- |
| DELETE /api/me |  |  |  |  | 463 / 463 (1 req, 1.0 kB) |
| DELETE /api/me/push |  |  |  |  | 462 / 463 (1 req, 0.8 kB) |
| GET /api/arrivals?stop=PGP |  |  |  |  | 465 / 466 (1 req, 1.5 kB) |
| GET /api/auth/config |  |  |  |  | 461 / 462 (1 req, 0.8 kB) |
| GET /api/buses?svc=D2 |  |  |  |  | 464 / 465 (1 req, 1.5 kB) |
| GET /api/campus |  |  |  |  | 542 / 543 (1 req, 16.8 kB) |
| GET /api/health |  |  |  |  | 462 / 463 (1 req, 1.1 kB) |
| GET /api/line?svc=D2&stop=PGP |  |  |  |  | 466 / 468 (1 req, 1.6 kB) |
| GET /api/lines |  |  |  |  | 463 / 467 (1 req, 1.1 kB) |
| GET /api/me |  |  |  |  | 463 / 467 (1 req, 1.0 kB) |
| GET /api/me/choices |  |  |  |  | 463 / 463 (1 req, 0.9 kB) |
| GET /api/me/day |  |  |  |  | 463 / 464 (1 req, 1.4 kB) |
| GET /api/me/devices |  |  |  |  | 462 / 463 (1 req, 1.0 kB) |
| GET /api/me/export |  |  |  |  | 466 / 467 (1 req, 1.7 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 466 / 467 (1 req, 1.9 kB) |
| GET /api/me/next |  |  |  |  | 469 / 473 (1 req, 2.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 468 / 470 (1 req, 2.4 kB) |
| GET /api/me/next?place=mrt |  |  |  |  | 468 / 469 (1 req, 2.1 kB) |
| GET /api/me/notice |  |  |  |  | 462 / 464 (1 req, 0.9 kB) |
| GET /api/me/profile |  |  |  |  | 462 / 464 (1 req, 1.3 kB) |
| GET /api/me/push/key |  |  |  |  | 462 / 462 (1 req, 1.0 kB) |
| GET /api/me/stops?codes=PGP,UTOWN |  |  |  |  | 466 / 468 (1 req, 2.1 kB) |
| GET /api/next?from=PGP&to=UTOWN |  |  |  |  | 464 / 465 (1 req, 1.4 kB) |
| GET /api/status.json |  |  |  |  | 462 / 462 (1 req, 1.1 kB) |
| GET /api/stops/pairs |  |  |  |  | 470 / 471 (1 req, 2.7 kB) |
| GET /api/trip?from=PGP&to=UTOWN |  |  |  |  | 463 / 465 (1 req, 1.4 kB) |
| GET /map/style.json |  |  |  |  | 481 / 482 (1 req, 4.8 kB) |
| P1 fresh install to first card | 2722 / 2769 (33 req, 145.7 kB) | 823 / 844 (3 req, 5.1 kB) | 1074 / 1107 (2 req, 2.5 kB) | 644 / 696 (3 req, 4.1 kB) |  |
| P1.nofix fresh install to first card, no location fix | 2824 / 2833 (32 req, 145.3 kB) | 496 / 540 (2 req, 3.9 kB) | 1051 / 1079 (2 req, 3.2 kB) |  |  |
| P1.pair first run with a pairing code, to the first card |  |  |  | 646 / 686 (3 req, 4.8 kB) |  |
| P2 start without an email | 82 / 82 (1 req, 0.9 kB) | 38 / 40 (0 req, 0.4 kB) | 100 / 101 (0 req, 0.0 kB) | 35 / 37 (0 req, 0.0 kB) |  |
| P2.frame start without an email, first frame of the next screen |  | 38 / 40 (0 req, 0.4 kB) |  |  |  |
| P2.pair pairing code to the next screen |  |  |  | 217 / 222 (1 req, 1.0 kB) |  |
| P2.question start without an email, to the first question |  |  | 100 / 101 (0 req, 0.0 kB) |  |  |
| P3 relaunch to a card on screen, from didFinishLaunching | 1522 / 1548 (39 req, 192.4 kB) | 153 / 182 (0 req, 0.8 kB) | 282 / 296 (0 req, 0.0 kB) | 266 / 274 (0 req, 0.0 kB) |  |
| P3.fix relaunch to a card in the popover, location at once |  |  |  | 270 / 351 (0 req, 0.0 kB) |  |
| P3.fresh relaunch to a fresh card |  |  |  | 609 / 655 (3 req, 5.3 kB) |  |
| P3.fresh.fix relaunch to a fresh card, location at once |  |  |  | 613 / 709 (3 req, 5.3 kB) |  |
| P3.fresh.nofix relaunch to a fresh card, no location in 5 s |  |  |  | 627 / 678 (2 req, 3.8 kB) |  |
| P3.nofix relaunch to a card in the popover, no location in 5 s |  |  |  | 267 / 320 (0 req, 0.0 kB) |  |
| P3.old relaunch to a card on screen, the kept one 20 min old | 40 / 42 (0 req, 0.0 kB) | 155 / 165 (4 req, 6.6 kB) | 255 / 259 (0 req, 0.0 kB) |  |  |
| P3.old.fix relaunch to the old card, 20 minutes old, location at once |  |  |  | 245 / 296 (0 req, 0.0 kB) |  |
| P3.popover open the popover to a card |  |  |  | 60 / 69 (3 req, 5.3 kB) |  |
| P3.popover.fix open the popover to a card, location at once |  |  |  | 72 / 103 (3 req, 5.3 kB) |  |
| P3.popover.fresh open the popover to a fresh card |  |  |  | 135 / 145 (3 req, 5.3 kB) |  |
| P3.popover.fresh.fix open the popover to a fresh card, location at once |  |  |  | 130 / 137 (3 req, 5.3 kB) |  |
| P3.popover.fresh.nofix open the popover to a fresh card, no location in 5 s |  |  |  | 123 / 140 (2 req, 3.8 kB) |  |
| P3.popover.nofix open the popover to a card, no location in 5 s |  |  |  | 63 / 69 (2 req, 3.8 kB) |  |
| P3.process relaunch to a card on screen, from process start |  |  | 553 / 569 (0 req, 0.0 kB) |  |  |
| P3b relaunch to a fresh card, from didFinishLaunching | 1522 / 1548 (39.5 req, 192.4 kB) | 531 / 552 (2 req, 5.0 kB) | 813 / 833 (2 req, 3.8 kB) | 266 / 274 (0 req, 0.0 kB) |  |
| P3b.fix relaunch to today's list, location at once |  |  |  | 270 / 351 (0 req, 0.0 kB) |  |
| P3b.nofix relaunch to a fresh card, from didFinishLaunching, no location fix | 1525 / 1545 (39 req, 193.2 kB) | 539 / 555 (1 req, 3.3 kB) | 804 / 830 (1 req, 2.3 kB) | 267 / 338 (0 req, 0.0 kB) |  |
| P3b.old relaunch to a fresh card, the kept one 20 min old | 543 / 555 (3 req, 11.4 kB) | 549 / 555 (4 req, 6.6 kB) | 824 / 831 (2 req, 3.8 kB) |  |  |
| P3b.old.fix relaunch to a fresh card, the kept one 20 minutes old, location at once |  |  |  | 627 / 635 (3 req, 5.2 kB) |  |
| P3b.process relaunch to a fresh card, from process start |  |  | 1086 / 1108 (2 req, 3.8 kB) |  |  |
| P3b.process.nofix relaunch to a fresh card, from process start, no location fix |  |  | 1079 / 1094 (1 req, 2.3 kB) |  |  |
| P4.nearby open Nearby | 318 / 318 (1 req, 1.2 kB) | 235 / 251 (1 req, 2.0 kB) | 339 / 351 (1 req, 1.9 kB) | 527 / 534 (1 req, 2.0 kB) |  |
| P4.nearby.fix open Nearby, location at once |  |  |  | 540 / 544 (1 req, 2.0 kB) |  |
| P4.nearby.nofix open Nearby, no location fix | 1917 / 1918 (1 req, 1.2 kB) | 1753 / 1776 (1 req, 2.1 kB) | 1894 / 1929 (1 req, 2.0 kB) | 2045 / 2100 (1 req, 2.0 kB) |  |
| P4.now back to Now | 182 / 182 (0 req, 0.2 kB) |  | 58 / 64 (0 req, 0.0 kB) | 25 / 28 (0 req, 0.0 kB) |  |
| P4.now.nofix back to Now, no location fix | 182 / 182 (0 req, 0.0 kB) |  | 91 / 101 (0 req, 0.0 kB) |  |  |
| P4.settings open Settings | 182 / 182 (0 req, 0.3 kB) | 151 / 168 (4 req, 5.2 kB) | 129 / 132 (0 req, 0.0 kB) | 657 / 662 (3 req, 3.4 kB) |  |
| P4.stops open Stops | 414 / 416 (3 req, 17.9 kB) | 219 / 228 (1 req, 1.3 kB) | 295 / 300 (2 req, 2.5 kB) |  |  |
| P5 map first frame (route lines) | 2360 / 2380 (11 req, 388.4 kB) | 236 / 269 (0 req, 0.0 kB) | 122 / 147 (1 req, 0.7 kB) | 319 / 337 (3 req, 5.3 kB) |  |
| P5.ahead map first frame, its file fetched ahead | 640 / 688 (4 req, 42.6 kB) | 292 / 362 (0 req, 0.0 kB) | 222 / 330 (2 req, 2.4 kB) | 320 / 328 (0 req, 0.0 kB) |  |
| P5.first map first frame, first ever |  | 370 / 469 (2 req, 52.8 kB) | 479 / 497 (3 req, 7.3 kB) | 583 / 605 (2 req, 5.9 kB) |  |
| P5b pick a service to its live buses | 284 / 307 (1 req, 0.9 kB) | 366 / 400 (1 req, 1.7 kB) | 250 / 419 (1 req, 1.6 kB) | 508 / 511 (1 req, 1.6 kB) |  |
| P5c map streets drawn | 4048 / 4061 (14 req, 589.3 kB) | 291 / 332 (0 req, 0.0 kB) | 180 / 197 (1 req, 1.4 kB) | 346 / 362 (3 req, 5.3 kB) |  |
| P5c.ahead map streets drawn, its file fetched ahead | 1872 / 1895 (6 req, 184.0 kB) | 1529 / 1547 (5 req, 175.8 kB) | 1680 / 1697 (7 req, 178.4 kB) | 1514 / 1524 (6 req, 176.6 kB) |  |
| P5c.first map streets drawn, first ever |  | 18349 / 18614 (7 req, 3555.9 kB) | 18856 / 18880 (9 req, 3558.5 kB) | 19169 / 19180 (8 req, 3556.7 kB) |  |
| P6 save a profile change | 265 / 266 (1 req, 1.3 kB) | 202 / 203 (1 req, 2.3 kB) | 230 / 231 (1 req, 2.1 kB) | 510 / 516 (1 req, 2.1 kB) |  |
| P6.shown a profile change shown |  |  | 47 / 48 (0 req, 0.0 kB) |  |  |
| P7 widget reload, asked to ready |  | 512 / 518 (1 req, 2.8 kB) | 769 / 780 (5 req, 6.9 kB) |  |  |
| P7.provider widget reload, the provider's own time |  |  | 517 / 527 (5 req, 6.9 kB) |  |  |
| P8 plan a trip to a favourite | 199 / 199 (2 req, 2.2 kB) | 193 / 199 (1 req, 2.3 kB) | 233 / 233 (1 req, 2.1 kB) | 513 / 519 (1 req, 2.1 kB) |  |
| P8.live switch the Live Activity on |  |  | 36 / 38 (0 req, 0.0 kB) |  |  |
| P10 landing page largest paint | 792 / 804 (24 req, 235.6 kB) |  |  |  |  |
| POST /api/auth/anon |  |  |  |  | 465 / 467 (1 req, 1.4 kB) |
| POST /api/auth/anon/web |  |  |  |  | 465 / 466 (1 req, 1.5 kB) |
| POST /api/auth/login |  |  |  |  | 465 / 468 (1 req, 0.9 kB) |
| POST /api/me/import |  |  |  |  | 464 / 465 (1 req, 1.6 kB) |
| POST /api/me/pair-code |  |  |  |  | 463 / 464 (1 req, 0.9 kB) |
| POST /api/me/push |  |  |  |  | 463 / 464 (1 req, 0.9 kB) |
| POST /api/me/signal |  |  |  |  | 466 / 467 (1 req, 1.6 kB) |
| POST /api/me/step |  |  |  |  | 470 / 471 (1 req, 2.4 kB) |
| POST /api/pair |  |  |  |  | 463 / 465 (1 req, 0.9 kB) |
| POST /api/pair/check |  |  |  |  | 462 / 463 (1 req, 0.9 kB) |
| PUT /api/me/profile |  |  |  |  | 471 / 471 (1 req, 2.0 kB) |
| start launch to the first frame, from didFinishLaunching |  |  | 281 / 296 (0 req, 0.0 kB) |  |  |
| start.cold process start to the menu bar text |  |  |  | 154 / 165 (0 req, 0.0 kB) |  |
| start.cold.fix process start to the menu bar text, location at once |  |  |  | 163 / 214 (0 req, 0.0 kB) |  |
| start.cold.nofix process start to the menu bar text, no location in 5 s |  |  |  | 158 / 164 (0 req, 0.0 kB) |  |
| start.cold.speed-profile cold start, speed-profile |  | 159 / 301 (0 req, 0.0 kB) |  |  |  |
| start.cold.verify cold start, verify |  | 189 / 225 (0 req, 0.8 kB) |  |  |  |
| start.process launch to the first frame, from process start |  |  | 553 / 569 (0 req, 0.0 kB) |  |  |

#### slow4g, warm

| Path | web | android | ios | mac | api |
| --- | --- | --- | --- | --- | --- |
| DELETE /api/me |  |  |  |  | 162 / 163 (1 req, 1.0 kB) |
| DELETE /api/me/push |  |  |  |  | 162 / 163 (1 req, 0.8 kB) |
| GET /api/arrivals?stop=PGP |  |  |  |  | 162 / 163 (1 req, 1.5 kB) |
| GET /api/auth/config |  |  |  |  | 162 / 163 (1 req, 0.8 kB) |
| GET /api/buses?svc=D2 |  |  |  |  | 163 / 164 (1 req, 1.5 kB) |
| GET /api/campus |  |  |  |  | 240 / 240 (1 req, 16.8 kB) |
| GET /api/health |  |  |  |  | 161 / 163 (1 req, 1.1 kB) |
| GET /api/line?svc=D2&stop=PGP |  |  |  |  | 164 / 164 (1 req, 1.7 kB) |
| GET /api/lines |  |  |  |  | 161 / 162 (1 req, 1.0 kB) |
| GET /api/me |  |  |  |  | 162 / 163 (1 req, 1.0 kB) |
| GET /api/me/choices |  |  |  |  | 161 / 162 (1 req, 0.9 kB) |
| GET /api/me/day |  |  |  |  | 163 / 164 (1 req, 1.4 kB) |
| GET /api/me/devices |  |  |  |  | 161 / 162 (1 req, 1.0 kB) |
| GET /api/me/export |  |  |  |  | 164 / 165 (1 req, 1.7 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 167 / 170 (1 req, 1.9 kB) |
| GET /api/me/next |  |  |  |  | 169 / 172 (1 req, 2.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 171 / 174 (1 req, 2.4 kB) |
| GET /api/me/next?place=mrt |  |  |  |  | 168 / 170 (1 req, 2.1 kB) |
| GET /api/me/notice |  |  |  |  | 161 / 161 (1 req, 0.9 kB) |
| GET /api/me/profile |  |  |  |  | 161 / 162 (1 req, 1.3 kB) |
| GET /api/me/push/key |  |  |  |  | 162 / 163 (1 req, 1.0 kB) |
| GET /api/me/stops?codes=PGP,UTOWN |  |  |  |  | 168 / 169 (1 req, 2.1 kB) |
| GET /api/next?from=PGP&to=UTOWN |  |  |  |  | 161 / 162 (1 req, 1.3 kB) |
| GET /api/status.json |  |  |  |  | 161 / 162 (1 req, 1.1 kB) |
| GET /api/stops/pairs |  |  |  |  | 168 / 169 (1 req, 2.7 kB) |
| GET /api/trip?from=PGP&to=UTOWN |  |  |  |  | 161 / 162 (1 req, 1.3 kB) |
| GET /map/style.json |  |  |  |  | 180 / 181 (1 req, 4.8 kB) |
| P1 fresh install to first card | 1908 / 1937 (31 req, 26.6 kB) | 301 / 334 (4 req, 5.6 kB) | 392 / 412 (3 req, 4.3 kB) |  |  |
| P1.nofix fresh install to first card, no location fix | 2004 / 2025 (29 req, 22.0 kB) | 287 / 298 (3 req, 4.3 kB) | 394 / 407 (2 req, 3.2 kB) |  |  |
| P2 start without an email | 82 / 83 (1 req, 0.4 kB) | 22 / 26 (0 req, 0.4 kB) | 45 / 49 (0 req, 0.0 kB) |  |  |
| P2.frame start without an email, first frame of the next screen |  | 22 / 26 (0 req, 0.4 kB) |  |  |  |
| P2.question start without an email, to the first question |  |  | 45 / 49 (0 req, 0.0 kB) |  |  |
| P3 relaunch to a card on screen, from didFinishLaunching | 40 / 40 (0 req, 0.0 kB) | 23 / 26 (1 req, 2.6 kB) | 70 / 77 (0 req, 0.0 kB) |  |  |
| P3.old relaunch to a card on screen, the kept one 20 minutes old | 38 / 40 (0 req, 0.0 kB) |  |  |  |  |
| P3.popover open the popover to a card |  |  |  | 29 / 34 (0 req, 0.0 kB) |  |
| P3.popover.fix open the popover to a card, location at once |  |  |  | 31 / 33 (0 req, 0.0 kB) |  |
| P3.popover.fresh open the popover to a fresh card |  |  |  | 208 / 217 (1 req, 2.4 kB) |  |
| P3.popover.fresh.fix open the popover to a fresh card, location at once |  |  |  | 209 / 215 (1 req, 2.4 kB) |  |
| P3.popover.fresh.nofix open the popover to a fresh card, no location in 5 s |  |  |  | 202 / 208 (1 req, 2.4 kB) |  |
| P3.popover.nofix open the popover to a card, no location in 5 s |  |  |  | 31 / 32 (0 req, 0.0 kB) |  |
| P3b relaunch to a fresh card, from didFinishLaunching | 555 / 556 (3 req, 11.2 kB) | 199 / 207 (1 req, 2.6 kB) | 247 / 286 (1 req, 2.4 kB) |  |  |
| P3b.nofix relaunch to a fresh card, from didFinishLaunching, no location fix | 555 / 556 (2 req, 6.4 kB) | 196 / 198 (1 req, 2.6 kB) | 247 / 576 (1 req, 2.3 kB) |  |  |
| P3b.old relaunch to a fresh card, the kept one 20 minutes old | 541 / 554 (3 req, 11.4 kB) |  |  |  |  |
| P4.nearby open Nearby | 317 / 318 (1 req, 1.2 kB) | 152 / 166 (1 req, 2.0 kB) | 96 / 97 (0 req, 0.0 kB) | 28 / 33 (0 req, 0.0 kB) |  |
| P4.nearby.nofix open Nearby, no location fix | 1917 / 1918 (2 req, 8.6 kB) | 1722 / 1748 (1 req, 2.0 kB) | 96 / 97 (0 req, 0.0 kB) |  |  |
| P4.now back to Now | 182 / 183 (0 req, 0.2 kB) | 169 / 170 (1 req, 2.6 kB) | 64 / 64 (0 req, 0.0 kB) | 23 / 32 (0 req, 0.0 kB) |  |
| P4.now.fresh back to Now, a fresh card |  | 189 / 190 (1 req, 2.6 kB) |  |  |  |
| P4.now.fresh.nofix back to Now, a fresh card, no location fix |  | 188 / 201 (1 req, 2.6 kB) |  |  |  |
| P4.now.nofix back to Now, no location fix | 182 / 182 (0 req, 0.0 kB) | 174 / 185 (1 req, 2.6 kB) | 393 / 698 (0 req, 0.0 kB) |  |  |
| P4.settings open Settings | 182 / 182 (0 req, 0.3 kB) | 150 / 151 (4 req, 5.2 kB) | 63 / 64 (0 req, 0.0 kB) | 29 / 34 (0 req, 0.0 kB) |  |
| P4.stops open Stops | 182 / 183 (0 req, 0.1 kB) | 152 / 167 (0 req, 0.0 kB) | 96 / 97 (0 req, 0.0 kB) |  |  |
| P5 map first frame (route lines) | 408 / 428 (0 req, 0.0 kB) | 202 / 231 (0 req, 0.0 kB) | 47 / 48 (0 req, 0.0 kB) | 69 / 84 (0 req, 0.0 kB) |  |
| P5b pick a service to its live buses | 292 / 304 (1 req, 0.8 kB) | 293 / 304 (1 req, 1.6 kB) | 202 / 207 (1 req, 1.6 kB) | 199 / 207 (1 req, 1.5 kB) |  |
| P5c map streets drawn | 971 / 994 (0 req, 0.0 kB) | 315 / 383 (0 req, 0.0 kB) | 47 / 48 (0 req, 0.0 kB) | 87 / 110 (0 req, 0.0 kB) |  |
| P6 save a profile change | 265 / 266 (1 req, 1.5 kB) | 202 / 202 (1 req, 2.3 kB) | 226 / 227 (1 req, 2.1 kB) | 209 / 216 (1 req, 2.1 kB) |  |
| P6.shown a profile change shown |  |  | 34 / 43 (0 req, 0.0 kB) |  |  |
| P7 widget reload, asked to ready |  | 188 / 194 (1 req, 2.5 kB) | 201 / 205 (1 req, 2.4 kB) |  |  |
| P7.provider widget reload, the provider's own time |  |  | 181 / 185 (1 req, 2.4 kB) |  |  |
| P8 plan a trip to a favourite | 199 / 199 (2 req, 2.1 kB) | 185 / 186 (1 req, 2.4 kB) | 216 / 216 (1 req, 2.1 kB) | 26 / 32 (0 req, 0.0 kB) |  |
| P8.live switch the Live Activity on |  |  | 12 / 12 (0 req, 0.0 kB) |  |  |
| P10 landing page largest paint | 744 / 748 (19 req, 19.4 kB) |  |  |  |  |
| POST /api/auth/anon |  |  |  |  | 164 / 166 (1 req, 1.4 kB) |
| POST /api/auth/anon/web |  |  |  |  | 164 / 167 (1 req, 1.5 kB) |
| POST /api/auth/login |  |  |  |  | 165 / 165 (1 req, 0.9 kB) |
| POST /api/me/import |  |  |  |  | 166 / 167 (1 req, 1.6 kB) |
| POST /api/me/pair-code |  |  |  |  | 162 / 163 (1 req, 0.9 kB) |
| POST /api/me/push |  |  |  |  | 163 / 164 (1 req, 0.9 kB) |
| POST /api/me/signal |  |  |  |  | 166 / 167 (1 req, 1.6 kB) |
| POST /api/me/step |  |  |  |  | 172 / 173 (1 req, 2.4 kB) |
| POST /api/pair |  |  |  |  | 162 / 163 (1 req, 0.9 kB) |
| POST /api/pair/check |  |  |  |  | 161 / 161 (1 req, 0.9 kB) |
| PUT /api/me/profile |  |  |  |  | 170 / 171 (1 req, 2.0 kB) |
| start launch to the first frame, from didFinishLaunching |  |  | 70 / 76 (0 req, 0.0 kB) |  |  |
| start.warm.speed-profile warm start, speed-profile |  | 20 / 24 (1 req, 2.6 kB) |  |  |  |
| start.warm.verify warm start, verify |  | 23 / 25 (1 req, 2.6 kB) |  |  |  |

#### none, cold

| Path | api |
| --- | --- |
| DELETE /api/me | 0.081 / 0.087 (1 req, 0.0 kB) |
| DELETE /api/me/push | 0.042 / 0.044 (1 req, 0.0 kB) |
| GET /api/arrivals?stop=PGP | 0.113 / 0.124 (1 req, 1.9 kB) |
| GET /api/auth/config | 0.013 / 0.016 (1 req, 0.0 kB) |
| GET /api/buses?svc=D2 | 0.135 / 0.152 (1 req, 1.9 kB) |
| GET /api/campus | 0.041 / 0.046 (1 req, 106.2 kB) |
| GET /api/health | 0.024 / 0.029 (1 req, 0.6 kB) |
| GET /api/line?svc=D2&stop=PGP | 0.224 / 0.234 (1 req, 2.2 kB) |
| GET /api/lines | 0.594 / 0.627 (1 req, 0.4 kB) |
| GET /api/me | 0.047 / 0.051 (1 req, 0.1 kB) |
| GET /api/me/choices | 0.049 / 0.052 (1 req, 0.0 kB) |
| GET /api/me/day | 0.114 / 0.122 (1 req, 0.9 kB) |
| GET /api/me/devices | 0.046 / 0.049 (1 req, 0.1 kB) |
| GET /api/me/export | 0.097 / 0.103 (1 req, 1.3 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 | 0.260 / 0.283 (1 req, 4.6 kB) |
| GET /api/me/next | 0.347 / 0.374 (1 req, 4.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 | 0.455 / 0.489 (1 req, 4.3 kB) |
| GET /api/me/next?place=mrt | 0.303 / 0.324 (1 req, 3.4 kB) |
| GET /api/me/notice | 0.043 / 0.045 (1 req, 0.0 kB) |
| GET /api/me/profile | 0.049 / 0.053 (1 req, 0.7 kB) |
| GET /api/me/push/key | 0.043 / 0.046 (1 req, 0.1 kB) |
| GET /api/me/stops?codes=PGP,UTOWN | 0.284 / 0.305 (1 req, 5.7 kB) |
| GET /api/next?from=PGP&to=UTOWN | 0.129 / 0.141 (1 req, 1.5 kB) |
| GET /api/status.json | 0.030 / 0.035 (1 req, 0.4 kB) |
| GET /api/stops/pairs | 0.059 / 0.063 (1 req, 7.8 kB) |
| GET /api/trip?from=PGP&to=UTOWN | 0.127 / 0.136 (1 req, 1.5 kB) |
| GET /map/style.json | 0.014 / 0.017 (1 req, 66.9 kB) |
| POST /api/auth/anon | 0.051 / 0.056 (1 req, 0.7 kB) |
| POST /api/auth/anon/web | 0.049 / 0.055 (1 req, 0.6 kB) |
| POST /api/auth/login | 0.447 / 0.474 (1 req, 0.1 kB) |
| POST /api/me/import | 0.083 / 0.087 (1 req, 1.0 kB) |
| POST /api/me/pair-code | 0.048 / 0.052 (1 req, 0.0 kB) |
| POST /api/me/push | 0.051 / 0.054 (1 req, 0.0 kB) |
| POST /api/me/signal | 0.434 / 0.457 (1 req, 1.2 kB) |
| POST /api/me/step | 0.411 / 0.439 (1 req, 4.3 kB) |
| POST /api/pair | 0.072 / 0.077 (1 req, 0.1 kB) |
| POST /api/pair/check | 0.024 / 0.027 (1 req, 0.1 kB) |
| PUT /api/me/profile | 0.071 / 0.077 (1 req, 0.7 kB) |

#### none, warm

| Path | api |
| --- | --- |
| DELETE /api/me | 0.083 / 0.088 (1 req, 0.0 kB) |
| DELETE /api/me/push | 0.041 / 0.044 (1 req, 0.0 kB) |
| GET /api/arrivals?stop=PGP | 0.059 / 0.063 (1 req, 1.9 kB) |
| GET /api/auth/config | 0.012 / 0.014 (1 req, 0.0 kB) |
| GET /api/buses?svc=D2 | 0.047 / 0.051 (1 req, 1.9 kB) |
| GET /api/campus | 0.040 / 0.045 (1 req, 106.2 kB) |
| GET /api/health | 0.023 / 0.025 (1 req, 0.6 kB) |
| GET /api/line?svc=D2&stop=PGP | 0.081 / 0.088 (1 req, 2.2 kB) |
| GET /api/lines | 0.148 / 0.158 (1 req, 0.4 kB) |
| GET /api/me | 0.046 / 0.050 (1 req, 0.1 kB) |
| GET /api/me/choices | 0.048 / 0.051 (1 req, 0.0 kB) |
| GET /api/me/day | 0.100 / 0.108 (1 req, 0.9 kB) |
| GET /api/me/devices | 0.045 / 0.048 (1 req, 0.1 kB) |
| GET /api/me/export | 0.099 / 0.104 (1 req, 1.3 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 | 0.167 / 0.175 (1 req, 4.6 kB) |
| GET /api/me/next | 0.285 / 0.313 (1 req, 4.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 | 0.353 / 0.372 (1 req, 4.3 kB) |
| GET /api/me/next?place=mrt | 0.242 / 0.265 (1 req, 3.4 kB) |
| GET /api/me/notice | 0.042 / 0.046 (1 req, 0.0 kB) |
| GET /api/me/profile | 0.047 / 0.051 (1 req, 0.7 kB) |
| GET /api/me/push/key | 0.042 / 0.046 (1 req, 0.1 kB) |
| GET /api/me/stops?codes=PGP,UTOWN | 0.192 / 0.203 (1 req, 5.7 kB) |
| GET /api/next?from=PGP&to=UTOWN | 0.075 / 0.082 (1 req, 1.5 kB) |
| GET /api/status.json | 0.029 / 0.032 (1 req, 0.4 kB) |
| GET /api/stops/pairs | 0.058 / 0.064 (1 req, 7.8 kB) |
| GET /api/trip?from=PGP&to=UTOWN | 0.073 / 0.078 (1 req, 1.5 kB) |
| GET /map/style.json | 0.014 / 0.016 (1 req, 66.9 kB) |
| POST /api/auth/anon | 0.050 / 0.056 (1 req, 0.7 kB) |
| POST /api/auth/anon/web | 0.049 / 0.053 (1 req, 0.6 kB) |
| POST /api/auth/login | 0.461 / 0.483 (1 req, 0.1 kB) |
| POST /api/me/import | 0.082 / 0.089 (1 req, 1.0 kB) |
| POST /api/me/pair-code | 0.047 / 0.051 (1 req, 0.0 kB) |
| POST /api/me/push | 0.050 / 0.054 (1 req, 0.0 kB) |
| POST /api/me/signal | 0.387 / 0.408 (1 req, 1.2 kB) |
| POST /api/me/step | 0.360 / 0.379 (1 req, 4.3 kB) |
| POST /api/pair | 0.072 / 0.078 (1 req, 0.1 kB) |
| POST /api/pair/check | 0.024 / 0.025 (1 req, 0.1 kB) |
| PUT /api/me/profile | 0.070 / 0.076 (1 req, 0.7 kB) |
