# Domains, redirects and app links

The project can change hands with `terminus.run`. The owner keeps
`rcn.sh`. Leave both addresses on each Worker until older apps have
retired. Removing a custom domain from [the config](../../apps/api/cloudflare.config.ts)
detaches it at the next deploy. [Decision 0006](../adr/0006-terminus-run-with-rcn-sh-backup.md)

| Site | Current | Older apps |
| --- | --- | --- |
| Stable | terminus.run | terminus.rcn.sh |
| Beta | beta.terminus.run | beta.terminus.rcn.sh |

## Which server does an app call?

Stable builds before 3.3.0 and betas before 3.2.1-beta.2 used the old
address. During the transition, an unreachable current address caused
one retry on the old one. From 3.6.0 each build ships only its own site.
A test address must never fall back to production.

Open Settings → About → Developer for diagnostics and recent requests.
In stable releases tap the version seven times. Debug builds can use
the [local stub](../guides/development.md#run-a-client).

## Which links move?

| Request | Behaviour |
| --- | --- |
| Old-domain HTML GET or HEAD with `MOVE_PAGES=on` | 301 to the matching site's current domain, preserving path and query. Cached for one day. |
| API, downloads, `/.well-known/`, map files and robots | Remain on the requested host. |
| Recognised old root API path | An app gets 426. Other callers get 308 to `/api` with the same query. |
| Emailed links | `LINK_ORIGIN`, falling back to `PUBLIC_ORIGIN` and then https://terminus.run |

[Redirect code](../../apps/api/src/site/site.ts) · [Link origins](../../apps/api/src/origin.ts)

Both hosts need platform association files. Android serves `assetlinks.json`
with the signing keys. For iPhone the Worker uses `APPLE_TEAM_ID` and the
site's bundle ID for `/pair` and `/pair/`. Without the ID the file returns
404. Apple's CDN requires a direct response.

If a network blocks the current address, disable `MOVE_PAGES` and set
`LINK_ORIGIN` to the matching old origin before [deploying](deployment.md).
This changes emailed links. It cannot change the server built into a
released app. Email Routing carries the project contacts: support@terminus.run
for riders and privacy@terminus.run for data requests.
