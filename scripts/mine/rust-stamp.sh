#!/usr/bin/env bash
# mine: one hash of everything that is compiled in. While it matches the app's cubit-rust.txt, a change to the
# shipped scripts or extensions needs no build (`sync.sh scripts`).
set -euo pipefail
cd "$(dirname "$0")/../.."
skip=(':!crates/ardia-app/resources/extensions')
while read -r name; do skip+=(":!crates/ardia-app/assets/$name"); done < scripts/mine/shipped-assets.txt
{ git ls-files -z -- crates third_party Cargo.toml Cargo.lock "${skip[@]}"
  git ls-files -z --others --exclude-standard -- crates third_party "${skip[@]}"
  printf 'crates/ardia-app/resources/extensions/%s\0' baked.txt privacy/guard.js privacy/spoof.js
} | sort -z | while IFS= read -r -d '' file; do [[ ! -f $file ]] || printf '%s\0' "$file"; done |
  xargs -0 shasum | shasum | cut -d' ' -f1
