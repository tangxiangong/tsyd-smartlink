//! 处理扫描、适配器管理及透明传输特征的识别。

use smartlink_storage::{diagnostics, trust};
use std::{collections::HashSet, time::Duration};

use btleplug::{
    api::{
        Central, CentralEvent, CharPropFlags, Characteristic, Manager as _, Peripheral as _,
        ScanFilter, WriteType,
    },
    platform::{Adapter, Peripheral, PeripheralId},
};
use futures::StreamExt;
use serde::Serialize;
use tokio::time::timeout;
use uuid::Uuid;

use super::{DesktopBleSession, EventSink};

const SCAN_DURATION: Duration = Duration::from_secs(2);

const DEVICE_NAME_PREFIXES: [&str; 3] = ["通盛易达-", "TSYD-", "TS-"];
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
    #[cfg(any(target_os = "ios", target_os = "android"))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mobile_wifi_provisioning: Option<crate::wifi::onboarding::MobileWifiProvisioning>,
}

impl DesktopBleSession {
    pub(super) async fn scan(&self, app: EventSink) -> Result<Vec<BleDeviceDto>, String> {
        let _operation = self.lifecycle.lock().await;
        diagnostics::record("INFO", "ble.scan.started", serde_json::json!({}));
        self.remember_app(app.clone()).await;

        // CoreBluetooth 在适配器存续期间保留发现过的设备。每次重新创建适配器，避免离线可信设备出现在本次结果中。
        let manager = super::new_manager().await?;
        let adapters = manager
            .adapters()
            .await
            .map_err(|error| format!("无法枚举蓝牙适配器：{error}"))?;
        let adapter = adapters
            .into_iter()
            .next()
            .ok_or_else(|| "未找到可用的蓝牙适配器".to_string())?;
        let mut events = adapter
            .events()
            .await
            .map_err(|error| format!("无法监听蓝牙扫描结果：{error}"))?;
        adapter
            .start_scan(ScanFilter::default())
            .await
            .map_err(|error| format!("无法开始蓝牙扫描：{error}"))?;

        let deadline = tokio::time::Instant::now() + SCAN_DURATION;
        let mut discovered_ids = HashSet::new();
        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                break;
            }
            match timeout(remaining, events.next()).await {
                Ok(Some(event)) => {
                    if let Some(id) = scan_advertisement_id(&event) {
                        discovered_ids.insert(id.clone());
                    }
                }
                Ok(None) | Err(_) => break,
            }
        }
        let _ = adapter.stop_scan().await;

        diagnostics::record(
            "DEBUG",
            "ble.scan.discovered",
            serde_json::json!({"count": discovered_ids.len()}),
        );

        let trusted_devices = trust::bluetooth::Store::in_app_data()?.load()?.devices;
        let last_connected_id = trusted_devices
            .iter()
            .max_by(|left, right| left.last_connected_at.cmp(&right.last_connected_at))
            .map(|record| record.peripheral_id.as_str());

        let mut devices = Vec::new();
        for peripheral_id in discovered_ids {
            let peripheral = match adapter.peripheral(&peripheral_id).await {
                Ok(peripheral) => peripheral,
                Err(_) => continue,
            };
            let properties = match peripheral.properties().await {
                Ok(Some(properties)) => properties,
                Ok(None) | Err(_) => continue,
            };

            let Some(advertised_name) = preferred_advertising_name(
                properties.advertisement_name.as_deref(),
                properties.local_name.as_deref(),
            ) else {
                continue;
            };

            let Some(configured_name) = configured_advertising_name(advertised_name) else {
                continue;
            };

            let peripheral_id = peripheral.id().to_string();
            let trusted_record = trusted_devices
                .iter()
                .find(|record| record.peripheral_id == peripheral_id);

            devices.push(BleDeviceDto {
                peripheral_id: peripheral_id.clone(),
                advertised_name: configured_name.to_string(),
                alias: trusted_record.map(|record| record.alias.clone()),
                rssi: properties.rssi,
                last_connected: last_connected_id == Some(peripheral_id.as_str()),
                trusted: trusted_record.is_some_and(|record| record.trusted),
                #[cfg(any(target_os = "ios", target_os = "android"))]
                mobile_wifi_provisioning: crate::wifi::onboarding::mobile_wifi_provisioning(
                    configured_name,
                    None,
                ),
            });
        }

        devices.sort_by(|left, right| {
            right
                .last_connected
                .cmp(&left.last_connected)
                .then_with(|| right.trusted.cmp(&left.trusted))
                .then_with(|| right.rssi.cmp(&left.rssi))
        });

        diagnostics::record(
            "INFO",
            "ble.scan.finished",
            serde_json::json!({"devices": devices.len()}),
        );

        Ok(devices)
    }

    pub(super) async fn adapter(&self) -> Result<Adapter, String> {
        if let Some(adapter) = self.inner.lock().await.adapter.clone() {
            return Ok(adapter);
        }

        let manager = super::new_manager().await?;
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

    pub(super) async fn find_peripheral(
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

fn scan_advertisement_id(event: &CentralEvent) -> Option<&PeripheralId> {
    match event {
        CentralEvent::DeviceDiscovered(id) | CentralEvent::DeviceUpdated(id) => Some(id),
        CentralEvent::DeviceConnected(_)
        | CentralEvent::DeviceDisconnected(_)
        | CentralEvent::DeviceServicesModified(_)
        | CentralEvent::ManufacturerDataAdvertisement { .. }
        | CentralEvent::ServiceDataAdvertisement { .. }
        | CentralEvent::ServicesAdvertisement { .. }
        | CentralEvent::RssiUpdate { .. }
        | CentralEvent::StateUpdate(_) => None,
    }
}

pub(super) fn discover_transparent_characteristics(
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
    let rx_write_type = if rx_characteristic.properties.contains(CharPropFlags::WRITE) {
        WriteType::WithResponse
    } else if rx_characteristic
        .properties
        .contains(CharPropFlags::WRITE_WITHOUT_RESPONSE)
    {
        WriteType::WithoutResponse
    } else {
        return Err("蓝牙透明传输 RX 特征不支持写入".to_string());
    };

    Ok((tx_characteristic, rx_characteristic, rx_write_type))
}

#[cfg(test)]
fn allowed_device_name(name: &str) -> bool {
    configured_advertising_name(name).is_some()
}

fn preferred_advertising_name<'a>(
    advertisement_name: Option<&'a str>,
    local_name: Option<&'a str>,
) -> Option<&'a str> {
    advertisement_name.or(local_name)
}

fn configured_advertising_name(observed_name: &str) -> Option<&str> {
    let observed_name = observed_name.trim();
    if DEVICE_NAME_PREFIXES
        .iter()
        .any(|prefix| observed_name.starts_with(prefix))
    {
        return Some(observed_name);
    }

    let (_, advertised_name) = observed_name.rsplit_once(" [")?;
    let advertised_name = advertised_name.strip_suffix(']')?;
    DEVICE_NAME_PREFIXES
        .iter()
        .any(|prefix| advertised_name.starts_with(prefix))
        .then_some(advertised_name)
}

fn parse_uuid(raw: &str) -> Result<Uuid, String> {
    Uuid::parse_str(raw).map_err(|error| format!("蓝牙 UUID 配置无效：{error}"))
}

#[cfg(test)]
mod tests {
    //! 验证蓝牙设备命名和当前扫描事件的识别规则。

    use super::*;
    #[cfg(target_os = "macos")]
    use uuid::Uuid;

    #[test]
    fn allowed_device_name_matches_supported_product_names() {
        assert!(allowed_device_name("通盛易达-心肺复苏机"));
        assert!(allowed_device_name("TSYD-CPR-001"));
        assert!(allowed_device_name("TS-3003E20260001"));
    }

    #[test]
    fn scan_prefers_current_advertisement_name_over_cached_local_name() {
        assert_eq!(
            preferred_advertising_name(Some("TS-3003E"), Some("TS-3002")),
            Some("TS-3003E")
        );
    }

    #[test]
    fn allowed_device_name_matches_corebluetooth_cached_name_wrapper() {
        assert_eq!(
            configured_advertising_name("BL602-BLE-DEV [TS-3003E20260001]"),
            Some("TS-3003E20260001")
        );
    }

    #[test]
    fn allowed_device_name_rejects_bare_module_name() {
        assert!(!allowed_device_name("BL602-BLE-DEV"));
    }

    #[test]
    fn allowed_device_name_rejects_malformed_cached_wrapper() {
        assert!(!allowed_device_name(
            "BL602-BLE-DEV [TS-3003E20260001] trailing"
        ));
    }

    #[test]
    fn allowed_device_name_matches_product_series_namespace() {
        assert!(allowed_device_name("TS-3003E20260001"));
        assert!(allowed_device_name("TSYD-INFUSION-A01"));
        assert!(allowed_device_name("TSYD-WARMING-B03"));
    }

    #[test]
    fn allowed_device_name_rejects_unrelated_names() {
        assert!(!allowed_device_name("CPR"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn scan_advertisement_id_accepts_device_updates_from_current_scan() {
        let id = Uuid::nil().into();
        let event = CentralEvent::DeviceUpdated(id);

        assert!(scan_advertisement_id(&event).is_some());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn scan_advertisement_id_rejects_connection_cache_events() {
        let id = Uuid::nil().into();
        let event = CentralEvent::DeviceConnected(id);

        assert!(scan_advertisement_id(&event).is_none());
    }
}
