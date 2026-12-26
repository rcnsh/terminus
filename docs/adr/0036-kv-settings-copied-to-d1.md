# Read recent copies of two KV settings with the session

After a quiet spell a distant KV read took about 185 ms on beta in
December 2026. The rest of the request took about 15 ms. A signed-in
request already waits for D1, so the same query can read `kv_copies`.
KV remains authoritative. A new isolate refreshes it in the background.
Missing or old rows cause a synchronous KV read.

| Setting | Maximum age after checking KV | Reason |
| --- | --- | --- |
| Minimum client version | 4 minutes | The copier's KV read can be a minute old. Keep the previous five-minute bound. |
| Calendar | 45 minutes | Below the existing one-hour cache, with room for two missed cron runs. |

The minimum needs a dedicated two-minute trigger. It copies one key and
never calls either feed. The main cron would leave a gap, and running
that cron more often would add upstream load. The recorder sleeps outside
service hours and is disabled on beta.

Leave API-key requests alone to avoid an extra query. Keep the uNivUS
version out of this table because two different versions could cause
another token mint.

**Rollback must also restore the trigger schedule.** Follow the
[deployment checklist](../operations/deployment.md#settings-copies-and-the-two-minute-trigger).
