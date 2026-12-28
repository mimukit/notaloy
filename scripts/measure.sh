#!/bin/sh
# Measures Notaloy.app and writes CSV files to .build/results. Takes about 13 minutes.
# Keep the Mac unlocked and the display on. Windows open and take the keyboard for some seconds at a time.
# RUNS=1 HIDDEN_SECONDS=70 OUT=.build/quick ./measure.sh is a quick trial, not a result.
set -eu
cd "$(dirname "$0")/.."
[ -x Notaloy.app/Contents/MacOS/Notaloy ] || ./scripts/build.sh
for app in Raycast Antinote Margin; do
    pgrep -lx "$app" || echo "$app is not running"
done
# Keeps the Mac and the display awake, and ends with this script.
caffeinate -dis -w $$ &
exec python3 tests/measure.py
