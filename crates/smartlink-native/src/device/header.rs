//! 排列设备身份、电量、页签与断开操作。

use nsh_base::{tab, tabs, theme};
use nsh_core::{element::ImageSrc, platform::Os, prelude::*};

use super::{
    battery::{ChargeState, battery_indicator},
    device_action, panel, status_color, surface,
};

/// 设备页可以切换的内容。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, PropEnum)]
pub enum DeviceTab {
    /// 实时监护。
    #[default]
    Monitor,
    /// 设备详情。
    Device,
    /// 历史日志。
    Logs,
}

/// 用于设备头部的页签。
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct DeviceTabItem {
    /// 页签的稳定标识。
    pub id: DeviceTab,
    /// 已本地化的页签名称。
    pub label: SharedString,
}

/// 设备头部的名称、状态、操作及页签内容。
#[derive(Clone, Debug, PartialEq, Props)]
pub struct DeviceHeaderProps {
    /// 当前设备的别名。
    pub alias: Prop<SharedString>,
    /// 识别出的设备型号。
    pub model: Prop<SharedString>,
    /// 当前连接状态文案。
    pub status: Prop<SharedString>,
    /// 当前会话是否已连接。
    pub connected: Prop<bool>,
    /// 屏幕阅读器播报的电池状态。串口设备不显示电池。
    pub battery_label: Prop<Option<SharedString>>,
    /// 当前电量，单位为百分比。
    pub battery_percent: Prop<Option<f64>>,
    /// 设备上报的充电状态。
    pub charge_state: Prop<Option<ChargeState>>,
    /// 当前会话可见时才播放充电动效。
    #[prop(default = true)]
    pub visible: Prop<bool>,
    /// 断开按钮的文案。
    pub disconnect_label: Prop<SharedString>,
    /// 断开按钮使用的图标。
    #[prop(default = ImageSrc::from(""))]
    pub disconnect_icon: Prop<ImageSrc>,
    /// 存在断开操作时禁用此按钮。
    pub disconnect_disabled: Prop<bool>,
    /// 当前设备正在断开时显示进度图标。
    #[prop(default)]
    pub disconnect_busy: Prop<bool>,
    /// 可用页签。日志专用串口会话不需要页签。
    pub tabs: Prop<Vec<DeviceTabItem>>,
    /// 当前页签。
    pub active_tab: Prop<DeviceTab>,
}

/// 设备头部的操作。
#[derive(Clone, Debug, PartialEq, Event)]
pub enum DeviceHeaderEvent {
    /// 用户要求断开当前设备。
    Disconnect,
    /// 用户选择新的页签。
    #[args(tab)]
    SelectTab(DeviceTab),
}

/// 显示设备型号、连接状态、电量及当前设备的操作。
#[component]
pub fn DeviceHeader(props: DeviceHeaderProps, cx: Scope<DeviceHeaderEvent>) -> impl IntoElement {
    panel()
        .px_5()
        .py_3()
        .bg(surface)
        .flex_row()
        .flex_wrap()
        .items_center()
        .justify_between()
        .gap_4()
        .child(
            view()
                .min_w(px(0.0))
                .flex_auto()
                .flex_row()
                .items_center()
                .gap_2()
                .child(
                    text(props.alias)
                        .min_w(px(0.0))
                        .truncate()
                        .text_size(px(18.0))
                        .font_weight(FontWeight::SEMIBOLD)
                        .role(AccessibilityRole::Header)
                        .text_color(move || theme().foreground),
                )
                .child(
                    view()
                        .flex_shrink(0.0)
                        .px_2()
                        .py(px(2.0))
                        .app_class("rounded-(--radius-field)")
                        .bg(move || theme().muted)
                        .child(
                            text(props.model)
                                .text_xs()
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(move || theme().muted_foreground),
                        ),
                )
                .child(when(
                    move || !props.connected.get(),
                    move || {
                        text(props.status)
                            .text_xs()
                            .text_color(move || status_color("warning"))
                    },
                )),
        )
        .child(
            view()
                .flex_row()
                .flex_wrap()
                .items_center()
                .justify_end()
                .gap_3()
                .child(when(
                    move || props.battery_label.with(Option::is_some),
                    move || {
                        battery_indicator(
                            props.battery_label,
                            props.battery_percent,
                            props.charge_state,
                            props.visible,
                        )
                    },
                ))
                .child(when(
                    move || props.tabs.with(|value| !value.is_empty()),
                    move || {
                        device_tabs(props.alias, props.tabs, props.active_tab, move |value| {
                            cx.emit(DeviceHeaderEvent::SelectTab(value));
                        })
                    },
                ))
                .child(device_action(
                    props.disconnect_label,
                    props.disconnect_icon,
                    props.disconnect_disabled,
                    props.disconnect_busy,
                    true,
                    move || cx.emit(DeviceHeaderEvent::Disconnect),
                )),
        )
}

fn device_tabs(
    label: Prop<SharedString>,
    items: Prop<Vec<DeviceTabItem>>,
    current: Prop<DeviceTab>,
    select: impl Fn(DeviceTab) + Copy + 'static,
) -> impl IntoElement {
    let platform = os();
    let windows = platform == Os::Windows;
    let linux = platform == Os::Linux;
    let tab_height = match platform {
        Os::Windows => 36.0,
        Os::Linux => 34.0,
        _ => 28.0,
    };
    let tab_font = match platform {
        Os::Windows | Os::Linux => 14.0,
        _ => 13.0,
    };
    let tab_radius = match platform {
        Os::Windows => 4.0,
        Os::Linux => 6.0,
        _ => 5.0,
    };
    tabs()
        .accessibility_label(move || Some(label.get()))
        .indicator_class(if windows {
            "bottom-0 mx-4 h-[3px] rounded-full bg-primary"
        } else if linux {
            "inset-y-0 rounded-[6px] border border-border bg-card shadow-xs"
        } else {
            "inset-y-0 rounded-[5px] border border-border bg-card shadow-xs"
        })
        .flex_row()
        .items_center()
        .flex_shrink(0.0)
        .gap(px(if windows { 16.0 } else { 0.0 }))
        .min_w(px(240.0))
        .when(!windows, |group| {
            group
                .p(px(2.0))
                .rounded(px(if linux { 8.0 } else { 7.0 }))
                .border_1()
                .border_color(move || theme().border)
                .bg(move || theme().muted)
        })
        .child(each(
            items,
            |item| item.id,
            move |item, _| {
                let selected = move || current.get() == item.with(|value| value.id);
                tab()
                    .selected(selected)
                    .accessibility_label(move || Some(item.with(|value| value.label.clone())))
                    .flex_1()
                    .items_center()
                    .justify_center()
                    .min_h(px(tab_height))
                    .px_3()
                    .rounded(px(tab_radius))
                    .focus_visible(|style| {
                        style.outline(px(1.0)).outline_color(move || theme().ring)
                    })
                    .hover(move |style| style.bg(move || theme().foreground.opacity(0.06)))
                    .active(|style| style.opacity(0.75))
                    .transition_colors()
                    .on_press(move |_: &()| item.with(|value| select(value.id)))
                    .child(
                        text(move || item.with(|value| value.label.clone()))
                            .text_size(px(tab_font))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(move || {
                                if selected() {
                                    if windows {
                                        theme().foreground
                                    } else {
                                        theme().primary
                                    }
                                } else {
                                    theme().muted_foreground
                                }
                            }),
                    )
            },
        ))
}
