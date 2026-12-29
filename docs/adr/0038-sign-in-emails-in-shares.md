# Reserve sign-in emails for existing accounts

[Decision 0041](0041-no-email-addresses.md) supersedes this: no sign-in emails are sent.

A single allowance let requests for new addresses stop everyone signing in.
Separate the website and app budgets, then reserve room in each for people
who already have accounts. The trade-off is that an app can reveal account
status under load. The owner chose an explicit refusal over making someone
wait for an email that cannot arrive.

## The shares

| Share | Who | A minute (`RL_MAIL`) | A UTC day (`signin_mail`) |
| --- | --- | --- | --- |
| `known` | the form, an address with an account | 30 (`mail:global`) | no cap |
| `new` | the form, any other address | 30 (`mail:new`) | 300, 50 on the beta |
| `app` | `/api/auth/app/start`, an address with no account | 30 (`mail:app`) | 300, 50 on the beta |
| `app-known` | `/api/auth/app/start`, an address with an account | 30 (`mail:app-known`) | no cap |

The two sites share a provider allowance of 1,000 messages a day. The four
capped allowances together can spend 700. Existing accounts can still use
up the total. Minute limits are approximate per Cloudflare location. Daily
limits are checked in D1 in the same operation that stores the request.

## What a rider sees

- **Web.** A valid form submission normally gets the same 200 for either
  account state, even on a refusal. `busy` warns that mail may not arrive
  and offers alternatives. It follows aggregate demand (over 30 requests
  across this minute and the last, then five minutes of warning) or the
  daily limit for new addresses. While busy, delivery runs behind the
  reply. A code or link must prove the address before account creation.
- **Apps.** The client needs a request to wait on. An exhausted minute
  gives a 429 asking for a retry. A spent day for new addresses gives
  alternatives until 08:00 Singapore time. Its `retry-after` is one second
  so pairing remains available. Clients honour longer waits across sign-in
  and pairing up to five minutes.
- **Both.** One inbox gets one email per minute and ten per hour.
  Check five attempts per code and 20 wrong codes per address per UTC
  day atomically. Web login requires JSON and rejects cross-site form
  requests. The recipient has to complete sign-in.

## What counts against an inbox

Mail accounting tracks the
typed address separately from the inbox so a refused alias cannot spend
the inbox's whole allowance. Count time immediately before claiming,
after reading the request body. Concurrent requests must share one claim.

| What became of the request | Its inbox | Its address, as typed |
| --- | --- | --- |
| Emailed, or no answer from the mail service in 20 s | a minute, and one of ten an hour | the same |
| The mail service refused it, or its claim took over five seconds | nothing | one of ten an hour; may be tried again at once |
| On the blocklist (an app's route; the form keeps no row) | nothing | a minute, and one of ten an hour |
| Its share was full, or the limiter failed | nothing | nothing |
| Stopped before any of these | nothing after half a minute | a minute, and one of ten an hour |

A claim lasts at most 30 seconds before a decision. Allow five seconds
to start sending, 20 for delivery and five to record it. Skip a late
send even if the caller disconnects. A timeout may mean delivery succeeded.
A lost confirmation write can leave the inbox held for only half a minute.
The typed address still keeps its limit.

## Accepted limitations

Account disclosure tests document
cases where replies can distinguish account status. These include
a full share, different cooldowns between web and app and the boundary
where `busy` changes. Timing at the boundary is also a risk. Keep that
trade-off explicit when changing [request limits](../../apps/api/src/accounts/accounts.ts).

The blocklist can consume an app allowance without sending email. Refused
deliveries can exhaust the typed address's hourly allowance. D1 stores
aggregate refusals to bound storage growth. The
[operator](../operations/monitoring.md) receives alerts on sustained demand.

## Alternatives

One shared app allowance would close sign-in for existing accounts.
A success response without delivery strands the caller. Creating an
anonymous account first adds work without proving address ownership.
Requiring every new user to start without email changes onboarding and
leaves the same constraint when adding an address later.

[Rollout and rollback](../operations/deployment.md#removal-of-email-sign-in)
