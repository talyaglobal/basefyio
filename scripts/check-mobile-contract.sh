#!/usr/bin/env bash
# Fails when the mobile API contract breaks an app that is already installed: compares the contract of a base
# commit with the one in the tree. A base without a contract (the first version) is skipped.
#
#   scripts/check-mobile-contract.sh <base-ref>      OASDIFF=/path/to/oasdiff to pick the binary
set -euo pipefail
base="${1:?usage: $0 <base-ref>}"
oasdiff="${OASDIFF:-oasdiff}"
spec=apps/mobile/contract/platform-mobile.openapi.json
cd "$(git rev-parse --show-toplevel)"

# The first push of a branch names an all-zero base, and after a force push the old commit may be gone: then the
# commit before this one is the base. Without that one either it is an error, not "no contract yet": otherwise a
# shallow clone would pass silently.
known() { git rev-parse --verify --quiet "$1^{commit}" >/dev/null; }
if ! known "$base"; then
  known HEAD^ || { echo "Unknown base commit: $base" >&2; exit 2; }
  echo "Unknown base commit $base: comparing with HEAD^ instead."
  base='HEAD^'
fi
if ! git cat-file -e "$base:$spec" 2>/dev/null; then
  echo "No mobile contract at $base: nothing to compare."
  exit 0
fi
old="$(mktemp)"
trap 'rm -f "$old"' EXIT
git show "$base:$spec" > "$old"
"$oasdiff" breaking --fail-on ERR "$old" "$spec"
