import { useMemo, useState } from "react";
import { Button, Input, Picker, ScrollView, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { AppChrome } from "../../components/app-chrome/app-chrome";
import { AppIcon } from "../../components/app-icon/app-icon";
import type { LogLevel, MachineLog } from "../../services/types";
import { getSessionLogs } from "../../state/app-store";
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

  const logs = useMemo(() => {
    const sessions = snapshot.activeSessionId
      ? snapshot.sessions.filter((item) => item.profile.sessionId === snapshot.activeSessionId)
      : snapshot.sessions;
    return sessions
      .flatMap(getSessionLogs)
      .sort((left, right) => `${right.date} ${right.time}`.localeCompare(`${left.date} ${left.time}`));
  }, [snapshot.activeSessionId, snapshot.sessions]);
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
  const visible = filtered.slice(0, 200);
  const activeFilterCount = [startDate, endDate, level !== "all", module !== "all", event !== "all"]
    .filter(Boolean).length;

  function clearFilters(): void {
    setQuery("");
    setStartDate("");
    setEndDate("");
    setLevel("all");
    setModule("all");
    setEvent("all");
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

        <View className="log-search-row">
          <View className="filter-input-shell">
            <AppIcon name="search" tone="muted" />
            <Input
              className="filter-input"
              value={query}
              placeholder="搜索日志"
              onInput={(input) => setQuery(input.detail.value)}
            />
          </View>
          <Button className={`filter-toggle ${filtersOpen || activeFilterCount > 0 ? "is-active" : ""}`} onClick={() => setFiltersOpen((open) => !open)}>
            <Text>筛选{activeFilterCount > 0 ? ` ${activeFilterCount}` : ""}</Text>
          </Button>
        </View>

        {filtersOpen && (
          <View className="log-filters surface">
            <View className="date-filter-row">
              <DateFilter label="开始日期" value={startDate} onChange={setStartDate} />
              <DateFilter label="结束日期" value={endDate} onChange={setEndDate} />
            </View>
            <OptionFilter
              label="等级"
              options={levelOptions.map((option) => option.label)}
              value={levelOptions.findIndex((option) => option.value === level)}
              onChange={(index) => setLevel(levelOptions[index]?.value ?? "all")}
            />
            <OptionFilter
              label="模块"
              options={modules.map((value) => value === "all" ? "全部模块" : value)}
              value={Math.max(0, modules.indexOf(module))}
              onChange={(index) => setModule(modules[index] ?? "all")}
            />
            <OptionFilter
              label="事件"
              options={events.map((value) => value === "all" ? "全部事件" : value)}
              value={Math.max(0, events.indexOf(event))}
              onChange={(index) => setEvent(events[index] ?? "all")}
            />
            <Button className="clear-button" onClick={clearFilters}>
              <AppIcon name="refresh" tone="muted" />
              <Text>清除筛选</Text>
            </Button>
          </View>
        )}

        <Text className="log-count">
          {visible.length < filtered.length
            ? `显示最近 ${visible.length} 条，共 ${filtered.length} 条`
            : `${filtered.length} 条机器记录`}
        </Text>

        {visible.length === 0 ? (
          <View className="logs-empty surface">
            <AppIcon name="search" tone="muted" />
            <Text>没有匹配的日志</Text>
          </View>
        ) : (
          <View className="log-list">
            {visible.map((log) => <LogCard key={log.id} log={log} />)}
          </View>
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
