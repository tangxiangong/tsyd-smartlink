//! 绘制日志存储的总占用、设备保留水位和各模块所占比例。

use nsh_base::{theme, tooltip};
use nsh_core::{element::ImageSrc, prelude::*};

use super::{action_label, ghost_action, icon, muted, panel, progress_track};

const USAGE_COLORS: [&str; 8] = [
    "usage-0", "usage-1", "usage-2", "usage-3", "usage-4", "usage-5", "usage-6", "usage-7",
];

/// 一个日志分类所占的存储。
#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct DeviceLogStorageSegment {
    /// 固件模块色位，用于在刷新后保留每段标识。
    pub color_index: u32,
    /// 此分类占已用空间的比例。
    pub ratio: f32,
    /// 图例上的分类名称。
    pub label: SharedString,
    /// 分类名称、字节数和记录数。
    pub detail: SharedString,
}

/// 一次有效的存储读数。
#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct DeviceLogStorageUsage {
    /// 已用空间占总容量的比例。
    pub ratio: f32,
    /// 总容量轨道是否绘制已用部分。
    pub show_used: bool,
    /// 未用空间的字节数文案。
    pub free: SharedString,
    /// 未用空间的说明。
    pub free_label: SharedString,
    /// 截止保留最早记录的设备水位。
    pub watermark: f32,
    /// 已用空间和总容量的文案。
    pub summary: SharedString,
    /// 设备存储的早期裁剪策略说明。
    pub watermark_label: SharedString,
    /// 分类占用的图例标题。
    pub composition: SharedString,
    /// 当前已用空间中的分类。
    pub segments: Vec<DeviceLogStorageSegment>,
}

/// 日志占用区域的读数和刷新条件。
#[derive(Clone, Copy, Debug, PartialEq, Props)]
pub struct NativeLogStorageProps {
    /// 区域标题。
    pub title: Prop<SharedString>,
    /// 重新读取设备存储的按钮名称。
    pub refresh_label: Prop<SharedString>,
    /// 刷新按钮使用的共享图标。
    #[prop(default = ImageSrc::from(""))]
    pub refresh_icon: Prop<ImageSrc>,
    /// 此时设备是否允许重新读取。
    pub refresh_disabled: Prop<bool>,
    /// 正在读取时显示的文案。
    pub loading: Prop<Option<SharedString>>,
    /// 读取失败的文案。
    pub error: Prop<SharedString>,
    /// 读取完成但设备无存储信息时的提示。
    pub unavailable: Prop<Option<SharedString>>,
    /// 读取成功且具备容量时的占用数据。
    pub usage: Prop<Option<DeviceLogStorageUsage>>,
}

/// 日志占用区域请求的操作。
#[derive(Clone, Debug, PartialEq, Event)]
pub enum NativeLogStorageEvent {
    /// 重新读取日志存储。
    Refresh,
}

/// 显示设备日志存储、分类占用以及读取状态。
#[component]
pub fn NativeLogStorage(
    props: NativeLogStorageProps,
    cx: Scope<NativeLogStorageEvent>,
) -> impl IntoElement {
    let note = move || {
        if props.error.with(|error| !error.is_empty()) {
            props.error.get()
        } else {
            props
                .usage
                .with(|value| value.as_ref().map(|info| info.summary.clone()))
                .or_else(|| props.loading.get())
                .or_else(|| props.unavailable.get())
                .unwrap_or_default()
        }
    };

    panel()
        .p_4()
        .gap_2()
        .label(props.title)
        .child(
            view()
                .flex_row()
                .flex_wrap()
                .items_center()
                .justify_between()
                .gap_2()
                .child(
                    muted(props.title)
                        .text_xs()
                        .font_weight(FontWeight::SEMIBOLD),
                )
                .child(
                    view()
                        .flex_row()
                        .items_center()
                        .gap_3()
                        .child(
                            text(note)
                                .text_xs()
                                .font_weight(FontWeight::SEMIBOLD)
                                .app_class("tabular-nums")
                                .text_color(move || {
                                    if props.error.with(|error| !error.is_empty()) {
                                        theme()
                                            .color("warning")
                                            .unwrap_or_else(|| theme().foreground)
                                    } else {
                                        theme().muted_foreground
                                    }
                                }),
                        )
                        .child(
                            ghost_action()
                                .disabled(props.refresh_disabled)
                                .on_press(move |_: &()| cx.emit(NativeLogStorageEvent::Refresh))
                                .child(icon(props.refresh_icon))
                                .child(action_label(props.refresh_label, move || {
                                    theme().foreground
                                })),
                        ),
                ),
        )
        .child(
            when(
                move || props.usage.with(Option::is_some),
                move || usage_bars(props.usage),
            )
            .otherwise(move || {
                when(
                    move || props.loading.with(Option::is_some),
                    move || {
                        progress_track(
                            move || props.loading.get().unwrap_or_default(),
                            || None,
                            "h-6",
                            "bg-muted",
                        )
                    },
                )
                .otherwise(|| {
                    view()
                        .h_6()
                        .bg(move || theme().border)
                        .rounded(move || theme().radius)
                })
            }),
        )
}

fn usage_bars(usage: Prop<Option<DeviceLogStorageUsage>>) -> View {
    let segments = move || {
        usage.with(|value| {
            value
                .as_ref()
                .map(|info| info.segments.clone())
                .unwrap_or_default()
        })
    };
    let watermark_text = move || {
        usage.with(|value| {
            value
                .as_ref()
                .map(|info| info.watermark_label.clone())
                .unwrap_or_default()
        })
    };
    let free_text = move || {
        usage.with(|value| {
            value
                .as_ref()
                .map(|info| info.free_label.clone())
                .unwrap_or_default()
        })
    };
    view()
        .gap_2()
        .child(
            view()
                .app_class("relative h-6 w-full rounded-(--radius) bg-border")
                .child(
                    view()
                        .flex_row()
                        .h_full()
                        .rounded(move || theme().radius)
                        .overflow_hidden()
                        .child(when(
                            move || {
                                usage
                                    .with(|value| value.as_ref().is_some_and(|info| info.show_used))
                            },
                            move || {
                                view()
                                    .h_full()
                                    .min_w(px(2.0))
                                    .w(move || {
                                        relative(usage.with(|value| {
                                            value.as_ref().map_or(0.0, |info| info.ratio)
                                        }))
                                    })
                                    .bg(move || {
                                        theme()
                                            .color("usage-total")
                                            .unwrap_or_else(|| theme().primary)
                                    })
                                    .accessible(false)
                            },
                        ))
                        .child(
                            view()
                                .flex_1()
                                .min_w(px(0.0))
                                .justify_center()
                                .items_end()
                                .px_2()
                                .label(free_text)
                                .tooltip(segment_tooltip(free_text))
                                .child(
                                    muted(move || {
                                        usage.with(|value| {
                                            value
                                                .as_ref()
                                                .map(|info| info.free.clone())
                                                .unwrap_or_default()
                                        })
                                    })
                                    .text_xs()
                                    .app_class("tabular-nums")
                                    .number_of_lines(1),
                                ),
                        ),
                )
                .child(
                    view()
                        .app_class("absolute bottom-0 top-0 w-px")
                        .bg(move || theme().foreground.opacity(0.30))
                        .left(move || {
                            relative(
                                usage.with(|value| {
                                    value.as_ref().map_or(0.0, |info| info.watermark)
                                }),
                            )
                        })
                        .accessible(true)
                        .label(watermark_text)
                        .tooltip(segment_tooltip(watermark_text)),
                ),
        )
        .child(when(
            move || {
                usage.with(|value| value.as_ref().is_some_and(|info| !info.segments.is_empty()))
            },
            move || {
                view()
                    .gap_2()
                    .child(
                        muted(move || {
                            usage.with(|value| {
                                value
                                    .as_ref()
                                    .map(|info| info.composition.clone())
                                    .unwrap_or_default()
                            })
                        })
                        .text_xs(),
                    )
                    .child(
                        view()
                            .app_class("h-4 w-full flex-row overflow-hidden rounded-(--radius)")
                            .child(each(
                                segments,
                                |segment| segment.color_index,
                                |segment, _| {
                                    let detail = move || segment.with(|item| item.detail.clone());
                                    // 构成条给稀少的分类预留 4pt，剩余部分仍按已用空间的占比分配。
                                    view()
                                        .app_class("h-full min-w-1 basis-0 shrink")
                                        .flex_grow(move || segment.with(|item| item.ratio))
                                        .bg(move || {
                                            segment.with(|item| segment_color(item.color_index))
                                        })
                                        .accessible(true)
                                        .focusable(true)
                                        .focus_visible(|style| {
                                            style
                                                .outline(px(1.0))
                                                .outline_offset(px(-1.0))
                                                .outline_color(move || theme().foreground)
                                        })
                                        .role(AccessibilityRole::Image)
                                        .label(detail)
                                        .tooltip(segment_tooltip(detail))
                                },
                            )),
                    )
                    .child(
                        view()
                            .app_class("flex-row flex-wrap gap-x-4 gap-y-1.5")
                            .child(each(
                                segments,
                                |segment| segment.color_index,
                                |segment, _| {
                                    view()
                                        .flex_row()
                                        .items_center()
                                        .gap(px(6.0))
                                        .child(
                                            view()
                                                .w_2()
                                                .h_2()
                                                .rounded_full()
                                                .bg(move || {
                                                    segment.with(|item| {
                                                        segment_color(item.color_index)
                                                    })
                                                })
                                                .accessible(false),
                                        )
                                        .child(
                                            muted(move || segment.with(|item| item.label.clone()))
                                                .text_xs(),
                                        )
                                },
                            )),
                    )
            },
        ))
}

fn segment_color(index: u32) -> AdaptiveColor {
    let token = USAGE_COLORS.get(index as usize).unwrap_or(&USAGE_COLORS[7]);
    theme()
        .color(token)
        .unwrap_or_else(|| theme().muted_foreground)
}

fn segment_tooltip(label: impl IntoReactive<SharedString>) -> nsh_base::TooltipElement {
    tooltip()
        .app_class("rounded-(--radius) border border-border bg-popover px-2 py-1")
        .child(
            text(label)
                .text_xs()
                .text_color(move || theme().popover_foreground),
        )
}
