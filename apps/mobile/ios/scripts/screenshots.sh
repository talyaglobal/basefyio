#!/usr/bin/env bash
# Launches the built app in a simulator and photographs the Home tab.
# Usage: screenshots.sh <Basefyio.app> <output directory> <simulator UDID> <name prefix> <appearance>...
set -euo pipefail

app=$1 out=$2 udid=$3 prefix=$4
shift 4
bundle_id=com.basefyio.app
mkdir -p "$out"

xcrun simctl bootstatus "$udid" -b
xcrun simctl status_bar "$udid" override --time 9:41 --batteryState charged --batteryLevel 100 || true
xcrun simctl install "$udid" "$app"

for appearance in "$@"; do
  xcrun simctl ui "$udid" appearance "$appearance"
  xcrun simctl launch --terminate-running-process "$udid" "$bundle_id"
  # The app loads live data; a cold simulator on a shared runner is slow.
  sleep 25
  # Fails when the app has crashed since the launch.
  xcrun simctl spawn "$udid" launchctl list | grep -F "$bundle_id"
  xcrun simctl io "$udid" screenshot "$out/$prefix-$appearance.png"
done
