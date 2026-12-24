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
node scripts/perf/api.mjs                       # every API route, about a minute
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
for Now (P4.now) and for setup's first screen (P2), 67 ms for "Saved" (P6), and 11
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
| P1 | the sum of the waits of a first visit: opening `/app/`, P2, and the taps on Get started, Continue ×3 and Go to my account, with nothing typed or chosen | each next step's button drawn; the last until `.app-card` shows a card that isn't the skeleton |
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
| P6 | switching "Allow for packed buses" | the "Saved" toast |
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
| P1 | the sum of the waits of a first run: opening the app, P2, and the taps on I'll do this later ×2, Continue and Start using terminus | each next step drawn; the last until the first card asked for after that tap |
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
| P6 | switching "Allow for packed buses" | "Saved" on screen (3.12.2, which has no such note: the server's answer, the 400 ms it waited for more changes included) |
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
| P1 | the sum of the waits of a first run, on a cleared app: the launch (cold only), Get started, I'll do this later ×2, Continue and Start using terminus, with nothing chosen | the welcome, the list of homes, each next step; the last until a card whose answer was asked for after setup's last save |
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
| P6 | tapping a walking pace | "Saved" drawn |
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
  new one; ten runs take a quarter of an hour.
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
| P6 | switching "Allow for packed buses" | "Saved" at the window's foot (before it was there, the server's answer) |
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

<!-- Final tables, from report.mjs. -->
