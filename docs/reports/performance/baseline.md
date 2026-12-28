# Original baseline · 23 December 2026

[Results index](README.md) · [Method](method.md) · **[Use the corrected comparison for deltas](comparison.md)**

terminus 3.12.2 with only the timing marks and the harness added, taken on 23 December 2026 on one Mac
(18 threads, the VPN off, one runner at a time) against the dev stub through the link. Ten runs a cell; no run
was retaken for a stall. The tables are `node scripts/perf/report.mjs <results folder>`.

A path that opens a connection while another is sending reads too slow here: that day the link queued what the
first was sending behind the new one's handshake. [The comparison](comparison.md) takes 3.12.2 again on the link as it is now, and
compares with that.

## Live, for scale

What the stub can't show, read from the beta and production on the same day (Worker time from `Server-Timing` and
the `request` rows, median unless marked; one throwaway account, deleted after):

| What | ms |
| --- | --- |
| Production `GET /api/me/next`, a day of real requests (24) | 421, p95 1,219 |
| Beta `GET /api/me` | 91 |
| Beta `GET /api/me/profile` / `PUT` | 92 / 168 |
| Beta `GET /api/me/choices` | 135 |
| Beta `GET /api/campus` | 46 |
| Beta `GET /api/arrivals`, the feed asked | 332, p90 1,130 |
| Beta `GET /api/buses`, the feed asked | 499, p90 679 |
| One D1 statement from the beta's Worker (its database was in Hong Kong) | 46 |
| One KV read that has lapsed from the nearby copy | 170 to 190 |
| An isolate's first call to a Durable Object | about 200 |
| NUS's feed, one call | 62 to 90 |

## Through the link

Median / p90 in ms, then requests and kB per run.

The Mac's `P3b` and `P3b.nofix` end at today's list, not at the fresh card their rows name. Its fresh card is
`P3` and `P3.nofix`.

### wifi, cold

| Path | web | android | ios | mac | api |
| --- | --- | --- | --- | --- | --- |
| DELETE /api/me |  |  |  |  | 64 / 65 (1 req, 1.0 kB) |
| DELETE /api/me/push |  |  |  |  | 64 / 64 (1 req, 0.8 kB) |
| GET /api/arrivals?stop=PGP |  |  |  |  | 65 / 66 (1 req, 1.5 kB) |
| GET /api/auth/config |  |  |  |  | 63 / 65 (1 req, 0.8 kB) |
| GET /api/buses?svc=D2 |  |  |  |  | 64 / 65 (1 req, 1.5 kB) |
| GET /api/campus |  |  |  |  | 68 / 68 (1 req, 16.8 kB) |
| GET /api/health |  |  |  |  | 64 / 65 (1 req, 1.1 kB) |
| GET /api/line?svc=D2&stop=PGP |  |  |  |  | 64 / 65 (1 req, 1.7 kB) |
| GET /api/lines |  |  |  |  | 64 / 65 (1 req, 1.0 kB) |
| GET /api/me |  |  |  |  | 64 / 65 (1 req, 1.0 kB) |
| GET /api/me/choices |  |  |  |  | 64 / 65 (1 req, 0.9 kB) |
| GET /api/me/day |  |  |  |  | 64 / 66 (1 req, 1.4 kB) |
| GET /api/me/devices |  |  |  |  | 64 / 65 (1 req, 1.0 kB) |
| GET /api/me/export |  |  |  |  | 64 / 64 (1 req, 1.6 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 64 / 66 (1 req, 1.9 kB) |
| GET /api/me/next |  |  |  |  | 65 / 66 (1 req, 2.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 65 / 67 (1 req, 2.4 kB) |
| GET /api/me/next?place=mrt |  |  |  |  | 64 / 65 (1 req, 2.1 kB) |
| GET /api/me/notice |  |  |  |  | 63 / 65 (1 req, 0.9 kB) |
| GET /api/me/profile |  |  |  |  | 64 / 64 (1 req, 1.3 kB) |
| GET /api/me/push/key |  |  |  |  | 64 / 65 (1 req, 1.0 kB) |
| GET /api/me/stops?codes=PGP,UTOWN |  |  |  |  | 64 / 66 (1 req, 2.1 kB) |
| GET /api/next?from=PGP&to=UTOWN |  |  |  |  | 65 / 66 (1 req, 1.4 kB) |
| GET /api/status.json |  |  |  |  | 64 / 64 (1 req, 1.1 kB) |
| GET /api/stops/pairs |  |  |  |  | 64 / 65 (1 req, 2.6 kB) |
| GET /api/trip?from=PGP&to=UTOWN |  |  |  |  | 64 / 66 (1 req, 1.4 kB) |
| GET /map/style.json |  |  |  |  | 64 / 65 (1 req, 4.6 kB) |
| P1 fresh install to first card | 1758 / 1767 (94 req, 221.3 kB) | 552 / 592 (8 req, 25.8 kB) | 1150 / 1195 (11 req, 29.6 kB) | 319 / 400 (3 req, 3.1 kB) |  |
| P1.nofix fresh install to first card, no location fix | 3270 / 3275 (126.5 req, 244.1 kB) | 2026 / 2062 (9 req, 27.6 kB) | 2692 / 2832 (9 req, 27.1 kB) |  |  |
| P1.pair first run with a pairing code, to the first card |  |  |  | 327 / 338 (4.5 req, 4.6 kB) |  |
| P2 start without an email | 230 / 232 (28 req, 22.6 kB) | 250 / 291 (6 req, 23.3 kB) | 287 / 300 (8 req, 24.9 kB) | 72 / 75 (2 req, 1.2 kB) |  |
| P2.frame start without an email, first frame of the next screen |  | 59 / 60 (2 req, 2.6 kB) |  |  |  |
| P2.pair pairing code to the next screen |  |  |  | 70 / 74 (2 req, 1.3 kB) |  |
| P2.question start without an email, to the first question |  |  | 196 / 234 (5 req, 5.2 kB) |  |  |
| P3 relaunch to a card on screen | 208 / 212 (42 req, 190.7 kB) | 141 / 149 (3 req, 5.3 kB) | 278 / 292 (0 req, 0.0 kB) | 245 / 263 (3 req, 5.2 kB) |  |
| P3.fix relaunch to a card in the popover, location at once |  |  |  | 277 / 324 (4 req, 6.4 kB) |  |
| P3.nofix relaunch to a card in the popover, no location in 5 s |  |  |  | 10406 / 10518 (3 req, 5.3 kB) |  |
| P3.popover open the popover to a card |  |  |  | 65 / 71 (0 req, 0.0 kB) |  |
| P3.popover.fix open the popover to a card, location at once |  |  |  | 68 / 69 (0 req, 0.0 kB) |  |
| P3.popover.fresh open the popover to a fresh card |  |  |  | 133 / 140 (1 req, 2.4 kB) |  |
| P3.popover.fresh.fix open the popover to a fresh card, location at once |  |  |  | 135 / 143 (1 req, 2.4 kB) |  |
| P3.popover.fresh.nofix open the popover to a fresh card, no location in 5 s |  |  |  | 5250 / 5363 (1 req, 2.4 kB) |  |
| P3.popover.nofix open the popover to a card, no location in 5 s |  |  |  | 59 / 62 (0 req, 0.0 kB) |  |
| P3.process relaunch to a card on screen, from process start |  |  | 554 / 565 (0 req, 0.0 kB) |  |  |
| P3b relaunch to a fresh card | 208 / 212 (42 req, 190.9 kB) | 238 / 256 (3 req, 5.3 kB) | 393 / 399 (6 req, 8.4 kB) | 303 / 311 (4 req, 7.7 kB) |  |
| P3b.fix relaunch to today's list, location at once |  |  |  | 302 / 325 (4 req, 7.7 kB) |  |
| P3b.nofix relaunch to a fresh card, no location fix | 1721 / 1785 (72 req, 211.1 kB) | 1681 / 1702 (3 req, 5.3 kB) | 1869 / 1897 (7 req, 9.4 kB) | 10419 / 10518 (3 req, 5.3 kB) |  |
| P3b.process relaunch to a fresh card, from process start |  |  | 671 / 676 (6 req, 8.4 kB) |  |  |
| P3b.process.nofix relaunch to a fresh card, from process start, no location fix |  |  | 2152 / 2171 (7 req, 9.4 kB) |  |  |
| P4.nearby open Nearby | 183 / 183 (1 req, 1.3 kB) | 167 / 183 (1 req, 2.1 kB) | 162 / 184 (2 req, 3.3 kB) | 122 / 138 (1 req, 2.0 kB) |  |
| P4.nearby.nofix open Nearby, no location fix | 8148 / 8149 (0 req, 0.0 kB) | 1601 / 1615 (1 req, 2.1 kB) | 1703 / 1782 (2 req, 3.4 kB) |  |  |
| P4.now back to Now | 183 / 183 (2 req, 2.5 kB) |  | 50 / 63 (1 req, 2.4 kB) | 24 / 27 (0 req, 0.0 kB) |  |
| P4.now.nofix back to Now, no location fix | 182 / 183 (0 req, 0.0 kB) |  | 78 / 86 (0 req, 0.0 kB) |  |  |
| P4.settings open Settings | 182 / 183 (3 req, 23.2 kB) | 151 / 161 (4 req, 5.2 kB) | 123 / 130 (2 req, 2.5 kB) | 260 / 265 (4 req, 4.5 kB) |  |
| P4.stops open Stops | 216 / 217 (4 req, 18.3 kB) | 151 / 168 (1 req, 1.3 kB) | 147 / 152 (2 req, 2.5 kB) |  |  |
| P5 map first frame (route lines) | 446 / 462 (12 req, 1121.8 kB) | 206 / 240 (0 req, 0.0 kB) | 114 / 114 (1 req, 1.4 kB) | 315 / 319 (0 req, 0.0 kB) |  |
| P5.first first map ever on this phone, first frame |  | 186 / 216 (5 req, 501.9 kB) | 372 / 380 (6 req, 84.4 kB) | 191 / 195 (2 req, 21.5 kB) |  |
| P5b pick a service to its live buses | 83 / 218 (1 req, 0.9 kB) | 188 / 219 (1 req, 1.7 kB) | 207 / 435 (1 req, 1.6 kB) | 100 / 105 (1 req, 1.6 kB) |  |
| P5c map streets drawn | 1700 / 1708 (14 req, 3927.2 kB) | 258 / 283 (0 req, 0.0 kB) | 180 / 181 (1 req, 1.4 kB) | 341 / 349 (0 req, 0.0 kB) |  |
| P5c.first first map ever on this phone, streets drawn |  | 1249 / 1301 (10 req, 3835.7 kB) | 1413 / 1430 (8 req, 3557.3 kB) | 1429 / 1436 (8 req, 3572.4 kB) |  |
| P6 save a profile change | 499 / 500 (1 req, 1.3 kB) | 430 / 431 (1 req, 2.2 kB) | 460 / 465 (1 req, 2.1 kB) | 511 / 522 (2 req, 3.5 kB) |  |
| P6.shown a profile change shown |  |  | 42 / 44 (0 req, 0.0 kB) |  |  |
| P7 refresh alarm to the widget redrawn |  | 97 / 98 (1 req, 2.7 kB) | 355 / 363 (2 req, 3.5 kB) |  |  |
| P7.provider widget reload, the provider's own time |  |  | 96 / 98 (2 req, 3.5 kB) |  |  |
| P8 plan a trip to a favourite | 51 / 52 (2 req, 2.1 kB) | 57 / 59 (1 req, 2.3 kB) | 66 / 83 (1 req, 2.1 kB) | 110 / 116 (1 req, 2.1 kB) |  |
| P8.live switch the Live Activity on |  |  | 36 / 37 (0 req, 0.0 kB) |  |  |
| P10 landing page largest paint | 172 / 176 (24 req, 235.4 kB) |  |  |  |  |
| POST /api/auth/anon |  |  |  |  | 64 / 65 (1 req, 0.8 kB) |
| POST /api/auth/anon/web |  |  |  |  | 64 / 64 (1 req, 0.9 kB) |
| POST /api/auth/login |  |  |  |  | 64 / 66 (1 req, 0.9 kB) |
| POST /api/me/import |  |  |  |  | 65 / 65 (1 req, 1.6 kB) |
| POST /api/me/pair-code |  |  |  |  | 63 / 64 (1 req, 0.9 kB) |
| POST /api/me/push |  |  |  |  | 64 / 65 (1 req, 0.9 kB) |
| POST /api/me/signal |  |  |  |  | 66 / 67 (1 req, 1.6 kB) |
| POST /api/me/step |  |  |  |  | 65 / 67 (1 req, 2.4 kB) |
| POST /api/pair |  |  |  |  | 64 / 65 (1 req, 0.9 kB) |
| POST /api/pair/check |  |  |  |  | 64 / 65 (1 req, 0.9 kB) |
| PUT /api/me/profile |  |  |  |  | 65 / 66 (1 req, 2.0 kB) |
| start launch to the first frame, from didFinishLaunching |  |  | 278 / 292 (0 req, 0.0 kB) |  |  |
| start.cold process start to the menu bar text |  |  |  | 190 / 301 (2 req, 3.8 kB) |  |
| start.cold.fix process start to the menu bar text, location at once |  |  |  | 215 / 222 (3 req, 4.1 kB) |  |
| start.cold.nofix process start to the menu bar text, no location in 5 s |  |  |  | 5275 / 5437 (2 req, 3.8 kB) |  |
| start.cold.speed-profile cold start, speed-profile |  | 145 / 190 (3 req, 5.3 kB) |  |  |  |
| start.cold.verify cold start, verify |  | 165 / 195 (3 req, 5.3 kB) |  |  |  |
| start.process launch to the first frame, from process start |  |  | 554 / 565 (0 req, 0.0 kB) |  |  |

### wifi, warm

| Path | web | android | ios | mac | api |
| --- | --- | --- | --- | --- | --- |
| DELETE /api/me |  |  |  |  | 25 / 26 (1 req, 1.0 kB) |
| DELETE /api/me/push |  |  |  |  | 24 / 24 (1 req, 0.8 kB) |
| GET /api/arrivals?stop=PGP |  |  |  |  | 25 / 26 (1 req, 1.5 kB) |
| GET /api/auth/config |  |  |  |  | 24 / 25 (1 req, 0.8 kB) |
| GET /api/buses?svc=D2 |  |  |  |  | 24 / 25 (1 req, 1.5 kB) |
| GET /api/campus |  |  |  |  | 28 / 29 (1 req, 16.8 kB) |
| GET /api/health |  |  |  |  | 25 / 25 (1 req, 1.1 kB) |
| GET /api/line?svc=D2&stop=PGP |  |  |  |  | 25 / 25 (1 req, 1.7 kB) |
| GET /api/lines |  |  |  |  | 25 / 26 (1 req, 1.0 kB) |
| GET /api/me |  |  |  |  | 25 / 26 (1 req, 1.0 kB) |
| GET /api/me/choices |  |  |  |  | 24 / 25 (1 req, 0.9 kB) |
| GET /api/me/day |  |  |  |  | 25 / 26 (1 req, 1.4 kB) |
| GET /api/me/devices |  |  |  |  | 23 / 25 (1 req, 1.0 kB) |
| GET /api/me/export |  |  |  |  | 25 / 26 (1 req, 1.6 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 25 / 26 (1 req, 1.9 kB) |
| GET /api/me/next |  |  |  |  | 26 / 27 (1 req, 2.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 26 / 27 (1 req, 2.4 kB) |
| GET /api/me/next?place=mrt |  |  |  |  | 26 / 26 (1 req, 2.1 kB) |
| GET /api/me/notice |  |  |  |  | 23 / 26 (1 req, 0.9 kB) |
| GET /api/me/profile |  |  |  |  | 25 / 26 (1 req, 1.3 kB) |
| GET /api/me/push/key |  |  |  |  | 24 / 25 (1 req, 1.0 kB) |
| GET /api/me/stops?codes=PGP,UTOWN |  |  |  |  | 25 / 26 (1 req, 2.1 kB) |
| GET /api/next?from=PGP&to=UTOWN |  |  |  |  | 25 / 25 (1 req, 1.3 kB) |
| GET /api/status.json |  |  |  |  | 25 / 26 (1 req, 1.1 kB) |
| GET /api/stops/pairs |  |  |  |  | 24 / 25 (1 req, 2.6 kB) |
| GET /api/trip?from=PGP&to=UTOWN |  |  |  |  | 25 / 26 (1 req, 1.3 kB) |
| GET /map/style.json |  |  |  |  | 25 / 26 (1 req, 4.6 kB) |
| P1 fresh install to first card | 1642 / 1660 (124 req, 35.4 kB) | 244 / 251 (6 req, 8.0 kB) | 373 / 381 (10 req, 11.6 kB) |  |  |
| P1.nofix fresh install to first card, no location fix | 3143 / 3162 (121 req, 35.0 kB) | 1744 / 1761 (6 req, 8.7 kB) | 1893 / 1919 (7 req, 8.8 kB) |  |  |
| P2 start without an email | 215 / 222 (28 req, 7.2 kB) | 120 / 121 (5 req, 6.4 kB) | 93 / 98 (7 req, 7.0 kB) |  |  |
| P2.frame start without an email, first frame of the next screen |  | 53 / 55 (2 req, 1.7 kB) |  |  |  |
| P2.question start without an email, to the first question |  |  | 93 / 97 (7 req, 7.0 kB) |  |  |
| P3 relaunch to a card on screen | 157 / 160 (30 req, 11.7 kB) | 23 / 26 (1 req, 2.6 kB) | 60 / 68 (0 req, 0.0 kB) |  |  |
| P3.popover open the popover to a card |  |  |  | 26 / 28 (0 req, 0.0 kB) |  |
| P3.popover.fix open the popover to a card, location at once |  |  |  | 25 / 72 (0 req, 0.0 kB) |  |
| P3.popover.fresh open the popover to a fresh card |  |  |  | 54 / 59 (1 req, 2.4 kB) |  |
| P3.popover.fresh.fix open the popover to a fresh card, location at once |  |  |  | 57 / 97 (1 req, 2.4 kB) |  |
| P3.popover.fresh.nofix open the popover to a fresh card, no location in 5 s |  |  |  | 5161 / 5265 (1 req, 2.4 kB) |  |
| P3.popover.nofix open the popover to a card, no location in 5 s |  |  |  | 22 / 41 (0 req, 0.0 kB) |  |
| P3b relaunch to a fresh card | 191 / 192 (33 req, 14.5 kB) | 54 / 57 (1 req, 2.6 kB) | 358 / 361 (4 req, 5.8 kB) |  |  |
| P3b.nofix relaunch to a fresh card, no location fix | 1690 / 1692 (33 req, 14.7 kB) | 944 / 949 (1 req, 2.5 kB) | 1872 / 2206 (5 req, 6.8 kB) |  |  |
| P4.nearby open Nearby | 183 / 183 (1 req, 1.2 kB) | 150 / 152 (1 req, 2.1 kB) | 96 / 97 (1.5 req, 2.3 kB) | 29 / 33 (0.5 req, 0.2 kB) |  |
| P4.nearby.nofix open Nearby, no location fix | 8149 / 8149 (0 req, 0.0 kB) | 1577 / 1600 (1 req, 2.1 kB) | 103 / 780 (2 req, 3.8 kB) |  |  |
| P4.now back to Now | 182 / 183 (3 req, 2.8 kB) | 152 / 152 (1 req, 2.6 kB) | 64 / 67 (1 req, 2.4 kB) | 23 / 29 (0.5 req, 0.2 kB) |  |
| P4.now.fresh back to Now, a fresh card |  | 152 / 152 (1 req, 2.6 kB) |  |  |  |
| P4.now.fresh.nofix back to Now, a fresh card, no location fix |  | 1560 / 1566 (1 req, 2.5 kB) |  |  |  |
| P4.now.nofix back to Now, no location fix | 182 / 183 (0 req, 0.0 kB) | 161 / 186 (0 req, 0.0 kB) | 97 / 98 (0 req, 0.0 kB) |  |  |
| P4.settings open Settings | 183 / 183 (6 req, 1.4 kB) | 150 / 168 (4 req, 5.2 kB) | 63 / 63 (2 req, 2.5 kB) | 28 / 30 (0 req, 0.0 kB) |  |
| P4.stops open Stops | 183 / 184 (2 req, 0.9 kB) | 152 / 167 (0 req, 0.0 kB) | 96 / 97 (1 req, 1.4 kB) |  |  |
| P5 map first frame (route lines) | 414 / 417 (2 req, 0.6 kB) | 161 / 169 (0 req, 0.0 kB) | 47 / 48 (2 req, 1.5 kB) | 39 / 43 (0 req, 0.0 kB) |  |
| P5b pick a service to its live buses | 158 / 284 (1 req, 1.2 kB) | 159 / 199 (1 req, 1.6 kB) | 110 / 223 (1 req, 1.6 kB) | 50 / 52 (1 req, 1.5 kB) |  |
| P5c map streets drawn | 1010 / 1028 (2 req, 0.6 kB) | 234 / 290 (0 req, 0.0 kB) | 47 / 48 (2 req, 1.5 kB) | 39 / 43 (0 req, 0.0 kB) |  |
| P6 save a profile change | 499 / 499 (1 req, 1.4 kB) | 429 / 431 (1 req, 2.2 kB) | 454 / 464 (1 req, 2.1 kB) | 468 / 483 (2 req, 3.5 kB) |  |
| P6.shown a profile change shown |  |  | 43 / 47 (0 req, 0.0 kB) |  |  |
| P7 refresh alarm to the widget redrawn |  | 39 / 40 (1 req, 2.4 kB) | 54 / 56 (1 req, 2.4 kB) |  |  |
| P7.provider widget reload, the provider's own time |  |  | 35 / 36 (1 req, 2.4 kB) |  |  |
| P8 plan a trip to a favourite | 49 / 50 (2 req, 2.2 kB) | 51 / 52 (1 req, 2.3 kB) | 66 / 67 (1 req, 2.1 kB) | 34 / 41 (1 req, 2.0 kB) |  |
| P8.live switch the Live Activity on |  |  | 10 / 11 (0 req, 0.0 kB) |  |  |
| P10 landing page largest paint | 132 / 132 (19 req, 19.4 kB) |  |  |  |  |
| POST /api/auth/anon |  |  |  |  | 25 / 26 (1 req, 0.8 kB) |
| POST /api/auth/anon/web |  |  |  |  | 24 / 25 (1 req, 0.9 kB) |
| POST /api/auth/login |  |  |  |  | 26 / 26 (1 req, 0.9 kB) |
| POST /api/me/import |  |  |  |  | 25 / 26 (1 req, 1.6 kB) |
| POST /api/me/pair-code |  |  |  |  | 24 / 24 (1 req, 0.9 kB) |
| POST /api/me/push |  |  |  |  | 24 / 25 (1 req, 0.9 kB) |
| POST /api/me/signal |  |  |  |  | 25 / 27 (1 req, 1.6 kB) |
| POST /api/me/step |  |  |  |  | 26 / 27 (1 req, 2.4 kB) |
| POST /api/pair |  |  |  |  | 24 / 25 (1 req, 0.9 kB) |
| POST /api/pair/check |  |  |  |  | 24 / 25 (1 req, 0.9 kB) |
| PUT /api/me/profile |  |  |  |  | 25 / 26 (1 req, 2.0 kB) |
| start launch to the first frame, from didFinishLaunching |  |  | 59 / 68 (0 req, 0.0 kB) |  |  |
| start.warm.speed-profile warm start, speed-profile |  | 16 / 25 (1 req, 2.6 kB) |  |  |  |
| start.warm.verify warm start, verify |  | 23 / 26 (1 req, 2.6 kB) |  |  |  |

### slow4g, cold

| Path | web | android | ios | mac | api |
| --- | --- | --- | --- | --- | --- |
| DELETE /api/me |  |  |  |  | 459 / 460 (1 req, 1.0 kB) |
| DELETE /api/me/push |  |  |  |  | 459 / 460 (1 req, 0.8 kB) |
| GET /api/arrivals?stop=PGP |  |  |  |  | 461 / 462 (1 req, 1.5 kB) |
| GET /api/auth/config |  |  |  |  | 458 / 459 (1 req, 0.8 kB) |
| GET /api/buses?svc=D2 |  |  |  |  | 462 / 463 (1 req, 1.5 kB) |
| GET /api/campus |  |  |  |  | 539 / 540 (1 req, 16.8 kB) |
| GET /api/health |  |  |  |  | 459 / 460 (1 req, 1.1 kB) |
| GET /api/line?svc=D2&stop=PGP |  |  |  |  | 463 / 464 (1 req, 1.6 kB) |
| GET /api/lines |  |  |  |  | 460 / 462 (1 req, 1.1 kB) |
| GET /api/me |  |  |  |  | 460 / 461 (1 req, 1.0 kB) |
| GET /api/me/choices |  |  |  |  | 459 / 459 (1 req, 0.9 kB) |
| GET /api/me/day |  |  |  |  | 461 / 462 (1 req, 1.4 kB) |
| GET /api/me/devices |  |  |  |  | 459 / 460 (1 req, 1.0 kB) |
| GET /api/me/export |  |  |  |  | 463 / 464 (1 req, 1.7 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 464 / 465 (1 req, 1.9 kB) |
| GET /api/me/next |  |  |  |  | 467 / 469 (1 req, 2.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 468 / 469 (1 req, 2.4 kB) |
| GET /api/me/next?place=mrt |  |  |  |  | 465 / 466 (1 req, 2.1 kB) |
| GET /api/me/notice |  |  |  |  | 459 / 459 (1 req, 0.9 kB) |
| GET /api/me/profile |  |  |  |  | 461 / 463 (1 req, 1.3 kB) |
| GET /api/me/push/key |  |  |  |  | 459 / 460 (1 req, 1.0 kB) |
| GET /api/me/stops?codes=PGP,UTOWN |  |  |  |  | 465 / 466 (1 req, 2.1 kB) |
| GET /api/next?from=PGP&to=UTOWN |  |  |  |  | 461 / 462 (1 req, 1.4 kB) |
| GET /api/status.json |  |  |  |  | 459 / 460 (1 req, 1.1 kB) |
| GET /api/stops/pairs |  |  |  |  | 467 / 468 (1 req, 2.6 kB) |
| GET /api/trip?from=PGP&to=UTOWN |  |  |  |  | 461 / 463 (1 req, 1.4 kB) |
| GET /map/style.json |  |  |  |  | 477 / 478 (1 req, 4.6 kB) |
| P1 fresh install to first card | 4803 / 4814 (91 req, 220.2 kB) | 1522 / 1542 (7 req, 25.2 kB) | 2356 / 2439 (11 req, 29.6 kB) | 579 / 596 (2 req, 2.4 kB) |  |
| P1.nofix fresh install to first card, no location fix | 6281 / 6294 (119 req, 239.2 kB) | 2714 / 2741 (6 req, 24.2 kB) | 4028 / 4064 (9 req, 27.1 kB) |  |  |
| P1.pair first run with a pairing code, to the first card |  |  |  | 612 / 647 (2 req, 3.4 kB) |  |
| P2 start without an email | 960 / 974 (28 req, 22.7 kB) | 1110 / 1139 (6 req, 23.3 kB) | 1163 / 1300 (8 req, 24.9 kB) | 206 / 209 (1 req, 0.9 kB) |  |
| P2.frame start without an email, first frame of the next screen |  | 193 / 199 (1 req, 1.7 kB) |  |  |  |
| P2.pair pairing code to the next screen |  |  |  | 201 / 204 (1 req, 1.0 kB) |  |
| P2.question start without an email, to the first question |  |  | 747 / 1035 (2 req, 2.1 kB) |  |  |
| P3 relaunch to a card on screen | 1649 / 1658 (39 req, 189.7 kB) | 148 / 162 (0 req, 0.7 kB) | 276 / 291 (0 req, 0.0 kB) | 716 / 730 (4 req, 5.1 kB) |  |
| P3.fix relaunch to a card in the popover, location at once |  |  |  | 712 / 740 (4 req, 5.1 kB) |  |
| P3.nofix relaunch to a card in the popover, no location in 5 s |  |  |  | 10537 / 10665 (2 req, 3.8 kB) |  |
| P3.popover open the popover to a card |  |  |  | 63 / 99 (0 req, 0.0 kB) |  |
| P3.popover.fix open the popover to a card, location at once |  |  |  | 62 / 64 (0 req, 0.0 kB) |  |
| P3.popover.fresh open the popover to a fresh card |  |  |  | 530 / 573 (1 req, 2.4 kB) |  |
| P3.popover.fresh.fix open the popover to a fresh card, location at once |  |  |  | 532 / 538 (1 req, 2.4 kB) |  |
| P3.popover.fresh.nofix open the popover to a fresh card, no location in 5 s |  |  |  | 5567 / 5790 (1 req, 2.4 kB) |  |
| P3.popover.nofix open the popover to a card, no location in 5 s |  |  |  | 64 / 96 (0 req, 0.0 kB) |  |
| P3.process relaunch to a card on screen, from process start |  |  | 560 / 575 (0 req, 0.0 kB) |  |  |
| P3b relaunch to a fresh card | 1649 / 1658 (39 req, 189.7 kB) | 646 / 675 (2 req, 4.1 kB) | 807 / 821 (3 req, 4.6 kB) | 868 / 875 (5 req, 6.7 kB) |  |
| P3b.fix relaunch to today's list, location at once |  |  |  | 862 / 881 (5 req, 6.6 kB) |  |
| P3b.nofix relaunch to a fresh card, no location fix | 3137 / 3160 (67 req, 208.7 kB) | 1830 / 1851 (3 req, 5.2 kB) | 2018 / 2032 (6 req, 7.9 kB) | 10687 / 10815 (3 req, 5.3 kB) |  |
| P3b.process relaunch to a fresh card, from process start |  |  | 1090 / 1102 (3 req, 4.6 kB) |  |  |
| P3b.process.nofix relaunch to a fresh card, from process start, no location fix |  |  | 2294 / 2316 (6 req, 7.9 kB) |  |  |
| P4.nearby open Nearby | 301 / 302 (1 req, 1.2 kB) | 220 / 244 (1 req, 2.1 kB) | 315 / 343 (1 req, 1.9 kB) | 529 / 533 (1 req, 2.0 kB) |  |
| P4.nearby.nofix open Nearby, no location fix | 8148 / 8150 (0 req, 0.0 kB) | 1748 / 1749 (1 req, 2.1 kB) | 1853 / 1871 (1 req, 2.0 kB) |  |  |
| P4.now back to Now | 182 / 183 (0 req, 0.2 kB) |  | 57 / 73 (0 req, 0.0 kB) | 20 / 23 (0 req, 0.0 kB) |  |
| P4.now.nofix back to Now, no location fix | 182 / 183 (0 req, 0.0 kB) |  | 84 / 90 (0 req, 0.0 kB) |  |  |
| P4.settings open Settings | 416 / 416 (3 req, 23.0 kB) | 151 / 168 (2 req, 3.0 kB) | 124 / 129 (0 req, 0.0 kB) | 657 / 665 (3 req, 3.4 kB) |  |
| P4.stops open Stops | 550 / 565 (4 req, 18.3 kB) | 206 / 238 (1 req, 1.3 kB) | 289 / 302 (2 req, 2.5 kB) |  |  |
| P5 map first frame (route lines) | 2410 / 2427 (12 req, 403.9 kB) | 203 / 315 (0 req, 0.0 kB) | 113 / 114 (1 req, 0.0 kB) | 312 / 316 (0 req, 0.0 kB) |  |
| P5.first first map ever on this phone, first frame |  | 333 / 336 (3 req, 48.7 kB) | 780 / 797 (2 req, 6.1 kB) | 815 / 823 (2 req, 21.5 kB) |  |
| P5b pick a service to its live buses | 240 / 266 (1 req, 0.9 kB) | 357 / 370 (1 req, 1.7 kB) | 250 / 402 (1 req, 1.6 kB) | 493 / 504 (1 req, 1.6 kB) |  |
| P5c map streets drawn | 20727 / 20729 (14 req, 3927.4 kB) | 245 / 382 (0 req, 0.0 kB) | 180 / 180 (1 req, 1.4 kB) | 340 / 344 (0 req, 0.0 kB) |  |
| P5c.first first map ever on this phone, streets drawn |  | 19699 / 19716 (10 req, 3835.7 kB) | 19156 / 19165 (8 req, 3557.3 kB) | 19367 / 19379 (8 req, 3572.4 kB) |  |
| P6 save a profile change | 649 / 649 (1 req, 1.4 kB) | 575 / 576 (1 req, 2.2 kB) | 594 / 607 (1 req, 2.1 kB) | 1054 / 1068 (2 req, 3.5 kB) |  |
| P6.shown a profile change shown |  |  | 39 / 47 (0 req, 0.0 kB) |  |  |
| P7 refresh alarm to the widget redrawn |  | 499 / 501 (1 req, 2.7 kB) | 766 / 774 (2 req, 3.5 kB) |  |  |
| P7.provider widget reload, the provider's own time |  |  | 511 / 519 (2 req, 3.5 kB) |  |  |
| P8 plan a trip to a favourite | 199 / 199 (2 req, 2.2 kB) | 192 / 200 (1 req, 2.3 kB) | 216 / 233 (1 req, 2.1 kB) | 516 / 522 (1 req, 2.1 kB) |  |
| P8.live switch the Live Activity on |  |  | 36 / 39 (0 req, 0.0 kB) |  |  |
| P10 landing page largest paint | 1062 / 1072 (24 req, 235.3 kB) |  |  |  |  |
| POST /api/auth/anon |  |  |  |  | 458 / 459 (1 req, 0.8 kB) |
| POST /api/auth/anon/web |  |  |  |  | 459 / 459 (1 req, 0.9 kB) |
| POST /api/auth/login |  |  |  |  | 460 / 461 (1 req, 0.9 kB) |
| POST /api/me/import |  |  |  |  | 463 / 464 (1 req, 1.6 kB) |
| POST /api/me/pair-code |  |  |  |  | 459 / 459 (1 req, 0.9 kB) |
| POST /api/me/push |  |  |  |  | 459 / 459 (1 req, 0.9 kB) |
| POST /api/me/signal |  |  |  |  | 464 / 465 (1 req, 1.6 kB) |
| POST /api/me/step |  |  |  |  | 469 / 470 (1 req, 2.4 kB) |
| POST /api/pair |  |  |  |  | 460 / 461 (1 req, 0.9 kB) |
| POST /api/pair/check |  |  |  |  | 458 / 459 (1 req, 0.9 kB) |
| PUT /api/me/profile |  |  |  |  | 469 / 470 (1 req, 2.0 kB) |
| start launch to the first frame, from didFinishLaunching |  |  | 276 / 291 (0 req, 0.0 kB) |  |  |
| start.cold process start to the menu bar text |  |  |  | 600 / 603 (2 req, 3.8 kB) |  |
| start.cold.fix process start to the menu bar text, location at once |  |  |  | 622 / 627 (2 req, 3.8 kB) |  |
| start.cold.nofix process start to the menu bar text, no location in 5 s |  |  |  | 5474 / 5553 (2 req, 3.8 kB) |  |
| start.cold.speed-profile cold start, speed-profile |  | 145 / 171 (0 req, 0.7 kB) |  |  |  |
| start.cold.verify cold start, verify |  | 169 / 193 (0 req, 0.7 kB) |  |  |  |
| start.process launch to the first frame, from process start |  |  | 560 / 575 (0 req, 0.0 kB) |  |  |

### slow4g, warm

| Path | web | android | ios | mac | api |
| --- | --- | --- | --- | --- | --- |
| DELETE /api/me |  |  |  |  | 159 / 160 (1 req, 1.0 kB) |
| DELETE /api/me/push |  |  |  |  | 159 / 160 (1 req, 0.8 kB) |
| GET /api/arrivals?stop=PGP |  |  |  |  | 161 / 162 (1 req, 1.5 kB) |
| GET /api/auth/config |  |  |  |  | 158 / 159 (1 req, 0.8 kB) |
| GET /api/buses?svc=D2 |  |  |  |  | 161 / 162 (1 req, 1.5 kB) |
| GET /api/campus |  |  |  |  | 239 / 239 (1 req, 16.8 kB) |
| GET /api/health |  |  |  |  | 159 / 160 (1 req, 1.1 kB) |
| GET /api/line?svc=D2&stop=PGP |  |  |  |  | 163 / 163 (1 req, 1.7 kB) |
| GET /api/lines |  |  |  |  | 160 / 161 (1 req, 1.0 kB) |
| GET /api/me |  |  |  |  | 160 / 160 (1 req, 1.0 kB) |
| GET /api/me/choices |  |  |  |  | 159 / 160 (1 req, 0.9 kB) |
| GET /api/me/day |  |  |  |  | 161 / 162 (1 req, 1.4 kB) |
| GET /api/me/devices |  |  |  |  | 159 / 160 (1 req, 1.0 kB) |
| GET /api/me/export |  |  |  |  | 162 / 163 (1 req, 1.7 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 165 / 166 (1 req, 1.9 kB) |
| GET /api/me/next |  |  |  |  | 167 / 168 (1 req, 2.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 168 / 169 (1 req, 2.4 kB) |
| GET /api/me/next?place=mrt |  |  |  |  | 165 / 166 (1 req, 2.1 kB) |
| GET /api/me/notice |  |  |  |  | 158 / 160 (1 req, 0.9 kB) |
| GET /api/me/profile |  |  |  |  | 161 / 161 (1 req, 1.3 kB) |
| GET /api/me/push/key |  |  |  |  | 159 / 160 (1 req, 1.0 kB) |
| GET /api/me/stops?codes=PGP,UTOWN |  |  |  |  | 165 / 165 (1 req, 2.1 kB) |
| GET /api/next?from=PGP&to=UTOWN |  |  |  |  | 161 / 162 (1 req, 1.3 kB) |
| GET /api/status.json |  |  |  |  | 159 / 161 (1 req, 1.1 kB) |
| GET /api/stops/pairs |  |  |  |  | 167 / 168 (1 req, 2.6 kB) |
| GET /api/trip?from=PGP&to=UTOWN |  |  |  |  | 161 / 162 (1 req, 1.3 kB) |
| GET /map/style.json |  |  |  |  | 177 / 178 (1 req, 4.6 kB) |
| P1 fresh install to first card | 3520 / 3530 (118 req, 36.0 kB) | 808 / 835 (6 req, 8.0 kB) | 946 / 961 (9 req, 11.6 kB) |  |  |
| P1.nofix fresh install to first card, no location fix | 5021 / 5034 (116 req, 34.3 kB) | 2308 / 2333 (7 req, 9.8 kB) | 2461 / 2512 (7 req, 8.8 kB) |  |  |
| P2 start without an email | 875 / 878 (27 req, 6.0 kB) | 537 / 570 (5 req, 6.4 kB) | 383 / 402 (6 req, 7.0 kB) |  |  |
| P2.frame start without an email, first frame of the next screen |  | 186 / 187 (1 req, 1.7 kB) |  |  |  |
| P2.question start without an email, to the first question |  |  | 382 / 402 (6 req, 7.0 kB) |  |  |
| P3 relaunch to a card on screen | 721 / 724 (30 req, 11.8 kB) | 22 / 24 (1 req, 2.6 kB) | 66 / 73 (0 req, 0.0 kB) |  |  |
| P3.popover open the popover to a card |  |  |  | 22 / 29 (0 req, 0.0 kB) |  |
| P3.popover.fix open the popover to a card, location at once |  |  |  | 22 / 23 (0 req, 0.0 kB) |  |
| P3.popover.fresh open the popover to a fresh card |  |  |  | 194 / 202 (1 req, 2.4 kB) |  |
| P3.popover.fresh.fix open the popover to a fresh card, location at once |  |  |  | 192 / 195 (1 req, 2.4 kB) |  |
| P3.popover.fresh.nofix open the popover to a fresh card, no location in 5 s |  |  |  | 5341 / 5463 (1 req, 2.4 kB) |  |
| P3.popover.nofix open the popover to a card, no location in 5 s |  |  |  | 27 / 83 (0 req, 0.0 kB) |  |
| P3b relaunch to a fresh card | 888 / 906 (33 req, 14.5 kB) | 198 / 202 (1 req, 2.6 kB) | 502 / 506 (2 req, 3.4 kB) |  |  |
| P3b.nofix relaunch to a fresh card, no location fix | 2401 / 2408 (34 req, 14.9 kB) | 775 / 803 (1 req, 2.5 kB) | 2016 / 2038 (5 req, 6.8 kB) |  |  |
| P4.nearby open Nearby | 301 / 319 (1 req, 1.2 kB) | 151 / 167 (1 req, 2.1 kB) | 97 / 97 (0 req, 0.0 kB) | 22 / 24 (0 req, 0.0 kB) |  |
| P4.nearby.nofix open Nearby, no location fix | 8149 / 8150 (0 req, 0.0 kB) | 1721 / 1724 (1 req, 2.1 kB) | 772 / 797 (1 req, 1.4 kB) |  |  |
| P4.now back to Now | 182 / 183 (0 req, 0.2 kB) | 153 / 172 (1 req, 2.6 kB) | 64 / 64 (0 req, 0.0 kB) | 18 / 21 (0 req, 0.0 kB) |  |
| P4.now.fresh back to Now, a fresh card |  | 189 / 192 (1 req, 2.6 kB) |  |  |  |
| P4.now.fresh.nofix back to Now, a fresh card, no location fix |  | 1687 / 1698 (1 req, 2.5 kB) |  |  |  |
| P4.now.nofix back to Now, no location fix | 182 / 183 (0 req, 0.0 kB) | 153 / 185 (0 req, 0.0 kB) | 81 / 97 (0 req, 0.0 kB) |  |  |
| P4.settings open Settings | 303 / 304 (3 req, 1.1 kB) | 150 / 164 (3 req, 3.7 kB) | 47 / 63 (0 req, 0.0 kB) | 29 / 32 (0 req, 0.0 kB) |  |
| P4.stops open Stops | 317 / 317 (1 req, 0.4 kB) | 150 / 152 (0 req, 0.0 kB) | 96 / 97 (0 req, 0.0 kB) |  |  |
| P5 map first frame (route lines) | 423 / 432 (1 req, 0.2 kB) | 169 / 184 (0 req, 0.0 kB) | 47 / 48 (0 req, 0.0 kB) | 33 / 39 (0 req, 0.0 kB) |  |
| P5b pick a service to its live buses | 317 / 372 (1 req, 0.9 kB) | 267 / 304 (1 req, 1.6 kB) | 202 / 206 (1 req, 1.6 kB) | 188 / 199 (1 req, 1.5 kB) |  |
| P5c map streets drawn | 1022 / 1045 (1 req, 0.2 kB) | 243 / 285 (0 req, 0.0 kB) | 47 / 48 (0 req, 0.0 kB) | 33 / 38 (0 req, 0.0 kB) |  |
| P6 save a profile change | 649 / 650 (1 req, 1.4 kB) | 574 / 575 (1 req, 2.2 kB) | 588 / 600 (1 req, 2.1 kB) | 751 / 765 (2 req, 3.5 kB) |  |
| P6.shown a profile change shown |  |  | 43 / 49 (0 req, 0.0 kB) |  |  |
| P7 refresh alarm to the widget redrawn |  | 180 / 183 (1 req, 2.4 kB) | 198 / 200 (1 req, 2.4 kB) |  |  |
| P7.provider widget reload, the provider's own time |  |  | 178 / 180 (1 req, 2.4 kB) |  |  |
| P8 plan a trip to a favourite | 199 / 199 (2 req, 2.2 kB) | 185 / 186 (1 req, 2.3 kB) | 216 / 216 (1 req, 2.1 kB) | 16 / 18 (0 req, 0.0 kB) |  |
| P8.live switch the Live Activity on |  |  | 11 / 12 (0 req, 0.0 kB) |  |  |
| P10 landing page largest paint | 744 / 748 (19 req, 19.4 kB) |  |  |  |  |
| POST /api/auth/anon |  |  |  |  | 158 / 159 (1 req, 0.8 kB) |
| POST /api/auth/anon/web |  |  |  |  | 158 / 159 (1 req, 0.9 kB) |
| POST /api/auth/login |  |  |  |  | 159 / 161 (1 req, 0.9 kB) |
| POST /api/me/import |  |  |  |  | 164 / 164 (1 req, 1.6 kB) |
| POST /api/me/pair-code |  |  |  |  | 159 / 160 (1 req, 0.9 kB) |
| POST /api/me/push |  |  |  |  | 160 / 161 (1 req, 0.9 kB) |
| POST /api/me/signal |  |  |  |  | 164 / 165 (1 req, 1.6 kB) |
| POST /api/me/step |  |  |  |  | 168 / 169 (1 req, 2.4 kB) |
| POST /api/pair |  |  |  |  | 160 / 160 (1 req, 0.9 kB) |
| POST /api/pair/check |  |  |  |  | 158 / 159 (1 req, 0.9 kB) |
| PUT /api/me/profile |  |  |  |  | 169 / 170 (1 req, 2.0 kB) |
| start launch to the first frame, from didFinishLaunching |  |  | 66 / 73 (0 req, 0.0 kB) |  |  |
| start.warm.speed-profile warm start, speed-profile |  | 20 / 23 (1 req, 2.6 kB) |  |  |  |
| start.warm.verify warm start, verify |  | 22 / 24 (1 req, 2.6 kB) |  |  |  |

### none, cold

| Path | api |
| --- | --- |
| DELETE /api/me | 0.107 / 0.139 (1 req, 0.0 kB) |
| DELETE /api/me/push | 0.051 / 0.065 (1 req, 0.0 kB) |
| GET /api/arrivals?stop=PGP | 0.146 / 0.186 (1 req, 1.9 kB) |
| GET /api/auth/config | 0.015 / 0.016 (1 req, 0.0 kB) |
| GET /api/buses?svc=D2 | 0.177 / 0.231 (1 req, 1.9 kB) |
| GET /api/campus | 0.050 / 0.063 (1 req, 106.2 kB) |
| GET /api/health | 0.030 / 0.035 (1 req, 0.6 kB) |
| GET /api/line?svc=D2&stop=PGP | 0.301 / 0.366 (1 req, 2.2 kB) |
| GET /api/lines | 0.773 / 0.948 (1 req, 0.4 kB) |
| GET /api/me | 0.064 / 0.093 (1 req, 0.1 kB) |
| GET /api/me/choices | 0.058 / 0.069 (1 req, 0.0 kB) |
| GET /api/me/day | 0.149 / 0.197 (1 req, 0.9 kB) |
| GET /api/me/devices | 0.056 / 0.065 (1 req, 0.1 kB) |
| GET /api/me/export | 0.123 / 0.144 (1 req, 1.3 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 | 0.344 / 0.455 (1 req, 4.6 kB) |
| GET /api/me/next | 0.665 / 0.802 (1 req, 4.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 | 0.777 / 0.978 (1 req, 4.3 kB) |
| GET /api/me/next?place=mrt | 0.430 / 0.564 (1 req, 3.4 kB) |
| GET /api/me/notice | 0.055 / 0.072 (1 req, 0.0 kB) |
| GET /api/me/profile | 0.064 / 0.078 (1 req, 0.7 kB) |
| GET /api/me/push/key | 0.055 / 0.069 (1 req, 0.1 kB) |
| GET /api/me/stops?codes=PGP,UTOWN | 0.374 / 0.450 (1 req, 5.7 kB) |
| GET /api/next?from=PGP&to=UTOWN | 0.179 / 0.267 (1 req, 1.5 kB) |
| GET /api/status.json | 0.020 / 0.028 (1 req, 0.4 kB) |
| GET /api/stops/pairs | 0.054 / 0.065 (1 req, 7.8 kB) |
| GET /api/trip?from=PGP&to=UTOWN | 0.174 / 0.233 (1 req, 1.5 kB) |
| GET /map/style.json | 0.012 / 0.014 (1 req, 60.0 kB) |
| POST /api/auth/anon | 0.064 / 0.077 (1 req, 0.1 kB) |
| POST /api/auth/anon/web | 0.060 / 0.074 (1 req, 0.0 kB) |
| POST /api/auth/login | 0.606 / 0.811 (1 req, 0.1 kB) |
| POST /api/me/import | 0.119 / 0.156 (1 req, 1.0 kB) |
| POST /api/me/pair-code | 0.059 / 0.081 (1 req, 0.0 kB) |
| POST /api/me/push | 0.066 / 0.082 (1 req, 0.0 kB) |
| POST /api/me/signal | 0.766 / 0.977 (1 req, 1.2 kB) |
| POST /api/me/step | 0.738 / 0.898 (1 req, 4.3 kB) |
| POST /api/pair | 0.085 / 0.107 (1 req, 0.1 kB) |
| POST /api/pair/check | 0.030 / 0.035 (1 req, 0.1 kB) |
| PUT /api/me/profile | 0.087 / 0.107 (1 req, 0.7 kB) |

### none, warm

| Path | api |
| --- | --- |
| DELETE /api/me | 0.096 / 0.111 (1 req, 0.0 kB) |
| DELETE /api/me/push | 0.045 / 0.055 (1 req, 0.0 kB) |
| GET /api/arrivals?stop=PGP | 0.066 / 0.072 (1 req, 1.9 kB) |
| GET /api/auth/config | 0.013 / 0.014 (1 req, 0.0 kB) |
| GET /api/buses?svc=D2 | 0.050 / 0.060 (1 req, 1.9 kB) |
| GET /api/campus | 0.044 / 0.052 (1 req, 106.2 kB) |
| GET /api/health | 0.025 / 0.029 (1 req, 0.6 kB) |
| GET /api/line?svc=D2&stop=PGP | 0.091 / 0.098 (1 req, 2.2 kB) |
| GET /api/lines | 0.168 / 0.182 (1 req, 0.4 kB) |
| GET /api/me | 0.057 / 0.069 (1 req, 0.1 kB) |
| GET /api/me/choices | 0.050 / 0.056 (1 req, 0.0 kB) |
| GET /api/me/day | 0.115 / 0.127 (1 req, 0.9 kB) |
| GET /api/me/devices | 0.051 / 0.058 (1 req, 0.1 kB) |
| GET /api/me/export | 0.114 / 0.137 (1 req, 1.3 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 | 0.191 / 0.246 (1 req, 4.6 kB) |
| GET /api/me/next | 0.485 / 0.576 (1 req, 4.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 | 0.564 / 0.678 (1 req, 4.3 kB) |
| GET /api/me/next?place=mrt | 0.290 / 0.342 (1 req, 3.4 kB) |
| GET /api/me/notice | 0.046 / 0.053 (1 req, 0.0 kB) |
| GET /api/me/profile | 0.057 / 0.066 (1 req, 0.7 kB) |
| GET /api/me/push/key | 0.047 / 0.054 (1 req, 0.1 kB) |
| GET /api/me/stops?codes=PGP,UTOWN | 0.222 / 0.244 (1 req, 5.7 kB) |
| GET /api/next?from=PGP&to=UTOWN | 0.086 / 0.105 (1 req, 1.5 kB) |
| GET /api/status.json | 0.017 / 0.019 (1 req, 0.4 kB) |
| GET /api/stops/pairs | 0.047 / 0.053 (1 req, 7.8 kB) |
| GET /api/trip?from=PGP&to=UTOWN | 0.085 / 0.095 (1 req, 1.5 kB) |
| GET /map/style.json | 0.010 / 0.012 (1 req, 60.0 kB) |
| POST /api/auth/anon | 0.055 / 0.066 (1 req, 0.1 kB) |
| POST /api/auth/anon/web | 0.054 / 0.060 (1 req, 0.0 kB) |
| POST /api/auth/login | 0.560 / 0.677 (1 req, 0.1 kB) |
| POST /api/me/import | 0.104 / 0.125 (1 req, 1.0 kB) |
| POST /api/me/pair-code | 0.053 / 0.059 (1 req, 0.0 kB) |
| POST /api/me/push | 0.058 / 0.064 (1 req, 0.0 kB) |
| POST /api/me/signal | 0.576 / 0.658 (1 req, 1.2 kB) |
| POST /api/me/step | 0.551 / 0.640 (1 req, 4.3 kB) |
| POST /api/pair | 0.077 / 0.089 (1 req, 0.1 kB) |
| POST /api/pair/check | 0.026 / 0.030 (1 req, 0.1 kB) |
| PUT /api/me/profile | 0.077 / 0.101 (1 req, 0.7 kB) |
