//! 桌面顶栏、导航与设备总览的原生界面。

mod desktop;
mod overview;

pub use desktop::{DesktopShell, SidebarDevice};
pub use overview::{OverviewDeviceRow, OverviewFrame};

use nsh_base::{ButtonElement, button, theme, tooltip};
use nsh_core::{
    element::{Image, ImageSrc},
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
    fn color(self) -> AdaptiveColor {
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

#[derive(Clone, Copy)]
enum ButtonStyle {
    Quiet,
    Primary,
    Danger,
}

impl ButtonStyle {
    fn foreground(self) -> AdaptiveColor {
        if matches!(self, Self::Danger) {
            theme().destructive
        } else {
            theme().foreground
        }
    }
}

fn chrome_color() -> AdaptiveColor {
    let theme = theme();
    theme
        .color("chrome-fill")
        .or_else(|| theme.color("chrome"))
        .unwrap_or(theme.sidebar)
}

fn workspace_color() -> AdaptiveColor {
    let theme = theme();
    theme.color("workspace").unwrap_or(theme.background)
}

fn surface_muted() -> AdaptiveColor {
    let theme = theme();
    theme.color("surface-muted").unwrap_or(theme.muted)
}

fn action_surface() -> AdaptiveColor {
    let theme = theme();
    theme.color("action-surface").unwrap_or(theme.card)
}

fn action(style: ButtonStyle) -> ButtonElement {
    button()
        .flex_row()
        .h_7()
        .flex_shrink(0.0)
        .items_center()
        .justify_center()
        .px_3()
        .gap_2()
        .rounded(px(if cfg!(target_os = "windows") {
            4.0
        } else {
            6.0
        }))
        .border_1()
        .border_color(move || {
            let theme = theme();
            if matches!(style, ButtonStyle::Primary) {
                theme.foreground.opacity(0.22)
            } else {
                theme.border.opacity(0.0)
            }
        })
        .bg(move || {
            if matches!(style, ButtonStyle::Primary) {
                action_surface()
            } else {
                theme().card.opacity(0.0)
            }
        })
        .hover(move |state| {
            state.bg(move || {
                let theme = theme();
                match style {
                    ButtonStyle::Primary => theme.muted,
                    ButtonStyle::Danger => theme.destructive.opacity(0.10),
                    ButtonStyle::Quiet => theme.primary.opacity(0.10),
                }
            })
        })
        .active(|state| state.opacity(0.75))
        .selected_style(|state| {
            state.bg(move || {
                let theme = theme();
                if cfg!(target_os = "windows") {
                    theme.foreground.opacity(0.07)
                } else {
                    theme.primary.opacity(0.14)
                }
            })
        })
        .focus_visible(|state| state.border_color(move || theme().ring))
        .disabled_style(|state| state.opacity(0.45))
        .transition_colors()
}

fn icon(source: Prop<ImageSrc>, size: f32, color: impl Fn() -> AdaptiveColor + 'static) -> Image {
    image(source)
        .w(px(size))
        .h(px(size))
        .flex_shrink(0.0)
        .tint_color(color)
        .accessible(false)
}

fn action_text(label: impl IntoReactive<SharedString>, style: ButtonStyle) -> Text {
    text(label)
        .text_size(px(if cfg!(target_os = "windows") {
            14.0
        } else {
            13.0
        }))
        .font_weight(FontWeight::MEDIUM)
        .text_color(move || style.foreground())
}

fn hinted_action(label: impl IntoReactive<SharedString>, button: ButtonElement) -> View {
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
        .child(button)
}

fn badge(label: impl IntoReactive<SharedString>, tone: impl Fn() -> ShellTone + 'static) -> View {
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

fn muted(label: impl IntoReactive<SharedString>) -> Text {
    text(label)
        .text_xs()
        .text_color(move || theme().muted_foreground)
}
