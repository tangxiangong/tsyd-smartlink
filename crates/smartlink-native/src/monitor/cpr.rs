//! CPR 监护。运行摘要、指标、辅助传感器和趋势保持与桌面监护页一致的阅读顺序。

use nsh_base::theme;
use nsh_core::prelude::*;

use super::{
    MetricReading, MonitorTone, ReadingLine, StatusText, alert_surface, badge, base_surface, copy,
    heading, section, severity_badge, small_badge, status_badge, tint,
    trend::{TrendLabels, TrendPoint, TrendSeries, chart},
};
use crate::ui::{ReadoutSize, card_radius, readout_value, transition_fast};

/// 设备故障的标题、说明与严重程度。
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct CprFault {
    /// 告警等级和本地化名称。
    pub status: StatusText,
    /// 故障名称。
    pub title: SharedString,
    /// 故障的设备说明。
    pub detail: SharedString,
}

/// CPR 运行摘要。
#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct CprSummary {
    /// 当前运行状态。
    pub headline: StatusText,
    /// CPR 正在运行时的提示徽标。
    pub running: Option<StatusText>,
    /// 运行时间标题与已格式化的时长。
    pub runtime: Option<ReadingLine>,
    /// 设备检测到的故障。
    pub fault: Option<CprFault>,
}

/// 指标卡包含实际读数及可选的目标。
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct CprMetric {
    /// 指标的名称、实际值与单位。
    pub reading: MetricReading,
    /// 边框和浅底色表达的读数状态。
    pub tone: MonitorTone,
    /// 设备提供的目标值。
    pub target: Option<ReadingLine>,
}

/// 辅助传感器及其状态和读数。
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct CprSensor {
    /// 传感器的稳定标识。
    pub id: SharedString,
    /// 传感器名称。
    pub title: SharedString,
    /// 传感器符号。
    pub marker: SharedString,
    /// 仅支持 Wi-Fi 的说明。
    pub wifi_label: Option<SharedString>,
    /// 当前是否收到传感器数据。
    pub status: StatusText,
    /// 该传感器的读数列表。
    pub readings: Vec<MetricReading>,
}

/// CPR 监护界面的输入。
#[derive(Clone, Debug, PartialEq, Props)]
pub struct CprMonitorPanelProps {
    /// 当前运行摘要。
    pub summary: Prop<CprSummary>,
    /// 实时指标区标题。
    pub metrics_title: Prop<SharedString>,
    /// 目标与实际并排时的实际值名称。
    pub actual_label: Prop<SharedString>,
    /// 实时指标。
    pub readings: Prop<Vec<CprMetric>>,
    /// 辅助传感器区标题。
    pub sensors_title: Prop<SharedString>,
    /// 当前传输方式可显示的辅助传感器。
    pub sensors: Prop<Vec<CprSensor>>,
    /// 曲线区域的本地化标签。
    pub trend_labels: Prop<TrendLabels>,
    /// 随会话更新的真实采样。
    pub points: Prop<Vec<TrendPoint>>,
    /// 曲线名称、单位和读数类型。
    pub series: Prop<Vec<TrendSeries>>,
}

/// 原生 CPR 监护面板。
#[component]
pub fn CprMonitorPanel(props: CprMonitorPanelProps) -> impl IntoElement {
    let (readings, sensors) = (props.readings, props.sensors);
    let (labels, points, series) = (props.trend_labels, props.points, props.series);
    let width = signal(760.0_f32);
    let narrow = computed(move || width.get() < 510.0);
    view()
        .gap_5()
        .on_layout(move |bounds: &Bounds<Points>| width.set(bounds.size.width.0))
        .child(status_panel(props.summary, narrow))
        .child(when(
            move || props.summary.with(|summary| summary.fault.is_some()),
            move || fault_panel(props.summary),
        ))
        .child(
            view()
                .gap_3()
                .child(section_heading(props.metrics_title))
                .child(
                    view()
                        .grid()
                        .grid_cols(move || match width.get() {
                            width if width >= 720.0 => 4u16,
                            width if width >= 510.0 => 3,
                            _ => 2,
                        })
                        .gap(px(10.0))
                        .child(each(
                            move || readings.get(),
                            |metric| metric.reading.id.clone(),
                            move |metric, _| metric_card(metric, props.actual_label, narrow),
                        )),
                ),
        )
        .child(
            view()
                .gap_3()
                .child(section_heading(props.sensors_title))
                .child(
                    view()
                        .grid()
                        .grid_cols(move || if width.get() >= 720.0 { 2u16 } else { 1 })
                        .gap_3()
                        .child(each(
                            move || sensors.get(),
                            |sensor| sensor.id.clone(),
                            |sensor, _| sensor_card(sensor),
                        )),
                ),
        )
        .child(
            section()
                .gap_4()
                .child(
                    view()
                        .flex_row()
                        .items_center()
                        .justify_between()
                        .child(heading(move || labels.with(|label| label.title.clone())))
                        .child(when(
                            move || points.with(Vec::is_empty),
                            move || {
                                badge(move || StatusText {
                                    label: labels.with(|label| label.none.clone()),
                                    tone: MonitorTone::Muted,
                                })
                            },
                        )),
                )
                .child(when(
                    move || points.with(Vec::is_empty),
                    move || {
                        view()
                            .h(px(192.0))
                            .items_center()
                            .justify_center()
                            .rounded(move || theme().radius)
                            .border_1()
                            .border_dashed()
                            .border_color(move || theme().border)
                            .bg(move || theme().muted)
                            .child(
                                copy(move || labels.with(|label| label.empty.clone()))
                                    .font_weight(FontWeight::SEMIBOLD),
                            )
                    },
                ))
                .child(when(
                    move || !points.with(Vec::is_empty),
                    move || {
                        view()
                            .grid()
                            .grid_cols(move || if width.get() >= 980.0 { 2u16 } else { 1 })
                            .gap_3()
                            .child(each(
                                move || series.get(),
                                |series| series.kind,
                                move |series, _| chart(points, series, labels, narrow),
                            ))
                    },
                )),
        )
}

fn section_heading(label: Prop<SharedString>) -> View {
    view()
        .flex_row()
        .items_center()
        .child(crate::ui::section_title(label))
}

fn status_panel(summary: Prop<CprSummary>, narrow: Memo<bool>) -> View {
    let accent_color = move || {
        summary.with(|summary| {
            if summary.headline.tone == MonitorTone::Muted {
                theme().foreground.opacity(0.25)
            } else {
                summary.headline.tone.color()
            }
        })
    };
    section()
        .p_0()
        .style_with(move |style| {
            if narrow.get() {
                style.flex_col()
            } else {
                style.flex_row()
            }
        })
        .items_stretch()
        .justify_between()
        .gap_0()
        .overflow_hidden()
        .child(
            view()
                .flex_1()
                .min_w(px(0.0))
                .flex_row()
                .items_stretch()
                .gap_3()
                .px_4()
                .py_4()
                .child(
                    // 内嵌圆角强调条，避免在大圆角卡片（如 Android 16dp）边缘做左粗边框产生尖角裁切。
                    view()
                        .w_1()
                        .min_h(px(24.0))
                        .flex_shrink(0.0)
                        .rounded_full()
                        .bg(accent_color)
                        .accessible(false),
                )
                .child(
                    view()
                        .flex_1()
                        .min_w(px(0.0))
                        .flex_row()
                        .flex_wrap()
                        .items_center()
                        .gap_2()
                        .child(status_badge(move || {
                            summary.with(|summary| summary.headline.clone())
                        }))
                        .child(when(
                            move || summary.with(|summary| summary.running.is_some()),
                            move || {
                                status_badge(move || {
                                    summary.with(|summary| {
                                        summary
                                            .running
                                            .clone()
                                            .unwrap_or_else(|| summary.headline.clone())
                                    })
                                })
                            },
                        )),
                ),
        )
        .child(when(
            move || summary.with(|summary| summary.runtime.is_some()),
            move || {
                view()
                    .min_w(px(168.0))
                    .style_with(move |style| {
                        if narrow.get() {
                            style
                                .flex_row()
                                .items_center()
                                .justify_between()
                                .border_t(px(1.0))
                        } else {
                            style.items_end().justify_center().border_l(px(1.0))
                        }
                    })
                    .gap_1()
                    .px_5()
                    .py_3()
                    .border_color(move || theme().border)
                    .bg(move || tint(theme().card, theme().muted, 0.45))
                    .child(
                        copy(move || {
                            summary.with(|summary| {
                                summary
                                    .runtime
                                    .as_ref()
                                    .map(|row| row.label.clone())
                                    .unwrap_or_default()
                            })
                        })
                        .text_xs()
                        .font_weight(FontWeight::MEDIUM),
                    )
                    .child(
                        heading(move || {
                            summary.with(|summary| {
                                summary
                                    .runtime
                                    .as_ref()
                                    .map(|row| row.value.clone())
                                    .unwrap_or_default()
                            })
                        })
                        .text_2xl()
                        .font_weight(FontWeight::SEMIBOLD)
                        .tabular_nums(),
                    )
            },
        ))
}

fn fault_panel(summary: Prop<CprSummary>) -> View {
    let tone = move || {
        summary.with(|summary| {
            summary
                .fault
                .as_ref()
                .map_or(MonitorTone::Destructive, |fault| fault.status.tone)
        })
    };
    view()
        .gap_2()
        .px(px(14.0))
        .py_3()
        .rounded(move || theme().radius)
        .border_1()
        .border_color(move || {
            if tone() == MonitorTone::Warning {
                tone().color().opacity(0.4)
            } else {
                alert_surface(tone()).1
            }
        })
        .bg(move || {
            if tone() == MonitorTone::Warning {
                tone().color().opacity(0.1)
            } else {
                alert_surface(tone()).0
            }
        })
        .role(AccessibilityRole::Alert)
        .child(
            view()
                .flex_row()
                .items_center()
                .gap_2()
                .child(severity_badge(move || {
                    summary.with(|summary| {
                        summary
                            .fault
                            .as_ref()
                            .map(|fault| fault.status.clone())
                            .unwrap_or_default()
                    })
                }))
                .child(
                    heading(move || {
                        summary.with(|summary| {
                            summary
                                .fault
                                .as_ref()
                                .map(|fault| fault.title.clone())
                                .unwrap_or_default()
                        })
                    })
                    .text_sm()
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(move || tone().color()),
                ),
        )
        .child(
            text(move || {
                summary.with(|summary| {
                    summary
                        .fault
                        .as_ref()
                        .map(|fault| fault.detail.clone())
                        .unwrap_or_default()
                })
            })
            .text_sm()
            .font_weight(FontWeight::MEDIUM)
            .text_color(move || theme().foreground.opacity(0.7)),
        )
}

fn metric_card(
    metric: ReadSignal<CprMetric>,
    _actual_label: Prop<SharedString>,
    narrow: Memo<bool>,
) -> View {
    let compared = computed(move || metric.with(|metric| metric.target.is_some()));
    let is_mode = metric.with_untracked(|metric| metric.reading.id.as_ref() == "mode");
    transition_fast(
        section()
            // 两列时，模式标题占满一行，紧随其后的是实际设备指标。
            .col_span(move || if is_mode && narrow.get() { 2u16 } else { 1 })
            .min_w(px(0.0))
            .min_h(px(112.0))
            .p(px(14.0))
            .gap_2()
            .overflow_hidden()
            // 正常读数保持中性，只有需要留意或无效的读数使用告警表面。
            .border_color(move || metric.with(|metric| alert_surface(metric.tone).1))
            .bg(move || {
                metric.with(|metric| match metric.tone {
                    MonitorTone::Warning | MonitorTone::Destructive => alert_surface(metric.tone).0,
                    _ => base_surface(),
                })
            }),
    )
    .child(
        view()
            .flex_row()
            .items_center()
            .gap(px(6.0))
            .child(when(
                move || {
                    metric.with(|metric| {
                        !matches!(metric.tone, MonitorTone::Muted | MonitorTone::Primary)
                    })
                },
                move || {
                    view()
                        .w(px(6.0))
                        .h(px(6.0))
                        .rounded_full()
                        .flex_shrink(0.0)
                        .bg(move || metric.with(|metric| metric.tone.color()))
                        .accessible(false)
                },
            ))
            .child(
                copy(move || metric.with(|metric| metric.reading.label.clone()))
                    .text_xs()
                    .font_weight(FontWeight::MEDIUM),
            ),
    )
    // 数值读数固定使用 Secondary 档位（28pt semibold），不因是否存在目标值跳变；模式为文字标签，使用 20pt 避免英文长模式名挤高卡片。
    .child(view().flex_1().justify_center().child(if is_mode {
        text(move || metric.with(|metric| metric.reading.value.clone()))
            .text_xl()
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(move || theme().foreground)
            .into_element()
    } else {
        readout_value(
            move || metric.with(|metric| metric.reading.value.clone()),
            move || metric.with(|metric| metric.reading.unit.clone()),
            ReadoutSize::Secondary,
        )
        .into_element()
    }))
    .child(when(
        move || compared.get(),
        move || {
            view()
                .flex_row()
                .items_center()
                .justify_between()
                .gap_2()
                .pt_1()
                .border_t_1()
                .border_color(move || theme().border.opacity(0.6))
                .child(
                    copy(move || {
                        metric.with(|metric| {
                            metric
                                .target
                                .as_ref()
                                .map(|target| target.label.clone())
                                .unwrap_or_default()
                        })
                    })
                    .text_xs()
                    .font_weight(FontWeight::MEDIUM),
                )
                .child(
                    text(move || {
                        metric.with(|metric| {
                            metric
                                .target
                                .as_ref()
                                .map(|target| target.value.clone())
                                .unwrap_or_default()
                        })
                    })
                    .text_xs()
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(move || theme().muted_foreground)
                    .tabular_nums(),
                )
        },
    ))
}

fn sensor_card(sensor: ReadSignal<CprSensor>) -> View {
    let color = move || {
        let tone = if sensor.with(|sensor| sensor.wifi_label.is_some()) {
            MonitorTone::Info
        } else {
            MonitorTone::Warning
        };
        tone.color()
    };
    section()
        .min_w(px(0.0))
        .min_h(px(136.0))
        .flex_row()
        .gap_4()
        .child(
            view()
                .w(px(48.0))
                .h(px(48.0))
                .flex_none()
                .items_center()
                .justify_center()
                .rounded(card_radius)
                .border_1()
                .border_color(move || color().opacity(0.25))
                .bg(move || color().opacity(0.1))
                .child(
                    heading(move || sensor.with(|sensor| sensor.marker.clone()))
                        .text_color(color),
                ),
        )
        .child(
            view()
                .flex_1()
                .min_w(px(0.0))
                .gap_3()
                .child(
                    view()
                        .flex_row()
                        .flex_wrap()
                        .items_center()
                        .justify_between()
                        .gap_2()
                        .child(
                            heading(move || sensor.with(|sensor| sensor.title.clone())).text_sm(),
                        )
                        .child(
                            view()
                                .flex_row()
                                .items_center()
                                .gap_1()
                                .child(when(
                                    move || sensor.with(|sensor| sensor.wifi_label.is_some()),
                                    move || {
                                        small_badge(move || StatusText {
                                            label: sensor.with(|sensor| {
                                                sensor.wifi_label.clone().unwrap_or_default()
                                            }),
                                            tone: MonitorTone::Info,
                                        })
                                    },
                                ))
                                .child(small_badge(move || {
                                    sensor.with(|sensor| sensor.status.clone())
                                })),
                        ),
                )
                .child(view().grid().grid_cols(2u16).gap_3().child(each(
                    move || sensor.with(|sensor| sensor.readings.clone()),
                    |reading| reading.id.clone(),
                    |reading, _| {
                        view()
                            .gap_1()
                            .child(readout_value(
                                move || reading.with(|reading| reading.value.clone()),
                                move || reading.with(|reading| reading.unit.clone()),
                                ReadoutSize::Secondary,
                            ))
                            .child(
                                copy(move || reading.with(|reading| reading.label.clone()))
                                    .text_xs()
                                    .font_weight(FontWeight::MEDIUM),
                            )
                    },
                ))),
        )
}
