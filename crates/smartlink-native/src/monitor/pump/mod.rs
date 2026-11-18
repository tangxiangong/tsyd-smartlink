//! 输液泵与微量注射泵保留共同的监护层级，装置与侧栏指标按机型布局。

mod diagram;
mod program;

use std::time::{Duration, Instant};

use nsh_base::{progress, theme};
use nsh_core::prelude::*;

use self::program::{ProgramReadings, stage_panel};
use super::{
    MetricReading, MonitorTone, ReadingLine, StatusText, badge, copy, heading, notice, section,
    status_badge, tint,
};

/// 压力读数及设备报警上限。
#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct PressureReading {
    /// 压力指标名称。
    pub label: SharedString,
    /// 当前压力，单位 kPa。
    pub value: Option<f32>,
    /// 上限，单位 kPa。
    pub limit: Option<f32>,
    /// 低压等级文字。
    pub low: SharedString,
    /// 中压等级文字。
    pub medium: SharedString,
    /// 高压等级文字。
    pub high: SharedString,
    /// 包含真实读数和显示范围的读屏文字。
    pub description: Option<SharedString>,
}

/// 单个泵或通道的监护读数。
#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct PumpReading {
    /// 稳定的泵或通道标识。
    pub id: u32,
    /// 治疗模式或通道名称。
    pub title: SharedString,
    /// 当前操作状态。
    pub state: Option<StatusText>,
    /// 特殊输注状态。
    pub special: Option<StatusText>,
    /// 设备不处于待机并报告治疗数据时显示输液读数。
    pub active: bool,
    /// 当前注射器是否装接。
    pub installed: bool,
    /// 输注速度。
    pub rate: MetricReading,
    /// 此模式的滴速读数。
    pub drops: Option<MetricReading>,
    /// 温度设置和值。
    pub temperature: Vec<ReadingLine>,
    /// 温度读数区域的名称。
    pub temperature_label: Option<SharedString>,
    /// 剩余时间标题。
    pub remaining_label: SharedString,
    /// 设备最后一次报告的已格式化剩余时间。
    pub remaining: SharedString,
    /// 正在运行时可用于显示本地倒计时的秒数。
    pub countdown_seconds: Option<u32>,
    /// 装置名称和品牌。
    pub brand: Option<ReadingLine>,
    /// 注射器装配说明。
    pub setup: Option<SharedString>,
    /// 药物名称。
    pub drug: Option<SharedString>,
    /// 装置示意的读屏说明。
    pub diagram_label: SharedString,
    /// 装置剩余液体比例，范围 0 到 1。
    pub fill_fraction: Option<f32>,
    /// 每轮流量动画的毫秒数。设备未在输注时为空。
    pub flow_ms: Option<f32>,
    /// 当前压力与报警上限。
    pub pressure: PressureReading,
    /// 累计量与预置量。
    pub volumes: Vec<MetricReading>,
    /// 剩余剂量说明。
    pub volume_remaining: Option<SharedString>,
    /// 已确认的进度百分比。设备未提供读数时为空。
    pub completion: Option<f32>,
    /// 已本地化的进度文字。
    pub completion_label: SharedString,
    /// 模式的附加参数。
    pub details: Vec<ReadingLine>,
    /// 启用编程模式时显示的阶段。
    pub program: Option<ProgramReadings>,
}

/// 输液泵监护的输入。
#[derive(Clone, Debug, PartialEq, Props)]
pub struct InfusionMonitorPanelProps {
    /// 当前输液泵的读数。
    pub reading: Prop<PumpReading>,
}

/// 原生输液泵监护面板。
#[component]
pub fn InfusionMonitorPanel(props: InfusionMonitorPanelProps) -> impl IntoElement {
    pump_panel(move || props.reading.get(), None)
}

/// 微量注射泵监护的输入。
#[derive(Clone, Debug, PartialEq, Props)]
pub struct SyringeMonitorPanelProps {
    /// 在线且已连接的通道。
    pub readings: Prop<Vec<PumpReading>>,
    /// 机型或通道数校验失败的说明。
    pub problem: Prop<Option<StatusText>>,
    /// 共享资源中的注射器图。
    pub apparatus_url: Prop<SharedString>,
}

/// 原生微量注射泵监护面板。
#[component]
pub fn SyringeMonitorPanel(props: SyringeMonitorPanelProps) -> impl IntoElement {
    let (readings, problem, apparatus_url) = (props.readings, props.problem, props.apparatus_url);
    view()
        .pb_16()
        .child(notice(move || problem.get()))
        .child(when(
            move || problem.with(Option::is_none),
            move || {
                // 只显示在线通道。通道告警继续由工作区统一汇总和展示。
                view().gap_6().child(each(
                    move || readings.get(),
                    |reading| reading.id,
                    move |reading, _| pump_panel(move || reading.get(), Some(apparatus_url)),
                ))
            },
        ))
}

fn pump_panel(
    read: impl Fn() -> PumpReading + 'static,
    syringe_url: Option<Prop<SharedString>>,
) -> View {
    let reading = computed(read);
    let active = computed(move || reading.with(|reading| reading.active));
    let fill = computed(move || {
        reading
            .with(|reading| reading.fill_fraction)
            .filter(|value| value.is_finite())
    });
    let flow = computed(move || {
        reading
            .with(|reading| reading.flow_ms)
            .filter(|value| value.is_finite() && *value > 0.0)
    });
    let label = computed(move || reading.with(|reading| reading.diagram_label.clone()));
    let installed = computed(move || reading.with(|reading| reading.installed));
    let syringe = syringe_url.is_some();
    let diagram = match syringe_url {
        Some(source) => diagram::syringe(source, installed, fill, flow, label),
        None => diagram::infusion(active, fill, flow, label),
    };
    let program = computed(move || reading.with(|reading| reading.program.clone()));
    let treatment = section()
        .w_full()
        .min_h(px(240.0))
        .items_center()
        .shadow_sm()
        .gap(px(11.0))
        .py(px(14.0))
        .border_color(move || tint(theme().border, MonitorTone::Success.color(), 0.3))
        .child(
            view()
                .w_full()
                .max_w(px(896.0))
                .gap(px(11.0))
                .child(
                    view()
                        .min_h(px(44.0))
                        .items_center()
                        .justify_center()
                        .child(when(
                            move || syringe || active.get(),
                            move || {
                                countdown(
                                    move || reading.with(|reading| reading.remaining_label.clone()),
                                    move || reading.with(|reading| reading.remaining.clone()),
                                    move || reading.with(|reading| reading.countdown_seconds),
                                )
                            },
                        )),
                )
                .child(setup_line(reading))
                .child(treatment_stage(reading, diagram, syringe))
                .child(when(
                    move || syringe || active.get(),
                    move || volumes(reading),
                ))
                .child(when(
                    move || !reading.with(|reading| reading.details.is_empty()),
                    move || detail_grid(reading),
                ))
                .child(when(
                    move || program.with(Option::is_some),
                    move || stage_panel(program, syringe),
                )),
        );

    view()
        .min_w(px(0.0))
        .gap_3()
        .child(heading_line(reading, syringe))
        .child(treatment)
}

fn heading_line(reading: Memo<PumpReading>, syringe: bool) -> View {
    view()
        .min_h(px(44.0))
        .flex_row()
        .items_center()
        .gap_3()
        .child(
            view()
                .flex_row()
                .items_center()
                .gap_2()
                .child(
                    view()
                        .w(px(4.5))
                        .h(px(26.0))
                        .rounded_full()
                        .bg(move || theme().primary),
                )
                .child(
                    heading(move || reading.with(|reading| reading.title.clone()))
                        .text_size(px(27.0))
                        .font_weight(FontWeight::BLACK)
                        .letter_spacing(px(-0.9))
                        .text_color(move || theme().primary),
                ),
        )
        .child(
            view()
                .h(px(2.0))
                .flex_1()
                .bg_linear_to_r()
                .gradient_from(move || theme().primary.opacity(0.42))
                .gradient_to(move || theme().border),
        )
        .child(when(move || syringe, move || state_badge(reading, false)))
        .child(when(
            move || reading.with(|reading| reading.special.is_some()),
            move || {
                badge(move || reading.with(|reading| reading.special.clone().unwrap_or_default()))
            },
        ))
        .child(when(move || !syringe, move || state_badge(reading, true)))
}

fn state_badge(reading: Memo<PumpReading>, dot: bool) -> impl IntoElement {
    let state = move || reading.with(|reading| reading.state.clone().unwrap_or_default());
    when(
        move || reading.with(|reading| reading.state.is_some()),
        move || {
            if dot {
                status_badge(state)
            } else {
                badge(state)
            }
        },
    )
}

fn setup_line(reading: Memo<PumpReading>) -> View {
    view()
        .min_h(px(20.0))
        .flex_row()
        .flex_wrap()
        .items_baseline()
        .justify_center()
        .gap_2()
        .child(when(
            move || reading.with(|reading| reading.brand.is_some()),
            move || {
                view()
                    .flex_row()
                    .items_baseline()
                    .gap_2()
                    .child(
                        copy(move || {
                            reading.with(|reading| {
                                reading
                                    .brand
                                    .as_ref()
                                    .map(|brand| brand.label.clone())
                                    .unwrap_or_default()
                            })
                        })
                        .text_size(px(11.0))
                        .font_weight(FontWeight::EXTRA_BOLD),
                    )
                    .child(
                        heading(move || {
                            reading.with(|reading| {
                                reading
                                    .brand
                                    .as_ref()
                                    .map(|brand| brand.value.clone())
                                    .unwrap_or_default()
                            })
                        })
                        .text_size(px(12.0))
                        .font_weight(FontWeight::BLACK),
                    )
            },
        ))
        .child(when(
            move || reading.with(|reading| reading.setup.is_some()),
            move || {
                copy(move || reading.with(|reading| reading.setup.clone().unwrap_or_default()))
                    .text_size(px(11.0))
                    .font_weight(FontWeight::EXTRA_BOLD)
            },
        ))
}

fn treatment_stage(reading: Memo<PumpReading>, diagram: View, syringe: bool) -> View {
    let width = signal(780.0_f32);
    let arrangement = computed(move || match width.get() {
        width if width >= 700.0 => 3_i16,
        width if width >= 510.0 => 2,
        _ => 1,
    });
    let pressure_value = computed(move || reading.with(|reading| reading.pressure.clone()));
    let rate = move || {
        rate_readout(
            computed(move || reading.with(|reading| Some(reading.rate.clone()))),
            syringe,
        )
    };
    let left = view()
        .min_w(px(0.0))
        .gap_4()
        .style_with(move |side| {
            if syringe || arrangement.get() < 3 {
                side.items_center()
            } else {
                side.items_start()
            }
        })
        .child(when(
            move || syringe || reading.with(|reading| reading.active),
            rate,
        ))
        .child(when(
            move || !syringe,
            move || pressure(pressure_value, false),
        ));
    let right = view()
        .min_w(px(0.0))
        .gap_4()
        .style_with(move |side| {
            if syringe || arrangement.get() < 3 {
                side.items_center()
            } else {
                side.items_end()
            }
        })
        .child(if syringe {
            pressure(pressure_value, true).into_element()
        } else {
            view()
                .items_end()
                .gap_3()
                .child(when(
                    move || reading.with(|reading| reading.drops.is_some()),
                    move || {
                        rate_readout(
                            computed(move || reading.with(|reading| reading.drops.clone())),
                            false,
                        )
                        .items_end()
                    },
                ))
                .child(when(
                    move || reading.with(|reading| !reading.temperature.is_empty()),
                    move || temperatures(reading),
                ))
                .into_element()
        });

    view()
        .grid()
        .grid_template_columns(move || -> SharedString {
            match arrangement.get() {
                3 if syringe && width.get() >= 850.0 => "160px minmax(320px, 416px) 160px".into(),
                3 if syringe => "128px minmax(256px, 352px) 128px".into(),
                3 => "176px minmax(256px, 288px) 176px".into(),
                2 => "repeat(2, minmax(0px, 1fr))".into(),
                _ => "minmax(0px, 1fr)".into(),
            }
        })
        .gap_4()
        .items_center()
        .justify_center()
        .on_layout(move |layout: &Bounds<Points>| width.set(layout.size.width.0))
        .child(
            left.col_start(1i16)
                .row_start(move || if arrangement.get() == 3 { 1i16 } else { 2 }),
        )
        .child(
            view()
                .relative()
                .items_center()
                .justify_center()
                .col_start(move || if arrangement.get() == 3 { 2i16 } else { 1 })
                .col_span(move || if arrangement.get() == 2 { 2u16 } else { 1 })
                .row_start(1i16)
                .child(diagram)
                .child(when(
                    move || reading.with(|reading| reading.drug.is_some()),
                    move || {
                        text(move || {
                            reading.with(|reading| reading.drug.clone().unwrap_or_default())
                        })
                        .absolute()
                        .bottom(px(0.0))
                        .self_center()
                        .text_size(px(13.0))
                        .font_weight(FontWeight::BLACK)
                        .text_color(move || theme().primary)
                    },
                )),
        )
        .child(right.col_start(move || arrangement.get()).row_start(
            move || match arrangement.get() {
                3 => 1i16,
                2 => 2,
                _ => 3,
            },
        ))
}

fn rate_readout(reading: Memo<Option<MetricReading>>, centered: bool) -> View {
    view()
        .when(centered, |rate| rate.items_center())
        .gap(px(3.5))
        .child(
            copy(move || {
                reading.with(|reading| {
                    reading
                        .as_ref()
                        .map(|reading| reading.label.clone())
                        .unwrap_or_default()
                })
            })
            .text_size(px(11.0))
            .font_weight(FontWeight::EXTRA_BOLD)
            .letter_spacing(px(0.8)),
        )
        .child(
            view()
                .flex_row()
                .items_baseline()
                .gap(px(3.5))
                .child(
                    heading(move || {
                        reading.with(|reading| {
                            reading
                                .as_ref()
                                .map(|reading| reading.value.clone())
                                .unwrap_or_default()
                        })
                    })
                    .text_size(px(30.0))
                    .font_weight(FontWeight::BLACK)
                    .tabular_nums()
                    .letter_spacing(px(-1.0)),
                )
                .child(
                    copy(move || {
                        reading.with(|reading| {
                            reading
                                .as_ref()
                                .and_then(|reading| reading.unit.clone())
                                .unwrap_or_default()
                        })
                    })
                    .text_size(px(10.0))
                    .font_weight(FontWeight::EXTRA_BOLD),
                ),
        )
}

fn temperatures(reading: Memo<PumpReading>) -> View {
    view()
        .flex_row()
        .items_center()
        .justify_end()
        .gap_3()
        .max_w(px(176.0))
        .label(move || {
            reading.with(|reading| reading.temperature_label.clone().unwrap_or_default())
        })
        .child(diagram::thermometer())
        .child(view().flex_1().min_w(px(0.0)).child(each(
            move || reading.with(|reading| reading.temperature.clone()),
            |line| line.id.clone(),
            |line, index| {
                view()
                    .min_w(px(0.0))
                    .flex_row()
                    .items_baseline()
                    .justify_between()
                    .gap_2()
                    .py_1()
                    .border_t(move || px(if index.get() == 0 { 0.0 } else { 1.0 }))
                    .border_color(move || theme().border)
                    .child(
                        copy(move || line.with(|line| line.label.clone()))
                            .text_size(px(11.0))
                            .font_weight(FontWeight::EXTRA_BOLD),
                    )
                    .child(
                        heading(move || line.with(|line| line.value.clone()))
                            .text_lg()
                            .font_weight(FontWeight::BLACK)
                            .tabular_nums(),
                    )
            },
        )))
}

fn countdown(
    label: impl Fn() -> SharedString + 'static,
    reported: impl Fn() -> SharedString + 'static,
    seconds: impl Fn() -> Option<u32> + 'static,
) -> View {
    let source = computed(seconds);
    let remaining = signal(None::<u32>);
    // 只在设备更新剩余时间或停止治疗时重置倒计时。
    effect(move || {
        let seconds = source.get();
        remaining.set(seconds);
        if let Some(seconds) = seconds {
            let started = Instant::now();
            let tick = set_interval(Duration::from_millis(250), move || {
                let elapsed = started.elapsed().as_secs();
                remaining.set(Some(u64::from(seconds).saturating_sub(elapsed) as u32));
            });
            cleanup(move || tick.cancel());
        }
    });
    view()
        .items_center()
        .gap(px(3.0))
        .role(AccessibilityRole::Timer)
        .child(
            copy(label)
                .text_size(px(11.0))
                .font_weight(FontWeight::EXTRA_BOLD)
                .letter_spacing(px(0.8)),
        )
        .child(
            heading(move || {
                if let Some(seconds) = remaining.get() {
                    return format!(
                        "{:02}:{:02}:{:02}",
                        seconds / 3600,
                        seconds / 60 % 60,
                        seconds % 60
                    )
                    .into();
                }
                let value = reported();
                if value.is_empty() { "--".into() } else { value }
            })
            .text_2xl()
            .font_weight(FontWeight::BLACK)
            .tabular_nums()
            .letter_spacing(px(0.9)),
        )
}

fn pressure(reading: Memo<PressureReading>, centered: bool) -> View {
    let fraction = computed(move || {
        reading.with(|reading| {
            let value = reading.value.filter(|value| value.is_finite())?;
            let limit = reading
                .limit
                .filter(|limit| limit.is_finite() && *limit > 0.0)?;
            Some((value / limit).clamp(0.0, 1.0))
        })
    });
    view()
        .when(centered, |pressure| pressure.items_center())
        .gap_2()
        .child(
            copy(move || reading.with(|reading| reading.label.clone()))
                .text_size(px(11.0))
                .font_weight(FontWeight::EXTRA_BOLD),
        )
        .child(when(
            move || fraction.with(Option::is_none),
            move || heading("--").text_xl().font_weight(FontWeight::BLACK),
        ))
        .child(when(
            move || fraction.with(Option::is_some),
            move || pressure_band(reading, fraction),
        ))
}

fn pressure_band(reading: Memo<PressureReading>, fraction: Memo<Option<f32>>) -> View {
    let band_colors = [
        ("pressure-low", MonitorTone::Success),
        ("pressure-medium", MonitorTone::Warning),
        ("pressure-high", MonitorTone::Destructive),
    ];
    let gauge_width = 84.0_f32;
    let width = px(gauge_width);
    view()
        .w(width)
        .gap_2()
        .role(AccessibilityRole::Image)
        .label(move || {
            reading.with(|reading| {
                reading
                    .description
                    .clone()
                    .unwrap_or_else(|| reading.label.clone())
            })
        })
        .child(
            view()
                .relative()
                .h(px(8.0))
                .w(width)
                .child(
                    view().flex_row().gap(px(2.0)).w_full().h_full().children(
                        band_colors
                            .into_iter()
                            .enumerate()
                            .map(|(index, (token, tone))| {
                                view()
                                    .flex_1()
                                    .h_full()
                                    .when(index == 0, |band| {
                                        band.rounded_tl(px(4.0)).rounded_bl(px(4.0))
                                    })
                                    .when(index == 2, |band| {
                                        band.rounded_tr(px(4.0)).rounded_br(px(4.0))
                                    })
                                    .bg(move || {
                                        theme().color(token).unwrap_or_else(|| tone.color())
                                    })
                            }),
                    ),
                )
                .child(
                    view()
                        .absolute()
                        .top(px(-1.0))
                        .left(move || {
                            px((fraction.get().unwrap_or_default() * gauge_width)
                                .clamp(6.4, gauge_width - 6.4)
                                - 5.2)
                        })
                        .w(px(10.4))
                        .h(px(10.4))
                        .rounded_full()
                        .border_2()
                        .border_color(move || theme().foreground)
                        .bg(move || theme().card)
                        .shadow_sm(),
                ),
        )
        .child(
            view()
                .flex_row()
                .justify_between()
                .children((0..3).map(move |index| {
                    text(move || {
                        reading.with(|reading| match index {
                            0 => reading.low.clone(),
                            1 => reading.medium.clone(),
                            _ => reading.high.clone(),
                        })
                    })
                    .text_size(px(10.0))
                    .font_weight(FontWeight::EXTRA_BOLD)
                    .text_color(move || {
                        let value = fraction.get().unwrap_or_default();
                        let active = if value < 0.33 {
                            0
                        } else if value < 0.67 {
                            1
                        } else {
                            2
                        };
                        if active == index {
                            theme().foreground
                        } else {
                            theme().muted_foreground
                        }
                    })
                })),
        )
}

fn volumes(reading: Memo<PumpReading>) -> View {
    let value = computed(move || reading.with(|reading| reading.completion));
    let label = computed(move || reading.with(|reading| reading.completion_label.clone()));
    view()
        .w_full()
        .gap_2()
        .child(view().grid().grid_cols(2u16).gap_4().child(each(
            move || reading.with(|reading| reading.volumes.clone()),
            |volume| volume.id.clone(),
            |volume, index| {
                let right = index.get_untracked() == 1;
                view()
                    .gap_1()
                    .when(right, |volume| volume.items_end())
                    .child(
                        copy(move || volume.with(|volume| volume.label.clone()))
                            .text_size(px(11.0))
                            .font_weight(FontWeight::EXTRA_BOLD)
                            .letter_spacing(px(0.8)),
                    )
                    .child(
                        view()
                            .flex_row()
                            .items_baseline()
                            .gap_1()
                            .child(
                                heading(move || volume.with(|volume| volume.value.clone()))
                                    .font_weight(FontWeight::BLACK)
                                    .tabular_nums(),
                            )
                            .child(
                                copy(move || {
                                    volume.with(|volume| volume.unit.clone().unwrap_or_default())
                                })
                                .text_size(px(10.0))
                                .font_weight(FontWeight::EXTRA_BOLD),
                            ),
                    )
            },
        )))
        .child(
            progress()
                .value(move || value.get().unwrap_or_default())
                .indeterminate(move || value.with(Option::is_none))
                .accessibility_label(move || Some(label.get()))
                .track_class(Some("h-2 overflow-hidden rounded-full bg-border".into()))
                .indicator_class(move || value.with(Option::is_none).then(|| "w-0".into()))
                .indicator_style(|style| {
                    style
                        .h_full()
                        .rounded_full()
                        .bg(move || MonitorTone::Success.color())
                }),
        )
        .child(
            view()
                .flex_row()
                .justify_between()
                .gap_3()
                .child(
                    copy(label)
                        .text_size(px(11.0))
                        .font_weight(FontWeight::BOLD),
                )
                .child(
                    copy(move || {
                        reading.with(|reading| reading.volume_remaining.clone().unwrap_or_default())
                    })
                    .text_size(px(11.0))
                    .font_weight(FontWeight::BOLD),
                ),
        )
}

fn detail_grid(reading: Memo<PumpReading>) -> View {
    view()
        .w_full()
        .grid()
        .grid_template_columns("repeat(auto-fit, minmax(240px, 1fr))")
        .border_t_1()
        .border_b_1()
        .border_color(move || theme().border)
        .child(each(
            move || reading.with(|reading| reading.details.clone()),
            |detail| detail.id.clone(),
            |detail, index| {
                view()
                    .min_w(px(0.0))
                    .min_h(px(88.0))
                    .gap_2()
                    .p_3()
                    .border_l(move || px(if index.get() == 0 { 0.0 } else { 1.0 }))
                    .border_color(move || theme().border)
                    .child(
                        copy(move || detail.with(|detail| detail.label.clone()))
                            .text_size(px(11.0))
                            .font_weight(FontWeight::EXTRA_BOLD)
                            .letter_spacing(px(0.6)),
                    )
                    .child(
                        view().flex_1().items_center().justify_center().child(
                            heading(move || detail.with(|detail| detail.value.clone()))
                                .text_xl()
                                .font_weight(FontWeight::BLACK)
                                .tabular_nums(),
                        ),
                    )
            },
        ))
}
