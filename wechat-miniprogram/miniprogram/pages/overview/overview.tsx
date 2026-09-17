import { createInjectionCurrentAlarm, createInjectionCurrentAlarms } from "../../services/injection-pump";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Image, Input, ScrollView, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { AppChrome } from "../../components/app-chrome/app-chrome";
import { AppIcon, type AppIconName } from "../../components/app-icon/app-icon";
import { IconLabel } from "../../components/icon-label/icon-label";
import { ConnectionBody } from "../../components/connection-body/connection-body";
import {
  RealtimeAlarmCenter,
  type RealtimeAlarmSource,
} from "../../components/realtime-alarm-center/realtime-alarm-center";
import {
  SignalIndicator,
  type SignalLevel,
} from "../../components/signal-indicator/signal-indicator";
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
import { createInfusionCurrentAlarm } from "../../services/infusion-pump";
import { createCprCurrentAlarm } from "../../services/cpr-alarm";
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

type ForgetCandidate =
  | { kind: "bluetooth"; deviceId: string; alias: string }
  | { kind: "wifi"; deviceId: string; alias: string };

export default function OverviewPage() {
  const snapshot = useAppStore();
  const [adding, setAdding] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const version = __APP_VERSION__;
  const [pendingDevice, setPendingDevice] = useState<BleDevice | null>(null);
  const [deviceAlias, setDeviceAlias] = useState("");
  const [pairingPin, setPairingPin] = useState("");
  const [rememberTrust, setRememberTrust] = useState(false);
  const [requiresPin, setRequiresPin] = useState(true);
  const [ssid, setSsid] = useState("");
  const [wifiPassword, setWifiPassword] = useState("");
  const [openNetwork, setOpenNetwork] = useState(false);
  const [busy, setBusy] = useState(false);
  const [softApScanning, setSoftApScanning] = useState(false);
  const [softApDevices, setSoftApDevices] = useState<SoftApDevice[]>([]);
  const [selectedSoftApDevice, setSelectedSoftApDevice] = useState<SoftApDevice | null>(null);
  const [softApAlias, setSoftApAlias] = useState("");
  const [wifiMethod, setWifiMethod] = useState<WifiOnboardingMethod>("softap");
  const [lanDevices, setLanDevices] = useState<DiscoveredLanDevice[]>([]);
  const [lanScanning, setLanScanning] = useState(false);
  const [lanScanError, setLanScanError] = useState("");
  const [pendingLanDevice, setPendingLanDevice] = useState<DiscoveredLanDevice | null>(null);
  const [lanAlias, setLanAlias] = useState("");
  const [trustedDevices, setTrustedDevices] = useState<TrustedDeviceCredential[]>([]);
  const [trustedDeviceError, setTrustedDeviceError] = useState("");
  const [onboardingPhase, setOnboardingPhase] = useState<SoftApOnboardingPhase | null>(null);
  const [pendingHandoff, setPendingHandoff] = useState<WifiOnboardingHandoff | null>(null);
  const [wifiPresence, setWifiPresence] = useState<TrustedPresence[]>([]);
  const [wifiScanning, setWifiScanning] = useState(false);
  const [wifiHint, setWifiHint] = useState("");
  const [wifiDetecting, setWifiDetecting] = useState(false);
  const [quickConnectingId, setQuickConnectingId] = useState<string | null>(null);
  const [disconnectingSessionId, setDisconnectingSessionId] = useState<string | null>(null);
  const [sessionActionError, setSessionActionError] = useState("");
  const [forgetCandidate, setForgetCandidate] = useState<ForgetCandidate | null>(null);
  const [forgetting, setForgetting] = useState(false);
  const [forgetError, setForgetError] = useState("");
  const onboardingAttempt = useRef(0);
  const wifiScanAttempt = useRef(0);
  const lanScanAttempt = useRef(0);
  const online = snapshot.sessions.filter((session) => session.connectionState === "connected");
  const alarmSources = useMemo<RealtimeAlarmSource[]>(
    () => snapshot.sessions.map((session) => ({
      id: session.profile.sessionId,
      profileId: session.profile.profileId,
      deviceName: session.profile.alias,
      logs: session.liveLogs,
      currentAlarms: session.profile.profileId === 3 ? createInjectionCurrentAlarms(session.injectionTelemetry, session.lastSync) : undefined,
      currentAlarm: session.profile.profileId === 3
        ? createInjectionCurrentAlarm(session.injectionTelemetry, session.lastSync)
        : session.profile.profileId === 2
        ? createInfusionCurrentAlarm(session.infusionTelemetry?.faultCode ?? 0, session.lastSync)
        : session.profile.profileId === 1
          ? createCprCurrentAlarm(session.status?.faultCode ?? 0, session.lastSync)
          : null,
    })),
    [snapshot.sessions],
  );
  const running = online.filter((session) => session.profile.profileId === 3
    ? session.injectionTelemetry?.status?.state === 1 : (
    session.infusionTelemetry?.runState ?? session.status?.state
  ) === "running").length;
  const alarms = online.filter((session) => getAlarmCount(session) > 0).length;
  const bleScanning = snapshot.connectionState === "discovering";
  const connectionFlowError = snapshot.connectionState === "failed"
    ? snapshot.connectionError
    : "";
  const bluetoothAdapterUnavailable = snapshot.connectionState === "failed" &&
    snapshot.connectionError.includes("蓝牙适配器不可用");

  const trustedAvailability = trustedDevices.map((trustedDevice) => {
    // Keyed on the peripheral, and only against Bluetooth sessions: a Wi-Fi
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
    // manual: one needs a Wi-Fi scan quota, the other sweeps the whole subnet.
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

  function selectWifiMethod(method: WifiOnboardingMethod): void {
    if (busy || method === wifiMethod) return;
    cancelWifiOnboarding();
    setWifiMethod(method);
    setPendingDevice(null);
    setSelectedSoftApDevice(null);
    setPendingHandoff(null);
    setConnectionState("disconnected");
    if (method === "softap") {
      void detectCurrentWifi();
    }
  }

  async function scanLan(): Promise<void> {
    if (busy || lanScanning) return;
    setLanScanning(true);
    setLanScanError("");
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
      setLanScanError(
        devices.length === 0
          ? `未发现可连接设备。${lanGuidance(diagnostics)}`
          : "",
      );
    } catch (error) {
      if (attempt === lanScanAttempt.current) {
        setLanDevices([]);
        setLanScanError(userFacingErrorText(error, "wifiScan"));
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
    setRememberTrust(false);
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
    if (!pendingLanDevice || !lanAlias.trim() || busy || !/^[0-9]{6}$/.test(pairingPin)) return;
    setBusy(true);
    try {
      const profile = await connectLanWifiDevice(
        pendingLanDevice,
        lanAlias.trim(),
        pairingPin,
        rememberTrust,
      );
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
    setRememberTrust(false);
    setWifiPassword("");
    setDeviceAlias(defaultDeviceAlias(device.advertisedName, device.alias));
    // `device.trusted` is Bluetooth trust only; Wi-Fi onboarding never borrows it.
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
    await connectDevice(device, undefined, true);
  }

  async function detectCurrentWifi(): Promise<void> {
    setWifiDetecting(true);
    try {
      await wx.startWifi();
      const result = await wx.getConnectedWifi({ partialInfo: false });
      setSsid(result.wifi?.SSID ?? "");
    } catch {
      setSsid("");
    } finally {
      setWifiDetecting(false);
    }
  }

  async function connectPending(): Promise<void> {
    if (
      !pendingDevice ||
      !deviceAlias.trim() ||
      (requiresPin && !/^[0-9]{6}$/.test(pairingPin)) ||
      busy
    ) return;
    if (snapshot.connectionKind === "wifi" && !ssid.trim()) {
      void Taro.showToast({ title: "请输入 Wi-Fi 名称", icon: "none" });
      return;
    }
    await connectDevice(pendingDevice, pairingPin || undefined);
  }

  async function connectDevice(
    device: BleDevice,
    pin?: string,
    trustChoice = rememberTrust,
  ): Promise<void> {
    if (busy) return;
    setBusy(true);
    try {
      const alias = deviceAlias.trim() || defaultDeviceAlias(device.advertisedName, device.alias);
      const profile =
        snapshot.connectionKind === "bluetooth"
          ? await establishBluetoothSession(device, alias, pin, trustChoice)
          : await provisionAndEstablishWifiSession(
              device,
              alias,
              pin ?? "",
              ssid.trim(),
              wifiPassword,
              trustChoice,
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
    if (!selectedSoftApDevice || !softApAlias.trim() || busy || !ssid.trim()) return;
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
        rememberTrust,
      );
      provisioned = {
        ...provisioned,
        deviceDisplayName: softApAlias.trim(),
      };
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

  function openConnection(): void {
    setConnectionState("disconnected");
    setSessionActionError("");
    setLanScanError("");
    setAdding(true);
  }

  function closeConnection(): void {
    cancelOnboarding();
    cancelLanScan();
    setPendingDevice(null);
    setPendingLanDevice(null);
    setSelectedSoftApDevice(null);
    setDeviceAlias("");
    setSoftApAlias("");
    setRememberTrust(false);
    setLanScanError("");
    setAdding(false);
  }

  function chooseSoftApDevice(device: SoftApDevice): void {
    setSelectedSoftApDevice(device);
    setSoftApAlias(defaultDeviceAlias(device.ssid));
    setPairingPin("");
    setRememberTrust(false);
  }

  function openSession(sessionId: string): void {
    setActiveSession(sessionId);
    void Taro.redirectTo({ url: "/pages/device/device" });
  }

  async function quickConnectTrusted(
    trustedDevice: TrustedDeviceCredential,
    scannedDevice: BleDevice,
  ): Promise<void> {
    if (busy) return;
    setConnectionKind("bluetooth");
    setBusy(true);
    setQuickConnectingId(trustedDevice.peripheralId);
    try {
      const profile = await establishBluetoothSession(
        { ...scannedDevice, trusted: true, alias: trustedDevice.alias },
        trustedDevice.alias,
        undefined,
        true,
      );
      setActiveSession(profile.sessionId);
      await Taro.redirectTo({ url: "/pages/device/device" });
    } catch (error) {
      if (error instanceof PairingPinRequiredError) {
        setPendingDevice({ ...scannedDevice, trusted: true, alias: trustedDevice.alias });
        setRequiresPin(true);
        setDeviceAlias(trustedDevice.alias);
        setPairingPin("");
        setAdding(true);
      }
    } finally {
      setQuickConnectingId(null);
      setBusy(false);
    }
  }

  async function refreshTrustedPresence(): Promise<void> {
    if (busy || wifiScanning || snapshot.connectionState === "discovering") return;
    setWifiScanning(true);
    setWifiHint("");
    const attempt = ++wifiScanAttempt.current;
    const diagnostics = createLanProbeDiagnostics();
    try {
      const bluetoothRefresh = refreshBleDevices().catch(() => undefined);
      const presence = await scanTrustedPresence(
        () => attempt !== wifiScanAttempt.current,
        diagnostics,
        snapshot.sessions
          .filter((session) => session.profile.transport === "wifi" && session.connectionState === "connected")
          .map((session) => session.profile.address),
      );
      await bluetoothRefresh;
      if (attempt !== wifiScanAttempt.current) return;
      setWifiPresence(presence);
      // A sweep that reaches nothing is the only moment the permission hint is
      // actionable, so surface it here rather than warning pre-emptively.
      const reachable = presence.some((entry) => entry.reachableAt !== null);
      setWifiHint(presence.length > 0 && !reachable ? lanGuidance(diagnostics) : "");
    } catch (error) {
      if (attempt !== wifiScanAttempt.current) return;
      setTrustedDeviceError("");
      setWifiHint(userFacingErrorText(error, "wifiPresence"));
    } finally {
      if (attempt === wifiScanAttempt.current) setWifiScanning(false);
    }
  }

  async function connectTrustedWifi(device: TrustedWifiDevice): Promise<void> {
    if (busy) return;
    setBusy(true);
    setQuickConnectingId(`wifi:${device.deviceId}`);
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
      setQuickConnectingId(null);
      setBusy(false);
    }
  }

  async function disconnectCurrent(profile: DeviceProfile): Promise<void> {
    if (disconnectingSessionId) return;
    setDisconnectingSessionId(profile.sessionId);
    setSessionActionError("");
    try {
      await disconnectSession(profile);
    } catch (error) {
      setSessionActionError(userFacingErrorText(error, "deviceDisconnect"));
    } finally {
      setDisconnectingSessionId(null);
    }
  }

  function requestForget(candidate: ForgetCandidate): void {
    setForgetError("");
    setForgetCandidate(candidate);
  }

  async function confirmForget(): Promise<void> {
    if (!forgetCandidate || forgetting) return;
    const candidate = forgetCandidate;
    setForgetting(true);
    setForgetError("");
    try {
      const relatedSessions = snapshot.sessions.filter((session) =>
        candidate.kind === "bluetooth"
          ? session.profile.transport === "bluetooth" &&
            session.profile.address === candidate.deviceId
          : wifiPresence.some(
              ({ device }) =>
                device.deviceId === candidate.deviceId &&
                wifiSessionMatchesTrustedDevice(session.profile, device),
            ),
      );
      for (const session of relatedSessions) {
        await disconnectSession(session.profile);
      }
      if (candidate.kind === "bluetooth") {
        await deleteTrustedDeviceCredential(candidate.deviceId);
        setTrustedDevices((records) =>
          records.filter((record) => record.peripheralId !== candidate.deviceId),
        );
        await refreshBleDevices().catch(() => undefined);
      } else {
        await deleteTrustedWifiDevice(candidate.deviceId);
        await reloadTrustedWifiDevices();
      }
      setTrustedDeviceError("");
      setForgetCandidate(null);
    } catch (error) {
      setForgetError(userFacingErrorText(error, "deviceForget"));
    } finally {
      setForgetting(false);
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
        <View className="screen-scroll-content">
        <View className="overview-heading">
          <View className="overview-heading-copy">
            <Text className="overview-title">设备</Text>
          </View>
          <View className="overview-actions">
            <Button className="add-button" size="mini" onClick={openConnection}>
              <IconLabel icon="plus" label="添加" tone="on-primary" />
            </Button>
            <Button className="settings-button" size="mini" aria-label="关于" onClick={() => setAboutOpen(true)}>
              <AppIcon name="info" tone="content" />
            </Button>
            <RealtimeAlarmCenter sources={alarmSources} showDeviceName notificationPlacement="before-actions" />
          </View>
        </View>

        <View className="stats">
          {[
            ["已连接设备", online.length, "stat-primary"],
            ["运行中", running, "stat-success"],
            ["报警设备", alarms, alarms > 0 ? "stat-error" : ""],
          ].map(([label, value, tone], index) => (
            <View key={String(label)} className={`stat ${index > 0 ? "stat-divider" : ""}`}>
              <Text className={`stat-value ${tone}`}>{value}</Text>
              <Text className="stat-label">{label}</Text>
            </View>
          ))}
        </View>

        {(connectionFlowError || trustedDeviceError || sessionActionError) && !adding && (
          <View className="overview-alert alert-error">
            <Text>{connectionFlowError || trustedDeviceError || sessionActionError}</Text>
          </View>
        )}

        <View className="device-section trusted-section">
          <View className="section-heading trusted-header">
            <View>
              <Text className="section-title trusted-title">已信任设备</Text>
            </View>
            <Button
              className="trusted-refresh"
              size="mini"
              disabled={busy || wifiScanning || snapshot.connectionState === "discovering"}
              onClick={() => void refreshTrustedPresence()}
            >
              <IconLabel
                icon="refresh"
                label="刷新"
                tone="content"
                iconClassName={wifiScanning || snapshot.connectionState === "discovering" ? "inline-spinner" : ""}
              />
            </Button>
          </View>

          {wifiHint !== "" && (
            <View className="connection-alert alert-warning lan-hint">
              <Text>{wifiHint}</Text>
            </View>
          )}

          {trustedAvailability.length === 0 && wifiPresence.length === 0 ? (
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
                const isQuickConnecting = quickConnectingId === trustedDevice.peripheralId;
                const blockReason = presence === "connected"
                  ? null
                  : bluetoothAdapterUnavailable
                    ? "adapterUnavailable"
                    : presence === "online"
                      ? null
                      : "offline";
                const displayPresence = blockReason === "adapterUnavailable" ? "offline" : presence;
                return (
                <View key={trustedDevice.peripheralId} className={`trusted-card mobile-card presence-${displayPresence}`}>
                  <View className="trusted-card-main">
                    <View className="trusted-device-icon">
                      <AppIcon name={deviceTypeIcon(presentation.type)} tone="muted" />
                    </View>
                    <View className="trusted-device-copy">
                      <View className="trusted-name-row">
                        <Text className="trusted-name">{trustedDevice.alias || presentation.displayName}</Text>
                        <Text className={`badge badge-${displayPresence === "connected" ? "success" : displayPresence === "online" ? "info" : "muted"}`}>
                          {blockReason === "adapterUnavailable"
                            ? "蓝牙不可用"
                            : displayPresence === "connected"
                              ? "已连接"
                              : displayPresence === "online"
                                ? "可连接"
                                : "未在线"}
                        </Text>
                      </View>
                      <Text className="trusted-model">{trustedDevice.advertisedName}</Text>
                    </View>
                  </View>
                  <View className="trusted-card-footer">
                    <View className="trusted-last-seen">
                      <AppIcon className="trusted-transport-icon" name="bluetooth" tone="muted" />
                      <Text className="trusted-last-seen-text">
                        上次连接 {formatLastConnected(trustedDevice.lastConnectedAt)}
                      </Text>
                      {scannedDevice?.rssi !== undefined && (
                        <SignalIndicator rssi={scannedDevice.rssi} />
                      )}
                    </View>
                    <View className="trusted-actions">
                      <Button
                        className="trusted-forget"
                        size="mini"
                        disabled={busy}
                        aria-label="忘记设备"
                        onClick={() => requestForget({
                          kind: "bluetooth",
                          deviceId: trustedDevice.peripheralId,
                          alias: trustedDevice.alias || presentation.displayName,
                        })}
                      >
                        <AppIcon name="trash" tone="error" />
                      </Button>
                      {presence === "connected" && session ? (
                        <Button className="trusted-connect is-ready has-arrow" size="mini" onClick={() => openSession(session.profile.sessionId)}>
                          <IconLabel icon="arrow" label="打开" tone="on-primary" iconPosition="end" iconClassName="trusted-open-arrow" />
                        </Button>
                      ) : (
                        <Button
                          className={`trusted-connect ${presence === "online" ? "is-ready" : ""} ${isQuickConnecting || blockReason === "adapterUnavailable" ? "is-wide" : ""}`}
                          size="mini"
                          disabled={busy || blockReason !== null || !scannedDevice}
                          onClick={() => scannedDevice && void quickConnectTrusted(trustedDevice, scannedDevice)}
                        >
                          {isQuickConnecting ? (
                            <IconLabel icon="refresh" label="连接中…" tone="on-primary" iconClassName="inline-spinner" />
                          ) : (
                            <Text maxLines={1} overflow="clip">
                              {blockReason === "adapterUnavailable"
                                ? "蓝牙不可用"
                                : blockReason === "offline"
                                  ? "未在线"
                                  : "连接"}
                            </Text>
                          )}
                        </Button>
                      )}
                    </View>
                  </View>
                </View>
                );
              })}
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
                            {presence === "connected" ? "已连接" : presence === "online" ? "可连接" : wifiScanning ? "刷新中" : "未在线"}
                          </Text>
                        </View>
                        <Text className="trusted-model">
                          {device.productNumber ?? device.advertisedName}
                        </Text>
                      </View>
                    </View>
                    <View className="trusted-card-footer">
                      <View className="trusted-last-seen">
                        <AppIcon className="trusted-transport-icon" name="wifi" tone="muted" />
                        <Text className="trusted-last-seen-text">
                          上次连接 {formatLastConnected(device.lastConnectedAt)}
                        </Text>
                      </View>
                      <View className="trusted-actions">
                        <Button
                          className="trusted-forget"
                          size="mini"
                          disabled={busy}
                          aria-label="忘记设备"
                          onClick={() => requestForget({
                            kind: "wifi",
                            deviceId: device.deviceId,
                            alias: device.alias || presentation.displayName,
                          })}
                        >
                          <AppIcon name="trash" tone="error" />
                        </Button>
                        {presence === "connected" && session ? (
                          <Button className="trusted-connect is-ready has-arrow" size="mini" onClick={() => openSession(session.profile.sessionId)}>
                            <IconLabel icon="arrow" label="打开" tone="on-primary" iconPosition="end" iconClassName="trusted-open-arrow" />
                          </Button>
                        ) : (
                          <Button
                            className={`trusted-connect ${presence === "online" ? "is-ready" : ""} ${quickConnectingId === `wifi:${device.deviceId}` ? "is-wide" : ""}`}
                            size="mini"
                            disabled={busy || presence !== "online"}
                            onClick={() => void connectTrustedWifi(device)}
                          >
                            {quickConnectingId === `wifi:${device.deviceId}` ? (
                              <IconLabel icon="refresh" label="连接中…" tone="on-primary" iconClassName="inline-spinner" />
                            ) : (
                              <Text maxLines={1} overflow="clip">{presence === "online" ? "连接" : "未在线"}</Text>
                            )}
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
          {online.length === 0 ? (
            <View className="overview-empty mobile-card" role="button" aria-label="添加设备" onClick={openConnection}>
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
                {online.map((session) => {
                  const presentation = identifyDevice(
                    session.profile.advertisedName,
                    session.profile.profileId,
                  );
                  const bluetoothTrust = session.profile.transport === "bluetooth"
                    ? trustedDevices.find((device) => device.peripheralId === session.profile.address)
                    : undefined;
                  const wifiTrust = session.profile.transport === "wifi"
                    ? wifiPresence.find(({ device }) =>
                        wifiSessionMatchesTrustedDevice(session.profile, device),
                      )?.device
                    : undefined;
                  const disconnecting = disconnectingSessionId === session.profile.sessionId;
                  const runState = session.infusionTelemetry?.runState ?? session.status?.state;
                  return (
                    <View key={session.profile.sessionId} className="session-card mobile-card">
                      <View className="session-card-main" role="button" aria-label={`打开 ${presentation.displayName}`} onClick={() => openSession(session.profile.sessionId)}>
                        <View className="session-icon">
                          <AppIcon name={deviceTypeIcon(presentation.type)} tone="muted" />
                        </View>
                        <View className="session-copy">
                          <View className="session-title-row">
                            <Text className="session-name">{presentation.displayName || "--"}</Text>
                            <Text className={`badge badge-${stateTone(runState)}`}>
                              {stateLabel(runState)}
                            </Text>
                          </View>
                          <Text className="session-model">
                            {session.profile.productNumber?.trim() || session.profile.advertisedName || presentation.displayName || "--"}
                          </Text>
                        </View>
                      </View>
                      <View className="session-footer">
                        <Text className="session-transport">
                          {session.profile.transport === "wifi" ? "Wi-Fi" : "蓝牙"}
                        </Text>
                        <View className="session-actions">
                          <Button
                            className="session-action session-disconnect-button"
                            disabled={disconnecting}
                            aria-label={disconnecting ? "正在断开" : "断开"}
                            onClick={() => void disconnectCurrent(session.profile)}
                          >
                            {disconnecting ? (
                              <AppIcon name="refresh" tone="content" className="inline-spinner session-action-spinner" />
                            ) : (
                              <AppIcon name="disconnect" tone="content" />
                            )}
                          </Button>
                          {(bluetoothTrust || wifiTrust) && (
                            <Button
                              className="session-action session-forget-button"
                              disabled={disconnecting}
                              aria-label="忘记设备"
                              onClick={() => requestForget(
                                bluetoothTrust
                                  ? {
                                      kind: "bluetooth",
                                      deviceId: bluetoothTrust.peripheralId,
                                      alias: bluetoothTrust.alias || presentation.displayName,
                                    }
                                  : {
                                      kind: "wifi",
                                      deviceId: wifiTrust!.deviceId,
                                      alias: wifiTrust!.alias || presentation.displayName,
                                    },
                              )}
                            >
                              <AppIcon name="trash" tone="error" />
                            </Button>
                          )}
                          <Button
                            className="session-action session-open-button"
                            aria-label="打开设备"
                            onClick={() => openSession(session.profile.sessionId)}
                          >
                            <AppIcon name="arrow" tone="on-primary" />
                          </Button>
                        </View>
                      </View>
                    </View>
                  );
                })}
              </View>
            </>
          )}
          <View className="alarm-floating-spacer" aria-hidden />
        </View>
        </View>
      </ScrollView>

      {aboutOpen && (
        <View className="about-backdrop" role="presentation" onClick={() => setAboutOpen(false)}>
          <View className="about-modal" role="dialog" aria-modal="true" aria-label="关于通盛易达智联平台" onClick={(event) => event.stopPropagation()}>
            <Button className="about-modal-close" aria-label="关闭" onClick={() => setAboutOpen(false)}>
              <AppIcon name="close" tone="content" />
            </Button>
            <View className="about-heading">
              <Image className="about-logo" src="/assets/logo.png" mode="aspectFit" />
              <Text className="about-product">通盛易达智联平台</Text>
              <Text className="about-version">v{version}</Text>
            </View>
            <View className="about-contact-list">
              <AboutContactRow label="电话" value={company.phone} />
              <AboutContactRow label="官网" value={company.website} />
              <AboutContactRow label="邮箱" value={company.email} />
            </View>
          </View>
        </View>
      )}

      {forgetCandidate && (
        <View
          className="forget-backdrop"
          onClick={() => {
            if (!forgetting) setForgetCandidate(null);
          }}
        >
          <View className="forget-modal" onClick={(event) => event.stopPropagation()}>
            <View className="forget-icon">
              <AppIcon name="trash" tone="error" />
            </View>
            <Text className="forget-title">忘记此设备？</Text>
            <Text className="forget-device-name">{forgetCandidate.alias || "--"}</Text>
            <Text className="forget-description">
              将断开连接，并删除此设备保存的信任关系、配对凭据或网络地址。下次需要重新添加设备。
            </Text>
            {forgetError && <Text className="forget-error">{forgetError}</Text>}
            <View className="forget-actions">
              <Button
                className="ghost-button"
                disabled={forgetting}
                onClick={() => setForgetCandidate(null)}
              >
                取消
              </Button>
              <Button
                className="forget-confirm-button"
                disabled={forgetting}
                onClick={() => void confirmForget()}
              >
                {forgetting
                  ? <IconLabel icon="refresh" label="正在忘记" tone="on-primary" iconClassName="inline-spinner" />
                  : "断开并忘记"}
              </Button>
            </View>
          </View>
        </View>
      )}

      {adding && (
        <View className="modal-backdrop" onClick={() => !busy && closeConnection()}>
          <View className="connection-modal" onClick={(event) => event.stopPropagation()}>
            <View className="modal-header">
              <Text className="modal-title">添加设备</Text>
              <Button className="modal-close" aria-label="关闭" disabled={busy} onClick={closeConnection}>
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
                  <IconLabel
                    icon={kind === "wifi" ? "wifi" : "bluetooth"}
                    label={kind === "wifi" ? "Wi-Fi" : "蓝牙"}
                    tone={snapshot.connectionKind === kind ? "primary" : "content"}
                  />
                </Button>
              ))}
            </View>

            <ConnectionBody>
              {connectionFlowError && (
                <View className="connection-alert alert-error">
                  <Text>{connectionFlowError}</Text>
                </View>
              )}
              {pendingHandoff && (
                <View className="connection-alert alert-warning restore-alert">
                  <View>
                    <Text className="restore-title">设备已成功接入 Wi-Fi</Text>
                    <Text className="restore-copy">
                      请确认手机已连接 {pendingHandoff.targetSsid}，然后继续建立监护连接。
                    </Text>
                  </View>
                  <Button className="primary-button restore-button" disabled={busy} onClick={() => void resumeAfterNetworkRestore()}>
                    已切回，继续
                  </Button>
                </View>
              )}
              {busy && (
                <View className="connection-alert alert-info">
                  <Text>{onboardingPhaseLabel(onboardingPhase)}</Text>
                  {snapshot.connectionKind === "wifi" && (
                    <Button className="progress-cancel" onClick={cancelOnboarding}>取消</Button>
                  )}
                </View>
              )}

              {snapshot.connectionKind === "wifi" && (
                <>
                  <View className="lan-device-section soft-surface">
                    <View className="select-device-heading">
                      <View>
                        <Text className="select-device-title">同一网络中的设备</Text>
                        <Text className="select-device-help">扫描已入网设备；首次由此 App 连接时需输入设备 PIN 和本地别名。</Text>
                      </View>
                      <Button
                        className={`primary-button scan-button ${lanScanning ? "is-scanning" : ""}`}
                        size="mini"
                        disabled={busy || lanScanning}
                        onClick={() => void scanLan()}
                      >
                        <IconLabel icon={lanScanning ? "refresh" : "search"} label={lanScanning ? "扫描中" : "扫描"} tone="on-primary" iconClassName={lanScanning ? "button-icon inline-spinner" : "button-icon"} />
                      </Button>
                    </View>
                    {lanScanError && (
                      <View className="lan-scan-error">
                        <Text>{lanScanError}</Text>
                      </View>
                    )}
                    {lanDevices.length > 0 && (
                      <ScanResultList
                        emptyIcon="wifi"
                        items={lanDevices.map((entry) => {
                          const presentation = identifyDevice(
                            entry.deviceId,
                            entry.device.profileId,
                          );
                          return {
                            id: entry.deviceId,
                            icon: deviceTypeIcon(presentation.type),
                            name: presentation.displayName,
                            identifier: entry.device.productNumber ?? entry.device.model,
                            badges: entry.trusted ? [{ label: "已信任", tone: "success" }] : [],
                            onSelect: () => void selectLanDevice(entry),
                          };
                        })}
                      />
                    )}
                  </View>

                  <View className="connection-divider">
                    <Text>设备尚未入网时选择配网方式</Text>
                  </View>

                  <View className="method-section">
                    <View className="method-grid">
                      {([
                        ["softap", "热点"],
                        ["ble", "BLE"],
                      ] as const).map(([method, label]) => (
                        <View
                          key={method}
                          className={`method-card ${wifiMethod === method ? "is-active" : ""}`}
                          role="radio"
                          aria-checked={wifiMethod === method}
                          onClick={() => selectWifiMethod(method)}
                        >
                          <Text className="method-label">{label}</Text>
                        </View>
                      ))}
                    </View>
                  </View>
                </>
              )}

              {snapshot.connectionKind === "wifi" && (
                <View className="current-wifi-card">
                  <View className="current-wifi-icon">
                    <AppIcon name="wifi" />
                  </View>
                  <View className="current-wifi-copy">
                    <Text className="current-wifi-label">当前网络</Text>
                    <Text className="current-wifi-name">
                      {wifiDetecting ? "正在识别…" : ssid || "未连接 Wi-Fi"}
                    </Text>
                  </View>
                </View>
              )}

              {snapshot.connectionKind !== "wifi" || wifiMethod === "ble" ? (
                <>
                  <View className={`select-device-heading ${snapshot.connectionKind === "wifi" ? "softap-select-heading" : ""}`}>
                    <View>
                      <Text className="select-device-title">选择设备</Text>
                    </View>
                    <Button className={`primary-button scan-button ${bleScanning ? "is-scanning" : ""}`} size="mini" disabled={busy || bleScanning} onClick={() => void scan()}>
                      <IconLabel icon={bleScanning ? "refresh" : "search"} label={bleScanning ? "扫描中" : "扫描"} tone="on-primary" iconClassName={bleScanning ? "button-icon inline-spinner" : "button-icon"} />
                    </Button>
                  </View>

                  <ScanResultList
                    emptyIcon={snapshot.connectionKind === "wifi" ? "wifi" : "bluetooth"}
                    items={snapshot.devices.map((device) => ({
                      id: device.peripheralId,
                      icon: deviceTypeIcon(identifyDevice(device.advertisedName).type),
                      name: device.alias ?? identifyDevice(device.advertisedName).displayName,
                      identifier: device.advertisedName || "--",
                      badges: [
                        // Bluetooth trust says nothing about a Wi-Fi onboarding run.
                        ...(device.trusted && snapshot.connectionKind !== "wifi"
                          ? [{ label: "已信任", tone: "success" }]
                          : []),
                      ],
                      signalRssi: device.rssi,
                      onForget: device.trusted && snapshot.connectionKind !== "wifi"
                        ? () => requestForget({
                            kind: "bluetooth",
                            deviceId: device.peripheralId,
                            alias: device.alias ?? identifyDevice(device.advertisedName).displayName,
                          })
                        : undefined,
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
                        <Button className={`primary-button scan-button ${softApScanning ? "is-scanning" : ""}`} size="mini" disabled={busy || softApScanning} onClick={() => void scanSoftAp()}>
                          <IconLabel icon={softApScanning ? "refresh" : "search"} label={softApScanning ? "扫描中" : "扫描"} tone="on-primary" iconClassName={softApScanning ? "button-icon inline-spinner" : "button-icon"} />
                        </Button>
                      </View>
                      <ScanResultList
                        emptyIcon="wifi"
                        items={softApDevices.map((device) => ({
                          id: device.id,
                          icon: deviceTypeIcon(identifyDevice(device.ssid).type),
                          // Titled by device type, matching the Bluetooth list; the
                          // model and serial stay visible in the SSID below it.
                          name: identifyDevice(device.ssid).displayName,
                          identifier: device.ssid || "--",
                          badges: [],
                          signalLevel: softApSignalLevel(device.signalStrength),
                          onSelect: () => chooseSoftApDevice(device),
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
                        <Button
                          className="change-device-button"
                          disabled={busy}
                          onClick={() => {
                            setSelectedSoftApDevice(null);
                            setSoftApAlias("");
                          }}
                        >
                          重新选择
                        </Button>
                      </View>
                      <View className="field compact-field">
                        <Text className="field-label">设备别名</Text>
                        <Input
                          className="field-input"
                          value={softApAlias}
                          maxlength={64}
                          disabled={busy}
                          placeholder="请输入本地设备别名"
                          onInput={(event) => setSoftApAlias(event.detail.value)}
                        />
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
                      <View
                        className={`trust-device-row ${rememberTrust ? "is-checked" : ""}`}
                        role="checkbox"
                        aria-checked={rememberTrust}
                        onClick={() => !busy && setRememberTrust((value) => !value)}
                      >
                        <View className="trust-device-check">{rememberTrust ? "✓" : ""}</View>
                        <View className="trust-device-copy">
                          <Text className="trust-device-label">信任此设备</Text>
                          <Text className="trust-device-hint">信任后将安全保存 PIN，便于下次快速连接。</Text>
                        </View>
                      </View>
                      <View className="field compact-field">
                        <Text className="field-label">目标 Wi-Fi 名称</Text>
                        <Input
                          className="field-input"
                          value={ssid}
                          maxlength={20}
                          placeholder="请输入 2.4 GHz Wi-Fi 名称"
                          onInput={(event) => setSsid(event.detail.value)}
                        />
                      </View>
                      <View className="field compact-field">
                        <Text className="field-label">目标 Wi-Fi 密码</Text>
                        <Input
                          className="field-input"
                          password
                          value={wifiPassword}
                          maxlength={32}
                          disabled={busy || openNetwork}
                          placeholder={openNetwork ? "开放网络无需密码" : "请输入 Wi-Fi 密码"}
                          onInput={(event) => setWifiPassword(event.detail.value)}
                        />
                      </View>
                      <View
                        className={`open-network-row ${openNetwork ? "is-checked" : ""}`}
                        role="checkbox"
                        aria-checked={openNetwork}
                        onClick={() => !busy && setOpenNetwork((value) => !value)}
                      >
                        <View className="open-network-check">{openNetwork ? "✓" : ""}</View>
                        <Text>这是开放网络（无密码）</Text>
                      </View>
                      <Button
                        className="primary-button softap-start"
                        disabled={busy || !softApAlias.trim() || !ssid.trim() || !/^[0-9]{6}$/.test(pairingPin)}
                        onClick={() => void startSelectedSoftAp()}
                      >
                        {busy
                          ? <IconLabel icon="refresh" label="加入热点并连接" tone="on-primary" iconClassName="inline-spinner" />
                          : "加入热点并连接"}
                      </Button>
                    </View>
                  )}
                </View>
              )}
            </ConnectionBody>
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
              <Text className="field-label">设备别名</Text>
              <Input
                className="field-input"
                value={lanAlias}
                maxlength={64}
                placeholder="请输入本地设备别名"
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
            <View
              className={`trust-device-row ${rememberTrust ? "is-checked" : ""}`}
              role="checkbox"
              aria-checked={rememberTrust}
              onClick={() => !busy && setRememberTrust((value) => !value)}
            >
              <View className="trust-device-check">{rememberTrust ? "✓" : ""}</View>
              <View className="trust-device-copy">
                <Text className="trust-device-label">信任此设备</Text>
                <Text className="trust-device-hint">信任后将安全保存 PIN，便于下次快速连接。</Text>
              </View>
            </View>
            {connectionFlowError && (
              <Text className="pairing-error">{connectionFlowError}</Text>
            )}
            {busy && <Text className="pairing-progress">正在验证设备 PIN 并建立连接…</Text>}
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
                disabled={busy || !lanAlias.trim() || !/^[0-9]{6}$/.test(pairingPin)}
                onClick={() => void connectPendingLanDevice()}
              >
                {busy
                  ? <IconLabel icon="refresh" label="配对并连接" tone="on-primary" iconClassName="inline-spinner" />
                  : "配对并连接"}
              </Button>
            </View>
          </View>
        </View>
      )}

      {pendingDevice && (
        <View className="pairing-backdrop">
          <View className="pairing-modal">
            <Text className="pairing-title">
              {snapshot.connectionKind === "wifi" ? "Wi-Fi 配对" : "蓝牙配对"}
            </Text>
            <Text className="pairing-device">{pendingDevice.alias ?? pendingDevice.advertisedName}</Text>
            {(snapshot.connectionKind === "wifi" || !pendingDevice.trusted) && (
              <View className="field">
                <Text className="field-label">设备别名</Text>
                <Input
                  className="field-input"
                  value={deviceAlias}
                  maxlength={64}
                  disabled={busy}
                  placeholder="请输入本地设备别名"
                  onInput={(event) => setDeviceAlias(event.detail.value)}
                />
              </View>
            )}
            {requiresPin && (
              <>
                <View className="field">
                  <Text className="field-label">设备 PIN</Text>
                  <Input
                    className="field-input"
                    password
                    type="number"
                    maxlength={6}
                    value={pairingPin}
                    placeholder="请输入六位设备 PIN"
                    onInput={(event) => setPairingPin(event.detail.value.replace(/\D/g, "").slice(0, 6))}
                  />
                </View>
                <View
                  className={`trust-device-row ${rememberTrust ? "is-checked" : ""}`}
                  role="checkbox"
                  aria-checked={rememberTrust}
                  onClick={() => !busy && setRememberTrust((value) => !value)}
                >
                  <View className="trust-device-check">{rememberTrust ? "✓" : ""}</View>
                  <View className="trust-device-copy">
                    <Text className="trust-device-label">信任此设备</Text>
                    <Text className="trust-device-hint">信任后将安全保存 PIN，便于下次快速连接。</Text>
                  </View>
                </View>
              </>
            )}

            {snapshot.connectionKind === "wifi" && (
              <>
                <View className="field">
                  <Text className="field-label">Wi-Fi 名称</Text>
                  <Input
                    className="field-input"
                    value={ssid}
                    maxlength={20}
                    placeholder="当前局域网 SSID"
                    onInput={(event) => setSsid(event.detail.value)}
                  />
                </View>
                <View className="field">
                  <Text className="field-label">Wi-Fi 密码</Text>
                  <Input
                    className="field-input"
                    password
                    value={wifiPassword}
                    maxlength={32}
                    placeholder="请输入 Wi-Fi 密码"
                    onInput={(event) => setWifiPassword(event.detail.value)}
                  />
                </View>
              </>
            )}

            {connectionFlowError && <Text className="pairing-error">{connectionFlowError}</Text>}
            {busy && (
              <Text className="pairing-progress">
                {snapshot.connectionKind === "wifi"
                  ? "正在验证配对码并接入当前网络…"
                  : "正在连接、认证并启动实时数据…"}
              </Text>
            )}
            <View className="pairing-actions">
              <Button className="ghost-button" disabled={busy} onClick={() => setPendingDevice(null)}>取消</Button>
              <Button
                className="primary-button"
                disabled={busy || !deviceAlias.trim() || (requiresPin && !/^[0-9]{6}$/.test(pairingPin))}
                onClick={() => void connectPending()}
              >
                {busy
                  ? <IconLabel icon="refresh" label="配对并连接" tone="on-primary" iconClassName="inline-spinner" />
                  : "配对并连接"}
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

function softApSignalLevel(strength: number): SignalLevel {
  if (!Number.isFinite(strength) || strength <= 0) return "unknown";
  if (strength >= 67) return "strong";
  if (strength >= 34) return "medium";
  return "weak";
}

type ScanResultItem = {
  id: string;
  icon: AppIconName;
  name: string;
  identifier: string;
  badges: Array<{ label: string; tone: string }>;
  signalRssi?: number;
  signalLevel?: SignalLevel;
  onForget?: () => void;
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
        <View key={item.id} className="device-option">
          <Button className="device-option-select" aria-label={`选择 ${item.name}`} onClick={item.onSelect}>
            <View className="device-option-icon">
              <AppIcon name={item.icon} tone="muted" />
            </View>
            <View className="device-option-copy">
              <Text className="device-option-name">{item.name || "--"}</Text>
              <Text className="device-option-id">{item.identifier || "--"}</Text>
            </View>
            <View className="device-option-badges">
              {item.badges.map((badge, index) => (
                <Text key={`${badge.label}-${index}`} className={`badge badge-${badge.tone}`}>{badge.label}</Text>
              ))}
              {(item.signalRssi !== undefined || item.signalLevel !== undefined) && (
                <SignalIndicator rssi={item.signalRssi} level={item.signalLevel} />
              )}
            </View>
          </Button>
          {item.onForget && (
            <Button className="device-option-forget" size="mini" aria-label={`忘记 ${item.name}`} onClick={item.onForget}>
              <View className="device-option-forget-visual">
                <AppIcon name="trash" tone="error" />
              </View>
            </Button>
          )}
        </View>
      ))}
    </View>
  );
}

function formatLastConnected(value: string): string {
  if (!value.trim()) return "--";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value || "--";
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function onboardingPhaseLabel(phase: SoftApOnboardingPhase | null): string {
  if (phase === "joiningSetupNetwork") return "正在连接设备临时热点…";
  if (phase === "contactingDevice") return "正在建立安全配网会话…";
  if (phase === "sendingCredentials") return "正在向设备发送 Wi-Fi 配置…";
  if (phase === "restoringNetwork") return "正在切回目标 Wi-Fi…";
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

function AboutContactRow({ label, value }: { label: string; value: string }) {
  return (
    <View className="about-contact-row">
      <Text className="about-contact-label">{label}</Text>
      <Text className="about-contact-value">{value}</Text>
    </View>
  );
}
