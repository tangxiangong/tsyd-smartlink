#!/usr/bin/env bash
# 把 NSH 组装出的 APK 补上蓝牙/位置/Wi-Fi 权限、droidplug 与 NativeBridge 的 dex，并用同一调试密钥重签。
# nsh 的资源是 proto 格式，apktool 无法回链，因此这里只解出清单文本、单独编译二进制清单，
# 再与原 APK（资源原封不动）合并。由 adb 封装（scripts/android/adb）在安装前调用；输出按摘要缓存。
set -euo pipefail

APK=$(realpath "$1")
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
SDK="${SMARTLINK_REAL_ANDROID_SDK:-${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}}"
if [ ! -d "$SDK/platforms" ]; then
  SDK="/opt/homebrew/share/android-commandlinetools"
fi
ANDROID_JAR="$SDK/platforms/$(ls "$SDK/platforms" | sort -V | tail -1)/android.jar"
BUILD_TOOLS="$SDK/build-tools/$(ls "$SDK/build-tools" | sort -V | tail -1)"
AAPT2="$BUILD_TOOLS/aapt2"
WORK="$REPO/.nsh/android-patch"
mkdir -p "$WORK"
BTLEPLUG=$(cargo metadata --locked --format-version 1 --filter-platform aarch64-linux-android --manifest-path "$REPO/Cargo.toml" | python3 -c 'import json,sys,pathlib; p, = [p for p in json.load(sys.stdin)["packages"] if p["name"]=="btleplug"]; print(pathlib.Path(p["manifest_path"]).parent / "src/droidplug/java/src/main/java")')
DEX="$WORK/bridge-$({
  find "$REPO/scripts/android/java" "$BTLEPLUG" -name '*.java' -exec shasum -a 256 {} + | LC_ALL=C sort
} | shasum -a 256 | cut -c1-16).dex"
KEYSTORE="${SMARTLINK_ANDROID_KEYSTORE:-$HOME/.android/debug.keystore}"
KEY_ALIAS="${SMARTLINK_ANDROID_KEY_ALIAS:-androiddebugkey}"
if [[ -n "${SMARTLINK_ANDROID_KEYSTORE:-}" ]]; then
  : "${NSH_KEYSTORE_PASSWORD:?请设置签名密码 NSH_KEYSTORE_PASSWORD}"
  KS_PASS=env:NSH_KEYSTORE_PASSWORD
else
  KS_PASS=pass:android
fi
KEY=$(shasum -a 256 "$APK" "$0" "$KEYSTORE" "$REPO/scripts/android/patch-manifest.py" | { cat; echo "$DEX/$KEY_ALIAS"; } | shasum -a 256 | cut -d' ' -f1)
OUT="$WORK/$KEY.apk"
if [ -f "$OUT" ]; then
  echo "$OUT"
  exit 0
fi
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
if [ ! -f "$DEX" ]; then
  mkdir -p "$TMP/classes" "$TMP/dex-out"
  sources=()
  while IFS= read -r -d '' source; do sources+=("$source"); done < <(find "$REPO/scripts/android/java" "$BTLEPLUG" -name '*.java' -print0)
  javac -source 8 -target 8 -nowarn -cp "$ANDROID_JAR" -d "$TMP/classes" "${sources[@]}"
  jar cf "$TMP/bridge.jar" -C "$TMP/classes" .
  "$BUILD_TOOLS/d8" --min-api 26 --lib "$ANDROID_JAR" --output "$TMP/dex-out" "$TMP/bridge.jar"
  mv "$TMP/dex-out/classes.dex" "$DEX"
fi

BADGE=$("$AAPT2" dump badging "$APK")
VERSION_CODE=$(sed -n "s/^package: .*versionCode='\([^']*\)'.*/\1/p" <<<"$BADGE" | head -1)
VERSION_NAME=$(sed -n "s/^package: .*versionName='\([^']*\)'.*/\1/p" <<<"$BADGE" | head -1)
MIN_SDK=$(sed -n "s/^sdkVersion:'\([^']*\)'.*/\1/p" <<<"$BADGE" | head -1)
TARGET_SDK=$(sed -n "s/^targetSdkVersion:'\([^']*\)'.*/\1/p" <<<"$BADGE" | head -1)

# 应用资源名到原始资源 ID 的映射，让重编的清单继续指向原 resources.arsc。
"$AAPT2" dump resources "$APK" 2>/dev/null \
  | sed -n "s/^[[:space:]]*resource \(0x[0-9a-f]*\) \([a-z0-9_]*\/[A-Za-z0-9_.]*\).*/\2=\1/p" > "$TMP/resmap"

apktool d -s -f -q -o "$TMP/app" "$APK"
python3 "$REPO/scripts/android/patch-manifest.py" "$TMP/app/AndroidManifest.xml" "$TMP/resmap"

"$AAPT2" compile --dir "$TMP/res" -o "$TMP/refs.zip"
"$AAPT2" link --stable-ids "$TMP/ids.txt" "$TMP/refs.zip" -o "$TMP/base.apk" --manifest "$TMP/app/AndroidManifest.xml" \
  -I "$ANDROID_JAR" \
  --min-sdk-version "${MIN_SDK:-26}" --target-sdk-version "${TARGET_SDK:-35}" \
  --version-code "${VERSION_CODE:-1}" --version-name "${VERSION_NAME:-0.1.0}" \
  --no-auto-version --no-version-vectors --no-version-transitions --no-resource-deduping

cp "$APK" "$TMP/patched.apk"
mkdir "$TMP/update"
(
  cd "$TMP/update"
  unzip -q -o "$TMP/base.apk" AndroidManifest.xml
  index=2
  entries=$(unzip -Z1 "$APK")
  while grep -Fxq "classes${index}.dex" <<<"$entries"; do index=$((index+1)); done
  cp "$DEX" "classes${index}.dex"
  zip -q -X "$TMP/patched.apk" AndroidManifest.xml "classes${index}.dex"
)

"$BUILD_TOOLS/zipalign" -f -P 16 4 "$TMP/patched.apk" "$TMP/aligned.apk"
"$BUILD_TOOLS/apksigner" sign \
  --ks "$KEYSTORE" --ks-key-alias "$KEY_ALIAS" --ks-pass "$KS_PASS" \
  --out "$TMP/signed.apk" "$TMP/aligned.apk"
signers() {
  "$BUILD_TOOLS/apksigner" verify --print-certs "$1" | sed -En 's/^(V[0-9.]+ )?Signer( #[0-9]+)?:? certificate SHA-256 digest: ([[:xdigit:]]{64})$/\3/p' | sort -u
}
original_signers=$(signers "$APK")
output_signers=$(signers "$TMP/signed.apk")
if [[ -z "$original_signers" || "$original_signers" != "$output_signers" ]]; then
  echo "APK 签名证书不匹配，请使用原 APK 的签名密钥和别名" >&2
  exit 1
fi
mv "$TMP/signed.apk" "$OUT"
echo "$OUT"
