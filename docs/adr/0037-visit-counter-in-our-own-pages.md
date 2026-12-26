# Add the visit counter in the Worker

Edge injection strips the page ETag, so returning browsers download the
whole page. The Worker adds the script when a site has a public token.
The table shows median transfer in both directions over ten alternating
runs on simulated slow 4G on 24 December 2026.

| Page | Edge adds it | Worker adds it | The page's own reply |
| --- | --- | --- | --- |
| `/` | 19.8 kB | 8.6 kB | 11.6 kB, now 0.3 kB |
| `/account/` | 11.1 kB | 10.1 kB | 1.6 kB, now 0.2 kB |
| `/app/`, from the network | 15.4 kB | 14.2 kB | 1.7 kB, now 0.2 kB |

The number of requests is the same. An installed app, or any browser with the kept shell (ADR 0030), asks for no page either way.

## Guardrails

- Omit the script on operator, authentication and pairing pages and
  on a 404 with a query. A URL may contain a token. Send no referrer
  from the latter. The script changes at a fixed URL so we can't pin it.
- Compute the ETag from file contents, security headers and the app
  shell ID where applicable. A CSP change must invalidate cached HTML.
- Keeping the edge script with `no-transform` would lose compression.
  Hosting a copy would leave us responsible for unsupported stale code.

## Enable or roll back

1. Check the site tokens and `auto_install` with
   `pnpm exec cf rum site-info list` from `apps/api`. If sites share
   a token, deploy both before changing the shared switch.
2. Set the site's `WEB_ANALYTICS_TOKEN` in `cloudflare.config.ts` and deploy.
   Two tags count once, as checked in Chromium with beacon 2026.10.1.
3. Immediately run `pnpm exec cf rum site-info update <site_tag> --auto-install false`.
   Beta uses its own site and the zone's `disable_rum` rule for that host.
4. Verify a single script tag, an ETag and incoming visits. If the ETag is
   absent, check [other edge transformations](https://developers.cloudflare.com/cache/reference/etag-headers/).

To reverse, re-enable edge injection before deploying without the token.
