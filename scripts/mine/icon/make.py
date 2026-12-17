#!/usr/bin/env python3
"""Cubit's icon: an adaptive light/dark Rubik's-style cube; inside the app, the same cube. SVG rendered by render.mjs."""
import os, subprocess, tempfile

import json, sys

FACES = (((-1, -1, 1), (1, -1, 1), (1, 1, 1), (-1, 1, 1)), ((-1, 1, 1), (1, 1, 1), (1, 1, -1), (-1, 1, -1)),
         ((1, 1, 1), (1, -1, 1), (1, -1, -1), (1, 1, -1)))
# Sticker colors for the top, left and right faces. `make.py --draft DIR` renders every palette.
PALETTES = {"blue": ("#8fd0ff", "#1673f0", "#d5dbe6"), "classic": ("#ffd500", "#0aa04a", "#e0303e"), "reverse": ("#ffffff", "#2f78d4", "#f6882a")}
PALETTE = "reverse"
# Tile behind the cube, top and bottom, per system appearance.
TILES = {"light": ("#ffffff", "#e6e8ec"), "dark": ("#35363b", "#1b1c1f")}


def rounded(points, radius=.17):
    """A closed path through the corners with each one softened."""
    d, n = "", len(points)
    for i, (x, y) in enumerate(points):
        (px, py), (nx, ny) = points[i - 1], points[(i + 1) % n]
        a = (x + (px - x) * radius, y + (py - y) * radius)
        b = (x + (nx - x) * radius, y + (ny - y) * radius)
        d += f'{"M" if i == 0 else "L"}{a[0]:.1f} {a[1]:.1f} Q{x:.1f} {y:.1f} {b[0]:.1f} {b[1]:.1f} '
    return d + "Z"


def cube(colors):
    """A 2x2 cube: few huge stickers on a black body, readable from far away."""
    def at(x, y, z):
        return 512 + (x - y) * 220 * .866, 512 + (x + y) * 220 * .5 - z * 220

    hull = [at(*c) for c in ((-1, -1, 1), (1, -1, 1), (1, -1, -1), (1, 1, -1), (-1, 1, -1), (-1, 1, 1))]
    out = f'<path d="{rounded(hull, .08)}" fill="#141519" stroke="#141519" stroke-width="26" stroke-linejoin="round"/>'
    for face, color in zip(FACES, colors):
        o, u, v = face[0], face[1], face[3]
        point = lambda i, j: at(*(o[k] + (u[k] - o[k]) * i / 2 + (v[k] - o[k]) * j / 2 for k in range(3)))
        for i in range(2):
            for j in range(2):
                corners = [point(i + a, j + b) for a, b in ((.06, .06), (.94, .06), (.94, .94), (.06, .94))]
                out += f'<path d="{rounded(corners, .14)}" fill="{color}"/>'
    return out


def svg(body):
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">{body}</svg>'


def srgb(color):
    return "srgb:" + ",".join(f"{int(color[i:i+2], 16) / 255:.5f}" for i in (1, 3, 5)) + ",1.00000"


def composer(folder):
    """AppIcon.icon: the system picks the light or dark tile itself."""
    fill = lambda tile: {"linear-gradient": [srgb(c) for c in tile], "orientation": {"start": {"x": .5, "y": 0}, "stop": {"x": .5, "y": 1}}}
    flat = {"shadow": {"kind": "neutral", "opacity": .4}, "specular": False, "translucency": {"enabled": False, "value": .5}}
    os.makedirs(f"{folder}/Assets", exist_ok=True)
    with open(f"{folder}/icon.json", "w") as f:
        json.dump({"fill-specializations": [{"value": fill(TILES["light"])}, {"appearance": "dark", "value": fill(TILES["dark"])}],
                   "groups": [{"layers": [{"name": "cube", "glass": False, "image-name": "cube.png"}], **flat}],
                   "supported-platforms": {"squares": ["macOS"]}}, f, indent=2)


# One-color outline of the same cube, tinted by the app.
mask = svg('<g fill="none" stroke="#fff" stroke-width="64" stroke-linejoin="round" stroke-linecap="round">'
           '<path d="M512 112 L858 312 V712 L512 912 L166 712 V312 Z M166 312 L512 512 L858 312 M512 512 V912 '
           'M339 212 L685 412 V812 M685 212 L339 412 V812 M166 512 L512 712 L858 512"/></g>')
mark = svg(f'<g transform="translate(512 512) scale(1.1) translate(-512 -512)">{cube(PALETTES[PALETTE])}</g>')


top_tile, bottom_tile = TILES["light"]
icon = svg(f'''<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{top_tile}"/><stop offset="1" stop-color="{bottom_tile}"/></linearGradient>
<rect x="100" y="100" width="824" height="824" rx="186" fill="url(#bg)"/>
<g transform="translate(512 512) scale(.8) translate(-512 -512)">{cube(PALETTES[PALETTE])}</g>''')


def size(source, px, dest):
    subprocess.run(["sips", "-z", str(px), str(px), source, "--out", dest], check=True, capture_output=True)


out = os.path.dirname(os.path.abspath(__file__))
assets = os.path.join(out, "../../../crates/ardia-ui/assets")
big = os.path.join(out, "preview.png")
bundle = os.path.join(out, "AppIcon.icon")

if sys.argv[1:2] == ["--draft"]:
    ictool = "/Applications/Xcode-beta.app/Contents/Applications/Icon Composer.app/Contents/Executables/ictool"
    with tempfile.TemporaryDirectory() as tmp:
        for name, colors in PALETTES.items():
            composer(f"{tmp}/{name}.icon")
            with open(f"{tmp}/{name}.svg", "w") as f:
                f.write(svg(cube(colors)))
            subprocess.run(["node", os.path.join(out, "render.mjs"), f"{tmp}/{name}.svg:{tmp}/{name}.icon/Assets/cube.png"], check=True, timeout=90)
            for mode, rendition in (("light", "Default"), ("dark", "Dark")):
                subprocess.run([ictool, f"{tmp}/{name}.icon", "--export-image", "--output-file", f"{sys.argv[2]}/{name}-{mode}.png",
                                "--platform", "macOS", "--rendition", rendition, "--width", "512", "--height", "512", "--scale", "1"], check=True)
    sys.exit()

with tempfile.TemporaryDirectory() as tmp:
    composer(bundle)
    with open(f"{tmp}/cube.svg", "w") as f:
        f.write(svg(cube(PALETTES[PALETTE])))
    for name, source in (("icon", icon), ("mask", mask), ("mark", mark)):
        with open(f"{tmp}/{name}.svg", "w") as f:
            f.write(source)
    subprocess.run(["node", os.path.join(out, "render.mjs"), f"{tmp}/icon.svg:{big}", f"{tmp}/mask.svg:{tmp}/mask.png",
                    f"{tmp}/mark.svg:{tmp}/mark.png",
                    f"{tmp}/cube.svg:{bundle}/Assets/cube.png"], check=True, timeout=90)
    size(f"{tmp}/mask.png", 128, os.path.join(assets, "new-tab-mark.png"))
    size(f"{tmp}/mark.png", 128, os.path.join(assets, "cubit-mark.png"))
    # Every place upstream draws its own logo gets ours.
    for path in ("app-icon.png", "onboarding/app-icon.png"):
        size(big, 512, os.path.join(assets, path))
    size(f"{tmp}/mark.png", 200, f"{tmp}/front.png")
    with open(os.path.join(assets, "ardia-mark.svg"), "w") as f:
        f.write(mark)
    empty = f"{tmp}/empty.png"
    subprocess.run(["magick", "-size", "200x200", "xc:none", f"PNG32:{empty}"], check=True)
    for layer in os.listdir(os.path.join(assets, "ntp-mark")):
        source = f"{tmp}/front.png" if layer.endswith("-front.png") else empty
        with open(source, "rb") as a, open(os.path.join(assets, "ntp-mark", layer), "wb") as b:
            b.write(a.read())
