//! 解析 CPR 日志目录和报警明细，按事件类型校验快照并显示固件的原始语义。

use super::optical_alarm::{
    optical_alarm_live_summary, optical_alarm_live_valid, optical_alarm_snapshot_summary,
    optical_alarm_snapshot_valid,
};
use crate::common::{read_u16_le, read_u32_le};

pub(crate) fn active_alarm_name(id: u8) -> &'static str {
    match id {
        1 => "位置传感器异常",
        2 => "位置传感器 A 异常",
        3 => "位置传感器 B 异常",
        4 => "电机故障",
        5 => "低电量警告",
        6 => "无线连接失败",
        7 => "电池耗尽",
        8 => "呼末 CO₂ 模组未连接",
        9 => "按压异常",
        10 => "通气异常",
        11 => "电池通信异常",
        12 => "系统错误：主从 SPI 通信异常",
        _ => "设备报警",
    }
}

pub(crate) fn mcc_history_details_valid(code: u16, flags: u16, p: &[u8]) -> bool {
    if flags & 0x8000 != 0 {
        return p.len() == 12 && matches!(code, 0x0101 | 0x0105..=0x0107);
    }
    match code {
        0x060b => {
            flags == 0
                && (optical_alarm_snapshot_valid(p) || (p.len() == 1 && (4..=12).contains(&p[0])))
        }
        0x0708 => p.len() == 2 && p[0] <= 1,
        0x0709 | 0x070a => p.is_empty(),
        0x0403 => p.len() == 4 && p[0] <= 1 && p[1] <= 1,
        0x0109 if flags & 8 != 0 => {
            p.len() == 18
                && p[0] == 1
                && p[1] <= 3
                && p[2] <= 4
                && p[3] <= 6
                && p[4] <= 10
                && p[5] <= 3
                && p[8] <= 3
                && p[9] <= 3
                && ((p[3] <= 1) == (p[4] == 0))
        }
        0x0104 | 0x0105 => false,
        0x0103 | 0x0301 => p.len() == 8,
        0x0204 => p.len() == 8 && (1..=2).contains(&p[6]) && (3..=5).contains(&p[7]),
        0x0203 | 0x0501 => p.len() == 10,
        0x0303 => p.len() == 8 && p[6] <= 2,
        0x0606 => p.len() == 8 && p[0] == 2 && (1..=8).contains(&p[1]),
        0x060a => p.len() == 4 || (p.len() == 20 && p[0] == 6 && p[1] == 10),
        0x0703 => p.len() == 6,
        0x0704 | 0x0705 | 0x0609 => p.len() == 1,
        _ => true,
    }
}

pub(crate) fn mcc_history_summary(code: u16, flags: u16, p: &[u8]) -> String {
    let modes = [
        "15:2",
        "30:2",
        "50:2",
        "CCV",
        "连续按压",
        "未知模式",
        "儿童",
    ];
    let faults = [
        "按压故障停机",
        "传感器故障",
        "传感器失联",
        "下压深度异常",
        "下压无进展",
        "回弹超时",
        "归位命令超时",
        "归位传感器故障",
        "归位运动超时",
        "停止超时",
        "启动命令超时",
        "连续无效按压",
        "电机失联",
        "启动位置不满足",
        "电机反向异常",
        "运动安全越界",
        "按压频率持续超差",
        "重复超深",
    ];
    let mode = |v: u8| *modes.get(usize::from(v)).unwrap_or(&"未知模式");
    let fault = |v: u16| *faults.get(usize::from(v)).unwrap_or(&"按压故障停机");
    if flags & 0x8000 != 0 && p.len() == 12 {
        let seconds = read_u32_le(p, 6);
        let duration = format!(
            "{:02}:{:02}:{:02}",
            seconds / 3600,
            seconds / 60 % 60,
            seconds % 60
        );
        return match code {
            0x0101 => format!("{} {}", fault(read_u16_le(p, 10)), duration),
            0x0106 => format!("通气中止 {duration}"),
            0x0105 | 0x0107 => {
                let event = if code == 0x0105 {
                    "按压启动"
                } else {
                    "按压停止"
                };
                let mut text = format!(
                    "{} {} {} {}.{} {}",
                    event,
                    mode(p[0]),
                    read_u16_le(p, 2),
                    p[1] / 10,
                    p[1] % 10,
                    read_u16_le(p, 4)
                );
                if code == 0x0107 {
                    text.push(' ');
                    text.push_str(&duration);
                }
                text
            }
            _ => "记录损坏".into(),
        };
    }
    match code {
        0x0606 if p.len() == 8 && p[0] == 2 => {
            let before = read_u16_le(p, 2);
            let after = read_u16_le(p, 4);
            match p[1] {
                1 => format!("模式修改 {}->{}", mode(before as u8), mode(after as u8)),
                3 => format!(
                    "深度修改 {}.{}->{}.{}",
                    before / 10,
                    before % 10,
                    after / 10,
                    after % 10
                ),
                2 | 4 | 5 | 6 => {
                    let name = match p[1] {
                        2 => "频率修改",
                        4 => "潮气量修改",
                        5 => "音量修改",
                        _ => "亮度修改",
                    };
                    format!("{name} {before}->{after}")
                }
                7 => "恢复出厂设置完成".into(),
                8 => "时间修改".into(),
                _ => "记录损坏".into(),
            }
        }
        0x060a if p.len() >= 4 && p[0] == 6 && p[1] == 10 => {
            let reason = match read_u16_le(p, 2) {
                1 => "缺少有效标定",
                2 => "驱动器故障",
                3 => "位置未到位",
                4 => "运动无进展",
                5 => "运动超时",
                _ => "未记录具体原因",
            };
            if p.len() == 20 {
                format!("气道阀故障：{reason}，位置反馈 ADC {}", read_u16_le(p, 18))
            } else {
                format!("气道阀故障：{reason}")
            }
        }
        0x0204 if p.len() == 8 && (3..=5).contains(&p[7]) => {
            let reason = ["位置未到位", "运动无进展", "运动超时"][usize::from(p[7] - 3)];
            format!(
                "{reason}，本次已走 {} 步，耗时 {} ms，第 {} 次重试",
                read_u16_le(p, 4),
                read_u32_le(p, 0),
                p[6]
            )
        }
        0x0502 if p.len() == 4 => wireless_module_fault_summary(read_u16_le(p, 0)),
        0x0605 if p.len() == 8 && p[0] == 5 => match read_u16_le(p, 4) {
            0x0101 => "等待 SPI 总线锁超时",
            0x0102 => "SPI 收发失败",
            0x0103 => "指令已发出，等待从控板应答超时",
            0x0104 => "开机时主从通信自检失败",
            0x0105 => "持续未收到有效 SPI 帧，从控板离线",
            0x0106 => "主从链路同步失败",
            _ => "主从通信异常，记录未提供可识别的原因",
        }
        .into(),
        0x060a if p.len() >= 4 => {
            let names = [
                "外设",
                "RTC",
                "日志Flash",
                "操作屏",
                "按压电机",
                "通气风扇",
                "气道阀",
                "光耦A",
                "光耦B",
                "LED板A",
                "LED板B",
                "电量计",
                "从控板",
                "CO2",
                "Wi-Fi",
                "蓝牙",
                "PO50B",
                "蜂鸣器",
                "手柄",
                "开关键",
                "ADC监测",
            ];
            let states = [
                "状态未知",
                "初始化完成",
                "已连接",
                "连接中断",
                "已开启",
                "已关闭",
                "已连接",
                "已断开",
                "已启动",
                "已停止",
                "故障",
                "恢复连接",
            ];
            format!(
                "{}{}",
                names.get(usize::from(p[0])).unwrap_or(&"外设"),
                states.get(usize::from(p[1])).unwrap_or(&"状态未知")
            )
        }
        0x0501 if p.len() == 10 => {
            let names = ["无线", "Wi-Fi", "蓝牙", "PO50B"];
            format!(
                "{}{}",
                names.get(usize::from(p[0])).unwrap_or(&"无线"),
                if p[3] != 0 {
                    "已连接"
                } else if p[2] != 0 {
                    "已断开"
                } else {
                    "已关闭"
                }
            )
        }
        0x0203 if p.len() == 10 => format!(
            "{}，设定潮气量 {} mL，估算输出 {} mL，耗时 {} ms",
            if flags & 4 != 0 {
                "通气中止"
            } else {
                "通气完成"
            },
            read_u16_le(p, 0),
            read_u16_le(p, 2),
            read_u16_le(p, 8)
        ),
        0x0103 if p.len() == 8 => format!(
            "按压参数 {} {}.{}",
            u16::from(p[3]) | (u16::from(p[5]) << 8),
            p[1] / 10,
            p[1] % 10
        ),
        0x0109 if flags & 8 != 0 => {
            if !mcc_history_details_valid(code, flags, p) {
                return "归位诊断数据无效".into();
            }
            let mode = ["开机归位", "启动归位", "停止归位", "停稳确认"][usize::from(p[1])];
            let reason = [
                "完成",
                "等待采样超时",
                "采样过期或缺失",
                "采样状态无效",
                "双通道偏差超限",
                "串口接收恢复中",
                "位置校验失败",
                "归位超时或越界",
                "速度指令超时",
                "电机通信故障",
                "已取消",
            ][usize::from(p[4])];
            format!("{mode}：{reason}，耗时 {} ms", read_u16_le(p, 6))
        }
        0x010a if p.len() == 8 && p[0] == 3 => {
            let value = read_u16_le(p, 2);
            let length = read_u16_le(p, 4);
            let timeout = read_u16_le(p, 6);
            match p[1] {
                0 if timeout > 0 => format!("发出指令后 {timeout} ms 内未收到电机应答"),
                0 if length > 0 => format!("电机回包无法解析，收到 {length} 字节"),
                1 => format!("已发送转速指令 {value} rpm"),
                2 => format!("收到电机状态回包，状态字 0x{value:02X}"),
                _ => "记录未提供可识别的通信明细".into(),
            }
        }
        0x0102 if p.len() == 8 => format!("目标深度 {} mm，反馈深度 {} mm", p[1], p[2]),
        0x0101 if p.len() == 8 => format!(
            "{}{}，目标深度 {} mm，记录深度 {} mm",
            if p[0] == 255 { "启动被拒绝 " } else { "" },
            fault(read_u16_le(p, 6)),
            p[1],
            p[2]
        ),
        0x0301 if p.len() == 8 => format!("剩余电量 {}%，电压 {} mV", p[1], read_u16_le(p, 2)),
        0x0303 if p.len() == 8 => {
            let name = match p[6] {
                0 => "停止充电",
                1 => "开始充电",
                2 => "充电完成",
                _ => return "记录损坏".into(),
            };
            if p[7] & 1 != 0 {
                format!("{} {}", name, p[1])
            } else {
                name.into()
            }
        }
        0x0701 if !p.is_empty() => if p[0] != 0 {
            "手柄已插入"
        } else {
            "手柄已拔出"
        }
        .into(),
        0x0702 if !p.is_empty() => if p[0] != 0 {
            "手柄供电开启"
        } else {
            "手柄供电关闭"
        }
        .into(),
        0x0703 if p.len() == 6 => format!(
            "手柄参数 {} {} {}.{} {}",
            mode(p[0]),
            read_u16_le(p, 4),
            p[1] / 10,
            p[1] % 10,
            read_u16_le(p, 2)
        ),
        0x0704 | 0x0705 if p.len() == 1 => format!(
            "{}{}",
            if code == 0x0704 {
                "手柄启动"
            } else {
                "手柄停止"
            },
            if p[0] == 0 {
                "请求已受理"
            } else {
                "请求被拒绝"
            }
        ),
        0x0609 if p.len() == 1 => if p[0] == 1 {
            "用户关机"
        } else {
            "关机取消"
        }
        .into(),
        0x060b if p.len() == 20 => optical_alarm_snapshot_summary(p),
        0x060b if p.len() == 1 => active_alarm_name(p[0]).into(),
        0x0403 if p.len() == 4 => co2_state_summary(read_u16_le(p, 0), read_u16_le(p, 2)),
        0x0708 if p.len() == 2 => if p[0] == 1 {
            "手柄供电开启失败"
        } else {
            "手柄供电关闭失败"
        }
        .into(),
        0x0707 if p.len() == 1 && p[0] == 1 => "手柄连接建立失败".into(),
        0x0707 if p.len() == 1 && p[0] == 2 => "手柄接收溢出".into(),
        0x0602 => "设备开机".into(),
        0x0109 => "按压头归位完成".into(),
        0x0603 if p.len() == 8 => {
            system_hardware_fault_summary(read_u16_le(p, 0), read_u16_le(p, 2))
        }
        0x0607 if p.len() == 4 => log_storage_fault_summary(read_u16_le(p, 0), read_u16_le(p, 2)),
        0x0601 if p.len() == 8 => format!("启动自检用时 {} ms", read_u16_le(p, 0)),
        _ => log_event_label(code, 0, 0).into(),
    }
}

pub(crate) fn active_alarm_live_details_valid(arg0: u16, detail: u16) -> bool {
    optical_alarm_live_valid(arg0, detail) || ((4..=12).contains(&arg0) && detail == 0)
}

pub(crate) fn log_event_summary(code: u16, arg0: u16, arg1: u16) -> String {
    let first = (arg0 & 0x00FF) as u8;
    let second = (arg0 >> 8) as u8;
    let third = (arg1 & 0x00FF) as u8;
    let fourth = (arg1 >> 8) as u8;

    match code {
        0x0110 => "按压异常".into(),
        0x0306 => "电池通信异常".into(),
        0x0405 => "通气异常".into(),
        0x060b if arg0 & 0xff <= 3 => optical_alarm_live_summary(arg0, arg1),
        0x060b => active_alarm_name(arg0 as u8).into(),
        0x0708 => "手柄供电控制失败".into(),
        0x0709 => "手柄供电控制恢复".into(),
        0x070a => "手柄通信恢复".into(),
        0x010c..=0x010e => optical_alarm_live_summary(arg0, arg1),
        0x010f => "电机故障".into(),
        0x0304 => "低电量警告".into(),
        0x0305 => "电池耗尽".into(),
        0x0404 => "呼末 CO₂ 模组未连接".into(),
        0x0503 => "无线连接失败".into(),

        0x0101 => press_fault_summary(first, second, third, fourth),
        0x0102 => format!(
            "按压参数异常：目标深度 {} mm，实际深度 {} mm",
            second, third
        ),
        0x0103 => format!("按压深度已由 {} mm 调整为 {} mm", second, third),
        0x0104 => format!(
            "本次按压：目标 {} mm，实际 {} mm；目标频率 {} bpm，实际 {} bpm",
            first, second, third, fourth
        ),
        0x0105 => "工作模式已切换".into(),
        0x0106 => "按压与通气的联动状态发生变化".into(),
        0x0107 => "按压已停止".into(),
        0x0108 => "光耦传感器通信已恢复".into(),
        0x0109 => "按压归位状态发生变化".into(),
        0x010A if arg1 > 0 => format!("电机回包无法解析，收到 {arg1} 字节"),
        0x010A => "实时记录未包含通信明细，请查看设备历史日志".into(),
        0x010B => "光耦传感器数据异常，请检查各通道状态".into(),
        0x0201 => "通气机构报告故障，请检查风扇、阀门和连接".into(),
        0x0202 => format!("通气设置已更新，设定潮气量 {} mL", arg0),
        0x0204 => "气道定位未完成，设备正在重试".into(),
        0x0203 => format!("通气输出：设定 {} mL，估算输出 {} mL", arg0, arg1),
        0x0301 => format!("{}号电池剩余电量 {}%", first, second),
        0x0302 => format!("{}号电池连接状态发生变化，剩余电量 {}%", first, second),
        0x0303 => format!("{}号电池充电状态发生变化，剩余电量 {}%", first, second),
        0x0401 => "二氧化碳传感器报告故障".into(),
        0x0402 => "二氧化碳监测收到新数据".into(),
        0x0403 => co2_state_summary(arg0, arg1),
        0x0501 => wireless_state_summary(arg0, arg1),
        0x0502 => wireless_module_fault_summary(arg0),
        0x0601 if arg0 > 0 => format!("系统初始化完成，用时 {} ms", arg0),
        0x0601 => "系统初始化已完成".into(),
        0x0602 => "设备已开机".into(),
        0x0603 => system_hardware_fault_summary(arg0, arg1),
        0x0604 if arg1 > 0 => {
            format!("主控与从控通信已建立，自检用时 {} ms", arg1)
        }
        0x0604 => "主控与从控通信已建立".into(),
        0x0605 => "系统错误：主从 SPI 通信异常，请检查连接".into(),
        0x0606 => "操作员执行了一项设备操作".into(),
        0x0607 => log_storage_fault_summary(arg0, arg1),
        0x0608 => "操作界面执行失败，请重试或检查屏幕连接".into(),
        0x0609 if arg0 == 2 => "安全关机因日志保存失败而取消，设备继续运行".into(),
        0x0609 => "设备已确认安全关机，正在保存日志并关闭外设".into(),
        0x060A => peripheral_state_summary(arg0, arg1),
        0x0701 if first == 0 => "手柄已拔出".into(),
        0x0701 => "手柄已接入".into(),
        0x0702 if first == 0 => "手柄电源已关闭".into(),
        0x0702 => "手柄电源已开启".into(),
        0x0703 => format!("手柄已更新设置，频率 {} bpm", arg1),
        0x0704 => "已收到手柄启动操作".into(),
        0x0705 => "已收到手柄停止操作".into(),
        0x0706 => "已收到手柄关机操作".into(),
        0x0707 => "手柄通信异常，请检查连接".into(),
        _ => unreachable!("日志事件在解码时已经过目录校验"),
    }
}

fn press_fault_summary(
    marker_or_mode: u8,
    reason_or_depth: u8,
    target_or_actual: u8,
    actual: u8,
) -> String {
    if marker_or_mode != 0xFF {
        return format!(
            "按压机构异常：目标深度 {} mm，实际深度 {} mm",
            reason_or_depth, target_or_actual
        );
    }

    match reason_or_depth {
        1 => "启动被拒绝：光耦传感器故障，电机未启动".into(),
        2 => "启动被拒绝：光耦传感器离线，电机未启动".into(),
        12 => "启动被拒绝：按压电机通信异常，电机未启动".into(),
        13 => format!(
            "启动被拒绝：初始位置不安全（当前 {} mm），电机未启动",
            actual
        ),
        _ => "启动被拒绝，电机未启动".into(),
    }
}

fn wireless_module_fault_summary(arg0: u16) -> String {
    let target_mask = arg0 as u8;
    let failures = (arg0 >> 8) as u8;
    let targets = [(0x01, "Wi-Fi"), (0x02, "桌面蓝牙"), (0x04, "PO50B")]
        .into_iter()
        .filter_map(|(mask, label)| (target_mask & mask != 0).then_some(label))
        .collect::<Vec<_>>();
    let target_text = if targets.is_empty() {
        "共享无线模组".to_string()
    } else {
        targets.join("、")
    };
    format!("{target_text}连续 {failures} 次启动失败，设备已断电并停止自动重试")
}

fn co2_state_summary(arg0: u16, arg1: u16) -> String {
    let online = arg0 & 0x00FF != 0;
    let known = arg0 & 0xFF00 != 0;

    if arg1 != 0 {
        let reason = co2_error_reason(arg1);
        if online {
            format!("二氧化碳传感器在线，但通信数据异常：{reason}")
        } else {
            format!("二氧化碳传感器已离线：{reason}")
        }
    } else if !known {
        "二氧化碳传感器状态尚未确认".into()
    } else if online {
        "二氧化碳传感器已连接".into()
    } else {
        "二氧化碳传感器已离线".into()
    }
}

fn co2_error_reason(code: u16) -> &'static str {
    match code {
        0x0001 => "串口接收失败",
        0x0002 => "串口发送失败",
        0x0004 => "串口帧接收超时",
        0x0008 => "连续 3 秒未收到完整有效数据",
        0x0201 => "通信缓冲区不足",
        0x0202 => "数据帧长度异常",
        0x0203 => "数据帧校验失败",
        0x0204 => "参数编号异常",
        0x0205 => "收到未知数据帧",
        _ => "未识别的通信异常",
    }
}

fn wireless_state_summary(arg0: u16, arg1: u16) -> String {
    let transport = (arg0 & 0x00FF) as u8;
    let target = arg0 & 0xFF00 != 0;
    let actual = arg1 & 0x00FF != 0;
    let connected = arg1 & 0xFF00 != 0;
    let label = match transport {
        1 => "Wi-Fi",
        2 => "桌面蓝牙",
        3 => "PO50B血氧仪",
        _ => "无线外设",
    };

    if connected {
        format!("{label}已连接")
    } else if actual && transport == 3 {
        format!("{label}已开启，正在等待血氧仪")
    } else if actual {
        format!("{label}已开启，等待连接")
    } else if target {
        format!("{label}正在启动或恢复")
    } else {
        format!("{label}已关闭")
    }
}

fn peripheral_state_summary(arg0: u16, arg1: u16) -> String {
    let id = (arg0 & 0x00FF) as u8;
    let state = (arg0 >> 8) as u8;
    let peripheral = match id {
        1 => "实时时钟",
        2 => "日志 Flash",
        3 => "操作屏",
        4 => "按压电机",
        5 => "通气风扇",
        6 => "气道阀",
        7 => "A路光耦",
        8 => "B路光耦",
        9 => "A路 LED 板",
        10 => "B路 LED 板",
        11 => "电池电量计",
        12 => "从控板",
        13 => "二氧化碳传感器",
        14 => "Wi-Fi",
        15 => "桌面蓝牙",
        16 => "PO50B血氧仪",
        17 => "蜂鸣器",
        18 => "有线手柄",
        19 => "开关机键",
        20 => "模拟量监测",
        _ => "外设",
    };
    let state_text = match state {
        1 => "已初始化",
        2 => "已上线",
        3 => "已离线",
        4 => "已开启",
        5 => "已关闭",
        6 => "已连接",
        7 => "已断开",
        8 => "正在工作",
        9 => "已空闲",
        10 => "发生故障",
        11 => "已恢复",
        _ => "状态异常",
    };

    if state == 10 && arg1 != 0 {
        format!("{peripheral}{state_text}，原因 {arg1}")
    } else {
        format!("{peripheral}{state_text}")
    }
}

fn log_storage_fault_summary(arg0: u16, arg1: u16) -> String {
    if arg0 & 0x0100 == 0 {
        return "日志 Flash 未响应，请检查芯片供电和连接".into();
    }
    match arg1 as i16 {
        -84 => "日志文件系统元数据损坏，已停止持久化并保留现场数据".into(),
        -5 => "日志 Flash 读取失败，请检查芯片连接".into(),
        -22 => "日志文件系统配置不匹配，已停止持久化".into(),
        -12 => "日志文件系统初始化内存不足，已停止持久化".into(),
        _ => "日志文件系统挂载失败，已停止持久化并保留现场数据".into(),
    }
}

pub(crate) fn log_module_label(module: u8) -> &'static str {
    match module {
        1 => "按压控制",
        2 => "通气控制",
        3 => "电池管理",
        4 => "CO2监测",
        5 => "无线通信",
        6 => "系统",
        7 => "有线手柄",
        _ => unreachable!("日志模块在解码时已经过目录校验"),
    }
}

pub(crate) fn log_event_label(code: u16, arg0: u16, arg1: u16) -> &'static str {
    match code {
        0x0110 => "按压异常",
        0x0306 => "电池通信异常",
        0x0405 => "通气异常",
        0x060b => active_alarm_name(arg0 as u8),
        0x0708 => "手柄供电控制失败",
        0x0709 => "手柄供电控制恢复",
        0x070a => "手柄通信恢复",
        0x010c => "位置传感器异常",
        0x010d => "位置传感器 A 异常",
        0x010e => "位置传感器 B 异常",
        0x010f => "电机故障",
        0x0304 => "低电量警告",
        0x0305 => "电池耗尽",
        0x0404 => "呼末 CO₂ 模组未连接",
        0x0503 => "无线连接失败",

        0x0101 => "按压硬件故障",
        0x0102 => "按压参数异常",
        0x0103 => "按压参数变更",
        0x0104 => "按压周期记录",
        0x0105 => "按压模式变更",
        0x0106 => "按压通气联动",
        0x0107 => "按压停止",
        0x0108 => "按压传感器就绪",
        0x0109 => "按压归位",
        0x010A => "电机通信",
        0x010B => "按压传感器异常",
        0x0201 => "通气硬件故障",
        0x0202 => "通气参数变更",
        0x0204 => "气道切换重试",
        0x0203 => "通气输出记录",
        0x0301 => "低电量",
        0x0302 => "电池热插拔",
        0x0303 => "充电状态",
        0x0401 => "CO2硬件故障",
        0x0402 => "CO2采样",
        0x0403 => "CO2状态变更",
        0x0501 => "无线链路状态",
        0x0502 => "无线模组故障",
        0x0601 => "初始化完成",
        0x0602 => "开机",
        0x0603 => system_hardware_fault_event_label(arg0, arg1),
        0x0604 => "从控通信就绪",
        0x0605 => "系统错误：主从 SPI 通信异常",
        0x0606 => "用户操作",
        0x0607 => "日志存储故障",
        0x0608 => "操作界面故障",
        0x0609 => "安全关机",
        0x060A => "外设状态",
        0x0701 => "手柄热插拔",
        0x0702 => "手柄电源变更",
        0x0703 => "手柄参数设置",
        0x0704 => "手柄启动",
        0x0705 => "手柄停止",
        0x0706 => "手柄关机",
        0x0707 => "手柄通信异常",
        _ => unreachable!("日志事件在解码时已经过目录校验"),
    }
}

fn system_hardware_fault_event_label(arg0: u16, arg1: u16) -> &'static str {
    match arg0 {
        0xE001 => "系统异常处理故障",
        0xE101 => "处理器不可屏蔽中断",
        0xE102 => "处理器硬故障",
        0xE103 => "处理器内存故障",
        0xE104 => "处理器总线故障",
        0xE105 => "处理器用法故障",
        0xE201 => "任务栈溢出",
        0xE202 => "系统内存不足",
        0xE203 => "系统配置故障",
        0xE204 => "任务看门狗超时",
        _ => match (arg1 & 0x00FF) as u8 {
            1 => "按压电机自检故障",
            2 => "光耦传感器自检故障",
            3 => "LED板自检故障",
            4 => "通气风扇自检故障",
            5 => "从控板通信自检故障",
            _ => "系统硬件故障",
        },
    }
}

fn system_hardware_fault_summary(arg0: u16, arg1: u16) -> String {
    match arg0 {
        0xE001 => "系统进入异常处理并复位".into(),
        0xE101 => "处理器发生不可屏蔽中断并复位".into(),
        0xE102 => "处理器发生硬故障并复位".into(),
        0xE103 => "处理器发生内存管理故障并复位".into(),
        0xE104 => "处理器发生总线故障并复位".into(),
        0xE105 => "处理器发生用法故障并复位".into(),
        0xE201 => "FreeRTOS 任务栈溢出，系统已复位".into(),
        0xE202 => "FreeRTOS 动态内存分配失败，系统已复位".into(),
        0xE203 => "系统配置断言失败，系统已复位".into(),
        0xE204 => watchdog_timeout_summary(arg1),
        _ => match (arg1 & 0x00FF) as u8 {
            1 => "按压电机自检失败，请检查电机供电和通信连接".into(),
            2 => "光耦传感器自检失败，请检查传感器板供电和通信连接".into(),
            3 => "LED板自检失败，请检查LED板供电和通信连接".into(),
            4 => "通气风扇自检失败，请检查风扇供电和控制连接".into(),
            5 => "从控板 SPI 通信自检失败，请检查从控板供电和 SPI 连接".into(),
            _ => "系统硬件故障，记录未包含具体外设归因".into(),
        },
    }
}

fn watchdog_timeout_summary(task_mask: u16) -> String {
    const TASKS: &[(u16, &str)] = &[
        (1 << 0, "按压控制"),
        (1 << 1, "光耦采集"),
        (1 << 2, "操作界面"),
        (1 << 3, "电池管理"),
        (1 << 4, "从控通信"),
        (1 << 5, "日志存储"),
        (1 << 6, "调试通信"),
    ];
    let tasks = TASKS
        .iter()
        .filter_map(|(bit, label)| (task_mask & bit != 0).then_some(*label))
        .collect::<Vec<_>>();
    if tasks.is_empty() {
        "系统因任务看门狗超时复位，未记录超时任务".into()
    } else {
        format!("系统因任务看门狗超时复位，超时任务：{}", tasks.join("、"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::devices::cpr::SUPPORTED_LOG_EVENT_CODES;

    #[test]
    fn optical_start_reject_and_co2_silence_are_readable() {
        assert_eq!(
            log_event_summary(0x0101, 0x02FF, 0x001E),
            "启动被拒绝：光耦传感器离线，电机未启动"
        );
        assert_eq!(
            log_event_summary(0x0403, 0x0100, 0x0008),
            "二氧化碳传感器已离线：连续 3 秒未收到完整有效数据"
        );
    }

    #[test]
    fn every_supported_event_has_a_human_readable_facade_adapter() {
        assert_eq!(SUPPORTED_LOG_EVENT_CODES.len(), 55);

        for &code in SUPPORTED_LOG_EVENT_CODES {
            let label = log_event_label(code, 0, 0);
            let summary = log_event_summary(code, 0, 0);

            assert!(!label.is_empty(), "event 0x{code:04X} has no label");
            assert!(!summary.is_empty(), "event 0x{code:04X} has no summary");
            for forbidden in [
                "未知事件",
                "未识别",
                "payload",
                "crc",
                "参数0",
                "参数1",
                "0x",
            ] {
                assert!(
                    !label.contains(forbidden) && !summary.contains(forbidden),
                    "event 0x{code:04X} leaked facade token {forbidden}"
                );
            }
        }
    }

    #[test]
    fn log_storage_fault_explains_corrupt_metadata() {
        assert_eq!(
            log_event_summary(0x0607, 0x0102, 0xFFAC),
            "日志文件系统元数据损坏，已停止持久化并保留现场数据"
        );
    }
}
