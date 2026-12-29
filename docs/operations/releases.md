# Release the apps

Use the owner's Mac. The scripts publish Android and Mac builds without
a confirmation prompt. Never create release tags or GitHub releases by hand.
The [iPhone upload](#iphone-and-watch) is separate.

## Choose the version

Compare with the last stable tag, including shared iPhone sources compiled
by the Mac. Tell the owner the version, the rule that chose it and the
deciding commits **before** running either script.

```sh
T=$(git describe --tags --abbrev=0 --exclude='*-beta*')
git log --format=%s "$T"..HEAD -- apps/android/app/src/main apps/macos/Sources apps/macos/Support apps/ios/Sources apps/ios/Support
```

| Change | Action |
| --- | --- |
| No app change | No app release. [Deploy](deployment.md) API or website changes. Docs, tests, CI and scripts alone need neither. |
| Break an older app or documented endpoint, remove a feature or force sign-in or setup again | Major. Ask the owner first. |
| A `feat` in app code or anything visibly new | Minor. Go through beta. |
| Fixes, wording or performance | Patch. Small or urgent patches may go straight to stable. |

Keep version strings and build numbers in step across
[Android](../../apps/android/app/build.gradle.kts) (`versionName`, `versionCode`),
[Mac](../../apps/macos/Support/Info.plist) (`CFBundleShortVersionString`,
`CFBundleVersion`), [iPhone](../../apps/ios/project.yml) (`MARKETING_VERSION`,
`CURRENT_PROJECT_VERSION`) and [API](../../apps/api/src/openapi.ts)
(`API_VERSION`, version only). Use `chore(release): terminus <version>`.

## Prepare a clean build

- Push the intended commit to `main` and wait for CI. Both scripts check
  `HEAD` against `origin/main` and require a clean tree, including untracked
  files. A verified data-only scrape commit can inherit its parent's CI.
- Check [release highlights](../RELEASE_NOTES.md). Its first line must
  name the matching version for [the notes script](../../scripts/release/release-notes.py)
  to include them. Once the tag, APK and DMG exist, preview with `scripts/release/github-release.sh <version> --notes`
  (`CHANNEL=beta` for a beta).
- Copy `apps/android/app/google-services.json` into the clean checkout from
  the owner's own. It isn't in git. Both scripts stop without an entry for the
  package they build, because its APKs would have no
  [push](../../apps/android/README.md#packaging-and-push).
- Check the [signing material](#signing-material) and unlock the Mac.
  The scripts remove `node_modules` and `apps/macos/.build`, then reinstall
  from lockfiles.
- After updating an app's libraries, build the Android app and run
  `node scripts/vendor/vendor-licences.mjs` to refresh the bundled
  [licences](../../licences/). Commit the output with the change.
- Keep [bundled setup data](../../fixtures/README.md) current. Run
  `node apps/api/scripts/data/setup_files.mjs` after changing campus data,
  names, profile limits or defaults. Commit the output with the change.
  The weekly scrape does this automatically.

## Beta

Use the intended stable version with `-beta.n` appended. Batch changes
ready for real devices, then take only fixes for that version. Ship fixes
to beta promptly. Use debug builds and the [stub](../guides/development.md)
for earlier iteration.

```sh
scripts/release/release-beta.sh <x.y.z-beta.n> --dry-run
scripts/release/release-beta.sh <x.y.z-beta.n>
```

[The beta script](../../scripts/release/release-beta.sh) deploys the beta
Worker before uploading. Before the first beta with migration 0033, complete
[the beta reset and guarded deploy](deployment.md#removal-of-email-sign-in)
separately. The script's repeat deploy keeps new setups. The API version
alone cannot identify the deployed commit. The beta build number comes
from the commit count. A stable build can also ship to the beta channel.

Give the last beta at least one full campus day. Release **that exact
commit** to stable. Newer commits need another beta, except a hotfix patch.

## Stable

1. [Deploy and verify the stable Worker](deployment.md#deploy-and-verify).
   The first stable build with 0033 needs [its own reset](deployment.md#removal-of-email-sign-in).
2. From the repository root run `scripts/release/release.sh --dry-run`.
   Inspect `build/dry-run/`.
3. Run `scripts/release/release.sh`. If it stops, use the printed recovery
   commands after checking what went live.

[The script](../../scripts/release/release.sh) checks the live API, current
version and build before publishing. It uploads signed APKs and a notarised
DMG first, pushes the stable tag, then uploads the appcast and `latest.json`
and publishes the GitHub release. Keep this order so downloads always exist
before anything links to them.

| Output | Check |
| --- | --- |
| Android | Sign with the certificate in `assetlinks.json`. Every APK and the Play bundle must carry the Firebase app ID, or push is off. The unsuffixed APK is arm64. Other builds are armv7 and x86_64. Build the Play Console bundle separately with splits off. |
| Mac | Keep the Developer ID team stable for permissions. Verify hardened runtime, system or bundled libraries, notarisation status and stapled tickets for app and DMG. Codesign the DMG **before** notarising it. |
| Sparkle | Sign the DMG **after** stapling, which changes the file. Verify against `SUPublicEDKey`. Never edit a signed appcast. When upgrading Sparkle check the archive against its package checksum, then update `SPARKLE_VERSION` and `SIGN_UPDATE_SHA256` in [release-lib.sh](../../scripts/release/release-lib.sh). |

## iPhone and Watch

Upload from the same clean checkout after the stable release. The
[listing](../../apps/ios/store/listing.md) belongs to App Store Connect
app `6825759345`. Sign in to the team in Xcode. Automatic signing needs
a registered device (the Mac counts).

```sh
cd apps/ios
scripts/fetch-maplibre.sh && xcodegen generate
xcodebuild -project terminus.xcodeproj -scheme Terminus \
  -configuration Release -destination generic/platform=iOS \
  -archivePath build/appstore/terminus.xcarchive \
  -derivedDataPath build/dd-release DEVELOPMENT_TEAM=BUKSCHP3SV \
  -allowProvisioningUpdates archive
```

Use `codesign -d --entitlements -` on the archived app, both extensions,
Watch app and Watch widgets. All five need `group.sh.rcn.terminus`.
Check push, Time Sensitive notifications and `applinks:terminus.run` on the
phone app. Match the Watch and phone marketing versions. The Worker
checks both against the same iOS minimum. Never archive with
`CODE_SIGNING_ALLOWED=NO`.

For an app group mismatch, enable the group on the new target's App ID,
remove its cached profile from `~/Library/Developer/Xcode/UserData/Provisioning Profiles`
and archive again.

```sh
xcodebuild -exportArchive -archivePath build/appstore/terminus.xcarchive \
  -exportPath build/appstore/upload -exportOptionsPlist store/ExportOptions.plist \
  -allowProvisioningUpdates
```

A missing MapLibre dSYM warning is expected. Once Apple processes the build,
select it on the version page and submit it for review. The owner releases
manually after approval. Check the stable [push settings](configuration.md).

## Signing material

All signing material stays off-repo on the owner's Mac. Android reads
`TERMINUS_*` from `~/.gradle/gradle.properties`. Developer ID and the
`terminus-notary` profile live in the login keychain. `~/.terminus/` holds
the Developer ID backup, Sparkle private key and APNs key. Xcode uses
Apple's cloud-managed distribution certificate.
