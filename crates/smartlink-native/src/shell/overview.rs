//! 设备总览的分隔统计、可信设备面板与连接卡片。

use super::{
    ButtonStyle, ShellTone, action, action_text, hinted_action, icon, muted, surface_muted,
};
use nsh_base::{button, theme};
use nsh_core::{
    PointerEvents,
    element::{ImageSrc, SlotElement},
    prelude::*,
};

/// 总览页面的标题、计数与列表内容。
#[derive(Clone, Copy, Debug, PartialEq, Props)]
pub struct OverviewFrameProps {
    /// 页面标题。
    pub title: Prop<SharedString>,
    /// 添加设备按钮文案。
    pub add_label: Prop<SharedString>,
    /// 添加设备按钮图标。
    #[prop(default = ImageSrc::from(""))]
    pub add_icon: Prop<ImageSrc>,
    /// 存在待完成的连接时禁用添加。
    pub add_disabled: Prop<bool>,
    /// 统计区的无障碍名称。
    pub stats_label: Prop<SharedString>,
    /// 在线设备指标名称。
    pub online_label: Prop<SharedString>,
    /// 运行中设备指标名称。
    pub running_label: Prop<SharedString>,
    /// 有报警设备指标名称。
    pub alarmed_label: Prop<SharedString>,
    /// 当前在线设备数。
    pub online: Prop<u32>,
    /// 运行中的在线设备数。
    pub running: Prop<u32>,
    /// 有报警的在线设备数。
    pub alarmed: Prop<u32>,
    /// 连接区标题。
    pub active_title: Prop<SharedString>,
    /// 无连接时的占位文案。
    pub active_empty: Prop<Option<SharedString>>,
    /// 无设备时的图标。
    #[prop(default = ImageSrc::from(""))]
    pub empty_icon: Prop<ImageSrc>,
    /// 既无连接也无已信任设备时的说明。
    pub empty_description: Prop<SharedString>,
    /// 连接方式卡片组的无障碍名称。
    pub methods_label: Prop<SharedString>,
    /// 空状态中由应用挂载的连接方式卡片。
    pub method_items: Prop<Option<Slot>>,
    /// 首次连接步骤的标题。
    pub steps_title: Prop<SharedString>,
    /// 首次连接的步骤。
    pub steps: Prop<Vec<OverviewStep>>,
    /// 连接指南入口文案。
    pub guide_label: Prop<SharedString>,
    /// 连接指南入口尾部图标。
    #[prop(default = ImageSrc::from(""))]
    pub guide_icon: Prop<ImageSrc>,
    /// 可信设备区标题。
    pub trusted_title: Prop<SharedString>,
    /// 无可信设备时的占位文案。
    pub trusted_empty: Prop<Option<SharedString>>,
    /// 刷新按钮文案。
    pub refresh_label: Prop<SharedString>,
    /// 刷新按钮图标。
    #[prop(default = ImageSrc::from(""))]
    pub refresh_icon: Prop<ImageSrc>,
    /// 已在查询或连接时禁用刷新。
    pub refresh_disabled: Prop<bool>,
    /// 在线刷新正在进行。
    pub refreshing: Prop<bool>,
    /// 在总览中锚定到添加按钮左侧的实时提醒。
    pub anchored_notices: Prop<Option<Slot>>,
    /// 连接异常。
    pub connection_error: Prop<SharedString>,
    /// Wi-Fi 设备在线状态探测异常。
    pub wifi_presence_error: Prop<SharedString>,
    /// 由会话按键挂载的活动设备卡。
    pub active_items: Prop<Option<Slot>>,
    /// 由应用按键挂载的可信设备卡。
    pub trusted_items: Prop<Option<Slot>>,
}

/// 首次连接的一个步骤。
#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct OverviewStep {
    /// 步骤名称。
    pub title: SharedString,
    /// 步骤说明。
    pub description: SharedString,
}

/// 总览页面请求的全局动作。
#[derive(Clone, Debug, PartialEq, Event)]
pub enum OverviewFrameEvent {
    /// 打开添加设备步骤。
    Add,
    /// 刷新在线状态。
    Refresh,
    /// 打开连接指南。
    Guide,
}

/// 原生总览页面的统计区、当前连接与已信任设备。
#[component]
pub fn OverviewFrame(props: OverviewFrameProps, cx: Scope<OverviewFrameEvent>) -> impl IntoElement {
    let add_width = signal(0.0_f32);
    let no_active = move || props.active_empty.with(Option::is_some);
    let no_trusted = move || props.trusted_empty.with(Option::is_some);
    let nothing = move || no_active() && no_trusted();
    view()
        .w_full()
        .max_w(px(1280.0))
        .self_center()
        .gap_6()
        .child(
            view()
                .flex_row()
                .min_h(px(40.0))
                .items_center()
                .justify_between()
                .gap_4()
                .child(heading(props.title, 20.0))
                .child(
                    view()
                        .on_layout(move |bounds: &Bounds<Points>| {
                            add_width.set(bounds.size.width.0)
                        })
                        .child(
                            action(ButtonStyle::Accent)
                                .h_8()
                                .disabled(props.add_disabled)
                                .on_press(move || cx.emit(OverviewFrameEvent::Add))
                                .child(icon(props.add_icon, 16.0, move || {
                                    ButtonStyle::Accent.foreground()
                                }))
                                .child(action_text(props.add_label, ButtonStyle::Accent)),
                        )
                        .child(props.anchored_notices.place(move |slot| {
                            slot.absolute()
                                .top(px(-4.0))
                                .right(move || px(add_width.get() + 12.0))
                                .w(px(352.0))
                                .z_index(60)
                                .pointer_events(PointerEvents::BoxNone)
                        })),
                ),
        )
        .child(notice(props.connection_error, ShellTone::Destructive))
        .child(when(nothing, move || empty_state(props, cx)))
        .child(when(
            move || !nothing(),
            move || {
                panel()
                    .grid()
                    .grid_cols(3_u16)
                    .label(props.stats_label)
                    .child(stat(
                        props.online_label,
                        props.online,
                        || theme().foreground,
                        false,
                    ))
                    .child(stat(
                        props.running_label,
                        props.running,
                        move || {
                            if props.running.get() > 0 {
                                ShellTone::Success.color()
                            } else {
                                theme().foreground
                            }
                        },
                        true,
                    ))
                    .child(stat(
                        props.alarmed_label,
                        props.alarmed,
                        move || {
                            if props.alarmed.get() > 0 {
                                theme().destructive
                            } else {
                                theme().foreground
                            }
                        },
                        true,
                    ))
            },
        ))
        .child(when(
            move || !no_active(),
            move || {
                section_block(heading(props.active_title, 15.0), None::<View>)
                    .child(props.active_items.place(card_grid))
            },
        ))
        .child(when(
            move || !no_trusted(),
            move || {
                section_block(
                    heading(props.trusted_title, 15.0),
                    Some(
                        action(ButtonStyle::Outline)
                            .disabled(props.refresh_disabled)
                            .on_press(move || cx.emit(OverviewFrameEvent::Refresh))
                            .child(when(move || props.refreshing.get(), || spinner(12.0)))
                            .child(when(
                                move || !props.refreshing.get(),
                                move || icon(props.refresh_icon, 14.0, move || theme().foreground),
                            ))
                            .child(action_text(props.refresh_label, ButtonStyle::Outline)),
                    ),
                )
                .child(notice(props.wifi_presence_error, ShellTone::Warning))
                .child(props.trusted_items.place(card_grid))
            },
        ))
}

/// 既没有连接也没有已信任设备时，用连接方式卡片引导第一次连接。
fn empty_state(props: OverviewFrameProps, cx: Scope<OverviewFrameEvent>) -> View {
    view()
        .gap_4()
        .child(
            view()
                .flex_row()
                .items_center()
                .gap_3()
                .child(
                    view()
                        .w_10()
                        .h_10()
                        .flex_shrink(0.0)
                        .rounded_full()
                        .items_center()
                        .justify_center()
                        .bg(move || theme().muted)
                        .child(icon(props.empty_icon, 20.0, move || {
                            theme().muted_foreground
                        })),
                )
                .child(
                    view()
                        .flex_1()
                        .min_w(px(0.0))
                        .gap_1()
                        .child(
                            text(move || props.active_empty.get().unwrap_or_default())
                                .role(AccessibilityRole::Header)
                                .text_size(px(15.0))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(move || theme().foreground),
                        )
                        .child(
                            text(props.empty_description)
                                .text_sm()
                                .text_color(move || theme().muted_foreground),
                        ),
                ),
        )
        .child(props.method_items.place(move |slot| {
            slot.grid()
                .grid_template_columns("repeat(auto-fit, minmax(220px, 1fr))")
                .gap_3()
                .role(AccessibilityRole::Group)
                .label(props.methods_label)
        }))
        .child(
            section_block(
                heading(props.steps_title, 15.0),
                Some(
                    action(ButtonStyle::Quiet)
                        .px_2()
                        .gap_1()
                        .on_press(move || cx.emit(OverviewFrameEvent::Guide))
                        .child(
                            text(props.guide_label)
                                .text_sm()
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(move || theme().primary),
                        )
                        .child(icon(props.guide_icon, 14.0, move || theme().primary)),
                ),
            )
            .mt_2()
            .child(
                panel()
                    .grid()
                    .grid_template_columns("repeat(auto-fit, minmax(220px, 1fr))")
                    .child(each(
                        move || props.steps.get(),
                        |step| step.title.clone(),
                        |step, index| {
                            view()
                                .min_w(px(0.0))
                                .flex_row()
                                .items_start()
                                .gap_3()
                                .p_4()
                                .border_l(move || px(if index.get() == 0 { 0.0 } else { 1.0 }))
                                .border_color(move || theme().border)
                                .child(
                                    view()
                                        .w_6()
                                        .h_6()
                                        .flex_shrink(0.0)
                                        .rounded_full()
                                        .items_center()
                                        .justify_center()
                                        .bg(move || theme().muted)
                                        .child(
                                            text(move || (index.get() + 1).to_string())
                                                .text_xs()
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .tabular_nums()
                                                .text_color(move || theme().foreground),
                                        ),
                                )
                                .child(
                                    view()
                                        .flex_1()
                                        .min_w(px(0.0))
                                        .gap_1()
                                        .child(
                                            text(move || step.with(|step| step.title.clone()))
                                                .text_sm()
                                                .font_weight(FontWeight::SEMIBOLD)
                                                .text_color(move || theme().foreground),
                                        )
                                        .child(
                                            muted(move || {
                                                step.with(|step| step.description.clone())
                                            })
                                            .text_sm(),
                                        ),
                                )
                        },
                    )),
            ),
        )
}

/// 第一次连接时选择连接方式的卡片。
#[derive(Clone, Copy, Debug, PartialEq, Props)]
pub struct OverviewMethodProps {
    /// 连接方式名称。
    pub title: Prop<SharedString>,
    /// 适用场景说明。
    pub description: Prop<SharedString>,
    /// 电脑不支持时的原因，替代说明显示。
    pub unavailable: Prop<Option<SharedString>>,
    /// 连接方式图标。
    #[prop(default = ImageSrc::from(""))]
    pub icon: Prop<ImageSrc>,
    /// 卡片尾部的前往图标。
    #[prop(default = ImageSrc::from(""))]
    pub arrow_icon: Prop<ImageSrc>,
    /// 有连接正在进行或电脑不支持时禁用。
    #[prop(default)]
    pub disabled: Prop<bool>,
}

/// 连接方式卡片的动作。
#[derive(Clone, Debug, PartialEq, Event)]
pub enum OverviewMethodEvent {
    /// 用这种方式添加设备。
    Press,
}

/// 整张卡片可按，打开预选该连接方式的添加设备步骤。
#[component]
pub fn OverviewMethod(
    props: OverviewMethodProps,
    cx: Scope<OverviewMethodEvent>,
) -> impl IntoElement {
    let unavailable = move || props.unavailable.with(Option::is_some);
    button()
        .min_w(px(0.0))
        .min_h(px(132.0))
        .items_stretch()
        .gap_3()
        .p_4()
        .app_class("rounded-(--radius-card)")
        .border_1()
        .border_color(move || theme().border)
        .bg(move || theme().card)
        .hover(|style| {
            style
                .border_color(move || theme().primary.opacity(0.45))
                .bg(move || theme().primary.opacity(0.04))
        })
        .active(|style| style.opacity(0.75))
        .focus_visible(|style| style.border_color(move || theme().ring))
        .disabled_style(|style| style.opacity(0.5))
        .transition_colors()
        .disabled(move || props.disabled.get())
        .accessibility_label(move || {
            let detail = props
                .unavailable
                .get()
                .unwrap_or_else(|| props.description.get());
            Some(format!("{} · {}", props.title.get(), detail).into())
        })
        .on_press(move |_: &()| cx.emit(OverviewMethodEvent::Press))
        .child(
            view()
                .flex_row()
                .items_center()
                .justify_between()
                .child(
                    view()
                        .w_10()
                        .h_10()
                        .rounded_lg()
                        .items_center()
                        .justify_center()
                        .bg(move || theme().primary.opacity(0.10))
                        .child(icon(props.icon, 20.0, move || theme().primary)),
                )
                .child(icon(props.arrow_icon, 16.0, move || {
                    theme().muted_foreground
                })),
        )
        .child(
            view()
                .gap_1()
                .child(
                    text(props.title)
                        .text_size(px(15.0))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(move || theme().foreground),
                )
                .child(
                    text(move || {
                        props
                            .unavailable
                            .get()
                            .unwrap_or_else(|| props.description.get())
                    })
                    .text_sm()
                    .text_color(move || {
                        if unavailable() {
                            ShellTone::Warning.color()
                        } else {
                            theme().muted_foreground
                        }
                    }),
                ),
        )
}

/// 区块标题与可选的区块级操作，内容直接排列卡片，不再包一层面板。
fn section_block(title: Text, trailing: Option<impl IntoElement>) -> View {
    view().gap_3().child(
        view()
            .flex_row()
            .min_h(px(28.0))
            .items_center()
            .justify_between()
            .gap_4()
            .child(title)
            .children(trailing.map(IntoElement::into_element)),
    )
}

fn card_grid(slot: SlotElement) -> SlotElement {
    // 固定卡片宽度范围。窗口或侧栏宽度变化时由网格重新计算列数。
    slot.grid()
        .grid_template_columns("repeat(auto-fill, minmax(272px, 320px))")
        .gap_3()
}

fn panel() -> View {
    view()
        .flex_shrink(0.0)
        .app_class("rounded-(--radius-card)")
        .overflow_hidden()
        .border_1()
        .border_color(move || theme().border)
        .bg(move || theme().card)
}

fn heading(label: Prop<SharedString>, size: f32) -> Text {
    text(label)
        .role(AccessibilityRole::Header)
        .text_size(px(size))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(move || theme().foreground)
}

fn stat(
    label: Prop<SharedString>,
    value: Prop<u32>,
    color: impl Fn() -> AdaptiveColor + 'static,
    divider: bool,
) -> View {
    view()
        .flex_row()
        .min_w(px(0.0))
        .items_center()
        .gap_3()
        .px_5()
        .py(px(14.0))
        .when(divider, |view| {
            view.border_l_1().border_color(move || theme().border)
        })
        .child(
            text(move || value.get().to_string())
                .text_size(px(24.0))
                .font_weight(FontWeight::BOLD)
                .tabular_nums()
                .text_color(color),
        )
        .child(
            text(label)
                .text_sm()
                .text_color(move || theme().muted_foreground),
        )
}

fn notice(message: Prop<SharedString>, tone: ShellTone) -> impl IntoElement {
    when(
        move || !message.get().is_empty(),
        move || {
            view()
                .role(AccessibilityRole::Alert)
                .p_3()
                .rounded(move || theme().radius)
                .border_1()
                .border_color(move || tone.color().opacity(0.45))
                .bg(move || tone.color().opacity(0.10))
                .child(
                    text(message)
                        .text_sm()
                        .text_color(move || theme().foreground),
                )
        },
    )
}

/// 连接卡或可信设备卡的资料与操作说明。
#[derive(Clone, Debug, PartialEq, Props)]
pub struct OverviewDeviceRowProps {
    /// 卡片标题。
    pub title: Prop<SharedString>,
    /// 设备型号或产品编号。
    pub description: Prop<SharedString>,
    /// 设备类型图标。
    #[prop(default = ImageSrc::from(""))]
    pub icon: Prop<ImageSrc>,
    /// 运行状态或可信设备在线状态。
    pub status: Prop<SharedString>,
    /// 状态颜色。
    pub tone: Prop<ShellTone>,
    /// 离线可信设备使用低强调层。
    #[prop(default)]
    pub offline: Prop<bool>,
    /// 当前正在连接、断开的操作状态。
    #[prop(default)]
    pub busy: Prop<bool>,
    /// 可信设备卡采用带传输图标和最近连接日期的底部信息。
    #[prop(default)]
    pub trusted: Prop<bool>,
    /// 传输类型或最近连接时间。
    pub metadata: Prop<SharedString>,
    /// 可信设备卡的连接方式图标。
    #[prop(default = ImageSrc::from(""))]
    pub transport_icon: Prop<ImageSrc>,
    /// 蓝牙 RSSI 的有效格数，零代表没有这项信息。
    #[prop(default)]
    pub signal_bars: Prop<u16>,
    /// 蓝牙 RSSI 的无障碍名称。
    pub signal_label: Prop<Option<SharedString>>,
    /// 打开或连接按钮文案。
    pub primary_label: Prop<SharedString>,
    /// 正常操作禁用时使用低强调样式。
    #[prop(default)]
    pub primary_disabled: Prop<bool>,
    /// 打开按钮使用右箭头图标。
    #[prop(default)]
    pub open_action: Prop<bool>,
    /// 原版打开按钮使用的图标。
    #[prop(default = ImageSrc::from(""))]
    pub open_icon: Prop<ImageSrc>,
    /// 断开或取消信任按钮文案。
    pub secondary_label: Prop<SharedString>,
    /// 断开或取消信任的图标。
    #[prop(default = ImageSrc::from(""))]
    pub secondary_icon: Prop<ImageSrc>,
    /// 次按钮在操作过程中禁用。
    #[prop(default)]
    pub secondary_disabled: Prop<bool>,
    /// 已信任且连接中的设备额外提供的解绑操作。
    pub forget_label: Prop<Option<SharedString>>,
    /// 额外解绑操作图标。
    #[prop(default = ImageSrc::from(""))]
    pub forget_icon: Prop<ImageSrc>,
}

/// 设备卡请求的动作由应用会话处理。
#[derive(Clone, Debug, PartialEq, Event)]
pub enum OverviewDeviceRowEvent {
    /// 打开或连接此设备。
    Primary,
    /// 断开或请求取消信任。
    Secondary,
    /// 从连接卡请求取消信任。
    Forget,
}

/// 原生设备卡的图标、状态、传输信息和卡片级操作。
#[component]
pub fn OverviewDeviceRow(
    props: OverviewDeviceRowProps,
    cx: Scope<OverviewDeviceRowEvent>,
) -> impl IntoElement {
    view()
        .min_w(px(0.0))
        .app_class("rounded-(--radius-card)")
        .overflow_hidden()
        .border_1()
        .border_color(move || {
            if props.trusted.get() && !props.offline.get() {
                theme().primary.opacity(0.25)
            } else {
                theme().border
            }
        })
        .bg(move || {
            if props.offline.get() {
                surface_muted()
            } else {
                theme().card
            }
        })
        .hover(|style| style.border_color(move || theme().primary.opacity(0.65)))
        .transition_colors()
        .p_4()
        .child(when(
            move || props.trusted.get(),
            move || {
                view()
                    .absolute()
                    .left_0()
                    .top_0()
                    .bottom_0()
                    .w_1()
                    .bg(move || {
                        if props.offline.get() {
                            theme().border
                        } else {
                            props.tone.get().color()
                        }
                    })
                    .accessible(false)
            },
        ))
        .child(
            view()
                .flex_row()
                .min_w(px(0.0))
                .items_start()
                .gap_3()
                .child(
                    view()
                        .w(move || px(if props.trusted.get() { 44.0 } else { 48.0 }))
                        .h(move || px(if props.trusted.get() { 44.0 } else { 48.0 }))
                        .flex_shrink(0.0)
                        .items_center()
                        .justify_center()
                        .rounded_xl()
                        .bg(move || {
                            if props.offline.get() {
                                theme().border.opacity(0.6)
                            } else {
                                theme().primary.opacity(0.10)
                            }
                        })
                        .child(icon(props.icon, 24.0, move || {
                            if props.offline.get() {
                                theme().muted_foreground
                            } else {
                                theme().primary
                            }
                        })),
                )
                .child(
                    view()
                        .flex_1()
                        .min_w(px(0.0))
                        .gap_1()
                        .child(
                            view()
                                .flex_row()
                                .items_center()
                                .justify_between()
                                .gap_2()
                                .child(
                                    text(props.title)
                                        .flex_1()
                                        .min_w(px(0.0))
                                        .number_of_lines(1)
                                        .text_size(move || {
                                            px(if props.trusted.get() { 14.0 } else { 16.0 })
                                        })
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(move || theme().foreground),
                                )
                                .child(card_status(props.status, props.tone)),
                        )
                        .child(
                            muted(props.description)
                                .font_weight(FontWeight::SEMIBOLD)
                                .number_of_lines(1),
                        ),
                ),
        )
        .child(
            view()
                .flex_row()
                .min_w(px(0.0))
                .items_center()
                .justify_between()
                .gap_3()
                .mt(move || px(if props.trusted.get() { 12.0 } else { 16.0 }))
                .pt_3()
                .border_t_1()
                .border_color(move || theme().border.opacity(0.7))
                .child(
                    view()
                        .flex_row()
                        .flex_1()
                        .min_w(px(0.0))
                        .items_center()
                        .gap(px(6.0))
                        .child(when(
                            move || props.trusted.get(),
                            move || {
                                icon(props.transport_icon, 14.0, move || theme().muted_foreground)
                            },
                        ))
                        .child(muted(props.metadata).min_w(px(0.0)).number_of_lines(2))
                        .child(when(
                            move || props.signal_bars.get() > 0,
                            move || signal_meter(props.signal_bars, props.signal_label),
                        )),
                )
                .child(
                    view()
                        .flex_row()
                        .flex_shrink(0.0)
                        .items_center()
                        .gap_1()
                        .child(card_icon_action(
                            if props.trusted.get_untracked() {
                                ButtonStyle::Danger
                            } else {
                                ButtonStyle::Quiet
                            },
                            move || props.secondary_label.get(),
                            props.secondary_icon,
                            move || !props.trusted.get() && props.busy.get(),
                            move || props.secondary_disabled.get(),
                            move || {
                                if props.trusted.get() {
                                    theme().destructive
                                } else {
                                    theme().foreground
                                }
                            },
                            move || cx.emit(OverviewDeviceRowEvent::Secondary),
                        ))
                        .child(when(
                            move || props.forget_label.get().is_some(),
                            move || {
                                card_icon_action(
                                    ButtonStyle::Danger,
                                    move || props.forget_label.get().unwrap_or_default(),
                                    props.forget_icon,
                                    || false,
                                    || false,
                                    move || theme().destructive,
                                    move || cx.emit(OverviewDeviceRowEvent::Forget),
                                )
                            },
                        ))
                        .child(when(
                            move || props.trusted.get(),
                            move || {
                                action(ButtonStyle::Outline)
                                    .px_2()
                                    .disabled(props.primary_disabled)
                                    .on_press(move || cx.emit(OverviewDeviceRowEvent::Primary))
                                    .child(when(move || props.busy.get(), || spinner(12.0)))
                                    .child(action_text(props.primary_label, ButtonStyle::Outline))
                                    .child(when(
                                        move || props.open_action.get(),
                                        move || {
                                            icon(props.open_icon, 14.0, move || theme().foreground)
                                        },
                                    ))
                            },
                        ))
                        .child(when(
                            move || !props.trusted.get(),
                            move || {
                                hinted_action(
                                    props.primary_label,
                                    action(ButtonStyle::Outline)
                                        .w_7()
                                        .px_0()
                                        .accessibility_label(move || {
                                            Some(props.primary_label.get())
                                        })
                                        .on_press(move || cx.emit(OverviewDeviceRowEvent::Primary))
                                        .child(icon(props.open_icon, 20.0, move || {
                                            theme().foreground
                                        })),
                                )
                            },
                        )),
                ),
        )
}

fn card_status(label: Prop<SharedString>, tone: Prop<ShellTone>) -> View {
    view()
        .flex_shrink(0.0)
        .px_2()
        .py(px(2.0))
        .rounded_full()
        .bg(move || {
            let theme = theme();
            match tone.get() {
                ShellTone::Destructive => theme
                    .color("error-surface")
                    .unwrap_or_else(|| theme.destructive.opacity(0.14)),
                ShellTone::Warning => theme
                    .color("warning-surface")
                    .unwrap_or_else(|| ShellTone::Warning.color().opacity(0.14)),
                ShellTone::Muted => theme.muted,
                other => other.color().opacity(0.12),
            }
        })
        .child(
            text(label)
                .text_xs()
                .font_weight(FontWeight::MEDIUM)
                .text_color(move || {
                    if tone.get() == ShellTone::Muted {
                        theme().muted_foreground
                    } else {
                        tone.get().color()
                    }
                }),
        )
}

fn card_icon_action(
    style: ButtonStyle,
    label: impl Fn() -> SharedString + Copy + 'static,
    source: Prop<ImageSrc>,
    busy: impl Fn() -> bool + Copy + 'static,
    disabled: impl Fn() -> bool + 'static,
    color: impl Fn() -> AdaptiveColor + Copy + 'static,
    on_press: impl Fn() + 'static,
) -> View {
    hinted_action(
        label,
        action(style)
            .w_7()
            .px_0()
            .disabled(disabled)
            .accessibility_label(move || Some(label()))
            .child(when(busy, || spinner(16.0)))
            .child(when(move || !busy(), move || icon(source, 20.0, color)))
            .on_press(on_press),
    )
}

fn spinner(size: f32) -> View {
    view()
        .w(px(size))
        .h(px(size))
        .flex_shrink(0.0)
        .rounded_full()
        .border_2()
        .border_color(move || theme().foreground.opacity(0.28))
        .border_t_color(move || theme().foreground)
        .animate_spin()
        .app_class("motion-reduce:animate-none")
        .accessible(false)
}

fn signal_meter(bars: Prop<u16>, label: Prop<Option<SharedString>>) -> View {
    let bar = move |index, height| {
        view().w(px(1.5)).h(px(height)).rounded_full().bg(move || {
            let level = bars.get();
            let tone = match level {
                3 => ShellTone::Success,
                2 => ShellTone::Primary,
                1 => ShellTone::Warning,
                _ => ShellTone::Muted,
            };
            tone.color().opacity(if index <= level { 1.0 } else { 0.2 })
        })
    };
    view()
        .flex_row()
        .flex_shrink(0.0)
        .items_end()
        .gap(px(3.0))
        .role(AccessibilityRole::Image)
        .optional_label(label)
        .child(bar(1, 4.0))
        .child(bar(2, 8.0))
        .child(bar(3, 12.0))
}
