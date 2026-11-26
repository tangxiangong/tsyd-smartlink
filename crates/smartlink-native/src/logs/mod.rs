//! 设备日志的原生显示控件。连接会话和导出控制器负责读取、分页及文件操作。

mod export;
mod storage;
mod table;

use nsh_base::{ButtonElement, progress, theme};
use nsh_core::{element::ImageSrc, prelude::*};

use crate::ui::{
    BadgeSize, BadgeVariant, ButtonStyle, Tone, badge as ui_badge, button, button_text,
    hinted_action, icon as ui_icon, icon_button, muted as ui_muted, notice as ui_notice,
    panel as ui_panel, row_button,
};

pub use export::NativeLogExportStatus;
pub use storage::NativeLogStorage;
pub use table::NativeLogTable;

fn panel() -> View {
    ui_panel()
}

fn muted(label: impl IntoReactive<SharedString>) -> Text {
    ui_muted(label)
}

fn error_notice(message: impl IntoReactive<SharedString>) -> View {
    ui_notice(message, || Tone::Destructive)
        .border_l(px(3.0))
        .border_l_color(move || theme().destructive)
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
                .text_color(move || Tone::Info.color()),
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
    row_button(ButtonStyle::Outline)
}

fn icon(src: Prop<ImageSrc>) -> impl IntoElement {
    ui_icon(src, 16.0, move || theme().foreground)
}

fn ghost_action() -> ButtonElement {
    button(ButtonStyle::Quiet)
}

fn icon_action(
    label: impl Fn() -> SharedString + Copy + 'static,
    src: Prop<ImageSrc>,
    on_press: impl Fn() + 'static,
) -> View {
    hinted_action(
        label,
        icon_button(ButtonStyle::Quiet)
            .accessibility_label(move || Some(label()))
            .on_press(move |_: &()| on_press())
            .child(icon(src)),
    )
}

fn action_label(
    label: impl IntoReactive<SharedString>,
    color: impl Fn() -> AdaptiveColor + 'static,
) -> Text {
    button_text(label, ButtonStyle::Outline).text_color(color)
}

fn badge(
    label: impl IntoReactive<SharedString>,
    tone: impl Fn() -> Tone + Copy + 'static,
) -> View {
    ui_badge(label, tone, BadgeVariant::Tinted, BadgeSize::Sm).min_w(px(54.0))
}
