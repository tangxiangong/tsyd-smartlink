import { useEffect, useMemo, useState } from "react";
import { Button, Image, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { AppIcon } from "../../components/app-icon/app-icon";
import {
  DeviceWorkspaceHeader,
  type DeviceWorkspaceTab,
} from "../../components/device-workspace-header/device-workspace-header";
import { RealtimeAlarmCenter } from "../../components/realtime-alarm-center/realtime-alarm-center";
import {
  infusionAlarmLevel,
  infusionAlarmName,
} from "../../protocol/infusion-protocol";
import {
  INFUSION_MODE_LABELS,
  INFUSION_RUN_STATE_LABELS,
  INFUSION_SPECIAL_LABELS,
  calculateInfusionVisualization,
  calculateProgramPresetVolume,
  formatInfusionDuration,
  infusionModeSupportsDropRate,
  resolveInfusionRemainingSeconds,
} from "../../services/infusion-pump";
import { infusionPumpDisplayModel } from "../../services/device-identification";
import type {
  DeviceSession,
  InfusionProgramStage,
  InfusionPumpTelemetry,
  MachineLog,
  RunState,
} from "../../services/types";
import { disconnectSession } from "../../services/device-controller";
import { userFacingErrorText } from "../../services/user-facing-error";
import "./infusion-pump-workspace.css";

export function InfusionPumpWorkspace({ session }: { session: DeviceSession }) {
  const routeTab = Taro.getCurrentInstance().router?.params.tab;
  const [activeTab, setActiveTab] = useState<"monitor" | "device">(
    routeTab === "device" ? "device" : "monitor",
  );
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState("");
  const telemetry = session.infusionTelemetry;
  const currentAlarm = useMemo(
    () => createInfusionCurrentAlarm(telemetry?.faultCode ?? 0, session.lastSync),
    [session.lastSync, telemetry?.faultCode],
  );
  const modelName = infusionPumpDisplayModel(
    session.profile.productNumber,
    session.profile.advertisedName,
    "输液泵",
  );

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
      void Taro.redirectTo({ url: "/pages/infusion-logs/infusion-logs" });
      return;
    }
    setActiveTab(tab);
  }

  return (
    <View className="workspace infusion-workspace">
      <DeviceWorkspaceHeader
        session={session}
        activeTab={activeTab}
        disconnecting={disconnecting}
        showBattery={false}
        modelName={modelName}
        onSelectTab={selectWorkspaceTab}
        onDisconnect={() => void handleDisconnect()}
      />
      {disconnectError && <View className="disconnect-error" role="alert">{disconnectError}</View>}

      {activeTab === "monitor" ? (
        telemetry
          ? <InfusionMonitor telemetry={telemetry} />
          : <View className="empty-workspace surface"><Text className="empty-workspace-title">尚未收到设备状态</Text></View>
      ) : (
        <InfusionDevicePanel session={session} modelName={modelName} />
      )}
      <RealtimeAlarmCenter logs={session.liveLogs} currentAlarm={currentAlarm} />
    </View>
  );
}

function InfusionMonitor({ telemetry }: { telemetry: InfusionPumpTelemetry }) {
  const displayTelemetry = useMemo(() => telemetry.mode === "program" && telemetry.specialState === null
    ? { ...telemetry, presetVolumeMl: calculateProgramPresetVolume(telemetry.programStages) }
    : telemetry, [telemetry]);
  const metrics = useMemo(() => calculateInfusionVisualization(displayTelemetry), [displayTelemetry]);
  const isStandby = displayTelemetry.runState === "idle";
  const modeTitle = isStandby ? INFUSION_RUN_STATE_LABELS.idle : INFUSION_MODE_LABELS[displayTelemetry.mode];
  const specialLabel = displayTelemetry.specialState
    ? INFUSION_SPECIAL_LABELS[displayTelemetry.specialState]
    : null;
  const showRunState = !isStandby && !(specialLabel && displayTelemetry.runState === "running");

  return (
    <View className="infusion-monitor">
      <View className="infusion-mode-heading">
        <View className="infusion-mode-accent" />
        <Text className="infusion-mode-title">{modeTitle}</Text>
        <View className="infusion-mode-line" />
        {specialLabel && <Text className="badge badge-info">{specialLabel}</Text>}
        {showRunState && (
          <Text className={`badge badge-${runStateTone(displayTelemetry.runState)}`}>
            {INFUSION_RUN_STATE_LABELS[displayTelemetry.runState]}
          </Text>
        )}
      </View>
      <View className={`infusion-live-panel surface is-${displayTelemetry.runState}`}>
        <InfusionVisualization telemetry={displayTelemetry} metrics={metrics} standby={isStandby} />
        {!isStandby && <ModeDetails telemetry={displayTelemetry} />}
        {!isStandby && displayTelemetry.mode === "program" && (
          <ProgramStageTimeline telemetry={displayTelemetry} />
        )}
      </View>
    </View>
  );
}

function InfusionVisualization({
  telemetry,
  metrics,
  standby,
}: {
  telemetry: InfusionPumpTelemetry;
  metrics: ReturnType<typeof calculateInfusionVisualization>;
  standby: boolean;
}) {
  const remainingSeconds = resolveInfusionRemainingSeconds(telemetry);
  const liquidHeight = Math.max(0, Math.min(100, 100 - metrics.completionPercentage));
  return (
    <View className="infusion-visualization">
      {!standby && (
        <View className="infusion-countdown">
          <Text>剩余时间</Text>
          <Text className="infusion-countdown-value">{formatInfusionDuration(remainingSeconds)}</Text>
        </View>
      )}
      <View className="infusion-brand">
        <Text>输液器品牌</Text>
        <Text className="infusion-brand-value">
          {standby ? "--" : `${telemetry.infusionSetBrand} · ${telemetry.dropFactorDropsPerMl} 滴/mL`}
        </Text>
      </View>
      {!standby && (
        <View className="infusion-primary-values">
          <ValueReadout label="流速" value={telemetry.flowRateMlPerHour.toFixed(1)} unit="mL/h" />
          {!standby && infusionModeSupportsDropRate(telemetry.mode) && (
            <ValueReadout label="滴速" value={metrics.dropsPerMinute.toFixed(0)} unit="滴/分" align="right" />
          )}
        </View>
      )}
      <View className="infusion-apparatus-stage">
        <InfusionApparatus
          dropIntervalSeconds={metrics.dropIntervalSeconds}
          liquidPercentage={liquidHeight}
          running={!standby && telemetry.runState === "running"}
          showLiquid={!standby}
        />
        {!standby && telemetry.mode === "drugLibrary" && (
          <Text className="infusion-drug-name">{telemetry.drug}</Text>
        )}
      </View>
      <View className="infusion-vitals-row">
        <PressureBar telemetry={telemetry} standby={standby} />
        <View className="infusion-vitals-divider" />
        <TemperatureReadout telemetry={telemetry} standby={standby} />
      </View>

      {!standby && (
        <View className="infusion-volume-progress">
          <View className="infusion-volume-values">
            <ValueReadout label="累计量" value={telemetry.accumulatedVolumeMl.toFixed(2)} unit="mL" />
            <ValueReadout label="预置量" value={telemetry.presetVolumeMl.toFixed(0)} unit="mL" align="right" />
          </View>
          <View className="infusion-volume-track"><View style={{ width: `${metrics.completionPercentage}%` }} /></View>
          <View className="infusion-volume-meta">
            <Text>{metrics.completionPercentage.toFixed(2)}%</Text>
            <Text>剩余 {metrics.remainingVolumeMl.toFixed(2)} mL</Text>
          </View>
        </View>
      )}
    </View>
  );
}

function InfusionApparatus({
  dropIntervalSeconds,
  liquidPercentage,
  running,
  showLiquid,
}: {
  dropIntervalSeconds: number;
  liquidPercentage: number;
  running: boolean;
  showLiquid: boolean;
}) {
  const [motionTimeMs, setMotionTimeMs] = useState(() => Date.now());

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setMotionTimeMs(Date.now()), 50);
    return () => clearInterval(timer);
  }, [running]);

  const periodMs = Math.max(80, dropIntervalSeconds * 1_000);
  const dropPhase = (motionTimeMs % periodMs) / periodMs;
  const dropVisible = running && showLiquid && dropPhase < 0.42;
  const dropProgress = Math.min(1, dropPhase / 0.42);

  return (
    <View className="infusion-apparatus">
      {showLiquid && (
        <View
          className="infusion-bottle-liquid-fill"
          style={{ height: `${Math.max(0, Math.min(100, liquidPercentage)) * 0.63}%` }}
        />
      )}
      <Image
        className="infusion-apparatus-image"
        src="/assets/infusion-pump-apparatus.svg"
        mode="aspectFit"
        aria-label="输液瓶、S 形输液管与滴管"
      />
      {showLiquid && <View className="infusion-chamber-liquid-fill" />}
      {dropVisible && (
        <View
          className="infusion-chamber-drop"
          style={{
            opacity: Math.min(1, dropProgress * 5, (1 - dropProgress) * 6),
            top: `${33.7 + dropProgress * 18.5}%`,
          }}
        />
      )}
    </View>
  );
}

function ValueReadout({ label, value, unit, align = "left" }: { label: string; value: string; unit: string; align?: "left" | "right" }) {
  return (
    <View className={`infusion-value-readout is-${align}`}>
      <Text className="infusion-value-label">{label}</Text>
      <Text className="infusion-value"><Text>{value}</Text><Text className="infusion-value-unit">{unit}</Text></Text>
    </View>
  );
}

function PressureBar({ telemetry, standby }: { telemetry: InfusionPumpTelemetry; standby: boolean }) {
  const pressure = telemetry.pressureKpa;
  const hasPressure = pressure !== null && telemetry.pressureScaleMaxKpa > 0;
  const percentage = pressure === null || telemetry.pressureScaleMaxKpa <= 0
    ? 0
    : Math.max(0, Math.min(100, pressure / telemetry.pressureScaleMaxKpa * 100));
  const active = percentage < 33 ? "low" : percentage < 67 ? "medium" : "high";
  return (
    <View className="infusion-pressure">
      <Text className="infusion-value-label">压力</Text>
      {standby || !hasPressure ? <Text className="infusion-empty-value">--</Text> : (
        <View className="pressure-scale">
          <View className="pressure-band">
            <View className="is-low" /><View className="is-medium" /><View className="is-high" />
            <View className="pressure-marker" style={{ left: `${percentage}%` }} />
          </View>
          <View className="pressure-labels">
            <Text className={active === "low" ? "is-active" : ""}>低</Text>
            <Text className={active === "medium" ? "is-active" : ""}>中</Text>
            <Text className={active === "high" ? "is-active" : ""}>高</Text>
          </View>
        </View>
      )}
    </View>
  );
}

function TemperatureReadout({ telemetry, standby }: { telemetry: InfusionPumpTelemetry; standby: boolean }) {
  return (
    <View className="infusion-temperature">
      <View className="temperature-icon"><View className="temperature-column"><View className="temperature-mercury" /></View><View className="temperature-bulb" /></View>
      <View className="temperature-values">
        <View><Text>设置</Text><Text>{standby ? "--" : formatOptionalNumber(telemetry.heaterSetTemperatureC, 1)}{!standby && telemetry.heaterSetTemperatureC !== null && <Text> ℃</Text>}</Text></View>
        <View><Text>当前</Text><Text>{standby ? "--" : formatOptionalNumber(telemetry.heaterCurrentTemperatureC, 1)}{!standby && telemetry.heaterCurrentTemperatureC !== null && <Text> ℃</Text>}</Text></View>
      </View>
    </View>
  );
}

function ModeDetails({ telemetry }: { telemetry: InfusionPumpTelemetry }) {
  const details: Array<{ label: string; value: string }> = [];
  if (telemetry.mode === "weight" || telemetry.mode === "drugLibrary") {
    details.push(
      { label: "药物浓度", value: formatOptionalMeasurement(telemetry.drugConcentrationMgPerMl, 1, "mg/mL") },
      { label: "剂量速度", value: formatOptionalMeasurement(telemetry.doseRateMicrogramsPerKgMinute, 1, "μg/kg/min") },
      { label: "体重", value: formatOptionalMeasurement(telemetry.weightKg, 1, "kg") },
    );
  }
  if (telemetry.mode === "timeVolume") {
    details.push(
      { label: "输注总时间", value: formatInfusionDuration(telemetry.totalInfusionTimeSeconds) },
      { label: "已输注时间", value: formatInfusionDuration(telemetry.infusedTimeSeconds) },
    );
  }
  if (details.length === 0) return null;
  return (
    <View className="infusion-mode-details">
      {details.map((detail) => (
        <View key={detail.label} className="infusion-mode-detail">
          <Text>{detail.label}</Text><Text>{detail.value}</Text>
        </View>
      ))}
    </View>
  );
}

function ProgramStageTimeline({ telemetry }: { telemetry: InfusionPumpTelemetry }) {
  const [inspectedStage, setInspectedStage] = useState<number | null>(null);
  const currentIndex = Math.max(0, telemetry.programStages.findIndex((stage) => stage.id === telemetry.currentStage));
  const current = telemetry.programStages[currentIndex];
  const inspected = telemetry.programStages.find((stage) => stage.id === inspectedStage);
  const progress = telemetry.configuredStages > 1
    ? (Math.max(1, telemetry.currentStage) - 1) / (telemetry.configuredStages - 1) * 100
    : 0;
  return (
    <View className="program-timeline-section">
      <View className="program-heading">
        <Text>阶段进度</Text>
        <Text className="badge badge-info">阶段 {telemetry.currentStage}/{telemetry.configuredStages}</Text>
      </View>
      <View className="program-delay"><Text>阶段延时</Text><Text>{formatInfusionDuration(telemetry.stageDelaySeconds)}</Text></View>
      <View className="program-track">
        <View className="program-rail"><View style={{ width: `${progress}%` }} /></View>
        <View className="program-stage-list">
          {telemetry.programStages.map((stage) => {
            const state = stage.id < telemetry.currentStage ? "complete" : stage.id === telemetry.currentStage ? "current" : "pending";
            return (
              <Button
                key={stage.id}
                className={`program-stage is-${state}`}
                aria-label={`阶段 ${stage.id}`}
                onClick={() => state !== "current" && setInspectedStage(inspectedStage === stage.id ? null : stage.id)}
              >
                {stage.id}
              </Button>
            );
          })}
        </View>
        {inspected && inspected.id !== telemetry.currentStage && (
          <StageParameters stage={inspected} tooltip />
        )}
      </View>
      {current && <StageParameters stage={current} />}
    </View>
  );
}

function StageParameters({ stage, tooltip = false }: { stage: InfusionProgramStage; tooltip?: boolean }) {
  return (
    <View className={tooltip ? "program-stage-tooltip" : "program-current-stage"} role={tooltip ? "tooltip" : undefined}>
      <View className="program-stage-parameter-heading"><Text>阶段 {stage.id}</Text>{!tooltip && <Text>当前阶段</Text>}</View>
      <View className="program-stage-parameters">
        <View><Text>预置量</Text><Text>{stage.volumeMl} mL</Text></View>
        <View><Text>时间</Text><Text>{formatInfusionDuration(stage.durationSeconds)}</Text></View>
        <View><Text>流速</Text><Text>{stage.flowRateMlPerHour} mL/h</Text></View>
      </View>
    </View>
  );
}

function InfusionDevicePanel({ session, modelName }: { session: DeviceSession; modelName: string }) {
  const fields = [
    ["型号", modelName],
    ["设备固件版本", formatVersion(session.profile.firmware)],
    ["通信协议", formatVersion(session.profile.protocolVersion)],
    ["连接方式", session.profile.transport === "wifi" ? "Wi-Fi" : "蓝牙"],
    ["设备编号", session.profile.productNumber ?? "未编号"],
  ];
  return (
    <View className="device-panel surface infusion-device-panel">
      <View className="version-panel-header">
        <View className="version-panel-heading">
          <View className="version-panel-icon"><AppIcon name="info" tone="primary" /></View>
          <Text className="version-panel-title">连接设备版本</Text>
        </View>
        <Text className="version-panel-name">{session.profile.advertisedName || session.profile.alias}</Text>
      </View>
      <View className="version-list">
        {fields.map(([label, value], index) => (
          <View key={label} className={`version-item ${index < 4 ? "is-bordered" : ""}`}><Text className="version-label">{label}</Text><Text className="version-value">{value}</Text></View>
        ))}
      </View>
    </View>
  );
}

function runStateTone(runState: RunState): string {
  if (runState === "running") return "success";
  if (runState === "paused") return "warning";
  if (runState === "fault") return "error";
  return "muted";
}

function formatVersion(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "--";
  return String(value);
}

function formatOptionalNumber(value: number | null, digits: number): string {
  return value === null ? "--" : value.toFixed(digits);
}

function formatOptionalMeasurement(value: number | null, digits: number, unit: string): string {
  return value === null ? "--" : `${value.toFixed(digits)} ${unit}`;
}

export function createInfusionCurrentAlarm(
  faultCode: number,
  lastSync: string,
  receivedAt = new Date(),
): MachineLog | null {
  if (!Number.isInteger(faultCode) || faultCode <= 0 || faultCode > 19) return null;
  const event = infusionAlarmName(faultCode);
  return {
    id: `infusion-current-alarm-${faultCode}`,
    date: receivedAt.toLocaleDateString("zh-CN"),
    time: lastSync,
    level: infusionAlarmLevel(faultCode),
    module: "输液泵",
    event,
    summary: `当前设备报警：${event}`,
    integrity: "需复核",
    source: "realtime",
    deviceEvent: { code: 0x0200 + faultCode, arg0: 0, arg1: 0 },
  };
}
