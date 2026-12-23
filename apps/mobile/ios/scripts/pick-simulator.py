#!/usr/bin/env python3
"""Prints the UDID of a simulator on the newest iOS runtime: pick-simulator.py <iPhone|iPad> [preferred name]"""
import json
import subprocess
import sys

family = sys.argv[1]
preferred = sys.argv[2] if len(sys.argv) > 2 else ""


def simctl(what):
    return json.loads(subprocess.check_output(["xcrun", "simctl", "list", what, "available", "-j"]))[what]


runtimes = {
    runtime["identifier"]: tuple(int(part) for part in runtime["version"].split("."))
    for runtime in simctl("runtimes")
    if runtime.get("platform") == "iOS"
}
devices = [
    (runtimes[runtime], device["name"] == preferred, device["name"], device["udid"])
    for runtime, listed in simctl("devices").items()
    if runtime in runtimes
    for device in listed
    if device["name"].startswith(family)
]
if not devices:
    sys.exit(f"No available {family} simulator")

version, _, name, udid = max(devices)
print(f"{name}, iOS {'.'.join(map(str, version))}", file=sys.stderr)
print(udid)
