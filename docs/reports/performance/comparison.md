# Corrected comparison · 24 December 2026

[Results index](README.md) · [Method](method.md)

The `perf` branch against terminus 3.12.2, both taken on 24 December 2026 on the Mac the baseline used (the VPN
off, one runner at a time, a client's 3.12.2 run and then its new one back to back). Ten runs a cell, medians in
ms, and no run was retaken for a stall.

- **3.12.2 was taken again**, so the left-hand numbers are not the [baseline's tables](baseline.md). When those were
  taken, a new connection's handshake on the link held up the connections already sending, which it no longer
  does ([The link](method.md#the-link)), so a path that opens a connection while another is in use read slower than it was. The new
  3.12.2 runs are `2f1fb84ec` with that one fix (`9a08b93ac`) cherry-picked on top, driven by its own harness.
- **The new runs** are commit `71f3886af` for the API, the website, the Mac and Android and `93bdbc5a6` for the
  iPhone. Only the iPhone runner changed between the two.
- A cell with one number is a path only the new harness takes. Its "before" is the path beside it: `P3b` for
  `P3b.old` (on the Mac, `P3`), the Mac's `P3` for its `P3.fresh` (3.12.2's first card was a fresh one), and
  `P5c.first` (or the web's cold `P5c`) for `P5c.ahead`.
- The iPhone runs were taken twice. The first sitting ran beside another project's jobs, each using a whole
  core; these are the second, with the Mac quiet. Most rows agree within 5% between the sittings. The ones that
  don't are the paths that end within a frame or two of a tap, which moved by a frame (17 ms) in both versions,
  and the paths with two modes named under the iPhone's table.
- **The API through the stub is level:** of 228 results none moves by both 5% and 5 ms, because the stub's D1 and
  KV are in memory. What changed for the API is under "Live, after" below.

## Before and after

3.12.2 → `perf`.

### Web

| Path | | slow 4G | Wi-Fi |
| --- | --- | --- | --- |
| P1 fresh visit to first card | cold | 4,823 → 2,722 | 1,792 → 1,447 |
| P1 fresh visit to first card | warm | 3,573 → 1,908 | 1,694 → 1,361 |
| P1.nofix fresh visit to first card, no location fix | cold | 6,312 → 2,824 | 3,293 → 1,553 |
| P1.nofix fresh visit to first card, no location fix | warm | 5,062 → 2,004 | 3,189 → 1,452 |
| P2 start without an email | cold | 977 → 82 | 238 → 82 |
| P2 start without an email | warm | 887 → 82 | 236 → 82 |
| P3 relaunch to a card on screen | cold | 1,653 → 1,522 | 225 → 195 |
| P3 relaunch to a card on screen | warm | 727 → 40 | 166 → 36 |
| P3.old relaunch to a card on screen, the kept one 20 minutes old | cold | 40 | 40 |
| P3.old relaunch to a card on screen, the kept one 20 minutes old | warm | 38 | 35 |
| P3b relaunch to a fresh card | cold | 1,653 → 1,522 | 225 → 195 |
| P3b relaunch to a fresh card | warm | 908 → 555 | 203 → 122 |
| P3b.nofix relaunch to a fresh card, no location fix | cold | 3,151 → 1,525 | 1,733 → 261 |
| P3b.nofix relaunch to a fresh card, no location fix | warm | 2,409 → 555 | 1,711 → 172 |
| P3b.old relaunch to a fresh card, the kept one 20 minutes old | cold | 543 | 122 |
| P3b.old relaunch to a fresh card, the kept one 20 minutes old | warm | 541 | 121 |
| P4.nearby open Nearby | cold | 318 → 318 | 183 → 184 |
| P4.nearby open Nearby | warm | 318 → 317 | 183 → 183 |
| P4.nearby.nofix open Nearby, no location fix | cold | 8,149 → 1,917 | 8,148 → 1,785 |
| P4.nearby.nofix open Nearby, no location fix | warm | 8,149 → 1,917 | 8,148 → 1,784 |
| P4.now back to Now | cold | 182 → 182 | 183 → 182 |
| P4.now back to Now | warm | 182 → 182 | 182 → 182 |
| P4.now.nofix back to Now, no location fix | cold | 182 → 182 | 180 → 182 |
| P4.now.nofix back to Now, no location fix | warm | 182 → 182 | 182 → 182 |
| P4.settings open Settings | cold | 416 → 182 | 182 → 182 |
| P4.settings open Settings | warm | 305 → 182 | 182 → 182 |
| P4.stops open Stops | cold | 566 → 414 | 224 → 200 |
| P4.stops open Stops | warm | 316 → 182 | 191 → 182 |
| P5 map first frame (route lines) | cold | 2,445 → 2,360 | 438 → 444 |
| P5 map first frame (route lines) | warm | 422 → 408 | 406 → 405 |
| P5.ahead first map visit on Wi-Fi, ten seconds after a launch | cold | 640 | 445 |
| P5b pick a service to its live buses | cold | 282 → 284 | 115 → 258 |
| P5b pick a service to its live buses | warm | 330 → 292 | 184 → 169 |
| P5c map streets drawn | cold | 20,753 → 4,048 | 1,674 → 1,027 |
| P5c map streets drawn | warm | 974 → 971 | 938 → 948 |
| P5c.ahead the same, to the streets | cold | 1,872 | 1,045 |
| P6 save a profile change | cold | 649 → 265 | 499 → 99 |
| P6 save a profile change | warm | 649 → 265 | 499 → 99 |
| P8 plan a trip to a favourite | cold | 199 → 199 | 65 → 53 |
| P8 plan a trip to a favourite | warm | 199 → 199 | 50 → 50 |
| P10 landing page largest paint | cold | 1,060 → 792 | 178 → 136 |
| P10 landing page largest paint | warm | 758 → 744 | 138 → 138 |

- `P5b` on Wi-Fi has two modes, about 100 ms and about 260 ms, in both versions, and ten runs can land mostly in
  either. Thirty runs a side gave 114 → 116 cold and 98 → 98 warm: level.
- `P5.ahead` and `P5c.ahead` were taken cold only. The warm job stopped with "Cannot redefine property:
  connection", because the runner added its script to one browser context twice.

### Android

| Path | | slow 4G | Wi-Fi |
| --- | --- | --- | --- |
| P1 fresh install to first card | cold | 1,529 → 823 | 598 → 425 |
| P1 fresh install to first card | warm | 809 → 301 | 262 → 170 |
| P1.nofix fresh install to first card, no location fix | cold | 2,775 → 496 | 2,017 → 425 |
| P1.nofix fresh install to first card, no location fix | warm | 2,335 → 287 | 1,745 → 166 |
| P2 start without an email | cold | 1,092 → 38 | 242 → 30 |
| P2 start without an email | warm | 537 → 22 | 122 → 23 |
| P2.frame start without an email, first frame of the next screen | cold | 192 → 38 | 58 → 30 |
| P2.frame start without an email, first frame of the next screen | warm | 188 → 22 | 55 → 23 |
| P3 relaunch to a card on screen | cold | 195 → 153 | 198 → 164 |
| P3 relaunch to a card on screen | warm | 26 → 23 | 24 → 24 |
| P3.old relaunch to a card on screen, the kept one old | cold | 155 | 163 |
| P3b relaunch to a fresh card | cold | 695 → 531 | 290 → 199 |
| P3b relaunch to a fresh card | warm | 201 → 199 | 56 → 56 |
| P3b.nofix relaunch to a fresh card, no location fix | cold | 1,863 → 539 | 1,689 → 196 |
| P3b.nofix relaunch to a fresh card, no location fix | warm | 763 → 196 | 956 → 60 |
| P3b.old relaunch to a fresh card, the kept one old | cold | 549 | 214 |
| P4.nearby open Nearby | cold | 218 → 235 | 167 → 167 |
| P4.nearby open Nearby | warm | 152 → 152 | 149 → 159 |
| P4.nearby.nofix open Nearby, no location fix | cold | 1,749 → 1,753 | 1,607 → 1,616 |
| P4.nearby.nofix open Nearby, no location fix | warm | 1,723 → 1,722 | 1,572 → 1,587 |
| P4.now back to Now | warm | 161 → 169 | 153 → 170 |
| P4.now.fresh back to Now, a fresh card | warm | 188 → 189 | 153 → 171 |
| P4.now.fresh.nofix back to Now, a fresh card, no location fix | warm | 1,688 → 188 | 1,553 → 172 |
| P4.now.nofix back to Now, no location fix | warm | 169 → 174 | 153 → 172 |
| P4.settings open Settings | cold | 151 → 151 | 150 → 151 |
| P4.settings open Settings | warm | 150 → 150 | 150 → 151 |
| P4.stops open Stops | cold | 205 → 219 | 165 → 167 |
| P4.stops open Stops | warm | 149 → 152 | 151 → 150 |
| P5 map first frame (route lines) | cold | 216 → 236 | 228 → 242 |
| P5 map first frame (route lines) | warm | 186 → 202 | 167 → 190 |
| P5.ahead first map open, its files fetched ahead, first frame | cold | 292 | 313 |
| P5.first first map ever on this phone, first frame | cold | 365 → 370 | 218 → 218 |
| P5b pick a service to its live buses | cold | 341 → 366 | 226 → 241 |
| P5b pick a service to its live buses | warm | 276 → 293 | 173 → 177 |
| P5c map streets drawn | cold | 292 → 291 | 307 → 316 |
| P5c map streets drawn | warm | 283 → 315 | 268 → 295 |
| P5c.ahead first map open, its files fetched ahead, streets drawn | cold | 1,529 | 424 |
| P5c.first first map ever on this phone, streets drawn | cold | 19,713 → 18,349 | 1,300 → 1,215 |
| P6 save a profile change | cold | 575 → 202 | 431 → 53 |
| P6 save a profile change | warm | 574 → 202 | 430 → 52 |
| P7 refresh alarm to the widget redrawn | cold | 510 → 512 | 107 → 104 |
| P7 refresh alarm to the widget redrawn | warm | 188 → 188 | 45 → 41 |
| P8 plan a trip to a favourite | cold | 192 → 193 | 60 → 58 |
| P8 plan a trip to a favourite | warm | 186 → 185 | 52 → 53 |
| start.cold.speed-profile cold start, speed-profile | cold | 181 → 159 | 181 → 154 |
| start.cold.verify cold start, verify | cold | 225 → 189 | 250 → 191 |
| start.warm.speed-profile warm start, speed-profile | warm | 22 → 20 | 21 → 18 |
| start.warm.verify warm start, verify | warm | 26 → 23 | 24 → 24 |

- Nearby with no fix is no faster by design: it waits up to 1.5 s for a place either way, and shows the list's
  outline meanwhile.
- The map paths and "back to Now" on Wi-Fi read up to 14% slower. Two runs of one build differ by as much here:
  the emulator draws a frame every 17 ms and these paths end within a frame or two of the tap. Level.

### iPhone

| Path | | slow 4G | Wi-Fi |
| --- | --- | --- | --- |
| P1 fresh install to first card | cold | 2,467 → 1,074 | 1,143 → 994 |
| P1 fresh install to first card | warm | 934 → 392 | 368 → 294 |
| P1.nofix fresh install to first card, no location fix | cold | 3,789 → 1,051 | 2,687 → 967 |
| P1.nofix fresh install to first card, no location fix | warm | 2,482 → 394 | 1,872 → 287 |
| P2 start without an email | cold | 1,316 → 100 | 278 → 98 |
| P2 start without an email | warm | 382 → 45 | 89 → 46 |
| P2.question start without an email, to the first question | cold | 1,020 → 100 | 218 → 98 |
| P2.question start without an email, to the first question | warm | 382 → 45 | 89 → 45 |
| P3 relaunch to a card on screen, from didFinishLaunching | cold | 280 → 282 | 272 → 295 |
| P3 relaunch to a card on screen, from didFinishLaunching | warm | 66 → 70 | 68 → 77 |
| P3.old relaunch to a card on screen, the kept one 20 min old | cold | 255 | 260 |
| P3.process relaunch to a card on screen, from process start | cold | 553 → 553 | 550 → 569 |
| P3b relaunch to a fresh card, from didFinishLaunching | cold | 799 → 813 | 385 → 396 |
| P3b relaunch to a fresh card, from didFinishLaunching | warm | 499 → 247 | 355 → 103 |
| P3b.nofix relaunch to a fresh card, from didFinishLaunching, no location fix | cold | 2,019 → 804 | 1,867 → 396 |
| P3b.nofix relaunch to a fresh card, from didFinishLaunching, no location fix | warm | 2,028 → 247 | 1,873 → 103 |
| P3b.old relaunch to a fresh card, the kept one 20 min old | cold | 824 | 397 |
| P3b.process relaunch to a fresh card, from process start | cold | 1,072 → 1,086 | 658 → 670 |
| P3b.process.nofix relaunch to a fresh card, from process start, no location fix | cold | 2,294 → 1,079 | 2,141 → 672 |
| P4.nearby open Nearby | cold | 307 → 339 | 160 → 165 |
| P4.nearby open Nearby | warm | 96 → 96 | 96 → 96 |
| P4.nearby.nofix open Nearby, no location fix | cold | 1,865 → 1,894 | 1,727 → 1,751 |
| P4.nearby.nofix open Nearby, no location fix | warm | 105 → 96 | 113 → 96 |
| P4.now back to Now | cold | 58 → 58 | 53 → 54 |
| P4.now back to Now | warm | 64 → 64 | 65 → 69 |
| P4.now.nofix back to Now, no location fix | cold | 91 → 91 | 93 → 94 |
| P4.now.nofix back to Now, no location fix | warm | 97 → 393 | 97 → 706 |
| P4.settings open Settings | cold | 124 → 129 | 128 → 126 |
| P4.settings open Settings | warm | 63 → 63 | 63 → 63 |
| P4.stops open Stops | cold | 290 → 295 | 146 → 152 |
| P4.stops open Stops | warm | 96 → 96 | 96 → 96 |
| P5 map first frame (route lines) | cold | 113 → 122 | 113 → 130 |
| P5 map first frame (route lines) | warm | 47 → 47 | 47 → 47 |
| P5.ahead map first frame, its file fetched ahead | cold | 222 | 130 |
| P5.first map first frame, first ever | cold | 780 → 479 | 271 → 347 |
| P5b pick a service to its live buses | cold | 249 → 250 | 206 → 191 |
| P5b pick a service to its live buses | warm | 202 → 202 | 68 → 79 |
| P5c map streets drawn | cold | 180 → 180 | 180 → 180 |
| P5c map streets drawn | warm | 47 → 47 | 48 → 47 |
| P5c.ahead map streets drawn, its file fetched ahead | cold | 1,680 | 622 |
| P5c.first map streets drawn, first ever | cold | 19,164 → 18,856 | 1,397 → 1,364 |
| P6 save a profile change | cold | 594 → 230 | 457 → 62 |
| P6 save a profile change | warm | 590 → 226 | 463 → 59 |
| P6.shown a profile change shown | cold | 44 → 47 | 42 → 43 |
| P6.shown a profile change shown | warm | 43 → 34 | 42 → 42 |
| P7 widget reload, asked to ready | cold | 767 → 769 | 347 → 353 |
| P7 widget reload, asked to ready | warm | 198 → 201 | 54 → 60 |
| P7.provider widget reload, the provider's own time | cold | 513 → 517 | 97 → 99 |
| P7.provider widget reload, the provider's own time | warm | 178 → 181 | 35 → 38 |
| P8 plan a trip to a favourite | cold | 216 → 233 | 66 → 83 |
| P8 plan a trip to a favourite | warm | 216 → 216 | 66 → 82 |
| P8.live switch the Live Activity on | cold | 38 → 36 | 36 → 36 |
| P8.live switch the Live Activity on | warm | 11 → 12 | 10 → 12 |
| start launch to the first frame, from didFinishLaunching | cold | 280 → 281 | 271 → 295 |
| start launch to the first frame, from didFinishLaunching | warm | 66 → 70 | 68 → 76 |
| start.process launch to the first frame, from process start | cold | 553 → 553 | 550 → 569 |

- `P3b.known` has no number. The simulator forgets its last place once its location is cleared, so the runner
  never found the app holding one. A unit test covers that launch.
- `P5.first` has two modes in both versions: the first frame comes before three of the map's files arrive
  (about 165 ms in 3.12.2, 130 ms now) or after them (about 380 ms and 340 ms). Ten runs land mostly in one or
  the other by chance, so compare the modes, not the medians.
- 3.12.2's `P2` on slow 4G has two modes, about 1.0 s and 1.3 s, by whether one more request lands before the
  next screen: its median was 993, 1,163 and 1,316 ms in three sittings, and `P1` moved with it (2,157 to
  2,467). The new `P2` waits for no request, so it has one.
- `P5c.ahead` on Wi-Fi read 846 ms in the first sitting and 622 in this one.
- A cold launch's first frame is 24 ms later on Wi-Fi (19 in the first sitting) and level on slow 4G. The first
  frame of a return is 4 to 8 ms later, and the fresh card after it about 250 ms sooner.
- `P5` cold and `P8` on Wi-Fi read one frame later. The same build read `P8` warm at 66 ms in the first sitting
  and 82 in this one, so that is the frame it lands on, not the app.
- `P4.now.nofix` warm is not the same wait in the two versions. 3.12.2's mark ended at the card it had kept, and
  it asked for no new one within 1.6 s. The new mark ends at the fresh card, which follows the app's try for a
  place (up to 1.5 s; the simulator says it has none after about 0.7 s).
- Settings, and the widget path taken with Settings open, count more requests in their window: the same four
  requests, now sent together, so more of them land before the mark. The link's logs show the same totals.

### Mac

| Path | | slow 4G | Wi-Fi |
| --- | --- | --- | --- |
| P1 first run without an email, to the first card | cold | 606 → 644 | 331 → 336 |
| P1.pair first run with a pairing code, to the first card | cold | 643 → 646 | 367 → 362 |
| P2 start without an email to the next screen | cold | 222 → 35 | 77 → 33 |
| P2.pair pairing code to the next screen | cold | 221 → 217 | 78 → 75 |
| P3 relaunch to a card in the popover | cold | 742 → 266 | 251 → 272 |
| P3.fix relaunch to a card in the popover, location at once | cold | 739 → 270 | 314 → 263 |
| P3.fresh relaunch to a fresh card | cold | 609 | 272 |
| P3.fresh.fix relaunch to a fresh card, location at once | cold | 613 | 263 |
| P3.fresh.nofix relaunch to a fresh card, no location in 5 s | cold | 627 | 270 |
| P3.nofix relaunch to a card in the popover, no location in 5 s | cold | 10,637 → 267 | 10,454 → 270 |
| P3.old.fix relaunch to the old card, 20 minutes old, location at once | cold | 245 | 273 |
| P3.popover open the popover to a card | cold | 65 → 60 | 66 → 64 |
| P3.popover open the popover to a card | warm | 37 → 29 | 34 → 32 |
| P3.popover.fix open the popover to a card, location at once | cold | 43 → 72 | 64 → 64 |
| P3.popover.fix open the popover to a card, location at once | warm | 31 → 31 | 23 → 29 |
| P3.popover.fresh open the popover to a fresh card | cold | 543 → 135 | 138 → 139 |
| P3.popover.fresh open the popover to a fresh card | warm | 213 → 208 | 59 → 63 |
| P3.popover.fresh.fix open the popover to a fresh card, location at once | cold | 524 → 130 | 131 → 139 |
| P3.popover.fresh.fix open the popover to a fresh card, location at once | warm | 201 → 209 | 53 → 62 |
| P3.popover.fresh.nofix open the popover to a fresh card, no location in 5 s | cold | 5,682 → 123 | 5,189 → 140 |
| P3.popover.fresh.nofix open the popover to a fresh card, no location in 5 s | warm | 5,249 → 202 | 5,237 → 64 |
| P3.popover.nofix open the popover to a card, no location in 5 s | cold | 61 → 63 | 64 → 73 |
| P3.popover.nofix open the popover to a card, no location in 5 s | warm | 26 → 31 | 35 → 30 |
| P3b relaunch to today's list | cold | 894 → 266 | 309 → 272 |
| P3b.fix relaunch to today's list, location at once | cold | 890 → 270 | 316 → 263 |
| P3b.nofix relaunch to today's list, no location in 5 s | cold | 10,787 → 267 | 10,454 → 273 |
| P3b.old.fix relaunch to a fresh card, the kept one 20 minutes old, location at once | cold | 627 | 273 |
| P4.nearby open Nearby | cold | 550 → 527 | 150 → 136 |
| P4.nearby open Nearby | warm | 41 → 28 | 33 → 28 |
| P4.nearby.fix open Nearby, location at once | cold | 540 | 143 |
| P4.nearby.nofix open Nearby, no location in 5 s | cold | 2,045 | 1,696 |
| P4.now back to Next | cold | 29 → 25 | 30 → 31 |
| P4.now back to Next | warm | 30 → 23 | 31 → 32 |
| P4.settings open Settings | cold | 665 → 657 | 271 → 257 |
| P4.settings open Settings | warm | 36 → 29 | 35 → 32 |
| P5 map first frame (route lines) | cold | 319 → 319 | 321 → 314 |
| P5 map first frame (route lines) | warm | 41 → 69 | 39 → 67 |
| P5.ahead first map ever, its files fetched ahead, first frame | cold | 320 | 314 |
| P5.first first map ever, first frame | cold | 834 → 583 | 203 → 173 |
| P5b pick a service to its live buses | cold | 507 → 508 | 106 → 105 |
| P5b pick a service to its live buses | warm | 195 → 199 | 54 → 55 |
| P5c map streets drawn | cold | 345 → 346 | 348 → 340 |
| P5c map streets drawn | warm | 41 → 87 | 39 → 84 |
| P5c.ahead first map ever, its files fetched ahead, streets drawn | cold | 1,514 | 405 |
| P5c.first first map ever, streets drawn | cold | 19,389 → 19,169 | 1,458 → 1,426 |
| P6 save a profile change | cold | 1,066 → 510 | 525 → 101 |
| P6 save a profile change | warm | 763 → 209 | 481 → 62 |
| P8 plan a trip to a favourite | cold | 526 → 513 | 126 → 118 |
| P8 plan a trip to a favourite | warm | 30 → 26 | 31 → 35 |
| start.cold process start to the menu bar text | cold | 612 → 154 | 209 → 159 |
| start.cold.fix process start to the menu bar text, location at once | cold | 644 → 163 | 224 → 162 |
| start.cold.nofix process start to the menu bar text, no location in 5 s | cold | 5,402 → 158 | 5,278 → 159 |

- `P5` and `P5c` warm were 40 ms in 3.12.2 because a reopened map window was frozen: it showed its last picture
  and drew nothing. It now gets a new map, which is the 67 to 87 ms.
- `P3` is now the kept card, drawn without waiting for the network, so it takes about 270 ms on either link:
  476 ms sooner on slow 4G and 21 ms later on Wi-Fi.
- The popover rows under 100 ms move by a few ms either way, inside their own spread (compare the p90s below),
  except `P3.popover.fix` cold on slow 4G (43 → 72).

## Live, after

Read from the beta on 24 December 2026, the way [Live, for scale](baseline.md#live-for-scale) was (Worker time, median and p95 of 21 calls a
route; four throwaway accounts, deleted after). The beta's database moved from Hong Kong to Singapore on
23 December, which production's already was: the middle column is 3.12.2's code after that move, so only the
step from the middle column to the last is the code's, and only that step is a forecast for production.

| Route | 23 Dec | Database moved | Now | Now, p95 |
| --- | --- | --- | --- | --- |
| `GET /api/me` | 91 | 24 | 9 | 12 |
| `GET /api/me/profile` | 92 | 24 | 9 | 13 |
| `PUT /api/me/profile` | 168 | 32 | 18 | 34 |
| `GET /api/me/choices` | 135 | 34 | 13 | 19 |
| `GET /api/me/day` | 53 | 19 | 16 | 37 |
| `GET /api/me/next`, no timetable | 49 | 12 | 10 | 18 |
| `GET /api/me/next?to=PGP` | 56 | 19 | 7 | 16 |
| `GET /api/campus` | 46 | 12 | 11 | 16 |
| `GET /api/stops/pairs` | 46 | 9 | 8 | 14 |

- `POST /api/auth/anon` took 15 ms (p95 26) over the beta's 43 calls that day, from its `request` rows.
- `GET /api/me` called every six and a half minutes took 167 ms the first time, before the two-minute refresh
  had run, and 6 to 23 ms the eight times after.
- The KV copies in D1 and the Trip object's rows are switched on for the beta and off for production
  (ADRs 0032 and 0036), so production gets their part only when they are switched on there.
- Not read live: Nearby, which asks the feed, and `/api/me/next` at production's mix of timetables. The beta's
  cards are mostly for accounts with no timetable (p50 11 ms, p95 705 over 117 that day), so production's p95
  of 1,219 ms has no measured "after" yet.

## Through the link, after

Median / p90 in ms, then requests and kB per run.

The Mac's `P3b` and `P3b.nofix` end at today's list, not at the fresh card their rows name. Its fresh card is
`P3.fresh` and `P3.fresh.nofix`.

### wifi, cold

| Path | web | android | ios | mac | api |
| --- | --- | --- | --- | --- | --- |
| DELETE /api/me |  |  |  |  | 65 / 66 (1 req, 1.0 kB) |
| DELETE /api/me/push |  |  |  |  | 66 / 67 (1 req, 0.8 kB) |
| GET /api/arrivals?stop=PGP |  |  |  |  | 67 / 68 (1 req, 1.5 kB) |
| GET /api/auth/config |  |  |  |  | 65 / 66 (1 req, 0.8 kB) |
| GET /api/buses?svc=D2 |  |  |  |  | 67 / 69 (1 req, 1.5 kB) |
| GET /api/campus |  |  |  |  | 69 / 70 (1 req, 16.8 kB) |
| GET /api/health |  |  |  |  | 67 / 68 (1 req, 1.1 kB) |
| GET /api/line?svc=D2&stop=PGP |  |  |  |  | 68 / 70 (1 req, 1.6 kB) |
| GET /api/lines |  |  |  |  | 66 / 69 (1 req, 1.0 kB) |
| GET /api/me |  |  |  |  | 66 / 67 (1 req, 1.0 kB) |
| GET /api/me/choices |  |  |  |  | 66 / 67 (1 req, 0.9 kB) |
| GET /api/me/day |  |  |  |  | 66 / 68 (1 req, 1.4 kB) |
| GET /api/me/devices |  |  |  |  | 66 / 68 (1 req, 1.0 kB) |
| GET /api/me/export |  |  |  |  | 67 / 69 (1 req, 1.6 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 66 / 67 (1 req, 1.9 kB) |
| GET /api/me/next |  |  |  |  | 67 / 68 (1 req, 2.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 67 / 69 (1 req, 2.4 kB) |
| GET /api/me/next?place=mrt |  |  |  |  | 67 / 68 (1 req, 2.1 kB) |
| GET /api/me/notice |  |  |  |  | 67 / 67 (1 req, 0.9 kB) |
| GET /api/me/profile |  |  |  |  | 65 / 67 (1 req, 1.3 kB) |
| GET /api/me/push/key |  |  |  |  | 66 / 67 (1 req, 1.0 kB) |
| GET /api/me/stops?codes=PGP,UTOWN |  |  |  |  | 66 / 67 (1 req, 2.0 kB) |
| GET /api/next?from=PGP&to=UTOWN |  |  |  |  | 66 / 69 (1 req, 1.4 kB) |
| GET /api/status.json |  |  |  |  | 65 / 67 (1 req, 1.1 kB) |
| GET /api/stops/pairs |  |  |  |  | 67 / 69 (1 req, 2.7 kB) |
| GET /api/trip?from=PGP&to=UTOWN |  |  |  |  | 67 / 68 (1 req, 1.4 kB) |
| GET /map/style.json |  |  |  |  | 67 / 68 (1 req, 4.8 kB) |
| P1 fresh install to first card | 1447 / 1453 (35 req, 170.3 kB) | 425 / 442 (6 req, 7.8 kB) | 994 / 1034 (6 req, 7.5 kB) | 336 / 368 (4 req, 4.2 kB) |  |
| P1.nofix fresh install to first card, no location fix | 1553 / 1568 (34 req, 169.9 kB) | 425 / 432 (5.5 req, 7.4 kB) | 967 / 994 (5 req, 6.4 kB) |  |  |
| P1.pair first run with a pairing code, to the first card |  |  |  | 362 / 420 (5 req, 7.1 kB) |  |
| P2 start without an email | 82 / 82 (3 req, 25.4 kB) | 30 / 34 (1 req, 1.6 kB) | 98 / 105 (1 req, 1.5 kB) | 33 / 41 (0 req, 0.0 kB) |  |
| P2.frame start without an email, first frame of the next screen |  | 30 / 34 (1 req, 1.6 kB) |  |  |  |
| P2.pair pairing code to the next screen |  |  |  | 75 / 81 (1 req, 1.0 kB) |  |
| P2.question start without an email, to the first question |  |  | 98 / 108 (1 req, 1.5 kB) |  |  |
| P3 relaunch to a card on screen, from didFinishLaunching | 195 / 197 (40 req, 198.3 kB) | 164 / 175 (4 req, 7.0 kB) | 295 / 308 (0 req, 0.0 kB) | 272 / 291 (3 req, 5.3 kB) |  |
| P3.fix relaunch to a card in the popover, location at once |  |  |  | 263 / 274 (3 req, 5.2 kB) |  |
| P3.fresh relaunch to a fresh card |  |  |  | 272 / 291 (3 req, 5.3 kB) |  |
| P3.fresh.fix relaunch to a fresh card, location at once |  |  |  | 263 / 274 (3 req, 5.2 kB) |  |
| P3.fresh.nofix relaunch to a fresh card, no location in 5 s |  |  |  | 270 / 330 (2 req, 3.8 kB) |  |
| P3.nofix relaunch to a card in the popover, no location in 5 s |  |  |  | 270 / 330 (2 req, 3.8 kB) |  |
| P3.old relaunch to a card on screen, the kept one 20 min old | 40 / 41 (0 req, 0.0 kB) | 163 / 206 (4 req, 6.8 kB) | 260 / 261 (0 req, 0.0 kB) |  |  |
| P3.old.fix relaunch to the old card, 20 minutes old, location at once |  |  |  | 273 / 277 (3 req, 5.3 kB) |  |
| P3.popover open the popover to a card |  |  |  | 64 / 72 (0 req, 0.0 kB) |  |
| P3.popover.fix open the popover to a card, location at once |  |  |  | 64 / 72 (0 req, 0.0 kB) |  |
| P3.popover.fresh open the popover to a fresh card |  |  |  | 139 / 147 (1 req, 2.4 kB) |  |
| P3.popover.fresh.fix open the popover to a fresh card, location at once |  |  |  | 139 / 144 (1 req, 2.4 kB) |  |
| P3.popover.fresh.nofix open the popover to a fresh card, no location in 5 s |  |  |  | 140 / 164 (1 req, 2.4 kB) |  |
| P3.popover.nofix open the popover to a card, no location in 5 s |  |  |  | 73 / 97 (0 req, 0.0 kB) |  |
| P3.process relaunch to a card on screen, from process start |  |  | 569 / 585 (0 req, 0.0 kB) |  |  |
| P3b relaunch to a fresh card, from didFinishLaunching | 195 / 197 (40 req, 198.3 kB) | 199 / 219 (4 req, 7.0 kB) | 396 / 407 (3 req, 5.1 kB) | 272 / 291 (3 req, 5.3 kB) |  |
| P3b.fix relaunch to today's list, location at once |  |  |  | 263 / 274 (3 req, 5.2 kB) |  |
| P3b.nofix relaunch to a fresh card, from didFinishLaunching, no location fix | 261 / 296 (44 req, 250.0 kB) | 196 / 210 (3 req, 5.3 kB) | 396 / 415 (2 req, 3.7 kB) | 273 / 359 (2 req, 3.8 kB) |  |
| P3b.old relaunch to a fresh card, the kept one 20 min old | 122 / 123 (3 req, 7.1 kB) | 214 / 278 (4 req, 6.8 kB) | 397 / 408 (3 req, 5.1 kB) |  |  |
| P3b.old.fix relaunch to a fresh card, the kept one 20 minutes old, location at once |  |  |  | 273 / 277 (3 req, 5.3 kB) |  |
| P3b.process relaunch to a fresh card, from process start |  |  | 670 / 685 (3 req, 5.1 kB) |  |  |
| P3b.process.nofix relaunch to a fresh card, from process start, no location fix |  |  | 672 / 689 (2 req, 3.7 kB) |  |  |
| P4.nearby open Nearby | 184 / 186 (1 req, 1.2 kB) | 167 / 183 (1 req, 2.0 kB) | 165 / 183 (2 req, 3.3 kB) | 136 / 144 (1 req, 2.0 kB) |  |
| P4.nearby.fix open Nearby, location at once |  |  |  | 143 / 167 (1 req, 1.9 kB) |  |
| P4.nearby.nofix open Nearby, no location fix | 1785 / 1785 (1 req, 1.2 kB) | 1616 / 1623 (1 req, 2.1 kB) | 1751 / 1792 (2 req, 3.4 kB) | 1696 / 1728 (1 req, 2.0 kB) |  |
| P4.now back to Now | 182 / 184 (2 req, 2.4 kB) |  | 54 / 72 (1 req, 2.4 kB) | 31 / 34 (0 req, 0.0 kB) |  |
| P4.now.nofix back to Now, no location fix | 182 / 183 (0 req, 0.0 kB) |  | 94 / 103 (1 req, 2.4 kB) |  |  |
| P4.settings open Settings | 182 / 183 (4 req, 1.1 kB) | 151 / 169 (4 req, 5.2 kB) | 126 / 131 (3 req, 3.5 kB) | 257 / 264 (4 req, 4.5 kB) |  |
| P4.stops open Stops | 200 / 200 (3 req, 17.9 kB) | 167 / 180 (1 req, 1.3 kB) | 152 / 158 (2 req, 2.5 kB) |  |  |
| P5 map first frame (route lines) | 444 / 453 (12 req, 496.9 kB) | 242 / 318 (0 req, 0.0 kB) | 130 / 147 (1 req, 1.4 kB) | 314 / 321 (0 req, 0.0 kB) |  |
| P5.ahead map first frame, its file fetched ahead | 445 / 478 (4 req, 91.7 kB) | 313 / 385 (5 req, 129.6 kB) | 130 / 330 (4 req, 2.4 kB) | 314 / 326 (3 req, 31.5 kB) |  |
| P5.first map first frame, first ever |  | 218 / 233 (5 req, 608.3 kB) | 347 / 347 (7 req, 85.6 kB) | 173 / 183 (2 req, 5.9 kB) |  |
| P5b pick a service to its live buses | 258 / 273 (1 req, 0.9 kB) | 241 / 284 (1 req, 1.7 kB) | 191 / 435 (1 req, 1.6 kB) | 105 / 108 (1 req, 1.6 kB) |  |
| P5c map streets drawn | 1027 / 1127 (14 req, 589.2 kB) | 316 / 388 (0 req, 0.0 kB) | 180 / 197 (1 req, 1.4 kB) | 340 / 346 (0 req, 0.0 kB) |  |
| P5c.ahead map streets drawn, its file fetched ahead | 1045 / 1081 (6 req, 183.9 kB) | 424 / 492 (5 req, 175.8 kB) | 622 / 630 (7 req, 178.4 kB) | 405 / 413 (6 req, 176.6 kB) |  |
| P5c.first map streets drawn, first ever |  | 1215 / 1249 (7 req, 3555.9 kB) | 1364 / 1380 (9 req, 3558.5 kB) | 1426 / 1433 (8 req, 3556.7 kB) |  |
| P6 save a profile change | 99 / 99 (1 req, 1.3 kB) | 53 / 69 (1 req, 2.3 kB) | 62 / 66 (1 req, 2.1 kB) | 101 / 105 (1 req, 2.1 kB) |  |
| P6.shown a profile change shown |  |  | 43 / 49 (1 req, 2.1 kB) |  |  |
| P7 widget reload, asked to ready |  | 104 / 118 (1 req, 2.8 kB) | 353 / 361 (5 req, 6.9 kB) |  |  |
| P7.provider widget reload, the provider's own time |  |  | 99 / 102 (5 req, 6.9 kB) |  |  |
| P8 plan a trip to a favourite | 53 / 66 (2 req, 2.1 kB) | 58 / 58 (1 req, 2.3 kB) | 83 / 83 (1 req, 2.1 kB) | 118 / 131 (1 req, 2.1 kB) |  |
| P8.live switch the Live Activity on |  |  | 36 / 40 (0 req, 0.0 kB) |  |  |
| P10 landing page largest paint | 136 / 140 (24 req, 235.6 kB) |  |  |  |  |
| POST /api/auth/anon |  |  |  |  | 66 / 67 (1 req, 1.4 kB) |
| POST /api/auth/anon/web |  |  |  |  | 67 / 67 (1 req, 1.5 kB) |
| POST /api/auth/login |  |  |  |  | 67 / 68 (1 req, 0.9 kB) |
| POST /api/me/import |  |  |  |  | 66 / 67 (1 req, 1.6 kB) |
| POST /api/me/pair-code |  |  |  |  | 65 / 66 (1 req, 0.9 kB) |
| POST /api/me/push |  |  |  |  | 65 / 66 (1 req, 0.9 kB) |
| POST /api/me/signal |  |  |  |  | 67 / 69 (1 req, 1.6 kB) |
| POST /api/me/step |  |  |  |  | 68 / 69 (1 req, 2.4 kB) |
| POST /api/pair |  |  |  |  | 65 / 67 (1 req, 0.9 kB) |
| POST /api/pair/check |  |  |  |  | 65 / 66 (1 req, 0.9 kB) |
| PUT /api/me/profile |  |  |  |  | 67 / 68 (1 req, 2.0 kB) |
| start launch to the first frame, from didFinishLaunching |  |  | 295 / 307 (0 req, 0.0 kB) |  |  |
| start.cold process start to the menu bar text |  |  |  | 159 / 185 (0 req, 0.0 kB) |  |
| start.cold.fix process start to the menu bar text, location at once |  |  |  | 162 / 206 (0 req, 0.0 kB) |  |
| start.cold.nofix process start to the menu bar text, no location in 5 s |  |  |  | 159 / 190 (0 req, 0.0 kB) |  |
| start.cold.speed-profile cold start, speed-profile |  | 154 / 182 (4 req, 7.0 kB) |  |  |  |
| start.cold.verify cold start, verify |  | 191 / 218 (4 req, 7.0 kB) |  |  |  |
| start.process launch to the first frame, from process start |  |  | 569 / 585 (0 req, 0.0 kB) |  |  |

### wifi, warm

| Path | web | android | ios | mac | api |
| --- | --- | --- | --- | --- | --- |
| DELETE /api/me |  |  |  |  | 26 / 28 (1 req, 1.0 kB) |
| DELETE /api/me/push |  |  |  |  | 28 / 28 (1 req, 0.8 kB) |
| GET /api/arrivals?stop=PGP |  |  |  |  | 28 / 29 (1 req, 1.5 kB) |
| GET /api/auth/config |  |  |  |  | 26 / 27 (1 req, 0.8 kB) |
| GET /api/buses?svc=D2 |  |  |  |  | 27 / 27 (1 req, 1.5 kB) |
| GET /api/campus |  |  |  |  | 30 / 32 (1 req, 16.8 kB) |
| GET /api/health |  |  |  |  | 27 / 28 (1 req, 1.1 kB) |
| GET /api/line?svc=D2&stop=PGP |  |  |  |  | 28 / 30 (1 req, 1.7 kB) |
| GET /api/lines |  |  |  |  | 27 / 28 (1 req, 1.0 kB) |
| GET /api/me |  |  |  |  | 28 / 29 (1 req, 1.0 kB) |
| GET /api/me/choices |  |  |  |  | 26 / 27 (1 req, 0.9 kB) |
| GET /api/me/day |  |  |  |  | 30 / 30 (1 req, 1.4 kB) |
| GET /api/me/devices |  |  |  |  | 25 / 29 (1 req, 1.0 kB) |
| GET /api/me/export |  |  |  |  | 28 / 29 (1 req, 1.6 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 29 / 31 (1 req, 1.9 kB) |
| GET /api/me/next |  |  |  |  | 29 / 32 (1 req, 2.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 28 / 30 (1 req, 2.4 kB) |
| GET /api/me/next?place=mrt |  |  |  |  | 30 / 30 (1 req, 2.1 kB) |
| GET /api/me/notice |  |  |  |  | 27 / 29 (1 req, 0.9 kB) |
| GET /api/me/profile |  |  |  |  | 28 / 29 (1 req, 1.3 kB) |
| GET /api/me/push/key |  |  |  |  | 28 / 28 (1 req, 1.0 kB) |
| GET /api/me/stops?codes=PGP,UTOWN |  |  |  |  | 30 / 31 (1 req, 2.1 kB) |
| GET /api/next?from=PGP&to=UTOWN |  |  |  |  | 28 / 29 (1 req, 1.3 kB) |
| GET /api/status.json |  |  |  |  | 26 / 26 (1 req, 1.1 kB) |
| GET /api/stops/pairs |  |  |  |  | 28 / 29 (1 req, 2.7 kB) |
| GET /api/trip?from=PGP&to=UTOWN |  |  |  |  | 27 / 27 (1 req, 1.3 kB) |
| GET /map/style.json |  |  |  |  | 28 / 29 (1 req, 4.8 kB) |
| P1 fresh install to first card | 1361 / 1378 (36 req, 23.9 kB) | 170 / 176 (5 req, 7.0 kB) | 294 / 300 (5 req, 7.1 kB) |  |  |
| P1.nofix fresh install to first card, no location fix | 1452 / 1460 (33 req, 23.6 kB) | 166 / 173 (4 req, 5.6 kB) | 287 / 306 (4 req, 6.0 kB) |  |  |
| P2 start without an email | 82 / 82 (1 req, 1.1 kB) | 23 / 24 (1 req, 1.6 kB) | 46 / 50 (1 req, 1.5 kB) |  |  |
| P2.frame start without an email, first frame of the next screen |  | 23 / 24 (1 req, 1.6 kB) |  |  |  |
| P2.question start without an email, to the first question |  |  | 45 / 50 (1 req, 1.5 kB) |  |  |
| P3 relaunch to a card on screen, from didFinishLaunching | 36 / 41 (0 req, 0.0 kB) | 24 / 27 (1 req, 2.6 kB) | 77 / 89 (1 req, 2.3 kB) |  |  |
| P3.old relaunch to a card on screen, the kept one 20 minutes old | 35 / 40 (0 req, 0.0 kB) |  |  |  |  |
| P3.popover open the popover to a card |  |  |  | 32 / 33 (0 req, 0.0 kB) |  |
| P3.popover.fix open the popover to a card, location at once |  |  |  | 29 / 33 (0 req, 0.0 kB) |  |
| P3.popover.fresh open the popover to a fresh card |  |  |  | 63 / 67 (1 req, 2.4 kB) |  |
| P3.popover.fresh.fix open the popover to a fresh card, location at once |  |  |  | 62 / 67 (1 req, 2.4 kB) |  |
| P3.popover.fresh.nofix open the popover to a fresh card, no location in 5 s |  |  |  | 64 / 67 (1 req, 2.4 kB) |  |
| P3.popover.nofix open the popover to a card, no location in 5 s |  |  |  | 30 / 33 (0.5 req, 0.2 kB) |  |
| P3b relaunch to a fresh card, from didFinishLaunching | 122 / 123 (3 req, 7.1 kB) | 56 / 62 (1 req, 2.6 kB) | 103 / 108 (1 req, 2.3 kB) |  |  |
| P3b.nofix relaunch to a fresh card, from didFinishLaunching, no location fix | 172 / 174 (2 req, 6.4 kB) | 60 / 61 (1 req, 2.6 kB) | 103 / 117 (1 req, 2.3 kB) |  |  |
| P3b.old relaunch to a fresh card, the kept one 20 minutes old | 121 / 123 (3 req, 7.2 kB) |  |  |  |  |
| P4.nearby open Nearby | 183 / 185 (1 req, 1.2 kB) | 159 / 169 (1 req, 2.0 kB) | 96 / 97 (1.5 req, 2.3 kB) | 28 / 42 (0.5 req, 0.2 kB) |  |
| P4.nearby.nofix open Nearby, no location fix | 1784 / 1784 (2 req, 8.6 kB) | 1587 / 1588 (1 req, 2.0 kB) | 96 / 97 (1 req, 1.4 kB) |  |  |
| P4.now back to Now | 182 / 183 (2 req, 2.4 kB) | 170 / 185 (1 req, 2.6 kB) | 69 / 81 (1 req, 2.4 kB) | 32 / 33 (0.5 req, 0.2 kB) |  |
| P4.now.fresh back to Now, a fresh card |  | 171 / 185 (1 req, 2.6 kB) |  |  |  |
| P4.now.fresh.nofix back to Now, a fresh card, no location fix |  | 172 / 185 (1 req, 2.6 kB) |  |  |  |
| P4.now.nofix back to Now, no location fix | 182 / 183 (0 req, 0.0 kB) | 172 / 185 (1 req, 2.6 kB) | 706 / 764 (1 req, 2.4 kB) |  |  |
| P4.settings open Settings | 182 / 182 (4 req, 1.1 kB) | 151 / 167 (4 req, 5.2 kB) | 63 / 63 (4 req, 4.4 kB) | 32 / 36 (0 req, 0.0 kB) |  |
| P4.stops open Stops | 182 / 183 (1 req, 0.6 kB) | 150 / 180 (0 req, 0.0 kB) | 96 / 97 (1 req, 1.4 kB) |  |  |
| P5 map first frame (route lines) | 405 / 523 (1 req, 7.4 kB) | 190 / 222 (0 req, 0.0 kB) | 47 / 48 (2 req, 1.5 kB) | 67 / 75 (0 req, 0.0 kB) |  |
| P5b pick a service to its live buses | 169 / 260 (1 req, 0.9 kB) | 177 / 218 (1 req, 1.6 kB) | 79 / 222 (1 req, 1.6 kB) | 55 / 67 (1 req, 1.5 kB) |  |
| P5c map streets drawn | 948 / 965 (1 req, 7.4 kB) | 295 / 368 (0 req, 0.0 kB) | 47 / 48 (2 req, 1.5 kB) | 84 / 98 (0 req, 0.0 kB) |  |
| P6 save a profile change | 99 / 114 (1 req, 1.3 kB) | 52 / 55 (1 req, 2.3 kB) | 59 / 60 (1 req, 2.1 kB) | 62 / 65 (1 req, 2.1 kB) |  |
| P6.shown a profile change shown |  |  | 42 / 43 (1 req, 2.1 kB) |  |  |
| P7 widget reload, asked to ready |  | 41 / 46 (1 req, 2.5 kB) | 60 / 62 (1 req, 2.4 kB) |  |  |
| P7.provider widget reload, the provider's own time |  |  | 38 / 40 (1 req, 2.4 kB) |  |  |
| P8 plan a trip to a favourite | 50 / 66 (2 req, 2.1 kB) | 53 / 55 (1 req, 2.3 kB) | 82 / 83 (1 req, 2.1 kB) | 35 / 42 (1 req, 0.3 kB) |  |
| P8.live switch the Live Activity on |  |  | 12 / 13 (0 req, 0.0 kB) |  |  |
| P10 landing page largest paint | 138 / 140 (19 req, 19.3 kB) |  |  |  |  |
| POST /api/auth/anon |  |  |  |  | 27 / 29 (1 req, 1.4 kB) |
| POST /api/auth/anon/web |  |  |  |  | 28 / 29 (1 req, 1.5 kB) |
| POST /api/auth/login |  |  |  |  | 29 / 30 (1 req, 0.9 kB) |
| POST /api/me/import |  |  |  |  | 28 / 29 (1 req, 1.6 kB) |
| POST /api/me/pair-code |  |  |  |  | 28 / 29 (1 req, 0.9 kB) |
| POST /api/me/push |  |  |  |  | 27 / 28 (1 req, 0.9 kB) |
| POST /api/me/signal |  |  |  |  | 28 / 29 (1 req, 1.6 kB) |
| POST /api/me/step |  |  |  |  | 27 / 29 (1 req, 2.4 kB) |
| POST /api/pair |  |  |  |  | 26 / 28 (1 req, 0.9 kB) |
| POST /api/pair/check |  |  |  |  | 28 / 29 (1 req, 0.9 kB) |
| PUT /api/me/profile |  |  |  |  | 28 / 30 (1 req, 2.0 kB) |
| start launch to the first frame, from didFinishLaunching |  |  | 76 / 89 (1 req, 2.3 kB) |  |  |
| start.warm.speed-profile warm start, speed-profile |  | 18 / 23 (1 req, 2.6 kB) |  |  |  |
| start.warm.verify warm start, verify |  | 24 / 27 (1 req, 2.6 kB) |  |  |  |

### slow4g, cold

| Path | web | android | ios | mac | api |
| --- | --- | --- | --- | --- | --- |
| DELETE /api/me |  |  |  |  | 463 / 463 (1 req, 1.0 kB) |
| DELETE /api/me/push |  |  |  |  | 462 / 463 (1 req, 0.8 kB) |
| GET /api/arrivals?stop=PGP |  |  |  |  | 465 / 466 (1 req, 1.5 kB) |
| GET /api/auth/config |  |  |  |  | 461 / 462 (1 req, 0.8 kB) |
| GET /api/buses?svc=D2 |  |  |  |  | 464 / 465 (1 req, 1.5 kB) |
| GET /api/campus |  |  |  |  | 542 / 543 (1 req, 16.8 kB) |
| GET /api/health |  |  |  |  | 462 / 463 (1 req, 1.1 kB) |
| GET /api/line?svc=D2&stop=PGP |  |  |  |  | 466 / 468 (1 req, 1.6 kB) |
| GET /api/lines |  |  |  |  | 463 / 467 (1 req, 1.1 kB) |
| GET /api/me |  |  |  |  | 463 / 467 (1 req, 1.0 kB) |
| GET /api/me/choices |  |  |  |  | 463 / 463 (1 req, 0.9 kB) |
| GET /api/me/day |  |  |  |  | 463 / 464 (1 req, 1.4 kB) |
| GET /api/me/devices |  |  |  |  | 462 / 463 (1 req, 1.0 kB) |
| GET /api/me/export |  |  |  |  | 466 / 467 (1 req, 1.7 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 466 / 467 (1 req, 1.9 kB) |
| GET /api/me/next |  |  |  |  | 469 / 473 (1 req, 2.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 468 / 470 (1 req, 2.4 kB) |
| GET /api/me/next?place=mrt |  |  |  |  | 468 / 469 (1 req, 2.1 kB) |
| GET /api/me/notice |  |  |  |  | 462 / 464 (1 req, 0.9 kB) |
| GET /api/me/profile |  |  |  |  | 462 / 464 (1 req, 1.3 kB) |
| GET /api/me/push/key |  |  |  |  | 462 / 462 (1 req, 1.0 kB) |
| GET /api/me/stops?codes=PGP,UTOWN |  |  |  |  | 466 / 468 (1 req, 2.1 kB) |
| GET /api/next?from=PGP&to=UTOWN |  |  |  |  | 464 / 465 (1 req, 1.4 kB) |
| GET /api/status.json |  |  |  |  | 462 / 462 (1 req, 1.1 kB) |
| GET /api/stops/pairs |  |  |  |  | 470 / 471 (1 req, 2.7 kB) |
| GET /api/trip?from=PGP&to=UTOWN |  |  |  |  | 463 / 465 (1 req, 1.4 kB) |
| GET /map/style.json |  |  |  |  | 481 / 482 (1 req, 4.8 kB) |
| P1 fresh install to first card | 2722 / 2769 (33 req, 145.7 kB) | 823 / 844 (3 req, 5.1 kB) | 1074 / 1107 (2 req, 2.5 kB) | 644 / 696 (3 req, 4.1 kB) |  |
| P1.nofix fresh install to first card, no location fix | 2824 / 2833 (32 req, 145.3 kB) | 496 / 540 (2 req, 3.9 kB) | 1051 / 1079 (2 req, 3.2 kB) |  |  |
| P1.pair first run with a pairing code, to the first card |  |  |  | 646 / 686 (3 req, 4.8 kB) |  |
| P2 start without an email | 82 / 82 (1 req, 0.9 kB) | 38 / 40 (0 req, 0.4 kB) | 100 / 101 (0 req, 0.0 kB) | 35 / 37 (0 req, 0.0 kB) |  |
| P2.frame start without an email, first frame of the next screen |  | 38 / 40 (0 req, 0.4 kB) |  |  |  |
| P2.pair pairing code to the next screen |  |  |  | 217 / 222 (1 req, 1.0 kB) |  |
| P2.question start without an email, to the first question |  |  | 100 / 101 (0 req, 0.0 kB) |  |  |
| P3 relaunch to a card on screen, from didFinishLaunching | 1522 / 1548 (39 req, 192.4 kB) | 153 / 182 (0 req, 0.8 kB) | 282 / 296 (0 req, 0.0 kB) | 266 / 274 (0 req, 0.0 kB) |  |
| P3.fix relaunch to a card in the popover, location at once |  |  |  | 270 / 351 (0 req, 0.0 kB) |  |
| P3.fresh relaunch to a fresh card |  |  |  | 609 / 655 (3 req, 5.3 kB) |  |
| P3.fresh.fix relaunch to a fresh card, location at once |  |  |  | 613 / 709 (3 req, 5.3 kB) |  |
| P3.fresh.nofix relaunch to a fresh card, no location in 5 s |  |  |  | 627 / 678 (2 req, 3.8 kB) |  |
| P3.nofix relaunch to a card in the popover, no location in 5 s |  |  |  | 267 / 320 (0 req, 0.0 kB) |  |
| P3.old relaunch to a card on screen, the kept one 20 min old | 40 / 42 (0 req, 0.0 kB) | 155 / 165 (4 req, 6.6 kB) | 255 / 259 (0 req, 0.0 kB) |  |  |
| P3.old.fix relaunch to the old card, 20 minutes old, location at once |  |  |  | 245 / 296 (0 req, 0.0 kB) |  |
| P3.popover open the popover to a card |  |  |  | 60 / 69 (3 req, 5.3 kB) |  |
| P3.popover.fix open the popover to a card, location at once |  |  |  | 72 / 103 (3 req, 5.3 kB) |  |
| P3.popover.fresh open the popover to a fresh card |  |  |  | 135 / 145 (3 req, 5.3 kB) |  |
| P3.popover.fresh.fix open the popover to a fresh card, location at once |  |  |  | 130 / 137 (3 req, 5.3 kB) |  |
| P3.popover.fresh.nofix open the popover to a fresh card, no location in 5 s |  |  |  | 123 / 140 (2 req, 3.8 kB) |  |
| P3.popover.nofix open the popover to a card, no location in 5 s |  |  |  | 63 / 69 (2 req, 3.8 kB) |  |
| P3.process relaunch to a card on screen, from process start |  |  | 553 / 569 (0 req, 0.0 kB) |  |  |
| P3b relaunch to a fresh card, from didFinishLaunching | 1522 / 1548 (39.5 req, 192.4 kB) | 531 / 552 (2 req, 5.0 kB) | 813 / 833 (2 req, 3.8 kB) | 266 / 274 (0 req, 0.0 kB) |  |
| P3b.fix relaunch to today's list, location at once |  |  |  | 270 / 351 (0 req, 0.0 kB) |  |
| P3b.nofix relaunch to a fresh card, from didFinishLaunching, no location fix | 1525 / 1545 (39 req, 193.2 kB) | 539 / 555 (1 req, 3.3 kB) | 804 / 830 (1 req, 2.3 kB) | 267 / 338 (0 req, 0.0 kB) |  |
| P3b.old relaunch to a fresh card, the kept one 20 min old | 543 / 555 (3 req, 11.4 kB) | 549 / 555 (4 req, 6.6 kB) | 824 / 831 (2 req, 3.8 kB) |  |  |
| P3b.old.fix relaunch to a fresh card, the kept one 20 minutes old, location at once |  |  |  | 627 / 635 (3 req, 5.2 kB) |  |
| P3b.process relaunch to a fresh card, from process start |  |  | 1086 / 1108 (2 req, 3.8 kB) |  |  |
| P3b.process.nofix relaunch to a fresh card, from process start, no location fix |  |  | 1079 / 1094 (1 req, 2.3 kB) |  |  |
| P4.nearby open Nearby | 318 / 318 (1 req, 1.2 kB) | 235 / 251 (1 req, 2.0 kB) | 339 / 351 (1 req, 1.9 kB) | 527 / 534 (1 req, 2.0 kB) |  |
| P4.nearby.fix open Nearby, location at once |  |  |  | 540 / 544 (1 req, 2.0 kB) |  |
| P4.nearby.nofix open Nearby, no location fix | 1917 / 1918 (1 req, 1.2 kB) | 1753 / 1776 (1 req, 2.1 kB) | 1894 / 1929 (1 req, 2.0 kB) | 2045 / 2100 (1 req, 2.0 kB) |  |
| P4.now back to Now | 182 / 182 (0 req, 0.2 kB) |  | 58 / 64 (0 req, 0.0 kB) | 25 / 28 (0 req, 0.0 kB) |  |
| P4.now.nofix back to Now, no location fix | 182 / 182 (0 req, 0.0 kB) |  | 91 / 101 (0 req, 0.0 kB) |  |  |
| P4.settings open Settings | 182 / 182 (0 req, 0.3 kB) | 151 / 168 (4 req, 5.2 kB) | 129 / 132 (0 req, 0.0 kB) | 657 / 662 (3 req, 3.4 kB) |  |
| P4.stops open Stops | 414 / 416 (3 req, 17.9 kB) | 219 / 228 (1 req, 1.3 kB) | 295 / 300 (2 req, 2.5 kB) |  |  |
| P5 map first frame (route lines) | 2360 / 2380 (11 req, 388.4 kB) | 236 / 269 (0 req, 0.0 kB) | 122 / 147 (1 req, 0.7 kB) | 319 / 337 (3 req, 5.3 kB) |  |
| P5.ahead map first frame, its file fetched ahead | 640 / 688 (4 req, 42.6 kB) | 292 / 362 (0 req, 0.0 kB) | 222 / 330 (2 req, 2.4 kB) | 320 / 328 (0 req, 0.0 kB) |  |
| P5.first map first frame, first ever |  | 370 / 469 (2 req, 52.8 kB) | 479 / 497 (3 req, 7.3 kB) | 583 / 605 (2 req, 5.9 kB) |  |
| P5b pick a service to its live buses | 284 / 307 (1 req, 0.9 kB) | 366 / 400 (1 req, 1.7 kB) | 250 / 419 (1 req, 1.6 kB) | 508 / 511 (1 req, 1.6 kB) |  |
| P5c map streets drawn | 4048 / 4061 (14 req, 589.3 kB) | 291 / 332 (0 req, 0.0 kB) | 180 / 197 (1 req, 1.4 kB) | 346 / 362 (3 req, 5.3 kB) |  |
| P5c.ahead map streets drawn, its file fetched ahead | 1872 / 1895 (6 req, 184.0 kB) | 1529 / 1547 (5 req, 175.8 kB) | 1680 / 1697 (7 req, 178.4 kB) | 1514 / 1524 (6 req, 176.6 kB) |  |
| P5c.first map streets drawn, first ever |  | 18349 / 18614 (7 req, 3555.9 kB) | 18856 / 18880 (9 req, 3558.5 kB) | 19169 / 19180 (8 req, 3556.7 kB) |  |
| P6 save a profile change | 265 / 266 (1 req, 1.3 kB) | 202 / 203 (1 req, 2.3 kB) | 230 / 231 (1 req, 2.1 kB) | 510 / 516 (1 req, 2.1 kB) |  |
| P6.shown a profile change shown |  |  | 47 / 48 (0 req, 0.0 kB) |  |  |
| P7 widget reload, asked to ready |  | 512 / 518 (1 req, 2.8 kB) | 769 / 780 (5 req, 6.9 kB) |  |  |
| P7.provider widget reload, the provider's own time |  |  | 517 / 527 (5 req, 6.9 kB) |  |  |
| P8 plan a trip to a favourite | 199 / 199 (2 req, 2.2 kB) | 193 / 199 (1 req, 2.3 kB) | 233 / 233 (1 req, 2.1 kB) | 513 / 519 (1 req, 2.1 kB) |  |
| P8.live switch the Live Activity on |  |  | 36 / 38 (0 req, 0.0 kB) |  |  |
| P10 landing page largest paint | 792 / 804 (24 req, 235.6 kB) |  |  |  |  |
| POST /api/auth/anon |  |  |  |  | 465 / 467 (1 req, 1.4 kB) |
| POST /api/auth/anon/web |  |  |  |  | 465 / 466 (1 req, 1.5 kB) |
| POST /api/auth/login |  |  |  |  | 465 / 468 (1 req, 0.9 kB) |
| POST /api/me/import |  |  |  |  | 464 / 465 (1 req, 1.6 kB) |
| POST /api/me/pair-code |  |  |  |  | 463 / 464 (1 req, 0.9 kB) |
| POST /api/me/push |  |  |  |  | 463 / 464 (1 req, 0.9 kB) |
| POST /api/me/signal |  |  |  |  | 466 / 467 (1 req, 1.6 kB) |
| POST /api/me/step |  |  |  |  | 470 / 471 (1 req, 2.4 kB) |
| POST /api/pair |  |  |  |  | 463 / 465 (1 req, 0.9 kB) |
| POST /api/pair/check |  |  |  |  | 462 / 463 (1 req, 0.9 kB) |
| PUT /api/me/profile |  |  |  |  | 471 / 471 (1 req, 2.0 kB) |
| start launch to the first frame, from didFinishLaunching |  |  | 281 / 296 (0 req, 0.0 kB) |  |  |
| start.cold process start to the menu bar text |  |  |  | 154 / 165 (0 req, 0.0 kB) |  |
| start.cold.fix process start to the menu bar text, location at once |  |  |  | 163 / 214 (0 req, 0.0 kB) |  |
| start.cold.nofix process start to the menu bar text, no location in 5 s |  |  |  | 158 / 164 (0 req, 0.0 kB) |  |
| start.cold.speed-profile cold start, speed-profile |  | 159 / 301 (0 req, 0.0 kB) |  |  |  |
| start.cold.verify cold start, verify |  | 189 / 225 (0 req, 0.8 kB) |  |  |  |
| start.process launch to the first frame, from process start |  |  | 553 / 569 (0 req, 0.0 kB) |  |  |

### slow4g, warm

| Path | web | android | ios | mac | api |
| --- | --- | --- | --- | --- | --- |
| DELETE /api/me |  |  |  |  | 162 / 163 (1 req, 1.0 kB) |
| DELETE /api/me/push |  |  |  |  | 162 / 163 (1 req, 0.8 kB) |
| GET /api/arrivals?stop=PGP |  |  |  |  | 162 / 163 (1 req, 1.5 kB) |
| GET /api/auth/config |  |  |  |  | 162 / 163 (1 req, 0.8 kB) |
| GET /api/buses?svc=D2 |  |  |  |  | 163 / 164 (1 req, 1.5 kB) |
| GET /api/campus |  |  |  |  | 240 / 240 (1 req, 16.8 kB) |
| GET /api/health |  |  |  |  | 161 / 163 (1 req, 1.1 kB) |
| GET /api/line?svc=D2&stop=PGP |  |  |  |  | 164 / 164 (1 req, 1.7 kB) |
| GET /api/lines |  |  |  |  | 161 / 162 (1 req, 1.0 kB) |
| GET /api/me |  |  |  |  | 162 / 163 (1 req, 1.0 kB) |
| GET /api/me/choices |  |  |  |  | 161 / 162 (1 req, 0.9 kB) |
| GET /api/me/day |  |  |  |  | 163 / 164 (1 req, 1.4 kB) |
| GET /api/me/devices |  |  |  |  | 161 / 162 (1 req, 1.0 kB) |
| GET /api/me/export |  |  |  |  | 164 / 165 (1 req, 1.7 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 167 / 170 (1 req, 1.9 kB) |
| GET /api/me/next |  |  |  |  | 169 / 172 (1 req, 2.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 |  |  |  |  | 171 / 174 (1 req, 2.4 kB) |
| GET /api/me/next?place=mrt |  |  |  |  | 168 / 170 (1 req, 2.1 kB) |
| GET /api/me/notice |  |  |  |  | 161 / 161 (1 req, 0.9 kB) |
| GET /api/me/profile |  |  |  |  | 161 / 162 (1 req, 1.3 kB) |
| GET /api/me/push/key |  |  |  |  | 162 / 163 (1 req, 1.0 kB) |
| GET /api/me/stops?codes=PGP,UTOWN |  |  |  |  | 168 / 169 (1 req, 2.1 kB) |
| GET /api/next?from=PGP&to=UTOWN |  |  |  |  | 161 / 162 (1 req, 1.3 kB) |
| GET /api/status.json |  |  |  |  | 161 / 162 (1 req, 1.1 kB) |
| GET /api/stops/pairs |  |  |  |  | 168 / 169 (1 req, 2.7 kB) |
| GET /api/trip?from=PGP&to=UTOWN |  |  |  |  | 161 / 162 (1 req, 1.3 kB) |
| GET /map/style.json |  |  |  |  | 180 / 181 (1 req, 4.8 kB) |
| P1 fresh install to first card | 1908 / 1937 (31 req, 26.6 kB) | 301 / 334 (4 req, 5.6 kB) | 392 / 412 (3 req, 4.3 kB) |  |  |
| P1.nofix fresh install to first card, no location fix | 2004 / 2025 (29 req, 22.0 kB) | 287 / 298 (3 req, 4.3 kB) | 394 / 407 (2 req, 3.2 kB) |  |  |
| P2 start without an email | 82 / 83 (1 req, 0.4 kB) | 22 / 26 (0 req, 0.4 kB) | 45 / 49 (0 req, 0.0 kB) |  |  |
| P2.frame start without an email, first frame of the next screen |  | 22 / 26 (0 req, 0.4 kB) |  |  |  |
| P2.question start without an email, to the first question |  |  | 45 / 49 (0 req, 0.0 kB) |  |  |
| P3 relaunch to a card on screen, from didFinishLaunching | 40 / 40 (0 req, 0.0 kB) | 23 / 26 (1 req, 2.6 kB) | 70 / 77 (0 req, 0.0 kB) |  |  |
| P3.old relaunch to a card on screen, the kept one 20 minutes old | 38 / 40 (0 req, 0.0 kB) |  |  |  |  |
| P3.popover open the popover to a card |  |  |  | 29 / 34 (0 req, 0.0 kB) |  |
| P3.popover.fix open the popover to a card, location at once |  |  |  | 31 / 33 (0 req, 0.0 kB) |  |
| P3.popover.fresh open the popover to a fresh card |  |  |  | 208 / 217 (1 req, 2.4 kB) |  |
| P3.popover.fresh.fix open the popover to a fresh card, location at once |  |  |  | 209 / 215 (1 req, 2.4 kB) |  |
| P3.popover.fresh.nofix open the popover to a fresh card, no location in 5 s |  |  |  | 202 / 208 (1 req, 2.4 kB) |  |
| P3.popover.nofix open the popover to a card, no location in 5 s |  |  |  | 31 / 32 (0 req, 0.0 kB) |  |
| P3b relaunch to a fresh card, from didFinishLaunching | 555 / 556 (3 req, 11.2 kB) | 199 / 207 (1 req, 2.6 kB) | 247 / 286 (1 req, 2.4 kB) |  |  |
| P3b.nofix relaunch to a fresh card, from didFinishLaunching, no location fix | 555 / 556 (2 req, 6.4 kB) | 196 / 198 (1 req, 2.6 kB) | 247 / 576 (1 req, 2.3 kB) |  |  |
| P3b.old relaunch to a fresh card, the kept one 20 minutes old | 541 / 554 (3 req, 11.4 kB) |  |  |  |  |
| P4.nearby open Nearby | 317 / 318 (1 req, 1.2 kB) | 152 / 166 (1 req, 2.0 kB) | 96 / 97 (0 req, 0.0 kB) | 28 / 33 (0 req, 0.0 kB) |  |
| P4.nearby.nofix open Nearby, no location fix | 1917 / 1918 (2 req, 8.6 kB) | 1722 / 1748 (1 req, 2.0 kB) | 96 / 97 (0 req, 0.0 kB) |  |  |
| P4.now back to Now | 182 / 183 (0 req, 0.2 kB) | 169 / 170 (1 req, 2.6 kB) | 64 / 64 (0 req, 0.0 kB) | 23 / 32 (0 req, 0.0 kB) |  |
| P4.now.fresh back to Now, a fresh card |  | 189 / 190 (1 req, 2.6 kB) |  |  |  |
| P4.now.fresh.nofix back to Now, a fresh card, no location fix |  | 188 / 201 (1 req, 2.6 kB) |  |  |  |
| P4.now.nofix back to Now, no location fix | 182 / 182 (0 req, 0.0 kB) | 174 / 185 (1 req, 2.6 kB) | 393 / 698 (0 req, 0.0 kB) |  |  |
| P4.settings open Settings | 182 / 182 (0 req, 0.3 kB) | 150 / 151 (4 req, 5.2 kB) | 63 / 64 (0 req, 0.0 kB) | 29 / 34 (0 req, 0.0 kB) |  |
| P4.stops open Stops | 182 / 183 (0 req, 0.1 kB) | 152 / 167 (0 req, 0.0 kB) | 96 / 97 (0 req, 0.0 kB) |  |  |
| P5 map first frame (route lines) | 408 / 428 (0 req, 0.0 kB) | 202 / 231 (0 req, 0.0 kB) | 47 / 48 (0 req, 0.0 kB) | 69 / 84 (0 req, 0.0 kB) |  |
| P5b pick a service to its live buses | 292 / 304 (1 req, 0.8 kB) | 293 / 304 (1 req, 1.6 kB) | 202 / 207 (1 req, 1.6 kB) | 199 / 207 (1 req, 1.5 kB) |  |
| P5c map streets drawn | 971 / 994 (0 req, 0.0 kB) | 315 / 383 (0 req, 0.0 kB) | 47 / 48 (0 req, 0.0 kB) | 87 / 110 (0 req, 0.0 kB) |  |
| P6 save a profile change | 265 / 266 (1 req, 1.5 kB) | 202 / 202 (1 req, 2.3 kB) | 226 / 227 (1 req, 2.1 kB) | 209 / 216 (1 req, 2.1 kB) |  |
| P6.shown a profile change shown |  |  | 34 / 43 (0 req, 0.0 kB) |  |  |
| P7 widget reload, asked to ready |  | 188 / 194 (1 req, 2.5 kB) | 201 / 205 (1 req, 2.4 kB) |  |  |
| P7.provider widget reload, the provider's own time |  |  | 181 / 185 (1 req, 2.4 kB) |  |  |
| P8 plan a trip to a favourite | 199 / 199 (2 req, 2.1 kB) | 185 / 186 (1 req, 2.4 kB) | 216 / 216 (1 req, 2.1 kB) | 26 / 32 (0 req, 0.0 kB) |  |
| P8.live switch the Live Activity on |  |  | 12 / 12 (0 req, 0.0 kB) |  |  |
| P10 landing page largest paint | 744 / 748 (19 req, 19.4 kB) |  |  |  |  |
| POST /api/auth/anon |  |  |  |  | 164 / 166 (1 req, 1.4 kB) |
| POST /api/auth/anon/web |  |  |  |  | 164 / 167 (1 req, 1.5 kB) |
| POST /api/auth/login |  |  |  |  | 165 / 165 (1 req, 0.9 kB) |
| POST /api/me/import |  |  |  |  | 166 / 167 (1 req, 1.6 kB) |
| POST /api/me/pair-code |  |  |  |  | 162 / 163 (1 req, 0.9 kB) |
| POST /api/me/push |  |  |  |  | 163 / 164 (1 req, 0.9 kB) |
| POST /api/me/signal |  |  |  |  | 166 / 167 (1 req, 1.6 kB) |
| POST /api/me/step |  |  |  |  | 172 / 173 (1 req, 2.4 kB) |
| POST /api/pair |  |  |  |  | 162 / 163 (1 req, 0.9 kB) |
| POST /api/pair/check |  |  |  |  | 161 / 161 (1 req, 0.9 kB) |
| PUT /api/me/profile |  |  |  |  | 170 / 171 (1 req, 2.0 kB) |
| start launch to the first frame, from didFinishLaunching |  |  | 70 / 76 (0 req, 0.0 kB) |  |  |
| start.warm.speed-profile warm start, speed-profile |  | 20 / 24 (1 req, 2.6 kB) |  |  |  |
| start.warm.verify warm start, verify |  | 23 / 25 (1 req, 2.6 kB) |  |  |  |

### none, cold

| Path | api |
| --- | --- |
| DELETE /api/me | 0.081 / 0.087 (1 req, 0.0 kB) |
| DELETE /api/me/push | 0.042 / 0.044 (1 req, 0.0 kB) |
| GET /api/arrivals?stop=PGP | 0.113 / 0.124 (1 req, 1.9 kB) |
| GET /api/auth/config | 0.013 / 0.016 (1 req, 0.0 kB) |
| GET /api/buses?svc=D2 | 0.135 / 0.152 (1 req, 1.9 kB) |
| GET /api/campus | 0.041 / 0.046 (1 req, 106.2 kB) |
| GET /api/health | 0.024 / 0.029 (1 req, 0.6 kB) |
| GET /api/line?svc=D2&stop=PGP | 0.224 / 0.234 (1 req, 2.2 kB) |
| GET /api/lines | 0.594 / 0.627 (1 req, 0.4 kB) |
| GET /api/me | 0.047 / 0.051 (1 req, 0.1 kB) |
| GET /api/me/choices | 0.049 / 0.052 (1 req, 0.0 kB) |
| GET /api/me/day | 0.114 / 0.122 (1 req, 0.9 kB) |
| GET /api/me/devices | 0.046 / 0.049 (1 req, 0.1 kB) |
| GET /api/me/export | 0.097 / 0.103 (1 req, 1.3 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 | 0.260 / 0.283 (1 req, 4.6 kB) |
| GET /api/me/next | 0.347 / 0.374 (1 req, 4.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 | 0.455 / 0.489 (1 req, 4.3 kB) |
| GET /api/me/next?place=mrt | 0.303 / 0.324 (1 req, 3.4 kB) |
| GET /api/me/notice | 0.043 / 0.045 (1 req, 0.0 kB) |
| GET /api/me/profile | 0.049 / 0.053 (1 req, 0.7 kB) |
| GET /api/me/push/key | 0.043 / 0.046 (1 req, 0.1 kB) |
| GET /api/me/stops?codes=PGP,UTOWN | 0.284 / 0.305 (1 req, 5.7 kB) |
| GET /api/next?from=PGP&to=UTOWN | 0.129 / 0.141 (1 req, 1.5 kB) |
| GET /api/status.json | 0.030 / 0.035 (1 req, 0.4 kB) |
| GET /api/stops/pairs | 0.059 / 0.063 (1 req, 7.8 kB) |
| GET /api/trip?from=PGP&to=UTOWN | 0.127 / 0.136 (1 req, 1.5 kB) |
| GET /map/style.json | 0.014 / 0.017 (1 req, 66.9 kB) |
| POST /api/auth/anon | 0.051 / 0.056 (1 req, 0.7 kB) |
| POST /api/auth/anon/web | 0.049 / 0.055 (1 req, 0.6 kB) |
| POST /api/auth/login | 0.447 / 0.474 (1 req, 0.1 kB) |
| POST /api/me/import | 0.083 / 0.087 (1 req, 1.0 kB) |
| POST /api/me/pair-code | 0.048 / 0.052 (1 req, 0.0 kB) |
| POST /api/me/push | 0.051 / 0.054 (1 req, 0.0 kB) |
| POST /api/me/signal | 0.434 / 0.457 (1 req, 1.2 kB) |
| POST /api/me/step | 0.411 / 0.439 (1 req, 4.3 kB) |
| POST /api/pair | 0.072 / 0.077 (1 req, 0.1 kB) |
| POST /api/pair/check | 0.024 / 0.027 (1 req, 0.1 kB) |
| PUT /api/me/profile | 0.071 / 0.077 (1 req, 0.7 kB) |

### none, warm

| Path | api |
| --- | --- |
| DELETE /api/me | 0.083 / 0.088 (1 req, 0.0 kB) |
| DELETE /api/me/push | 0.041 / 0.044 (1 req, 0.0 kB) |
| GET /api/arrivals?stop=PGP | 0.059 / 0.063 (1 req, 1.9 kB) |
| GET /api/auth/config | 0.012 / 0.014 (1 req, 0.0 kB) |
| GET /api/buses?svc=D2 | 0.047 / 0.051 (1 req, 1.9 kB) |
| GET /api/campus | 0.040 / 0.045 (1 req, 106.2 kB) |
| GET /api/health | 0.023 / 0.025 (1 req, 0.6 kB) |
| GET /api/line?svc=D2&stop=PGP | 0.081 / 0.088 (1 req, 2.2 kB) |
| GET /api/lines | 0.148 / 0.158 (1 req, 0.4 kB) |
| GET /api/me | 0.046 / 0.050 (1 req, 0.1 kB) |
| GET /api/me/choices | 0.048 / 0.051 (1 req, 0.0 kB) |
| GET /api/me/day | 0.100 / 0.108 (1 req, 0.9 kB) |
| GET /api/me/devices | 0.045 / 0.048 (1 req, 0.1 kB) |
| GET /api/me/export | 0.099 / 0.104 (1 req, 1.3 kB) |
| GET /api/me/nearby?lat=1.2915&lon=103.7828&acc=10 | 0.167 / 0.175 (1 req, 4.6 kB) |
| GET /api/me/next | 0.285 / 0.313 (1 req, 4.3 kB) |
| GET /api/me/next?lat=1.2915&lon=103.7828&acc=10 | 0.353 / 0.372 (1 req, 4.3 kB) |
| GET /api/me/next?place=mrt | 0.242 / 0.265 (1 req, 3.4 kB) |
| GET /api/me/notice | 0.042 / 0.046 (1 req, 0.0 kB) |
| GET /api/me/profile | 0.047 / 0.051 (1 req, 0.7 kB) |
| GET /api/me/push/key | 0.042 / 0.046 (1 req, 0.1 kB) |
| GET /api/me/stops?codes=PGP,UTOWN | 0.192 / 0.203 (1 req, 5.7 kB) |
| GET /api/next?from=PGP&to=UTOWN | 0.075 / 0.082 (1 req, 1.5 kB) |
| GET /api/status.json | 0.029 / 0.032 (1 req, 0.4 kB) |
| GET /api/stops/pairs | 0.058 / 0.064 (1 req, 7.8 kB) |
| GET /api/trip?from=PGP&to=UTOWN | 0.073 / 0.078 (1 req, 1.5 kB) |
| GET /map/style.json | 0.014 / 0.016 (1 req, 66.9 kB) |
| POST /api/auth/anon | 0.050 / 0.056 (1 req, 0.7 kB) |
| POST /api/auth/anon/web | 0.049 / 0.053 (1 req, 0.6 kB) |
| POST /api/auth/login | 0.461 / 0.483 (1 req, 0.1 kB) |
| POST /api/me/import | 0.082 / 0.089 (1 req, 1.0 kB) |
| POST /api/me/pair-code | 0.047 / 0.051 (1 req, 0.0 kB) |
| POST /api/me/push | 0.050 / 0.054 (1 req, 0.0 kB) |
| POST /api/me/signal | 0.387 / 0.408 (1 req, 1.2 kB) |
| POST /api/me/step | 0.360 / 0.379 (1 req, 4.3 kB) |
| POST /api/pair | 0.072 / 0.078 (1 req, 0.1 kB) |
| POST /api/pair/check | 0.024 / 0.025 (1 req, 0.1 kB) |
| PUT /api/me/profile | 0.070 / 0.076 (1 req, 0.7 kB) |
