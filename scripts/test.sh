#!/bin/sh
# Runs the unit tests, the linter, the checks of web/ and all automatic checks of the Mac app, in about 3 minutes.
# Windows open and take the keyboard, so do not type during it. `scripts/test.sh --unit` stops before the first window.
set -eu
cd "$(dirname "$0")/.."
BLOOD=${BLOOD:-$HOME/.blood/toolchains/v0.0.25/blood}
if ! command -v pnpm >/dev/null || [ ! -d web/node_modules ]; then
    echo "The packages of web/ are missing. Install pnpm, then run:" >&2
    echo "  cd web && pnpm install && pnpm exec playwright install chromium" >&2
    exit 1
fi
./scripts/wasm.sh --check
"$BLOOD" check
"$BLOOD" test
"$BLOOD" lint
(cd web && pnpm run check)
[ "${1:-}" != --unit ] || exit 0
./scripts/build.sh --test
bad=0
for check in failures look editor; do python3 "tests/check_$check.py" || bad=1; done
exit $bad
