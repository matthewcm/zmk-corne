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

Double-tap reset on a half, then copy `firmware/corne_left-nice_nano_v2-zmk.uf2` to the left half's
`NICENANO` drive and `corne_right-…` to the right. Flash both halves the first time. If the halves
won't pair, flash `settings_reset` to both, then the real firmware again.
