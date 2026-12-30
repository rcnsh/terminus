#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
jar=${TLA2TOOLS:-"$work/tla2tools.jar"}
if [ -z "${TLA2TOOLS:-}" ]; then
  curl -fsSL https://github.com/tlaplus/tlaplus/releases/download/v1.8.0/tla2tools.jar -o "$jar"
fi
echo "660e7b331afbf57249801377f8352d12d953c838bf94e1dedd6b4c42bc6766c8  $jar" | shasum -a 256 -c -
result=0
for rule in LatestNote LastAcceptedAfterAlarm; do
  printf 'INIT Init\nNEXT Next\nINVARIANT %s\n' "$rule" > "$work/$rule.cfg"
  java -XX:+UseParallelGC -Xmx384m -cp "$jar" tlc2.TLC -workers 1 -noGenerateSpecTE -metadir "$work/$rule" -config "$work/$rule.cfg" TripPush.tla || result=1
done
exit "$result"
