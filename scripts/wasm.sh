#!/bin/sh
# Builds src/markdown.blood into web/markdown/, for the web app. Run it after each change to that file.
#   --check  only says whether web/markdown/ belongs to the current sources. It needs no compiler
# The build needs wasm-ld (brew install lld). The fixture has the results of the native build, which the tests of
# web/ compare with those of the WebAssembly file.
set -eu
cd "$(dirname "$0")/.."
OUT=web/markdown
if [ "${1:-}" = --check ]; then
    shasum -a 256 -c --quiet "$OUT/SHA256SUMS" && exit 0
    echo "web/markdown/ is not current. Run scripts/wasm.sh." >&2
    exit 1
fi
BLOOD=${BLOOD:-$HOME/.blood/toolchains/v0.0.25/blood}
PKG=.build/wasm
mkdir -p "$PKG/src"
cp src/markdown.blood "$PKG/src/"
# Its own package, because the one of the app needs AppKit.
cat > "$PKG/package.blood" <<'END'
Package {
    name: "notaloy"
    version: "0.1.0"
    src: "src"
    entry: "notaloy"
    toolchain: "0.0.25"
    ffi: .Some { value: Ffi { symbols: ["nt_*"] } }
}
END
(
    cd "$PKG"
    "$BLOOD" build --release --opt z --emit cdylib --target wasm32-unknown-unknown -o markdown.wasm
    "$BLOOD" build --release --emit cdylib -o markdown.dylib
)
cp "$PKG/markdown.wasm" "$OUT/markdown.wasm"
chmod 644 "$OUT/markdown.wasm"
python3 tests/markdown_fixture.py "$PKG/markdown.dylib" "$OUT/fixture.json"
shasum -a 256 src/markdown.blood tests/sample.md tests/markdown_fixture.py scripts/wasm.sh \
    "$OUT/markdown.wasm" "$OUT/fixture.json" > "$OUT/SHA256SUMS"
ls -l "$OUT"
