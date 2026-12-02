#!/usr/bin/env python3
"""Build the GitHub Pages site: Corne Studio as a static, read-only page.

    python3 scripts/build_pages.py [OUT]       # default: _site/

Starts web/server.py on a spare port, saves what the page reads (keymap, keycodes, art list,
OLED screen states) as api/*.json next to copies of the page, its scripts and the PNGs.
Saving, building, flashing and git need the local server; live editing over USB (ZMK Studio,
WebSerial) runs in the browser and works on the hosted page too.
Needs the zmk checkout's headers (zmk/app/include) for the keycode table, and a C compiler for the
screen-state previews; .github/workflows/pages.yml provides both.
"""
import json
import os
import shutil
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"

# GET endpoints the page reads -> neutral values for the ones that describe this machine
SNAPSHOT = ["/api/keymap", "/api/codec", "/api/keycodes", "/api/art", "/api/oled/states"]
FIXED = {
    "/api/firmware": {"files": [], "drives": []},
    "/api/backups": [],
    "/api/git": {"status": "", "remote": ""},
    "/api/build": {"running": False, "log": "", "ok": None},
}


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def main():
    out = Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / "_site").resolve()
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)

    subprocess.run([sys.executable, str(ROOT / "scripts" / "oled_preview.py")], check=True)

    port = free_port()
    server = subprocess.Popen([sys.executable, str(WEB / "server.py")], cwd=ROOT,
                              env={**os.environ, "PORT": str(port)}, stdout=subprocess.DEVNULL)
    try:
        base = f"http://127.0.0.1:{port}"
        for _ in range(50):
            try:
                urllib.request.urlopen(base + "/api/keymap", timeout=1)
                break
            except OSError:
                time.sleep(0.2)
        data = {path: json.load(urllib.request.urlopen(base + path, timeout=120)) for path in SNAPSHOT}
    finally:
        server.terminate()
        server.wait()
    if "error" in data["/api/codec"]:
        sys.exit(f"codec: {data['/api/codec']['error']}")

    for path, value in {**data, **FIXED}.items():
        f = out / f"{path[1:]}.json"
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps(value))

    html = (WEB / "index.html").read_text()
    html = html.replace("<head>", '<head>\n<meta name="corne-static" content="1">', 1)
    (out / "index.html").write_text(html)
    for name in ["device.js", "art.js", "vendor/zmk-studio.js"]:
        (out / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(WEB / name, out / name)
    shutil.copytree(ROOT / "art", out / "art")
    shutil.copytree(ROOT / "oled" / "previews", out / "oled" / "previews",
                    ignore=shutil.ignore_patterns("index.json"))
    (out / ".nojekyll").write_text("")
    print(f"site -> {out}")


if __name__ == "__main__":
    main()
