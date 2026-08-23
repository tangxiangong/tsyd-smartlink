import { useEffect, useRef, useState } from "react";
import { Button, Image, Input, ScrollView, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { AppChrome } from "../../components/app-chrome/app-chrome";
import { AppIcon, type AppIconName } from "../../components/app-icon/app-icon";
import {
  disconnectSession,
  establishBluetoothSession,
  establishWifiEndpointSession,
  PairingPinRequiredError,
  provisionAndEstablishWifiSession,
  connectLanWifiDevice,
  reconnectTrustedWifiDevice,
  refreshBleDevices,
} from "../../services/device-controller";
import {
  scanLanDevices,
  scanTrustedPresence,
  type DiscoveredLanDevice,
  type TrustedPresence,
} from "../../services/lan-reconnect";
import { createLanProbeDiagnostics, lanGuidance } from "../../services/lan-permission";
import {
  deleteTrustedWifiDevice,
  loadTrustedWifiDevices,
  type TrustedWifiDevice,
} from "../../services/trusted-wifi-store";
import type { BleDevice, DeviceProfile } from "../../services/types";
import {
  defaultDeviceAlias,
  deviceTypeIcon,
  identifyDevice,
} from "../../services/device-identification";
import { userFacingErrorText } from "../../services/user-facing-error";
import {
  getAlarmCount,
  setActiveSession,
  setConnectionKind,
  setConnectionState,
} from "../../state/app-store";
import { useAppStore } from "../../state/use-app-store";
import {
  cancelWifiOnboarding,
  isWifiConnectedTo,
  startSoftApOnboarding,
  type WifiOnboardingHandoff,
  type WifiOnboardingMethod,
} from "../../services/wifi-onboarding";
import {
  deleteTrustedDeviceCredential,
  loadTrustedDeviceCredentials,
  type TrustedDeviceCredential,
} from "../../services/trusted-device-store";
import type { SoftApOnboardingPhase } from "../../transports/softap-onboarding";
import {
  scanSoftApDevices,
  type SoftApDevice,
} from "../../services/softap-discovery";
import "./overview.css";

/**
 * How the user reaches a WiFi device. "lan" is not a provisioning method: it
 * adopts a device that is already on the network, so it stays a UI-level mode
 * rather than widening the protocol-level WifiOnboardingMethod.
 */
type WifiEntryMode = WifiOnboardingMethod | "lan";

const company = {
  phone: "4006-373-006",
  website: "https://tsydmed.com/",
  email: "tsydmed@126.com",
};

function wifiSessionMatchesTrustedDevice(
  profile: DeviceProfile,
  device: TrustedWifiDevice,
): boolean {
  if (profile.transport !== "wifi") return false;
  const productNumber = device.productNumber?.trim();
  if (productNumber) return profile.productNumber?.trim() === productNumber;
  return !profile.productNumber?.trim() && profile.address === device.endpoint;
}

export default function OverviewPage() {
  const snapshot = useAppStore();
  const [adding, setAdding] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [version] = useState(getMiniProgramVersion);
  const [pendingDevice, setPendingDevice] = useState<BleDevice | null>(null);
  const [pairingPin, setPairingPin] = useState("");
  const [requiresPin, setRequiresPin] = useState(true);
  const [ssid, setSsid] = useState("");
  const [wifiPassword, setWifiPassword] = useState("");
  const [openNetwork, setOpenNetwork] = useState(false);
  const [busy, setBusy] = useState(false);
  const [softApScanning, setSoftApScanning] = useState(false);
  const [softApDevices, setSoftApDevices] = useState<SoftApDevice[]>([]);
  const [selectedSoftApDevice, setSelectedSoftApDevice] = useState<SoftApDevice | null>(null);
  const [wifiMethod, setWifiMethod] = useState<WifiEntryMode>("softap");
  const [lanDevices, setLanDevices] = useState<DiscoveredLanDevice[]>([]);
  const [lanScanning, setLanScanning] = useState(false);
  const [pendingLanDevice, setPendingLanDevice] = useState<DiscoveredLanDevice | null>(null);
  const [lanAlias, setLanAlias] = useState("");
  const [trustedDevices, setTrustedDevices] = useState<TrustedDeviceCredential[]>([]);
  const [trustedDeviceError, setTrustedDeviceError] = useState("");
  const [onboardingPhase, setOnboardingPhase] = useState<SoftApOnboardingPhase | null>(null);
  const [pendingHandoff, setPendingHandoff] = useState<WifiOnboardingHandoff | null>(null);
  const [wifiPresence, setWifiPresence] = useState<TrustedPresence[]>([]);
  const [wifiScanning, setWifiScanning] = useState(false);
  const [wifiHint, setWifiHint] = useState("");
  const onboardingAttempt = useRef(0);
  const wifiScanAttempt = useRef(0);
  const lanScanAttempt = useRef(0);
  const online = snapshot.sessions.filter((session) => session.connectionState === "connected");
  const running = online.filter((session) => session.status?.state === "running").length;
  const alarms = online.reduce((count, session) => count + getAlarmCount(session), 0);
  const trustedAvailability = trustedDevices.map((trustedDevice) => {
    // Keyed on the peripheral, and only against Bluetooth sessions: a WiFi
    // session carries the same advertised name and used to read as "connected".
    const session = snapshot.sessions.find(
      (candidate) =>
        candidate.profile.transport === "bluetooth" &&
        candidate.profile.address === trustedDevice.peripheralId,
    );
    const scannedDevice = snapshot.devices.find(
      (candidate) =>
        candidate.peripheralId === trustedDevice.peripheralId ||
        candidate.advertisedName === trustedDevice.advertisedName,
    );
    return {
      trustedDevice,
      session,
      scannedDevice,
      presence: session?.connectionState === "connected" ? "connected" : scannedDevice ? "online" : "offline",
    } as const;
  });

  useEffect(() => {
    void loadTrustedDeviceCredentials()
      .then((records) => {
        setTrustedDevices(records);
        setTrustedDeviceError("");
      })
      .catch((error) => setTrustedDeviceError(userFacingErrorText(error, "general")));
    // Presence needs a LAN sweep, so only the stored list loads on mount.
    void reloadTrustedWifiDevices();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (adding && snapshot.connectionKind === "wifi" && wifiMethod === "softap") {
      void detectCurrentWifi();
      return;
    }
    const usesBluetoothDiscovery =
      snapshot.connectionKind === "bluetooth" ||
      (snapshot.connectionKind === "wifi" && wifiMethod === "ble");
    if (!adding || !usesBluetoothDiscovery || snapshot.connectionState === "discovering") return;
    void scan();
    // Scans when the panel opens and again when switching to a method that shows
    // this list, so the user never picks from a stale cache. SoftAP and LAN stay
    // manual: one needs a WiFi scan quota, the other sweeps the whole subnet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adding, snapshot.connectionKind, wifiMethod]);

  async function scan(): Promise<void> {
    if (busy || snapshot.connectionState === "discovering") return;
    try {
      await refreshBleDevices();
    } catch {
      // Store exposes the actionable error in the modal.
    }
  }

  async function changeConnectionKind(kind: "bluetooth" | "wifi"): Promise<void> {
    if (busy) return;
    setConnectionKind(kind);
    setPendingDevice(null);
    setSelectedSoftApDevice(null);
    setPendingHandoff(null);
    if (kind === "wifi") {
      await detectCurrentWifi();
    }
  }

  function selectWifiMethod(method: WifiEntryMode): void {
    if (busy || method === wifiMethod) return;
    cancelWifiOnboarding();
    setWifiMethod(method);
    setPendingDevice(null);
    setSelectedSoftApDevice(null);
    setPendingHandoff(null);
    setConnectionState("disconnected");
    setPendingLanDevice(null);
    cancelLanScan();
    if (method === "softap") {
      void detectCurrentWifi();
    }
  }

  async function scanLan(): Promise<void> {
    if (busy || lanScanning) return;
    setLanScanning(true);
    setPendingLanDevice(null);
    const attempt = ++lanScanAttempt.current;
    const diagnostics = createLanProbeDiagnostics();
    try {
      const activeWifiEndpoints = snapshot.sessions
        .filter((session) => session.profile.transport === "wifi" && session.connectionState === "connected")
        .map((session) => session.profile.address);
      const devices = await scanLanDevices(
        () => attempt !== lanScanAttempt.current,
        diagnostics,
        activeWifiEndpoints,
      );
      if (attempt !== lanScanAttempt.current) return;
      setLanDevices(devices);
      setConnectionState(
        "disconnected",
        devices.length === 0 ? lanGuidance(diagnostics) : "",
      );
    } catch (error) {
      if (attempt === lanScanAttempt.current) {
        setConnectionState("failed", userFacingErrorText(error, "wifiScan"));
      }
    } finally {
      if (attempt === lanScanAttempt.current) setLanScanning(false);
    }
  }

  function cancelLanScan(): void {
    lanScanAttempt.current += 1;
    setLanScanning(false);
  }

  function openLanPairingDialog(entry: DiscoveredLanDevice): void {
    setPendingLanDevice(entry);
    setLanAlias(
      defaultDeviceAlias(
        entry.deviceId,
        entry.alias,
        entry.device.profileId,
      ),
    );
    setPairingPin("");
  }

  async function selectLanDevice(entry: DiscoveredLanDevice): Promise<void> {
    if (busy) return;
    const trusted = entry.trusted
      ? wifiPresence.find((candidate) => candidate.device.deviceId === entry.deviceId)?.device
      : undefined;
    if (!trusted) {
      openLanPairingDialog(entry);
      return;
    }
    setBusy(true);
    try {
      const profile = await reconnectTrustedWifiDevice(trusted);
      setActiveSession(profile.sessionId);
      setAdding(false);
      await Taro.redirectTo({ url: "/pages/device/device" });
    } catch (error) {
      if (error instanceof PairingPinRequiredError) {
        await reloadTrustedWifiDevices();
        openLanPairingDialog(entry);
      } else {
        setConnectionState("failed", userFacingErrorText(error, "wifiConnect"));
      }
    } finally {
      setBusy(false);
    }
  }

  async function connectPendingLanDevice(): Promise<void> {
    if (!pendingLanDevice || busy || !/^[0-9]{6}$/.test(pairingPin)) return;
    setBusy(true);
    try {
      const profile = await connectLanWifiDevice(pendingLanDevice, lanAlias, pairingPin);
      setActiveSession(profile.sessionId);
      setPendingLanDevice(null);
      setAdding(false);
      await reloadTrustedWifiDevices();
      await Taro.redirectTo({ url: "/pages/device/device" });
    } catch {
      // The store already carries the actionable pairing or transport error.
    } finally {
      setBusy(false);
    }
  }

  async function scanSoftAp(): Promise<void> {
    if (busy || softApScanning) return;
    setSoftApScanning(true);
    try {
      setSoftApDevices(await scanSoftApDevices());
      setConnectionState("disconnected");
    } catch (error) {
      setConnectionState("failed", userFacingErrorText(error, "wifiScan"));
    } finally {
      setSoftApScanning(false);
    }
  }

  async function selectDevice(device: BleDevice): Promise<void> {
    setPairingPin("");
    setWifiPassword("");
    // `device.trusted` is Bluetooth trust only; WiFi onboarding never borrows it.
    setRequiresPin(snapshot.connectionKind === "wifi" || !device.trusted);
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
              pin ?? "",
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

  async function startSelectedSoftAp(): Promise<void> {
    if (!selectedSoftApDevice || busy || !ssid.trim()) return;
    if (!/^[0-9]{6}$/.test(pairingPin)) {
      void Taro.showToast({ title: "请输入六位设备 PIN", icon: "none" });
      return;
    }
    setBusy(true);
    const attempt = ++onboardingAttempt.current;
    setPendingHandoff(null);
    setConnectionState("connecting");
    let provisioned: WifiOnboardingHandoff | null = null;
    try {
      provisioned = await startSoftApOnboarding(
        selectedSoftApDevice.ssid,
        pairingPin,
        ssid.trim(),
        openNetwork ? "" : wifiPassword,
        (phase) => setOnboardingPhase(phase),
      );
      if (attempt !== onboardingAttempt.current) return;
      if (provisioned.networkRecovery === "manualRequired") {
        setPendingHandoff(provisioned);
        setOnboardingPhase(null);
        setConnectionState("disconnected");
        return;
      }
      await finishWifiHandoff(provisioned, attempt);
    } catch (error) {
      if (attempt === onboardingAttempt.current && errorMessage(error) !== "已取消本次配网") {
        setConnectionState("failed", userFacingErrorText(error, "wifiConnect"));
        // Provisioning already succeeded, so offer a retry of just the telemetry
        // connection rather than sending the user through onboarding again.
        if (provisioned) setPendingHandoff(provisioned);
      }
    } finally {
      if (attempt === onboardingAttempt.current) {
        setBusy(false);
        setOnboardingPhase(null);
      }
    }
  }

  async function finishWifiHandoff(
    handoff: WifiOnboardingHandoff,
    attempt = onboardingAttempt.current,
  ): Promise<void> {
    const profile = await establishWifiEndpointSession(
      handoff,
      () => attempt !== onboardingAttempt.current,
    );
    if (attempt !== onboardingAttempt.current) {
      await disconnectSession(profile);
      return;
    }
    setActiveSession(profile.sessionId);
    setPendingHandoff(null);
    setAdding(false);
    await Taro.redirectTo({ url: "/pages/device/device" });
  }

  async function resumeAfterNetworkRestore(): Promise<void> {
    if (!pendingHandoff || busy) return;
    if (!(await isWifiConnectedTo(pendingHandoff.targetSsid))) {
      void Taro.showToast({ title: `请先切回 ${pendingHandoff.targetSsid}`, icon: "none" });
      return;
    }
    setBusy(true);
    const attempt = ++onboardingAttempt.current;
    try {
      await finishWifiHandoff(pendingHandoff, attempt);
    } catch {
      // Connection state already contains the actionable telemetry error.
    } finally {
      if (attempt === onboardingAttempt.current) setBusy(false);
    }
  }

  function cancelOnboarding(): void {
    onboardingAttempt.current += 1;
    cancelWifiOnboarding();
    setPendingHandoff(null);
    setOnboardingPhase(null);
    setBusy(false);
    setConnectionState("disconnected");
  }

  function closeConnection(): void {
    cancelOnboarding();
    setPendingDevice(null);
    setSelectedSoftApDevice(null);
    setAdding(false);
  }

  function openSession(sessionId: string): void {
    setActiveSession(sessionId);
    void Taro.redirectTo({ url: "/pages/device/device" });
  }

  async function refreshTrustedPresence(): Promise<void> {
    if (busy || snapshot.connectionState === "discovering") return;
    setConnectionKind("bluetooth");
    try {
      await refreshBleDevices();
    } catch {
      // The store surfaces the actionable adapter or permission error.
    }
  }

  async function quickConnectTrusted(
    trustedDevice: TrustedDeviceCredential,
    scannedDevice: BleDevice,
  ): Promise<void> {
    if (busy) return;
    setConnectionKind("bluetooth");
    setBusy(true);
    try {
      const profile = await establishBluetoothSession(
        { ...scannedDevice, trusted: true, alias: trustedDevice.alias },
        trustedDevice.alias,
      );
      setActiveSession(profile.sessionId);
      await Taro.redirectTo({ url: "/pages/device/device" });
    } catch (error) {
      if (error instanceof PairingPinRequiredError) {
        setPendingDevice({ ...scannedDevice, trusted: false, alias: trustedDevice.alias });
        setRequiresPin(true);
        setPairingPin("");
        setAdding(true);
      }
    } finally {
      setBusy(false);
    }
  }

  async function forgetTrustedDevice(peripheralId: string): Promise<void> {
    if (busy) return;
    try {
      await deleteTrustedDeviceCredential(peripheralId);
      setTrustedDevices((records) => records.filter((record) => record.peripheralId !== peripheralId));
    } catch (error) {
      setTrustedDeviceError(userFacingErrorText(error, "deviceForget"));
    }
  }

  async function refreshWifiPresence(): Promise<void> {
    if (busy || wifiScanning) return;
    setWifiScanning(true);
    setWifiHint("");
    const attempt = ++wifiScanAttempt.current;
    const diagnostics = createLanProbeDiagnostics();
    try {
      const presence = await scanTrustedPresence(
        () => attempt !== wifiScanAttempt.current,
        diagnostics,
        snapshot.sessions
          .filter((session) => session.profile.transport === "wifi" && session.connectionState === "connected")
          .map((session) => session.profile.address),
      );
      if (attempt !== wifiScanAttempt.current) return;
      setWifiPresence(presence);
      // A sweep that reaches nothing is the only moment the permission hint is
      // actionable, so surface it here rather than warning pre-emptively.
      const reachable = presence.some((entry) => entry.reachableAt !== null);
      setWifiHint(presence.length > 0 && !reachable ? lanGuidance(diagnostics) : "");
    } catch (error) {
      if (attempt !== wifiScanAttempt.current) return;
      setTrustedDeviceError("");
      setConnectionState("failed", userFacingErrorText(error, "wifiPresence"));
    } finally {
      if (attempt === wifiScanAttempt.current) setWifiScanning(false);
    }
  }

  function cancelWifiScan(): void {
    wifiScanAttempt.current += 1;
    setWifiScanning(false);
  }

  async function connectTrustedWifi(device: TrustedWifiDevice): Promise<void> {
    if (busy) return;
    setBusy(true);
    setConnectionKind("wifi");
    const attempt = ++wifiScanAttempt.current;
    try {
      const profile = await reconnectTrustedWifiDevice(
        device,
        () => attempt !== wifiScanAttempt.current,
      );
      setActiveSession(profile.sessionId);
      await Taro.redirectTo({ url: "/pages/device/device" });
    } catch (error) {
      if (error instanceof PairingPinRequiredError) {
        // The stored PIN is gone; onboarding is the only way back.
        await reloadTrustedWifiDevices();
      }
      setConnectionState("failed", userFacingErrorText(error, "wifiConnect"));
    } finally {
      setBusy(false);
    }
  }

  async function forgetTrustedWifi(deviceId: string): Promise<void> {
    if (busy) return;
    try {
      await deleteTrustedWifiDevice(deviceId);
      await reloadTrustedWifiDevices();
    } catch (error) {
      setTrustedDeviceError(userFacingErrorText(error, "deviceForget"));
    }
  }

  async function reloadTrustedWifiDevices(): Promise<void> {
    try {
      const records = await loadTrustedWifiDevices();
      setWifiPresence((current) =>
        records.map((device) => ({
          device,
          reachableAt:
            current.find((entry) => entry.device.deviceId === device.deviceId)?.reachableAt ?? null,
        })),
      );
    } catch (error) {
      setTrustedDeviceError(userFacingErrorText(error, "general"));
    }
  }

  return (
    <AppChrome page="overview">
      <ScrollView className="screen-scroll overview-scroll" scrollY>
        <View className="overview-heading">
          <View className="overview-heading-copy">
            <Text className="overview-title">设备</Text>
          </View>
          <View className="overview-actions">
            <Button className="settings-button" aria-label="关于" onClick={() => setAboutOpen(true)}>
              <AppIcon name="info" tone="content" />
            </Button>
            <Button className="add-button" onClick={() => setAdding(true)}>
              <AppIcon name="plus" tone="on-primary" />
              <Text>添加</Text>
            </Button>
          </View>
        </View>

        <View className="stats">
          {[
            ["已连接设备", online.length, "stat-primary"],
            ["运行中", running, "stat-success"],
            ["活动报警", alarms, alarms > 0 ? "stat-error" : ""],
          ].map(([label, value, tone], index) => (
            <View key={String(label)} className={`stat ${index > 0 ? "stat-divider" : ""}`}>
              <Text className={`stat-value ${tone}`}>{value}</Text>
              <Text className="stat-label">{label}</Text>
            </View>
          ))}
        </View>

        {(snapshot.connectionError || trustedDeviceError) && (
          <View className="overview-alert alert-error">
            <Text>{snapshot.connectionError || trustedDeviceError}</Text>
          </View>
        )}

        <View className="device-section trusted-section">
          <View className="section-heading trusted-header">
            <View>
              <Text className="section-title trusted-title">已信任设备</Text>
            </View>
            <Button
              className="trusted-refresh"
              disabled={busy || snapshot.connectionState === "discovering"}
              onClick={() => void refreshTrustedPresence()}
            >
              <AppIcon name="refresh" tone="content" />
              <Text>{snapshot.connectionState === "discovering" ? "正在刷新" : "刷新"}</Text>
            </Button>
          </View>

          {trustedAvailability.length === 0 ? (
            <View className="trusted-empty mobile-card">
              <View className="trusted-empty-icon">
                <AppIcon name="devices" tone="muted" />
              </View>
              <View className="trusted-empty-copy">
                <Text className="trusted-empty-title">暂无已信任设备</Text>
              </View>
            </View>
          ) : (
            <View className="trusted-list">
              {trustedAvailability.map(({ trustedDevice, scannedDevice, session, presence }) => {
                const presentation = identifyDevice(trustedDevice.advertisedName);
                return (
                <View key={trustedDevice.peripheralId} className={`trusted-card mobile-card presence-${presence}`}>
                  <View className="trusted-card-main">
                    <View className="trusted-device-icon">
                      <AppIcon name={deviceTypeIcon(presentation.type)} tone="muted" />
                    </View>
                    <View className="trusted-device-copy">
                      <View className="trusted-name-row">
                        <Text className="trusted-name">{trustedDevice.alias || presentation.displayName}</Text>
                        <Text className={`badge badge-${presence === "connected" ? "success" : presence === "online" ? "info" : "muted"}`}>
                          {presence === "connected" ? "已连接" : presence === "online" ? "可连接" : "未在线"}
                        </Text>
                      </View>
                      <Text className="trusted-model">{trustedDevice.advertisedName}</Text>
                    </View>
                  </View>
                  <View className="trusted-card-footer">
                    <View className="trusted-last-seen">
                      <AppIcon className="trusted-transport-icon" name="bluetooth" tone="muted" />
                      <Text className="trusted-last-seen-text">
                        {presence === "online" && scannedDevice?.rssi !== undefined
                          ? `信号 ${scannedDevice.rssi} dBm`
                          : `上次连接 ${formatLastConnected(trustedDevice.lastConnectedAt)}`}
                      </Text>
                    </View>
                    <View className="trusted-actions">
                      <Button
                        className="trusted-forget"
                        disabled={busy}
                        aria-label="忘记设备"
                        onClick={() => void forgetTrustedDevice(trustedDevice.peripheralId)}
                      >
                        <AppIcon name="trash" tone="error" />
                      </Button>
                      {presence === "connected" && session ? (
                        <Button className="trusted-connect is-ready" onClick={() => openSession(session.profile.sessionId)}>
                          打开
                        </Button>
                      ) : (
                        <Button
                          className={`trusted-connect ${presence === "online" ? "is-ready" : ""}`}
                          disabled={busy || presence !== "online" || !scannedDevice}
                          onClick={() => scannedDevice && void quickConnectTrusted(trustedDevice, scannedDevice)}
                        >
                          {presence === "online" ? "连接" : "未在线"}
                        </Button>
                      )}
                    </View>
                  </View>
                </View>
                );
              })}
            </View>
          )}
        </View>

        <View className="device-section trusted-section">
          <View className="section-heading">
            <View>
              <Text className="section-title trusted-title">已配网 WiFi 设备</Text>
            </View>
            <Button
              className="trusted-refresh"
              disabled={busy}
              onClick={() => (wifiScanning ? cancelWifiScan() : void refreshWifiPresence())}
            >
              <AppIcon name={wifiScanning ? "refresh" : "search"} tone="content" />
              <Text>{wifiScanning ? "取消查找" : "查找"}</Text>
            </Button>
          </View>

          {wifiHint !== "" && (
            <View className="connection-alert alert-warning lan-hint">
              <Text>{wifiHint}</Text>
            </View>
          )}

          {wifiPresence.length === 0 ? (
            <View className="trusted-empty mobile-card">
              <View className="trusted-empty-icon">
                <AppIcon name="wifi" tone="muted" />
              </View>
              <View className="trusted-empty-copy">
                <Text className="trusted-empty-title">暂无已配网设备</Text>
              </View>
            </View>
          ) : (
            <View className="trusted-list">
              {wifiPresence.map(({ device, reachableAt }) => {
                const session = snapshot.sessions.find(
                  (candidate) => wifiSessionMatchesTrustedDevice(candidate.profile, device),
                );
                const presence = session?.connectionState === "connected"
                  ? "connected"
                  : reachableAt
                    ? "online"
                    : "offline";
                const presentation = identifyDevice(
                  device.advertisedName,
                  device.profileId,
                );
                return (
                  <View key={device.deviceId} className={`trusted-card mobile-card presence-${presence}`}>
                    <View className="trusted-card-main">
                      <View className="trusted-device-icon">
                        <AppIcon name={deviceTypeIcon(presentation.type)} tone="muted" />
                      </View>
                      <View className="trusted-device-copy">
                        <View className="trusted-name-row">
                          <Text className="trusted-name">{device.alias || presentation.displayName}</Text>
                          <Text className={`badge badge-${presence === "connected" ? "success" : presence === "online" ? "info" : "muted"}`}>
                            {presence === "connected" ? "已连接" : presence === "online" ? "可连接" : wifiScanning ? "查找中" : "未查找"}
                          </Text>
                        </View>
                        <Text className="trusted-model">
                          {device.productNumber ?? presentation.displayName}
                        </Text>
                      </View>
                    </View>
                    <View className="trusted-card-footer">
                      <View className="trusted-last-seen">
                        <AppIcon className="trusted-transport-icon" name="wifi" tone="muted" />
                        <Text className="trusted-last-seen-text">
                          {reachableAt ?? `上次连接 ${formatLastConnected(device.lastConnectedAt)}`}
                        </Text>
                      </View>
                      <View className="trusted-actions">
                        <Button
                          className="trusted-forget"
                          disabled={busy}
                          aria-label="忘记设备"
                          onClick={() => void forgetTrustedWifi(device.deviceId)}
                        >
                          <AppIcon name="trash" tone="error" />
                        </Button>
                        {presence === "connected" && session ? (
                          <Button className="trusted-connect is-ready" onClick={() => openSession(session.profile.sessionId)}>
                            打开
                          </Button>
                        ) : (
                          <Button
                            className={`trusted-connect ${presence === "online" ? "is-ready" : ""}`}
                            disabled={busy}
                            onClick={() => void connectTrustedWifi(device)}
                          >
                            连接
                          </Button>
                        )}
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </View>

        <View className="device-section active-section">
          {snapshot.sessions.length === 0 ? (
            <View className="overview-empty mobile-card">
              <View className="overview-empty-icon">
                <AppIcon name="devices" tone="muted" />
              </View>
              <View className="overview-empty-copy">
                <Text className="overview-empty-title">尚未连接设备</Text>
              </View>
            </View>
          ) : (
            <>
              <View className="section-heading">
                <View>
                  <Text className="section-title active-title">当前连接</Text>
                </View>
              </View>
              <View className="session-list">
                {snapshot.sessions.map((session) => (
                  <View key={session.profile.sessionId} className="session-card mobile-card">
                <View className="session-card-main" onClick={() => openSession(session.profile.sessionId)}>
                  <View className="session-icon">
                    <AppIcon name="cpr-device" tone="muted" />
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
            </>
          )}
        </View>
      </ScrollView>

      {aboutOpen && (
        <View className="about-backdrop" onClick={() => setAboutOpen(false)}>
          <View className="about-modal" onClick={(event) => event.stopPropagation()}>
            <View className="about-modal-header">
              <Text className="about-modal-title">关于</Text>
              <Button className="modal-close" aria-label="关闭" onClick={() => setAboutOpen(false)}>
                <AppIcon name="close" tone="content" />
              </Button>
            </View>
            <View className="about-heading">
              <Image className="about-logo" src="/assets/logo.png" mode="aspectFit" />
              <View className="about-copy">
                <Text className="about-product">通盛易达智联平台</Text>
                <Text className="about-version">版本 {version}</Text>
              </View>
            </View>
            <View className="about-contact-list">
              <AboutContactRow label="电话" value={company.phone} onClick={() => void Taro.makePhoneCall({ phoneNumber: company.phone })} />
              <AboutContactRow label="官网" value={company.website} onClick={() => void copyAbout(company.website, "官网地址已复制")} />
              <AboutContactRow label="邮箱" value={company.email} onClick={() => void copyAbout(company.email, "邮箱地址已复制")} />
            </View>
          </View>
        </View>
      )}

      {adding && (
        <View className="modal-backdrop" onClick={() => !busy && closeConnection()}>
          <View className="connection-modal" onClick={(event) => event.stopPropagation()}>
            <View className="modal-header">
              <Text className="modal-title">添加设备</Text>
              <Button className="modal-close" aria-label="关闭" onClick={closeConnection}>
                <AppIcon name="close" tone="content" />
              </Button>
            </View>

            <View className="transport-tabs">
              {(["bluetooth", "wifi"] as const).map((kind) => (
                <Button
                  key={kind}
                  className={`transport-tab ${snapshot.connectionKind === kind ? "is-active" : ""}`}
                  disabled={busy}
                  onClick={() => void changeConnectionKind(kind)}
                >
                  <AppIcon
                    name={kind === "wifi" ? "wifi" : "bluetooth"}
                    tone={snapshot.connectionKind === kind ? "primary" : "content"}
                  />
                  <Text>{kind === "wifi" ? "WiFi" : "蓝牙"}</Text>
                </Button>
              ))}
            </View>

            <ScrollView
              className={`connection-body ${snapshot.connectionKind === "wifi" ? "is-wifi" : "is-bluetooth"}`}
              scrollY
            >
              {snapshot.connectionError && (
                <View className="connection-alert alert-error">
                  <Text>{snapshot.connectionError}</Text>
                </View>
              )}
              {pendingHandoff && (
                <View className="connection-alert alert-warning restore-alert">
                  <View>
                    <Text className="restore-title">设备已完成配网</Text>
                    <Text className="restore-copy">
                      请确认手机已连接 {pendingHandoff.targetSsid}，然后继续建立监护连接。
                    </Text>
                  </View>
                  <Button className="primary-button restore-button" disabled={busy} onClick={() => void resumeAfterNetworkRestore()}>
                    已切回，继续
                  </Button>
                </View>
              )}
              {(busy || snapshot.connectionState === "discovering") && (
                <View className="connection-alert alert-info">
                  <Text>{busy ? onboardingPhaseLabel(onboardingPhase) : "正在扫描附近设备…"}</Text>
                  {busy && wifiMethod === "softap" && (
                    <Button className="progress-cancel" onClick={cancelOnboarding}>取消</Button>
                  )}
                </View>
              )}

              {snapshot.connectionKind === "wifi" && (
                <View className="method-section">
                  <View className="method-grid">
                    {([
                      ["softap", "热点"],
                      ["lan", "局域网"],
                      ["ble", "BLE"],
                    ] as const).map(([method, label]) => (
                      <View
                        key={method}
                        className={`method-card ${wifiMethod === method ? "is-active" : ""}`}
                        onClick={() => selectWifiMethod(method)}
                      >
                        <Text className="method-label">{label}</Text>
                      </View>
                    ))}
                  </View>
                </View>
              )}

              {snapshot.connectionKind === "wifi" && (
                <View className="current-wifi-card">
                  <View className="current-wifi-icon">
                    <AppIcon name="wifi" />
                  </View>
                  <View className="current-wifi-copy">
                    <Text className="current-wifi-label">当前网络</Text>
                    <Text className="current-wifi-name">{ssid || "未连接 WiFi"}</Text>
                  </View>
                </View>
              )}

              {snapshot.connectionKind === "wifi" && wifiMethod === "lan" ? (
                <View className="softap-flow">
                  <View className="select-device-heading softap-select-heading">
                    <Text className="select-device-title">局域网中的设备</Text>
                    <Button
                      className="primary-button scan-button"
                      disabled={busy}
                      onClick={() => (lanScanning ? cancelLanScan() : void scanLan())}
                    >
                      <AppIcon className="button-icon" name="search" tone="on-primary" />
                      <Text>{lanScanning ? "取消" : "查找"}</Text>
                    </Button>
                  </View>
                  <ScanResultList
                    emptyIcon="wifi"
                    items={lanDevices.map((entry) => {
                      const presentation = identifyDevice(
                        entry.deviceId,
                        entry.device.profileId,
                      );
                      return {
                        id: entry.deviceId,
                        name: entry.alias ?? presentation.displayName,
                        identifier: entry.device.productNumber ?? presentation.displayName,
                        badges: entry.trusted ? [{ label: "已信任", tone: "success" }] : [],
                        onSelect: () => void selectLanDevice(entry),
                      };
                    })}
                  />
                </View>
              ) : snapshot.connectionKind !== "wifi" || wifiMethod === "ble" ? (
                <>
                  <View className={`select-device-heading ${snapshot.connectionKind === "wifi" ? "softap-select-heading" : ""}`}>
                    <View>
                      <Text className="select-device-title">选择设备</Text>
                    </View>
                    <Button className="primary-button scan-button" disabled={busy} onClick={() => void scan()}>
                      <AppIcon className="button-icon" name="search" tone="on-primary" />
                      <Text>扫描</Text>
                    </Button>
                  </View>

                  <ScanResultList
                    emptyIcon={snapshot.connectionKind === "wifi" ? "wifi" : "bluetooth"}
                    items={snapshot.devices.map((device) => ({
                      id: device.peripheralId,
                      name: device.alias ?? identifyDevice(device.advertisedName).displayName,
                      identifier: device.advertisedName,
                      badges: [
                        // Bluetooth trust says nothing about a WiFi onboarding run.
                        ...(device.trusted && snapshot.connectionKind !== "wifi"
                          ? [{ label: "已信任", tone: "success" }]
                          : []),
                        { label: String(device.rssi ?? "--"), tone: signalTone(device.rssi) },
                      ],
                      onSelect: () => void selectDevice(device),
                    }))}
                  />
                </>
              ) : (
                <View className="softap-flow">
                  {!selectedSoftApDevice ? (
                    <>
                      <View className="select-device-heading softap-select-heading">
                        <Text className="select-device-title">选择设备</Text>
                        <Button className="primary-button scan-button" disabled={busy || softApScanning} onClick={() => void scanSoftAp()}>
                          <AppIcon className="button-icon" name="search" tone="on-primary" />
                          <Text>{softApScanning ? "扫描中" : "扫描"}</Text>
                        </Button>
                      </View>
                      <ScanResultList
                        emptyIcon="wifi"
                        items={softApDevices.map((device) => ({
                          id: device.id,
                          // Titled by device type, matching the Bluetooth list; the
                          // model and serial stay visible in the SSID below it.
                          name: identifyDevice(device.ssid).displayName,
                          identifier: device.ssid,
                          badges: [{ label: String(device.signalStrength), tone: "info" }],
                          onSelect: () => setSelectedSoftApDevice(device),
                        }))}
                      />
                    </>
                  ) : (
                    <View className="network-form soft-surface">
                      <View className="selected-softap-heading">
                        <View>
                          <Text className="softap-title">连接设备热点</Text>
                          <Text className="selected-softap-name">{selectedSoftApDevice.displayName}</Text>
                        </View>
                        <Button className="change-device-button" disabled={busy} onClick={() => setSelectedSoftApDevice(null)}>重新选择</Button>
                      </View>
                      <View className="field compact-field">
                        <Text className="field-label">设备 PIN</Text>
                        <Input
                          className="field-input"
                          password
                          type="number"
                          maxlength={6}
                          value={pairingPin}
                          disabled={busy}
                          placeholder="请输入六位设备 PIN"
                          onInput={(event) =>
                            setPairingPin(event.detail.value.replace(/\D/g, "").slice(0, 6))
                          }
                        />
                      </View>
                      <View className="field compact-field">
                        <Text className="field-label">目标 WiFi 名称</Text>
                        <Input
                          className="field-input"
                          value={ssid}
                          maxlength={20}
                          placeholder="请输入 2.4 GHz WiFi 名称"
                          onInput={(event) => setSsid(event.detail.value)}
                        />
                      </View>
                      <View className="field compact-field">
                        <Text className="field-label">目标 WiFi 密码</Text>
                        <Input
                          className="field-input"
                          password
                          value={wifiPassword}
                          maxlength={32}
                          disabled={busy || openNetwork}
                          placeholder={openNetwork ? "开放网络无需密码" : "请输入 WiFi 密码"}
                          onInput={(event) => setWifiPassword(event.detail.value)}
                        />
                      </View>
                      <View
                        className={`open-network-row ${openNetwork ? "is-checked" : ""}`}
                        onClick={() => !busy && setOpenNetwork((value) => !value)}
                      >
                        <View className="open-network-check">{openNetwork ? "✓" : ""}</View>
                        <Text>这是开放网络（无密码）</Text>
                      </View>
                      <Button
                        className="primary-button softap-start"
                        loading={busy}
                        disabled={busy || !ssid.trim() || !/^[0-9]{6}$/.test(pairingPin)}
                        onClick={() => void startSelectedSoftAp()}
                      >
                        加入热点并连接
                      </Button>
                    </View>
                  )}
                </View>
              )}
            </ScrollView>
          </View>
        </View>
      )}

      {pendingLanDevice && (
        <View className="pairing-backdrop">
          <View className="pairing-modal">
            <Text className="pairing-title">连接局域网设备</Text>
            <Text className="pairing-device">
              {pendingLanDevice.alias ?? identifyDevice(
                pendingLanDevice.deviceId,
                pendingLanDevice.device.profileId,
              ).displayName}
            </Text>
            <View className="field">
              <Text className="field-label">设备名称</Text>
              <Input
                className="field-input"
                value={lanAlias}
                maxlength={24}
                placeholder="给设备起一个本机名称"
                onInput={(event) => setLanAlias(event.detail.value)}
              />
            </View>
            <View className="field">
              <Text className="field-label">设备 PIN</Text>
              <Input
                className="field-input"
                password
                type="number"
                maxlength={6}
                value={pairingPin}
                placeholder="请输入六位设备 PIN"
                onInput={(event) =>
                  setPairingPin(event.detail.value.replace(/\D/g, "").slice(0, 6))
                }
              />
            </View>
            {snapshot.connectionError && (
              <Text className="pairing-error">{snapshot.connectionError}</Text>
            )}
            <View className="pairing-actions">
              <Button
                className="ghost-button"
                disabled={busy}
                onClick={() => setPendingLanDevice(null)}
              >
                取消
              </Button>
              <Button
                className="primary-button"
                loading={busy}
                disabled={busy || !/^[0-9]{6}$/.test(pairingPin)}
                onClick={() => void connectPendingLanDevice()}
              >
                连接
              </Button>
            </View>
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

type ScanResultItem = {
  id: string;
  name: string;
  identifier: string;
  badges: Array<{ label: string; tone: string }>;
  onSelect: () => void;
};

function ScanResultList({ items, emptyIcon }: { items: ScanResultItem[]; emptyIcon: AppIconName }) {
  if (items.length === 0) {
    return (
      <View className="device-empty">
        <AppIcon name={emptyIcon} tone="muted" />
      </View>
    );
  }

  return (
    <View className="device-options">
      {items.map((item) => (
        <View key={item.id} className="device-option" onClick={item.onSelect}>
          <View className="device-option-icon">
            <AppIcon name="cpr-device" tone="muted" />
          </View>
          <View className="device-option-copy">
            <Text className="device-option-name">{item.name}</Text>
            <Text className="device-option-id">{item.identifier}</Text>
          </View>
          <View className="device-option-badges">
            {item.badges.map((badge, index) => (
              <Text key={`${badge.label}-${index}`} className={`badge badge-${badge.tone}`}>{badge.label}</Text>
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}

function formatLastConnected(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function onboardingPhaseLabel(phase: SoftApOnboardingPhase | null): string {
  if (phase === "joiningSetupNetwork") return "正在连接设备临时热点…";
  if (phase === "contactingDevice") return "正在建立安全配网会话…";
  if (phase === "sendingCredentials") return "正在向设备发送 WiFi 配置…";
  if (phase === "restoringNetwork") return "正在切回目标 WiFi…";
  if (phase === "waitingForDeviceNetwork") return "设备正在接入目标局域网…";
  return "正在连接、认证并启动实时数据…";
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "errMsg" in error) {
    return String(error.errMsg);
  }
  return String(error);
}

function AboutContactRow({ label, value, onClick }: { label: string; value: string; onClick: () => void }) {
  return (
    <View className="about-contact-row" onClick={onClick}>
      <Text className="about-contact-label">{label}</Text>
      <Text className="about-contact-value">{value}</Text>
    </View>
  );
}

function getMiniProgramVersion(): string {
  try {
    return wx.getAccountInfoSync().miniProgram.version || "开发版";
  } catch {
    return "开发版";
  }
}

async function copyAbout(value: string, message: string): Promise<void> {
  await Taro.setClipboardData({ data: value });
  await Taro.showToast({ title: message, icon: "none" });
}
