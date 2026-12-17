#!/usr/bin/env python3
"""Runs a build with every visible "Ardia" renamed to Cubit, then puts the sources back."""
import hashlib, os, pathlib, re, signal, subprocess, sys, tempfile

LITERAL = re.compile(r'"(?:\\.|[^"\\])*"', re.S)
# Names that find saved data (keychain items, folders, JS worlds) stay as they are.
KEPT = r" Safe Storage| Helper| Sync| Recovery| Connected| Plugins| secret| Tab History| Shared| Share | Translate|\.app"
NAME = re.compile(rf"(?<![/\\\-])\bArdia\b(?!{KEPT}|[/.\-]\w|/)")


def spaced(text):
    return " " in text and "GPUI" not in text


def rebrand(source, only=lambda text: True):
    def swap(match):
        text = match[0]
        return text if not only(text) else NAME.sub("Cubit", text)
    return LITERAL.sub(swap, source)


assert rebrand('"Quit Ardia"') == '"Quit Cubit"'
assert rebrand('"Ardia Safe Storage" "~/x/Ardia" ArdiaCore "X-Ardia-Key" "Ardia.transportLoss"') == \
    '"Ardia Safe Storage" "~/x/Ardia" ArdiaCore "X-Ardia-Key" "Ardia.transportLoss"'
assert rebrand('"Ardia GPUI" "Little Ardia" "Ardia"', spaced) == '"Ardia GPUI" "Little Cubit" "Ardia"'
assert rebrand('"<p>that Ardia cannot</p>" "Ardia/{}" "pages (ardia://x)"') == '"<p>that Cubit cannot</p>" "Ardia/{}" "pages (ardia://x)"'
assert NAME.sub("Cubit", ">Ardia</span> Support/Ardia/CLI Ardia.") == ">Cubit</span> Support/Ardia/CLI Cubit."

root = pathlib.Path(__file__).resolve().parents[2]
whole = [*root.glob("crates/ardia-ui/src/**/*.rs"), root / "crates/ardia-state/src/commands.rs",
         root / "crates/ardia-app/src/close_warnings.rs", root / "crates/ardia-app/src/control_doorbell.rs",
         root / "crates/ardia-app/src/shell.rs"]
sentences = [f for f in root.glob("crates/*/src/**/*.rs") if f not in whole and f.name != "control_protocol.rs" and "ardia-telemetry" not in f.parts]
# Pages and copy the app shows that are not Rust.
plain = [root / p for p in ("crates/ardia-app/assets/meadow/index.html", "crates/ardia-ui/src/settings/whats_sent.json",
                            "crates/ardia-app/src/control_ops/setting_schemas.json", "apps/browser/official-plugins.json",
                            "crates/ardia-app/src/control_protocol.rs")]
originals = {f: f.read_bytes() for f in [*whole, *sentences, *plain]}
changed = {f: rebrand(originals[f].decode()).encode() for f in whole}
changed |= {f: rebrand(originals[f].decode(), spaced).encode() for f in sentences}
changed |= {f: NAME.sub("Cubit", originals[f].decode()).encode() for f in plain}
# The `ardia` command line tool is upstream's; it expects the app to answer with this name.
protocol = root / "crates/ardia-app/src/control_protocol.rs"
changed[protocol] = changed[protocol].replace(b'"app": "Cubit"', b'"app": "Ardia"')
changed = {f: b for f, b in changed.items() if b != originals[f]}


def put(file, content, when):
    """Writes the file and gives it back its own time: cargo goes by times, and a fresh one rebuilds everything."""
    file.write_bytes(content)
    if when is not None:
        os.utime(file, ns=(when, when))


def restored(file, edited):
    """The source with an edit made during the build kept: both sides start from the renamed copy."""
    with tempfile.TemporaryDirectory() as folder:
        mine, base, other = (pathlib.Path(folder, name) for name in ("edited", "renamed", "source"))
        for path, content in ((mine, edited), (base, changed[file]), (other, originals[file])):
            path.write_bytes(content)
        merged = subprocess.run(["git", "merge-file", "-p", "--union", mine, base, other], capture_output=True)
    print(f"rebrand: kept the edit made to {file.relative_to(root)} during the build", flush=True)
    return merged.stdout


# When the renaming rules themselves change, every renamed file has to be compiled again.
rules = root / "target/.rebrand-rules"
digest = hashlib.sha256(pathlib.Path(__file__).read_bytes()).hexdigest()
same_rules = rules.exists() and rules.read_text() == digest
times = {f: f.stat().st_mtime_ns for f in changed}
signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
try:
    for f, b in changed.items():
        put(f, b, times[f] if same_rules else None)
    print(f"rebrand: {len(changed)} files", flush=True)
    status = subprocess.call(sys.argv[1:])
finally:
    for f in changed:
        now = f.read_bytes()
        if now in (changed[f], originals[f]):
            put(f, originals[f], times[f])
        else:
            f.write_bytes(restored(f, now))
if status == 0:
    rules.parent.mkdir(exist_ok=True)
    rules.write_text(digest)
sys.exit(status)
