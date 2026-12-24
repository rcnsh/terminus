# The website has no human check; the rate limits are the defence

The website's two ways in used to ask Cloudflare Turnstile for a token first: `POST /api/auth/login` (an emailed code) and `POST /api/auth/anon/web` ("Use terminus without an email"). The apps' routes for the same two things, `/api/auth/app/start` and `/api/auth/anon`, never could. They are in the public API docs and are held by the limits alone: 10 emailed codes and 60 new accounts a minute per address (`RL_AUTH`, `RL_ANON_IP`), 300 new accounts a minute over all (`RL_ANON`), 30 sign-in emails a minute over all (each counted per Cloudflare location, and only roughly) with a cooldown and a budget per mailbox and the blocklist (`RL_MAIL`, `requestLink`), and the 60-day sweep of unused accounts. So the check stopped only a bot that drove the web form itself. Anyone after accounts or emails in bulk went round it.

It cost real people more than that was worth. As an invisible widget it gave a browser Cloudflare doubted no token and no words, so that person could not get in at all: the owner's own phone, on the released site. As a managed widget the same phone waited about 25 s for its token while setup sat waiting for the account. The account call a browser waits on took 378 ms in the Worker against 14 to 19 ms for the apps' call beside it; the difference is the siteverify round trip. It was also a third party's script and frame on the sign-in page, with the visitor's IP address passed to it.

So the check is gone: the page loads nothing from Turnstile, the Worker asks it nothing, and the config and the CSP do not name it. Two things stay for sign-in pages already open in a tab or kept by a service worker. `GET /api/auth/config` answers `{ "turnstileSiteKey": null }`, which such a page asks before it signs anyone in. And a `turnstile` field in the body of either route is ignored.

What gets weaker: a script driving the web form from many addresses now meets only the overall limits, as one calling the apps' routes always has. The one that matters is the website's emailed sign-in. Three addresses asking for codes to made-up mailboxes use up its 30 emails a minute, and for as long as they keep at it a real person is told sign-in is busy, while 30 emails a minute go out to mailboxes the script chose. No limit in the code holds that against many addresses; the check did. So the Worker logs each time the overall mail limit refuses (`sign-in emails are at their overall limit`). That line going on is the sign of a flood, and the answer then is to bring the check back. The apps' sign-in has its own share of the limit and has always been open to the same thing. Starting without an email is not affected: it sends no mail, and its overall limit is the one the apps share. What each new account can store is bounded, the profile at 16 KB and the two stores that grow by count at a number for each account: see "What one account with no email can make D1 hold" in docs/internals.md.

With no token, `/api/auth/anon/web` takes a JSON body only. A form on another site cannot send one, which is what stops such a form giving a visitor a fresh empty account in a browser too old to send `Sec-Fetch-Site`.

To bring the check back:

1. Revert these commits, newest first:
   - `docs: the website's human check is gone, not switched off`
   - `chore(scripts): the dev stub no longer plays a human check`
   - `refactor(api): the server's side of the website's human check is gone`
   - `refactor(web): the website's human check is gone`
2. Set `TURNSTILE` to `on` in `cloudflare.config.ts` for both sites: the reverted config has it `off`, and so does a test in `apps/api/test/deploy.test.js`, which changes with it. The privacy page lost its words about Turnstile in an earlier commit, so write them again, in both languages.
3. Use the widget still in the Cloudflare dashboard, whose site key the reverted config names, or make a new one and put its key there. Managed, not invisible: an invisible one leaves a doubted browser with no way in.
4. Set the widget's secret, `TURNSTILE_SECRET`, on each Worker, then deploy.

A sign-in page loaded before that deploy has no way to show the check, so it is refused until it is reloaded.

We considered:

- Keeping the check on the emailed code alone: the apps' `/api/auth/app/start` sends the same email with no check.
- Keeping the code, switched off by one word of config: that is how it was first turned off, and it would bring the check back sooner. But it is a page's worth of code and tests for a widget nobody sees, which every change to sign-in would have to keep working.
- A managed widget that shows a box only when Cloudflare wants a tick: it ends the dead end, not the wait.
