# What the bus feeds actually sent

The feeds change without notice. These are observations from captures and
bounded measurements, with dates where known. For the rules the Worker
applies today, read [Feeds](../internals/feeds.md). For evidence, start with
the [fixture inventory](../../apps/api/test/fixtures/README.md). Run the
reader tests against these files before considering another measurement.
The [limits](../operations/feed-limits.md) apply to probes too.

## Two views of COM3

On 27 August 2026 at about 19:55 Singapore time, the public proxy at
bus.hewliyang.com returned [this stop](../../apps/api/test/fixtures/stop-COM3.json).
Here and below the examples omit unrelated rows and fields.

```json
{
  "etas": {
    "timings": [
      {"name":"D2","arrivalTime":"3","nextArrivalTime":"15","busStopCode":"COM3-D2-S","arrivalTime_veh_plate":"PD1022U"},
      {"name":"D1","arrivalTime":"5","busStopCode":"COM3-D1-S","arrivalTime_capacity":88,"arrivalTime_ridership":0}
    ]
  }
}
```

Compare [raw ConnectX](../../apps/api/test/fixtures/connectx-ShuttleService-COM3.json)
at 00:34 on 28 August. The wrapper belongs to ConnectX. The current NUS
proxy carries the inner object as `data`. There is no complete capture of
that proxy's response in these stop fixtures.

```json
{
  "ShuttleServiceResult": {
    "TimeStamp":"2026-08-28T00:34:05+08:00",
    "name":"COM3",
    "shuttles":[{
      "name":"D2","busstopcode":"COM3-D2-S","arrivalTime":"401",
      "passengers":"-",
      "_etas":[{"eta":401,"eta_s":24055,"ts":"2026-08-28 07:15:00","plate":"PD726D","px":"-"}]
    }]
  }
}
```

The same bus can appear twice within a row. Seconds win over whole minutes
(24,055 versus 24,060). The large number is plausible after midnight.
`arrivalTime_ts` is unreliable as an absolute prediction. Several rows
give a time minutes in the past alongside a positive wait. A string `"0"`
means due, `"-"` means no value, and zero riders is distinct from no count.
The proxy often reports riders against capacity 88. A reading of 88/88
leaves no room to board. Other vehicles give neither number.

COM3 has **two D2 berths at the same stop**. Plate PD760D was a minute
from UHC and UHALL-OPP and eleven minutes from COM3-D2-E. It was finishing
the loop. A passenger at COM3 needs a departure such as COM3-D2-S, even
if the terminating bus comes first. Mid-route codes can be bare.

The graph has ending berths for A1 and A2 at KRB, D1 and D2 at COM3 and
P at KV. Only COM3 has this evidence in the stop captures. P starts at
bare KV, so requiring a starting suffix would lose a real departure.
A second terminus capture would help test the inference. Until then the
[answer engine](../internals/answers.md) marks unresolved directions.

## How old is an arrival?

On the weekday morning of 22 October 2026, the
[arrivals probe](../../apps/api/scripts/probes/probe_arrivals.py) sampled
COM3, UTown, KR MRT and PGP every five seconds for ten minutes. All the
services at a stop changed together every 35–40 seconds. In between, even
`eta_s` stayed fixed. The median reply age was 20 seconds, the oldest 55.

| Starting point for the countdown | Median movement of predicted arrival between updates |
| --- | ---: |
| Time we called | 32 s |
| Reply's `TimeStamp` | 3 s |

This is why the reader subtracts the lag before it caches a time. A bare
stamp is in Singapore time. A zoned one can look like
`2026-10-22T09:58:41+08:00`. Asking more often than the 15-second cache
allows would mostly buy the same reading.

A time can also stand still while its bus is elsewhere. On 19 October 2026
the feed held a D2 at about three minutes from PGP for many reads while the
bus was half a lap away. It came 25 to 30 minutes later.

## Guest access and changes of version

NUS retired NextBus on 29 May 2026. On 5 September uNivUS moved away
from direct ConnectX calls. The old `fms.connectx.com.sg/apiy/NUSETA`
path with `nextbus_token2` returned `{"result":false,"error":4}`.
The [redacted widget fixture](../../apps/api/test/fixtures/buswidget-init.json)
belongs to the retired flow.

The following exchange was confirmed on 28 September 2026 with uNivUS
2.59.2 (Android build 140). These are field names only. Never put
credential values in a capture, a log or a commit.

| Stage | Observed request | Observed response |
| --- | --- | --- |
| Guest session | POST to `myizaac2.nus.edu.sg/univus-public/mobile/get-access-token` with `X-HTD-API` and `X-APP-API`. Body fields `deviceid`, `ipaddr`, `version` | `code` of `"00000"` and `data` containing `token`, `userid`, `domain`, `username` |
| Stop | POST to `inetapps.nus.edu.sg/univus/api/bus-proxy/shuttle-service` with `x-api-key` and bearer authorisation. Body fields `token`, `userid`, `domain`, `deviceid`, `ipaddr`, `version`, `busstopname` | `code` of `"00000"` and `data` with `TimeStamp`, `name`, `shuttles` and `hints` |

The proxy accepted the guest token directly. It was an RS256 JWT for
24 hours, with `domain` PUBLIC, issuer HTD, the 16-hex device ID in
`jti` and the issued user ID in `aud`. There was no `expires_in`.
Each mint issued a new user ID even for the same device. On 1 November
2026 the earlier token still worked after a second mint for that device.

- The app sent its address (an emulator reported `10.0.2.15`). Omitting
  `ipaddr` gave the same "Invalid API KEY" response as a bad key. The
  Worker sends `127.0.0.1`.
- In a direct comparison, adding `X-Forwarded-Proto` gave HTTP 400
  "Contradictory scheme headers" twice in six requests, against zero in
  six without it. Workers strip the header on subrequests. A wrong path
  can return HTML with HTTP 200.
- On 3 November 2026 the auth host gave HTTP 400 for about an hour while
  existing tokens still worked. This is why renewal starts with hours to
  spare.
- HTTP 200 can carry `{"code":"10000","msg":"Invalid API KEY"}` or
  `10009`, "We have a new release of uNivUS". Either host can reject the
  version. Google Play included review versions before the app's own
  name. The useful fragment was `[[["2.59.2"]],[[[35]],[[[23,"6.0"]]]]]`,
  immediately before the SDK levels. Codes can skip builds. Version
  2.60.3 was 144.

## Positions and partial outages

The `active-bus` reply has `ActiveBusCount`, `TimeStamp` and `activebus`.
Each bus can give `vehplate`, `lat`, `lng`, `speed`, `direction` and
`loadInfo` with `occupancy`, `crowdLevel`, `capacity` and `ridership`.
Direction is clockwise from north, speed in km/h. A standing bus can
have speed zero. A pair of zero coordinates means no fix yet.

The [3 October 2026 trace](../../apps/api/test/fixtures/bus-trace.jsonl)
covers fifteen minutes of A1, A2, D1 and D2 with a frozen graph. The
[bus probe](../../apps/api/scripts/probes/probe_buses.py) found positions
move roughly every 15–20 seconds. The [map](../internals/map.md) shows
the stretch a bus is on because those readings cannot place it precisely.

On 9 December 2026 about a quarter of live-bus calls returned 503 across
services and hours. The response said `server: cloudflare` and "The
service is unavailable." A probe outside Cloudflare saw the same share.
The arrivals check kept passing. The stable recorder repeatedly opened
the then shared breaker, suppressing arrivals too. The beta had no
recorder and escaped that effect. This explains both the separate 5xx
breakers and the [monitor's](../operations/monitoring.md) count of
distinct minutes with failures between good checks.

## Route data and public buses

NUS `bus-stops` rows give `name` (code, e.g. COM3), `caption` (COM 3),
`ShortName` (e.g. Opp KR MRT), `latitude` and `longitude`. The scraper
keeps the short display name. On `pickup-point` the final `seq` can be
32767. Sort by it, never allocate that many stops. Some known route
codes have no pickup points. The proxy supplies no operating hours.

The 6 October 2026 DataMall captures at 17:28 cover YIH (16171) and UHC
(18329). UHC includes `Monitored: 0` buses with no position. These are
timetabled. Load codes `SEA`, `SDA` and `LSD` mean seats available,
standing available and limited standing. The gateway can serve a
maintenance page as HTML with HTTP 200. See the
[DataMall tests](../../apps/api/test/lta.test.js).

## Credit and use

[hewliyang/nus-nextbus-web](https://github.com/hewliyang/nus-nextbus-web)
provided the proxy behind the August stop fixtures and documented the
authentication fields in its example environment. NextBus NUS on iOS
also handles direction, journey times, venue search and the calendar.
NavUS explored shortest paths over a venue graph and a Telegram bot.

Use only the public guest service, never NUSNET credentials. Follow the
[NUS Acceptable Use Policy](https://nus.edu.sg/registrar/docs/info/registration-guides/aup-form.pdf).
Do not scan for endpoints, raise the request rate or add scheduled calls.
