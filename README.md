# TSYD SmartLink

TSYD SmartLink 是通盛易达心肺复苏设备的独立用户端应用仓库，包含桌面客户端和微信小程序。两个客户端通过蓝牙或 Wi-Fi 连接设备，提供实时状态、目标参数、趋势、设备日志和偏好设置等功能。

本仓库由 MCC 工程的 `app/` 子树独立提取，保留了应用自身的 Git 历史，但不依赖 MCC 固件源码参与编译。

## 目录

- `desktop/`：React 19 + TypeScript + Vite + Tauri 2 桌面客户端。
- `wechat-miniprogram/`：原生 TypeScript 微信小程序。

## 桌面客户端

前置环境：Bun、Rust stable，以及目标平台所需的 Tauri 2 系统依赖。

```bash
cd desktop
bun install --frozen-lockfile
bun test
bun run check
bun run build
cargo test --manifest-path src-tauri/Cargo.toml
```

启动 Tauri 开发窗口：

```bash
cd desktop
bun run tauri dev
```

构建安装包：

```bash
cd desktop
bun run tauri build
```

## 微信小程序

测试需要支持 `--experimental-strip-types` 的 Node.js 版本；实际运行和发布使用微信开发者工具打开 `wechat-miniprogram/`。

```bash
cd wechat-miniprogram
npm install
npm test
```

## 与设备协议的边界

本仓库只维护客户端。设备固件在独立的 MCC 仓库中维护，客户端编译不读取 MCC 的 `Core/`、`peri/` 或文档目录。

新产品接入 SmartLink 时，客户端侧的 Profile `0x0002` 编解码、认证、配网与连接流程见
[Profile `0x0002` 接入说明](docs/protocol_profile_0x0002.md)。该文档由本仓库维护，
设备端 SDK 的实现与公开 API 仍由 MCC 仓库维护。

桌面端与微信小程序各自包含设备协议实现和回归测试。固件协议发生兼容性变更时，应同时更新两个客户端并运行：

```bash
cd desktop && bun test
cd ../wechat-miniprogram && npm test
```

## 标识

- 仓库：`tsyd-smartlink`
- 桌面前端包：`tsyd-smartlink-desktop`
- Tauri bundle identifier：`com.tsydmed.smartlink`
- 微信小程序包：`tsyd-smartlink-miniprogram`

## 许可证

[MIT](LICENSE)
