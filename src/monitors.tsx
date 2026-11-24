import { computed } from "nsh";
import {
  CprMonitorPanel,
  InfusionMonitorPanel,
  SyringeMonitorPanel,
  type CprMetric,
  type CprSensor,
  type MetricReading,
  type PressureReading,
  type PumpReading,
  type ReadingLine,
  type TrendSeries,
} from "tsyd-smartlink/native";
import syringe from "../shared/assets/injection-syringe-body.svg";
import { cprRealtimeState, type CprModuleState } from "./lib/device-modules/cpr-state";
import {
  calculateInfusionVisualization, calculateProgramPresetVolume, formatInfusionCountdown, infusionVisibleParameterIds,
  localizedParameter, modeLabelKeys, parameterDefinitions, parseInfusionDuration, runStateLabelKeys,
  specialStateDefinitions, type InfusionPumpState,
} from "./lib/device-modules/infusion-pump-state";
import { formatRuntime } from "./lib/format";
import {
  injectionDuration, injectionModel, injectionRateLimit, injectionValue, INJECTION_CONCENTRATION_UNITS,
  INJECTION_DOSE_UNITS, INJECTION_MODE_NAMES, INJECTION_MODE_NAMES_EN, type InjectionChannel, type InjectionState,
} from "./lib/injection-protocol";
import { injectionVisualization } from "./lib/injection-visualization";
import type { ConnectionKind } from "./lib/types";
import type { Preferences, Translate } from "./preferences";

const unknown = "--";
const reading = (id: string, label: string, value: string, unit?: string, detail?: string): MetricReading =>
  ({ id, label, value, unit, detail });
const row = (id: string, label: string, value: string): ReadingLine => ({ id, label, value });
const finite = (value: number | null | undefined) => value != null && Number.isFinite(value) ? value : null;
const display = (value: number | null | undefined) => (
  value == null || !Number.isFinite(value) ? unknown : String(Number(value.toFixed(1)))
);

const cprTones = { ok: "success", warn: "warning", error: "destructive", idle: "muted" } as const;
const readingTones = { ok: "success", warn: "warning", invalid: "destructive" } as const;
const infusionTones = { running: "success", idle: "muted", paused: "warning", fault: "destructive" } as const;
const trendKinds = [
  { kind: "depth", label: "realtime.depth", unit: "mm" },
  { kind: "rate", label: "realtime.rate", unit: "bpm" },
  { kind: "tidalVolume", label: "realtime.tidalVolume", unit: "mL" },
  { kind: "etco2", label: null, unit: "mmHg" },
] as const;

function trendSeries(t: Translate): TrendSeries[] {
  return trendKinds.map(({ kind, label, unit }) => {
    const name = label ? t(label) : "EtCO₂";
    return { kind, label: name, unit, accessibilityLabel: t("trend.chartLabel", { label: name }) };
  });
}

function auxiliarySensors(state: CprModuleState, wifi: boolean, t: Translate): CprSensor[] {
  const sample = state.sample;
  function sensor(id: string, title: string, marker: string, readings: MetricReading[], wifiLabel?: string): CprSensor {
    const receiving = readings.some(reading => reading.value !== unknown);
    return {
      id, title, marker, wifiLabel, readings,
      status: { label: t(receiving ? "sensor.receiving" : "sensor.waiting"), tone: receiving ? "success" : "muted" },
    };
  }

  const sensors = [sensor("capnography", t("sensor.etco2Sensor"), "CO₂", [
    reading("etco2", "EtCO₂", display(sample?.etco2Mmhg), "mmHg"),
    reading("respiration", t("sensor.respirationRate"), display(sample?.respirationRateBpm), t("sensor.respirationRateUnit")),
  ])];
  if (wifi) {
    sensors.push(sensor("oximetry", t("sensor.pulseOximeter"), "SpO₂", [
      reading("oxygen", "SpO₂", display(sample?.spo2Percent), "%"),
      reading("pulse", t("sensor.pulseRate"), display(sample?.pulseRateBpm), "bpm"),
    ], t("sensor.wifiOnly")));
  }
  return sensors;
}

// TSX 负责提供本地化文字和会话读数。布局、动效及曲线由 Rust 挂载。
export function CprMonitor(props: { state: CprModuleState; transport: ConnectionKind; t: Translate }) {
  const realtime = computed(() => cprRealtimeState(props.state, props.t));
  const summary = computed(() => {
    const state = realtime();
    return {
      headline: { label: state.headline, tone: cprTones[state.headlineStatus] },
      running: state.running ? { label: props.t("realtime.cprOn"), tone: "success" as const } : null,
      runtime: state.runtimeSeconds === null || state.runState === "idle"
        ? null
        : row("runtime", props.t("realtime.runtime"), formatRuntime(state.runtimeSeconds)),
      fault: state.fault
        ? {
          status: {
            label: props.t(state.headlineStatus === "warn" ? "realtime.warning" : "realtime.currentFault"),
            tone: state.headlineStatus === "warn" ? "warning" as const : "destructive" as const,
          },
          title: state.fault.title,
          detail: state.fault.detail,
        }
        : null,
    };
  });
  const metrics = computed(() => {
    const state = realtime();
    const readings: CprMetric[] = state.metrics.map(metric => ({
      reading: reading(metric.id, metric.label, metric.value, metric.unit),
      tone: readingTones[metric.status],
      target: metric.target
        ? row("target", props.t("realtime.targetLabel"), metric.target.replace(/^(目标|设定|Target)\s*/, ""))
        : null,
    }));
    if (state.runState !== null && state.runState !== "idle") {
      readings.unshift({ reading: reading("mode", props.t("realtime.mode"), state.mode), tone: "primary" });
    }
    return readings;
  });
  const chartLabels = computed(() => ({
    title: props.t("trend.title"),
    none: props.t("trend.none"),
    empty: props.t("trend.empty"),
    noReadings: props.t("trend.noReadings"),
    reading: props.t("trend.reading"),
    target: props.t("realtime.targetLabel"),
  }));

  return <CprMonitorPanel
    summary={summary()}
    metricsTitle={props.t("realtime.keyMetrics")}
    actualLabel={props.t("realtime.actualLabel")}
    readings={metrics()}
    sensorsTitle={props.t("sensor.title")}
    sensors={auxiliarySensors(props.state, props.transport === "wifi", props.t)}
    trendLabels={chartLabels()}
    points={props.state.points}
    series={trendSeries(props.t)}
  />;
}

const primaryInfusionParameters = new Set([
  "flowRate", "remainingTime", "presetVolume", "accumulatedVolume", "pressure", "infusionSetBrand", "dropRate",
  "heaterSetTemperature", "heaterCurrentTemperature", "drug", "stageDelay",
]);

function pressureReading(t: Translate, observed: number | null | undefined, observedLimit: number | null | undefined): PressureReading {
  const value = finite(observed);
  const limit = finite(observedLimit);
  return {
    label: t("infusion.parameter.pressure"),
    value,
    limit,
    low: t("infusion.pressure.low"),
    medium: t("infusion.pressure.medium"),
    high: t("infusion.pressure.high"),
    description: value !== null && limit !== null && limit > 0 ? t("infusion.pressureLabel", { value, max: limit }) : null,
  };
}

function infusionReading(state: InfusionPumpState, preferences: Preferences): PumpReading {
  const { t, locale } = preferences;
  const observed = state.telemetry;
  const telemetry = observed.mode === "program" && observed.specialState === null && observed.configuredStages > 0 && observed.programStages.length === observed.configuredStages
    ? { ...observed, presetVolumeMl: calculateProgramPresetVolume(observed.programStages) }
    : observed;
  const show = state.live && telemetry.runState !== null && telemetry.runState !== "idle";
  const running = show && telemetry.runState === "running";
  const visualization = calculateInfusionVisualization(telemetry);
  const definitions = parameterDefinitions(telemetry, visualization);
  const parameters = infusionVisibleParameterIds(telemetry.mode ?? "volume").map(id => localizedParameter(definitions[id], locale()));
  const get = (id: keyof ReturnType<typeof parameterDefinitions>) => {
    const value = parameters.find(parameter => parameter.id === id);
    return show && value?.value.trim() ? value : undefined;
  };
  const value = (id: keyof ReturnType<typeof parameterDefinitions>) => get(id)?.value ?? unknown;
  const withUnit = (id: keyof ReturnType<typeof parameterDefinitions>) => {
    const definition = get(id);
    return definition && definition.value !== unknown ? [definition.value, definition.unit].filter(Boolean).join(" ") : unknown;
  };
  const special = telemetry.specialState;
  const remaining = value("remainingTime");
  const remainingSeconds = parseInfusionDuration(remaining);
  const completion = show && telemetry.presetVolumeMl !== null && telemetry.presetVolumeMl > 0 ? finite(visualization.completionPercentage) : null;
  const hasTemperature = parameters.some(parameter => parameter.id === "heaterSetTemperature" || parameter.id === "heaterCurrentTemperature");
  const stage = telemetry.currentStage;
  const stageCount = telemetry.configuredStages;
  const brand = telemetry.infusionSetBrand.trim();
  // 品牌由长文本报文更新，滴系数由实时遥测独立更新。
  const dropFactor = telemetry.dropFactorDropsPerMl;
  const factor = dropFactor !== null && Number.isFinite(dropFactor) && dropFactor > 0
    ? `${dropFactor} ${locale() === "zh-CN" ? "滴/mL" : "drops/mL"}` : "";
  const setBrand = show ? [brand, factor].filter(Boolean).join(" · ") || unknown : unknown;

  return {
    id: 0,
    title: telemetry.runState === "idle" ? t("infusion.status.idle") : telemetry.mode ? t(modeLabelKeys[telemetry.mode]) : unknown,
    state: telemetry.runState !== null && telemetry.runState !== "idle" && !(special && telemetry.runState === "running")
      ? { label: t(runStateLabelKeys[telemetry.runState]), tone: infusionTones[telemetry.runState] } : null,
    special: special ? { label: t(specialStateDefinitions[special].labelKey), tone: specialStateDefinitions[special].tone } : null,
    active: show,
    installed: true,
    rate: reading("rate", t("infusion.parameter.flowRate"), value("flowRate"), "mL/h"),
    drops: show && parameters.some(parameter => parameter.id === "dropRate")
      ? reading("drops", t("infusion.parameter.dropRate"), value("dropRate"), t("infusion.dropUnit")) : null,
    temperature: hasTemperature ? [
      row("set-temperature", t("infusion.temperature.set"), withUnit("heaterSetTemperature")),
      row("current-temperature", t("infusion.temperature.current"), withUnit("heaterCurrentTemperature")),
    ] : [],
    temperatureLabel: hasTemperature ? t("infusion.parameter.heaterTemperature") : null,
    remainingLabel: t("infusion.parameter.remainingTime"),
    remaining: remainingSeconds === null ? remaining : formatInfusionCountdown(remainingSeconds),
    countdownSeconds: running ? remainingSeconds : null,
    brand: row("brand", t("infusion.parameter.infusionSetBrand"), setBrand),
    drug: show && telemetry.mode === "drugLibrary" ? value("drug") : null,
    diagramLabel: show ? t("infusion.animationLabel", {
      flowRate: (telemetry.flowRateMlPerHour?.toFixed(1) ?? unknown), dropRate: (visualization.dropsPerMinute?.toFixed(0) ?? unknown),
      accumulated: (telemetry.accumulatedVolumeMl?.toFixed(2) ?? unknown), preset: (telemetry.presetVolumeMl?.toFixed(0) ?? unknown),
    }) : telemetry.runState === "idle" ? t("infusion.status.idle") : unknown,
    flowMs: running && visualization.dropIntervalSeconds !== null && visualization.dropIntervalSeconds > 0
      ? finite(visualization.dropIntervalSeconds * 1000) : null,
    fillFraction: completion === null ? null : 1 - completion / 100,
    pressure: pressureReading(t, show ? telemetry.pressureKpa : null, show ? telemetry.pressureScaleMaxKpa : null),
    volumes: [
      reading("accumulated", t("infusion.parameter.accumulatedVolume"), show ? (telemetry.accumulatedVolumeMl?.toFixed(2) ?? unknown) : unknown, "mL"),
      reading("preset", t("infusion.parameter.presetVolume"), show ? (telemetry.presetVolumeMl?.toFixed(0) ?? unknown) : unknown, "mL"),
    ],
    volumeRemaining: completion === null ? unknown : t("infusion.remainingVolume", { value: (visualization.remainingVolumeMl?.toFixed(2) ?? unknown) }),
    completion,
    completionLabel: completion === null ? unknown : `${completion.toFixed(2)}%`,
    details: show ? parameters.filter(parameter => !primaryInfusionParameters.has(parameter.id)).map(parameter =>
      row(parameter.id, t(parameter.labelKey), withUnit(parameter.id)),
    ) : [],
    program: show && telemetry.mode === "program" ? {
      title: t("infusion.program.stageParameters"),
      status: t("infusion.program.currentSummary", { current: stage > 0 ? stage : unknown, total: stageCount > 0 ? stageCount : unknown }),
      delay: row("stage-delay", t("infusion.parameter.stageDelay"), value("stageDelay")),
      progress: stage > 0 && stageCount > 1 ? (stage - 1) / (stageCount - 1) * 100 : null,
      stages: telemetry.programStages.map(current => {
        const state = stage > 0 && current.id === stage ? "current" : stage > 0 && current.id < stage ? "complete" : "pending";
        return {
          id: current.id,
          title: t("infusion.program.stageNumber", { stage: current.id }),
          state,
          stateLabel: t(`infusion.program.${state}`),
          readings: [
            row("volume", t("infusion.parameter.presetVolume"), current.volume || unknown),
            row("time", t("infusion.program.time"), current.time || unknown),
            row("rate", t("infusion.parameter.flowRate"), current.flowRate || unknown),
          ],
        };
      }),
    } : null,
  };
}

export function InfusionMonitor(props: { state: InfusionPumpState; preferences: Preferences }) {
  return <InfusionMonitorPanel reading={infusionReading(props.state, props.preferences)} />;
}

function syringeReading(channel: InjectionChannel, index: number, english: boolean, t: Translate): PumpReading {
  const { live, mode } = channel;
  const metrics = injectionVisualization(channel, true);
  const label = (zh: string, en: string) => english ? en : zh;
  const state = !live ? label("等待数据", "Waiting for data")
    : live.mode === 6 && live.state === 1 && live.rate === 0 ? label("等待给药", "Waiting interval")
      : [label("待机", "Idle"), label("运行中", "Running"), label("暂停", "Paused")][live.state] ?? unknown;
  const program = metrics.available && live
    ? (english ? INJECTION_MODE_NAMES_EN : INJECTION_MODE_NAMES)[live.mode] ?? unknown
    : unknown;
  const special = metrics.available && live?.special ? ["", "KVO", "Bolus", label("快排", "Prime")][live.special] : "";
  const rateLabel = live?.special === 1 ? label("KVO 速度", "KVO rate") : live?.special === 2 ? label("Bolus 速度", "Bolus rate") : live?.special === 3
    ? label("快排速度", "Prime rate") : live?.mode === 2 ? label("计算速度", "Calculated rate") : label("注射速度", "Flow rate");
  const read = (value: number | null | undefined, unit = "") => injectionValue(metrics.showData ? value : null, unit);
  const time = (value: number | null | undefined) => injectionDuration(metrics.showData ? value : null);
  const total = live?.infused != null && live?.vtbi != null ? live.infused + live.vtbi : null;
  const completion = metrics.showData && total !== null && total > 0 && live?.infused != null
    ? finite(Math.min(100, Math.max(0, live.infused / total * 100))) : null;
  const details: ReadingLine[] = [];
  if (live?.mode === 1 || live?.mode === 7) {
    details.push(row("rate-limit", label("速度上限", "Rate limit"), read(injectionRateLimit(live.mode, live.syringeSize), "mL/h")));
  }
  if (live?.mode === 3 || live?.mode === 4) {
    details.push(
      row("dose", label("剂量速度", "Dose rate"), read(mode?.dose, INJECTION_DOSE_UNITS[mode?.doseUnit ?? -1])),
      row("concentration", label("浓度", "Concentration"), read(mode?.concentration, INJECTION_CONCENTRATION_UNITS[mode?.concentrationUnit ?? -1])),
      row("weight", label("体重", "Weight"), read(mode?.weight, "kg")),
    );
  }
  if (live?.mode === 6) {
    details.push(
      row("interval", label("间隔时间", "Interval"), time(mode?.interval)),
      row("dose-volume", label("每次给药量", "Dose volume"), read(mode?.intervalVolume, "mL")),
    );
  }
  return {
    id: index,
    title: `${label("通道", "Channel")} ${String.fromCharCode(65 + index)} · ${program}`,
    state: { label: state, tone: metrics.running ? "success" : "muted" },
    special: special ? { label: special, tone: "info" } : null,
    active: metrics.showData,
    installed: metrics.installed,
    rate: reading("rate", rateLabel, read(live?.rate), "mL/h"),
    temperature: [],
    remainingLabel: label("剩余时间", "Remaining time"),
    remaining: time(live?.remaining),
    brand: row("brand", label("注射器", "Syringe"), metrics.syringeLabel === "unknown" ? unknown : metrics.syringeLabel),
    setup: !metrics.showData ? unknown : metrics.installed ? label("已安装", "Installed") : label("未安装", "Not installed"),
    drug: live?.mode === 3 ? metrics.showData ? channel.drug || unknown : unknown : null,
    diagramLabel: label("注射器注射进度示意", "Syringe delivery progress"),
    flowMs: metrics.running ? finite(metrics.flowPeriod * 1000) : null,
    fillFraction: finite(metrics.fillFraction),
    pressure: pressureReading(t, metrics.showData ? live?.pressure : null, metrics.showData ? live?.pressureLimit : null),
    volumes: [
      reading("infused", label("累计量", "Infused"), read(live?.infused), "mL"),
      reading("preset", label("预置量", "Preset volume"), read(total), "mL"),
    ],
    volumeRemaining: `${label("剩余", "Remaining")} ${read(live?.vtbi, "mL")}`,
    completion,
    completionLabel: completion === null ? unknown : `${completion.toFixed(2)}%`,
    details,
    program: live?.mode === 5 ? {
      title: label("编程阶段", "Program stages"),
      status: metrics.showData && mode?.stage != null ? `${mode.stage + 1} / ${mode.stageCount ?? unknown}` : unknown,
      stages: channel.stages.slice(0, mode?.stageCount ?? 0).map((stage, index) => {
        const current = metrics.showData && mode?.stage === index;
        const disabled = metrics.showData && stage?.enabled === false;
        const status = current ? label(" · 当前", " · Current")
          : disabled ? label(" · 未启用", " · Disabled") : "";
        return {
          id: index + 1,
          title: `${label("阶段", "Stage")} ${index + 1}${status}`,
          state: current ? "current" : "pending",
          stateLabel: current ? label("当前", "Current") : disabled ? label("未启用", "Disabled") : "",
          readings: [
            row("volume", t("infusion.parameter.presetVolume"), read(stage?.volume, "mL")),
            row("time", t("infusion.program.time"), time(stage?.seconds)),
            row("rate", t("infusion.parameter.flowRate"), read(stage?.rate, "mL/h")),
          ],
        };
      }),
    } : null,
  };
}

export function SyringeMonitor(props: { state: InjectionState; model: string; productNumber: string | null; online: boolean; preferences: Preferences }) {
  const english = () => props.preferences.locale() !== "zh-CN";
  const model = computed(() => injectionModel(props.productNumber ?? props.model));
  const valid = () => model() !== null && (!props.state.status || props.state.status.channelCount === model()?.channels);
  const readings = computed(() => {
    if (!props.online || !valid()) return [];
    return props.state.channels.slice(0, model()?.channels ?? 0).flatMap((channel, index) =>
      channel.live?.connected ? [syringeReading(channel, index, english(), props.preferences.t)] : [],
    );
  });
  return <SyringeMonitorPanel
    readings={readings()}
    problem={valid() ? null : {
      label: english() ? "Model and channel information could not be verified." : "型号与通道信息不匹配，无法显示监护数据。",
      tone: "warning",
    }}
    apparatusUrl={syringe.url}
  />;
}
