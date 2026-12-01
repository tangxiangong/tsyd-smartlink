use crate::common::{ProtocolError, StoredLogPayload, read_u32_le};
pub(crate) const PAYLOAD_LEN: usize = 32;
pub(crate) fn supports_module(module: u8) -> bool {
    (1..=4).contains(&module)
}
pub(crate) fn supports_event(code: u16) -> bool {
    supports_module((code >> 8) as u8) && (1..=16).contains(&(code & 255))
}
pub(crate) fn decode(payload: &[u8]) -> Result<StoredLogPayload, ProtocolError> {
    if payload.len() != PAYLOAD_LEN {
        return Err(ProtocolError::InvalidPayload);
    }
    let mut log = StoredLogPayload::from_header(payload, 8)?;
    if !supports_event(log.code)
        || log.arg0 > 2
        || log.arg1 > 7
        || (log.timestamp_sec >= 86400 && log.timestamp_sec != u32::MAX)
    {
        return Err(ProtocolError::InvalidPayload);
    }
    log.date_yyyymmdd = Some(read_u32_le(payload, 12));
    Ok(log)
}
const INJECTION_MODE_NAMES: [&str; 8] = [
    "速度模式",
    "微量模式",
    "时间模式",
    "药物模式",
    "体重模式",
    "编程模式",
    "间断给药",
    "新生儿模式",
];

pub(crate) fn module_label(module: u8) -> &'static str {
    ["通道 A", "通道 B", "通道 C", "系统"]
        .get(usize::from(module.saturating_sub(1)))
        .copied()
        .unwrap_or("--")
}
pub(crate) fn event_label(code: u16) -> &'static str {
    [
        "开机",
        "关机",
        "开始输液",
        "输液暂停",
        "修改输液参数",
        "电池电量偏低",
        "电池耗尽",
        "恢复出厂设置",
        "快排开始",
        "快排停止",
        "手动bolus开始",
        "手动bolus停止",
        "阶段更新",
        "自动bolus开始",
        "自动bolus停止",
        "输液完成",
    ]
    .get(usize::from((code & 255).saturating_sub(1)))
    .copied()
    .unwrap_or("--")
}
pub(crate) fn summary(log: &StoredLogPayload) -> String {
    // Same wording as the clients' `injectionLogSummary`, so keyword
    // filtering matches what the user sees.
    let trigger = ["自动", "手动", "报警"]
        .get(usize::from(log.arg0))
        .copied()
        .unwrap_or("未知原因");
    let mode = INJECTION_MODE_NAMES
        .get(usize::from(log.arg1))
        .copied()
        .unwrap_or("未知模式");
    let mut summary = if log.code & 0xff == 4 && log.arg0 == 2 {
        format!("报警触发暂停（记录未保存报警类型）；{mode}")
    } else {
        format!("触发方式：{trigger}；{mode}")
    };
    if let Some(detail) = &log.injection {
        summary.push('；');
        summary.push_str(&detail.summary(log.arg1));
    }
    summary
}
