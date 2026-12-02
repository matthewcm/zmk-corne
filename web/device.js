// Live USB connection to the keyboard via the ZMK Studio RPC protocol (WebSerial).
//
// The keyboard speaks (behaviorId, param1, param2) integers; the editor speaks keymap
// text (`&lt 1 SPACE`). /api/codec gives the tables (compiled from ZMK's headers) to
// translate between the two.
import { create_rpc_connection } from "./vendor/zmk-studio.js";

const RPC_TIMEOUT_MS = 4000;
const timeout = (p, ms, msg) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);

const LOCKED = 0;
const META_ERRORS = ["generic error", "keyboard is locked — press the Studio Unlock key", "RPC not supported by firmware",
  "message decode failed", "message encode failed"];

// how to print each behaviour's params
const PARAMS = {
  kp: ["keys"], kt: ["keys"], sk: ["keys"], mt: ["keys", "keys"], lt: ["layer", "keys"],
  mo: ["layer"], to: ["layer"], tog: ["layer"], sl: ["layer"], bt: ["bt"], out: ["out"],
  mkp: ["mkp"], mmv: ["mmv"], msc: ["msc"], ext_power: ["num"], rgb_ug: ["num", "num"], bl: ["num", "num"],
};
const POINTING_PREFIX = { mkp: /^(LCLK|RCLK|MCLK|MB\d)$/, mmv: /^MOVE_/, msc: /^SCRL_/ };
const MOD_ORDER = ["LC", "LS", "LA", "LG", "RC", "RS", "RA", "RG"];

function splitTop(s) {
  const out = [];
  let depth = 0, cur = "";
  for (const ch of s.trim()) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (/\s/.test(ch) && depth === 0) { if (cur) out.push(cur); cur = ""; } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

export class Codec {
  constructor(tables, preferredText = "") {
    this.v = tables.values;
    this.labelToName = tables.behaviors;           // kp -> "Key Press"
    this.preferred = new Set(preferredText.match(/[A-Z_][A-Z0-9_]+/g) || []);
    this.mods = Object.fromEntries(Object.entries(this.v.mods).map(([f, [x]]) => [f, x >>> 0]));
  }

  // -- behaviours (needs device ids) --
  bindDevice(behaviors) {   // [{id, displayName}]
    const nameToLabel = {};
    for (const [label, name] of Object.entries(this.labelToName)) nameToLabel[name] ??= label;
    this.idToLabel = {}; this.labelToId = {};
    for (const b of behaviors) {
      const label = nameToLabel[b.displayName];
      if (!label) continue;
      this.idToLabel[b.id] = label;
      this.labelToId[label] = b.id;
    }
  }

  // -- text -> numbers --
  evalParam(tok) {
    if (/^-?\d+$/.test(tok)) return [Number(tok) >>> 0];
    if (/^0x[0-9a-f]+$/i.test(tok)) return [parseInt(tok, 16) >>> 0];
    const m = tok.match(/^(\w+)\((.*)\)$/);
    if (m && m[1] in this.mods) return [(this.mods[m[1]] | this.evalParam(m[2])[0]) >>> 0];
    for (const g of ["keys", "bt", "out", "pointing"]) if (this.v[g]?.[tok]) return this.v[g][tok];
    throw new Error(`unknown value "${tok}"`);
  }

  encode(text, layers) {
    const m = text.trim().match(/^&(\w+)\s*(.*)$/);
    if (!m) throw new Error(`bad binding "${text}"`);
    const [, label, rest] = m;
    const behaviorId = this.labelToId?.[label];
    if (behaviorId === undefined) throw new Error(`behaviour &${label} isn't available on the keyboard`);
    const toks = splitTop(rest);
    const kinds = PARAMS[label] || [];
    const cells = toks.flatMap((t, i) => (kinds[i] === "layer" ? [layers[+t]?.id ?? +t] : this.evalParam(t)));
    return { behaviorId, param1: cells[0] ?? 0, param2: cells[1] ?? 0 };
  }

  // -- numbers -> text --
  pick(names) {
    if (!names.length) return null;
    return [...names].sort((a, b) => (this.preferred.has(b) - this.preferred.has(a)) || (b.length - a.length) || a.localeCompare(b))[0];
  }

  namesFor(group, cells, filter = () => true) {
    return Object.entries(this.v[group] || {})
      .filter(([n, c]) => filter(n) && c.length === cells.length && c.every((x, i) => x === cells[i]))
      .map(([n]) => n);
  }

  decodeKey(v) {
    const exact = this.pick(this.namesFor("keys", [v >>> 0]));
    if (exact) return exact;
    let name = this.pick(this.namesFor("keys", [v & 0xffffff])) ?? `0x${(v & 0xffffff).toString(16)}`;
    const bits = v >>> 24;
    for (const f of MOD_ORDER) if (bits & (this.mods[f] >>> 24)) name = `${f}(${name})`;
    return name;
  }

  decode({ behaviorId, param1, param2 }, layers) {
    const label = this.idToLabel?.[behaviorId];
    if (!label) return `&none`;  // unknown behaviour; shown as none
    const kinds = PARAMS[label] || [];
    const params = [param1 >>> 0, param2 >>> 0];
    const out = [];
    if (label === "bt") {
      const both = this.pick(this.namesFor("bt", params, (n) => !n.endsWith("_CMD")));
      if (both) out.push(both);
      else out.push(this.pick(this.namesFor("bt", [params[0]], (n) => !n.endsWith("_CMD"))) ?? params[0], params[1]);
    } else {
      kinds.forEach((k, i) => {
        const p = params[i];
        if (k === "keys") out.push(this.decodeKey(p));
        else if (k === "layer") out.push(String(Math.max(0, layers.findIndex((l) => l.id === p))));
        else if (k === "out") out.push(this.pick(this.namesFor("out", [p])) ?? p);
        else if (POINTING_PREFIX[k]) out.push(this.pick(this.namesFor("pointing", [p], (n) => POINTING_PREFIX[k].test(n))) ?? p);
        else out.push(p);
      });
    }
    return ["&" + label, ...out].join(" ");
  }

  same(a, b, layers) {
    try {
      const x = this.encode(a, layers), y = this.encode(b, layers);
      return x.behaviorId === y.behaviorId && x.param1 === y.param1 && x.param2 === y.param2;
    } catch { return a === b; }
  }
}

export class Keyboard extends EventTarget {
  constructor(codec) {
    super();
    this.codec = codec;
    this.conn = null;
    this.layers = [];      // device layers: {id, name, bindings:[{behaviorId,param1,param2}]}
    this.locked = true;
    this.unsaved = false;
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  async connect() {
    // Own the port rather than using the client's serial helper: its disconnect closes the
    // writable while the RPC pipes still hold it ("Cannot close a locked stream").
    // Aborting `stop` tears the pipes down first, which releases the locks; then we close.
    this.port = await navigator.serial.requestPort({});
    // a previous session may have left this same port object open
    if (this.port.readable || this.port.writable) { try { await this.port.close(); } catch { /* still locked */ } }
    try {
      await this.port.open({ baudRate: 12500 });
    } catch (e) {
      throw new Error(e?.name === "NetworkError" || e?.name === "InvalidStateError"
        ? "couldn't open the port — is another tab or app (zmk.studio, a terminal) using the keyboard?" : e.message);
    }
    this.stop = new AbortController();
    this.queue = Promise.resolve();
    const usb = this.port.getInfo();
    this.conn = create_rpc_connection({
      label: `${usb.usbVendorId ?? ""}:${usb.usbProductId ?? ""}`,
      abortController: new AbortController(),
      readable: this.port.readable,
      writable: this.port.writable,
    }, { signal: this.stop.signal });
    this.listen();
    const info = await this.rpc({ core: { getDeviceInfo: true } });
    this.name = info.core.getDeviceInfo.name;
    const lock = await this.rpc({ core: { getLockState: true } });
    this.locked = lock.core.getLockState === LOCKED;
    this.emit("change");
    if (!this.locked) await this.load();
  }

  async listen() {
    const reader = this.conn.notification_readable.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.core?.lockStateChanged !== undefined) {
          const wasLocked = this.locked;
          this.locked = value.core.lockStateChanged === LOCKED;
          this.emit("change");
          if (wasLocked && !this.locked) this.load().catch((e) => this.emit("error", e));
        }
        if (value.keymap?.unsavedChangesStatusChanged !== undefined) {
          this.unsaved = value.keymap.unsavedChangesStatusChanged;
          this.emit("change");
        }
      }
    } catch (e) {
      // stream closes on unplug/disconnect
    } finally {
      this.conn = null;
      await this.closePort();
      this.emit("disconnect");
    }
  }

  async closePort() {
    const port = this.port;
    if (!port) return;
    this.port = null;
    this.stop?.abort();
    // give the aborted pipes a tick to release their stream locks
    for (let i = 0; i < 20 && (port.readable?.locked || port.writable?.locked); i++) await new Promise((r) => setTimeout(r, 50));
    try { await port.close(); } catch { /* already closed / unplugged */ }
  }

  async disconnect() {
    await this.closePort();
  }

  // One request at a time per connection, each with a timeout. (The client library's call_rpc
  // uses a page-global mutex that stays held forever if the keyboard drops mid-request, which
  // made Connect hang until a page refresh.)
  rpc(req) {
    const run = () => this.rpcOnce(req);
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  async rpcOnce(req) {
    const conn = this.conn;
    if (!conn) throw new Error("keyboard not connected");
    const requestId = conn.current_request++;
    const w = conn.request_writable.getWriter();
    try { await timeout(w.write({ ...req, requestId }), RPC_TIMEOUT_MS, "keyboard didn't accept the request"); }
    finally { w.releaseLock(); }
    const r = conn.request_response_readable.getReader();
    let resp;
    try {
      for (;;) {
        const { done, value } = await timeout(r.read(), RPC_TIMEOUT_MS, "keyboard didn't answer — unplugged or rebooting?");
        if (done) throw new Error("keyboard disconnected");
        if (value.requestId === requestId) { resp = value; break; }  // drop stale replies to timed-out requests
      }
    } finally { r.releaseLock(); }
    if (resp.meta?.simpleError !== undefined) throw new Error(META_ERRORS[resp.meta.simpleError] || "RPC error");
    if (resp.meta?.noResponse) throw new Error("keyboard didn't answer");
    return resp;
  }

  async load() {
    const list = await this.rpc({ behaviors: { listAllBehaviors: true } });
    const details = [];
    for (const id of list.behaviors.listAllBehaviors.behaviors) {
      const d = await this.rpc({ behaviors: { getBehaviorDetails: { behaviorId: id } } });
      details.push({ id, displayName: d.behaviors.getBehaviorDetails.displayName });
    }
    this.codec.bindDevice(details);
    await this.refreshKeymap();
    const u = await this.rpc({ keymap: { checkUnsavedChanges: true } });
    this.unsaved = !!u.keymap.checkUnsavedChanges;
    this.emit("change");
    this.emit("loaded");
  }

  async refreshKeymap() {
    const r = await this.rpc({ keymap: { getKeymap: true } });
    this.layers = r.keymap.getKeymap.layers;
    this.keyCount = this.layers[0]?.bindings.length ?? 0;
  }

  // device keymap as editor layers ({name, bindings:text[]})
  textLayers() {
    return this.layers.map((l) => ({ name: l.name, bindings: l.bindings.map((b) => this.codec.decode(b, this.layers)) }));
  }

  async setBinding(index, position, text) {
    const layer = this.layers[index];
    if (!layer) throw new Error(`keyboard has no layer ${index}`);
    const binding = this.codec.encode(text, this.layers);
    const r = await this.rpc({ keymap: { setLayerBinding: { layerId: layer.id, keyPosition: position, binding } } });
    const code = r.keymap.setLayerBinding;
    if (code !== 0) throw new Error(["", "invalid key position", "behaviour not allowed", "invalid parameters"][code] || `error ${code}`);
    layer.bindings[position] = binding;
  }

  async setLayerName(index, name) {
    const layer = this.layers[index];
    const r = await this.rpc({ keymap: { setLayerProps: { layerId: layer.id, name } } });
    if (r.keymap.setLayerProps !== 0) throw new Error("couldn't rename layer");
    layer.name = name;
  }

  // push editor layers to the keyboard; returns number of changed keys
  async push(layers, onProgress = () => {}) {
    if (layers.length !== this.layers.length)
      throw new Error(`file has ${layers.length} layers, keyboard has ${this.layers.length} — flash new firmware to change the layer count`);
    const current = this.textLayers();
    const todo = [];
    layers.forEach((l, i) => l.bindings.forEach((b, p) => {
      if (!this.codec.same(b, current[i].bindings[p], this.layers)) todo.push([i, p, b]);
    }));
    for (let i = 0; i < layers.length; i++)
      if (layers[i].name !== this.layers[i].name) await this.setLayerName(i, layers[i].name);
    let n = 0;
    for (const [i, p, b] of todo) { await this.setBinding(i, p, b); onProgress(++n, todo.length); }
    return todo.length;
  }

  async save() {
    const r = await this.rpc({ keymap: { saveChanges: true } });
    if (!r.keymap.saveChanges?.ok && r.keymap.saveChanges?.err) throw new Error(`save failed (code ${r.keymap.saveChanges.err})`);
    this.unsaved = false; this.emit("change");
  }

  async discard() {
    await this.rpc({ keymap: { discardChanges: true } });
    await this.refreshKeymap();
    this.unsaved = false; this.emit("change"); this.emit("loaded");
  }
}
