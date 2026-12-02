"""Tables for translating keymap text <-> ZMK Studio RPC numbers.

ZMK Studio speaks in (behaviorId, param1, param2) integers; the keymap file in
names (`&kp LS(N4)`, `&bt BT_SEL 1`). The numbers come from ZMK's own headers,
so rather than re-implement the macros we compile a tiny C program against them
with the host compiler and print every constant. The keymap's own `#define`s
(e.g. ZMK_POINTING_DEFAULT_MOVE_VAL) are applied first so MOVE_* values match
the firmware.
"""
import hashlib
import json
import re
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
INC = ROOT / "zmk" / "app" / "include"
CACHE = Path(__file__).resolve().parent / ".codec-cache.json"

# param group -> header
GROUPS = {
    "keys": "dt-bindings/zmk/keys.h",
    "bt": "dt-bindings/zmk/bt.h",
    "out": "dt-bindings/zmk/outputs.h",
    "pointing": "dt-bindings/zmk/pointing.h",
}
MOD_FUNCS = ["LS", "LC", "LA", "LG", "RS", "RC", "RA", "RG"]


def _defines(header):
    text = (INC / header).read_text()
    # object-like macros only (no parameter list right after the name)
    return [n for n in re.findall(r"^#define\s+([A-Za-z_]\w*)(?!\()\s+\S", text, re.M)
            if not n.startswith("_")]


def _keymap_defines(keymap_text):
    return "\n".join(l for l in keymap_text.splitlines() if l.startswith("#define "))


def _split_cells(expr):
    """`3 0` -> ['3', '0'];  `((1) << (16))` stays one cell (split on top-level spaces)."""
    cells, depth, cur = [], 0, ""
    for ch in expr.strip():
        depth += ch == "("
        depth -= ch == ")"
        if ch.isspace() and depth == 0:
            if cur and not re.search(r"[-+*/|&<>~^(]$", cur):
                cells.append(cur)
                cur = ""
            continue
        cur += ch
    if cur:
        cells.append(cur)
    # re-join cells that start with a binary operator (e.g. `1 | 2`)
    out = []
    for c in cells:
        if out and re.match(r"^[|&<>*/^+]", c):
            out[-1] += " " + c
        else:
            out.append(c)
    return out


def _eval(expr):
    e = re.sub(r"(0x[0-9a-fA-F]+|\d+)[uUlL]+", r"\1", expr)
    if not re.fullmatch(r"[\s0-9a-fA-FxX()|&<>~+\-*/^]+", e):
        raise ValueError(expr)
    return int(eval(e, {"__builtins__": {}})) & 0xFFFFFFFF


def behaviors():
    """label -> device display name (display-name, else the node name)."""
    out = {}
    for f in sorted((ROOT / "zmk" / "app" / "dts" / "behaviors").glob("*.dtsi")):
        text = f.read_text()
        for m in re.finditer(r"(?:/omit-if-no-ref/\s*)?(\w+):\s*([\w-]+)\s*\{(.*?)\n\s*\};", text, re.S):
            label, node, body = m.groups()
            if "#binding-cells" not in body or label.startswith("macro_") or label == "name":
                continue
            dn = re.search(r'display-name\s*=\s*"([^"]+)"', body)
            out[label] = dn.group(1) if dn else node
    return out


def build(keymap_text):
    key = hashlib.sha1((_keymap_defines(keymap_text) + str(INC.stat().st_mtime) + str(Path(__file__).stat().st_mtime)).encode()).hexdigest()
    if CACHE.exists():
        cached = json.loads(CACHE.read_text())
        if cached.get("key") == key:
            return cached
    names = {g: _defines(h) for g, h in GROUPS.items()}
    lines = [_keymap_defines(keymap_text)] + [f"#include <{h}>" for h in GROUPS.values()]
    for g, ns in names.items():
        lines += [f'@@ {g} "{n}" = {n}' for n in ns]
    lines += [f'@@ mods "{f}" = {f}(0)' for f in MOD_FUNCS]
    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp) / "codec.c"
        src.write_text("\n".join(lines) + "\n")
        out = subprocess.run(["cc", "-E", "-P", "-I", str(INC), "-I", str(ROOT / "zephyr" / "include"), str(src)],
                             capture_output=True, text=True, check=True).stdout
    table = {}
    for line in out.splitlines():
        m = re.match(r'@@ (\w+) "(\w+)" = (.+)$', line.strip())
        if not m:
            continue
        g, n, expr = m.groups()
        try:
            cells = [_eval(c) for c in _split_cells(expr)]
        except ValueError:
            continue  # not a numeric constant (e.g. a header guard)
        if cells:
            table.setdefault(g, {})[n] = cells
    result = {"key": key, "values": table, "behaviors": behaviors()}
    CACHE.write_text(json.dumps(result))
    return result


if __name__ == "__main__":
    t = build((ROOT / "config" / "corne.keymap").read_text())
    print({g: len(v) for g, v in t["values"].items()})
    v = t["values"]
    print(v["mods"], v["keys"]["A"], v["keys"]["LG"] if "LG" in v["keys"] else "", v["pointing"]["MOVE_LEFT"], v["pointing"]["LCLK"], v["bt"])
    print(t["behaviors"])
