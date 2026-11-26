//! 按旧版呈现右下报警历史和重叠提醒，由会话状态处理关闭、清除和通知。

use nsh_base::theme;
use nsh_core::{
    PointerEvents,
    element::{Animation, Timing},
    platform::Os,
    prelude::*,
};

use crate::{
    platform::control_target_size,
    ui::{
        BadgeSize, BadgeVariant, ButtonStyle, MOTION_BASE_MS, Tone, badge,
        button as shell_action, caption, control_radius,
    },
};

/// 一条报警历史的显示内容。
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct AlarmHistoryRow {
    /// 会话内稳定的记录标识。
    pub key: SharedString,
    /// 级别文案。
    pub severity: SharedString,
    /// 总览中的设备名，详情页只展示事件。
    pub device_name: Option<SharedString>,
    /// 事件标题。
    pub title: SharedString,
    /// 报警摘要。
    pub detail: SharedString,
    /// 设备记录的时间。
    pub time: SharedString,
    /// 清除本条报警的无障碍名称。
    pub clear_label: SharedString,
    /// 是否为故障级报警。
    pub error: bool,
}

/// 报警历史面板的记录与操作。
#[derive(Clone, Debug, PartialEq, Props)]
pub struct AlarmHistoryContentProps {
    /// 当前会话范围内的历史记录。
    pub rows: Prop<Vec<AlarmHistoryRow>>,
    /// 报警历史标题。
    pub title: Prop<SharedString>,
    /// 没有记录时的文案。
    pub empty_label: Prop<SharedString>,
    /// 清除单条记录的文案。
    pub clear_label: Prop<SharedString>,
    /// 清除当前范围全部记录的文案。
    pub clear_all_label: Prop<SharedString>,
}

/// 报警历史的操作事件。
#[derive(Clone, Debug, PartialEq, Event)]
pub enum AlarmHistoryContentEvent {
    /// 清除所选标识对应的记录。
    #[args(key)]
    ClearRow(SharedString),
    /// 清除当前范围内的所有记录。
    ClearAll,
}

/// 绘制胶囊上方可滚动的报警历史。
#[component]
pub fn AlarmHistoryContent(
    props: AlarmHistoryContentProps,
    cx: Scope<AlarmHistoryContentEvent>,
) -> impl IntoElement {
    let mobile = matches!(os(), Os::Ios | Os::Android);
    // macOS 与移动端的历史项要容纳设备名、标题和两行说明，较长记录仍由列表滚动展示。
    let row_estimate = if mobile || cfg!(target_os = "macos") {
        96.0
    } else {
        64.0
    };
    let target_size = control_target_size(24.0);
    view()
        .style_when(mobile, |style| style.flex_1().min_h(px(0.0)))
        .label(props.title)
        .role(AccessibilityRole::Region)
        .gap(px(10.0))
        .p_3()
        .child(
            view()
                .flex_row()
                .items_center()
                .justify_between()
                .gap_3()
                .child(
                    text(props.title)
                        .text_sm()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(move || theme().foreground),
                )
                .child(
                    shell_action(ButtonStyle::Danger)
                        .h(target_size)
                        .min_h(target_size)
                        .px_2()
                        .disabled(move || props.rows.with(Vec::is_empty))
                        .on_press(move || cx.emit(AlarmHistoryContentEvent::ClearAll))
                        .child(muted_text(props.clear_all_label)),
                ),
        )
        .child(when(
            move || props.rows.with(Vec::is_empty),
            move || muted_text(props.empty_label),
        ))
        .child(when(
            move || props.rows.with(|rows| !rows.is_empty()),
            move || {
                virtual_list(
                    move || props.rows.with(Vec::len),
                    move |position| {
                        // 虚拟列表复用单元，文案和按钮都读取当前索引对应的记录。
                        let row = computed(move || {
                            props.rows.with(|rows| rows.get(position.index()).cloned())
                        });
                        let error = move || {
                            row.with(|value| value.as_ref().is_some_and(|value| value.error))
                        };
                        let tone = move || {
                            if error() {
                                Tone::Destructive
                            } else {
                                Tone::Warning
                            }
                        };
                        view().pb(px(6.0)).child(
                            view()
                                .flex_row()
                                .min_w(px(0.0))
                                .min_h(px(54.0))
                                .items_center()
                                .gap_2()
                                .px(px(10.0))
                                .py_2()
                                .rounded(control_radius)
                                .border_1()
                                .border_color(move || tone().color().opacity(0.35))
                                .bg(move || theme().muted)
                                .child(
                                    badge(
                                        move || {
                                            row.with(|value| {
                                                value
                                                    .as_ref()
                                                    .map(|value| value.severity.clone())
                                                    .unwrap_or_default()
                                            })
                                        },
                                        tone,
                                        BadgeVariant::Tinted,
                                        BadgeSize::Sm,
                                    )
                                    .min_w(px(57.6)),
                                )
                                .child(
                                    view()
                                        .min_w(px(0.0))
                                        .flex_1()
                                        .gap(px(1.0))
                                        .child(when(
                                            move || {
                                                row.with(|value| {
                                                    value.as_ref().is_some_and(|value| {
                                                        value.device_name.is_some()
                                                    })
                                                })
                                            },
                                            move || {
                                                text(move || {
                                                    row.with(|value| {
                                                        value
                                                            .as_ref()
                                                            .and_then(|value| {
                                                                value.device_name.clone()
                                                            })
                                                            .unwrap_or_default()
                                                    })
                                                })
                                                .text_xs()
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .number_of_lines(1)
                                                .text_color(move || theme().primary)
                                            },
                                        ))
                                        .child(
                                            text(move || {
                                                row.with(|value| {
                                                    value
                                                        .as_ref()
                                                        .map(|value| value.title.clone())
                                                        .unwrap_or_default()
                                                })
                                            })
                                            .text_sm()
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .number_of_lines(1)
                                            .text_color(move || theme().foreground),
                                        )
                                        .child(muted_text(move || {
                                            row.with(|value| {
                                                value
                                                    .as_ref()
                                                    .map(|value| value.detail.clone())
                                                    .unwrap_or_default()
                                            })
                                        })),
                                )
                                .child(
                                    view()
                                        .flex_row()
                                        .flex_shrink(0.0)
                                        .items_center()
                                        .gap_2()
                                        .child(
                                            muted_text(move || {
                                                row.with(|value| {
                                                    value
                                                        .as_ref()
                                                        .map(|value| value.time.clone())
                                                        .unwrap_or_default()
                                                })
                                            })
                                            .number_of_lines(1)
                                            .tabular_nums(),
                                        )
                                        .child(
                                            shell_action(ButtonStyle::Danger)
                                                .h(target_size)
                                                .min_h(target_size)
                                                .px_2()
                                                .disabled(move || row.with(Option::is_none))
                                                .accessibility_label(move || {
                                                    row.with(|value| {
                                                        value
                                                            .as_ref()
                                                            .map(|value| value.clear_label.clone())
                                                    })
                                                })
                                                .on_press(move || {
                                                    if let Some(key) = row.with(|value| {
                                                        value
                                                            .as_ref()
                                                            .map(|value| value.key.clone())
                                                    }) {
                                                        cx.emit(
                                                            AlarmHistoryContentEvent::ClearRow(key),
                                                        );
                                                    }
                                                })
                                                .child(muted_text(props.clear_label)),
                                        ),
                                ),
                        )
                    },
                )
                .keys(move || {
                    props
                        .rows
                        .with(|rows| rows.iter().map(|row| row.key.clone()).collect::<Vec<_>>())
                })
                .estimated_item_size(px(row_estimate))
                .style_when(mobile, |style| style.flex_1())
                .style_when(!mobile, move |style| {
                    style.h(move || {
                        px(props
                            .rows
                            .with(|rows| (rows.len() as f32 * row_estimate).min(304.0)))
                    })
                })
                .min_h(px(0.0))
                .flex_shrink(1.0)
            },
        ))
}

/// 一条当前报警的简短提示。
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct AlarmNoticeRow {
    /// 会话内稳定的记录标识。
    pub key: SharedString,
    /// 警告或故障级别文案。
    pub severity: SharedString,
    /// 总览中的设备名。
    pub device_name: Option<SharedString>,
    /// 报警摘要。
    pub message: SharedString,
    /// 瞬态通知的关闭按钮说明。当前报警持续显示。
    pub dismiss_label: Option<SharedString>,
    /// 是否为故障级报警。
    pub error: bool,
}

/// 当前报警提示。
#[derive(Clone, Debug, PartialEq, Props)]
pub struct AlarmNoticeListProps {
    /// 当前设备范围内显示的至多三条报警。
    pub rows: Prop<Vec<AlarmNoticeRow>>,
}

/// 报警提示动作。
#[derive(Clone, Debug, PartialEq, Event)]
pub enum AlarmNoticeListEvent {
    /// 手动关闭本条瞬态提醒。
    #[args(key)]
    Dismiss(SharedString),
}

/// 绘制带级别徽标、关闭按钮的重叠提醒。
#[component]
pub fn AlarmNoticeList(
    props: AlarmNoticeListProps,
    cx: Scope<AlarmNoticeListEvent>,
) -> impl IntoElement {
    let dismiss_target = control_target_size(24.0);
    view()
        .grid()
        .grid_cols(1_u16)
        .w_full()
        .flex_shrink(0.0)
        .pointer_events(PointerEvents::BoxNone)
        .child(each(
            props.rows,
            |row| row.key.clone(),
            move |row, index| {
                let error = move || row.with(|value| value.error);
                let tone = move || {
                    if error() {
                        Tone::Destructive
                    } else {
                        Tone::Warning
                    }
                };
                let enter_y = animated_value(if reduce_motion() { 0.0 } else { -8.0 });
                if !reduce_motion() {
                    let slide = Animation::timing(
                        &enter_y,
                        0.0,
                        Timing::new(MOTION_BASE_MS, Easing::EaseOut),
                    );
                    let _ = slide.start();
                    cleanup(move || slide.stop());
                }
                view()
                    // 提醒共用网格单元，当前可见卡片的高度随布局自动更新。
                    .col_start(1_i16)
                    .row_start(1_i16)
                    .self_start()
                    .mt(move || px(index.get() as f32 * 7.2))
                    .z_index(move || 3 - index.get() as i32)
                    .scale(move || 1.0_f32 - index.get() as f32 * 0.035)
                    .opacity(move || 1.0_f32 - index.get() as f32 * 0.08)
                    .bind_translate_y(&enter_y)
                    .flex_row()
                    .min_w(px(0.0))
                    .items_center()
                    .gap_2()
                    .px_4()
                    .py(px(10.0))
                    .rounded(control_radius)
                    .border_1()
                    .border_color(move || tone().color().opacity(0.45))
                    .bg(move || theme().card)
                    .shadow_lg()
                    .pointer_events(PointerEvents::BoxNone)
                    .role(AccessibilityRole::Alert)
                    .label(move || row.with(|value| value.message.clone()))
                    .child(
                        // 脉冲只作用于故障背景，级别与摘要文字保持清晰。
                        view()
                            .absolute()
                            .inset_0()
                            .rounded(control_radius)
                            .bg(move || {
                                tone().color().opacity(if error() { 0.10 } else { 0.12 })
                            })
                            .app_class(move || {
                                error().then(|| "animate-pulse motion-reduce:animate-none".into())
                            })
                            .pointer_events(PointerEvents::None)
                            .accessible(false),
                    )
                    .child(badge(
                        move || row.with(|value| value.severity.clone()),
                        tone,
                        BadgeVariant::Tinted,
                        BadgeSize::Sm,
                    ))
                    .child(
                        view()
                            .min_w(px(0.0))
                            .flex_1()
                            .gap(px(2.0))
                            .child(when(
                                move || row.with(|value| value.device_name.is_some()),
                                move || {
                                    text(move || {
                                        row.with(|value| {
                                            value.device_name.clone().unwrap_or_default()
                                        })
                                    })
                                    .text_xs()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .number_of_lines(1)
                                    .text_color(move || theme().foreground)
                                },
                            ))
                            .child(
                                text(move || row.with(|value| value.message.clone()))
                                    .text_sm()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .number_of_lines(move || {
                                        if row.with(|value| value.device_name.is_some()) {
                                            0_u32
                                        } else {
                                            1
                                        }
                                    })
                                    .text_color(move || theme().foreground),
                            ),
                    )
                    .child(when(
                        move || row.with(|value| value.dismiss_label.is_some()),
                        move || {
                            shell_action(ButtonStyle::Danger)
                                .w(dismiss_target)
                                .h(dismiss_target)
                                .min_h(dismiss_target)
                                .px_0()
                                .rounded_full()
                                .accessibility_label(move || {
                                    row.with(|value| value.dismiss_label.clone())
                                })
                                .on_press(move || {
                                    cx.emit(AlarmNoticeListEvent::Dismiss(
                                        row.with(|value| value.key.clone()),
                                    ))
                                })
                                .pointer_events(PointerEvents::Auto)
                                .child(text("×").text_base().text_color(move || theme().foreground))
                        },
                    ))
            },
        ))
}

fn muted_text(label: impl IntoReactive<SharedString>) -> Text {
    caption(label)
}
