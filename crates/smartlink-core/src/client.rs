//! 桌面设备服务的命令和事件入口。调用方通过一份 Client 管理全部连接。

use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use smartlink_storage::{diagnostics, logs::export, trust};
use std::{path::PathBuf, time::Duration};
use tokio::sync::{Mutex, mpsc};

use crate::{
    desktop::ble::{self, DesktopBleState},
    desktop::history_export,
    desktop::host::{Event, EventSink},
    desktop::serial::{self, DesktopSerialState},
    desktop::wifi::{self, DesktopWifiState},
    host,
    host::capabilities,
    wifi::onboarding::{self, WifiOnboardingState},
    wifi::provisioning::{self, WifiProvisioningState},
    wifi::softap,
};

/// 应用生命周期内的连接状态及事件队列。
pub struct Client {
    app: EventSink,
    events: Mutex<mpsc::UnboundedReceiver<Event>>,
    ble: DesktopBleState,
    wifi: DesktopWifiState,
    serial: DesktopSerialState,
    onboarding: WifiOnboardingState,
    provisioning: WifiProvisioningState,
}

impl Client {
    pub fn new() -> Self {
        let (sender, events) = mpsc::unbounded_channel();
        Self {
            app: EventSink {
                sender,
                connection_id: None,
            },
            events: Mutex::new(events),
            ble: DesktopBleState::default(),
            wifi: DesktopWifiState::default(),
            serial: DesktopSerialState::default(),
            onboarding: WifiOnboardingState::default(),
            provisioning: WifiProvisioningState::default(),
        }
    }

    pub async fn initialize(&self) -> Result<(), String> {
        diagnostics::install_panic_hook();
        let logging =
            tokio::task::spawn_blocking(|| diagnostics::initialize(diagnostic_directory()?))
                .await
                .map_err(|error| error.to_string())
                .and_then(|result| result);
        if logging.is_ok() {
            diagnostics::record("INFO", "app.ready", json!({}));
        }
        // Wi-Fi 清理在日志目录不可用时也要执行。
        if let Err(error) = provisioning::cleanup_stale_profiles_once(&self.provisioning).await {
            diagnostics::event("ERROR", "app.network_cleanup.failed", &error);
        }
        logging
    }

    pub async fn shutdown(&self) -> Result<(), String> {
        let network = if self.provisioning.begin_exit_cleanup() {
            provisioning::restore_on_exit(&self.provisioning).await
        } else {
            Ok(())
        };
        if let Err(error) = &network {
            diagnostics::event("ERROR", "app.network_restore.failed", error);
        }
        // 恢复网络失败时也等待日志线程保存退出诊断。
        let logging = tokio::task::spawn_blocking(diagnostics::shutdown)
            .await
            .map_err(|error| error.to_string());
        network.and(logging)
    }

    /// 每次返回一批事件，在保持协议顺序的同时避免逐条唤醒界面。
    pub async fn events(&self) -> Vec<Event> {
        let mut receiver = self.events.lock().await;
        let mut events = Vec::new();
        let _ = tokio::time::timeout(Duration::from_secs(1), receiver.recv_many(&mut events, 128))
            .await;
        events
    }

    /// 按命令反序列化参数，透传配网的结构化错误。
    pub async fn invoke(&self, command: &str, mut args: Value) -> Result<Value, Value> {
        let app = || self.app.clone();
        let ble = || &self.ble;
        let wifi = || &self.wifi;
        let serial = || &self.serial;
        let onboarding = || &self.onboarding;
        let provisioning = || &self.provisioning;
        let diagnostic = arg(&mut args, "diagnosticContext")?;

        macro_rules! request {
            () => {
                arg(&mut args, "request")?
            };
        }
        macro_rules! asynchronous {
            ($function:path $(, $argument:expr)*) => {
                result($function($($argument),*).await)
            };
        }
        macro_rules! synchronous {
            ($function:path $(, $argument:expr)*) => {
                result($function($($argument),*))
            };
        }

        match command {
            "record_runtime_diagnostic" => {
                synchronous!(crate::record_runtime_diagnostic, request!())
            }
            "diagnostic_health" => serialize(crate::diagnostic_health()),
            "set_diagnostic_debug" => {
                synchronous!(crate::set_diagnostic_debug, arg(&mut args, "enabled")?)
            }
            "flush_diagnostics" => asynchronous!(crate::flush_diagnostics),
            "diagnostic_cache_bytes" => asynchronous!(crate::diagnostic_cache_bytes),
            "clear_diagnostic_cache" => asynchronous!(crate::clear_diagnostic_cache),
            "export_machine_logs" => synchronous!(
                export::export_machine_logs,
                |progress| self
                    .app
                    .emit("log-export-progress", progress)
                    .map_err(|error| error.to_string()),
                request!(),
                diagnostic
            ),
            "start_machine_log_export" => {
                synchronous!(export::start_machine_log_export, request!(), diagnostic)
            }
            "append_machine_log_export" => {
                synchronous!(export::append_machine_log_export, request!(), diagnostic)
            }
            "truncate_machine_log_export" => {
                synchronous!(export::truncate_machine_log_export, request!(), diagnostic)
            }
            "finish_machine_log_export" => {
                synchronous!(export::finish_machine_log_export, request!(), diagnostic)
            }
            "abort_machine_log_export" => {
                synchronous!(export::abort_machine_log_export, request!(), diagnostic)
            }
            "ble_scan" => asynchronous!(ble::ble_scan, app(), ble(), diagnostic),
            "ble_trusted_devices" => synchronous!(ble::ble_trusted_devices, diagnostic),
            "ble_connect" => asynchronous!(ble::ble_connect, app(), ble(), request!(), diagnostic),
            "ble_disconnect" => asynchronous!(ble::ble_disconnect, ble(), request!(), diagnostic),
            "ble_forget" => asynchronous!(ble::ble_forget, ble(), request!(), diagnostic),
            "ble_wifi_scan" => asynchronous!(ble::ble_wifi_scan, ble(), request!(), diagnostic),
            "ble_start_stream" => {
                asynchronous!(ble::ble_start_stream, ble(), request!(), diagnostic)
            }
            "ble_stop_stream" => asynchronous!(ble::ble_stop_stream, ble(), request!(), diagnostic),
            "ble_get_status" => asynchronous!(ble::ble_get_status, ble(), request!(), diagnostic),
            "ble_get_battery" => asynchronous!(ble::ble_get_battery, ble(), request!(), diagnostic),
            "ble_get_usage_time" => {
                asynchronous!(ble::ble_get_usage_time, ble(), request!(), diagnostic)
            }
            "ble_load_history" => {
                asynchronous!(ble::ble_load_history, ble(), request!(), diagnostic)
            }
            "ble_load_history_page" => {
                asynchronous!(ble::ble_load_history_page, ble(), request!(), diagnostic)
            }
            "ble_load_log_storage" => {
                asynchronous!(ble::ble_load_log_storage, ble(), request!(), diagnostic)
            }
            "wifi_connect" => {
                asynchronous!(wifi::wifi_connect, app(), wifi(), request!(), diagnostic)
            }
            "wifi_scan_lan" => asynchronous!(wifi::wifi_scan_lan, wifi(), diagnostic),
            "wifi_trusted_presence" => {
                asynchronous!(wifi::wifi_trusted_presence, wifi(), diagnostic)
            }
            "wifi_connect_trusted" => asynchronous!(
                wifi::wifi_connect_trusted,
                app(),
                wifi(),
                request!(),
                diagnostic
            ),
            "wifi_disconnect" => {
                asynchronous!(wifi::wifi_disconnect, app(), wifi(), request!(), diagnostic)
            }
            "wifi_start_stream" => {
                asynchronous!(wifi::wifi_start_stream, wifi(), request!(), diagnostic)
            }
            "wifi_stop_stream" => {
                asynchronous!(wifi::wifi_stop_stream, wifi(), request!(), diagnostic)
            }
            "wifi_get_status" => {
                asynchronous!(wifi::wifi_get_status, wifi(), request!(), diagnostic)
            }
            "wifi_get_battery" => {
                asynchronous!(wifi::wifi_get_battery, wifi(), request!(), diagnostic)
            }
            "wifi_get_usage_time" => {
                asynchronous!(wifi::wifi_get_usage_time, wifi(), request!(), diagnostic)
            }
            "wifi_load_history" => {
                asynchronous!(wifi::wifi_load_history, wifi(), request!(), diagnostic)
            }
            "wifi_load_history_page" => {
                asynchronous!(wifi::wifi_load_history_page, wifi(), request!(), diagnostic)
            }
            "wireless_read_history_list_batch" => {
                asynchronous!(history_export::read_list, ble(), wifi(), request!(), diagnostic)
            }
            "wireless_open_history_export" => {
                asynchronous!(history_export::open, ble(), wifi(), request!(), diagnostic)
            }
            "wireless_read_history_export" => asynchronous!(
                history_export::read,
                app(),
                ble(),
                wifi(),
                request!(),
                diagnostic
            ),
            "wireless_close_history_export" => {
                asynchronous!(history_export::close, ble(), wifi(), request!(), diagnostic)
            }
            "wifi_load_log_storage" => {
                asynchronous!(wifi::wifi_load_log_storage, wifi(), request!(), diagnostic)
            }
            "wifi_trusted_devices" => synchronous!(trust::wifi::list, diagnostic),
            "wifi_trust_device" => asynchronous!(trust::wifi::remember, request!(), diagnostic),
            "wifi_forget_trusted_device" => {
                asynchronous!(trust::wifi::forget, request!(), diagnostic)
            }
            "current_wifi_network" => asynchronous!(host::wifi::current_wifi_network),
            "host_link_capabilities" => serialize(capabilities::host_link_capabilities().await),
            "wifi_onboarding_capabilities" => asynchronous!(
                onboarding::wifi_onboarding_capabilities,
                request!(),
                diagnostic
            ),
            "wifi_onboarding_softap_scan" => asynchronous!(
                softap::onboarding::wifi_onboarding_softap_scan,
                onboarding(),
                request!(),
                diagnostic
            ),
            "wifi_onboarding_start" => asynchronous!(
                onboarding::wifi_onboarding_start,
                onboarding(),
                provisioning(),
                ble(),
                request!(),
                None,
                diagnostic
            ),
            #[cfg(any(target_os = "ios", target_os = "android"))]
            "wifi_onboarding_forget_saved_password" => {
                let ssid: String = arg(&mut args, "ssid")?;
                result(trust::credentials::onboarding::forget(&ssid).await)
            }
            #[cfg(any(target_os = "ios", target_os = "android"))]
            "mobile_wifi_onboarding_start" => asynchronous!(
                onboarding::wifi_onboarding_start,
                onboarding(),
                provisioning(),
                ble(),
                request!(),
                Some(arg(&mut args, "mobileInput")?),
                diagnostic
            ),
            "wifi_onboarding_finalize" => synchronous!(
                onboarding::wifi_onboarding_finalize,
                onboarding(),
                request!(),
                diagnostic
            ),
            "wifi_onboarding_restore_network" => asynchronous!(
                onboarding::wifi_onboarding_restore_network,
                onboarding(),
                provisioning(),
                request!(),
                diagnostic
            ),
            "wifi_onboarding_cancel" => asynchronous!(
                onboarding::wifi_onboarding_cancel,
                app(),
                onboarding(),
                provisioning(),
                ble(),
                wifi(),
                request!(),
                diagnostic
            ),
            "serial_ports" => asynchronous!(serial::serial_ports, diagnostic),
            "serial_connect" => asynchronous!(
                serial::serial_connect,
                app(),
                serial(),
                request!(),
                diagnostic
            ),
            "serial_disconnect" => asynchronous!(
                serial::serial_disconnect,
                serial(),
                arg(&mut args, "id")?,
                diagnostic
            ),
            "serial_load_history_page" => asynchronous!(
                serial::serial_load_history_page,
                serial(),
                request!(),
                diagnostic
            ),
            "serial_load_log_storage" => asynchronous!(
                serial::serial_load_log_storage,
                serial(),
                arg(&mut args, "id")?,
                diagnostic
            ),
            _ => Err(json!("Unknown SmartLink command")),
        }
    }
}

impl Default for Client {
    fn default() -> Self {
        Self::new()
    }
}

pub fn diagnostic_directory() -> Result<PathBuf, String> {
    let app_id = "com.tsydmed.smartlink";
    // 沿用旧桌面端各平台的日志位置，升级后仍能查看和清理历史日志。
    let directory = if cfg!(target_os = "macos") {
        dirs::home_dir().map(|path| path.join("Library/Logs").join(app_id))
    } else {
        dirs::data_local_dir().map(|path| path.join(app_id).join("logs"))
    };
    directory.ok_or_else(|| "系统未提供诊断日志目录".into())
}

fn arg<T: DeserializeOwned>(args: &mut Value, name: &str) -> Result<T, Value> {
    let value = args
        .get_mut(name)
        .map(std::mem::take)
        .unwrap_or(Value::Null);
    serde_json::from_value(value).map_err(|_| json!(format!("Invalid argument: {name}")))
}

fn serialize(value: impl Serialize) -> Result<Value, Value> {
    serde_json::to_value(value).map_err(|_| json!("Unable to serialize a SmartLink response"))
}

fn result(response: Result<impl Serialize, impl Serialize>) -> Result<Value, Value> {
    match response {
        Ok(value) => serialize(value),
        Err(error) => Err(serialize(error).unwrap_or_else(|error| error)),
    }
}
