#!/bin/sh
# Builds Notaloy.app (release, ad-hoc signature). `./build.sh --clean` uses a new, empty
# compiler store and prints how long the compiler took.
set -eu
cd "$(dirname "$0")/.."
BLOOD=${BLOOD:-$HOME/.blood/toolchains/v0.0.25/blood}
APP=Notaloy.app
mkdir -p .build "$APP/Contents/MacOS"
if [ "${1:-}" = --clean ]; then
    STORE=$(mktemp -d "${TMPDIR:-/tmp}/notaloy-store.XXXXXX")
    /usr/bin/time -p "$BLOOD" --db "$STORE" build --release -o .build/Notaloy
    echo "store used: $STORE"
else
    "$BLOOD" build --release -o .build/Notaloy
fi
cp native/Info.plist "$APP/Contents/Info.plist"
# A new file, because macOS caches the signature of a binary that is overwritten in place.
cp .build/Notaloy "$APP/Contents/MacOS/Notaloy.new"
mv -f "$APP/Contents/MacOS/Notaloy.new" "$APP/Contents/MacOS/Notaloy"
codesign --force --sign - "$APP"
codesign --verify --strict "$APP"
echo "built $PWD/$APP"
