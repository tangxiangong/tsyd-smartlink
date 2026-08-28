import { useEffect, useMemo, useState } from "react";
import { Button, ScrollView, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { AppChrome } from "../../components/app-chrome/app-chrome";
import { AppIcon } from "../../components/app-icon/app-icon";
import { DeviceWorkspaceHeader, type DeviceWorkspaceTab } from "../../components/device-workspace-header/device-workspace-header";
import { IconLabel } from "../../components/icon-label/icon-label";
import { infusionPumpModelName } from "../../services/device-identification";
import { INFUSION_PUMP_DEFAULT_MODEL, INFUSION_PUMP_LOCAL_SESSION_ID } from "../../services/infusion-pump";
import { disconnectSession } from "../../services/device-controller";
import { formatLogTimestamp, paginateLogs, paginationItems } from "../../services/log-view";
import {
  LogTextExporter,
  LogXlsxExporter,
  logExportFilePath,
  type LogExportFormat,
  type StreamingLogExporter,
} from "../../services/log-xlsx-export";
import { rawErrorText, userFacingErrorText } from "../../services/user-facing-error";
import type { LogLevel, MachineLog } from "../../services/types";
import { getSessionLogs, removeSession, setActiveSession } from "../../state/app-store";
import { useAppStore } from "../../state/use-app-store";
import "../logs/logs.css";
import "./infusion-logs.css";

export default function InfusionLogsPage() {
  const snapshot = useAppStore();
  const session = snapshot.sessions.find((item) => (
    item.profile.sessionId === snapshot.activeSessionId && infusionPumpModelName(item.profile.advertisedName)
  )) ?? snapshot.sessions.find((item) => infusionPumpModelName(item.profile.advertisedName)) ?? null;
  const [currentPage, setCurrentPage] = useState(1);
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState("");
  const [exporting, setExporting] = useState(false);
  const logs = useMemo(() => session
    ? getSessionLogs(session).sort((left, right) => `${right.date} ${right.time}`.localeCompare(`${left.date} ${left.time}`))
    : [], [session]);
  const page = paginateLogs(logs, currentPage);
  const items = paginationItems(page.page, page.totalPages);
  const modelName = session
    ? infusionPumpModelName(session.profile.advertisedName) ?? INFUSION_PUMP_DEFAULT_MODEL
    : INFUSION_PUMP_DEFAULT_MODEL;

  useEffect(() => {
    if (session && snapshot.activeSessionId !== session.profile.sessionId) {
      setActiveSession(session.profile.sessionId);
    }
  }, [session, snapshot.activeSessionId]);

  function selectWorkspaceTab(tab: DeviceWorkspaceTab): void {
    if (tab === "logs") return;
    void Taro.redirectTo({ url: `/pages/device/device?tab=${tab}` });
  }

  async function handleDisconnect(): Promise<void> {
    if (!session || disconnecting) return;
    setDisconnecting(true);
    setDisconnectError("");
    try {
      if (session.profile.sessionId === INFUSION_PUMP_LOCAL_SESSION_ID) removeSession(session.profile.sessionId);
      else await disconnectSession(session.profile);
      await Taro.redirectTo({ url: "/pages/overview/overview" });
    } catch (error) {
      setDisconnectError(userFacingErrorText(error, "deviceDisconnect"));
    } finally {
      setDisconnecting(false);
    }
  }

  async function exportLogs(): Promise<void> {
    if (!session || exporting || logs.length === 0) return;
    let format: LogExportFormat | null;
    try {
      format = await chooseExportFormat();
    } catch (error) {
      await Taro.showToast({ title: userFacingErrorText(error, "logExport"), icon: "none" });
      return;
    }
    if (!format) return;
    setExporting(true);
    let exporter: StreamingLogExporter | null = null;
    try {
      const filePath = logExportFilePath(session.profile.alias, format);
      const context = {
        deviceAlias: session.profile.alias,
        productNumber: session.profile.productNumber,
        advertisedName: session.profile.advertisedName,
        profileId: session.profile.profileId,
        transport: session.profile.sessionId === INFUSION_PUMP_LOCAL_SESSION_ID ? null : session.profile.transport,
        address: session.profile.sessionId === INFUSION_PUMP_LOCAL_SESSION_ID ? "" : session.profile.address,
        firmware: session.profile.firmware,
        protocolVersion: session.profile.protocolVersion,
      };
      exporter = format === "xlsx"
        ? new LogXlsxExporter(filePath, context)
        : new LogTextExporter(filePath, format, context);
      await exporter.start();
      await exporter.appendLogs(logs);
      await exporter.finish();
      await Taro.shareFileMessage({
        filePath,
        fileName: filePath.split("/").pop() ?? `TSYD-SmartLink-输液泵日志.${format}`,
      });
    } catch (error) {
      await exporter?.abort().catch(() => undefined);
      await Taro.showToast({ title: userFacingErrorText(error, "logExport"), icon: "none" });
    } finally {
      setExporting(false);
    }
  }

  return (
    <AppChrome page="logs">
      <ScrollView className="screen-scroll logs-scroll" scrollY>
        <View className="logs-workspace infusion-logs-workspace screen-scroll-content">
          {!session ? (
            <View className="logs-no-session surface">
              <View className="logs-no-session-icon"><AppIcon name="infusion-pump" tone="primary" /></View>
              <Text className="logs-no-session-title">未选择输液泵</Text>
              <Button className="primary-button logs-no-session-action" onClick={() => void Taro.redirectTo({ url: "/pages/overview/overview" })}>设备</Button>
            </View>
          ) : (
            <>
              <DeviceWorkspaceHeader
                session={session}
                activeTab="logs"
                disconnecting={disconnecting}
                showBattery={false}
                modelName={modelName}
                onSelectTab={selectWorkspaceTab}
                onDisconnect={() => void handleDisconnect()}
              />
              {disconnectError && <View className="disconnect-error" role="alert">{disconnectError}</View>}
              <View className="logs-section-heading"><Text>日志</Text></View>
              <View className="log-list-toolbar surface">
                <Text className="log-count">
                  {page.totalItems === 0 ? "0 条机器记录" : `第 ${page.startIndex}–${page.endIndex} 条，共 ${page.totalItems} 条`}
                </Text>
                <Button className="export-button" size="mini" disabled={exporting || logs.length === 0} onClick={() => void exportLogs()}>
                  <IconLabel icon="file-down" label={exporting ? "导出中" : "导出"} tone="on-primary" />
                </Button>
              </View>
              {page.items.length === 0 ? (
                <View className="logs-empty surface"><AppIcon name="clipboard-list" tone="muted" /><Text>暂无日志</Text></View>
              ) : (
                <View className="log-list">{page.items.map((log) => <LogCard key={log.id} log={log} />)}</View>
              )}
              {page.totalPages > 1 && (
                <View className="log-pagination surface">
                  <Text className="log-page-status">第 {page.page} 页，共 {page.totalPages} 页</Text>
                  <View className="log-page-buttons">
                    <Button className="page-button page-direction" aria-label="上一页" disabled={page.page === 1} onClick={() => setCurrentPage(page.page - 1)}>‹</Button>
                    {items.map((item) => typeof item === "number" ? (
                      <Button key={item} className={`page-button ${item === page.page ? "is-current" : ""}`} aria-label={`第 ${item} 页`} onClick={() => setCurrentPage(item)}>{item}</Button>
                    ) : <Text key={item} className="page-ellipsis">…</Text>)}
                    <Button className="page-button page-direction" aria-label="下一页" disabled={page.page === page.totalPages} onClick={() => setCurrentPage(page.page + 1)}>›</Button>
                  </View>
                </View>
              )}
            </>
          )}
        </View>
      </ScrollView>
    </AppChrome>
  );
}

async function chooseExportFormat(): Promise<LogExportFormat | null> {
  try {
    const result = await Taro.showActionSheet({
      alertText: "选择导出格式",
      itemList: ["CSV（逗号分隔）", "TXT（纯文本）", "XLSX（Excel）"],
    });
    return (["csv", "txt", "xlsx"] as const)[result.tapIndex] ?? null;
  } catch (error) {
    if (/cancel/i.test(rawErrorText(error))) return null;
    throw error;
  }
}

function LogCard({ log }: { log: MachineLog }) {
  return (
    <View className="log-card surface">
      <View className="log-card-heading">
        <Text className={`badge badge-${levelTone(log.level)}`}>{levelLabel(log.level)}</Text>
        <Text className="log-time">{formatLogTimestamp(log)}</Text>
      </View>
      <View className="log-record"><Text className="log-event">{log.event || "--"}</Text><Text className="log-module">{log.module || "--"}</Text></View>
      <Text className="log-summary">{log.summary || "--"}</Text>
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
  if (level === "ERROR") return "故障";
  if (level === "WARN") return "警告";
  if (level === "DEBUG") return "调试";
  return "信息";
}
