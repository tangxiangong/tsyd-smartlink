//! 解析光电传感器的实时报警原因和触发快照。

// 光电报警历史保存触发时的 20 字节快照，16 位字段按小端序读取。
fn optical_alarm_u16(p: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes([p[offset], p[offset + 1]])
}

fn optical_alarm_channel_reason(status: u8, depth: u8) -> u8 {
    match status {
        4 => 3,
        1 if depth > 72 => 4,
        1 | 2 => 0,
        _ => 5,
    }
}

pub(super) fn optical_alarm_live_valid(arg0: u16, detail: u16) -> bool {
    let id = arg0 & 0xff;
    let reason = arg0 >> 8;
    let mask = detail & 3;
    let measured = detail >> 2;
    if !(1..=3).contains(&id) || reason > 7 {
        return false;
    }
    match reason {
        0 => detail == 0,
        1 => {
            mask == if id == 1 {
                3
            } else if id == 2 {
                1
            } else {
                2
            }
        }
        2 => {
            id == 1
                && (detail & 0xff) <= 72
                && (detail >> 8) <= 72
                && (detail & 0xff).abs_diff(detail >> 8) > 2
        }
        3..=5 => id == 1 && mask != 0 && (5..=255).contains(&measured),
        6 => id == 1 && mask != 0 && (10..=255).contains(&measured),
        7 => id == 1 && mask == 3 && (5..=255).contains(&measured),
        _ => false,
    }
}

pub(super) fn optical_alarm_snapshot_valid(p: &[u8]) -> bool {
    if p.len() != 20
        || p[4] > 3
        || p[5] > 3
        || p[17] > 3
        || p[4] & !p[5] != 0
        || !optical_alarm_live_valid(optical_alarm_u16(p, 0), optical_alarm_u16(p, 2))
    {
        return false;
    }
    let mask = p[17];
    let detail = optical_alarm_u16(p, 2);
    let limit = optical_alarm_u16(p, 18);
    if p[1] == 0 {
        return mask == 0 && limit == 0;
    }
    if p[1] == 1 {
        return limit == 20 && detail & 3 == u16::from(mask) && p[4] & mask == 0;
    }
    if p[1] == 2 {
        return mask == 3
            && p[4] == 3
            && p[8] == 1
            && p[9] == 1
            && p[6] <= 72
            && p[7] <= 72
            && p[6].abs_diff(p[7]) > 2
            && limit == 2
            && detail == (u16::from(p[6]) | (u16::from(p[7]) << 8));
    }
    if detail & 3 != u16::from(mask) || p[4] & mask != mask {
        return false;
    }
    if p[1] == 6 {
        return limit == 10
            && p[16] >= 10
            && detail >> 2 == u16::from(p[16])
            && mask == p[4]
            && (0..2).all(|ch| p[4] & (1 << ch) == 0 || p[8 + ch] == 2);
    }
    if limit != 5 {
        return false;
    }
    let mut measured = 0;
    let mut reason = 0;
    for ch in 0..2 {
        if mask & (1 << ch) == 0 {
            continue;
        }
        let candidate = optical_alarm_channel_reason(p[8 + ch], p[6 + ch]);
        if candidate == 0 || p[14 + ch] < 5 {
            return false;
        }
        measured = measured.max(p[14 + ch]);
        reason = if reason == 0 || reason == candidate {
            candidate
        } else {
            7
        };
    }
    p[1] == reason && detail >> 2 == u16::from(measured)
}

fn optical_alarm_channel(mask: u16) -> &'static str {
    match mask {
        1 => "A路",
        2 => "B路",
        _ => "A/B路",
    }
}

pub(super) fn optical_alarm_live_summary(arg0: u16, detail: u16) -> String {
    if !optical_alarm_live_valid(arg0, detail) {
        return "光耦报警原因数据无效".into();
    }
    let reason = arg0 >> 8;
    let channel = optical_alarm_channel(detail & 3);
    let measured = detail >> 2;
    let prefix = if arg0 & 0xff == 1 {
        "光耦故障"
    } else {
        "光耦警告"
    };
    match reason {
        0 => format!("{prefix}：报警已触发，触发诊断未保留"),
        1 if measured == 0 => format!("{prefix}：{channel}通信离线，接收超时门限20 ms"),
        1 => format!(
            "{prefix}：{channel}通信离线，{}{} ms未收到通过校验的数据帧（门限20 ms）",
            if measured == 16383 { "至少" } else { "已" },
            measured
        ),
        2 => format!(
            "{prefix}：A={} mm，B={} mm，偏差{} mm，超过2 mm",
            detail & 0xff,
            detail >> 8,
            (detail & 0xff).abs_diff(detail >> 8)
        ),
        _ => {
            let label = match reason {
                3 => "位型错误",
                4 => "有效状态深度超出0～72 mm",
                5 => "未知或组合采样状态",
                6 => "无有效遮挡",
                _ => "多种采样异常",
            };
            let limit = if reason == 6 { 10 } else { 5 };
            format!("{prefix}：{channel}{label}，连续{measured}次检查（门限{limit}次）")
        }
    }
}

pub(super) fn optical_alarm_snapshot_summary(p: &[u8]) -> String {
    if !optical_alarm_snapshot_valid(p) {
        return "光耦报警原因数据无效".into();
    }
    let mut text = optical_alarm_live_summary(optical_alarm_u16(p, 0), optical_alarm_u16(p, 2));
    for ch in 0..2 {
        let name = if ch == 0 { "A" } else { "B" };
        if p[5] & (1 << ch) == 0 {
            text.push_str(&format!("；{name}[未收到数据]"));
            continue;
        }
        let online = p[4] & (1 << ch) != 0;
        let status = match p[8 + ch] {
            1 if p[6 + ch] <= 72 => "有效".into(),
            1 => "深度超量程".into(),
            2 => "无有效遮挡".into(),
            4 => "位型错误".into(),
            other => format!("未知或组合状态0x{other:02X}"),
        };
        let depth = if online && p[8 + ch] == 1 && p[6 + ch] <= 72 {
            format!("深度{} mm", p[6 + ch])
        } else {
            format!("深度不可用（缓存{} mm）", p[6 + ch])
        };
        let age = optical_alarm_u16(p, 10 + 2 * ch);
        text.push_str(&format!(
            "；{name}[{}，{status}，{depth}，帧龄{}{age} ms，异常{}次检查]",
            if online { "在线" } else { "离线" },
            if age == u16::MAX { "至少" } else { "" },
            p[14 + ch]
        ));
    }
    text
}

#[cfg(test)]
mod tests {
    use crate::common::StoredLogPayload;
    use crate::devices::cpr::LogEventPayload;

    fn history(data: &[u8]) -> [u8; 31] {
        let mut p = [0; 31];
        p[4] = 1;
        p[5] = 6;
        p[6..8].copy_from_slice(&0x060bu16.to_le_bytes());
        p[10] = data.len() as u8;
        p[11..11 + data.len()].copy_from_slice(data);
        p
    }
    #[test]
    fn optical_trigger_snapshots_and_live_reasons_match_firmware() {
        let cases: &[(&[u8], &str)] = &[
            (
                &[
                    1, 2, 20, 24, 3, 3, 20, 24, 1, 1, 0, 0, 0, 0, 0, 0, 0, 3, 2, 0,
                ],
                "偏差4 mm",
            ),
            (
                &[
                    2, 1, 81, 0, 2, 3, 20, 20, 1, 1, 20, 0, 0, 0, 0, 0, 0, 1, 20, 0,
                ],
                "A路通信离线",
            ),
            (
                &[
                    3, 1, 82, 0, 1, 3, 20, 20, 1, 1, 0, 0, 20, 0, 0, 0, 0, 2, 20, 0,
                ],
                "B路通信离线",
            ),
            (
                &[
                    1, 3, 21, 0, 3, 3, 60, 20, 4, 1, 0, 0, 0, 0, 5, 0, 0, 1, 5, 0,
                ],
                "A路位型错误",
            ),
            (
                &[
                    1, 3, 22, 0, 3, 3, 20, 60, 1, 4, 0, 0, 0, 0, 0, 5, 0, 2, 5, 0,
                ],
                "B路位型错误",
            ),
            (
                &[
                    1, 4, 21, 0, 3, 3, 73, 20, 1, 1, 0, 0, 0, 0, 5, 0, 0, 1, 5, 0,
                ],
                "深度超出0～72 mm",
            ),
            (
                &[
                    1, 5, 21, 0, 3, 3, 30, 20, 8, 1, 0, 0, 0, 0, 5, 0, 0, 1, 5, 0,
                ],
                "未知或组合采样状态",
            ),
            (
                &[
                    1, 6, 43, 0, 3, 3, 20, 20, 2, 2, 0, 0, 0, 0, 0, 0, 10, 3, 10, 0,
                ],
                "无有效遮挡",
            ),
            (
                &[
                    1, 7, 23, 0, 3, 3, 60, 73, 4, 1, 0, 0, 0, 0, 5, 5, 0, 3, 5, 0,
                ],
                "多种采样异常",
            ),
            (
                &[
                    1, 1, 3, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 3, 20, 0,
                ],
                "通信离线",
            ),
            (
                &[1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
                "触发诊断未保留",
            ),
        ];
        for &(data, expected) in cases {
            let stored =
                StoredLogPayload::decode_for_profile(crate::common::CPR_PROFILE_ID, &history(data))
                    .unwrap();
            assert!(
                stored
                    .summary_for_profile(crate::common::CPR_PROFILE_ID)
                    .contains(expected),
                "{}",
                stored.summary_for_profile(crate::common::CPR_PROFILE_ID)
            );
            let frame = [1, 6, 0x0b, 6, data[0], data[1], data[2], data[3]];
            let live = LogEventPayload::decode(&frame).unwrap();
            assert!(live.summary().contains(expected));
            let mut canonical = frame;
            canonical[1] = 1;
            canonical[2] = 0x0b + data[0];
            canonical[3] = 1;
            assert!(
                LogEventPayload::decode(&canonical)
                    .unwrap()
                    .summary()
                    .contains(expected)
            );
            assert_eq!(stored.arg0, live.arg0);
            assert_eq!(stored.arg1, live.arg1);
        }
        let original = cases[0].0;
        for (offset, value) in [(1, 8), (4, 4), (8, 2), (17, 1), (18, 3), (6, 73)] {
            let mut bad = original.to_vec();
            bad[offset] = value;
            assert!(
                StoredLogPayload::decode_for_profile(crate::common::CPR_PROFILE_ID, &history(&bad))
                    .is_err()
            );
        }
        for data in [&[1][..], &[2][..], &[3][..], &original[..19]] {
            assert!(
                StoredLogPayload::decode_for_profile(crate::common::CPR_PROFILE_ID, &history(data))
                    .is_err()
            );
        }
        assert!(LogEventPayload::decode(&[1, 6, 11, 6, 1, 2, 20, 21]).is_err());
        assert!(LogEventPayload::decode(&[1, 6, 11, 6, 2, 3, 21, 0]).is_err());
    }
}
