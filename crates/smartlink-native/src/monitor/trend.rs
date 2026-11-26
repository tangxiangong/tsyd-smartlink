//! 监护曲线在 Rust 中按真实采样绘制。实际值遇到断点时结束当前线段。

use nsh_base::{
    plot::{
        AxisPlacement, Curve, PlotAccessibilityValue, Scale, TickFormat, grid, line, plot,
        plot_axis,
    },
    theme,
};
use nsh_core::{
    PointerEvents, PropertyValue, StyleKey,
    element::{RowAccessor, Rows, Style},
    prelude::*,
};

use super::copy;

/// CPR 的四类监护曲线。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PropEnum)]
pub enum TrendKind {
    /// 按压深度。
    Depth,
    /// 按压频率。
    Rate,
    /// 潮气量。
    TidalVolume,
    /// 呼气末二氧化碳。
    Etco2,
}

impl TrendKind {
    fn values(self, point: &TrendPoint) -> (Option<f64>, Option<f64>) {
        match self {
            Self::Depth => (point.depth, point.target_depth),
            Self::Rate => (point.rate, point.target_rate),
            Self::TidalVolume => (point.tidal_volume, point.target_tidal_volume),
            Self::Etco2 => (point.etco2, None),
        }
    }

    fn token(self) -> &'static str {
        match self {
            Self::Depth => "chart-1",
            Self::Rate => "chart-2",
            Self::TidalVolume => "chart-3",
            Self::Etco2 => "chart-4",
        }
    }
}

/// 曲线标题与交互提示文案。
#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct TrendLabels {
    /// 曲线区域标题。
    pub title: SharedString,
    /// 暂无数据徽标。
    pub none: SharedString,
    /// 设备尚未提供采样。
    pub empty: SharedString,
    /// 已收到采样，但当前指标没有有效读数。
    pub no_readings: SharedString,
    /// 实际读数的名称。
    pub reading: SharedString,
    /// 目标值的名称。
    pub target: SharedString,
}

/// 一类曲线的显示信息。
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct TrendSeries {
    /// 决定读取哪一组采样和目标值。
    pub kind: TrendKind,
    /// 指标名称。
    pub label: SharedString,
    /// 指标单位。
    pub unit: SharedString,
    /// 读屏名称。
    pub accessibility_label: SharedString,
}

/// 同一时间点的实际值和目标。设备未提供数据时字段为空。
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct TrendPoint {
    /// 设备会话提供的时间标签。
    pub minute: SharedString,
    /// 实际按压深度。
    pub depth: Option<f64>,
    /// 实际按压频率。
    pub rate: Option<f64>,
    /// 实际潮气量。
    pub tidal_volume: Option<f64>,
    /// 呼气末二氧化碳。
    pub etco2: Option<f64>,
    /// 目标按压深度。
    pub target_depth: Option<f64>,
    /// 目标按压频率。
    pub target_rate: Option<f64>,
    /// 目标潮气量。
    pub target_tidal_volume: Option<f64>,
}

#[derive(Clone, Debug, PartialEq)]
struct Segment {
    start: usize,
    rows: Rows,
}

fn available(value: Option<f64>) -> Option<f64> {
    value.filter(|value| value.is_finite())
}

fn segments(points: &[TrendPoint], kind: TrendKind) -> Vec<Segment> {
    points
        .split(|point| available(kind.values(point).0).is_none())
        .scan(0, |start, run| {
            let offset = *start;
            *start += run.len() + 1;
            Some((offset, run))
        })
        .filter(|(_, run)| !run.is_empty())
        .map(|(start, run)| {
            let rows = Rows::from_columns(
                run.len(),
                [
                    (
                        "index".into(),
                        (start..start + run.len())
                            .map(|index| index as f64)
                            .collect(),
                    ),
                    (
                        "value".into(),
                        run.iter()
                            .map(|point| kind.values(point).0.unwrap_or(f64::NAN))
                            .collect(),
                    ),
                ],
            );
            Segment { start, rows }
        })
        .collect()
}

fn display(value: Option<f64>) -> String {
    available(value).map_or_else(
        || "--".to_owned(),
        |value| {
            let formatted = format!("{value:.1}");
            formatted
                .strip_suffix(".0")
                .unwrap_or(&formatted)
                .to_owned()
        },
    )
}

fn tick_indexes(count: usize, width: f32) -> Vec<f64> {
    if count <= 1 {
        return (0..count).map(|index| index as f64).collect();
    }
    let last = count - 1;
    let slots = (width / 76.0).floor().max(2.0) as usize;
    let step = last.div_ceil(slots - 1).max(1);
    (0..last)
        .step_by(step)
        .chain(std::iter::once(last))
        .map(|index| index as f64)
        .collect()
}

fn chart_grid_color() -> AdaptiveColor {
    let theme = theme();
    theme.color("chart-grid").unwrap_or(theme.border)
}

fn chart_surface() -> AdaptiveColor {
    theme().muted
}

fn dash(mark: f32, gap: f32) -> Style {
    Style::default().with(
        StyleKey::StrokeDasharray,
        PropertyValue::Dashes(Some(vec![px(mark), px(gap)].into())),
    )
}

fn y_axis(ticks: Memo<Vec<f64>>, right: bool) -> impl IntoElement {
    plot_axis()
        .placement(if right {
            AxisPlacement::Right
        } else {
            AxisPlacement::Left
        })
        .tick_values(move || Some(ticks.get()))
        .format(Some(TickFormat::from_fn(|value, _| {
            display(Some(value)).into()
        })))
        .label_class(Some(if right {
            "text-xs font-medium text-muted-foreground pl-1".into()
        } else {
            "text-xs font-medium text-muted-foreground pr-1".into()
        }))
        .line_class(Some("w-px bg-border".into()))
        .tick_class(Some("w-1.5 h-px bg-border".into()))
}

pub(super) fn chart(
    points: Prop<Vec<TrendPoint>>,
    series: ReadSignal<TrendSeries>,
    labels: Prop<TrendLabels>,
    narrow: Memo<bool>,
) -> View {
    let hover = signal(None::<usize>);
    let width = signal(420.0_f32);
    let kind = computed(move || series.with(|series| series.kind));
    let samples = computed(move || points.with(|values| segments(values, kind.get())));
    let has_readings = computed(move || !samples.with(Vec::is_empty));
    let has_targets = computed(move || {
        points.with(|values| {
            let kind = kind.get();
            values
                .iter()
                .any(|point| available(kind.values(point).1).is_some())
        })
    });
    let x_ticks = computed(move || points.with(|points| tick_indexes(points.len(), width.get())));
    let y_ticks = computed(move || {
        points.with(|points| {
            let kind = kind.get();
            let values = points.iter().flat_map(|point| {
                let (actual, target) = kind.values(point);
                [available(actual), available(target)].into_iter().flatten()
            });
            let (low, high) = values
                .fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), value| {
                    (low.min(value), high.max(value))
                });
            let round = |value: f64| (value * 1000.0).round() / 1000.0;
            if !low.is_finite() || !high.is_finite() {
                Vec::new()
            } else if round(low) == round(high) {
                vec![round(low)]
            } else {
                vec![round(low), round(high)]
            }
        })
    });
    let stroke = move || {
        let theme = theme();
        theme.color(kind.get().token()).unwrap_or(theme.primary)
    };
    let hover_text = move || -> SharedString {
        points.with(|points| {
            let Some(point) = hover.get().and_then(|index| points.get(index)) else {
                return if has_readings.get() {
                    SharedString::default()
                } else {
                    labels.with(|labels| labels.no_readings.clone())
                };
            };
            let (actual, target) = kind.get().values(point);
            series.with(|series| {
                labels.with(|labels| {
                    let mut text = format!(
                        "{}\n{} · {} {}",
                        point.minute,
                        labels.reading,
                        display(actual),
                        series.unit,
                    );
                    if has_targets.get() {
                        text.push_str(&format!(
                            "\n{} · {} {}",
                            labels.target,
                            display(target),
                            series.unit
                        ));
                    }
                    text.into()
                })
            })
        })
    };

    let graph = plot()
        .data(move || {
            points.with(|values| {
                let kind = kind.get();
                Rows::from_columns(
                    values.len(),
                    [
                        (
                            "index".into(),
                            (0..values.len()).map(|index| index as f64).collect(),
                        ),
                        (
                            "target".into(),
                            values
                                .iter()
                                .map(|point| available(kind.values(point).1).unwrap_or(f64::NAN))
                                .collect(),
                        ),
                    ],
                )
            })
        })
        .x(Some(RowAccessor::key("index")))
        .x_scale(move || {
            Some(Scale::Linear {
                domain: Some(points.with(|points| {
                    if points.len() <= 1 {
                        [-0.5, 0.5]
                    } else {
                        [0.0, (points.len() - 1) as f64]
                    }
                })),
                reverse: false,
            })
        })
        .y_scale(move || {
            Some(Scale::Linear {
                domain: Some(y_ticks.with(|ticks| {
                    let Some(low) = ticks.first().copied() else {
                        return [0.0, 1.0];
                    };
                    let high = ticks.last().copied().unwrap_or(low);
                    let padding = (high - low).max(high.abs() * 0.04).max(1.0) * 0.2;
                    [low - padding, high + padding]
                })),
                reverse: false,
            })
        })
        .flex_1()
        .focus_visible(|style| style.outline(px(1.0)).outline_color(move || theme().ring))
        .accessibility_label(move || Some(series.with(|series| series.accessibility_label.clone())))
        .accessibility_value(move || {
            Some(PlotAccessibilityValue {
                text: Some(hover_text()),
                ..Default::default()
            })
        })
        .cross_line_class(move || has_readings.get().then(|| "w-px bg-primary".into()))
        .on_hover_change(move |index: &Option<u32>| hover.set(index.map(|index| index as usize)))
        // 没有有效实际值时保留原有空态。仍可通过读屏逐条读取时刻与目标值。
        .child(when(has_readings, move || {
            [
                grid()
                    .x(move || Some(x_ticks.get()))
                    .stroke_color(chart_grid_color)
                    .into_element(),
                grid()
                    .y(move || Some(y_ticks.get()))
                    .stroke_color(chart_grid_color)
                    .inline_style(dash(4.0, 6.0))
                    .into_element(),
                line()
                    .y(Some(RowAccessor::key("target")))
                    .curve(Curve::Linear)
                    .stroke_color(move || theme().muted_foreground)
                    .stroke_width(px(1.5))
                    .inline_style(dash(7.0, 7.0))
                    .into_element(),
                each(
                    samples,
                    |segment| segment.start,
                    move |segment, _| {
                        line()
                            .data(move || Some(segment.with(|segment| segment.rows.clone())))
                            .x(Some(RowAccessor::key("index")))
                            .y(Some(RowAccessor::key("value")))
                            .curve(Curve::Linear)
                            .dot(true)
                            .dot_style(move |dot| {
                                dot.w(px(7.0))
                                    .h(px(7.0))
                                    .rounded_full()
                                    .border_2()
                                    .border_color(stroke)
                                    .bg(chart_surface)
                            })
                            .stroke_color(stroke)
                            .stroke_width(px(3.0))
                    },
                ),
                y_axis(y_ticks, false).into_element(),
                y_axis(y_ticks, true).into_element(),
                plot_axis()
                    .placement(AxisPlacement::Bottom)
                    .tick_values(move || Some(x_ticks.get()))
                    .format(Some(TickFormat::from_fn(move |index, _| {
                        points.with(|points| {
                            points
                                .get(index as usize)
                                .map(|point| point.minute.clone())
                                .unwrap_or_default()
                        })
                    })))
                    .label_class(Some(
                        "text-xs font-medium text-muted-foreground pt-1".into(),
                    ))
                    .line_class(Some("h-px bg-border".into()))
                    .tick_class(Some("h-1 w-px bg-border".into()))
                    .into_element(),
            ]
        }))
        // 鼠标和方向键共用图内读数提示，焦点切换时保持画布位置不变。
        .child(when(
            move || has_readings.get() && hover.get().is_some(),
            move || {
                crate::ui::floating_surface(
                    view()
                        .absolute()
                        .top(px(4.0))
                        .right(px(4.0))
                        .pointer_events(PointerEvents::None)
                        .accessibility_elements_hidden(true)
                        .rounded(move || theme().radius)
                        .border_1()
                        .border_color(move || theme().border)
                        .shadow_sm()
                        .p_2(),
                    || theme().popover,
                )
                .child(copy(hover_text).text_xs())
            },
        ));

    view()
        .min_w(px(0.0))
        .gap_2()
        .style_with(move |style| {
            if narrow.get() {
                style.flex_col().items_stretch()
            } else {
                style.flex_row().items_center()
            }
        })
        .child(
            text(move || series.with(|series| series.label.clone()))
                .w(move || {
                    if narrow.get() {
                        relative(1.0)
                    } else {
                        px(77.0).into()
                    }
                })
                .flex_none()
                .truncate()
                .text_sm()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(move || theme().foreground),
        )
        .child(
            view()
                .relative()
                .min_w(px(0.0))
                .h(px(96.0))
                .style_with(move |style| {
                    if narrow.get() {
                        style.w_full().flex_none()
                    } else {
                        style.flex_1()
                    }
                })
                .app_class("rounded-(--radius-field)")
                .border_1()
                .border_color(move || theme().border)
                .bg(chart_surface)
                .child(
                    view()
                        .flex_1()
                        .pt(px(6.0))
                        .pb(px(22.0))
                        .px(px(42.0))
                        .on_layout(move |bounds: &Bounds<Points>| width.set(bounds.size.width.0))
                        .child(graph),
                )
                .child(when(
                    move || !has_readings.get(),
                    move || {
                        view()
                            .absolute()
                            .top(px(0.0))
                            .left(px(0.0))
                            .size_full()
                            .items_center()
                            .justify_center()
                            .pointer_events(PointerEvents::None)
                            .accessibility_elements_hidden(true)
                            .child(
                                copy(move || labels.with(|labels| labels.no_readings.clone()))
                                    .font_weight(FontWeight::SEMIBOLD),
                            )
                    },
                )),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn actual_readings_break_at_missing_and_nonfinite_samples() {
        let point = |depth| TrendPoint {
            minute: SharedString::default(),
            depth,
            rate: None,
            tidal_volume: None,
            etco2: None,
            target_depth: Some(40.0),
            target_rate: None,
            target_tidal_volume: None,
        };
        let samples = [
            point(None),
            point(Some(0.0)),
            point(Some(2.0)),
            point(None),
            point(Some(f64::NAN)),
            point(Some(5.0)),
        ];
        let segments = segments(&samples, TrendKind::Depth);

        assert_eq!(
            segments
                .iter()
                .map(|run| (
                    run.start,
                    run.rows.column("index"),
                    run.rows.column("value"),
                ))
                .collect::<Vec<_>>(),
            vec![
                (1, Some(&[1.0, 2.0][..]), Some(&[0.0, 2.0][..])),
                (5, Some(&[5.0][..]), Some(&[5.0][..])),
            ],
        );
    }
}
