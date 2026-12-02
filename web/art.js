// OLED art: a 1-bit pixel editor, a firmware image viewer (to find art inside flash backups),
// and a gallery of saved art (art/*.png in the repo).

const $ = (s, root = document) => root.querySelector(s);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---------------------------------------------------------------- bitmap helpers
export function makeBitmap(w, h) { return { w, h, px: new Uint8Array(w * h) }; }
function cloneBitmap(b) { return { w: b.w, h: b.h, px: b.px.slice() }; }

function drawBitmap(canvas, bm, { scale = 1, grid = false, on, off, gridColor } = {}) {
  canvas.width = bm.w * scale;
  canvas.height = bm.h * scale;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = off; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = on;
  for (let y = 0; y < bm.h; y++)
    for (let x = 0; x < bm.w; x++)
      if (bm.px[y * bm.w + x]) ctx.fillRect(x * scale, y * scale, scale, scale);
  if (grid && scale >= 6) {
    ctx.strokeStyle = gridColor; ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= bm.w; x++) { ctx.moveTo(x * scale + 0.5, 0); ctx.lineTo(x * scale + 0.5, canvas.height); }
    for (let y = 0; y <= bm.h; y++) { ctx.moveTo(0, y * scale + 0.5); ctx.lineTo(canvas.width, y * scale + 0.5); }
    ctx.stroke();
  }
}

function bitmapToPngDataUrl(bm) {
  const c = document.createElement("canvas");
  drawBitmap(c, bm, { on: "#ffffff", off: "#000000" });
  return c.toDataURL("image/png");
}

// image (any size) -> bitmap of w x h: fit inside, centred, threshold or dither
function imageToBitmap(img, w, h, { threshold = 128, invert = false, dither = false, fit = "contain" } = {}) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#000"; ctx.fillRect(0, 0, w, h);
  const r = fit === "stretch" ? null : Math.min(w / img.width, h / img.height);
  if (r === null) ctx.drawImage(img, 0, 0, w, h);
  else {
    const dw = Math.max(1, Math.round(img.width * r)), dh = Math.max(1, Math.round(img.height * r));
    ctx.imageSmoothingEnabled = r < 1;
    ctx.drawImage(img, Math.round((w - dw) / 2), Math.round((h - dh) / 2), dw, dh);
  }
  const d = ctx.getImageData(0, 0, w, h).data;
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const a = d[i * 4 + 3] / 255;
    lum[i] = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) * a;
    if (invert) lum[i] = 255 - lum[i];
  }
  const bm = makeBitmap(w, h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x, v = lum[i], on = v >= threshold ? 1 : 0;
      bm.px[i] = on;
      if (dither) {   // Floyd–Steinberg
        const err = v - (on ? 255 : 0);
        if (x + 1 < w) lum[i + 1] += err * 7 / 16;
        if (y + 1 < h) {
          if (x > 0) lum[i + w - 1] += err * 3 / 16;
          lum[i + w] += err * 5 / 16;
          if (x + 1 < w) lum[i + w + 1] += err * 1 / 16;
        }
      }
    }
  return bm;
}

function loadImage(src) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
}

// bitmap -> C array, in the two layouts OLED code uses
export function bitmapToC(bm, name, layout) {
  const bytes = [];
  if (layout === "pages") {                 // SSD1306 native: each byte = 8 vertical pixels, LSB on top
    for (let page = 0; page < Math.ceil(bm.h / 8); page++)
      for (let x = 0; x < bm.w; x++) {
        let b = 0;
        for (let bit = 0; bit < 8; bit++) { const y = page * 8 + bit; if (y < bm.h && bm.px[y * bm.w + x]) b |= 1 << bit; }
        bytes.push(b);
      }
  } else {                                  // row-major, MSB = leftmost pixel (LVGL 1-bit images)
    const stride = Math.ceil(bm.w / 8);
    for (let y = 0; y < bm.h; y++)
      for (let bx = 0; bx < stride; bx++) {
        let b = 0;
        for (let bit = 0; bit < 8; bit++) { const x = bx * 8 + bit; if (x < bm.w && bm.px[y * bm.w + x]) b |= 0x80 >> bit; }
        bytes.push(b);
      }
  }
  const id = name.replace(/[^A-Za-z0-9_]/g, "_");
  const lines = [];
  for (let i = 0; i < bytes.length; i += 16) lines.push("    " + bytes.slice(i, i + 16).map((b) => "0x" + b.toString(16).padStart(2, "0")).join(", ") + ",");
  return `// ${bm.w}x${bm.h}, ${layout === "pages" ? "SSD1306 page layout (vertical bytes, LSB top)" : "row-major, MSB = left pixel"}\n` +
    `static const uint8_t ${id}[${bytes.length}] = {\n${lines.join("\n")}\n};\n`;
}

// ---------------------------------------------------------------- flash decoding (viewer)
// read a w x h image at `addr` of `flash` in the given layout/bpp -> {bm: bitmap (1-bit) | gray: Uint8Array}
export function decodeFrame(flash, base, addr, w, h, layout, bpp) {
  const off = addr - base;
  const gray = new Uint8Array(w * h);
  const byte = (i) => (off + i >= 0 && off + i < flash.length ? flash[off + i] : 0);
  if (layout === "pages") {
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) gray[y * w + x] = (byte((y >> 3) * w + x) >> (y & 7)) & 1 ? 255 : 0;
  } else {
    const stride = Math.ceil((w * bpp) / 8), max = (1 << bpp) - 1;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const bitPos = x * bpp, b = byte(y * stride + (bitPos >> 3));
        const shift = layout === "row-lsb" ? bitPos & 7 : 8 - bpp - (bitPos & 7);
        gray[y * w + x] = Math.round((((b >> shift) & max) / max) * 255);
      }
  }
  return gray;
}

export function frameBytes(w, h, layout, bpp) {
  return layout === "pages" ? w * Math.ceil(h / 8) : Math.ceil((w * bpp) / 8) * h;
}

// regions that look like bitmap data rather than code/text (same heuristic used to find the art)
export function interestingRegions(flash, base) {
  const C = 256, out = [];
  let cur = null;
  // nRF52 + Adafruit bootloader: MBR/SoftDevice live below 0x26000, never art
  const first = base < 0x26000 ? 0x26000 - base : 0;
  for (let off = first; off + C <= flash.length; off += C) {
    const counts = new Uint16Array(256);
    let asc = 0;
    for (let i = 0; i < C; i++) { const v = flash[off + i]; counts[v]++; if (v >= 32 && v < 127) asc++; }
    let ent = 0;
    for (const n of counts) if (n) ent -= (n / C) * Math.log2(n / C);
    const z = (counts[0] + counts[255]) / C;
    const hit = ent > 1.5 && ent < 5.2 && asc / C < 0.6 && z > 0.15 && z < 0.95;
    if (hit) { if (cur && off - cur.end <= C) cur.end = off + C; else { cur = { start: off, end: off + C }; out.push(cur); } }
  }
  return out.filter((r) => r.end - r.start >= 512).map((r) => ({ addr: base + r.start, size: r.end - r.start }));
}

// ---------------------------------------------------------------- UI
export function initArt({ api, setStatus }) {
  const root = $("#art-view");
  const css = getComputedStyle(document.documentElement);
  const color = (v, fb) => (css.getPropertyValue(v) || fb).trim();
  const ON = () => color("--oled-on", "#cfe8ff"), OFF = () => color("--oled-off", "#05070a"), GRID = () => color("--oled-grid", "#1b2330");

  // ---------- editor state
  let bm = makeBitmap(128, 32);
  let tool = "pen", zoom = 7, drawing = null, undo = [], redo = [];
  const ed = $("#art-canvas"), prev1 = $("#art-preview-1"), prev2 = $("#art-preview-2");

  function render(preview = null) {
    const shown = preview || bm;
    drawBitmap(ed, shown, { scale: zoom, grid: $("#art-grid").checked, on: ON(), off: OFF(), gridColor: GRID() });
    drawBitmap(prev1, shown, { on: ON(), off: OFF() });
    drawBitmap(prev2, shown, { scale: 2, on: ON(), off: OFF() });
    $("#art-size").textContent = `${shown.w}×${shown.h}`;
  }
  function snapshot() { undo.push(cloneBitmap(bm)); if (undo.length > 200) undo.shift(); redo = []; }
  function setBitmap(next, push = true) { if (push) snapshot(); bm = next; $("#art-w").value = bm.w; $("#art-h").value = bm.h; render(); }

  function pixelAt(ev) {
    const r = ed.getBoundingClientRect();
    return { x: Math.floor(((ev.clientX - r.left) / r.width) * bm.w), y: Math.floor(((ev.clientY - r.top) / r.height) * bm.h) };
  }
  function line(b, x0, y0, x1, y1, v) {
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      if (x0 >= 0 && y0 >= 0 && x0 < b.w && y0 < b.h) b.px[y0 * b.w + x0] = v;
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }
  function rect(b, x0, y0, x1, y1, v, filled) {
    const [a, c] = [Math.min(x0, x1), Math.max(x0, x1)], [d, e] = [Math.min(y0, y1), Math.max(y0, y1)];
    for (let y = d; y <= e; y++) for (let x = a; x <= c; x++)
      if ((filled || y === d || y === e || x === a || x === c) && x >= 0 && y >= 0 && x < b.w && y < b.h) b.px[y * b.w + x] = v;
  }
  function fill(b, x, y, v) {
    if (x < 0 || y < 0 || x >= b.w || y >= b.h) return;
    const target = b.px[y * b.w + x];
    if (target === v) return;
    const stack = [[x, y]];
    while (stack.length) {
      const [cx, cy] = stack.pop();
      if (cx < 0 || cy < 0 || cx >= b.w || cy >= b.h || b.px[cy * b.w + cx] !== target) continue;
      b.px[cy * b.w + cx] = v;
      stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
    }
  }

  ed.addEventListener("contextmenu", (e) => e.preventDefault());
  ed.addEventListener("pointerdown", (e) => {
    ed.setPointerCapture(e.pointerId);
    const p = pixelAt(e);
    const v = e.button === 2 || e.altKey || tool === "eraser" ? 0 : 1;
    snapshot();
    if (tool === "fill") { fill(bm, p.x, p.y, v); render(); return; }
    drawing = { start: p, last: p, v };
    if (tool === "pen" || tool === "eraser") { line(bm, p.x, p.y, p.x, p.y, v); render(); }
  });
  ed.addEventListener("pointermove", (e) => {
    const p = pixelAt(e);
    $("#art-pos").textContent = p.x >= 0 && p.y >= 0 && p.x < bm.w && p.y < bm.h ? `x ${p.x}, y ${p.y}` : "";
    if (!drawing) return;
    if (tool === "pen" || tool === "eraser") { line(bm, drawing.last.x, drawing.last.y, p.x, p.y, drawing.v); drawing.last = p; render(); }
    else {
      const pv = cloneBitmap(bm);
      if (tool === "line") line(pv, drawing.start.x, drawing.start.y, p.x, p.y, drawing.v);
      else rect(pv, drawing.start.x, drawing.start.y, p.x, p.y, drawing.v, tool === "rect-fill");
      drawing.last = p; render(pv);
    }
  });
  ed.addEventListener("pointerup", () => {
    if (!drawing) return;
    const { start: s, last: p, v } = drawing;
    if (tool === "line") line(bm, s.x, s.y, p.x, p.y, v);
    if (tool === "rect" || tool === "rect-fill") rect(bm, s.x, s.y, p.x, p.y, v, tool === "rect-fill");
    drawing = null; render();
  });

  root.querySelectorAll("[data-tool]").forEach((b) => (b.onclick = () => {
    tool = b.dataset.tool;
    root.querySelectorAll("[data-tool]").forEach((x) => x.classList.toggle("active", x === b));
  }));
  $("#art-undo").onclick = () => { if (undo.length) { redo.push(cloneBitmap(bm)); bm = undo.pop(); render(); } };
  $("#art-redo").onclick = () => { if (redo.length) { undo.push(cloneBitmap(bm)); bm = redo.pop(); render(); } };
  $("#art-clear").onclick = () => { snapshot(); bm.px.fill(0); render(); };
  $("#art-invert").onclick = () => { snapshot(); bm.px = bm.px.map((v) => 1 - v); render(); };
  $("#art-flip-h").onclick = () => { snapshot(); const n = makeBitmap(bm.w, bm.h); for (let y = 0; y < bm.h; y++) for (let x = 0; x < bm.w; x++) n.px[y * bm.w + x] = bm.px[y * bm.w + (bm.w - 1 - x)]; bm = n; render(); };
  $("#art-flip-v").onclick = () => { snapshot(); const n = makeBitmap(bm.w, bm.h); for (let y = 0; y < bm.h; y++) n.px.set(bm.px.subarray((bm.h - 1 - y) * bm.w, (bm.h - y) * bm.w), y * bm.w); bm = n; render(); };
  const shift = (dx, dy) => { snapshot(); const n = makeBitmap(bm.w, bm.h); for (let y = 0; y < bm.h; y++) for (let x = 0; x < bm.w; x++) { const sx = (x - dx + bm.w) % bm.w, sy = (y - dy + bm.h) % bm.h; n.px[y * bm.w + x] = bm.px[sy * bm.w + sx]; } bm = n; render(); };
  $("#art-left").onclick = () => shift(-1, 0); $("#art-right").onclick = () => shift(1, 0);
  $("#art-up").onclick = () => shift(0, -1); $("#art-down").onclick = () => shift(0, 1);
  $("#art-grid").onchange = () => render();
  $("#art-zoom").oninput = (e) => { zoom = +e.target.value; render(); };
  $("#art-resize").onclick = () => {
    const w = clamp(+$("#art-w").value || 128, 1, 256), h = clamp(+$("#art-h").value || 32, 1, 256);
    const n = makeBitmap(w, h);
    for (let y = 0; y < Math.min(h, bm.h); y++) for (let x = 0; x < Math.min(w, bm.w); x++) n.px[y * w + x] = bm.px[y * bm.w + x];
    setBitmap(n);
  };
  document.addEventListener("keydown", (e) => {
    if (root.hidden || e.target.matches("input, textarea, select")) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") { e.preventDefault(); (e.shiftKey ? $("#art-redo") : $("#art-undo")).click(); }
    const keys = { p: "pen", e: "eraser", l: "line", r: "rect", f: "fill" };
    if (!e.metaKey && !e.ctrlKey && keys[e.key]) root.querySelector(`[data-tool="${keys[e.key]}"]`)?.click();
  });

  // ---------- import
  let importImg = null;
  const applyImport = () => {
    if (!importImg) return;
    setBitmap(imageToBitmap(importImg, bm.w, bm.h, {
      threshold: +$("#art-threshold").value, invert: $("#art-import-invert").checked,
      dither: $("#art-dither").checked, fit: $("#art-fit").value,
    }), false);
  };
  $("#art-import").onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    importImg = await loadImage(URL.createObjectURL(f));
    snapshot(); applyImport();
    $("#art-import-opts").hidden = false;
    setStatus(`imported ${f.name} — adjust threshold/dither, then draw on top`, "ok");
    e.target.value = "";
  };
  ["#art-threshold", "#art-import-invert", "#art-dither", "#art-fit"].forEach((s) => ($(s).oninput = applyImport));

  // ---------- export / save
  $("#art-export-png").onclick = () => {
    const a = document.createElement("a");
    a.href = bitmapToPngDataUrl(bm); a.download = `${$("#art-name").value || "oled-art"}.png`; a.click();
  };
  $("#art-export-c").onclick = () => {
    const out = $("#art-c");
    out.hidden = false;
    out.value = bitmapToC(bm, $("#art-name").value || "oled_art", $("#art-c-layout").value);
    out.select();
  };
  $("#art-c-layout").onchange = () => { if (!$("#art-c").hidden) $("#art-export-c").click(); };
  // the keyboard screen's art: the template and the status icons
  const isScreenArt = (n) => n === "oled_template" || n.startsWith("icons/");
  $("#art-save").onclick = async () => {
    const name = $("#art-name").value.trim();
    try {
      await api("/api/art", { method: "POST", body: JSON.stringify({ name, png: bitmapToPngDataUrl(bm) }) });
      setStatus(`saved art/${name}.png`, "ok");
      refreshGallery();
      if (isScreenArt(name)) await renderStates(true);
    } catch (e) { setStatus(e.message, "err"); }
  };

  function fitZoom() {
    const avail = Math.max(200, $("#art-editor-panel").clientWidth - 40);
    zoom = clamp(Math.floor(Math.min(avail / bm.w, 560 / bm.h)), 2, 40);
    $("#art-zoom").value = zoom;
    render();
  }
  async function openArt(name, { scroll = true, push = true } = {}) {
    const img = await loadImage(`/art/${name}.png?${Date.now()}`);
    setBitmap(imageToBitmap(img, img.width, img.height, { fit: "stretch" }), push);
    $("#art-name").value = name;
    fitZoom();
    setStatus(`editing ${name} — Save to repo updates the screen states`, "ok");
    if (scroll) $("#art-editor-panel").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // ---------- screen states: every view the keyboard can show, rendered by the firmware's own code
  async function renderStates(force = false) {
    const box = $("#oled-states");
    let states;
    try {
      states = force ? (await api("/api/oled/render", { method: "POST", body: "{}" })).states : await api("/api/oled/states");
    } catch (e) {
      box.innerHTML = "";
      const p = document.createElement("p");
      p.className = "err-text";
      p.textContent = `Couldn't render the screen states: ${e.message}`;
      box.appendChild(p);
      setStatus(e.message, "err");
      return;
    }
    box.innerHTML = "";
    const t = Date.now();
    for (const half of ["left", "right"]) {
      const group = document.createElement("div");
      group.className = "state-group";
      group.innerHTML = `<h3>${half === "left" ? "Left half — layer" : "Right half — connection"}</h3><div class="state-row"></div>`;
      for (const st of states.filter((x) => x.half === half)) {
        const card = document.createElement("figure");
        card.className = "state-card";
        card.innerHTML = `<button class="state-img" title="Edit the art this view uses"><img alt=""></button><figcaption></figcaption><div class="uses"></div>`;
        card.querySelector("img").src = `/oled/previews/${st.png}?${t}`;
        card.querySelector("img").alt = st.label;
        card.querySelector("figcaption").textContent = st.label;
        card.querySelector(".state-img").onclick = () => openArt(st.uses[0]);
        for (const u of st.uses) {
          const b = document.createElement("button");
          b.className = "chip";
          b.textContent = u.replace("icons/", "");
          b.title = `Edit art/${u}.png`;
          b.onclick = () => openArt(u);
          card.querySelector(".uses").appendChild(b);
        }
        group.querySelector(".state-row").appendChild(card);
      }
      box.appendChild(group);
    }
    if (force) setStatus(`screen states re-rendered — rebuild & flash to put them on the keyboard`, "ok");
  }
  $("#oled-render").onclick = () => renderStates(true);

  // ---------- gallery
  async function refreshGallery() {
    const all = await api("/api/art");
    // screen art first (template, then icons A-Z), then everything else
    const screen = all.filter((a) => isScreenArt(a.name)).sort((a, b) =>
      (a.name === "oled_template" ? "" : a.name).localeCompare(b.name === "oled_template" ? "" : b.name));
    fillGallery($("#art-gallery-screen"), screen, "No screen art yet.");
    fillGallery($("#art-gallery"), all.filter((a) => !isScreenArt(a.name)),
      "Nothing else saved yet — saved art lands in <code>art/</code> in the repo.");
  }
  function fillGallery(g, list, empty) {
    g.innerHTML = list.length ? "" : `<p class="hint">${empty}</p>`;
    for (const a of list) {
      const card = document.createElement("button");
      card.className = "art-card";
      card.title = `Open ${a.name} in the editor`;
      card.innerHTML = `<img alt=""><span></span><small></small>`;
      card.querySelector("img").src = `/art/${a.name}.png?${Date.now()}`;
      card.querySelector("span").textContent = a.name;
      card.querySelector("small").textContent = a.modified;
      card.onclick = () => openArt(a.name);
      g.appendChild(card);
    }
  }

  // ---------- firmware viewer
  let flash = null, base = 0, selected = 0;
  const vcan = $("#fw-canvas");
  const params = () => ({
    w: clamp(+$("#fw-w").value || 128, 1, 512), h: clamp(+$("#fw-h").value || 32, 1, 512),
    layout: $("#fw-layout").value, bpp: $("#fw-layout").value === "pages" ? 1 : +$("#fw-bpp").value,
    count: clamp(+$("#fw-count").value || 12, 1, 64), scale: +$("#fw-zoom").value,
  });
  const addr = () => parseInt($("#fw-addr").value, 16) || base;
  const setAddr = (a) => { $("#fw-addr").value = "0x" + clamp(a, base, base + (flash?.length || 1) - 1).toString(16); renderViewer(); };

  function renderViewer() {
    if (!flash) return;
    const { w, h, layout, bpp, count, scale } = params();
    $("#fw-bpp").disabled = layout === "pages";
    const fb = frameBytes(w, h, layout, bpp), cols = Math.max(1, Math.floor(900 / ((w + 4) * scale)));
    const rows = Math.ceil(count / cols), pad = 4, label = 14;
    vcan.width = cols * (w * scale + pad) + pad;
    vcan.height = rows * (h * scale + pad + label) + pad;
    const ctx = vcan.getContext("2d");
    ctx.fillStyle = color("--bg", "#111"); ctx.fillRect(0, 0, vcan.width, vcan.height);
    const on = ON(), off = OFF();
    const a0 = addr();
    for (let i = 0; i < count; i++) {
      const a = a0 + i * fb, gray = decodeFrame(flash, base, a, w, h, layout, bpp);
      const ox = pad + (i % cols) * (w * scale + pad), oy = pad + Math.floor(i / cols) * (h * scale + pad + label);
      ctx.fillStyle = off; ctx.fillRect(ox, oy, w * scale, h * scale);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const g = gray[y * w + x];
        if (!g) continue;
        ctx.globalAlpha = g / 255; ctx.fillStyle = on; ctx.fillRect(ox + x * scale, oy + y * scale, scale, scale);
      }
      ctx.globalAlpha = 1;
      if (i === selected) { ctx.strokeStyle = color("--accent", "#6b9cff"); ctx.lineWidth = 2; ctx.strokeRect(ox - 1, oy - 1, w * scale + 2, h * scale + 2); }
      ctx.fillStyle = color("--muted", "#999"); ctx.font = "10px ui-monospace, monospace";
      ctx.fillText("0x" + a.toString(16), ox, oy + h * scale + 11);
    }
    vcan.onclick = (e) => {
      const r = vcan.getBoundingClientRect(), x = (e.clientX - r.left) * (vcan.width / r.width), y = (e.clientY - r.top) * (vcan.height / r.height);
      const c = Math.floor((x - pad) / (w * scale + pad)), rr = Math.floor((y - pad) / (h * scale + pad + label));
      const i = rr * cols + c;
      if (c >= 0 && c < cols && i >= 0 && i < count) { selected = i; renderViewer(); }
    };
    $("#fw-frame-size").textContent = `${fb} bytes/frame`;
  }

  async function loadBackups() {
    const list = await api("/api/backups");
    const sel = $("#fw-backup");
    sel.innerHTML = list.length ? list.map((b) => `<option value="${b.name}">${b.name} (${b.modified})</option>`).join("")
      : `<option value="">no backups in backups/</option>`;
    if (list.length) await openBackup(list[0].name);
  }
  async function openBackup(name) {
    if (!name) return;
    const r = await fetch(`/api/backups/${encodeURIComponent(name)}/flash`);
    if (!r.ok) { setStatus(`couldn't read ${name}`, "err"); return; }
    base = parseInt(r.headers.get("X-Flash-Base"), 16);
    flash = new Uint8Array(await r.arrayBuffer());
    const regions = interestingRegions(flash, base);
    const rl = $("#fw-regions");
    rl.innerHTML = "";
    for (const g of regions) {
      const b = document.createElement("button");
      b.textContent = `0x${g.addr.toString(16)} · ${(g.size / 1024).toFixed(1)} KB`;
      b.onclick = () => { selected = 0; setAddr(g.addr); };
      rl.appendChild(b);
    }
    $("#fw-info").textContent = `flash 0x${base.toString(16)}–0x${(base + flash.length).toString(16)} · ${regions.length} data regions (fonts, tables or images — not necessarily art)`;
    setAddr(regions[0]?.addr ?? 0x26000);
  }
  $("#fw-backup").onchange = (e) => openBackup(e.target.value);
  ["#fw-w", "#fw-h", "#fw-layout", "#fw-bpp", "#fw-count", "#fw-zoom"].forEach((s) => ($(s).oninput = renderViewer));
  $("#fw-addr").onchange = renderViewer;
  const step = (n) => () => setAddr(addr() + n());
  const fbNow = () => { const p = params(); return frameBytes(p.w, p.h, p.layout, p.bpp); };
  $("#fw-b-1").onclick = step(() => -1); $("#fw-f-1").onclick = step(() => 1);
  $("#fw-b-row").onclick = step(() => -(params().layout === "pages" ? params().w : Math.ceil(params().w * params().bpp / 8)));
  $("#fw-f-row").onclick = step(() => (params().layout === "pages" ? params().w : Math.ceil(params().w * params().bpp / 8)));
  $("#fw-b-frame").onclick = step(() => -fbNow()); $("#fw-f-frame").onclick = step(() => fbNow());
  $("#fw-b-page").onclick = step(() => -fbNow() * params().count); $("#fw-f-page").onclick = step(() => fbNow() * params().count);
  $("#fw-open").onclick = () => {
    if (!flash) return;
    const { w, h, layout, bpp } = params();
    const gray = decodeFrame(flash, base, addr() + selected * frameBytes(w, h, layout, bpp), w, h, layout, bpp);
    const n = makeBitmap(w, h);
    for (let i = 0; i < gray.length; i++) n.px[i] = gray[i] >= 128 ? 1 : 0;
    setBitmap(n);
    $("#art-name").value = `fw_${(addr() + selected * frameBytes(w, h, layout, bpp)).toString(16)}`;
    setStatus("frame opened in the editor", "ok");
    $("#art-editor-panel").scrollIntoView({ behavior: "smooth" });
  };

  let templateLoaded = false;
  render();
  return {
    shown() {
      refreshGallery().catch((e) => setStatus(e.message, "err"));
      renderStates();
      if (!flash) loadBackups().catch((e) => setStatus(e.message, "err"));
      // Start from the keyboard's screen template (art/oled_template.png) the first time.
      if (!templateLoaded) {
        templateLoaded = true;
        openArt("oled_template", { scroll: false, push: false }).then(() => { undo = []; }).catch(() => {});
      }
    },
  };
}
