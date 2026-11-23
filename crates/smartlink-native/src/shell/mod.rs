//! 桌面顶栏、导航与设备总览的原生界面。

mod desktop;
mod overview;

pub use desktop::{DesktopShell, SidebarDevice};
pub use overview::{OverviewDeviceRow, OverviewFrame, OverviewMethod};

use nsh_base::{ButtonElement, TooltipElement, button, theme, tooltip};
use nsh_core::{
    element::{Image, ImageSrc},
    platform::Os,
    prelude::*,
};

/// 与 SmartLink 主题语义角色对应的状态颜色。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PropEnum)]
pub enum ShellTone {
    #[default]
    Muted,
    Primary,
    Success,
    Warning,
    Destructive,
    Info,
}

impl ShellTone {
    pub(crate) fn color(self) -> AdaptiveColor {
        let theme = theme();
        match self {
            Self::Muted => theme.muted_foreground,
            Self::Primary => theme.primary,
            Self::Destructive => theme.destructive,
            Self::Success => theme.color("success").unwrap_or(theme.primary),
            Self::Warning => theme.color("warning").unwrap_or(theme.destructive),
            Self::Info => theme.color("info").unwrap_or(theme.primary),
        }
    }
}

/// 外壳按钮的强调层级：Accent 是页面唯一的主操作，Outline 是普通命令，Quiet 用于导航和工具栏。
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum ButtonStyle {
    Quiet,
    Outline,
    Accent,
    Danger,
}

impl ButtonStyle {
    pub(crate) fn foreground(self) -> AdaptiveColor {
        match self {
            Self::Danger => theme().destructive,
            Self::Accent => theme().primary_foreground,
            Self::Quiet | Self::Outline => theme().foreground,
        }
    }
}

pub(crate) fn chrome_color() -> AdaptiveColor {
    let theme = theme();
    theme
        .color("chrome-fill")
        .or_else(|| theme.color("chrome"))
        .unwrap_or(theme.sidebar)
}

pub(crate) fn workspace_color() -> AdaptiveColor {
    let theme = theme();
    theme.color("workspace").unwrap_or(theme.background)
}

pub(crate) fn surface_muted() -> AdaptiveColor {
    let theme = theme();
    theme.color("surface-muted").unwrap_or(theme.muted)
}

pub(crate) fn action_surface() -> AdaptiveColor {
    let theme = theme();
    theme.color("action-surface").unwrap_or(theme.card)
}

pub(crate) fn control_height() -> f32 {
    match os() {
        Os::Windows => 32.0,
        Os::Linux => 34.0,
        _ => 28.0,
    }
}

pub(crate) fn control_font_size() -> f32 {
    match os() {
        Os::Windows | Os::Linux => 14.0,
        _ => 13.0,
    }
}

pub(crate) fn control_radius() -> f32 {
    match os() {
        Os::Windows => 4.0,
        _ => 6.0,
    }
}

pub(crate) fn action(style: ButtonStyle) -> ButtonElement {
    button()
        .flex_row()
        .h(px(control_height()))
        .flex_shrink(0.0)
        .items_center()
        .justify_center()
        .px_3()
        .gap_2()
        .rounded(px(control_radius()))
        .border_1()
        .border_color(move || {
            let theme = theme();
            match style {
                ButtonStyle::Outline => theme.foreground.opacity(0.22),
                ButtonStyle::Accent => theme.primary,
                ButtonStyle::Quiet | ButtonStyle::Danger => theme.border.opacity(0.0),
            }
        })
        .bg(move || match style {
            ButtonStyle::Outline => action_surface(),
            ButtonStyle::Accent => theme().primary,
            ButtonStyle::Quiet | ButtonStyle::Danger => theme().card.opacity(0.0),
        })
        .hover(move |state| {
            state.bg(move || {
                let theme = theme();
                match style {
                    ButtonStyle::Outline => theme.muted,
                    ButtonStyle::Accent => theme.primary.opacity(0.88),
                    ButtonStyle::Danger => theme.destructive.opacity(0.10),
                    ButtonStyle::Quiet => theme.foreground.opacity(0.06),
                }
            })
        })
        .active(|state| state.opacity(0.75))
        .selected_style(|state| {
            state.bg(move || {
                let theme = theme();
                theme.foreground.opacity(0.08)
            })
        })
        .focus_visible(|state| state.border_color(move || theme().ring))
        .disabled_style(|state| state.opacity(0.45))
        .transition_colors()
}

pub(crate) fn icon(
    source: Prop<ImageSrc>,
    size: f32,
    color: impl Fn() -> AdaptiveColor + 'static,
) -> Image {
    image(source)
        .w(px(size))
        .h(px(size))
        .flex_shrink(0.0)
        .tint_color(color)
        .accessible(false)
}

pub(crate) fn action_text(label: impl IntoReactive<SharedString>, style: ButtonStyle) -> Text {
    text(label)
        .text_size(px(control_font_size()))
        .font_weight(FontWeight::MEDIUM)
        .text_color(move || style.foreground())
}

pub(crate) fn tooltip_box(label: impl IntoReactive<SharedString>) -> TooltipElement {
    tooltip()
        .app_class("rounded-(--radius) border border-border bg-popover px-2 py-1")
        .child(
            text(label)
                .text_xs()
                .text_color(move || theme().popover_foreground),
        )
}

pub(crate) fn hinted_action(label: impl IntoReactive<SharedString>, button: ButtonElement) -> View {
    view()
        .flex_shrink(0.0)
        .tooltip(tooltip_box(label))
        .child(button)
}

pub(crate) fn badge(
    label: impl IntoReactive<SharedString>,
    tone: impl Fn() -> ShellTone + 'static,
) -> View {
    view()
        .self_start()
        .flex_shrink(0.0)
        .rounded_full()
        .border_1()
        .border_color(move || theme().border)
        .bg(move || theme().card)
        .px_2()
        .py_1()
        .child(
            text(label)
                .text_xs()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(move || tone().color()),
        )
}

pub(crate) fn muted(label: impl IntoReactive<SharedString>) -> Text {
    text(label)
        .text_xs()
        .text_color(move || theme().muted_foreground)
}
