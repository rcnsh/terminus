# terminus website

The [Worker](../api) serves [public](public) as written. Pages supply
the HTML frame. Preact components fill placeholders using htm templates.
There is no build step or runtime evaluation of script strings.

## Run and test

From the repository root, run `node apps/api/scripts/dev/dev-stub.mjs`.
Open [localhost:8787](http://localhost:8787) and use the code printed
for `you@u.nus.edu`. Reload to see edits. An installed shell can take a
second launch to update. See [development](../../docs/guides/development.md)
for screenshots and local street tiles. Without tiles, routes and stops
still draw over a blank map.

Run `pnpm --filter @terminus/web test` or `pnpm test` for the API too.
See [testing](../../docs/guides/testing.md#website-tests) for the loader,
happy-dom, the fake clock and CI. [web-copies.test.js](test/web-copies.test.js)
checks values the page needs before its first reply against the API.
Keep the map extent, route colours, location accuracy, feedback limits,
report reasons and sky hours aligned with their sources.

## Pages

| Page | Purpose |
| --- | --- |
| [Landing](public/index.html) | Install and download |
| [Account](public/account) | Sign in, timetable import, home, places, pairing and widget preview |
| [App](public/app) | Installable web app with five tabs |
| [Pair](public/pair) | Open the app from a QR code or show its code |
| [Privacy](public/privacy) | Summary and [full policy](public/privacy/policy), each with a Chinese copy |
| [Status](public/status) | Feed availability and recent outages |
| [Admin](public/admin) | Reports, errors, usage and Timelapse replay and export at `#/timelapse` |
| [Not found](public/not-found) | Browser error page served with HTTP 404 |

Admin uses a passkey. Adding one needs `HEALTH_TOKEN` (`dev` locally).
`TIMELAPSE_TOKEN` grants Timelapse alone. See
[monitoring](../../docs/operations/monitoring.md).

## App navigation

[The router](public/app/tabs.js) reads the URL fragment so Back and
reload preserve the tab. [app.js](public/app/app.js) owns the switch.
The fade swaps visible views halfway through. Cancel it if Back returns
to the original tab and replace it if another tab wins. Cover both in
[web-tab-back.test.js](test/web-tab-back.test.js).

| Tab | Fragment | Entry point |
| --- | --- | --- |
| Now | `#now` or default | [Card](public/account/preview.js) and Today |
| Nearby | `#nearby` | `NearbyArea` in app.js, with links into Stops |
| Stops | `#buses` | [buses.js](public/app/buses.js) parses stop and line pages |
| Map | `#map` | [map.js](public/app/map.js) drives MapLibre in effects |
| Settings | `#settings` | [Settings](public/account/settings.js) shared with Account |

Stops, Map and Settings load on demand. Accept tab presses while
`/api/me` is in flight. Settings waits for identity before reading the
profile. On a 401 stop the tabs before clearing the account. An iPhone
Home Screen install has its own cookies. Enter the sign-in code there
because an emailed link opens Safari. A shared NUSMods link opens
Settings with the input filled and waits for confirmation. So does a link
pasted over a timetable, because an import replaces it. Setup and an empty
timetable import at once. All use `LinkField` in
[settings-pages.js](public/account/settings-pages.js).

### Setup and sheet motion

[Motion](../../docs/guides/motion.md) has the timings shared with the phones.
[motion.js](public/assets/motion.js) plays them as Web Animations.

**What leaves is a copy**, inert and without ids, removed once it has moved
off. For the form or step, `ghostOf` copies it just before Preact replaces
it and the copy goes on `body`. For the map's sheet, `sink` makes its own
as Preact takes the sheet out.

**Setup's buttons.** Under 600 wide they stick to the bottom of the window,
as on the phones. From 600 they follow the step, so a taller or shorter
one moves them over 380 ms (in-out) from where they were. A step's page is
drawn anew, so `buttonsOf` measures the old buttons and `stepArrives`
animates from their place, width and colours. The new step starts at the top
of the page, and the copy of the old one is placed as if already there. Ignore taps for 300 ms, or
the second tap of a double tap could skip a step or end setup.

**Back in setup.** Each step has its own history entry, marked `setupStep`,
so the browser's Back goes to the step before. Forward stays on the step,
because only Continue saves what was chosen. Starting and leaving setup first go back over those entries (`dropSteps`), or a reload would leave old
steps behind and Back from the app would land on each of them in turn.
Once setup is over, Forward onto one bounces back.

**From setup to Now.** This crosses to another page. Account leaves
`terminus.arriving` in the tab's `sessionStorage`, read once and good for
10 s. Set it only when setup has just ended or a code has just signed
someone in. The landing page's Web tile and an emailed link opened in a new
tab also pass through Account, but no screen was left behind, so they open
like any other visit. The app starts every piece on one page clock. For
1.3 s a piece drawn late, such as the card replacing its skeleton, joins at
the point the others have reached.

**The step line.** Its marker sits in a box two thirds of the line wide,
moved by its own width. Keep `overflow-x: clip` on the line. Without it
a finger can drag the page sideways.

**The map's sheet.** `rise` and `sink` in [map.js](public/app/map.js) slide
it. A leaving copy starts from where a drag or unfinished slide left the
sheet. When a bus's sheet becomes a stop's, both happen in one draw and
`isSwap` skips the slide. Measure what the camera must clear with `atRest`,
never mid-slide. See [web-map-start.test.js](test/web-map-start.test.js).

## Add a component

```js
import { html } from '/assets/ui.js';
import { t } from '/account/dom.js';

export function Saved({ label }) {
  return html`<span>${t('Saved as {0}', label)}</span>`;
}
```

Use [ui.js](public/assets/ui.js) for Preact, hooks and shared state.
Give a view one main button, `btn accent`. Every other one is `btn ghost`.
Replace a `store()` value with a new object and subscribe with `useStore()`.
Keep one [profile](public/account/profile.js) across components. Use
[site.css](public/assets/site.css) for shared colours and type. On wide
screens [useSkyEnd](public/account/sky.js) tracks everything above the
horizon because a notice can move Today without resizing the body.

Add each English key to [zh.js](public/assets/zh.js).
[web-i18n.test.js](test/web-i18n.test.js) catches missing translations
and English in templates. For a sentence containing trusted link markup
use `Rich`. For a button or variable node use `Fill` with
`t('… {0} …', MARK)`. Keep variable data out of raw HTML. Use
`announce` for a short change in meaning. A ticking card would otherwise
make a screen reader repeat the whole answer.

## Loading and offline updates

1. List every initial module in the page's `modulepreload` links. Each
   level discovered late costs another network round trip. Load the
   modules a deferred view needs together with `import()`. A failed
   import needs a fresh URL to retry ([ADR 0021](../../docs/adr/0021-web-app-loading.md)).
   Leave the landing and account fonts out of preload to avoid delaying
   first paint. Chinese pages get a preload header for the dictionary.
2. Add new app modules, including deferred ones, to `SHELL_FILES` in
   [sw.js](public/sw.js). Deploy computes the hashes. [shell.ts](../api/src/site/shell.ts)
   supplies them to the service worker. An install waits for every file
   to match and keeps each open page on one shell. The next launch uses
   the update ([ADR 0030](../../docs/adr/0030-kept-shell-first.md)).
   Check [web-sw.test.js](test/web-sw.test.js) and
   [web-sw-worker.test.js](test/web-sw-worker.test.js).
3. Vendor dependencies only through the pinned [vendor scripts](../../scripts/vendor)
   for Preact and htm, MapLibre and PMTiles, or Mediabunny. Check
   [SHA256SUMS](public/vendor/SHA256SUMS). Keep map library versions in
   [map-files.js](public/app/map-files.js). The [CSP](../api/src/http.ts)
   permits blob workers only on Admin for video export.

### The first card

Before a service worker controls the page, [early.js](public/app/early.js)
can start the launch requests before the module graph arrives. Consume
them once in `takeEarly`. [timing.js](public/app/timing.js) schedules Now
every 30 seconds while visible and Today at most every two minutes in
ordinary polling. Check changes with [web-timing.test.js](test/web-timing.test.js).
[pressed.js](public/app/pressed.js) keeps a pending removal or Undo ahead
of lists requested before the change. Test a late reply as well as a
failed write.

### Cache boundaries

The shell opens immediately. Identity, card and day go to the network
first. Keep answers separate by destination and place. A cached reply
carries `x-terminus-cached`. Use it with the server Date for clock skew,
dim old times and fall back to [the offline plan](public/app/offline.js).
Sign-out, deletion and 401 invalidate saved replies. Check ownership again
after a fetch because another tab can change accounts meanwhile.

Cache only JSON for campus data to exclude captive portals. Revalidate
with the ETag after an hour. The Cache API cannot store a 206, so keep
the whole street archive and serve ranges from it. Let the map draw
before the full download and use `no-store` so Chromium won't stall range
requests behind it. Skip the download under Data Saver. Advance downloads
require known Wi-Fi or Ethernet and an idle connection. Defer the weekly
check on known mobile data.
