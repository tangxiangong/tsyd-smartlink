//! 装置示意沿用旧版瓶身、滴室、软管和注射器推杆的坐标。

use nsh_base::theme;
use nsh_core::{
    canvas::{FillRule, LineCap, LineJoin, Path, svg_path},
    element::{Animation, Timing},
    prelude::*,
};

use super::super::base_surface;

const BOTTLE: &str = "M108 29 Q108 20 117 20 H163 Q172 20 172 29 L176 94 Q177 108 165 116 L156 122 L153 133 H127 L124 122 L115 116 Q103 108 104 94 Z";
const CONNECTOR: &str = "M95 144 C126 164 151 142 142 116 S151 65 176 67 S197 44 220 36";
const INFUSION_TUBE: &str = "M220 131 C220 148 247 145 257 130 S282 114 310 128";
const SYRINGE_TUBE: &str = "M374 73 H392 Q414 73 408 100 T435 132";

fn fit(visible: Size<Points>, drawing: Size<Points>) -> Painter {
    let scale = (visible.width.0 / drawing.width.0).min(visible.height.0 / drawing.height.0);
    Painter::new()
        .translate(
            px((visible.width.0 - drawing.width.0 * scale) * 0.5),
            px((visible.height.0 - drawing.height.0 * scale) * 0.5),
        )
        .scale(scale, scale)
        .line_cap(LineCap::Round)
        .line_join(LineJoin::Round)
}

fn rect(x: f32, y: f32, width: f32, height: f32) -> Bounds<Points> {
    bounds(point(px(x), px(y)), size(px(width), px(height)))
}

fn rounded(
    painter: Painter,
    rect: Bounds<Points>,
    radius: f32,
    fill: Hsla,
    stroke: Hsla,
    width: f32,
) -> Painter {
    painter
        .begin_path()
        .round_rect(rect, px(radius))
        .fill_color(fill)
        .fill()
        .stroke_color(stroke)
        .line_width(px(width))
        .stroke()
}

fn tube(painter: Painter, path: &Path, stroke: Hsla, backdrop: Hsla, width: f32) -> Painter {
    painter
        .stroke_color(backdrop)
        .line_width(px(width))
        .stroke_path(path)
        .stroke_color(stroke)
        .line_width(px(2.0))
        .stroke_path(path)
}

fn success() -> Hsla {
    let theme = theme();
    color(theme.color("success").unwrap_or(theme.primary))
}

fn loop_position(
    duration: Memo<Option<f32>>,
    start: f32,
    end: f32,
    easing: Easing,
) -> AnimatedValue {
    let position = animated_value(start);
    // 流量由本地动画驱动，只在设备提供可用速率时循环。
    effect(move || {
        position.set(start);
        if let Some(duration) = duration.get().filter(|ms| ms.is_finite() && *ms > 0.0)
            && !reduce_motion()
        {
            let animation =
                Animation::timing(&position, end, Timing::new(duration, easing)).looped(None);
            let _ = animation.start();
            cleanup(move || animation.stop());
        }
    });
    position
}

pub(super) fn infusion(
    active: Memo<bool>,
    fill: Memo<Option<f32>>,
    flow: Memo<Option<f32>>,
    label: Memo<SharedString>,
) -> View {
    let drawing = size(px(320.0), px(170.0));
    let visible = signal(size(px(272.0), px(160.0)));
    let bottle = svg_path(BOTTLE);
    let connector = svg_path(CONNECTOR);
    let infusion_tube = svg_path(INFUSION_TUBE);
    let hanger = svg_path("M140 3 V12 M122 12 Q140 2 158 12 H122");
    let ticks = svg_path("M160 43 H168 M162 54 H168 M160 65 H168 M162 76 H168 M160 87 H168");
    let label_marks = svg_path("M127 58 H153 M127 65 H153 M127 72 H145");
    let neck_marks =
        svg_path("M131 135 V141 M136 135 V141 M141 135 V141 M146 135 V141 M151 135 V141");
    let chamber_liquid = svg_path("M208 95 H232 V109 Q232 122 220 122 Q208 122 208 109 Z");
    let chamber_marks = svg_path("M226 61 H231 M228 71 H231 M226 81 H231");
    let drop_y = loop_position(flow, 57.0, 96.0, Easing::EaseIn);
    let drop_alpha = drop_y.interpolate(&[57.0, 66.0, 92.0, 96.0], &[0.0, 0.96, 0.92, 0.0]);

    view()
        .w_full()
        .max_w(px(272.0))
        .h(px(160.0))
        .on_layout(move |layout: &Bounds<Points>| visible.set(layout.size))
        .role(AccessibilityRole::Image)
        .label(label)
        .opacity(move || if active.get() { 1.0_f32 } else { 0.62 })
        .child(
            canvas(move || {
                let ink = success();
                let surface = color(base_surface());
                let backdrop = color(theme().border).opacity(0.78);
                // 玻璃反光按原图使用同一透明白，避免深色主题下跟随主按钮文字反相。
                let theme = theme();
                let highlight = color(
                    theme
                        .color("diagram-reflection")
                        .unwrap_or(theme.primary_foreground),
                );
                let mut painter = fit(visible.get(), drawing)
                    .save()
                    .translate(px(-45.0), px(0.0))
                    .stroke_color(ink)
                    .line_width(px(2.0))
                    .stroke_path(&hanger)
                    .fill_color(surface.opacity(0.82))
                    .fill_path(&bottle, FillRule::NonZero);
                if let Some(fill) = fill.get() {
                    // 保留设备上报的真实液面；未知时不画液体。
                    let height = 95.0 * fill.clamp(0.0, 1.0);
                    painter = painter
                        .save()
                        .clip_path(&bottle, FillRule::NonZero)
                        .fill_color(ink.opacity(0.38))
                        .fill_rect(px(104.0), px(126.0 - height), px(72.0), px(height))
                        .restore();
                }
                painter = painter
                    .stroke_color(ink)
                    .line_width(px(2.2))
                    .stroke_path(&bottle)
                    .stroke_color(highlight)
                    .line_width(px(3.0))
                    .stroke_svg("M117 31 Q111 64 116 100")
                    .stroke_color(ink.opacity(0.45))
                    .line_width(px(1.25))
                    .stroke_path(&ticks);
                painter = rounded(
                    painter,
                    rect(119.0, 48.0, 42.0, 31.0),
                    5.0,
                    surface.opacity(0.90),
                    ink.opacity(0.35),
                    1.0,
                )
                .stroke_color(ink.opacity(0.55))
                .line_width(px(1.5))
                .stroke_path(&label_marks);
                painter = rounded(
                    painter,
                    rect(126.0, 132.0, 28.0, 12.0),
                    3.0,
                    surface,
                    ink,
                    2.0,
                )
                .stroke_color(ink.opacity(0.45))
                .line_width(px(1.25))
                .stroke_path(&neck_marks)
                .restore();

                painter = tube(painter, &connector, ink, backdrop, 6.0);
                painter = rounded(
                    painter,
                    rect(212.0, 35.0, 16.0, 8.0),
                    3.0,
                    surface,
                    ink,
                    1.8,
                );
                painter = rounded(
                    painter,
                    rect(206.0, 42.0, 28.0, 82.0),
                    13.0,
                    surface.opacity(0.82),
                    ink,
                    2.2,
                );
                if active.get() {
                    painter = painter
                        .fill_color(ink.opacity(0.24))
                        .fill_path(&chamber_liquid, FillRule::NonZero);
                }
                painter = painter
                    .stroke_color(ink.opacity(0.42))
                    .line_width(px(1.2))
                    .stroke_path(&chamber_marks);
                if flow.with(Option::is_some) {
                    let drop = painter.save().begin_path().fill_color(ink);
                    painter = if reduce_motion() {
                        drop.global_alpha(0.9)
                            .arc(
                                px(220.0),
                                px(63.0),
                                px(4.0),
                                radians(0.0),
                                radians(std::f32::consts::TAU),
                            )
                            .fill()
                    } else {
                        drop.global_alpha(&drop_alpha)
                            .arc(
                                px(220.0),
                                &drop_y,
                                px(4.0),
                                radians(0.0),
                                radians(std::f32::consts::TAU),
                            )
                            .fill()
                    }
                    .restore();
                }
                painter = rounded(
                    painter,
                    rect(214.0, 123.0, 12.0, 8.0),
                    3.0,
                    surface,
                    ink,
                    1.8,
                );
                tube(painter, &infusion_tube, ink, backdrop, 6.0)
            })
            .w_full()
            .h_full()
            .accessible(false),
        )
}

pub(super) fn syringe(
    body_url: Prop<SharedString>,
    installed: Memo<bool>,
    fill: Memo<Option<f32>>,
    flow: Memo<Option<f32>>,
    label: Memo<SharedString>,
) -> View {
    let drawing = size(px(594.0), px(160.0));
    let visible = signal(size(px(416.0), px(160.0)));
    let syringe_tube = svg_path(SYRINGE_TUBE);
    let travel = loop_position(flow, 0.0, -32.0, Easing::Linear);
    let piston_offset = animated_value(0.0);
    let piston_x = piston_offset.add(112.0);
    let liquid_width = piston_offset.interpolate(&[0.0, 236.0], &[238.0, 2.0]);
    let first_frame = stored(true);
    // 注射器的推杆和液面共用同一位移，减少动态效果时立即定位。
    effect(move || {
        let fraction = fill.get();
        let offset = 236.0 * (1.0 - fraction.unwrap_or(1.0).clamp(0.0, 1.0));
        let first = first_frame.with(|first| std::mem::replace(first, false));
        if first || fraction.is_none() || reduce_motion() {
            piston_offset.set(offset);
        } else {
            let _ = piston_offset.timing(offset, 1000.0, Easing::Linear);
        }
    });

    view()
        .w_full()
        .max_w(px(416.0))
        .h(px(160.0))
        .on_layout(move |layout: &Bounds<Points>| visible.set(layout.size))
        .role(AccessibilityRole::Image)
        .label(label)
        .opacity(move || if installed.get() { 1.0_f32 } else { 0.4 })
        .child(
            canvas(move || {
                let ink = success();
                let surface = color(base_surface());
                let backdrop = color(theme().border).opacity(0.78);
                let painter = fit(visible.get(), drawing)
                    .translate(px(154.0), px(0.0))
                    .stroke_color(backdrop)
                    .line_width(px(7.0))
                    .stroke_path(&syringe_tube)
                    .stroke_color(ink.opacity(0.5))
                    .line_width(px(1.5))
                    .stroke_path(&syringe_tube);
                let mut painter = if flow.with(Option::is_some) {
                    painter
                        .save()
                        .stroke_color(ink)
                        .line_width(px(3.0))
                        .line_dash(&[px(4.0), px(12.0)])
                        .line_dash_offset(&travel)
                        .stroke_path(&syringe_tube)
                        .restore()
                } else {
                    painter
                };
                painter = painter
                    .begin_path()
                    .round_rect(rect(110.0, 42.0, 242.0, 62.0), px(5.0))
                    .fill_color(surface.opacity(0.82))
                    .fill();
                if fill.with(Option::is_some) {
                    painter = painter.fill_color(ink.opacity(0.38)).fill_rect(
                        &piston_x,
                        px(44.0),
                        &liquid_width,
                        px(58.0),
                    );
                }
                painter = painter.save().translate(&piston_offset, px(0.0));
                painter = rounded(
                    painter,
                    rect(-140.0, 68.0, 256.0, 10.0),
                    2.0,
                    surface.blend(ink.opacity(0.1)),
                    ink,
                    2.0,
                );
                painter = rounded(
                    painter,
                    rect(-147.0, 46.0, 12.0, 54.0),
                    3.0,
                    surface.opacity(0.82),
                    ink,
                    2.0,
                );
                painter = painter
                    .begin_path()
                    .round_rect(rect(112.0, 44.0, 7.0, 58.0), px(2.0))
                    .fill_color(ink)
                    .fill()
                    .restore();
                body_url.with(|uri| painter.draw_image(uri, rect(102.0, 30.0, 277.0, 86.0)))
            })
            .w_full()
            .h_full()
            .accessible(false),
        )
}

pub(super) fn thermometer() -> impl IntoElement {
    let outline = svg_path("M11 7 A5 5 0 0 1 21 7 V28 A10 10 0 1 1 11 28 Z");
    canvas(move || {
        let theme = theme();
        let heat = color(theme.color("warning").unwrap_or(theme.primary));
        Painter::new()
            .translate(px(0.0), px(1.0))
            .scale(1.125, 1.125)
            .line_cap(LineCap::Round)
            .line_join(LineJoin::Round)
            .stroke_color(heat)
            .line_width(px(2.2))
            .stroke_path(&outline)
            .line_width(px(3.0))
            .stroke_svg("M16 13 V33")
            .begin_path()
            .arc(
                px(16.0),
                px(35.0),
                px(5.0),
                radians(0.0),
                radians(std::f32::consts::TAU),
            )
            .fill_color(color(base_surface()).blend(heat.opacity(0.24)))
            .fill()
            .stroke()
    })
    .w(px(36.0))
    .h(px(54.0))
    .flex_none()
    .accessible(false)
}
