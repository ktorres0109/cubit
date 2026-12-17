#!/usr/bin/env bash
# mine: copies everything that needs no compiling (scripts, pages, built-in extensions) into an app and signs it.
set -euo pipefail
app=$1
repo=$(cd "$(dirname "$0")/../.." && pwd)
cp "$repo/scripts/mine/extsync.py" "$app/Contents/Resources/mine-extsync.py"
date "+%b %-d, %-I:%M %p" > "$app/Contents/Resources/cubit-build.txt"
mkdir -p "$app/Contents/Resources/Extensions"
while read -r name; do
  rsync -a --delete "$repo/crates/ardia-app/resources/extensions/$name/" "$app/Contents/Resources/Extensions/$name/"
done < "$repo/crates/ardia-app/resources/extensions/baked.txt"
mkdir -p "$app/Contents/Resources/mine-assets"
while read -r name; do
  rsync -a --delete "$repo/crates/ardia-app/assets/$name/" "$app/Contents/Resources/mine-assets/$name/"
done < "$repo/scripts/mine/shipped-assets.txt"
identity=${CUBIT_SIGN:-$(security find-identity -v -p codesigning | awk '/Apple Development/ {print $2; exit}')}
identity=${identity:--}
xattr -dr com.apple.FinderInfo "$app" 2>/dev/null || true
codesign --force --deep --sign "$identity" "$app"
codesign --force --sign "$identity" --entitlements "$repo/crates/ardia-app/resources/Ardia.entitlements" "$app"
codesign --verify --deep --strict "$app"
