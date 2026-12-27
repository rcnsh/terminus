#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT=$(pwd)
DRY=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    *) echo "usage: scripts/release/release.sh [--dry-run] (\"$arg\" isn't an option; the version comes from build.gradle.kts)"; exit 1 ;;
  esac
done
unset CHANNEL BETA_VERSION BETA_BUILD
. scripts/release/release-lib.sh

[ "$(uname -s)" = Darwin ] || die "releases run on a Mac: the Mac app is built and signed here"
GRADLE=apps/android/app/build.gradle.kts
NAME_RE='^[[:space:]]*versionName = "([^"]+)"[[:space:]]*$'
CODE_RE='^[[:space:]]*versionCode = ([0-9]+)[[:space:]]*$'
[ "$(grep -Ec "$NAME_RE" "$GRADLE")" = 1 ] || die "expected one versionName = \"<version>\" line in $GRADLE"
[ "$(grep -Ec "$CODE_RE" "$GRADLE")" = 1 ] || die "expected one versionCode = <number> line in $GRADLE"
VERSION=$(sed -nE "s/$NAME_RE/\\1/p" "$GRADLE")
ANDROID_BUILD=$(sed -nE "s/$CODE_RE/\\1/p" "$GRADLE")
case "$VERSION" in *-*) die "$VERSION is a beta: release it with scripts/release/release-beta.sh" ;; esac
VERSION_RE='^[0-9]+\.[0-9]+\.[0-9]+$'
[[ $VERSION =~ $VERSION_RE ]] || die "versionName \"$VERSION\" in $GRADLE isn't a version like 2.1.0"
PLIST=apps/macos/Support/Info.plist
MAC_VERSION=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$PLIST")
[ "$MAC_VERSION" = "$VERSION" ] || die "Android is $VERSION but the Mac app is $MAC_VERSION; bump both"
BUILD=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$PLIST")
[ "$BUILD" = "$ANDROID_BUILD" ] || die "Mac build is $BUILD but Android versionCode is $ANDROID_BUILD; bump both"

has_release_keys sh.rcn.terminus

SITE=https://terminus.run
BUCKET=terminus
RELEASES="$ROOT/build/release"
[ $DRY -eq 0 ] || RELEASES="$ROOT/build/dry-run"
OUT="$RELEASES/$VERSION"
FEEDS_AFTER_TAG=1
if [ $DRY -eq 0 ]; then
  [ -z "$(git status --porcelain)" ] || die "uncommitted changes; commit them before releasing"
  git fetch -q origin main
  [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || die "this commit isn't origin/main; push main first"
  gh auth status >/dev/null 2>&1 || die "gh isn't signed in: gh auth login"
  ci_passed
  tag_state "v$VERSION"
  if [ $GH_RELEASE -eq 1 ]; then
    die "v$VERSION is already released; bump versionName first"
  elif [ $TAG_LOCAL -eq 1 ] || [ $TAG_REMOTE -eq 1 ]; then
    echo "v$VERSION is tagged but has no GitHub release: a release stopped partway."
    echo "If $OUT still holds its files, finish it with:"
    finish_steps
    die "If it doesn't, delete the tag (git tag -d v$VERSION; git push origin :v$VERSION) and run again."
  fi
fi
live_release "$SITE"
if [ $DRY -eq 0 ] && [ "$LIVE_VERSION" = "$VERSION" ]; then
  echo "$VERSION's files are already live but it isn't tagged: a release stopped partway. Finish it with:"
  finish_steps
  exit 1
fi
build_goes_up "bump versionCode and CFBundleVersion"

live_check() {
  python3 scripts/release/release-check.py "$@" && return 0
  [ $DRY -eq 1 ] && { echo "   (a release would stop here)"; return 0; }
  exit 1
}

mkdir -p build
echo "== terminus $VERSION (build $BUILD)"
echo "== live site"
live_check api "$SITE" "$VERSION"
fresh_deps
echo "== tests"
if ! pnpm --silent check >"$ROOT/build/test.log" 2>&1; then
  tail -40 "$ROOT/build/test.log"; die "== tests or typecheck FAILED; nothing released"
fi
echo "api tests and typecheck pass"

rm -rf "$OUT"
mkdir -p "$OUT"

STAGE=build
stopped() {
  [ "$1" -ne 0 ] || return 0
  case $STAGE in
    build) echo "== stopped before uploading: nothing is live" ;;
    files) echo "== stopped uploading the APKs and the DMG: nothing links to them yet, so running again is safe" ;;
    *)
      echo "== stopped after uploading $VERSION's APKs and DMG. Finish the release with:"
      tag_state "v$VERSION"; finish_steps ;;
  esac
}
trap 'stopped $?' EXIT

echo "== android"
STUDIO_JAVA="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
if [ -z "${JAVA_HOME:-}" ] && [ -d "$STUDIO_JAVA" ]; then export JAVA_HOME="$STUDIO_JAVA"; fi
(cd apps/android && ./gradlew :app:assembleStableRelease --console=plain -q && ./gradlew :app:bundleStableRelease --console=plain -q)
APKS=apps/android/app/build/outputs/apk/stable/release
APK="$OUT/terminus-$VERSION.apk"
cp "$APKS/app-stable-arm64-v8a-release.apk" "$APK"
cp "$APKS/app-stable-armeabi-v7a-release.apk" "$OUT/terminus-$VERSION-armv7.apk"
cp "$APKS/app-stable-x86_64-release.apk" "$OUT/terminus-$VERSION-x86_64.apk"
apks_signed "$APK" "$OUT/terminus-$VERSION-armv7.apk" "$OUT/terminus-$VERSION-x86_64.apk"
cp apps/android/app/build/outputs/bundle/stableRelease/app-stable-release.aab "$OUT/terminus-$VERSION.aab"
has_push "$APK" "$OUT/terminus-$VERSION-armv7.apk" "$OUT/terminus-$VERSION-x86_64.apk" "$OUT/terminus-$VERSION.aab"
echo "Play bundle: $OUT/terminus-$VERSION.aab"

echo "== mac"
RELEASES="$RELEASES" PUBLISH=true scripts/release/package-mac.sh
write_appcast apps/macos/build/terminus.app stable
write_latest

if [ $DRY -eq 1 ]; then
  echo "== dry run: nothing uploaded or tagged (files in $OUT)"
  exit 0
fi

echo "== live site"
live_release "$SITE"
build_goes_up "bump versionCode and CFBundleVersion"
live_check api "$SITE" "$VERSION"

echo "== upload"
STAGE=files
upload_all files
echo "== tag v$VERSION"
STAGE=tag
git tag -a "v$VERSION" -m "terminus $VERSION"
STAGE=push
git push -q origin "v$VERSION"
STAGE=feeds
upload_all feeds

echo "== GitHub"
STAGE=github
scripts/release/github-release.sh "$VERSION"
STAGE=done
echo "== released $VERSION"
