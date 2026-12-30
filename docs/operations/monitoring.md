# Investigate a service issue

Start with `/status/` for the public view and `/admin/` for errors,
feed state, timings and database size. Check the [deployed commit](deployment.md#deploy-and-verify)
before comparing it with your checkout.

## Open the dashboard

Register a passkey with `HEALTH_TOKEN` once per device and host.
[Passkeys](../../apps/api/src/accounts/passkey.ts) are scoped to the domain,
so stable and beta each need their own. Open the dashboard on terminus.run
or beta.terminus.run. A dashboard session lasts 12 hours in that tab and cannot register another passkey.

- Revoke a lost key in KV `operator:passkeys`. Rotate `HEALTH_TOKEN` to
  invalidate existing sessions. To revoke everything do both.
- Keep tokens out of URLs and logs. Scripts send `x-health-token`.
- Press `r` to refresh or `/` to search. The visible tab refreshes every
  minute. Weekly comparisons use complete Singapore days.

## Triage an alert

| Symptom | Check first |
| --- | --- |
| No heartbeat | Check scheduled trigger history. The 15-minute run pings last even if individual steps failed. Look for a terminated run or exhausted call budget. |
| `cron <step>` errors | The dashboard lists failed steps separately from busy routes. Look for `clean-up:` plus the table group. A failure in one step needn't stop the others. |
| Shuttle times down | Check the cause and last success. Code `10009` means the app version was refused. Check the automatic update before changing `config:appVersion`. |
| Only map positions missing | The live-bus endpoint can fail independently of arrivals. Check its breaker before assuming a campus-wide outage. |
| Classes appear during recess | Check `cron calendar` and coverage of the academic year. The calendar refreshes weekly. Beyond its coverage, imported classes for unlisted terms repeat every week. |
| Slow card | Compare the `next` and `request` rows in [analytics](analytics.md), then check [phase timings](#where-a-requests-time-goes). |
| Weekly scrape fails with `code=10009` | Look for `using NEXTBUS_APP_VERSION` in the Scrape step's log. Fix the lookup, or copy KV `config:appVersion` into the `NEXTBUS_APP_VERSION` repo secret, then rerun. |
| The Worker can't find a new uNivUS version | Set KV `config:appVersion` to `univus_android_<versionName>_<versionCode>` from the Play listing. It applies within a minute without a deploy. |
| No live data while the feed is up | Read the zone's HTTP log for `terminus.internal` or `beta.terminus.internal`, the Worker's own cache reads. A 200 on `/failed/<stop>` means the stop just failed. A 204 on `/mint-failed` is a failed token mint. |
| Late push | Look for `trip wake failed` in the Worker's logs before changing [wake behaviour](../internals/notifications.md). |

## Feed status

[The monitor](../../apps/api/src/ops/monitor.ts) checks COM3 and the LTA
stop at Central Library (16181) every 15 minutes on stable. Don't add
probes or poll a failing service. Follow the [feed limits](feed-limits.md).

Two failed checks can trigger an alert, and two successes confirm recovery.
An answering feed can show recovery sooner. Check Singapore service hours
(07:00 to 23:30 for outage reporting), maintenance and partial failures.
LTA has separate state. On a failed KV read the monitor avoids changing
incident state. Pending alerts survive failed sends.

Beta infers failures from [breaker notes](../../apps/api/src/feeds/feedwatch.ts)
in the past 15 minutes. No traffic can therefore look healthy. Beta logs
alerts instead of emailing them. Both sites can try a bounded version
update while the current uNivUS version is refused.

## Database growth and scheduled work

D1 stops accepting writes at 10 GB. At 2 GB the operator gets an alert,
repeated weekly while above the threshold. Check the Accounts panel.
[The estimate](../../apps/api/src/ops/dbsize.ts) uses 272,700 bytes per full
new account. Existing accounts and traffic in multiple locations can fill
the database faster.

Check [sweeps](../../apps/api/src/ops/sweeps.ts) for backlogs before
changing limits. If new accounts are flooding in, reduce `RL_ANON` and
`RL_ANON_IP` and deploy. Those limits cannot slow existing accounts.
Accounts expire after 150 days of inactivity.

### Storage per anonymous account

The [size test](../../apps/api/test/account-size.test.js) exercises the main
stores. The alert estimates one full new account, before other
devices join it.

| Table | Bytes | What bounds it |
| --- | --- | --- |
| `feedback` | 195,657 | `FEEDBACK_LIMITS`, ten reports a day, each kept 30 days |
| `trip_days` | 39,921 | trips, plans, steps and counts a day |
| `profiles` | 16,467 | `PROFILE_LIMITS.bytes` |
| `sessions` | 13,606 each | `MAX_PUSH_TOKEN` (2,048 characters), `KEY_LENGTH` of a web push key |
| `api_keys` | 2,122 | `MAX_KEYS`, web sessions only |
| `users`, `pair_codes` | 210 | one row each |

An account can have five devices and five watches, each with a session. Reports are
also limited to 10 a minute per address, because every new account can send ten.

### Keep the cron within its budget

The 15-minute run has 10,000 subrequests. Keep 100 for the heartbeat and
500 after term pushes for remaining steps. A reminder that cannot finish
waits for the next run. A slice of idle accounts needs 501 calls including
clearing Trip objects. The [budget test](../../apps/api/test/cron-calls.test.js)
measures the daily work after reminders.

| Usage | Daily clean-up | Total |
| --- | --- | --- |
| 4 | 42 | 46 |

Allow for redirect hops, Analytics Engine writes and uncertainty over
batch accounting. Keep the separate two-minute trigger limited to the
minimum-version copy. [Rollback precautions](deployment.md#settings-copies-and-the-two-minute-trigger)

## Where a request's time goes

Read `Server-Timing` in milliseconds. `cold` marks an isolate's first
request. The [route policy](../../apps/api/src/routes.ts) hides details
on sensitive routes. Starting an account, pairing, sign-out, operator requests and 401, 403 and 429
responses omit the header. The operator still has the `request` row.

| Phase | Interpretation |
| --- | --- |
| `total` | Elapsed time through building the reply |
| `auth` | Session or API key check, including its D1 wait |
| `d1` | Database waits. The header counts statements. A batch is one network trip. |
| `gate` | Cache, feed gate and upstream work. Can include a shared in-flight request. |
| `cache`, `cacheput`, `gatedo`, `feed` | Individual cache reads, writes, gate and upstream waits |
| `kv`, `kvput`, `trip`, `limit`, `r2`, `assets`, `other` | Waits grouped by binding or external service |
| `compute` | Remainder after measured waits. Can include shared waits charged to another request. |

Don't add overlapping phases. Parallel calls of one kind count elapsed
time once. Background work adds no timed phase and is left out of the
calls counted per kind in the header and the `request` row. Its D1
statements still count.
The deployed clock advances at I/O boundaries. For tests use
`timingOf(res)` after `ctx.settle()` to include background calls.
[Timing implementation](../../apps/api/src/timing.ts)
