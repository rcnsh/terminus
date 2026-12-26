# Reuse arrivals for later classes for two minutes

When the card changes place, clients refresh Today. Only the next row
depends on the rider’s current location. Refreshing the rest could cost
one NUS call per class every time a 15-second copy expired.

Use the local copy for a later row for as long as clients keep the list,
up to two minutes. A miss goes through the ordinary 15-second gate.
The next row and the card always use the shorter window.

Count down from the original fetch. A revised prediction can be a minute
or two off until the class becomes next. Reuse does not mark a row
`stale` because nobody asked the feed. This can [delay detection of
an outage](../operations/feed-limits.md#cache-and-retry-windows).

## Alternatives

- Not asking NUS at all for a class hours ahead, since its bus is a guess. The guesses are counted on from the last bus the feed lists, so without it the row changes: with real captured arrivals, 73 of 79 rows did, five and eight hours ahead as much as one, by up to 8 minutes and often to another service.
- Letting the feed gate answer a later row from what it last held, for up to 120 s. It would save calls across data centres too, but the gate also remembers that a call failed, and would then hold a stop empty for two minutes.
- A list without its later rows' leave-bys when only the place changed. The clients replace the whole list, so each would have had to join two.
