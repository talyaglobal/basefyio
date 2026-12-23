#!/usr/bin/env bash
# Prints the path of the newest released Xcode on this machine. Betas and release candidates are used only when
# nothing else is installed.
set -euo pipefail

candidates=$(find /Applications -maxdepth 1 -type d -name 'Xcode*.app')
released=$(grep -viE 'beta|candidate' <<<"$candidates" || true)

while read -r app; do
  [ -n "$app" ] || continue
  version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")
  printf '%s\t%s\n' "$version" "$app"
done <<<"${released:-$candidates}" | sort -V | tail -1 | cut -f2
