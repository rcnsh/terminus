# Following one trip across devices

A **trip** is where the rider is going. Its **plan** names the bus they
intend to catch. Its **phase** says what to show now. A new arrival time
can move the plan without changing the trip, and time alone can change
the phase. This distinction matters when a phone, a widget and a reminder
read the same trip a few seconds apart.

Start with [nextFor](../../apps/api/src/answer/next.ts) for the next
destination, [judgeTrip](../../apps/api/src/answer/judge.ts) for a
surprising bus, and [tripPhase](../../apps/api/src/answer/phase.ts)
for a surprising card. The card and Today's next row both word what
`judgeTrip` returns. See [Timetable](timetable.md) for the choice
of class and [Answers](answers.md) for the bus a fresh search would give.

## A trip through the day

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> due: Five minutes before leaving
    due --> heading: Leave time
    idle --> waiting: Already at the stop near leave time
    due --> waiting: Reach boarding stop
    heading --> waiting: Reach boarding stop
    waiting --> riding: Recognise ride
    heading --> riding: Recognise ride
    waiting --> missed: Still at stop after departure allowance
    missed --> heading: Set off for another bus
    riding --> waiting: Change buses
    riding --> arrived: Reach destination
    heading --> arrived: Walk there
    arrived --> [*]
```

These are common paths. The Worker evaluates ordered rules on each
request. It can go directly to the appropriate phase after a device
has been asleep. A trip that was skipped or is past the class cut-off
can disappear from consideration altogether.

Imagine leaving at 09:36 for a D2 at 09:41. With no location, the
card becomes `due` at 09:31 and `heading` at 09:36. A phone at the boarding
stop can show `waiting` from 09:21, fifteen minutes before
leaving. At the stop it names the bus and time. The 80 m phase radius
is deliberately more forgiving than the 30 m test for waiving the
boarding margin when [scoring a bus](answers.md).

### Did the rider catch it?

At 09:44, three minutes after the planned departure, there are three
possibilities. A bus known only by its headway gets those three minutes
from the end of its window.

| Evidence | What the card can say |
| --- | --- |
| Still waiting at the boarding stop | `missed` and the next way there |
| A ride already recognised or a fix that establishes this ride | `riding`. Remember `seen` on the plan so other devices can follow |
| No such evidence, including no fix | The 09:41 has left. Show the next way there with `gone`, without another urgent leave instruction |

The last case can stay `heading`. A change to `gone` therefore matters
even when the phase name doesn't change. Don't record a miss just
because a device stopped sending locations.

The Worker rounds coordinates to four decimal places and drops fixes
with uncertainty over 200 m. Clients add a fix's age to that uncertainty
in every request that can plan or record a trip: the card, the day and
steps, from the phone, widgets and Watch. Buses near you only lists
stops, so on Apple devices it may reuse a stored fix for up to two hours
without adding its age.

An absent coordinate must stay absent. In [trip.ts](../../apps/api/src/answer/trip.ts),
`seenOnBus` requires a point within 60 m of the road between boarding
and alighting, farther from boarding than a brisk walk since departure
plus 200 m. Check straight-line and along-route distances. If the line
passes the fix twice, even the nearer plausible match must clear the
walking distance. A short ride may never meet this test.

The day record can remember that the rider reached the destination or
was seen riding. It keeps no trail of coordinates. Reaching the home
residence can end a trip home.

## Keeping a promise about a bus

A plan can be saved as the trip becomes due, or sooner from a phone's
location. A widget with no location inherits the located plan,
unless its bus may come at any moment and so has no leave time. Where
it finds the same bus it can use current times. `sameBus` checks service
and boarding stop, a departure within three minutes, and the connecting
service and stop if any. A live reading can replace an estimate without
requiring a different bus.

In the fifteen minutes before leaving for class, keep a located plan
that still arrives on time and is within reach. A small improvement
elsewhere is a poor reason to send someone back across the road. A fix
a kilometre away can put the stored stop beyond reach even allowing
for the bus to dwell. Then a new plan can take over.

The earlier of leave time and boarding normally freezes the plan.
Otherwise a rider on a moving bus might keep seeing new boarding stops.
Before departure, a fix away from the stop can replace a plan based
only on the timetable. A walk can still replace an estimated departure
during the three minutes before ride detection. The old bus can be
deleted so Today drops it too. On the way home a fix too far away for
the bus to have reached can also replace the plan in that window. A miss lets the card
offer another journey. Exercise these boundaries in
[judge.test.js](../../apps/api/test/judge.test.js).

### Earlier and later

[step.ts](../../apps/api/src/answer/step.ts) uses the departures that
[leave.ts](../../apps/api/src/answer/leave.ts) can actually reach.
Order by leave time and require arrival to move in the same direction.
For a change use the first bus. Identify the selected departure by
its ID. Keep the recommendation's displayed time on its comparison
row even when its ID refers to the start of an estimated window.

Earlier stops at the first catchable bus. Later can reach a room up
to 20 minutes late, or leave up to an hour after the best option for
other trips. Once the leave time passes, Later may still help. The
choices disappear when riding. Riders who chose a bus can still
reopen the list while waiting at the stop.

`card.compare` lists every bus in one order, including the one shown.
Opening it leaves the plan alone. Choosing a row sends that row’s `to`
back as a step. The recommended row’s `to` is null, which clears the
choice. `choice` and `reset` say a saved choice is in force, also when its
bus is now the recommended one, so the rider can always undo it. The
limits above are for offering a bus: a chosen one stays past them while
it can still be caught.
A step saves a target by trip key and clears the old plan. This applies
to Home (`place:_home`), a favourite (`place:<key>`) and a requested destination (`to:<code>`)
as well as a class. Keep the offered window when it still exists.
Otherwise align estimates around the chosen bus. If the feed
loses it, look for the same service at the same stop. The choice lapses
when it predates what the rider can still catch. Check
[step.test.js](../../apps/api/test/step.test.js) with a moving clock.

### Skipping one trip or the day

"Not going" skips one trip, with Undo available for ten minutes.
"Not on campus" marks today's entries that have no record yet with
an `away` flag on the skip. Coming back clears only those entries.
For example, if the rider skipped a tutorial before marking the day
away, restoring the day must leave that tutorial skipped. A reset
removes the named record. The [signal handler](../../apps/api/src/accounts/me.ts)
checks that a supplied key is current or belongs to a known trip today.

## From boarding to getting off

Only a location puts the rider on the bus. The arrival is the plan's own,
less any walk on to the room (`walkOnS`), so mark it as an estimate. When
its time passes, show just where to get off while the walk lasts. After
that, try the next arrival of that service as an estimate. Don't leave a
past arrival time on screen. A ride has ten minutes' grace after the walk.

For a change the plan nests a second bus in `change`. The first ride
ends at the change stop. Then show `waiting` with the second bus. Match
the intended departure so that a later bus cannot extend the wait
indefinitely. An estimate can represent the second bus within a headway.
Without a better reading, allow that full headway.

Allow 30 seconds after the second departure before showing the second
ride. A rider still at the change stop three minutes after departure
waits for the next bus there if one is due soon, and otherwise has missed
it. Either way the next bus replaces the plan, with the missed one kept in
`missed`. A later request without a location plans from the change stop and
doesn't put the rider on the missed bus.
Only a fix along the missed bus's road before the next bus leaves does.

The second bus's last live departure is kept in `live`. Once the feed drops
the bus, the card and Today both count from that time. See [phase tests](../../apps/api/test/phase.test.js).

## When does the answer change by itself?

`phaseAt` reads time through a clock that notes every boundary it tests.
`changesOf` advances to those moments and runs the same rules, keeping
the current location and evidence fixed. The first different trip,
phase or departure status supplies a change time. It tries at most
64 moments. Later evaluations reuse existing lookups. If a plan would
first need computing then, `NotPlanned` counts as a change. Other
errors must surface.

The phone's next change and the [notification wake](notifications.md)
can differ. A phone already waiting at the stop has no need to switch
to `due`, while a location-free reminder still needs that boundary.
`wakesAt` runs the rules without location. Saving a located plan can
prompt an immediate recalculation from the timetable. No extra boards
are fetched just to simulate the future.

[card.ts](../../apps/api/src/answer/card.ts) supplies the available
actions, wording and reminder time. A leave boundary a few seconds
ahead can keep sliding with the feed. The 30-second guard prevents
a burst of refreshes. A client can count down locally. A clock time
in the short glance stays meaningful if a widget cannot refresh.
The last-bus warning starts 45 minutes before service ends, using
the earlier close on a two-bus journey.

## Who can change the day?

[Trip](../../apps/api/src/push/tripdo.ts) is a Durable Object per
account, keyed by user ID. The day ends at Singapore midnight. The
[request code](../../apps/api/src/answer/rider.ts) reads it for days
with planned items, for specific places or destinations and when a
home is set during rest hours. The object stores signals, plans, steps,
revisions and the pending watch. It bounds these at 32 trip records,
40 plans, 20 chosen buses and 64 revision entries.

- A card request reads the day, computes an answer and saves derived
  changes together under `waitUntil`. A slow or unreachable object
  can cost the card its trip state after three seconds.
  When an arrival starts or is taken back, the answer waits up to a
  second for the change to be readable.
- A tap changes the day **before** answering. Tell other
  devices after the change is readable. A failed write cannot be
  reported as a successful tap.
- A wake can save plans through the object itself. A second wording
  for another device's language or clock saves nothing. Neither counts
  as another user request.

Consider a phone fetching D2 while a watch chooses Later. The old
request can finish last. Each trip's plan carries the revision it
started from as `basis`. A step, signal or plan advances the revision.
The object serialises changes and drops a plan with a missing or
outdated basis. Keep revisions even after undoing the last signal.
A wake that loses this race must discard its card and plan anew.

### Reading a copy from D1

A cold object took about 250 ms to wake on the beta on 23 December
2026. [triprow.ts](../../apps/api/src/answer/triprow.ts) lets the
session query read today's `trip_days` row with `TRIP_ROWS` on.
The object still owns changes. The row revision orders snapshots of
the whole day, separately from the per-trip plan revisions.

1. A missing or untrusted row sends the request to the object. Seed
   its answer, including a confirmed empty day, at revision zero.
   Never seed an object failure as an empty day.
2. The object stores the new day with a rising revision and a marker
   that the row is owed. D1 accepts a newer day or higher revision.
   The same revision can repair a row marked unknown. A late seed
   cannot overwrite a tap.
3. A tap waits for confirmation while computing its answer. If the
   row failed, write a `null` marker at that revision. If confirmation
   timed out, use the Worker's time. A refused seed can ask the object
   to issue a newer revision. If even the marker fails, the tap can
   fail despite the object having kept it.
4. A one-second row timeout or failure leads to retries after 1, 4
   and 15 seconds while resident. With row reads enabled the object
   also books a five-minute retry until success or midnight. This
   wake writes only the row and must never ask a feed.

With row reads enabled, write the row before waking phones that will
read it. Without them, delivery can go first. Midnight removes the
day and row. Account deletion clears the object and leaves a marker
until midnight so an in-flight request cannot put the day back.
The export reads the object. See [row writes](../../apps/api/test/trip-rows.test.js),
[row reads](../../apps/api/test/trip-rows-read.test.js) and
[concurrent waits](../../apps/api/test/trip-waits.test.js).

### What survives midnight?

Nothing said about a trip. terminus keeps no trip history on purpose:
a record of classes caught, missed and skipped is close to an attendance
record. Don't add suggestions that need one. The [clean-up](../../apps/api/src/ops/sweeps.ts) empties the unused
`trip_outcomes` and `trip_prefs` tables.
