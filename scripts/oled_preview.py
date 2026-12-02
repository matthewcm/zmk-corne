#!/usr/bin/env python3
"""Render every OLED screen state with the firmware's own renderer (compiled for the host).

    python3 scripts/oled_preview.py

Writes oled/previews/NN.png (32x128, one per state), oled/previews/index.json (labels) and
oled/preview.png (all states side by side, 4x). The web app's OLED art tab shows these.
Runs scripts/art2c.py first so art/ edits are included.
"""
import json
import struct
import subprocess
import sys
import tempfile
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OLED = ROOT / "oled"
OUT = OLED / "previews"


def png(path, w, h, pixels):
    raw = b"".join(b"\x00" + pixels[y * w:(y + 1) * w] for y in range(h))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 0, 0, 0, 0))
                     + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def main():
    subprocess.run([sys.executable, str(ROOT / "scripts" / "art2c.py")], check=True, stdout=subprocess.DEVNULL)
    OUT.mkdir(exist_ok=True)
    for old in OUT.glob("*.png"):
        old.unlink()
    with tempfile.TemporaryDirectory() as tmp:
        exe = Path(tmp) / "preview"
        subprocess.run(["cc", "-std=c99", "-Wall", "-Wextra", "-Werror", "-O1", f"-I{OLED}",
                        str(OLED / "preview.c"), str(OLED / "oled_render.c"), "-o", str(exe)], check=True)
        r = subprocess.run([str(exe), tmp], capture_output=True, text=True)
        if r.returncode:
            sys.exit(f"preview failed ({r.returncode})")
        states, frames = [], []
        for line in r.stdout.splitlines():
            n, half, uses, label = line.split("|", 3)
            data = (Path(tmp) / f"{n}.pgm").read_bytes()
            pixels = data.split(b"\n255\n", 1)[1]
            png(OUT / f"{n}.png", 32, 128, pixels)
            states.append({"id": n, "half": half, "label": label, "uses": uses.split(), "png": f"{n}.png"})
            frames.append(pixels)
    (OUT / "index.json").write_text(json.dumps(states, indent=1, ensure_ascii=False))

    # contact sheet: all states side by side, 4x, dark grey gaps
    S, G = 4, 6
    w, h = len(frames) * (32 * S + G) + G, 128 * S + 2 * G
    sheet = bytearray([60]) * (w * h)
    for i, px in enumerate(frames):
        for y in range(128 * S):
            row = bytes(235 if px[(y // S) * 32 + x // S] else 8 for x in range(32 * S))
            o = (G + y) * w + G + i * (32 * S + G)
            sheet[o:o + 32 * S] = row
    png(OLED / "preview.png", w, h, bytes(sheet))
    print(f"{len(states)} states -> {OUT.relative_to(ROOT)}/, oled/preview.png")


if __name__ == "__main__":
    main()
