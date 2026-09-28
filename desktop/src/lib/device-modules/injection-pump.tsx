import { PressureIndicator } from "./infusion-pump";
import DeviceTabPanel from "$lib/components/DeviceTabPanel";
import DeviceWorkspaceHeader from "$lib/components/DeviceWorkspaceHeader";
import { injectionVisualization } from "$lib/injection-visualization";
import "./injection-pump.css";
import DeviceHistoryView from "$lib/components/DeviceHistoryView";
import { useId, useState, type CSSProperties } from "react";
import type { DeviceModule, DeviceModuleViewProps, DeviceModuleUpdate } from "$lib/device-kernel";
import DeviceVersionInfo from "$lib/components/DeviceVersionInfo";
import { useI18n } from "$lib/i18n-react";
import { AlarmLifecycle, type MachineLog } from "$lib/types";
import { injectionBatteryPercent, emptyInjectionState, reduceInjection, injectionModel, injectionAlarmName, injectionRateLimit, injectionValue as value, injectionDuration as duration, INJECTION_MODE_NAMES, INJECTION_MODE_NAMES_EN, INJECTION_DOSE_UNITS, INJECTION_CONCENTRATION_UNITS, type InjectionState, type InjectionChannel } from "$lib/injection-protocol";

function update(state: InjectionState): DeviceModuleUpdate {
  const run = state.status?.state;
  return { state, summary: { runState: run === 1 ? "running" : run === 2 ? "paused" : run === 0 ? "idle" : "unknown", batteryPercent: injectionBatteryPercent(state), alarmCount: state.channels.filter((channel) => channel.live?.connected && (channel.live.alarm ?? 0) !== 0).length, lastSync: state.lastSync } };
}
function alarms(state: InjectionState, english: boolean): MachineLog[] {
  return state.channels.flatMap((channel, index) => {
    const id = channel.live?.alarm ?? 0;
    if (!channel.live?.connected || !id) return [];
    const event = `${String.fromCharCode(65 + index)} · ${injectionAlarmName(id, english)}`;
    return [{ id: `injection-${index}-${id}`, date: new Date().toLocaleDateString(), time: state.lastSync, level: id >= 9 ? "ERROR" as const : "WARN" as const, module: english ? "Syringe pump" : "注射泵", event, summary: event, integrity: "需复核" as const, source: "realtime" as const, alarmLifecycle: AlarmLifecycle.Active, deviceEvent: { code: 0x0300 + index * 32 + id, arg0: 0, arg1: 0 } }];
  });
}
export function InjectionPumpView({ profile, state: raw, onDisconnect, disconnecting, connectionState }: DeviceModuleViewProps) {
  const state = raw as InjectionState;
  const { locale } = useI18n();
  const en = locale !== "zh-CN";
  const tabGroupId = useId();
  const [tab, setTab] = useState<"monitor" | "device" | "logs">("monitor");
  const model = injectionModel(profile.productNumber ?? profile.advertisedName);
  const mismatch = model && state.status && model.channels !== state.status.channelCount;
  return <div className="injection-workspace liquid-device-workspace grid gap-4 sm:gap-5">
    <DeviceWorkspaceHeader
        alias={profile.alias} modelName={model?.model ?? profile.advertisedName}
        batteryPercent={injectionBatteryPercent(state)} chargeState={(["notCharging", "charging", "complete"] as const)[state.status?.chargeState ?? -1] ?? null}
        tabGroupId={tabGroupId} activeTab={tab} onSelectTab={setTab}
        disconnecting={disconnecting} onDisconnect={onDisconnect}
      />
    <DeviceTabPanel groupId={tabGroupId} name="device" activeTab={tab}>
      {tab === "device" && <div className="liquid-detail-panel liquid-surface overflow-hidden rounded-box border border-base-300 shadow-sm"><DeviceVersionInfo profile={profile} modelName={model?.model} /></div>}
    </DeviceTabPanel>
    <DeviceTabPanel groupId={tabGroupId} name="monitor" activeTab={tab}>
      {tab === "monitor" && (!model || mismatch
        ? <div role="alert" className="alert alert-warning">{en ? "Model and channel information could not be verified." : "型号与通道信息不匹配，无法显示监护数据。"}</div>
        : <div className={`injection-channel-grid is-${model.channels}`}>
          {state.channels.slice(0, model.channels).map((channel, index) => connectionState === "connected" && channel.live?.connected ? <ChannelCard key={index} channel={channel} index={index} en={en} online /> : null)}
        </div>)}
    </DeviceTabPanel>
    <DeviceTabPanel groupId={tabGroupId} name="logs" activeTab={tab}>
      <DeviceHistoryView profile={profile} active={tab === "logs" && connectionState === "connected"} connected={connectionState === "connected"} />
    </DeviceTabPanel>
  </div>;
}
function ChannelCard({ channel, index, en, online }: { channel?: InjectionChannel; index: number; en: boolean; online: boolean }) {
  const live = channel?.live, mode = channel?.mode;
  const metrics = injectionVisualization(channel, online);
  const totalVolume = metrics.showData && live?.infused != null && live.vtbi != null ? live.infused + live.vtbi : null;
  const completionPercentage = totalVolume != null && totalVolume > 0 && live?.infused != null ? Math.max(0, Math.min(100, live.infused / totalVolume * 100)) : null;
  const read = (reading: number | null | undefined, unit = "") => value(metrics.showData ? reading : null, unit);
  const time = (reading: number | null | undefined) => duration(metrics.showData ? reading : null);
  const stateLabel = !online ? (en ? "Disconnected" : "连接已断开") : !live ? (en ? "Waiting for data" : "等待数据") : !live.connected ? (en ? "Channel unavailable" : "通道未连接") : live.mode === 6 && live.state === 1 && live.rate === 0 ? (en ? "Waiting interval" : "等待给药") : (en ? ["Idle", "Running", "Paused"] : ["待机", "运行中", "暂停"])[live.state];
  const special = metrics.available && live?.special ? ["", "KVO", "Bolus", en ? "Prime" : "快排"][live.special] : "";
  const rateLabel = live?.special === 1 ? (en ? "KVO rate" : "KVO 速度") : live?.special === 2 ? (en ? "Bolus rate" : "Bolus 速度") : live?.special === 3 ? (en ? "Prime rate" : "快排速度") : live?.mode === 2 ? (en ? "Calculated rate" : "计算速度") : (en ? "Flow rate" : "注射速度");
  const details: string[][] = [];
  if (live?.mode === 1 || live?.mode === 7) details.push([en ? "Rate limit" : "速度上限", read(injectionRateLimit(live.mode, live.syringeSize), "mL/h")]);
  if (live?.mode === 3 || live?.mode === 4) details.push([en ? "Dose rate" : "剂量速度", read(mode?.dose, INJECTION_DOSE_UNITS[mode?.doseUnit ?? -1])], [en ? "Concentration" : "浓度", read(mode?.concentration, INJECTION_CONCENTRATION_UNITS[mode?.concentrationUnit ?? -1])], [en ? "Weight" : "体重", read(mode?.weight, "kg")]);
  if (live?.mode === 3) details.push([en ? "Drug" : "药物", metrics.showData ? channel?.drug || "--" : "--"]);
  if (live?.mode === 6) details.push([en ? "Interval" : "间隔时间", time(mode?.interval)], [en ? "Dose volume" : "每次给药量", read(mode?.intervalVolume, "mL")]);
  const piston = 112 + 236 * (1 - (metrics.fillFraction ?? 1));
  return <section className="injection-channel">
    <div className="infusion-mode-heading">
      <h2>{en ? "Channel" : "通道"} {String.fromCharCode(65 + index)} · {metrics.available && live ? (en ? INJECTION_MODE_NAMES_EN : INJECTION_MODE_NAMES)[live.mode] : "--"}</h2>
      <span className="infusion-mode-heading-line" aria-hidden="true" />
      <span className={`badge badge-soft font-bold ${metrics.running ? "badge-success" : "badge-neutral"}`}>{stateLabel}</span>
      {special && <span className="badge badge-info badge-soft font-bold">{special}</span>}
    </div>
    <div className="infusion-animation-card injection-animation-card">
      <div className={`infusion-animation injection-animation ${metrics.running ? "is-running" : "is-stopped"}`} style={{ "--infusion-progress": `${completionPercentage ?? 0}%`, "--injection-flow-period": `${metrics.flowPeriod}s` } as CSSProperties}>
        <div className="infusion-live-stage injection-live-stage">
          <div className="infusion-countdown" role="timer" aria-live="off"><span>{en ? "Remaining time" : "剩余时间"}</span><strong>{time(live?.remaining)}</strong></div>
          <div className="infusion-set-brand"><span>{en ? "Syringe" : "注射器"}</span><strong>{metrics.syringeLabel}</strong><span>{!metrics.showData ? "--" : metrics.installed ? (en ? "Installed" : "已安装") : (en ? "Not installed" : "未安装")}</span></div>
          <div className="infusion-live-side is-left"><div className="infusion-live-readout is-flow-rate"><span>{rateLabel}</span><strong>{read(live?.rate)}<em>mL/h</em></strong></div></div>
          <div className={`injection-syringe-stage ${!metrics.installed ? "is-unavailable" : ""}`} role="img" aria-label={en ? "Syringe delivery progress" : "注射器注射进度示意"}>
            <svg className="injection-syringe-svg" viewBox="-154 0 594 160" aria-hidden="true">
              <path className="injection-tube-back" d="M374 73 H392 Q414 73 408 100 T435 132" />
              <path className="injection-tube-outline" d="M374 73 H392 Q414 73 408 100 T435 132" />
              {metrics.running && <path className="injection-flow-dashes" d="M374 73 H392 Q414 73 408 100 T435 132" />}
              <rect className="injection-svg-barrel-background" x="110" y="42" width="242" height="62" rx="5" />
              {metrics.fillFraction != null && <rect className="injection-svg-liquid" x={piston} y="44" width={Math.max(0, 350 - piston)} height="58" rx="2" />}
              <g className="injection-svg-plunger" style={{ transform: `translateX(${piston - 112}px)` }}>
                {/* The rigid rod spans the full stroke; its thumb pad stays left of the barrel flange. */}
                <rect className="injection-svg-rod" x="-140" y="68" width="256" height="10" rx="2" />
                <rect className="injection-svg-thumb" x="-147" y="46" width="12" height="54" rx="3" />
                <rect className="injection-svg-seal" x="112" y="44" width="7" height="58" rx="2" />
              </g>
              <image href="/injection-syringe-body.svg" x="102" y="30" width="277" height="86" />
            </svg>
            {live?.mode === 3 && <strong className="injection-drug-label">{metrics.showData ? channel?.drug || "--" : "--"}</strong>}
          </div>
          <div className="infusion-live-side is-right"><PressureIndicator value={live?.pressure ?? null} max={live?.pressureLimit ?? 0} showData={metrics.showData} /></div>
        </div>
        <div className="infusion-volume-progress">
          <div className="infusion-volume-readouts"><div><span>{en ? "Infused" : "累计量"}</span><strong>{read(live?.infused)} <em>mL</em></strong></div><div><span>{en ? "Preset volume" : "预置量"}</span><strong>{read(totalVolume)} <em>mL</em></strong></div></div>
          <span className="infusion-volume-track" aria-hidden="true"><span /></span>
          <div className="flex justify-between gap-3 text-[0.68rem] font-bold text-base-content/50"><span>{completionPercentage == null ? "--" : `${completionPercentage.toFixed(2)}%`}</span><span>{en ? "Remaining" : "剩余"} {read(live?.vtbi, "mL")}</span></div>
        </div>
        {details.length > 0 && <div className="infusion-detail-grid">{details.filter(([label]) => label !== (en ? "Drug" : "药物")).map(([label, reading]) => <div className="infusion-detail-item" key={label}><span>{label}</span><strong>{reading}</strong></div>)}</div>}
        {live?.mode === 5 && <div className="infusion-program-timeline"><header className="flex items-center justify-between gap-3"><h3 className="m-0 text-sm font-extrabold">{en ? "Program stages" : "编程阶段"}</h3><span className="badge badge-primary badge-soft">{!metrics.showData || mode?.stage == null ? "--" : mode.stage + 1} / {metrics.showData ? mode?.stageCount ?? "--" : "--"}</span></header><div className="injection-program-stages">{channel?.stages.slice(0, mode?.stageCount ?? 0).map((stage, i) => <div className={`injection-program-stage ${metrics.showData && mode?.stage === i ? "is-current" : ""}`} key={i}><span>{en ? "Stage" : "阶段"} {i + 1}{metrics.showData && mode?.stage === i ? (en ? " · Current" : " · 当前") : metrics.showData && stage?.enabled === false ? (en ? " · Disabled" : " · 未启用") : ""}</span><strong>{read(stage?.volume, "mL")}</strong><span>{time(stage?.seconds)}</span><span>{read(stage?.rate, "mL/h")}</span></div>)}</div></div>}
      </div>
    </div>
  </section>;
}


export const injectionPumpDeviceModule: DeviceModule = {
  id: "tsyd-injection-pump",
  matches: (profile) => profile.profileId === 3,
  displayName: (_profile, locale) => locale === "zh-CN" ? "微量注射泵" : "Syringe Pump",
  createInitialState: () => update(emptyInjectionState()),
  reduce: (raw, event) => {
    const state = raw as InjectionState & { logs?: MachineLog[] };
    if (event.type === "log") {
      const log = event.payload;
      return update({ ...state, logs: [{ id: `injection-log-${event.receivedAt.getTime()}-${log.code}`,
        date: event.receivedAt.toLocaleDateString("zh-CN"), time: event.receivedAt.toLocaleTimeString("zh-CN"),
        level: log.level, module: log.module, event: log.eventName, summary: log.summary,
        integrity: "需复核", source: "realtime", alarmLifecycle: log.alarmLifecycle,
        deviceEvent: { code: log.code, arg0: log.arg0, arg1: log.arg1 } }, ...(state.logs ?? [])].slice(0, 200) } as InjectionState & { logs: MachineLog[] });
    }
    return update(event.type === "injection" ? reduceInjection(state, event.payload, event.receivedAt.getTime()) : state);
  },
  logs: (state) => (state as InjectionState & { logs?: MachineLog[] }).logs ?? [],
  alarms: (state, locale) => { const active = alarms(state as InjectionState, locale !== "zh-CN"); return { logs: (state as InjectionState & { logs?: MachineLog[] }).logs ?? [], currentAlarms: active, currentAlarm: active.find((alarm) => alarm.level === "ERROR") ?? active[0] ?? null }; },
  View: InjectionPumpView,
};
