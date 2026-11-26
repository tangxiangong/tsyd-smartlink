//! 监护页的原生显示层。设备状态和各模式的参数选择由上游会话提供。

mod cpr;
mod pump;
mod trend;

pub use cpr::CprMonitorPanel;
pub use pump::{InfusionMonitorPanel, SyringeMonitorPanel};

use nsh_base::theme;
use nsh_core::prelude::*;

use crate::ui::{
    BadgeSize, BadgeVariant, ReadoutSize, Tone, badge as ui_badge, heading as ui_heading,
    muted as ui_muted, notice as ui_notice, panel as ui_panel, readout_value,
    status_badge as ui_status_badge, surface as ui_surface, tint as ui_tint,
};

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
    let unit = props.unit;
    ui_panel()
        .flex_1()
        .min_w(px(0.0))
        .gap_2()
        .p_3()
        .child(
            text(move || props.label.get())
                .text_xs()
                .font_weight(FontWeight::MEDIUM)
                .text_color(move || theme().muted_foreground),
        )
        .child(readout_value(
            move || value.get(),
            move || {
                if value.get().as_ref() == "--" {
                    None
                } else {
                    unit.get()
                }
            },
            ReadoutSize::Secondary,
        ))
        .child(when(
            move || props.detail.with(|d| d.as_ref().is_some_and(|s| !s.is_empty())),
            move || {
                text(move || props.detail.get().unwrap_or_default())
                    .text_xs()
                    .text_color(move || theme().muted_foreground)
            },
        ))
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

/// 状态提示的主题色（保持对外 PropEnum 名称兼容）。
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

impl From<MonitorTone> for Tone {
    fn from(value: MonitorTone) -> Self {
        match value {
            MonitorTone::Muted => Self::Muted,
            MonitorTone::Primary => Self::Primary,
            MonitorTone::Success => Self::Success,
            MonitorTone::Warning => Self::Warning,
            MonitorTone::Destructive => Self::Destructive,
            MonitorTone::Info => Self::Info,
        }
    }
}

impl MonitorTone {
    fn color(self) -> AdaptiveColor {
        Tone::from(self).color()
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
    ui_panel().gap_3().p_4()
}

fn heading(label: impl IntoReactive<SharedString>) -> Text {
    ui_heading(label)
}

fn copy(value: impl IntoReactive<SharedString>) -> Text {
    ui_muted(value)
}

fn tint(base: AdaptiveColor, accent: AdaptiveColor, opacity: f32) -> AdaptiveColor {
    ui_tint(base, accent, opacity)
}

fn base_surface() -> AdaptiveColor {
    ui_surface()
}

fn badge(status: impl Fn() -> StatusText + Copy + 'static) -> View {
    ui_badge(
        move || status().label,
        move || Tone::from(status().tone),
        BadgeVariant::Tinted,
        BadgeSize::Md,
    )
}

fn small_badge(status: impl Fn() -> StatusText + Copy + 'static) -> View {
    ui_badge(
        move || status().label,
        move || Tone::from(status().tone),
        BadgeVariant::Tinted,
        BadgeSize::Sm,
    )
}

fn status_badge(status: impl Fn() -> StatusText + Copy + 'static) -> View {
    ui_status_badge(move || status().label, move || Tone::from(status().tone))
}

fn severity_badge(status: impl Fn() -> StatusText + Copy + 'static) -> View {
    ui_badge(
        move || status().label,
        move || Tone::from(status().tone),
        BadgeVariant::Solid,
        BadgeSize::Sm,
    )
}

fn alert_surface(tone: MonitorTone) -> (AdaptiveColor, AdaptiveColor) {
    Tone::from(tone).alert_surface()
}

fn notice(status: impl Fn() -> Option<StatusText> + Copy + 'static) -> AnyElement {
    let tone = move || status().map_or(Tone::Muted, |status| Tone::from(status.tone));
    when(
        move || status().is_some(),
        move || {
            ui_notice(
                move || status().map(|status| status.label).unwrap_or_default(),
                tone,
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
