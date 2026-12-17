#!/usr/bin/env python3
"""Keep Cubit in the Dock and drop any old Ardia tile."""
import plistlib, subprocess

APP = "/Applications/Cubit.app/"


def tile():
    return {"tile-type": "file-tile", "tile-data": {"file-label": "Cubit", "bundle-identifier": "com.ardia.browser", "file-data": {"_CFURLString": "file://" + APP, "_CFURLStringType": 15}}}


def address(item):
    return item.get("tile-data", {}).get("file-data", {}).get("_CFURLString", "")


def pinned(apps):
    kept = [a for a in apps if not address(a).endswith("/Ardia.app/")]
    if any(address(a) == "file://" + APP for a in kept):
        return kept
    at = next((i for i, a in enumerate(kept) if address(a).endswith("/Safari.app/")), 0)
    return kept[:at] + [tile()] + kept[at:]


def selftest():
    other = {"tile-data": {"file-data": {"_CFURLString": "file:///x/Safari.app/"}}}
    old = {"tile-data": {"file-data": {"_CFURLString": "file:///Applications/Ardia.app/"}}}
    once = pinned([old, other])
    assert once == [tile(), other] and pinned(once) == once


def main():
    dock = plistlib.loads(subprocess.run(["defaults", "export", "com.apple.dock", "-"], check=True, capture_output=True).stdout)
    wanted = pinned(dock["persistent-apps"])
    if wanted != dock["persistent-apps"]:
        dock["persistent-apps"] = wanted
        subprocess.run(["defaults", "import", "com.apple.dock", "-"], check=True, input=plistlib.dumps(dock))
        subprocess.run(["killall", "Dock"], check=True)
        print("Dock updated")
    else:
        print("Dock already right")


if __name__ == "__main__":
    import sys
    selftest() if sys.argv[1:] == ["--selftest"] else main()
