# Use Android’s platform HTTP engine

[Http.kt](../../apps/android/app/src/main/java/sh/rcn/terminus/Http.kt)
opens HTTP/2 connections with `HttpEngine` on Android 14+ and Android
12–13 with S extension 7. Fall back to `HttpURLConnection` when unavailable
or startup fails. Crash reporting stays independent of the engine.
MapLibre has its own client.

The platform engine shares a dedicated connection across parallel calls.
Bundling OkHttp would add roughly 161 KB, Cronet 3.5 MB. In ten emulator
runs at 150 ms round trip with TLS, Get started fell from 1,110 to 779 ms
and first run from 1,602 to 1,272 ms. At 20 ms both stayed within two frames.

## Preserve request behaviour

| Case | Decision |
| --- | --- |
| Redirect | Refuse it. An automatic redirect could forward a token or save body to another host. |
| No headers | Enforce the read timeout from connect. The engine can ignore connect and initial read timeouts. Keep the overall 20 s and fast 9 s deadlines. |
| Silent connection | Replace the engine after a status or body timeout. Wait for in-flight calls to finish before shutdown. Cancellation and caller deadlines leave it alone. |
| Network change | Translate platform errors for the existing retry logic. Retry GET once after 250 ms. Never repeat a save. |
| Identity | Keep the platform user agent and the app's certificate checks. |

On Android 37.1 the emulator dropped connecting requests on a network
change. Retries within 50 ms could also fail. This timing hasn't been
checked on a phone.

## HTTP/3 trial

Beta sets `BuildConfig.HTTP3` and hints that the host supports QUIC.
The hint matters because the engine forgets between launches. TCP opens
in parallel. With silent UDP the first request measured 507 vs 508 ms
at 150 ms RTT (eight runs), 99 vs 101 ms at 20 ms (ten runs).

When TCP also drops during connection, QUIC takes four seconds to fail.
A retried GET completed at 4.4 seconds. UDP failing midway without a
network change remains untested. Compare beta.1 and beta.2 on real
devices in [analytics](../operations/analytics.md#http3-against-http2).

**Keep Cloudflare 0-RTT off** and check the zone before extending this
trial. Early data can be replayed. `GET /api/me/next` can change a plan,
arrival state and alarms. `GET /api/me/day` can initialise the day's row.
Android exposes no switch to prevent early data. Enabling it would first
require the Worker to reject these early requests with 425.
