# terminus for Android

Kotlin, Compose and Glance for Android 12 or later. The app has five
tabs, a MapLibre campus map and optional leave reminders. Pair with
a QR code, a typed code or a `https://terminus.run/pair` link.

The three home-screen widgets show when to leave, favourite destinations
or nearby buses. From 4×2, the nearby widget includes the opposite stop.
It shows clock times. With exact alarms it also shows minutes for buses
under 15 minutes away and redraws as each minute passes.

## Run against the stub

Start [the stub](../../docs/guides/development.md). Use Java 21 and run
these commands in this directory before opening the app.

```sh
adb reverse tcp:8787 tcp:8787
./gradlew :app:installStableDebug -PapiBase=http://localhost:8787
```

For [benchmarks](../../docs/guides/performance.md), assemble with
`:app:assembleStableDebug -Pbenchmark -PapiBase=http://localhost:8787`.

### Connect to a deployed site

| Install with `./gradlew` | Package | Default server |
| --- | --- | --- |
| `:app:installStableDebug` | `sh.rcn.terminus` | `terminus.run` |
| `:app:installBetaDebug` | `sh.rcn.terminus.beta` | `beta.terminus.run` |

Beta installs alongside stable and has its own accounts.

Each flavour ships one site. Debug builds add the stub through
`adb reverse` or the emulator host. A fixed `-PapiBase` build offers only
that address. Settings → About → Developer is visible in debug and beta
builds. Tap the version seven times in stable releases. The stub uses its
own sign-in. See [Servers.kt](app/src/main/java/sh/rcn/terminus/Servers.kt)
and [addresses](../../docs/operations/addresses.md).

## Test a change

Run `./gradlew :app:ktfmtFormat` and the [Android CI checks](../../docs/guides/testing.md#native-checks).

[app/build.gradle.kts](app/build.gradle.kts) checks arm64 release sizes for
the whole APK, dex, native libraries and resources. Investigate growth
before raising `largestApkKb` and explain any increase in the commit.
Both flavours need release builds to exercise R8 and resource shrinking.

Keep testable logic outside composables. The JVM tests declare fixtures,
resources and Kotlin source text as Gradle inputs. Add any new files
they read at run time or a cached pass can hide a change.

[RealPhone](app/src/test/java/sh/rcn/terminus/phone/RealPhone.kt) runs
the real view model, Store and notifications with replies under test
control. Use it for a press followed by replies in the wrong order.
Keep `isReturnDefaultValues` and the android, androidx and kotlinx test
stand-ins. [WalkTest](app/src/test/java/sh/rcn/terminus/phone/WalkTest.kt)
splits 300 random seeds across four classes because Gradle schedules
whole classes per fork. Run all four with

```sh
./gradlew :app:testStableDebugUnitTest --tests '*.WalkTest*'
```

Put each phrase in [English](app/src/main/res/values/strings.xml) and
[Chinese](app/src/main/res/values-zh/strings.xml). Escape apostrophes
as `\'`. Lint checks for missing translations.

## Update dependencies

After editing `gradle/libs.versions.toml`, run
[android-deps.sh](../../scripts/android-deps.sh) from the repository root.
The [Dependabot workflow](../../.github/workflows/android-deps.yml) does
this on its own PRs. Use the PR number if that run failed.

```sh
scripts/android-deps.sh      # this checkout
scripts/android-deps.sh 42   # PR 42 in a worktree under build/
```

Allow about 15 minutes. Review the changes before using the printed
commit and push commands.

1. Gradle writes the app and plugin locks and `gradle/verification-metadata.xml`.
   Start from an empty Gradle home. A warm cache misses downloads that
   a fresh CI runner needs and may include local signing properties.
2. [android_deps.py](../../scripts/android_deps.py) checks new hashes
   against published SHA-1s, rejects changes to known hashes and covers
   `aapt2` for Linux, macOS and Windows.
3. A second empty home verifies the build with R8 and `resolveAll`.
   [ADR 0028](../../docs/adr/0028-ci-jobs-split-by-what-they-hold.md)
   explains why Gradle never gets the push token.

The wrapper pins Gradle itself with `distributionSha256Sum`.

Keep both repository lists in [settings.gradle.kts](settings.gradle.kts)
aligned because plugin management runs first. Google Maven supplies
Android, Google and AndroidX groups. Google's mirror of Maven Central
supplies the rest, including Kotlin plugin markers and the ktfmt jar.
Central itself comes last, for a file the mirror doesn't have. The root
[build file](build.gradle.kts) uses `apply false` to pin AGP's built-in
Kotlin version and overrides vulnerable plugin and lint dependencies.

Keep `kotlin-stdlib-common` excluded. It is empty from Kotlin 1.9.20
and only stays in the graph while the lock pins `kotlin-stdlib`.
Regenerating the lock would drop it and break the next build.

### Maven Central returns 429

Central limits requests by address, and GitHub's runners share theirs with
other projects. So the mirror comes first. It serves the same files, and
`gradle/verification-metadata.xml` checks their hashes whichever sent them.
If the mirror fails with an error other than 404, Gradle stops instead of
asking Central.

[gradle.properties](gradle.properties) raises resolution attempts to six
with a 2 s initial backoff. Gradle reads the internal
`org.gradle.internal.repository.max.tentatives` and
`org.gradle.internal.repository.initial.backoff` through `systemProp.`
or `-D`. Network retry flags don't reach dependency resolution.
Check against a 429 response after a Gradle upgrade because
`ErrorHandlingModuleComponentRepository` can change those names.

## Packaging and push

- Without `TERMINUS_*` signing properties a release stays unsigned.
  Releases ignore `-PapiBase`. [release-beta.sh](../../scripts/release/release-beta.sh)
  sets `-PbetaVersion` from the next stable version and commit count.
- Keep both languages in the Play bundle (`bundle.language.enableSplit = false`)
  so people can choose Chinese on an English phone.
- Build APKs separately from the bundle. Splitting by CPU and compressing
  MapLibre's native libraries saves space, but AGP refuses bundles with
  CPU splits enabled.

Push (Firebase Cloud Messaging) needs the Firebase app's config at
`app/google-services.json`, downloaded from the terminus Firebase project.
Each flavour reads the entry for its own package, so the beta has push once
`sh.rcn.terminus.beta` is added to the project and the file downloaded again.
It's kept out of git; the build reads it into `BuildConfig.FIREBASE_*` and the
app sets Firebase up in code (no Google Services Gradle plugin). Without it the
app builds and works as on a phone without Play services: its own alarms and
refresh, no push. The dev stub pushes for real when
`.private/fcm-service-account.json` is present, and `GET /__stub/push` lists
the devices that registered.

## Requests and storage

[Api.kt](app/src/main/java/sh/rcn/terminus/Api.kt) gives background
requests 2 s to connect, 7 s to read and 9 s overall to fit a broadcast.
Cancellation disconnects the exchange. Keep new POSTs out of
`harmlessTwice` until a replay is safe. HttpEngine can repeat a request
on a broken reused connection. A fixed-length body prevents rewinding
a request that could create a second account.

[ProfileSaver](app/src/main/java/sh/rcn/terminus/ProfileSaver.kt) groups
stepper changes over 400 ms. Preserve unknown profile fields and replay
only local changes on a 412. Check a lost reply with a read. Never resend
a possibly successful write just because its reply failed.

`TokenRoom.before` checks for 256 kB free and a usable Keystore key
before consuming a code. Store commits the encrypted token synchronously
so process death after pairing can't lose it. Check both token and
request order before caching a result. A widget can finish after the app.
Keep WorkManager's custom initialisation so a full disk delays background
work without preventing the app from opening.

## Screens and permissions

See [ADR 0023](../../docs/adr/0023-android-refresh-on-alarms.md) for
widget and alert scheduling. Follow [window sizes](../../docs/guides/window-sizes.md)
for rails, panes and compact headers.

### Activity and links

- **The activity is never recreated for dark mode or the language**
  (`onConfigurationChanged`), so Compose redraws with no blank screen.
  Android 12 has no per-app language: there `Lang.wrap` applies it in
  `attachBaseContext` and the activity restarts (`recreateOn12`).
- **Links.** The activity is exported, so a `terminus://to` link (a place
  looked up) is taken only from the app's own widgets; another app could
  otherwise add places with names of its choosing.
- **Updates.** At most once a day the app asks the website for a newer
  version, but not when Play installed it (`installedFromPlay`): Play
  updates it itself, and gets a release only after review, so the site's
  version would be announced early.

### Drawing the screen

- **Theme** (`ui/Brand.kt`). `surfaceVariant` differs from every container
  colour: Material picks a card's text colour by matching its background in
  the scheme, and a tie with `surfaceVariant` turns every card's text grey.
  The theme's content sits in a `Surface`, without which a `Text` with no
  colour is black in the dark. Every colour over the sky (`SkyInk`), the
  late red and warning amber too, reads at 4.5:1 over any hour's sky (large
  words 3:1).
- **The map** (`ui/MapScreen.kt`) is a TextureView, not a SurfaceView, so
  it fades with the tab. The pan limits (`PanLimit`) are worked out for the
  zoom the map is at, so they're loosened while the code moves the camera
  (`MapCover.loosened`): from further out, on a window wider than a phone,
  they'd hold the centre away from campus. A bus is an icon, not a circle,
  so a bus at a stop can sit beside the dot, turning with the road. Only
  `BusLayers` reads the frame clock, so a sliding bus redraws three layers
  and not the map. A screen reader can't reach the stops or buses, so the
  map says so and offers the same as a list on the Stops tab.

### Navigation and gestures

- **Back** between a page and the one under it is Android's own
  cross-activity animation (AOSP's `DefaultCrossActivityBackAnimation`),
  drawn by `PageStack` (`ui/PageStack.kt`) rather than by a transition, so the
  swipe and the release each keep their own curve.
- **Back between tabs** returns to the tab you came from (`TabTrail` in
  `ui/Tabs.kt`), each tab once, then to Now, and only then leaves the app. A widget or
  notification starts a new trail. A page opened from another tab goes back
  to that tab while it is still the one before, and otherwise to the Stops
  list. The page's own Back button always goes to the list, as on the
  website.
- **Scroll across layouts.** Stops and Settings share each page's
  `ScrollState` by key between the one-pane and two-pane layouts
  (`PaneScrolls`): the other layout draws the page in the same frame the
  first lets it go, before saved state would be handed over.
- **Pull to refresh** (`ui/BusPull.kt`) runs its loop as a job, not an
  effect keyed on a flag: the loop ending and a touch starting it again
  inside one frame leave the flag as it was, and a pull would stay at
  "Checking…" for good.

### Setup and sheet motion

[Motion](../../docs/guides/motion.md) has the timings shared with the web
and iPhone. `SetupMotion` holds them in plain Kotlin. A `Piece` says how far
along it is at a time in milliseconds.

- **One clock.** `Moves` runs the current move. Pieces read it while drawing
  in a `graphicsLayer`, so moving recomposes nothing. Starting the next move
  puts the last one at its end.
- **The new screen draws in its usual frame.** `App` names the screen
  (`Showing`) and starts the move (`SetupMotion.between`) in the composition
  that draws it. The waits `start_tap_next_screen`, `onboarding_step` and
  `onboarding_first_card` therefore keep their meaning. That frame draws two
  screens ([measured cost](../../docs/reports/performance/README.md#setup-motion-on-android)).
- **The old screen** stays composed until it is gone (`Moves.leaving`), with
  its last values and no input. A tap on one leaving over the new screen,
  as with Back from sign-in or pairing, ends the move. A part made `inert`
  gives up focus only if it holds it, so the next step's heading keeps the
  focus it asks for.
- **The welcome screen ignores the keyboard.** Sign-in and pairing open it
  while the welcome screen is still drawn, so padding that includes the
  keyboard (`safeDrawingPadding`) would squeeze it mid-slide.
- **Backgrounds.** The tabs' `Scaffold` has none, so the leaving screen shows
  under Now. The `Surface` behind every screen supplies the page colour.
- **Setup's buttons** are one row outside the steps in `OnboardingScreen`.
  The current step supplies its label and look through `StepBar`.
- **What starts no move.** The last screen is remembered, not saved, so a
  launch, a restored process and a recreated activity (a new language or
  text size) stay still. A resized window is handled in place and a move
  carries on. Phones under 600 wide stay upright. Adding an email from
  Settings, giving up a sign-in, signing out, opening setup from the tabs
  and ending setup on another tab are cuts. So is everything with animations
  off (`animationsOff()`).
- **In a wide window** the road's bus is cut off at the sky's leading edge
  until it drives in, because the rail sits beside the sky.
- **The map's sheet** (`ui/OpenSheets.kt`). The last stop or bus stays drawn
  while leaving (`drawn`). Each opening is a new sheet (`opened`), so one
  opened during the slide starts afresh. One dragged off is already below
  the edge and isn't seen leaving. A leaving sheet, like the closing
  Elsewhere search, takes no taps or keys and is hidden from TalkBack
  (`outOfReach`).
- **Today's rows** (`ui/TodaySlots.kt`). A removed class and its Undo line
  share one slot, so one fades into the other in place. An expired line
  stays in the list as `folding` until it has shrunk away.

### Permissions and account changes

- **Location.** After two refusals Android stops showing its dialog. The
  app tells that from a dialog closed with Back by whether Android would
  have explained itself before the ask and whether the dialog paused the
  app (`Onboarding.kt`, `LocationAsk.kt`), and then sends you to the app's
  settings page.
- **Signing out** cancels every request for the account together (one
  `SupervisorJob` per view model), and `Store.saveAnswer` drops a reply
  asked for with a token that's gone, so nothing of the old account lands
  after.

## Glance widget limits

- A `Row` or `Column` holds at most 10 children, so gaps are padding
  rather than Spacers, long lists sit in nested Columns, and a row has at
  most 8 buttons (`WidgetModes.MAX_BUTTONS`) or pager dots.
- It can't measure text: how many buttons fit a row is estimated at
  7.2 dp a character, 28 dp of padding each and 6 dp between
  (`WidgetModes.fitting`), as a button cut in half is worse than one
  fewer. It can't colour part of a line either, so the headline is three
  Texts in a row.
- A weighted `Text` beside the clock's RemoteViews gets no width, so it
  sits in a `Box`. The home screen's sizes come a fraction short of whole
  dp, so a layout counts a dp to spare (`NearbyFit.of`).
- `SizeMode.Exact` composes once per size, so what's read is shared
  between sizes (`Latest`). A running Glance session only sees a new answer
  through its state, so `redrawWidgets()` bumps `VERSION`.
- A widget's pictures share a memory budget: the sky is drawn at most
  2.5 px per dp. Its words' colours are fixed per theme rather than
  following the phone's, since the sky is a picture drawn for one theme
  and the words must change with it at the same redraw.
- Each button's PendingIntent has a URI of its own per widget and mode,
  or they'd share one.

## Where things are

Paths below start in [the app package](app/src/main/java/sh/rcn/terminus).

| Source | Responsibility |
| --- | --- |
| `Api.kt` | The API client and the answer types |
| `MapData.kt`, `MapFiles.kt`, `ui/MapScreen.kt` | The map: its data, what it keeps for offline, and the screen |
| `ui/` | The app's screens |
| `widget/` | The widgets and their refresh schedule |
| `LeaveAlerts.kt`, `LiveService.kt` | Heads-up and live notifications |

Release builds are signed with a key kept outside the repo; see
[`scripts/release/release.sh`](../../scripts/release/release.sh). They come as one APK per
CPU type (arm64, 32-bit ARM, x86_64): `terminus-<v>.apk` is the arm64 one,
which the website serves by default; the app's update button asks for its
own type (`/download/android?abi=`). Play builds from the bundle and splits
by itself.
