# TSYD SmartLink

TSYD SmartLink 是通盛易达设备工作台。原生客户端基于 Native Shell（NSH），覆盖 macOS、Windows、Linux、iOS 和 Android。微信小程序在 `wechat-miniprogram/` 独立构建。

原生客户端支持 TS-3003 心肺复苏机、输液泵和单至三通道微量注射泵，提供 BLE 和 Wi-Fi 连接、BLE 辅助和 SoftAP 配网、实时监护、报警、趋势以及 CSV、TXT、XLSX 日志导出。桌面端还可通过串口读取和导出输液泵、注射泵的历史记录。

三类设备的 BLE、Wi-Fi 日志浏览和导出均要求固件支持批量读取。列表每页显示 10 条，同一天的记录可一次读回一页。导出过程中显示实际已读取的条数。导出以开始时的历史记录为范围。暂停或断线后，重新连接同一设备可手动继续；设备重启、原记录已清除，或暂停期间其他客户端浏览日志并建立了新快照时，需要重新开始导出。

## 下载与更新

桌面端按系统和处理器架构提供安装包。已发布的安装包和更新说明见 [GitHub Releases](https://github.com/tangxiangong/tsyd-smartlink/releases)。

Android 用户可在设置页「关于」分组检查应用版本，通过系统下载并安装签名 APK。

支持 OTA 的原生版本会在后台自动下载经签名的界面和资源更新，并在应用下次正常启动时生效。

## 项目结构

根目录是 NSH TSX + Rust 混合项目。`Cargo.toml` 声明 Rust 工作区，集中维护包元数据和依赖版本。

| 位置 | 职责 |
| --- | --- |
| [App.tsx](App.tsx)、[nsh.json](nsh.json) | NSH 应用入口、窗口和原生 crate 的声明 |
| [crates/smartlink-core](crates/smartlink-core/) | 设备会话、BLE / TCP / 串口适配和 Wi-Fi 配网 |
| [crates/smartlink-protocol](crates/smartlink-protocol/) | `common/` 定义通用帧、会话、Wi-Fi 和串口封装。设备专用协议分别位于 `devices/cpr/`、`devices/infusion/` 和 `devices/injection/` |
| [crates/smartlink-storage](crates/smartlink-storage/) | 系统凭据库、信任记录、诊断日志、日志文件导出 |
| [crates/smartlink-native](crates/smartlink-native/) | Rust 原生界面、设备工作区和供 TSX 调用的模块 |
| [src](src/) | 桌面与移动端界面入口，以及连接向导、设置、帮助和共享状态 |
| [assets/icons](assets/icons/) | 各平台应用图标和打包素材 |
| [shared/assets](shared/assets/) | 原生客户端和微信小程序共用的品牌素材、图标及设备插画 |
| [wechat-miniprogram](wechat-miniprogram/) | Taro、React 和 TypeScript 微信小程序 |

TSX 入口组合 NSH 控件和 Rust 组件。Rust 负责协议、连接、文件与凭据，TSX 管理页面交互和显示状态。NSH 将 Rust 模块的 TypeScript 声明写入 `.nsh/types/`。[NSH 项目结构](https://nsh.dev/docs/project-structure.md) · [NSH 中的 Rust 与 TSX](https://nsh.dev/docs/rust.md#extending-a-rust-app-with-tsx) · [设备通信协议](docs/desktop/smartlink-device-protocol.md)

## 原生客户端开发

使用 Rust stable、Bun 和 NSH CLI 0.8 系列。Linux 需要 GTK 4.14 或更新版本，设备连接还需要 BlueZ 和可用的系统凭据服务，SoftAP 配网使用 NetworkManager。各平台的编译工具见 [NSH 安装文档](https://nsh.dev/docs/installation.md#platform-tools)。

在仓库根目录安装依赖并启动当前系统的桌面客户端。

```bash
bun install --frozen-lockfile
nsh run
```

在 macOS 上，`just ios` 使用 Xcode 的 iOS 模拟器运行时，`just android` 使用 Android 虚拟设备。Android 开发环境需要 Android SDK、JDK 和 `android` 命令。

真机连接后，可在仓库根目录运行以下调试命令。

```bash
just ios-devices
just ios-device '<设备标识>' 'Apple Development: <证书名称>' '/路径/SmartLink.mobileprovision'
just android-devices
just android-device              # 自动选择唯一的 USB 调试真机
just android-device '<序列号>'   # 指定一台 USB 或无线调试真机
```

- iOS 使用 macOS 上的 Xcode 与 iOS 17 或更新版本。配对后按手机提示开启开发者模式。为 `com.tsydmed.smartlink` 准备包含该设备 UDID、授权 `nsh.json` 中 Wi-Fi 权限的开发描述文件，证书名称取自 `security find-identity -v -p codesigning`。
  命令按次签名打包、安装并启动。可在 macOS「控制台」查看该 iPhone 上 `com.tsydmed.smartlink` 的日志，也可用 Xcode 附加 Rust 断点。
- Android 开启 USB 或无线调试并授权 ADB。热更新会话需要 Android SDK、JDK 和 `apktool`，安装时会注入 SmartLink 的蓝牙、Wi-Fi 权限与 Java 桥接。
  TSX 日志显示在运行终端，系统日志可用 `adb -s '<序列号>' logcat` 查看。

运行原生客户端的检查和测试。

```bash
bun test ./tests
bun run check
cargo test --workspace --locked
```

使用 `bun run build` 构建当前平台的版本。桌面端在对应操作系统上打包，iOS 在 macOS 上打包。Android 打包脚本会加入设备连接所需的权限和原生桥。

```bash
nsh package --target macos
nsh package --target windows
nsh package --target linux
bun run package:ios
bun run package:android
```

## 微信小程序

```bash
cd wechat-miniprogram
bun install --frozen-lockfile
bun test
bun run check
bun run build:weapp
```

在微信开发者工具中打开 `wechat-miniprogram/`，项目配置会加载 `dist/`。最终验收使用受支持的微信真机。原生客户端和小程序版本独立管理。[微信小程序开发说明](wechat-miniprogram/README.md)

- [桌面 v0.6.1 更新说明](release-notes/v0.6.1/zh-CN.md)
- [微信小程序 v0.6.1 更新说明](wechat-miniprogram/release-notes/v0.6.1/zh-CN.md)
- [MIT 许可证](LICENSE)
