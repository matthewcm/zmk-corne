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
import base64
import shutil
import struct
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
BACKUPS = ROOT / "backups"
ART = ROOT / "art"
NAME_RE = re.compile(r"(icons/)?[A-Za-z0-9_-]{1,40}")   # art/<name>.png or art/icons/<name>.png
PREVIEWS = ROOT / "oled" / "previews"
render_lock = threading.Lock()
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


def uf2_to_flash(data):
    """Decode a UF2 file (e.g. a CURRENT.UF2 backup) into (base address, contiguous flash bytes)."""
    blocks = {}
    for i in range(0, len(data) - 511, 512):
        m0, m1, _flags, addr, size = struct.unpack_from("<IIIII", data, i)
        if m0 == 0x0A324655 and m1 == 0x9E5D5157 and size <= 476:
            blocks[addr] = data[i + 32:i + 32 + size]
    if not blocks:
        raise ValueError("not a UF2 file")
    lo = min(blocks)
    hi = max(a + len(v) for a, v in blocks.items())
    flash = bytearray(b"\xff" * (hi - lo))
    for a, v in blocks.items():
        flash[a - lo:a - lo + len(v)] = v
    return lo, bytes(flash)


def render_oled():
    """art/ -> C headers -> every screen state as PNG (scripts/oled_preview.py). Returns (ok, output)."""
    with render_lock:
        r = subprocess.run([sys.executable, str(ROOT / "scripts" / "oled_preview.py")], cwd=ROOT,
                           capture_output=True, text=True)
    return r.returncode == 0, (r.stdout + r.stderr).strip()


def oled_states():
    index = PREVIEWS / "index.json"
    if not index.exists():
        ok, out = render_oled()
        if not ok:
            raise RuntimeError(out)
    return json.loads(index.read_text())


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
                  "/art.js": "art.js", "/vendor/zmk-studio.js": "vendor/zmk-studio.js"}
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
        elif self.path == "/api/backups":
            files = sorted(BACKUPS.glob("*.uf2"), key=lambda p: p.stat().st_mtime, reverse=True) if BACKUPS.exists() else []
            self._json([{"name": p.name, "size": p.stat().st_size,
                         "modified": time.strftime("%Y-%m-%d %H:%M", time.localtime(p.stat().st_mtime))} for p in files])
        elif self.path.startswith("/api/backups/") and self.path.endswith("/flash"):
            name = self.path[len("/api/backups/"):-len("/flash")]
            f = BACKUPS / Path(name).name
            if not f.name.endswith(".uf2") or not f.exists():
                return self._json({"error": "not found"}, 404)
            try:
                base, flash = uf2_to_flash(f.read_bytes())
            except ValueError as e:
                return self._json({"error": str(e)}, 400)
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("X-Flash-Base", hex(base))
            self.send_header("Content-Length", str(len(flash)))
            self.end_headers()
            self.wfile.write(flash)
        elif self.path == "/api/art":
            files = sorted([*ART.glob("*.png"), *ART.glob("icons/*.png")], key=lambda p: p.stat().st_mtime,
                           reverse=True) if ART.exists() else []
            self._json([{"name": p.relative_to(ART).with_suffix("").as_posix(),
                         "modified": time.strftime("%Y-%m-%d %H:%M", time.localtime(p.stat().st_mtime))}
                        for p in files])
        elif self.path == "/api/oled/states":
            try:
                self._json(oled_states())
            except RuntimeError as e:
                self._json({"error": str(e)}, 500)
        elif self.path.startswith(("/art/", "/oled/previews/")):
            path = self.path.split("?")[0]
            if path.startswith("/art/"):
                name = path[len("/art/"):].removesuffix(".png")
                f = ART / f"{name}.png"
                valid = NAME_RE.fullmatch(name)
            else:
                name = path[len("/oled/previews/"):]
                f = PREVIEWS / name
                valid = re.fullmatch(r"\d{2}\.png", name)
            if not valid or not f.exists():
                return self._json({"error": "not found"}, 404)
            data = f.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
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
            # Always keep a copy of what's on the board before overwriting it.
            current = Path(drive) / "CURRENT.UF2"
            if current.exists():
                BACKUPS.mkdir(exist_ok=True)
                stamp = time.strftime("%Y%m%d-%H%M%S")
                try:
                    shutil.copyfile(current, BACKUPS / f"before-{src.stem}-{stamp}.uf2")
                except OSError as e:
                    return self._json({"error": f"couldn't back up the board's current firmware ({e.strerror}); not flashing"}, 500)
            try:
                shutil.copyfile(src, Path(drive) / src.name)
            except OSError as e:
                # Don't guess: an interrupted copy can leave the old firmware in place
                # (seen on the right half, 2026-12-02). Report it and let the user retry.
                return self._json({"error": f"copy was interrupted ({e.strerror}) — the board may NOT be flashed. "
                                            "Put it back in flash mode and try again."}, 500)
            self._json({"ok": True})
        elif self.path == "/api/art":
            req = self._body()
            name = req.get("name", "")
            if not NAME_RE.fullmatch(name):
                return self._json({"error": "name: letters, digits, - and _ only (max 40), optionally icons/<name>"}, 400)
            m = re.fullmatch(r"data:image/png;base64,([A-Za-z0-9+/=]+)", req.get("png", ""))
            if not m:
                return self._json({"error": "expected a PNG data URL"}, 400)
            png = base64.b64decode(m.group(1))
            if not png.startswith(b"\x89PNG\r\n\x1a\n") or len(png) > 2_000_000:
                return self._json({"error": "not a PNG"}, 400)
            (ART / f"{name}.png").parent.mkdir(parents=True, exist_ok=True)
            (ART / f"{name}.png").write_bytes(png)
            self._json({"ok": True})
        elif self.path == "/api/oled/render":
            ok, out = render_oled()
            if not ok:
                return self._json({"error": out.splitlines()[-1] if out else "render failed", "log": out}, 400)
            self._json({"ok": True, "states": oled_states()})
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
