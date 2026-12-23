# Two KV settings are copied to D1, and a new isolate reads the copy

KV keeps a nearby copy of a key only for as long as someone there keeps reading it. `config:minClient` is kept nearby for 5 minutes and the calendar for an hour, so the first request after a quiet spell waited for KV's far copy: about 185 ms on the beta in December 2026, where everything else in that request took about 15. That request is usually the first of someone's session, the one they wait for. Every account request already asks D1 for its session, about 12 ms away.

So both settings are copied to a D1 table, `kv_copies`, and an isolate that does not hold them yet reads them in the session's own statement. It still reads KV behind that answer, and from then on goes by KV as before.

- **KV stays where the settings are set.** Nothing reads the copy to decide what to write, and `cf kv keys put` is still all it takes to raise the minimum.
- **A copy says when KV was last asked, and is used only while that is recent.** One that is missing, can't be read or is too old means waiting for KV, as before the copy. So a cron that stops costs time and never a wrong answer.
- **The minimum's copy is good for 4 minutes** after KV was asked (`TTL.minClientCopyMs`). It refuses apps we no longer want served, so it may not arrive later than it did: a new isolate could already go by a nearby copy 5 minutes old. What KV told the copier can itself be a minute old, and 4 more make 5.
- **The calendar's copy is good for 45 minutes** (`TTL.calendarCopyMs`), under the hour its nearby copy could already be old, and long enough to miss two cron runs.
- **The minimum has a cron trigger of its own, every 2 minutes.** The 15-minute cron alone would leave its copy too old for 11 minutes of every 15. At every 2 the copy is recent day and night, on the beta as on the stable site, and one late or failed run costs a few seconds of waiting at most.
- **That trigger is not a poller of the feed.** It reads one KV key and writes one D1 row, and calls nothing else: no NUS, no LTA, none of the 15-minute cron's work. ADR 0004 stands as it is. The two are told apart by the event's schedule, and a schedule the code doesn't know does nothing.
- **A site has the trigger only while its switch is on.** A Worker from before this change runs its whole 15-minute cron on any trigger, so one put back by a version rollback while the trigger stayed would check NUS and LTA every 2 minutes. With the switch off the stable site has no such trigger to leave behind; once it is on, rolling back means deploying the older commit, which sets the triggers too.

Rejected:

- Trusting the minimum's copy for a whole cron interval. It would cover every hour and the beta, but a raised minimum could then reach a new isolate 16 minutes later instead of 5.
- Copying the minimum from the timelapse recorder's rounds. It is awake every few seconds, but only from 06:30 to 00:30, while buses run, on the stable site, and it should stay what ADR 0004 says it is and nothing more.
- Copying it in the 15-minute cron run more often: that run calls NUS and LTA.
- A longer `cacheTtl` on `config:minClient`. It delays a raised minimum by as much for every isolate, and helps only where someone asked within that time.
- `config:appVersion`, the version NUS wants. An isolate that took a new version from the copy and then an older one from KV's nearby copy would find the kept token minted for another version, and mint again for the old one: a call to NUS that nobody makes today.
- The copy for a request with an API key or no session. It would need a D1 read of its own or a second query to change, for callers that are mostly scripts.
