# Which bus should I catch?

Start in [answerFor](../../apps/api/src/answer/answer.ts). Its inputs are
a place to reach, where the person can start, a clock and preferences.
For a class there is also a deadline. [Timetable](timetable.md) explains
how those inputs are chosen. [Trips](trips.md) explains why an existing
plan may keep a different bus from the one a new search would choose.

The Worker returns the decision and the words to show, in English or
Simplified Chinese. Clients can count down the times. Changing the
decision in a single client would leave the other devices and reminders
disagreeing with it. See the [API contract](https://terminus.run/docs)
and [whole answers](../../fixtures/answers) for the result.

```mermaid
flowchart TD
    A[Origin, destination and clock] --> G[Select graph and walking paths]
    G --> H{Already there?}
    H -->|yes| Y[Arrival card]
    H -->|no| C[Shortlist boarding stops by route order and usual duration]
    C --> T{Direct route?}
    T -->|yes| B[Collect boards in one round]
    T -->|no| X[Consider one shuttle change]
    X --> B
    B --> D[Find catchable departures]
    D --> R[Rank trips to the destination]
    D --> L[Work backwards from a class deadline]
    G --> W[Walk the whole way]
    R --> V[Compare with walking]
    W --> V
    V --> F[Word the card and alternative]
    L --> F
```

## Why the stop across the road can win

Two shelters may be closer together than a phone's location error.
[resolve.ts](../../apps/api/src/answer/resolve.ts) indexes the ordered
stops for each service. `reach` asks whether this run gets from the
boarding stop to the destination. On a loop both sides might work, but
riding fourteen stops loses to riding two. Crossing a terminal to start
another run costs another headway, the usual time between buses.

For example, from Opp KR MRT to Central Library, A2 passes Ventus.
The routed walk from Ventus to CLB is 292 m. To reach IT opposite CLB
on the bus you would go through Kent Ridge Bus Terminal onto a new run.
Compare both trips all the way to the library door.

A stop destination admits its opposite and other stops within 400 m
by footpath. Getting off nearby must shorten the walk. Standing at
Ventus still leaves a journey to CLB. A room, home or named place has
its own set of stops. Use the actual alighting stop for `off` and the
remaining walk for `walkEnd`. Either PGP or PGP Foyer might serve a
given home. The leave time carries the chosen `toCode` so the ride can
be followed to the right one.

[graph.ts](../../apps/api/src/answer/graph.ts) applies
[manual pairs](../../apps/api/data/opposites.json) where names fail,
such as Opp NUSS and AS 5. Replacing a pair unlinks both old partners.
Two stops listed merely as nearby may substitute for each other on
Nearby when GPS drifts. Routing keeps them distinct. The direction at
a terminus is another decision. `resolveBerths` drops runs ending
there when a non-ending row exists, even when the terminating bus is
due first. If every row ends there it retains the rows but marks the
direction unconfirmed. Several remaining berth codes also trigger
that warning. See the [direction tests](../../apps/api/test/logic.test.js)
and the
[COM3 example](../reports/feed-observations.md).

## Which stops get a live lookup?

Picking stops is a prediction made **before** any board arrives.
`candidateStops` usually has three places for a located journey within
550 m. `likelyTripS` adds the walk, half a headway, ride and onward
walk. It estimates which boards are worth asking for. A bus actually
pulling in can reverse the order.

- Keep the stop of a chosen bus and the one the person is standing at,
  or the nearest. This helps the recommendation survive the walk there.
- Prefer shuttles running when the rider needs them, then those running
  now, then ones near opening or closing. A public-only stop comes
  before an out-of-hours shuttle stop. Use likely duration within a group.
  Leave room for a direct service by limiting extra candidates that
  only pass near the destination.
- Prune a farther stop if a closer one offers the same shuttles earlier
  in the passenger's walk and there is no useful chance to catch up.
  Down the line the test allows twice the usual ride time. Never assume
  a departure past a terminal is the same bus.
- Nearby, a usual stop and the start of a change use the ordinary
  450 m radius. Nearby home stops can join the search. Without a fix,
  begin at the origin and its opposite, accounting for the crossing,
  or use the home or room stops and their individual walks.

If nothing useful is in range, keeping the nearest stop lets the Worker
still price a walk. A missing origin and location calls for setup. A
person already at the destination can get a live arrival card without
any upstream call. A place code that isn't a stop must never reach the
[feed](feeds.md).

The shortlist trades completeness for a bounded number of calls. In a
weekday comparison of 38,000 journeys from an 80 m grid outside residences,
the nearest three stops within 450 m missed a trip over a minute faster
12.7% of the time. The shortlist missed 7.1%, at the same average 2.12
stops asked. The reference considered stops within 800 m and four sets
of bus times. On Sunday the figures were 12.6% and 6.4%. The chosen stop
fell out during about one walk in 100, against one in 500 for nearest
three. Test both the initial choice and the walk towards it in
[candidates.test.js](../../apps/api/test/candidates.test.js).

## Can I make this bus?

[Departures](../../apps/api/src/answer/departures.ts) works on absolute
times. The [feed reader](feeds.md) has already deducted the age of NUS's
reply when it arrived. Now take account of the time in cache. A bus due
in 90 seconds on a 15-second-old board leaves 75 seconds. A 60-second
walk plus the 20-second boarding margin misses it. Comparing the original
90 seconds to that walk would recommend a bus the rider cannot reach.

Except inside their own residence, within 30 m of the stop and no closer to
its opposite, the rider's walk and margin disappear. A bus just arriving has
a 30-second allowance at the stop. This is separate from the more generous
radius used to recognise a [trip phase](trips.md).

| Quality | What the time means |
| --- | --- |
| `live` | A current measured arrival |
| `stale` | An earlier measured arrival, with the original fetch time |
| `scheduled` | A shuttle estimate from headways or an operator timetable from LTA |
| `unknown` | No usable time, including an unreadable service or an unavailable feed |
| `ended` | No service at this time, or no bus that goes there |

Only measured times can become stale. An estimate from an old board
remains an estimate. A failed feed must never turn into a healthy empty
board. At a shared shelter `mergeFeeds` keeps each source's availability,
age and freshness so a live 95 can coexist with unavailable shuttles.

### Estimating the next departure

[Hours](../../apps/api/src/answer/hours.ts) are in Singapore time.
[Hand-kept hours](../../apps/api/data/service-hours.json) override the
graph. `null` or `[null, null]` means no service that day. A missing or
malformed window leaves previous information in place. Unknown hours
allow service. A close earlier than the opening extends into tomorrow.
Holidays use Sunday hours. Check yesterday's tail before ruling out
a bus after midnight.

When the feed lists a last bus, project the next one by the headway
at that bus's time. Repeat until the close, adjusting across changes of
hour. A projection past the close is lost. Without a live anchor, use
a window a headway wide from when the person can reach the stop, cut at
the close. The card uses the midpoint. A class's leave time allows
for the far end. Without a class there is no leave time, as the bus
may come first thing. With a 12-minute gap and no other information
that is a six-minute expected wait and twelve minutes to budget.

For a class the windows align with the latest acceptable boarding time.
They can extend beyond the ordinary one-day horizon. Before opening,
allow a first bus within a headway of the start and join the later
windows without a gap. At 06:30 a service opening at 07:15 can still
get someone to an 08:00 class. Do not spend the wait until opening as
if the person had to stand at the stop all that time.

A selected departure anchors neighbouring estimates even after live
times run out. IDs distinguish passes by the same plate, and number
guesses from their anchor. That lets the [step controls](trips.md)
find the card's bus among alternatives without needing a second board.

### Where the gaps come from

[measure_headways.mjs](../../apps/api/scripts/data/measure_headways.mjs)
uses [recorded days](map.md) from R2, with no new feed calls. It measures
the median gap at a stop, or the lap for a lone bus. Keep only matching
route lines. Redrawing P left only days from 10 December 2026 in the
vacation for that measurement. Exclude bunches under 30 seconds and
breaks over two hours. A median needs 20 gaps and an hour needs a
measured day group.

[Headways](../../apps/api/data/headways.json) vary by service, term,
exams or vacation, day kind and hour. Reading week ran within half a
minute of teaching weeks. In the November–December 2026 exams, weekday
A and D gaps grew by three to four minutes at 09:00 and by up to three
at 07:00 and 13:00, while the 16:00 service grew denser. At 20:00 and
21:00, D2 ran every 15 minutes against 11 in term. K, R1 and R2 showed no
such change.

Use the nearest measured hour for that day group, then the service's
usual gap. Exam days missing a group can borrow term data. For an
unmeasured period or beyond the calendar use at least the 12-minute
default or the usual gap if longer. Time-independent comparisons use
the usual gap, normally the term median. See
[headway](../../apps/api/test/headways.test.js) and
[departure](../../apps/api/test/departures.test.js) tests. Whole-answer
fixtures pin headways so a new measurement does not rewrite every client
test.

## Comparing complete journeys

The [tuning constants](../../apps/api/src/config.ts) are in seconds
and metres. Shuttle rides allow 95 seconds per hop, with a speed limit
of 7 m/s on long hops such as P's. This separates two stops from
fourteen more reliably than four from five. The
[experimental arrival model](eta-model.md) is a separate measurement.

`scoreOptions` orders measured times first, then the cost of reaching
the destination. Add half a second for every second on foot, including
a change's crossing and the final walk. Turning off `preferBus` removes this
extra weight. Times shown to the rider always use actual seconds.
[walkVerdict](../../apps/api/src/answer/format.ts) requires a weighted
advantage of more than two minutes for walking to beat a measured bus.
Against an estimate, any weighted advantage can win.

A fare costs three minutes in the comparison, a change four. Even a
measured paid or two-bus trip must justify that cost against an estimated
free or direct one. An option with no time cannot win back the headline
this way. For a direct trip prefer another service as the alternative.
Offer the same service elsewhere only within four minutes of the winner.

`confidence` measures the choice of **stop**. A 60-second advantage over
the best other stop gives 0.60 (0.5 plus the margin divided by 600).
The ceiling is 0.97, or 0.85 with a change, 0.75 without coordinates,
0.90 without another stop and 0.50 for an ambiguous berth. Treat a
near tie as such. This number does not predict punctuality.

### One change

[transfer.ts](../../apps/api/src/answer/transfer.ts) currently uses
`noDirect`. Only when no single bus goes there does it try two different
shuttles. A change can use the same stop or its opposite. Rank routes
from the graph, allowing half a headway per bus, the crossing and a
minute to change. Time at most eight routes and request at most two
extra change stops in the same round as the origin boards.

Take the first catchable second bus after the first ride and change.
A projected second bus makes the trip estimated. The weaker quality
applies to the whole journey. The departure, leave time and first stop
refer to bus one. `change` carries bus two, and arrival refers to the
end of the journey. For a class, work backwards from the room to the
last usable second bus and then the last first bus that reaches it.
Check the resulting arrival forwards. See
[transfer tests](../../apps/api/test/transfer.test.js).

### A paid option

[public.ts](../../apps/api/src/answer/public.ts) builds a second graph
for opt-in journeys. The [LTA scraper](../../apps/api/scripts/data/scrape_lta.py)
keeps stops within 200 m of shuttle stops, merging the nearest shared
shelter within 20 m, one per shuttle stop. Others keep five-digit codes.
A service needs at least two campus stops. Two missing times marked
`-` mean no service that day, important for weekday-only 95B and 96A.

`151/1` and `151/2` display as 151. The [reader](feeds.md) distinguishes
directions. Use distance along the route at 5.5 m/s. The 95 goes out
to Holland Village between two campus calls. Counting only those stops
would miss the detour. Mark the leg `paid`. The shuttle map has no
public vehicles. The per-stop data cannot supply them without bulk
polling. Contains information from LTA DataMall accessed via the
Singapore Open Data Licence. See [public tests](../../apps/api/test/public.test.js).

## Leaving for class

[leave.ts](../../apps/api/src/answer/leave.ts) works backwards from the
deadline, allowing the walk from the actual alighting stop and the ride,
then the walk to board. This answers a different question from "what can I
catch now?" Estimated and stale times stay marked, even on a saved plan.

[crowd.ts](../../apps/api/src/answer/crowd.ts) uses boards people have
already requested. A bus with a plate and crowd reading due within two
minutes counts once per stop and Singapore half hour. Group by service,
stop, kind of day and half hour. At least ten samples with half or more
packed means often packed. Allow the previous bus unless `fullBusMargin`
is off, in which case only warn. With a change this covers the first bus.
Lookup failures leave the answer usable. A single bus's current load and
this historical risk answer different questions. See [leave](../../apps/api/test/leave.test.js) and
[crowd](../../apps/api/test/crowd.test.js) tests.

### Which arrival is on the card?

A bus leg's `arrive` is the time at the stop. The class leave time's
`leave.arrive` can already include the walk to the room. For example,
a 09:48 alighting time and a three-minute walk give a 09:51 arrival
at class. [journeyOf](../../apps/api/src/answer/card.ts) uses
`endWalk.inLeave` to recover the stop time first so it never adds that
walk twice. A walk under 45 seconds can disappear from the displayed
steps while still counting in the arrival calculation.

The planned bus supplies the journey. For a class the backup can
instead tell the rider how to go now and arrive sooner. While riding,
the ride replaces these steps. Keep clock values in whole-second ISO
form for Swift clients. Check
[journey tests](../../apps/api/test/journey.test.js) and
[goldens](../../apps/api/test/golden.test.js) together.

## What a board shows

`boardAt` gives each service one row with the first usable time and
later times the feed actually supplies. Omit arrivals more than a minute
past. The board's `asOf` comes from the oldest fetch it used. Show running
services first, shuttles before public buses, measured times before
estimates, then earliest and name. A 95 due in one minute can sit below
an A1 due in fifteen.

A reported bus can outlive the published close. Overnight, a prediction
at or beyond the next opening can instead be tomorrow's schedule.
Drop it unless due within 30 minutes, when it counts as scheduled.
A bus due before the opening can still be finishing yesterday's service.
When stopped rows are requested they distinguish ended, not yet started
and no service today. Look up to eight days ahead for resumption.

`towards` gives the next stop and terminus, once if identical. D1 at
BIZ2 just says COM 3. [via.ts](../../apps/api/src/answer/via.ts) selects
up to three recognisable places in travel order, omitting the current
place. A scheduled or stale time under a minute reads "~1 min", never
"now". Keep the wording in the Worker and test both languages in
[worded.test.js](../../apps/api/test/worded.test.js).
