# Stops, moving buses and recorded days

Three independent data sets draw the map. The stop graph says which
stops a service calls at and in what order. Route shapes say where
the roads run between those stops. A Protomaps street map supplies
the background. A misplaced bus, a wrong next stop and a missing street
label therefore need different fixes.

| Symptom | Start here |
| --- | --- |
| A service calls at the wrong stop | [Stop graph](../../apps/api/data/stops.json) and [route order](answers.md) |
| A route cuts straight across buildings | [Shape matching](../../apps/api/src/map/campus.ts) and [road routing](../../apps/api/scripts/data/route_shapes.py) |
| A bus jumps to the opposite side of the road | [Tracking](../../apps/api/src/map/buses.ts) and the [recorded trace](../../apps/api/test/fixtures/bus-trace.jsonl) |
| The route is right but a building's walk is wrong | [Room and path data](timetable.md) |
| Labels disappear or tiles fail offline | [Street map responses](../../apps/api/src/map/map.ts) and [range tests](../../apps/api/test/map-r2.test.js) |
| A recorded day misses a bus | [Recorder](../../apps/api/src/map/timelapsedo.ts) and [passings](../../apps/api/src/map/passings.ts) |

## Where the lines come from

The [weekly workflow](../../.github/workflows/scrape.yml) refreshes
the graph, shapes, public buses, calendar and setup files. It runs
through workflow dispatch. The [stop scraper](../../apps/api/scripts/data/scrape_stops.py)
uses the existing codes and `KNOWN_ROUTES` because the proxy has no
service catalogue. Add a confirmed new service there. Don't scan for
route codes. [Feed observations](../reports/feed-observations.md)
explain the sequence numbers. Operating hours have a separate
[manual source](../../apps/api/data/service-hours.json).

The scraper takes the uNivUS version from the stable Worker when
configured and falls back to its configured version. Scrapers carrying
credentials refuse redirects. A Python HTTP client can otherwise
forward headers to the redirect destination. Keep response and page
limits in place. The shape builder uses the public Overpass service
at overpass-api.de.

[route_shapes.py](../../apps/api/scripts/data/route_shapes.py) follows
drivable OpenStreetMap roads, respecting one-way streets and the
boarding side. It chooses road nodes for the whole sequence together.
Taking the closest one independently at every stop could put a bus
on the wrong carriageway. Car-park aisles and drive-throughs cost
three times their length. Each metre off the road costs three too.
A leg over 2.5 times the straight distance and over 400 m longer is
suspicious enough to stop the write.

Simplify one leg at a time so every stop remains a vertex. Each
[shape](../../apps/api/data/shapes.json) stores ordered stop codes,
a line of longitude/latitude pairs and each stop's distance along it.
If the graph changes without a matching shape, the campus response
can fall back to straight lines. A service with no matching shape
cannot get live map placement. Use the explicit loop flag. A1 and A2
end about 40 m from their start at Kent Ridge Bus Terminal.

### Reviewing a refresh

The scrape job gives feed secrets only to the scripts needing them.
Setup generation requires no installed packages. The test and commit
jobs unpack outside the checkout, check hashes and copy only the listed
files. Tests run without feed secrets. Only the commit job can push.
It runs no npm code and can only fast-forward the tested base with
the data changes. If main moved, rerun the workflow. The heartbeat
job knows only its own ping URL.

A failed optional shapes, public bus or calendar refresh can leave the
committed file in place with a warning. Review those warnings even
on green runs. A timestamp change alone should produce no diff.
[check_scraped.py](../../apps/api/scripts/data/check_scraped.py)
compares the candidate with the current data. Investigate these changes
before accepting one by hand.

- A stop moved over 100 m, left the campus bounds or changed order
  on an existing route. A re-survey of UHALL in September 2026 moved
  it 87 m, which explains the allowance.
- A list lost over 10% of its members, or any member when it held fewer
  than twenty. A single missing shuttle service matters.
- A name contains unexpected characters or a web address, a semester
  moves over three days or more than three future holidays disappear.

[Setup files](../../fixtures/setup) include the two campus responses,
their quoted ETags without a trailing newline and a new profile.
[setup_files.mjs](../../apps/api/scripts/data/setup_files.mjs) calls
the same functions as the Worker. Keep the exact bytes, including
the ETags, so a client with a current copy can get 304. All six
refreshes between 19 October and 7 December 2026 changed the campus
response. Run [setup tests](../../apps/api/test/setup-files.test.js)
and [scraper tests](../../apps/api/test/scrapers.test.js). Bundled
data needs a [deploy](../operations/deployment.md) to reach users.
The [calendar](timetable.md) also has its own KV refresh.

## From a GPS reading to the next stop

D1, D2 and K use some roads in both directions. The two lines can be
0–12 m apart or share the same points. A GPS fix that is closer to
the other side could imply a next stop kilometres away. The Worker
therefore tracks **metres travelled along the route** before deciding
where to draw the icon.

[follow](../../apps/api/src/map/buses.ts) projects the fix onto nearby
segments. A segment fits a moving bus's heading within 60 degrees.
For a new track, prefer the heading if available. A standing bus can
be identified by a stop within 30 m if at least 5 m closer than its
opposite. Otherwise use distance. A bus more than 50 m from the line
with no track is left off the map.

For a known bus, start with the previous distance along the line.
Allow 50 m behind for GPS error and 100 m ahead plus 20 m per second
since the previous position. After 15 seconds a plausible forward
move can be up to 400 m. Among plausible positions prefer a matching
heading and the least distance driven. A little backward jitter holds
the previous place. On a loop account for crossing the start.

| Reading | Why the track behaves this way |
| --- | --- |
| Same position again | Refresh when the bus was seen while retaining when it moved. One standing bus repeated its fix every 15 seconds for 20 minutes |
| Only a position up to 500 m behind fits | Hold up to two minutes, longer at the end of a loop. An A1 waiting over two minutes at KRB otherwise jumped 261 m back |
| Moving the other way twice in succession | Let a track that started on the wrong side correct itself. A single odd heading is insufficient |
| More than 50 m off route | Hold a tracked bus briefly. After 30 seconds off route, drop it until a usable reading returns |
| No report for ten minutes | Expire the track. The next reading starts afresh |

`trackedBuses` keeps tracks and placed answers by service in the edge
cache. Another isolate in that data centre can continue the same track
when a new reading arrives. The bus ID derives from the service and
plate. The displayed plate is also available separately. The input
to placement comes through the [five-second feed cache](feeds.md).
The underlying feed moves buses only every 15–20 seconds.

### The icon is deliberately approximate

`sectionOf` compares the tracked distance with stops **along the line**.
Within 40 m, place the bus at the stop. Several buses there receive
slots starting with zero for the farthest ahead. Elsewhere one bus
sits halfway between stops, two at one third and two thirds, and so
on. Keep their previous displayed order and never push a bus backwards
on the same stretch when another bus enters or leaves it.

The displayed `along` can therefore be hundreds of metres from the
tracked one. `stretch` identifies the whole interval a client highlights
when the rider selects the bus. `heading` follows the road where the
icon is drawn. `nextStop` is the next call after the current stop or
the one the bus is travelling towards. `upcoming` runs from that stop
to the end, and `towards` names the terminus.

When changing this calculation, replay
[buses.test.js](../../apps/api/test/buses.test.js) against the frozen
3 October 2026 routes. A test using today's shapes against an old
reading can blame the tracker for a road that moved. The manual
[recording check](../../apps/api/scripts/probes/record_buses.mjs)
uses terminus after deployment. It is separate from the upstream
measurement probes. Follow the [feed limits](../operations/feed-limits.md).

## The street map

[map.ts](../../apps/api/src/map/map.ts) builds a Protomaps style
without points of interest. The archive, fonts and light and dark
sprites all use the site's own origin. The campus PMTiles extract
begins at zoom 12, one level beyond the clients' zoom-out limit.
Including lower worldwide levels would enlarge every offline download.
Stable and beta have their own R2 buckets.

The Worker serves byte ranges as well as complete files. It can reuse
file size and ETag metadata for five minutes and keep older metadata
for up to 30 days when R2 is unavailable. A piece over 32 MB bypasses
the cache. A compressed response can have a weak ETag. Allow that for
`If-None-Match`. Use strong comparison for `If-Match` and return 412
when that or `If-Unmodified-Since` fails.

Protomaps' Noto Sans ranges need Chinese glyphs from Noto Sans SC.
The tile script fills missing ranges under the same font names.
Request canonical groups of 256 such as `512-767`. Reject malformed
escapes and padded names. Unknown glyph versions share the old cache
key to prevent arbitrary query strings creating cache entries.

On the English map, fall back to the local name when an English name
begins with a Chinese character. In December 2026 Commonwealth Avenue
West carried 联邦西道 as its English name. That one label made Android
download three extra glyph ranges, 0.28 MB compressed.

### Refreshing the street files

[scripts/map-tiles.lock](../../scripts/map-tiles.lock) pins the build,
bounds, zoom, extractor version, archive size and digest, assets commit,
font tag, glyph tool and the digest of the sorted file checksums.
Native clients parse these files. Never upload an unverified build.

1. Run `scripts/map-tiles.sh --check` to check for a newer build.
   The twice-yearly schedule only checks.
2. `scripts/map-tiles.sh --update` rebuilds the lock without uploading.
   Review it and commit it. Assets keep their pinned commit unless
   explicitly updated. Fonts are cached for 30 days, so bump `GLYPHS`
   in the Worker when changing them. Move changed sprites to a new
   versioned directory and update the style and accepted path together.
3. The [map tiles workflow](../../.github/workflows/map-tiles.yml)
   builds and checks without the upload token, then uploads without
   downloading. Select the intended sites. Locally the
   [script](../../scripts/map-tiles.sh) uses `--dry-run` to prepare
   `build/map` and `--upload` to verify and upload those files.
   `CHANNEL` selects stable, beta or both. Running with no mode builds
   **and uploads**, defaulting to stable.

Protomaps retains builds for about a week. Upload soon after reviewing
the lock. If the source is gone the existing R2 files still serve.
The script checks for a 1–20 MB cut and at least 300 filled Chinese
ranges and uploads the archive last. Keep the map attribution in every
export. Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright),
ODbL, via [Protomaps](https://protomaps.com).

## Recording one service day

[TimelapseRecorder](../../apps/api/src/map/timelapsedo.ts) is the
only scheduled bus-position poller. Do not extend its hours or rate,
reuse its alarm for other requests, poll arrivals or add LTA.
The [operational limits](../operations/feed-limits.md) and
[limit tests](../../apps/api/test/timelapse-limits.test.js) apply
on every recorded day.

On a day named in KV, the 15-minute cron starts one Durable Object for
that Singapore service date. The object uses its own alarm from 06:30 to 00:30. A reading
at 00:10 still belongs to the previous day's file. KV
`config:timelapse` lists the dates to record. `TIMELAPSE_ENABLED` allows
recording on stable and never on beta. If no date matches or the KV
read fails, recording stays off. The object checks both at round boundaries.
After its date is named again, the cron can restart it.

- Spread eligible services over 30 seconds. Eight services give one
  slot every 3.75 seconds. Recheck operating hours and each service's
  last ask before its turn. Record the ask before calling so a retried
  alarm cannot repeat it.
- [pollInterval](../../apps/api/src/map/timelapse.ts) lengthens the
  round as routes are added to stay within 17,280 polls per day. The
  15-second floor is a guard, never a target. Use `getBuses` through
  the normal cache and gate. Skip open breakers. Count upstream requests,
  including failures and retries, separately from polls.
- Six complete empty rounds allow a fifteen-minute rest. If buses have
  run and all services have closed, wait for the close. A partial
  failure resets the empty count. If every service asked failed,
  wait two, four then eight rounds between attempts. A service throwing
  during placement or storage must not stall the rest of the round.

### Reading a day file

A new reading writes one SQLite row. A good reading with no buses
writes an empty row. A failure, stale reading or repeated sample
writes none. Elapsed milliseconds from the previous row can be
negative because another service's cached reading may be older.
In the exported file each sample begins with that elapsed time and
the index into the sorted service list. For each bus the row then
stores four integers.

| Value | Meaning |
| --- | --- |
| Plate index | Position in the day's plate list |
| Latitude offset | Steps of 0.00001 degrees from 1.29 |
| Longitude offset | Steps of 0.00001 degrees from 103.77 |
| Along | Tracked metres on this line, or −1 when unavailable |

The recorder keeps its own per-service tracks across alarms. Using
the displayed midpoint would lose movement, and independent placements
would sometimes jump to the far side. It saves the stops and lines
with the day. If a deploy changes a line's fingerprint, later samples
of that service keep GPS but lose `along` so no headway is measured
on the wrong road. These records supply the
[headway measurements](answers.md#where-the-gaps-come-from).

At close, write a non-empty recording to R2 as
`timelapse/YYYY-MM-DD.json.gz`, then clear the alarm and storage.
A failed close retries every ten minutes for a week before giving up.
The daily recovery check asks the previous eight recorders to resume
if needed, covering a lost alarm through the final retry day.
An unrecorded date need not allocate storage. See
[timelapse tests](../../apps/api/test/timelapse.test.js).

### Record a representative day

Recording is off unless a date is named. Choose days that stand for a
period and day kind the [headways](answers.md#where-the-gaps-come-from)
lack or that have changed, such as one teaching weekday and one Saturday.
From `apps/api`:

1. Before 06:30 on the first day, name the dates in stable's KV. This
   replaces the whole value. A date added later in the day records from
   the next cron run.

   ```sh
   pnpm exec cf kv keys put config:timelapse --namespace-id <kv-id> --body '2027-01-20 2027-01-23'
   ```

2. Watch the requests under Feed & recorder on the dashboard. To stop
   early, put `off`. Each named day ends by itself at 00:30.
3. Download each day after it closes, outside the repository.

   ```sh
   pnpm exec wrangler r2 object get terminus/timelapse/2027-01-20.json.gz --file <folder>/2027-01-20.json.gz --remote
   ```

4. Measure from every kept day that still applies, not only the new ones.
   The script replaces the whole headways file and a median needs 20 gaps.
   Review the diff before committing it.

   ```sh
   node scripts/data/measure_headways.mjs <folder>/*.json.gz
   ```

`passingsOf` finds when each bus passed each stop, 25 m before the stop's
mark. It drops a reading more than 500 m behind the last good one or
faster than 20 m/s until three in a row agree, or two when there is no
good reading from the last two minutes. A loop's end leads to its start
only within 1,200 m of the two ends together. Readings over two minutes
apart count for nothing.
