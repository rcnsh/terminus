# The Worker adds the visit counter to the pages, not Cloudflare's edge

Cloudflare Web Analytics can add its script to every page as it leaves the edge, with nothing in our code. A page changed on the way loses its ETag, so a returning visitor was sent the whole page every time. The Worker now adds the script itself, when a site has its public token (`WEB_ANALYTICS_TOKEN` in `cloudflare.config.ts`), and the page keeps its ETag. Measured on 24 December 2026 against the dev stub, a returning visit on slow 4G, the median of 10 runs each, old and new in turn, all bytes both ways:

| Page | Edge adds it | Worker adds it | The page's own reply |
| --- | --- | --- | --- |
| `/` | 19.8 kB | 8.6 kB | 11.6 kB, now 0.3 kB |
| `/account/` | 11.1 kB | 10.1 kB | 1.6 kB, now 0.2 kB |
| `/app/`, from the network | 15.4 kB | 14.2 kB | 1.7 kB, now 0.2 kB |

The number of requests is the same. An installed app, or any browser with the kept shell (ADR 0030), asks for no page either way.

What is odd about it, and why:

- **Not on `/admin`, `/auth/` or `/pair`.** The edge puts an `integrity` hash on the copy it adds. A script we add can't have one, because Cloudflare changes the file at a fixed address. So the script stays off the operator's page, off pages whose address carries a sign-in token or a pairing code, and off the 404 page when the address has a query, as a mistyped link may still carry its code. That 404 page also sends no referrer, or the script on the next page could read the address there. Visits to those are no longer counted.
- **Every page has an ETag of the Worker's making, with the script or without, token or none.** It is made from the file, the page's security headers and, for `/app/`, the shell's id. With the file's own ETag a page would be a 304 for as long as its HTML stayed the same, and a 304 leaves the browser the CSP it kept: a tighter one would not reach `/pair/` or `/admin/`, which don't carry the script. With no token the body is still the file, byte for byte.
- **The CSP is unchanged.** It already allowed the script's host and `https://cloudflareinsights.com`, where a script added by hand reports. The edge's own copy reports to `/cdn-cgi/rum` on our address.
- **The deploy comes before the dashboard's switch.** The script stops when another copy has already run on the page (`window.__cfBeacon.load`, read in version 2026.10.1 and tried in Chromium with both tags in both orders), so a page with both counts once. The other order leaves visits uncounted until the deploy.

To turn it on for a site:

1. In the Cloudflare dashboard, Web Analytics, find the site and copy its token. It is also in the page source, in `data-cf-beacon`. Check that the beta and the stable site have different tokens. If they share one, they share the switch in step 3 too, so deploy both first.
2. Put it in `WEB_ANALYTICS_TOKEN` in `cloudflare.config.ts` and deploy.
3. Straight after, Manage site, choose "Enable with JS Snippet installation" and Update.
4. Check that a page has one script tag and an `etag`, and that visits still arrive. If there is no `etag`, another setting still changes pages: Cloudflare drops a weak ETag while [Email Address Obfuscation, Automatic HTTPS Rewrites or Replace insecure JavaScript libraries](https://developers.cloudflare.com/cache/reference/etag-headers/) is on. Turn those off for the site. On 23 December 2026 the live privacy page, the one with an email address in it, differed from ours by the script alone, so they change nothing there today.

The beta and the stable site are one Cloudflare zone, and a zone has one Web Analytics site and one switch. So the beta has a site of its own, made for the host `beta.terminus.run` with the script added by hand, and a configuration rule on the zone turns the edge's script off for that host alone (`disable_rum`, the zone's only rule in the `http_config_settings` phase). Web Analytics' own rules can't do it: the Free plan allows none. Both tokens are in `cloudflare.config.ts`. From `apps/api`, `pnpm exec cf rum site-info list` shows the sites and each one's `auto_install`, and step 3 is `pnpm exec cf rum site-info update <site_tag> --auto-install false`.

To go back, choose "Enable" first, then deploy with the token emptied.

Rejected: `Cache-Control: no-transform`, which stops the edge adding the script but also stops it compressing the page; and serving a copy of the script ourselves, which Cloudflare does not support and would go stale.
