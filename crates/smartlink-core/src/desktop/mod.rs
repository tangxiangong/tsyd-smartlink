//! 管理桌面设备连接与跨线程事件派发。

pub(crate) mod ble;
/// 原生客户端共用的无线历史导出会话与批次读取。
pub(crate) mod history_export;
pub(crate) mod host;
pub(crate) mod serial;
pub(crate) mod wifi;
