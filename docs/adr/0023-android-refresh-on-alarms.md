# Schedule Android widget updates with alarms

Widgets and leave alerts must work without a running app. Doze can defer a
queued WorkManager job for hours. A periodic job could leave a departed
bus on screen for most of its interval.

One [refresh chain](../../apps/android/app/src/main/java/sh/rcn/terminus/widget/Refresher.kt)
serves widgets, alerts and the live notification. Keep it active without
a widget when either notification feature needs it.

| Event | Decision |
| --- | --- |
| `nextChangeAt` or `refreshAt` | Use an idle-safe alarm, at least 15 seconds after the last refresh. Allow 60 seconds without a server hint. Doze can stretch the gap to about nine minutes. |
| Alarm fires | Fetch `/api/me/next` within the broadcast. Queue extra boards and the offline day after releasing the lock. Offline, redraw and queue a network job. |
| Time or appearance changes | Redraw locally without waking the phone. Only alerts and the live notification need a waking refresh. |
| Failed fetch | Retry after 1, 2, 4, 8, then 15 minutes. Respect a longer 429 or 503 wait. |
| Missed alarm | An hourly fallback checks freshness and whether the next alarm is armed before fetching. |
| Restart or update | Rearm refreshes and the cached leave alert. |
| Clock change | Redraw and queue a refresh. |

## When the alarm may run late

Nearby shows minute counts only with exact alarms. Revoking permission
kills the process and cancels those alarms without a broadcast. An
inexact backup redraw restores clock times. A minute tick only redraws.
A departing bus or stale board can trigger a fetch.

Use the last location or none in background. A widget tap can start a
short foreground location service. Always-on location would ask too much
for an occasional trip.

## While a tab is visible

Poll Now and Nearby every 30 seconds, boards every 15, live map positions
every five and the line list every minute. Count down locally between
requests. Following every sliding leave-by in the foreground could fetch
every five seconds. [Feed limits](../operations/feed-limits.md)
