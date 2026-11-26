//! 原生编程阶段。输液泵突出当前阶段，注射泵沿用紧凑阶段卡片。

use nsh_base::{theme, tooltip};
use nsh_core::prelude::*;

use super::super::{MonitorTone, ReadingLine, StatusText, badge, copy, heading, reading_lines};

/// 编程阶段执行状态。
#[derive(Clone, Copy, Debug, PartialEq, Eq, PropEnum)]
pub enum StageState {
    /// 已完成。
    Complete,
    /// 当前阶段。
    Current,
    /// 未开始或未启用。
    Pending,
}

/// 单个编程阶段的显示信息。
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct ProgramStage {
    /// 设备阶段编号。
    pub id: u32,
    /// 本地化后的阶段标题。
    pub title: SharedString,
    /// 当前阶段状态。
    pub state: StageState,
    /// 阶段状态文字。
    pub state_label: SharedString,
    /// 体积、时长和速度。
    pub readings: Vec<ReadingLine>,
}

/// 泵的编程阶段及其总览。
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct ProgramReadings {
    /// 阶段区域标题。
    pub title: SharedString,
    /// 当前阶段与阶段总数。
    pub status: Option<SharedString>,
    /// 输液前的阶段延时。
    pub delay: Option<ReadingLine>,
    /// 连线标记的进度百分比。
    pub progress: Option<f32>,
    /// 已上报的各阶段。
    pub stages: Vec<ProgramStage>,
}

pub(super) fn stage_panel(program: Memo<Option<ProgramReadings>>, syringe: bool) -> View {
    let stages = computed(move || {
        program.with(|program| {
            program
                .as_ref()
                .map(|program| program.stages.clone())
                .unwrap_or_default()
        })
    });
    view()
        .w_full()
        .gap_3()
        .pt_3()
        .border_t_1()
        .border_color(move || theme().border)
        .child(
            view()
                .flex_row()
                .items_center()
                .justify_between()
                .gap_2()
                .child(
                    heading(move || {
                        program.with(|program| {
                            program
                                .as_ref()
                                .map(|program| program.title.clone())
                                .unwrap_or_default()
                        })
                    })
                    .text_sm()
                    .font_weight(FontWeight::MEDIUM),
                )
                .child(when(
                    move || {
                        program.with(|program| {
                            program
                                .as_ref()
                                .is_some_and(|program| program.status.is_some())
                        })
                    },
                    move || {
                        badge(move || StatusText {
                            label: program.with(|program| {
                                program
                                    .as_ref()
                                    .and_then(|program| program.status.clone())
                                    .unwrap_or_default()
                            }),
                            tone: MonitorTone::Primary,
                        })
                    },
                )),
        )
        .child(if syringe {
            tiles(stages)
        } else {
            timeline(program, stages)
        })
}

fn tiles(stages: Memo<Vec<ProgramStage>>) -> View {
    view()
        .grid()
        .grid_template_columns("repeat(auto-fit, minmax(128px, 1fr))")
        .gap(px(10.0))
        .child(each(
            stages,
            |stage| stage.id,
            |stage, _| {
                view()
                    .min_w(px(0.0))
                    .gap_1()
                    .p_3()
                    .rounded(move || theme().radius)
                    .border_1()
                    .border_color(move || {
                        if stage.with(|stage| stage.state == StageState::Current) {
                            theme().primary
                        } else {
                            theme().border
                        }
                    })
                    .bg(move || {
                        if stage.with(|stage| stage.state == StageState::Current) {
                            theme().primary.opacity(0.08)
                        } else {
                            theme().card
                        }
                    })
                    .child(heading(move || stage.with(|stage| stage.title.clone())).text_xs())
                    .child(each(
                        move || stage.with(|stage| stage.readings.clone()),
                        |reading| reading.id.clone(),
                        |reading, _| {
                            text(move || reading.with(|reading| reading.value.clone()))
                                .text_xs()
                                .tabular_nums()
                                .text_color(move || theme().foreground)
                        },
                    ))
            },
        ))
}

fn timeline(program: Memo<Option<ProgramReadings>>, stages: Memo<Vec<ProgramStage>>) -> View {
    let current = computed(move || {
        stages.with(|stages| {
            stages
                .iter()
                .find(|stage| stage.state == StageState::Current)
                .cloned()
        })
    });
    view()
        .w_full()
        .max_w(px(672.0))
        .self_center()
        .gap_3()
        .child(when(
            move || {
                program.with(|program| {
                    program
                        .as_ref()
                        .is_some_and(|program| program.delay.is_some())
                })
            },
            move || {
                view()
                    .flex_row()
                    .items_baseline()
                    .justify_center()
                    .gap_2()
                    .child(
                        copy(move || {
                            program.with(|program| {
                                program
                                    .as_ref()
                                    .and_then(|program| program.delay.as_ref())
                                    .map(|delay| delay.label.clone())
                                    .unwrap_or_default()
                            })
                        })
                        .text_xs()
                        .font_weight(FontWeight::SEMIBOLD),
                    )
                    .child(
                        heading(move || {
                            program.with(|program| {
                                program
                                    .as_ref()
                                    .and_then(|program| program.delay.as_ref())
                                    .map(|delay| delay.value.clone())
                                    .unwrap_or_default()
                            })
                        })
                        .text_sm()
                        .tabular_nums(),
                    )
            },
        ))
        .child(when(
            move || !stages.with(Vec::is_empty),
            move || {
                view()
                    .relative()
                    .child(
                        view()
                            .absolute()
                            .left(px(14.0))
                            .right(px(14.0))
                            .top(px(13.0))
                            .h(px(2.0))
                            .bg(move || theme().border)
                            .child(
                                view()
                                    .h_full()
                                    .w(move || {
                                        relative(program.with(|program| {
                                            program
                                                .as_ref()
                                                .and_then(|program| program.progress)
                                                .unwrap_or_default()
                                                .clamp(0.0, 100.0)
                                                / 100.0
                                        }))
                                    })
                                    .bg(move || theme().primary),
                            ),
                    )
                    .child(
                        view()
                            .flex_row()
                            .items_center()
                            .justify_between()
                            .child(each(
                                stages,
                                |stage| stage.id,
                                |stage, _| stage_marker(stage),
                            )),
                    )
            },
        ))
        .child(when(
            move || current.with(Option::is_some),
            move || {
                view()
                    .flex_row()
                    .items_center()
                    .gap_5()
                    .pt_3()
                    .border_t_1()
                    .border_color(move || theme().border)
                    .child(
                        view()
                            .gap_1()
                            .min_w(px(96.0))
                            .child(
                                heading(move || {
                                    current.with(|stage| {
                                        stage
                                            .as_ref()
                                            .map(|stage| stage.title.clone())
                                            .unwrap_or_default()
                                    })
                                })
                                .text_sm(),
                            )
                            .child(
                                text(move || {
                                    current.with(|stage| {
                                        stage
                                            .as_ref()
                                            .map(|stage| stage.state_label.clone())
                                            .unwrap_or_default()
                                    })
                                })
                                .text_xs()
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(move || theme().primary),
                            ),
                    )
                    .child(view().flex_1().gap_1().child(reading_lines(move || {
                        current.with(|stage| {
                            stage
                                .as_ref()
                                .map(|stage| stage.readings.clone())
                                .unwrap_or_default()
                        })
                    })))
            },
        ))
}

fn stage_marker(stage: ReadSignal<ProgramStage>) -> View {
    let state = computed(move || stage.with(|stage| stage.state));
    let liquid_glass = crate::ui::macos_liquid_glass();
    let hint = crate::ui::floating_surface(
        tooltip()
            // 当前阶段的参数已在轨道下方显示，其余阶段可悬停或键盘聚焦查看。
            .disabled(move || state.get() == StageState::Current)
            .delay(0.0)
            .offset(px(9.6))
            .rounded(move || theme().radius)
            .style_when(!liquid_glass, |style| {
                style.border_1().border_color(move || theme().border)
            })
            .shadow_md()
            .p_3()
            .w(px(168.0))
            .gap_1(),
        || theme().popover,
    )
    .child(heading(move || stage.with(|stage| stage.title.clone())).text_sm())
    .child(copy(move || stage.with(|stage| stage.state_label.clone())).text_xs())
    .child(reading_lines(move || {
        stage.with(|stage| stage.readings.clone())
    }));
    view()
        .w(px(28.0))
        .h(px(28.0))
        .flex_none()
        .items_center()
        .justify_center()
        .rounded_full()
        .border_2()
        .border_color(move || {
            if state.get() == StageState::Pending {
                theme().border
            } else {
                theme().primary
            }
        })
        .bg(move || {
            if state.get() == StageState::Current {
                theme().primary
            } else {
                theme().card
            }
        })
        .focusable(move || state.get() != StageState::Current)
        .focus_visible(|style| style.outline(px(2.0)).outline_color(move || theme().ring))
        .label(move || stage.with(|stage| format!("{} · {}", stage.title, stage.state_label)))
        .tooltip(hint)
        .child(
            text(move || stage.with(|stage| stage.id.to_string()))
                .text_xs()
                .font_weight(FontWeight::SEMIBOLD)
                .tabular_nums()
                .text_color(move || match state.get() {
                    StageState::Current => theme().primary_foreground,
                    StageState::Complete => theme().primary,
                    StageState::Pending => theme().muted_foreground,
                }),
        )
}
