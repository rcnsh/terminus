# Accounts, sign-in and saved setup

An installation can use terminus before its owner gives an email
address. That first profile already belongs to a D1 user. Signing in
later can add an address to that same user or move the rider to another
account. The difference determines which devices stay signed in and
which timetable survives.

[me.ts](../../apps/api/src/accounts/me.ts) handles requests.
[accounts.ts](../../apps/api/src/accounts/accounts.ts) holds the session
and profile writes. [applogin.ts](../../apps/api/src/accounts/applogin.ts)
handles approval and joining accounts. For request and response shapes
see [OpenAPI](https://terminus.run/docs).

## Ways in

```mermaid
flowchart TD
    A[Start without email] --> B[Anonymous user and session]
    W[Browser sign-in] --> M[Email with code and link]
    M --> C[Enter code or confirm on link page]
    P[App sign-in] --> R[Request and private poll token]
    R --> E[Email with code and approval link]
    E --> U[Enter code in app]
    E --> V[Enter app's match number on approval page]
    V --> Q[App collects approved request]
    U --> D[Spend proof and create session in D1]
    C --> D
    Q --> D
    B -->|Existing setup| D
    D --> H[Web cookie or device bearer token]
    S[Signed-in device] --> K[One-use pairing code]
    K --> J[Join that account on another device]
```

A new anonymous account has a null email. Its response includes account
and profile data and the initial profile version `"0"`. The app can
start setup with no extra read. Anonymous creation has separate limits
of 60 per IP and 300 overall per minute, leaving room for many students
on one network. Workers rate-limit bindings count approximately within
each Cloudflare location. The D1 counters below have different scope.

### Email in a browser

A request for a sign-in email creates no account. The address is proved
when a code or link is spent. The email puts its six digits in the
subject too. Digits 2–9 avoid ambiguous characters and work with phone
autofill. In October 2026 an iPhone offered an unusable code when the
mail included letters. Device names in mail omit model numbers that
could be mistaken for a code.

A link first shows the full address and a confirmation button. A masked
address could hide that a forwarded link belongs to someone else.
Only the button's POST spends the link. Outlook can open a link before
the intended recipient does. A successful code response can carry the
existing setup as well as the cookie. Failure to read that setup must
not lose the cookie after the code has been spent.

### Email in an app

The app keeps the request ID and a private polling secret. It displays
a two-digit match number. The user can enter the emailed code directly
in the app. On another device, the approval page asks for the number
shown in the app. A wrong match cancels the request. "This wasn't me"
also pauses app sign-ins for that inbox for six hours. Web sign-in and
pairing remain separate ways in.

The app polls every three seconds. The approved request yields a device
token once. The polling secret, code and link are different values.
The device that requested an email cannot approve itself just by polling.
The request and browser link each last fifteen minutes. A code has five
tries. The daily limit of 20 wrong entries per address spans app and web
and resets at midnight **UTC**. A link can still work after that limit.

[Sign-in timing](../../apps/api/test/signin-timing.test.js),
[held requests](../../apps/api/test/held-expiry.test.js) and
[wrong-code tests](../../apps/api/test/wrong-codes.test.js) cover
important boundaries. Read the time after receiving the body on
sign-in, approval and pairing. A request opened just before expiry
cannot hold a code open by sending its body slowly.

### Spending proof exactly once

Guard every related D1 statement with the same live proof. Consume the
link, code, approved app request or pairing code in the batch that
creates the session. Two simultaneous redemptions must yield only one
session. A failed batch leaves the sign-in recoverable. A poll can then
return pending and the app can collect on its next attempt.

[afterwards.ts](../../apps/api/src/afterwards.ts) keeps work alive
across a client disconnect. Finish a mail claim, its send or rollback,
a device-added email, a hold, and the cleanup after joining or deleting
accounts. Protect the part of a sign-in that spends the proof. Starting
that protection too early could consume an abandoned poll and issue
a token nobody receives. An account deletion already requested can
finish even after another sign-in. See
[abandoned requests](../../apps/api/test/abandoned.test.js).

## Which setup survives?

`hasSetup` checks for home stops, imported or manual classes, or
favourites. A language preference alone doesn't count. When an app
signs in from the original anonymous session, follow this table.

| Situation | App outcome | Result |
| --- | --- | --- |
| No user yet for this email | `added-email` | Keep the anonymous user and add the verified address |
| Email already registered, device has no setup | `signed-in` | Use the existing account and remove the anonymous user |
| Only the device has setup and it fits | `moved-setup` | Copy the profile into the existing account and remove the anonymous user |
| Both have setup or the device's setup cannot move automatically | `choose` | Keep both until the rider chooses which setup to keep |

A sign-in with no eligible anonymous user can create a new account
(`created`) or sign in to an existing one. Browser sign-in follows
`claimEmail`. It can fill an empty account from a browser's setup, but
if both have setup the existing account wins. An oversized profile
that would need copying is left behind.

For the app's explicit choice, require both sessions. Recheck them in
the batch that copies any chosen setup and removes the anonymous
account. The first choice to land wins. `sessions.joined` records
the choice and a hash of the old token so repeating the same choice
after a lost response succeeds. A conflicting choice cannot reverse
it. An oversized choice gets 413. A 400 has a different meaning to
older clients. See [join tests](../../apps/api/test/join.test.js)
and [profile limits](../../apps/api/test/profile-cap.test.js).

Adding an email ends other sessions, invalidates outstanding pairing
codes and closes already approved access that could otherwise be
collected later. An unapproved request still requires the inbox.
Folding the anonymous user into another account moves its feedback
and clears its [Trip object](trips.md). A watch must be paired again.

## Back from setup to the welcome screen

On the phones and the website, Back on the first step of an anonymous
setup returns to the welcome screen. The account made at the first tap
stays. Where the rider is looking and which account the device holds
are separate facts, so no account is deleted or made by going back.

| Then the rider | What happens to the anonymous account |
| --- | --- |
| Starts again | The same setup resumes with its answers. A creation still in flight is awaited, never repeated |
| Signs in with email | The request carries the anonymous token and follows [the table above](#which-setup-survives) |
| Pairs with a code | The device switches once the new token is stored, then asks `/api/auth/app/merge` to keep the account |
| Never returns | The [60-day sweep](#deletion-and-retention) removes it |

The Mac has no such step to go back from. Starting without an email
opens the menu at once and setup is a window that can be closed. From
there Settings adds an email to the account, or deletes it so the Mac
can be paired instead.

Each client remembers that setup is paused against the token it holds,
so a restart shows the welcome screen for that session only. The server
cannot say this: a saved home stop already makes `/api/me` report
setup as finished. For the same reason an `added-email` or `moved-setup`
sign-in from a paused setup keeps setup open on the device.

Sign-in waits for the creation, a running timetable import and pending
profile saves, so the merge sees every answer. A failed or rate-limited
creation leaves no token and sign-in proceeds without one. So does a
failed import. A save that fails during the wait stops that attempt and
says why. Pairing discards the device's answers, so the clients ask
first when there are any. The merge after pairing is best effort and
its failure is silent, leaving the account to the sweep.

Deleting an account returns none of the creation allowance, so going
back and forth cannot be used to make accounts faster than the limits
in [ways in](#ways-in). Each client keeps a 429 from anonymous creation
in its own cooldown. Sharing one with sign-in and pairing would leave a
rate-limited rider with no way in at all.

## Pairing and ownership

A pairing code is valid once for ten minutes. A new code replaces the
account's previous code. Delete only that user's old codes on issuance
and recheck the session in the write. The cron handles expired codes
for everyone else. Checking a code shows a masked account address
before joining. Because any live code could match, checking and redeeming
share a per-IP limit and a 60-per-minute overall limit per location.

A paired device joining an account with email triggers a device-added
email. Pairing is the way in that did not require reading the inbox.
For an anonymous account, only a watch client (`ios-watch/<version>`)
can check or redeem the code. It reports iOS as its platform and carries
a separate watch flag. The account can have up to five paired watches.

Without an inbox, the starting session controls the account. A paired
session can sign itself out. It cannot remove other devices, issue
codes, delete the account, add an address or merge the account into
another. If it signs in separately, it leaves the original account
alone. See [pairing](../../apps/api/test/pair-codes.test.js) and
[adding email](../../apps/api/test/added-email.test.js) tests.

## Why a code may not arrive

The account address is trimmed and lower-cased. `inboxKey` strips
plus tags, treats googlemail.com as gmail.com and ignores dots at
Gmail. Send mail to the submitted address after normalisation.
Use the inbox identity for shared budgets and holds. A blocklist
entry can target the address or inbox.

[mailshare.ts](../../apps/api/src/accounts/mailshare.ts) reserves
capacity separately for browser and app, and within each for new
and known addresses. Each of the four shares has 30 messages per
minute. Each new-address share also has a UTC-day limit of 300 on
stable and 50 on beta. Existing users can still sign in after the
new-address budget runs out. Cloudflare's own sending quota applies
across these shares.

One inbox gets one email a minute and ten an hour across both clients.
`takeEmail` claims the inbox, stores the link or request and counts it
together in D1. Only the winner of simultaneous claims asks for the
minute share. An undecided claim holds the inbox for 30 seconds.
A refused share rolls back the claim, link and count. An isolate
remembers a full new-address share for five seconds to avoid repeatedly
holding inboxes for mail that cannot go out.

| What happened | What remains |
| --- | --- |
| Provider accepted the send | Keep the proof and count the inbox and day |
| Claim was over five seconds old before handover | Skip sending, remove the proof and release inbox and daily capacity. Count a late failure |
| Provider refused the send | Remove the proof and release inbox and daily capacity. The typed address still spends an hourly attempt |
| No answer within 20 seconds | Remove the proof but keep inbox and daily charges. Delivery may still finish with a dead link |

That last distinction is important when a student receives an unusable
code after a service interruption. The Email binding cannot cancel a
send. Log only safe error names and codes. Plain text and the lazily
loaded [HTML mail](../../apps/api/src/site/mail.ts) must agree.

The web form can return the same success response whether or not mail
was sent. `busy` reflects aggregate form traffic and daily capacity.
When busy, sending happens behind the reply. App sign-in can say that
new addresses have exhausted the day. This reveals a difference between
new and existing users in that case. See
[ADR 0038](../adr/0038-sign-in-emails-in-shares.md),
[inbox rules](../../apps/api/test/inbox-rule.test.js),
[share tests](../../apps/api/test/signin-shares.test.js) and
[monitoring](../operations/monitoring.md).

## Sessions and access

Session secrets are stored as hashes. A browser receives `__Host-tm_s`.
[onlyCookie](../../apps/api/src/cookies.ts) matches the exact name and
rejects conflicting duplicates. Only spaces and tabs before a name are
ignored. Broader Unicode trimming can confuse a different cookie with the
host-only one. Changes that use cookies check `Sec-Fetch-Site` when present.
A sibling site such as beta is a different origin. Older browsers without
that header rely on JSON content types for sign-in and an origin check for
logout. The emailed confirmation forms have weaker protection there because
their no-referrer pages can post with a null origin.

A browser session lasts 30 days. An account check renews it below
23 days remaining. For a user with email, sign in again after 180
days regardless of use. Anonymous accounts lack another way back in.
Device sessions use bearer tokens and expire after 90 days idle.
`last_seen` normally changes at most once an hour, or at once when
the reported client changes. Signing out everywhere also invalidates
unspent links, pairing codes and uncollected app approvals.

[API keys](../../apps/api/src/accounts/access.ts) grant access to
shared answers only. They cannot read or change the owner's profile.
An account can hold five. Treat an unavailable D1 separately from
an invalid session. A transient lookup failure can be retried once.
A missing schema or malformed query needs fixing. See
[cookie tests](../../apps/api/test/cookies.test.js) and
[access tests](../../apps/api/test/accounts.test.js).

## Two devices editing one profile

The profile is one JSON document. Its `updated` version increases even
for two writes within a millisecond. A whole-profile save with
`If-Match` uses the previous ETag. A stale write gets 412. Read the
current profile and reapply only the intended changes. Omitting the
condition allows a last-writer-wins replacement. Partial operations
such as adding a one-off trip or importing a timetable repeat the
read and edit up to three times, then return 409.

For example, a laptop changes the home walk while a phone adds a trip.
If the laptop uploads the old document again after a 412, the trip
disappears. If it changes just the home walk on the new copy, both
edits survive. A lost response is different. Read back the profile
and compare normalised values before claiming a save failed.

- Incoming JSON is capped at 64 KB as it arrives. Stored profile JSON
  is capped separately at 16,384 bytes on every write. Over that,
  return 413 without writing. A 100-lesson import with thirteen weeks
  per lesson and a 15-module link can already take about 14.4 KB.
- [Profile parsing](../../apps/api/src/timetable/profile.ts) tidies
  whitespace and controls. [text.ts](../../apps/api/src/text.ts)
  removes unpaired surrogates, including at a cut through an emoji.
  Swift cannot decode a dangling half. Venues are cut at 40 UTF-16
  units. A one-off addition can shorten a name to 60. Reject empty
  labels and other overlong names. Past one-offs fall away.
- Home stores stops and an optional residence code. Drop legacy
  coordinates. Keep a known residence whose stop set matches in any
  order. Otherwise select the first matching residence in campus order
  or null. Several residences can share stops. An export can still
  lack a field supplied by current parsing.
- If a stop disappears in a scrape, [salvageProfile](../../apps/api/src/accounts/profiles.ts)
  retains valid entries, hours and preferences and removes dangling
  favourite references. An old empty label can fall back to its
  destination code. A broken item should never reset the whole setup.

See [profile text](../../apps/api/test/profile-text.test.js),
[home selection](../../apps/api/test/home-residence.test.js) and
[account size](../../apps/api/test/account-size.test.js).

## Deletion and retention

Account deletion must account for every copy of an address, including
hashes. Update `deleteAccount`, the privacy pages and
[account hash tests](../../apps/api/test/account-hashes.test.js)
together when adding one. Expiries below can be followed by a wait
for the next [sweep](../../apps/api/src/ops/sweeps.ts).

| Store outside `users` | Data | Normal lifetime |
| --- | --- | --- |
| `magic_links`, `login_requests` | Address | Up to 15 minutes of sign-in validity |
| `inbox_mail` | Inbox and address hashes | One hour |
| `wrong_codes` | Address hash | Until midnight UTC |
| KV `held:` | Inbox hash | Six hours after a denial |
| `feedback.reply_to` | Legacy address, written briefly in October 2026 | One year with the report |
| `blocklist` | Address or inbox | Until removed manually, survives account deletion |

Inbox-wide deletion applies to the inbox counts and hold. Other aliases
expire independently. A feedback note can itself contain user-entered
details. A failed hold deletion retries after 1.5 seconds, then logs
the failure and leaves the hold to expire.

[Idle cleanup](../../apps/api/src/ops/monitor.ts) removes anonymous
accounts unused for 60 days. At most nine slices of 500 run per
15-minute cron, oldest first, subject to time and call budgets.
Delete accounts with their dependent rows first, then clear their
Trip objects in groups of 20. Reversing this order could clear the
day of an account that returned in time. An interrupted run can leave
an object until midnight, but it finds no user to notify. See
[idle account tests](../../apps/api/test/idle-accounts.test.js).

## Operator access is separate

[Enrol or revoke a passkey](../operations/monitoring.md) on each host.
[Enrolment](../../apps/api/src/accounts/passkey.ts) checks `HEALTH_TOKEN`
before asking the browser for a credential. Require user verification
and expire signed challenges after five minutes. Cover changes with
[passkey tests](../../apps/api/test/passkey.test.js).
