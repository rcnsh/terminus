# Investigate a service issue

Start with `/status/` for the public view and `/admin/` for errors,
feed state, timings and database size. Check the [deployed commit](deployment.md#deploy-and-verify)
before comparing it with your checkout.

## Open the dashboard

Register a passkey with `HEALTH_TOKEN` once per device and host.
[Passkeys](../../apps/api/src/accounts/passkey.ts) are scoped to the domain,
so stable and beta each need their own. Open the dashboard on terminus.run
or beta.terminus.run: pages on the old addresses redirect there. A dashboard
session lasts 12 hours in that tab and cannot register another passkey.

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
| Sign-in emails refused | Check which [share](../adr/0038-sign-in-emails-in-shares.md) is full. For sustained abuse see the [human check recovery steps](../adr/0034-the-website-has-no-human-check.md). |
| Classes appear during recess | Check `cron calendar` and coverage of the academic year. The calendar refreshes weekly. Beyond its coverage, imported classes for unlisted terms repeat every week. |
| Slow card | Compare the `next` and `request` rows in [analytics](analytics.md), then check [phase timings](#where-a-requests-time-goes). |
| Late push | Inspect `tripwake` for alarm lag and arrival age before changing [wake behaviour](../internals/notifications.md). |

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
[The estimate](../../apps/api/src/ops/dbsize.ts) uses 92,774 bytes per full
new account. Existing accounts and traffic in multiple locations can fill
the database faster.

Check [sweeps](../../apps/api/src/ops/sweeps.ts) for backlogs before
changing limits. If new accounts are flooding in, reduce `RL_ANON` and
`RL_ANON_IP` and deploy. Those limits cannot slow existing accounts.
Anonymous accounts expire after 60 days of inactivity.

### Storage per anonymous account

The [size test](../../apps/api/test/account-size.test.js) exercises the main
stores. The alert estimates one full new account, before additional
outcomes or paired watches accumulate.

| Table | Bytes | What bounds it |
| --- | --- | --- |
| `trip_days` | 39,921 | trips, plans, steps and counts a day |
| `profiles` | 16,467 | `PROFILE_LIMITS.bytes` |
| `trip_prefs` | 15,744 | `MAX_PREFS` |
| `sessions` | 13,594 each | `MAX_PUSH_TOKEN` (2,048 characters), `KEY_LENGTH` of a web push key |
| `api_keys` | 2,122 | `MAX_KEYS`, web sessions only |
| `users`, `pair_codes` | 210 | one row each |

Outcomes can add 32 rows a day for 35 days. An anonymous account can
pair up to five watches. Each adds a session. Feedback needs an email.

### Keep the cron within its budget

The 15-minute run has 10,000 subrequests. Keep 100 for the heartbeat and
500 after term pushes for remaining steps. A reminder that cannot finish
waits for the next run. A slice of idle accounts needs 501 calls including
clearing Trip objects. The [budget test](../../apps/api/test/cron-calls.test.js)
measures the daily work after reminders.

| Usage | Settings | Arrival scoring | Shadow model | Daily clean-up | Total |
| --- | --- | --- | --- | --- | --- |
| 4 | 4 | 60 | 146 | 52 | 266 |

Allow for redirect hops, Analytics Engine writes and uncertainty over
batch accounting. Keep the separate two-minute trigger limited to the
minimum-version copy. [Rollback precautions](deployment.md#settings-copies-and-the-two-minute-trigger)

## Where a request's time goes

Read `Server-Timing` in milliseconds. `cold` marks an isolate's first
request. The [route policy](../../apps/api/src/routes.ts) hides details
on sensitive routes. Sign-in, operator requests and 401, 403 and 429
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

### Check placement

`GET /api/admin/where?hint=apac` (or `apac-se`) probes a dedicated Trip
and FeedGate with no account, feed window or alarm. Compare `worker.ingress`
with `worker.colo` and the objects' `colo`. `firstMs` includes startup,
`meanMs` averages ten subsequent pings. A missing or timed-out object
returns `null`. A location hint only applies on creation.
[Probe code](../../apps/api/src/ops/where.ts)
