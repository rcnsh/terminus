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
a time, with nothing heavy beside it.

```bash
node scripts/perf/api.mjs                       # every API route, about a minute
node scripts/perf/web.mjs --profile wifi        # the web app, about 90 s
node scripts/perf/web.mjs --profile slow4g      # about 2 min
node scripts/perf/report.mjs build/perf         # Markdown tables from result files
```

Results go to `build/perf/` (not in git; `--out` moves them), each link's log
to `logs/` beside them. `--runs N` takes more runs than 10. `web.mjs` also takes `--group landing|firstRun|app|map` and
`--temp cold|warm` for a part of it; `api.mjs --only <text>` takes the routes
whose name has that text.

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
  and answers 304. `--raw` turns this off.
- Big replies go out 16 kB at a time, so replies on one HTTP/2 connection
  take turns. They share evenly: the browser's own priorities aren't
  followed, as Cloudflare's edge would.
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
before compression, `ttfbMs`, `durationMs`, `aborted`), and `mark`. Times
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
refuses one with a field missing or fewer than 10 runs, and save them with
`writeResults(dir, name, results)`: one file per run of a client, holding a
list.

| Field | |
| --- | --- |
| `client` | `web`, `android`, `ios`, `mac`, `api` |
| `path` | `{ id, name }`, the ids below |
| `profile` | `wifi`, `slow4g`, or `none` with no link |
| `temp` | `cold` or `warm` |
| `runs` | ms, in the order taken, 10 or more |
| `median`, `p90` | ms |
| `requests`, `bytes` | per run, from the link, when the end condition was met |
| `commit`, `date`, `where` | `+edits` after the commit when the tree was dirty; `where` is e.g. `stub+link` |
| `notes` | free text |

A runner may add its own fields. The web's: `lcp`, `cls`, `totalBlockingMs`
(long tasks over 50 ms, in the last page of the path) and P1's `waits`.

## The paths

An app runner uses the same id for the same wait, and writes its own start
and end condition in its section below.

### Web

A Pixel 7 screen in headless Chromium, location allowed and at PGP for the
signed-in paths. A tap's time is its `click` event; the end is the first
animation frame in which the condition holds. Before each tap the link has
been quiet for 300 ms, as if the user had read the screen first.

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

- In P1 and P2, warm is someone signed out who has been here before.
- P6 includes the 400 ms the app waits for more changes before it saves.
- P8: the web has no button that starts a trip. The server follows one by
  itself, so planning a trip is the nearest a tap comes.
- A path whose page crashes is printed as `NOT MEASURED` and left out.

### API

Each route's id is its method and path. `none` is the Worker's own time in
process: `cold` with the edge cache and the feed gates emptied before each
run, `warm` with them as the run before left them. Through the link, `cold`
is a new connection for each run and `warm` one kept connection. The runner
prints the routes in the spec that it has no case for.

### Android

<!-- The Android runner's section goes here. -->

### iPhone

<!-- The iPhone runner's section goes here. -->

### Mac

<!-- The Mac runner's section goes here. -->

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
- Location comes at once; a real fix can take seconds.
- Network-bound paths repeat to within a few per cent. On wifi, what the
  processor does is most of P3, P5 and P5c, and those move by a fifth or
  more with what else the Mac is doing: compare medians taken back to back,
  and look at requests and bytes first, which hardly move.

## Baseline

<!-- Baseline tables, from report.mjs. -->

## Final

<!-- Final tables, from report.mjs. -->
