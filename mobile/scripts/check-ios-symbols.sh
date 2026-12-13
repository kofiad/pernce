#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Checks that a built iOS app's libraries fit together: every framework it
# loads from its own bundle is there, and has every symbol the app and the
# other frameworks take from it. Some Expo modules ship precompiled; one
# made for another version of expo-modules-core or React Native builds and
# signs, then crashes on open ("Symbol not found").
#
# Usage: scripts/check-ios-symbols.sh <path to .app>
set -euo pipefail

APP="${1:?usage: check-ios-symbols.sh <path to .app>}"
MAIN="$APP/$(basename "$APP" .app)"
[ -f "$MAIN" ] || { echo "No app binary at $MAIN." >&2; exit 1; }

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

binaries=("$MAIN")
for fw in "$APP"/Frameworks/*.framework; do
  [ -d "$fw" ] || continue
  name=$(basename "$fw" .framework)
  binaries+=("$fw/$name")
  nm -gU "$fw/$name" 2>/dev/null | awk '{ print $NF }' | sort -u > "$TMP/$name.exports"
done

failed=0
for bin in "${binaries[@]}"; do
  from=$(basename "$bin")
  # Weakly linked libraries may be absent; the others may not.
  while read -r lib; do
    [ -e "$APP/Frameworks/${lib#@rpath/}" ] || { echo "$from needs $lib, which isn't in the app." >&2; failed=1; }
  done < <(otool -L "$bin" | awk '$1 ~ /^@rpath\// && !/weak/ { print $1 }')
  # "(undefined) external _symbol (from Library)"; weak ones may be missing.
  nm -m -u "$bin" 2>/dev/null | { grep -v ' weak ' || true; } \
    | sed -nE 's/.* external ([^ ]+) \(from ([^)]+)\)$/\2 \1/p' | sort -u > "$TMP/needs"
  for exports in "$TMP"/*.exports; do
    [ -e "$exports" ] || continue
    lib=$(basename "$exports" .exports)
    [ "$lib" != "$from" ] || continue
    missing=$(awk -v lib="$lib" '$1 == lib { print $2 }' "$TMP/needs" | LC_ALL=C sort -u | LC_ALL=C comm -23 - <(LC_ALL=C sort -u "$exports"))
    [ -z "$missing" ] || { echo "$from needs symbols $lib doesn't have:" >&2; echo "$missing" | sed 's/^/  /' >&2; failed=1; }
  done
done

if [ "$failed" -ne 0 ]; then
  echo "This app would crash on open. Its packages don't match: try 'pnpm expo install --fix'." >&2
  exit 1
fi
echo "Libraries fit together (${#binaries[@]} binaries checked)."
