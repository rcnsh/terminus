# Read the analytics

Save a query below as `query.sql`. From `apps/api` run
`pnpm exec cf analytics-engine sql query --file query.sql`.
Use `terminus` for stable and `terminus_beta` for beta. Add
`AND timestamp > NOW() - INTERVAL '7' DAY` to restrict a query to a week.
Without a time bound it reads the retention window of about three months.

| Question | Rows |
| --- | --- |
| Did we pick the right stop and bus? | [Direction](#is-the-direction-algorithm-right) · [Transfers](#changing-buses) · [Crowding](#crowding) |
| What did a request wait for? | [Worker phases](#where-each-routes-time-goes-request) · [Client timings](#app-and-website-timings-switch-timing-rows-clienttiming) |
| Is data missing? | [Collection switches](#the-operators-switches) · [Errors](#errors-error) |
| What information is kept? | [Privacy](#what-the-rows-hold-about-people) |

## Read or extend a row

`blob1` identifies the kind. [ROWS](../../apps/api/src/analytics-rows.ts)
gives each remaining column its meaning for that kind. Use `COL` in code.
A null slot reserves a position. Common placeholders are -1 for an unknown
duration and an empty string for a missing label.

Keep positions stable because historical rows cannot be rewritten.
Use an empty slot across **all** kinds read by the same query.
[Tests](../../apps/api/test/analytics-rows.test.js) require a heading naming
each kind. Fields are required unless listed as optional. A failed write
doesn't fail the rider's request.

## Answers and their buses (`answer`, `arrival`)

A rider's `/api/next`, `/api/trip` or card request (`/api/me/next`,
`/api/me/signal`, `/api/me/step`, `/api/me/once`) that has to work out
a way there, or the buses nearby, logs one answer and up to eight timed
arrivals. One that doesn't logs neither: already there, at home, resting,
nothing planned, no starting point, or on a bus the rider said they
boarded. Trip wakes and Today's leave-bys
don't count as new requests for an answer. `index1` is the stop.

| Columns | Meaning |
| --- | --- |
| `blob2–5` | Stop (`none` if absent), service, destination and quality |
| `blob6–9` | Plate on arrivals, crowd, reserved slot and raw berth |
| `blob10–11` | Change stop and second service on a transfer |
| `double1` | Arrival ETA in seconds, zero on an answer |
| `double2–6` | Boarding, riding, total seconds, hop count and walk to boarding |
| `double7–9` | Stop confidence, ambiguous berth flag and location supplied flag |
| `double10–11` | Walk the whole way and wait at a transfer, in seconds |

On arrival rows the journey durations are -1 and berth ambiguity is 0.
Board rows reuse the arrival labels, omit the destination and keep only
the ETA. Join by plate, checking berth and time as well as stop.

## Is the direction algorithm right?

Look for a trip whose boarding stop flips between opposite sides of the road.
These counts flag candidates for review. They cannot prove the choice was right.

```sql
SELECT blob4 AS dest, blob2 AS stop, blob3 AS svc,
       count() AS n, avg(double7) AS confidence
FROM terminus
WHERE blob1 = 'answer' AND blob4 != ''
GROUP BY dest, stop, svc
ORDER BY dest, n DESC
```

Answers where the direction could not be resolved:

```sql
SELECT blob2 AS stop, blob3 AS svc, count() AS n
FROM terminus WHERE blob1 = 'answer' AND double8 = 1
GROUP BY stop, svc ORDER BY n DESC
```

## Is `RIDE.secondsPerHop` any good?

It is 95, a guess, and the least the ranking allows for any shuttle hop.
The walk comparison fires more often than
expected on the real graph, which is either correct (this campus is walkable)
or a sign the constant is too high.

Segment times come from `arrival` rows: one vehicle, seen at two stops, at two
times. `blob6` is the plate and it is the join key.

```sql
SELECT blob6 AS plate, blob2 AS stop, blob3 AS svc,
       double1 AS eta_s, timestamp
FROM terminus
WHERE blob1 = 'arrival' AND blob6 != ''
ORDER BY plate, timestamp
```

For a plate seen at stop A then stop B, the travel time A→B is roughly
`(timestamp_B + eta_B) - (timestamp_A + eta_A)`: each row predicts an absolute
arrival instant, and the difference between two of them is a segment time.
Bucket by hour of day and you have a table to check `RIDE.secondsPerHop`
against. Nothing in the Worker reads it.

## Changing buses

Answers that change buses (`TRANSFER` in `src/config.ts`): where, to
which bus, how sure, and how long the wait at the change stop was
reckoned. A wait that is often long says the change is in the wrong
place; quality mostly `scheduled` says the second bus is usually past
what the feed lists.

```sql
SELECT blob2 AS stop, blob3 AS svc, blob10 AS via, blob11 AS svc2, blob5 AS quality,
       count() AS n, avg(double11) AS waitS
FROM terminus
WHERE blob1 = 'answer' AND blob10 != ''
GROUP BY stop, svc, via, svc2, quality
ORDER BY n DESC
```

## Crowding

`blob7` is low/medium/high, derived from a headcount against 88-seat
buses. At peak, what matters is whether you get on.

```sql
SELECT formatDateTime(timestamp, '%H', 'Asia/Singapore') AS hr, blob3 AS svc,
       countIf(blob7 = 'high') / count() AS pct_packed
FROM terminus WHERE blob1 = 'arrival' AND blob7 != ''
GROUP BY hr, svc ORDER BY hr
```

## Degradation in the wild

How often does the ladder degrade?

```sql
SELECT blob5 AS quality, count() AS n
FROM terminus WHERE blob1 = 'answer' GROUP BY quality ORDER BY n DESC
```

A lot of `unknown` means upstream is flaky or auth is failing. A lot of
`stale` means the feed is failing or slow and the edge cache's older copy
is answering instead.

## What the timelapse recorder costs NUS (`timelapse`)

The recorder (`src/map/timelapse.ts`) is the only code that polls the feed's
live buses on a schedule (the 15-minute health check reads one stop's
arrivals), so every poll writes a `timelapse` row: `blob2` says what it cost
(`upstream` a real request to NUS that was answered, `error` one that
failed, `hit` an answer the edge cache already had, `stale` and `failed`
nothing new without asking, `skipped` the breaker was open), and each
request past the first inside a poll (a token minted for it, a second call)
adds a `retry` row, so requests to NUS are `upstream` + `error` + `retry`;
`blob3` the service, `double1` the buses the feed reported. The dashboard
shows the same per Singapore day.

```sql
SELECT formatDateTime(timestamp, '%Y-%m-%d', 'Asia/Singapore') AS day, blob2 AS outcome, SUM(_sample_interval) AS n
FROM terminus WHERE blob1 = 'timelapse'
GROUP BY day, outcome ORDER BY day
```

`upstream` plus `error` plus `retry` per day is the recorder's real extra
load. The polls themselves are at most 17,280 a day at the defaults (8
services, one poll each per 30 s, 18 hours), and fewer on the days the
services keep shorter hours.

## Errors (`error`)

Errors are counted on the dashboard's Answers page: `blob2` is the
route of a request that failed unhandled or was answered 503 because the
accounts database was down (no query, `/api/me/devices/abc`
as `/api/me/devices`), `cron <step>` for a cron step that failed, `feed
arrivals` / `feed buses` for a call to NUS that failed, or the name of a side
task that failed (`edge cache write`). On the beta `cron feed down` is no
failed step: it marks a cron run that found the NUS feed down. Feed, cron
step and side task rows say why in `blob3`, cut to 160 characters.
Credentials are blanked in all three. The dashboard's error
rate counts only the requests' errors (a route starting with `/`) against
answers: the feed's and the cron's are left out whoever caused them, and
the Overview warns of a cron step that failed 10 times in a week instead.
A feed failure is written at most once in 10 minutes per feed, stop or
service and reason, remembered in memory by each Worker isolate (so each
isolate writes its own), and past 500 the least recently seen is
forgotten. A side task's failure is held to once in 10 minutes per name in
the same way. Requests and cron steps write a row every time.

```sql
SELECT blob2 AS route, blob3 AS reason, SUM(_sample_interval) AS n
FROM terminus WHERE blob1 = 'error' AND timestamp > NOW() - INTERVAL '7' DAY
GROUP BY route, reason ORDER BY n DESC
```

## Trip signals (`signal`)

Each trip signal except `location` (`/api/me/signal`: on the bus, missed,
not going, arrived, and the rest) writes a `signal` row: `blob2` is the
kind, `double1` is 1 and `index1` is `signal`. Nothing else, so it counts
how often each is used, never by whom or where.

```sql
SELECT blob2 AS signal, SUM(_sample_interval) AS n
FROM terminus WHERE blob1 = 'signal' GROUP BY signal ORDER BY n DESC
```

## Steps between buses (`step`)

Each "Earlier bus", "Later bus" or "Best bus" (`/api/me/step`) writes a
`step` row: `blob2` is `earlier`, `later` or `best`, `blob3` the kind of
trip (`class`, `home` or `place`), `double1` 1 and `index1` `step`. Never
the account, the class or the bus. Many "later" on trips home say classes
end later than `ENDS_EARLY_MIN` assumes (ADR 0013).

```sql
SELECT blob3 AS trip, blob2 AS step, SUM(_sample_interval) AS n
FROM terminus WHERE blob1 = 'step' GROUP BY trip, step ORDER BY n DESC
```

## How fresh the pushed cards are (`tripwake`)

Each wake of a Trip object (`src/push/tripdo.ts`) that works out a card writes a
`tripwake` row (`logTripWake` in `src/ops/analytics.ts`): `blob2` `pushed` or
`same`, `blob3` the phase, `blob4` the answer's quality, `blob5` `first`
(its first wake today) or `again`; `double1` seconds since its last wake,
`double2` the age of the oldest arrivals reading it used (-1: none),
`double3` how far the leave-by moved since the last wake, `double4` how late
the alarm ran. It shows how much of a card's staleness is the wake schedule
(big gaps with big leave-by moves) and how much is the cache (`double2`). It
was added to measure that, and goes once the wake schedule is settled.

```sql
SELECT blob3 AS phase, count() AS wakes, avg(double1) AS gap_s, avg(double2) AS feed_age_s,
  avg(abs(double3)) AS leave_moved_s, max(abs(double3)) AS max_moved_s
FROM terminus WHERE blob1 = 'tripwake' AND blob5 = 'again' AND timestamp > NOW() - INTERVAL '1' DAY
GROUP BY phase
```

## How long a card takes (`next`)

Each `/api/me/next` writes a `next` row (`logNextTook` in
`src/ops/analytics.ts`): `double12` the ms from the request reaching the
Worker to its answer built, with the session and profile read, the Trip
object asked and the feeds fetched; not the trip between the user and the
Worker. Every answer gets one, with a bus in it or not, so the quantiles are
what opening the app costs. The dashboard's Answers page shows the last
day's median and 95th percentile (`/api/admin/stats` `analytics.next`).

```sql
SELECT formatDateTime(timestamp, '%Y-%m-%d', 'Asia/Singapore') AS day, SUM(_sample_interval) AS n,
  quantileExactWeighted(0.5)(double12, _sample_interval) AS p50_ms,
  quantileExactWeighted(0.9)(double12, _sample_interval) AS p90_ms,
  quantileExactWeighted(0.99)(double12, _sample_interval) AS p99_ms
FROM terminus WHERE blob1 = 'next' AND timestamp > NOW() - INTERVAL '7' DAY
GROUP BY day ORDER BY day
```

## Where each route's time goes (`request`)

Every request under `/api` (preflights aside) writes one `request` row
(`logRequest` in `src/ops/analytics.ts`), as its answer leaves the Worker.
Outside `/api`, one is written only when the request read R2 or the
website's files.

- `blob2` `route`, a label from `API_ROUTES` in `src/routes.ts`
  (`/api/me/devices/{id}`, or `other` for a path that is no route), or
  `/`, `/map/*`, `/download/*` or `/page/*` outside `/api`; never the path
  as sent.
- `blob3` `method` (`other` for one the API doesn't use), `blob4` `status`,
  its class (`2xx`, `4xx`).
- `double1` `totalMs`, `double2` `authMs`, `double3` `d1Ms`, `double4`
  `gateMs`, `double5` `computeMs`, `double6` `statements`, the D1 statements
  the request had sent when it answered, those in the background too.
- For each kind of call, the ms waited and how many calls were waited for.
  The count is a blob, since Analytics Engine keeps 20 doubles a row: use it
  as a number with `toUInt32()`.

  | Kind | ms | calls |
  | --- | --- | --- |
  | `kv`, KV reads | `double7` | `blob5` |
  | `kvput`, KV writes | `double8` | `blob6` |
  | `trip`, the Trip object | `double9` | `blob7` |
  | `gatedo`, the FeedGate object | `double10` | `blob8` |
  | `cache`, edge cache lookups | `double11` | `blob9` |
  | `cacheput`, edge cache writes | `double12` | `blob10` |
  | `feed`, NUS and LTA | `double13` | `blob11` |
  | `limit`, the rate limiters | `double14` | `blob12` |
  | `r2` | `double15` | `blob13` |
  | `assets`, the website's files | `double16` | `blob14` |
  | `other`, email, NUSMods and the rest | `double17` | `blob15` |

- `double18` `sqlMs`: the time D1 says its SQL took, added up over the
  statements waited for (`meta.timings.sql_duration_ms`), to the hundredth;
  -1 when it said nothing (no statement, or the dev stub). `d1Ms` less this
  is the way there and back, and any queue. Statements side by side add up
  here but are timed once in `d1Ms`.
- `double19` `cold`: 1 on the first request an isolate served, else 0.
  `double20` `isolateS`: seconds since that request. `blob16` `isolateNth`:
  which request of the isolate's this was, `1`, `2-10`, `11-100` or `101+`.
  Pages count as requests; a cron run doesn't.
- `blob17` `d1Region` (`APAC`) and `blob18` `d1Colo` (`SIN`): where the
  database that answered is, from the same `meta`; '' when it didn't say,
  `mixed` when statements were answered in different places.
- `blob19` `ingress`: the Cloudflare data centre the request came in at
  (`request.cf.colo`), '' when unknown. **Not where the Worker ran:** with a
  placed Worker, Cloudflare gives [the ingress
  there](https://developers.cloudflare.com/workers/configuration/placement/#cf-placement-header)
  and the place it ran only in the answer's `cf-placement` header, which the
  Worker never sees.

All 20 doubles are used and one blob, `blob20`, is left: Analytics Engine
keeps [20 of each](https://developers.cloudflare.com/analytics/analytics-engine/limits/).
Another timing needs another kind of row.

What each covers, and which overlap (`authMs` with `d1Ms`, `gateMs` with
`cache`, `gatedo` and `feed`), is under "Where a request's time goes" in
[monitoring](monitoring.md). `computeMs` in rows from before the kinds were
split out holds every wait but D1 and the gate, so compare it only within
rows whose `blob5` isn't empty.

`index1` is the route, so when Analytics Engine samples, the map's polling
doesn't thin out a route few people call; weight by `_sample_interval` as
below. No row is left out by the Worker. The `next` row stays as it is
beside it: it measures `/api/me/next` up to its answer built, and the
dashboard reads it.

```sql
SELECT blob2 AS route, blob3 AS method, SUM(_sample_interval) AS n,
  quantileExactWeighted(0.5)(double1, _sample_interval) AS p50_ms,
  quantileExactWeighted(0.95)(double1, _sample_interval) AS p95_ms,
  SUM(double3 * _sample_interval) / SUM(_sample_interval) AS d1_ms,
  SUM(double4 * _sample_interval) / SUM(_sample_interval) AS gate_ms,
  SUM(double6 * _sample_interval) / SUM(_sample_interval) AS statements
FROM terminus WHERE blob1 = 'request' AND blob4 = '2xx' AND timestamp > NOW() - INTERVAL '1' DAY
GROUP BY route, method ORDER BY n DESC
```

What one kind of call costs on each route, here the Trip object: change
`double9` and `blob7` together for another kind, from the table above. Rows
with no such call are left out, or their zeros would be the median. Calls
side by side are timed once, so for the cost of a single call keep
`blob7 = '1'`; without it the quantiles are what a request waits in all.

```sql
SELECT blob2 AS route, blob3 AS method, SUM(_sample_interval) AS n,
  SUM(toUInt32(blob7) * _sample_interval) / SUM(_sample_interval) AS calls,
  quantileExactWeighted(0.5)(double9, _sample_interval) AS p50_ms,
  quantileExactWeighted(0.95)(double9, _sample_interval) AS p95_ms
FROM terminus WHERE blob1 = 'request' AND blob4 = '2xx' AND blob7 != '' AND blob7 != '0'
  AND timestamp > NOW() - INTERVAL '1' DAY
GROUP BY route, method ORDER BY n DESC
```

How often a route meets a new isolate, and what that costs it:

```sql
SELECT blob2 AS route, SUM(_sample_interval) AS n,
  SUM(double19 * _sample_interval) / SUM(_sample_interval) AS cold_share,
  SUM(if(double19 = 1, double1 * _sample_interval, 0)) / SUM(double19 * _sample_interval) AS cold_ms,
  SUM(if(double19 = 0, double1 * _sample_interval, 0)) / SUM((1 - double19) * _sample_interval) AS warm_ms
FROM terminus WHERE blob1 = 'request' AND blob4 = '2xx' AND blob16 != '' AND timestamp > NOW() - INTERVAL '1' DAY
GROUP BY route ORDER BY n DESC
```

D1's own time against the wait for it, by where the database is:

```sql
SELECT blob2 AS route, blob17 AS region, blob18 AS colo, SUM(_sample_interval) AS n,
  SUM(double6 * _sample_interval) / SUM(_sample_interval) AS statements,
  quantileExactWeighted(0.5)(double18, _sample_interval) AS sql_p50_ms,
  quantileExactWeighted(0.5)(double3, _sample_interval) AS wait_p50_ms,
  quantileExactWeighted(0.95)(double18, _sample_interval) AS sql_p95_ms,
  quantileExactWeighted(0.95)(double3, _sample_interval) AS wait_p95_ms
FROM terminus WHERE blob1 = 'request' AND blob4 = '2xx' AND blob5 != '' AND double18 >= 0
  AND timestamp > NOW() - INTERVAL '1' DAY
GROUP BY route, region, colo ORDER BY n DESC
```

## The operator's switches

Seven more kinds of statistics are collected only once switched on, on the
dashboard (`POST /api/admin/collect`, KV `config:collect:<name>`, `src/ops/collect.ts`).
All start off, and KV failing to answer reads as off.

### Active accounts (`active`)

Once a Singapore day, the first cron run after midnight counts the accounts
whose sessions were used in the last 1, 7 and 30 days (`src/ops/usage.ts`), in
all, by app (`web`, `android`, `mac`, `ios`, `unknown`; `api` counts keys
used) and by version (devices, from `x-terminus-client`). Only the totals
are written: `blob2` scope, `blob3` name, `blob4` the day, `double1..3` the
three windows.

```sql
SELECT blob4 AS day, blob3 AS app, max(double1) AS daily, max(double2) AS weekly
FROM terminus WHERE blob1 = 'active' AND blob2 = 'app'
GROUP BY day, app ORDER BY day
```

### Arrival-time accuracy (`eta`)

The cron joins a closed day's predictions (what the feed said, with the
plate: the `board` rows below, and before the first of them the `arrival`
rows, never both for the same time) with the timelapse recording of the same day
(where each plate was along its line every 30 s), and keeps the result in
R2 as `eta/YYYY-MM-DD.json` (`src/ops/eta.ts`): per prediction, the service,
how far ahead it was, how much later than said the bus came, and the hour.
A time for a bus leaving a route's first stop (`blob9`, the berth, ending
`-S`) isn't scored: its arrival there says nothing about when it leaves.
It needs the recorder on, the R2 bucket, `ANALYTICS_TOKEN` and
`CF_ACCOUNT_ID`; it
calls nobody but Analytics Engine. A bus counts as arrived 25 m before its
stop's mark on the line, interpolated between readings; the answer is good
to about 15 s.

`passingsOf` drops a reading more than 500 m behind the last good one (GPS
error and A1 and A2 reversing out of KRB stay inside that; further back is the
far side of a road the line takes both ways) or faster than 20 m/s, until
three such readings in a row agree. Two are enough when there is no good
reading from the last 2 minutes. A loop's end leads to its start only within
1,200 m of the two ends together, and readings over 2 minutes apart count for
nothing.

A prediction is matched with that plate's first arrival from the moment of
asking (a minute before, when it said 2 minutes or less) to 30 minutes after
the time said. A bus the recorder never saw at the stop is matched with its
next lap, so a few very late scores are the recording's error.

Each run scores one recorded day of the last 28, oldest first. Raise `ETA_V`
when the scoring changes and it scores those days again.

### Shuttle boards (`board`)

While `eta` is on, each board the Worker fetches from NUS (not a cached
copy read again) writes a row per bus with a plate and a live time, at
most 16: the arrival-time job's questions, at every stop anyone asks
about rather than only the stops answers chose. It keeps the columns of
an `arrival` row, so one query reads both: `blob2` the stop, `blob3` the
service, `blob6` the plate, `blob7` the crowd, `blob9` the berth,
`double1` the seconds to arrival from when the row is written (so the
fetch and the switch's read don't make the bus look late); `blob4`
is `''` and `blob5` `live`. No destination, request or location. Sixteen
a board keeps eight boards (`/api/me/stops` at most) and an answer's rows
under Analytics Engine's 250 writes per invocation.

```sql
SELECT blob2 AS stop, blob3 AS svc, count() AS n, avg(double1) AS eta_s
FROM terminus WHERE blob1 = 'board' AND timestamp > NOW() - INTERVAL '1' DAY
GROUP BY stop, svc ORDER BY n DESC
```

### Crash reports (switch `errors`, rows `apperror`)

`POST /api/errors` (`src/ops/apperrors.ts`), from the apps and the website, one
row each: `blob2` platform, `blob3` version, `blob4` fingerprint, `blob5`
type, `blob6` message, `blob7` stack, `blob8` OS or browser, `double2` 1
for a crash that ended the app. While switched off, reports are answered
and dropped.

Analytics Engine can't delete a row, so a crash dealt with is dismissed
on the dashboard instead (`POST /api/admin/crashes/dismiss`, KV
`config:crashes:dismissed`, fingerprint to when): the stats leave it out
until a report of it comes in after that. A dismissal is kept 8 days, past
the dashboard's week of reports. The fingerprint is the platform, type and
top five frames without line numbers; with no stack, or a stack of bare
MetricKit frames (a binary and an offset), the message with its numbers
and addresses blanked tells crashes apart. Scrubbing keeps an Apple
frame's trailing offset, which is what symbolicates it.

The dashboard's days are Singapore's (`formatDateTime(timestamp, '%Y-%m-%d',
'Asia/Singapore')`): Analytics Engine's `toDate()` gives the UTC day.

```sql
SELECT blob4 AS fingerprint, blob5 AS type, blob3 AS version, SUM(_sample_interval) AS n
FROM terminus WHERE blob1 = 'apperror' AND timestamp > NOW() - INTERVAL '7' DAY
GROUP BY fingerprint, type, version ORDER BY n DESC
```

### Old address and paths (`legacy`)

A request writes one row for each thing it uses that is on its way out
(`src/ops/legacy.ts`), so two when it uses the old address and also an old
path or an outdated app: `blob2` what (`address`: the old address,
terminus.rcn.sh or the beta's; `path`: the API's paths from before 3.0;
`outdated`: an app below `config:minClient`, answered 426), `blob3` who
sent it (the app and version from `x-terminus-client`, `browser`, or
`other`), `blob4` the route with no query, at most three parts, and any
part with a digit in it as `:id`. Apps from 3.6.0 call only terminus.run,
so the address is safe to detach once its rows stop.

```sql
SELECT blob2 AS what, blob3 AS client, blob4 AS route, SUM(_sample_interval) AS n, max(timestamp) AS last
FROM terminus WHERE blob1 = 'legacy' AND timestamp > NOW() - INTERVAL '30' DAY
GROUP BY what, client, route ORDER BY n DESC
```

### Settings (`settings`)

Once a Singapore day, with the active counts, the cron reads the profiles
of the accounts used in the last 30 days and counts each setting's values
(`src/ops/settings.ts`): `blob2` the setting, `blob3` the value (`on`/`off`, a
pace, a language, `some`/`none` for lists such as favourites), `blob4` the
day, `double1` the accounts with it, `double2` the accounts counted. One
more setting, `notifications`, counts devices instead: Android phones,
iPhones and web apps used in the 30 days (`double2`) and those with a push address
(`double1`), by app (`blob3`). Leave alerts aren't counted.

```sql
SELECT blob2 AS setting, blob3 AS value, max(double1) AS n, max(double2) AS of
FROM terminus WHERE blob1 = 'settings' AND blob4 = '2026-10-22'
GROUP BY setting, value ORDER BY setting, n DESC
```

### Requests with an API key (switch `keys`, rows `apikey`)

Each request made with an API key (`src/ops/keyuse.ts`) writes one row:
`blob2` the key's id (`api_keys.id`), `blob3` the route with no query,
`blob4` `ok` or `limited` (turned away by the key's rate limit), `double1`
1, and `index1` the key's id, so a busy key never thins out a quiet one's
counts. The dashboard joins the id to its owner while the key exists.

```sql
SELECT blob2 AS keyId, blob3 AS route, blob4 AS outcome, SUM(_sample_interval) AS n
FROM terminus WHERE blob1 = 'apikey' AND timestamp > NOW() - INTERVAL '7' DAY
GROUP BY keyId, route, outcome ORDER BY n DESC
```

### App and website timings (switch `timing`, rows `clienttiming`)

`POST /api/timings` (`src/ops/timings.ts`), from the apps and the website:
how long something the user waits for took. One row a sample: `blob2` the
metric, from the closed list `TIMING_METRICS`
(`src/timings-contract.ts`), `blob3` the client (`web`, `android`, `ios`,
`mac`), `blob4` its version (the website's is the Worker's), `blob5` `cold`
or `warm`, `blob6` the connection (`wifi`, `cellular`, `unknown`), `blob7`
the HTTP version (`http1`, `http2`, `http3`, `unknown`),
`double1` the ms, at most 120,000. `index1` is the metric. While switched
off, the apps are told not to send, and what still comes is dropped.

```sql
SELECT blob2 AS metric, blob3 AS client, blob5 AS start, blob6 AS connection, SUM(_sample_interval) AS n,
  quantileExactWeighted(0.5)(double1, _sample_interval) AS p50_ms,
  quantileExactWeighted(0.9)(double1, _sample_interval) AS p90_ms
FROM terminus WHERE blob1 = 'clienttiming' AND timestamp > NOW() - INTERVAL '7' DAY
GROUP BY metric, client, start, connection ORDER BY metric, client
```

`blob7` is what the last live `/api/me` or `/api/me/*` answer before the
sample came by, read by the Worker from `request.cf.httpProtocol` and told to
the app in `x-terminus-protocol`, since the app's HTTP client doesn't say.
Only Android sends it. It is `unknown` for the website, the iPhone and the
Mac, for apps older than 3.13.0-beta.2, and for what a launch showed before
its first answer. A `request_total` for a path outside `/api/me` takes the
version of the answer before it.

#### HTTP/3 against HTTP/2

[Android beta trial](../adr/0031-android-platform-http-engine.md). Two
readings, because a phone on HTTP/3 is on a network that lets it through, and
such networks may be better ones:

- *Did the beta get quicker?* Compare the versions, whatever the protocol:
  `3.13.0-beta.1` has HTTP/3 off, `3.13.0-beta.2` has it on. This is the one
  to decide by.
- *How often is HTTP/3 used, and how do its requests do?* Within a version,
  by `blob7`.

```sql
SELECT blob4 AS version, blob7 AS protocol, blob2 AS metric, blob5 AS start, blob6 AS connection,
  SUM(_sample_interval) AS n,
  quantileExactWeighted(0.5)(double1, _sample_interval) AS p50_ms,
  quantileExactWeighted(0.9)(double1, _sample_interval) AS p90_ms
FROM terminus_beta WHERE blob1 = 'clienttiming' AND blob3 = 'android' AND timestamp > NOW() - INTERVAL '30' DAY
  AND blob2 IN ('request_total', 'launch_fresh_card') AND blob4 LIKE '%-beta.%'
GROUP BY version, protocol, metric, start, connection ORDER BY metric, start, connection, version
```

The dashboard's app versions (Devices) are read from D1 on each load, not
from these rows: each device's last version by when it was last used, over
7, 30 and 90 days. A device unused for 90 days is signed out, so a version
with none in 90 days is one no paired device still runs.

## What the rows hold about people

No row holds an account id, email, IP address or coordinates. `apikey` rows
are indexed by the key's id, and a key belongs to one account, which the
operator's dashboard shows while the key exists; no other row is indexed by
anything about a person. An `answer` or `arrival` row's stop is where to
board, usually near the caller when the app sent a location, and
`blob4` is the destination (a class's venue, a place). On an `answer` row
`double6` is the walk to the stop and `double10` the walk the whole way to
the destination, both measured from the caller when the app sent a
location; `arrival` rows carry neither (-1). Together with the time, that
is a rough idea of where someone was and where they were going. The
privacy policy says so; don't add anything finer.

A `next` row is a time and nothing else, and a `request` row is a route's
name, its method and status class, times and counts, and the data centres
the request came in at and D1 answered from (`SIN`): a city at the finest,
with nothing beside it to say whose request it was. `active` and `settings` rows are totals only; nothing in them names or
follows an account, and no setting's value is a stop, place or class. A
`legacy` row holds the app version and a route with ids taken out, never
the query, address or account.
A `clienttiming` row holds only what its section above lists: no account,
session, device or install id, no place, and no address (used for the rate
limit alone).
An `apperror` row holds no account, session, device or install id, and the
address it came from is used only for the rate limit; its message and stack
are scrubbed of URL queries, email addresses, IP addresses, home folder names,
coordinates, long numbers and token-like strings (`scrub()`). Each app has a
switch to stop sending them. No ETA file holds a plate or anything about a
rider: `eta/<date>.json` holds only service, lead time, error and hour.
