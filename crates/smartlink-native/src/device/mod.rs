//! 设备工作区使用统一详情面板、标题、按钮和主题颜色。

mod battery;
mod header;
mod usage;
mod version;

pub use battery::DeviceBatteryDetails;
pub use header::DeviceHeader;
pub use usage::DeviceUsageDetails;
pub use version::DeviceVersion;

use nsh_base::{button, theme};
use nsh_core::{element::ImageSrc, prelude::*};

/// 带名称和文本值的设备详情项。
#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct DeviceDetailRow {
    /// 字段名称。
    pub label: SharedString,
    /// 已格式化的设备数据。
    pub value: SharedString,
}

fn panel() -> View {
    view()
        .flex_shrink(0.0)
        .overflow_hidden()
        .border_1()
        .border_color(move || theme().border)
        .bg(move || theme().card)
        .app_class("rounded-(--radius-card)")
}

fn detail_section() -> View {
    view()
        .border_t(px(1.0))
        .border_color(move || theme().border)
}

fn detail_header() -> View {
    view()
        .flex_row()
        .flex_wrap()
        .items_center()
        .justify_between()
        .gap_3()
        .px_5()
        .py_4()
        .border_b(px(1.0))
        .border_color(move || theme().border)
}

fn illustrated_title(label: Prop<SharedString>, src: Prop<ImageSrc>) -> View {
    view()
        .flex_row()
        .items_center()
        .gap_3()
        .child(
            view()
                .w_9()
                .h_9()
                .items_center()
                .justify_center()
                .rounded(px(12.0))
                .bg(move || theme().primary.opacity(0.1))
                .child(icon(src, 16.0, move || theme().primary)),
        )
        .child(section_title(label))
}

fn section_title(label: Prop<SharedString>) -> Text {
    text(label)
        .font_weight(FontWeight::SEMIBOLD)
        .role(AccessibilityRole::Header)
        .text_color(move || theme().foreground)
}

fn muted(label: impl IntoReactive<SharedString>) -> Text {
    text(label)
        .text_sm()
        .text_color(move || theme().muted_foreground)
}

fn detail_label(label: impl IntoReactive<SharedString>) -> Text {
    muted(label)
        .text_xs()
        .uppercase()
        .letter_spacing(px(0.8))
        .font_weight(FontWeight::SEMIBOLD)
}

fn measurement_value(row: Prop<DeviceDetailRow>) -> Text {
    text(move || row.with(|value| value.value.clone()))
        .font_weight(FontWeight::BOLD)
        .tabular_nums()
        .text_color(move || theme().foreground)
}

fn icon(
    src: Prop<ImageSrc>,
    size: f32,
    color: impl Fn() -> AdaptiveColor + 'static,
) -> impl IntoElement {
    image(src)
        .w(px(size))
        .h(px(size))
        .flex_shrink(0.0)
        .tint_color(color)
        .accessible(false)
}

fn device_action(
    label: Prop<SharedString>,
    src: Prop<ImageSrc>,
    disabled: Prop<bool>,
    busy: Prop<bool>,
    destructive: bool,
    on_press: impl Fn() + 'static,
) -> impl IntoElement {
    let color = move || {
        if destructive {
            theme().destructive
        } else {
            theme().foreground
        }
    };
    let icon_size = if destructive { 20.0 } else { 16.0 };
    button()
        .flex_row()
        .h(px(if destructive { 40.0 } else { 32.0 }))
        .flex_shrink(0.0)
        .items_center()
        .justify_center()
        .gap_2()
        .px_3()
        .app_class("rounded-(--radius-field)")
        .when(!destructive, |action| {
            action
                .border_1()
                .border_color(move || theme().border)
                .bg(move || theme().color("action-surface").unwrap_or(theme().card))
        })
        .hover(move |style| {
            style.bg(move || {
                if destructive {
                    theme().destructive.opacity(0.1)
                } else {
                    theme().muted
                }
            })
        })
        .active(|style| style.opacity(0.75))
        .focus_visible(|style| style.outline(px(1.0)).outline_color(move || theme().ring))
        .disabled_style(|style| style.opacity(0.45))
        .accessibility_label(move || Some(label.get()))
        .disabled(disabled)
        .on_press(move |_: &()| on_press())
        .child(when(
            move || busy.get(),
            move || loading_icon(icon_size, color),
        ))
        .child(when(
            move || !busy.get(),
            move || icon(src, icon_size, color),
        ))
        .child(
            text(label)
                .text_size(px(13.0))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(color),
        )
}

fn loading_icon(size: f32, color: impl Fn() -> AdaptiveColor + Copy + 'static) -> View {
    view()
        .w(px(size))
        .h(px(size))
        .flex_shrink(0.0)
        .rounded_full()
        .border_2()
        .border_color(move || color().opacity(0.28))
        .border_t_color(color)
        .animate_spin()
        .app_class("motion-reduce:animate-none")
        .accessible(false)
}

fn surface() -> AdaptiveColor {
    theme().color("surface").unwrap_or(theme().card)
}

fn muted_surface() -> AdaptiveColor {
    theme().color("surface-muted").unwrap_or(theme().muted)
}

fn status_color(name: &str) -> AdaptiveColor {
    theme().color(name).unwrap_or_else(|| theme().foreground)
}
