#!/usr/bin/env bash
# Gives a local build the released app's identity (so it opens the real profile), as
# scripts/release/gpui-archive.sh does, minus every Sparkle key. Then re-signs ad hoc.
set -euo pipefail
app=$1
repo=$(cd "$(dirname "$0")/../.." && pwd)
source "$repo/version.env"
plist="$app/Contents/Info.plist"
mv "$app/Contents/MacOS/ardia" "$app/Contents/MacOS/Cubit"
for kv in CFBundleIdentifier=com.ardia.browser CFBundleExecutable=Cubit CFBundleName=Cubit CFBundleDisplayName=Cubit \
  CFBundleShortVersionString="$ARDIA_VERSION" CFBundleVersion="$ARDIA_BUILD" ArdiaMacApp=gpui; do
  plutil -replace "${kv%%=*}" -string "${kv#*=}" "$plist"
done
# Our adaptive icon replaces upstream's. actool needs a full Xcode, which xcode-select may not point at.
icon_out=$(mktemp -d)
DEVELOPER_DIR=${DEVELOPER_DIR:-/Applications/Xcode-beta.app/Contents/Developer} xcrun actool --compile "$icon_out" \
  --app-icon AppIcon --platform macosx --minimum-deployment-target 12.0 \
  --output-partial-info-plist "$icon_out/partial.plist" "$repo/scripts/mine/icon/AppIcon.icon" >/dev/null
cp "$icon_out/Assets.car" "$icon_out/AppIcon.icns" "$app/Contents/Resources/"
rm -rf "$icon_out" "$app/Icon"$'\r'
plutil -replace CFBundleIconFile -string AppIcon "$plist"
plutil -replace CFBundleIconName -string AppIcon "$plist"
python3 -I - "$repo/crates/ardia-app/resources/release/Info.plist" "$plist" <<'PY'
import plistlib, sys
source = plistlib.load(open(sys.argv[1], "rb"))
target = plistlib.load(open(sys.argv[2], "rb"))
target.update({k: v for k, v in source.items() if k.startswith(("AC", "NS")) or k == "CFBundleLocalizations"})
target.setdefault("CFBundleURLTypes", []).append({"CFBundleURLName": "Cubit made apps", "CFBundleURLSchemes": ["cubit-app"]})
target.update({k: v.replace("Ardia", "Cubit") for k, v in target.items() if k.endswith("UsageDescription")})
assert not any(k.startswith("SU") for k in target), "a Sparkle key got in"
plistlib.dump(target, open(sys.argv[2], "wb"))
PY
# The program inside every app made from a website, and the links it sends.
mkdir -p "$app/Contents/Helpers"
xcrun swiftc -O -target arm64-apple-macos14.0 "$repo/scripts/mine/app-launcher.swift" -o "$app/Contents/Helpers/CubitAppLauncher"
"$repo/scripts/mine/rust-stamp.sh" > "$app/Contents/Resources/cubit-rust.txt"
"$repo/scripts/mine/dress.sh" "$app"
[[ $(plutil -extract CFBundleIdentifier raw "$plist") == com.ardia.browser ]]
