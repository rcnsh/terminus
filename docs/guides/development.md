# Run terminus locally

Use the real Worker with fake feeds and an in-memory database. From a
fresh checkout with Node 24 and the pinned pnpm, run these at the root.

```sh
pnpm install
node apps/api/scripts/dev/dev-stub.mjs
```

Open [localhost:8787/__stub/session](http://localhost:8787/__stub/session)
to sign the browser in as the test rider and land in the app. Restarting
the stub resets the database.

The test rider lives at PGP and has GEA1000 at UTown in 50 minutes.
Three buses travel each route, moving every 18 seconds. `TEST67`,
`TEST78` and `TEST89` each pair one phone, Mac, browser or watch with an
iPhone's setup. A browser made `TEST22`, on a setup of three devices and a
watch. `TEST55` is for a setup that is full. Each code works once.

## Pick a scenario

[dev-stub.mjs](../../apps/api/scripts/dev/dev-stub.mjs) takes environment
variables. Use a free port per checkout and stop only your own process.

```sh
PORT=8790 STUB_HOURS=real STUB_NOW=2026-10-07T13:30:00Z CLASS_IN_MIN=20 node apps/api/scripts/dev/dev-stub.mjs
```

| Option | Effect |
| --- | --- |
| `PORT` | HTTP port, default 8787 |
| `STUB_HOST` | Defaults to loopback. `0.0.0.0` exposes the test server on your network. Use only on a trusted network. |
| `STUB_TLS` | Directory with `localhost.key` and `localhost.pem`. Also serves HTTPS on the next port. Trust the CA on the device for iOS Web Push. |
| `STUB_NOW` | Start at an ISO timestamp. The example is 21:30 Singapore time on a Wednesday. |
| `STUB_HOURS=real` | Apply actual operating hours. By default every service runs all day. |
| `CLASS_IN_MIN` | Minutes until the test class |
| `STUB_ADMIN=empty` | Empty dashboard instead of sample data. Open `/admin/` with token `dev`. |

Fake NUSMods modules have a Monday lab, Tuesday online tutorial, Wednesday
lecture (at Duke-NUS for GMS modules) and Thursday hybrid seminar. Try `XX9999` for a missing module,
`DOWN1000` for a 502, `TBA1000=LAB:1,TUT:1,LEC:1` for venues NUSMods does not have yet and a tutorial online in odd weeks,
or `BIG1000=WS:1` for more classes than a profile holds. Public buses include both live and timetable rows.

**External calls.** If `.private/fcm-service-account.json` exists, Android
pushes can reach real devices. Web Push uses a fresh key on each run.
For visit counter tests use a made-up 32-hex-digit `WEB_ANALYTICS_TOKEN`
and block external requests to keep the browser from fetching Cloudflare's script.

## Inspect a trip or change the clock

```sh
curl -fsS -X POST 'http://127.0.0.1:8787/__stub/class?in=15'
curl -fsS http://127.0.0.1:8787/__stub/trips
```

All paths below start with `/__stub/`. The `Date` header follows the test
clock. Changing time with `at`, changing hours or resetting also clears
cached answers and feed gates.

| Method | Path | Effect |
| --- | --- | --- |
| GET | `feeds` | Cumulative arrivals and LTA calls per stop, buses per service including recorder calls. [Compare client changes](../operations/feed-limits.md). |
| GET | `trips`, `push` | Trip storage and alarms, or sessions with push tokens masked |
| POST | `freeze`, `thaw`, `skip?min=N` | Hold, resume or advance time |
| POST | `at?t=<ISO>`, `hours?real=1`, `reset` | Set time, use real hours, or restore startup clock and hours and any `TEST…` code that was used |
| POST | `class?in=N` | Move the test class |
| POST | `nusmods?moved=1` | Move the fake modules' lab to Friday, as if NUSMods changed after a preview. `moved=0` or `reset` puts it back. |
| POST | `timelapse?minutes=N` | Name the stub's service date for the recorder, then advance and record fake buses. Count its calls with `feeds`. |
| GET | `session` | Sign the browser in as the test rider and open the app |
| POST | `session` | Create a test session for a debug client. Keep its token private. |
| GET | `session?devices=…` | Sign the browser in on a new setup of that kind, except `watch` |
| POST | `session?devices=…&platform=…` | Create that setup and reply with the token of one of its devices |
| POST | `pair-code?devices=…&platform=…` | Create that setup and reply with a fresh code made by that device |
| POST | `restore-ticket?devices=…&platform=…` | Create that setup and reply with a restore ticket of that phone |

`devices` is `one`, `watch` (one iPhone and its watch), `several` (a watch and
a browser among them) or `full`. `platform` is `ios`, `android`, `mac` or
`web`. Left out, they are `one` and `ios`.

## Run a client

Point the build at the stub **before first launch** to avoid real feed
calls. Check `curl -fsS http://127.0.0.1:8787/` on the host first.

- **[Mac](../../apps/macos/README.md)** Set `TERMINUS_API_BASE=http://localhost:8787`.
- **[Android](../../apps/android/README.md)** Build with `-PapiBase=http://localhost:8787`
  and use `adb -s <serial> reverse tcp:8787 tcp:<host-port>`. Remove
  forwarding afterwards with `adb -s <serial> reverse --remove tcp:8787`.
- **[iPhone](../../apps/ios/README.md)** Set debug launch variables in
  Xcode. UI tests start their own stub. Clear any persistent simulator
  environment overrides after testing.

| iPhone debug variables | Scenario |
| --- | --- |
| `TERMINUS_API_BASE`, `TERMINUS_RESET=1` | Local server URL and a fresh install |
| `TERMINUS_TOKEN`, `TERMINUS_TICKET` | Start with a stub session, or with a restore ticket a backup brought |
| `TERMINUS_LANG`, `TERMINUS_THEME`, `TERMINUS_SKY` | `en/zh/auto`, `light/dark`, `night/dawn/day/golden/dusk` |
| `TERMINUS_NEW_TO_NUS`, `TERMINUS_ALERTS`, `TERMINUS_LIVE` | New student, leave alerts or Live Activity |
| `TERMINUS_SLOW=5` | Make [setup's moves](motion.md) five times as long to record and read frame by frame |
| `TERMINUS_VIEW=nearby`, `TERMINUS_OPEN_STOP` | Open Nearby or a stop code |
| `TERMINUS_MAP_SVC`, `TERMINUS_MAP_STOP`, `TERMINUS_MAP_BUS=1` | Select a service, stop or the first bus |

For [Simlock](https://callstackincubator.github.io/simlock/docs/introduction)
devices use the leased device's tools. See [Linux containers](cloud.md)
for browser and SDK limitations.

## Screenshots

The stub serves [web files](../../apps/web/public/) directly. For a street
background run `scripts/map-tiles.sh --dry-run` and copy the contents of
`build/map/` into `dev/map/`. Without it only stops and routes draw.

Protomaps deletes a build after about a week, and the dry run then stops
because the locked one is gone. Commit any changes of your own to
`scripts/map-tiles.lock`, then run `scripts/map-tiles.sh --update` instead.
It builds the newest map into `build/map/` and uploads nothing, but rewrites
the lock. Undo that with `git checkout scripts/map-tiles.lock` unless you are
[refreshing the street files](../internals/map.md#refreshing-the-street-files).

```sh
pnpm exec playwright install chromium-headless-shell
node apps/api/scripts/dev/shot.mjs http://localhost:8787/ /tmp/site.png --scheme dark --width 390
```

Use `--wait <selector>` or `--operator dev` for the dashboard. In Playwright
block service workers (`serviceWorkers: 'block'`) when checking edited files.
Wait for a URL or element because polling prevents network idle. WebKit
over plain HTTP uses the stub's `tm_dev` cookie. Check the
[window sizes](window-sizes.md) in both themes.

## README artwork

Use Playwright and `cwebp`. In the [artwork sources](../readme/) the client
and feature panels, architecture graphic and code breakdown use `#dark` for
dark mode. The banner, `hero.html`, follows the system colour scheme, and
the link previews, `banner.html` and `social.html`, have one look. Regenerate in order from
the root.

1. `node docs/readme/shots.mjs` captures Now, Buses and the map under the
   stub. For morning shots set `STUB_NOW` and `SHOTS_AT` to
   `2026-10-09T01:26:00Z` and `CLASS_IN_MIN=34`.
2. `node docs/readme/hero.mjs` and `sh docs/readme/features.sh` compose
   the banner, client and feature panels and architecture graphic.
3. `sh docs/readme/loc.sh` draws the language and app breakdown from
   `pnpm loc --json`. `sh docs/readme/render.sh` creates the site's link preview
   and `social.png`, GitHub's social preview, from the iPhone store captures.
   Upload `social.png` by hand under the repository's Settings, Social preview.
