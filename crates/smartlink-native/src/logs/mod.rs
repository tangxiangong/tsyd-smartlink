//! 设备日志的原生显示控件。连接会话和导出控制器负责读取、分页及文件操作。

mod export;
mod storage;
mod table;

use nsh_base::{ButtonElement, button, progress, theme, tooltip};
use nsh_core::{element::ImageSrc, prelude::*};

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
        .bg(move || theme().destructive.opacity(0.07))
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
            let width = if percent().is_some() { "" } else { "w-1/4" };
            Some(format!("h-full {width} rounded-(--radius) {indicator}").into())
        })
}

fn action() -> ButtonElement {
    button()
        .app_class("transition-colors duration-150 motion-reduce:transition-none")
        .flex_row()
        .h_8()
        .flex_shrink(0.0)
        .items_center()
        .justify_center()
        .gap_2()
        .px_3()
        .rounded(move || theme().radius)
        .border_1()
        .border_color(move || theme().border)
        .bg(move || theme().card)
        .hover(|style| style.bg(move || theme().muted))
        .active(|style| style.opacity(0.75))
        .focus_visible(|style| style.border_color(move || theme().ring))
        .disabled_style(|style| style.opacity(0.45))
}

fn icon(src: Prop<ImageSrc>) -> impl IntoElement {
    image(src)
        .w_5()
        .h_5()
        .flex_shrink(0.0)
        .tint_color(move || theme().foreground)
        .accessible(false)
}

fn ghost_action() -> ButtonElement {
    action()
        .bg(move || theme().card.opacity(0.0))
        .border_color(move || theme().border.opacity(0.0))
}

fn icon_action(
    label: impl Fn() -> SharedString + Copy + 'static,
    src: Prop<ImageSrc>,
    on_press: impl Fn() + 'static,
) -> View {
    view()
        .flex_shrink(0.0)
        .tooltip(
            tooltip()
                .app_class("rounded-(--radius) border border-border bg-popover px-2 py-1")
                .child(
                    text(label)
                        .text_xs()
                        .text_color(move || theme().popover_foreground),
                ),
        )
        .child(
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
    text(label)
        .text_sm()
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
