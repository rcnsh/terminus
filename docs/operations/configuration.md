# Configure a site

For local development, use the [stub](../guides/development.md) without
credentials. To use the real feed, work in `apps/api`, copy
[.dev.vars.example](../../apps/api/.dev.vars.example) to `.dev.vars`, supply
the required values privately and run `pnpm dev`. The
[feed limits](feed-limits.md) apply. Never use NUSNET credentials or put
secrets in git, logs or command output.

## Choose the site

[cloudflare.config.ts](../../apps/api/cloudflare.config.ts) defines both
Workers. [wrangler.config.ts](../../apps/api/wrangler.config.ts) sets the
website directory. Check the deployed commit before assuming a setting is live.

| Resource | Stable | Beta |
| --- | --- | --- |
| Worker and R2 bucket | `terminus` | `terminus-beta` |
| D1 | `terminus` | `terminus-beta-2` |
| Analytics Engine | `terminus` | `terminus_beta` |
| Domain | terminus.run | beta.terminus.run |
| Recorder and shadow model | Enabled | Disabled |
| Trip and KV copies in D1 | Off | On |

Keep D1, KV, R2, rate-limit namespaces, datasets and domains separate.
[Deploy tests](../../apps/api/test/deploy.test.js) verify isolation.

## Provision a new installation

From `apps/api`, after `pnpm exec cf auth login`, choose your own names.

```sh
pnpm exec cf d1 create --name <database>
pnpm exec cf kv namespaces create --title <namespace>
pnpm exec cf r2 buckets create --name <bucket>
pnpm exec cf d1 query <db-id> --sql "select 1"
```

Check `meta.served_by_colo`. A D1 database stays where it was created.
For this campus, create it from a connection entering Cloudflare in
Singapore. The earlier beta database in Hong Kong took 46 ms per statement
from Singapore on 23 December 2026.

Update the resource IDs in the config, D1 migration commands in
[package.json](../../apps/api/package.json) and KV IDs used by
[operator alerts](../../apps/api/src/ops/monitor.ts). Set your own
[domains and email links](addresses.md). Email Sending requires Workers
Paid and an onboarded sender domain. Set `EMAIL_FROM` and
`allowedSenderAddresses` accordingly.

These also name this project's sites and buckets. Change them before the
first deploy, because predeploy runs the tests and refuses a mismatch.

| Where | Change |
| --- | --- |
| [origin.ts](../../apps/api/src/origin.ts) | `STABLE_ORIGIN`. A site with any other origin counts as the beta: hidden from search engines, with a beta tag and without operator alerts. |
| [site.ts](../../apps/api/src/site/site.ts) | `MOVED`, the old hosts and where each one redirects |
| [admin.ts](../../apps/api/src/ops/admin.ts), [eta.ts](../../apps/api/src/ops/eta.ts) | The dataset queried without `AE_DATASET`, which is the stable one |
| [package.json](../../apps/api/package.json) | The address `deploy:beta` smoke-tests |
| [release.sh](../../scripts/release/release.sh), [release-beta.sh](../../scripts/release/release-beta.sh) | `SITE` and `BUCKET` |
| [map-tiles.sh](../../scripts/map-tiles.sh) | `BUCKETS` for each channel |
| [deploy.test.js](../../apps/api/test/deploy.test.js) | The expected domains, `EMAIL_FROM`, stable dataset and beta smoke address |
| [worker.smoke.js](../../apps/api/test/worker.smoke.js) | The expected addresses for redirects, robots.txt and the sitemap |
| [stats.test.js](../../apps/api/test/stats.test.js), [ae-sql.json](../../apps/api/test/fixtures/ae-sql.json) | The expected buckets and dataset |

`git grep -n 'terminus\.run'` finds the rest, such as links in pages and
the API reference.

## Secrets

Use Worker secrets (`pnpm exec cf workers secrets update --help`).
Check each site separately. [Env](../../apps/api/src/types.ts) lists
runtime bindings and `/api/health` reports missing setup.

| Declared in the Worker config | Purpose |
| --- | --- |
| `NEXTBUS_AUTH_BASE`, `NEXTBUS_HTD_API`, `NEXTBUS_APP_API` | Guest token host and headers |
| `NEXTBUS_PROXY_BASE`, `NEXTBUS_PROXY_API_KEY` | Bus proxy and API key |
| `NEXTBUS_APP_VERSION` | Fallback uNivUS version |
| `ALERT_EMAIL`, `HEALTH_TOKEN` | Alerts and feedback, operator authentication |
| `FCM_SERVICE_ACCOUNT` | Firebase service account JSON for Android |
| `VAPID_PRIVATE_KEY` | Web Push JWK from [vapid-key.mjs](../../apps/api/scripts/deploy/vapid-key.mjs) |

| Optional | Enables |
| --- | --- |
| `LTA_ACCOUNT_KEY` | DataMall public buses |
| `ANALYTICS_TOKEN` | Dashboard queries with `CF_ACCOUNT_ID` and `AE_DATASET` |
| `TIMELAPSE_TOKEN` | Access restricted to timelapse routes |
| `SCRAPE_TOKEN` | Weekly scrape reads `/api/admin/appversion` with repository secret `TERMINUS_SCRAPE_TOKEN` |
| `HEARTBEAT_URL` | Healthchecks.io ping after the main cron. Set on stable only. |
| `APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID` | [iPhone push](../internals/notifications.md) with the site's `APNS_TOPIC` |
| `APPLE_TEAM_ID` | iPhone universal links |
| `NEXTBUS_DEVICE_ID` | Override the generated 16-hex-digit ID stored in KV |
| `NEXTBUS_REQUESTED_BY`, `NEXTBUS_SECURED_REQUEST` | Additional upstream headers when set |

## Change a setting

| Where | Setting |
| --- | --- |
| Worker config | `TRIP_ROWS` and `KV_COPIES` require [rollout steps](deployment.md#rollouts-and-rollback). |
| Worker config | `ETA_MODEL=shadow` scores predictions without changing rider answers. [Model](../internals/eta-model.md) |
| Worker config | `WEB_ANALYTICS_TOKEN` is a public site ID. Follow the [visit counter checklist](../adr/0037-visit-counter-in-our-own-pages.md). |
| KV | `config:appVersion` overrides the uNivUS version. See [monitoring](monitoring.md). |
| KV | `config:timelapse` overrides `TIMELAPSE_ENABLED`. Set to `off` to stop the recorder within a round. |
| Dashboard | [Collection switches](analytics.md#the-operators-switches) write `config:collect:*`. They default to off. |

### Oldest app still served

Set `config:minClient` in the site's KV namespace. Read the existing JSON
first and preserve every platform you intend to keep. This example replaces
the entire value.

```sh
pnpm exec cf kv keys put config:minClient --namespace-id <kv-id> --body '{"android":"2.6.0","mac":"2.6.0"}'
```

No deploy is needed. Never write directly to `kv_copies`. A running
isolate normally picks up the minimum within about six minutes. An idle
one can answer once with its previous value while refreshing.

Older identified versions get HTTP 426 on protected routes. A prerelease
sorts before its release. Missing or malformed versions and platforms
without a minimum pass. Sign-in, pairing, sign-out, removing push and
deleting the account remain available.
