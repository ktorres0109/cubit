#!/usr/bin/env python3
"""Make every profile's extensions match Personal: installs, sign-ins and settings.

Cubit runs this itself while it starts (--at-launch). By hand, quit Cubit first.
What gets replaced is kept once in <data>/mine-extsync-previous/.
"""
import json, os, pathlib, re, shutil, sqlite3, subprocess, sys, tempfile

DATA = pathlib.Path.home() / "Library/Application Support/com.ardia.browser"
SOURCE = "Default"
USER_LOCATIONS = (1, 4, 6)
COOKIE_HOSTS = ("grammarly.com", "claude.ai", "claude.com")
APP = "^/Applications/Cubit\\.app/Contents/MacOS/"
STORE = '{"external_update_url": "https://clients2.google.com/service/update2/crx"}\n'


def read_json(path):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return {}


def installed(profile):
    found = {}
    for name in ("Preferences", "Secure Preferences"):
        for extension, entry in read_json(profile / name).get("extensions", {}).get("settings", {}).items():
            if re.fullmatch(r"[a-p]{32}", extension):
                found.setdefault(extension, {}).update(entry)
    return {i: e for i, e in found.items() if e.get("location") in USER_LOCATIONS}


def register(data, profiles):
    folder = data / "Chromium/External Extensions"
    removed = set(read_json(data / "mine-extensions.json").get("removed", []))
    added = []
    for profile in profiles:
        for extension, entry in installed(profile).items():
            target = folder / f"{extension}.json"
            if extension in removed:
                target.unlink(missing_ok=True)
            elif entry.get("from_webstore") and not target.exists():
                folder.mkdir(parents=True, exist_ok=True)
                target.write_text(STORE)
                added.append(extension)
    return added


def stores(extension):
    yield pathlib.Path("Local Extension Settings") / extension
    yield pathlib.Path("Sync Extension Settings") / extension
    for kind in ("leveldb", "blob"):
        yield pathlib.Path("IndexedDB") / f"chrome-extension_{extension}_0.indexeddb.{kind}"


def changed_at(profile, extension):
    return max((f.stat().st_mtime for s in stores(extension) for f in (profile / s).rglob("*") if f.is_file() and f.name not in ("LOCK", "LOG", "LOG.old")), default=0)


def carry(source, target, saved, extension):
    copied = 0
    for store in stores(extension):
        if not (source / store).is_dir():
            continue
        staged = target / store.parent / (store.name + ".mine-new")
        shutil.rmtree(staged, ignore_errors=True)
        staged.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(source / store, staged, ignore=shutil.ignore_patterns("LOCK"))
        if (target / store).exists():
            shutil.rmtree(saved / store, ignore_errors=True)
            (saved / store.parent).mkdir(parents=True, exist_ok=True)
            shutil.move(target / store, saved / store)
        staged.rename(target / store)
        copied += 1
    return copied


def cookie_file(profile):
    return next((p for p in (profile / "Network/Cookies", profile / "Cookies") if p.is_file()), None)


def carry_cookies(source, target, saved):
    here, there = cookie_file(source), cookie_file(target)
    if not here or not there:
        return 0
    saved.mkdir(parents=True, exist_ok=True)
    original = saved / "Cookies-original"
    if not original.exists():
        shutil.copy2(there, original)
    shutil.copy2(there, saved / "Cookies")
    db = sqlite3.connect(there)
    db.execute("ATTACH ? AS src", (str(here),))
    moved = 0
    with db:
        columns = ", ".join(row[1] for row in db.execute("PRAGMA main.table_info(cookies)"))
        for host in COOKIE_HOSTS:
            match = "host_key = ? OR host_key LIKE ?"
            names = (host, "%." + host)
            if not db.execute(f"SELECT count(*) FROM src.cookies WHERE {match}", names).fetchone()[0]:
                continue
            db.execute(f"DELETE FROM main.cookies WHERE {match}", names)
            moved += db.execute(f"INSERT INTO main.cookies ({columns}) SELECT {columns} FROM src.cookies WHERE {match}", names).rowcount
    db.close()
    return moved


def sync(data, force):
    chromium = data / "Chromium"
    source = chromium / SOURCE
    fresh_ids = set(read_json(data / "mine-fresh-profiles.json").get("profiles", []))
    targets = sorted(t for t in chromium.glob("Profile p-*") if t.name.removeprefix("Profile ") not in fresh_ids)
    added = register(data, [source, *targets])
    state_file = data / "mine-extsync.json"
    state = read_json(state_file)
    report = {"registered": added}
    for target in targets:
        done = state.setdefault(target.name, {})
        saved = data / "mine-extsync-previous" / target.name
        fresh = []
        for extension in installed(source):
            stamp = changed_at(source, extension)
            if stamp and (force or stamp > done.get(extension, 0)):
                if carry(source, target, saved, extension):
                    done[extension] = stamp
                    fresh.append(extension)
        cookies = cookie_file(source)
        stamp = cookies.stat().st_mtime if cookies else 0
        if force or stamp > done.get("cookies", 0):
            carry_cookies(source, target, saved)
            done["cookies"] = stamp
        report[target.name] = len(fresh)
    state_file.write_text(json.dumps(state))
    return report


def selftest():
    with tempfile.TemporaryDirectory() as scratch:
        data = pathlib.Path(scratch)
        signed, built_in = "a" * 32, "b" * 32
        for name, value, host in (("Default", "new", ".grammarly.com"), ("Profile p-1", "old", "other.test")):
            profile = data / "Chromium" / name
            store = profile / "Local Extension Settings" / signed
            store.mkdir(parents=True)
            (store / "000.ldb").write_text(value)
            os.utime(store / "000.ldb", (1000, 1000))
            (profile / "Preferences").write_text(json.dumps({"extensions": {"settings": {signed: {"location": 6, "from_webstore": True}, built_in: {"location": 5}}}}))
            db = sqlite3.connect(profile / "Cookies")
            db.execute("CREATE TABLE cookies (host_key TEXT, value TEXT)")
            db.execute("INSERT INTO cookies VALUES (?, ?)", (host, value))
            db.commit()
            db.close()
        target = data / "Chromium/Profile p-1"
        mine = target / "Local Extension Settings" / signed / "000.ldb"
        assert sync(data, False) == {"registered": [signed], "Profile p-1": 1}
        assert mine.read_text() == "new"
        assert (data / "mine-extsync-previous/Profile p-1/Local Extension Settings" / signed / "000.ldb").read_text() == "old"
        hosts = sorted(r[0] for r in sqlite3.connect(target / "Cookies").execute("SELECT host_key FROM cookies"))
        assert hosts == [".grammarly.com", "other.test"]
        db = sqlite3.connect(data / "Chromium/Default/Cookies")
        db.executemany("INSERT INTO cookies VALUES (?, ?)", [(".claude.ai", "mine"), ("platform.claude.com", "mine"), ("notclaude.ai.test", "x")])
        db.commit()
        db.close()
        db = sqlite3.connect(target / "Cookies")
        db.execute("INSERT INTO cookies VALUES (?, ?)", ("claude.ai", "theirs"))
        db.commit()
        db.close()
        sync(data, True)
        rows = sorted(sqlite3.connect(target / "Cookies").execute("SELECT host_key, value FROM cookies WHERE host_key LIKE '%claude%'"))
        assert rows == [(".claude.ai", "mine"), ("platform.claude.com", "mine")]
        original = sqlite3.connect(data / "mine-extsync-previous/Profile p-1/Cookies-original")
        assert [r[0] for r in original.execute("SELECT host_key FROM cookies")] == ["other.test"]
        mine.write_text("refreshed here")
        assert sync(data, False) == {"registered": [], "Profile p-1": 0}
        assert mine.read_text() == "refreshed here"
        newer = data / "Chromium/Default/Local Extension Settings" / signed / "000.ldb"
        newer.write_text("signed in again")
        os.utime(newer, (2000000000, 2000000000))
        assert sync(data, False)["Profile p-1"] == 1 and mine.read_text() == "signed in again"
        (data / "mine-fresh-profiles.json").write_text(json.dumps({"profiles": ["p-1"]}))
        assert "Profile p-1" not in sync(data, True), "a fresh profile never gets Personal's sign-ins"
        (data / "mine-fresh-profiles.json").unlink()
        assert not (data / "Chromium/External Extensions" / f"{built_in}.json").exists()
        (data / "mine-extensions.json").write_text(json.dumps({"removed": [signed]}))
        (data / "Chromium/External Extensions" / f"{signed}.json").write_text("{}")
        assert sync(data, False)["registered"] == []
        assert not (data / "Chromium/External Extensions" / f"{signed}.json").exists()


def others_running():
    found = subprocess.run(["pgrep", "-f", APP], capture_output=True, text=True).stdout.split()
    return [p for p in found if int(p) != os.getppid()]


if __name__ == "__main__":
    arguments = sys.argv[1:]
    if arguments == ["--selftest"]:
        selftest()
        print("selftest ok")
    elif arguments[:1] == ["--at-launch"] and len(arguments) == 2:
        if pathlib.Path(arguments[1]) == DATA and not others_running():
            print(sync(DATA, False))
    elif not arguments:
        if others_running():
            raise SystemExit("Quit Cubit first")
        print(sync(DATA, True))
    else:
        raise SystemExit(__doc__)
