# TSYD SmartLink

TSYD SmartLink 是通盛易达设备的独立客户端仓库，包含桌面客户端和微信小程序。两套客户端在构建时彼此独立，但以桌面端的设备内核、交互语义和协议实现为共同基线。

当前桌面端为 v0.5.3，微信小程序为 v0.5.0，支持心肺复苏机、输液泵和微量注射泵的 BLE / Wi-Fi 连接、认证、实时监控、报警、历史日志查询与导出。微量注射泵支持单通道、双通道和三通道机型，提供注射器动态监控及按运行模式展示的参数。

本次连接期间的报警历史可跨页面查看，报警解除或设备复位后仍保留，重新连接后开始新的连接报警历史。未知遥测数据保持为空，不生成模拟设备状态。

更新说明： [桌面端 v0.5.3](desktop/release-notes/v0.5.3/zh-CN.md) · [微信小程序 v0.5.0](wechat-miniprogram/release-notes/v0.5.0/zh-CN.md)。

## 仓库结构

- [`desktop/`](desktop/)：React 19、TypeScript、Vite、Tailwind CSS 和 Tauri 2 桌面客户端。
- [`wechat-miniprogram/`](wechat-miniprogram/)：Taro 4、React 和 TypeScript 微信小程序。
- [`docs/`](docs/)：客户端协议接入说明、产品 UI 约定和待办事项。
- [`shared/assets/`](shared/assets/)：两套客户端共用的视觉资产源。

不要在两个客户端之间添加源码级导入，也不要让客户端构建依赖 MCC 固件仓库。

## 开发环境

- [Bun](https://bun.sh/)（依赖安装、脚本和 TypeScript 测试）
- Rust stable（桌面端 Tauri 后端）
- 目标平台所需的 [Tauri 2 系统依赖](https://v2.tauri.app/start/prerequisites/)
- 微信开发者工具和受支持的微信基础库（小程序运行与真机调试）

两个客户端都提交各自的 Bun 锁文件。安装依赖时使用冻结锁文件，不使用 npm 或跨目录共享的 `node_modules`。

## 桌面客户端

```bash
cd desktop
bun install --frozen-lockfile
bun test
bun run check
bun run build
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --locked -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

启动实际的 Tauri 开发窗口：

```bash
cd desktop
bun run tauri dev
```

构建当前平台安装包：

```bash
cd desktop
bun run tauri build
```

`bun run dev` 只启动浏览器前端，不能作为桌面功能或最终 UI 的验收结果。桌面端的详细说明见 [`desktop/README.md`](desktop/README.md)。

## 微信小程序

```bash
cd wechat-miniprogram
bun install --frozen-lockfile
bun test
bun run check
bun run build:weapp
```

开发时可运行 `bun run dev:weapp` 持续生成产物。使用微信开发者工具打开 `wechat-miniprogram/`，`project.config.json` 会从 `dist/` 加载 Taro 构建结果；`dist/` 是生成目录，不提交到 Git。

BLE、Wi-Fi 配网、局域网权限、加密可信设备存储、前后台恢复和最终 UI 必须在受支持的微信真机上验证。详细说明见 [`wechat-miniprogram/README.md`](wechat-miniprogram/README.md)。

## 设备协议与数据规则

本仓库只维护客户端。各产品设备固件在独立仓库中维护，客户端构建不依赖固件源码。

桌面端是小程序的信息架构、状态语义和线协议基线。通用帧、心肺复苏机 / 输液泵 / 微量注射泵 Profile、序列号、CRC、超时重试、BLE 分片和 Wi-Fi `TSL1` 封装发生变化时，必须同步更新两套客户端及其 golden-vector 测试。

新产品接入 SmartLink 时，Profile `0x0002` 的客户端编解码、认证、配网和连接流程见 [Profile `0x0002` 接入说明](docs/protocol_profile_0x0002.md)。设备端 SDK 的实现与公开 API 仍由 MCC 仓库维护。

未知遥测值必须保留为 `null` 并显示为 `--`，不能用 `0` 填充；格式错误或未支持的状态、日志、历史记录和 Profile 数据必须拒绝解析，不能猜测。

桌面安装包覆盖 Windows、macOS、Linux 的 x64 和 ARM64；Windows ARM64 使用 `windows-11-arm` 原生 runner 构建。

## 发布与持续集成

- 每次 push 都会在 Windows、macOS 和 Linux 上检查两套 TypeScript 客户端以及桌面 Rust 后端。
- 发布 `vX.Y.Z` 格式的 GitHub Release 会构建桌面安装包和更新器产物。
- 发布 `miniprogram-vX.Y.Z` 格式的 GitHub Release 会构建并打包小程序 `dist/`。
- 桌面端与小程序版本独立管理，不要求版本号保持一致。

## 标识

- 仓库：`tsyd-smartlink`
- 桌面前端包：`tsyd-smartlink-desktop`
- Tauri bundle identifier：`com.tsydmed.smartlink`
- 微信小程序包：`tsyd-smartlink-miniprogram`

## 许可证

[MIT](LICENSE)
