#!/bin/sh
# Builds build/Notaloy.app: a release build with an ad-hoc signature.
#   --test   builds .build/test/Notaloy.app instead, with the test control of tests/control.m
#   --clean  uses a new, empty compiler store and prints how long the compiler took
set -eu
cd "$(dirname "$0")/.."
BLOOD=${BLOOD:-$HOME/.blood/toolchains/v0.0.25/blood}
[ -x "$BLOOD" ] || { echo "Blood 0.0.25 is missing. See README.md." >&2; exit 1; }
APP=build/Notaloy.app ID=com.mimukit.notaloy SRC=. TEST= CLEAN=
for arg; do
    case $arg in --test) TEST=1 ;; --clean) CLEAN=1 ;; *) sed -n '2,4p' "$0"; exit 2 ;; esac
done
mkdir -p .build
OUT=$PWD/.build/Notaloy
if [ -n "$TEST" ]; then
    # The same sources, plus the test control. The release build has no way to turn it on.
    APP=.build/test/Notaloy.app ID=com.mimukit.notaloy.test SRC=.build/test/source OUT=$PWD/.build/test/Notaloy
    mkdir -p "$SRC/src" "$SRC/native"
    cp src/*.blood "$SRC/src/"
    cp native/*.[mh] tests/control.m "$SRC/native/"
    sed -e 's|c_sources: \[|&"native/control.m", |' -e 's|c_flags: \[|&"-DNOTALOY_TEST", |' package.blood > "$SRC/package.blood"
fi
if [ -n "$CLEAN" ]; then
    STORE=$(mktemp -d "${TMPDIR:-/tmp}/notaloy-store.XXXXXX")
    (cd "$SRC" && /usr/bin/time -p "$BLOOD" --db "$STORE" build --release -o "$OUT")
    echo "compiler store: $STORE"
else
    (cd "$SRC" && "$BLOOD" build --release -o "$OUT")
fi
mkdir -p "$APP/Contents/MacOS"
sed "s|com.mimukit.notaloy|$ID|" native/Info.plist > "$APP/Contents/Info.plist"
# A new file, because macOS caches the signature of a binary that is overwritten in place.
cp "$OUT" "$APP/Contents/MacOS/Notaloy.new"
mv -f "$APP/Contents/MacOS/Notaloy.new" "$APP/Contents/MacOS/Notaloy"
codesign --force --sign - "$APP" 2>/dev/null
codesign --verify --strict "$APP"
echo "built $APP"
