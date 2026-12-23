# A later class's row is worked out from arrivals up to two minutes old

`GET /api/me/day` gives every class today a leave-by, and each one needs the arrivals at the stop that trip starts from. The clients ask for the list again whenever their card moves to another place (ADR 0033), and a later class isn't planned from where the person is, so asking again could not change its row for that reason. It still cost a call to NUS for each later class, whenever that stop's 15 s copy had lapsed.

So a `later` row takes the copy its data centre already holds if it is under 120 s old (`TTL.laterArrivalsMs`), and goes to the feed gate only when there is none. The card and the list's `next` row keep the 15 s of every other answer. That is why a later row can be worked out from older times than the card above it, or than the `next` row of the same reply.

Two minutes, because that is how long the clients themselves keep a list before they ask again: a later row on a screen was already that old. The times in the row are still right for the copy they came from, since a bus counts from when NUS was asked. What can be wrong is what NUS has changed its mind about since. For a class hours ahead that moves a guess, which is what the row is; for one so soon that its bus is already listed, the bus may be a minute or two off until the class becomes the next one, and then it is as fresh as any. A row from a kept copy isn't marked `stale`: that says the feed did not answer, and here nobody asked it. For the same reason such a row doesn't find out that NUS is down, so the breaker opens on the next request that does ask: in an outage that can be a few calls more than before, each still inside the gate's 15 s.

Rejected:

- Not asking NUS at all for a class hours ahead, since its bus is a guess. The guesses are counted on from the last bus the feed lists, so without it the row changes: with real captured arrivals, 73 of 79 rows did, five and eight hours ahead as much as one, by up to 8 minutes and often to another service.
- Letting the feed gate answer a later row from what it last held, for up to 120 s. It would save calls across data centres too, but the gate also remembers that a call failed, and would then hold a stop empty for two minutes.
- A list without its later rows' leave-bys when only the place changed. The clients replace the whole list, so each would have had to join two.
