#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
FIRST=(LateListTests EndedSignInsTests PairInSetupTests CardWaitTests)
SET=${SIMLOCK_IOS_DEVICE_SET:-$HOME/.simlock/devices/ios}
SIMS=${1:-booted}
if [ $# -gt 0 ]; then shift; fi
if [ "$SIMS" = booted ]; then SIMS=$(xcrun simctl list devices booted -j | python3 -I -c 'import json,sys; print([d["udid"] for r in json.load(sys.stdin)["devices"].values() for d in r if d["state"]=="Booted"][0])'); fi
ONE=${SIMS%%,*}
TWO=
case "$SIMS" in *,*) TWO=${SIMS#*,} ;; esac
if [ -n "$TWO" ] && [ $# -gt 0 ]; then
  echo "name suites or give two simulators, not both" >&2
  exit 2
fi

scripts/fetch-maplibre.sh
xcodegen generate -q
mkdir -p build
rm -f build/unit/Build/Products/*.xctestrun
xcodebuild build-for-testing -project terminus.xcodeproj -scheme "Terminus Unit" \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath build/unit \
  ARCHS="$(uname -m)" COMPILER_INDEX_STORE_ENABLE=NO CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= -quiet
RUN=$(find build/unit/Build/Products -maxdepth 1 -name '*.xctestrun')

run() {
  local part=$1 sim=$2
  shift 2
  local set=()
  if [ -d "$SET/$sim" ]; then set=("-DVTSimulatorSetLocation=$SET"); fi
  rm -rf "build/unit-tests-$part.xcresult"
  xcodebuild test-without-building -xctestrun "$RUN" -destination "platform=iOS Simulator,id=$sim" \
    ${set[@]+"${set[@]}"} "$@" -resultBundlePath "build/unit-tests-$part.xcresult" -quiet \
    > "build/unit-tests-$part.log" 2>&1
}

report() {
  local part=$1 status=$2
  local result="build/unit-tests-$part.xcresult"
  if [ -d "$result" ]; then python3 -I scripts/test-times.py "$result" | sed -n 1p || true; fi
  if [ "$status" = 0 ]; then return; fi
  if [ -d "$result" ]; then python3 -I scripts/test-failures.py "$result" || true; fi
  echo "xcodebuild said: $PWD/build/unit-tests-$part.log"
}

named() {
  local result="build/unit-tests-1.xcresult"
  if [ ! -d "$result" ]; then return 0; fi
  python3 -I scripts/test-names.py "$result" "$@"
}

STATUS=0
if [ -z "$TWO" ]; then
  ONLY=()
  for suite in "$@"; do ONLY+=("-only-testing:TerminusTests/$suite"); done
  run 1 "$ONE" ${ONLY[@]+"${ONLY[@]}"} || STATUS=$?
  report 1 "$STATUS"
  if [ $# -gt 0 ] && ! named "$@" && [ "$STATUS" = 0 ]; then STATUS=1; fi
  exit "$STATUS"
fi

HALF=()
REST=()
for suite in "${FIRST[@]}"; do
  HALF+=("-only-testing:TerminusTests/$suite")
  REST+=("-skip-testing:TerminusTests/$suite")
done
run 1 "$ONE" "${HALF[@]}" &
FIRST_RUN=$!
trap 'kill "$FIRST_RUN" 2>/dev/null' INT TERM
SECOND=0
run 2 "$TWO" "${REST[@]}" || SECOND=$?
wait "$FIRST_RUN" || STATUS=$?
report 1 "$STATUS"
report 2 "$SECOND"
if [ "$STATUS" = 0 ]; then STATUS=$SECOND; fi
exit "$STATUS"
