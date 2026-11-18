//! 显示设备的使用总量与按设备日期排列的近七天数据。

use nsh_base::theme;
use nsh_core::{element::ImageSrc, prelude::*};

use super::{
    DeviceDetailRow, detail_header, detail_section, device_action, measurement_value, muted,
    section_title, status_color,
};

/// 使用时长区域的内容及刷新状态。
#[derive(Clone, Debug, PartialEq, Props)]
pub struct DeviceUsageDetailsProps {
    /// 区域标题。
    pub title: Prop<SharedString>,
    /// 统计口径说明。
    pub description: Prop<SharedString>,
    /// 读取或写入状态。
    pub status: Prop<SharedString>,
    /// 状态是否为错误。
    pub status_warning: Prop<bool>,
    /// 今日使用时长。
    pub today: Prop<DeviceDetailRow>,
    /// 累计使用时长。
    pub total: Prop<DeviceDetailRow>,
    /// 近期统计的标题。
    pub week_title: Prop<SharedString>,
    /// 近期每日使用时长。
    pub week: Prop<Vec<DeviceDetailRow>>,
    /// 刷新按钮的文案。
    pub refresh_label: Prop<SharedString>,
    /// 刷新图标。
    #[prop(default = ImageSrc::from(""))]
    pub refresh_icon: Prop<ImageSrc>,
    /// 是否正在读取。
    pub busy: Prop<bool>,
}

/// 使用时长详情的操作。
#[derive(Clone, Debug, PartialEq, Event)]
pub enum DeviceUsageDetailsEvent {
    /// 重新读取使用时长。
    Refresh,
}

/// 显示今日、累计和近七日的实际使用时长。
#[component]
pub fn DeviceUsageDetails(
    props: DeviceUsageDetailsProps,
    cx: Scope<DeviceUsageDetailsEvent>,
) -> impl IntoElement {
    detail_section()
        .child(
            detail_header()
                .child(
                    view()
                        .gap_1()
                        .child(section_title(props.title))
                        .child(muted(props.description)),
                )
                .child(device_action(
                    props.refresh_label,
                    props.refresh_icon,
                    props.busy,
                    props.busy,
                    false,
                    move || cx.emit(DeviceUsageDetailsEvent::Refresh),
                )),
        )
        .child(
            text(props.status)
                .text_sm()
                .px_5()
                .pt_4()
                .role(move || {
                    if props.status_warning.get() {
                        AccessibilityRole::Alert
                    } else {
                        AccessibilityRole::Text
                    }
                })
                .text_color(move || {
                    if props.status_warning.get() {
                        status_color("warning")
                    } else {
                        theme().muted_foreground
                    }
                }),
        )
        .child(
            view()
                .flex_row()
                .gap_4()
                .p_5()
                .child(usage_total(props.today))
                .child(usage_total(props.total)),
        )
        .child(
            detail_section()
                .px_5()
                .py_4()
                .child(
                    text(props.week_title)
                        .text_sm()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(move || theme().foreground)
                        .mb_2(),
                )
                .child(weekly_usage(props.week)),
        )
}

fn usage_total(row: Prop<DeviceDetailRow>) -> View {
    view()
        .flex_1()
        .min_w(px(0.0))
        .gap_1()
        .child(muted(move || row.with(|value| value.label.clone())))
        .child(
            measurement_value(row)
                .text_size(px(24.0))
                .font_weight(FontWeight::SEMIBOLD),
        )
}

fn weekly_usage(week: Prop<Vec<DeviceDetailRow>>) -> View {
    // 按日期顺序每行放两天，最后一天仍保持一列的宽度。
    (0..4).fold(view(), |list, row| {
        let cell = |index| {
            view().flex_1().min_w(px(0.0)).child(when(
                move || week.with(|days| days.len() > index),
                move || {
                    usage_day(move || {
                        week.with(|days| days.get(index).cloned().unwrap_or_default())
                    })
                },
            ))
        };
        list.child(
            view()
                .flex_row()
                .gap_8()
                .child(cell(row * 2))
                .child(cell(row * 2 + 1)),
        )
    })
}

fn usage_day(row: impl Fn() -> DeviceDetailRow + Copy + 'static) -> View {
    view()
        .flex_row()
        .flex_wrap()
        .items_center()
        .justify_between()
        .gap_2()
        .border_b(px(1.0))
        .border_color(move || theme().border)
        .py_2()
        .child(
            text(move || row().label)
                .text_sm()
                .text_color(move || theme().foreground),
        )
        .child(
            text(move || row().value)
                .text_sm()
                .tabular_nums()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(move || theme().foreground),
        )
}
