#!/usr/bin/env bash
# the user's fork. `sync.sh` lists what upstream added; `sync.sh merge` merges the newest release tag,
# runs our tests and builds. Branch `mine` and build/ change only if all of that passes.
# `sync.sh build` rebuilds `mine`; `sync.sh later` applies that build
# the next time Cubit quits, `sync.sh update` restarts it now. `sync.sh scripts` ships script-only changes in seconds.
set -euo pipefail
cd "$(dirname "$0")/../.."
export PATH="/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode-beta.app/Contents/Developer}"

# Builds take half the cores at low priority, so the Mac stays cool and quick for the user. CARGO_BUILD_JOBS overrides.
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-6}"
case "${1:-}" in quick | build | merge)
  if [[ -z "${MINE_GENTLE:-}" ]]; then MINE_GENTLE=1 exec taskpolicy -c utility nice -n 10 "$PWD/scripts/mine/sync.sh" "$@"; fi ;;
esac

check_and_build() {
  export CARGO_INCREMENTAL=1 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
  { cargo test -p ardia-ui --lib mine_ && cargo test -p ardia-omnibox --lib mine_ && cargo test -p ardia-state --test integration mine_ &&
    cargo test -p ardia-state --lib mine_ && cargo test -p ardia-app --lib mine_; } 2>&1 | tee target/mine-test.log
  for name in mine_profile_swipes_wrap_around_the_ends \
    mine_extensions_sits_after_profiles \
    mine_each_settings_section_is_its_own_page \
    mine_profiles_with_their_own_logins_share_one_top_apps_list_in_order \
    mine_a_pin_reaches_every_profile_but_private_stays_alone \
    mine_a_pin_is_remembered_for_profiles_that_load_later \
    mine_a_website_cannot_open_the_command_bar \
    mine_video_settings_keep_only_known_values_of_the_right_kind \
    mine_hud_reads_netstat_and_ping \
    mine_a_new_shared_extension_is_enabled_once_and_a_later_off_is_respected \
    mine_a_removed_or_switched_extension_is_remembered_for_every_profile \
    mine_only_the_approved_cli_keeps_its_token_after_disconnecting mine_listen_calls_one_player_method mine_clipped_names_stay_inside_downloads_and_only_web_images_are_fetched \
    mine_a_download_dropped_on_empty_sidebar_space_opens_a_tab \
    mine_a_wrapping_swipe_slides_on_into_the_first_page_then_rests_there \
    mine_a_page_gets_cmd_s_before_auto_hide_tabs \
    mine_a_state_file_is_replaced_whole_and_leaves_nothing_behind \
    mine_only_an_extensions_new_tab_page_counts; do
    grep -q "$name ... ok" target/mine-test.log
  done
  /usr/bin/python3 -I scripts/mine/extsync.py --selftest
  find crates/ardia-app/assets -name '*.js' -not -path '*/node_modules/*' -print0 | xargs -0 -n1 node --check
  node --test scripts/mine/*.test.mjs
  python3 -I scripts/mine/dock.py --selftest
  grep -q 'ardia.reader.extras' crates/ardia-app/assets/reader/install.js
  if grep -q 'SUFeedURL' crates/ardia-app/resources/release/Info.plist; then echo 'Sparkle feed is back' >&2; return 1; fi
  grep -q 'options.mock_keychain = self.scratch;' crates/ardia-app/src/cli.rs
  python3 -I scripts/mine/rebrand.py scripts/build-gpui-macos.sh --release --brand release --out "$1"
  scripts/mine/brand.sh "$1/Ardia.app"
}

# A waiter must not grab a half-branded build.
stop_waiter() { pkill -f 'bash .*scripts/mine/sync.sh later$' || true; }

running() { pgrep -f "^/Applications/(Ardia|Cubit)\.app/Contents/MacOS/" >/dev/null; }

# Swaps the build in the moment Cubit is closed. Nothing slow runs first, so a quick reopen can't win.
if [[ "${1:-}" == later ]]; then
  while [[ -d build/Ardia.app ]]; do
    if running || ! scripts/mine/sync.sh install; then sleep 0.5; fi
  done
  exit
fi

if [[ "${1:-}" == update ]]; then
  stop_waiter
  [[ -d build/Ardia.app ]] || { echo "Nothing built" >&2; exit 1; }
  osascript -e 'tell application id "com.ardia.browser" to quit'
  for _ in $(seq 60); do running || break; sleep 0.5; done
  scripts/mine/sync.sh install
  echo "== launch $(date)" >> target/cubit-run.log; open --stdout target/cubit-run.log --stderr target/cubit-run.log /Applications/Cubit.app
  exit
fi

# Copies build/ over /Applications/Cubit.app.
if [[ "${1:-}" == install ]]; then
  app=/Applications/Cubit.app
  if pgrep -f "^/Applications/(Ardia|Cubit)\.app/Contents/MacOS/" >/dev/null; then echo "Quit Ardia first" >&2; exit 1; fi
  [[ -d build/Ardia.app ]] || { echo "Nothing built" >&2; exit 1; }
  rm -rf "$app" /Applications/Ardia.app
  mv build/Ardia.app "$app"
  python3 -I scripts/mine/dock.py
  echo "Installed $app"
  exit
fi

# Everyday changes: no tests, no whole-program optimising, only what changed recompiles. Queues itself.
# Shares target/ (disk is tight), so the next `build` recompiles. `build` stays for upstream merges.
if [[ "${1:-}" == quick ]]; then
  find crates/ardia-app/resources/extensions crates/ardia-app/assets -name '*.js' -not -path '*/node_modules/*' -print0 |
    xargs -0 -n1 node --check || { echo "A built-in script has a syntax error" >&2; exit 1; }
  stop_waiter
  CARGO_PROFILE_RELEASE_LTO=off CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 \
    CARGO_PROFILE_RELEASE_INCREMENTAL=true \
    python3 -I scripts/mine/rebrand.py scripts/build-gpui-macos.sh --release --brand release --out "$PWD/build"
  scripts/mine/brand.sh "$PWD/build/Ardia.app"
  if [[ -z "$(find target/.pruned -mtime -1 2>/dev/null)" ]]; then scripts/mine/prune.sh && touch target/.pruned; fi
  (nohup scripts/mine/sync.sh later > target/mine-later.log 2>&1 &)
  echo "Queued: applies when Cubit is closed"
  exit
fi

# Only scripts, pages or built-in extensions changed: seconds instead of a build. Refuses if compiled code changed.
if [[ "${1:-}" == scripts ]]; then
  find crates/ardia-app/resources/extensions crates/ardia-app/assets -name '*.js' -not -path '*/node_modules/*' -print0 |
    xargs -0 -n1 node --check || { echo "A script has a syntax error" >&2; exit 1; }
  stop_waiter
  from=build/Ardia.app; [[ -d $from ]] || from=/Applications/Cubit.app
  if [[ "$(cat "$from/Contents/Resources/cubit-rust.txt" 2>/dev/null)" != "$(scripts/mine/rust-stamp.sh)" ]]; then
    [[ ! -d build/Ardia.app ]] || (nohup scripts/mine/sync.sh later > target/mine-later.log 2>&1 &)
    echo "Compiled code changed too: use scripts/mine/sync.sh quick" >&2; exit 1
  fi
  if [[ $from != build/Ardia.app ]]; then
    rm -rf build/.scripts.app; mkdir -p build
    cp -c -R "$from" build/.scripts.app
    scripts/mine/dress.sh build/.scripts.app
    mv build/.scripts.app build/Ardia.app
  else
    scripts/mine/dress.sh build/Ardia.app
  fi
  codesign --verify --deep --strict build/Ardia.app
  (nohup scripts/mine/sync.sh later > target/mine-later.log 2>&1 &)
  echo "Queued: applies when Cubit is closed"
  exit
fi

if [[ "${1:-}" == build ]]; then
  stop_waiter
  check_and_build "$PWD/build"
  exit
fi

git fetch -q upstream --tags
latest=$(git -c versionsort.suffix=-nightly tag -l 'v*' --sort=-v:refname | head -1)
if git merge-base --is-ancestor "$latest" mine; then
  echo "Up to date with $latest"
  exit
fi
if [[ "${1:-}" != merge ]]; then
  echo "New in $latest:"
  git log --no-merges --format='%h %s' "mine..$latest"
  exit
fi
[[ -z "$(git status --porcelain)" ]] || { echo "Commit or stash your changes first" >&2; exit 1; }
git checkout -q -B sync mine
git merge --no-edit "$latest" || { echo "Conflicts: resolve on branch sync. mine is untouched." >&2; exit 1; }
check_and_build "$PWD/build-next"
git checkout -q mine
git merge -q --ff-only sync
rm -rf build-prev
[[ ! -d build ]] || mv build build-prev
mv build-next build
echo "Merged $latest. New app: $PWD/build/Ardia.app (previous: build-prev)"
