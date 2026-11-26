//! SmartLink 的不定进度圆环。

use std::f32::consts::{FRAC_PI_4, TAU};

use nsh_core::{canvas::LineCap, prelude::*};

/// TSX 加载指示器的尺寸和主题色。
#[derive(Clone, Copy, Debug, PartialEq, Props)]
pub struct NativeSpinnerProps {
    /// 圆环的直径（pt）。
    pub diameter: Prop<f32>,
    /// 旋转弧的主题颜色。
    pub tint: Prop<Hsla>,
    /// 底环相对于旋转弧的不透明度。
    pub track_opacity: Prop<f32>,
}

/// 用于按钮和等待状态的加载指示器，状态名称由调用方提供。
#[component]
pub fn NativeSpinner(props: NativeSpinnerProps) -> impl IntoElement {
    loading_spinner(props.diameter, move || {
        (props.tint.get().into(), props.track_opacity.get())
    })
}

pub(crate) fn loading_spinner(
    diameter: impl Into<Prop<f32>>,
    appearance: impl Fn() -> (AdaptiveColor, f32) + 'static,
) -> CanvasView {
    let diameter = diameter.into();
    canvas(move || {
        let center = px(diameter.get() * 0.5);
        let radius = center - px(1.0);
        let (tint, track_opacity) = appearance();
        let ink = color(tint);

        // 直接描画圆弧，避开 NSH 对各边边框颜色的裁切。
        Painter::new()
            .line_width(px(2.0))
            .stroke_color(ink.opacity(track_opacity))
            .begin_path()
            .arc(center, center, radius, radians(0.0), radians(TAU))
            .close_path()
            .stroke()
            .stroke_color(ink)
            .line_cap(LineCap::Round)
            .begin_path()
            .arc(
                center,
                center,
                radius,
                radians(-3.0 * FRAC_PI_4),
                radians(-FRAC_PI_4),
            )
            .stroke()
    })
    .w(move || px(diameter.get()))
    .h(move || px(diameter.get()))
    .flex_shrink(0.0)
    .animate_spin()
    .app_class("motion-reduce:animate-none")
    .accessible(false)
}
