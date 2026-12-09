#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${1:-$ROOT_DIR/dist}"
UUID="my-shatelmobile-status@benyaamin.com"
SCHEMA="schemas/org.gnome.shell.extensions.MyShatelMobileStatus.gschema.xml"

mkdir -p "$OUT_DIR"
cd "$ROOT_DIR"

if command -v gnome-extensions >/dev/null 2>&1; then
  gnome-extensions pack \
    --force \
    --extra-source=lib \
    --schema="$SCHEMA" \
    -o "$OUT_DIR" \
    .
else
  OUT_FILE="$OUT_DIR/$UUID.shell-extension.zip"
  rm -f "$OUT_FILE"
  zip -r "$OUT_FILE" \
    metadata.json \
    extension.js \
    prefs.js \
    lib \
    "$SCHEMA"
fi

echo "Packed: $OUT_DIR/$UUID.shell-extension.zip"
