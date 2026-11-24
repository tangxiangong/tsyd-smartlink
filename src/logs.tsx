import { Text, View, computed, effect, signal, windowSize, type JSX } from "nsh";
import { NativeLogExportStatus, NativeLogStorage, NativeLogTable } from "tsyd-smartlink/native";
import recordIcon from "../shared/assets/icons/clipboard-list.svg";
import closeIcon from "../shared/assets/icons/close.svg";
import exportIcon from "../shared/assets/icons/file-down.svg";
import refreshIcon from "../shared/assets/icons/refresh.svg";
import searchIcon from "../shared/assets/icons/search.svg";
import { describeCprLog, logModuleLabel, SUPPORTED_CPR_LOG_CODES } from "./lib/cpr-log-i18n";
import { INFUSION_STORED_ACTION_NAMES, SUPPORTED_INFUSION_STORED_LOG_CODES, infusionAlarmName } from "./lib/infusion-protocol";
import { formatLogTimestamp } from "./lib/historical-logs";
import { resolveLocalizedText, type I18nKey } from "./lib/i18n";
import { buildStorageUsage, formatBytes, USAGE_WATERMARK_RATIO } from "./lib/log-storage";
import { paginationItems } from "./lib/log-view";
import type { LogExportFormat } from "./lib/commands";
import type { HistoryFilters, LogLevel, MachineLog } from "./lib/types";
import type { Preferences } from "./preferences";
import { continuousCornerStyle, isIos } from "./ui/appearance";
import { Action, Choice, CompactDialog, Copy, DateChoice, EmptyState, InfoLine, Modal, Notice, Spinner, mobile, Tap } from "./ui/controls";
import { AppIcon } from "./ui/AppIcon";
import { historyPageSize, type LogController } from "./log-controller";

const formats = ["csv", "txt", "xlsx"] as const;
const levels: { level: LogLevel; label: I18nKey }[] = [
  { level: "INFO", label: "logs.levelInfo" },
  { level: "WARN", label: "logs.levelWarn" },
  { level: "ERROR", label: "logs.levelError" },
  { level: "DEBUG", label: "logs.levelDebug" },
];

function levelLabel(level: LogLevel): I18nKey {
  return levels.find(item => item.level === level)?.label ?? "logs.levelInfo";
}

export function LogView(props: {
  controller: LogController; preferences: Preferences; profileId: number; connected: boolean; active: boolean;
}) {
  const logs = props.controller;
  const { t, locale } = props.preferences;
  const showFilters = signal(false);
  const selectFormat = signal(false);
  const detail = signal<MachineLog | null>(null);
  const locked = () => !props.active || logs.export.locked() || !props.connected;
  // 保留筛选展开状态。切走设备或页签时收起只属于当前记录的对话框。
  effect(() => {
    if (!props.active) {
      selectFormat.set(false);
      detail.set(null);
    }
  });
  const infusion = props.profileId === 2;
  const syringe = props.profileId === 3;
  const page = logs.page;
  // 对应旧版桌面三列布局，宽窗口时每个筛选项占六等份之一；手机端两列，事件独占一行。
  const filterWidth = (wide = false) => mobile ? wide ? "100%" : "50%" : windowSize().width >= 1280 ? "16.666%" : "33.333%";
  const activeFilterCount = () => {
    const filters = logs.filters();
    return [filters.startDate, filters.endDate, filters.level !== "all",
      filters.moduleId !== undefined, filters.eventCode !== undefined].filter(Boolean).length;
  };
  const rows = computed(() => logs.logs().map(entry => ({
    id: entry.id,
    timestamp: formatLogTimestamp(entry),
    level: entry.level,
    levelLabel: t(levelLabel(entry.level)),
    event: entry.event,
    module: entry.module,
    summary: entry.summary,
  })));
  const countLabel = () => {
    const count = logs.count();
    const length = logs.logs().length;
    if (count === null) return t("logs.remotePageRecordCount", { page: page(), count: length });
    if (count === 0 || length === 0) return t("logs.recordCount", { count });
    const offset = (page() - 1) * historyPageSize;
    return t("logs.pageRecordCount", { start: offset + 1, end: offset + length, total: count });
  };
  const pagination = () => {
    const pages = logs.pages();
    const current = page();
    const busy = locked() || logs.loading() || logs.counting();
    const status = pages === null
      ? t("logs.pageStatusCounting", { page: current }) : t("logs.pageStatus", { page: current, total: pages });
    return {
      current,
      label: t("logs.pagination"),
      status,
      previousLabel: t("logs.previousPage"),
      nextLabel: t("logs.nextPage"),
      canPrevious: !busy && current > 1,
      canNext: !busy && logs.nextCursor() !== null && current < (pages ?? Infinity),
      locked: busy,
      pages: (pages === null ? [current] : paginationItems(current, pages)).map(item => ({
        key: String(item),
        number: typeof item === "number" ? item : null,
        label: typeof item === "number" ? t("logs.pageNumber", { page: item }) : null,
      })),
    };
  };
  const updateFilters = (filter: Partial<HistoryFilters>) => {
    if (!locked()) logs.filters.update(value => ({ ...value, ...filter }));
  };
  const selectModule = (value: string) => {
    const moduleId = value ? Number(value) : undefined;
    const currentEvent = logs.filters().eventCode;
    const eventCode = moduleId === undefined || currentEvent === undefined || (currentEvent >> 8) === moduleId
      ? currentEvent : undefined;
    updateFilters({ moduleId, eventCode });
  };
  const moduleName = (id: number) => infusion
    ? [t("logs.module.infusionOperation"), t("logs.module.infusionAlarm")][id - 1] ?? t("logs.storageUnclassified")
    : logModuleLabel(id, locale());
  const eventList = () => {
    const { moduleId } = logs.filters();
    const codes = infusion ? SUPPORTED_INFUSION_STORED_LOG_CODES : SUPPORTED_CPR_LOG_CODES;
    return [{ value: "", title: t("logs.allEvents") }, ...codes
      .filter(code => moduleId === undefined || (code >> 8) === moduleId)
      .map(code => ({
        value: String(code),
        title: infusion ? (code >> 8) === 1 ? INFUSION_STORED_ACTION_NAMES[code & 0xff] : infusionAlarmName(code & 0xff)
          : describeCprLog(code, 0, 0, locale()).event,
      }))];
  };

  return <View class="gap-5" accessibilityLabel={t("logs.title")}>
    <If when={!mobile}><Text class="text-xs font-medium text-primary" role="header">{t("logs.title")}</Text></If>
    <LogStorage controller={logs} preferences={props.preferences} moduleName={moduleName} connected={props.connected} syringe={syringe} />
    <If when={!syringe}>
      <View class={`shrink-0 gap-3 rounded-(--radius-card) ${isIos ? "" : "border border-border"} bg-card p-4`}
        style={continuousCornerStyle} accessibilityLabel={t("logs.filters")}>
        <View class={`min-h-8 flex-row items-center justify-between gap-3 ${showFilters() ? "border-b border-border pb-3" : ""}`}>
          <Tap class="min-w-0 flex-1 flex-row items-center gap-2.5 rounded-(--radius) py-0.5 hover:bg-muted/50 "
            accessibilityLabel={t("logs.filters")} expanded={showFilters()} onPress={() => showFilters.update(value => !value)}>
            <View class="size-8 shrink-0 items-center justify-center rounded-(--radius-card) bg-primary/10" style={continuousCornerStyle}>
              <AppIcon name="sliders" size={16} tone="primary" />
            </View>
            <Text class="text-sm font-semibold text-foreground">{t("logs.filters")}</Text>
            <If when={activeFilterCount() > 0}>
              <Text class="rounded-full bg-primary px-2 py-0.5 text-xs font-semibold tabular-nums text-primary-foreground">
                {t("logs.activeFilterCount", { count: activeFilterCount() })}
              </Text>
            </If>
            <View class="flex-1" />
            <View class="px-1 transition-transform duration-150 motion-reduce:transition-none"
              style={{ transform: [{ rotate: showFilters() ? "90deg" : "270deg" }] }} accessible={false}>
              <AppIcon name="chevron-left" size={14} tone="muted" />
            </View>
          </Tap>
          <Action label={t("logs.clearFilters")} icon="refresh" variant="quiet"
            disabled={locked() || activeFilterCount() === 0} onPress={logs.clearFilters} />
        </View>
        <If when={showFilters()}>
          <View class="flex-row flex-wrap items-end gap-y-3">
            <View class="shrink-0 pr-3" style={{ width: filterWidth() }}><DateChoice label={t("logs.startDate")} ariaLabel={t("logs.startDateAria")}
              value={logs.filters().startDate} after={logs.filters().endDate || undefined}
              previousMonthLabel={t("datePicker.previousMonth")} nextMonthLabel={t("datePicker.nextMonth")}
              emptyLabel={t("logs.dateAny")} clearLabel={t("logs.clearDate")} applyLabel={t("logs.applyDate")} cancelLabel={t("common.cancel")}
              onChange={value => updateFilters({ startDate: value })} disabled={locked()} /></View>
            <View class="shrink-0 pr-3" style={{ width: filterWidth() }}><DateChoice label={t("logs.endDate")} ariaLabel={t("logs.endDateAria")}
              value={logs.filters().endDate} before={logs.filters().startDate || undefined}
              previousMonthLabel={t("datePicker.previousMonth")} nextMonthLabel={t("datePicker.nextMonth")}
              emptyLabel={t("logs.dateAny")} clearLabel={t("logs.clearDate")} applyLabel={t("logs.applyDate")} cancelLabel={t("common.cancel")}
              onChange={value => updateFilters({ endDate: value })} disabled={locked()} /></View>
            <View class="shrink-0 pr-3" style={{ width: filterWidth() }}><Choice compact label={t("logs.level")} value={logs.filters().level} disabled={locked()}
              items={[{ value: "all", title: t("logs.allLevels") }, ...levels.map(entry => ({ value: entry.level, title: t(entry.label) }))]}
              onChange={level => updateFilters({ level })} /></View>
            <View class="shrink-0 pr-3" style={{ width: filterWidth() }}><Choice label={t("logs.module")} value={String(logs.filters().moduleId ?? "")} disabled={locked()}
              items={[{ value: "", title: t("logs.allModules") }, ...Array.from({ length: infusion ? 2 : 7 }, (_, index) =>
                ({ value: String(index + 1), title: moduleName(index + 1) }))]}
              onChange={selectModule} /></View>
            <View class="shrink-0 pr-3" style={{ width: filterWidth(true) }}><Choice label={t("logs.event")} value={String(logs.filters().eventCode ?? "")} disabled={locked()}
              items={eventList()} onChange={value => updateFilters({ eventCode: value ? Number(value) : undefined })} /></View>
          </View>
        </If>
      </View>
    </If>
    <If when={!mobile}><NativeLogTable rows={rows()}
      columns={{ title: t("logs.eventList"), timestamp: t("logs.time"), level: t("logs.level"),
        event: t("logs.record"), summary: t("logs.summary"), detail: t("logs.record") }}
      detailIcon={recordIcon} emptyIcon={searchIcon}
      count={countLabel()}
      counting={logs.counting() ? t("logs.countingFilteredPages") : null}
      loading={logs.loading() ? t("logs.historyPageQuerying", { page: logs.requestedPage() }) : null}
      error={logs.queryError()}
      emptyLabel={t(syringe ? "logs.noRecords" : "logs.noMatches")}
      pagination={pagination()}
      onOpenRecord={({ id }) => { if (props.active) detail.set(logs.logs().find(entry => entry.id === id) ?? null); }}
      onPage={({ page: requested }) => { if (!locked()) void logs.query(requested); }}>
      <Action label={t(logs.loading() ? "logs.refreshingAction" : "logs.storageRefresh")}
        icon="refresh" variant="quiet" disabled={locked() || logs.loading() || logs.counting()}
        onPress={() => void logs.refresh()} />
      <Action label={t(logs.export.locked() ? "logs.exportingAction" : "logs.exportAction")}
        icon="file-down" variant="primary" disabled={locked() || logs.counting()} onPress={() => selectFormat.set(true)} />
    </NativeLogTable></If>
    <If when={mobile}>
      <MobileLogList rows={rows()} title={t("logs.eventList")} count={countLabel()}
        counting={logs.counting() ? t("logs.countingFilteredPages") : null}
        loading={logs.loading() ? t("logs.historyPageQuerying", { page: logs.requestedPage() }) : null}
        error={logs.queryError()} emptyLabel={t(syringe ? "logs.noRecords" : "logs.noMatches")}
        pagination={pagination()}
        onOpen={id => { if (props.active) detail.set(logs.logs().find(entry => entry.id === id) ?? null); }}
        onPage={requested => { if (!locked()) void logs.query(requested); }}>
        <Action label={t(logs.loading() ? "logs.refreshingAction" : "logs.storageRefresh")}
          icon="refresh" iconOnly variant="outline" disabled={locked() || logs.loading() || logs.counting()}
          onPress={() => void logs.refresh()} />
        <Action label={t(logs.export.locked() ? "logs.exportingAction" : "logs.exportAction")}
          icon="file-down" variant="primary" disabled={locked() || logs.counting()} onPress={() => selectFormat.set(true)} />
      </MobileLogList>
      <Modal title={t("logs.exportFormatTitle")} open={props.active && selectFormat()} onClose={() => selectFormat.set(false)}>
        <Copy text={t(syringe ? "logs.exportAllFormatHint" : "logs.exportFormatHint")} />
        <View class={`overflow-hidden rounded-(--radius-card) ${isIos ? "" : "border border-border"} bg-card`} style={continuousCornerStyle}>
          <Each of={formats}>{(format, index) => (
            <Tap feedback="wash" class={`min-h-14 flex-row items-center justify-between gap-3 px-4 py-2 ${index() > 0 ? "border-t border-border" : ""}`}
              onPress={() => {
                selectFormat.set(false);
                void logs.export.start(format() as LogExportFormat);
              }}>
              <Text class="text-[15px] font-semibold text-foreground">{format().toUpperCase()}</Text>
              <Text class="min-w-0 shrink text-right text-[13px] text-muted-foreground">{t(`logs.exportFormat.${format()}`)}</Text>
            </Tap>
          )}</Each>
        </View>
      </Modal>
    </If>
    <CompactDialog open={!mobile && props.active && selectFormat()} width={384}
      title={t("logs.exportFormatTitle")}
      description={t(syringe ? "logs.exportAllFormatHint" : "logs.exportFormatHint")}
      onClose={() => selectFormat.set(false)}>
      <View class="gap-2">
        <Each of={formats}>{format => (
          <Tap class="min-h-10 flex-row items-center justify-between gap-3 rounded-(--radius) border border-border bg-card px-3.5 py-2 hover:bg-muted "
            style={continuousCornerStyle}
            onPress={() => {
              selectFormat.set(false);
              void logs.export.start(format() as LogExportFormat);
            }}>
            <Text class="text-sm font-semibold text-foreground">{format().toUpperCase()}</Text>
            <Text class="text-xs text-muted-foreground">{t(`logs.exportFormat.${format()}`)}</Text>
          </Tap>
        )}</Each>
      </View>
      <View class="flex-row justify-end">
        <Action label={t("common.cancel")} variant="quiet" onPress={() => selectFormat.set(false)} />
      </View>
    </CompactDialog>
    <If when={props.active ? detail() : null}>{record => (
      <Modal title={record().event} open onClose={() => detail.set(null)}>
        <View selectable class="gap-1 rounded-(--radius) border border-border bg-muted/55 px-3 py-2" style={continuousCornerStyle}>
          <InfoLine label={t("logs.time")} value={formatLogTimestamp(record())} />
          <InfoLine label={t("logs.module")} value={record().module} />
          <InfoLine label={t("logs.level")} value={t(levelLabel(record().level))} />
          <InfoLine label={t("logs.summary")} value={record().summary} />
        </View>
        <View class="items-end"><Action label={t("connection.close")} variant="quiet" onPress={() => detail.set(null)} /></View>
      </Modal>
    )}</If>
  </View>;
}

type LogRow = { id: string; timestamp: string; level: LogLevel; levelLabel: string; event: string; module: string; summary: string };
type LogPagination = {
  current: number; label: string; status: string; previousLabel: string; nextLabel: string;
  canPrevious: boolean; canNext: boolean; locked: boolean;
};
const levelStyles: Record<LogLevel, { surface: string; text: string }> = {
  ERROR: { surface: "bg-destructive/10", text: "text-destructive" },
  WARN: { surface: "bg-warning/10", text: "text-warning" },
  INFO: { surface: "bg-info/10", text: "text-info" },
  DEBUG: { surface: "bg-muted", text: "text-muted-foreground" },
};

/** 手机端的日志列表：工具栏、记录卡片和上一页/下一页。 */
function MobileLogList(props: {
  rows: LogRow[]; title: string; count: string; counting: string | null; loading: string | null; error: string;
  emptyLabel: string; pagination: LogPagination; onOpen: (id: string) => void; onPage: (page: number) => void; children?: JSX.Element;
}) {
  const busy = () => props.loading ?? props.counting;
  const cardBorder = isIos ? "border border-transparent" : "border border-border";
  return <View class="gap-3" accessibilityLabel={props.title}>
    <View class="flex-row items-center gap-2">
      <View class="min-w-0 flex-1 gap-0.5">
        <Text class="text-base font-semibold text-foreground" role="header">{props.title}</Text>
        <Text class="text-[13px] text-muted-foreground" style={{ numberOfLines: 1 }}>{props.count}</Text>
      </View>
      {props.children}
    </View>
    <If when={busy()}>{label => (
      <View class="flex-row items-center gap-2 px-1">
        <Spinner size="sm" tone="muted" />
        <Text class="text-[13px] text-muted-foreground">{label()}</Text>
      </View>
    )}</If>
    <Notice message={props.error} tone="destructive" />
    <If when={props.rows.length > 0} else={<View class={`rounded-(--radius-card) ${isIos ? "" : "border border-border"} bg-card`} style={continuousCornerStyle}>
      <EmptyState icon="search" title={props.emptyLabel} busy={busy() !== null} />
    </View>}>
      <View class="gap-2">
        <Each of={props.rows} key={row => row.id}>{row => (
          <Tap feedback="wash" class={`gap-1 rounded-(--radius-card) ${cardBorder} bg-card px-4 py-3 `}
            style={continuousCornerStyle}
            accessibilityLabel={`${row().timestamp} · ${row().levelLabel} · ${row().event}`} onPress={() => props.onOpen(row().id)}>
            <View class="flex-row items-center gap-2">
              <View class={`rounded-full px-2 py-0.5 ${levelStyles[row().level].surface}`}>
                <Text class={`text-xs font-semibold ${levelStyles[row().level].text}`}>{row().levelLabel}</Text>
              </View>
              <Text class="min-w-0 flex-1 text-[13px] tabular-nums text-muted-foreground" style={{ numberOfLines: 1 }}>{row().timestamp}</Text>
              <View class="rotate-180"><AppIcon name="chevron-left" size={14} tone="muted" /></View>
            </View>
            <Text class="text-[15px] font-semibold text-foreground" style={{ numberOfLines: 2 }}>{row().event}</Text>
            <Text class="text-[13px] leading-5 text-muted-foreground" style={{ numberOfLines: 2 }}>
              {row().summary ? `${row().module} · ${row().summary}` : row().module}
            </Text>
          </Tap>
        )}</Each>
      </View>
    </If>
    <View class="flex-row items-center gap-2" role="toolbar" accessibilityLabel={props.pagination.label}>
      <Action label={props.pagination.previousLabel} icon="chevron-left" iconOnly variant="outline"
        disabled={!props.pagination.canPrevious} onPress={() => props.onPage(props.pagination.current - 1)} />
      <Text class="min-w-0 flex-1 text-center text-[13px] tabular-nums text-muted-foreground">{props.pagination.status}</Text>
      <View class="rotate-180">
        <Action label={props.pagination.nextLabel} icon="chevron-left" iconOnly variant="outline"
          disabled={!props.pagination.canNext} onPress={() => props.onPage(props.pagination.current + 1)} />
      </View>
    </View>
  </View>;
}

function LogStorage(props: {
  controller: LogController; preferences: Preferences; connected: boolean; syringe: boolean; moduleName: (index: number) => string;
}) {
  const { t } = props.preferences;
  const logs = props.controller;
  const status = logs.storageStatus;
  const usage = computed(() => {
    const info = buildStorageUsage(logs.storage());
    if (!info) return null;
    const free = formatBytes(info.freeBytes);
    return {
      ratio: info.usedRatio,
      showUsed: !props.syringe && info.usedBytes > 0,
      free,
      freeLabel: t("logs.storageFreeTip", { free }),
      watermark: USAGE_WATERMARK_RATIO,
      summary: t("logs.storageUsed", { used: formatBytes(info.usedBytes), total: formatBytes(info.capacityBytes) }),
      watermarkLabel: t("logs.storageWatermarkTip", { percent: USAGE_WATERMARK_RATIO * 100 }),
      composition: t("logs.storageComposition"),
      segments: props.syringe ? [] : info.segments.map(segment => {
        const label = segment.colorIndex >= 7 ? t("logs.storageUnclassified") : props.moduleName(segment.colorIndex + 1);
        return {
          colorIndex: segment.colorIndex,
          ratio: segment.shareOfUsed,
          label,
          detail: t("logs.storageSegmentTip", { label, size: formatBytes(segment.bytes), count: segment.records }),
        };
      }),
    };
  });
  return <NativeLogStorage title={t("logs.storageTitle")}
    refreshLabel={t(status() === "loading" ? "logs.refreshingAction" : "logs.storageRefresh")}
    refreshIcon={refreshIcon} onRefresh={() => void logs.refreshStorage()}
    refreshDisabled={!props.connected || logs.export.locked() || status() === "loading"}
    loading={status() === "loading" ? t("logs.storageLoading") : null}
    error={status() === "failed" ? logs.storageError() || t("logs.storageFailed") : ""}
    unavailable={status() === "ready" && !usage() ? t("logs.storageUnavailable") : null}
    usage={usage()} />;
}

export function ExportStatus(props: { controller: LogController; preferences: Preferences; connected: boolean; name: string }) {
  const state = props.controller.export;
  const { t, locale } = props.preferences;
  const statusLabel = () => {
    const checkpoint = state.checkpoint();
    if (state.needsNewFile() && !state.busy()) {
      return t(props.connected ? "logs.exportLegacyRestart" : "logs.exportLegacyReconnect");
    }
    switch (state.phase()) {
      case "streaming": return state.percent() === null
        ? t("logs.exportStreamingUnknown", { matched: checkpoint?.matched ?? 0 })
        : t("logs.exportStreaming", { percent: state.percent() ?? 0, matched: checkpoint?.matched ?? 0 });
      case "pausing": return t("logs.exportPausing");
      case "paused": return t("logs.exportPaused");
      case "interrupted": return t("logs.exportInterrupted");
      case "canceling": return t("logs.exportCanceling");
      case "finishing": return t("logs.exportFinishing");
      case "finished": return t("logs.exportFinishedCount", { total: state.finished() });
      default: return t(state.error() ? "logs.exportFailed" : "logs.exportPreparing");
    }
  };
  const actions = () => {
    const checkpoint = state.checkpoint();
    const phase = state.phase();
    const busy = state.busy();
    const needsNewFile = state.needsNewFile();
    const showPause = busy && (phase === "streaming" || phase === "pausing" ||
      (phase === "canceling" && checkpoint?.status === "running"));
    return {
      expand: `${t("logs.exportExpandAction")} · ${props.name}`,
      close: t(busy || checkpoint ? "logs.exportMinimizeAction" : "connection.close"),
      canMinimize: busy || checkpoint !== null,
      pause: checkpoint && showPause ? t("logs.exportPauseAction") : null,
      pauseDisabled: phase !== "streaming",
      resume: checkpoint && !busy ? t(needsNewFile ? "logs.exportRestartAction" : "logs.exportResumeAction") : null,
      resumeDisabled: !props.connected && (needsNewFile || !checkpoint?.readComplete),
      cancel: checkpoint ? t(needsNewFile ? "logs.exportClearCheckpointAction" : "logs.exportCancelAction") : null,
      cancelDisabled: phase === "canceling" || phase === "preparing" || phase === "finishing",
    };
  };
  const close = () => {
    if (state.busy() || state.checkpoint()) {
      state.minimized.set(true);
      return;
    }
    state.error.set(null);
    state.phase.set(null);
  };
  const error = () => {
    const text = state.error();
    return text ? resolveLocalizedText(locale(), text) : "";
  };
  const estimate = () => {
    const phase = state.phase();
    if (phase === null || phase === "finishing" || phase === "finished" || state.needsNewFile() || state.error()) return null;
    const eta = state.eta();
    return eta === null ? t("logs.exportEtaEstimating") : t("logs.exportEta", { time: formatRemainingTime(eta, locale()) });
  };
  const title = () => t(state.error() ? "logs.exportFailed" : state.phase() === "finished" ? "logs.exportFinished" : "logs.export");
  return <If when={state.phase() !== null || state.error() !== null}>
    <NativeLogExportStatus name={props.name} title={title()} minimized={state.minimized()} actions={actions()}
      exportIcon={exportIcon} closeIcon={closeIcon}
      progressLabel={state.phase() ? statusLabel() : null} percent={state.percent()}
      compactLabel={state.needsNewFile() ? t("logs.exportLegacyPending") :
        state.phase() === "streaming" && state.percent() !== null ? t("logs.exportingAction") : statusLabel()}
      path={state.path()} estimate={estimate()} error={error()}
      onExpand={() => state.minimized.set(false)} onClose={close}
      onPause={state.pause} onResume={state.resume} onCancel={() => void state.cancel()} />
  </If>;
}

function formatRemainingTime(totalSeconds: number, locale: string): string {
  const seconds = Math.max(0, Math.ceil(totalSeconds));
  const chinese = locale === "zh-CN";
  if (seconds < 60) return chinese ? `${seconds} 秒` : `${seconds}s`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return chinese ? `${minutes} 分钟` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  const hourText = chinese ? `${hours} 小时` : `${hours}h`;
  return remainder === 0 ? hourText : chinese ? `${hourText} ${remainder} 分钟` : `${hourText} ${remainder}m`;
}
