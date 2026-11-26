//! 全局导出状态的原生面板。所有动作由当前设备的导出控制器执行。

use nsh_base::theme;
use nsh_core::{element::ImageSrc, prelude::*};

use super::{action, action_label, ghost_action, muted, panel, progress_track};
use crate::platform::control_target_size;
use crate::ui::{ButtonStyle, button as ui_button, tooltip_box};

/// 导出面板中当前阶段的可用操作。
#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct DeviceLogExportActions {
    /// 面板缩起时还原的按钮名称。
    pub expand: SharedString,
    /// 当前状态的关闭或缩小按钮名称。
    pub close: SharedString,
    /// 有活动任务或断点时将关闭操作显示为缩小。
    pub can_minimize: bool,
    /// 设备仍在流式传输时的暂停名称。
    pub pause: Option<SharedString>,
    /// 等待后台确认暂停或取消时禁用暂停操作。
    pub pause_disabled: bool,
    /// 有可继续断点时的恢复名称。
    pub resume: Option<SharedString>,
    /// 当前网络或设备状态是否阻止继续。
    pub resume_disabled: bool,
    /// 有可控制的导出时的取消名称。
    pub cancel: Option<SharedString>,
    /// 取消已经提交时阻止重复操作。
    pub cancel_disabled: bool,
}

/// 全局导出面板的读数及操作。
#[derive(Clone, Copy, Debug, PartialEq, Props)]
pub struct NativeLogExportStatusProps {
    /// 正在导出的设备名称。
    pub name: Prop<SharedString>,
    /// 导出、完成或失败标题。
    pub title: Prop<SharedString>,
    /// 是否缩起为一枚可恢复的按钮。
    pub minimized: Prop<bool>,
    /// 当前的可用动作和文案。
    pub actions: Prop<DeviceLogExportActions>,
    /// 面板缩起时使用的导出图标。
    #[prop(default = ImageSrc::from(""))]
    pub export_icon: Prop<ImageSrc>,
    /// 关闭或缩小面板的共享图标。
    #[prop(default = ImageSrc::from(""))]
    pub close_icon: Prop<ImageSrc>,
    /// 当前阶段下显示的进度说明。
    pub progress_label: Prop<Option<SharedString>>,
    /// 缩小面板中的简短状态文案。
    pub compact_label: Prop<SharedString>,
    /// 可计算的百分比。
    pub percent: Prop<Option<f32>>,
    /// 有文件系统目标时显示的路径。
    pub path: Prop<SharedString>,
    /// 正在传输数据时显示的预计耗时。
    pub estimate: Prop<Option<SharedString>>,
    /// 当前导出的错误信息。
    pub error: Prop<SharedString>,
}

/// 导出面板上的可用操作。
#[derive(Clone, Debug, PartialEq, Event)]
pub enum NativeLogExportStatusEvent {
    /// 恢复完整的状态面板。
    Expand,
    /// 缩起活动任务或关闭已完成的面板。
    Close,
    /// 请求暂停传输。
    Pause,
    /// 从现有断点恢复。
    Resume,
    /// 请求取消导出。
    Cancel,
}

/// 显示可缩小的导出状态、进度条件和文件目标。
#[component]
pub fn NativeLogExportStatus(
    props: NativeLogExportStatusProps,
    cx: Scope<NativeLogExportStatusEvent>,
) -> impl IntoElement {
    when(props.minimized, move || minimized_export(props, cx))
        .otherwise(move || expanded_export(props, cx))
}

fn minimized_export(
    props: NativeLogExportStatusProps,
    cx: Scope<NativeLogExportStatusEvent>,
) -> impl IntoElement {
    action()
        .app_class("shadow-xl transition-colors duration-150 motion-reduce:transition-none")
        .w_72()
        .max_w(relative(1.0))
        .min_h(px(48.0))
        .rounded_full()
        .accessibility_label(move || Some(props.actions.with(|actions| actions.expand.clone())))
        .on_press(move |_: &()| cx.emit(NativeLogExportStatusEvent::Expand))
        .child(export_mark(props.export_icon, true))
        .child(
            view()
                .flex_1()
                .min_w(px(0.0))
                .gap(px(2.0))
                .child(
                    text(props.title)
                        .text_xs()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(move || theme().foreground),
                )
                .child(
                    muted(move || {
                        if props.error.with(|message| !message.is_empty()) {
                            return props.error.get();
                        }
                        let status = props.compact_label.get();
                        let prefix = props
                            .percent
                            .get()
                            .map_or_else(String::new, |value| format!("{value:.0}% · "));
                        let estimate = props.estimate.get();
                        match estimate {
                            Some(time) => format!("{prefix}{status} · {time}").into(),
                            None => format!("{prefix}{status}").into(),
                        }
                    })
                    .text_xs()
                    .number_of_lines(1)
                    .app_class("tabular-nums"),
                ),
        )
        .child(
            text("⌃")
                .text_xs()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(move || theme().primary),
        )
}

fn expanded_export(
    props: NativeLogExportStatusProps,
    cx: Scope<NativeLogExportStatusEvent>,
) -> impl IntoElement {
    let close_label = move || props.actions.with(|actions| actions.close.clone());
    let close_target = control_target_size(24.0);
    panel()
        .app_class("shrink-0 rounded-(--radius-card) border border-border bg-card shadow-xl")
        .w(px(336.0))
        .max_w(relative(1.0))
        .flex_row()
        .items_stretch()
        .gap_3()
        .p(px(14.0))
        .label(props.title)
        .child(
            // 内嵌圆角强调条，避免在大圆角卡片（如 Android 16dp）边缘做左粗边框产生尖角裁切。
            view()
                .w_1()
                .flex_shrink(0.0)
                .rounded_full()
                .bg(move || theme().primary)
                .accessible(false),
        )
        .child(
            view()
                .flex_1()
                .min_w(px(0.0))
                .gap_2()
                .child(
                    view()
                        .flex_row()
                        .items_center()
                        .gap_2()
                        .child(export_mark(props.export_icon, false))
                        .child(
                            view()
                                .flex_1()
                                .min_w(px(0.0))
                                .child(
                                    text(props.title)
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_sm()
                                        .number_of_lines(1)
                                        .text_color(move || theme().foreground),
                                )
                                .child(muted(props.name).text_xs().number_of_lines(1)),
                        )
                        .child(when(
                            move || props.percent.with(Option::is_some),
                            move || {
                                text(move || {
                                    props
                                        .percent
                                        .get()
                                        .map_or_else(SharedString::default, |value| {
                                            format!("{value:.0}%").into()
                                        })
                                })
                                .text_sm()
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(move || theme().primary)
                                .app_class("tabular-nums")
                            },
                        ))
                        .child(
                            view()
                                .flex_shrink(0.0)
                                .tooltip(tooltip_box(close_label))
                                .child(
                                    ghost_action()
                                        .h(close_target)
                                        .w(close_target)
                                        .px_0()
                                        .rounded_full()
                                        .accessibility_label(move || Some(close_label()))
                                        .on_press(move |_: &()| {
                                            cx.emit(NativeLogExportStatusEvent::Close)
                                        })
                                        .child(
                                            when(
                                                move || {
                                                    props.actions.with(|actions| actions.can_minimize)
                                                },
                                                || {
                                                    text("–")
                                                        .text_sm()
                                                        .font_weight(FontWeight::SEMIBOLD)
                                                        .text_color(move || theme().muted_foreground)
                                                },
                                            )
                                            .otherwise(move || {
                                                image(props.close_icon)
                                                    .w_4()
                                                    .h_4()
                                                    .tint_color(move || theme().muted_foreground)
                                                    .accessible(false)
                                            }),
                                        ),
                                ),
                        ),
                )
                .child(when(
                    move || props.progress_label.with(Option::is_some),
                    move || {
                        progress_track(
                            move || props.title.get(),
                            move || props.percent.get(),
                            "h-1.5",
                            "bg-primary",
                        )
                    },
                ))
                .child(when(
                    move || props.path.with(|name| !name.is_empty()),
                    move || {
                        // 屏幕上仅展示文件名，完整路径仍可通过提示读取。
                        view()
                            .tooltip(tooltip_box(props.path))
                            .label(props.path)
                            .child(
                                muted(move || {
                                    props.path.with(|path| {
                                        path.rsplit(['/', '\\'])
                                            .next()
                                            .filter(|name| !name.is_empty())
                                            .map_or_else(
                                                || path.clone(),
                                                |name| name.to_owned().into(),
                                            )
                                    })
                                })
                                .text_xs()
                                .number_of_lines(1),
                            )
                    },
                ))
                .child(
                    when(
                        move || props.error.with(|message| !message.is_empty()),
                        move || {
                            text(props.error)
                                .text_xs()
                                .text_color(move || theme().destructive)
                                .role(AccessibilityRole::Alert)
                        },
                    )
                    .otherwise(move || {
                        muted(move || props.progress_label.get().unwrap_or_default()).text_xs()
                    }),
                )
                .child(when(
                    move || props.estimate.with(Option::is_some),
                    move || {
                        muted(move || props.estimate.get().unwrap_or_default())
                            .text_xs()
                            .font_weight(FontWeight::SEMIBOLD)
                            .app_class("tabular-nums")
                    },
                ))
                .child(when(
                    move || props.actions.with(|actions| actions.cancel.is_some()),
                    move || export_actions(props.actions, cx),
                )),
        )
}

fn export_mark(src: Prop<ImageSrc>, round: bool) -> View {
    view()
        .w_8()
        .h_8()
        .flex_shrink(0.0)
        .items_center()
        .justify_center()
        .rounded(move || if round { px(16.0) } else { theme().radius })
        .bg(move || theme().primary.opacity(0.12))
        .child(
            image(src)
                .w_4()
                .h_4()
                .tint_color(move || theme().primary)
                .accessible(false),
        )
}

fn export_actions(
    actions: Prop<DeviceLogExportActions>,
    cx: Scope<NativeLogExportStatusEvent>,
) -> View {
    let target_height = control_target_size(28.0);
    view()
        .app_class("mt-0.5 flex-row flex-wrap justify-end gap-2 border-t border-border pt-2")
        .child(when(
            move || actions.with(|item| item.pause.is_some()),
            move || {
                ghost_action()
                    .h(target_height)
                    .disabled(move || actions.with(|item| item.pause_disabled))
                    .on_press(move |_: &()| cx.emit(NativeLogExportStatusEvent::Pause))
                    .child(
                        action_label(
                            move || actions.with(|item| item.pause.clone().unwrap_or_default()),
                            move || theme().foreground,
                        )
                        .text_xs(),
                    )
            },
        ))
        .child(when(
            move || actions.with(|item| item.resume.is_some()),
            move || {
                ui_button(ButtonStyle::Accent)
                    .h(target_height)
                    .disabled(move || actions.with(|item| item.resume_disabled))
                    .on_press(move |_: &()| cx.emit(NativeLogExportStatusEvent::Resume))
                    .child(
                        action_label(
                            move || actions.with(|item| item.resume.clone().unwrap_or_default()),
                            move || theme().primary_foreground,
                        )
                        .text_xs(),
                    )
            },
        ))
        .child(
            ghost_action()
                .h(target_height)
                .disabled(move || actions.with(|item| item.cancel_disabled))
                .on_press(move |_: &()| cx.emit(NativeLogExportStatusEvent::Cancel))
                .child(
                    action_label(
                        move || actions.with(|item| item.cancel.clone().unwrap_or_default()),
                        move || theme().destructive,
                    )
                    .text_xs(),
                ),
        )
}
