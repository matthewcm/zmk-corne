# zmk-corne

Corne (3x6+3, nice!nano v2, ZMK v0.2) port of the [zmk-skretch](https://github.com/matthewcm/zmk-skretch) keymap.

- Same layers, thumb layer-taps and home-row mod combos as Skretch.
- Skretch's 3x5 alphas sit in the inner five columns; the extra outer column is
  `TAB / LCTRL / LSHIFT` (left) and `BSPC / ENTER / RSHIFT` (right) on the base layer, `&trans` elsewhere.
- Combo key positions are renumbered for the 42-key Corne matrix (see the position map at the top of
  `config/corne.keymap`).

## Corne Studio (web app)

Visual editor for layers and combos that also builds and flashes:

```sh
python3 web/server.py        # → http://127.0.0.1:8737
```

- **Layers**: click a key, pick a behaviour (`kp`, `lt`, `mt`, `mo`, `bt`, mouse…) with keycode autocomplete,
  or type a raw binding. Add / rename / delete layers.
- **Combos**: select a combo and click keys to set its positions; edit output, layers, timeout.
- **Save & build**: writes `config/corne.keymap` and runs `scripts/build.sh` (needs the local toolchain).
- **Flash**: double-tap reset on a half — it mounts as a `NICENANO` USB drive, the page detects it,
  and *Flash* copies the `.uf2` onto it. *Download* gives you the file instead.
- **Commit & push**: commits `config/` and pushes; GitHub Actions builds the firmware.

Only the `combos` and `keymap` nodes are regenerated; includes, defines and `&mmv` tuning are kept as-is.

### Live USB editing (ZMK Studio protocol)

The left (central) half is built with ZMK Studio RPC over USB (`studio-rpc-usb-uart` snippet +
`CONFIG_ZMK_STUDIO=y`), so the page can talk to the keyboard directly — no flashing for keymap edits.

1. Plug the **left** half in by USB, open the page in **Chrome or Edge** (WebSerial), click **Connect**
   and pick the keyboard's serial port.
2. Unlock it: hold **Enter** (Function layer) and tap **I** — the `&studio_unlock` key.
3. With **Live edit** on, every key change is sent to the keyboard immediately. Blue dots mark keys
   where the editor and keyboard differ; **File → keyboard** sends them all, **Keyboard → file** pulls the
   keyboard's layers into the editor.
4. **Save on keyboard** persists the changes across power cycles; **Discard** reverts them.
   **Save keymap** writes the same layout to `config/corne.keymap` so the repo stays the source of truth.

Notes:
- Changes saved on the keyboard override the keymap compiled into the firmware. After flashing a new
  keymap, use **File → keyboard** (or flash `settings_reset`) so the stored Studio changes don't mask it.
- Combos, layer count and behaviour config can't change over USB (ZMK Studio limitation) — Save & build, then flash.
- The official https://zmk.studio app works with this firmware too.
- Keycode numbers come from ZMK's own headers (`web/codec.py` preprocesses them with `cc -E`), so the
  page needs the local `zmk/` checkout (`scripts/setup.sh`).
- `web/vendor/zmk-studio.js` is ZMK's `@zmkfirmware/zmk-studio-ts-client` bundled with esbuild; rebuild
  with `cd web/client && npm i --ignore-scripts && npm run bundle`.

### OLED art

The **OLED art** tab (or `http://127.0.0.1:8737/#art`):

- **Editor** — 128×32 by default (any size up to 256×256): pen, eraser (or right-click / Alt), line,
  rectangle, filled rectangle, bucket fill, undo/redo (⌘Z / ⇧⌘Z), invert, flip, shift; live previews at
  actual size and 2×. Keys: P E L R F.
- **Import** any image: scaled to fit, with threshold, dither and invert.
- **Save to repo** writes `art/<name>.png`; **Download PNG**; **Export C array** in SSD1306 page layout or
  row-major (LVGL) for firmware.
- **Gallery** of `art/*.png` — click one to edit it.
- **Firmware viewer** — browse a flash backup in `backups/` as images (address, width, height, layout,
  bits per pixel), jump to the regions that look like bitmaps, click a frame and **Open in editor**.

Flashing from the page first saves the board's `CURRENT.UF2` to `backups/` (git-ignored).

### The keyboard's OLED screen

Both OLEDs show the art in `art/oled_template.png` (32×128, portrait), with live status drawn over it:

- **Top circle:** the current layer's icon on the left half (your fruit on the base layer). On the right half,
  the connection: USB, or Bluetooth + profile number. Dotted means not connected, `?` means no news
  from the left half.
- **Gap under it:** battery level on both halves, with a bolt while charging.

Change the art in the web app (OLED art tab, it opens on `oled_template`), **Save to repo**, then:

```sh
python3 scripts/art2c.py         # art/oled_template.png -> oled/oled_template.h (commit it)
python3 scripts/oled_preview.py  # every screen state -> oled/preview.png, using the firmware's renderer
scripts/build.sh left right
```

The code is in `oled/` (this repo is a Zephyr module via `zephyr/module.yml`). The right half doesn't
know the connection by itself, so the left half sends it every 5 s and on change, through
ZMK's split "run behavior" channel to an `oledst` behavior that only exists in the right half's build
(`config/corne_right.overlay`). If a screen is upside down, add `CONFIG_CORNE_OLED_ROTATION=90` or
`=270` to `config/corne_left.conf` / `config/corne_right.conf`.

## GitHub Actions

Every push runs `.github/workflows/build.yml` (ZMK's reusable `build-user-config` workflow) over the
`build.yaml` matrix. Open the run in the **Actions** tab → **Artifacts** → `firmware` zip with
`corne_left`, `corne_right` and `settings_reset` `.uf2` files.

## Local build

```sh
scripts/setup.sh                 # once: cmake/ninja/dtc, west workspace, Zephyr SDK 0.16.8 (ARM)
scripts/build.sh                 # all → firmware/*.uf2
scripts/build.sh left            # or: right, reset
```

## Flash by hand

**Flash mode without the reset button:** hold **Enter** (Function layer) and tap the **top-left outer key** (left half)
or **O** (right half). Each half reboots into its `NICENANO` USB drive. Otherwise double-tap reset quickly.

Double-tap reset on a half, then copy `firmware/corne_left-nice_nano_v2-zmk.uf2` to the left half's
`NICENANO` drive and `corne_right-…` to the right. Flash both halves the first time. If the halves
won't pair, flash `settings_reset` to both, then the real firmware again.
