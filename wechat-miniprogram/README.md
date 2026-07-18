# TSYD SmartLink 微信小程序

原生 TypeScript 微信小程序客户端，提供 BLE 扫描连接、实时设备状态、趋势、日志和偏好设置。

## 测试

```bash
npm install
npm test
```

测试覆盖 BLE 帧协议、BLE 客户端行为、运行时配置以及与桌面端静态资源的一致性。

## 微信开发者工具

使用微信开发者工具打开当前目录。项目入口由 `project.config.json` 指向 `miniprogram/`，实际设备调试需要系统蓝牙权限和受支持的微信基础库。
