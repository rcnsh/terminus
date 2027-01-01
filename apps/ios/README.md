# terminus for iPhone and Apple Watch

The SwiftUI app runs on iOS 17 and later. It embeds the watchOS 11 app,
complications, WidgetKit widgets, a Live Activity and a notification service.
[project.yml](project.yml) defines targets, schemes, plists, entitlements
and signing groups. Regenerate the project after changing it.

## Build and run

From this directory on a Mac with Xcode and XcodeGen, run

```sh
scripts/fetch-maplibre.sh
xcodegen generate
```

[fetch-maplibre.sh](scripts/fetch-maplibre.sh) checks the published
SwiftPM SHA-256 before putting MapLibre in `Vendor/`. It uses the release
the Mac builds from source. The run and test scripts do both steps for you.

Start [the dev stub](../../docs/guides/development.md) before first launch.
[run.sh](scripts/run.sh) takes `[udid] [server]`, builds into `build/dd`
and launches on the selected simulator. It defaults to the booted device
and `http://localhost:8787`. Passing `default` as the server uses the
build's own address.

| Task | Entry point |
| --- | --- |
| Install on a phone or make an IPA | [SIDELOAD.md](SIDELOAD.md), `scripts/sideload.sh [--ipa]`, select with `TEAM` and `DEVICE` |
| Build into `build/bench` | [bench-build.sh](scripts/bench-build.sh) and [performance](../../docs/guides/performance.md) |
| Draw the opaque App Store icon | `swift Support/make-icon.swift`, add `beta` for the BETA band. The script holds its own copy of the shapes and colours in [mark.svg](../web/public/assets/mark.svg), so change both together |
| Check the unsigned Release build | [Native checks](../../docs/guides/testing.md#native-checks) |

## Unit tests

Use [unit-tests.sh](scripts/unit-tests.sh) with a simulator UDID or
`booted`. The **Terminus Unit** scheme leaves UI tests unbuilt. The main
Terminus scheme also runs UI tests unless given `-only-testing:TerminusTests`.

```sh
scripts/unit-tests.sh
scripts/unit-tests.sh booted NoteTests OpeningTests/testALinkToThePlanAsksOnce
scripts/unit-tests.sh booted 'TodayAgeTests/aListOfNoKnownTimeIsOld()'
scripts/unit-tests.sh booted 'aSlowAnswerAloneIsNoWrongClock()'
scripts/unit-tests.sh "$FIRST_PHONE,$SECOND_PHONE"
```

Keep the parentheses on Swift Testing names. Omit the suite for a free
function. Xcode accepts filters matching zero tests, so
[test-names.py](scripts/test-names.py) checks each against the result
([regression test](../api/test/ios-test-names.test.js)). Builds land in
`build/dd`, logs and results in `build/unit-tests-1.log` and
`build/unit-tests-1.xcresult` with a second pair for two devices.

The run, unit and UI scripts share `build/dd`, so start one after the other
in a worktree. Apple's compiled modules are shared by every worktree in
`~/Library/Caches/terminus-xcode`. Delete that folder if a build fails on
a stale module after an Xcode update.

Give a Simlock lease by UDID. For a whole run only, a second lease runs
everything outside `FIRST` alongside the first. Return it afterwards.
Xcode parallel testing would clone devices outside the lease pool.
Balance the two parts by [suite times](scripts/test-times.py).

### Wait for the result

[FakeServer](Tests/FakeServer.swift) provides `until` for a condition and
`quiet` for ten consecutive 10 ms turns without requests or replies.
For a delayed save, retry or location timeout, pass the timer's duration
to `quiet(for:)`. A bare call can finish before the timer fires. Move
`AppModel.noteClock` with a `HeldClock` and `pass` as
`testANoteStaysTheTimeItIsGiven` does in
[NoteTests](Tests/NoteTests.swift).

The host app runs its own screens beside the tests. Keep a replaceable
shared object such as `Locator.shared` in view `@State` so a test swap
doesn't redirect the live view. The welcome screen opens a connection.
Every unit-test scheme points it at `http://127.0.0.1:9`. Tests reject
a non-local address. Override with `TEST_RUNNER_TERMINUS_API_BASE`.

### CI

[apple.yml](../../.github/workflows/apple.yml) builds once in
`ios-unit-build`. Three `ios-tests` jobs boot simulators during that build
on separate runners and [fetch the compiled tests](scripts/ci-built-tests.sh).
The first two take `ONE` and `TWO`. New suites run in `rest` automatically.
Balance by suite times because runner speeds vary. The Mac job takes the
builder's slot to stay within five macOS jobs.

Booting beside compilation on the same runner slows both. The
`ios-builds` job finishes Release before watch tests. Simulator tests
use ad hoc signing for keychain access. Keep the shutdown step so Xcode
helpers can't hold the job open. [test-failures.py](scripts/test-failures.py)
reads phone and watch result bundles and prints failures with line numbers.

## UI tests

Run [ui-tests.sh](scripts/ui-tests.sh) with `[udid] [suite]` on Xcode's
own simulator set. CI omits this suite. It fails on the iPhone Duo,
where XCUITest sees only the inner screen. A full run takes about 35 minutes.
Inspect `build/shots` and `build/ui-tests.xcresult` after the run. The next
run clears both.

The script starts its own stub on `PORT` (default 8799) and stops that PID
on exit. Set the time and hours in each suite with
[UITestSupport](UITests/UITestSupport.swift) using `/__stub/reset`,
`/__stub/at`, `/__stub/freeze` and `/__stub/class?in=N`.

## Safe areas and rotation

[WindowWidth.swift](Sources/App/UI/WindowWidth.swift) measures the whole
window including safe areas. Ask iOS to reconsider rotation when folding
changes panels. See [window sizes](../../docs/guides/window-sizes.md).

- Apply `keyboardRoom()` to each separately hosted navigation page.
  After rotation iPadOS can reserve a dismissed keyboard's space again.
- `listPaneRoot()` ignores a trailing inset meant for the whole window,
  including the Duo status bar and rail.
- The Duo simulator's location prompt ignores taps while folded. Unfold
  it to answer.
- With a side status bar, `MainTabs` defers top-edge system gestures so
  the map pills take taps. Under an iPad tab bar leave 8 points above
  the pills instead of SwiftUI's default 20.

## Setup motion

Follow the [shared motion rules](../../docs/guides/motion.md).

- A late card joins the current stage in [Motion.swift](Sources/App/UI/Motion.swift).
  Give the first step and its skeleton one stage so a late profile
  replaces the skeleton without replaying the entrance.
- `ScreenTrail` treats a screen as arriving for two seconds after it
  replaces another. An opening plays once per install.
  Later launches and language changes stay still. Delay setup’s
  background until the welcome stripes have left.
- Let the system push the pairing page. The compact tab bar fades in.
  Leave the regular-width bar visible because hiding it shifts the page.

## Shared code and extensions

[Shared](Sources/Shared) builds for the phone, extensions and watch.
Edit [files shared with the Mac](../../docs/guides/repo-map.md) here and
build both apps. The watch also compiles the phone's
[NearbyCells](Sources/App/Nearby/NearbyCells.swift) and
[Locator](Sources/App/Model/Locator.swift).

The phone and extensions use the app group for the answer, day, nearby
board and settings. The beta has its own group. The device-only keychain
token becomes readable after first unlock. Treat an earlier miss as
temporary. A widget retries in five minutes. Without the group entitlement
only the app can read its token.

[AppModel](Sources/App/Model/AppModel.swift) advances its session on
account changes. Drop replies from older sessions and reset Settings
and Map even when their tabs are closed. [ProfileSaver](Sources/App/Settings/ProfileSaver.swift)
serialises edits and replays pending changes on a confirmed save. A lost
reply gets one read to check what persisted before reporting failure.

[MapLayers](Sources/App/Map/MapLayers.swift) gives names their own source
so offline font loading cannot hold up the stops. Keep invisible collision
dots ahead of names and draw routes in campus order. Bus motion uses a
clock that counts sleep so stale positions jump on wake.

[TripSync](Sources/App/System/TripSync.swift) reconciles widgets, reminders
and the Live Activity after a fetch. Keep push completion on the main actor.
[LiveIntents](Sources/Widgets/LiveIntents.swift) also belongs to the app
target because End update runs there. [NearbyWidget](Sources/Widgets/NearbyWidget.swift)
and [WidgetProvider](Sources/Widgets/WidgetProvider.swift) do too, so unit
tests can build real timelines. [SystemTests](Tests/SystemTests.swift)
checks the activity against [server fixtures](../../fixtures/live-activity.json)
so alternating updates agree. See [notifications](../../docs/internals/notifications.md).

## Strings

Use literal `L("…")` or `LocalizedStringResource("…")` phrases.
Run `python3 -I scripts/strings.py` to reuse Android and Mac translations,
then add missing phrases in [Support](Support/zh-Hans.lproj) and run
`python3 -I scripts/strings.py --check`. A phrase has one translation
across tables. Use the screen’s table (e.g. `Now.strings`) and put shared
phrases in `Localizable.strings`. Number reordered arguments as `%2$@ … %1$@`.

Keep the parent Support folder as the XcodeGen source so translations form
variant groups. The watch takes all tables except the phone's
`InfoPlist.strings` and uses `Watch.strings` for its own words. Widget
intent titles use the system language through `Widgets.strings`. Watch
colours always use dark variants. UIKit availability cannot identify
dynamic colour support on watchOS.

## Apple Watch

[App](Sources/Watch/App) and [complications](Sources/Watch/Widgets) share
[Common](Sources/Watch/Common). See [ADR 0016](../../docs/adr/0016-apple-watch.md).
watchOS ignores custom URL protocols, so [watch tests](WatchTests)
replace `Api.load` directly.

Use a watch simulator in Xcode's default set when Simlock has no paired
runtime. Choose an installed device type and runtime, create a uniquely
named watch for this run and delete only that watch afterwards. For the
[UI suite](WatchUITests), start a stub first and set its port and the
watch UDID.

```sh
TEST_RUNNER_TERMINUS_STUB=http://127.0.0.1:$PORT xcodebuild test \
  -scheme "Terminus Watch" -destination "id=$WATCH" -only-testing:TerminusWatchUITests
```

Screenshots are result attachments. Debug launches accept the phone's
`TERMINUS_API_BASE`, `TERMINUS_RESET=1`, `TERMINUS_TOKEN` and `TERMINUS_LANG`.
For a simulator launch via simctl, prefix environment names with `SIMCTL_CHILD_`.
`agent-device open` drops these variables on the phone too, so make the first
launch with `simctl launch`. To drive a watch by hand, open Xcode's DeviceHub.
Set a watch simulator's text size with
`defaults write -g UIPreferredContentSizeCategoryName`.

| Debug variable | Screen |
| --- | --- |
| `TERMINUS_VIEW` | `nearby` or `place:<key>:<label>` |
| `TERMINUS_SHOW` | `targets` or `complications` to inspect all families without editing a face |
| `TERMINUS_SCROLL` | `ground` for Now's steps or `foot` for the bottom |

To test hand-off, pair the simulators (`xcrun simctl pair "$WATCH" "$PHONE"`),
install the phone app and its embedded `Watch/TerminusWatch.app` on their
respective devices and point both at the same stub. Open the watch app,
then Settings → Devices → Set up your watch on the phone.
[WatchLink](Sources/App/System/WatchLink.swift) sends context and a
message because simulators drop `transferUserInfo`. Ignore already tried
codes and codes older than ten minutes. Queue a replacement received
during redemption and respect a concurrent unpairing.
