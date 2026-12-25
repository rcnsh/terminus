# terminus for Mac

A menu bar app in SwiftUI. It shows when to leave in the menu bar; click it for
the bus, your favourites, nearby stops and search, and open the campus map in
a window. macOS 14 or later on Apple silicon.

## Run it

```bash
swift run                                            # against terminus.run
TERMINUS_API_BASE=http://localhost:8787 swift run    # against the dev stub
swift test                                           # tests on the API's answer fixtures
./test.sh                                            # the same tests, split over several processes
./build.sh                                           # build/terminus.app
./build.sh install                                   # also copy to /Applications and open it
CHANNEL=beta ./build.sh                              # build/terminus beta.app, for the beta
```

Plain `swift run` uses the installed app's sign-in and files, if terminus is on
this Mac; the second line keeps its own.

The map window needs the built app (`./build.sh`): MapLibre keeps its cache
by the app's bundle id, which `swift run` doesn't have.

`TERMINUS_SNAPSHOT=<dir> swift run` renders every screen with sample data to
PNGs and quits, for checking layout without clicking around.

## Where things are

| | |
| --- | --- |
| `Sources/Terminus/Api.swift` | The API client and the answer types |
| `Sources/Terminus/AppModel.swift` | State, refresh timing and pairing |
| `Sources/Terminus/*View*.swift`, `Header`, `Tabs`, `Search`, `Footer` | The popover |
| `Sources/Terminus/MapWindow.swift`, `MapData.swift`, `MapFiles.swift` | The map window: MapLibre, live buses, the street map kept on disk |
| A symbolic link in `Sources/Terminus` (`MapData.swift`, `MapLayers.swift`, `CrashReports.swift`, `Servers.swift`, `SearchRank.swift`, `Lenient.swift`, `ApiError.swift`, `DayPlan+PutBack.swift`, `FlowLayout.swift`) | The iPhone app's file of that name, compiled into both apps: edit it under [`apps/ios/Sources`](../ios/Sources) ([ADR 0039](../../docs/adr/0039-mac-compiles-iphone-files-through-links.md)) |
| `Vendor/MapLibre.xcframework.zip` | MapLibre Native for macOS, built by [`scripts/vendor/vendor-maplibre-mac.sh`](../../scripts/vendor/vendor-maplibre-mac.sh) from a pinned tag and commit; its SHA-256 is in `MapLibre.xcframework.zip.sha256`, which CI checks |
| `Support/` | `Info.plist`, `Terminus.entitlements`, the app icons (stable and beta, drawn by `make-icon.swift`) and the Chinese strings (`zh-Hans.lproj`) |

Releases are built, signed and packaged as a DMG on the owner's Mac by
[`scripts/release/release.sh`](../../scripts/release/release.sh) (via
[`scripts/release/package-mac.sh`](../../scripts/release/package-mac.sh)), signed with the
terminus Developer ID certificate and notarised by Apple, so macOS opens a
download without asking, and every version has the same code identity (the
team's): macOS keeps its location permission and login item across updates.
The device token is kept in a file only you can read
(`~/Library/Application Support/terminus/device-token`; see `TokenStore`).

Installed copies update themselves with [Sparkle](https://sparkle-project.org)
(`Sources/Terminus/Updater.swift`): every 6 hours they check
`/download/appcast.xml`, download a new version in the background and install
it once the popover and every window (Settings, Setup, the map) are closed (or at quit). An update installs only if its DMG is signed
with the update key (`SUPublicEDKey` in `Support/Info.plist`) and the app is
code signed. `TERMINUS_APPCAST=<url>` points a build at a test feed. A release build only takes
this and `TERMINUS_API_BASE` when they point at this Mac (localhost or 127.0.0.1).

Everything is signed with the hardened runtime, library validation on: the
frameworks are re-signed with the app's Developer ID. The app alone gets the
location entitlement the runtime needs (`Support/Terminus.entitlements`). No
binary may link a library outside macOS; `package-mac.sh` and CI check. `SUVerifyUpdateBeforeExtraction` makes Sparkle check the DMG's
signature before opening it. Releases also sign the appcast, so a later
version can set `SURequireSignedFeed`.

`./build.sh` signs with that certificate too if it's in your keychain, and
ad-hoc otherwise (or with `SIGN_IDENTITY`, and `SIGN_KEYCHAIN` for the
keychain holding it). An ad-hoc build is a new identity every time, so macOS asks
before letting it read the device token. Ad-hoc signatures carry no Team
ID, so library validation would refuse the app's own frameworks: a local
build gets that exception, a release never. Only a release (`PUBLISH=true`,
from `package-mac.sh`) is timestamped by Apple, which notarisation needs;
local builds skip it so they work offline. Sparkle's XPC services are
dropped (they're only for sandboxed apps), and MapLibre's Intel half is
left out, as the app is arm64 only. The beta (`CHANNEL=beta`) is its own
app to macOS (`sh.rcn.terminus.beta`: its own permissions, login item and
notifications) with its own site and appcast, and the same Sparkle key.

`swift Support/make-icon.swift [beta]` draws `Support/AppIcon.icns` (or
`AppIcon-beta.icns`, with a BETA band) from `apps/web/public/assets/mark.svg`.

`TERMINUS_OPEN=setup` (or `settings`, `map`, and in a debug build
`popover`) opens that window at launch, for a Mac whose menu bar item is
hidden behind the notch.
