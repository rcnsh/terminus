#!/bin/sh
set -eu
from="$(cd "$(dirname "$0")/../../../fixtures/setup" && pwd)"
mkdir -p "$1/setup"
cp "$from"/campus-en.json "$from"/campus-en.etag "$from"/campus-zh.json "$from"/campus-zh.etag "$1/setup/"
