#!/bin/bash
set -euo pipefail
export DEVELOPER_DIR=/Applications/Xcode-beta.app/Contents/Developer
export PATH=/opt/homebrew/opt/rustup/bin:$PATH
export CARGO_INCREMENTAL=1 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
# Half the cores at low priority, so the Mac stays cool and quick for the user.
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-6}
cd "$(dirname "$0")/../.."
exec taskpolicy -c utility nice -n 10 cargo test "$@"
