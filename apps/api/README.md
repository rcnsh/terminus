# terminus Worker

The Worker decides which bus to catch, where to board and when to leave.
It serves the [website](../web/public) and supplies the same answer to
the apps, widgets and reminders. See [OpenAPI](https://terminus.run/docs)
for authentication, request parameters and example responses.

[Run the Worker locally](../../docs/guides/development.md) with fake
buses and no keys. From the root, `pnpm --filter @terminus/api check`
runs the [API tests and type checks](../../docs/guides/testing.md).

## Follow a request

Start in [index.ts](src/index.ts). Account requests go through
[me.ts](src/accounts/me.ts). For a wrong recommendation, first check
the destination, then the saved plan and finally the available buses.

| Question | Guide | Entry point |
| --- | --- | --- |
| Why is this class next? | [Timetable](../../docs/internals/timetable.md) | [profile.ts](src/timetable/profile.ts) |
| Why this stop, bus or walk? | [Answers](../../docs/internals/answers.md) | [answer.ts](src/answer/answer.ts) |
| Why is another device keeping this bus? | [Trips](../../docs/internals/trips.md) | [next.ts](src/answer/next.ts) |
| Why is the board stale? | [Feeds](../../docs/internals/feeds.md) | [edgecache.ts](src/feeds/edgecache.ts) |
| Where is the bus on its route? | [Map and recorder](../../docs/internals/map.md) | [buses.ts](src/map/buses.ts) |
| Which account kept the setup? | [Accounts](../../docs/internals/accounts.md) | [accounts.ts](src/accounts/accounts.ts) |
| Why did a reminder fire? | [Notifications](../../docs/internals/notifications.md) | [tripdo.ts](src/push/tripdo.ts) |

Before changing upstream calls, read the [feed limits](../../docs/operations/feed-limits.md).
Keep credentials in local `.dev.vars` or Worker secrets. Never use
NUSNET credentials. Reproduce a feed issue with the
[captured fixtures](test/fixtures/README.md) first.

## Ship a change

A change on main needs a separate deploy. Read the
[configuration](../../docs/operations/configuration.md) and
[deployment](../../docs/operations/deployment.md) guides first.
[Worker bindings](cloudflare.config.ts) differ by site.
[Website assets](wrangler.config.ts) ship with the Worker.
[Migrations](migrations) run while the previous Worker is still
serving, so keep them additive. Check [monitoring](../../docs/operations/monitoring.md)
and [analytics](../../docs/operations/analytics.md) after deployment.
