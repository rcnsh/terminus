# terminus for Mac

A menu bar app in SwiftUI. It shows when to leave in the menu bar; click it for
the bus, your favourites, nearby stops and search, and open the campus map in
a window. macOS 14 or later on Apple silicon.

## Run against the stub

Start [the dev stub](../../docs/guides/development.md) first. From here run

```sh
TERMINUS_API_BASE=http://localhost:8787 swift run
TERMINUS_API_BASE=http://localhost:8787 TERMINUS_SNAPSHOT=build/shots swift run
```

**Plain `swift run` counts as the installed app.** Its executable is
Terminus, so on the live server it shares the account, files and keychain
item. Set the stub address even for snapshots. This separates the token,
kept answers and map files in `terminus-dev`. Stub and live `swift run`
still share a crash folder, and signing out can delete the installed app's
legacy keychain item.

Snapshots render sample screens as PNGs and quit. ImageRenderer needs
stand-ins for some native controls. Check the built app for the map
window because MapLibre keys its cache by bundle ID.

## Build for the live sites

[Run the build script](build.sh) with `./build.sh` for `build/terminus.app`
or `CHANNEL=beta ./build.sh` for `build/terminus beta.app`. Only use
`./build.sh install` if you intend to copy the stable app into Applications
and open it against the live site.

## Tests and isolation

Run [`./test.sh [processes]`](test.sh) locally. It divides the serial
TokenStoreTests among separate processes because they share a token
folder, FakeServer and model statics. The default uses half the cores
up to eight, plus one process for the rest. A failure or a total that
differs from `swift test list` fails the run. [CI](../../docs/guides/testing.md)
uses plain SwiftPM tests and also builds arm64 Release.

[AppData](Sources/Terminus/AppData.swift) recognises the real app by
bundle ID or executable name. Tests get temporary files, settings and
a separate keychain identity. Always use `AppData.settings`. Concurrent
tests can overwrite one another through `UserDefaults.standard`.
[AppDataTests](Tests/TerminusTests/AppDataTests.swift) checks that rule
and protects marker files in a test home. Unset `TERMINUS_API_BASE`
for the keychain migration test.

[NearbyAccessibilityTests](Tests/TerminusTests/NearbyAccessibilityTests.swift)
needs a trusted runner in System Settings → Privacy & Security →
Accessibility and skips in CI. Set `signInPollS` to 0.5 for tests waiting
for a poll. Keep the shipped 3 s when no poll should occur.

## Popover and map

[AppModel](Sources/Terminus/AppModel.swift) joins a matching refresh
under ten seconds old on opening. Keep Today with the card from the same
place even when the list arrives first. Key leave reminders by trip
and Singapore day so a later leave time cannot announce the same trip twice.

[MapWindowTests](Tests/TerminusTests/MapWindowTests.swift) drives a real
MLNMapView. Always give a fit-to-bounds call a completion block. MapLibre
calls it unconditionally when already at the target. Keep the camera
correction guarded against triggering itself. Drop the background layer
when streets load because Metal paints it over their fills.

The Mac passes paper-coloured casings and the stops' own source for names
to the shared MapLayers builder. The iPhone passes different options.
Edit linked sources under [iPhone Sources](../ios/Sources), build both
apps and follow the [sharing guide](../../docs/guides/repo-map.md).
AppDataTests checks the Mac side of conditional code and LangTests reads
the links too. Add each `L("English %@", value)` translation to
[Localizable.strings](Support/zh-Hans.lproj/Localizable.strings).

## Where things are

| Source | Responsibility |
| --- | --- |
| `Sources/Terminus/Api.swift` | The API client and the answer types |
| `Sources/Terminus/AppModel.swift` | State, refresh timing and pairing |
| `Sources/Terminus/*View*.swift`, `Header`, `Tabs`, `Search`, `Footer` | The popover |
| `Sources/Terminus/MapWindow.swift`, `MapData.swift`, `MapFiles.swift` | The map window: MapLibre, live buses, the street map kept on disk |
| `Vendor/MapLibre.xcframework.zip` | MapLibre Native for macOS, built by [`scripts/vendor/vendor-maplibre-mac.sh`](../../scripts/vendor/vendor-maplibre-mac.sh) from a pinned tag and commit; its SHA-256 is in `MapLibre.xcframework.zip.sha256`, which CI checks |
| `Support/` | `Info.plist`, `Terminus.entitlements`, the app icons (stable and beta, drawn by `make-icon.swift`) and the Chinese strings (`zh-Hans.lproj`) |

## Signing and updates

[release.sh](../../scripts/release/release.sh) calls
[package-mac.sh](../../scripts/release/package-mac.sh) to build, sign and
notarise the DMG. Keeping the Developer ID preserves location permission
and the login item across updates. [TokenStore](Sources/Terminus/System.swift)
keeps the device token in the owner-only file
`~/Library/Application Support/terminus/device-token`.

### Local and release signatures

Local builds use the certificate in your keychain when available.
Override with `SIGN_IDENTITY` and `SIGN_KEYCHAIN`. Otherwise an ad hoc
signature gives every build a new identity, so macOS can prompt for token
access. Without a Team ID these builds need an exception to library
validation to load their own frameworks. Only publishing builds
(`PUBLISH=true`) request Apple's timestamp for notarisation, keeping
local builds usable offline.

Releases use the hardened runtime with library validation. Re-sign the
frameworks with the app's Developer ID and give only the app the location
entitlement. CI and packaging check for links outside system libraries.
Omit Sparkle's sandbox-only XPC services and the Intel half of MapLibre.

### Sparkle

[Updater.swift](Sources/Terminus/Updater.swift) checks
`/download/appcast.xml` every six hours. Sparkle downloads in the
background and installs once the popover and all windows close or the
app quits. The app needs a code signature. `SUVerifyUpdateBeforeExtraction`
checks the DMG against `SUPublicEDKey` before opening it. Releases also
sign the appcast in preparation for `SURequireSignedFeed`.

Set `TERMINUS_APPCAST` for a test feed. Release builds accept that and
`TERMINUS_API_BASE` only on localhost or 127.0.0.1. The beta has its own
site, appcast, permissions, login item and notifications under
`sh.rcn.terminus.beta`. It uses the same Sparkle key.

## Icons and launch shortcuts

`swift Support/make-icon.swift [beta]` draws `Support/AppIcon.icns` (or
`AppIcon-beta.icns`, with a BETA band) from [mark.svg](../web/public/assets/mark.svg).

`TERMINUS_OPEN=setup` (or `settings`, `map`, and in a debug build
`popover`) opens that window at launch, useful when the menu bar item is
hidden behind the notch.
