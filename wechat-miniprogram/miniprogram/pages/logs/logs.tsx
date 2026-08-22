import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Input, Picker, ScrollView, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { AppChrome } from "../../components/app-chrome/app-chrome";
import { AppIcon } from "../../components/app-icon/app-icon";
import { LogStorageBar } from "../../components/log-storage-bar/log-storage-bar";
import { paginateLogs, paginationItems } from "../../services/log-view";
import { loadBleLogStorage } from "../../transports/ble-transport";
import { loadWifiLogStorage } from "../../transports/wifi-transport";
import type { DeviceProfile, LogLevel, MachineLog } from "../../services/types";
import { getSessionLogs, setSessionLogStorage } from "../../state/app-store";
import { useAppStore } from "../../state/use-app-store";
import "./logs.css";

type LevelFilter = LogLevel | "all";

const levelOptions: Array<{ value: LevelFilter; label: string }> = [
  { value: "all", label: "全部等级" },
  { value: "INFO", label: "信息" },
  { value: "WARN", label: "警告" },
  { value: "ERROR", label: "故障" },
  { value: "DEBUG", label: "调试" },
];

export default function LogsPage() {
  const snapshot = useAppStore();
  const [query, setQuery] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [level, setLevel] = useState<LevelFilter>("all");
  const [module, setModule] = useState("all");
  const [event, setEvent] = useState("all");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);

  const logs = useMemo(() => {
    const sessions = snapshot.activeSessionId
      ? snapshot.sessions.filter((item) => item.profile.sessionId === snapshot.activeSessionId)
      : snapshot.sessions;
    return sessions
      .flatMap(getSessionLogs)
      .sort((left, right) => `${right.date} ${right.time}`.localeCompare(`${left.date} ${left.time}`));
  }, [snapshot.activeSessionId, snapshot.sessions]);
  // 容量条只能描述一台设备。未选中设备时列表会混合多台设备的日志，
  // 只有恰好一台在线才能确定这条占用条属于谁，否则不显示。
  const storageSession = useMemo(() => {
    if (snapshot.activeSessionId === null) {
      return snapshot.sessions.length === 1 ? snapshot.sessions[0] : null;
    }
    return (
      snapshot.sessions.find((item) => item.profile.sessionId === snapshot.activeSessionId) ?? null
    );
  }, [snapshot.activeSessionId, snapshot.sessions]);
  const [storageError, setStorageError] = useState<string | null>(null);

  const refreshLogStorage = useCallback(async (profile: DeviceProfile) => {
    setSessionLogStorage(profile.sessionId, "loading");
    setStorageError(null);
    try {
      const info = profile.transport === "bluetooth"
        ? await loadBleLogStorage(profile.address)
        : await loadWifiLogStorage(profile.address);
      setSessionLogStorage(profile.sessionId, "ready", info);
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : String(error));
      setSessionLogStorage(profile.sessionId, "failed");
    }
  }, []);

  const modules = useMemo(() => ["all", ...new Set(logs.map((log) => log.module))], [logs]);
  const events = useMemo(() => ["all", ...new Set(logs.map((log) => log.event))], [logs]);
  const normalizedQuery = query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      logs.filter((log) => {
        const matchesKeyword =
          !normalizedQuery ||
          [log.date, log.time, log.level, log.module, log.event, log.summary, log.integrity]
            .join(" ")
            .toLowerCase()
            .includes(normalizedQuery);
        return (
          matchesKeyword &&
          (!startDate || log.date >= startDate) &&
          (!endDate || log.date <= endDate) &&
          (level === "all" || log.level === level) &&
          (module === "all" || log.module === module) &&
          (event === "all" || log.event === event)
        );
      }),
    [endDate, event, level, logs, module, normalizedQuery, startDate],
  );
  const logPage = paginateLogs(filtered, currentPage);
  const visible = logPage.items;
  const pageItems = paginationItems(logPage.page, logPage.totalPages);
  const activeFilterCount = [startDate, endDate, level !== "all", module !== "all", event !== "all"]
    .filter(Boolean).length;

  // Incoming history can shrink the filtered set under the current page.
  useEffect(() => {
    if (currentPage !== logPage.page) setCurrentPage(logPage.page);
  }, [currentPage, logPage.page]);

  function applyFilter<T>(apply: (value: T) => void): (value: T) => void {
    return (value) => {
      apply(value);
      setCurrentPage(1);
    };
  }

  function goToPage(page: number): void {
    if (page === logPage.page || page < 1 || page > logPage.totalPages) return;
    setCurrentPage(page);
  }

  function clearFilters(): void {
    setQuery("");
    setStartDate("");
    setEndDate("");
    setLevel("all");
    setModule("all");
    setEvent("all");
    setCurrentPage(1);
  }

  async function exportLogs(): Promise<void> {
    if (filtered.length === 0) {
      await Taro.showToast({ title: "没有可导出的记录", icon: "none" });
      return;
    }
    const csv = toCsv(filtered);
    try {
      await Taro.setClipboardData({ data: csv });
      await Taro.showToast({ title: `已复制 ${filtered.length} 条`, icon: "success" });
    } catch {
      await Taro.showToast({ title: "日志导出失败", icon: "none" });
    }
  }

  return (
    <AppChrome page="logs">
      <ScrollView className="screen-scroll logs-scroll" scrollY>
        <View className="logs-heading">
          <View>
            <Text className="logs-title">日志</Text>
          </View>
          <Button className="export-button" onClick={() => void exportLogs()}>
            <AppIcon name="file-down" tone="on-primary" />
            <Text>导出</Text>
          </Button>
        </View>

        {storageSession && (
          <LogStorageBar
            storage={storageSession.logStorage}
            status={storageSession.logStorageStatus}
            error={storageError}
            onRefresh={() => void refreshLogStorage(storageSession.profile)}
          />
        )}

        <View className="log-search-row">
          <View className="filter-input-shell">
            <AppIcon name="search" tone="muted" />
            <Input
              className="filter-input"
              value={query}
              placeholder="搜索日志"
              onInput={applyFilter((input: { detail: { value: string } }) =>
                setQuery(input.detail.value),
              )}
            />
          </View>
          <Button className={`filter-toggle ${filtersOpen || activeFilterCount > 0 ? "is-active" : ""}`} onClick={() => setFiltersOpen((open) => !open)}>
            <Text>筛选{activeFilterCount > 0 ? ` ${activeFilterCount}` : ""}</Text>
          </Button>
        </View>

        {filtersOpen && (
          <View className="log-filters surface">
            <View className="date-filter-row">
              <DateFilter label="开始日期" value={startDate} onChange={applyFilter(setStartDate)} />
              <DateFilter label="结束日期" value={endDate} onChange={applyFilter(setEndDate)} />
            </View>
            <OptionFilter
              label="等级"
              options={levelOptions.map((option) => option.label)}
              value={levelOptions.findIndex((option) => option.value === level)}
              onChange={applyFilter((index: number) =>
                setLevel(levelOptions[index]?.value ?? "all"),
              )}
            />
            <OptionFilter
              label="模块"
              options={modules.map((value) => value === "all" ? "全部模块" : value)}
              value={Math.max(0, modules.indexOf(module))}
              onChange={applyFilter((index: number) => setModule(modules[index] ?? "all"))}
            />
            <OptionFilter
              label="事件"
              options={events.map((value) => value === "all" ? "全部事件" : value)}
              value={Math.max(0, events.indexOf(event))}
              onChange={applyFilter((index: number) => setEvent(events[index] ?? "all"))}
            />
            <Button className="clear-button" onClick={clearFilters}>
              <AppIcon name="refresh" tone="muted" />
              <Text>清除筛选</Text>
            </Button>
          </View>
        )}

        <Text className="log-count">
          {logPage.totalItems === 0
            ? "0 条机器记录"
            : `第 ${logPage.startIndex}–${logPage.endIndex} 条，共 ${logPage.totalItems} 条`}
        </Text>

        {visible.length === 0 ? (
          <View className="logs-empty surface">
            <AppIcon name="search" tone="muted" />
            <Text>没有匹配的日志</Text>
          </View>
        ) : (
          <>
            <View className="log-list">
              {visible.map((log) => <LogCard key={log.id} log={log} />)}
            </View>
            {logPage.totalPages > 1 && (
              <View className="log-pagination surface">
                <Text className="log-page-status">
                  第 {logPage.page} / {logPage.totalPages} 页
                </Text>
                <View className="log-page-buttons">
                  <Button
                    className="page-button"
                    disabled={logPage.page === 1}
                    onClick={() => goToPage(logPage.page - 1)}
                  >
                    ‹
                  </Button>
                  {pageItems.map((item) =>
                    typeof item === "number" ? (
                      <Button
                        key={item}
                        className={`page-button ${item === logPage.page ? "is-current" : ""}`}
                        onClick={() => goToPage(item)}
                      >
                        {item}
                      </Button>
                    ) : (
                      <Text key={item} className="page-ellipsis">…</Text>
                    ),
                  )}
                  <Button
                    className="page-button"
                    disabled={logPage.page === logPage.totalPages}
                    onClick={() => goToPage(logPage.page + 1)}
                  >
                    ›
                  </Button>
                </View>
              </View>
            )}
          </>
        )}
      </ScrollView>
    </AppChrome>
  );
}

function DateFilter({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <View className="filter-field">
      <Text className="filter-label">{label}</Text>
      <Picker mode="date" value={value || "2026-01-01"} onChange={(change) => onChange(String(change.detail.value))}>
        <View className={`picker-field ${value ? "" : "picker-placeholder"}`}>{value || "请选择日期"}</View>
      </Picker>
    </View>
  );
}

function OptionFilter({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: string[];
  value: number;
  onChange: (index: number) => void;
}) {
  return (
    <View className="filter-field">
      <Text className="filter-label">{label}</Text>
      <Picker mode="selector" range={options} value={value} onChange={(change) => onChange(Number(change.detail.value))}>
        <View className="picker-field">{options[value] ?? options[0]}</View>
      </Picker>
    </View>
  );
}

function LogCard({ log }: { log: MachineLog }) {
  return (
    <View className="log-card surface">
      <View className="log-card-heading">
        <Text className={`badge badge-${levelTone(log.level)}`}>{levelLabel(log.level)}</Text>
        <Text className="log-time">{log.date} {log.time}</Text>
      </View>
      <View className="log-record">
        <Text className="log-event">{log.event}</Text>
        <Text className="log-module">{log.module}</Text>
      </View>
      <Text className="log-summary">{log.summary}</Text>
      <Text className="log-integrity">{log.integrity}</Text>
    </View>
  );
}

function levelTone(level: LogLevel): string {
  if (level === "ERROR") return "error";
  if (level === "WARN") return "warning";
  if (level === "DEBUG") return "info";
  return "success";
}

function levelLabel(level: LogLevel): string {
  return levelOptions.find((option) => option.value === level)?.label ?? level;
}

function toCsv(logs: MachineLog[]): string {
  const rows = [
    ["date", "time", "level", "module", "event", "summary", "integrity"],
    ...logs.map((log) => [
      log.date,
      log.time,
      log.level,
      log.module,
      log.event,
      log.summary,
      log.integrity,
    ]),
  ];
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}`;
}

function csvCell(value: string): string {
  return `"${value.replace(/"/g, "\"\"")}"`;
}
