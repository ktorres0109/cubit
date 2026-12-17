#!/usr/bin/env python3
"""Check the user's features in the running Cubit. Opens its own background tabs and closes them.

It switches the front window through every profile and puts it back.
"""
import json, pathlib, subprocess, sys, time

ARTICLE = "https://en.wikipedia.org/wiki/Hoover_Dam"
MCP = pathlib.Path(__file__).with_name("mcp.mjs")
failures = []


def call(method, **params):
    done = subprocess.run(["ardia", "call", method, "--params", json.dumps(params), "--json"], capture_output=True, text=True)
    if done.returncode:
        raise RuntimeError((done.stdout + done.stderr).strip())
    return json.loads(done.stdout)


def check(name, ok, detail=""):
    print("ok  " if ok else "FAIL", name, detail)
    if not ok:
        failures.append(name)


def tab(url, wait=8):
    opened = call("new_tab", url=url, background=True)["tab"]
    time.sleep(wait)
    return opened


def close(opened):
    call("run", command="closeTab", tab=opened)


def buttons(opened):
    return call("tabs.snapshot", tab=opened, maxRefs=2000, interactiveOnly=True)["refs"]


def press(opened, name):
    found = next(r for r in buttons(opened) if r["role"] == "button" and r.get("name") == name)
    clicked = call("tabs.click", tab=opened, ref=found["ref"])["clicked"]
    time.sleep(1.5)
    return clicked


def profiles():
    window = call("windows")[0]
    pins = {}
    try:
        for profile in call("profiles.list"):
            call("windows.switchProfile", window=window["id"], profile=profile["id"])
            time.sleep(5)
            found = call("extensions.list", profile=profile["id"])
            pins[profile["name"]] = sorted(e["name"] for e in found if e["pinned"])
            on = {e["name"].split()[0] for e in found if e["enabled"]}
            missing = {"Bitwarden", "Claude", "Grammarly:", "Knockoff"} - on
            check(f"shared extensions on in {profile['name']}", not missing, ", ".join(missing))
            check(f"Top Apps not shared in {profile['name']}", profile["shareTopApps"] is False)
    finally:
        call("windows.switchProfile", window=window["id"], profile=window["profile"])
    check("same pinned extensions everywhere", len({tuple(v) for v in pins.values()}) == 1, str(pins))


def reader():
    opened = tab(ARTICLE, 10)
    try:
        call("run", command="toggleReader", tab=opened)
        time.sleep(3)
        names = {r.get("name") for r in buttons(opened) if r["role"] == "button"}
        wanted = {"Table of Contents", "Colors and Width", "Summarize with Claude", "Close Reader (Esc)"}
        check("reader controls", wanted <= names, ", ".join(wanted - names))
        press(opened, "Table of Contents")
        check("reader contents list", any(r.get("name") == "Construction" and r["role"] == "button" for r in buttons(opened)))
        press(opened, "Colors and Width")
        link = lambda: next(r["box"][0] for r in buttons(opened) if r.get("name") == "Hydroelectricity")
        press(opened, "Narrow")
        narrow = link()
        press(opened, "Wide")
        check("reader wide column", link() < narrow, f"{narrow:.0f} to {link():.0f}")
        press(opened, "Narrow")
    finally:
        close(opened)


def engines():
    for url, chromium in (("https://example.com", True), ("https://www.xbox.com/play", False)):
        opened = tab(url)
        try:
            try:
                call("tabs.snapshot", tab=opened, maxRefs=1)
                found = True
            except RuntimeError:
                found = False
            check(f"{url} opens in {'Chromium' if chromium else 'WebKit'}", found is chromium)
        finally:
            close(opened)


def mcp():
    done = subprocess.run(["node", str(MCP), "--selftest"], capture_output=True, text=True)
    check("MCP self-test", done.returncode == 0, done.stderr[-200:])


for step in (mcp, profiles, reader, engines):
    try:
        step()
    except Exception as error:
        check(step.__name__, False, repr(error)[:300])
print(f"{len(failures)} failed")
sys.exit(1 if failures else 0)
