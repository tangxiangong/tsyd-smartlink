//! 注册 Rust 原生界面组件和提供给 TSX 的设备会话接口。

mod alarms;
mod bridge;
mod checkpoints;
mod device;
mod logs;
mod monitor;
mod platform;
mod release;
mod shell;
mod spinner;
mod ui;

use nsh_core::prelude::*;

#[native_module("tsyd-smartlink/native")]
fn native(registry: &mut Registry) {
    registry
        .assets(release::NOTES_ASSETS)
        .module::<release::Release>()
        .module::<checkpoints::DesktopCheckpoints>()
        .class::<bridge::SmartLink>()
        .register::<monitor::MonitorMetric>()
        .register::<monitor::CprMonitorPanel>()
        .register::<monitor::InfusionMonitorPanel>()
        .register::<monitor::SyringeMonitorPanel>()
        .register::<logs::NativeLogTable>()
        .register::<logs::NativeLogStorage>()
        .register::<logs::NativeLogExportStatus>()
        .register::<device::DeviceHeader>()
        .register::<device::DeviceVersion>()
        .register::<device::DeviceBatteryDetails>()
        .register::<device::DeviceUsageDetails>()
        .register::<alarms::AlarmHistoryContent>()
        .register::<alarms::AlarmNoticeList>()
        .register::<shell::DesktopShell>()
        .register::<shell::SidebarDevice>()
        .register::<shell::OverviewFrame>()
        .register::<shell::OverviewDeviceRow>()
        .register::<shell::OverviewMethod>()
        .register::<spinner::NativeSpinner>();
}
