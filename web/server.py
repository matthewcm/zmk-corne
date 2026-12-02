#!/usr/bin/env python3
"""Local Corne keymap studio: edit layers/combos, build firmware, flash over USB.

    python3 web/server.py            # then open http://127.0.0.1:8737

Flashing: double-tap reset on a nice!nano so it mounts as a UF2 drive
(/Volumes/NICENANO on macOS, /media/$USER/NICENANO on Linux); the page lists it.
"""
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import codec  # noqa: E402
import keymap_io  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
KEYMAP = ROOT / "config" / "corne.keymap"
FIRMWARE = ROOT / "firmware"
STATIC = Path(__file__).resolve().parent
PORT = int(os.environ.get("PORT", 8737))

build = {"running": False, "log": "", "ok": None}
build_lock = threading.Lock()


def keycodes():
    path = ROOT / "zmk" / "app" / "include" / "dt-bindings" / "zmk" / "keys.h"
    if not path.exists():
        return []
    names = re.findall(r"^#define\s+([A-Z][A-Z0-9_]+)\s", path.read_text(), re.M)
    return sorted(set(n for n in names if not n.startswith(("HID_USAGE", "ZMK_"))))


def uf2_drives():
    roots = glob.glob("/Volumes/*") + glob.glob(f"/media/{os.environ.get('USER', '')}/*") + glob.glob("/run/media/*/*")
    drives = []
    for r in roots:
        info = Path(r) / "INFO_UF2.TXT"
        if info.exists():
            try:
                board = re.search(r"Board-ID:\s*(.+)", info.read_text(errors="ignore"))
            except OSError:
                board = None
            drives.append({"path": r, "board": board.group(1).strip() if board else ""})
    return drives


def run_build(targets):
    with build_lock:
        build.update(running=True, log="", ok=None)
    proc = subprocess.Popen([str(ROOT / "scripts" / "build.sh"), *targets], cwd=ROOT,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    for line in proc.stdout:
        with build_lock:
            build["log"] += line
    proc.wait()
    with build_lock:
        build.update(running=False, ok=proc.returncode == 0)


def git(*args):
    r = subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True)
    return r.returncode, (r.stdout + r.stderr).strip()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def _json(self, obj, status=200):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}")

    def _local_only(self):
        # Reject cross-site requests: only the page we serve may call the API.
        origin = self.headers.get("Origin")
        if origin and origin not in (f"http://127.0.0.1:{PORT}", f"http://localhost:{PORT}"):
            self._json({"error": "forbidden origin"}, 403)
            return False
        return True

    def do_GET(self):
        static = {"/": "index.html", "/index.html": "index.html", "/device.js": "device.js",
                  "/vendor/zmk-studio.js": "vendor/zmk-studio.js"}
        if self.path in static:
            name = static[self.path]
            body = (STATIC / name).read_bytes()
            ctype = "text/html; charset=utf-8" if name.endswith(".html") else "text/javascript; charset=utf-8"
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif self.path == "/api/codec":
            try:
                self._json(codec.build(KEYMAP.read_text()))
            except Exception as e:  # missing zmk checkout / compiler
                self._json({"error": f"codec unavailable: {e}"}, 500)
        elif self.path == "/api/keymap":
            self._json(keymap_io.parse(KEYMAP.read_text()))
        elif self.path == "/api/keycodes":
            self._json(keycodes())
        elif self.path == "/api/build":
            with build_lock:
                self._json(dict(build))
        elif self.path == "/api/firmware":
            files = sorted(p.name for p in FIRMWARE.glob("*.uf2")) if FIRMWARE.exists() else []
            self._json({"files": files, "drives": uf2_drives()})
        elif self.path == "/api/git":
            _, status = git("status", "--short")
            _, remote = git("remote", "get-url", "origin")
            self._json({"status": status, "remote": remote if "fatal" not in remote else ""})
        elif self.path.startswith("/firmware/"):
            name = Path(self.path).name
            f = FIRMWARE / name
            if not name.endswith(".uf2") or not f.exists():
                return self._json({"error": "not found"}, 404)
            data = f.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Disposition", f'attachment; filename="{name}"')
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        else:
            self._json({"error": "not found"}, 404)

    def do_POST(self):
        if not self._local_only():
            return
        if self.path == "/api/keymap":
            data = self._body()
            errs = keymap_io.validate(data)
            if errs:
                return self._json({"errors": errs}, 400)
            KEYMAP.write_text(keymap_io.render(KEYMAP.read_text(), data))
            self._json({"ok": True})
        elif self.path == "/api/build":
            targets = [t for t in self._body().get("targets", ["left", "right"]) if t in ("left", "right", "reset")]
            with build_lock:
                if build["running"]:
                    return self._json({"error": "build already running"}, 409)
            threading.Thread(target=run_build, args=(targets,), daemon=True).start()
            self._json({"ok": True})
        elif self.path == "/api/flash":
            req = self._body()
            src = FIRMWARE / Path(req.get("file", "")).name
            drive = req.get("drive", "")
            if not src.exists() or src.suffix != ".uf2":
                return self._json({"error": "unknown firmware file"}, 400)
            if drive not in [d["path"] for d in uf2_drives()]:
                return self._json({"error": "drive is not a mounted UF2 bootloader"}, 400)
            try:
                shutil.copyfile(src, Path(drive) / src.name)
            except OSError as e:
                # The bootloader reboots as soon as the image lands, which macOS
                # reports as EIO. If the drive unmounts shortly after, it flashed.
                for _ in range(20):
                    if not Path(drive).exists():
                        break
                    time.sleep(0.25)
                else:
                    return self._json({"error": f"copy failed: {e}"}, 500)
            self._json({"ok": True})
        elif self.path == "/api/git/push":
            msg = (self._body().get("message") or "keymap: update").strip()
            code, out = git("add", "config", "build.yaml")
            if code == 0:
                code, out2 = git("commit", "-m", msg)
                out += "\n" + out2
            if code == 0:
                code, out3 = git("push")
                out += "\n" + out3
            self._json({"ok": code == 0, "log": out.strip()}, 200 if code == 0 else 500)
        else:
            self._json({"error": "not found"}, 404)


if __name__ == "__main__":
    print(f"Corne keymap studio on http://127.0.0.1:{PORT}")
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
