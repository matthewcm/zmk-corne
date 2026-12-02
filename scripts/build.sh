#!/usr/bin/env bash
# Local ZMK build: produces firmware/*.uf2 for both Corne halves + settings_reset.
# Usage: scripts/build.sh [left|right|reset|left-debug|right-debug ...]   (*-debug: + USB logging)   (default: all)
set -euo pipefail
cd "$(dirname "$0")/.."

export PATH="$PWD/.venv/bin:$PATH"
export ZEPHYR_TOOLCHAIN_VARIANT=zephyr
export ZEPHYR_BASE="$PWD/zephyr"
export ZEPHYR_SDK_INSTALL_DIR="${ZEPHYR_SDK_INSTALL_DIR:-$HOME/.local/zmk-toolchain/zephyr-sdk-0.16.8}"

BOARD=nice_nano_v2
targets=("${@:-left right reset}")
mkdir -p firmware

python3 scripts/art2c.py   # art/ PNGs -> oled/*.h

for t in ${targets[@]}; do
  case "$t" in
    left)  shield=corne_left;  extra=(-S studio-rpc-usb-uart); cmake=(-DCONFIG_ZMK_STUDIO=y) ;;
    left-debug) shield=corne_left; extra=(-S studio-rpc-usb-uart -S zmk-usb-logging); cmake=(-DCONFIG_ZMK_STUDIO=y) ;;
    right-debug) shield=corne_right; extra=(-S zmk-usb-logging); cmake=() ;;
    right) shield=corne_right; extra=(); cmake=() ;;
    reset) shield=settings_reset; extra=(); cmake=() ;;
    *) echo "unknown target: $t" >&2; exit 2 ;;
  esac
  echo "==> building $shield"
  west build -p auto -s zmk/app -d "build/$t" -b "$BOARD" ${extra[@]+"${extra[@]}"} -- \
    -DSHIELD="$shield" -DZMK_CONFIG="$PWD/config" -DZephyr_DIR="$PWD/zephyr/share/zephyr-package/cmake" -DZMK_EXTRA_MODULES="$PWD" ${cmake[@]+"${cmake[@]}"}
  out="$shield-$BOARD-zmk"; [[ "$t" == *-debug ]] && out="$shield-$BOARD-DEBUG-logging"
  cp "build/$t/zephyr/zmk.uf2" "firmware/$out.uf2"
done
ls -l firmware
