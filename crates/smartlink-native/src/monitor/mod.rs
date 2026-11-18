//! 监护页的原生显示层。设备状态和各模式的参数选择由上游会话提供。

mod cpr;
mod pump;
mod trend;

pub use cpr::CprMonitorPanel;
pub use pump::{InfusionMonitorPanel, SyringeMonitorPanel};

use nsh_base::theme;
use nsh_core::prelude::*;

/// 各设备监护页共用的指标属性。
#[derive(Clone, Debug, PartialEq, Props)]
pub struct MonitorMetricProps {
    /// 本地化后的指标名称。
    pub label: Prop<SharedString>,
    /// 已格式化的读数。设备未提供有效值时使用占位文本。
    pub value: Prop<SharedString>,
    /// 有效读数的单位。
    pub unit: Prop<Option<SharedString>>,
    /// 指标目标或状态说明。
    pub detail: Prop<Option<SharedString>>,
}

/// 由 CPR、输液泵和微量注射泵监护页面复用的原生指标卡。
#[component]
pub fn MonitorMetric(props: MonitorMetricProps) -> impl IntoElement {
    let value = props.value;
    view()
        .flex_1()
        .min_w(px(0.0))
        .gap_2()
        .p_3()
        .rounded(move || theme().radius)
        .border_1()
        .border_color(move || theme().border)
        .bg(move || theme().card)
        .child(
            text(move || props.label.get())
                .text_sm()
                .text_color(move || theme().muted_foreground),
        )
        .child(
            view()
                .flex_row()
                .items_center()
                .gap_1()
                .child(
                    text(move || value.get())
                        .text_size(px(28.0))
                        .font_weight(FontWeight::BOLD)
                        .text_color(move || theme().foreground),
                )
                .child(
                    text(move || {
                        if props.value.get().as_ref() == "--" {
                            SharedString::default()
                        } else {
                            props.unit.get().unwrap_or_default()
                        }
                    })
                    .text_sm()
                    .text_color(move || theme().muted_foreground),
                ),
        )
        .child(
            text(move || props.detail.get().unwrap_or_default())
                .text_xs()
                .text_color(move || theme().muted_foreground),
        )
}

/// 一组监护视图复用的读数。
#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct MetricReading {
    /// 同一容器内的稳定标识。
    pub id: SharedString,
    /// 指标名称。
    pub label: SharedString,
    /// 设备读数或占位符。
    pub value: SharedString,
    /// 读数单位。
    pub unit: Option<SharedString>,
    /// 目标或提示文字。
    pub detail: Option<SharedString>,
}

/// 设置、通道信息或编程阶段的一行。
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct ReadingLine {
    /// 同一列表内的稳定标识。
    pub id: SharedString,
    /// 左侧标题。
    pub label: SharedString,
    /// 右侧内容。
    pub value: SharedString,
}

/// 状态提示的主题色。
#[derive(Clone, Copy, Debug, Default, PartialEq, PropEnum)]
pub enum MonitorTone {
    /// 设备尚未运行或未提供数据。
    #[default]
    Muted,
    /// 当前操作模式或主要信息。
    Primary,
    /// 已运行或已确认。
    Success,
    /// 需要留意。
    Warning,
    /// 设备故障。
    Destructive,
    /// 补充信息。
    Info,
}

impl MonitorTone {
    fn color(self) -> AdaptiveColor {
        let theme = theme();
        match self {
            Self::Muted => theme.muted_foreground,
            Self::Primary => theme.primary,
            Self::Success => theme.color("success").unwrap_or(theme.primary),
            Self::Warning => theme.color("warning").unwrap_or(theme.foreground),
            Self::Destructive => theme.destructive,
            Self::Info => theme.color("info").unwrap_or(theme.primary),
        }
    }
}

/// 带语义颜色的设备状态文本。
#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct StatusText {
    /// 状态或告警内容。
    pub label: SharedString,
    /// 状态或告警级别。
    pub tone: MonitorTone,
}

fn section() -> View {
    view()
        .gap_3()
        .p_4()
        .rounded(move || {
            let theme = theme();
            theme.number("radius-card").map(px).unwrap_or(theme.radius)
        })
        .border_1()
        .border_color(move || theme().border)
        .bg(move || theme().card)
}

fn heading(label: impl IntoReactive<SharedString>) -> Text {
    text(label)
        .text_base()
        .font_weight(FontWeight::BOLD)
        .text_color(move || theme().foreground)
}

fn copy(value: impl IntoReactive<SharedString>) -> Text {
    text(value)
        .text_sm()
        .text_color(move || theme().muted_foreground)
}

/// 按主题分别合成浅色填充，避免直接透出下方不同的工作区材料。
fn tint(base: AdaptiveColor, accent: AdaptiveColor, opacity: f32) -> AdaptiveColor {
    AdaptiveColor::new(
        base.light.blend(accent.light.opacity(opacity)),
        base.dark.blend(accent.dark.opacity(opacity)),
    )
}

fn base_surface() -> AdaptiveColor {
    let theme = theme();
    theme.color("surface").unwrap_or(theme.card)
}

fn badge(status: impl Fn() -> StatusText + Copy + 'static) -> View {
    badge_body(status, false, false)
}

fn small_badge(status: impl Fn() -> StatusText + Copy + 'static) -> View {
    badge_body(status, false, true)
}

fn status_badge(status: impl Fn() -> StatusText + Copy + 'static) -> View {
    badge_body(status, true, false)
}

fn badge_body(status: impl Fn() -> StatusText + Copy + 'static, dot: bool, small: bool) -> View {
    let tone = move || status().tone;
    // 旧徽标的语义色在 Oklab 中混合，中性色填充使用 sRGB。
    let mix = move |weight| {
        let base = base_surface();
        let accent = if tone() == MonitorTone::Muted {
            theme().foreground
        } else {
            tone().color()
        };
        AdaptiveColor::new(
            accent.light.mix_oklab(base.light, weight),
            accent.dark.mix_oklab(base.dark, weight),
        )
    };
    badge_frame()
        .min_h(px(if small { 20.0 } else { 24.0 }))
        .px(px(if small { 9.0 } else { 11.0 }))
        .gap(px(6.0))
        .border_color(move || mix(0.1))
        .bg(move || {
            if tone() == MonitorTone::Muted {
                tint(base_surface(), theme().foreground, 0.08)
            } else {
                mix(0.08)
            }
        })
        .map(|frame| {
            if dot {
                // 状态点沿用设备状态色，并由同一徽标的文字说明状态。
                frame.child(
                    view()
                        .size(px(6.0))
                        .flex_none()
                        .rounded_full()
                        .bg(move || tone().color()),
                )
            } else {
                frame
            }
        })
        .child(
            badge_label(move || status().label)
                .text_size(px(if small { 12.0 } else { 14.0 }))
                .text_color(move || tone().color()),
        )
}

fn severity_badge(status: impl Fn() -> StatusText + Copy + 'static) -> View {
    let tone = move || status().tone;
    badge_frame()
        .bg(move || tone().color())
        .border_color(move || tone().color())
        .child(
            badge_label(move || status().label)
                .font_weight(FontWeight::BOLD)
                .text_color(move || {
                    let theme = theme();
                    theme
                        .color(if tone() == MonitorTone::Warning {
                            "warning-foreground"
                        } else {
                            "destructive-foreground"
                        })
                        .unwrap_or(theme.card)
                }),
        )
}

fn badge_frame() -> View {
    view()
        .flex_none()
        .min_h(px(20.0))
        .flex_row()
        .items_center()
        .justify_center()
        .rounded(move || theme().radius)
        .border_1()
        .px(px(9.0))
}

fn badge_label(value: impl IntoReactive<SharedString>) -> Text {
    text(value).text_xs().font_weight(FontWeight::SEMIBOLD)
}

/// 设备告警与其他工作区提示使用同一组明暗主题表面和边框。
fn alert_surface(tone: MonitorTone) -> (AdaptiveColor, AdaptiveColor) {
    let theme = theme();
    let (surface, border) = match tone {
        MonitorTone::Warning => ("warning-surface", "warning-border"),
        MonitorTone::Destructive => ("error-surface", "error-border"),
        _ => return (theme.card, theme.border),
    };
    (
        theme.color(surface).unwrap_or(theme.card),
        theme.color(border).unwrap_or(theme.border),
    )
}

fn notice(status: impl Fn() -> Option<StatusText> + Copy + 'static) -> AnyElement {
    let tone = move || status().map_or(MonitorTone::Muted, |status| status.tone);
    when(
        move || status().is_some(),
        move || {
            view()
                .rounded(move || theme().radius)
                .border_1()
                .border_color(move || alert_surface(tone()).1)
                .bg(move || alert_surface(tone()).0)
                .px_3()
                .py_2()
                .role(AccessibilityRole::Alert)
                .child(
                    text(move || status().map(|status| status.label).unwrap_or_default())
                        .text_sm()
                        .text_color(move || theme().foreground),
                )
        },
    )
    .into_element()
}

fn reading_line(line: impl Fn() -> ReadingLine + Copy + 'static) -> View {
    view()
        .flex_row()
        .items_center()
        .justify_between()
        .gap_3()
        .py_1()
        .border_b_1()
        .border_color(move || theme().border)
        .child(copy(move || line().label))
        .child(
            text(move || line().value)
                .text_sm()
                .text_color(move || theme().foreground),
        )
}

fn reading_lines(lines: impl Fn() -> Vec<ReadingLine> + 'static) -> AnyElement {
    each(
        lines,
        |line| line.id.clone(),
        |line, _| reading_line(move || line.get()),
    )
}
