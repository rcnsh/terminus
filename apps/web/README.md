# terminus website

The [Worker](../api) serves [public](public) as written. Pages supply
the HTML frame. Preact components fill placeholders using htm templates.
There is no build step or runtime evaluation of script strings.

## Run and test

From the repository root, run `node apps/api/scripts/dev/dev-stub.mjs`.
Open [localhost:8787/__stub/session](http://localhost:8787/__stub/session)
to open it as the test rider. Reload to see edits. An installed shell can take a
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
| [Account](public/account) | Start page, setup, timetable import, home, places, pairing and widget preview |
| [App](public/app) | Installable web app with four tabs |
| [Pair](public/pair) | Open the app from a QR code or show its code |
| [Privacy](public/privacy) | Summary and [full policy](public/privacy/policy), each with a Chinese copy |
| [Status](public/status) | Feed availability and recent outages |
| [Admin](public/admin) | Reports, errors, usage and what the recorder asked NUS |
| [Not found](public/not-found) | Browser error page served with HTTP 404 |

Admin uses a passkey. Adding one needs `HEALTH_TOKEN` (`dev` locally).
See [monitoring](../../docs/operations/monitoring.md).

## App navigation

[The router](public/app/tabs.js) reads the URL fragment so Back and
reload preserve the tab. [app.js](public/app/app.js) owns the switch.
The last tab stays on screen, out of use, until the next one replaces it
in one step. A tab passed through never opens, so it requests nothing.
The map waits for its first drawing, up to a limit. Cover these in
[web-tab-back.test.js](test/web-tab-back.test.js).

| Tab | Fragment | Entry point |
| --- | --- | --- |
| Now | `#now` or default | [Card](public/account/preview.js) and Today |
| Buses | `#buses`, `#nearby` | [buses.js](public/app/buses.js) shows Nearby, Pinned and Services and parses stop and line pages |
| Map | `#map` | [map.js](public/app/map.js) drives MapLibre in effects |
| Settings | `#settings` | [Settings](public/account/settings.js) shared with Account |

Buses, Map and Settings load on demand. Accept tab presses while
`/api/me` is in flight. Settings waits for identity before reading the
profile. On a 401 stop the tabs before clearing the account. An iPhone
Home Screen install has its own cookies, so it joins with a pairing code
of its own. A shared NUSMods link opens
Settings with the input filled and waits for Import. So does a link
pasted over a timetable. Pasting into setup or an empty timetable starts
the import at once. All use `LinkField` in
[settings-pages.js](public/account/settings-pages.js) and
[importing.js](public/account/importing.js), which asks before the import
when the Worker says it needs confirming.

### Setup and sheet motion

Follow the [shared motion rules](../../docs/guides/motion.md).

- **Outgoing views.** [ghostOf](public/assets/motion.js) copies a form or
  step just before Preact replaces it. The copy on `body` is inert, has
  no IDs and disappears when the animation ends.
- **History.** Give each step an entry. Forward must respect validation.
  Clear old steps on entry and exit so Back cannot reopen finished setup.
- **Crossing pages.** Account sets `terminus.arriving` in tab storage only
  after setup or pairing. Consume it once within 10 seconds. A fresh
  visit through Account skips the entrance. Late content joins the same animation clock.
- **Step marker.** Keep `overflow-x: clip` so moving the marker cannot
  make the page scroll sideways.
- **Map.** [sink](public/app/map.js) copies the sheet where a drag or slide
  left it. Measure camera clearance at rest. Check [sheet swaps](test/web-map-start.test.js)
  for an unwanted second slide.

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
   for Preact and htm, or MapLibre and PMTiles. Check
   [SHA256SUMS](public/vendor/SHA256SUMS). Keep map library versions in
   [map-files.js](public/app/map-files.js).

### The first card

Before a service worker controls the page, [early.js](public/app/early.js)
can start the launch requests before the module graph arrives. Consume
them once in `takeEarly`. [now.js](public/app/now.js) keeps the card and
Today current together: [app.js](public/app/app.js) tells it what happened
and draws what it publishes. It asks for Now every 30 seconds while visible
and Today at most every two minutes in ordinary polling, using the helpers
in [timing.js](public/app/timing.js). Check changes with
[web-now.test.js](test/web-now.test.js) and [web-timing.test.js](test/web-timing.test.js).
[pressed.js](public/app/pressed.js) keeps a pending removal or Undo ahead
of lists requested before the change. Test a late reply as well as a
failed write.

### Cache boundaries

The shell opens immediately. Identity, card and day go to the network
first. Keep answers separate by destination and place. A cached reply
carries `x-terminus-cached`. Use it with the server Date for clock skew,
dim old times and fall back to [the offline plan](public/app/offline.js).
Pairing, unpairing, deletion and 401 invalidate saved replies. Check
ownership again after a fetch because another tab can change accounts
meanwhile.

Cache only JSON for campus data to exclude captive portals. Revalidate
with the ETag after an hour. The Cache API cannot store a 206, so keep
the whole street archive and serve ranges from it. Let the map draw
before the full download and use `no-store` so Chromium won't stall range
requests behind it. Skip the download under Data Saver. Advance downloads
require known Wi-Fi or Ethernet and an idle connection. Defer the weekly
check on known mobile data.
