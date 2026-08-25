import { useEffect, useMemo, useState } from "react";
import { Button, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { logExportDeviceKey } from "../../services/log-export-progress";
import { logExportTask, type LogExportTaskSnapshot } from "../../services/log-export-task";
import { userFacingErrorText } from "../../services/user-facing-error";
import { useAppStore } from "../../state/use-app-store";
import { AppIcon } from "../app-icon/app-icon";
import "./log-export-overlay.css";

let overlayMinimized = false;
const autoResumeAttemptedDeviceKeys = new Set<string>();

export function LogExportOverlay() {
  const app = useAppStore();
  const [task, setTask] = useState<LogExportTaskSnapshot>(logExportTask.getSnapshot());
  const [minimized, setMinimizedState] = useState(overlayMinimized);

  useEffect(() => logExportTask.subscribe(setTask), []);

  const profile = useMemo(
    () => app.sessions
      .find((session) => (
        session.connectionState === "connected" &&
        logExportDeviceKey(session.profile) === task.deviceKey
      ))?.profile ?? null,
    [app.sessions, task.deviceKey],
  );

  useEffect(() => {
    if (task.status === "idle") {
      autoResumeAttemptedDeviceKeys.clear();
      for (const session of app.sessions) {
        if (session.connectionState !== "connected") continue;
        const restored = logExportTask.restore(session.profile);
        if (restored.status !== "idle") break;
      }
      return;
    }
    if (!task.deviceKey) return;
    if (task.status === "finished" || task.status === "failed") {
      autoResumeAttemptedDeviceKeys.delete(task.deviceKey);
      return;
    }
    if (!profile) {
      autoResumeAttemptedDeviceKeys.delete(task.deviceKey);
      return;
    }
    if (task.status === "interrupted" && !autoResumeAttemptedDeviceKeys.has(task.deviceKey)) {
      autoResumeAttemptedDeviceKeys.add(task.deviceKey);
      void logExportTask.resume(profile);
    }
  }, [app.sessions, profile, task.deviceKey, task.status]);

  if (task.status === "idle") return null;

  const determinate = task.total > 0;
  const percent = determinate
    ? Math.min(100, Math.round((task.scanned / task.total) * 100))
    : 0;
  const status = statusText(task);
  const railClass = app.sessions.length > 0 ? "with-device-rail" : "";
  const eta = !["finishing", "finished", "failed"].includes(task.status)
    ? task.etaSeconds === null
      ? "正在估算剩余时间"
      : `预计剩余 ${formatRemainingTime(task.etaSeconds)}`
    : "";

  function setMinimized(value: boolean): void {
    overlayMinimized = value;
    setMinimizedState(value);
  }

  async function shareFinishedExport(): Promise<void> {
    if (task.status !== "finished" || !task.format) return;
    try {
      await Taro.shareFileMessage({
        filePath: task.filePath,
        fileName: task.filePath.split("/").pop() ?? `TSYD-SmartLink-日志.${task.format}`,
      });
      logExportTask.acknowledgeFinished();
    } catch (error) {
      await Taro.showToast({ title: userFacingErrorText(error, "logExport"), icon: "none" });
    }
  }

  if (minimized) {
    return (
      <Button
        className={`log-export-float is-minimized ${railClass}`}
        aria-label="展开导出面板"
        onClick={() => setMinimized(false)}
      >
        <View className="log-export-float-icon">
          {["running", "pausing", "canceling", "finishing"].includes(task.status)
            ? <View className="log-export-spinner" />
            : <AppIcon name="file-down" tone="primary" />}
        </View>
        <View className="log-export-float-copy">
          <Text className="log-export-float-title">日志导出</Text>
          <Text className="log-export-float-meta">
            {determinate ? `${percent}% · ${shortStatus(task)}` : shortStatus(task)}{eta ? ` · ${eta}` : ""}
          </Text>
        </View>
        <Text className="log-export-expand-mark">⌃</Text>
      </Button>
    );
  }

  return (
    <View className={`log-export-float ${railClass}`} aria-label="日志导出">
      <View className="log-export-float-head">
        <View className="log-export-float-icon">
          <AppIcon name="file-down" tone="primary" />
        </View>
        <View className="log-export-float-heading">
          <Text className="log-export-float-title">日志导出</Text>
          <Text className="log-export-file-name">{task.filePath.split("/").pop() ?? ""}</Text>
        </View>
        {determinate && <Text className="log-export-percent">{percent}%</Text>}
        <Button className="log-export-minimize" aria-label="最小化导出面板" onClick={() => setMinimized(true)}>
          –
        </Button>
      </View>

      <View className="log-export-track">
        <View
          className={`log-export-track-value ${determinate ? "" : "is-indeterminate"}`}
          style={determinate ? { width: `${percent}%` } : undefined}
        />
      </View>
      <Text className={`log-export-status ${task.status === "failed" ? "is-error" : ""}`}>{status}</Text>
      {eta && <Text className="log-export-eta">{eta}</Text>}

      <View className="log-export-actions">
        {task.status === "running" && (
          <Button className="log-export-action" onClick={() => logExportTask.pause()}>暂停</Button>
        )}
        {["paused", "interrupted"].includes(task.status) && (
          <Button
            className="log-export-action is-primary"
            disabled={!profile}
            onClick={() => profile && void logExportTask.resume(profile)}
          >
            继续
          </Button>
        )}
        {task.status === "finished" && (
          <>
            <Button className="log-export-action" onClick={() => logExportTask.acknowledgeFinished()}>
              关闭
            </Button>
            <Button className="log-export-action is-primary" onClick={() => void shareFinishedExport()}>
              分享文件
            </Button>
          </>
        )}
        {task.status === "failed" && (
          <Button className="log-export-action" onClick={() => logExportTask.acknowledgeFinished()}>
            关闭
          </Button>
        )}
        {!["finished", "failed"].includes(task.status) && (
          <Button
            className="log-export-action is-danger"
            disabled={task.status === "canceling"}
            onClick={() => void logExportTask.cancel()}
          >
            取消
          </Button>
        )}
      </View>
    </View>
  );
}

function statusText(task: LogExportTaskSnapshot): string {
  const progress = `已扫描 ${task.scanned} 条，匹配 ${task.matched} 条`;
  switch (task.status) {
    case "running": return `正在读取并写入：${progress}`;
    case "pausing": return `正在暂停，当前记录块完成后停止：${progress}`;
    case "paused": return `已暂停，可从当前进度继续：${progress}`;
    case "interrupted": return `连接已中断，重连后自动继续：${progress}`;
    case "canceling": return "正在取消导出";
    case "finishing": return `正在生成导出文件：${progress}`;
    case "finished": return `导出完成，共 ${task.matched} 条`;
    case "failed": return task.failure === "no-records"
      ? "没有可导出的记录"
      : task.failure === "history-changed"
        ? "设备日志在导出期间发生变化，请重新导出"
        : userFacingErrorText(task.error, "logExport");
    default: return "";
  }
}

function shortStatus(task: LogExportTaskSnapshot): string {
  switch (task.status) {
    case "paused": return "已暂停";
    case "interrupted": return "等待重连";
    case "finished": return "已完成";
    case "failed": return "导出失败";
    case "canceling": return "取消中";
    case "pausing": return "暂停中";
    case "finishing": return "生成文件中";
    default: return "导出中";
  }
}

function formatRemainingTime(totalSeconds: number): string {
  const seconds = Math.max(0, Math.ceil(totalSeconds));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder === 0 ? `${hours} 小时` : `${hours} 小时 ${remainder} 分钟`;
}
