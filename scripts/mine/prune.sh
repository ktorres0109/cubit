#!/bin/bash
# mine: drops build outputs nothing has used for a week, so target/ stops growing. A crate needs several at once
# (library, build script, its output, the host copy), so the 6 newest always stay: keeping only 2 made every build
# start over. `prune.sh -n` only prints what it would delete.
set -euo pipefail
shopt -s nullglob
cd "$(dirname "$0")/../.."
dry=false; [[ "${1:-}" == -n ]] && dry=true
week=$(( $(date +%s) - 7 * 86400 ))
newest() { find "$1" -type f -print0 2>/dev/null | xargs -0 stat -f %m 2>/dev/null | sort -n | tail -1; }
drop() { if $dry; then du -sk "$1" | awk -v p="$1" '{print $1"\t"p}'; else rm -rf "$1"; fi; }
for profile in release debug; do
  for crate in target/$profile/build/*/; do
    [[ -d $crate ]] || continue
    ls -d "$crate"*/ 2>/dev/null | while read -r hash; do echo "$(newest "$hash" || echo 0) $hash"; done |
      sort -rn | tail -n +7 | while read -r at hash; do (( at > week )) || drop "${hash%/}"; done
  done
  incremental=target/$profile/incremental
  [[ -d $incremental ]] || continue
  for dir in "$incremental"/*/; do echo "$(stat -f %m "$dir") ${dir%/}"; done |
    awk '{name=$2; sub(/-[^-]*$/, "", name); print name, $1, $2}' | sort -k1,1 -k2,2rn |
    awk '++seen[$1] > 3 {print $3}' | while read -r dir; do drop "$dir"; done
done
