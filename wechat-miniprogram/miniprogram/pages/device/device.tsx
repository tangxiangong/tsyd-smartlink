import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Button, ScrollView, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { AppChrome } from "../../components/app-chrome/app-chrome";
import { AppIcon } from "../../components/app-icon/app-icon";
import { MetricChart } from "../../components/metric-chart/metric-chart";
import type { BatteryChargeState, BatteryDetails, DeviceSession, RunState } from "../../services/types";
import { getBatteryDetails } from "../../services/device-controller";
import { userFacingErrorText } from "../../services/user-facing-error";
import { getAlarmCount, setActiveSession } from "../../state/app-store";
import { useAppStore } from "../../state/use-app-store";
import "./device.css";

export default function DevicePage() {
  const snapshot = useAppStore();
  const [alarmsOpen, setAlarmsOpen] = useState(false);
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
        {!session ? <EmptyWorkspace /> : (
          <DeviceWorkspace session={session} alarmsOpen={alarmsOpen} onToggleAlarms={() => setAlarmsOpen((open) => !open)} />
        )}
      </ScrollView>
    </AppChrome>
  );
}

function EmptyWorkspace() {
  return (
    <View className="empty-workspace surface">
      <View className="empty-workspace-icon">
        <AppIcon name="devices" tone="primary" />
      </View>
      <Text className="empty-workspace-title">未选择设备</Text>
      <Button className="primary-button" onClick={() => void Taro.redirectTo({ url: "/pages/overview/overview" })}>
        设备
      </Button>
    </View>
  );
}

function DeviceWorkspace({
  session,
  alarmsOpen,
  onToggleAlarms,
}: {
  session: DeviceSession;
  alarmsOpen: boolean;
  onToggleAlarms: () => void;
}) {
  const status = session.status;
  const batteryTransport = session.profile.transport;
  const batteryAddress = session.profile.address;
  const [activeTab, setActiveTab] = useState<"monitor" | "device">("monitor");
  const [batteryDetails, setBatteryDetails] = useState<BatteryDetails | null>(null);
  const [batteryLoading, setBatteryLoading] = useState(false);
  const [batteryError, setBatteryError] = useState<string | null>(null);
  const batteryRequestGeneration = useRef(0);
  const sample = session.sample;
  const targets = session.targets;
  const runState = status?.state ?? "idle";
  const showRunDetails = runState !== "idle";
  const alarms = session.liveLogs.filter((log) => log.level === "WARN" || log.level === "ERROR");
  const metrics = useMemo(
    () => [
      {
        id: "depth",
        label: "按压深度",
        value: sample?.depthMm ?? null,
        unit: "mm",
        target: targets?.targetDepthMm ?? null,
      },
      {
        id: "rate",
        label: "按压频率",
        value: sample?.rateBpm ?? null,
        unit: "bpm",
        target: targets?.targetRateBpm ?? null,
      },
      {
        id: "tidal",
        label: "潮气量",
        value: sample?.tidalVolumeMl ?? null,
        unit: "mL",
        target: targets?.targetTidalVolumeMl ?? null,
      },
    ],
    [sample, targets],
  );

  const loadBattery = useCallback(async () => {
    const generation = ++batteryRequestGeneration.current;
    setBatteryLoading(true);
    setBatteryError(null);
    setBatteryDetails(null);
    try {
      const details = await getBatteryDetails({ transport: batteryTransport, address: batteryAddress });
      if (batteryRequestGeneration.current === generation) setBatteryDetails(details);
    } catch (error) {
      if (batteryRequestGeneration.current === generation) {
        setBatteryError(userFacingErrorText(error, "batteryRead"));
      }
    } finally {
      if (batteryRequestGeneration.current === generation) setBatteryLoading(false);
    }
  }, [batteryAddress, batteryTransport]);

  useEffect(() => {
    if (activeTab !== "device") return;
    void loadBattery();
    return () => {
      batteryRequestGeneration.current += 1;
    };
  }, [activeTab, loadBattery]);

  return (
    <View className="workspace">
      <View className="workspace-header">
        <View className="workspace-heading-copy">
          <Text className="workspace-alias">{session.profile.alias}</Text>
          <Text className="workspace-title">心肺复苏机监护</Text>
        </View>
        <View className="workspace-tools">
          <Battery
            percent={status?.batteryPercent ?? null}
            chargeState={status?.chargeState ?? null}
          />
          <Button className="workspace-log-button" onClick={() => void Taro.redirectTo({ url: "/pages/logs/logs" })}>
            <AppIcon name="clipboard-list" />
            <Text>日志</Text>
          </Button>
        </View>
      </View>

      <View className="workspace-tabs">
        <Button className={`workspace-tab ${activeTab === "monitor" ? "workspace-tab-active" : ""}`} onClick={() => setActiveTab("monitor")}>监护</Button>
        <Button className={`workspace-tab ${activeTab === "device" ? "workspace-tab-active" : ""}`} onClick={() => setActiveTab("device")}>设备</Button>
      </View>

      {activeTab === "monitor" ? <>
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
        <View className="fault-panel">
          <View className="fault-heading">
            <Text className="badge badge-error">当前故障</Text>
            <Text className="fault-title">{faultTitle(status?.faultCode ?? 0)}</Text>
          </View>
          <Text className="fault-detail">设备报告运行故障，请检查对应硬件和连接；详细原因可在日志页中查看。</Text>
        </View>
      )}

      {alarms.length > 0 && (
        <View className="alarm-panel surface">
          <View className="alarm-heading" onClick={onToggleAlarms}>
            <View>
              <Text className="alarm-title">本次连接故障与警告</Text>
              <Text className="alarm-summary">共 {getAlarmCount(session)} 条</Text>
            </View>
            <Text className="alarm-toggle">{alarmsOpen ? "收起" : "查看全部"}</Text>
          </View>
          {alarmsOpen && (
            <View className="alarm-list">
              {alarms.map((alarm) => (
                <View key={alarm.id} className="alarm-row">
                  <Text className={`badge badge-${alarm.level === "ERROR" ? "error" : "warning"}`}>
                    {alarm.level === "ERROR" ? "故障" : "警告"}
                  </Text>
                  <View className="alarm-copy">
                    <Text className="alarm-event">{alarm.event}</Text>
                    <Text className="alarm-text">{alarm.summary}</Text>
                  </View>
                  <Text className="alarm-time">{alarm.time}</Text>
                </View>
              ))}
            </View>
          )}
        </View>
      )}

      <SectionTitle title="关键监护指标" />
      <View className="metric-grid">
        {showRunDetails && (
          <View className="metric-card metric-mode">
            <Text className="metric-label">按压模式</Text>
            <Text className="mode-value">{modeLabel(runState, status?.mode)}</Text>
          </View>
        )}
        {metrics.map((metric) => (
          <View key={metric.id} className={`metric-card ${metric.value === null ? "metric-invalid" : ""}`}>
            <Text className="metric-label">{metric.label}</Text>
            {metric.target !== null && (
              <View className="metric-target-row">
                <Text>目标</Text>
                <Text className="metric-target">{formatValue(metric.target)} {metric.unit}</Text>
              </View>
            )}
            <View className={`metric-reading-row ${metric.target !== null ? "with-target" : ""}`}>
              {metric.target !== null && <Text className="actual-label">实际</Text>}
              <View className="metric-reading">
                <Text className="metric-value">{formatValue(metric.value)}</Text>
                <Text className="metric-unit">{metric.unit}</Text>
              </View>
            </View>
          </View>
        ))}
      </View>

      <SectionTitle title="辅助传感器" />
      <View className="sensor-grid">
        <View className="sensor-card surface">
          <View className="sensor-icon sensor-co2">CO₂</View>
          <View className="sensor-copy">
            <View className="sensor-heading">
              <Text className="sensor-title">呼末 CO₂ 传感器</Text>
              <Text className={`badge ${sample?.etco2Mmhg !== null && sample?.etco2Mmhg !== undefined ? "badge-success" : "badge-muted"}`}>
                {sample?.etco2Mmhg !== null && sample?.etco2Mmhg !== undefined ? "接收中" : "等待数据"}
              </Text>
            </View>
            <View className="sensor-reading">
              <Text className="sensor-value">{formatValue(sample?.etco2Mmhg ?? null)}</Text>
              <Text className="sensor-unit">mmHg</Text>
            </View>
            <Text className="sensor-caption">EtCO₂</Text>
          </View>
        </View>

        {session.profile.transport === "wifi" && (
          <View className="sensor-card surface">
            <View className="sensor-icon sensor-spo2">SpO₂</View>
            <View className="sensor-copy">
              <View className="sensor-heading">
                <Text className="sensor-title">血氧仪</Text>
                <Text className="badge badge-info">仅 WiFi</Text>
              </View>
              <View className="pulse-readings">
                <View>
                  <Text className="pulse-value">{formatValue(sample?.spo2Percent ?? null)}</Text>
                  <Text className="sensor-unit">%</Text>
                  <Text className="sensor-caption">SpO₂</Text>
                </View>
                <View>
                  <Text className="pulse-value">{formatValue(sample?.pulseRateBpm ?? null)}</Text>
                  <Text className="sensor-unit">bpm</Text>
                  <Text className="sensor-caption">脉率</Text>
                </View>
              </View>
            </View>
          </View>
        )}
      </View>

      <View className="trend-panel surface">
        <View className="trend-heading">
          <Text className="trend-title">监护曲线</Text>
          {session.points.length === 0 && <Text className="badge badge-muted">暂无数据</Text>}
        </View>
        {session.points.length === 0 ? (
          <View className="trend-empty">暂无监护曲线数据</View>
        ) : (
          <View className="chart-grid">
            <MetricChart title="按压深度" unit="mm" tone="accent" valueKey="depth" targetKey="targetDepth" points={session.points} />
            <MetricChart title="按压频率" unit="bpm" tone="info" valueKey="rate" targetKey="targetRate" points={session.points} />
            <MetricChart title="潮气量" unit="mL" tone="ok" valueKey="tidalVolume" targetKey="targetTidalVolume" points={session.points} />
            <MetricChart title="EtCO₂" unit="mmHg" tone="warn" valueKey="etco2" points={session.points} />
          </View>
        )}
      </View>

      </> : (
        <View className="device-panel surface">
          <DeviceVersionPanel session={session} />
          <BatteryDetailsPanel
            details={batteryDetails}
            loading={batteryLoading}
            error={batteryError}
            onRefresh={() => void loadBattery()}
          />
        </View>
      )}
    </View>
  );
}

function SectionTitle({ title }: { title: string }) {
  return (
    <View className="section-title-row">
      <Text className="section-title">{title}</Text>
      <View className="section-line" />
    </View>
  );
}

function Battery({
  percent,
  chargeState,
}: {
  percent: number | null;
  chargeState: BatteryChargeState | null;
}) {
  const charging = chargeState === "charging";
  const complete = chargeState === "complete";
  return (
    <View className={`battery ${charging ? "battery-charging" : ""}`}>
      <View className="battery-shell">
        <View className="battery-fill" style={{ width: `${percent ?? 0}%` }} />
        {(charging || complete) && (
          <Text className={`battery-state-mark ${complete ? "battery-state-complete" : ""}`}>
            {complete ? "✓" : "ϟ"}
          </Text>
        )}
      </View>
      <Text>{percent === null ? "--" : `${percent}%`}</Text>
    </View>
  );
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
      <View className="version-panel-header">
        <View className="version-panel-icon"><AppIcon name="info" tone="primary" /></View>
        <Text className="version-panel-title">连接设备版本</Text>
        <Text className="version-panel-name">{session.profile.advertisedName || session.profile.alias}</Text>
      </View>
      <View className="version-grid">
        {fields.map(([label, value]) => (
          <View key={label} className="version-item">
            <Text className="version-label">{label}</Text>
            <Text className="version-value">{value}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function BatteryDetailsPanel({
  details,
  loading,
  error,
  onRefresh,
}: {
  details: BatteryDetails | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
}) {
  const health = details?.stateOfHealthPercent ?? null;
  const remaining = details?.remainingCapacityMah ?? null;
  const fullCharge = details?.fullChargeCapacityMah ?? null;
  const capacityRatio = remaining !== null && fullCharge !== null && fullCharge > 0
    ? Math.min(100, Math.max(0, Math.round((remaining / fullCharge) * 100)))
    : 0;

  return (
    <View className="battery-page">
      <View className="battery-page-header">
        <View className="battery-page-heading">
          <View className="version-panel-icon"><AppIcon name="cpr-device" tone="primary" /></View>
          <Text className="battery-page-title">电池状态</Text>
        </View>
        <Button className="battery-refresh-button" disabled={loading} onClick={onRefresh}>
          <AppIcon name="refresh" />
          <Text>{loading ? "读取中…" : "刷新"}</Text>
        </Button>
      </View>

      {error && <Text className="battery-error">电池详情读取失败：{error}</Text>}

      <View className="battery-detail-grid">
        <View className="battery-health-card">
          <View className="battery-health-ring" style={{ "--health": `${health ?? 0}%` } as CSSProperties}>
            <View className="battery-health-core">
              <Text className="battery-health-value">{health ?? "--"}<Text className="battery-health-unit">%</Text></Text>
              <Text className="battery-detail-label">健康度</Text>
            </View>
          </View>
          <Text className="battery-health-caption">{health === null ? "等待设备数据" : health >= 80 ? "状态良好" : health >= 60 ? "建议关注" : "建议维护"}</Text>
        </View>

        <View className="battery-summary-card">
          <View className="battery-summary-heading">
            <Text className="battery-detail-label">电池信息</Text>
            <Text className="battery-cycle-inline">循环次数 <Text className="battery-cycle-inline-value">{details?.cycleCount ?? "--"}</Text> 次</Text>
          </View>
          <View className="battery-capacity-row">
            <Text>当前容量</Text>
            <Text className="battery-capacity-value">{remaining ?? "--"} <Text>mAh</Text></Text>
          </View>
          <View className="battery-capacity-track"><View className="battery-capacity-fill" style={{ width: `${capacityRatio}%` }} /></View>
          <View className="battery-capacity-row battery-capacity-muted">
            <Text>满充容量</Text>
            <Text>{fullCharge ?? "--"} mAh</Text>
          </View>
        </View>
      </View>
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
  if (!status) return "等待设备状态。";
  if (status.state === "fault") return faultTitle(status.faultCode);
  if (status.state === "paused") return "运行已暂停。";
  if (status.state === "running") {
    return status.batteryPercent === null ? "运行中。" : `运行中，电量 ${status.batteryPercent}%。`;
  }
  return status.batteryPercent === null ? "设备待机。" : `设备待机，电量 ${status.batteryPercent}%。`;
}

function faultTitle(code: number): string {
  if (code === 0x0101) return "按压硬件故障";
  if (code === 0x0601) return "从控通信离线";
  return "设备状态数据异常";
}

/** Standby and fault monitoring must not carry the previous compression mode. */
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
  if (value === null || !Number.isFinite(value)) return "--";
  return Number.isInteger(value)
    ? String(value)
    : value.toFixed(1).replace(/\.0+$/, "").replace(/(\.\d*[1-9])0+$/, "$1");
}

function formatRuntime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}
