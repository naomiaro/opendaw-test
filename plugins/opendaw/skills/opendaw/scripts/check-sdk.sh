#!/usr/bin/env bash
# Compares the installed @opendaw/studio-sdk with the release this skill was verified against.
# Usage: bash scripts/check-sdk.sh [project-dir]   (default: the current directory, searched upwards)
set -u
STAMP="0.0.192"
start="${1:-$PWD}"
dir=$(cd "$start" 2>/dev/null && pwd) || { echo "NOT FOUND: no such directory: $start"; exit 0; }
searched="$dir"
while [ "$dir" != "/" ]; do
  manifest="$dir/node_modules/@opendaw/studio-sdk/package.json"
  if [ -f "$manifest" ]; then
    installed=$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$manifest" | head -1)
    if [ "$installed" = "$STAMP" ]; then
      echo "match: @opendaw/studio-sdk $installed (skill verified against $STAMP)"
    else
      echo "MISMATCH: installed @opendaw/studio-sdk $installed, skill verified against $STAMP."
      echo "Treat every rule as a hypothesis: confirm it in node_modules/@opendaw/*/dist/**/*.d.ts before relying on it."
      echo "Changes between releases: references/upgrades.md"
    fi
    exit 0
  fi
  dir=$(dirname "$dir")
done
echo "NOT FOUND: no node_modules/@opendaw/studio-sdk above $searched. Install @opendaw/studio-sdk (the meta package; sub-packages resolve from it)."
exit 0
