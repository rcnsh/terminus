# Feed limits (CLAUDE.md, rule 2)

Every call terminus makes to NUS's shuttle feed and LTA DataMall, and the
limits on each: the detail behind rule 2 in CLAUDE.md.
`test/feed-limits.test.js` holds the floors, and ADR 0003 and ADR 0004 the
reasons.

## What is prohibited

Excessive calls to NUS and LTA (ADR 0003). A call is excessive when it:

- goes round or lowers a limit on this page;
- comes from a new scheduled or background poller, or a wider timelapse
  recorder (ADR 0004);
- repeats with no person and no change behind it: a loop, a retry that
  does not back off, a refresh faster than its screen's own, a request for
  every small movement;
- asks in bulk or ahead: boards, stops or days nobody opened, or a scan
  for endpoints.

A request for what is on someone's screen may cost a few more calls than
the version before it. That is fine while something the person did, or a
place that changed, bounds it. Count it against the dev stub and write the
count where the behaviour is described. Count anything that asks for
Today's list on a day with three classes left: the list asks NUS about the
stop each later class starts from, unless a copy under 120 s old is kept, so
a one-class day hides its cost.

## On request

Arrivals are cached 15 s per stop
(`TTL.arrivalsMs`; Today's list takes a copy up to 120 s old for its later
classes, `TTL.laterArrivalsMs`), live buses 5 s per service (`TTL.busesMs`), all in
`src/config.ts`. Never lower these, poll in bulk, or scan for endpoints.
Upstream failures back off (`failMemoS`, `breakerS`): a refused version
or key, a 429 or 5xx from a NUS host, or no answer at all (a timeout,
a failed connection), opens the breaker; a failed token mint isn't
tried again for `failMemoS`; a refused call is retried once, with a
token minted at most once a minute (`remintGapS`). The cache is per
Cloudflare data centre, so a miss asks the feed gate
(`src/feeds/feedgate.ts`, one Durable Object per stop or service) first: one
call per key per window across every data centre. Don't route a feed
call around it. The same goes for LTA DataMall, the public buses' feed (`src/feeds/lta.ts`):
one call per stop per 15 s, through the same cache
(`src/feeds/edgecache.ts`).

On failure the cache serves a stale answer if one exists (up to
`staleMaxS`), and a failed stop isn't asked again for `failMemoS`.

Why each `TTL` value is what it is:
- `arrivalsMs` (15 s): NUS works a stop's times out only every 35 to 40 s
  (`scripts/probes/probe_arrivals.py`), so a shorter window adds calls and
  no fresher times.
- `laterArrivalsMs` (120 s): how old a kept copy may be for a `later` row
  of Today's list (`dayPlan`), shuttles and public buses alike; the card and
  the list's `next` row keep the 15 s. The clients keep a list two minutes,
  so a later row on a screen was that old already (ADR 0035). While NUS
  answers, it only spares calls: with no copy that young, the row goes
  through the same cache, gate, back-off and breaker as any other, and the
  gate's own window stays 15 s. When NUS is down, a row that took a copy
  hasn't found that out, so the breaker opens on a later request instead:
  counted on 23 December 2026, another account's four calls where there had
  been the row's one.
- `busesMs` (5 s): the feed moves a bus every 15 to 20 s
  (`scripts/probes/probe_buses.py`); asking every 5 s sees each move
  within 5 s, and the map glides between them.
- `staleMaxS` (300 s): past it the edge cache entry expires and a dead
  upstream is an error, not an old answer.
- `failMemoS` (20 s) covers a stop, a service's buses, a public stop and a
  token mint, so an outage never turns every request into another call.
  `breakerS` (60 s) quiets the whole feed after a refused version or key,
  a 429, a 5xx or no answer.
- `remintGapS` (60 s): at most one fresh token per data centre after a
  refusal. `versionMemoMs` (60 s): a version written to
  `config:appVersion` is live everywhere within it, one written to
  `config:minClient` within about six minutes, `KV_COPIES` on or off (internals.md, "Oldest app
  still served").
- `upstreamTimeoutMs` (5 s) per call, so a hung NUS can't hang a widget;
  `staleRaceMs` (2.5 s), how long to wait for a fresh answer when a stale
  one is ready.
- `tokenSkewS` (60 s) comes off a token's lifetime, so it is refreshed
  before it expires rather than racing it; `tokenDefaultS` (1 hour) is the
  lifetime of a token whose JWT carries no `exp`. The uNivUS version string must track the Play Store; KV
`config:appVersion` overrides the secret.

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
strings on that stop per run, ten per release, never one twice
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
it is in [releasing.md](releasing.md).

## The probes, by hand only

The probes enforce their limits in code. `probe_buses.py` polls at most 6
services (`MAX_SERVICES`), none faster than every 5 s (`MIN_EVERY_S`, the
map's `TTL.busesMs`), for at most 10 minutes; after an error it backs off
10, 20, 40 s (at most 60) before a fresh token, and stops after 5 errors.
`probe_arrivals.py` polls at most 4 stops (`MAX_STOPS`) every 5 s for at
most 15 minutes, ends on any refusal, 429, 5xx or timeout, and sends a fresh
random device id, never the Worker's, as each uNivUS install has its own.
Both take their feed client from `scrape_stops.py`.
