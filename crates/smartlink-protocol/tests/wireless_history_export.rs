//! 三个设备 Profile 与微信小程序共用同一组无线历史导出线格式样本。

use serde::Deserialize;
use smartlink_protocol::common::{
    FrameType,
    device::DeviceFrame,
    history_export::{BatchDecoder, BatchError, BatchProgress, BatchRequest},
};

/// 一个完整 READ 请求及其按发送顺序排列的响应。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    /// 产品 Profile 编号。
    profile: u16,
    /// 日期或单流键。
    key: u32,
    /// 第一条记录的物理索引。
    high_index: u32,
    /// 请求的记录数。
    count: u8,
    /// 客户端持有的快照标识。
    token: u32,
    /// READ 的批次号。
    batch: u32,
    /// READ 的十六进制载荷。
    read: String,
    /// DATA 的十六进制载荷，包含分片号。
    data: Vec<String>,
    /// END 的十六进制载荷，包含预先计算的批次 CRC。
    end: String,
    /// 解码后应得到的事件编号，按导出顺序排列。
    codes: Vec<u16>,
}

/// 将静态向量中的十六进制字符串 `value` 转成字节。
/// 样本含半字节或非法十六进制时触发断言。
fn bytes(value: &str) -> Vec<u8> {
    assert!(value.len().is_multiple_of(2));
    (0..value.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&value[i..i + 2], 16).unwrap())
        .collect()
}

/// 检查三个 Profile 的 READ 编码、分片重组、记录顺序和错误 CRC 的拒绝行为。
#[test]
fn wireless_history_export_golden_vectors() {
    let fixtures: Vec<Fixture> = serde_json::from_str(include_str!(
        "../../../tests/fixtures/wireless-history-export.json"
    ))
    .unwrap();
    for fixture in fixtures {
        let request = BatchRequest {
            token: fixture.token,
            batch: fixture.batch,
            key: fixture.key,
            high_index: fixture.high_index,
            count: fixture.count,
        };
        assert_eq!(request.payload().as_slice(), bytes(&fixture.read));
        let mut decoder = BatchDecoder::new(fixture.profile, request);
        for data in fixture.data {
            let frame = DeviceFrame::new(
                fixture.profile,
                FrameType::HistoryExportData as u8,
                7,
                &bytes(&data),
            )
            .unwrap();
            assert!(matches!(decoder.push(&frame), Ok(BatchProgress::Data)));
        }
        let mut end = bytes(&fixture.end);
        let end_frame = |payload: &[u8]| {
            DeviceFrame::new(
                fixture.profile,
                FrameType::HistoryExportEnd as u8,
                7,
                payload,
            )
            .unwrap()
        };
        end[8] ^= 1;
        assert!(matches!(
            decoder.push(&end_frame(&end)),
            Err(BatchError::Malformed)
        ));
        end[8] ^= 1;
        let Ok(BatchProgress::Complete(records)) = decoder.push(&end_frame(&end)) else {
            panic!("Profile {} 未能解码有效批次", fixture.profile);
        };
        assert_eq!(
            records.iter().map(|r| r.code).collect::<Vec<_>>(),
            fixture.codes
        );
        assert_eq!(records[0].injection.is_some(), fixture.profile == 3);
    }
}
