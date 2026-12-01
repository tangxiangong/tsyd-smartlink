# 在可用的 iOS 模拟器上运行 SmartLink。
ios:
    #!/bin/bash
    set -e
    UDID=$(bun run - <<'JS'
    import { execFileSync } from "node:child_process";
    import { statSync } from "node:fs";

    const simctl = (...args) => execFileSync("xcrun", ["simctl", ...args], { encoding: "utf8" }).trim();
    const list = (...args) => JSON.parse(simctl("list", ...args, "--json"));
    const isIosRuntime = id => id.startsWith("com.apple.CoreSimulator.SimRuntime.iOS-");
    const usableDevices = Object.entries(list("devices", "available").devices)
        .filter(([id]) => isIosRuntime(id))
        .flatMap(([, devices]) => devices)
        .filter(({ dataPath }) => dataPath && statSync(dataPath, { throwIfNoEntry: false })?.isDirectory());

    let deviceUdid = (usableDevices.find(device => device.state === "Booted") ?? usableDevices[0])?.udid;
    if (!deviceUdid) {
        const runtime = list("runtimes").runtimes.find(candidate =>
            candidate.isAvailable && isIosRuntime(candidate.identifier) &&
            candidate.supportedDeviceTypes?.some(type => type.productFamily === "iPhone")
        );
        if (!runtime) {
            console.error("请在 Xcode 中安装支持 iPhone 的 iOS 模拟器运行时。");
            process.exit(1);
        }
        const deviceType = runtime.supportedDeviceTypes.find(type => type.productFamily === "iPhone");
        console.error("正在创建 iPhone 模拟器。");
        deviceUdid = simctl("create", "iPhone", deviceType.identifier, runtime.identifier);
    }

    execFileSync("xcrun", ["simctl", "bootstatus", deviceUdid, "-b"], { stdio: ["ignore", 2, 2] });
    console.log(deviceUdid);
    JS
    )
    exec env PATH="$(pwd -P)/scripts/ios:$PATH" nsh run --target ios --device "$UDID"

# 在 Android Studio 的虚拟设备上运行 SmartLink。
android:
    #!/bin/bash
    set -euo pipefail
    device=$(android emulator list --long | awk '
        NR > 1 && NF {
            if (!first) first = $1
            if (!online && $(NF - 1) == "Online") online = $1
        }
        END { print (online ? online : first) }
    ')
    if [[ -z "$device" ]]; then
        android emulator create medium_phone
        device=$(android emulator list | sed -n '1p')
        avd_home="${ANDROID_AVD_HOME:-${ANDROID_EMULATOR_HOME:-${ANDROID_USER_HOME:-$HOME/.android}}/avd}"
        # 调试 APK 安装时需要额外的临时空间。
        sed -i '' 's/^disk\.dataPartition\.size=.*/disk.dataPartition.size=10G/' "$avd_home/$device.avd/config.ini"
    fi
    android emulator start "$device"
    # 原生调试信息保留源码行号，减少 APK 更新时的空间占用。
    exec env CARGO_PROFILE_DEV_DEBUG=line-tables-only nsh run --target android

# 列出 Xcode 识别的 iOS 真机及其标识。
ios-devices:
    xcrun devicectl list devices

# 使用开发签名构建 SmartLink，并在指定的 iOS 真机上安装和启动。
[positional-arguments]
ios-device device identity profile:
    #!/bin/bash
    set -euo pipefail
    device="$1"
    identity="$2"
    profile="$3"
    if [[ -z "$device" || -z "$identity" || ! -f "$profile" || ! -r "$profile" ]]; then
        echo '请传入设备标识、签名证书名称和可读的开发描述文件。' >&2
        exit 1
    fi
    xcrun devicectl device info details --device "$device" >/dev/null

    # 每次打包使用独立目录，避免不同设备的签名产物相互覆盖。
    out=$(mktemp -d)
    trap 'rm -rf "$out"' EXIT
    app_name=$(bun -p 'require("./nsh.json").name')
    app="$out/$app_name.app"
    # 保留 Rust 调试符号，供 Xcode 或 LLDB 附加时使用。
    CARGO_PROFILE_RELEASE_DEBUG="${CARGO_PROFILE_RELEASE_DEBUG:-2}" \
        CARGO_PROFILE_RELEASE_SPLIT_DEBUGINFO="${CARGO_PROFILE_RELEASE_SPLIT_DEBUGINFO:-packed}" \
        bun run package:ios --out "$out" --sign "$identity" --profile "$profile"
    bundle_id=$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$app/Info.plist")
    xcrun devicectl device install app --device "$device" "$app"
    xcrun devicectl device process launch --device "$device" --terminate-existing "$bundle_id"

# 列出 ADB 已发现的设备及其序列号。
android-devices:
    adb devices -l

# 在 Android 真机上启动 SmartLink 的 NSH 热更新会话。
[positional-arguments]
android-device serial="":
    #!/bin/bash
    set -euo pipefail
    sdk="${SMARTLINK_REAL_ANDROID_SDK:-${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}}"
    if [[ -z "$sdk" ]]; then
        for candidate in "$HOME/Library/Android/sdk" "$HOME/Android/Sdk" /opt/homebrew/share/android-commandlinetools; do
            if [[ -x "$candidate/platform-tools/adb" ]]; then
                sdk="$candidate"
                break
            fi
        done
    fi
    if [[ -z "$sdk" || ! -x "$sdk/platform-tools/adb" ]]; then
        echo '请将 ANDROID_HOME 指向已安装 Platform Tools 的 Android SDK。' >&2
        exit 1
    fi
    if ! command -v apktool >/dev/null; then
        echo '请安装 apktool，以便向调试 APK 注入 SmartLink 的权限和 Java 桥接。' >&2
        exit 1
    fi
    sdk=$(cd "$sdk" && pwd -P)
    export SMARTLINK_REAL_ANDROID_SDK="$sdk"
    adb="$sdk/platform-tools/adb"
    serial="$1"
    if [[ -z "$serial" ]] && ! serial=$("$adb" -d get-serialno); then
        echo '请连接一台 USB 调试真机，或传入 just android-devices 列出的真机序列号。' >&2
        exit 1
    fi
    emulator=$("$adb" -s "$serial" shell getprop ro.kernel.qemu)
    if [[ "$serial" == emulator-* || "${emulator%$'\r'}" == 1 ]]; then
        echo '请选择 Android 真机。模拟器使用 just android。' >&2
        exit 1
    fi

    shim=$(scripts/android/setup-shim.sh)
    # 跳过 NSH 的安装缓存，确保已有宿主也会重新注入项目的 Java 桥接。
    rm -f .nsh/android/installed
    # NSH 调试宿主使用 Android 调试密钥，补丁也需用同一密钥签名。
    unset SMARTLINK_ANDROID_KEYSTORE SMARTLINK_ANDROID_KEY_ALIAS
    exec env ANDROID_HOME="$shim" ANDROID_SDK_ROOT="$shim" CARGO_PROFILE_DEV_DEBUG=line-tables-only \
        nsh run --target android --device "$serial"
