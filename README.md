# TSYD SmartLink

通盛易达设备工作台。桌面端使用 NSH mixed 模式，提供 Windows、macOS 和 Linux 原生界面。微信小程序在 `wechat-miniprogram/` 独立构建。

桌面客户端支持 TS-3003 心肺复苏机、输液泵、单至三通道微量注射泵。主要流程包括 BLE 和 Wi-Fi 发现及可信连接、BLE 辅助和 SoftAP 配网、串口日志读取、实时监护、报警、趋势、CPR 使用时长及可恢复的 CSV、TXT、XLSX 日志导出。

## 项目结构

根应用由 `nsh init . --template mixed --name "TSYD SmartLink"` 初始化。根目录的 `Cargo.toml` 声明 workspace，集中维护包元数据、依赖版本和锁文件。

| 位置 | 职责 |
| --- | --- |
| [App.tsx](App.tsx)、[nsh.json](nsh.json) | NSH 应用入口、窗口和原生 crate 的声明 |
| [crates/smartlink-core](crates/smartlink-core/) | 设备会话、BLE / TCP / 串口适配和 Wi-Fi 配网 |
| [crates/smartlink-protocol](crates/smartlink-protocol/) | `common/` 定义通用帧、会话、Wi-Fi 和串口封装。设备专用协议分别位于 `devices/cpr/`、`devices/infusion/` 和 `devices/injection/` |
| [crates/smartlink-storage](crates/smartlink-storage/) | 系统凭据库、信任记录、诊断日志、日志文件导出 |
| [crates/smartlink-native](crates/smartlink-native/) | Rust 主窗口、侧栏、总览、监护、报警、日志与 NSH 导出 |
| [src](src/) | TSX 入口接线、连接向导、设置、帮助和更新说明 |
| [assets/icons](assets/icons/) | 原桌面应用图标和各平台打包素材 |
| [shared/assets](shared/assets/) | 桌面端和微信小程序的品牌、图标及设备插画 |

mixed 模式由 TSX 入口组合 NSH 控件和 Rust 导出的组件。Rust 负责协议、连接、文件和敏感信息的处理。TSX 负责页面、表单草稿和显示状态。Rust 模块的 TypeScript 声明由 NSH 写入 `.nsh/types/`。[官方项目结构](https://nsh.dev/docs/project-structure.md) · [Rust 与 TSX](https://nsh.dev/docs/rust.md#extending-a-rust-app-with-tsx)

## 桌面开发

使用 Rust stable、Bun 和 NSH CLI 0.7。CI 从 NSH 官方 GitHub Release 安装最新稳定版 CLI，并校验下载包。macOS 使用 AppKit，Windows 使用 Win32，Linux 使用 GTK 4.14 或更新版本。Linux 设备连接还需要 BlueZ、可用的系统凭据服务，以及 SoftAP 配网所用的 NetworkManager。各平台的编译工具见 [NSH 安装文档](https://nsh.dev/docs/installation.md#platform-tools)。

```bash
bun install --frozen-lockfile
bun test ./tests
bun run check
cargo test --workspace --locked
bun run build
```

本地开发从根目录执行 `nsh run`。使用各目标系统的 runner 生成桌面包。

```bash
nsh package --target macos
nsh package --target windows
nsh package --target linux
```

桌面版本使用标识 `com.tsydmed.smartlink`。在 CI 的发布工作目录中可通过 `SMARTLINK_UPDATE_URL` 和 `SMARTLINK_UPDATE_PUBLIC_KEY` 配置 NSH 的签名更新源。协议详见 [通信协议](docs/desktop/smartlink-device-protocol.md)。

桌面 v0.6.1 发布后，Windows 上的旧版可以从设置检查更新。macOS 14 及更新版本可打开新版 DMG，将应用拖入「应用程序」覆盖安装。Linux 用户可用同架构的 `.deb` 或 `.rpm` 覆盖安装，AppImage 用户可退出应用后替换文件。Linux 运行环境需要 GTK 4.14 或更新版本。

## 原生客户端发布与 OTA

首次启用 OTA 需要安装包含 OTA 根公钥的宿主。正式发布时，`desktop-release.yml` 为桌面和 Android 构建安装包，把 APK 下载地址写入签名的稳定清单，再发布到 GitHub Release 和 COS。Android 可在设置页的「关于」分组点「检查更新」，确认后通过系统打开 APK 下载地址。Android 升级安装需要使用与已安装版本一致的签名证书。

1. 在离线环境运行 `nsh keygen root`、`nsh keygen release`，再运行 `nsh certify --root root.secret --key release.pub --apps com.tsydmed.smartlink -o release.cert`。离线保管根私钥。将 `root.pub` 的内容写入 GitHub Actions 变量 `SMARTLINK_OTA_ROOT_PUBLIC_KEY`，将 `release.secret` 和 `release.cert` 的文件内容分别写入 secrets `SMARTLINK_OTA_RELEASE_KEY`、`SMARTLINK_OTA_RELEASE_CERT`。证书到期前用同一根密钥续签。
2. 配置 Android 变量 `SMARTLINK_ANDROID_KEY_ALIAS` 和 secrets `SMARTLINK_ANDROID_KEYSTORE_BASE64`（正式 keystore 的 Base64）、`SMARTLINK_ANDROID_KEYSTORE_PASSWORD`。密钥和 keystore 使用相同密码。清单签名和 COS 分发沿用现有的 `SMARTLINK_UPDATE_PUBLIC_KEY`、`SMARTLINK_UPDATE_PRIVATE_KEY`、`COS_SECRET_ID`、`COS_SECRET_KEY`。
3. 发布与项目版本一致的新稳定标签 `vX.Y.Z`。整包发布成功后会初始化该宿主的 OTA 渠道，修订号为 0。单独构建 iOS 分发包时，在发布工作目录设置相同的两个公钥及更新源配置，执行 `bun scripts/configure-release.ts` 后再执行 `bun run package:ios`。
4. 单独发布 TSX 或资源变更时，从对应宿主标签派生的分支运行 Actions 中的 **NSH OTA**，填写该宿主递增的修订号（1–999）。保留宿主版本号。发布器校验宿主接口、签名证书和包摘要，先上传不可变资源包，再切换该版本的 OTA 清单。同一提交和修订号可重试。要撤回界面改动，用更高修订号发布已恢复的代码。
5. 已配置的客户端在启动后约 8 秒及之后每 6 小时检查更新。签名资源包在后台下载，下次正常启动时生效。首次加载的健康确认和失败回退由 NSH 处理。Rust、Android 原生桥或宿主配置发生变化时发布新的宿主版本。

## 微信小程序

```bash
cd wechat-miniprogram
bun install --frozen-lockfile
bun test
bun run check
bun run build:weapp
```

在微信开发者工具中打开 `wechat-miniprogram/`，项目配置会加载 `dist/`。最终验收使用受支持的微信真机。桌面端和小程序版本独立管理。详见 [微信小程序](wechat-miniprogram/README.md)。

- [桌面 v0.6.1 更新说明](release-notes/v0.6.1/zh-CN.md)
- [微信小程序 v0.6.1 更新说明](wechat-miniprogram/release-notes/v0.6.1/zh-CN.md)
- [MIT 许可证](LICENSE)
