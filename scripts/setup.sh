#!/usr/bin/env bash
# One-time local toolchain for ZMK v0.2 (Zephyr 3.5 → Zephyr SDK 0.16.8, ARM only).
set -euo pipefail
cd "$(dirname "$0")/.."

SDK_VER=0.16.8
SDK_DIR="$HOME/.local/zmk-toolchain/zephyr-sdk-$SDK_VER"
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64)  host=macos-aarch64 ;;
  Darwin-x86_64) host=macos-x86_64 ;;
  Linux-x86_64)  host=linux-x86_64 ;;
  Linux-aarch64) host=linux-aarch64 ;;
  *) echo "unsupported host" >&2; exit 1 ;;
esac

if command -v brew >/dev/null; then brew install cmake ninja dtc python@3.12; fi
PY=$(command -v python3.12 || command -v python3)

[ -d .venv ] || "$PY" -m venv .venv
.venv/bin/pip install -q west
[ -d .west ] || .venv/bin/west init -l config
.venv/bin/west update --narrow -o=--depth=1
.venv/bin/pip install -q -r zephyr/scripts/requirements-base.txt
.venv/bin/pip install -q "setuptools<81" protobuf grpcio-tools   # nanopb, for ZMK Studio RPC

if [ ! -x "$SDK_DIR/arm-zephyr-eabi/bin/arm-zephyr-eabi-gcc" ]; then
  mkdir -p "$(dirname "$SDK_DIR")" && cd "$(dirname "$SDK_DIR")"
  base=https://github.com/zephyrproject-rtos/sdk-ng/releases/download/v$SDK_VER
  ext=tar.xz
  curl -fL --retry 5 -C - -O "$base/zephyr-sdk-${SDK_VER}_${host}_minimal.$ext"
  curl -fL --retry 5 -C - -O "$base/toolchain_${host}_arm-zephyr-eabi.$ext"
  tar xf "zephyr-sdk-${SDK_VER}_${host}_minimal.$ext"
  tar xf "toolchain_${host}_arm-zephyr-eabi.$ext" -C "$SDK_DIR"
fi
echo "toolchain ready — run scripts/build.sh"
