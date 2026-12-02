#!/usr/bin/env python3
"""Render every OLED screen state with the firmware's own renderer (built for the host) -> oled/preview.png.

Left to right: left half on QWERTY, Symbol, Number, Function (charging), Nav, Media, Mouse;
right half connected (art), just switched to BT2, pairing BT3 (flash on, flash off), BT2 paired but not
connected (X), BT next to BT4 while typing over USB, just switched to USB, unknown (no news from the left).
"""
import struct
import subprocess
import sys
import tempfile
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OLED = ROOT / "oled"

with tempfile.TemporaryDirectory() as tmp:
    exe, pgm = Path(tmp) / "preview", Path(tmp) / "preview.pgm"
    subprocess.run(["cc", "-std=c99", "-Wall", "-Wextra", "-Werror", "-O1", f"-I{OLED}",
                    str(OLED / "preview.c"), str(OLED / "oled_render.c"), "-o", str(exe)], check=True)
    r = subprocess.run([str(exe), str(pgm)], capture_output=True, text=True)
    print(r.stdout.strip())
    if r.returncode:
        sys.exit("panel rotation check failed")
    data = pgm.read_bytes()
    header, pixels = data.split(b"\n255\n", 1)
    w, h = map(int, header.split()[1:3])

raw = b"".join(b"\x00" + pixels[y * w:(y + 1) * w] for y in range(h))
chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 0, 0, 0, 0))
       + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))
(OLED / "preview.png").write_bytes(png)
print(f"wrote {(OLED / 'preview.png').relative_to(ROOT)} ({w}x{h})")
