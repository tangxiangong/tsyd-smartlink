//! 管理单台设备的物理链路、认证、通知恢复和断开确认。

use smartlink_protocol::devices::profile_id_for_device_name;
use smartlink_storage::{diagnostics, trust};
use std::{
    sync::{Arc, atomic::AtomicU64},
    time::Duration,
};

use btleplug::{api::Peripheral as _, platform::Peripheral};
use futures::StreamExt;
use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, broadcast};
use tokio::time::{Instant, sleep, timeout};

use smartlink_protocol::common::device::{DeviceFrameEvent, DeviceFrameStreamDecoder};
use smartlink_protocol::common::{CPR_PROFILE_ID, FrameType, HelloAckPayload, ProductFrame};

use super::discovery::discover_transparent_characteristics;
use super::pairing::{
    PairingPinSource, may_reuse_stored_trust, pairing_pin_required, resolve_pairing_pin,
};
use super::telemetry::emit_decoded_frame;
use super::{DesktopBleInner, DesktopBleSession, EventSink};

const LINK_CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
const LINK_DISCONNECT_TIMEOUT: Duration = Duration::from_secs(2);
const LINK_DISCONNECT_SETTLE_DELAY: Duration = Duration::from_millis(300);
const LINK_DISCONNECT_POLL_INTERVAL: Duration = Duration::from_millis(50);
const SERVICE_DISCOVERY_TIMEOUT: Duration = Duration::from_secs(8);
const NOTIFICATION_SETUP_TIMEOUT: Duration = Duration::from_secs(8);
/// 静默时只按这个周期向 CoreBluetooth 查询物理连接状态；静默本身不是断链证据。
/// 周期仍覆盖一次日志查询重试窗口，避免查询尚未完成就产生无意义的健康探测。
pub(super) const DEVICE_FRAME_HEALTH_CHECK_INTERVAL: Duration = Duration::from_secs(12);
const ONBOARDING_NOTIFICATION_IDLE_TIMEOUT: Duration = Duration::from_secs(120);

const RESPONSE_CHANNEL_CAPACITY: usize = 32;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BleConnectRequest {
    pub peripheral_id: String,
    pub alias: String,
    pub advertised_name: String,
    pub last_connected_at: String,
    #[serde(default)]
    pub pairing_pin: Option<String>,
    /// 允许读取或写入蓝牙可信记录。一次性连接直接使用用户提供的配对码。
    #[serde(default)]
    pub remember_trust: bool,
    /// 标记常驻遥测会话。Wi-Fi 配网的临时控制链路采用独立的通知等待时限。
    #[serde(default = "true_default")]
    pub telemetry_session: bool,
}

fn true_default() -> bool {
    true
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BleConnectedDto {
    /// 当前连接实例的标识，仅用于宿主内的事件归属。
    pub connection_id: String,
    pub peripheral_id: String,
    pub alias: String,
    pub advertised_name: String,
    pub protocol_version: String,
    pub profile_id: u16,
    pub firmware: String,
    pub product_number: Option<String>,
    pub model: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BleConnectionStateEvent {
    /// 产生状态变化的物理连接，发现阶段尚无标识。
    connection_id: Option<String>,
    state: &'static str,
    peripheral_id: Option<String>,
    message: Option<String>,
    reason: Option<&'static str>,
}

impl Default for DesktopBleSession {
    fn default() -> Self {
        let (responses, _) = broadcast::channel(RESPONSE_CHANNEL_CAPACITY);
        Self {
            inner: Arc::new(Mutex::new(DesktopBleInner {
                manager: None,
                adapter: None,
                peripheral: None,
                peripheral_id: None,
                notify_characteristic: None,
                rx_characteristic: None,
                rx_write_type: None,
                notify_task: None,
                next_seq: 1,
                profile_id: CPR_PROFILE_ID,
                generation: 1,
                app: None,
            })),
            lifecycle: Mutex::new(()),
            responses,
            history_request_id: AtomicU64::new(0),
            write_gate: Arc::new(Mutex::new(())),
            export_inbox: Default::default(),
        }
    }
}

impl DesktopBleSession {
    pub(super) async fn connect(
        &self,
        app: EventSink,
        request: BleConnectRequest,
    ) -> Result<BleConnectedDto, String> {
        let connection_id = uuid::Uuid::new_v4().to_string();
        let app = app.for_connection(&connection_id);
        let _operation = self.lifecycle.lock().await;
        let trusted_store = trust::bluetooth::Store::in_app_data()?;
        let trusted_devices = trusted_store.load()?.devices;
        let is_trusted = may_reuse_stored_trust(&request, &trusted_devices);
        let (pairing_pin, pairing_pin_source) = resolve_pairing_pin(&request, is_trusted).await?;
        self.disconnect_inner().await?;
        self.remember_app(app.clone()).await;

        emit_connection_state(
            &app,
            "connecting",
            Some(&request.peripheral_id),
            Some("正在连接蓝牙设备"),
        )?;
        diagnostics::event(
            "INFO",
            "telemetry.ble.connect.started",
            &format!("peripheral_id={}", request.peripheral_id),
        );

        let adapter = self.adapter().await?;
        let peripheral = self
            .find_peripheral(&adapter, &request.peripheral_id)
            .await?;

        // 新建 CoreBluetooth manager 后仍可能取到系统缓存的旧连接。直接再次 connect
        // 会让 CoreBluetooth 或设备端保留半开会话，先完整释放再建立新链路。
        match timeout(LINK_DISCONNECT_TIMEOUT, peripheral.is_connected()).await {
            Ok(Ok(true)) => {
                diagnostics::event(
                    "WARN",
                    "telemetry.ble.connect.stale_link_detected",
                    &format!("peripheral_id={}", request.peripheral_id),
                );
                disconnect_peripheral_confirmed(&peripheral).await?;
                tokio::time::sleep(LINK_DISCONNECT_SETTLE_DELAY).await;
            }
            Ok(Ok(false)) => {}
            Ok(Err(error)) => diagnostics::event(
                "WARN",
                "telemetry.ble.connect.preflight_probe_failed",
                &format!(
                    "peripheral_id={} raw_error={error:?}",
                    request.peripheral_id
                ),
            ),
            Err(_) => diagnostics::event(
                "WARN",
                "telemetry.ble.connect.preflight_probe_timeout",
                &format!("peripheral_id={}", request.peripheral_id),
            ),
        }

        match timeout(LINK_CONNECT_TIMEOUT, peripheral.connect()).await {
            Ok(Ok(())) => diagnostics::event(
                "INFO",
                "telemetry.ble.connect.link_connected",
                &format!("peripheral_id={}", request.peripheral_id),
            ),
            Ok(Err(error)) => {
                log_ble_connect_failure(&request.peripheral_id, "link", &format!("{error:?}"));
                disconnect_peripheral_bounded(&peripheral).await;
                return Err(format!("无法连接蓝牙设备：{error}"));
            }
            Err(_) => {
                log_ble_connect_failure(&request.peripheral_id, "link", "timeout");
                disconnect_peripheral_bounded(&peripheral).await;
                return Err("蓝牙链路连接超时，请确认设备蓝牙已开启".to_string());
            }
        }
        match timeout(SERVICE_DISCOVERY_TIMEOUT, peripheral.discover_services()).await {
            Ok(Ok(())) => diagnostics::event(
                "INFO",
                "telemetry.ble.connect.services_discovered",
                &format!("peripheral_id={}", request.peripheral_id),
            ),
            Ok(Err(error)) => {
                log_ble_connect_failure(
                    &request.peripheral_id,
                    "service_discovery",
                    &format!("{error:?}"),
                );
                disconnect_peripheral_bounded(&peripheral).await;
                return Err(format!("无法发现蓝牙服务：{error}"));
            }
            Err(_) => {
                log_ble_connect_failure(&request.peripheral_id, "service_discovery", "timeout");
                disconnect_peripheral_bounded(&peripheral).await;
                return Err("蓝牙服务发现超时，请重新连接设备".to_string());
            }
        }
        let (tx_characteristic, rx_characteristic, rx_write_type) =
            match discover_transparent_characteristics(&peripheral) {
                Ok(characteristics) => characteristics,
                Err(error) => {
                    log_ble_connect_failure(
                        &request.peripheral_id,
                        "characteristic_discovery",
                        &error,
                    );
                    disconnect_peripheral_bounded(&peripheral).await;
                    return Err(error);
                }
            };

        let mut notifications =
            match timeout(NOTIFICATION_SETUP_TIMEOUT, peripheral.notifications()).await {
                Ok(Ok(notifications)) => notifications,
                Ok(Err(error)) => {
                    log_ble_connect_failure(
                        &request.peripheral_id,
                        "notification_stream",
                        &format!("{error:?}"),
                    );
                    disconnect_peripheral_bounded(&peripheral).await;
                    return Err(format!("无法打开蓝牙通知流：{error}"));
                }
                Err(_) => {
                    log_ble_connect_failure(
                        &request.peripheral_id,
                        "notification_stream",
                        "timeout",
                    );
                    disconnect_peripheral_bounded(&peripheral).await;
                    return Err("打开蓝牙通知流超时".to_string());
                }
            };
        match timeout(
            NOTIFICATION_SETUP_TIMEOUT,
            peripheral.subscribe(&tx_characteristic),
        )
        .await
        {
            Ok(Ok(())) => diagnostics::event(
                "INFO",
                "telemetry.ble.connect.notification_subscribed",
                &format!("peripheral_id={}", request.peripheral_id),
            ),
            Ok(Err(error)) => {
                log_ble_connect_failure(
                    &request.peripheral_id,
                    "notification_subscribe",
                    &format!("{error:?}"),
                );
                disconnect_peripheral_bounded(&peripheral).await;
                return Err(format!("无法订阅蓝牙通知特征：{error}"));
            }
            Err(_) => {
                log_ble_connect_failure(
                    &request.peripheral_id,
                    "notification_subscribe",
                    "timeout",
                );
                disconnect_peripheral_bounded(&peripheral).await;
                return Err("订阅蓝牙通知超时，请重新连接设备".to_string());
            }
        }
        let response_sender = self.responses.clone();
        let export_inbox = self.export_inbox.clone();
        let write_gate = self.write_gate.clone();
        let notify_inner = self.inner.clone();
        let notify_app = app.clone();
        let notify_peripheral_id = request.peripheral_id.clone();
        let notify_peripheral = peripheral.clone();
        let notify_tx_characteristic = tx_characteristic.clone();
        let notify_rx_characteristic = rx_characteristic.clone();
        let notification_idle_timeout = if request.telemetry_session {
            DEVICE_FRAME_HEALTH_CHECK_INTERVAL
        } else {
            ONBOARDING_NOTIFICATION_IDLE_TIMEOUT
        };

        let profile_id = profile_id_for_device_name(&request.advertised_name);
        let generation = {
            let mut inner = self.inner.lock().await;
            inner.generation = next_generation(inner.generation);
            inner.peripheral = Some(peripheral.clone());
            inner.peripheral_id = Some(request.peripheral_id.clone());
            inner.notify_characteristic = Some(tx_characteristic);
            inner.rx_characteristic = Some(rx_characteristic);
            inner.rx_write_type = Some(rx_write_type);
            inner.profile_id = profile_id;
            inner.notify_task = None;
            inner.app = Some(app.clone());
            inner.generation
        };

        let context = diagnostics::current_context();
        let notify_task = crate::desktop::host::async_runtime::spawn(diagnostics::with_context(
            context,
            async move {
                let mut frame_decoder = DeviceFrameStreamDecoder::default();
                let mut silent_intervals = 0u32;
                let disconnect_message = loop {
                    let notification = match timeout(
                        notification_idle_timeout,
                        notifications.next(),
                    )
                    .await
                    {
                        Ok(Some(notification)) => {
                            if notification.uuid != notify_tx_characteristic.uuid {
                                continue;
                            }
                            silent_intervals = 0;
                            notification
                        }
                        Ok(None) => {
                            diagnostics::event(
                                "WARN",
                                "telemetry.ble.notification_stream_ended",
                                &format!("peripheral_id={notify_peripheral_id}"),
                            );
                            let connected =
                                timeout(LINK_DISCONNECT_TIMEOUT, notify_peripheral.is_connected())
                                    .await;
                            if matches!(connected, Ok(Ok(false))) {
                                break "蓝牙设备已断开连接";
                            }

                            let reopened = timeout(
                                NOTIFICATION_SETUP_TIMEOUT,
                                notify_peripheral.notifications(),
                            )
                            .await;
                            match reopened {
                                Ok(Ok(next_notifications)) => {
                                    notifications = next_notifications;
                                    frame_decoder = DeviceFrameStreamDecoder::default();
                                    diagnostics::event(
                                        "INFO",
                                        "telemetry.ble.notification_stream_reopened",
                                        &format!("peripheral_id={notify_peripheral_id}"),
                                    );
                                    match timeout(
                                        NOTIFICATION_SETUP_TIMEOUT,
                                        notify_peripheral.subscribe(&notify_tx_characteristic),
                                    )
                                    .await
                                    {
                                        Ok(Ok(())) => diagnostics::event(
                                            "INFO",
                                            "telemetry.ble.notification_resubscribed",
                                            &format!("peripheral_id={notify_peripheral_id}"),
                                        ),
                                        Ok(Err(error)) => diagnostics::event(
                                            "WARN",
                                            "telemetry.ble.notification_resubscribe_failed",
                                            &format!(
                                                "peripheral_id={notify_peripheral_id} raw_error={error:?}"
                                            ),
                                        ),
                                        Err(_) => diagnostics::event(
                                            "WARN",
                                            "telemetry.ble.notification_resubscribe_timeout",
                                            &format!("peripheral_id={notify_peripheral_id}"),
                                        ),
                                    }
                                }
                                Ok(Err(error)) => diagnostics::event(
                                    "WARN",
                                    "telemetry.ble.notification_reopen_failed",
                                    &format!(
                                        "peripheral_id={notify_peripheral_id} raw_error={error:?}"
                                    ),
                                ),
                                Err(_) => diagnostics::event(
                                    "WARN",
                                    "telemetry.ble.notification_reopen_timeout",
                                    &format!("peripheral_id={notify_peripheral_id}"),
                                ),
                            }
                            tokio::time::sleep(Duration::from_secs(1)).await;
                            continue;
                        }
                        Err(_) => {
                            silent_intervals = silent_intervals.saturating_add(1);
                            match timeout(LINK_DISCONNECT_TIMEOUT, notify_peripheral.is_connected())
                                .await
                            {
                                Ok(Ok(true)) => {
                                    if silent_intervals == 1 || silent_intervals.is_multiple_of(5) {
                                        diagnostics::event(
                                            "WARN",
                                            "telemetry.ble.idle_but_connected",
                                            &format!(
                                                "peripheral_id={notify_peripheral_id} silent_ms={} intervals={silent_intervals}",
                                                notification_idle_timeout.as_millis()
                                            ),
                                        );
                                    }
                                    continue;
                                }
                                Ok(Ok(false)) => {
                                    break "蓝牙设备已断开连接";
                                }
                                Ok(Err(error)) => {
                                    diagnostics::event(
                                        "WARN",
                                        "telemetry.ble.idle_probe_failed",
                                        &format!(
                                            "peripheral_id={notify_peripheral_id} raw_error={error:?}"
                                        ),
                                    );
                                    continue;
                                }
                                Err(_) => {
                                    diagnostics::event(
                                        "WARN",
                                        "telemetry.ble.idle_probe_timeout",
                                        &format!("peripheral_id={notify_peripheral_id}"),
                                    );
                                    continue;
                                }
                            }
                        }
                    };
                    for decoded in frame_decoder.push(&notification.value) {
                        match decoded {
                            Ok(frame) if frame.profile_id() != profile_id => continue,
                            Ok(frame) if export_inbox.dispatch(&frame) => continue,
                            Ok(frame) => {
                                let session_id = format!("ble:{}", notify_peripheral.id());
                                let _ = notify_app.emit(
                                    "device-frame",
                                    DeviceFrameEvent::new(session_id, &frame),
                                );
                                let _ = response_sender.send(frame.clone());
                                match ProductFrame::try_from(&frame) {
                                    Ok(product_frame) => {
                                        emit_decoded_frame(
                                            &notify_app,
                                            &notify_peripheral,
                                            &notify_rx_characteristic,
                                            rx_write_type,
                                            &write_gate,
                                            &product_frame,
                                        )
                                        .await;
                                    }
                                    Err(smartlink_protocol::common::ProtocolError::BadProfile) => {}
                                    Err(error) => {
                                        let _ = emit_connection_state(
                                            &notify_app,
                                            "warning",
                                            Some(&notify_peripheral_id),
                                            Some(&format!("无法解析 CPR 蓝牙数据：{error:?}")),
                                        );
                                    }
                                }
                            }
                            Err(error) => {
                                let _ = emit_connection_state(
                                    &notify_app,
                                    "warning",
                                    Some(&notify_peripheral_id),
                                    Some(&format!("无法解码蓝牙帧：{error:?}")),
                                );
                            }
                        }
                    }
                };

                if clear_connection_if_current(&notify_inner, &notify_peripheral_id, generation)
                    .await
                {
                    export_inbox.disconnected();
                    diagnostics::event(
                        "WARN",
                        "telemetry.ble.disconnected",
                        &format!(
                            "peripheral_id={notify_peripheral_id} message={disconnect_message:?}"
                        ),
                    );
                    disconnect_peripheral_bounded(&notify_peripheral).await;

                    let _ = emit_connection_state(
                        &notify_app,
                        "disconnected",
                        Some(&notify_peripheral_id),
                        Some(disconnect_message),
                    );
                }
            },
        ));

        {
            let mut inner = self.inner.lock().await;
            if inner.generation == generation
                && inner.peripheral_id.as_deref() == Some(request.peripheral_id.as_str())
            {
                inner.notify_task = Some(notify_task);
            } else {
                notify_task.abort();
                return Err("蓝牙通知流在连接完成前结束".to_string());
            }
        }

        let connection_result = match self.authenticate(pairing_pin.as_str()).await {
            Ok(()) => self.hello(&request, connection_id).await,
            Err(error)
                if pairing_pin_source == PairingPinSource::EncryptedStore
                    && error.invalidates_stored_pin() =>
            {
                let _ = trust::credentials::bluetooth::invalidate_pairing_pin(
                    &request.peripheral_id,
                    pairing_pin.as_str(),
                )
                .await;
                Err(pairing_pin_required(format!(
                    "保存的加密凭据已失效，请重新输入 PIN：{error}"
                )))
            }
            Err(error) => Err(error.to_string()),
        };
        let connected = match connection_result {
            Ok(connected) => connected,
            Err(error) => {
                log_ble_connect_failure(&request.peripheral_id, "authentication_or_hello", &error);
                let _ = self.disconnect_inner().await;
                let _ = emit_connection_state(
                    &app,
                    "error",
                    Some(&request.peripheral_id),
                    Some(&error),
                );
                return Err(error);
            }
        };

        let trusted_record = trust::bluetooth::Record {
            peripheral_id: request.peripheral_id.clone(),
            advertised_name: request.advertised_name.clone(),
            alias: request.alias.clone(),
            last_connected_at: request.last_connected_at.clone(),
            trusted: true,
        };
        if request.remember_trust
            && let Err(error) = trusted_store
                .remember(
                    trusted_record,
                    pairing_pin.as_str(),
                    pairing_pin_source == PairingPinSource::Provided,
                )
                .await
        {
            let _ = self.disconnect_inner().await;
            let _ =
                emit_connection_state(&app, "error", Some(&request.peripheral_id), Some(&error));
            return Err(error);
        }

        emit_connection_state(
            &app,
            "connected",
            Some(&connected.peripheral_id),
            Some("蓝牙设备已连接"),
        )?;
        diagnostics::event(
            "INFO",
            "telemetry.ble.connect.completed",
            &format!("peripheral_id={}", connected.peripheral_id),
        );

        Ok(connected)
    }

    pub(super) async fn disconnect(&self) -> Result<(), String> {
        self.export_inbox.disconnected();
        let _operation = self.lifecycle.lock().await;
        self.disconnect_inner().await
    }

    async fn disconnect_inner(&self) -> Result<(), String> {
        let (notify_task, peripheral, peripheral_id, notify_characteristic, app, had_connection) = {
            let mut inner = self.inner.lock().await;
            let had_connection = inner.notify_task.is_some()
                || inner.peripheral.is_some()
                || inner.peripheral_id.is_some();
            if had_connection {
                inner.generation = next_generation(inner.generation);
            }
            (
                inner.notify_task.take(),
                inner.peripheral.clone(),
                inner.peripheral_id.clone(),
                inner.notify_characteristic.clone(),
                inner.app.clone(),
                had_connection,
            )
        };

        if let Some(task) = notify_task {
            task.abort();
            // `abort()` 只发出取消请求。必须等待通知任务真正退出，避免它正在执行的
            // notifications()/subscribe() 重开与下面的 unsubscribe()/disconnect() 交错。
            let _ = timeout(LINK_DISCONNECT_TIMEOUT, task).await;
        }

        if let Some(peripheral) = peripheral.as_ref() {
            let diagnostic_id = peripheral_id.as_deref().unwrap_or("unknown");
            diagnostics::event(
                "INFO",
                "telemetry.ble.disconnect.started",
                &format!("peripheral_id={diagnostic_id}"),
            );
            if let Some(characteristic) = notify_characteristic.as_ref()
                && matches!(
                    timeout(LINK_DISCONNECT_TIMEOUT, peripheral.is_connected()).await,
                    Ok(Ok(true))
                )
            {
                match timeout(
                    LINK_DISCONNECT_TIMEOUT,
                    peripheral.unsubscribe(characteristic),
                )
                .await
                {
                    Ok(Ok(())) => diagnostics::event(
                        "INFO",
                        "telemetry.ble.notification_unsubscribed",
                        &format!("peripheral_id={diagnostic_id}"),
                    ),
                    Ok(Err(error)) => diagnostics::event(
                        "WARN",
                        "telemetry.ble.notification_unsubscribe_failed",
                        &format!("peripheral_id={diagnostic_id} raw_error={error:?}"),
                    ),
                    Err(_) => diagnostics::event(
                        "WARN",
                        "telemetry.ble.notification_unsubscribe_timeout",
                        &format!("peripheral_id={diagnostic_id}"),
                    ),
                }
            }
            disconnect_peripheral_confirmed(peripheral).await?;
            diagnostics::event(
                "INFO",
                "telemetry.ble.disconnect.confirmed",
                &format!("peripheral_id={diagnostic_id}"),
            );
            // CoreBluetooth 已确认物理断开后，给设备侧 BLE URC/广播恢复一个很短的
            // 收敛窗口，避免用户紧接着重连时撞上旧连接状态。
            tokio::time::sleep(LINK_DISCONNECT_SETTLE_DELAY).await;
        }

        {
            let mut inner = self.inner.lock().await;
            inner.peripheral = None;
            inner.peripheral_id = None;
            inner.notify_characteristic = None;
            inner.rx_characteristic = None;
            inner.rx_write_type = None;
        }

        if had_connection && let Some(app) = app {
            emit_connection_state(
                &app,
                "disconnected",
                peripheral_id.as_deref(),
                Some("蓝牙设备已断开"),
            )?;
        }

        Ok(())
    }

    pub(super) async fn remember_app(&self, app: EventSink) {
        self.inner.lock().await.app = Some(app);
    }

    async fn hello(
        &self,
        request: &BleConnectRequest,
        connection_id: String,
    ) -> Result<BleConnectedDto, String> {
        let response = self
            .send_frame_and_wait(FrameType::Hello, &[FrameType::HelloAck])
            .await?;
        connected_dto_from_hello_ack(request, &response, connection_id)
    }
}

fn connected_dto_from_hello_ack(
    request: &BleConnectRequest,
    frame: &ProductFrame,
    connection_id: String,
) -> Result<BleConnectedDto, String> {
    if frame.frame_type() != FrameType::HelloAck {
        return Err(format!("蓝牙握手收到意外响应：{:?}", frame.frame_type()));
    }

    let info = HelloAckPayload::decode(frame.profile_id(), frame.payload())
        .map_err(|_| "蓝牙握手设备信息无效".to_string())?;

    Ok(BleConnectedDto {
        connection_id,
        peripheral_id: request.peripheral_id.clone(),
        alias: request.alias.clone(),
        advertised_name: request.advertised_name.clone(),
        protocol_version: smartlink_protocol::common::device::protocol_version_string(),
        profile_id: info.profile_id,
        firmware: info.firmware(),
        product_number: info.product_number(),
        model: info.model,
    })
}

pub(super) fn emit_connection_state(
    app: &EventSink,
    state: &'static str,
    peripheral_id: Option<&str>,
    message: Option<&str>,
) -> Result<(), String> {
    app.emit(
        "ble-connection-state",
        BleConnectionStateEvent {
            connection_id: app.connection_id.clone(),
            state,
            peripheral_id: peripheral_id.map(str::to_string),
            message: message.map(str::to_string),
            reason: None,
        },
    )
    .map_err(|error| format!("无法发送蓝牙连接事件：{error}"))
}

fn log_ble_connect_failure(peripheral_id: &str, stage: &str, raw_error: &str) {
    diagnostics::event(
        "ERROR",
        "telemetry.ble.connect.failed",
        &format!("peripheral_id={peripheral_id} stage={stage:?} raw_error={raw_error:?}"),
    );
}

pub(super) fn emit_remote_closing(
    app: &EventSink,
    peripheral_id: Option<&str>,
    reason: &'static str,
    message: &str,
) -> Result<(), String> {
    app.emit(
        "ble-connection-state",
        BleConnectionStateEvent {
            connection_id: app.connection_id.clone(),
            state: "closing",
            peripheral_id: peripheral_id.map(str::to_string),
            message: Some(message.to_string()),
            reason: Some(reason),
        },
    )
    .map_err(|error| format!("无法发送蓝牙关闭事件：{error}"))
}

async fn clear_connection_if_current(
    inner: &Arc<Mutex<DesktopBleInner>>,
    peripheral_id: &str,
    generation: u64,
) -> bool {
    let mut inner = inner.lock().await;
    if inner.generation != generation || inner.peripheral_id.as_deref() != Some(peripheral_id) {
        return false;
    }

    inner.peripheral = None;
    inner.peripheral_id = None;
    inner.notify_characteristic = None;
    inner.rx_characteristic = None;
    inner.rx_write_type = None;
    inner.notify_task = None;
    inner.generation = next_generation(inner.generation);
    true
}

async fn disconnect_peripheral_bounded(peripheral: &Peripheral) {
    let _ = disconnect_peripheral_confirmed(peripheral).await;
}

async fn disconnect_peripheral_confirmed(peripheral: &Peripheral) -> Result<(), String> {
    match timeout(LINK_DISCONNECT_TIMEOUT, peripheral.is_connected()).await {
        Ok(Ok(true)) => match timeout(LINK_DISCONNECT_TIMEOUT, peripheral.disconnect()).await {
            Ok(Ok(())) => {}
            Ok(Err(error)) => return Err(format!("无法断开蓝牙设备：{error}")),
            Err(_) => return Err("断开蓝牙设备超时".to_string()),
        },
        Ok(Ok(false)) => return Ok(()),
        Ok(Err(error)) => return Err(format!("无法确认蓝牙设备连接状态：{error}")),
        Err(_) => return Err("确认蓝牙设备连接状态超时".to_string()),
    }

    let deadline = Instant::now() + LINK_DISCONNECT_TIMEOUT;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err("蓝牙断开请求已返回，但物理连接仍未释放".to_string());
        }
        let probe_timeout = remaining.min(Duration::from_millis(250));
        match timeout(probe_timeout, peripheral.is_connected()).await {
            Ok(Ok(false)) => return Ok(()),
            Ok(Ok(true)) | Err(_) => {}
            Ok(Err(error)) => return Err(format!("无法确认蓝牙设备已经断开：{error}")),
        }
        match disconnect_confirmation_decision(true, Instant::now() >= deadline) {
            DisconnectConfirmationDecision::Confirmed => return Ok(()),
            DisconnectConfirmationDecision::TimedOut => {
                return Err("蓝牙断开请求已返回，但物理连接仍未释放".to_string());
            }
            DisconnectConfirmationDecision::Wait => {
                sleep(
                    LINK_DISCONNECT_POLL_INTERVAL
                        .min(deadline.saturating_duration_since(Instant::now())),
                )
                .await;
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DisconnectConfirmationDecision {
    Confirmed,
    Wait,
    TimedOut,
}

fn disconnect_confirmation_decision(
    is_connected: bool,
    deadline_reached: bool,
) -> DisconnectConfirmationDecision {
    if !is_connected {
        DisconnectConfirmationDecision::Confirmed
    } else if deadline_reached {
        DisconnectConfirmationDecision::TimedOut
    } else {
        DisconnectConfirmationDecision::Wait
    }
}

fn next_generation(current: u64) -> u64 {
    let next = current.wrapping_add(1);
    if next == 0 { 1 } else { next }
}

#[cfg(test)]
mod tests {
    //! 验证断开等待期限，以及旧通知任务的会话隔离。

    use futures::executor::block_on;

    use super::*;

    #[test]
    fn disconnect_confirmation_waits_while_the_link_is_still_converging() {
        assert_eq!(
            disconnect_confirmation_decision(true, false),
            DisconnectConfirmationDecision::Wait
        );
    }

    #[test]
    fn disconnect_confirmation_times_out_only_after_the_deadline() {
        assert_eq!(
            disconnect_confirmation_decision(true, true),
            DisconnectConfirmationDecision::TimedOut
        );
    }

    #[test]
    fn clear_connection_if_current_clears_matching_generation() {
        let inner = test_inner(Some("peripheral-1"), 7);

        let cleared = block_on(clear_connection_if_current(&inner, "peripheral-1", 7));
        let (peripheral_id, generation) = block_on(async {
            let inner = inner.lock().await;
            (inner.peripheral_id.clone(), inner.generation)
        });

        assert!(cleared);
        assert_eq!(peripheral_id, None);
        assert_ne!(generation, 7);
    }

    #[test]
    fn clear_connection_if_current_keeps_stale_generation() {
        let inner = test_inner(Some("peripheral-1"), 7);

        let cleared = block_on(clear_connection_if_current(&inner, "peripheral-1", 6));
        let peripheral_id = block_on(async { inner.lock().await.peripheral_id.clone() });

        assert!(!cleared);
        assert_eq!(peripheral_id.as_deref(), Some("peripheral-1"));
    }

    fn test_inner(peripheral_id: Option<&str>, generation: u64) -> Arc<Mutex<DesktopBleInner>> {
        Arc::new(Mutex::new(DesktopBleInner {
            manager: None,
            adapter: None,
            peripheral: None,
            peripheral_id: peripheral_id.map(str::to_string),
            notify_characteristic: None,
            rx_characteristic: None,
            rx_write_type: None,
            notify_task: None,
            next_seq: 1,
            profile_id: CPR_PROFILE_ID,
            generation,
            app: None,
        }))
    }
}
