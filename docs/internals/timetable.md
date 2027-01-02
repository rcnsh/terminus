# From a timetable to today's destinations

A share link selects lessons. The calendar decides which of them run
today. The profile adds the trips the person entered, and the day's
[trip record](trips.md) says which ones still matter. Only then can
the [answer engine](answers.md) choose a stop and a bus.

## Following an import

Take `https://nusmods.com/timetable/sem-1/share?CS2040=TUT:W11,LEC:2`.
[parseShareUrl](../../apps/api/src/timetable/nusmods.ts) extracts
semester 1, tutorial W11 and lecture 2. It expands lesson type
abbreviations and matches class numbers as strings. `hidden` and `ta`
affect the NUSMods view. Special terms `st-i` and `st-ii` are semesters
3 and 4. The parser accepts HTTPS NUSMods links up to 2,000 characters.

`resolveTrips` validates up to 15 distinct module codes before requesting
module JSON from the NUSMods API. The Worker asks for a day's edge caching
and allows eight seconds per fetch. Applying a previewed import asks the
edge to check its copy with NUSMods first. A link gives a semester but no year.
`termsForImport` prefers a current or upcoming occurrence and can fall
back to the last one. Only if **every** module is missing does the
resolver try that second term. Never combine successful rows from two
academic years into one import.

| Result | What to check |
| --- | --- |
| Missing | A 404 or no timetable for that semester. Check the year and module |
| Failed | A request error, unreadable reply or other unsuccessful HTTP status. Preserve the working timetable |
| Online | A venue starting E-LEARN, ONLINE or ZOOM. Kept in `listOnly`, listed in Today, never a trip |
| Venue TBA | An empty venue, or one starting TBA. Kept and listed the same way |
| Outside the shuttle network | Duke-NUS at Outram. Count separately and leave out of campus planning and stop review |
| Unresolved | A hybrid placeholder, no mapped venue or a mapped walk over 1,500 m. The latter carries `offCampus` |
| Matched | Keep day, start and optional end, venue, stop and any lesson week rules |

The times are `HHMM` strings. Store minutes from Singapore midnight.
Sort by weekday, start time and destination before applying the
100-entry limit across imported, unresolved and list-only lessons, in
that order, so an online lesson never takes a trip's place. Choosing a stop
moves a lesson into the imported trips with its week rules. `dropped`
lists the excess, including unresolved lessons that would leave too
little room to save a stop choice. The whole
[profile](accounts.md) also has a byte limit. A module with no matching
lesson selection can yield no trips even if its timetable downloaded.
A failed fetch returns 502. If there is no lesson to save, the
import returns 422 without saving. Missing
modules alone need not prevent a save. Even a list of only unresolved or
online lessons can replace the imported trips with an empty list. Check
[the save path](../../apps/api/src/accounts/importing.ts) as well as
[import tests](../../apps/api/test/nusmods.test.js) before
changing the interpretation of a link.

## Does this lesson run?

[calendar.ts](../../apps/api/src/timetable/calendar.ts) computes the
Singapore date before looking up the latest term start. At 00:10 on
Monday the UTC date still says Sunday. Use `sgtDate` and `sgtMidnight`
for both the lesson and its trip key's day.

| Weeks from an ordinary semester's start, counting from 1 | Teaching week |
| --- | --- |
| 1–6 | 1–6 |
| 7 | Recess |
| 8–14 | 7–13 |
| 15 | Reading |
| 16–17 | Exams |
| After exams | Vacation until another term begins |

Special terms have six instructional weeks without recess. A tutorial
with `weeks: [1, 3, 5, 7]` runs in the eighth calendar week. A dated
lesson instead uses its own inclusive start and end. Count weeks from
that start, following an explicit list if present, otherwise
`weekInterval`. The dated form can run outside the ordinary teaching
weeks. A holiday suppresses both forms.

The sources are NUSMods semester dates and Singapore public holidays.
Add university-only holidays such as Well-Being Days to
[nus-days.json](../../apps/api/data/nus-days.json) and deploy. Both
imported lessons and shuttle hours consult this list. Buses use Sunday
hours. Neither automatic refresh changes these local decisions.

### What if the calendar stops updating?

The [bundled file](../../apps/api/data/calendar.json) comes from the
[weekly scrape](../../apps/api/scripts/data/fetch_calendar.py).
[calendarsync.ts](../../apps/api/src/timetable/calendarsync.ts) also
refreshes `calendar:data` in KV weekly so a quiet period between deploys
doesn't exhaust coverage. Requests and Trip wakes use the newer data
where the copies overlap. They can use a recent local copy, or, where
enabled, a D1 copy under 45 minutes old while KV refreshes.

The refresh checks real dates, Monday starts within the academic year,
semester numbers 1–4, plain holiday names, at least four semesters and
five holidays. It refuses a known semester moving over three days or
more than three future holidays disappearing in the covered span.
A failed KV read must fail the refresh, because treating it as an empty
calendar could lose earlier years. On failure look for `cron calendar`
and a retry the next day. Deploy a newer corrected bundle for a genuine
large move.

Merging retains years a source stops listing. A future holiday inside
the new coverage can be withdrawn. The coverage end allows three weeks
after the last term but stops before the next expected academic year,
52 weeks from the latest semester 1 start. Health reports the source
and coverage. The warning threshold is 45 days.

Past coverage, weekly imported lessons can continue every week unless
their term is known to have ended. Dated lessons keep their own dates.
A semester 1 import can then try the new academic year before the old
one. Test a year boundary, a removed holiday and a failed read with
[calendar](../../apps/api/test/calendar.test.js) and
[sync](../../apps/api/test/calendarsync.test.js) tests.

## Building the day

[classesOn](../../apps/api/src/timetable/profile.ts) combines four
sources and sorts them by arrival time. Only imported lessons use the
teaching calendar. A manual Monday entry still runs on a Monday holiday.
A usual trip resolves its favourite by key and weekday. A one-off
matches the exact date. The latter two allow an hour at the place,
capped at midnight.

`classKey` joins weekday, arrival minute and destination. Changing the
label alone doesn't create a different trip. Suppress skipped entries.
Arriving early pauses departure reminders. Until the start, Today keeps
the item next and a fix away from the destination can reopen the trip.
Once the class starts, no fix reopens a trip that arrived before then.
One that arrives after the start is reopened by any fix that isn't at
the class, until 15 minutes in or its end, whichever comes first. That
is also when an unfinished class stops being the next trip. A trip home
is never reopened after its time.

An imported class can let out early. For planning, subtract 30 minutes
from its end, keeping at least 15 minutes after the start. A missing
end defaults to an hour after the start before this adjustment. Manual
entries keep their stated end.

### Which way now?

- The first class starts from home if known. Between classes, start
  from the preceding room unless the rider has been seen at home.
  A long gap alone never changes the starting point.
- With a home stop, Home appears beside Next. It uses the current
  location or the last unskipped class or commitment reached or past
  its cut-off today. Without either, it asks for location. Only a time
  the rider chooses with Go later adds a return to Today. A scheduled
  return uses the located boarding stop and walk across devices when available.
  Without a known origin, it asks for location. On the stub,
  opening Next and Today with three classes left read one board each
  at PGP, UTown and COM3. Home from UTown read one board after the
  last class and reused the existing board during a gap.
- The active day extends to cover early or late items. Allow 90 minutes
  before the first and 45 after the last effective end, even if the
  profile's usual hours are shorter. [next.ts](../../apps/api/src/answer/next.ts)
  also considers whether an evening location is still on campus.

[dayPlan](../../apps/api/src/timetable/day.ts) builds Today. The next
class is [judged as the card judges it](trips.md), from what the day
remembers. A known ride or a plan that still fits needs no board.
Today checks whether the boarding stop is still a candidate and the
walk to it has changed by no more than the boarding buffer. For a direct
bus it compares the estimated times from competing stops and the cost
of walking all the way separately. If the rider is at the
chosen stop and it still looks quickest, small changes to the estimates
do not matter. A change of leader, a material change in the estimates
or a fix away from the stop of an unlocated plan prompts a new search
unless the card would keep that bus. A change in live arrivals alone
can still go unnoticed until the card checks the boards.

When Today replans after a move, the edge can reuse the bus or walking
answer for up to five minutes for the same account, profile, day record,
trip and set of candidate stops while the estimates still fit. Today checks
the rounded location first, then the last decision for those stops.
The location key is hashed so fixes on opposite sides of a stop boundary
can keep different answers without storing coordinates. A bus chosen
at the same location or a neighbouring one tolerates more drift in
competing estimates. Farther away the walk to its stop must still fit
within half the boarding buffer. Reuse stops fifteen minutes before leaving.

Later classes ignore the current location. They use the expected origin
and can reuse arrivals under two minutes old. On a miss they use the
same [gate](feeds.md) as the card. A ride reads no board. A failed leave
calculation leaves the row visible. The whole list can be reused within
the same minute for the same account, profile, day record, clock,
preferences, location and language. With a saved plan, the cache uses
the same four decimal places as the card. Otherwise it uses three.
This is separate from the two-minute allowance for an individual later board.

These background calculations don't count as separate
answers in analytics. Run [day-feed](../../apps/api/test/day-feed.test.js)
and [list-age](../../apps/api/test/list-age.test.js) with multiple
remaining classes when changing this path.

## How a room becomes a walk

The NUSMods module replies inspected for about 600 venues contained
no usable coordinates. `venueToStop` looks up the full code, in any case, in
[venues.json](../../apps/api/data/venues.json), then the building
(AS3 for AS3-0307), then that prefix without trailing digits.
`venueStops` reads the current set every time an account plans a trip.
A timetable saved before a route correction benefits on the next read.
A stop chosen by the student takes precedence over the room mapping.

The first stop is the import and search default. Another can qualify
within 100 m of the shortest walk. Opposites are added separately, so
two building stops can give four boarding choices. A separately mapped
room can keep a different stop if its building doesn't use it. On the
way out, each origin gets its own walk. On the way in, compare the ride
plus the walk from the actual alighting stop. Standing at a second stop
300 m from the room does not count as reaching class.

There are limits to this precision. The general destination lookup
uses a single stop for a building when it has no room walk to compare.
On a ride the arrival line can use the usual stop's room walk. For a
class, `timingFor` needs an arrival and a room walk no longer than
20 minutes. Three minutes to spare is on time, less is tight and a
negative margin is late.

### Fixing a bad walk

From MD6 to PGP, a straight distance adjusted for detours gives 508 m.
The paths take 771 m. [walk.ts](../../apps/api/src/answer/walk.ts)
recognises a mapped building within 80 m when no shuttle stop is closer.
Its `out` table gives routed paths and the resolver adds crossings.
Elsewhere use the stop's typical detour or routed stop-to-stop distance.
The three paces are 1.1, 1.3 and 1.5 m/s. The [answer](answers.md)
uses the same walks for boarding and walking the whole way.

[Residences](../../apps/api/src/answer/residences.ts) allow 30 m for
indoor GPS drift. Use the residence's own stops and allow at least
the path from the building or the distance from the fix, whichever is
longer. Where a home stop serves that residence, `homeWalkMin` covers
the lift, stairs or far block even with a fix beside a shelter. Preserve
the relative extra walk to other stops. The phone needn't report a room.

[walk_routes.py](../../apps/api/scripts/data/walk_routes.py) starts
with [venues-base.json](../../apps/api/data/src/venues-base.json) and
OpenStreetMap paths. Each stop and building joins the paths at every node
within 40 m, or at the nearest one if none is that close, because mapped
footpaths often stop short of the road or the door. Beyond 120 m from any path
there is no reliable snap. Steps cost 1.6 times their length. Paths
cannot come out shorter than a straight line. Outlying room positions
fall back to the building, and a suspicious doubling of an established
building walk can retain the previous values.

Path length misses steep climbs and awkward crossings. Students leave
LT21 via S17 or LT27 even though University Hall looks nearer. To
correct a building, replace its stop list with the ones people use in
[venue-stops.json](../../apps/api/data/src/venue-stops.json), including
the reason in `why`. If the script says NUSMods has no position for
the building, add one as `"at": [lat, lon]`. From `apps/api` run
`python3 scripts/data/walk_routes.py` and review the generated file
with the override. Order matters because the first entry is the default.
Check [venue stops](../../apps/api/test/venue-stops.test.js),
[walking](../../apps/api/test/walk.test.js) and
[home](../../apps/api/test/home-residence.test.js) together.
