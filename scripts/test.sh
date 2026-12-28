#!/bin/sh
# Runs the unit tests, the linter and all automatic checks of the app, in about 3 minutes.
# Windows open and take the keyboard, so do not type during it. `scripts/test.sh --unit` runs only the first two.
set -eu
cd "$(dirname "$0")/.."
BLOOD=${BLOOD:-$HOME/.blood/toolchains/v0.0.25/blood}
"$BLOOD" check
"$BLOOD" test
"$BLOOD" lint
[ "${1:-}" != --unit ] || exit 0
./scripts/build.sh --test
bad=0
for check in failures look editor; do python3 "tests/check_$check.py" || bad=1; done
exit $bad
