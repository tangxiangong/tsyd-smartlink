//! 设备日志按页读取。这里绘制有界表格，并通过记录标识和页码回传交互。

use nsh_base::{
    ButtonElement, TableHeadElement, table, table_body, table_cell, table_head, table_header,
    table_row, theme,
};
use nsh_core::{element::ImageSrc, prelude::*};

use super::{action, action_label, badge, error_notice, icon_action, muted, panel, progress_bar};

const ROW_CLASS: &str = "items-center gap-3 px-3.5 py-2.5 border-b border-border";
const TIME_WIDTH: &str = "w-[10.75rem] shrink-0";
const LEVEL_WIDTH: &str = "w-16 shrink-0";
const EVENT_WIDTH: &str = "w-48 min-w-28 shrink";
const SUMMARY_WIDTH: &str = "min-w-0 flex-1";
const ACTION_WIDTH: &str = "w-8 shrink-0 items-center";

/// 一条设备日志的显示字段。
#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct DeviceLogRow {
    /// 与读取顺序无关的稳定标识。
    pub id: SharedString,
    /// 已格式化的日期和时间。
    pub timestamp: SharedString,
    /// 原始日志级别，用来选择对应的状态颜色。
    pub level: SharedString,
    /// 本地化的级别名称。
    pub level_label: SharedString,
    /// 事件标题。
    pub event: SharedString,
    /// 日志来源模块。
    pub module: SharedString,
    /// 事件摘要。
    pub summary: SharedString,
}

/// 日志表格标题、列名及详情动作的名称。
#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct DeviceLogColumns {
    /// 屏幕阅读器读出的表名。
    pub title: SharedString,
    /// 时间列。
    pub timestamp: SharedString,
    /// 级别列。
    pub level: SharedString,
    /// 事件列。
    pub event: SharedString,
    /// 摘要列。
    pub summary: SharedString,
    /// 打开某一条记录详情的按钮名称。
    pub detail: SharedString,
}

/// 一个页码或省略标记。
#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct DeviceLogPage {
    /// 省略标记也拥有独立的键。
    pub key: SharedString,
    /// 点击时请求的页码。
    pub number: Option<u32>,
    /// 屏幕阅读器读出的页码。
    pub label: Option<SharedString>,
}

/// 设备分页查询的当前状态。
#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct DeviceLogPagination {
    /// 已显示的页码。
    pub current: u32,
    /// 页码区域的名字。
    pub label: SharedString,
    /// 当前页码和总页数文案。
    pub status: SharedString,
    /// 上一页按钮名称。
    pub previous_label: SharedString,
    /// 下一页按钮名称。
    pub next_label: SharedString,
    /// 是否允许请求上一页。
    pub can_previous: bool,
    /// 是否允许请求下一页。
    pub can_next: bool,
    /// 查询仍在运行或此时不可切换记录。
    pub locked: bool,
    /// 当前显示的页码或省略标记。
    pub pages: Vec<DeviceLogPage>,
}

/// 当前一页日志及读取反馈。
#[derive(Clone, Copy, Debug, PartialEq, Props)]
pub struct NativeLogTableProps {
    /// 可见记录，由会话分页控制器提供。
    pub rows: Prop<Vec<DeviceLogRow>>,
    /// 表格及列名。
    pub columns: Prop<DeviceLogColumns>,
    /// 详情按钮的共享素材。
    #[prop(default = ImageSrc::from(""))]
    pub detail_icon: Prop<ImageSrc>,
    /// 无结果提示旁的共享图标。
    #[prop(default = ImageSrc::from(""))]
    pub empty_icon: Prop<ImageSrc>,
    /// 已匹配或当前页的记录数文案。
    pub count: Prop<SharedString>,
    /// 后台仍在计算总页数时的提示。
    pub counting: Prop<Option<SharedString>>,
    /// 等待设备返回当前页时的提示。
    pub loading: Prop<Option<SharedString>>,
    /// 查询失败时的错误说明。
    pub error: Prop<SharedString>,
    /// 查询完成且无结果时的文案。
    pub empty_label: Prop<SharedString>,
    /// 页码、状态及可用动作。
    pub pagination: Prop<DeviceLogPagination>,
    /// 统计工具条上的刷新和导出操作。
    pub children: Prop<Children>,
}

/// 原生表格发出的页面操作。
#[derive(Clone, Debug, PartialEq, Event)]
pub enum NativeLogTableEvent {
    /// 为当前记录打开详情。
    #[args(id)]
    OpenRecord(SharedString),
    /// 读取指定页码。
    #[args(page)]
    Page(u32),
}

/// 绘制日志表格、读取反馈和分页。
#[component]
pub fn NativeLogTable(
    props: NativeLogTableProps,
    cx: Scope<NativeLogTableEvent>,
) -> impl IntoElement {
    // 工具条、表格与分页同属一张表，共用一个面板，用分隔线区分。
    panel()
        .overflow_hidden()
        .child(
            view()
                .flex_row()
                .flex_wrap()
                .items_center()
                .justify_between()
                .gap_3()
                .min_h(px(48.0))
                .px(px(14.0))
                .py_2()
                .border_b_1()
                .border_color(move || theme().border)
                .child(
                    muted(props.count)
                        .text_xs()
                        .font_weight(FontWeight::SEMIBOLD),
                )
                .child(
                    view()
                        .flex_row()
                        .flex_wrap()
                        .items_center()
                        .gap_2()
                        .child(props.children),
                ),
        )
        .child(when(
            move || props.error.with(|message| !message.is_empty()),
            move || view().p_3().child(error_notice(props.error)),
        ))
        .child(when(
            move || props.loading.with(Option::is_some),
            move || {
                view()
                    .px(px(14.0))
                    .py_3()
                    .border_b_1()
                    .border_color(move || theme().border)
                    .bg(move || info_color().opacity(0.06))
                    .child(progress_bar(
                        move || props.loading.get().unwrap_or_default(),
                        || None,
                    ))
            },
        ))
        .child(when(
            move || props.loading.with(Option::is_none) && props.counting.with(Option::is_some),
            move || {
                view()
                    .px(px(14.0))
                    .py_2()
                    .border_b_1()
                    .border_color(move || theme().border)
                    .bg(move || theme().primary.opacity(0.06))
                    .child(
                        text(move || props.counting.get().unwrap_or_default())
                            .text_xs()
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(move || theme().primary),
                    )
            },
        ))
        .child(
            when(
                move || props.rows.with(Vec::is_empty),
                move || {
                    view()
                        .min_h(px(288.0))
                        .items_center()
                        .justify_center()
                        .p_4()
                        .label(move || props.columns.with(|columns| columns.title.clone()))
                        .child(when(
                            move || {
                                props.loading.with(Option::is_none)
                                    && props.error.with(|message| message.is_empty())
                            },
                            move || {
                                view()
                                    .items_center()
                                    .gap_3()
                                    .child(
                                        view()
                                            .w_12()
                                            .h_12()
                                            .rounded_full()
                                            .items_center()
                                            .justify_center()
                                            .bg(move || theme().muted)
                                            .child(
                                                image(props.empty_icon)
                                                    .w_6()
                                                    .h_6()
                                                    .tint_color(move || theme().muted_foreground)
                                                    .accessible(false),
                                            ),
                                    )
                                    .child(muted(props.empty_label))
                            },
                        ))
                },
            )
            .otherwise(move || view().min_h(px(304.0)).child(records(props, cx))),
        )
        .child(pager(props.pagination, cx))
}

fn column_title(width: &'static str, label: impl IntoReactive<SharedString>) -> TableHeadElement {
    table_head()
        .app_class(width)
        .child(muted(label).text_xs().font_weight(FontWeight::SEMIBOLD))
}

fn records(props: NativeLogTableProps, cx: Scope<NativeLogTableEvent>) -> impl IntoElement {
    table()
        .accessibility_label(move || Some(props.columns.with(|columns| columns.title.clone())))
        .child(
            table_header().child(
                table_row()
                    .app_class(ROW_CLASS)
                    .bg(move || theme().muted)
                    .child(column_title(TIME_WIDTH, move || {
                        props.columns.with(|columns| columns.timestamp.clone())
                    }))
                    .child(column_title(LEVEL_WIDTH, move || {
                        props.columns.with(|columns| columns.level.clone())
                    }))
                    .child(column_title(EVENT_WIDTH, move || {
                        props.columns.with(|columns| columns.event.clone())
                    }))
                    .child(column_title(SUMMARY_WIDTH, move || {
                        props.columns.with(|columns| columns.summary.clone())
                    }))
                    .child(table_head().app_class(ACTION_WIDTH)),
            ),
        )
        .child(table_body().child(each(
            props.rows,
            |row| row.id.clone(),
            move |row, index| {
                table_row()
                    .app_class(ROW_CLASS)
                    .min_h(px(44.0))
                    .bg(move || {
                        if index.get() % 2 == 1 {
                            theme().muted.opacity(0.45)
                        } else {
                            theme().card
                        }
                    })
                    .hover(|style| style.bg(move || theme().primary.opacity(0.06)))
                    .transition_colors()
                    .child(
                        table_cell().app_class(TIME_WIDTH).child(
                            muted(move || row.with(|entry| entry.timestamp.clone()))
                                .font_weight(FontWeight::SEMIBOLD)
                                .app_class("tabular-nums"),
                        ),
                    )
                    .child(table_cell().app_class(LEVEL_WIDTH).child(badge(
                        move || row.with(|entry| entry.level_label.clone()),
                        move || row.with(|entry| severity_color(&entry.level)),
                    )))
                    .child(
                        table_cell().app_class(EVENT_WIDTH).child(
                            view()
                                .min_w(px(0.0))
                                .gap(px(2.0))
                                .child(
                                    text(move || row.with(|entry| entry.event.clone()))
                                        .text_sm()
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .number_of_lines(1)
                                        .text_color(move || theme().foreground),
                                )
                                .child(
                                    muted(move || row.with(|entry| entry.module.clone()))
                                        .text_xs()
                                        .number_of_lines(1),
                                ),
                        ),
                    )
                    .child(
                        table_cell().app_class(SUMMARY_WIDTH).child(
                            text(move || row.with(|entry| entry.summary.clone()))
                                .text_sm()
                                .text_color(move || theme().foreground),
                        ),
                    )
                    .child(table_cell().app_class(ACTION_WIDTH).child(icon_action(
                        move || props.columns.with(|columns| columns.detail.clone()),
                        props.detail_icon,
                        move || {
                            cx.emit(NativeLogTableEvent::OpenRecord(
                                row.with(|entry| entry.id.clone()),
                            ))
                        },
                    )))
            },
        )))
}

fn pager(pagination: Prop<DeviceLogPagination>, cx: Scope<NativeLogTableEvent>) -> View {
    view()
        .border_t_1()
        .border_color(move || theme().border)
        .flex_row()
        .flex_wrap()
        .items_center()
        .justify_between()
        .gap_2()
        .px_3()
        .py(px(10.0))
        .role(AccessibilityRole::Navigation)
        .label(move || pagination.with(|state| state.label.clone()))
        .child(muted(move || pagination.with(|state| state.status.clone())).text_xs().font_weight(FontWeight::SEMIBOLD))
        .child(
            view()
                .app_class("flex-row items-center gap-0.5 rounded-(--radius) border border-border bg-muted p-0.5")
                .child(page_button()
                    .disabled(move || pagination.with(|state| !state.can_previous))
                    .accessibility_label(move || Some(pagination.with(|state| state.previous_label.clone())))
                    .on_press(move |_: &()| {
                        let page = pagination.with(|state| state.current.saturating_sub(1));
                        cx.emit(NativeLogTableEvent::Page(page));
                    })
                    .child(action_label("‹", move || theme().foreground)))
                .child(each(
                    move || pagination.with(|state| state.pages.clone()),
                    |page| page.key.clone(),
                    move |item, _| {
                        when(move || item.with(|page| page.number.is_some()), move || {
                            let selected = move || {
                                let number = item.with(|page| page.number);
                                pagination.with(|state| number == Some(state.current))
                            };
                            page_button()
                                .bg(move || if selected() { theme().card } else { theme().muted })
                                .border_color(move || if selected() { theme().border } else { theme().muted })
                                .selected(selected)
                                .disabled(move || pagination.with(|state| state.locked))
                                .accessibility_label(move || item.with(|page| page.label.clone()))
                                .on_press(move |_: &()| {
                                    if let Some(page) = item.with(|next| next.number) {
                                        cx.emit(NativeLogTableEvent::Page(page));
                                    }
                                })
                                .child(action_label(
                                    move || item.with(|page| page.number.map_or_else(SharedString::default, |number| number.to_string().into())),
                                    move || if selected() { theme().primary } else { theme().foreground },
                                ))
                        }).otherwise(|| view().w_8().items_center().justify_center().child(muted("…")).accessible(false))
                    },
                ))
                .child(page_button()
                    .disabled(move || pagination.with(|state| !state.can_next))
                    .accessibility_label(move || Some(pagination.with(|state| state.next_label.clone())))
                    .on_press(move |_: &()| {
                        let page = pagination.with(|state| state.current.saturating_add(1));
                        cx.emit(NativeLogTableEvent::Page(page));
                    })
                    .child(action_label("›", move || theme().foreground))),
        )
}

fn page_button() -> ButtonElement {
    action()
        .w_9()
        .px_0()
        .border_color(move || theme().muted)
        .bg(move || theme().muted)
        .hover(|style| style.bg(move || theme().card))
}

fn info_color() -> AdaptiveColor {
    theme().color("info").unwrap_or_else(|| theme().primary)
}

fn severity_color(level: &str) -> AdaptiveColor {
    match level {
        "ERROR" => theme().destructive,
        "WARN" => theme()
            .color("warning")
            .unwrap_or_else(|| theme().foreground),
        "INFO" => info_color(),
        _ => theme().muted_foreground,
    }
}
