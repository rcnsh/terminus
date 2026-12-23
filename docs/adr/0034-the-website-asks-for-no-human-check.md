# The website asks for no human check; the rate limits are the defence

The website's two ways in asked Cloudflare Turnstile for a token first: `POST /api/auth/login` (an emailed code) and `POST /api/auth/anon/web` ("Use terminus without an email"). The apps' routes for the same two things, `/api/auth/app/start` and `/api/auth/anon`, never could. They are in the public API docs and are held by the limits alone: 10 a minute per address (`RL_AUTH`), 120 new accounts a minute over all (`RL_ANON`), 30 sign-in emails a minute over all with a cooldown and a budget per mailbox and the blocklist (`RL_MAIL`, `requestLink`), and the 60-day sweep of unused accounts. So the check stopped only a bot that drove the web form itself. Anyone after accounts or emails in bulk went round it.

It cost real people more than that was worth. As an invisible widget it gave a browser Cloudflare doubted no token and no words, so that person could not get in at all: the owner's own phone, on the released site. As a managed widget the same phone waited about 25 s for its token while setup sat waiting for the account. The account call a browser waits on took 378 ms in the Worker against 14 to 19 ms for the apps' call beside it; the difference is the siteverify round trip. It was also a third party's script and frame on the sign-in page, with the visitor's IP address passed to it.

So `TURNSTILE` is `off` on both sites (`cloudflare.config.ts`). Off, `/api/auth/config` gives no site key, the page loads nothing from Cloudflare, and `checkTurnstile` passes without calling siteverify. The site key, the hostnames, the secret, the page's handling of the box and the CSP's allowance for challenges.cloudflare.com all stay. `on` and a deploy bring the check back within minutes if the web form is ever abused in a way the limits do not hold. One word does it in either direction, with no moment where sign-in is refused; unsetting the key and the secret would take two steps, and between them the Worker refuses every sign-in.

What gets weaker: a script driving the web form from many addresses now meets only the overall limits, as one calling the apps' routes always has.

We considered:

- Keeping the check on the emailed code alone: the apps' `/api/auth/app/start` sends the same email with no check.
- Deleting the code: it is small and tested, and it is the only fast answer to abuse of the form.
- A managed widget that shows a box only when Cloudflare wants a tick, which is what the page does when the check is on: it ends the dead end, not the wait.
