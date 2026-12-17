#!/usr/bin/env python3
"""Harder checks of the user's features, each able to fail. QUITS AND REOPENS Cubit.

It toggles one pin, switches the front window through the profiles and puts both back.
"""
import json, pathlib, struct, subprocess, sys, time, urllib.parse, zlib, base64

HERE = pathlib.Path(__file__).resolve().parent
ARTICLE = "https://en.wikipedia.org/wiki/Hoover_Dam"
APP = "^/Applications/Cubit\\.app/Contents/MacOS/"
failures = []


def call(method, **params):
    done = subprocess.run(["ardia", "call", method, "--params", json.dumps(params), "--json"], capture_output=True, text=True)
    if done.returncode:
        raise RuntimeError((done.stdout + done.stderr).strip())
    return json.loads(done.stdout)


def check(name, ok, detail=""):
    print("ok  " if ok else "FAIL", name, detail, flush=True)
    if not ok:
        failures.append(name)


def window():
    return call("windows")[0]


def go(profile):
    call("windows.switchProfile", window=window()["id"], profile=profile)
    time.sleep(5)


def profiles():
    return [p["id"] for p in call("profiles.list")]


def pinned(profile):
    return [e["id"] for e in call("extensions.list", profile=profile) if e["pinned"]]


def tab(url, wait=8):
    opened = call("new_tab", url=url, background=True)["tab"]
    time.sleep(wait)
    return opened


def close(opened):
    call("run", command="closeTab", tab=opened)


def refs(opened):
    return call("tabs.snapshot", tab=opened, maxRefs=2000, interactiveOnly=True)["refs"]


def find(opened, role, name):
    return next(r for r in refs(opened) if r["role"] == role and r.get("name") == name)


def press(opened, name):
    clicked = call("tabs.click", tab=opened, ref=find(opened, "button", name)["ref"])["clicked"]
    time.sleep(1.5)
    return clicked


def eventually(probe, seconds=30, every=2):
    until = time.time() + seconds
    while True:
        found = probe()
        if found or time.time() > until:
            return found
        time.sleep(every)


def all_tabs():
    found = call("list_tabs")
    return found if isinstance(found, list) else found.get("tabs", [])


def corner(opened):
    time.sleep(1.5)
    shot = call("tabs.screenshot", tab=opened, format="png", scale=0.1)
    data = base64.b64decode(shot["data"])
    at, packed, colour = 8, b"", 2
    while at < len(data):
        size, kind = struct.unpack(">I4s", data[at:at + 8])
        body = data[at + 8:at + 8 + size]
        if kind == b"IHDR":
            colour = body[9]
        if kind == b"IDAT":
            packed += body
        at += 12 + size
    line = zlib.decompress(packed)
    return tuple(line[1:4]) if colour in (2, 6) else (line[1],) * 3


def near(a, b, slack=14):
    return all(abs(x - y) <= slack for x, y in zip(a, b))


def restart():
    subprocess.run(["osascript", "-e", 'tell application id "com.ardia.browser" to quit'], check=True)
    for _ in range(30):
        if subprocess.run(["pgrep", "-f", APP], capture_output=True).returncode:
            break
        time.sleep(1)
    else:
        raise RuntimeError("Cubit didn't quit")
    subprocess.run(["open", "-g", "/Applications/Cubit.app"], check=True)
    for _ in range(30):
        time.sleep(3)
        try:
            call("status")
            break
        except RuntimeError:
            pass
    time.sleep(10)


def pins_reach_profiles_not_yet_open():
    target = None
    for wanted in (False, True):
        restart()
        first = window()["profile"]
        target = target or next(iter(sorted(pinned(first))), None)
        if target is None:
            check("a pinned extension to toggle", False, "nothing is pinned")
            return
        others = [p for p in profiles() if p != first]
        call("extensions.setPinned", profile=first, id=target, pinned=wanted)
        time.sleep(3)
        try:
            for other in others:
                go(other)
                time.sleep(4)
                check(f"{'pin' if wanted else 'unpin'} after restart reaches {other}", (target in pinned(other)) is wanted)
        finally:
            go(first)


def pin_survives_restart():
    restart()
    start = window()["profile"]
    sets = {}
    try:
        for profile in profiles():
            go(profile)
            sets[profile] = sorted(pinned(profile))
    finally:
        go(start)
    check("the same pins in every profile after a restart", len({tuple(v) for v in sets.values()}) == 1 and all(sets.values()), str({k: len(v) for k, v in sets.items()}))


def same_extensions_everywhere():
    start = window()["profile"]
    sets = {}
    try:
        for profile in profiles():
            go(profile)
            sets[profile] = {e["id"]: (e["name"], e["enabled"]) for e in call("extensions.list", profile=profile)}
    finally:
        go(start)
    everywhere = set().union(*sets.values())
    for profile, found in sets.items():
        names = {i: n for s in sets.values() for i, (n, _) in s.items()}
        missing = [names[i] for i in everywhere - set(found)]
        check(f"{profile} has every extension", not missing, ", ".join(missing))
        off = [n for i, (n, on) in found.items() if not on and any(s.get(i, ("", False))[1] for s in sets.values())]
        check(f"{profile} has nothing switched off that is on elsewhere", not off, ", ".join(off))


def one_switch_for_every_profile():
    hide = "caildndgpdcmfgoofmdgojmankmhegfe"
    first = window()["profile"]
    others = [p for p in profiles() if p != first]

    def enabled(profile):
        return next(e["enabled"] for e in call("extensions.list", profile=profile) if e["id"] == hide)

    try:
        for wanted in (False, True):
            call("extensions.setEnabled", profile=first, id=hide, enabled=wanted)
            time.sleep(5)
            for other in others:
                go(other)
                time.sleep(3)
                check(f"switching an extension {'on' if wanted else 'off'} in {first} reaches {other}", enabled(other) is wanted)
            go(first)
    finally:
        call("extensions.setEnabled", profile=first, id=hide, enabled=True)
        time.sleep(4)


def launch_syncs_extensions():
    data = pathlib.Path.home() / "Library/Application Support/com.ardia.browser"
    entry = data / "Chromium/External Extensions/pjgickchbiikhdfpmecaabkphmofpdce.json"
    entry.unlink(missing_ok=True)
    began = time.time()
    restart()
    check("launch registers a store extension for every profile again", entry.is_file())
    state = data / "mine-extsync.json"
    check("launch ran the sync", state.is_file() and state.stat().st_mtime >= began)
    carried = json.loads(state.read_text()) if state.is_file() else {}
    others = [p for p in profiles() if p != "default"]
    check("sync covers every other profile", all(f"Profile {p}" in carried for p in others), str(list(carried)))


def signed_in_everywhere():
    start = window()["profile"]
    try:
        for profile in profiles():
            go(profile)
            opened = tab("https://app.grammarly.com/", 5)
            try:
                check(f"Grammarly signed in on {profile}", eventually(lambda: any((r.get("name") or "").startswith("Sign out") for r in refs(opened)), 40))
            finally:
                close(opened)
    finally:
        go(start)


def reader_themes_paint():
    opened = tab(ARTICLE, 10)
    try:
        call("run", command="toggleReader", tab=opened)
        time.sleep(3)
        press(opened, "Colors and Width")
        for name, ground in (("Light", (255, 255, 255)), ("Sepia", (244, 236, 221)), ("Gray", (74, 74, 77)), ("Dark", (28, 28, 30))):
            press(opened, name)
            seen = corner(opened)
            check(f"reader {name} paints its ground", near(seen, ground), str(seen))
        press(opened, "Auto")
        press(opened, "Close Reader (Esc)")
        check("closing the reader gives the page back", not any(r.get("name") == "Close Reader (Esc)" for r in refs(opened)) and any(r["role"] == "searchbox" for r in refs(opened)))
    finally:
        close(opened)


def reader_summarize():
    opened = tab(ARTICLE, 10)
    made = []
    try:
        call("run", command="toggleReader", tab=opened)
        time.sleep(3)
        before = {t.get("id") or t.get("tab") for t in all_tabs()}
        call("tabs.click", tab=opened, ref=find(opened, "button", "Summarize with Claude")["ref"])
        urls = []

        def asked():
            made[:] = [t for t in all_tabs() if (t.get("id") or t.get("tab")) not in before]
            urls.extend(urllib.parse.unquote(t.get("url", "")) for t in made)
            return any("claude.ai/new?q=" in u and "wiki/Hoover_Dam" in u for u in urls)

        check("Summarize opens Claude with this page", eventually(asked, 8, 0.3), str(urls[-2:])[:160])
    finally:
        for t in made:
            close(t.get("id") or t.get("tab"))
        close(opened)


def click_search(opened, retries=1):
    box = next(r for r in refs(opened) if r["role"] in ("searchbox", "combobox") and r.get("name") == "Search Wikipedia")
    try:
        return call("tabs.click", tab=opened, ref=box["ref"])
    except RuntimeError as error:
        if not retries or "take a new snapshot" not in str(error):
            raise
        return click_search(opened, retries - 1)


def cursor_does_not_get_in_the_way():
    opened = tab(ARTICLE, 10)
    try:
        for attempt in range(3):
            time.sleep(4)
            reply = click_search(opened)
            check(f"click {attempt + 1} lands with the cursor on the page", reply["clicked"] and not reply.get("blocked"), json.dumps(reply)[:160])
        call("tabs.input", tab=opened, action="text", text="Colorado River")
        time.sleep(3)
        names = [r.get("name") or "" for r in call("tabs.snapshot", tab=opened, maxRefs=2000)["refs"]]
        check("typed text reaches the page", any(n.startswith("Colorado River") for n in names))
        check("the cursor stays out of the snapshot", not any(n.startswith("Claude is") or n == "Claude" for n in names))
        link = next(r for r in refs(opened) if r["role"] == "link" and r.get("name") == "Talk")
        call("tabs.input", tab=opened, action="key", key="Escape")
        call("tabs.click", tab=opened, ref=link["ref"])
        time.sleep(6)
        check("a link clicked under the cursor navigates", "Talk:" in urllib.parse.unquote(call("tabs.get", tab=opened)["url"]))
    finally:
        close(opened)


def mcp_refuses_what_it_should():
    server = subprocess.Popen(["node", str(HERE / "mcp.mjs")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    users_tab = window()
    try:
        def ask(number, name, args):
            server.stdin.write(json.dumps({"jsonrpc": "2.0", "id": number, "method": "tools/call", "params": {"name": name, "arguments": args}}) + "\n")
            server.stdin.flush()
            return json.loads(server.stdout.readline())["result"]

        theirs = all_tabs()[0]
        for number, (what, name, args) in enumerate((
            ("a tab the person opened", "snapshot", {"tab": theirs.get("id") or theirs.get("tab")}),
            ("a checkout address", "open", {"url": "https://www.amazon.com/gp/buy/checkout"}),
            ("a local file", "open", {"url": "file:///etc/hosts"}),
            ("an extension page", "open", {"url": "chrome-extension://nngceckbapebfimnlniiiahkandclblb/popup/index.html"}),
            ("closing the person's tab", "close", {"tab": theirs.get("id") or theirs.get("tab")}),
            ("a terminal write", "terminal", {"args": ["config", "set", "x", "y"]}),
            ("an unknown tool", "constructor", {}),
        ), 1):
            check(f"MCP refuses {what}", ask(number, name, args).get("isError") is True)
    finally:
        server.stdin.close()
        server.wait(timeout=10)


def streaming_sites_use_webkit():
    for url in ("https://play.xbox.com/", "https://www.netflix.com/", "https://musescore.com/"):
        opened = tab(url)
        try:
            try:
                call("tabs.snapshot", tab=opened, maxRefs=1)
                chromium = True
            except RuntimeError as error:
                chromium = "no page" not in str(error)
            check(f"{url} runs on WebKit", not chromium)
        finally:
            close(opened)


STEPS = (one_switch_for_every_profile, launch_syncs_extensions, same_extensions_everywhere, pins_reach_profiles_not_yet_open, pin_survives_restart, signed_in_everywhere, reader_themes_paint, reader_summarize,
         cursor_does_not_get_in_the_way, mcp_refuses_what_it_should, streaming_sites_use_webkit)

for step in [s for s in STEPS if not sys.argv[1:] or s.__name__ in sys.argv[1:]]:
    try:
        step()
    except Exception as error:
        check(step.__name__, False, repr(error)[:300])
print(f"{len(failures)} failed")
sys.exit(1 if failures else 0)
