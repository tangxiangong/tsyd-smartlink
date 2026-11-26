//! 设备工作区使用统一详情面板、标题、按钮和主题颜色。

mod battery;
mod header;
mod usage;
mod version;

pub use battery::DeviceBatteryDetails;
pub use header::DeviceHeader;
pub use usage::DeviceUsageDetails;
pub use version::DeviceVersion;

use nsh_base::theme;
use nsh_core::{element::ImageSrc, prelude::*};

use crate::spinner::loading_spinner;
use crate::ui::{
    ButtonStyle, Tone, button, button_text, control_radius, icon as ui_icon, muted as ui_muted,
    panel as ui_panel, surface as ui_surface, surface_muted as ui_surface_muted,
};

/// 带名称和文本值的设备详情项。
#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct DeviceDetailRow {
    /// 字段名称。
    pub label: SharedString,
    /// 已格式化的设备数据。
    pub value: SharedString,
}

fn panel() -> View {
    ui_panel()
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
                .rounded(control_radius)
                .bg(move || theme().primary.opacity(0.1))
                .child(ui_icon(src, 16.0, move || theme().primary)),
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
    ui_muted(label)
}

fn detail_label(label: impl IntoReactive<SharedString>) -> Text {
    ui_muted(label).text_xs().font_weight(FontWeight::MEDIUM)
}

fn measurement_value(row: Prop<DeviceDetailRow>) -> Text {
    text(move || row.with(|value| value.value.clone()))
        .font_weight(FontWeight::SEMIBOLD)
        .tabular_nums()
        .text_color(move || theme().foreground)
}

fn device_action(
    label: Prop<SharedString>,
    src: Prop<ImageSrc>,
    disabled: Prop<bool>,
    busy: Prop<bool>,
    destructive: bool,
    on_press: impl Fn() + 'static,
) -> impl IntoElement {
    let style = if destructive {
        ButtonStyle::Danger
    } else {
        ButtonStyle::Outline
    };
    let color = move || style.foreground();
    let icon_size = 16.0;
    button(style)
        .accessibility_label(move || Some(label.get()))
        .disabled(disabled)
        .on_press(move |_: &()| on_press())
        .child(when(
            move || busy.get(),
            move || loading_spinner(icon_size, move || (color(), 0.28)),
        ))
        .child(when(
            move || !busy.get(),
            move || ui_icon(src, icon_size, color),
        ))
        .child(button_text(label, style))
}

fn surface() -> AdaptiveColor {
    ui_surface()
}

fn muted_surface() -> AdaptiveColor {
    ui_surface_muted()
}

fn status_color(name: &str) -> AdaptiveColor {
    match name {
        "success" => Tone::Success.color(),
        "warning" => Tone::Warning.color(),
        "info" => Tone::Info.color(),
        "destructive" => Tone::Destructive.color(),
        other => theme().color(other).unwrap_or_else(|| theme().foreground),
    }
}
