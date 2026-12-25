# Building and testing the apps

What CI runs for each app, and how to reproduce it. Android, Mac and
iPhone changes reach users only through a release
([releasing.md](releasing.md)).

- Android (CI): `./gradlew :app:ktfmtCheck :app:lintStableDebug :app:testStableDebugUnitTest :app:compileBetaDebugKotlin`,
  and beside it, a job each, `:app:assembleStableRelease` and `:app:assembleBetaRelease` (R8 and
  resource shrinking, unsigned without the keystore) in `apps/android`
  (Java 21), each followed by `:app:checkStableReleaseSize` or
  `:app:checkBetaReleaseSize`, which fails when the arm64 APK has grown
  past `largestApkKb`.
- Android dependencies are locked and hash-checked. On a Dependabot Gradle
  PR, the `android deps` workflow writes the lockfiles and hashes and
  pushes them to its branch. After changing a version by hand, run
  `scripts/android-deps.sh` (or `scripts/android-deps.sh <pr>` for a PR
  the workflow didn't finish) and review the diff. Don't write hashes from
  a warm Gradle cache: CI's cold runners fetch files it leaves out.
  The script (about 15 minutes; `<pr>` works in a worktree of its own)
  writes the lockfiles and `verification-metadata.xml` in one run from an
  empty Gradle home, running every task CI runs (resolving every
  configuration fetches POMs no CI task asks for, and R8 files nothing
  else does); checks each new hash against its repository and adds the
  aapt2 jars for the other systems (`scripts/android_deps.py`), stopping
  on a changed hash for a version already listed; then runs CI's tasks
  again from another empty home with verification on. The empty home also
  keeps `~/.gradle/gradle.properties` (the signing keys) out of the build.
  It leaves the changes uncommitted and prints the commands that push them.
  How the workflow keeps Gradle away from its push token: ADR
  `0028-ci-jobs-split-by-what-they-hold.md`.
  - `kotlin-stdlib-common` is excluded from every configuration: it's an
    empty module since Kotlin 1.9.20, and Gradle keeps it in the graph
    only while the lock pins `kotlin-stdlib`, so writing the locks drops it
    and the next build refuses the lock it just wrote. `resolveAll`
    resolves every configuration (lenient, for their files' hashes), which
    the build tasks alone leave out.
  - `settings.gradle.kts` asks each group of the repository that publishes
    it (Google's Maven for Android, Google and androidx; Maven Central for
    the rest, the Kotlin plugin markers included; never the Gradle Plugin
    Portal), and lists them twice, since `pluginManagement` runs first:
    keep the two alike. ktfmt runs from its Maven Central jar for that
    reason, not through its plugin. The root `build.gradle.kts` applies
    the Kotlin Android plugin `apply false` only to pin the Kotlin version
    AGP's built-in Kotlin support uses, and pins a few of the plugins' and
    lint's dependencies above AGP's for advisories (issue #171).
  - The unit tests declare the files they read at run time (`fixtures/`,
    the strings, the Kotlin sources' text) as inputs, so a change to one
    reruns them rather than taking a cached pass.
  - `app/src/test/java/sh/rcn/terminus/phone/` runs the real view model,
    `Store` and notification code against a fake connection whose every reply
    the test gives by hand (`RealPhone`), so use it for the order of presses
    and replies. `WalkTest` tries random orders, its 300 seeds shared between
    four classes (`WalkTest1` to `WalkTest4`, all of them with
    `--tests '*.WalkTest*'`): Gradle gives a fork whole classes, and as one
    class it kept one fork busy for 8 s after the others were done
    (December 2026). The folder needs Android's stubs to
    return defaults (`isReturnDefaultValues`) and stands in for a few library
    classes, in `android/`, `androidx/` and `kotlinx/` beside it.
  - Maven Central answers GitHub's runners with 429 Too Many Requests at
    times, and an Android job that meets it fails in its first seconds
    when Gradle gives up. Gradle retries a 429, but by default only three
    times from a 1 s backoff, so
    `gradle.properties` raises dependency resolution's retries
    (`org.gradle.internal.repository.max.tentatives` and
    `.initial.backoff`, internal properties read in
    `ErrorHandlingModuleComponentRepository`) to six from 2 s: about 30 s
    of backing off per file. The similar `org.gradle.internal.network.retry.*`
    properties don't reach resolution, and these only take effect as
    `systemProp.` lines or `-D` flags. A Gradle upgrade can rename them;
    check against a server that answers 429 before trusting them again.
- Mac (CI, macOS runner): `swift build && swift test`, then
  `swift build -c release --arch arm64` in `apps/macos`.
  `NearbyAccessibilityTests` reads the app's own accessibility tree, so
  it runs only where the test runner is trusted for accessibility (System
  Settings, Privacy & Security, Accessibility) and is skipped in CI.
  On your own Mac run `./test.sh [processes]` instead of `swift test`: the
  same tests in about 20 s, not 90 (18 cores, December 2026).
  `TokenStoreTests` holds most of the run and is serialised, since its
  tests share the token folder, `FakeServer` and the model's statics, so the
  script runs its tests in several processes at once (half the cores, at
  most 8) beside one process for every other test. It fails when a test
  fails, and when the processes together ran fewer tests than
  `swift test list` names. CI still runs `swift test`.
  `swift test` is safe on a Mac with terminus installed: only a process that
  is terminus gets the real `Application Support` folders, keychain item and
  settings (`AppData`), and `AppDataTests` runs a plain test run over a home
  with marker files to show it. It is told apart by its bundle id or executable
  name, so a test needs no setup of its own for this. Every other process
  keeps its settings in a file in its own temporary folder
  (`AppData.settings`), so read and write a setting through that, in the app
  and in a test, never `UserDefaults.standard`: every test process on the Mac
  shares the standard one, and tests in two processes failed on each other's
  `anonymous`, `needsSetup`, `addedPlaces` and `soonTrip` until they stopped
  using it. `AppDataTests` fails on a use of it. With
  `TERMINUS_API_BASE` set, the keychain move's test is skipped.
  `swift run` is not safe in the same way: its executable is `Terminus`, so
  it counts as terminus and, against terminus.run, uses the installed app's
  folder and keychain item, signed in as its account. Run
  `TERMINUS_API_BASE=http://localhost:8787 swift run` against the dev stub
  instead (the same for `TERMINUS_SNAPSHOT`): its token, kept answers and map
  files are then in `terminus-dev`. Two things are still shared: signing out
  in it also deletes the installed app's old keychain item, if a version from
  before the token file left one, and crash reports go to the same folder.
  `MapWindowTests` drives a real `MLNMapView` from the vendored MapLibre.
  A test that waits for the sign-in poll sets the model's `signInPollS` to
  half a second, since each wait at the shipped 3 s adds 3 s to the run; one
  that must not see a poll leaves it alone.
  Some files in `Sources/Terminus` are symbolic links to the iPhone's file
  of the same name (ADR 0039), and SwiftPM compiles what they point at, so
  a change to one of those can break the Mac's build or tests: build both
  apps after it. Edit the file under `apps/ios/Sources`, not the link.
  `AppDataTests` and `LangTests` read a linked file as the Mac's own, the
  first only its side of each `#if os(macOS)`. `MapWindowTests` holds the
  map's layers to what the Mac passes `MapLayers.build` (casings in the
  paper colour, stop names from the stops' own source), which the iPhone
  passes otherwise. Sharing one more file:
  [repo-map.md](repo-map.md#a-file-both-apple-apps-compile).
- iPhone (CI, macOS runner), in `apps/ios`: `python3 -I scripts/strings.py
  --check`, `scripts/fetch-maplibre.sh`, `xcodegen generate`, the unit tests
  (`-scheme "Terminus Unit"`, which leaves the UI tests unbuilt) on an iPhone
  simulator, and an unsigned Release build for `generic/platform=iOS`. The
  unit tests are built once, by `ios-unit-build`, and run by three `ios-tests`
  jobs: `one` and `two` run the suites named in `ONE` and `TWO` in `apple.yml`,
  `rest` runs every other one, so a new suite runs without being listed. A test job
  boots its simulator while the other job compiles, then fetches the built
  tests (`scripts/ci-built-tests.sh`): a simulator is busy for some three
  minutes after its first boot, and tests started then took twice as long
  (December 2026). Each prints how many tests it ran and how long its slowest
  suites took (`scripts/test-times.py`): balance the three by those times, not
  the jobs', since one runner can be twice as slow as another. GitHub runs five
  macOS jobs at once on the free plan, so the Mac job waits for
  `ios-unit-build` to end and takes its place.
  A test waits for what it needs (`FakeServer.until`) or for the app to go idle
  (`FakeServer.quiet`), never a fixed time before asserting that something
  happened: nearly every flaky iPhone test found in December 2026 did that.
  `quiet` ends once nothing has been asked or answered for ten turns of
  10 ms: over a whole run the app asked again after one idle turn at most,
  except behind a timer (December 2026). So a test that must outlast a timer
  (the wait before a save, a retry, the wait for a fix) gives `quiet(for:)`
  that timer's length, since the bare call ends before it. How long a note
  stays is checked without waiting it out: the test gives
  `AppModel.noteClock` a `HeldClock` and moves it with `pass`.
  Nothing else runs on a runner while Xcode compiles: booting a simulator
  beside the compile more than doubled the compile on
  GitHub's runners (December 2026), so the Release build also goes before
  the watch tests. The generated project, plists
  and entitlements aren't in git: `project.yml` is the source. The unit
  tests run inside the running app, whose own screens are up and react
  beside the test: a screen that watched a shared object a test swaps
  (`Locator.shared`) would act on the swap, so a view keeps such an object
  in `@State`, not a `let`. That app would also open a connection to
  terminus.run from its welcome screen, so every scheme with unit tests
  gives it `TERMINUS_API_BASE=http://127.0.0.1:9`, where nothing answers, and a
  test fails if it has any address not on this Mac
  (`TEST_RUNNER_TERMINUS_API_BASE` sets another). CI doesn't run the UI tests:
  on a Mac, `apps/ios/scripts/ui-tests.sh [simulator] [suite]` starts a stub of
  its own, runs them against it and leaves screenshots in
  `apps/ios/build/shots`. Look at them. The whole UI suite takes about 35
  minutes.
- Apple Watch (CI, in the `ios-builds` job): the watch app (`TerminusWatch`) and
  its complications (`TerminusWatchWidgets`) are targets in
  `apps/ios/project.yml`, embedded in the iPhone app, so the Release build
  above builds them; the job also runs their unit tests
  (`-scheme "Terminus Watch Unit"`) on an
  Apple Watch simulator, and prints each failure with its line when one fails
  (`scripts/test-failures.py`, which reads any result bundle; the iPhone's
  `ios-tests` jobs print theirs the same way). watchOS never
  calls a custom `URLProtocol` (Apple's `NSURLProtocol.h` says so), so the
  iPhone tests' `FakeServer` can't work there: the watch tests replace
  `Api.load` instead. What it shows and why: ADR 0016. They build
  `Sources/Shared` for watchOS (watchOS 11 and later), with their own code
  in `Sources/Watch` (`App`, `Widgets`, and `Common` for both) and their
  words in `Watch.strings`.
  - Simlock can't lease a watch simulator here (no paired runtime), and
    T3's device tools don't list one: make your own in Xcode's default set
    (`xcrun simctl create "Apple Watch Ultra 4 (49mm) (<branch>)"
    com.apple.CoreSimulator.SimDeviceType.Apple-Watch-Ultra-4-49mm
    com.apple.CoreSimulator.SimRuntime.watchOS-27-2`), drive it with
    `xcrun simctl` (`install`, `launch`, `io … screenshot`), and delete it
    after.
  - Run it against the dev stub with the same `TERMINUS_*` variables as
    the iPhone (`TERMINUS_API_BASE`, `TERMINUS_RESET=1`, `TERMINUS_TOKEN`,
    `TERMINUS_LANG`), as `SIMCTL_CHILD_TERMINUS_…` on `simctl launch`.
    In a debug build `TERMINUS_VIEW=nearby` (or `place:<key>:<label>`)
    opens on that view, `TERMINUS_SHOW=targets` on the list,
    `TERMINUS_SHOW=complications` on each complication family drawn in
    the app (a face can't be edited from a script), and
    `TERMINUS_SCROLL=ground` scrolls Now to its steps, `foot` to its foot.
  - The UI test runs against a stub you start:
    `TEST_RUNNER_TERMINUS_STUB=http://127.0.0.1:$PORT xcodebuild test
    -scheme "Terminus Watch" -destination "id=<watch>"
    -only-testing:TerminusWatchUITests`. Its screenshots are attachments
    in the result bundle.
  - The hand-off from the phone: pair an iPhone simulator with the watch
    (`xcrun simctl pair <watch> <phone>`), install the iPhone app on the
    phone and `Terminus.app/Watch/TerminusWatch.app` on the watch, point
    both at the stub, open the watch app, then Settings › Devices › Set up
    your watch on the phone. The simulators drop `transferUserInfo`, so
    the code goes as the phone's application context and a message.
- iPhone scripts, in `apps/ios` (with no simulator given, each takes the
  booted one):
  - `scripts/run.sh [udid] [server]` builds into `build/dd` and runs the
    app on a simulator against the dev stub (`http://localhost:8787`), or
    `default` for the build's own server.
  - `scripts/unit-tests.sh [udid[,udid]] [suite …]` builds the unit tests
    into `build/unit` and runs them all, or only the suites and tests named
    (`NoteTests`, `OpeningTests/testALinkToThePlanAsksOnce`), then prints
    how many ran and each failure with its line, from
    `build/unit-tests-1.xcresult`. xcodebuild passes a name that matches
    nothing, so the script fails on each name no test ran for
    (`scripts/test-names.py`; `ios-test-names.test.js` in the API's tests
    holds it to a real run's results). A Swift Testing test is named with
    its brackets, and by its name alone when it is in no suite
    (`'TodayAgeTests/aListOfNoKnownTimeIsOld()'`,
    `'aSlowAnswerAloneIsNoWrongClock()'`): without them it does not run
    (December 2026). It finds a simulator leased from Simlock
    in Simlock's own device set, so it runs on a lease as well as on one of
    Xcode's. Given two simulators it runs the suites in its `FIRST` on the
    first and every other suite on the second, both at once: 193 s for the
    whole run against 345 s on one (December 2026). Lease the second one
    only for a whole run and give it back after, since the pool is shared,
    and balance `FIRST` by the times `scripts/test-times.py` prints for the
    two results. Xcode's own parallel testing would clone the simulator
    behind Simlock's back, which is why the script takes two leases. It
    builds the `Terminus Unit` scheme. `Terminus` builds as fast (29 s
    against 30 s from nothing, 11 s against 10 s after an edit, December
    2026), but its `test` runs the UI tests as well unless
    `-only-testing:TerminusTests` is given, so run the unit tests with
    this script or with `Terminus Unit`.
  - `scripts/ui-tests.sh [udid] [suite]` starts a stub on `PORT` (8799
    unless set), logging to `build/stub.log`, where the sign-in tests read
    their codes (`TERMINUS_STUB_LOG`), stops it by its PID after, and
    prints each test's result from `build/ui-tests.xcresult`. Each suite
    sets the stub's clock and hours itself (`/__stub/reset`, `/__stub/at`,
    `/__stub/freeze`, `/__stub/class?in=N`); `UITestSupport.swift` has the
    helpers.
  - `scripts/bench-build.sh` builds the app the benchmark runner measures
    ([performance.md](../performance.md), iPhone) into `build/bench`.
  - `scripts/fetch-maplibre.sh` puts MapLibre's published iOS build (the
    release the Mac's is built from) in `Vendor/`, after checking the zip
    against the SHA-256 MapLibre publishes for SwiftPM.
  - `scripts/sideload.sh [--ipa]` (`TEAM=`, `DEVICE=` when there are
    several): `SIDELOAD.md`.
  - `swift Support/make-icon.swift [beta]` draws the app icon from
    `apps/web/public/assets/mark.svg`, opaque as the App Store wants, with
    a BETA band for the beta as the Mac's has.
  - `scripts/strings.py` reads every `L("…")` and
    `LocalizedStringResource("…")`; an `L(` whose phrase isn't a literal
    fails the check, since its Chinese could be missing unseen, so code
    words a countdown with literal phrases rather than building one. A
    phrase has one Chinese across all tables, and Chinese that takes the
    blanks in another order numbers them (`%2$@ … %1$@`).
- In `project.yml`, each target's `Support` source is the parent folder,
  so XcodeGen makes each strings table a localised variant group; the
  watch takes every table but the phone's `InfoPlist.strings`, and
  `NearbyCells.swift` from the app. `Sources/Widgets/LiveIntents.swift`
  is in the app target too (see internals.md, the iPhone app). The tests
  read `fixtures/` where it is. watchOS 11 is the oldest the watch app
  supports.
- The Mac and iPhone jobs are in `apple.yml`, which `ci.yml` calls, so they
  are part of the ci run the release scripts check. They are skipped when a
  run with exactly the same inputs has already passed (`changes` in
  `apple.yml` hashes them, and looks for the pass on `main`, on its own
  branch and on people's pull requests from this repo; ADR 0028 has why no
  others). A file
  either job reads from outside its own app needs adding to that hash.
  The iPhone's files the Mac compiles through links need none: the Mac's
  hash takes every Swift file in the repo, and the files themselves are
  under `apps/ios`, which is all the iPhone's hash has to take.
  Gradle's build cache does this for the Android jobs; `changes`
  runs on Linux, so a skipped job never starts a macOS runner.
- Why the CI steps are there: the Android release builds are the only
  place R8 and resource shrinking run, so a missing keep rule shows there
  rather than in a released app; a job per flavour, since they share no
  compiled code. The mac job's swift-format check covers every Swift file,
  the iPhone's too (a linked file once, through its own path, as
  `swift format` skips a link); it checks `MapLibre.xcframework.zip` against its
  SHA-256 and that the framework links only macOS's own libraries, and
  builds Release too, since the debug build can pass where it fails. The
  iPhone unit tests are signed ad hoc: an unsigned app has no
  entitlements, so the simulator gives it no keychain. Its last step stops
  the simulator and Xcode's helpers, which otherwise hold the job open for
  about 40 minutes after it's done.
- **Android strings** need apostrophes escaped (`\'`).
