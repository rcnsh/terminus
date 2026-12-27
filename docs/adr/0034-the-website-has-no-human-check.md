# Remove the web sign-in challenge

Turnstile could leave a user unable to sign in without explaining why.
On the same phone a managed challenge took about 25 seconds. Verification
also brought a third party onto the page and added a network trip. The
native sign-in routes already operated without a browser challenge.

The website uses JSON requests and rate limits. Older cached pages can
still fetch `/api/auth/config` and receive a null site key. The server
ignores an old `turnstile` field.

## Trade-off

The form loses a barrier to automation. [Separate email allowances](0038-sign-in-emails-in-shares.md)
limit the impact on existing accounts. Anonymous setup sends no email.
See [account storage](../operations/monitoring.md#storage-per-anonymous-account)
and check operator alerts for a sustained flood.

## Restore the challenge if needed

1. Port the check back by hand from the two commits that removed it. The code has moved on, so a plain `git revert` conflicts:
   - `28d19b1d6`, `refactor(api): the server's side of the website's human check is gone`
   - `2b78bf8c5`, `refactor(web): the website's human check is gone`

   To try it on the dev stub, port `25e308990` too.
2. Set `TURNSTILE` to `on` in `cloudflare.config.ts` for both sites: the removed config had it `off`. A test in `apps/api/test/deploy.test.js` holds that neither site's config names Turnstile, so change it too. The privacy page lost its words about Turnstile in an earlier commit, so write them again, in both languages.
3. Use the widget still in the Cloudflare dashboard, whose site key the removed config names, or make a new one and put its key there. Managed, not invisible: an invisible one leaves a doubted browser with no way in.
4. Set the widget's secret, `TURNSTILE_SECRET`, on each Worker, then deploy.

A sign-in page loaded before that deploy has no way to show the check, so it is refused until it is reloaded.

## Alternatives

- Keeping the check on the emailed code alone: the apps' `/api/auth/app/start` sends the same email with no check.
- Keeping the code, switched off by one word of config: that is how it was first turned off, and it would bring the check back sooner. But it is a page's worth of code and tests for a widget nobody sees, which every change to sign-in would have to keep working.
- A managed widget that shows a box only when Cloudflare wants a tick: it ends the dead end, not the wait.
