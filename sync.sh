#!/usr/bin/env bash
# Copy the question bank from LICENSE IQ into this site and validate it.
# Usage: ./sync.sh [source-questions.json]
# The source file is only read, never modified. The site copy is replaced only
# if the source passes validation.
set -euo pipefail
cd "$(dirname "$0")"
SRC="${1:-/workspace/license-iq/app/questions.json}"
DEST="data/questions.json"

if [ ! -f "$SRC" ]; then
  echo "ERROR: source not found: $SRC" >&2
  exit 1
fi

TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
cp "$SRC" "$TMP"

if ! node tools/validate-questions.mjs "$TMP"; then
  echo "ERROR: validation failed; $DEST was NOT updated." >&2
  exit 1
fi

mkdir -p data
if [ -f "$DEST" ] && cmp -s "$TMP" "$DEST"; then
  echo "No changes: $DEST is already identical to $SRC"
else
  cp "$TMP" "$DEST"
  echo "Synced $SRC -> $DEST"
fi
