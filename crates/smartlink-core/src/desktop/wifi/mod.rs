//! 管理桌面端 Wi-Fi 会话及客户端命令。扫描、探测和连接共用生命周期锁，
//! 避免同一个设备的单客户端 TCP 通道被本应用的其它操作占用。

use smartlink_storage::{diagnostics, trust};
mod discovery;
mod history;
#[cfg(test)]
mod history_export_tests;
mod session;
mod telemetry;

pub use discovery::{wifi_scan_lan, wifi_trusted_presence};
pub use history::{
    HistoricalLogDto, HistoryPageDto, LogStorageDto, WifiHistoryPageRequest, WifiHistoryRequest,
};
pub(crate) use history::{
    HistoryCursorDto, HistoryFiltersDto, historical_log, history_matches, log_storage_dto,
    validate_history_filters,
};
pub use telemetry::{TelemetryBatteryDetails, TelemetryStatusEvent};

use std::{collections::HashMap, sync::Arc};

use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use zeroize::Zeroize;

use crate::desktop::host::EventSink;
use smartlink_protocol::{common::FrameType, devices::cpr::UsageTimeDetails};

use discovery::{discover_trusted_device, trusted_identity_matches};
pub(super) use session::DesktopWifiSession;
use session::REQUEST_SEQ_MIN;
use telemetry::emit_connection_state;

const PAIRING_PIN_LEN: usize = 6;
const PAIRING_PIN_REQUIRED_PREFIX: &str = "PAIRING_PIN_REQUIRED:";

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiConnectRequest {
    host: String,
    port: u16,
    pairing_pin: Option<String>,
    #[serde(default)]
    profile_id: Option<u16>,
}

impl Drop for WifiConnectRequest {
    fn drop(&mut self) {
        if let Some(pairing_pin) = self.pairing_pin.as_mut() {
            pairing_pin.zeroize();
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiConnectedDto {
    /// 握手识别的连接实例，复用同一 TCP 流时保留。
    connection_id: String,
    endpoint: String,
    protocol_version: String,
    profile_id: u16,
    firmware: String,
    product_number: Option<String>,
    model: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanWifiDeviceDto {
    device_id: String,
    advertised_name: String,
    endpoint: String,
    product_number: Option<String>,
    firmware: String,
    profile_id: u16,
    trusted: bool,
    alias: Option<String>,
    model: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiSessionRequest {
    endpoint: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiTrustedConnectRequest {
    device_id: String,
}

pub struct DesktopWifiState {
    sessions: Mutex<HashMap<String, (WifiConnectedDto, Arc<DesktopWifiSession>)>>,
    lifecycle: Mutex<()>,
}

impl Default for DesktopWifiState {
    fn default() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            lifecycle: Mutex::new(()),
        }
    }
}

impl DesktopWifiState {
    /// 查找 `endpoint` 对应的导出会话，连接不可用时返回错误。
    pub(super) async fn export_session(
        &self,
        endpoint: &str,
    ) -> Result<Arc<DesktopWifiSession>, String> {
        self.sessions
            .lock()
            .await
            .get(endpoint)
            .map(|(_, session)| session.clone())
            .ok_or_else(|| "WiFi 设备未连接".to_string())
    }

    async fn active_devices(&self) -> HashMap<String, WifiConnectedDto> {
        let sessions: Vec<_> = self
            .sessions
            .lock()
            .await
            .iter()
            .map(|(endpoint, session)| (endpoint.clone(), session.clone()))
            .collect();
        let mut active = HashMap::new();
        let mut stale = Vec::new();
        for (endpoint, (device, session)) in sessions {
            if session.is_connected().await {
                active.insert(endpoint, device);
            } else {
                stale.push((endpoint, session));
            }
        }
        if !stale.is_empty() {
            let mut sessions = self.sessions.lock().await;
            for (endpoint, stale_session) in stale {
                if sessions
                    .get(&endpoint)
                    .is_some_and(|(_, current)| Arc::ptr_eq(current, &stale_session))
                {
                    sessions.remove(&endpoint);
                }
            }
        }
        active
    }

    async fn connect(
        &self,
        app: EventSink,
        request: WifiConnectRequest,
    ) -> Result<WifiConnectedDto, String> {
        let _lifecycle = self.lifecycle.lock().await;
        let endpoint = endpoint(&request)?;
        let pairing_pin = request
            .pairing_pin
            .as_deref()
            .filter(|pin| !pin.is_empty())
            .ok_or_else(|| pairing_pin_required("首次连接需要输入设备 PIN"))?;
        validate_pairing_pin(pairing_pin)?;
        let previous = self
            .sessions
            .lock()
            .await
            .get(&endpoint)
            .map(|(device, session)| (app.for_connection(&device.connection_id), session.clone()));
        if let Some((app, previous)) = previous {
            previous.disconnect(app).await?;
            let mut sessions = self.sessions.lock().await;
            if sessions
                .get(&endpoint)
                .is_some_and(|(_, current)| Arc::ptr_eq(current, &previous))
            {
                sessions.remove(&endpoint);
            }
        }

        let session = Arc::new(DesktopWifiSession::default());
        let connected = match session.connect(app, request).await {
            Ok(connected) => connected,
            Err(error) => {
                // 握手成功才登记会话，失败时在这里关闭未登记的读取任务和 socket。
                let _ = session.disconnect_inner().await;
                return Err(error);
            }
        };
        self.sessions
            .lock()
            .await
            .insert(endpoint, (connected.clone(), session));
        Ok(connected)
    }

    async fn connect_trusted(
        &self,
        app: EventSink,
        request: WifiTrustedConnectRequest,
    ) -> Result<WifiConnectedDto, String> {
        let _lifecycle = self.lifecycle.lock().await;
        let (record, pairing_pin) =
            trust::wifi::trusted_record_and_pin(request.device_id.trim()).await?;
        validate_pairing_pin(pairing_pin.as_str()).map_err(pairing_pin_required)?;
        let active = self.active_devices().await;
        if record.product_number.is_some()
            && let Some(device) = active
                .values()
                .find(|device| trusted_identity_matches(&record, device))
        {
            return Ok(device.clone());
        }
        let saved_endpoint_is_free = !active.contains_key(&record.endpoint);
        if !saved_endpoint_is_free && record.product_number.is_none() {
            return Err("无编号设备的地址已有活动连接，无法确认设备身份".into());
        }
        if saved_endpoint_is_free {
            emit_connection_state(&app, "connecting", Some(&record.endpoint), None)?;
        }
        diagnostics::event(
            "INFO",
            "telemetry.trusted.reconnect.started",
            &format!(
                "device_id={} saved_endpoint={}",
                record.device_id, record.endpoint
            ),
        );

        let (endpoint, stream, connected) =
            match discover_trusted_device(&record, pairing_pin.as_str(), &active).await {
                Ok(discovered) => discovered,
                Err(error) => {
                    diagnostics::event(
                        "ERROR",
                        "telemetry.trusted.reconnect.failed",
                        &format!("device_id={} reason={error:?}", record.device_id),
                    );
                    let error = if error.starts_with("WIFI_PAIRING_INVALID:") {
                        let _ = trust::credentials::wifi::invalidate_pairing_pin(
                            &record.device_id,
                            pairing_pin.as_str(),
                        )
                        .await;
                        pairing_pin_required("保存的 WiFi PIN 已失效，请重新输入")
                    } else if error.starts_with("WIFI_PAIRING_LOCKED:") {
                        "WiFi 配对失败次数过多，请 30 秒后重试".to_string()
                    } else {
                        error
                    };
                    if saved_endpoint_is_free {
                        let _ = emit_connection_state(
                            &app,
                            "error",
                            Some(&record.endpoint),
                            Some(&error),
                        );
                    }
                    return Err(error);
                }
            };

        let session = Arc::new(DesktopWifiSession::default());
        if let Err(error) = session
            .adopt_connected_stream(
                app.for_connection(&connected.connection_id),
                endpoint.clone(),
                stream,
                REQUEST_SEQ_MIN + 2,
                connected.profile_id,
            )
            .await
        {
            let _ = session.disconnect_inner().await;
            return Err(error);
        }
        self.sessions
            .lock()
            .await
            .insert(endpoint.clone(), (connected.clone(), session));
        diagnostics::event(
            "INFO",
            "telemetry.trusted.reconnect.succeeded",
            &format!("device_id={} endpoint={endpoint}", record.device_id),
        );
        Ok(connected)
    }

    pub(crate) async fn disconnect(&self, app: EventSink, endpoint: &str) -> Result<(), String> {
        let _lifecycle = self.lifecycle.lock().await;
        let session = self
            .sessions
            .lock()
            .await
            .get(endpoint)
            .map(|(device, session)| (app.for_connection(&device.connection_id), session.clone()));
        if let Some((app, session)) = session {
            let result = session.disconnect(app).await;
            let mut sessions = self.sessions.lock().await;
            if sessions
                .get(endpoint)
                .is_some_and(|(_, current)| Arc::ptr_eq(current, &session))
            {
                sessions.remove(endpoint);
            }
            result?;
        }
        Ok(())
    }

    async fn write_command(&self, endpoint: &str, frame_type: FrameType) -> Result<(), String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(endpoint)
            .map(|(_, session)| session.clone())
            .ok_or_else(|| "WiFi 设备会话不存在".to_string())?;
        session.write_command(frame_type).await
    }

    async fn get_status(&self, endpoint: &str) -> Result<Option<TelemetryStatusEvent>, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(endpoint)
            .map(|(_, session)| session.clone())
            .ok_or_else(|| "WiFi 设备会话不存在".to_string())?;
        session.get_status(endpoint).await
    }

    async fn get_battery(&self, endpoint: &str) -> Result<TelemetryBatteryDetails, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(endpoint)
            .map(|(_, session)| session.clone())
            .ok_or_else(|| "WiFi 设备会话不存在".to_string())?;
        session.get_battery().await
    }

    async fn get_usage_time(&self, endpoint: &str) -> Result<UsageTimeDetails, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(endpoint)
            .map(|(_, session)| session.clone())
            .ok_or_else(|| "设备会话不存在".to_string())?;
        session.get_usage_time().await
    }

    async fn load_history(
        &self,
        endpoint: &str,
        limit: usize,
    ) -> Result<Vec<HistoricalLogDto>, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(endpoint)
            .map(|(_, session)| session.clone())
            .ok_or_else(|| "WiFi 设备会话不存在".to_string())?;
        session.load_history(limit).await
    }

    async fn load_history_page(
        &self,
        request: WifiHistoryPageRequest,
    ) -> Result<HistoryPageDto, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(&request.endpoint)
            .map(|(_, session)| session.clone())
            .ok_or_else(|| "WiFi 设备未连接".to_string())?;
        session.begin_history_request(request.request_id);
        session.load_history_page(request).await
    }

    async fn load_log_storage(&self, endpoint: &str) -> Result<LogStorageDto, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(endpoint)
            .map(|(_, session)| session.clone())
            .ok_or_else(|| "WiFi 设备会话不存在".to_string())?;
        session.load_log_storage().await
    }
}

pub async fn wifi_connect(
    app: EventSink,
    state: &DesktopWifiState,
    request: WifiConnectRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<WifiConnectedDto, String> {
    diagnostics::operation("wifi_connect", diagnostic_context, false, async {
        state.connect(app, request).await
    })
    .await
}

pub async fn wifi_connect_trusted(
    app: EventSink,
    state: &DesktopWifiState,
    request: WifiTrustedConnectRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<WifiConnectedDto, String> {
    diagnostics::operation("wifi_connect_trusted", diagnostic_context, false, async {
        state.connect_trusted(app, request).await
    })
    .await
}

pub async fn wifi_disconnect(
    app: EventSink,
    state: &DesktopWifiState,
    request: WifiSessionRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<(), String> {
    diagnostics::operation("wifi_disconnect", diagnostic_context, false, async {
        state.disconnect(app, &request.endpoint).await
    })
    .await
}

pub async fn wifi_start_stream(
    state: &DesktopWifiState,
    request: WifiSessionRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<(), String> {
    diagnostics::operation("wifi_start_stream", diagnostic_context, false, async {
        state
            .write_command(&request.endpoint, FrameType::StartStream)
            .await
    })
    .await
}

pub async fn wifi_get_status(
    state: &DesktopWifiState,
    request: WifiSessionRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<Option<TelemetryStatusEvent>, String> {
    diagnostics::operation("wifi_get_status", diagnostic_context, true, async {
        state.get_status(&request.endpoint).await
    })
    .await
}

pub async fn wifi_get_battery(
    state: &DesktopWifiState,
    request: WifiSessionRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<TelemetryBatteryDetails, String> {
    diagnostics::operation("wifi_get_battery", diagnostic_context, true, async {
        state.get_battery(&request.endpoint).await
    })
    .await
}

pub async fn wifi_get_usage_time(
    state: &DesktopWifiState,
    request: WifiSessionRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<UsageTimeDetails, String> {
    diagnostics::operation("wifi_get_usage_time", diagnostic_context, true, async {
        state.get_usage_time(&request.endpoint).await
    })
    .await
}

pub async fn wifi_load_history(
    state: &DesktopWifiState,
    request: WifiHistoryRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<Vec<HistoricalLogDto>, String> {
    diagnostics::operation("wifi_load_history", diagnostic_context, false, async {
        state.load_history(&request.endpoint, request.limit).await
    })
    .await
}

pub async fn wifi_load_history_page(
    state: &DesktopWifiState,
    request: WifiHistoryPageRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<HistoryPageDto, String> {
    diagnostics::operation("wifi_load_history_page", diagnostic_context, true, async {
        state.load_history_page(request).await
    })
    .await
}

pub async fn wifi_load_log_storage(
    state: &DesktopWifiState,
    request: WifiSessionRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<LogStorageDto, String> {
    diagnostics::operation("wifi_load_log_storage", diagnostic_context, true, async {
        state.load_log_storage(&request.endpoint).await
    })
    .await
}

pub async fn wifi_stop_stream(
    state: &DesktopWifiState,
    request: WifiSessionRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<(), String> {
    diagnostics::operation("wifi_stop_stream", diagnostic_context, false, async {
        state
            .write_command(&request.endpoint, FrameType::StopStream)
            .await
    })
    .await
}

fn endpoint(request: &WifiConnectRequest) -> Result<String, String> {
    let host = request.host.trim();
    if host.is_empty() {
        return Err("请输入 WiFi 设备 IP".to_string());
    }
    if request.port == 0 {
        return Err("WiFi 端口无效".to_string());
    }
    Ok(format!("{host}:{}", request.port))
}

pub(crate) fn validate_pairing_pin(pairing_pin: &str) -> Result<(), String> {
    if pairing_pin.len() == PAIRING_PIN_LEN && pairing_pin.bytes().all(|byte| byte.is_ascii_digit())
    {
        Ok(())
    } else {
        Err("WiFi 密码错误".to_string())
    }
}

fn pairing_pin_required(message: impl AsRef<str>) -> String {
    format!("{PAIRING_PIN_REQUIRED_PREFIX}{}", message.as_ref())
}
