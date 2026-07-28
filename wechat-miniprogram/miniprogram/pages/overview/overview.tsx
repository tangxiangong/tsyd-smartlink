import { useEffect, useMemo, useState } from "react";
import { Button, Image, Input, ScrollView, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { AppChrome } from "../../components/app-chrome/app-chrome";
import {
  disconnectSession,
  establishBluetoothSession,
  PairingPinRequiredError,
  provisionAndEstablishWifiSession,
  refreshBleDevices,
} from "../../services/device-controller";
import type { BleDevice } from "../../services/types";
import {
  getAlarmCount,
  setActiveSession,
  setConnectionKind,
} from "../../state/app-store";
import { useAppStore } from "../../state/use-app-store";
import "./overview.css";

export default function OverviewPage() {
  const snapshot = useAppStore();
  const [adding, setAdding] = useState(false);
  const [pendingDevice, setPendingDevice] = useState<BleDevice | null>(null);
  const [pairingPin, setPairingPin] = useState("");
  const [requiresPin, setRequiresPin] = useState(true);
  const [ssid, setSsid] = useState("");
  const [wifiPassword, setWifiPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const online = snapshot.sessions.filter((session) => session.connectionState === "connected");
  const running = online.filter((session) => session.status?.state === "running").length;
  const alarms = online.reduce((count, session) => count + getAlarmCount(session), 0);

  useEffect(() => {
    if (!adding || snapshot.devices.length > 0 || snapshot.connectionState === "discovering") return;
    void scan();
    // Scan only when the modal is first opened with an empty result.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adding]);

  async function scan(): Promise<void> {
    if (busy || snapshot.connectionState === "discovering") return;
    try {
      await refreshBleDevices();
    } catch {
      // Store exposes the actionable error in the modal.
    }
  }

  async function selectDevice(device: BleDevice): Promise<void> {
    setPairingPin("");
    setWifiPassword("");
    setRequiresPin(!device.trusted);
    if (snapshot.connectionKind === "wifi") {
      setPendingDevice(device);
      await detectCurrentWifi();
      return;
    }
    if (!device.trusted) {
      setPendingDevice(device);
      return;
    }
    await connectDevice(device);
  }

  async function detectCurrentWifi(): Promise<void> {
    try {
      await wx.startWifi();
      const result = await wx.getConnectedWifi({ partialInfo: false });
      setSsid(result.wifi?.SSID ?? "");
    } catch {
      setSsid("");
    }
  }

  async function connectPending(): Promise<void> {
    if (!pendingDevice || (requiresPin && !/^[0-9]{6}$/.test(pairingPin)) || busy) return;
    if (snapshot.connectionKind === "wifi" && !ssid.trim()) {
      void Taro.showToast({ title: "请输入 WiFi 名称", icon: "none" });
      return;
    }
    await connectDevice(pendingDevice, pairingPin || undefined);
  }

  async function connectDevice(device: BleDevice, pin?: string): Promise<void> {
    if (busy) return;
    setBusy(true);
    try {
      const alias = device.alias ?? device.advertisedName;
      const profile =
        snapshot.connectionKind === "bluetooth"
          ? await establishBluetoothSession(device, alias, pin)
          : await provisionAndEstablishWifiSession(
              device,
              alias,
              pin,
              ssid.trim(),
              wifiPassword,
            );
      setActiveSession(profile.sessionId);
      setPendingDevice(null);
      setAdding(false);
      await Taro.redirectTo({ url: "/pages/device/device" });
    } catch (error) {
      if (error instanceof PairingPinRequiredError) {
        setPendingDevice(device);
        setRequiresPin(true);
        setPairingPin("");
      }
    } finally {
      setBusy(false);
    }
  }

  function openSession(sessionId: string): void {
    setActiveSession(sessionId);
    void Taro.redirectTo({ url: "/pages/device/device" });
  }

  const currentWifiHelp = useMemo(
    () =>
      snapshot.connectionKind === "wifi"
        ? "通过蓝牙认证并将设备接入手机当前局域网，再使用 TCP 建立监护会话。"
        : "选择附近设备，输入设备六位配对码完成认证。",
    [snapshot.connectionKind],
  );

  return (
    <AppChrome page="overview">
      <ScrollView className="screen-scroll overview-scroll" scrollY>
        <View className="overview-heading">
          <Text className="overview-title">设备</Text>
          <Button className="primary-button add-button" onClick={() => setAdding(true)}>
            <Text className="plus-mark">＋</Text>
            <Text>添加设备</Text>
          </Button>
        </View>

        <View className="stats surface">
          {[
            ["在线设备", online.length, "stat-primary"],
            ["运行中", running, "stat-success"],
            ["活动报警", alarms, alarms > 0 ? "stat-error" : ""],
          ].map(([label, value, tone], index) => (
            <View key={String(label)} className={`stat ${index > 0 ? "stat-divider" : ""}`}>
              <Text className={`stat-value ${tone}`}>{value}</Text>
              <Text className="stat-label">{label}</Text>
            </View>
          ))}
        </View>

        {snapshot.sessions.length === 0 ? (
          <View className="overview-empty surface" onClick={() => setAdding(true)}>
            <View className="overview-empty-icon">
              <Image src="/assets/icons/link.svg" mode="aspectFit" />
            </View>
            <Text className="overview-empty-title">尚未连接设备</Text>
          </View>
        ) : (
          <View className="session-list">
            {snapshot.sessions.map((session) => (
              <View key={session.profile.sessionId} className="session-card surface">
                <View className="session-card-main" onClick={() => openSession(session.profile.sessionId)}>
                  <View className="session-icon">
                    <Image src="/assets/icon.png" mode="aspectFit" />
                  </View>
                  <View className="session-copy">
                    <View className="session-title-row">
                      <Text className="session-name">{session.profile.alias}</Text>
                      <Text className={`badge badge-${stateTone(session.status?.state)}`}>
                        {stateLabel(session.status?.state)}
                      </Text>
                    </View>
                    <Text className="session-model">心肺复苏机</Text>
                  </View>
                </View>
                <View className="session-footer">
                  <Text className="session-transport">
                    {session.profile.transport === "wifi" ? "WiFi" : "蓝牙"}
                  </Text>
                  <View className="session-actions">
                    <Button
                      className="session-action ghost-button"
                      onClick={() => void disconnectSession(session.profile)}
                    >
                      断开
                    </Button>
                    <Button className="session-action primary-button" onClick={() => openSession(session.profile.sessionId)}>
                      打开
                    </Button>
                  </View>
                </View>
              </View>
            ))}
          </View>
        )}
      </ScrollView>

      {adding && (
        <View className="modal-backdrop" onClick={() => !busy && setAdding(false)}>
          <View className="connection-modal" onClick={(event) => event.stopPropagation()}>
            <View className="modal-header">
              <Text className="modal-title">添加设备</Text>
              <Button className="modal-close" disabled={busy} onClick={() => setAdding(false)}>×</Button>
            </View>

            <View className="transport-tabs">
              {(["bluetooth", "wifi"] as const).map((kind) => (
                <Button
                  key={kind}
                  className={`transport-tab ${snapshot.connectionKind === kind ? "is-active" : ""}`}
                  disabled={busy}
                  onClick={() => setConnectionKind(kind)}
                >
                  <Image src={`/assets/icons/${kind === "wifi" ? "wifi" : "bluetooth"}.svg`} mode="aspectFit" />
                  <Text>{kind === "wifi" ? "WiFi" : "蓝牙"}</Text>
                </Button>
              ))}
            </View>

            <ScrollView className="connection-body" scrollY>
              {snapshot.connectionError && (
                <View className="connection-alert alert-error">
                  <Text>{snapshot.connectionError}</Text>
                </View>
              )}
              {(busy || snapshot.connectionState === "discovering") && (
                <View className="connection-alert alert-info">
                  <Text>{busy ? "正在连接、认证并启动实时数据…" : "正在扫描附近设备…"}</Text>
                </View>
              )}

              <View className="select-device-heading">
                <View>
                  <Text className="select-device-title">选择设备</Text>
                  <Text className="select-device-help">{currentWifiHelp}</Text>
                </View>
                <Button className="primary-button scan-button" disabled={busy} onClick={() => void scan()}>
                  <Image className="button-icon" src="/assets/icons/search.svg" mode="aspectFit" />
                  <Text>扫描</Text>
                </Button>
              </View>

              {snapshot.devices.length === 0 ? (
                <View className="device-empty">
                  <Image src={`/assets/icons/${snapshot.connectionKind === "wifi" ? "wifi" : "bluetooth"}.svg`} mode="aspectFit" />
                </View>
              ) : (
                <View className="device-options">
                  {snapshot.devices.map((device) => (
                    <View key={device.peripheralId} className="device-option" onClick={() => void selectDevice(device)}>
                      <View className="device-option-icon">
                        <Image src="/assets/icon.png" mode="aspectFit" />
                      </View>
                      <View className="device-option-copy">
                        <Text className="device-option-name">{device.alias ?? device.advertisedName}</Text>
                      <Text className="device-option-id">{device.advertisedName}</Text>
                      </View>
                      <View className="device-option-badges">
                        {device.trusted && <Text className="badge badge-success">已信任</Text>}
                        <Text className={`badge badge-${signalTone(device.rssi)}`}>{device.rssi ?? "--"}</Text>
                      </View>
                    </View>
                  ))}
                </View>
              )}
            </ScrollView>
          </View>
        </View>
      )}

      {pendingDevice && (
        <View className="pairing-backdrop">
          <View className="pairing-modal">
            <Text className="pairing-title">
              {snapshot.connectionKind === "wifi" ? "WiFi 配对" : "蓝牙配对"}
            </Text>
            <Text className="pairing-device">{pendingDevice.alias ?? pendingDevice.advertisedName}</Text>
            <Text className="pairing-help">
              {requiresPin ? "输入设备六位配对码完成认证。" : "将使用微信加密存储中的可信设备凭据。"}
              {snapshot.connectionKind === "wifi" ? "随后将设备接入指定网络。" : ""}
            </Text>

            {requiresPin && (
              <View className="field">
                <Text className="field-label">六位配对码</Text>
                <Input
                  className="field-input"
                  password
                  type="number"
                  maxlength={6}
                  value={pairingPin}
                  placeholder="请输入设备配对码"
                  onInput={(event) => setPairingPin(event.detail.value.replace(/\D/g, "").slice(0, 6))}
                />
              </View>
            )}

            {snapshot.connectionKind === "wifi" && (
              <>
                <View className="field">
                  <Text className="field-label">WiFi 名称</Text>
                  <Input
                    className="field-input"
                    value={ssid}
                    maxlength={20}
                    placeholder="当前局域网 SSID"
                    onInput={(event) => setSsid(event.detail.value)}
                  />
                </View>
                <View className="field">
                  <Text className="field-label">WiFi 密码</Text>
                  <Input
                    className="field-input"
                    password
                    value={wifiPassword}
                    maxlength={32}
                    placeholder="请输入 WiFi 密码"
                    onInput={(event) => setWifiPassword(event.detail.value)}
                  />
                </View>
              </>
            )}

            {snapshot.connectionError && <Text className="pairing-error">{snapshot.connectionError}</Text>}
            <View className="pairing-actions">
              <Button className="ghost-button" disabled={busy} onClick={() => setPendingDevice(null)}>取消</Button>
              <Button
                className="primary-button"
                loading={busy}
                disabled={busy || (requiresPin && !/^[0-9]{6}$/.test(pairingPin))}
                onClick={() => void connectPending()}
              >
                {snapshot.connectionKind === "wifi" ? "配对并连接 WiFi" : "配对并连接"}
              </Button>
            </View>
          </View>
        </View>
      )}
    </AppChrome>
  );
}

function stateLabel(state?: string): string {
  if (state === "running") return "运行中";
  if (state === "paused") return "已暂停";
  if (state === "fault") return "故障";
  if (state === "idle") return "待机";
  return "等待数据";
}

function stateTone(state?: string): string {
  if (state === "running") return "success";
  if (state === "paused") return "warning";
  if (state === "fault") return "error";
  return "muted";
}

function signalTone(rssi?: number): string {
  if (rssi === undefined) return "muted";
  if (rssi >= -65) return "success";
  if (rssi >= -80) return "warning";
  return "error";
}
