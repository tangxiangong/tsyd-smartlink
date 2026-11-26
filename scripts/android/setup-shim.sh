#!/usr/bin/env bash
# 创建指向真实 Android SDK 的 shim：nsh 只通过 $ANDROID_HOME/platform-tools/adb 安装 APK，
# 把 adb 换成封装脚本即可在每次安装前注入权限与桥接 dex。其余 SDK 组件按链接透传。
# 用法：scripts/android/setup-shim.sh，然后 ANDROID_HOME=.nsh/android-sdk-shim nsh ...
set -euo pipefail
REAL_SDK="${SMARTLINK_REAL_ANDROID_SDK:-/opt/homebrew/share/android-commandlinetools}"
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
SHIM="$REPO/.nsh/android-sdk-shim"

rm -rf "$SHIM"
mkdir -p "$SHIM/platform-tools"
for entry in "$REAL_SDK"/*; do
  name=$(basename "$entry")
  [ "$name" = "platform-tools" ] && continue
  ln -s "$entry" "$SHIM/$name"
done
for entry in "$REAL_SDK/platform-tools"/*; do
  name=$(basename "$entry")
  [ "$name" = "adb" ] && continue
  ln -s "$entry" "$SHIM/platform-tools/$name"
done
ln -s "$REPO/scripts/android/adb" "$SHIM/platform-tools/adb"
echo "$SHIM"
