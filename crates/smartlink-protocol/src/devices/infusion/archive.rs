use crate::common::{ProtocolError, StoredLogPayload};
pub(crate) const PAYLOAD_LEN: usize = 12;
pub(crate) fn supports_module(module: u8) -> bool {
    (1..=super::LOG_MODULE_COUNT).contains(&usize::from(module))
}
pub(crate) fn supports_event(code: u16) -> bool {
    matches!(code,0x0101..=0x0102 | 0x0105..=0x0107 | 0x0109..=0x010A | 0x0201..=0x0214)
}
pub(crate) fn decode(payload: &[u8]) -> Result<StoredLogPayload, ProtocolError> {
    if payload.len() != PAYLOAD_LEN {
        return Err(ProtocolError::InvalidPayload);
    }
    let log = StoredLogPayload::from_header(payload, 8)?;
    if !supports_event(log.code) {
        return Err(ProtocolError::InvalidPayload);
    }
    Ok(log)
}
pub(crate) fn module_label(module: u8) -> &'static str {
    match module {
        1 => "输液操作",
        2 => "输液报警",
        _ => "输液泵",
    }
}
pub(crate) fn event_label(code: u16) -> &'static str {
    match code {
        0x0101 => "开机",
        0x0102 => "关机",
        0x0103 => "开始冲洗",
        0x0104 => "冲洗完成",
        0x0105 => "开始输注",
        0x0106 => "停止输注",
        0x0107 => "开始预充",
        0x0108 => "停止预充",
        0x0109 => "开始 Bolus",
        0x010A => "停止 Bolus",
        0x010B => "静音",
        0x010C => "修改速度",
        0x010D => "开始反抽",
        0x010E => "停止反抽",
        0x0201 => "下气泡报警",
        0x0202 => "泵门开启",
        0x0203 => "下游阻塞",
        0x0204 => "上游阻塞",
        0x0205 => "输液完成",
        0x0206 => "输液速度异常",
        0x0207 => "电池电量耗尽",
        0x0208 => "主从通信异常",
        0x0209 => "上气泡传感器故障",
        0x020A => "上压力传感器故障",
        0x020B => "温度过高",
        0x020C => "系统故障",
        0x020D => "泵故障",
        0x020E => "上气泡报警",
        0x020F => "下气泡传感器故障",
        0x0210 => "下压力传感器故障",
        0x0211 => "电池电量低",
        0x0212 => "加热器故障",
        0x0213 => "交流电源断开",
        0x0214 => "长时间未操作",
        _ => "输液泵日志",
    }
}

pub(crate) fn summary(code: u16, arg0: u16, arg1: u16) -> String {
    let event = event_label(code);
    if matches!(code, 0x0201..=0x0214) {
        return format!("设备报警：{event}");
    }
    let decimal_ml = |value: u16| format!("{}.{:01} mL", value / 10, value % 10);
    match code {
        0x0103 => format!("开始冲洗：速度 {}/h", decimal_ml(arg0)),
        0x0104 => format!("冲洗完成：冲洗量 {}", decimal_ml(arg0)),
        0x0105 => {
            let mode = match arg0 {
                0 => Some("滴数模式"),
                1 => Some("容量模式"),
                2 => Some("体重模式"),
                3 => Some("药物模式"),
                4 => Some("编程模式"),
                5 => Some("时间容量模式"),
                6 => Some("新生儿模式"),
                7 => Some("微量模式"),
                _ => None,
            };
            mode.map_or_else(
                || "开始输注".to_string(),
                |mode| format!("开始输注：{mode}"),
            )
        }
        0x0106 => format!("停止输注：累计输注 {}", decimal_ml(arg0)),
        0x0107 => format!("开始预充：速度 {}/h", decimal_ml(arg0)),
        0x0109 if arg1 > 0 => format!(
            "开始 Bolus：速度 {}/h，单次剂量 {} mL",
            decimal_ml(arg0),
            arg1
        ),
        0x0109 => format!("开始 Bolus：速度 {}/h", decimal_ml(arg0)),
        0x010C => format!("修改速度：{}/h", decimal_ml(arg0)),
        0x010D => format!("开始反抽：速度 {}/h", decimal_ml(arg0)),
        0x010E => format!("停止反抽：反抽量 {}", decimal_ml(arg0)),
        _ => format!("输液泵操作：{event}"),
    }
}
