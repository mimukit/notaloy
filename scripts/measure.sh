#!/bin/sh
# Measures memory, CPU time and summon time, and writes CSV files to .build/results. Takes about 20 minutes.
# Keep the Mac unlocked with the display on, and do not type while a window is open.
# RUNS=1 HIDDEN_SECONDS=70 scripts/measure.sh is a quick trial and not a result.
set -eu
cd "$(dirname "$0")/.."
./scripts/build.sh
./scripts/build.sh --test
# Keeps the Mac and the display awake, and ends with this script.
caffeinate -dis -w $$ &
exec python3 tests/measure.py
