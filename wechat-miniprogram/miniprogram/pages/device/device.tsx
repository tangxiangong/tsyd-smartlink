import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Button, ScrollView, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { AppChrome } from "../../components/app-chrome/app-chrome";
import { AppIcon } from "../../components/app-icon/app-icon";
import {
  DeviceWorkspaceHeader,
  type DeviceWorkspaceTab,
} from "../../components/device-workspace-header/device-workspace-header";
import { MetricChart } from "../../components/metric-chart/metric-chart";
import type { BatteryDetails, DeviceSession, RunState } from "../../services/types";
import { disconnectSession, getBatteryDetails } from "../../services/device-controller";
import { userFacingErrorText } from "../../services/user-facing-error";
import { setActiveSession } from "../../state/app-store";
import { useAppStore } from "../../state/use-app-store";
import "./device.css";

export default function DevicePage() {
  const snapshot = useAppStore();
  const session =
    snapshot.sessions.find((item) => item.profile.sessionId === snapshot.activeSessionId) ??
    snapshot.sessions[0] ??
    null;

  useEffect(() => {
    if (session && snapshot.activeSessionId !== session.profile.sessionId) {
      setActiveSession(session.profile.sessionId);
    }
  }, [session, snapshot.activeSessionId]);

  return (
    <AppChrome page="device">
      <ScrollView className="screen-scroll device-scroll" scrollY>
        <View className="screen-scroll-content">
        {!session ? (
          <EmptyWorkspace />
        ) : session.profile.profileId !== 1 ? (
          <UnsupportedWorkspace profileId={session.profile.profileId} />
        ) : (
          <DeviceWorkspace key={session.profile.sessionId} session={session} />
        )}
        </View>
      </ScrollView>
    </AppChrome>
  );
}

function UnsupportedWorkspace({ profileId }: { profileId: number }) {
  return (
    <View className="unsupported-workspace surface">
      <Text className="unsupported-workspace-profile">Profile {profileId}</Text>
      <Text className="unsupported-workspace-title">此型号尚未安装界面模块</Text>
    </View>
  );
}

function EmptyWorkspace() {
  return (
    <View className="empty-workspace surface">
      <View className="empty-workspace-icon"><AppIcon name="devices" tone="primary" /></View>
      <Text className="empty-workspace-title">未选择设备</Text>
      <Button className="primary-button empty-workspace-action" onClick={() => void Taro.redirectTo({ url: "/pages/overview/overview" })}>
        设备
      </Button>
    </View>
  );
}

function DeviceWorkspace({ session }: { session: DeviceSession }) {
  const status = session.status;
  const sample = session.sample;
  const targets = session.targets;
  const runState = status?.state ?? "idle";
  const showRunDetails = runState !== "idle";
  const showComparison = shouldShowCprComparison(runState);
  const routeTab = Taro.getCurrentInstance().router?.params.tab;
  const [activeTab, setActiveTab] = useState<"monitor" | "device">(
    routeTab === "device" ? "device" : "monitor",
  );
  const [batteryDetails, setBatteryDetails] = useState<BatteryDetails | null>(null);
  const [batteryLoading, setBatteryLoading] = useState(false);
  const [batteryError, setBatteryError] = useState<string | null>(null);
  const batteryRequestGeneration = useRef(0);
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState("");

  const alarms = useMemo(
    () => session.liveLogs.filter((log) => log.level === "WARN" || log.level === "ERROR"),
    [session.liveLogs],
  );
  const [seenAlarmIds, setSeenAlarmIds] = useState<string[]>(() => alarms.map((alarm) => alarm.id));
  const [activeAlarmIds, setActiveAlarmIds] = useState<string[]>([]);
  const [clearedAlarmIds, setClearedAlarmIds] = useState<string[]>([]);
  const [alarmHistoryOpen, setAlarmHistoryOpen] = useState(false);
  const alarmTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const alarmHistory = useMemo(
    () => alarms.filter((alarm) => !clearedAlarmIds.includes(alarm.id)),
    [alarms, clearedAlarmIds],
  );
  const activeAlarms = activeAlarmIds
    .map((id) => alarmHistory.find((alarm) => alarm.id === id))
    .filter((alarm): alarm is DeviceSession["liveLogs"][number] => Boolean(alarm));
  const warningAlarmCount = alarmHistory.filter((alarm) => alarm.level === "WARN").length;
  const errorAlarmCount = alarmHistory.filter((alarm) => alarm.level === "ERROR").length;
  const hasCo2Reading = isReading(sample?.etco2Mmhg ?? null) || isReading(sample?.respirationRateBpm ?? null);
  const hasPulseOx = isReading(sample?.spo2Percent ?? null) || isReading(sample?.pulseRateBpm ?? null);

  const metrics = useMemo(
    () => [
      {
        id: "depth",
        label: "按压深度",
        value: sample?.depthMm ?? null,
        unit: "mm",
        target: showComparison ? targets?.targetDepthMm ?? null : null,
      },
      {
        id: "rate",
        label: "按压频率",
        value: sample?.rateBpm ?? null,
        unit: "bpm",
        target: showComparison ? targets?.targetRateBpm ?? null : null,
      },
      {
        id: "tidal",
        label: "潮气量",
        value: sample?.tidalVolumeMl ?? null,
        unit: "mL",
        target: showComparison ? targets?.targetTidalVolumeMl ?? null : null,
      },
    ],
    [sample, showComparison, targets],
  );

  const loadBattery = useCallback(async () => {
    const generation = ++batteryRequestGeneration.current;
    setBatteryLoading(true);
    setBatteryError(null);
    setBatteryDetails(null);
    try {
      const details = await getBatteryDetails({ transport: session.profile.transport, address: session.profile.address });
      if (batteryRequestGeneration.current === generation) setBatteryDetails(details);
    } catch (error) {
      if (batteryRequestGeneration.current === generation) {
        setBatteryError(userFacingErrorText(error, "batteryRead"));
      }
    } finally {
      if (batteryRequestGeneration.current === generation) setBatteryLoading(false);
    }
  }, [session.profile.address, session.profile.transport]);

  useEffect(() => {
    if (activeTab !== "device") return;
    void loadBattery();
    return () => {
      batteryRequestGeneration.current += 1;
    };
  }, [activeTab, loadBattery]);

  useEffect(() => {
    const unseenAlarmIds = alarmHistory
      .filter((alarm) => !seenAlarmIds.includes(alarm.id))
      .map((alarm) => alarm.id);
    if (unseenAlarmIds.length === 0) return;
    const nextActiveIds = unseenAlarmIds.slice(0, 3);
    setSeenAlarmIds((current) => Array.from(new Set([...current, ...unseenAlarmIds])));
    setActiveAlarmIds((current) => Array.from(new Set([...nextActiveIds, ...current])).slice(0, 3));
    nextActiveIds.forEach((id) => {
      if (alarmTimersRef.current.has(id)) return;
      const timer = setTimeout(() => dismissAlarm(id), 3000);
      alarmTimersRef.current.set(id, timer);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alarmHistory, seenAlarmIds]);

  useEffect(() => () => {
    alarmTimersRef.current.forEach((timer) => clearTimeout(timer));
    alarmTimersRef.current.clear();
  }, []);

  function dismissAlarm(id: string): void {
    const timer = alarmTimersRef.current.get(id);
    if (timer !== undefined) clearTimeout(timer);
    alarmTimersRef.current.delete(id);
    setActiveAlarmIds((current) => current.filter((alarmId) => alarmId !== id));
  }

  function clearAlarm(id: string): void {
    dismissAlarm(id);
    setClearedAlarmIds((current) => Array.from(new Set([...current, id])));
  }

  function clearAllAlarms(): void {
    alarmHistory.forEach((alarm) => dismissAlarm(alarm.id));
    setClearedAlarmIds((current) => Array.from(new Set([...current, ...alarmHistory.map((alarm) => alarm.id)])));
    setActiveAlarmIds([]);
    setAlarmHistoryOpen(false);
  }

  async function handleDisconnect(): Promise<void> {
    if (disconnecting) return;
    setDisconnecting(true);
    setDisconnectError("");
    try {
      await disconnectSession(session.profile);
      await Taro.redirectTo({ url: "/pages/overview/overview" });
    } catch (error) {
      setDisconnectError(userFacingErrorText(error, "deviceDisconnect"));
    } finally {
      setDisconnecting(false);
    }
  }

  function selectWorkspaceTab(tab: DeviceWorkspaceTab): void {
    if (tab === "logs") {
      void Taro.redirectTo({ url: "/pages/logs/logs" });
      return;
    }
    setActiveTab(tab);
  }

  return (
    <View className="workspace">
      {activeAlarms.length > 0 && (
        <View className="alarm-toast-region" aria-live="assertive">
          {activeAlarms.map((alarm) => (
            <View key={alarm.id} className={`alarm-toast ${alarm.level === "ERROR" ? "is-error" : "is-warning"}`}>
              <Text className="alarm-toast-level">{alarm.level === "ERROR" ? "故障" : "警告"}</Text>
              <Text className="alarm-toast-summary">{alarm.summary}</Text>
              <Button className="alarm-toast-close" aria-label={`关闭提示：${alarm.summary}`} onClick={() => dismissAlarm(alarm.id)}>×</Button>
            </View>
          ))}
        </View>
      )}

      <DeviceWorkspaceHeader
        session={session}
        activeTab={activeTab}
        disconnecting={disconnecting}
        onSelectTab={selectWorkspaceTab}
        onDisconnect={() => void handleDisconnect()}
      />

      {disconnectError && <View className="disconnect-error" role="alert">{disconnectError}</View>}

      {activeTab === "monitor" ? (
        <MonitorContent
          session={session}
          runState={runState}
          showRunDetails={showRunDetails}
          metrics={metrics}
          hasCo2Reading={hasCo2Reading}
          hasPulseOx={hasPulseOx}
        />
      ) : (
        <View className="device-panel surface">
          <DeviceVersionPanel session={session} />
          <BatteryDetailsPanel details={batteryDetails} loading={batteryLoading} error={batteryError} onRefresh={() => void loadBattery()} />
        </View>
      )}

      {alarmHistory.length > 0 && (
        <>
          <View className="alarm-floating-spacer" aria-hidden="true" />
          <View className="alarm-floating-shell">
            {alarmHistoryOpen && (
              <View className="alarm-history-panel surface" aria-label="本次连接故障与警告">
                <View className="alarm-history-heading">
                  <Text className="alarm-history-title">本次连接故障与警告</Text>
                  <Button className="alarm-clear-all" onClick={clearAllAlarms}>清除全部</Button>
                </View>
                <View className="alarm-history-list">
                  {alarmHistory.map((alarm) => (
                    <View key={alarm.id} className="alarm-history-row">
                      <Text className={`badge ${alarm.level === "ERROR" ? "badge-error" : "badge-warning"}`}>{alarm.level === "ERROR" ? "故障" : "警告"}</Text>
                      <View className="alarm-history-copy">
                        <Text className="alarm-history-event">{alarm.event}</Text>
                        <Text className="alarm-history-summary">{alarm.summary}</Text>
                        <Text className="alarm-history-time">{alarm.time}</Text>
                      </View>
                      <Button className="alarm-clear-one" aria-label={`清除报警：${alarm.summary}`} onClick={() => clearAlarm(alarm.id)}>清除</Button>
                    </View>
                  ))}
                </View>
              </View>
            )}
            <Button className="alarm-summary-button" aria-label={`显示本次连接报警，警告 ${warningAlarmCount} 条，故障 ${errorAlarmCount} 条`} onClick={() => setAlarmHistoryOpen((open) => !open)}>
              <Text className="badge badge-warning">警告 {warningAlarmCount}</Text>
              <Text className="badge badge-error">故障 {errorAlarmCount}</Text>
            </Button>
          </View>
        </>
      )}
    </View>
  );
}

type MetricItem = { id: string; label: string; value: number | null; unit: string; target: number | null };

function MonitorContent({
  session,
  runState,
  showRunDetails,
  metrics,
  hasCo2Reading,
  hasPulseOx,
}: {
  session: DeviceSession;
  runState: RunState;
  showRunDetails: boolean;
  metrics: MetricItem[];
  hasCo2Reading: boolean;
  hasPulseOx: boolean;
}) {
  const status = session.status;
  const sample = session.sample;
  return (
    <>
      <View className={`run-panel surface run-${runState}`}>
        <View className="run-copy">
          <View className="run-badges">
            <Text className={`badge badge-${statusTone(runState)}`}>{headline(runState)}</Text>
            {runState === "running" && <Text className="badge badge-success">CPR 开启</Text>}
          </View>
          <Text className="run-summary">{statusSummary(session)}</Text>
        </View>
        {showRunDetails && (
          <View className="runtime-box">
            <Text className="runtime-label">运行时间</Text>
            <Text className="runtime-value">{formatRuntime(status?.runtimeSeconds ?? 0)}</Text>
          </View>
        )}
      </View>

      {runState === "fault" && (
        <View className="fault-panel" role="alert">
          <View className="fault-heading">
            <Text className="badge badge-error">当前故障</Text>
            <Text className="fault-title">{faultTitle(status?.faultCode ?? 0)}</Text>
          </View>
          <Text className="fault-detail">设备报告运行故障，请检查对应硬件和连接；详细原因可在设备日志中查看。</Text>
        </View>
      )}

      <SectionTitle title="关键监护指标" />
      <View className="metric-list">
        {showRunDetails && (
          <View className="metric-card metric-mode">
            <Text className="metric-label">按压模式</Text>
            <Text className="mode-value">{modeLabel(runState, status?.mode)}</Text>
          </View>
        )}
        {metrics.map((metric) => (
          <View key={metric.id} className={`metric-card ${!isReading(metric.value) ? "metric-invalid" : ""}`}>
            <Text className="metric-label">{metric.label}</Text>
            {metric.target !== null && (
              <View className="metric-target-row"><Text>目标</Text><Text className="metric-target">{formatValue(metric.target)} {metric.unit}</Text></View>
            )}
            <View className={`metric-reading-row ${metric.target !== null ? "with-target" : ""}`}>
              {metric.target !== null && <Text className="actual-label">实际</Text>}
              <Text className="metric-reading"><Text className="metric-value">{formatValue(metric.value)}</Text><Text className="metric-unit">{metric.unit}</Text></Text>
            </View>
          </View>
        ))}
      </View>

      <SectionTitle title="辅助监护传感器" />
      <View className="sensor-list">
        <View className="sensor-card surface">
          <View className="sensor-icon sensor-co2">CO₂</View>
          <View className="sensor-copy">
            <View className="sensor-heading">
              <Text className="sensor-title">呼末 CO₂ 传感器</Text>
              <Text className={`badge ${hasCo2Reading ? "badge-success" : "badge-muted"}`}>{hasCo2Reading ? "实时接收" : "等待数据"}</Text>
            </View>
            <View className="sensor-reading-list">
              <SensorReading value={sample?.etco2Mmhg ?? null} unit="mmHg" label="EtCO₂" />
              <SensorReading value={sample?.respirationRateBpm ?? null} unit="次/分" label="呼吸率" />
            </View>
          </View>
        </View>

        {session.profile.transport === "wifi" && (
          <View className="sensor-card surface">
            <View className="sensor-icon sensor-spo2">SpO₂</View>
            <View className="sensor-copy">
              <View className="sensor-heading">
                <Text className="sensor-title">血氧仪</Text>
                <View className="sensor-badges">
                  <Text className="badge badge-info">仅 Wi-Fi</Text>
                  <Text className={`badge ${hasPulseOx ? "badge-success" : "badge-muted"}`}>{hasPulseOx ? "实时接收" : "等待数据"}</Text>
                </View>
              </View>
              <View className="sensor-reading-list">
                <SensorReading value={sample?.spo2Percent ?? null} unit="%" label="SpO₂" />
                <SensorReading value={sample?.pulseRateBpm ?? null} unit="bpm" label="脉率" />
              </View>
            </View>
          </View>
        )}
      </View>

      <View className="trend-panel surface">
        <View className="trend-heading"><Text className="trend-title">监护曲线</Text>{session.points.length === 0 && <Text className="badge badge-muted">暂无数据</Text>}</View>
        {session.points.length === 0 ? (
          <View className="trend-empty">暂无监护曲线数据</View>
        ) : (
          <View className="chart-list">
            <MetricChart title="按压深度" unit="mm" tone="accent" valueKey="depth" targetKey="targetDepth" points={session.points} />
            <MetricChart title="按压频率" unit="bpm" tone="info" valueKey="rate" targetKey="targetRate" points={session.points} />
            <MetricChart title="潮气量" unit="mL" tone="ok" valueKey="tidalVolume" targetKey="targetTidalVolume" points={session.points} />
            <MetricChart title="EtCO₂" unit="mmHg" tone="warn" valueKey="etco2" points={session.points} />
          </View>
        )}
      </View>
    </>
  );
}

function SensorReading({ value, unit, label }: { value: number | null; unit: string; label: string }) {
  return (
    <View className="sensor-reading-item">
      <Text className="sensor-reading-line"><Text className="sensor-value">{formatValue(value)}</Text><Text className="sensor-unit">{unit}</Text></Text>
      <Text className="sensor-caption">{label}</Text>
    </View>
  );
}

function SectionTitle({ title }: { title: string }) {
  return <View className="section-title-row"><Text className="section-title">{title}</Text><View className="section-line" /></View>;
}

function DeviceVersionPanel({ session }: { session: DeviceSession }) {
  const fields = [
    ["设备固件版本", formatVersion(session.profile.firmware)],
    ["通信协议", formatVersion(session.profile.protocolVersion)],
    ["连接方式", session.profile.transport === "wifi" ? "Wi-Fi" : "蓝牙"],
    ["型号", session.profile.profileId === 1 ? "TS-3003E" : "--"],
    ["设备编号", session.profile.productNumber ?? "未编号"],
  ];
  return (
    <View className="version-panel">
      <View className="version-panel-header"><View className="version-panel-heading"><View className="version-panel-icon"><AppIcon name="info" tone="primary" /></View><Text className="version-panel-title">连接设备版本</Text></View><Text className="version-panel-name">{session.profile.advertisedName || session.profile.alias}</Text></View>
      <View className="version-list">
        {fields.map(([label, value]) => <View key={label} className="version-item"><Text className="version-label">{label}</Text><Text className="version-value">{value}</Text></View>)}
      </View>
    </View>
  );
}

function BatteryDetailsPanel({ details, loading, error, onRefresh }: { details: BatteryDetails | null; loading: boolean; error: string | null; onRefresh: () => void }) {
  const health = details?.stateOfHealthPercent ?? null;
  const remaining = details?.remainingCapacityMah ?? null;
  const fullCharge = details?.fullChargeCapacityMah ?? null;
  const capacityRatio = remaining !== null && fullCharge !== null && fullCharge > 0 ? Math.min(100, Math.max(0, (remaining / fullCharge) * 100)) : 0;
  const healthView = healthPresentation(health);
  const hasDetails = details !== null && Object.values(details).some((value) => value !== null);
  return (
    <View className="battery-page">
      <View className="battery-page-header">
        <View className="battery-page-heading"><View className="version-panel-icon"><AppIcon name="device" tone="primary" /></View><Text className="battery-page-title">电池状态</Text></View>
        <Button className="battery-refresh-button" size="mini" disabled={loading} aria-label={loading ? "正在读取电池状态" : "刷新电池状态"} onClick={onRefresh}>
          <View className="battery-refresh-visual">
            {loading ? <View className="button-spinner" /> : <AppIcon name="refresh" />}
          </View>
        </Button>
      </View>
      {error && <View className="battery-error" role="alert">{error}</View>}
      <View className="battery-detail-list">
        <View className="battery-health-card">
          <Text className="battery-detail-label">健康度</Text>
          <View className="battery-health-content">
            <View className="battery-health-ring" style={{ "--health": `${health ?? 0}%`, "--health-color": healthView.color } as CSSProperties}><View className="battery-health-core"><Text className="battery-health-value">{health ?? "--"}<Text className="battery-health-unit">%</Text></Text></View></View>
            <Text className={`battery-health-caption ${healthView.tone}`}>{healthView.label}</Text>
          </View>
        </View>
        <View className="battery-summary-card">
          <View className="battery-summary-heading"><Text className="battery-detail-label">电池信息</Text><Text className="battery-cycle-inline">循环次数 <Text className="battery-cycle-inline-value">{details?.cycleCount ?? "--"}</Text> 次</Text></View>
          <View className="battery-capacity-row"><Text>当前容量</Text><Text className="battery-capacity-value">{remaining === null ? "--" : <>{remaining}<Text className="battery-capacity-unit"> mAh</Text></>}</Text></View>
          <View className="battery-capacity-track"><View className="battery-capacity-fill" style={{ width: `${capacityRatio}%` }} /></View>
          <View className="battery-capacity-row battery-capacity-muted"><Text>满充容量</Text><Text>{fullCharge === null ? "--" : `${fullCharge} mAh`}</Text></View>
        </View>
      </View>
      {!loading && !error && !hasDetails && <Text className="battery-unavailable">设备暂未提供有效电量计数据。</Text>}
    </View>
  );
}

function headline(state: string): string {
  if (state === "running") return "运行正常";
  if (state === "paused") return "运行暂停";
  if (state === "fault") return "设备故障";
  return "待机中";
}

function formatVersion(value: string | number | null | undefined): string {
  const normalized = String(value ?? "").trim();
  if (!normalized) return "--";
  return /^v/i.test(normalized) ? `V${normalized.slice(1)}` : `V${normalized}`;
}

function statusTone(state: string): string {
  if (state === "running") return "success";
  if (state === "paused") return "warning";
  if (state === "fault") return "error";
  return "muted";
}

function statusSummary(session: DeviceSession): string {
  const status = session.status;
  if (!status) return "设备待机。";
  if (status.state === "fault") return faultTitle(status.faultCode);
  if (status.state === "paused") return "运行已暂停。";
  if (status.state === "running") return status.batteryPercent === null ? "运行中。" : `运行中，电量 ${status.batteryPercent}%。`;
  return status.batteryPercent === null ? "设备待机。" : `设备待机，电量 ${status.batteryPercent}%。`;
}

function faultTitle(code: number): string {
  if (code === 0x0101) return "按压硬件故障";
  if (code === 0x0601) return "从控通信离线";
  return "设备状态数据异常";
}

function shouldShowCprComparison(state?: RunState): boolean {
  return state === "running" || state === "paused";
}

function shouldShowCprMode(state?: RunState): boolean {
  return state === "running" || state === "paused";
}

function modeLabel(state?: RunState, mode?: string): string {
  if (!shouldShowCprMode(state)) return "--";
  if (mode === "continuousCompression") return "持续按压";
  if (mode === "continuousVentilation") return "持续通气";
  if (mode === "child") return "儿童";
  if (mode === "ccv") return "CCV";
  if (mode === "15:2" || mode === "30:2" || mode === "50:2") return mode;
  return "--";
}

function formatValue(value: number | null): string {
  if (!isReading(value)) return "--";
  return Number.isInteger(value) ? String(value) : value.toFixed(1).replace(/\.0+$/, "").replace(/(\.\d*[1-9])0+$/, "$1");
}

function formatRuntime(seconds: number): string {
  const normalized = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(normalized / 60);
  return `${String(minutes).padStart(2, "0")}:${String(normalized % 60).padStart(2, "0")}`;
}

function isReading(value: number | null): value is number {
  return value !== null && Number.isFinite(value);
}

function healthPresentation(percent: number | null): { label: string; tone: string; color: string } {
  if (percent === null) return { label: "等待设备数据", tone: "is-muted", color: "var(--base-300)" };
  if (percent >= 80) return { label: "状态良好", tone: "is-good", color: "var(--success)" };
  if (percent >= 60) return { label: "建议关注", tone: "is-watch", color: "var(--warning)" };
  return { label: "建议维护", tone: "is-poor", color: "var(--error)" };
}
