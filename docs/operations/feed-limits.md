# Feed limits (AGENTS.md, rule 2)

The Worker's and probes' calls to NUS's shuttle feed and LTA DataMall, and the
limits on each: the detail behind rule 2 in AGENTS.md.
[Tests](../../apps/api/test/feed-limits.test.js) enforce the call windows,
back-offs, oldest fallback and recorder limits, not the timeouts, token
lifetimes or `versionMemoMs`.
See [the decisions](../adr/README.md) for the reasons.

## What is prohibited

Excessive calls to NUS and LTA (ADR 0003). A call is excessive when it:

- goes round or lowers a limit on this page;
- comes from a new scheduled or background poller, or a wider timelapse
  recorder (ADR 0004);
- repeats with no person and no change behind it: a loop, a retry that
  does not back off, a refresh faster than its screen's own, a request for
  every small movement;
- asks in bulk or ahead: boards, stops or days nobody opened, or a scan
  for endpoints. The owner has approved [one exception](#the-probes-by-hand-only).

A request for what is on someone's screen may cost a few more calls than
the version before it. That is fine while something the person did, or a
place that changed, bounds it. Count it against the dev stub and write the
count where the behaviour is described. Count anything that asks for
Today's list on a day with three classes left: the list asks NUS about the
stop each later class starts from, unless a copy under 120 s old is kept, so
a one-class day hides its cost.

## On request

Send ordinary requests through the [edge cache and gate](../internals/feeds.md).
A cache miss asks one Durable Object per stop or service to enforce the
window across data centres. Never bypass it. Use the [dev stub](../guides/development.md)
to count calls.

### Cache and retry windows

These are the minimums in [config.ts](../../apps/api/src/config.ts).
See [feed observations](../reports/feed-observations.md) for the measurements.

| Setting | Window | Applies to |
| --- | --- | --- |
| `arrivalsMs` | 15 s | Each NUS or LTA stop, including the card and the next class. NUS recalculates roughly every 35–40 s. |
| `laterArrivalsMs` | 120 s | A local copy for a later class in Today, on either feed. A miss uses the 15 s gate. |
| `busesMs` | 5 s | Live positions per service. Buses move in the feed about every 15–20 s. |
| `staleMaxS` | 300 s | Oldest fallback on failure. After expiry report an error. |
| `staleRaceMs` | 2.5 s | Wait for fresh arrivals when a stale copy is ready |
| `upstreamTimeoutMs` | 5 s | Each upstream call |
| `failMemoS` | 20 s | Pause a failed stop, service or token mint |
| `breakerS` | 60 s | Pause after a refusal of the version or key, 429, auth 5xx, timeout or connection failure. A shuttle endpoint's 5xx pauses only that endpoint. |
| `remintGapS` | 60 s | At most one fresh token per data centre after a refusal. Retry once only for a recoverable session refusal. |
| `tokenSkewS` | 60 s | Subtract from token lifetime to refresh before expiry |
| `tokenDefaultS` | 1 hour | Token lifetime if JWT has no `exp` |
| `versionMemoMs` | 60 s | Refresh `config:appVersion`, which overrides the secret and must track the Play Store |

Allow about six minutes for a [minimum client version](configuration.md#oldest-app-still-served)
change with or without `KV_COPIES`.

A later row that reuses a board cannot detect an outage. This can delay
the breaker. On 23 December 2026 another account made four calls where
the row would have made one. See [ADR 0035](../adr/0035-later-classes-from-a-kept-copy.md).

## The timelapse recorder, the one poller

`src/map/timelapse.ts`, `src/map/timelapsedo.ts`. The only code that
polls the NUS feed on a schedule rather than on request. Its limits:
- **Rate:** each service's live buses once per `TIMELAPSE.pollMs` (30 s),
  spread across that time, never below `MIN_POLL_MS` (15 s, enforced in
  code). Arrivals are never polled.
- **Path:** `getBuses()`, the map's own path, so the 5 s cache,
  `failMemoS` and the breaker all apply. An open breaker skips the poll.
- **Hours:** `TIMELAPSE.hours` (06:30 to 00:30 Singapore time), and only
  services inside their own operating hours. It stops early when no bus
  is out.
- **Kill switch:** KV `config:timelapse` = `off` stops it within a round,
  without a deploy. Otherwise the `TIMELAPSE_ENABLED` var applies: on for
  the stable site, off for the beta, off when unset.
- **Back-off:** after a round in which no service answered, the next
  waits 2, 4, then 8 times as long.

At most 17,280 polls a day (`TIMELAPSE.maxPollsPerDay`, enforced in
code: more routes in `stops.json` lengthen the interval), and every
request counted on the dashboard (a retry inside a poll too). Don't add another poller, don't widen this one's
hours or rate, don't point it at arrivals or LTA, and don't reuse its
alarm for anything else that calls NUS.

## The crons and the Trip objects

A few other scheduled calls exist, small and bounded; don't grow them.
The stable Worker's 15-minute cron health check asks NUS for one stop
and LTA for one stop each run, past the cache on purpose
(`src/ops/monitor.ts`). While NUS refuses our uNivUS version, the same check
reads Google Play at most hourly and tries at most three new version
strings on that stop per run, ten per release, never a refused one twice
(`src/feeds/appversion.ts`). The beta's cron makes no health check: it reads
the breakers its own traffic opened (`src/feeds/feedwatch.ts`), and runs
the version search only while NUS is refusing the beta. Both crons
mint a new guest token while the kept one is still good with under
half its lifetime left (`renewToken` in `src/feeds/fms.ts`), trying
each run until one works, but not again for a token whose renewal NUS
refused for its version or key (`auth:renewRefused`): at most two a day
(`auth:renewed`). Each push
user's Trip object (`src/push/tripdo.ts`) wakes at most every 30 s to
recompute the card, asking for its stops through the cache.

The second cron trigger, every 2 minutes, is not a poller of the feed: it
never calls NUS or LTA, or makes any `fetch`. It copies one setting,
`config:minClient`, from KV to D1, so that the first request after a quiet
spell needn't wait for KV (ADR 0036). `kv-copies.test.js` holds it to that.
Don't add anything to it. A site has it only while `KV_COPIES` is on there,
because a Worker from before it would run the whole 15-minute cron every 2
minutes: 30 more health checks of NUS and of LTA an hour. Rolling back past
it is in [deployment](deployment.md#settings-copies-and-the-two-minute-trigger).

## The probes, by hand only

The probes enforce their limits in code. `probe_buses.py` polls at most 6
services (`MAX_SERVICES`), none faster than every 5 s (`MIN_EVERY_S`, the
map's `TTL.busesMs`), for at most 10 minutes; after an error it backs off
10, 20, 40 s (at most 60) before a fresh token, and stops at the sixth error.
`probe_arrivals.py` polls at most 4 stops (`MAX_STOPS`) every 5 s for at
most 15 minutes, ends on any refusal, 429, 5xx or timeout, and sends a fresh
random device id, never the Worker's, as each uNivUS install has its own.
Both take their feed client from `scrape_stops.py`.

Two recorders read a live site's API instead, so the Worker's cache, gate
and breakers apply to them too:

- `record_buses.mjs` reads `/api/buses` every 5 s per service, for at most
  60 minutes. After an error it leaves that service for 20 s, doubling to
  5 minutes.
- `record_eta.mjs` reads `/api/buses` at most every 20 s per service and one
  `/api/arrivals` board at most every 10 s (15 s unless told otherwise),
  until a clock time at most a day away. While no bus is out it asks only
  for one service every 5 minutes. After an error it waits 20 s, doubling
  to 5 minutes. It takes every stop on its services' routes in turn, boards
  nobody opened included. The owner approved that as an exception, for runs
  by hand only: never schedule it or copy it into another probe.
