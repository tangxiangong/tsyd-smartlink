//! 管理蓝牙设备列表、各设备会话及桌面命令入口。

use smartlink_storage::{diagnostics, trust};
mod discovery;
mod history;
mod pairing;
mod provisioning;
mod session;
mod telemetry;
mod transport;

#[cfg(test)]
mod tests {
    //! 验证蓝牙传输与会话、配网模块共用的时间和帧长度约束。

    use std::time::Duration;

    use smartlink_protocol::cpr::{CprFrame, FrameType};

    use super::provisioning::WIFI_CREDENTIAL_CHUNK_LEN;
    use super::session::DEVICE_FRAME_HEALTH_CHECK_INTERVAL;
    use super::transport::{
        BLE_TRANSPARENT_WRITE_MAX_LEN, LOG_QUERY_RETRIES, LOG_QUERY_TIMEOUT, RESPONSE_TIMEOUT,
        encode_ble_write,
    };

    /// 固件 `WDG_LOG_QUERY_GRACE_MS = 3000`：日志查询走 Task_Log 委托并访问日志存储，
    /// 允许跑到 3 s。客户端超时必须比它长，否则设备还在正常应答就被判成读取失败。
    #[test]
    fn log_queries_outlast_the_firmware_watchdog_grace() {
        const FIRMWARE_LOG_QUERY_GRACE: Duration = Duration::from_secs(3);
        const LOG_QUERY_RETRY_WINDOW: Duration =
            Duration::from_secs(LOG_QUERY_TIMEOUT.as_secs() * (LOG_QUERY_RETRIES as u64 + 1));

        assert!(LOG_QUERY_TIMEOUT > FIRMWARE_LOG_QUERY_GRACE);
        assert!(RESPONSE_TIMEOUT < LOG_QUERY_TIMEOUT);
        assert!(DEVICE_FRAME_HEALTH_CHECK_INTERVAL > LOG_QUERY_RETRY_WINDOW);
    }

    #[test]
    fn wifi_credential_chunk_fits_one_ble_transparent_write() {
        let payload = [0; WIFI_CREDENTIAL_CHUNK_LEN + 1];
        let frame = CprFrame::new(FrameType::WifiProvisionChunk, 1, &payload).unwrap();

        let encoded = encode_ble_write(&frame.to_device_frame()).unwrap();

        assert_eq!(encoded.len(), BLE_TRANSPARENT_WRITE_MAX_LEN);
    }
}

use std::{
    collections::HashMap,
    sync::{Arc, atomic::AtomicU64},
};

use btleplug::{
    api::{Characteristic, WriteType},
    platform::{Adapter, Manager, Peripheral},
};
use serde::Deserialize;
use tokio::sync::{Mutex, broadcast};

use crate::desktop::host::EventSink;
use smartlink_protocol::cpr::{FrameType, UsageTimeDetails};
use smartlink_protocol::device::DeviceFrame;

use self::{
    discovery::BleDeviceDto,
    history::{
        BleHistoryPageRequest, BleHistoryRequest, HistoricalLogDto, HistoryPageDto, LogStorageDto,
    },
    provisioning::BleWifiNetworkDto,
    session::{BleConnectRequest, BleConnectedDto},
    telemetry::{BleBatteryDetails, BleStatusEvent},
};

/// btleplug 的 Android 后端要求宿主打包其 Java 类并在 JNI_OnLoad 中初始化，NSH 宿主不提供这两项；
/// 未初始化时创建管理器会直接 panic，因此在 Android 上明确返回不可用。
pub(crate) async fn new_manager() -> Result<Manager, String> {
    #[cfg(target_os = "android")]
    return Err("当前平台暂不支持蓝牙连接".into());
    #[cfg(not(target_os = "android"))]
    Manager::new()
        .await
        .map_err(|error| format!("无法初始化蓝牙管理器：{error}"))
}

struct DesktopBleSession {
    inner: Arc<Mutex<DesktopBleInner>>,
    lifecycle: Mutex<()>,
    responses: broadcast::Sender<DeviceFrame>,
    history_request_id: AtomicU64,
}

struct DesktopBleInner {
    manager: Option<Manager>,
    adapter: Option<Adapter>,
    peripheral: Option<Peripheral>,
    peripheral_id: Option<String>,
    notify_characteristic: Option<Characteristic>,
    rx_characteristic: Option<Characteristic>,
    rx_write_type: Option<WriteType>,
    notify_task: Option<crate::desktop::host::async_runtime::JoinHandle<()>>,
    next_seq: u8,
    profile_id: u16,
    generation: u64,
    app: Option<EventSink>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BleSessionRequest {
    pub peripheral_id: String,
}

pub struct DesktopBleState {
    scanner: DesktopBleSession,
    sessions: Mutex<HashMap<String, Arc<DesktopBleSession>>>,
}

impl Default for DesktopBleState {
    fn default() -> Self {
        Self {
            scanner: DesktopBleSession::default(),
            sessions: Mutex::new(HashMap::new()),
        }
    }
}

impl DesktopBleState {
    async fn scan(&self, app: EventSink) -> Result<Vec<BleDeviceDto>, String> {
        self.scanner.scan(app).await
    }

    async fn connect(
        &self,
        app: EventSink,
        request: BleConnectRequest,
    ) -> Result<BleConnectedDto, String> {
        let peripheral_id = request.peripheral_id.clone();
        let previous = self.sessions.lock().await.get(&peripheral_id).cloned();
        if let Some(previous) = previous {
            previous.disconnect().await?;
            let mut sessions = self.sessions.lock().await;
            if sessions
                .get(&peripheral_id)
                .is_some_and(|current| Arc::ptr_eq(current, &previous))
            {
                sessions.remove(&peripheral_id);
            }
        }

        let session = Arc::new(DesktopBleSession::default());
        let connected = session.connect(app, request).await?;
        self.sessions.lock().await.insert(peripheral_id, session);
        Ok(connected)
    }

    pub(crate) async fn disconnect(&self, peripheral_id: &str) -> Result<(), String> {
        let session = self.sessions.lock().await.get(peripheral_id).cloned();
        if let Some(session) = session {
            session.disconnect().await?;
            let mut sessions = self.sessions.lock().await;
            if sessions
                .get(peripheral_id)
                .is_some_and(|current| Arc::ptr_eq(current, &session))
            {
                sessions.remove(peripheral_id);
            }
        }
        Ok(())
    }

    async fn write_command(
        &self,
        peripheral_id: &str,
        frame_type: FrameType,
    ) -> Result<(), String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(peripheral_id)
            .cloned()
            .ok_or_else(|| "蓝牙设备会话不存在".to_string())?;
        session.write_command(frame_type).await
    }

    async fn get_status(&self, peripheral_id: &str) -> Result<Option<BleStatusEvent>, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(peripheral_id)
            .cloned()
            .ok_or_else(|| "蓝牙设备会话不存在".to_string())?;
        session.get_status(peripheral_id).await
    }

    async fn get_battery(&self, peripheral_id: &str) -> Result<BleBatteryDetails, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(peripheral_id)
            .cloned()
            .ok_or_else(|| "蓝牙设备会话不存在".to_string())?;
        session.get_battery(peripheral_id).await
    }

    async fn get_usage_time(&self, peripheral_id: &str) -> Result<UsageTimeDetails, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(peripheral_id)
            .cloned()
            .ok_or_else(|| "设备会话不存在".to_string())?;
        session.get_usage_time().await
    }

    async fn load_history(
        &self,
        peripheral_id: &str,
        limit: usize,
    ) -> Result<Vec<HistoricalLogDto>, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(peripheral_id)
            .cloned()
            .ok_or_else(|| "蓝牙设备会话不存在".to_string())?;
        session.load_history(limit).await
    }

    async fn load_history_page(
        &self,
        request: BleHistoryPageRequest,
    ) -> Result<HistoryPageDto, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(&request.peripheral_id)
            .cloned()
            .ok_or_else(|| "蓝牙设备未连接".to_string())?;
        session.begin_history_request(request.request_id);
        session.load_history_page(request).await
    }

    async fn load_log_storage(&self, peripheral_id: &str) -> Result<LogStorageDto, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(peripheral_id)
            .cloned()
            .ok_or_else(|| "蓝牙设备会话不存在".to_string())?;
        session.load_log_storage().await
    }
}

pub async fn ble_scan(
    app: EventSink,
    state: &DesktopBleState,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<Vec<BleDeviceDto>, String> {
    diagnostics::operation("ble_scan", diagnostic_context, false, async {
        state.scan(app).await
    })
    .await
}

pub fn ble_trusted_devices(
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<Vec<trust::bluetooth::Record>, String> {
    diagnostics::operation_sync("ble_trusted_devices", diagnostic_context, true, || {
        trust::bluetooth::Store::in_app_data()?.list_trusted()
    })
}

pub async fn ble_connect(
    app: EventSink,
    state: &DesktopBleState,
    request: BleConnectRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<BleConnectedDto, String> {
    diagnostics::operation("ble_connect", diagnostic_context, false, async {
        state.connect(app, request).await
    })
    .await
}

pub async fn ble_disconnect(
    state: &DesktopBleState,
    request: BleSessionRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<(), String> {
    diagnostics::operation("ble_disconnect", diagnostic_context, false, async {
        state.disconnect(&request.peripheral_id).await
    })
    .await
}

pub async fn ble_forget(
    state: &DesktopBleState,
    request: BleSessionRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<(), String> {
    diagnostics::operation("ble_forget", diagnostic_context, false, async {
        let mut errors = Vec::new();

        if let Err(error) = state.disconnect(&request.peripheral_id).await {
            errors.push(error);
        }
        match trust::bluetooth::Store::in_app_data() {
            Ok(store) => {
                if let Err(error) = store.remove(&request.peripheral_id) {
                    errors.push(error);
                }
            }
            Err(error) => errors.push(error),
        }
        if let Err(error) =
            trust::credentials::bluetooth::delete_pairing_pin(&request.peripheral_id).await
        {
            errors.push(error);
        }

        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors.join("；"))
        }
    })
    .await
}

pub async fn ble_wifi_scan(
    state: &DesktopBleState,
    request: BleSessionRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<Vec<BleWifiNetworkDto>, String> {
    diagnostics::operation("ble_wifi_scan", diagnostic_context, false, async {
        state.wifi_scan(&request.peripheral_id).await
    })
    .await
}

pub async fn ble_start_stream(
    state: &DesktopBleState,
    request: BleSessionRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<(), String> {
    diagnostics::operation("ble_start_stream", diagnostic_context, false, async {
        state
            .write_command(
                &request.peripheral_id,
                smartlink_protocol::cpr::FrameType::StartStream,
            )
            .await
    })
    .await
}

pub async fn ble_get_status(
    state: &DesktopBleState,
    request: BleSessionRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<Option<BleStatusEvent>, String> {
    diagnostics::operation("ble_get_status", diagnostic_context, true, async {
        state.get_status(&request.peripheral_id).await
    })
    .await
}

pub async fn ble_get_battery(
    state: &DesktopBleState,
    request: BleSessionRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<BleBatteryDetails, String> {
    diagnostics::operation("ble_get_battery", diagnostic_context, true, async {
        state.get_battery(&request.peripheral_id).await
    })
    .await
}

pub async fn ble_get_usage_time(
    state: &DesktopBleState,
    request: BleSessionRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<UsageTimeDetails, String> {
    diagnostics::operation("ble_get_usage_time", diagnostic_context, true, async {
        state.get_usage_time(&request.peripheral_id).await
    })
    .await
}

pub async fn ble_load_history(
    state: &DesktopBleState,
    request: BleHistoryRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<Vec<HistoricalLogDto>, String> {
    diagnostics::operation("ble_load_history", diagnostic_context, false, async {
        state
            .load_history(&request.peripheral_id, request.limit)
            .await
    })
    .await
}

pub async fn ble_load_history_page(
    state: &DesktopBleState,
    request: BleHistoryPageRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<HistoryPageDto, String> {
    diagnostics::operation("ble_load_history_page", diagnostic_context, true, async {
        state.load_history_page(request).await
    })
    .await
}

pub async fn ble_load_log_storage(
    state: &DesktopBleState,
    request: BleSessionRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<LogStorageDto, String> {
    diagnostics::operation("ble_load_log_storage", diagnostic_context, true, async {
        state.load_log_storage(&request.peripheral_id).await
    })
    .await
}

pub async fn ble_stop_stream(
    state: &DesktopBleState,
    request: BleSessionRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<(), String> {
    diagnostics::operation("ble_stop_stream", diagnostic_context, false, async {
        state
            .write_command(
                &request.peripheral_id,
                smartlink_protocol::cpr::FrameType::StopStream,
            )
            .await
    })
    .await
}
