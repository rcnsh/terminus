# Accounts, pairing and saved setup

Nobody signs in with an email address. An installation starts an
anonymous account of its own, and the devices joined to it share one
profile. [Decision 0041](../adr/0041-no-email-addresses.md)

[me.ts](../../apps/api/src/accounts/me.ts) handles requests.
[accounts.ts](../../apps/api/src/accounts/accounts.ts) holds the session
and profile writes and [devices.ts](../../apps/api/src/accounts/devices.ts)
the pairing, restoring and leaving. For request and response shapes
see [OpenAPI](https://terminus.run/docs).

## Ways in

```mermaid
flowchart TD
    A[First run of an app or browser] --> B[Anonymous user and session in D1]
    B --> H[Web cookie or device bearer token]
    S[Any device of an account] --> K[One-use pairing code]
    K --> J[Another device joins that account]
    J --> H
    P[Phone with a restore ticket in its backup] --> R[Restored phone joins as a new device]
    R --> H
```

A new account has a null email. Its response includes account
and profile data and the initial profile version `"0"`. The app can
start setup with no extra read. Anonymous creation has separate limits
of 60 per IP and 300 overall per minute, leaving room for many students
on one network. Workers rate-limit bindings count approximately within
each Cloudflare location.

### Spending a code exactly once

Guard every related D1 statement with the same live code. Consume the
pairing code in the batch that creates the session. Two simultaneous
redemptions must yield only one session, and so must two devices racing
for the last place. A failed batch leaves the code usable. Read the time after receiving the body: a request opened just
before expiry cannot hold a code open by sending its body slowly. See
[held requests](../../apps/api/test/held-expiry.test.js).

[afterwards.ts](../../apps/api/src/afterwards.ts) keeps work alive
across a client disconnect. An account deletion already requested
finishes, with its Trip object cleared, and so does retiring a replaced setup. See
[abandoned requests](../../apps/api/test/abandoned.test.js).

## Back from setup to the welcome screen

Back on the first step pauses anonymous setup on the phones and website.
Resuming reuses the account and answers, even if account creation was
still in progress when the rider went back.

Keep setup progress separate from the server’s onboarding decision.
Even saving a clock preference makes `/api/me` stop suggesting setup.

| Client | Restoring anonymous setup |
| --- | --- |
| [Android](../../apps/android/app/src/test/java/sh/rcn/terminus/phone/SetupPauseTest.kt) | Pause on a fresh launch unless a NUSMods share opened the app. Keep the step when the system restores the app. Resume on the saved step. |
| [iPhone](../../apps/ios/Tests/SetupTests.swift) | Pause on every cold launch. Resume on the saved step, which is cleared for another account. The app saves the step itself because `@SceneStorage` can't tell a swipe-away from a system close (FB9855914). |
| [Web](../../apps/web/test/web-start.test.js) | Reload restores active or paused status only for the same session. Another tab can change the cookie. |

A [creation limit](#ways-in) must still allow pairing.

## Pairing and ownership

A pairing code is valid once for ten minutes. Any device can make one,
a browser included, and any device can redeem one. A new code replaces the
account's previous code, and a code goes with the device that made it.
Delete only that user's old codes on issuance and recheck the session in
the write. The cron handles expired codes for everyone else. Because any
live code could match, checking and redeeming share a per-IP limit and a
60-per-minute overall limit per location. Trading a restore ticket is held
to the same two.

`POST /api/pair/check` names the device that made a code before the
rider joins it, and says when the asker is already on that account.
Pairing merges nothing: the joining device takes the account's profile.

An account has at most five devices, browsers included, all with equal
powers: make a code, remove any other device, delete everything. A sixth
gets 409. An expired session takes no place and is not listed.

A session made by a code or a ticket is `unused` until its first request,
because the reply that carried its key may have been lost. It holds a place
among the five, so that a race for the last one has one winner. On a full
setup, a new pairing or restore can reclaim the oldest unused place after
a minute. Unused sessions do not appear in Devices or keep the setup alive.
The daily sweep removes any more than a day old. Before switching setups,
an app checks that `/api/pair` returned `activate: true`, saves the new
token separately and calls `GET /api/me?activate=1`.
This changes `unused` from 1 to 2. Its place cannot be reclaimed, even
if the app quits before its next request. It appears in Devices at the
first ordinary request or after one minute, so it can still be removed.
The first regular request changes the value to 0. Only then can the last
other device unpair. If the switch fails the app keeps its original token
and releases the new one with `POST /api/auth/logout?discard=1`. This
can clear the last abandoned installation only before its first ordinary
request. A plain logout always protects the last installed device.

A watch is a companion of the iPhone that paired it. Only a watch client
(`ios-watch/<version>`) redeems as one, and only a code an iPhone made.
Any other code is told to it as wrong or expired. `sessions.phone` holds the
iPhone's session, so a watch ends with it, however it ends. A watch takes no
place among the five, cannot manage the account, and does not keep it from
expiring. An account can have five watches as well. See
[pairing](../../apps/api/test/pairing.test.js) and
[account access](../../apps/api/test/account-holds.test.js) tests.

### Leaving

`POST /api/auth/logout` unpairs the device that asks. If no other active
device remains, it returns 409 and keeps the session. Deletion requires
`DELETE /api/me` or an explicit replacement.
A device cannot remove itself from the list, so nothing is deleted by an
action that sounds smaller. See
[leaving](../../apps/api/test/unpairing.test.js) tests.

A lost reply must not cost a device its setup. An app confirms its new
token works and saves it before retiring the old token with
`POST /api/auth/logout?replaced=1`. That deletes the old setup if no
other device uses it. The website serialises Start, pairing, unpairing
and deletion across tabs. Pairing holds the lock through the first request
with the new cookie and needs Web Locks support. The reply that
sets its new cookie takes the old one. So `POST /api/pair/web` records the
old session in `sessions.replaces`, and the server ends it at the first
request to an account route that arrives with the new cookie. Until then the
old cookie works. It is not renewed for a short while after a pairing, because
a slow reply would put it back over the new one. A page should still let its
other requests finish before it pairs. When a browser pairs again before it
uses a new cookie, every session it was given works until it uses one, which
ends the rest. Until then those on one account hold one place between them.

### Restoring a phone from a backup

A phone asks for a restore ticket and keeps it where its backup reaches,
unlike its session token. A phone restored from that backup trades the
ticket at `POST /api/restore` for a session and a ticket of its own. The old
phone keeps working. The ticket is stored as a hash on the session it was
given to. The restored phone’s first authenticated request consumes it
in the same batch that activates the new session. The original phone can
request a fresh ticket when `hasRestoreTicket` is false. Removing the
original session or replacing the ticket also cancels a pending restore.

Trading a ticket again removes a session made from it that was never used,
because its reply was lost. A client must therefore use its new token before
anything else trades the same ticket. See
[restore tests](../../apps/api/test/restore.test.js).

## Sessions and access

Session secrets are stored as hashes. A browser receives `__Host-tm_s`.
[onlyCookie](../../apps/api/src/cookies.ts) matches the exact name and
rejects conflicting duplicates. Only spaces and tabs before a name are
ignored. Broader Unicode trimming can confuse a different cookie with the
host-only one. Changes that use cookies check `Sec-Fetch-Site` when present.
A sibling site such as beta is a different origin. Older browsers without
that header rely on JSON content types for starting or joining an account
and an origin check for logout.

Accounts, devices and browser sessions all end after 150 days without
use, because an account has no other way back in. A browser's cookie is
renewed at most once a day by `GET /api/me` with `x-terminus-renew: 1`.
The browser requests renewal only while holding a shared Web Lock.
Without Web Locks, the website refuses Start and pairing and warns
existing riders to pair another device before the cookie expires.
[Pairing](#leaving) takes the same lock exclusively, so a delayed renewal
cannot overwrite the new cookie.
Device sessions use bearer tokens. `last_seen` normally changes at most
once an hour, or at once when the reported client changes. A request with
an API key counts as use of its account only while a device is still on it.
Otherwise nobody could reach the account to revoke the key.

A browser is listed by its make and system only, such as "Safari on Mac",
read from its User-Agent when its session is made.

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

Deleting an account deletes its row in `users` and, by cascade, every row
that belongs to it. Update the privacy pages and the list in the
[account access tests](../../apps/api/test/account-holds.test.js) when
adding a table. Expired rows can wait for the next
[sweep](../../apps/api/src/ops/sweeps.ts).

`users.email`, `users.email_added`, `sessions.joined` and
`sessions.paired` stay in the schema and nothing writes them.
A feedback note can itself contain user-entered details. A report can also
carry a contact line, kept in `feedback.reply_to`. It is shown on the
dashboard and in exports from the session that sent the report, never in
the alert email, analytics or logs. Removing the session clears the link.

[Idle cleanup](../../apps/api/src/ops/monitor.ts) removes anonymous
accounts unused for 150 days. At most nine slices of 500 run per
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
