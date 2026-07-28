# TSYD SmartLink Desktop

TSYD SmartLink 桌面客户端使用 React 19、TypeScript、Vite 和 Tauri 2 构建，是面向通盛易达多产品系列的统一设备工作台。桌面端支持 BLE 与 Wi-Fi 设备发现、产品系列识别、实时监护、趋势、设备日志导出和本地偏好设置。

当前 CPR Profile 连接与遥测已实现；SmartLink 应用协议版本为 V1.0，通用帧、传输映射和产品 Profile 扩展规则见 [`docs/smartlink-device-protocol.md`](docs/smartlink-device-protocol.md)。未接入的设备能力不会生成占位数据。

## 开发

```bash
bun install --frozen-lockfile
bun run tauri dev
```

只调试前端页面时可以运行 `bun run dev`，但桌面功能和最终 UI 必须在真实 Tauri 窗口中验证。

## 验证

```bash
bun test
bun run check
bun run build
cargo test --manifest-path src-tauri/Cargo.toml
```

## 构建安装包

```bash
bun run tauri build
```

Tauri bundle identifier 为 `com.tsydmed.smartlink`。Android 和 iOS 命令通过 `scripts/tauri-mobile-safe.mjs` 统一调用 Tauri CLI，并处理生成工程的安全区适配。
