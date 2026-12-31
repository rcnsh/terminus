# When a device gets a reminder

The same [trip](trips.md) drives the phone, Today and the reminder.
The card gives clients `remindAt` for local scheduling. The Worker
also wakes when the trip can change and sends updates to registered
sessions. These two mechanisms have different clocks. A stale card may
need refreshing on screen without any reason to wake every phone.

```mermaid
flowchart TD
    C[Morning cron or earlier watch requested by a card] --> A[Trip alarm]
    A --> B[Read audience, profile and preferences]
    B -->|No eligible device| S[Stop trip wakes]
    B -->|Eligible devices| P[Recompute card without a location]
    P --> R{Plan revision still current?}
    R -->|no| N[Schedule another wake]
    R -->|yes| D{Trip, phase or gone changed, or last push unsure?}
    D -->|no| L[Check Live Activity updates and pending starts]
    D -->|yes| U[Deliver to eligible sessions]
    T[Tap on a device] --> O[Exclude that session]
    O --> U
    U --> F[FCM]
    U --> W[Web Push]
    U --> I[APNs]
    L --> I
    F --> K[Record delivery result]
    W --> K
    I --> K
    K -->|Alarm path| N
```

## What starts a wake?

[armTrips](../../apps/api/src/ops/monitor.ts) runs in the ordinary
cron from 06:00 Singapore time. This covers someone who hasn't opened
the app today. It pages through users with push registrations, up to
400 new accounts at a time and 20 concurrent requests to Trip objects.
`trips:armed` keeps the date and progress. `trips:retry` keeps failed
accounts separately so a failure near the start cannot hold up everyone
after it. The cron asks objects to wake. It does not fetch each person's
bus times itself.

A card on a day with planned items can also request a watch. If one is
already pending, only an earlier time matters, even if earlier by seconds.
At that wake the Worker computes the next boundary afresh. Examples are
five minutes before leaving, the leave time, a bus taken to have left,
a change of buses and the end of a ride. A person already at class
may need no more phase changes before the planner moves to the next
trip. Use that planner boundary instead.

[Trip.alarm](../../apps/api/src/push/tripdo.ts) shares one alarm between
the trip wake, a possible retry of the D1 day copy and midnight cleanup.
A row retry alone must never ask for buses. Keep the minimum 30-second
interval for repeat trip wakes and all the [feed limits](../operations/feed-limits.md).
This is not a way to schedule regular feed refreshes.

## What changes on each wake?

[loadWake](../../apps/api/src/answer/rider.ts) reads the audience,
profile and trip preferences in one D1 batch. With no enabled channel
for those devices, stop. With no planned items left in the profile
for today, end any known activity and stop. Otherwise compute the
answer without a location, using the shared day and the
[timetable](timetable.md). Save plans through the object. With
`TRIP_ROWS` enabled, send their copy to D1 before waking phones.

Check the per-trip revisions again. If another device stepped to a
later bus during the lookup, discard the old notification and wake
again after 30 seconds. The device that made the change already got
the new card. A tap sends the other sessions an immediate update and
can mark that card as pushed, except for due and missed, which still
need the alarm's urgent delivery.

A tap can also land while the wake is sending, and the two messages may
then arrive in either order. If the rider's choices for the card changed
by the time its send ends, the wake records that it is `unsure` and wakes
again after 30 seconds. It never replaces the note of a newer card.

Compare the trip key, phase and `gone` flag with `pushed`. When
`unsure`, send the card again after a change of bus. After any other tap
send it only if it differs from the one that crossed. The first
idle card needs no alert. A changed departure line can matter even
while the rider stays in the same phase. If only the displayed content
changed, update the Live Activity without another ordinary alert.

The alarm records `waking` before work begins. If a wake throws,
retry after 30 seconds, doubling up to eight minutes. Preserve a new
earlier request or a clear that arrived while sending. Store a
successful delivery before later alarm work can fail and cause a
duplicate. Clear the alarm explicitly before deleting the object's
storage at midnight.

### What counts as sent?

[deliver](../../apps/api/src/push/push.ts) handles each session
separately. Acceptance by a provider says nothing about whether the
rider saw the message. A phase counts as pushed when any send succeeds
or none fails, including when a registration is gone. If all attempts
fail, it remains eligible on the next wake. A failed final send with no
trip left, or a failed activity end when no card remains, must raise
an error so it gets another wake.

A mixed result can therefore leave one phone behind. Don't resend to
the whole account to repair one device. Activity starts have a separate
retry path. Its behaviour is covered by
[delivery failures](../../apps/api/test/push-failures.test.js)
and [row-enabled tests](../../apps/api/test/push-rows-on.test.js).

## Which message goes where?

| Channel | Ordinary card change | Quiet cases |
| --- | --- | --- |
| Android | FCM data message with `kind: card` and phase. The app fetches its own card | Due and missed still use high priority so the live notification can start in the background. The app decides whether to display an alert, and keeps the live notification away for a trip the rider ended |
| Browser | Encrypted Web Push with kind, phase, urgency and the account's tag | Skip idle cards |
| iPhone | APNs alert with card wording, or an activity update | Background push when idle, alerts are off, or an activity already covers a non-urgent change |

Card messages expire after ten minutes. FCM, Web Push and APNs alerts
use the card collapse key or topic. APNs background pushes and Live
Activity messages have no collapse ID, and an activity update or end
expires after 15 minutes. The end of an activity for an earlier trip
is kept for 12 hours, the longest Apple shows one. A planned bus that
has left without evidence of boarding must never generate another urgent
"Leave now". The session token identifies the destination. Removing
access to a session also removes its registration. Treat push
credentials and subscription URLs as private data.

### Android and browsers

The Worker signs the Firebase service account assertion and caches
the OAuth token in KV for 50 minutes. An isolate reusing a token only
keeps it for its remaining safe lifetime. Each Firebase request has
five seconds. Drop an unregistered token or one that Firebase
specifically identifies as invalid. An unrelated 400 can mean the
message is wrong. Keep the registration and log the error code.

[webpush.ts](../../apps/api/src/push/webpush.ts) validates the HTTPS
subscription host against the supported providers, rejects credentials
and non-standard ports, and checks the browser's public key and auth
secret. Delivery uses VAPID and `aes128gcm`, refuses redirects and times
out after five seconds. A 404 or 410 retires the subscription. Check
[Web Push tests](../../apps/api/test/webpush.test.js) when adding a
browser provider. Don't relax the destination check to accept arbitrary
URLs.

### iPhone registrations

[apns.ts](../../apps/api/src/push/apns.ts) recognises three kinds of
token. A development build appends `:sandbox` to select Apple's sandbox.
The production and sandbox hosts reject one another's tokens. Treat
tokens as variable length. The parser accepts 32–255 bytes of hex.

| Prefix | Session column | Purpose |
| --- | --- | --- |
| `apns:` | `push_token` | Device alerts and background updates |
| `apnsstart:` | `start_token` | Start an activity remotely on iOS 17.2 or later |
| `apnsla:` | `live_token` | Update or end one running activity |

A session keeps the latest of each. A device token moving to a different
session clears the old session's activity registrations too. Registering
`live: false` forgets the start token. `activity: false` forgets the
current activity. Omitting a field from an older client must not mean
the person turned it off. `alerts` controls leave alerts independently.

Account language and clock choices win. Otherwise use the device's
`push_lang` and `push_h12`. A wake can prepare additional wordings
for the same moment and rider without saving another plan. When an
iPhone requests a 12-hour clock, the wake can start with that wording
and adapt it for other phones. This avoids alternating the saved
activity just because a different device registered last.

An alert uses the phase text, heading or title and the card's one-line
summary. The notification service extension can refresh it. Due and
missed can be time-sensitive and sound an alert. Focus behaviour
depends on the app entitlement. Passive alerts use priority 5.
Background messages carry `content-available`.

### The Live Activity

The server and phone share [expected states](../../fixtures/live-activity.json).
`liveActivityState` always supplies every key, with null for missing
values. Times are integer Unix seconds. A default Swift Date decoder
would count from 2001. The state includes the glance, service, stop,
alighting point, times, freshness, lateness and whether the bus has
gone. Review the fixture diff after intentional changes and run the
[APNs tests](../../apps/api/test/apns.test.js) and phone tests together.

1. From due until arrival, a phone with a start token and no running
   activity can get a start in its own language. That is usually at due,
   but a live bus can be earlier than the timetable said, and the first
   wake may then find the rider already on the way. Use `TripAttributes`,
   a trip identifier, the initial state and Apple's required alert. At
   due or missed it sounds if the phone's leave alerts and the trip's
   reminders are both on. Later it is silent. Send every phone's alert
   before any start: a refused start pauses sending to Apple, and no
   alert may wait on one.
   `input-push-token: 1` asks iOS 18 for the new update token.
2. Record sessions started or already running for this trip. Ending
   an activity on one phone must not bring it back at the next wake
   or prevent another phone starting. The phone also registers every trip
   it `ended`, since a rider can end one before any wake has seen it.
   With the next class at the same place, the first wake can find it
   arrived. An activity left from the trip before doesn't count as shown
   for it. If the rider goes back out, starts wait one wake, since the
   app that reported it may be starting its own.
   Each list replaces that phone's last one, so an empty list clears it.
   Retry failed starts alone at the trip's later wakes.
3. Deliver updates to the activity token with the live activity topic.
   Timestamps order them. Use priority 10 for the alarm's phase
   changes and 5 otherwise. The card supplies the stale date.
4. End on arrival or when the trip disappears, with dismissal ten
   minutes later. When the next trip isn't due yet, end the old one and
   dismiss it at once, so each trip gets its own activity and the phone
   knows which one was swiped away. End only an activity a wake has seen
   running for the old trip, since an open app can move to the next one
   first. Any other, or one on a phone without a start token, is updated
   to the next trip instead. Forget an accepted end's activity token.
   Check it still matches so a new activity survives a late response.

### Apple delivery failures

The [configuration guide](../operations/configuration.md) covers the
key, key ID, team and bundle topic. Missing settings disable delivery
while registrations can still be stored. Check the health fields
`pushIos`, `pushAndroid` and `pushWeb` before chasing a missing wake.

Reuse the APNs provider JWT for 50 minutes locally and in KV. For an
expired or invalid provider token, prefer a newer shared one, otherwise
sign again only after the 20-minute minimum and retry once. Repeated
refusal, 429, 5xx or a connection failure pauses Apple delivery in the
isolate for a minute, doubling to 15 minutes. Skip the remaining Apple
calls in that delivery. Each call has a five-second limit.

A 410, `BadDeviceToken` or `DeviceTokenNotForTopic` indicates a dead
registration. A device token takes its activity tokens with it.
An activity token can be cleared independently. Other 400 responses
should preserve the token and report Apple's reason.

APNs requires HTTP/2. Local workerd and stub tests cannot establish
that a deployed Worker negotiates it. The discussion in
[workerd #4841](https://github.com/cloudflare/workerd/issues/4841)
describes observed behaviour without a platform guarantee. A real delivery from beta to a development
build remains the end-to-end check.

## The semester reminder

[remindTerm](../../apps/api/src/ops/monitor.ts) is independent of
trip alarms. From 10:00 Singapore time in the seven days before an
ordinary semester, it looks for accounts with imported trips and no
timetable for that term or a later one. It respects the account
language. Android receives a bare `term` message and fetches the
notice. Other clients receive the words. The term topic expires
after two days.

The cron stores progress in `term:reminded` before sending, pairs
`term:retry` with the run and checks profiles again on retry. It budgets
for each device and leaves room for later cron work. An account where
every send failed can get up to eight attempts. See
[cron budget tests](../../apps/api/test/cron-calls.test.js) and
[push tests](../../apps/api/test/push.test.js).
