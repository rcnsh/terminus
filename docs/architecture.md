# How terminus answers a rider

The [Worker](../apps/api/README.md) chooses the trip and writes the card in
English or Simplified Chinese. Each client draws that card and counts down
to its timestamps. A change to how a bus is chosen belongs in one place
([decision 0001](adr/0001-server-words-the-card.md)).

```mermaid
flowchart TD
    Clients["Web · Android · Mac · iPhone and Watch"] -->|GET /api/me/next| Worker["Cloudflare Worker"]
    Profile["D1 · profile and sessions"] --> Worker
    Calendar["Timetable and academic calendar"] --> Worker
    Worker --> Plan["Choose destination and plan"]
    Trip["Trip object · today's state"] <--> Plan
    Plan --> Compare["Compare bus and walking options"]
    Graph["Bundled routes and campus paths"] --> Compare
    Feeds["NUS and optional LTA arrivals"] --> Cache["Feed gate and edge cache"]
    Cache --> Compare
    Compare --> Card["Word the card"]
    Card --> Clients
    Trip -->|phase changes| Push["FCM · Web Push · APNs"]
    Push --> Clients
```

## Follow one request

On the [dev stub](guides/development.md), the test rider lives at PGP
and has GEA1000 at UTown. Open Now and follow the request from the
[router](../apps/api/src/index.ts) into the [account routes](../apps/api/src/accounts/me.ts).

| Question | Where to look |
| --- | --- |
| Which rider, and what preferences? | [Accounts](internals/accounts.md) identifies the session and reads the profile. |
| Is the class on today? | The [planner](internals/timetable.md) checks teaching weeks, exceptions and time of day. |
| Should I walk, and which stop is on my side? | The [answer engine](internals/answers.md) compares complete trips, including the walks at both ends. |
| Is that bus actually coming? | [Feed readers](internals/feeds.md) distinguish live times, stale data and estimates. Only the raw readers know the upstream formats. |
| What happens when I tap Compare buses? | [Earlier and later](internals/trips.md#earlier-and-later) lists the other buses. Only choosing one changes the plan and its [alerts](internals/notifications.md). |
| What should the screen say? | [Card wording](../apps/api/src/answer/card.ts) produces the display values. Compare with the [shared fixtures](../fixtures/README.md). |

The [map](internals/map.md) has a separate path. It draws route geometry
from `/api/campus`, live shuttle positions from `/api/buses` and background
streets from `/map/*`. A moving marker isn't the source of an arrival time.

## Where data lives

| Store | Contents and lifetime |
| --- | --- |
| [Bundled data](../apps/api/data/) | Stops, lines, walking paths, rooms, residences, calendar and service hours. A new bundle takes effect on deploy. |
| D1 | Accounts, sessions, pairing codes, profiles, reports and [optional copies](operations/deployment.md) of settings and trip state. |
| KV | Guest credentials, runtime switches, calendar refresh, operator passkeys and feed health. Updates take time to propagate. |
| Edge cache | Short-lived answers shared within a data centre. The [feed gate](operations/feed-limits.md) enforces limits across centres. |
| Durable Objects | One rider's Trip, a chosen day's timelapse recorder and a gate per feed key. |
| R2 | Downloads, street map and timelapse days. |
| Analytics Engine | [Operational measurements](operations/analytics.md). |

## What runs without a request

The [monitor](operations/monitoring.md) handles health checks and housekeeping.
A Trip can wake for its next change. The timelapse recorder, off except
on chosen days, is the only scheduled feed poller. Read the [limits](operations/feed-limits.md) before
changing any of these paths.

Stable and beta have separate [resources](operations/configuration.md).
The Worker also serves the website and app downloads.
[Deploying](operations/deployment.md) changes the API and website.
[Releasing](operations/releases.md) updates installed apps.

[Find the source](guides/repo-map.md) · [Read the decisions](adr/README.md) · [Documentation home](README.md)
