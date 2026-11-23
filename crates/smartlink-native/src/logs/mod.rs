//! 设备日志的原生显示控件。连接会话和导出控制器负责读取、分页及文件操作。

mod export;
mod storage;
mod table;

use nsh_base::{ButtonElement, progress, theme};
use nsh_core::{element::ImageSrc, prelude::*};

use crate::shell::{ButtonStyle, action as shell_action, action_text, hinted_action};

pub use export::NativeLogExportStatus;
pub use storage::NativeLogStorage;
pub use table::NativeLogTable;

fn panel() -> View {
    view().app_class("shrink-0 rounded-(--radius-card) border border-border bg-card")
}

fn muted(label: impl IntoReactive<SharedString>) -> Text {
    text(label)
        .text_sm()
        .text_color(move || theme().muted_foreground)
}

fn error_notice(message: impl IntoReactive<SharedString>) -> View {
    view()
        .app_class("shrink-0 rounded-(--radius) border px-3 py-2")
        .border_l(px(3.0))
        .border_color(move || theme().destructive.opacity(0.35))
        .border_l_color(move || theme().destructive)
        .bg(move || {
            theme()
                .color("error-surface")
                .unwrap_or_else(|| theme().destructive.opacity(0.08))
        })
        .role(AccessibilityRole::Alert)
        .child(
            text(message)
                .text_sm()
                .text_color(move || theme().destructive),
        )
}

fn progress_bar(
    label: impl Fn() -> SharedString + Copy + 'static,
    percent: impl Fn() -> Option<f32> + Copy + 'static,
) -> impl IntoElement {
    view()
        .gap_2()
        .child(
            text(label)
                .text_sm()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(move || theme().color("info").unwrap_or_else(|| theme().primary)),
        )
        .child(progress_track(label, percent, "h-2", "bg-info"))
}

fn progress_track(
    label: impl Fn() -> SharedString + Copy + 'static,
    percent: impl Fn() -> Option<f32> + Copy + 'static,
    height: &'static str,
    indicator: &'static str,
) -> impl IntoElement {
    progress()
        .flex_shrink(0.0)
        .accessibility_label(move || Some(label()))
        .value(move || percent().unwrap_or_default())
        .indeterminate(move || percent().is_none())
        .track_class(format!(
            "{height} overflow-hidden rounded-(--radius) bg-border"
        ))
        .indicator_class(move || {
            let width = if percent().is_some() {
                ""
            } else {
                "w-1/3 animate-pulse motion-reduce:animate-none"
            };
            Some(format!("h-full {width} rounded-(--radius) {indicator}").into())
        })
}

fn action() -> ButtonElement {
    shell_action(ButtonStyle::Outline)
}

fn icon(src: Prop<ImageSrc>) -> impl IntoElement {
    image(src)
        .w_4()
        .h_4()
        .flex_shrink(0.0)
        .tint_color(move || theme().foreground)
        .accessible(false)
}

fn ghost_action() -> ButtonElement {
    shell_action(ButtonStyle::Quiet)
}

fn icon_action(
    label: impl Fn() -> SharedString + Copy + 'static,
    src: Prop<ImageSrc>,
    on_press: impl Fn() + 'static,
) -> View {
    hinted_action(
        label,
        ghost_action()
            .w_8()
            .px_0()
            .accessibility_label(move || Some(label()))
            .on_press(move |_: &()| on_press())
            .child(icon(src)),
    )
}

fn action_label(
    label: impl IntoReactive<SharedString>,
    color: impl Fn() -> AdaptiveColor + 'static,
) -> Text {
    action_text(label, ButtonStyle::Outline)
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(color)
}

fn badge(
    label: impl IntoReactive<SharedString>,
    color: impl Fn() -> AdaptiveColor + Copy + 'static,
) -> View {
    view()
        .app_class("min-w-[3.4rem] self-start shrink-0 items-center justify-center rounded-(--radius) px-1.5 py-0.5")
        .bg(move || color().opacity(0.12))
        .child(
            text(label)
                .text_xs()
                .font_weight(FontWeight::BOLD)
                .text_color(color),
        )
}
