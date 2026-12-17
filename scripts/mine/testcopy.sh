#!/bin/bash
# mine: hidden test copy of Cubit. Never takes focus, never touches the real profile or keychain.
#   scripts/mine/testcopy.sh start [URL] clone build/Ardia.app, rename its bundle id, launch hidden
#   scripts/mine/testcopy.sh call JSON  send one control-socket request, print the reply
#   scripts/mine/testcopy.sh stop       quit the copy
set -euo pipefail
cd "$(dirname "$0")/../.."
root="$HOME/cubit-test"
app="$root/CubitTest.app"
data="$root/data"
tap="$root/frames"
sock="$data/ArdiaControl.sock"
pids() { pgrep -f "^$app/Contents/MacOS/" || true; }

case "${1:-}" in
start)
  [[ -z "$(pids)" ]] || { echo "already running: $(pids)"; exit 0; }
  from=${CUBIT_TEST_APP:-build/Ardia.app}; [[ -d $from ]] || from=/Applications/Cubit.app
  [[ -d $from ]] || { echo "build first: scripts/mine/sync.sh quick" >&2; exit 1; }
  mkdir -p "$root" "$data" "$tap"
  rm -rf "$app"
  cp -c -R "$from" "$app"
  plist="$app/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier com.ardia.browser.test" "$plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleName CubitTest" "$plist" 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Delete :CFBundleURLTypes" "$plist" 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Delete :CFBundleDocumentTypes" "$plist" 2>/dev/null || true
  codesign --force --deep -s - "$app" 2>/dev/null
  rm -f "$data"/Chromium/Singleton* "$data"/Chromium/ardia-profile-owner
  : > "$root/run.log"
  open -g -n --stdout "$root/run.log" --stderr "$root/run.log" \
    --env ARDIA_BACKGROUND=1 \
    --env ARDIA_DATA_DIR="$data" \
    --env ARDIA_TEST_INPUT=1 \
    --env ARDIA_TEST=keychain=file \
    --env ARDIA_FRAME_TAP="$tap" \
    --env ARDIA_LOG="${ARDIA_LOG:-info}" \
    --env CUBIT_TEST_MESSAGES="${CUBIT_TEST_MESSAGES:-/nonexistent}" \
    -a "$app" ${2:+"$2"}
  for _ in $(seq 120); do [[ -S $sock ]] && break; sleep 0.5; done
  [[ -S $sock ]] || { echo "no control socket after 60 s" >&2; exit 1; }
  echo "running: $(pids)"
  ;;
call)
  [[ -S $sock ]] || { echo "not running" >&2; exit 1; }
  printf "%s\n" "$2" | nc -U -w 10 "$sock" | head -c "${3:-20000}" || true
  echo
  ;;
stop)
  for pid in $(pids); do kill "$pid" 2>/dev/null || true; done
  for _ in $(seq 20); do [[ -z "$(pids)" ]] && break; sleep 0.5; done
  for pid in $(pids); do kill -9 "$pid" 2>/dev/null || true; done
  echo stopped
  ;;
*)
  sed -n 2,5p "$0"
  exit 1
  ;;
esac
