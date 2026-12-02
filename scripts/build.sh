#!/usr/bin/env bash
# Local ZMK build: produces firmware/*.uf2 for both Corne halves + settings_reset.
# Usage: scripts/build.sh [left|right|reset ...]   (default: all)
set -euo pipefail
cd "$(dirname "$0")/.."

export PATH="$PWD/.venv/bin:$PATH"
export ZEPHYR_TOOLCHAIN_VARIANT=zephyr
export ZEPHYR_SDK_INSTALL_DIR="${ZEPHYR_SDK_INSTALL_DIR:-$HOME/.local/zmk-toolchain/zephyr-sdk-0.16.8}"

BOARD=nice_nano_v2
targets=("${@:-left right reset}")
mkdir -p firmware

for t in ${targets[@]}; do
  case "$t" in
    left)  shield=corne_left;  extra=(-S studio-rpc-usb-uart); cmake=(-DCONFIG_ZMK_STUDIO=y) ;;
    right) shield=corne_right; extra=(); cmake=() ;;
    reset) shield=settings_reset; extra=(); cmake=() ;;
    *) echo "unknown target: $t" >&2; exit 2 ;;
  esac
  echo "==> building $shield"
  west build -p auto -s zmk/app -d "build/$t" -b "$BOARD" ${extra[@]+"${extra[@]}"} -- \
    -DSHIELD="$shield" -DZMK_CONFIG="$PWD/config" ${cmake[@]+"${cmake[@]}"}
  cp "build/$t/zephyr/zmk.uf2" "firmware/$shield-$BOARD-zmk.uf2"
done
ls -l firmware
