#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
scripts/fetch-maplibre.sh
xcodegen generate -q
xcodebuild -project terminus.xcodeproj -scheme Terminus -configuration Debug \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath build/bench -quiet \
  SWIFT_OPTIMIZATION_LEVEL=-O SWIFT_COMPILATION_MODE=wholemodule ENABLE_DEBUG_DYLIB=NO build
echo "$(git rev-parse --short=8 HEAD)$([ -z "$(git status --porcelain)" ] || echo +edits)" > build/bench/commit
echo "$PWD/build/bench/Build/Products/Debug-iphonesimulator/Terminus.app"
