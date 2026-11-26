#!/usr/bin/env bash
# Build a standalone APK including the Rust/Java bridge, without installing it.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root"
out="${SMARTLINK_ANDROID_OUT:-.nsh/out/android}"
mkdir -p "$out"
work=$(mktemp -d "$out/.package.XXXXXX")
trap 'rm -rf "$work"' EXIT
signing=()
if [[ -n "${SMARTLINK_ANDROID_KEYSTORE:-}" ]]; then
  : "${SMARTLINK_ANDROID_KEY_ALIAS:?请设置签名别名 SMARTLINK_ANDROID_KEY_ALIAS}"
  : "${NSH_KEYSTORE_PASSWORD:?请设置签名密码 NSH_KEYSTORE_PASSWORD}"
  signing=(--keystore "$SMARTLINK_ANDROID_KEYSTORE" --key-alias "$SMARTLINK_ANDROID_KEY_ALIAS")
fi
nsh package --target android --format apk --out "$work" ${signing[@]+"${signing[@]}"} "$@"
shopt -s nullglob
artifacts=("$work"/*.apk)
if [[ ${#artifacts[@]} != 1 ]]; then
  echo "未找到唯一的 Android APK 产物" >&2
  exit 1
fi
apk="${artifacts[0]}"
patched=$("$root/scripts/android/patch-apk.sh" "$apk")
cp "$patched" "$work/ready.apk.tmp"
mv "$work/ready.apk.tmp" "$out/$(basename "$apk")"
echo "$out/$(basename "$apk")"
