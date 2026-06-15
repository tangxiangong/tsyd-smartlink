use std::{sync::Arc, time::Duration};

use btleplug::api::{
    Central, CharPropFlags, Characteristic, Manager as _, Peripheral as _, ScanFilter, WriteType,
};
use btleplug::platform::{Adapter, Manager, Peripheral};
use futures::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::{Mutex, broadcast};
use tokio::time::timeout;
use uuid::Uuid;

use crate::ble_protocol::{
    BleFrame, CprMode, DeviceRunState, FrameType, LogEventPayload, LogLevel, StatusPayload,
    StreamSamplePayload, TargetsPayload, decode_frame,
};
use crate::trusted_devices::TrustedDeviceRecord;

const SCAN_DURATION: Duration = Duration::from_secs(2);
const RESPONSE_TIMEOUT: Duration = Duration::from_secs(1);
const RESPONSE_RETRIES: usize = 2;
const RESPONSE_CHANNEL_CAPACITY: usize = 32;
const HELLO_ACK_PAYLOAD_LEN: usize = 5;

const DEVICE_NAMES: [&str; 2] = ["通盛易达-心肺复苏机", "TSYD-CPR"];
const TRANSPARENT_SERVICE_UUID: &str = "55535343-fe7d-4ae5-8fa9-9fafd205e455";
const TRANSPARENT_TX_UUID: &str = "49535343-8841-43f4-a8d4-ecbe34729bb3";
const TRANSPARENT_RX_UUID: &str = "49535343-1e4d-4bd9-ba61-23c647249616";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BleDeviceDto {
    pub peripheral_id: String,
    pub advertised_name: String,
    pub alias: Option<String>,
    pub rssi: Option<i16>,
    pub last_connected: bool,
    pub trusted: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BleConnectRequest {
    pub peripheral_id: String,
    pub alias: String,
    pub advertised_name: String,
    pub last_connected_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BleConnectedDto {
    pub peripheral_id: String,
    pub alias: String,
    pub advertised_name: String,
    pub protocol_version: u8,
    pub model_id: u8,
    pub firmware: String,
}

pub struct DesktopBleState {
    inner: Arc<Mutex<DesktopBleInner>>,
    lifecycle: Mutex<()>,
    responses: broadcast::Sender<BleFrame>,
}

struct DesktopBleInner {
    manager: Option<Manager>,
    adapter: Option<Adapter>,
    peripheral: Option<Peripheral>,
    peripheral_id: Option<String>,
    rx_characteristic: Option<Characteristic>,
    rx_write_type: Option<WriteType>,
    notify_task: Option<tauri::async_runtime::JoinHandle<()>>,
    next_seq: u8,
    generation: u64,
    app: Option<AppHandle>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BleConnectionStateEvent {
    state: &'static str,
    peripheral_id: Option<String>,
    message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BleStatusEvent {
    state: &'static str,
    mode: &'static str,
    runtime_seconds: u32,
    battery_percent: Option<u8>,
    fault_code: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BleStreamSampleEvent {
    depth_mm: Option<f32>,
    rate_bpm: Option<f32>,
    tidal_volume_ml: Option<u16>,
    etco2_mmhg: Option<f32>,
    flags: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BleTargetsEvent {
    target_depth_mm: Option<f32>,
    target_rate_bpm: Option<f32>,
    target_tidal_volume_ml: Option<u16>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BleLogEvent {
    level: &'static str,
    module: String,
    code: u16,
    arg0: u16,
    arg1: u16,
    summary: String,
}

impl Default for DesktopBleState {
    fn default() -> Self {
        let (responses, _) = broadcast::channel(RESPONSE_CHANNEL_CAPACITY);
        Self {
            inner: Arc::new(Mutex::new(DesktopBleInner {
                manager: None,
                adapter: None,
                peripheral: None,
                peripheral_id: None,
                rx_characteristic: None,
                rx_write_type: None,
                notify_task: None,
                next_seq: 1,
                generation: 1,
                app: None,
            })),
            lifecycle: Mutex::new(()),
            responses,
        }
    }
}

impl DesktopBleState {
    pub async fn scan(&self, app: AppHandle) -> Result<Vec<BleDeviceDto>, String> {
        self.remember_app(app.clone()).await;

        let adapter = self.adapter().await?;
        adapter
            .start_scan(ScanFilter::default())
            .await
            .map_err(|error| format!("无法开始蓝牙扫描：{error}"))?;

        tokio::time::sleep(SCAN_DURATION).await;

        let peripherals = adapter
            .peripherals()
            .await
            .map_err(|error| format!("无法读取蓝牙扫描结果：{error}"));
        let _ = adapter.stop_scan().await;
        let peripherals = peripherals?;

        let trusted_devices = crate::trusted_device_store(&app)?.load()?.devices;
        let last_connected_id = trusted_devices
            .iter()
            .max_by(|left, right| left.last_connected_at.cmp(&right.last_connected_at))
            .map(|record| record.peripheral_id.as_str());

        let mut devices = Vec::new();
        for peripheral in peripherals {
            let properties = match peripheral.properties().await {
                Ok(Some(properties)) => properties,
                Ok(None) | Err(_) => continue,
            };

            let Some(advertised_name) = properties.local_name else {
                continue;
            };
            if !allowed_device_name(&advertised_name) {
                continue;
            }

            let peripheral_id = peripheral.id().to_string();
            let trusted_record = trusted_devices
                .iter()
                .find(|record| record.peripheral_id == peripheral_id);

            devices.push(BleDeviceDto {
                peripheral_id: peripheral_id.clone(),
                advertised_name,
                alias: trusted_record.map(|record| record.alias.clone()),
                rssi: properties.rssi,
                last_connected: last_connected_id == Some(peripheral_id.as_str()),
                trusted: trusted_record.is_some(),
            });
        }

        devices.sort_by(|left, right| {
            right
                .last_connected
                .cmp(&left.last_connected)
                .then_with(|| right.trusted.cmp(&left.trusted))
                .then_with(|| right.rssi.cmp(&left.rssi))
        });

        Ok(devices)
    }

    pub async fn connect(
        &self,
        app: AppHandle,
        request: BleConnectRequest,
    ) -> Result<BleConnectedDto, String> {
        let _operation = self.lifecycle.lock().await;
        self.disconnect_inner().await?;
        self.remember_app(app.clone()).await;

        emit_connection_state(
            &app,
            "connecting",
            Some(&request.peripheral_id),
            Some("正在连接蓝牙设备"),
        )?;

        let adapter = self.adapter().await?;
        let peripheral = self
            .find_peripheral(&adapter, &request.peripheral_id)
            .await?;

        peripheral
            .connect()
            .await
            .map_err(|error| format!("无法连接蓝牙设备：{error}"))?;
        if let Err(error) = peripheral.discover_services().await {
            let _ = peripheral.disconnect().await;
            return Err(format!("无法发现蓝牙服务：{error}"));
        }

        let (tx_characteristic, rx_characteristic, rx_write_type) =
            match discover_transparent_characteristics(&peripheral) {
                Ok(characteristics) => characteristics,
                Err(error) => {
                    let _ = peripheral.disconnect().await;
                    return Err(error);
                }
            };

        let mut notifications = match peripheral.notifications().await {
            Ok(notifications) => notifications,
            Err(error) => {
                let _ = peripheral.disconnect().await;
                return Err(format!("无法打开蓝牙通知流：{error}"));
            }
        };
        if let Err(error) = peripheral.subscribe(&tx_characteristic).await {
            let _ = peripheral.disconnect().await;
            return Err(format!("无法订阅蓝牙通知特征：{error}"));
        }

        let response_sender = self.responses.clone();
        let notify_inner = self.inner.clone();
        let notify_app = app.clone();
        let notify_peripheral_id = request.peripheral_id.clone();
        let notify_peripheral = peripheral.clone();
        let notify_rx_characteristic = rx_characteristic.clone();

        let generation = {
            let mut inner = self.inner.lock().await;
            inner.generation = next_generation(inner.generation);
            inner.peripheral = Some(peripheral.clone());
            inner.peripheral_id = Some(request.peripheral_id.clone());
            inner.rx_characteristic = Some(rx_characteristic);
            inner.rx_write_type = Some(rx_write_type);
            inner.notify_task = None;
            inner.app = Some(app.clone());
            inner.generation
        };

        let notify_task = tauri::async_runtime::spawn(async move {
            while let Some(notification) = notifications.next().await {
                match decode_frame(&notification.value) {
                    Ok(frame) => {
                        let _ = response_sender.send(frame.clone());
                        emit_decoded_frame(
                            &notify_app,
                            &notify_peripheral,
                            &notify_rx_characteristic,
                            rx_write_type,
                            &frame,
                        )
                        .await;
                    }
                    Err(error) => {
                        let _ = emit_connection_state(
                            &notify_app,
                            "error",
                            Some(&notify_peripheral_id),
                            Some(&format!("无法解码蓝牙帧：{error:?}")),
                        );
                    }
                }
            }

            if clear_connection_if_current(&notify_inner, &notify_peripheral_id, generation).await {
                if let Ok(true) = notify_peripheral.is_connected().await {
                    let _ = notify_peripheral.disconnect().await;
                }

                let _ = emit_connection_state(
                    &notify_app,
                    "disconnected",
                    Some(&notify_peripheral_id),
                    Some("蓝牙通知流已结束"),
                );
            }
        });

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

        let connected = match self.hello(&request).await {
            Ok(connected) => connected,
            Err(error) => {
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

        let trusted_record = TrustedDeviceRecord {
            peripheral_id: request.peripheral_id.clone(),
            advertised_name: request.advertised_name.clone(),
            alias: request.alias.clone(),
            last_connected_at: request.last_connected_at.clone(),
            trusted: true,
        };
        let trusted_store = match crate::trusted_device_store(&app) {
            Ok(store) => store,
            Err(error) => {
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
        if let Err(error) = trusted_store.upsert(trusted_record) {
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

        Ok(connected)
    }

    pub async fn disconnect(&self) -> Result<(), String> {
        let _operation = self.lifecycle.lock().await;
        self.disconnect_inner().await
    }

    async fn disconnect_inner(&self) -> Result<(), String> {
        let (notify_task, peripheral, peripheral_id, app, had_connection) = {
            let mut inner = self.inner.lock().await;
            let had_connection = inner.notify_task.is_some()
                || inner.peripheral.is_some()
                || inner.peripheral_id.is_some();
            if had_connection {
                inner.generation = next_generation(inner.generation);
            }
            (
                inner.notify_task.take(),
                inner.peripheral.take(),
                inner.peripheral_id.take(),
                inner.app.clone(),
                had_connection,
            )
        };

        if let Some(task) = notify_task {
            task.abort();
        }

        if let Some(peripheral) = peripheral
            && let Ok(true) = peripheral.is_connected().await
        {
            peripheral
                .disconnect()
                .await
                .map_err(|error| format!("无法断开蓝牙设备：{error}"))?;
        }

        {
            let mut inner = self.inner.lock().await;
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

    pub async fn write_command(&self, frame_type: FrameType) -> Result<(), String> {
        let response = self
            .send_frame_and_wait(frame_type, &[FrameType::Ack, FrameType::Nack])
            .await?;
        match response.frame_type() {
            FrameType::Ack => Ok(()),
            FrameType::Nack => Err("设备拒绝蓝牙命令".to_string()),
            _ => Err(format!("设备返回了意外响应：{:?}", response.frame_type())),
        }
    }

    async fn remember_app(&self, app: AppHandle) {
        self.inner.lock().await.app = Some(app);
    }

    async fn adapter(&self) -> Result<Adapter, String> {
        if let Some(adapter) = self.inner.lock().await.adapter.clone() {
            return Ok(adapter);
        }

        let manager = Manager::new()
            .await
            .map_err(|error| format!("无法初始化蓝牙管理器：{error}"))?;
        let adapters = manager
            .adapters()
            .await
            .map_err(|error| format!("无法枚举蓝牙适配器：{error}"))?;
        let adapter = adapters
            .into_iter()
            .next()
            .ok_or_else(|| "未找到可用的蓝牙适配器".to_string())?;

        let mut inner = self.inner.lock().await;
        inner.manager = Some(manager);
        inner.adapter = Some(adapter.clone());

        Ok(adapter)
    }

    async fn find_peripheral(
        &self,
        adapter: &Adapter,
        peripheral_id: &str,
    ) -> Result<Peripheral, String> {
        if let Some(peripheral) = find_peripheral_by_id(adapter, peripheral_id).await? {
            return Ok(peripheral);
        }

        adapter
            .start_scan(ScanFilter::default())
            .await
            .map_err(|error| format!("无法开始蓝牙扫描：{error}"))?;
        tokio::time::sleep(SCAN_DURATION).await;
        let peripheral = match find_peripheral_by_id(adapter, peripheral_id).await {
            Ok(Some(peripheral)) => Ok(peripheral),
            Ok(None) => Err("未找到选中的蓝牙设备".to_string()),
            Err(error) => Err(error),
        };
        let _ = adapter.stop_scan().await;

        peripheral
    }

    async fn hello(&self, request: &BleConnectRequest) -> Result<BleConnectedDto, String> {
        let response = self
            .send_frame_and_wait(FrameType::Hello, &[FrameType::HelloAck])
            .await?;
        connected_dto_from_hello_ack(request, &response)
    }

    async fn send_frame_and_wait(
        &self,
        frame_type: FrameType,
        expected: &[FrameType],
    ) -> Result<BleFrame, String> {
        let seq = self.next_seq().await;
        let frame = BleFrame::new(frame_type, seq, &[])
            .map_err(|error| format!("无法创建蓝牙命令帧：{error:?}"))?;

        for attempt in 0..=RESPONSE_RETRIES {
            let mut responses = self.responses.subscribe();
            self.write_frame(&frame).await?;

            match timeout(
                RESPONSE_TIMEOUT,
                wait_for_response(&mut responses, seq, expected),
            )
            .await
            {
                Ok(result) => return result,
                Err(_) if attempt < RESPONSE_RETRIES => continue,
                Err(_) => {
                    return Err(format!(
                        "等待蓝牙响应超时：{:?} seq={seq}",
                        frame.frame_type()
                    ));
                }
            }
        }

        Err(format!(
            "等待蓝牙响应失败：{:?} seq={seq}",
            frame.frame_type()
        ))
    }

    async fn write_frame(&self, frame: &BleFrame) -> Result<(), String> {
        let (peripheral, characteristic, write_type) = {
            let inner = self.inner.lock().await;
            let peripheral = inner
                .peripheral
                .clone()
                .ok_or_else(|| "蓝牙设备未连接".to_string())?;
            let characteristic = inner
                .rx_characteristic
                .clone()
                .ok_or_else(|| "蓝牙写入特征未就绪".to_string())?;
            let write_type = inner
                .rx_write_type
                .ok_or_else(|| "蓝牙写入方式未就绪".to_string())?;
            (peripheral, characteristic, write_type)
        };

        peripheral
            .write(&characteristic, &frame.encode(), write_type)
            .await
            .map_err(|error| format!("无法写入蓝牙命令：{error}"))
    }

    async fn next_seq(&self) -> u8 {
        let mut inner = self.inner.lock().await;
        let seq = inner.next_seq;
        inner.next_seq = inner.next_seq.wrapping_add(1);
        if inner.next_seq == 0 {
            inner.next_seq = 1;
        }
        seq
    }
}

#[tauri::command]
pub async fn ble_scan(
    app: AppHandle,
    state: State<'_, DesktopBleState>,
) -> Result<Vec<BleDeviceDto>, String> {
    state.scan(app).await
}

#[tauri::command]
pub async fn ble_connect(
    app: AppHandle,
    state: State<'_, DesktopBleState>,
    request: BleConnectRequest,
) -> Result<BleConnectedDto, String> {
    state.connect(app, request).await
}

#[tauri::command]
pub async fn ble_disconnect(state: State<'_, DesktopBleState>) -> Result<(), String> {
    state.disconnect().await
}

#[tauri::command]
pub async fn ble_start_stream(state: State<'_, DesktopBleState>) -> Result<(), String> {
    state
        .write_command(crate::ble_protocol::FrameType::StartStream)
        .await
}

#[tauri::command]
pub async fn ble_stop_stream(state: State<'_, DesktopBleState>) -> Result<(), String> {
    state
        .write_command(crate::ble_protocol::FrameType::StopStream)
        .await
}

async fn find_peripheral_by_id(
    adapter: &Adapter,
    peripheral_id: &str,
) -> Result<Option<Peripheral>, String> {
    let peripherals = adapter
        .peripherals()
        .await
        .map_err(|error| format!("无法读取蓝牙设备列表：{error}"))?;

    Ok(peripherals
        .into_iter()
        .find(|peripheral| peripheral.id().to_string() == peripheral_id))
}

fn discover_transparent_characteristics(
    peripheral: &Peripheral,
) -> Result<(Characteristic, Characteristic, WriteType), String> {
    let service_uuid = parse_uuid(TRANSPARENT_SERVICE_UUID)?;
    let tx_uuid = parse_uuid(TRANSPARENT_TX_UUID)?;
    let rx_uuid = parse_uuid(TRANSPARENT_RX_UUID)?;

    let has_service = peripheral
        .services()
        .iter()
        .any(|service| service.uuid == service_uuid);
    if !has_service {
        return Err("蓝牙设备未提供透明传输服务".to_string());
    }

    let characteristics = peripheral.characteristics();
    let tx_characteristic = characteristics
        .iter()
        .find(|characteristic| {
            characteristic.uuid == tx_uuid
                && characteristic.service_uuid == service_uuid
                && characteristic.properties.contains(CharPropFlags::NOTIFY)
        })
        .cloned()
        .ok_or_else(|| "蓝牙设备未提供透明传输通知特征".to_string())?;

    let rx_characteristic = characteristics
        .iter()
        .find(|characteristic| {
            characteristic.uuid == rx_uuid && characteristic.service_uuid == service_uuid
        })
        .cloned()
        .ok_or_else(|| "蓝牙设备未提供透明传输写入特征".to_string())?;
    let rx_write_type = if rx_characteristic
        .properties
        .contains(CharPropFlags::WRITE_WITHOUT_RESPONSE)
    {
        WriteType::WithoutResponse
    } else if rx_characteristic.properties.contains(CharPropFlags::WRITE) {
        WriteType::WithResponse
    } else {
        return Err("蓝牙透明传输 RX 特征不支持写入".to_string());
    };

    Ok((tx_characteristic, rx_characteristic, rx_write_type))
}

async fn wait_for_response(
    responses: &mut broadcast::Receiver<BleFrame>,
    seq: u8,
    expected: &[FrameType],
) -> Result<BleFrame, String> {
    loop {
        match responses.recv().await {
            Ok(frame) if frame.seq() == seq && expected.contains(&frame.frame_type()) => {
                return Ok(frame);
            }
            Ok(frame) if frame.seq() == seq && frame.frame_type() == FrameType::Error => {
                return Err("设备返回蓝牙错误帧".to_string());
            }
            Ok(_) => continue,
            Err(broadcast::error::RecvError::Lagged(_)) => continue,
            Err(broadcast::error::RecvError::Closed) => {
                return Err("蓝牙响应通道已关闭".to_string());
            }
        }
    }
}

async fn emit_decoded_frame(
    app: &AppHandle,
    peripheral: &Peripheral,
    rx_characteristic: &Characteristic,
    write_type: WriteType,
    frame: &BleFrame,
) {
    match frame.frame_type() {
        FrameType::Status => match StatusPayload::decode(frame.payload()) {
            Ok(status) => {
                let _ = app.emit("ble-status", status_event(status));
            }
            Err(error) => {
                let _ = emit_connection_state(
                    app,
                    "error",
                    None,
                    Some(&format!("无法解码状态帧：{error:?}")),
                );
            }
        },
        FrameType::StreamSample => match StreamSamplePayload::decode(frame.payload()) {
            Ok(sample) => {
                let _ = app.emit("ble-stream-sample", stream_sample_event(sample));
            }
            Err(error) => {
                let _ = emit_connection_state(
                    app,
                    "error",
                    None,
                    Some(&format!("无法解码实时数据帧：{error:?}")),
                );
            }
        },
        FrameType::Targets => match TargetsPayload::decode(frame.payload()) {
            Ok(targets) => {
                let _ = app.emit("ble-targets", targets_event(targets));
            }
            Err(error) => {
                let _ = emit_connection_state(
                    app,
                    "error",
                    None,
                    Some(&format!("无法解码目标帧：{error:?}")),
                );
            }
        },
        FrameType::LogEvent => match LogEventPayload::decode(frame.payload()) {
            Ok(log) => {
                let _ = app.emit("ble-log-event", log_event(log));
                if let Ok(ack) = BleFrame::new(FrameType::LogAck, frame.seq(), &[]) {
                    let _ = peripheral
                        .write(rx_characteristic, &ack.encode(), write_type)
                        .await;
                }
            }
            Err(error) => {
                let _ = emit_connection_state(
                    app,
                    "error",
                    None,
                    Some(&format!("无法解码日志帧：{error:?}")),
                );
            }
        },
        _ => {}
    }
}

fn connected_dto_from_hello_ack(
    request: &BleConnectRequest,
    frame: &BleFrame,
) -> Result<BleConnectedDto, String> {
    if frame.frame_type() != FrameType::HelloAck {
        return Err(format!("蓝牙握手收到意外响应：{:?}", frame.frame_type()));
    }

    let payload = frame.payload();
    if payload.len() != HELLO_ACK_PAYLOAD_LEN {
        return Err("蓝牙握手响应长度无效".to_string());
    }

    Ok(BleConnectedDto {
        peripheral_id: request.peripheral_id.clone(),
        alias: request.alias.clone(),
        advertised_name: request.advertised_name.clone(),
        protocol_version: payload[0],
        model_id: payload[1],
        firmware: format!("{}.{}.{}", payload[2], payload[3], payload[4]),
    })
}

fn status_event(status: StatusPayload) -> BleStatusEvent {
    BleStatusEvent {
        state: run_state_name(status.state),
        mode: cpr_mode_name(status.mode),
        runtime_seconds: status.runtime_seconds,
        battery_percent: status.battery_percent,
        fault_code: status.fault_code,
    }
}

fn stream_sample_event(sample: StreamSamplePayload) -> BleStreamSampleEvent {
    BleStreamSampleEvent {
        depth_mm: sample.depth_mm,
        rate_bpm: sample.rate_bpm,
        tidal_volume_ml: sample.tidal_volume_ml,
        etco2_mmhg: sample.etco2_mmhg,
        flags: sample.flags,
    }
}

fn targets_event(targets: TargetsPayload) -> BleTargetsEvent {
    BleTargetsEvent {
        target_depth_mm: targets.target_depth_mm,
        target_rate_bpm: targets.target_rate_bpm,
        target_tidal_volume_ml: targets.target_tidal_volume_ml,
    }
}

fn log_event(log: LogEventPayload) -> BleLogEvent {
    BleLogEvent {
        level: log_level_name(log.level),
        module: log_module_name(log.module).to_string(),
        code: log.code,
        arg0: log.arg0,
        arg1: log.arg1,
        summary: format!(
            "{} 事件 0x{:04X} 参数 {}, {}",
            log_module_name(log.module),
            log.code,
            log.arg0,
            log.arg1
        ),
    }
}

fn run_state_name(state: DeviceRunState) -> &'static str {
    match state {
        DeviceRunState::Idle => "idle",
        DeviceRunState::Running => "running",
        DeviceRunState::Paused => "paused",
        DeviceRunState::Fault => "fault",
    }
}

fn cpr_mode_name(mode: CprMode) -> &'static str {
    match mode {
        CprMode::Unknown => "unknown",
        CprMode::ContinuousCompression => "continuousCompression",
        CprMode::ContinuousVentilation => "continuousVentilation",
        CprMode::Cpr15_2 => "15:2",
        CprMode::Cpr30_2 => "30:2",
        CprMode::Cpr50_2 => "50:2",
        CprMode::Ccv => "ccv",
        CprMode::Child => "child",
    }
}

fn log_level_name(level: LogLevel) -> &'static str {
    match level {
        LogLevel::Warn => "WARN",
        LogLevel::Error => "ERROR",
    }
}

fn log_module_name(module: u8) -> &'static str {
    match module {
        1 => "press",
        2 => "ventilation",
        3 => "battery",
        4 => "co2",
        5 => "ble",
        6 => "system",
        _ => "unknown",
    }
}

fn allowed_device_name(name: &str) -> bool {
    DEVICE_NAMES
        .iter()
        .any(|expected_name| name.contains(expected_name))
}

fn parse_uuid(raw: &str) -> Result<Uuid, String> {
    Uuid::parse_str(raw).map_err(|error| format!("蓝牙 UUID 配置无效：{error}"))
}

fn emit_connection_state(
    app: &AppHandle,
    state: &'static str,
    peripheral_id: Option<&str>,
    message: Option<&str>,
) -> Result<(), String> {
    app.emit(
        "ble-connection-state",
        BleConnectionStateEvent {
            state,
            peripheral_id: peripheral_id.map(str::to_string),
            message: message.map(str::to_string),
        },
    )
    .map_err(|error| format!("无法发送蓝牙连接事件：{error}"))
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
    inner.rx_characteristic = None;
    inner.rx_write_type = None;
    inner.notify_task = None;
    inner.generation = next_generation(inner.generation);
    true
}

fn next_generation(current: u64) -> u64 {
    let next = current.wrapping_add(1);
    if next == 0 { 1 } else { next }
}

#[cfg(test)]
mod tests {
    use futures::executor::block_on;

    use super::*;

    #[test]
    fn allowed_device_name_matches_development_suffix() {
        assert!(allowed_device_name("TSYD-CPR-001"));
    }

    #[test]
    fn allowed_device_name_matches_chinese_name_with_suffix() {
        assert!(allowed_device_name("通盛易达-心肺复苏机-A01"));
    }

    #[test]
    fn allowed_device_name_rejects_unrelated_names() {
        assert!(!allowed_device_name("CPR"));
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
            rx_characteristic: None,
            rx_write_type: None,
            notify_task: None,
            next_seq: 1,
            generation,
            app: None,
        }))
    }
}
