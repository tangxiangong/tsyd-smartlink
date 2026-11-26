//! 根据上报字段绘制设备头部电量、健康环和剩余容量。

use std::f32::consts::TAU;

use nsh_base::{
    plot::{arc, plot},
    progress, theme,
};
use nsh_core::{
    canvas::{FillRule, svg_path},
    element::{Animation, ImageSrc, Rows, Timing},
    geometry::Radians,
    prelude::*,
};

use super::{
    DeviceDetailRow, detail_header, detail_label, detail_section, device_action, illustrated_title,
    measurement_value, muted, muted_surface, status_color, surface,
};

/// 电池的充电状态。
#[derive(Clone, Copy, Debug, PartialEq, PropEnum)]
pub enum ChargeState {
    /// 当前未充电。
    NotCharging,
    /// 正在充电。
    Charging,
    /// 已充满。
    Complete,
}

/// 电池详情的显示数据及刷新状态。
#[derive(Clone, Debug, PartialEq, Props)]
pub struct DeviceBatteryDetailsProps {
    /// 区域标题。
    pub title: Prop<SharedString>,
    /// 标题旁的设备图标。
    #[prop(default = ImageSrc::from(""))]
    pub title_icon: Prop<ImageSrc>,
    /// 健康度字段名。
    pub health_title: Prop<SharedString>,
    /// 右栏容量概览的标题。
    pub details_title: Prop<SharedString>,
    /// 电池健康度，未知时为空。
    pub health_percent: Prop<Option<f64>>,
    /// 健康度分类说明。
    pub health_label: Prop<SharedString>,
    /// 已格式化的循环次数。
    pub cycles: Prop<DeviceDetailRow>,
    /// 循环次数字段的单位。
    pub cycles_unit: Prop<SharedString>,
    /// 已格式化的剩余容量。
    pub remaining: Prop<DeviceDetailRow>,
    /// 容量字段的单位。
    pub capacity_unit: Prop<SharedString>,
    /// 已格式化的满充容量。
    pub full_charge: Prop<DeviceDetailRow>,
    /// 容量进度条字段名。
    pub capacity_label: Prop<SharedString>,
    /// 剩余容量百分比，未知时为空。
    pub capacity_percent: Prop<Option<f64>>,
    /// 刷新按钮的文案。
    pub refresh_label: Prop<SharedString>,
    /// 刷新图标。
    #[prop(default = ImageSrc::from(""))]
    pub refresh_icon: Prop<ImageSrc>,
    /// 是否正在读取。
    pub busy: Prop<bool>,
    /// 读取错误，空字符串表示没有错误。
    pub error: Prop<SharedString>,
    /// 设备无法提供详情时的说明。
    pub unavailable: Prop<SharedString>,
}

/// 电池详情的操作。
#[derive(Clone, Debug, PartialEq, Event)]
pub enum DeviceBatteryDetailsEvent {
    /// 重新读取电池详情。
    Refresh,
}

/// 显示电池健康、循环次数、容量及读取结果。
#[component]
pub fn DeviceBatteryDetails(
    props: DeviceBatteryDetailsProps,
    cx: Scope<DeviceBatteryDetailsEvent>,
) -> impl IntoElement {
    let width = signal(720.0_f32);
    let stacked = computed(move || width.get() < 520.0);
    detail_section()
        .on_layout(move |bounds: &Bounds<Points>| width.set(bounds.size.width.0))
        .child(
            detail_header()
                .bg(muted_surface)
                .child(illustrated_title(props.title, props.title_icon))
                .child(device_action(
                    props.refresh_label,
                    props.refresh_icon,
                    props.busy,
                    props.busy,
                    false,
                    move || cx.emit(DeviceBatteryDetailsEvent::Refresh),
                )),
        )
        .child(when(
            move || props.error.with(|error| !error.is_empty()),
            move || {
                view()
                    .border_b(px(1.0))
                    .border_color(move || theme().border)
                    .bg(move || theme().color("error-surface").unwrap_or(theme().card))
                    .px_5()
                    .py_3()
                    .role(AccessibilityRole::Alert)
                    .child(
                        text(props.error)
                            .text_sm()
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(move || theme().destructive),
                    )
            },
        ))
        .child(
            view()
                .style_with(move |style| {
                    if stacked.get() {
                        style.flex_col()
                    } else {
                        style.flex_row()
                    }
                })
                .child(
                    view()
                        .min_w(px(0.0))
                        .min_h(px(160.0))
                        .gap_2()
                        .p_5()
                        .style_with(move |style| {
                            if stacked.get() {
                                style.border_b(px(1.0)).border_r(px(0.0))
                            } else {
                                style
                                    .flex_1()
                                    .flex_grow(0.8)
                                    .border_r(px(1.0))
                                    .border_b(px(0.0))
                            }
                        })
                        .border_color(move || theme().border)
                        .child(detail_label(props.health_title))
                        .child(
                            view()
                                .flex_1()
                                .items_center()
                                .justify_center()
                                .gap_2()
                                .child(health_ring(props.health_percent))
                                .child(
                                    text(props.health_label)
                                        .text_sm()
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(move || {
                                            health_color(props.health_percent.get())
                                        }),
                                ),
                        ),
                )
                .child(
                    view()
                        .min_w(px(0.0))
                        .min_h(px(160.0))
                        .style_with(move |style| {
                            if stacked.get() {
                                style
                            } else {
                                style.flex_1().flex_grow(1.2)
                            }
                        })
                        .gap_3()
                        .p_5()
                        .child(
                            view()
                                .flex_row()
                                .flex_wrap()
                                .items_center()
                                .justify_between()
                                .gap_3()
                                .child(detail_label(props.details_title))
                                .child(
                                    view()
                                        .flex_row()
                                        .items_center()
                                        .gap_1()
                                        .child(measurement_label(props.cycles))
                                        .child(measurement_value(props.cycles).text_size(px(18.0)))
                                        .child(muted(props.cycles_unit).text_xs()),
                                ),
                        )
                        .child(
                            view()
                                .flex_1()
                                .justify_center()
                                .gap_3()
                                .child(
                                    view()
                                        .flex_row()
                                        .items_end()
                                        .justify_between()
                                        .gap_3()
                                        .child(measurement_label(props.remaining))
                                        .child(
                                            view()
                                                .flex_row()
                                                .items_baseline()
                                                .gap_1()
                                                .child(
                                                    measurement_value(props.remaining)
                                                        .text_size(px(20.0)),
                                                )
                                                .child(muted(props.capacity_unit).text_xs()),
                                        ),
                                )
                                .child(when(
                                    move || props.capacity_percent.with(Option::is_some),
                                    move || {
                                        progress()
                                            .value(move || {
                                                props.capacity_percent.get().unwrap_or_default()
                                                    as f32
                                            })
                                            .accessibility_label(move || {
                                                Some(props.capacity_label.get())
                                            })
                                            .track_class(
                                                "h-2 overflow-hidden rounded-full bg-muted",
                                            )
                                            .indicator_class("h-full rounded-full bg-primary")
                                    },
                                ))
                                .child(when(
                                    move || props.capacity_percent.with(Option::is_none),
                                    move || {
                                        view()
                                            .h_2()
                                            .rounded_full()
                                            .bg(move || theme().muted)
                                            .accessible(false)
                                    },
                                ))
                                .child(
                                    view()
                                        .flex_row()
                                        .items_center()
                                        .justify_between()
                                        .gap_3()
                                        .child(measurement_label(props.full_charge))
                                        .child(
                                            muted(move || {
                                                props.full_charge.with(|row| row.value.clone())
                                            })
                                            .text_xs()
                                            .tabular_nums(),
                                        ),
                                ),
                        ),
                ),
        )
        .child(when(
            move || props.unavailable.with(|label| !label.is_empty()),
            move || {
                view()
                    .border_t(px(1.0))
                    .border_color(move || theme().border)
                    .bg(muted_surface)
                    .px_5()
                    .py_3()
                    .child(muted(props.unavailable).font_weight(FontWeight::SEMIBOLD))
            },
        ))
}

fn health_ring(percent: Prop<Option<f64>>) -> View {
    // 未知时只画底环，读数继续显示未知占位。
    let radius = px(39.0);
    let angle = move || {
        let value = percent
            .get()
            .filter(|value| value.is_finite())
            .unwrap_or_default();
        Radians(value.clamp(0.0, 100.0) as f32 * TAU / 100.0)
    };
    let ring = plot()
        .data(Rows::default())
        .interactive(false)
        .w_24()
        .h_24()
        .child(arc().inner_radius(radius).fill_color(move || theme().muted))
        .child(
            arc()
                .inner_radius(radius)
                .end_angle(angle)
                .fill_color(move || health_color(percent.get())),
        );
    view()
        .w_24()
        .h_24()
        .items_center()
        .justify_center()
        .child(
            view()
                .absolute()
                .top(px(0.0))
                .left(px(0.0))
                .accessibility_elements_hidden(true)
                .child(ring),
        )
        .child(
            view()
                .w_20()
                .h_20()
                .rounded_full()
                .border_1()
                .border_color(move || theme().border)
                .bg(surface)
                .flex_row()
                .items_center()
                .justify_center()
                .gap_1()
                .child(
                    text(move || {
                        percent
                            .get()
                            .map_or_else(|| "--".to_owned(), |value| value.to_string())
                    })
                    .text_size(move || px(crate::ui::display_md_size()))
                    .font_weight(FontWeight::SEMIBOLD)
                    .tabular_nums()
                    .text_color(move || theme().foreground),
                )
                .child(when(
                    move || percent.with(Option::is_some),
                    || muted(SharedString::from("%")).font_weight(FontWeight::SEMIBOLD),
                )),
        )
}

fn health_color(percent: Option<f64>) -> AdaptiveColor {
    match percent {
        Some(value) if value >= 80.0 => status_color("success"),
        Some(value) if value >= 60.0 => status_color("warning"),
        Some(_) => theme().destructive,
        None => theme().muted_foreground,
    }
}

fn measurement_label(row: Prop<DeviceDetailRow>) -> Text {
    muted(move || row.with(|value| value.label.clone())).text_xs()
}

pub(super) fn battery_indicator(
    label: Prop<Option<SharedString>>,
    percent: Prop<Option<f64>>,
    charging: Prop<Option<ChargeState>>,
    visible: Prop<bool>,
) -> View {
    let accent = move || {
        if charging.get() == Some(ChargeState::Charging) {
            theme().primary
        } else {
            theme().muted_foreground
        }
    };
    let level = move || percent.get().unwrap_or_default().clamp(0.0, 100.0);
    let is_charging = move || charging.get() == Some(ChargeState::Charging);

    view()
        .flex_row()
        .flex_shrink(0.0)
        .items_center()
        .gap(px(6.0))
        .accessible(true)
        .role(AccessibilityRole::Image)
        .optional_label(label)
        .child(
            view()
                .flex_row()
                .items_center()
                .accessibility_elements_hidden(true)
                .child(
                    view()
                        .w(px(37.6))
                        .h(px(18.2))
                        .justify_center()
                        .items_center()
                        .overflow_hidden()
                        .border_2()
                        .border_color(accent)
                        .rounded(px(3.2))
                        .bg(move || theme().border)
                        .child(
                            view()
                                .absolute()
                                .left(px(0.0))
                                .top(px(0.0))
                                .bottom(px(0.0))
                                .w(move || relative((level() / 100.0) as f32))
                                .overflow_hidden()
                                .bg(move || match level() {
                                    value if value <= 20.0 => theme().destructive,
                                    value if value <= 40.0 => status_color("warning"),
                                    _ => status_color("success"),
                                })
                                .child(when(
                                    move || {
                                        visible.get()
                                            && is_charging()
                                            && level() > 0.0
                                            && !reduce_motion()
                                    },
                                    charging_highlight,
                                )),
                        )
                        .child(when(
                            move || is_charging() || charging.get() == Some(ChargeState::Complete),
                            move || charge_mark(charging, visible),
                        )),
                )
                .child(view().w(px(3.0)).h(px(8.0)).rounded(px(2.0)).bg(accent)),
        )
        .child(
            muted(move || {
                percent
                    .get()
                    .map_or_else(|| "--".to_owned(), |value| format!("{value}%"))
            })
            .min_w(px(37.6))
            .text_right()
            .font_weight(FontWeight::SEMIBOLD)
            .accessible(false),
        )
}

fn battery_ink() -> AdaptiveColor {
    if dark() {
        theme().foreground
    } else {
        theme().primary_foreground
    }
}

fn charging_highlight() -> View {
    let position = animated_value(-16.0);
    let animation =
        Animation::timing(&position, 38.0, Timing::new(1350.0, Easing::Linear)).looped(None);
    let _ = animation.start();
    cleanup(move || animation.stop());
    view()
        .absolute()
        .left(px(0.0))
        .top(px(0.0))
        .bottom(px(0.0))
        .w_4()
        .bg_linear(deg(105.0))
        .gradient_via(move || battery_ink().opacity(0.72))
        .bind_translate_x(&position)
}

fn charge_mark(charging: Prop<Option<ChargeState>>, visible: Prop<bool>) -> impl IntoElement {
    let bolt = svg_path("M11.6 1.4 4.2 10.8h4.4l-.8 7.8 8-11H11z");
    let check = svg_path("m3.2 10.2 3.9 3.9 9.6-9.5 1.5 1.5-11.1 11-5.4-5.4z");
    let opacity = animated_value(1.0);
    // 与原版使用同一周期，切走会话或启用减少动态效果时停止动画。
    effect(move || {
        let pulses =
            visible.get() && charging.get() == Some(ChargeState::Charging) && !reduce_motion();
        opacity.set(if pulses { 0.82 } else { 1.0 });
        if pulses {
            let half_cycle = Timing::new(675.0, Easing::EaseInOut);
            let pulse = Animation::sequence([
                Animation::timing(&opacity, 1.0, half_cycle),
                Animation::timing(&opacity, 0.82, half_cycle),
            ])
            .looped(None);
            let _ = pulse.start();
            cleanup(move || pulse.stop());
        }
    });
    canvas(move || {
        let path = if charging.get() == Some(ChargeState::Complete) {
            &check
        } else {
            &bolt
        };
        Painter::new()
            .scale(0.7, 0.7)
            .stroke_color(color(theme().foreground).opacity(0.48))
            .line_width(px(0.7))
            .stroke_path(path)
            .fill_color(color(battery_ink()))
            .fill_path(path, FillRule::NonZero)
    })
    .w(px(14.0))
    .h(px(14.0))
    .bind_opacity(&opacity)
    .accessible(false)
}
