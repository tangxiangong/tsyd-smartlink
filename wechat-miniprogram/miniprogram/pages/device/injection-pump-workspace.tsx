import { useEffect, useState } from "react";
import { Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { DeviceWorkspaceHeader, type DeviceWorkspaceTab } from "../../components/device-workspace-header/device-workspace-header";
import { disconnectSession } from "../../services/device-controller";
import { userFacingErrorText } from "../../services/user-facing-error";
import { getBleStatus } from "../../transports/ble-transport";
import { getWifiStatus } from "../../transports/wifi-transport";
import type { DeviceSession } from "../../services/types";
import { injectionModel, injectionAlarmName, injectionValue as value, injectionDuration as duration, INJECTION_MODE_NAMES, INJECTION_DOSE_UNITS, INJECTION_CONCENTRATION_UNITS, type InjectionChannel } from "../../protocol/injection-protocol";
import "./injection-pump-workspace.css";

export function InjectionPumpWorkspace({ session }: { session: DeviceSession }) {
  const [tab, setTab] = useState<DeviceWorkspaceTab>("monitor");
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
    <DeviceWorkspaceHeader session={session} activeTab={tab} modelName={model?.model} disconnecting={disconnecting} showBattery={false} onSelectTab={(next) => { if (next === "logs") void Taro.redirectTo({ url: "/pages/injection-logs/injection-logs" }); else setTab(next); }} onDisconnect={() => void disconnect()} />
    {error && <View className="disconnect-error" role="alert">{error}</View>}
    <View className="surface injection-power"><Text>电池 {value(state?.status?.batteryMv == null ? null : state.status.batteryMv / 1000, "V")}</Text><Text>{state?.status?.chargeState === 1 ? "充电中" : state?.status?.chargeState === 2 ? "已充满" : ""}</Text></View>
    {tab === "device" ? <View className="surface injection-info">{[["型号", model?.model], ["通道数", model?.channels], ["设备编号", session.profile.productNumber], ["固件版本", session.profile.firmware], ["协议版本", session.profile.protocolVersion], ["连接方式", session.profile.transport === "wifi" ? "Wi-Fi" : "蓝牙"], ["开机时长", duration(state?.status?.runtimeSeconds)]].map(([label, reading]) => <View className="injection-info-row" key={String(label)}><Text>{label}</Text><Text>{reading ?? "--"}</Text></View>)}</View>
      : !model || mismatch ? <View className="surface injection-info" role="alert">型号与通道信息不匹配，无法显示监护数据。</View>
      : Array.from({ length: model.channels }, (_, index) => <Channel key={index} index={index} channel={state?.channels[index]} online={session.connectionState === "connected"} />)}
  </View>;
}
function Channel({ channel, index, online }: { channel?: InjectionChannel; index: number; online: boolean }) {
  const live = channel?.live, mode = channel?.mode;
  const unknown = !online || !live || !live.connected;
  const read = (reading: number | null | undefined, unit = "") => value(unknown ? null : reading, unit);
  const state = !online ? "连接已断开" : !live ? "等待数据" : !live.connected ? "通道未连接" : ["待机", "运行中", "暂停"][live.state];
  const special = live?.special ? ["", "KVO", "Bolus", "快排"][live.special] : "";
  const rows = [["待入量", read(live?.vtbi, "mL")], ["累计量", read(live?.infused, "mL")], ["剩余时间", duration(unknown ? null : live?.remaining)], ["压力", read(live?.pressure, "kPa")], ["阻塞阈值", read(live?.pressureLimit, "kPa")], ["注射器规格", read(live?.syringeSize, "mL")], ["品牌", unknown ? "--" : channel?.brand || "--"]];
  if (live?.mode === 3 || live?.mode === 4) rows.push(["剂量速度", read(mode?.dose, INJECTION_DOSE_UNITS[mode?.doseUnit ?? -1])], ["浓度", read(mode?.concentration, INJECTION_CONCENTRATION_UNITS[mode?.concentrationUnit ?? -1])], ["体重", read(mode?.weight, "kg")]);
  if (live?.mode === 3) rows.push(["药物", unknown ? "--" : channel?.drug || "--"]);
  if (live?.mode === 6) rows.push(["间隔时间", duration(mode?.interval)], ["每次给药量", read(mode?.intervalVolume, "mL")]);
  return <View className={`surface injection-channel ${live?.alarm ? "injection-alarm-border" : ""}`}>
    <View className="injection-channel-heading"><Text className="injection-channel-title">通道 {String.fromCharCode(65 + index)}</Text><Text className={`badge ${live?.state === 1 ? "badge-success" : ""}`}>{state}{special ? ` · ${special}` : ""}</Text></View>
    <Text className="injection-mode">{live ? INJECTION_MODE_NAMES[live.mode] : "--"}</Text>
    <View className="injection-rate"><Text>{read(live?.rate)}</Text><Text className="injection-rate-unit">mL/h</Text></View>
    {!!live?.alarm && <View className="injection-alarm" role="alert">{injectionAlarmName(live.alarm)}</View>}
    <View className="injection-metrics">{rows.map(([label, reading]) => <View key={String(label)}><Text className="injection-label">{label}</Text><Text className="injection-reading">{reading}</Text></View>)}</View>
    {live?.mode === 5 && <View className="injection-stages"><Text className="injection-channel-title">编程阶段 {mode?.stage == null ? "--" : mode.stage + 1} / {mode?.stageCount ?? "--"}</Text>{channel?.stages.slice(0, mode?.stageCount ?? 0).map((stage, i) => <View className="injection-stage" key={i}><Text>{i + 1}</Text><Text>{read(stage?.volume, "mL")}</Text><Text>{duration(stage?.seconds)}</Text><Text>{read(stage?.rate, "mL/h")}</Text></View>)}</View>}
  </View>;
}
