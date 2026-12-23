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

# An unknown base is an error, not "no contract yet": otherwise a shallow clone would pass silently.
git rev-parse --verify --quiet "$base^{commit}" >/dev/null || { echo "Unknown base commit: $base" >&2; exit 2; }
if ! git cat-file -e "$base:$spec" 2>/dev/null; then
  echo "No mobile contract at $base: nothing to compare."
  exit 0
fi
old="$(mktemp)"
trap 'rm -f "$old"' EXIT
git show "$base:$spec" > "$old"
"$oasdiff" breaking --fail-on ERR "$old" "$spec"
