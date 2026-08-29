# TSYD SmartLink Desktop

TSYD SmartLink 桌面客户端使用 React 19、TypeScript、Vite、Tailwind CSS 和 Tauri 2 构建，是面向通盛易达多产品系列的统一设备工作台。桌面端支持 BLE 与 Wi-Fi 设备发现、产品系列识别、可信设备、实时监护、趋势、可恢复的设备日志导出和本地偏好设置。

当前 CPR Profile 的连接与遥测已实现；SmartLink 应用协议版本为 V1.0，通用帧、传输映射和产品 Profile 扩展规则见 [`docs/smartlink-device-protocol.md`](docs/smartlink-device-protocol.md)。输液泵工作台支持 TS-1003AH / TS-1003BH 的本地 UI 预览，但设备协议尚未接入，预览数据不代表真实设备状态。除此之外，未接入的设备能力不会生成占位数据。

Wi-Fi 连接页把配网方式显示为两个互斥选项：BLE 辅助和设备热点（SoftAP）。BLE 辅助
继续复用现有 BLE 凭据下发；设备热点会扫描严格匹配产品编号的
热点；未设置编号的设备使用裸 `TS-3003E` 并显示为“未编号设备”，多个同名热点会
因无法区分而拒绝连接。客户端使用 `TSYD` 加六位配对码加入后连接
`192.168.240.1:18080`，并在失败、取消、断开或应用退出时恢复原网络。SoftAP 是
MCC 定义的最长 120 秒临时直连。

SmartConfig 已整体删除：MCC 固件同步移除了设备端的 SmartConfig 接收路径，配网方式
线值 `3` 成为非法值，设备已无法进入该模式。desktop 侧的界面、Rust 发送端实现、
Tauri 命令和相关能力探测一并删除，不再保留死代码。设备端配网方式和共享 BLE 角色由
MCC 固件的 HMI 状态机管理，desktop 只执行客户端流程，不编排设备角色。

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
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --locked -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

## 构建安装包

```bash
bun run tauri build
```

Tauri bundle identifier 为 `com.tsydmed.smartlink`。构建成功只证明当前平台产物已生成；发布用更新器产物还需要配置签名密钥。
