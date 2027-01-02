#!/bin/sh
set -eu
cd "$(dirname "$0")"

SERIAL=TokenStoreTests
OUT=.build/test-parts

if [ $# -gt 0 ]; then
  PARTS=$1
else
  PARTS=$(($(sysctl -n hw.ncpu) / 2))
  [ "$PARTS" -le 4 ] || PARTS=4
fi
JOBS=${JOBS:-$((($(sysctl -n hw.ncpu) + 1) / 2))}
[ "$JOBS" -le 8 ] || JOBS=8
[ "$PARTS" -ge 1 ] || PARTS=1

swift build --build-tests --disable-index-store --jobs "$JOBS"
rm -rf "$OUT"
mkdir -p "$OUT"
swift test list --skip-build > "$OUT/all.txt"
grep "^TerminusTests\.$SERIAL/" "$OUT/all.txt" | sed -e "s/^TerminusTests\.$SERIAL\///" -e 's/(.*$//' | sort -u > "$OUT/names.txt"
awk -v parts="$PARTS" -v out="$OUT" '{ print > (out "/part-" (NR % parts) ".txt") }' "$OUT/names.txt"

run() {
  name=$1
  shift
  status=0
  swift test --skip-build --ignore-lock "$@" > "$OUT/$name.log" 2>&1 || status=$?
  echo "$status" > "$OUT/$name.status"
}

run rest --skip "$SERIAL" &
for names in "$OUT"/part-*.txt; do
  [ -s "$names" ] || continue
  run "$(basename "$names" .txt)" --filter "$SERIAL/($(paste -sd '|' "$names"))\\(" &
done
wait

LISTED=$(grep -c . "$OUT/all.txt")
RAN=$(cat "$OUT"/*.log | sed -n 's/.*Test run with \([0-9]*\) tests\{0,1\} in .*/\1/p' | awk '{ ran += $1 } END { print ran + 0 }')
FAILED=$(grep -L '^0$' "$OUT"/*.status | sed -e 's/.*\///' -e 's/\.status$//' | paste -sd ' ' -)

grep -hE '^(✘|error: a test sent )' "$OUT"/*.log || true
if [ -n "$FAILED" ]; then
  echo "Failed in: $FAILED. Each part's output is in apps/macos/$OUT/<part>.log"
  exit 1
fi
if [ "$RAN" != "$LISTED" ]; then
  echo "Ran $RAN of the $LISTED tests swift test lists. Each part's output is in apps/macos/$OUT/<part>.log"
  exit 1
fi
echo "$RAN tests passed, $SERIAL in $PARTS processes beside one for the rest"
