//! 发送与接收蓝牙协议帧，按序号和操作码匹配响应并落实请求时限。

use smartlink_storage::diagnostics;
use std::time::Duration;

use btleplug::api::Peripheral as _;
use tokio::sync::broadcast;
use tokio::time::timeout;

use smartlink_protocol::common::device::DeviceFrame;
use smartlink_protocol::common::{FrameType, ProductFrame};

use super::DesktopBleSession;

pub(super) const RESPONSE_TIMEOUT: Duration = Duration::from_secs(1);
pub(super) const RESPONSE_RETRIES: usize = 2;
/// 日志查询要走 Task_Log 委托并访问日志存储，固件自己按 `WDG_LOG_QUERY_GRACE_MS`
/// （3 s）放宽看门狗，因此这类请求不能用 1 s 的通用超时，否则设备还在正常应答就被判失败。
pub(super) const LOG_QUERY_TIMEOUT: Duration = Duration::from_secs(4);
/// 固件在预算内答得出就答得出，重试只用来兜掉丢包，不必叠满通用重试次数。
pub(super) const LOG_QUERY_RETRIES: usize = 1;

pub(super) const BLE_TRANSPARENT_WRITE_MAX_LEN: usize = 20;

impl DesktopBleSession {
    pub(super) async fn write_command(&self, frame_type: FrameType) -> Result<(), String> {
        let response = self
            .send_frame_and_wait(frame_type, &[FrameType::Ack, FrameType::Nack])
            .await?;
        match response.frame_type() {
            FrameType::Ack => Ok(()),
            FrameType::Nack => Err("设备拒绝蓝牙命令".to_string()),
            _ => Err(format!("设备返回了意外响应：{:?}", response.frame_type())),
        }
    }

    pub(super) async fn send_frame_and_wait(
        &self,
        frame_type: FrameType,
        expected: &[FrameType],
    ) -> Result<ProductFrame, String> {
        self.send_frame_with_payload_and_wait(frame_type, &[], expected, RESPONSE_RETRIES)
            .await
    }

    pub(super) async fn send_frame_with_payload_and_wait(
        &self,
        frame_type: FrameType,
        payload: &[u8],
        expected: &[FrameType],
        response_retries: usize,
    ) -> Result<ProductFrame, String> {
        self.send_frame_with_payload_timeout_and_wait(
            frame_type,
            payload,
            expected,
            response_retries,
            RESPONSE_TIMEOUT,
        )
        .await
    }

    pub(super) async fn send_frame_with_payload_timeout_and_wait(
        &self,
        frame_type: FrameType,
        payload: &[u8],
        expected: &[FrameType],
        response_retries: usize,
        response_timeout: Duration,
    ) -> Result<ProductFrame, String> {
        let seq = self.next_seq().await;
        let profile_id = self.inner.lock().await.profile_id;
        let frame = ProductFrame::new_for_profile(profile_id, frame_type, seq, payload)
            .map_err(|error| format!("无法创建蓝牙命令帧：{error:?}"))?;

        for attempt in 0..=response_retries {
            let mut responses = self.responses.subscribe();
            self.write_frame(&frame).await?;

            match timeout(
                response_timeout,
                wait_for_response(&mut responses, profile_id, seq, expected),
            )
            .await
            {
                Ok(Ok(response)) => return Ok(response),
                Ok(Err(error)) => {
                    diagnostics::event(
                        "ERROR",
                        "telemetry.ble.protocol.response_error",
                        &format!(
                            "frame_type={:?} seq={seq} attempt={} raw_error={error:?}",
                            frame.frame_type(),
                            attempt + 1
                        ),
                    );
                    return Err(error);
                }
                Err(_) if attempt < response_retries => {
                    diagnostics::event(
                        "WARN",
                        "telemetry.ble.protocol.retry",
                        &format!(
                            "frame_type={:?} seq={seq} attempt={} timeout_ms={}",
                            frame.frame_type(),
                            attempt + 1,
                            response_timeout.as_millis()
                        ),
                    );
                    continue;
                }
                Err(_) => {
                    diagnostics::event(
                        "ERROR",
                        "telemetry.ble.protocol.timeout",
                        &format!(
                            "frame_type={:?} seq={seq} attempts={} timeout_ms={}",
                            frame.frame_type(),
                            response_retries + 1,
                            response_timeout.as_millis()
                        ),
                    );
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

    pub(super) async fn write_frame(&self, frame: &ProductFrame) -> Result<(), String> {
        self.write_device_frame(&frame.to_device_frame()).await
    }

    /// 发送导出的 `opcode` 与 `payload`，等待其应答或设备错误。
    /// `expected` 为成功操作码，`retry_open_token` 指定可重复发送的导出 OPEN。
    /// 写入失败、取消或应答超时返回错误。
    pub(in crate::desktop) async fn request_export_control(
        &self,
        opcode: FrameType,
        payload: &[u8],
        expected: FrameType,
        retry_open_token: Option<u32>,
    ) -> Result<ProductFrame, String> {
        let expected = [expected, FrameType::Error];
        if let Some(token) = retry_open_token {
            let seq = self.next_seq().await;
            let profile = self.inner.lock().await.profile_id;
            let frame = ProductFrame::new_for_profile(profile, opcode, seq, payload)
                .map_err(|error| format!("无法创建蓝牙导出帧：{error:?}"))?;
            let mut responses = self.responses.subscribe();
            return self
                .export_inbox
                .request_open(
                    token,
                    seq,
                    LOG_QUERY_TIMEOUT,
                    || self.write_frame(&frame),
                    wait_for_response(&mut responses, profile, seq, &expected),
                )
                .await;
        }
        self.send_frame_with_payload_timeout_and_wait(
            opcode,
            payload,
            &expected,
            0,
            LOG_QUERY_TIMEOUT,
        )
        .await
    }

    /// 发送不使用单帧响应匹配的导出 `opcode` 与 `payload`。
    /// 返回发出帧的类型和序号，创建或发送失败时返回错误。
    pub(in crate::desktop) async fn write_export_frame(
        &self,
        opcode: FrameType,
        payload: &[u8],
    ) -> Result<(u16, u8), String> {
        let seq = self.next_seq().await;
        let profile_id = self.inner.lock().await.profile_id;
        let frame = ProductFrame::new_for_profile(profile_id, opcode, seq, payload)
            .map_err(|error| format!("无法创建蓝牙导出帧：{error:?}"))?;
        self.write_frame(&frame).await?;
        Ok((profile_id, seq))
    }

    async fn write_device_frame(&self, frame: &DeviceFrame) -> Result<(), String> {
        let _write = self.write_gate.lock().await;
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

        let encoded = if matches!(
            FrameType::try_from(frame.opcode()),
            Ok(FrameType::HistoryExportRead | FrameType::HistoryExportCredit)
        ) {
            frame.encode()
        } else {
            encode_ble_write(frame)?
        };
        // ATT 写入头占 3 字节；已协商足够空间时将 READ/CREDIT 整帧送入模组。
        let write_capacity =
            usize::from(peripheral.mtu().saturating_sub(3)).max(BLE_TRANSPARENT_WRITE_MAX_LEN);
        for chunk in encoded.chunks(write_capacity) {
            peripheral
                .write(&characteristic, chunk, write_type)
                .await
                .map_err(|error| format!("无法写入蓝牙命令：{error}"))?;
        }
        Ok(())
    }

    pub(super) async fn next_seq(&self) -> u8 {
        let mut inner = self.inner.lock().await;
        let seq = inner.next_seq;
        inner.next_seq = inner.next_seq.wrapping_add(1);
        if inner.next_seq == 0 {
            inner.next_seq = 1;
        }
        seq
    }
}

pub(super) fn encode_ble_write(frame: &DeviceFrame) -> Result<Vec<u8>, String> {
    let encoded = frame.encode();
    if encoded.len() > BLE_TRANSPARENT_WRITE_MAX_LEN {
        return Err(format!(
            "蓝牙命令帧长度 {} 字节，超过单次透明传输上限 {} 字节",
            encoded.len(),
            BLE_TRANSPARENT_WRITE_MAX_LEN
        ));
    }
    Ok(encoded)
}

pub(super) async fn wait_for_response(
    responses: &mut broadcast::Receiver<DeviceFrame>,
    profile_id: u16,
    seq: u8,
    expected: &[FrameType],
) -> Result<ProductFrame, String> {
    loop {
        match responses.recv().await {
            Ok(device_frame) => {
                let profile_matches = device_frame.profile_id() == profile_id;
                let sequence_matches = device_frame.seq() == seq;
                if expected_contains_log_response(expected)
                    && (!profile_matches || !sequence_matches)
                    && (sequence_matches || is_log_response_opcode(device_frame.opcode()))
                {
                    let matcher = if !profile_matches {
                        "profile-mismatch"
                    } else {
                        "sequence-mismatch"
                    };
                    diagnostics::event(
                        "DEBUG",
                        "telemetry.ble.protocol.rx",
                        &format!(
                            "profile_id=0x{:04X} opcode=0x{:02X} seq={} payload_len={} matcher={matcher}",
                            device_frame.profile_id(),
                            device_frame.opcode(),
                            device_frame.seq(),
                            device_frame.payload().len(),
                        ),
                    );
                }
                if !profile_matches || !sequence_matches {
                    continue;
                }
                let frame = ProductFrame::try_from(&device_frame).map_err(|error| {
                    diagnostics::event(
                        "ERROR",
                        "telemetry.ble.protocol.decode_error",
                        &format!(
                            "profile_id=0x{profile_id:04X} opcode=0x{:02X} seq={seq} payload_len={} raw_error={error:?}",
                            device_frame.opcode(),
                            device_frame.payload().len(),
                        ),
                    );
                    format!("无法解码蓝牙 CPR 响应：{error:?}")
                })?;
                if expected.contains(&frame.frame_type()) {
                    return Ok(frame);
                }
                if frame.frame_type() == FrameType::Error {
                    return Err(device_error_message("蓝牙", &frame));
                }
                if expected_contains_log_response(expected) {
                    diagnostics::event(
                        "DEBUG",
                        "telemetry.ble.protocol.matcher_reject",
                        &format!(
                            "profile_id=0x{profile_id:04X} opcode=0x{:02X} seq={seq} payload_len={} matcher=opcode-mismatch expected={expected:?}",
                            frame.frame_type() as u8,
                            frame.payload().len(),
                        ),
                    );
                }
            }
            Err(broadcast::error::RecvError::Lagged(count)) => {
                diagnostics::record(
                    "WARN",
                    "telemetry.ble.responses.lagged",
                    serde_json::json!({"dropped": count, "seq": seq, "profile_id": profile_id}),
                );
                continue;
            }
            Err(broadcast::error::RecvError::Closed) => {
                return Err("蓝牙响应通道已关闭".to_string());
            }
        }
    }
}

fn expected_contains_log_response(expected: &[FrameType]) -> bool {
    expected.iter().any(|frame_type| {
        matches!(
            frame_type,
            FrameType::LogDay
                | FrameType::StoredLog
                | FrameType::StoredLogDetail
                | FrameType::LogStorage
                | FrameType::LogModuleUsage
        )
    })
}

fn is_log_response_opcode(opcode: u8) -> bool {
    matches!(opcode, 0x33 | 0x35 | 0x37 | 0x39 | 0x3B | 0x7F)
}

fn device_error_message(transport: &str, frame: &ProductFrame) -> String {
    frame.payload().first().map_or_else(
        || format!("设备返回{transport}错误帧"),
        |opcode| format!("设备返回{transport}错误帧：request_opcode=0x{opcode:02X}"),
    )
}

#[cfg(test)]
mod tests {
    //! 验证蓝牙响应匹配规则和透明传输帧的长度约束。

    use futures::executor::block_on;

    use smartlink_protocol::common::INFUSION_PROFILE_ID;
    use smartlink_protocol::common::device::MIN_FRAME_LEN;

    use super::*;

    #[test]
    fn log_query_device_errors_finish_without_waiting_for_timeout() {
        for rejected in [FrameType::LogDayRequest, FrameType::LogStorageRequest] {
            let error = block_on(async {
                let (responses, _) = broadcast::channel(2);
                let mut receiver = responses.subscribe();
                responses
                    .send(
                        ProductFrame::new_for_profile(
                            INFUSION_PROFILE_ID,
                            FrameType::Error,
                            7,
                            &[rejected as u8],
                        )
                        .unwrap()
                        .to_device_frame(),
                    )
                    .unwrap();
                wait_for_response(
                    &mut receiver,
                    INFUSION_PROFILE_ID,
                    7,
                    &[FrameType::LogDay, FrameType::LogStorage],
                )
                .await
                .unwrap_err()
            });

            assert!(error.contains(&format!("request_opcode=0x{:02X}", rejected as u8)));
        }
    }

    #[test]
    fn log_query_ignores_same_sequence_wrong_opcode_then_accepts_expected_response() {
        let response = block_on(async {
            let (responses, _) = broadcast::channel(3);
            let mut receiver = responses.subscribe();
            responses
                .send(
                    ProductFrame::new_for_profile(INFUSION_PROFILE_ID, FrameType::LogDay, 9, &[])
                        .unwrap()
                        .to_device_frame(),
                )
                .unwrap();
            responses
                .send(
                    ProductFrame::new_for_profile(
                        INFUSION_PROFILE_ID,
                        FrameType::LogStorage,
                        9,
                        &[0; 17],
                    )
                    .unwrap()
                    .to_device_frame(),
                )
                .unwrap();
            wait_for_response(
                &mut receiver,
                INFUSION_PROFILE_ID,
                9,
                &[FrameType::LogStorage],
            )
            .await
            .unwrap()
        });

        assert_eq!(response.frame_type(), FrameType::LogStorage);
        assert_eq!(response.payload().len(), 17);
    }

    #[test]
    fn encode_ble_write_rejects_frame_requiring_transport_fragmentation() {
        let payload = [0; BLE_TRANSPARENT_WRITE_MAX_LEN - MIN_FRAME_LEN + 1];
        let frame = ProductFrame::new_for_profile(
            smartlink_protocol::common::CPR_PROFILE_ID,
            FrameType::WifiProvisionChunk,
            1,
            &payload,
        )
        .unwrap();

        let error = encode_ble_write(&frame.to_device_frame()).unwrap_err();

        assert!(error.contains("超过单次透明传输上限"));
    }
}
