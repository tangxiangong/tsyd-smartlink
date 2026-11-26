//! 统一的原生命名 UI 层：语义色调、表面、按钮、徽标、提示、监护读数与动效令牌。
//! 各业务模块（shell、device、logs、monitor、alarms）只从此处组合，不再各自复制样式函数。

use nsh_base::{ButtonElement, TooltipElement, button as base_button, theme, tooltip};
use nsh_core::{
    GlassEffect, MacOsBackdrop, MacOsBackdropBlending, MacOsBackdropMaterial, MacOsBackdropState,
    element::{Image, ImageSrc},
    platform::Os,
    prelude::*,
};

/// 动效时长令牌（毫秒），与 TSX `src/ui/motion.ts` 和 `DESIGN.md` 保持一致。
pub(crate) const MOTION_FAST_MS: f32 = 100.0;
pub(crate) const MOTION_BASE_MS: f32 = 150.0;
#[allow(dead_code)]
pub(crate) const MOTION_SLOW_MS: f32 = 200.0;

/// 应用内唯一的语义色调，与主题令牌和 TSX `Tone` 一一对应。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) enum Tone {
    #[default]
    Muted,
    Primary,
    Success,
    Warning,
    Destructive,
    Info,
}

impl Tone {
    /// 前景色或强调色。回退规则全应用唯一。
    pub(crate) fn color(self) -> AdaptiveColor {
        let theme = theme();
        match self {
            Self::Muted => theme.muted_foreground,
            Self::Primary => theme.primary,
            Self::Success => theme.color("success").unwrap_or(theme.primary),
            Self::Warning => theme.color("warning").unwrap_or(theme.foreground),
            Self::Destructive => theme.destructive,
            Self::Info => theme.color("info").unwrap_or(theme.primary),
        }
    }

    /// 告警表面与边框（用于 Notice、故障面板与告警读数卡）。
    pub(crate) fn alert_surface(self) -> (AdaptiveColor, AdaptiveColor) {
        let theme = theme();
        let (surface, border) = match self {
            Self::Warning => ("warning-surface", "warning-border"),
            Self::Destructive => ("error-surface", "error-border"),
            Self::Info => return (self.color().opacity(0.10), self.color().opacity(0.35)),
            _ => return (theme.card, theme.border),
        };
        (
            theme
                .color(surface)
                .unwrap_or_else(|| self.color().opacity(0.12)),
            theme
                .color(border)
                .unwrap_or_else(|| self.color().opacity(0.45)),
        )
    }

    /// 浅底徽标填充色。
    pub(crate) fn tint_surface(self) -> AdaptiveColor {
        let theme = theme();
        match self {
            Self::Destructive => theme
                .color("error-surface")
                .unwrap_or_else(|| theme.destructive.opacity(0.14)),
            Self::Warning => theme
                .color("warning-surface")
                .unwrap_or_else(|| self.color().opacity(0.14)),
            Self::Muted => theme.muted,
            other => other.color().opacity(0.12),
        }
    }

    /// 实底徽标前景色。
    pub(crate) fn solid_foreground(self) -> AdaptiveColor {
        let theme = theme();
        match self {
            Self::Warning => theme.color("warning-foreground").unwrap_or(theme.card),
            Self::Destructive => theme.color("destructive-foreground").unwrap_or(theme.card),
            Self::Primary | Self::Success | Self::Info => theme.primary_foreground,
            Self::Muted => theme.foreground,
        }
    }
}

/// 按钮强调层级：Accent 是页面唯一的主操作，Outline 是普通命令，Quiet 用于导航和工具栏。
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

/// 徽标样式变体。
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum BadgeVariant {
    /// 中性细描边胶囊（用于分类或低强调标签）。
    Neutral,
    /// 浅语义底色徽标（用于状态与日志级别）。
    Tinted,
    /// 高对比实底徽标（用于告警/故障严重程度）。
    Solid,
}

/// 徽标尺寸档位。
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum BadgeSize {
    Sm,
    Md,
}

/// 监护读数尺寸档位：主读数与次读数，不随是否存在目标值跳变。
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum ReadoutSize {
    Primary,
    Secondary,
}

// --- 平台材质判断 ---

pub(crate) fn macos_liquid_glass() -> bool {
    os() == Os::MacOs && os_version().0 >= 26
}

pub(crate) fn macos_legacy_backdrop() -> bool {
    os() == Os::MacOs && os_version().0 < 26
}

pub(crate) fn macos_backdrop(
    material: MacOsBackdropMaterial,
    blending: MacOsBackdropBlending,
) -> MacOsBackdrop {
    let mut backdrop = MacOsBackdrop::default();
    backdrop.material = material;
    backdrop.blending = blending;
    backdrop.state = MacOsBackdropState::FollowsWindowActiveState;
    backdrop
}

/// 统一浮层表面材质（Popover、Tooltip、阶段提示框共用）。
pub(crate) fn floating_surface<S: Styled>(surface: S, fill: fn() -> AdaptiveColor) -> S {
    match os() {
        Os::MacOs if macos_liquid_glass() => surface
            .glass_effect(GlassEffect::Regular)
            .backdrop_blur(px(24.0)),
        Os::MacOs => surface.backdrop_blur(px(24.0)),
        Os::Windows => surface
            .backdrop_blur(px(24.0))
            .bg(move || fill().opacity(0.92)),
        _ => surface.bg(fill),
    }
}

// --- 主题数值与颜色令牌 ---

pub(crate) fn control_height() -> f32 {
    theme().number("control-h").unwrap_or_else(|| match os() {
        Os::Android => 48.0,
        Os::Ios => 44.0,
        Os::Linux => 34.0,
        _ => 32.0,
    })
}

pub(crate) fn control_height_sm() -> f32 {
    theme()
        .number("control-h-sm")
        .unwrap_or_else(|| match os() {
            Os::Android => 48.0,
            Os::Ios => 44.0,
            _ => 28.0,
        })
}

pub(crate) fn control_font_size() -> f32 {
    theme()
        .number("text-control")
        .unwrap_or_else(|| match os() {
            Os::Ios | Os::Android => 15.0,
            Os::MacOs => 13.0,
            _ => 14.0,
        })
}

pub(crate) fn control_radius() -> Points {
    theme().radius
}

pub(crate) fn button_radius() -> Points {
    let theme = theme();
    theme
        .number("radius-button")
        .map(px)
        .unwrap_or(theme.radius)
}

pub(crate) fn card_radius() -> Points {
    let theme = theme();
    theme.number("radius-card").map(px).unwrap_or(theme.radius)
}

pub(crate) fn field_radius() -> Points {
    let theme = theme();
    theme.number("radius-field").map(px).unwrap_or(theme.radius)
}

pub(crate) fn display_lg_size() -> f32 {
    theme().number("text-display-lg").unwrap_or(36.0)
}

pub(crate) fn display_md_size() -> f32 {
    theme().number("text-display-md").unwrap_or(28.0)
}

pub(crate) fn heading_size() -> f32 {
    theme().number("text-heading").unwrap_or(20.0)
}

pub(crate) fn press_scale() -> f32 {
    theme().number("press-scale").unwrap_or(0.97)
}

pub(crate) fn icon_press_scale() -> f32 {
    theme().number("icon-press-scale").unwrap_or(0.95)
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

pub(crate) fn surface() -> AdaptiveColor {
    let theme = theme();
    theme.color("surface").unwrap_or(theme.card)
}

pub(crate) fn surface_muted() -> AdaptiveColor {
    let theme = theme();
    theme.color("surface-muted").unwrap_or(theme.muted)
}

pub(crate) fn action_surface() -> AdaptiveColor {
    let theme = theme();
    theme.color("action-surface").unwrap_or(theme.card)
}

pub(crate) fn action_surface_hover() -> AdaptiveColor {
    let theme = theme();
    theme
        .color("action-surface-hover")
        .unwrap_or_else(|| theme.muted)
}

pub(crate) fn action_surface_pressed() -> AdaptiveColor {
    let theme = theme();
    theme
        .color("action-surface-pressed")
        .unwrap_or_else(action_surface_hover)
}

pub(crate) fn primary_hover() -> AdaptiveColor {
    let theme = theme();
    theme
        .color("primary-hover")
        .unwrap_or_else(|| theme.primary.opacity(0.88))
}

pub(crate) fn primary_pressed() -> AdaptiveColor {
    let theme = theme();
    theme
        .color("primary-pressed")
        .unwrap_or_else(primary_hover)
}

/// 按主题分别合成浅色填充，避免直接透出下方不同的工作区材料。
pub(crate) fn tint(base: AdaptiveColor, accent: AdaptiveColor, opacity: f32) -> AdaptiveColor {
    AdaptiveColor::new(
        base.light.blend(accent.light.opacity(opacity)),
        base.dark.blend(accent.dark.opacity(opacity)),
    )
}

// --- 动效辅助 ---

pub(crate) fn motion_duration(ms: f32) -> f32 {
    if reduce_motion() { 0.0 } else { ms }
}

pub(crate) fn transition_fast<S: Styled>(element: S) -> S {
    element
        .transition_colors()
        .duration(move || motion_duration(MOTION_FAST_MS))
        .ease_out()
}

// --- 表面与容器 ---

/// 标准内容面板（无阴影、细描边、card 表面与统一圆角）。
pub(crate) fn panel() -> View {
    view()
        .flex_shrink(0.0)
        .overflow_hidden()
        .rounded(card_radius)
        .border_1()
        .border_color(move || theme().border)
        .bg(move || theme().card)
}

/// 统一提示浮层，与 TSX `TooltipLabel` 共享同一套玻璃/模糊与阴影规则。
pub(crate) fn tooltip_box(label: impl IntoReactive<SharedString>) -> TooltipElement {
    let liquid_glass = macos_liquid_glass();
    floating_surface(
        tooltip()
            .rounded(control_radius)
            .style_when(!liquid_glass, |style| {
                style.border_1().border_color(move || theme().border)
            })
            .px_2()
            .py_1()
            .shadow_sm(),
        || theme().popover,
    )
    .child(
        text(label)
            .text_xs()
            .text_color(move || theme().popover_foreground),
    )
}

/// 统一内联提示条（用于错误、警告与信息提示）。
pub(crate) fn notice(
    message: impl IntoReactive<SharedString>,
    tone: impl Fn() -> Tone + Copy + 'static,
) -> View {
    view()
        .flex_shrink(0.0)
        .rounded(control_radius)
        .border_1()
        .border_color(move || tone().alert_surface().1)
        .bg(move || tone().alert_surface().0)
        .px_3()
        .py_2()
        .role(AccessibilityRole::Alert)
        .child(
            text(message)
                .text_sm()
                .text_color(move || theme().foreground),
        )
}

// --- 排版 ---

/// 区块主标题（15pt SEMIBOLD，带 Header 语义角色）。
pub(crate) fn section_title(label: impl IntoReactive<SharedString>) -> Text {
    text(label)
        .text_size(px(15.0))
        .font_weight(FontWeight::SEMIBOLD)
        .role(AccessibilityRole::Header)
        .text_color(move || theme().foreground)
}

/// 卡片内标题或强调文本（base SEMIBOLD，不再混用 BOLD）。
pub(crate) fn heading(label: impl IntoReactive<SharedString>) -> Text {
    text(label)
        .text_base()
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(move || theme().foreground)
}

/// 14pt 次要说明文字。
pub(crate) fn muted(label: impl IntoReactive<SharedString>) -> Text {
    text(label)
        .text_sm()
        .text_color(move || theme().muted_foreground)
}

/// 12pt 辅助标签与元数据（应用内可读字号下限，不低于 12pt）。
pub(crate) fn caption(label: impl IntoReactive<SharedString>) -> Text {
    text(label)
        .text_xs()
        .text_color(move || theme().muted_foreground)
}

// --- 按钮与图标 ---

/// 标准交互按钮：与 TSX `Action` 共享高度、圆角、状态底色与按压缩放反馈。
pub(crate) fn button(style: ButtonStyle) -> ButtonElement {
    styled_button(style, PressMotion::Button)
}

/// 方形图标按钮：紧凑尺寸（桌面 28pt / 移动 44-48pt）与 `icon-press-scale` 按压反馈。
pub(crate) fn icon_button(style: ButtonStyle) -> ButtonElement {
    styled_button(style, PressMotion::Icon)
        .w(move || px(control_height_sm()))
        .h(move || px(control_height_sm()))
        .px_0()
}

/// 侧栏行、分页项与宽胶囊按钮：按下加深底色但不缩放（遵循 NSH 行按压规范）。
pub(crate) fn row_button(style: ButtonStyle) -> ButtonElement {
    styled_button(style, PressMotion::Wash)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PressMotion {
    Button,
    Icon,
    Wash,
}

fn styled_button(style: ButtonStyle, motion: PressMotion) -> ButtonElement {
    let base = base_button()
        .flex_row()
        .h(move || px(control_height()))
        .flex_shrink(0.0)
        .items_center()
        .justify_center()
        .px_3()
        .gap_2()
        .rounded(move || {
            if motion == PressMotion::Wash {
                control_radius()
            } else {
                button_radius()
            }
        })
        .border_1()
        .border_color(move || {
            let theme = theme();
            match style {
                ButtonStyle::Outline => theme.border,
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
            state.bg(move || match style {
                ButtonStyle::Outline => action_surface_hover(),
                ButtonStyle::Accent => primary_hover(),
                ButtonStyle::Danger => theme().destructive.opacity(0.10),
                ButtonStyle::Quiet => theme().foreground.opacity(0.07),
            })
        })
        .active(move |state| {
            let pressed = state.bg(move || match style {
                ButtonStyle::Outline => action_surface_pressed(),
                ButtonStyle::Accent => primary_pressed(),
                ButtonStyle::Danger => theme().destructive.opacity(0.16),
                ButtonStyle::Quiet => theme().foreground.opacity(0.12),
            });
            match motion {
                PressMotion::Wash => pressed,
                PressMotion::Icon => {
                    pressed.scale(move || if reduce_motion() { 1.0 } else { icon_press_scale() })
                }
                PressMotion::Button => {
                    pressed.scale(move || if reduce_motion() { 1.0 } else { press_scale() })
                }
            }
        })
        .selected_style(|state| state.bg(move || theme().foreground.opacity(0.09)))
        .focus_visible(|state| state.border_color(move || theme().ring))
        .disabled_style(|state| state.opacity(0.45));
    if motion == PressMotion::Wash {
        transition_fast(base)
    } else {
        base.transition_all()
            .duration(move || motion_duration(MOTION_FAST_MS))
            .ease_out()
    }
}

pub(crate) fn button_text(label: impl IntoReactive<SharedString>, style: ButtonStyle) -> Text {
    text(label)
        .text_size(move || px(control_font_size()))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(move || style.foreground())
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

pub(crate) fn hinted_action(label: impl IntoReactive<SharedString>, btn: ButtonElement) -> View {
    view()
        .flex_shrink(0.0)
        .tooltip(tooltip_box(label))
        .child(btn)
}

// --- 徽标 ---

/// 全应用统一的徽标组件。
pub(crate) fn badge(
    label: impl IntoReactive<SharedString>,
    tone: impl Fn() -> Tone + Copy + 'static,
    variant: BadgeVariant,
    size: BadgeSize,
) -> View {
    badge_with_dot(label, tone, variant, size, false)
}

/// 带 6px 状态点的浅底徽标（用于设备运行状态等需要双重编码的场景）。
pub(crate) fn status_badge(
    label: impl IntoReactive<SharedString>,
    tone: impl Fn() -> Tone + Copy + 'static,
) -> View {
    badge_with_dot(label, tone, BadgeVariant::Tinted, BadgeSize::Md, true)
}

fn badge_with_dot(
    label: impl IntoReactive<SharedString>,
    tone: impl Fn() -> Tone + Copy + 'static,
    variant: BadgeVariant,
    size: BadgeSize,
    dot: bool,
) -> View {
    let min_h = match size {
        BadgeSize::Sm => 20.0,
        BadgeSize::Md => 24.0,
    };
    let pad_x = match size {
        BadgeSize::Sm => 8.0,
        BadgeSize::Md => 10.0,
    };
    view()
        .flex_none()
        .self_start()
        .min_h(px(min_h))
        .flex_row()
        .items_center()
        .justify_center()
        .gap(px(6.0))
        .px(px(pad_x))
        .py(px(2.0))
        .rounded_full()
        .border_1()
        .border_color(move || match variant {
            BadgeVariant::Neutral => theme().border,
            BadgeVariant::Tinted => match tone() {
                Tone::Muted => theme().border.opacity(0.6),
                other => other.color().opacity(0.20),
            },
            BadgeVariant::Solid => tone().color(),
        })
        .bg(move || match variant {
            BadgeVariant::Neutral => theme().card,
            BadgeVariant::Tinted => tone().tint_surface(),
            BadgeVariant::Solid => tone().color(),
        })
        .map(|frame| {
            if dot {
                frame.child(
                    view()
                        .size(px(6.0))
                        .flex_none()
                        .rounded_full()
                        .bg(move || tone().color())
                        .accessible(false),
                )
            } else {
                frame
            }
        })
        .child(
            text(label)
                .text_xs()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(move || match variant {
                    BadgeVariant::Solid => tone().solid_foreground(),
                    BadgeVariant::Neutral | BadgeVariant::Tinted => tone().color(),
                }),
        )
}

// --- 统一监护读数与信号格 ---

/// 统一监护数值与单位行：基线对齐、等宽数字、固定字号档位（不随有无目标值跳变）。
pub(crate) fn readout_value(
    value: impl IntoReactive<SharedString>,
    unit: impl Fn() -> Option<SharedString> + Copy + 'static,
    size: ReadoutSize,
) -> View {
    let font_size = move || match size {
        ReadoutSize::Primary => px(display_lg_size()),
        ReadoutSize::Secondary => px(display_md_size()),
    };
    view()
        .flex_row()
        .min_w(px(0.0))
        .items_baseline()
        .gap_1()
        .child(
            text(value)
                .text_size(font_size)
                .font_weight(FontWeight::SEMIBOLD)
                .tabular_nums()
                .text_color(move || theme().foreground),
        )
        .child(when(
            move || unit().is_some_and(|text| !text.is_empty()),
            move || {
                text(move || unit().unwrap_or_default())
                    .text_sm()
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(move || theme().muted_foreground)
            },
        ))
}

/// 蓝牙信号格：常态单色前景，仅弱信号标 warning，避免把主色当作状态色。
pub(crate) fn signal_meter(bars: Prop<u16>, label: Prop<Option<SharedString>>) -> View {
    let bar = move |index, height| {
        view().w(px(2.0)).h(px(height)).rounded_full().bg(move || {
            let level = bars.get();
            let base = match level {
                0 => theme().muted_foreground,
                1 => Tone::Warning.color(),
                _ => theme().foreground,
            };
            base.opacity(if index <= level { 0.85 } else { 0.20 })
        })
    };
    view()
        .flex_row()
        .flex_shrink(0.0)
        .items_end()
        .gap(px(2.5))
        .role(AccessibilityRole::Image)
        .optional_label(label)
        .child(bar(1, 5.0))
        .child(bar(2, 8.5))
        .child(bar(3, 12.0))
}

#[cfg(test)]
mod tests {
    use nsh_base::Theme as BaseTheme;
    use nsh_core::tailwind::{Theme as TailwindTheme, parse};
    use serde_json::Value;

    const COMMON_THEME: &str = include_str!("../../../../theme.json");
    const PLATFORM_THEMES: &str = include_str!("../../../../theme-platforms.json");

    fn merged_platform_json(platform: &str) -> String {
        let mut common: Value = serde_json::from_str(COMMON_THEME).expect("parse theme.json");
        let platforms: Value =
            serde_json::from_str(PLATFORM_THEMES).expect("parse theme-platforms.json");
        let target = platforms
            .get(platform)
            .expect("platform entry missing in theme-platforms.json");
        for section in ["theme", "light", "dark"] {
            if let (Some(base), Some(override_map)) = (
                common["cssVars"][section].as_object_mut(),
                target[section].as_object(),
            ) {
                for (key, value) in override_map {
                    base.insert(key.clone(), value.clone());
                }
            }
        }
        common.to_string()
    }

    #[test]
    fn theme_tokens_and_platform_overrides_parse_without_ignored_entries() {
        let (base, ignored) =
            BaseTheme::from_json_lenient(COMMON_THEME).expect("parse common theme");
        assert!(ignored.is_empty(), "ignored common tokens: {ignored:?}");
        for platform in ["macos", "windows", "linux", "ios", "android"] {
            let merged = merged_platform_json(platform);
            let (theme, ignored) =
                BaseTheme::from_json_lenient(&merged).expect("parse merged platform theme");
            assert!(
                ignored.is_empty(),
                "ignored tokens for {platform}: {ignored:?}"
            );
            let tokens = theme.tokens();
            for number_key in [
                "radius-button",
                "radius-field",
                "radius-card",
                "radius-dialog",
                "control-h",
                "control-h-sm",
                "text-caption",
                "text-footnote",
                "text-control",
                "text-body",
                "text-heading",
                "text-display-md",
                "text-display-lg",
                "press-scale",
                "icon-press-scale",
            ] {
                assert!(
                    tokens.number(number_key).is_some(),
                    "missing number token {number_key} for {platform}"
                );
            }
            if platform == "android" {
                // Android M3 按钮保持 20dp 药丸圆角，通用圆角保持 8dp，确保与卡片（16dp）和弹窗（28dp）同心递增。
                let radius = theme.radius.0;
                let field_r = tokens.number("radius-field").expect("android radius-field");
                let card_r = tokens.number("radius-card").expect("android radius-card");
                let dialog_r = tokens.number("radius-dialog").expect("android radius-dialog");
                let button_r = tokens.number("radius-button").expect("android radius-button");
                assert!(
                    field_r < radius && radius < card_r && card_r < dialog_r,
                    "android concentric radii broken: field={field_r}, radius={radius}, card={card_r}, dialog={dialog_r}"
                );
                assert!(
                    button_r >= 20.0,
                    "android button radius should stay M3 pill (>=20dp), got {button_r}"
                );
            }
            // 深色模式悬停必须提亮，浅色模式悬停必须加深。
            let action = tokens.color("action-surface").expect("action-surface");
            let hover = tokens
                .color("action-surface-hover")
                .expect("action-surface-hover");
            let pressed = tokens
                .color("action-surface-pressed")
                .expect("action-surface-pressed");
            assert!(
                hover.light.l < action.light.l,
                "{platform} light hover should darken"
            );
            assert!(
                pressed.light.l < hover.light.l,
                "{platform} light pressed should darken further"
            );
            assert!(
                hover.dark.l > action.dark.l,
                "{platform} dark hover should lighten"
            );
            assert!(
                pressed.dark.l > hover.dark.l,
                "{platform} dark pressed should lighten further"
            );
        }
        assert!(base.tokens().number("text-caption").unwrap() >= 12.0);
    }

    #[test]
    fn custom_tailwind_classes_used_in_ui_layer_are_valid() {
        let (base, _) = BaseTheme::from_json_lenient(COMMON_THEME).expect("parse theme");
        let mut tw = TailwindTheme::default();
        tw.set_tokens(base.tokens());

        let classes = [
            "rounded-(--radius-button)",
            "rounded-t-(--radius-field)",
            "h-(--control-h)",
            "w-(--control-h)",
            "h-(--control-h-sm)",
            "w-(--control-h-sm)",
            "min-h-(--control-h)",
            "text-(length:--text-control)",
            "text-(length:--text-body)",
            "text-(length:--text-footnote)",
            "text-(length:--text-heading)",
            "active:scale-(--press-scale)",
            "active:scale-(--icon-press-scale)",
            "motion-reduce:active:scale-100",
            "bg-action-surface-hover",
            "hover:bg-action-surface-hover",
            "active:bg-action-surface-pressed",
            "hover:bg-primary-hover",
            "active:bg-primary-pressed",
            "hover:bg-destructive-hover",
            "active:bg-destructive-pressed",
            "hover:bg-foreground/7",
            "active:bg-foreground/12",
            "selected:bg-foreground/9",
            "border-primary/20",
            "bg-primary/12",
            "border-success/20",
            "bg-success/12",
            "border-info/20",
            "bg-info/12",
            "border-border/60",
            "min-h-9.5",
            "min-h-18",
            "transition-all",
            "duration-100",
            "ease-out",
            "motion-reduce:transition-none",
        ]
        .join(" ");

        let parsed = parse(&tw, &classes);
        assert!(
            parsed.unknown().is_empty(),
            "unknown Tailwind classes: {:?}",
            parsed.unknown()
        );
    }
}
