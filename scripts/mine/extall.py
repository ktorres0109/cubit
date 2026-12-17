#!/usr/bin/env python3
"""Install a Chrome Web Store extension once for every profile.

extall.py <store id>...   register, then quit and reopen Cubit
extall.py --enable        switch the registered ones on in every profile
"""
import json, pathlib, re, subprocess, sys, time

FOLDER = pathlib.Path.home() / "Library/Application Support/com.ardia.browser/Chromium/External Extensions"
STORE = '{"external_update_url": "https://clients2.google.com/service/update2/crx"}\n'


def valid(extension_id):
    return re.fullmatch(r"[a-p]{32}", extension_id) is not None


def call(*args):
    done = subprocess.run(["ardia", "call", *args, "--json"], capture_output=True, text=True)
    if done.returncode:
        raise SystemExit(done.stdout + done.stderr)
    return json.loads(done.stdout)


def enable():
    wanted = {f.stem for f in FOLDER.glob("*.json")}
    window = call("windows")[0]
    for profile in [p["id"] for p in call("profiles.list")]:
        call("windows.switchProfile", "-p", f"window={window['id']}", "-p", f"profile={profile}")
        time.sleep(6)
        for found in call("extensions.list", "-p", f"profile={profile}"):
            if found["id"] in wanted and not found["enabled"]:
                call("extensions.setEnabled", "-p", f"profile={profile}", "-p", f"id={found['id']}", "-p", "enabled:=true")
                print("enabled", found["name"], "in", profile)
    call("windows.switchProfile", "-p", f"window={window['id']}", "-p", f"profile={window['profile']}")


assert valid("a" * 32) and not valid("../x") and not valid("z" * 32)
if sys.argv[1:] == ["--enable"]:
    enable()
elif sys.argv[1:] and all(map(valid, sys.argv[1:])):
    FOLDER.mkdir(parents=True, exist_ok=True)
    for extension_id in sys.argv[1:]:
        (FOLDER / f"{extension_id}.json").write_text(STORE)
    print("Quit and reopen Cubit, then run: extall.py --enable")
else:
    raise SystemExit(__doc__)
