//! 顶栏、侧栏、设备选项及可调整的侧栏分隔线。

use super::{
    ButtonStyle, ShellTone, action, action_text, badge, chrome_color, hinted_action, icon, muted,
    workspace_color,
};
use nsh_base::{
    PopoverEvent, ResizeHandleState, popover, resize_handle as native_resize_handle, theme,
};
use nsh_core::{
    AccessibilityActionDef, AccessibilityValue, GlassEffect, MacOsBackdrop, MacOsBackdropBlending,
    MacOsBackdropMaterial, MacOsBackdropState, ResizeMode,
    element::{
        ImageSrc, Renderer,
        desktop::{title_bar, window_state},
    },
    platform::Os,
    prelude::*,
};

const SIDEBAR_MIN: f32 = 160.0;
const SIDEBAR_STEP: f32 = 10.0;

fn macos_liquid_glass() -> bool {
    os() == Os::MacOs && os_version().0 >= 26
}

fn macos_legacy_backdrop() -> bool {
    os() == Os::MacOs && os_version().0 < 26
}

fn macos_backdrop(
    material: MacOsBackdropMaterial,
    blending: MacOsBackdropBlending,
) -> MacOsBackdrop {
    let mut backdrop = MacOsBackdrop::default();
    backdrop.material = material;
    backdrop.blending = blending;
    backdrop.state = MacOsBackdropState::FollowsWindowActiveState;
    backdrop
}

fn floating_surface<S: Styled>(surface: S, fill: fn() -> AdaptiveColor) -> S {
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

/// 当前页面和顶栏的本地化显示数据。
#[derive(Clone, Copy, Debug, PartialEq, Props)]
pub struct DesktopShellProps {
    /// 展开状态由桌面工作区统一管理。
    pub collapsed: Prop<bool>,
    /// 当前是否显示总览。
    pub overview_active: Prop<bool>,
    /// 当前是否显示设置。
    pub settings_active: Prop<bool>,
    /// 当前是否有在线设备。
    pub has_online: Prop<bool>,
    /// 当前所有会话中是否有活动报警。
    pub has_alarms: Prop<bool>,
    /// 报警历史入口的无障碍说明。有历史记录时显示。
    pub history_label: Prop<Option<SharedString>>,
    /// 历史面板的展开状态。
    pub history_open: Prop<bool>,
    /// 展开时渲染报警历史列表，参数指示是否显示设备名。
    pub render_history_panel: Prop<Option<Renderer<bool>>>,
    /// 跳过导航时的入口名称。
    pub skip_label: Prop<SharedString>,
    /// 当前会话的全局通知。
    pub session_notice: Prop<SharedString>,
    /// 当前会话范围内的警告数量文案。
    pub warning_label: Prop<SharedString>,
    /// 当前会话范围内的故障数量文案。
    pub fault_label: Prop<SharedString>,
    /// 软件短名称。
    pub app_name: Prop<SharedString>,
    /// 侧栏展开或折叠按钮的说明。
    pub toggle_label: Prop<SharedString>,
    /// 在线设备统计。
    pub online_label: Prop<SharedString>,
    /// 报警数量或报警历史入口名称。
    pub alarms_label: Prop<SharedString>,
    /// 导航栏的无障碍名称。
    pub navigation_label: Prop<SharedString>,
    /// 总览按钮文案。
    pub overview_label: Prop<SharedString>,
    /// 设置按钮文案。
    pub settings_label: Prop<SharedString>,
    /// 侧栏分隔线的无障碍名称。
    pub resize_label: Prop<SharedString>,
    /// 原有产品标识。
    #[prop(default = ImageSrc::from(""))]
    pub logo: Prop<ImageSrc>,
    /// 侧栏控制图标。
    #[prop(default = ImageSrc::from(""))]
    pub toggle_icon: Prop<ImageSrc>,
    /// 总览入口图标。
    #[prop(default = ImageSrc::from(""))]
    pub overview_icon: Prop<ImageSrc>,
    /// 设置入口图标。
    #[prop(default = ImageSrc::from(""))]
    pub settings_icon: Prop<ImageSrc>,
    /// Windows 与 Linux 工具栏末端“主菜单”按钮的名称；为空时不显示（macOS 用系统菜单栏）。
    #[prop(default = None)]
    pub menu_label: Prop<Option<SharedString>>,
    /// 主菜单按钮图标。
    #[prop(default = ImageSrc::from(""))]
    pub menu_icon: Prop<ImageSrc>,
    /// 由应用会话按键挂载的设备行。
    pub device_items: Prop<Option<Slot>>,
    /// 当前工作区页面。
    pub children: Prop<Children>,
}

/// 桌面框架发出的导航请求。
#[derive(Clone, Debug, PartialEq, Event)]
pub enum DesktopShellEvent {
    /// 切换侧栏折叠状态。
    ToggleSidebar,
    /// 打开设备总览。
    Overview,
    /// 打开设置。
    Settings,
    /// 打开主菜单（Windows、Linux）。
    #[args(x, y)]
    Menu(f32, f32),
    /// 用户切换历史面板的展开状态。
    #[args(open)]
    AlarmHistoryOpen(bool),
}

/// 原生桌面窗口的工具栏、导航及内容布局。
#[component]
pub fn DesktopShell(props: DesktopShellProps, cx: Scope<DesktopShellEvent>) -> impl IntoElement {
    let sidebar_width = signal(208.0_f32);
    let sidebar_max = signal(480.0_f32);
    let main = element_ref();
    let mac = os() == Os::MacOs;

    let jump_to_main = action(ButtonStyle::Outline)
        .app_class("absolute left-2 top-2 z-[100] -translate-y-12 focus:translate-y-0 transition-transform duration-150 motion-reduce:transition-none")
        .role(AccessibilityRole::Link)
        .on_press(move || main.focus())
        .child(action_text(props.skip_label, ButtonStyle::Outline));

    view()
        .flex_1()
        .min_h(px(0.0))
        // 窗口材质透过外壳底色（macOS 透明 / Windows 极低不透明度透出 Mica），工作区单独保持实底。
        .bg(chrome_color)
        .child(jump_to_main)
        .child(when(
            move || !floating_sidebar(props),
            move || toolbar(props, cx),
        ))
        .child(
            view()
                .flex_row()
                .flex_1()
                .min_h(px(0.0))
                .on_layout(move |bounds: &Bounds<Points>| {
                    let limit = (bounds.size.width.0 * 0.45).floor().max(SIDEBAR_MIN);
                    sidebar_max.set(limit);
                    let width = sidebar_width.get_untracked();
                    if width > limit {
                        sidebar_width.set(limit);
                    }
                })
                .child(when(
                    move || !mac || !props.collapsed.get(),
                    move || sidebar(props, sidebar_width, sidebar_max, cx),
                ))
                .child(
                    view()
                        .flex_1()
                        .min_h(px(0.0))
                        .min_w(px(0.0))
                        .child(when(
                            move || floating_sidebar(props),
                            move || toolbar(props, cx),
                        ))
                        .child(workspace_panel(props, main, mac)),
                ),
        )
        .child(when(
            move || props.history_label.get().is_some(),
            move || alarm_history_button(props, cx),
        ))
}

fn workspace_panel(props: DesktopShellProps, main: ElementRef, mac: bool) -> View {
    view()
        .flex_1()
        .min_h(px(0.0))
        .min_w(px(0.0))
        .mt_1()
        .ml(move || {
            px(if mac && props.collapsed.get() {
                6.0
            } else {
                0.0
            })
        })
        .mr(px(6.0))
        .mb(px(6.0))
        .app_class("rounded-(--radius-workspace)")
        .border_1()
        .border_color(move || theme().border)
        .bg(workspace_color)
        .overflow_hidden()
        .role(AccessibilityRole::Region)
        .focusable(true)
        .focus_visible(|style| style.border_color(move || theme().ring))
        .element_ref(&main)
        .child(when(
            move || !props.session_notice.get().is_empty(),
            move || session_notice(props.session_notice),
        ))
        .child(props.children)
}

fn toolbar(props: DesktopShellProps, cx: Scope<DesktopShellEvent>) -> View {
    view()
        .flex_row()
        .h(move || px(toolbar_height()))
        .flex_shrink(0.0)
        .items_center()
        .gap_3()
        .pl(move || {
            px(if floating_sidebar(props) {
                12.0
            } else {
                toolbar_left()
            })
        })
        .pr(move || px(toolbar_right()))
        .role(AccessibilityRole::Toolbar)
        // macOS 26 展开时，红绿灯与侧栏按钮位于浮动侧栏顶部；收起后回到工具栏。
        .child(when(
            move || !floating_sidebar(props),
            move || sidebar_toggle(props, cx),
        ))
        .child(
            action(ButtonStyle::Quiet)
                .h_7()
                .px_1()
                .gap(px(10.0))
                .on_press(move || cx.emit(DesktopShellEvent::Overview))
                .child(
                    view()
                        .w(px(70.4))
                        .h_7()
                        .px_1()
                        .py(px(2.0))
                        .flex_shrink(0.0)
                        .child(
                            image(props.logo)
                                .size_full()
                                .object_fit(ResizeMode::Contain)
                                .accessible(false),
                        ),
                )
                .child(
                    text(props.app_name)
                        .text_sm()
                        .font_weight(FontWeight::SEMIBOLD)
                        .number_of_lines(1)
                        .text_color(toolbar_foreground),
                ),
        )
        .child(view().h_full().min_w(px(16.0)).flex_1().window_drag(true))
        .child(
            view()
                .flex_row()
                .items_center()
                .gap(px(6.0))
                .child(status_capsule(props.online_label, move || {
                    if props.has_online.get() {
                        ShellTone::Success
                    } else {
                        ShellTone::Muted
                    }
                }))
                .child(when(
                    move || props.has_alarms.get(),
                    move || status_capsule(props.alarms_label, || ShellTone::Destructive),
                )),
        )
        // GNOME 的主菜单 / Windows 的“更多”：标题栏隐藏后承载关于、检查更新、帮助与退出。
        .child(when(
            move || props.menu_label.get().is_some(),
            move || {
                let label = move || props.menu_label.get().unwrap_or_default();
                let trigger = element_ref();
                hinted_action(
                    label,
                    action(ButtonStyle::Quiet)
                        .w_9()
                        .h_9()
                        .px_0()
                        .element_ref(&trigger)
                        .accessibility_label(move || Some(label()))
                        .on_press(move || {
                            spawn(async move {
                                if let Some(measurement) = trigger.measure().await {
                                    cx.emit(DesktopShellEvent::Menu(
                                        measurement.page.x.0,
                                        measurement.page.y.0 + measurement.frame.size.height.0,
                                    ));
                                }
                            });
                        })
                        .child(icon(props.menu_icon, 16.0, toolbar_foreground)),
                )
            },
        ))
}

/// macOS 26 的浮动侧栏布局：侧栏自窗口顶部起，红绿灯与侧栏按钮在侧栏顶部，工具栏只在侧栏右侧。
fn floating_sidebar(props: DesktopShellProps) -> bool {
    macos_liquid_glass() && !props.collapsed.get()
}

fn sidebar_toggle(props: DesktopShellProps, cx: Scope<DesktopShellEvent>) -> View {
    hinted_action(
        props.toggle_label,
        action(ButtonStyle::Quiet)
            .w_9()
            .h_9()
            .px_0()
            .style_when(macos_liquid_glass(), |style| {
                style.rounded_full().glass_effect(GlassEffect::Regular)
            })
            .accessibility_label(move || Some(props.toggle_label.get()))
            .on_press(move || cx.emit(DesktopShellEvent::ToggleSidebar))
            .child(icon(props.toggle_icon, 16.0, toolbar_foreground)),
    )
}

fn toolbar_height() -> f32 {
    match os() {
        Os::MacOs if title_bar().top.0 > 0.0 => 56.0,
        Os::Windows => 48.0,
        Os::Linux => 46.0,
        _ => 52.0,
    }
}

fn toolbar_left() -> f32 {
    if os() == Os::MacOs {
        let titlebar = title_bar();
        if titlebar.top.0 > 0.0 {
            return 88.0_f32.max(titlebar.left.0);
        }
    }
    match os() {
        Os::Windows => 14.0,
        Os::Linux => (title_bar().left.0 + 12.0).max(16.0),
        _ => 20.0,
    }
}

fn toolbar_right() -> f32 {
    let right = title_bar().right.0;
    if right > 0.0 {
        return right + 12.0;
    }
    match os() {
        Os::Windows => 16.0,
        Os::Linux => 16.0,
        _ => 20.0,
    }
}

fn toolbar_foreground() -> AdaptiveColor {
    let theme = theme();
    if window_state().is_some_and(|state| !state.focused) {
        theme.muted_foreground
    } else {
        theme.foreground
    }
}

fn status_capsule(
    label: Prop<SharedString>,
    tone: impl Fn() -> ShellTone + Copy + 'static,
) -> View {
    let liquid_glass = macos_liquid_glass();
    view()
        .flex_row()
        .h(px(30.0))
        .items_center()
        .justify_center()
        .gap(px(6.0))
        .px(px(11.0))
        .rounded_full()
        .style_when(liquid_glass, |style| {
            style.glass_effect(GlassEffect::Regular)
        })
        .style_when(!liquid_glass, |style| {
            style
                .border_1()
                .border_color(move || theme().border)
                .bg(move || theme().card)
        })
        .transition_colors()
        .child(
            view()
                .w(px(6.0))
                .h(px(6.0))
                .flex_shrink(0.0)
                .rounded_full()
                .bg(move || {
                    if tone() == ShellTone::Muted {
                        theme().foreground.opacity(0.32)
                    } else {
                        tone().color()
                    }
                })
                .accessible(false),
        )
        .child(
            text(label)
                .text_xs()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(move || tone().color()),
        )
}

fn session_notice(message: Prop<SharedString>) -> View {
    view()
        .mx_5()
        .mt_5()
        .px_4()
        .py_3()
        .rounded(move || theme().radius)
        .border_1()
        .border_color(move || ShellTone::Info.color().opacity(0.35))
        .bg(move || ShellTone::Info.color().opacity(0.10))
        .role(AccessibilityRole::Alert)
        .child(
            text(message)
                .text_sm()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(move || theme().foreground),
        )
}

fn alarm_history_button(
    props: DesktopShellProps,
    cx: Scope<DesktopShellEvent>,
) -> impl IntoElement {
    let liquid_glass = macos_liquid_glass();
    let legacy_mac = macos_legacy_backdrop();
    let trigger = view()
        .rounded_full()
        .overflow_hidden()
        .when(legacy_mac, |wrapper| {
            wrapper.macos_backdrop(macos_backdrop(
                MacOsBackdropMaterial::Popover,
                MacOsBackdropBlending::WithinWindow,
            ))
        })
        .child(
            floating_surface(
                action(ButtonStyle::Quiet)
                    .h_10()
                    .px(px(10.0))
                    .gap(px(6.0))
                    .rounded_full()
                    .style_when(!liquid_glass, |style| {
                        style.border_color(move || ShellTone::Warning.color().opacity(0.5))
                    }),
                || theme().card,
            )
            .accessibility_label(props.history_label)
            .child(badge(props.warning_label, || ShellTone::Warning).self_center())
            .child(badge(props.fault_label, || ShellTone::Destructive).self_center()),
        );
    let panel = element_ref();

    popover()
        .absolute()
        .right_5()
        .bottom_5()
        .z_index(40)
        .open(move || Some(props.history_open.get()))
        .placement(Placement::Top)
        .align(Align::End)
        .offset(px(10.0))
        .margin(px(20.0))
        .close_on_press_outside(false)
        .popup_class(if liquid_glass {
            "w-[400px] max-w-full overflow-hidden rounded-(--radius-dialog) shadow-md"
        } else {
            "w-[400px] max-w-full overflow-hidden rounded-(--radius) border border-border shadow-2xl"
        })
        .popup_style(|style| floating_surface(style, || theme().popover))
        .trigger(trigger)
        .on_open(move || panel.focus())
        .on_open_change(move |event: &PopoverEvent| {
            if let PopoverEvent::OpenChange(open, _) = event {
                cx.emit(DesktopShellEvent::AlarmHistoryOpen(*open));
            }
        })
        // 不在 dynamic 中追踪 overview_active，避免总览与设备页切换时反复销毁重建面板；
        // showDeviceName 由 TSX 侧直接响应当前页面。
        .child(dynamic(move || {
            props.render_history_panel.get().map(|render| {
                render
                    .render("alarm-history", props.overview_active.get_untracked())
                    .role(AccessibilityRole::Region)
                    .optional_label(props.history_label)
                    .focusable(true)
                    .element_ref(&panel)
            })
        }))
}

fn sidebar(
    props: DesktopShellProps,
    width: Signal<f32>,
    maximum: Signal<f32>,
    cx: Scope<DesktopShellEvent>,
) -> View {
    let collapsed = props.collapsed;
    let liquid_glass = macos_liquid_glass();
    let legacy_mac = macos_legacy_backdrop();
    view()
        .w(move || px(if collapsed.get() { 56.0 } else { width.get() }))
        .min_h(px(0.0))
        .flex_shrink(0.0)
        .px_2()
        .py_3()
        .app_class(if liquid_glass {
            "rounded-(--radius-workspace)"
        } else {
            ""
        })
        .style_when(liquid_glass, |style| {
            style
                .mt(px(6.0))
                .ml(px(6.0))
                .mr(px(6.0))
                .mb(px(6.0))
                .pt_0()
                .glass_effect(GlassEffect::Regular)
        })
        .child(when(
            move || liquid_glass,
            move || {
                // 红绿灯（系统按 controlsOffset 放置）右侧放侧栏按钮，其余部分可拖动窗口。
                view()
                    .flex_row()
                    .h(px(toolbar_height() - 6.0))
                    .flex_shrink(0.0)
                    .items_center()
                    .pl(move || px((title_bar().left.0 - 6.0).max(72.0)))
                    .child(view().h_full().flex_1().window_drag(true))
                    .child(sidebar_toggle(props, cx))
            },
        ))
        .when(legacy_mac, |rail| {
            rail.macos_backdrop(macos_backdrop(
                MacOsBackdropMaterial::Sidebar,
                MacOsBackdropBlending::BehindWindow,
            ))
        })
        .role(AccessibilityRole::Navigation)
        .label(props.navigation_label)
        .child(navigation_button(
            props.overview_label,
            props.overview_icon,
            collapsed,
            props.overview_active,
            move || cx.emit(DesktopShellEvent::Overview),
        ))
        .child(
            view()
                .my_3()
                .h(px(1.0))
                .flex_shrink(0.0)
                .bg(move || theme().border),
        )
        .child(
            scroll()
                .flex_1()
                .min_h(px(0.0))
                .child(props.device_items.place(|slot| slot.gap_1())),
        )
        .child(
            view()
                .flex_shrink(0.0)
                .mt_3()
                .pt_2()
                .border_t_1()
                .border_color(move || theme().border)
                .child(navigation_button(
                    props.settings_label,
                    props.settings_icon,
                    collapsed,
                    props.settings_active,
                    move || cx.emit(DesktopShellEvent::Settings),
                )),
        )
        .child(when(
            move || !collapsed.get(),
            move || resize_handle(props.resize_label, width, maximum),
        ))
}

fn navigation_button(
    label: Prop<SharedString>,
    source: Prop<ImageSrc>,
    collapsed: Prop<bool>,
    selected: Prop<bool>,
    on_press: impl Fn() + 'static,
) -> impl IntoElement {
    hinted_action(
        label,
        sidebar_action(collapsed, selected)
            .gap(px(10.0))
            .accessibility_label(move || Some(label.get()))
            .on_press(on_press)
            .child(icon(source, 16.0, move || theme().foreground))
            .child(when(
                move || !collapsed.get(),
                move || action_text(label, ButtonStyle::Quiet).number_of_lines(1),
            )),
    )
}

fn sidebar_row_height() -> f32 {
    match os() {
        Os::Windows => 40.0,
        Os::Linux => 38.0,
        _ => 32.0,
    }
}

fn sidebar_action(collapsed: Prop<bool>, selected: Prop<bool>) -> nsh_base::ButtonElement {
    let windows = os() == Os::Windows;
    let row = action(ButtonStyle::Quiet)
        .w_full()
        .h(px(sidebar_row_height()))
        .px(move || px(if collapsed.get() { 0.0 } else { 10.0 }))
        .justify_start()
        .style_when(collapsed, |style| style.justify_center())
        .selected_style(|style| {
            style.bg(move || {
                let theme = theme();
                if window_state().is_some_and(|state| !state.focused) {
                    theme.border.opacity(0.6)
                } else {
                    theme.sidebar_accent
                }
            })
        })
        .selected(selected);
    if windows {
        row.child(when(
            move || selected.get(),
            || {
                view()
                    .absolute()
                    .left(px(2.0))
                    .self_center()
                    .w(px(3.0))
                    .h_4()
                    .rounded_full()
                    .bg(move || theme().primary)
                    .accessible(false)
            },
        ))
    } else {
        row
    }
}

fn resize_handle(label: Prop<SharedString>, width: Signal<f32>, maximum: Signal<f32>) -> View {
    let drag_origin = signal(0.0_f32);
    let drag_active = signal(false);
    let focused = signal(false);
    // 焦点位于分隔线时调整宽度，其余情况下让按键按原有路径分发。
    for key in ["left", "right", "home", "end"] {
        on_key_with(
            key,
            KeyOptions {
                pass_through: true,
                repeat: true,
                ..Default::default()
            },
            move |key| {
                if focused.get_untracked() {
                    let next = match key {
                        "left" => width.get_untracked() - SIDEBAR_STEP,
                        "right" => width.get_untracked() + SIDEBAR_STEP,
                        "home" => SIDEBAR_MIN,
                        _ => maximum.get_untracked(),
                    };
                    width.set(next.clamp(SIDEBAR_MIN, maximum.get_untracked()));
                }
            },
        );
    }
    view()
        .absolute()
        .top_0()
        .bottom_0()
        .right(px(-3.0))
        .w(px(6.0))
        .z_index(1)
        .focusable(true)
        .role(AccessibilityRole::Adjustable)
        .label(label)
        .accessibility_value(move || {
            Some(AccessibilityValue {
                min: Some(SIDEBAR_MIN),
                max: Some(maximum.get()),
                now: Some(width.get()),
                text: None,
            })
        })
        .accessibility_actions(vec![
            AccessibilityActionDef {
                name: "increment".into(),
                label: None,
            },
            AccessibilityActionDef {
                name: "decrement".into(),
                label: None,
            },
        ])
        .on_accessibility_action(move |action: &str| {
            let by = match action {
                "increment" => SIDEBAR_STEP,
                "decrement" => -SIDEBAR_STEP,
                _ => return,
            };
            width.set((width.get_untracked() + by).clamp(SIDEBAR_MIN, maximum.get_untracked()));
        })
        .hover(|style| style.bg(move || theme().primary.opacity(0.4)))
        .focus_visible(|style| style.bg(move || theme().ring))
        .transition_colors()
        .on_focus(move || focused.set(true))
        .on_blur(move || focused.set(false))
        .child(
            // 分隔线的拖动和鼠标捕获由 NSH 负责，键盘保留上面的宽度操作。
            native_resize_handle()
                .flex_1()
                .on_drag_start(move || drag_origin.set(width.get_untracked()))
                .on_drag_move(move |offset: &Points| {
                    width.set(
                        (drag_origin.get_untracked() + offset.0)
                            .clamp(SIDEBAR_MIN, maximum.get_untracked()),
                    );
                })
                .on_state_change(move |state: &ResizeHandleState| {
                    drag_active.set(*state != ResizeHandleState::Idle);
                })
                .child(view().w_full().flex_1().bg(move || {
                    theme()
                        .primary
                        .opacity(if drag_active.get() { 0.4 } else { 0.0 })
                })),
        )
}

/// 设备导航项的可见与无障碍内容。
#[derive(Clone, Debug, PartialEq, Props)]
pub struct SidebarDeviceProps {
    /// 设备别名。
    pub name: Prop<SharedString>,
    /// 本地化连接状态。
    pub status: Prop<SharedString>,
    /// 连接状态的颜色。
    pub tone: Prop<ShellTone>,
    /// 当前报警数量文案。
    pub alarms: Prop<Option<SharedString>>,
    /// 设备类型图标。
    #[prop(default = ImageSrc::from(""))]
    pub icon: Prop<ImageSrc>,
    /// 侧栏是否已收起。
    pub collapsed: Prop<bool>,
    /// 当前是否显示该设备。
    pub selected: Prop<bool>,
}

/// 单个设备导航项的操作请求。
#[derive(Clone, Debug, PartialEq, Event)]
pub enum SidebarDeviceEvent {
    /// 打开设备详情。
    Open,
}

/// 由 Rust 呈现连接和报警状态的设备导航项。
#[component]
pub fn SidebarDevice(props: SidebarDeviceProps, cx: Scope<SidebarDeviceEvent>) -> impl IntoElement {
    let accessible_name = move || {
        let label = format!("{} · {}", props.name.get(), props.status.get());
        match props.alarms.get() {
            Some(alarms) => format!("{label} · {alarms}").into(),
            None => label.into(),
        }
    };
    let subtitle = move || props.alarms.get().unwrap_or_else(|| props.status.get());

    // 展开时显示设备名与简明状态文字，不依赖 6px 色点单独传达状态；收起时保留完整无障碍说明。
    let device = sidebar_action(props.collapsed, props.selected)
        .style_when(
            move || !props.collapsed.get(),
            |style| style.h(px(46.0)).py_1(),
        )
        .gap(px(10.0))
        .accessibility_label(move || Some(accessible_name()))
        .on_press(move || cx.emit(SidebarDeviceEvent::Open))
        .child(icon(props.icon, 16.0, move || theme().foreground))
        .child(when(
            move || !props.collapsed.get(),
            move || {
                view()
                    .flex_1()
                    .min_w(px(0.0))
                    .gap(px(1.0))
                    .child(action_text(props.name, ButtonStyle::Quiet).number_of_lines(1))
                    .child(
                        muted(subtitle)
                            .text_size(px(11.0))
                            .number_of_lines(1)
                            .text_color(move || {
                                if props.alarms.get().is_some()
                                    || props.tone.get() == ShellTone::Destructive
                                {
                                    theme().destructive
                                } else {
                                    theme().muted_foreground
                                }
                            }),
                    )
            },
        ))
        .child(
            view()
                .w(px(6.0))
                .h(px(6.0))
                .flex_shrink(0.0)
                .rounded_full()
                .style_when(
                    move || props.collapsed.get(),
                    |style| style.absolute().right(px(3.2)).bottom(px(3.2)),
                )
                .bg(move || {
                    if props.alarms.get().is_some() {
                        theme().destructive
                    } else if props.tone.get() == ShellTone::Muted {
                        theme().foreground.opacity(0.32)
                    } else {
                        props.tone.get().color()
                    }
                })
                .accessible(false),
        );
    hinted_action(accessible_name, device)
}
