#!/bin/sh
# Builds QuickNoteUI.app (release, ad-hoc signature). `./build.sh --clean` uses a new, empty
# compiler store and prints how long the compiler took.
set -eu
cd "$(dirname "$0")"
BLOOD=${BLOOD:-$HOME/.blood/toolchains/v0.0.25/blood}
APP=QuickNoteUI.app
mkdir -p .build "$APP/Contents/MacOS"
if [ "${1:-}" = --clean ]; then
    STORE=$(mktemp -d "${TMPDIR:-/tmp}/quicknoteui-store.XXXXXX")
    /usr/bin/time -p "$BLOOD" --db "$STORE" build --release -o .build/QuickNoteUI
    echo "store used: $STORE"
else
    "$BLOOD" build --release -o .build/QuickNoteUI
fi
cp Info.plist "$APP/Contents/Info.plist"
# A new file, because macOS caches the signature of a binary that is overwritten in place.
cp .build/QuickNoteUI "$APP/Contents/MacOS/QuickNoteUI.new"
mv -f "$APP/Contents/MacOS/QuickNoteUI.new" "$APP/Contents/MacOS/QuickNoteUI"
codesign --force --sign - "$APP"
codesign --verify --strict "$APP"
echo "built $PWD/$APP"
