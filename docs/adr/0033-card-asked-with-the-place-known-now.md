# The card is asked for with the place known now, and once more if a new fix moves it

Every client used to hold the request for a location fix: 1.5 s on the phones and the web, 5 s on the Mac, 8 s for the web's Nearby. The wait was there so the first card would name the right stop. But a phone indoors often gets no fix in that time, so the person at a bus stop paid the whole wait and got the answer they could have had at once.

So when someone is waiting, the request goes straight away with the newest position the system holds, if it is under 10 minutes old, or with none. Its age is added to its accuracy, so the server trusts it less. When a new fix lands over 50 m away, the client asks once more and the card changes in place. If the first request had no usable position, the card's foot says "Finding where you are…", because the stop may change.

- **Refreshes nobody is waiting for still wait for the fix.** Otherwise someone walking would send two requests a poll, for the same answer.
- **Today's list is asked with the position its card was asked with.** With no position yet, the list waits for the fix and goes once, with the second request for the card, or alone when the fix fails. With a position, it goes with the card, and again when the card is asked again. A list sent ahead with no position, under a card asked again with the fix, showed a bus from the home stop beneath a card for the stop the person was standing at. A list that went with no position goes again, once, with the first later request for the card that has one, a timed refresh included. One that failed or came from a kept copy, which may be another position's, goes again with a later request, less often while it keeps failing:

  | Client | A list that keeps failing |
  | --- | --- |
  | Web | From the second failure, timed refreshes ask every 2 minutes |
  | Android | Refreshes nobody is waiting for rest 25 s, doubling to 5 minutes |
  | Mac | Refreshes ask again 60 s after the second failure, then every 120 s |
  | iPhone | Goes with the next request |

- **Nearby waits 1.5 s at most in every client once location is allowed**, behind its skeleton, then asks with no position, as the phones did. On the web, while the browser hasn't said that location is allowed or refused, opening Nearby waits for the person's answer and then up to 8 s for the first fix. On the web, location refused sends nothing, as before: there it asked on every refresh, 42 calls to NUS in ten minutes where there had been one.

The cost is that a card can change once after it appears, and that an opening can ask NUS about more stops than waiting would have: those by the old position. A later class today is answered from a copy of its stop's arrivals up to two minutes old (ADR 0035), so a list that goes again within that time asks nothing more for the later classes. These calls follow someone opening the app and having moved. The Mac's menu bar has one more: soon after a launch its refreshes on a wake or the network's return, popover closed, ask about one more stop, because the place macOS gave at launch is more exact than the app's own; half an hour on it asks as before. All of them go through the feed gate (ADR 0003).

Rejected:

- A short wait of 300 ms: it delays every such opening and still misses most indoor fixes.
- Keeping a position on the device for the web: the browser holds its own recent one.
