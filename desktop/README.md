# TSYD SmartLink Desktop

TSYD SmartLink 桌面客户端使用 React 19、TypeScript、Vite、Tailwind CSS 和 Tauri 2 构建，是面向通盛易达多产品系列的统一设备工作台。桌面端支持 BLE 与 Wi-Fi 设备发现、产品系列识别、可信设备、实时监护、趋势、可恢复的设备日志导出和本地偏好设置。

当前版本为 v0.6.0，本版正式支持 TS-3003 系列心肺复苏机，提供 BLE / Wi-Fi 连接、实时监护、趋势、报警、历史日志查询与导出，以及今日、近七日每日及累计治疗运行时间统计。桌面端继续支持输液泵与微量注射泵；微量注射泵支持单通道、双通道和三通道机型，展示注射器动画、输注进度、速率、输注量、剩余量和压力，并按实际运行模式显示参数。

输液泵和微量注射泵提供电量与充电状态显示；心肺复苏机历史日志展示运行参数、运行时长、设置、外设状态和故障原因。本次连接期间的报警历史在报警解除、设备复位或切换页面后仍可查看，重新连接后开始新的连接报警历史。未知遥测值显示为 `--`。

Wi-Fi 配网支持 BLE 辅助和设备热点（SoftAP），并支持局域网设备发现与可信设备连接。连接过程校验设备身份，处理热点地址等待及握手重试；连接错误在连接弹窗中显示。

应用协议说明见 [`docs/smartlink-device-protocol.md`](docs/smartlink-device-protocol.md)。v0.6.0 更新说明提供[中文](release-notes/v0.6.0/zh-CN.md)和[英文](release-notes/v0.6.0/en.md)。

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

发布安装包覆盖 Windows x64/ARM64、macOS x64/ARM64 和 Linux x64/ARM64。Windows ARM64 使用 `windows-11-arm` 原生 runner 构建，提供 NSIS 安装包和签名更新包。

## 构建安装包

```bash
bun run tauri build
```

Tauri bundle identifier 为 `com.tsydmed.smartlink`。构建成功只证明当前平台产物已生成；发布用更新器产物还需要配置签名密钥。
