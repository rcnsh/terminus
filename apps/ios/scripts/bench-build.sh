#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
scripts/fetch-maplibre.sh
xcodegen generate -q
xcodebuild -project terminus.xcodeproj -scheme Terminus -configuration Debug \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath build/bench -quiet \
  SWIFT_OPTIMIZATION_LEVEL=-O SWIFT_COMPILATION_MODE=wholemodule ENABLE_DEBUG_DYLIB=NO \
  SWIFT_ACTIVE_COMPILATION_CONDITIONS='$(inherited) TERMINUS_BENCH' build
node --input-type=module -e "import { treeNow } from '../../scripts/perf/stack.mjs'; console.log(treeNow())" > build/bench/commit
echo "$PWD/build/bench/Build/Products/Debug-iphonesimulator/Terminus.app"
