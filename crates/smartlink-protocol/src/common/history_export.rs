//! 编码无线批量历史请求，校验并重组设备连续发送的完整记录。

use super::{
    FrameType, INJECTION_PROFILE_ID, MAX_PAYLOAD_LEN, StoredLogPayload,
    device::{DeviceFrame, crc16_modbus},
    read_u16_le, read_u32_le,
};
use crate::devices::injection::InjectionLogDetail;

/// 单批最多可以请求的记录数。
pub const MAX_BATCH_RECORDS: u8 = 50;
/// 允许在客户端待处理队列中同时在途的最大数据帧数。
pub const CREDIT_WINDOW: u8 = 16;
/// 一个注射泵详情据实占用的字节数。
const INJECTION_DETAIL_LEN: usize = 32;
/// 批次编号和分片序号占用的字节数。
const DATA_HEADER_LEN: usize = 6;

/// 批量历史消息的校验结果或设备错误。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BatchError {
    /// 响应尺寸、记录、分片序号或校验和不合法。
    Malformed,
    /// 设备已无法识别导出快照。
    Expired,
    /// 请求超出快照内的记录范围。
    Range,
    /// 存储当前不可读，或设备已有其他导出操作。
    Unavailable,
}

impl BatchError {
    /// 将线格式状态 `status` 转换成成功或明确错误，未知值按损坏的响应处理。
    pub fn check_status(status: u8) -> Result<(), Self> {
        match status {
            0 => Ok(()),
            1 => Err(Self::Expired),
            2 => Err(Self::Range),
            3 => Err(Self::Unavailable),
            _ => Err(Self::Malformed),
        }
    }
}

/// 一段固定日期或物理索引范围的无线历史读取请求。
#[derive(Debug, Clone, Copy)]
pub struct BatchRequest {
    /// 设备保留的非零快照标识。
    pub token: u32,
    /// 区分当前读取与上一个请求的非零批次标识。
    pub batch: u32,
    /// 日期或单流设备使用的零流标识。
    pub key: u32,
    /// 此批次倒序遍历的第一个记录索引。
    pub high_index: u32,
    /// 此批次要求完整返回的记录数。
    pub count: u8,
}

impl BatchRequest {
    /// 返回当前批次读取载荷，首轮发送额度为 `CREDIT_WINDOW`。
    pub fn payload(self) -> [u8; 18] {
        let mut payload = [0; 18];
        payload[..4].copy_from_slice(&self.token.to_le_bytes());
        payload[4..8].copy_from_slice(&self.batch.to_le_bytes());
        payload[8..12].copy_from_slice(&self.key.to_le_bytes());
        payload[12..16].copy_from_slice(&self.high_index.to_le_bytes());
        payload[16] = self.count;
        payload[17] = CREDIT_WINDOW;
        payload
    }

    /// 返回给当前快照、当前批次增加 `extra` 帧发送额度的载荷。
    pub fn credit(self, extra: u8) -> [u8; 9] {
        let mut payload = [0; 9];
        payload[..4].copy_from_slice(&self.token.to_le_bytes());
        payload[4..8].copy_from_slice(&self.batch.to_le_bytes());
        payload[8] = extra;
        payload
    }
}

/// 批次接收器接受当前序号的帧后返回的进度。
pub enum BatchProgress {
    /// 帧属于旧批次，接收期望位置保持原样。
    Ignored,
    /// 接收到有序且长度合法的数据分片。
    Data,
    /// 结束帧与收集到的数据相符，返回完整记录。
    Complete(Vec<StoredLogPayload>),
}

/// 对单批分片顺序、数据上限、记录计数和批次 CRC 进行校验。
pub struct BatchDecoder {
    /// 已发送的读取请求。
    request: BatchRequest,
    /// 当前连接的设备类型。
    profile_id: u16,
    /// 已通过长度和顺序检查的连续数据。
    data: Vec<u8>,
    /// 连续字节流中已解码的最后一个记录边界。
    parsed_bytes: usize,
    /// 已解码完整的暂存记录，仅在批次结束验证成功后提交。
    records: Vec<StoredLogPayload>,
    /// 期望收到的下一个分片序号。
    next_fragment: u16,
    /// 单批允许累积的最大原始记录编码字节数。
    max_bytes: usize,
}

impl BatchDecoder {
    /// 为 `profile_id` 的 `request` 建立有界组包缓冲，返回当前批次解码器。
    pub fn new(profile_id: u16, request: BatchRequest) -> Self {
        let max_bytes =
            usize::from(request.count) * (1 + MAX_PAYLOAD_LEN + injection_detail_len(profile_id));
        Self {
            request,
            profile_id,
            data: Vec::with_capacity(max_bytes),
            parsed_bytes: 0,
            records: Vec::with_capacity(usize::from(request.count)),
            next_fragment: 0,
            max_bytes,
        }
    }

    /// 返回当前接收完整的记录数，批次结束前仅用于展示读取进度。
    pub fn complete_record_count(&self) -> u8 {
        self.records.len() as u8
    }

    /// 处理已匹配连接、设备类型和请求序号的 `frame`。
    /// 返回接收进度，若分片缺失、重复、乱序或内容非法则返回批次错误。
    pub fn push(&mut self, frame: &DeviceFrame) -> Result<BatchProgress, BatchError> {
        let payload = frame.payload();
        if payload.len() < 4 {
            return Err(BatchError::Malformed);
        }
        if read_u32_le(payload, 0) != self.request.batch {
            return Ok(BatchProgress::Ignored);
        }

        if frame.opcode() == FrameType::HistoryExportData as u8 {
            if payload.len() <= DATA_HEADER_LEN
                || read_u16_le(payload, 4) != self.next_fragment
                || self.data.len() + payload.len() - DATA_HEADER_LEN > self.max_bytes
            {
                return Err(BatchError::Malformed);
            }
            self.data.extend_from_slice(&payload[DATA_HEADER_LEN..]);
            self.next_fragment += 1;
            self.decode_received_records()?;
            return Ok(BatchProgress::Data);
        }

        if frame.opcode() != FrameType::HistoryExportEnd as u8 || payload.len() != 10 {
            return Err(BatchError::Malformed);
        }
        BatchError::check_status(payload[4])?;
        if payload[5] != self.request.count
            || self.complete_record_count() != self.request.count
            || self.parsed_bytes != self.data.len()
            || read_u16_le(payload, 6) != self.next_fragment
            || read_u16_le(payload, 8) != crc16_modbus(&self.data)
        {
            return Err(BatchError::Malformed);
        }
        Ok(BatchProgress::Complete(std::mem::take(&mut self.records)))
    }

    /// 从累积数据中解析已收齐的记录。记录长度、数量或内容非法时返回格式错误。
    fn decode_received_records(&mut self) -> Result<(), BatchError> {
        let detail_len = injection_detail_len(self.profile_id);
        while let Some((&base_len, tail)) = self.data[self.parsed_bytes..].split_first() {
            let base_len = usize::from(base_len);
            if base_len == 0
                || base_len > MAX_PAYLOAD_LEN
                || self.complete_record_count() == self.request.count
            {
                return Err(BatchError::Malformed);
            }
            let Some(encoded) = tail.get(..base_len + detail_len) else {
                break;
            };
            let (base, detail) = encoded.split_at(base_len);
            let mut record = StoredLogPayload::decode_for_profile(self.profile_id, base)
                .map_err(|_| BatchError::Malformed)?;
            if detail_len != 0 {
                record.injection = Some(
                    InjectionLogDetail::decode(base, detail).map_err(|_| BatchError::Malformed)?,
                );
            }
            self.records.push(record);
            self.parsed_bytes += 1 + encoded.len();
        }
        Ok(())
    }
}

/// 返回 `profile_id` 的每条记录在主记录后占用的详情字节数。
fn injection_detail_len(profile_id: u16) -> usize {
    if profile_id == INJECTION_PROFILE_ID {
        INJECTION_DETAIL_LEN
    } else {
        0
    }
}
