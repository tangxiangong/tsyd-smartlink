import { PressureBar } from "./infusion-pump-workspace";
import { RealtimeAlarmCenter } from "../../components/realtime-alarm-center/realtime-alarm-center";
import { createInjectionCurrentAlarms } from "../../services/injection-pump";
import { useEffect, useState } from "react";
import { Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { DeviceWorkspaceHeader, type DeviceWorkspaceTab } from "../../components/device-workspace-header/device-workspace-header";
import { disconnectSession } from "../../services/device-controller";
import { userFacingErrorText } from "../../services/user-facing-error";
import { getBleStatus } from "../../transports/ble-transport";
import { getWifiStatus } from "../../transports/wifi-transport";
import type { DeviceSession } from "../../services/types";
import { injectionModel, injectionAlarmName, injectionRateLimit, injectionValue as value, injectionDuration as duration, INJECTION_MODE_NAMES, INJECTION_MODE_NAMES_EN, INJECTION_DOSE_UNITS, INJECTION_CONCENTRATION_UNITS, type InjectionChannel } from "../../protocol/injection-protocol";
import { injectionVisualization } from "../../services/injection-visualization";
import "./infusion-pump-workspace.css";
import "./injection-pump-workspace.css";

export function InjectionPumpWorkspace({ session }: { session: DeviceSession }) {
  const [tab, setTab] = useState<DeviceWorkspaceTab>(Taro.getCurrentInstance().router?.params.tab === "device" ? "device" : "monitor");
  const [disconnecting, setDisconnecting] = useState(false);
  const [error, setError] = useState("");
  const state = session.injectionTelemetry;
  const model = injectionModel(session.profile.productNumber ?? session.profile.advertisedName);
  useEffect(() => {
    let active = true, pending = false;
    const poll = async () => {
      if (!active || pending) return;
      pending = true;
      try {
        if (session.profile.transport === "wifi") await getWifiStatus(session.profile.address);
        else await getBleStatus(session.profile.address);
      } catch { /* Transport owns connection diagnostics. */ }
      finally { pending = false; }
    };
    void poll();
    const timer = setInterval(() => void poll(), 5000);
    return () => { active = false; clearInterval(timer); };
  }, [session.profile.sessionId, session.profile.address, session.profile.transport]);
  async function disconnect() {
    if (disconnecting) return;
    setDisconnecting(true); setError("");
    try { await disconnectSession(session.profile); await Taro.redirectTo({ url: "/pages/overview/overview" }); }
    catch (cause) { setError(userFacingErrorText(cause, "deviceDisconnect")); }
    finally { setDisconnecting(false); }
  }
  const mismatch = model && state?.status && model.channels !== state.status.channelCount;
  return <View className="workspace injection-workspace">
    <DeviceWorkspaceHeader session={session} activeTab={tab} modelName={model?.model} disconnecting={disconnecting} onSelectTab={(next) => { if (next === "logs") void Taro.redirectTo({ url: "/pages/injection-logs/injection-logs" }); else setTab(next); }} onDisconnect={() => void disconnect()} />
    {error && <View className="disconnect-error" role="alert">{error}</View>}
    {tab === "device" ? <View className="surface injection-info">{[["型号", model?.model], ["设备编号", session.profile.productNumber], ["固件版本", session.profile.firmware], ["协议版本", session.profile.protocolVersion], ["连接方式", session.profile.transport === "wifi" ? "Wi-Fi" : "蓝牙"]].map(([label, reading]) => <View className="injection-info-row" key={String(label)}><Text>{label}</Text><Text>{reading ?? "--"}</Text></View>)}</View>
      : !model || mismatch ? <View className="surface injection-info" role="alert">型号与通道信息不匹配，无法显示监护数据。</View>
      : Array.from({ length: model.channels }, (_, index) => <Channel key={index} index={index} channel={state?.channels[index]} en={false} online={session.connectionState === "connected"} />)}
    <RealtimeAlarmCenter sources={[{ id: session.profile.sessionId, profileId: 3, deviceName: session.profile.alias, logs: session.liveLogs, currentAlarms: createInjectionCurrentAlarms(state, session.lastSync) }]} />
  </View>;
}
function Channel({ channel, index, en, online }: { channel?: InjectionChannel; index: number; en: boolean; online: boolean }) {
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
  const plungerPercent = 46 + 35 * (1 - (metrics.fillFraction ?? 1));
  const alarm = metrics.available ? live?.alarm : 0;
  return <View className={`injection-channel ${alarm ? "has-alarm" : ""}`}>
    <View className="infusion-mode-heading"><View className="infusion-mode-accent" /><Text className="infusion-mode-title">通道 {String.fromCharCode(65 + index)} · {metrics.available && live ? INJECTION_MODE_NAMES[live.mode] : "--"}</Text><View className="infusion-mode-line" /><Text className={`badge ${metrics.running ? "badge-success" : ""}`}>{stateLabel}{special ? ` · ${special}` : ""}</Text></View>
    {!!alarm && <View className="injection-alarm" role="alert">{injectionAlarmName(alarm)}</View>}
    <View className={`surface infusion-live-panel injection-monitor ${metrics.running ? "is-running" : ""} ${!metrics.installed ? "is-empty" : ""}`}>
      <View className="infusion-countdown"><Text>剩余时间</Text><Text className="infusion-countdown-value">{time(live?.remaining)}</Text></View>
      <View className="infusion-brand"><Text>注射器</Text><Text className="infusion-brand-value">{metrics.available ? channel?.brand || "--" : "--"} · {read(live?.syringeSize, "mL")}</Text></View>
      <Text className="injection-installed">{!metrics.available ? "--" : metrics.installed ? "已安装" : "未安装"}</Text>
      <View className="injection-syringe" aria-hidden="true" style={{ animationDuration: `${metrics.flowPeriod}s` }}>
        <View className="injection-plunger" style={{ left: `${plungerPercent - 44}%` }}><View className="injection-thumb" /><View className="injection-rod" /></View>
        <View className="injection-flange" /><View className="injection-barrel"><View className="injection-liquid" style={{ left: `${(1 - (metrics.fillFraction ?? 1)) * 100}%`, opacity: metrics.fillFraction == null ? 0 : 1 }} /><View className="injection-stopper" style={{ left: `${(1 - (metrics.fillFraction ?? 1)) * 100}%` }} /><View className="injection-ticks">{Array.from({ length: 13 }, (_, i) => <View key={i} className={i % 3 === 0 ? "is-major" : ""} />)}</View></View>
        <View className="injection-nozzle" /><View className="injection-tube"><View className="injection-flow" /></View>
      </View>
      {live?.mode === 3 && <Text className="injection-drug-name">{metrics.available ? channel?.drug || "--" : "--"}</Text>}
      <View className="infusion-primary-values injection-primary-values"><View className="infusion-value-readout injection-rate"><Text className="infusion-value-label">{rateLabel}</Text><Text className="infusion-value">{read(live?.rate)}<Text className="infusion-value-unit">mL/h</Text></Text></View><View className="injection-pressure"><PressureBar telemetry={{ pressureKpa: live?.pressure ?? null, pressureScaleMaxKpa: live?.pressureLimit ?? 0 }} standby={!metrics.available} /></View></View>
      <View className="infusion-volume-progress"><View className="infusion-volume-values">{[["累计量", read(live?.infused)], ["预置量", read(totalVolume)]].map(([label, reading], i) => <View key={label} className={`infusion-value-readout ${i ? "is-right" : ""}`}><Text className="infusion-value-label">{label}</Text><Text className="infusion-value">{reading}<Text className="infusion-value-unit">mL</Text></Text></View>)}</View><View className="infusion-volume-track"><View style={{ width: `${completionPercentage ?? 0}%` }} /></View><View className="infusion-volume-meta"><Text>{completionPercentage == null ? "--" : `${completionPercentage.toFixed(2)}%`}</Text><Text>剩余 {read(live?.vtbi, "mL")}</Text></View></View>
    </View>
    {details.length > 0 && <View className="injection-mode-details">{details.filter(([label]) => label !== (en ? "Drug" : "药物")).map(([label, reading]) => <View key={label} className="injection-mode-detail"><Text className="injection-label">{label}</Text><Text className="injection-strong">{reading}</Text></View>)}</View>}
    {metrics.available && live?.mode === 5 && <View className="injection-stages"><Text className="injection-subtitle">{en ? "Program stages" : "编程阶段"} {mode?.stage == null ? "--" : mode.stage + 1} / {mode?.stageCount ?? "--"}</Text><View className="injection-stage-list">{channel?.stages.slice(0, mode?.stageCount ?? 0).map((stage, i) => <View className={`injection-stage ${mode?.stage === i ? "is-current" : ""}`} key={i}><Text className="injection-stage-name">{en ? "Stage" : "阶段"} {i + 1}{mode?.stage === i ? (en ? " · Current" : " · 当前") : stage?.enabled === false ? (en ? " · Disabled" : " · 未启用") : ""}</Text><Text className="injection-strong">{read(stage?.volume, "mL")}</Text><Text>{time(stage?.seconds)}</Text><Text>{read(stage?.rate, "mL/h")}</Text></View>)}</View></View>}
  </View>;
}
