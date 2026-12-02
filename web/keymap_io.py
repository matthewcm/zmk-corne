"""Read/write the `combos` and `keymap` nodes of config/corne.keymap.

Everything else in the file (includes, defines, &mmv overrides, extra nodes) is
left byte-for-byte untouched; only the two node bodies are regenerated.
"""
import re

KEYS = 42
ROWS = [12, 12, 12, 6]  # Corne 3x6+3


def _find_node(text, name):
    """Return (start, end) of `name { ... };` including the trailing `;`."""
    m = re.search(r"^([ \t]*)" + re.escape(name) + r"\s*\{", text, re.M)
    if not m:
        return None
    depth, i = 0, m.end() - 1
    while i < len(text):
        if text[i] == "{":
            depth += 1
        elif text[i] == "}":
            depth -= 1
            if depth == 0:
                end = text.index(";", i) + 1
                return m.start(), end
        i += 1
    raise ValueError(f"unbalanced braces in node {name}")


def _children(body):
    """Yield (name, props) for each `name { prop = value; ... };` child."""
    i = 0
    for m in re.finditer(r"([\w-]+)\s*\{", body):
        if m.start() < i:
            continue
        depth, j = 0, m.end() - 1
        while True:
            if body[j] == "{":
                depth += 1
            elif body[j] == "}":
                depth -= 1
                if depth == 0:
                    break
            j += 1
        inner = body[m.end():j]
        props = {}
        for pm in re.finditer(r"([\w,#-]+)\s*(?:=\s*(.*?))?;", inner, re.S):
            props[pm.group(1)] = (pm.group(2) or "").strip()
        yield m.group(1), props
        i = j


def split_bindings(value):
    inner = value.strip().lstrip("<").rstrip(">")
    return [" ".join(b.split()) for b in re.findall(r"&[^&]+", inner)]


def _ints(value):
    return [int(x) for x in re.findall(r"\d+", value)]


# Global settings kept as #defines at the top of the keymap (combos refer to them by name)
SETTINGS = ("COMBO_TIMEOUT_MS", "COMBO_IDLE_MS")


def _define_re(name):
    return re.compile(rf"^(#define\s+{name}\s+)(-?\d+)", re.M)


def parse(text):
    layers, combos = [], []
    span = _find_node(text, "keymap")
    if span:
        body = text[span[0]:span[1]]
        body = body[body.index("{") + 1:body.rindex("}")]
        for name, props in _children(body):
            extra = {k: v for k, v in props.items() if k != "bindings"}
            layers.append({"name": name, "bindings": split_bindings(props.get("bindings", "")), "extra": extra})
    span = _find_node(text, "combos")
    if span:
        body = text[span[0]:span[1]]
        body = body[body.index("{") + 1:body.rindex("}")]
        for name, props in _children(body):
            extra = {k: v for k, v in props.items() if k not in ("bindings", "key-positions", "layers")}
            combos.append({
                "name": name,
                "binding": (split_bindings(props.get("bindings", "")) or ["&none"])[0],
                "positions": _ints(props.get("key-positions", "")),
                "layers": _ints(props.get("layers", "")),
                "extra": extra,
            })
    settings = {}
    for name in SETTINGS:
        m = _define_re(name).search(text)
        if m:
            settings[name] = int(m.group(2))
    return {"layers": layers, "combos": combos, "settings": settings}


def _fmt_prop(k, v):
    return f"{k} = {v};" if v != "" else f"{k};"


def _fmt_layer(layer):
    b = list(layer["bindings"]) + ["&none"] * (KEYS - len(layer["bindings"]))
    rows, i = [], 0
    for n in ROWS:
        rows.append(b[i:i + n])
        i += n
    # column widths for the 12-wide rows; thumbs align under columns 3..8
    width = [max(len(r[c]) for r in rows[:3]) for c in range(12)]
    lines = []
    for r in rows[:3]:
        cells = [r[c].ljust(width[c]) for c in range(12)]
        lines.append("  ".join(cells[:6]) + "    " + "  ".join(cells[6:]))
    pad = len("  ".join(c.ljust(width[i]) for i, c in enumerate(rows[0][:3]))) + 2
    t = rows[3]
    thumbs = "  ".join(t[c].ljust(width[c + 3]) for c in range(3)) + "    " + \
        "  ".join(t[c + 3].ljust(width[c + 6]) for c in range(3))
    lines.append(" " * pad + thumbs)
    out = [f"        {layer['name']} {{"]
    for k, v in layer.get("extra", {}).items():
        out.append(f"            {_fmt_prop(k, v)}")
    out.append("            bindings = <")
    out += [l.rstrip() for l in lines]
    out.append("            >;")
    out.append("        };")
    return "\n".join(out)


def _fmt_combo(c):
    out = [f"        {c['name']} {{",
           f"            bindings = <{c['binding']}>;",
           f"            key-positions = <{' '.join(map(str, c['positions']))}>;"]
    if c.get("layers"):
        out.append(f"            layers = <{' '.join(map(str, c['layers']))}>;")
    for k, v in c.get("extra", {}).items():
        out.append(f"            {_fmt_prop(k, v)}")
    out.append("        };")
    return "\n".join(out)


def render(text, data):
    keymap = "    keymap {\n        compatible = \"zmk,keymap\";\n\n" + \
        "\n\n".join(_fmt_layer(l) for l in data["layers"]) + "\n    };"
    combos = "    combos {\n        compatible = \"zmk,combos\";\n\n" + \
        "\n\n".join(_fmt_combo(c) for c in data["combos"]) + "\n    };"
    # replace later node first so earlier offsets stay valid
    spans = sorted(
        [(s, ("keymap", keymap)) for s in [_find_node(text, "keymap")] if s] +
        [(s, ("combos", combos)) for s in [_find_node(text, "combos")] if s],
        key=lambda x: -x[0][0])
    have = {n for _, (n, _) in spans}
    for name, value in (data.get("settings") or {}).items():
        if name in SETTINGS:
            text = _define_re(name).sub(lambda m: m.group(1) + str(int(value)), text, count=1)
    for (start, end), (_, new) in spans:
        line_start = text.rfind("\n", 0, start) + 1
        text = text[:line_start] + new + text[end:]
    if "combos" not in have and data["combos"]:
        start = _find_node(text, "keymap")[0]
        line_start = text.rfind("\n", 0, start) + 1
        text = text[:line_start] + combos + "\n\n" + text[line_start:]
    return text


def validate(data):
    errs = []
    for name, value in (data.get("settings") or {}).items():
        if name not in SETTINGS or not isinstance(value, int) or not -1 <= value <= 10000:
            errs.append(f"{name}: whole number of ms, -1 to 10000")
    names = set()
    for l in data["layers"]:
        if not re.fullmatch(r"[A-Za-z_][\w-]*", l["name"]):
            errs.append(f"bad layer name {l['name']!r}")
        if l["name"] in names:
            errs.append(f"duplicate layer name {l['name']}")
        names.add(l["name"])
        if len(l["bindings"]) != KEYS:
            errs.append(f"layer {l['name']} has {len(l['bindings'])} bindings, expected {KEYS}")
        for b in l["bindings"]:
            if not re.fullmatch(r"&[\w]+( [^&<>;{}]+)?", b):
                errs.append(f"layer {l['name']}: bad binding {b!r}")
    for c in data["combos"]:
        if not re.fullmatch(r"[A-Za-z_][\w-]*", c["name"]):
            errs.append(f"bad combo name {c['name']!r}")
        if len(c["positions"]) < 2:
            errs.append(f"combo {c['name']} needs at least 2 keys")
        if any(not 0 <= p < KEYS for p in c["positions"]):
            errs.append(f"combo {c['name']} has out-of-range key positions")
        if any(not 0 <= x < len(data["layers"]) for x in c["layers"]):
            errs.append(f"combo {c['name']} references a missing layer")
        if not re.fullmatch(r"&[\w]+( [^&<>;{}]+)?", c["binding"]):
            errs.append(f"combo {c['name']}: bad binding {c['binding']!r}")
    return errs
