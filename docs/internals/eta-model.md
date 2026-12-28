# Arrival-time model

The model estimates arrivals alongside NUS on the stable site. Riders
still see the feed's predictions. See the [backtest](../reports/eta-backtest.md)
and [criteria for switching](#before-it-answers-anyone).

## Where the observations come from

Use the [recorder](map.md) and predictions already fetched for riders.
The [feed limits](../operations/feed-limits.md) prohibit adding a poller.
The public map rounds positions to stops and half-sections. Use the
recorder’s own tracks for the distance travelled.

| Source in production | What to use |
| --- | --- |
| R2 `timelapse/YYYY-MM-DD.json.gz` | `DayFile` samples about every 30 s, with plate, position and metres along the route |
| Analytics Engine `board` | Each bus on a fetched shuttle board while `eta` collection is on. Match plate, stop, service and `etaS` at fetch time. Account for sampling (`_sample_interval`). |
| Analytics Engine `arrival` | Up to eight arrivals at the chosen stop per answer. The clock starts at answer time, up to a cache window late. Score only before the first `board` row to avoid duplicates (`askedOnce`). |
| R2 `eta/YYYY-MM-DD.json` | `EtaDay` errors as `[service, etaS, errS, hour]` during `eta` collection |

Analytics Engine keeps about three months. D1 and KV hold no history.
The [test trace](../../apps/api/test/fixtures/bus-trace.jsonl) covers
15 minutes and four services.

## The model (`src/ops/etamodel.ts`)

It starts simple, and it runs in a Worker: medians and sums, no runtime
beyond the language.

1. **Arrivals.** When each bus reached each stop: `passingsOf` (eta.ts) on
   the recorder's day, interpolated 25 m before the stop; or
   `passingsFromReadings` on the map's placed buses (a bus heading for S in
   one reading and at S, or past it, in the next), for data from the public
   API. `passingsOf` passes over a reading more than 500 m behind the last
   good one (`BACK_M`: GPS error and A1 and A2 reversing out of KRB stay
   inside it; further back is the far side of a road the line takes both
   ways) or faster than 20 m/s, until three such readings in a row agree
   with each other (two when the last good one is over 2 minutes old, or
   there is none yet): the bus is then taken to be there. It wraps a loop's
   end to its start within 1,200 m of the two ends together. Readings over 2 minutes apart, and
   segments over 20 minutes (a bus out of service), count for nothing; a
   bus's last stop is its position for 20 minutes.
2. **Segment times.** A bus's consecutive arrivals at adjacent stops of its
   route (`segmentsOf`). Their medians, and 10th and 90th percentiles (the
   quick and slow ends), by service and stop pair, and by weekday/weekend
   and Singapore hour (`SegmentTable`), each slot's pulled towards the
   pair's overall one the fewer samples it has.
   A segment out of a loop's first stop includes the layover there (D1 at
   COM3: over 12 minutes in the trace).
3. **History's time.** From a bus's last stop and when it reached it, known
   only once it could have been (a poll after): the rest of its current
   segment, at least 10 s once it's overdue, then each segment to the stop
   (`historicalEtaS`). Without a plate, the soonest of the service's buses.
4. **The gate.** History answers only for a bus on its way. It refuses
   (and the feed's time stands) when the way to the stop leaves a route's
   first stop, the bus's own included, since buses wait there for NUS's
   departure time (A1 and A2 at KRB, D1 and D2 at COM3), which travel times
   can't predict; and when the bus is over twice its current segment's usual
   time into it, and at least 2 minutes over (`heldAfterS`), since it's held
   or lost. Without a plate, the soonest bus is still picked as if ungated,
   so one waiting at the first stop isn't swapped for the one after it.
5. **The buses just ahead.** Each segment's time is the median of the
   service's own buses that drove it in the last 30 minutes, when there are
   at least 2, instead of history's (`Recent`, `recentS`). A segment counts
   only once it could be known (the reading that showed its end), so no
   answer sees anything from after it was asked. Scored, but not in the
   blend: on production days it is worse than gated history alone
   ([eta-backtest.md](../reports/eta-backtest.md), round 3).
6. **The feed corrected.** The feed's time plus a correction for that
   service at that horizon from the training data (`biasOf`, `biasS`): its
   median error, unless adding that would have more buses come over a
   minute early than the feed does, then the nearest one that doesn't.
   The bus usually comes later than the feed says, so the median moves
   every time later, the early buses' too, and someone who trusted the
   time misses the bus. The smallest error is found with a loop, not
   `Math.min(...)`: every service's group pools 28 days of rows, past what
   spreading into arguments allows. On the stable site's days almost no correction
   passes (within 16 s either way): the gain is history's and the check's.
7. **The check** (`checkS`, the `checked` method). For a plate whose bus
   was seen at a stop in the last 90 s, a time over 4 minutes sooner than
   the bus could get there at its quickest (each segment's quick end,
   ungated), or over 4 minutes later than at its slowest on its way
   (gated), is wrong: history's median answers instead. Only on stop pairs
   driven 5 times or more: fewer give no real range. It catches the
   feed's worst errors, a time stuck while the bus is half a lap away, and
   leaves the rest alone (about 1 question in 100). On 19 October 2026 the
   feed held a D2 at 3 minutes from PGP for many reads while the bus was
   half a lap away; it came 25 to 30 minutes later.
8. **The blend.** Per horizon (under 2 min, 2 to 5, 5 to 10, 10 to 30), a
   weight on gated history against the corrected feed, picked in tenths to
   minimise absolute error among the weights that leave no more buses early
   than the feed's own times did (`weightGrid`, `weightsFrom`; ties go to
   the feed, and where no weight does, it picks among those leaving the
   fewest early), then checked. Before the check, both limits hold on the
   days fitted on; the check can then make a bus early. On later days early
   buses can drift a little past the feed's (eta-backtest.md, round 7). Without history it's the corrected feed;
   without the feed, history.

Nothing in the answer path calls it. Users see the feed's times as before.

### Why an answer is far off

An answer over 5 minutes off (`MISS_S`) is a **miss**. The feed's misses
are about 1 question in 25 and over a third of its error, so each method's
share of misses (`ErrorStats.miss`) is scored beside its MAE, and each of
the feed's misses is put down to the first cause that fits (`causeOf`, on
what `casesOf` keeps about the bus in `Case.why`; for a question with no
plate, that is the bus history answered from):

1. **Went by** (`wentBy`): two of the bus's passings in a row span the
   stop, with at most 3 stops and 10 minutes between, the bus passing it
   (halfway between them) after the question, or up to a minute before
   for a bus said to be about there (`earlyS`). It was never seen there,
   so the arrival it's scored against is its next lap's: an error in the
   scoring, not the feed. Two passings at one stop are a bus waiting, not
   a lap.
2. **At the stop**: the stop the bus was last seen reaching is the one
   asked about. It may still be there, and the arrival scored its next
   lap's.
3. **Stuck**: the feed gave that bus about the same time at that stop
   (within a minute) for 3 minutes or more, in reads no more than 5
   minutes apart (`steadyS`).
4. **Unseen**: the bus wasn't seen reaching a stop in the last 20
   minutes or, for a question with no plate, no bus was that could reach
   this one. History can't answer these, so they're only in the backtest's
   unscored count, and the dashboard has no row for them.
5. **First stop**: the way to the stop leaves a route's first stop, where
   buses wait for their departure time, or the stop is one, where buses
   queue and an arrival is unclear.
6. **Held**: the bus is far overdue on its current segment (`heldAfterS`).
7. **Other.**

A time given within a minute for 3 minutes is stuck (`STUCK_S`): a bus at
lights can hold a minute for a minute, but three is the feed not counting
down.

`scoreCases` returns the misses by cause (`Misses`): how many, how many
came later than said, and every method's summed error on them, so days
add up.

## The backtest (`scripts/probes/eta_backtest.mjs`)

Fits the model on the earlier data and scores the feed, the corrected
feed, the checked feed, history, history+gate, history+gate+recent and the blend on later
data it never saw, all on the same questions (those ungated history could
answer, with the share given). The gated methods fall back to the feed's
time where the gate refuses, as they would be served; a second table
compares them with the feed on just the questions the gate lets through.
`--recent-min`, `--recent-n` and `--recent-prior` change the buses just
ahead's settings. With `--walk-from <date>`, each day from that one on is
answered by a model fitted on the 28 days before it, and the days'
questions are scored together. Unlike the shadow, which takes the bias
from eta.ts's rows and the weights from earlier days' grids, it fits both
on those days' own questions (`fitModel`). It reports
MAE, the median and 90th-percentile absolute error, the mean signed
error and the share over 5 minutes off, overall and by horizon, then the
feed's misses by cause and by horizon. Errors are the actual arrival minus the
time given: positive is the bus coming later.

"Is it better than the feed?" (`pairedTest`) compares the checked feed and
the blend with the feed on the same questions, over the days together:
the change in MAE, in p90 and in **early** buses (the share that came over
`EARLY_BY_S`, 60 s, sooner than said, so someone who trusted the time
missed it), each with a 95% interval from resampling whole days. A day has
a few dozen questions at a horizon, too few to judge on its own, and a bad
day's questions go wrong together, so whole days are resampled rather than
questions. **Better** is MAE's interval below zero with neither p90 nor
early shown to be worse; **worse**, any of the three shown to be worse.
With fewer than `PAIRED_MIN_DAYS` (7) days there is no interval to trust
(resampling one day draws that day every time), so the verdict is **too
few days**. MAE alone counts a bus that came early the same as one that
came late, and only the first costs anyone their bus. A day of at least 20
questions on which the feed was over 5 minutes off on more than 20% of
them (an outage, times stuck) is an **incident**: the test runs with and
without those days, and a table lists every day.

What counts as the actual arrival (`actualFor`): the first arrival of that
plate (for a board without plates, any of the service's buses) from the
moment of asking to 30 minutes after the time said. A bus said to be about
there may already have arrived: a plate said to be 2 minutes or less away is
looked for from a minute before (as `scoreEtas`), a board's next bus said to
be a minute or less away from 30 s before. A time at a route's first stop
for the bus leaving (the `-S` berth) isn't scored: the bus arrived there
minutes before it leaves, so its arrival says nothing about it (`departs`,
in eta.ts, the shadow and the backtest alike). Questions due later than 10
minutes before the data ends aren't asked.

With one day, the first `--split` (0.6) of its time trains and the rest
tests, and training sees only what was known before the cut: passings seen
before it, and questions whose bus came, or should have, before it. An
incident is judged on every question the feed answered that day, not only
those every method answered, since in an outage history can't answer many.
Nothing is random: the paired test resamples with a fixed seed, so the same
files give the same report.

### On production data

From `apps/api` choose two completed recording days within Analytics
Engine retention. List keys with
`pnpm exec cf r2 objects list --bucket-name terminus --prefix timelapse/ --per-page 1000`.
Use the same time range for predictions. For example, for two consecutive
Singapore days, include the UTC day before the first and through the
overnight end of service.

```sh
first=2026-12-22
last=2026-12-23
for day in "$first" "$last"; do
  pnpm exec cf r2 objects get "timelapse/$day.json.gz" --bucket-name terminus > "/tmp/day-$day.json.gz" || exit 1
done
pnpm exec cf analytics-engine sql query --body "
  SELECT blob1 AS kind, blob6 AS plate, blob2 AS stop, blob3 AS svc,
         blob9 AS berth, double1 AS eta, timestamp, _sample_interval AS w
  FROM terminus WHERE blob1 IN ('arrival', 'board') AND blob6 != ''
    AND timestamp >= '2026-12-21 00:00:00' AND timestamp < '2026-12-24 00:00:00'
  FORMAT JSON" > /tmp/ae.json
node scripts/probes/eta_backtest.mjs --day "/tmp/day-$first.json.gz" --predictions /tmp/ae.json \
  --day "/tmp/day-$last.json.gz" --predictions /tmp/ae.json --out /tmp/backtest.md
```

The predictions file is either the SQL API's reply as it comes (a JSON
object with a `data` array) or JSON lines of `{t, svc, plate, stop, etaS}`,
with `t` in epoch milliseconds and the `berth` when there is one. Without
it, times for the bus leaving a first stop are scored. Prefer the reply as
it comes: only there are `arrival` rows that repeat a `board` row dropped.
Each `--day` selects its own recording window and counts a cached answer
once. With multiple days the last tests the model. Use `--walk-from`
with a date to test each day against its preceding 28 days.

### From the public API (`scripts/probes/record_eta.mjs`)

For a developer's machine, when there's no recorder day to hand: it signs
in as a throwaway anonymous account (deleted at the end) and reads
`/api/buses` and `/api/arrivals`. Run it by hand only: it is an approved
exception to the feed limits, which give
[how often it asks](../operations/feed-limits.md#the-probes-by-hand-only).
It appends JSON lines under `dev/eta/` (gitignored). This data is weaker than production's:
positions are the map's drawn spot, so an arrival is known to about half
the poll, and the boards carry no plate.

```bash
node apps/api/scripts/probes/record_eta.mjs --until 11:00          # Singapore time
node apps/api/scripts/probes/eta_backtest.mjs --recording dev/eta/2026-10-22.jsonl --out /tmp/backtest.md
```

## In shadow (`src/ops/etashadow.ts`)

With the `ETA_MODEL` var set to `shadow` (unset: off) and the operator
collecting `eta`, the cron runs the backtest on production every day, after
eta.ts has scored the day. For the oldest recorded day of the last 28 not
yet done by this version of the model (`ShadowDay.v`, also in the file's
R2 metadata, so a run reads only its head), one a run, waiting while eta.ts
hasn't scored it its current way (`ETA_V`, also in the metadata). eta.ts
too scores the last 28 days oldest first, so the two move together:

1. it builds the model from the 28 days before: their segment times
   (`eta/segments/<date>.json`), the feed's errors (`eta/<date>.json`'s
   rows) and their weight grids;
2. it answers each of the day's plated predictions every way, and keeps the
   errors, the feed's misses by cause and the day's weight grid as
   `eta/model/<date>.json`;
3. it keeps the day's own segment times.

It writes only those two files to the R2 bucket and calls no one
but Analytics Engine. Each day is scored by a model that never saw it.
When the model changes, `ShadowDay.v` goes up, and every recorded day of
the last 28 is run again, oldest first, one every 15 minutes. A version
that keeps more without answering differently (3 added the misses) lists
the one before in `SAME_MODEL`: its days still show and their grids still
count until they're run again. When how
eta.ts scores a day changes, `ETA_V` goes up: it scores the 28 days again,
and the shadow runs each again once it has.

`ETA_MODEL` is set in `cloudflare.config.ts`: `shadow` on the stable site,
`off` on the beta. The `eta` collector is the dashboard's switch (`POST
/api/admin/collect`). Because each day is scored only by the days before it,
the first days have no segment times to build from: history can answer
almost nothing, so hardly any question is scored, for any method. Coverage
grows as segment days build up. Read the days from about a week in, and
judge after about four weeks.

## How much data a verdict needs

- **Segment times.** About 90 stop pairs over the 8 services. A bus laps
  in 30 to 40 minutes, so each pair gets about 6 to 10 samples an hour of
  service from a recorder day. An hourly slot needs about 5 to stand on its
  own, so one weekday fills the weekday slots thinly, and 5 weekdays
  fill each with 30 or more. Weekend buses are further apart, so weekend
  slots stay thinner.
- **Days.** **At least 7 tested days once the incident days are removed**
  (`PAIRED_MIN_DAYS`), or the paired test without them says **too few
  days**. That takes 8 recorder days, as the first only trains, plus one
  for each incident, with 5 or more weekdays and 2 or more weekend days.
  Run them with `--walk-from` set to the second day. Without `--walk-from` only
  the last day is tested, so the verdict is always **too few days**.
- **Questions.** To tell a 10 s difference in MAE apart when errors spread
  about a minute, a few hundred scored questions per horizon: **at least
  500 matched predictions on each tested day**, with test days after
  training days (never the same day).
- **A decision.** **4 weeks of shadow days** (the model's own window),
  across term and a vacation week if possible: timetables and traffic
  change between them, and medians from one won't fit the other.

## Before it answers anyone

- Run the backtest walked forward over the shadow's days: the method to
  serve should be **better** in "Is it better than the feed?" at every
  horizon, without the incident days, and no worse with them. The shadow
  days (`eta/model/*.json`, or the dashboard's Arrival model section) show
  each day, but a day is too few questions to decide on.
- Then it can answer behind a switch, for the `live` times only: a
  `scheduled` time stays a guess, labelled so.
- What it can't see: a bus about to leave service, a breakdown, a detour,
  a bus held at a terminus beyond its usual layover. The feed may know
  some of these; the corrected feed keeps that.
