# Measuring performance

`scripts/perf/` times every path a user waits for, against the dev stub (a
fake feed: rule 2 holds, and nothing here ever calls NUS, LTA or
terminus.run). Use it before and after a change meant to make something
faster. Nothing in CI asserts on a time: `apps/api/test/perf-harness.test.js`
tests the link's maths with a fake clock.

## Running it

`pnpm install`, `pnpm exec playwright install chromium-headless-shell`, and
the street map in `dev/map/` ([dev-stub.md](agents/dev-stub.md)). Each runner
starts and stops its own stub and links on ports 8801 to 8809, so run one at
a time, with nothing heavy beside it. `PERF_PORT=8870` moves them to 8870 to
8878, and `api.mjs --port N` moves its own to N to N + 8.

```bash
node scripts/perf/api.mjs                       # every API route, about a minute
node scripts/perf/web.mjs --profile wifi        # the web app, about 5 min
node scripts/perf/web.mjs --profile slow4g      # about 8 min
node scripts/perf/mac.mjs                       # the Mac app, both profiles
node scripts/perf/report.mjs build/perf         # Markdown tables from result files
```

Results go to `build/perf/` (not in git; `--out` moves them), each link's log
to `logs/` beside them. `--runs N` takes more runs than 10. `web.mjs` also takes `--group
landing|firstRun|app|map|firstRun.nofix|app.nofix` and `--temp cold|warm` for a
part of it; `api.mjs --only <text>` takes the routes
whose name has that text, and `--profile none|wifi|slow4g` a part of its run.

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
- It also does what Cloudflare's edge does and the stub does not: compresses
  what [Cloudflare compresses](https://developers.cloudflare.com/speed/optimization/content/compression/)
  (zstd, else Brotli, else gzip, by `Accept-Encoding`), gives static files an
  `ETag`, the `Cache-Control` from `apps/web/public/_headers` or the default,
  and answers 304. HTML has no `ETag` and is sent whole every time: measured
  in production, `/`, `/app/`, `/account/` and `/privacy/` arrive without
  one. `--raw` turns all of this off.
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
`downBytes`, on the wire and TLS included, and `open`, the requests in
flight). `GET /counts` reads them without a mark, and `POST /drop` closes
every connection, so that the next request pays a handshake again. Or start
one link per run.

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

A runner may add its own fields. The web's: `lcp`, `cls`, `totalBlockingMs`
(long tasks over 50 ms, in the last page of the path), P1's `waits` and
`appMs`: `{ runs, median, p90 }`, what the app's own mark said for the same
wait in the same runs, where it has one
(Timing marks, under [The web app](internals.md#the-web-app)).

## The paths

An app runner uses the same id for the same wait, and writes its own start
and end condition in its section below.

### Web

A Pixel 7 screen in headless Chromium, location allowed and at PGP for the
signed-in paths. A tap's time is its `click` event; the end is the first
animation frame in which the condition holds and the content can be read: at
half its opacity or more, every fade around it included. Before each tap the
link has been quiet for 300 ms, as if the user had read the screen first.

It is always Wednesday 14 April 2027, 10:00 in Singapore, when a profile's runs
start: a teaching week, with the stub's class at 10:50. So the card is the
same at 03:00 and at 15:00. The stub starts there (`STUB_NOW`), and
`shiftClock` moves the page's `Date` and its location fixes' times to match.
Playwright's own clock isn't used, because it replaces `performance.now()`,
timers and animation frames too. The day has to be still to come: replies carry
the stub's date, and a browser counts a file dated months ago as old and asks
for it again. Once it has passed the runner stops and says so.

The map paths run one browser at a time, after the rest: four at once made them
10 to 23% slower on wifi.

**Cold** is a new browser context: nothing cached, no service worker. Tabs
and later taps are then the first of that visit, after the service worker has
finished installing. **Warm** is a returning visit: the same context, visited
twice before, service worker and caches kept, on a new page and a new
connection.

| Id | From | Until |
| --- | --- | --- |
| P1 | the sum of the waits of a first visit: opening `/app/`, P2, and the taps on Get started, Continue ×3 and Go to my account, with nothing typed or chosen | each next step's button drawn; the last until `.app-card` shows a card that isn't the skeleton |
| P2 | tapping "Use terminus in this browser only" | `Welcome` and its button drawn |
| P3 | opening `/app/`, signed in | a card, kept or fresh, not the skeleton |
| P3b | opening `/app/`, signed in | that, and "Updated hh:mm" under it |
| P4.now | tapping Now, from another tab | the card |
| P4.nearby | tapping Nearby | "Updated hh:mm" under the stops |
| P4.stops | tapping Stops | a number of buses out beside a service |
| P4.settings | tapping Settings | the rows, not the skeleton |
| P5 | tapping Map | the first frame drawing over 1,000 indices: the route lines (the bare background draws 24) |
| P5b | tapping a service's pill, streets drawn | "3 buses on D2" |
| P5c | tapping Map | the first frame drawing over 10,000 indices: the streets (about 65,000) |
| P6 | switching "Allow for packed buses" | the "Saved" toast |
| P8 | tapping the KR MRT favourite | its card, "Updated hh:mm" under it |
| P10 | opening `/` | its largest paint |
| P1.nofix | as P1 | as P1 |
| P3b.nofix | as P3b | as P3b |
| P4.nearby.nofix | tapping Nearby | the words that ask for location, in place of the stops |
| P4.now.nofix | tapping Now, from Nearby | the card |

- In P1 and P2, warm is someone signed out who has been here before.
- P6 includes the 400 ms the app waits for more changes before it saves.
- P8: the web has no button that starts a trip. The server follows one by
  itself, so planning a trip is the nearest a tap comes.
- `.nofix`: location is allowed, but no fix ever comes, as on a phone whose GPS
  is cold. The runner grants the permission and sets no position, which leaves
  `getCurrentPosition` pending until the app's own 8 s limit and
  `watchPosition` for good. Setting no position through the browser's debugger
  won't do: it fails at once.
- P5b taps D2, A1, K and R1 in turn, by the run's number, so every profile and
  temperature has the same mix.
- P5 and P5c, cold: the service worker downloads the whole map file (3.4 MB)
  meanwhile, and `bytes` holds what had come by the end of the path. A faster
  run counts fewer: compare them by time and requests.
- A path whose page throws, answers other than 200 or 304, paints nothing or
  never reaches its end is printed as `NOT MEASURED` with the reason, left out
  of the results in every shard, and the runner exits 1. So are the paths that
  were to follow on the same page.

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

The stub's clock starts at 10:00 on Wednesday 7 October 2026, in term, so the
answers don't depend on when it is run. It runs on from there, and each reset
before a `cold` run puts it back.

### Android

<!-- The Android runner's section goes here. -->

### iPhone

<!-- The iPhone runner's section goes here. -->

### Mac

```bash
node scripts/perf/mac.mjs                                         # build, then every path on both profiles
node scripts/perf/mac.mjs --stub 8860 --links 8861,8862,8863,8864 # on other ports, four apps at once
node scripts/perf/mac.mjs --profile slow4g --group map            # a part: app, relaunch, map, mapFirst, firstRun, pair
```

`--bin <folder>` takes a bench build already made, `--links` sets how many
apps run side by side (one per port, all eight unless given), and the exit
status is 1 when a path is printed as `NOT MEASURED`. `--runs` is as for the
others.

**The bench build** runs beside an installed terminus without touching it
(how: "Timing marks" under The Mac app in [internals.md](internals.md)). It is the
app compiled with release optimisation and `DEBUG`, signed ad hoc, in a
bundle of its own per port (`sh.rcn.terminus.bench.<port>`). Its token, map
files and crash reports go in `build/perf/mac/state-<port>`. What macOS
keeps by bundle id (preferences, the HTTP cache, MapLibre's cache) goes
under that id in `~/Library`, and the runner deletes it after each job; the
graphics driver's compiled shaders stay until the end of the run. It
exits at once unless its server is on this Mac, and it never asks for a
permission, starts Sparkle or adds a login item.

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
| start.cold | process start, popover closed | the menu bar item shows the answer's text |
| P3 | process start, the popover opened as soon as the item exists | the popover shows a card |
| P3b | the same | today's list is under it |
| P3.popover | opening the popover, the app idle | a card, kept or fresh |
| P3.popover.fresh | the same | an answer that came after opening |
| P4.nearby, P4.now | choosing Nearby, or Next, in the popover | its stops, or its card, kept or fresh |
| P4.settings | opening the Settings window | the rows have the profile |
| P5 | opening the map window, its files on disk | the first frame with route lines in it |
| P5c | the same | everything rendered, streets included |
| P5.first, P5c.first | the same, with no map file or cache on disk | the same |
| P5b | choosing a service's pill | the first frame after its buses are placed |
| P6 | switching "Allow for packed buses" | the server's answer to the save |
| P8 | choosing the KR MRT favourite | its card, kept or fresh |
| P2 | "Use terminus without an email" | the popover's signed-in screen |
| P1 | the sum of a first run's waits: process start to the sign-in screen, and that tap | a card |
| P2.pair, P1.pair | the same with a pairing code, from the code's last character | the same |

- **Location.** The first five rows are taken three times. Plain is macOS
  not having asked yet, `.fix` is allowed with a location at once, and
  `.nofix` is allowed with none coming, which the app waits 5 s for. The
  bench build stands in for macOS's answer, so nothing is asked. A real fix
  falls between the two.
- `aborted` and `connections` are extra fields: the requests cut off, and
  the connections opened, within the wait. `bytes` counts headers and
  bodies.
- P6 includes the 0.4 s the app waits for more changes.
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
- The stub has no Turnstile keys, so P1 and P2 leave out the widget: in
  production, its script from Cloudflare, its check, and the server's own
  check of the answer.
- The Mac's processor is far faster than a phone's, so time spent in
  JavaScript hardly shows. WebGL is the other way round: it runs in software
  here, so P5 and P5c cost more than on a phone.
- Location comes at once or, in `.nofix`, never; a real fix is in between.
- Network-bound paths repeat to within a few per cent. On wifi, what the
  processor does is most of P3, P5 and P5c, and those move by a fifth or
  more with what else the Mac is doing: compare medians taken back to back,
  and look at requests and bytes first, which hardly move.

## Baseline

<!-- Baseline tables, from report.mjs. -->

## Final

<!-- Final tables, from report.mjs. -->
