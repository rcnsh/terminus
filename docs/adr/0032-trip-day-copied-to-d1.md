# The Trip object's day is copied to D1, and answers read the copy

A card needs the day's record (signals, plans, chosen buses) before it can pick stops, so every card waited for the account's Trip object. On the beta on 23 December 2026 that wait was 264 ms at the median when the object had been idle for two minutes, of 285 ms in all, and about 10 ms when it had just been used. A Durable Object that only answers a ping takes as long to wake, so nothing in ours could be made faster. Opening the app at a bus stop nearly always finds it idle.

So the object copies the record to a D1 row (`trip_days`) after every change, and an answer reads that row in the session's own query.

- **The object stays the only one that changes a day.** It puts two devices' changes in order, checks the revision a plan came from and owns the alarm. The row is a copy: whole each time, numbered, never merged.
- **No row means ask the object.** A row is trusted only when it is there for today, so a missing one costs time and never an answer.
- **A tap waits for its row.** Otherwise the next card, on this device or another, could miss it. The wait runs beside the answer, so it shows only when it is the longer of the two.
- **A row the object couldn't write is its to repair.** With `TRIP_ROWS` on no card asks the object, so a failed write books a wake 5 minutes on, until it is written. The table is also emptied 10 minutes after the switch goes on, as a write that failed while it was off left an older row that nothing marked.
- **It takes two deploys**, with `TRIP_ROWS` off, then on. During a deploy old and new code run side by side, and an object in use may keep its old code for five minutes. Old code changes the day without writing the row. The first deploy only writes rows; once no old code is left and a new Singapore day has begun, every row is whole. The steps are in [deployment](../operations/deployment.md#trip-rows).

Rejected:

- D1 as the only store: taps would skip the object too, but old and new code would write two different places during a deploy, and the alarm needs the record in the object anyway.
- A mark that an account has nothing for today: with push set up, any card on a class day books a wake, so there nearly always is something.
- Waking the object earlier: its name is the account's id, known only once the session is read, and nothing else is in front of it.
