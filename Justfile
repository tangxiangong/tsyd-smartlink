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
