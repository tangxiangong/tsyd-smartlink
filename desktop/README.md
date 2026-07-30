# TSYD SmartLink Desktop

TSYD SmartLink 桌面客户端使用 React 19、TypeScript、Vite 和 Tauri 2 构建，是面向通盛易达多产品系列的统一设备工作台。桌面端支持 BLE 与 Wi-Fi 设备发现、产品系列识别、实时监护、趋势、设备日志导出和本地偏好设置。

当前 CPR Profile 连接与遥测已实现；SmartLink 应用协议版本为 V1.0，通用帧、传输映射和产品 Profile 扩展规则见 [`docs/smartlink-device-protocol.md`](docs/smartlink-device-protocol.md)。未接入的设备能力不会生成占位数据。

WiFi 连接页把配网方式显示为三个互斥选项：BLE 辅助、设备热点（SoftAP）和
SmartConfig。当前只有 BLE 辅助可用，并继续复用现有 BLE 凭据下发流程；SoftAP 和
SmartConfig 明确显示为“待实现”，不会启动占位流程。设备端配网方式和共享 BLE 角色
由 MCC 固件的 HMI 状态机管理，desktop 不编排设备角色。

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

Tauri bundle identifier 为 `com.tsydmed.smartlink`。
