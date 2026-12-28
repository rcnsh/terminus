#!/bin/sh
set -eu
cd "$(dirname "$0")"
CHROME="${CHROME:-$(ls -d "$HOME"/Library/Caches/ms-playwright/chromium_headless_shell-*/chrome-*/chrome-headless-shell 2>/dev/null | tail -1)}"

render() {
  "$CHROME" --headless --hide-scrollbars --allow-file-access-from-files \
    --window-size="$2" --force-device-scale-factor="$3" --virtual-time-budget=5000 \
    --screenshot="$PWD/$4" "file://$PWD/$1" >/dev/null 2>&1
  ls -l "$4"
}

render banner.html 1280,672 1 ../../apps/web/public/assets/og.png
render social.html 1280,640 2 social.png
