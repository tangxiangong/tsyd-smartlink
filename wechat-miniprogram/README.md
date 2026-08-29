# TSYD SmartLink 微信小程序

基于 Taro 4、React 和 TypeScript 的微信小程序客户端。页面结构、设备内核与协议行为以同仓库 `desktop/` 当前实现为基线，小程序使用微信 BLE/TCP API 提供平台适配。

当前 CPR Profile 已接入 BLE / Wi-Fi、可信设备、实时状态、趋势、历史日志和可恢复导出。输液泵工作台支持 TS-1003AH / TS-1003BH 的本地 UI 预览，设备协议尚未接入，预览数据不代表真实设备状态。

## 测试

```bash
bun install --frozen-lockfile
bun test
bun run check
bun run build:weapp
```

测试覆盖通用设备帧、CPR Profile、BLE/WiFi 共用协议、TCP 封装、运行时结构以及与桌面端静态资源的一致性。

## 微信开发者工具

使用微信开发者工具打开当前目录。项目入口由 `project.config.json` 指向 Taro 产物目录 `dist/`；该目录由构建生成，不提交到 Git。开发时运行 `bun run dev:weapp`，实际设备调试需要系统蓝牙、局域网权限和受支持的微信基础库。

可信设备的六位配对码仅通过微信异步 `setStorage/getStorage` 的 `encrypt: true` 模式保存，不写入同步存储。该能力要求微信基础库不低于 2.21.3。

模拟器和自动化测试不能替代真机验收。BLE、Wi-Fi 配网、局域网权限、加密存储、前后台恢复和最终 UI 必须在受支持的微信真机上验证。
