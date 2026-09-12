import AppIcon from "$lib/components/AppIcon";
import DeviceHistoryView from "$lib/components/DeviceHistoryView";
import { useState } from "react";
import type { DeviceModule, DeviceModuleViewProps, DeviceModuleUpdate } from "$lib/device-kernel";
import DeviceVersionInfo from "$lib/components/DeviceVersionInfo";
import { useI18n } from "$lib/i18n-react";
import { AlarmLifecycle, type MachineLog } from "$lib/types";
import { emptyInjectionState, reduceInjection, injectionModel, injectionAlarmName, injectionValue as value, injectionDuration as duration, INJECTION_MODE_NAMES, INJECTION_MODE_NAMES_EN, INJECTION_DOSE_UNITS, INJECTION_CONCENTRATION_UNITS, type InjectionState, type InjectionChannel } from "$lib/injection-protocol";

function update(state: InjectionState): DeviceModuleUpdate {
  const run = state.status?.state;
  return { state, summary: { runState: run === 1 ? "running" : run === 2 ? "paused" : run === 0 ? "idle" : "unknown", batteryPercent: null, alarmCount: state.channels.filter((channel) => (channel.live?.alarm ?? 0) !== 0).length, lastSync: state.lastSync } };
}
function alarms(state: InjectionState, english: boolean): MachineLog[] {
  return state.channels.flatMap((channel, index) => {
    const id = channel.live?.alarm ?? 0;
    if (!id) return [];
    const event = `${String.fromCharCode(65 + index)} · ${injectionAlarmName(id, english)}`;
    return [{ id: `injection-${index}-${id}`, date: new Date().toLocaleDateString(), time: state.lastSync, level: id >= 9 ? "ERROR" as const : "WARN" as const, module: english ? "Syringe pump" : "注射泵", event, summary: event, integrity: "需复核" as const, source: "realtime" as const, alarmLifecycle: AlarmLifecycle.Active }];
  });
}
export function InjectionPumpView({ profile, state: raw, onDisconnect, disconnecting, connectionState }: DeviceModuleViewProps) {
  const state = raw as InjectionState;
  const { locale, t } = useI18n();
  const en = locale !== "zh-CN";
  const [tab, setTab] = useState<"monitor" | "device" | "logs">("monitor");
  const model = injectionModel(profile.productNumber ?? profile.advertisedName);
  const mismatch = model && state.status && model.channels !== state.status.channelCount;
  return <div className="liquid-device-workspace grid gap-4 sm:gap-5">
    <header className="liquid-workspace-header liquid-surface overflow-hidden rounded-box border border-base-300 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-5">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="m-0 truncate text-2xl font-extrabold tracking-[-0.025em] text-primary sm:text-3xl">{profile.alias}</h1>
            <span className="badge badge-info badge-soft badge-sm font-bold">{model?.model ?? profile.advertisedName}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-3">
          <span className="text-sm font-semibold tabular-nums">{value(state.status?.batteryMv == null ? null : state.status.batteryMv / 1000, "V")}{state.status?.chargeState === 1 ? (en ? " · Charging" : " · 充电中") : state.status?.chargeState === 2 ? (en ? " · Charged" : " · 已充满") : ""}</span>
          <div role="tablist" className="liquid-tab-switcher grid min-w-[21rem] grid-cols-3 rounded-xl p-1" aria-label={en ? "Device pages" : "设备页面"}>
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
    {tab === "logs" ? null : tab === "device" ? <div className="liquid-detail-panel liquid-surface overflow-hidden rounded-box border border-base-300 shadow-sm"><DeviceVersionInfo profile={profile} modelName={model?.model} /><p className="p-5">{en ? "Channels" : "通道数"}: {model?.channels ?? "--"} · {en ? "Uptime" : "开机时长"}: {duration(state.status?.runtimeSeconds)}</p></div>
      : !model || mismatch ? <div role="alert" className="alert alert-warning">{en ? "Model and channel information could not be verified." : "型号与通道信息不匹配，无法显示监护数据。"}</div>
      : <div className={`grid gap-4 ${model.channels === 2 ? "xl:grid-cols-2" : model.channels === 3 ? "xl:grid-cols-3" : ""}`}>
        {state.channels.slice(0, model.channels).map((channel, index) => <ChannelCard key={index} channel={channel} index={index} en={en} online={connectionState === "connected"} />)}
      </div>}
    <div className={tab === "logs" ? "" : "hidden"}><DeviceHistoryView profile={profile} active={tab === "logs" && connectionState === "connected"} connected={connectionState === "connected"} /></div>
  </div>;
}
function ChannelCard({ channel, index, en, online }: { channel: InjectionChannel; index: number; en: boolean; online: boolean }) {
  const live = channel.live, mode = channel.mode;
  const unknown = !online || !live || !live.connected;
  const read = (reading: number | null | undefined, unit = "") => value(unknown ? null : reading, unit);
  const state = !online ? (en ? "Disconnected" : "连接已断开") : !live ? (en ? "Waiting for data" : "等待数据") : !live.connected ? (en ? "Channel unavailable" : "通道未连接") : (en ? ["Idle", "Running", "Paused"] : ["待机", "运行中", "暂停"])[live.state];
  const special = live?.special ? ["", "KVO", "Bolus", en ? "Prime" : "快排"][live.special] : "";
  const rows = [
    [en ? "VTBI" : "待入量", read(live?.vtbi, "mL")], [en ? "Infused" : "累计量", read(live?.infused, "mL")],
    [en ? "Remaining" : "剩余时间", duration(unknown ? null : live?.remaining)], [en ? "Pressure" : "压力", read(live?.pressure, "kPa")],
    [en ? "Pressure limit" : "阻塞阈值", read(live?.pressureLimit, "kPa")], [en ? "Syringe" : "注射器规格", read(live?.syringeSize, "mL")],
    [en ? "Brand" : "品牌", unknown ? "--" : channel.brand || "--"],
  ];
  if (live?.mode === 3 || live?.mode === 4) rows.push([en ? "Dose" : "剂量速度", read(mode?.dose, INJECTION_DOSE_UNITS[mode?.doseUnit ?? -1])], [en ? "Concentration" : "浓度", read(mode?.concentration, INJECTION_CONCENTRATION_UNITS[mode?.concentrationUnit ?? -1])], [en ? "Weight" : "体重", read(mode?.weight, "kg")]);
  if (live?.mode === 3) rows.push([en ? "Drug" : "药物", unknown ? "--" : channel.drug || "--"]);
  if (live?.mode === 6) rows.push([en ? "Interval" : "间隔时间", duration(mode?.interval)], [en ? "Interval volume" : "每次给药量", read(mode?.intervalVolume, "mL")]);
  return <section className={`liquid-surface min-w-0 overflow-hidden rounded-box border shadow-sm ${live?.alarm ? "border-error" : "border-base-300"}`} aria-label={`${en ? "Channel" : "通道"} ${String.fromCharCode(65 + index)}`}>
    <div className="flex items-center justify-between gap-3 border-b border-base-300 p-5"><h2 className="text-xl font-extrabold">{en ? "Channel" : "通道"} {String.fromCharCode(65 + index)}</h2><span className={`badge ${live?.state === 1 ? "badge-success" : "badge-ghost"}`}>{state}{special ? ` · ${special}` : ""}</span></div>
    <div className="p-5"><p className="text-sm text-base-content/60">{live ? (en ? INJECTION_MODE_NAMES_EN : INJECTION_MODE_NAMES)[live.mode] : "--"}</p><div className="my-3 text-4xl font-bold tabular-nums text-primary">{read(live?.rate)} <span className="text-base font-medium">mL/h</span></div>
    {live?.alarm ? <p role="alert" className="mb-4 rounded-lg bg-error/10 p-3 font-semibold text-error">{injectionAlarmName(live.alarm, en)}</p> : null}
    <dl className="grid grid-cols-2 gap-4">{rows.map(([label, reading]) => <div key={label} className="min-w-0"><dt className="text-sm text-base-content/60">{label}</dt><dd className="mt-1 break-words font-semibold tabular-nums">{reading}</dd></div>)}</dl>
    {live?.mode === 5 && <div className="mt-5 overflow-x-auto"><h3 className="font-bold">{en ? "Program stages" : "编程阶段"} {mode?.stage == null ? "--" : mode.stage + 1} / {mode?.stageCount ?? "--"}</h3><table className="table table-sm"><thead><tr>{(en ? ["Stage", "Volume", "Time", "Rate"] : ["阶段", "量", "时间", "速度"]).map((label) => <th key={label}>{label}</th>)}</tr></thead><tbody>{channel.stages.slice(0, mode?.stageCount ?? 0).map((stage, i) => <tr key={i}><td>{i + 1}</td><td>{read(stage?.volume, "mL")}</td><td>{duration(stage?.seconds)}</td><td>{read(stage?.rate, "mL/h")}</td></tr>)}</tbody></table></div>}
    </div>
  </section>;
}
export const injectionPumpDeviceModule: DeviceModule = {
  id: "tsyd-injection-pump",
  matches: (profile) => profile.profileId === 3,
  displayName: (profile, locale) => { const channels = injectionModel(profile.advertisedName)?.channels; return locale === "zh-CN" ? `${channels ?? ""}通道注射泵` : `${channels ?? ""}-channel Syringe Pump`; },
  createInitialState: () => update(emptyInjectionState()),
  reduce: (state, event) => update(event.type === "injection" ? reduceInjection(state as InjectionState, event.payload, event.receivedAt.getTime()) : state as InjectionState),
  logs: () => [],
  alarms: (state, locale) => { const active = alarms(state as InjectionState, locale !== "zh-CN"); return { logs: [], currentAlarm: active.find((alarm) => alarm.level === "ERROR") ?? active[0] ?? null }; },
  View: InjectionPumpView,
};
