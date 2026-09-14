import { PressureIndicator } from "./infusion-pump";
import BatteryIndicator from "$lib/components/BatteryIndicator";
import { injectionVisualization } from "$lib/injection-visualization";
import { INJECTION_PREVIEW_ID, INJECTION_PREVIEW_STORAGE, createInjectionPreviewLogs, useInjectionPreview } from "$lib/injection-preview";
import "./injection-pump.css";
import AppIcon from "$lib/components/AppIcon";
import DeviceHistoryView from "$lib/components/DeviceHistoryView";
import { useMemo, useState, type CSSProperties } from "react";
import type { DeviceModule, DeviceModuleViewProps, DeviceModuleUpdate } from "$lib/device-kernel";
import DeviceVersionInfo from "$lib/components/DeviceVersionInfo";
import { useI18n } from "$lib/i18n-react";
import { AlarmLifecycle, type MachineLog } from "$lib/types";
import { injectionBatteryPercent, emptyInjectionState, reduceInjection, injectionModel, injectionAlarmName, injectionRateLimit, injectionValue as value, injectionDuration as duration, INJECTION_MODE_NAMES, INJECTION_MODE_NAMES_EN, INJECTION_DOSE_UNITS, INJECTION_CONCENTRATION_UNITS, type InjectionState, type InjectionChannel } from "$lib/injection-protocol";

function update(state: InjectionState): DeviceModuleUpdate {
  const run = state.status?.state;
  return { state, summary: { runState: run === 1 ? "running" : run === 2 ? "paused" : run === 0 ? "idle" : "unknown", batteryPercent: injectionBatteryPercent(state), alarmCount: state.channels.filter((channel) => (channel.live?.alarm ?? 0) !== 0).length, lastSync: state.lastSync } };
}
function alarms(state: InjectionState, english: boolean): MachineLog[] {
  return state.channels.flatMap((channel, index) => {
    const id = channel.live?.alarm ?? 0;
    if (!id) return [];
    const event = `${String.fromCharCode(65 + index)} · ${injectionAlarmName(id, english)}`;
    return [{ id: `injection-${index}-${id}`, date: new Date().toLocaleDateString(), time: state.lastSync, level: id >= 9 ? "ERROR" as const : "WARN" as const, module: english ? "Syringe pump" : "注射泵", event, summary: event, integrity: "需复核" as const, source: "realtime" as const, alarmLifecycle: AlarmLifecycle.Active, deviceEvent: { code: 0x0300 + index * 32 + id, arg0: 0, arg1: 0 } }];
  });
}
export function InjectionPumpView({ profile, state: raw, onDisconnect, disconnecting, connectionState }: DeviceModuleViewProps) {
  const isPreview = profile.sessionId === INJECTION_PREVIEW_ID;
  const preview = useInjectionPreview(isPreview);
  const previewLogs = useMemo(() => ({ logs: createInjectionPreviewLogs(), storage: INJECTION_PREVIEW_STORAGE }), []);
  const state = isPreview ? preview.state : raw as InjectionState;
  const { locale, t } = useI18n();
  const en = locale !== "zh-CN";
  const [tab, setTab] = useState<"monitor" | "device" | "logs">("monitor");
  const model = injectionModel(isPreview ? preview.model : profile.productNumber ?? profile.advertisedName);
  const displayProfile = isPreview ? { ...profile, advertisedName: preview.model, productNumber: preview.model } : profile;
  const mismatch = model && state.status && model.channels !== state.status.channelCount;
  return <div className="injection-workspace liquid-device-workspace grid gap-4 sm:gap-5">
    <header className="liquid-workspace-header liquid-surface overflow-hidden rounded-box border border-base-300 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-5">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="m-0 truncate text-2xl font-extrabold tracking-[-0.025em] text-primary sm:text-3xl">{isPreview ? (en ? `${preview.count}-channel Syringe Pump` : `${preview.count}通道注射泵`) : profile.alias}</h1>
            <span className="badge badge-info badge-soft badge-sm font-bold">{model?.model ?? profile.advertisedName}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-3">
          <BatteryIndicator
            percent={injectionBatteryPercent(state)}
            chargeState={(["notCharging", "charging", "complete"] as const)[state.status?.chargeState ?? -1] ?? null}
          />
          <div role="tablist" className="liquid-tab-switcher flex flex-wrap rounded-xl p-1" aria-label={en ? "Device pages" : "设备页面"}>
            {(["monitor", "device", "logs"] as const).map((item) => (
              <button key={item} role="tab" className={`liquid-tab-button min-h-10 rounded-lg px-4 text-sm font-bold ${tab === item ? "liquid-tab-button-active text-primary" : "text-base-content/55 hover:text-base-content"}`} aria-selected={tab === item} onClick={() => setTab(item)}>
                {t(item === "monitor" ? "device.monitorTab" : item === "device" ? "device.deviceTab" : "device.logsTab")}
              </button>
            ))}
          </div>
          <button className="btn btn-ghost min-h-10 gap-2 px-3 font-bold text-error hover:bg-error/10" type="button" disabled={disconnecting} onClick={onDisconnect}>
            {disconnecting ? <span className="loading loading-spinner loading-sm" /> : <AppIcon name="disconnect" className="size-5" />}
            <span>{t(disconnecting ? "device.disconnecting" : "device.disconnect")}</span>
          </button>
        </div>
      </div>
    </header>
    {tab === "logs" ? null : tab === "device" ? <div className="liquid-detail-panel liquid-surface overflow-hidden rounded-box border border-base-300 shadow-sm"><DeviceVersionInfo profile={displayProfile} modelName={model?.model} /></div>
      : !model || mismatch ? <div role="alert" className="alert alert-warning">{en ? "Model and channel information could not be verified." : "型号与通道信息不匹配，无法显示监护数据。"}</div>
      : <div className={`injection-channel-grid is-${model.channels}`}>
        {state.channels.slice(0, model.channels).map((channel, index) => <ChannelCard key={index} channel={channel} index={index} en={en} online={connectionState === "connected"} />)}
      </div>}
    {isPreview && tab === "monitor" && <InjectionPreviewControls preview={preview} en={en} />}
    <div className={tab === "logs" ? "" : "hidden"}><DeviceHistoryView profile={displayProfile} active={tab === "logs" && connectionState === "connected"} connected={connectionState === "connected"} previewData={isPreview ? previewLogs : undefined} /></div>
  </div>;
}
function ChannelCard({ channel, index, en, online }: { channel?: InjectionChannel; index: number; en: boolean; online: boolean }) {
  const live = channel?.live, mode = channel?.mode;
  const metrics = injectionVisualization(channel, online);
  const totalVolume = metrics.available && live?.infused != null && live.vtbi != null ? live.infused + live.vtbi : null;
  const completionPercentage = totalVolume != null && totalVolume > 0 && live?.infused != null ? Math.max(0, Math.min(100, live.infused / totalVolume * 100)) : null;
  const read = (reading: number | null | undefined, unit = "") => value(metrics.available ? reading : null, unit);
  const time = (reading: number | null | undefined) => duration(metrics.available ? reading : null);
  const stateLabel = !online ? (en ? "Disconnected" : "连接已断开") : !live ? (en ? "Waiting for data" : "等待数据") : !live.connected ? (en ? "Channel unavailable" : "通道未连接") : live.mode === 6 && live.state === 1 && live.rate === 0 ? (en ? "Waiting interval" : "等待给药") : (en ? ["Idle", "Running", "Paused"] : ["待机", "运行中", "暂停"])[live.state];
  const special = metrics.available && live?.special ? ["", "KVO", "Bolus", en ? "Prime" : "快排"][live.special] : "";
  const rateLabel = live?.special === 1 ? (en ? "KVO rate" : "KVO 速度") : live?.special === 2 ? (en ? "Bolus rate" : "Bolus 速度") : live?.special === 3 ? (en ? "Prime rate" : "快排速度") : live?.mode === 2 ? (en ? "Calculated rate" : "计算速度") : (en ? "Flow rate" : "注射速度");
  const details: string[][] = [];
  if (live?.mode === 1 || live?.mode === 7) details.push([en ? "Rate limit" : "速度上限", read(injectionRateLimit(live.mode, live.syringeSize), "mL/h")]);
  if (live?.mode === 3 || live?.mode === 4) details.push([en ? "Dose rate" : "剂量速度", read(mode?.dose, INJECTION_DOSE_UNITS[mode?.doseUnit ?? -1])], [en ? "Concentration" : "浓度", read(mode?.concentration, INJECTION_CONCENTRATION_UNITS[mode?.concentrationUnit ?? -1])], [en ? "Weight" : "体重", read(mode?.weight, "kg")]);
  if (live?.mode === 3) details.push([en ? "Drug" : "药物", metrics.available ? channel?.drug || "--" : "--"]);
  if (live?.mode === 6) details.push([en ? "Interval" : "间隔时间", time(mode?.interval)], [en ? "Dose volume" : "每次给药量", read(mode?.intervalVolume, "mL")]);
  const piston = 112 + 236 * (1 - (metrics.fillFraction ?? 1));
  const alarm = metrics.available ? live?.alarm : 0;
  return <section className="injection-channel">
    <div className="infusion-mode-heading">
      <h2>{en ? "Channel" : "通道"} {String.fromCharCode(65 + index)} · {metrics.available && live ? (en ? INJECTION_MODE_NAMES_EN : INJECTION_MODE_NAMES)[live.mode] : "--"}</h2>
      <span className="infusion-mode-heading-line" aria-hidden="true" />
      <span className={`badge badge-soft font-bold ${metrics.running ? "badge-success" : "badge-neutral"}`}>{stateLabel}</span>
      {special && <span className="badge badge-info badge-soft font-bold">{special}</span>}
    </div>
    {!!alarm && <div className="alert alert-error mt-3" role="alert">{injectionAlarmName(alarm, en)}</div>}
    <div className={`infusion-animation-card injection-animation-card ${alarm ? "has-alarm" : ""}`}>
      <div className={`infusion-animation injection-animation ${metrics.running ? "is-running" : "is-stopped"}`} style={{ "--infusion-progress": `${completionPercentage ?? 0}%`, "--injection-flow-period": `${metrics.flowPeriod}s` } as CSSProperties}>
        <div className="infusion-live-stage injection-live-stage">
          <div className="infusion-countdown" role="timer" aria-live="off"><span>{en ? "Remaining time" : "剩余时间"}</span><strong>{time(live?.remaining)}</strong></div>
          <div className="infusion-set-brand"><span>{en ? "Syringe" : "注射器"}</span><strong>{metrics.available ? channel?.brand || "--" : "--"} · {read(live?.syringeSize, "mL")}</strong><span>{!metrics.available ? "" : metrics.installed ? (en ? "Installed" : "已安装") : (en ? "Not installed" : "未安装")}</span></div>
          <div className="infusion-live-side is-left"><div className="infusion-live-readout is-flow-rate"><span>{rateLabel}</span><strong>{read(live?.rate)}<em>mL/h</em></strong></div></div>
          <div className={`injection-syringe-stage ${!metrics.installed ? "is-unavailable" : ""}`} role="img" aria-label={en ? "Syringe delivery progress" : "注射器注射进度示意"}>
            <svg className="injection-syringe-svg" viewBox="-154 0 594 160" aria-hidden="true">
              <path className="injection-tube-back" d="M374 73 H392 Q414 73 408 100 T435 132" />
              <path className="injection-tube-outline" d="M374 73 H392 Q414 73 408 100 T435 132" />
              {metrics.running && <path className="injection-flow-dashes" d="M374 73 H392 Q414 73 408 100 T435 132" />}
              <rect className="injection-svg-body" x="110" y="42" width="242" height="62" rx="5" />
              {metrics.fillFraction != null && <rect className="injection-svg-liquid" x={piston} y="44" width={Math.max(0, 350 - piston)} height="58" rx="2" />}
              <g className="injection-svg-plunger" style={{ transform: `translateX(${piston - 112}px)` }}>
                {/* The rigid rod spans the full stroke; its thumb pad stays left of the barrel flange. */}
                <rect className="injection-svg-rod" x="-140" y="68" width="256" height="10" rx="2" />
                <rect className="injection-svg-thumb" x="-147" y="46" width="12" height="54" rx="3" />
                <rect className="injection-svg-seal" x="112" y="44" width="7" height="58" rx="2" />
              </g>
              <path className="injection-svg-highlight" d="M125 95 H339" />
              {Array.from({ length: 17 }, (_, i) => <path className="injection-svg-scale" key={i} d={`M${126 + i * 13} 43 v${i % 4 === 0 ? 17 : 9}`} />)}
              <rect className="injection-svg-thumb" x="103" y="32" width="8" height="82" rx="3" />
              <path className="injection-svg-body" d="M352 62 H367 V84 H352 Z M367 68 H377 V78 H367 Z" />
            </svg>
            {live?.mode === 3 && <strong className="injection-drug-label">{metrics.available ? channel?.drug || "--" : "--"}</strong>}
          </div>
          <div className="infusion-live-side is-right"><PressureIndicator value={live?.pressure ?? null} max={live?.pressureLimit ?? 0} showData={metrics.available} /></div>
        </div>
        <div className="infusion-volume-progress">
          <div className="infusion-volume-readouts"><div><span>{en ? "Infused" : "累计量"}</span><strong>{read(live?.infused)} <em>mL</em></strong></div><div><span>{en ? "Preset volume" : "预置量"}</span><strong>{read(totalVolume)} <em>mL</em></strong></div></div>
          <span className="infusion-volume-track" aria-hidden="true"><span /></span>
          <div className="flex justify-between gap-3 text-[0.68rem] font-bold text-base-content/50"><span>{completionPercentage == null ? "--" : `${completionPercentage.toFixed(2)}%`}</span><span>{en ? "Remaining" : "剩余"} {read(live?.vtbi, "mL")}</span></div>
        </div>
        {details.length > 0 && <div className="infusion-detail-grid">{details.filter(([label]) => label !== (en ? "Drug" : "药物")).map(([label, reading]) => <div className="infusion-detail-item" key={label}><span>{label}</span><strong>{reading}</strong></div>)}</div>}
        {metrics.available && live?.mode === 5 && <div className="infusion-program-timeline"><header className="flex items-center justify-between gap-3"><h3 className="m-0 text-sm font-extrabold">{en ? "Program stages" : "编程阶段"}</h3><span className="badge badge-primary badge-soft">{mode?.stage == null ? "--" : mode.stage + 1} / {mode?.stageCount ?? "--"}</span></header><div className="injection-program-stages">{channel?.stages.slice(0, mode?.stageCount ?? 0).map((stage, i) => <div className={`injection-program-stage ${mode?.stage === i ? "is-current" : ""}`} key={i}><span>{en ? "Stage" : "阶段"} {i + 1}{mode?.stage === i ? (en ? " · Current" : " · 当前") : stage?.enabled === false ? (en ? " · Disabled" : " · 未启用") : ""}</span><strong>{read(stage?.volume, "mL")}</strong><span>{time(stage?.seconds)}</span><span>{read(stage?.rate, "mL/h")}</span></div>)}</div></div>}
      </div>
    </div>
  </section>;
}

function InjectionPreviewControls({ preview, en }: { preview: ReturnType<typeof useInjectionPreview>; en: boolean }) {
  const [open, setOpen] = useState(false);
  const live = preview.state.channels[preview.channel].live!;
  const previewVolume = 40;
  const progress = Math.round(Math.max(0, Math.min(100, (1 - (live.vtbi ?? previewVolume) / previewVolume) * 100)));
  const selectProgress = (percent: number) => preview.patch({
    vtbi: previewVolume * (1 - percent / 100),
    infused: 10 + previewVolume * percent / 100,
    remaining: live.rate ? Math.round(previewVolume * (1 - percent / 100) / live.rate * 3600) : null,
    state: percent === 100 ? 0 : live.state,
  });
  return <div className="injection-test-float">
    {open && <div className="injection-test-panel" role="region" aria-label={en ? "Mode switch" : "模式切换"}>
      <div className="injection-test-heading"><strong>{en ? "Mode switch" : "模式切换"}</strong><button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)} aria-label={en ? "Collapse" : "收起浮窗"}><AppIcon name="close" className="size-4" /></button></div>
      <div className="injection-test-target">
        <label><span>{en ? "Model" : "型号"}</span><select value={preview.count} onChange={(event) => preview.setCount(Number(event.target.value))}>{[1, 2, 3].map((count) => <option key={count} value={count}>{`TS-1002${["A", "B", "C"][count - 1]}H`}</option>)}</select></label>
        <label><span>{en ? "Channel" : "通道"}</span><select value={preview.channel} onChange={(event) => preview.setChannel(Number(event.target.value))}>{Array.from({ length: preview.count }, (_, index) => <option key={index} value={index}>{en ? "Channel" : "通道"} {String.fromCharCode(65 + index)}</option>)}</select></label>
      </div>
      <div className="injection-test-group"><span>{en ? "Mode" : "注射模式"}</span><div className="injection-test-options is-modes">{(en ? INJECTION_MODE_NAMES_EN : INJECTION_MODE_NAMES).map((label, mode) => <button type="button" key={mode} aria-pressed={live.mode === mode} onClick={() => preview.patch({ mode })}>{label}</button>)}</div></div>
      <div className="injection-test-group"><span>{en ? "Run state" : "运行状态"}</span><div className="injection-test-options">{(en ? ["Idle", "Running", "Paused"] : ["待机", "运行中", "暂停"]).map((label, state) => <button type="button" key={state} aria-pressed={live.state === state} onClick={() => preview.patch({ state })}>{label}</button>)}</div></div>
      <div className="injection-test-group"><span>{en ? "Special state" : "特殊状态"}</span><div className="injection-test-options">{(en ? ["None", "KVO", "Bolus", "Prime"] : ["无", "KVO", "Bolus", "快排"]).map((label, special) => <button type="button" key={special} disabled={special === 2 && (live.mode === 5 || live.mode === 6)} aria-pressed={live.special === special} onClick={() => preview.patch({ special })}>{label}</button>)}</div></div>
      <label className="injection-test-progress"><span>{en ? "Delivery progress" : "注射进度"}<strong>{progress}%</strong></span><input type="range" min="0" max="100" step="1" value={progress} onChange={(event) => selectProgress(Number(event.target.value))} /></label>
    </div>}
    <button type="button" className="btn btn-neutral btn-sm min-h-10 gap-2 font-bold shadow-lg" aria-expanded={open} onClick={() => setOpen(!open)}><AppIcon name="sliders" className="size-4" />{en ? "Mode switch" : "模式切换"}</button>
  </div>;
}

export const injectionPumpDeviceModule: DeviceModule = {
  id: "tsyd-injection-pump",
  matches: (profile) => profile.profileId === 3,
  displayName: (profile, locale) => { const channels = injectionModel(profile.advertisedName)?.channels; return locale === "zh-CN" ? `${channels ?? ""}通道注射泵` : `${channels ?? ""}-channel Syringe Pump`; },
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
