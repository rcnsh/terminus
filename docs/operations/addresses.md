# Domains, redirects and app links

Each site answers on one address. Removing a custom domain from
[the config](../../apps/api/cloudflare.config.ts) detaches it at the next
deploy. [Decision 0006](../adr/0006-terminus-run-with-rcn-sh-backup.md)

| Site | Address |
| --- | --- |
| Stable | terminus.run |
| Beta | beta.terminus.run |

## Which server does an app call?

Each build ships only its own site. A test address must never fall back
to production.

Open Settings → About → Developer for diagnostics and recent requests.
In stable releases tap the version seven times. Debug builds can use
the [local stub](../guides/development.md#run-a-client).

## Where do links go?

Links in operator mail go to `PUBLIC_ORIGIN`, falling back to https://terminus.run.
[Site origin](../../apps/api/src/origin.ts)

Each host needs platform association files. Android serves `assetlinks.json`
with the signing keys. For iPhone the Worker uses `APPLE_TEAM_ID` and the
site's bundle ID for `/pair` and `/pair/`. Without the ID the file returns
404. Apple's CDN requires a direct response.

Email Routing carries the project contacts: support@terminus.run
for riders and privacy@terminus.run for data requests.
