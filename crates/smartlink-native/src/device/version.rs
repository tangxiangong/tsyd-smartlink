//! 用一排字段展示版本和连接详情，并承载同一面板内的其它详情区域。

use nsh_base::{theme, tooltip};
use nsh_core::{element::ImageSrc, prelude::*};

use super::{
    DeviceDetailRow, detail_header, detail_label, illustrated_title, muted, muted_surface, panel,
};

/// 版本信息区域的内容。
#[derive(Clone, Debug, PartialEq, Props)]
pub struct DeviceVersionProps {
    /// 区域标题。
    pub title: Prop<SharedString>,
    /// 设备广播名。
    pub advertised_name: Prop<SharedString>,
    /// 标题旁的信息图标。
    #[prop(default = ImageSrc::from(""))]
    pub title_icon: Prop<ImageSrc>,
    /// 固件、协议、连接方式、机型和编号。
    pub fields: Prop<Vec<DeviceDetailRow>>,
    /// 同一详情面板内的电池与使用时长。
    pub children: Prop<Children>,
}

/// 绘制可选取的设备版本和连接信息。
#[component]
pub fn DeviceVersion(props: DeviceVersionProps) -> impl IntoElement {
    let width = signal(720.0_f32);
    let compact = computed(move || width.get() < 640.0);
    panel()
        .on_layout(move |bounds: &Bounds<Points>| width.set(bounds.size.width.0))
        .child(
            detail_header()
                .bg(muted_surface)
                .child(illustrated_title(props.title, props.title_icon))
                .child(
                    muted(props.advertised_name)
                        .font_weight(FontWeight::SEMIBOLD)
                        .max_w(relative(0.45))
                        .truncate(),
                ),
        )
        .child(
            view()
                .grid()
                .grid_cols(move || {
                    if compact.get() {
                        2u16
                    } else {
                        props.fields.with(|fields| fields.len().clamp(1, 5) as u16)
                    }
                })
                .selectable(true)
                .bg(muted_surface)
                .child(each(
                    props.fields,
                    |field| field.label.clone(),
                    move |field, index| {
                        let value = move || field.with(|row| row.value.clone());
                        view()
                            .min_w(px(0.0))
                            .gap(px(6.0))
                            .border_l(move || {
                                let i = index.get();
                                px(if compact.get() {
                                    if i % 2 == 1 { 1.0 } else { 0.0 }
                                } else if i == 0 {
                                    0.0
                                } else {
                                    1.0
                                })
                            })
                            .border_t(move || {
                                px(if compact.get() && index.get() >= 2 {
                                    1.0
                                } else {
                                    0.0
                                })
                            })
                            .border_color(move || theme().border)
                            .style_with(move |style| {
                                if compact.get() {
                                    style.p_4()
                                } else {
                                    style.p_5()
                                }
                            })
                            .child(detail_label(move || {
                                field.with(|value| value.label.clone())
                            }))
                            .child(
                                text(value)
                                    .truncate()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .tabular_nums()
                                    .text_color(move || theme().foreground)
                                    .tooltip(
                                        tooltip()
                                            .app_class("rounded-(--radius) border border-border bg-popover px-2 py-1")
                                            .child(text(value).text_xs().text_color(move || theme().popover_foreground)),
                                    ),
                            )
                    },
                )),
        )
        .child(props.children)
}
