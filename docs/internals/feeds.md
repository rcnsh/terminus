# Reading the bus feeds

A stop can have no bus due, a bus due now, or a feed we cannot read.
Keep those cases separate. Only the first lets the [answer engine](answers.md)
estimate the next shuttle from its usual gap. Treating a renamed field as
"no bus" can make an outage look like a healthy service.

Start with the [call limits](../operations/feed-limits.md) before changing
anything that reaches NUS or LTA. Never lower a cache interval, prefetch
unopened boards, scan for endpoints or add a poller. Use the
[dev stub](../guides/development.md) for measurements. Include a day
with three classes left when counting calls for Today.

## Who asks upstream?

For ordinary reads, use `getArrivals` or `getBuses` in
[fms.ts](../../apps/api/src/feeds/fms.ts), or `getPublicArrivals` in
[lta.ts](../../apps/api/src/feeds/lta.ts). These are also the boundaries
for the two raw data formats. Keep the raw field names here. Everything
downstream consumes the [shared types](../../apps/api/src/types.ts).

```mermaid
flowchart TD
    R[Resolved stop or service] --> C{Fresh edge copy?}
    C -->|yes| A[Use its original fetch time]
    C -->|no| Q{Breaker or failure memo?}
    Q -->|yes| S[Use stale copy if present, else unavailable]
    Q -->|no| I{Fetch already in progress?}
    I -->|same isolate| J[Join fetch]
    I -->|another isolate and stale copy| S
    I -->|otherwise| G{Feed gate}
    G -->|window available| F[Fetch and validate upstream]
    G -->|claimed elsewhere| W[Wait for shared result]
    G -->|gate unreachable| F
    F --> P[Return result to gate]
    P --> D{Usable result?}
    W --> D
    J --> D
    D -->|yes| E[Cache locally and answer]
    D -->|no| S
```

A person walking a few metres and a widget adding a cache-buster can
produce different request URLs for the same COM3 board. Both use
`arrivals/COM3`. A D2 position request uses `buses/D2`. A public stop
uses `public/` and its LTA code, even at a shared shelter. Stable and
beta use different internal cache hosts so a beta failure cannot silence
stable traffic in the same Cloudflare zone.

| Reader | Fresh edge copy | What happens during a slow refresh |
| --- | --- | --- |
| Stop, card, next class, public arrivals | 15 s | If a stale copy exists, return it after 2.5 s while the fetch finishes |
| Later class in Today | 120 s | Same fallback. A miss uses the ordinary 15 s gate |
| Service positions | 5 s | Wait for the result to avoid showing an old jump |

The last column is for the isolate that makes the fetch. Others in the
same data centre return a stale copy at once if they have one
([why](#why-both-a-cache-and-a-gate)).

These windows come from [config.ts](../../apps/api/src/config.ts).
The edge keeps answers for 300 seconds. A stale result still carries
the original `fetchedAt`. Once the entry expires the caller may have
to say "No live data". Never advance its timestamp to make it usable.

### Why both a cache and a gate?

[Edge cache](../../apps/api/src/feeds/edgecache.ts) entries are local to
one data centre. Two simultaneous misses in Singapore and another city
would each ask NUS. The [feed gate](../../apps/api/src/feeds/feedgate.ts)
is one Durable Object per key, shared across data centres. It persists
the claim time, pending flag and result across eviction. The winner makes
the call and returns its result with that claim time. A late result
cannot overwrite a newer claim. Even a failed call holds the window.

Other callers wait up to six seconds for that result. No result means
`GateBusy`, which says nothing about upstream health. It opens no breaker
and leaves no failure memo. A gate request itself has seven seconds.
If the gate is unreachable or too slow the local safeguards still apply
and the caller can fetch. A claim arriving after this deadline cannot
reserve a window that nobody will fill. This fallback is a limit on the
cross-site guarantee.

Within an isolate, concurrent requests share a promise. Other isolates
in the same data centre can see a `/pending` marker and return their
stale copy. A cold reader still goes to the gate. Cache writes run under
`waitUntil`. The settled promise stays available until the writes finish,
including the marker write. A one-second `done` entry then replaces the
marker. A URL fragment would collide with the answer, and deleting the
marker proved unreliable ([workerd #2575](https://github.com/cloudflare/workerd/issues/2575),
669 failures on stable in the week to 23 December 2026). A stranded
marker could keep a stale answer on screen for another 30 seconds.

See the [edge cache tests](../../apps/api/test/edgecache.test.js) and
[gate tests](../../apps/api/test/feedgate.test.js), including the case
where a claim arrives after the caller gives up.

## Reading a stop

The [captured rows](../reports/feed-observations.md) explain the aliases.
`unwrap` follows up to eight wrapper levels. Prefer recognised lists
such as `shuttles` and `timings`. The fallback must find rows, because
`hints` can be a neighbouring array of strings. A missing list fails
the fetch. An explicitly empty list can be a valid empty board.

1. Canonicalise familiar service names. `d2` and `D 2` compare as D2.
   Preserve an unfamiliar name for a route that might precede the next
   scrape. Reject a non-empty response if no service is recognisable.
2. Prefer seconds to rounded minutes. Treat negative values, clock
   strings, implausible waits beyond a week and blank or boolean seconds
   as missing. Keep zero. Deduplicate by service, time, plate and berth.
   Read capacity and ridership together when available. Preserve missing
   crowd data. Set `ends` from the berth suffix here.
3. Validate the source as well as the normalised list. `arrivalsProblem`
   needs a readable row. A dash or an empty arrivals list can explicitly
   mean no bus. A null or missing first time is different. A garbled
   later time can spoil a row even if its first time parsed.
4. With good and bad rows together, `arrivalsUnread` names affected
   services in `StopArrivals.unread`. Those services get `unknown`.
   A readable neighbour can stay live. If all rows are unusable, fail
   the fetch and try the stale copy.

### Two clocks

Suppose a reply stamped 09:00:00 says 180 seconds. The successful
request went out at 09:00:20. `stampLagS` subtracts 20, leaving 160
seconds at fetch time. A board read ten seconds later shows 150.
Subtracting the first 20 again would put the bus at the stop too soon.

The lag cannot take a wait below zero. A missing, unparseable, future
or more than 90-second-old stamp contributes zero. Keep the request
time as the cache clock. Using the stamp for freshness would make
typical replies expire before they arrived.

`busesProblem` similarly catches missing plates, absent positions and
lists with no usable bus. Explicit zero pairs are the feed's "no fix
yet" exception. Null and blank coordinates never place a bus at zero,
and missing direction never points it north. See
[reader tests](../../apps/api/test/fms.test.js) and [map placement](map.md).

### DataMall

The public reader checks `Services`, `ServiceNo` and `NextBus`, then the
optional second and third slots. An empty `EstimatedArrival` string is
an empty slot. A timestamp needs a zone. Drop a bus more than a minute
past and show a just-due one as now. Only a positive monitoring flag
gives a live time. An unmonitored prediction comes from the timetable.

A single route of that number at this stop fixes the direction. With
two possibilities, match `DestinationCode`. Missing destination data
then fails validation. An explicit destination matching neither may be
a short working. Omit it and warn at most hourly per stop. A DataMall
outage has its own breaker. See [LTA tests](../../apps/api/test/lta.test.js).

## Failure and recovery

| Signal | Scope and response |
| --- | --- |
| Ordinary failed fetch | Remember the key for 20 s. A failed mint also has a 20 s memo |
| 5xx at the NUS arrivals or position endpoint | Quiet that endpoint for 60 s. The other one can still work |
| NUS auth 5xx, 429, timeout, failed connection, refused version or key | Quiet the NUS feed for 60 s |
| Other proxy refusal inside HTTP 200 | At most one retry with a newer session if available |
| Refusal of a version already replaced in KV | Forget the old version locally. Do not quiet callers using the new one |

The five-second [HTTP timeout](../../apps/api/src/http.ts) includes the
body. A failed connection may throw a plain Error in workerd and a
TypeError in Node. HTTP failures get no token retry. When the monitor is
green but one board has no data, check the `feed arrivals` and `feed buses`
error rows in [analytics](../operations/analytics.md). Repeated failures
are suppressed per key for ten minutes. A quiet mint made no call.
For an incident affecting the whole service see
[monitoring](../operations/monitoring.md).

### The guest session

[auth.ts](../../apps/api/src/feeds/auth.ts) uses the public guest token.
Never use NUSNET credentials. Keep secrets in Worker secrets or local
`.dev.vars`. Redact refusal details before they reach email or logs,
including truncated tokens. A response body can end halfway through a
credential.

The configured device ID wins, then KV `auth:deviceid`. A failed read
must fail the operation. Inventing an ID then could overwrite the real
one. On first creation two isolates may race, so read back the stored
winner before relying on a local memo. Keep the issued user ID, token
and version together. The Worker reads JWT expiry to schedule refresh,
with 60 seconds' margin and a one-hour default. It makes no authorisation
decision from the decoded claims.

Pass `env` through [withTimedBindings](../../apps/api/src/timing.ts)
in requests, crons and Durable Objects that use the feed. Within an
isolate, the token cache keys sessions by `env.KV`. Mixing raw and
[wrapped bindings](../../apps/api/test/bindings.test.js) splits that
cache. A caller can miss a renewal and make an extra call to NUS.

Cold reads for several stops share a mint per isolate and version. On
a retry look for a newer session locally and in KV first. A forced mint
skips both caches and can join a mint in progress. The remint interval
is at least a minute per data centre.

The 15-minute cron can renew a still-valid matching token with less
than half its lifetime remaining. A failed renewal leaves the old token
usable. A version or key refusal marks that token in `auth:renewRefused`
until expiry. Success sets `auth:renewed` for twelve hours. Missing or
expired credentials are left to demand. See
[token tests](../../apps/api/test/feed-token.test.js).

### When NUS requires a new app version

`10009` can come from either host. [appversion.ts](../../apps/api/src/feeds/appversion.ts)
uses a version named by the refusal or the newer Android version name
from Google Play. The store omits the build code. The bounded search
tries at most three candidates per check, ten codes per release, none
refused twice, reading Play at most hourly. Each trial must both mint and fetch
one stop. Do not repeat that search manually.

The accepted `config:appVersion` in KV overrides `NEXTBUS_APP_VERSION`
within a minute. A malformed override is ignored. The weekly scraper
reads the Worker's choice too. This version belongs to uNivUS.
`config:minClient` controls which terminus apps can connect. Its
two-minute copy job must never fetch upstream. See
[configuration](../operations/configuration.md),
[version tests](../../apps/api/test/appversion.test.js) and the
[request floors](../../apps/api/test/feed-limits.test.js).
