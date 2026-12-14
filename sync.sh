#!/usr/bin/env bash
# Copy the question bank AND the study chapters from LICENSE IQ into this site and validate them.
# Usage: ./sync.sh [source-questions.json] [source-study.json]
# Sources are only read, never modified. Nothing in data/ is replaced unless EVERYTHING passes validation:
#   - questions.json: tools/validate-questions.mjs
#   - study.json:     tools/validate-study.mjs (required fields, unique ids, every set_id exists in the new
#                     questions.json or the chapter is pending:true) plus data/study-map.json checks
# If the study source file does not exist, the study step is skipped with a warning (questions still sync).
set -euo pipefail
cd "$(dirname "$0")"
SRC="${1:-/workspace/license-iq/app/questions.json}"
STUDY_SRC="${2:-/workspace/license-iq/app/study.json}"
DEST="data/questions.json"
STUDY_DEST="data/study.json"
MAP="data/study-map.json"

if [ ! -f "$SRC" ]; then
  echo "ERROR: source not found: $SRC" >&2
  exit 1
fi

TMP="$(mktemp)"
STMP="$(mktemp)"
trap 'rm -f "$TMP" "$STMP"' EXIT
cp "$SRC" "$TMP"

if ! node tools/validate-questions.mjs "$TMP"; then
  echo "ERROR: question validation failed; nothing in data/ was updated." >&2
  exit 1
fi

DO_STUDY=0
if [ -f "$STUDY_SRC" ]; then
  cp "$STUDY_SRC" "$STMP"
  MAP_ARGS=()
  if [ -f "$MAP" ]; then MAP_ARGS=(--map "$MAP"); fi
  if ! node tools/validate-study.mjs "$STMP" --questions "$TMP" "${MAP_ARGS[@]}"; then
    echo "ERROR: study validation failed; nothing in data/ was updated." >&2
    exit 1
  fi
  DO_STUDY=1
else
  echo "WARN: study source not found ($STUDY_SRC); skipping the study step." >&2
fi

mkdir -p data
if [ -f "$DEST" ] && cmp -s "$TMP" "$DEST"; then
  echo "No changes: $DEST is already identical to $SRC"
else
  cp "$TMP" "$DEST"; chmod 644 "$DEST"
  echo "Synced $SRC -> $DEST"
fi
if [ "$DO_STUDY" = "1" ]; then
  if [ -f "$STUDY_DEST" ] && cmp -s "$STMP" "$STUDY_DEST"; then
    echo "No changes: $STUDY_DEST is already identical to $STUDY_SRC"
  else
    cp "$STMP" "$STUDY_DEST"; chmod 644 "$STUDY_DEST"
    echo "Synced $STUDY_SRC -> $STUDY_DEST"
  fi
fi
