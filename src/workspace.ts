import { cleanup, computed, platform, signal, type Accessor } from "nsh";
import type { Checkpoints } from "./checkpoints";
import { createWorkspaceSessions } from "./workspace/sessions";
import { connectSerial, disconnectSerial, type SerialConnectInput } from "./lib/serial-client";
import {
  BlePairingPinRequiredError,
  BleStreamStartError,
  connectBleDevice,
  disconnectBleDevice,
  establishBleTelemetrySession,
  forgetBleDevice,
  getCurrentWifiNetwork,
  loadTrustedBleDevices,
  loadBleLogStorage,
  scanBleDevices,
} from "./lib/ble-client";
import { initialConnectionFeedback, reduceConnectionFeedback } from "./lib/connection-feedback";
import { restoreKnownSessionAfterFailedAttempt } from "./lib/connection-attempt-events";
import {
  WifiPairingPinRequiredError,
  WifiStreamStartError,
  disconnectWifiDevice,
  establishTrustedWifiTelemetrySession,
  establishWifiTelemetrySession,
  forgetTrustedWifiDevice,
  loadWifiLogStorage,
  loadTrustedWifiDevices,
  scanTrustedWifiPresence,
  trustWifiDevice,
} from "./lib/wifi-client";
import { createDeviceSession, reduceDeviceSession } from "./lib/device-kernel/session";
import type { DeviceProfile } from "./lib/device-kernel/types";
import { deviceRegistry } from "./lib/device-kernel";
import { canonicalDeviceName, infusionPumpModelName, injectionPumpModelName } from "./lib/device-identification";
import { forgetTrustedDeviceConnections } from "./lib/forget-device";
import { resolveLocalizedText, type Locale, type LocalizedText } from "./lib/i18n";
import { recordTelemetryDiagnosticEvent, recordUiErrorDiagnosticEvent } from "./lib/commands";
import { userFacingErrorText, type UserFacingErrorContext } from "./lib/user-facing-error";
import { coalesceTrustedWifiDevices, upsertTrustedWifiDevice } from "./lib/trusted-wifi-device-list";
import type { WifiOnboardingEndpoint, WifiOnboardingStartResult } from "./lib/wifi-onboarding-client";
import type {
  BleDevice,
  BleStatusEvent,
  ConnectionKind,
  CurrentWifiNetwork,
  LanWifiDevice,
  PageKey,
  TrustedBleDevice,
  TrustedWifiDevice,
} from "./lib/types";

function createBootstrappedSession(
  profile: DeviceProfile,
  status: BleStatusEvent | null,
) {
  const session = createDeviceSession(profile, deviceRegistry);
  return status === null
    ? session
    : reduceDeviceSession(
      session,
      { type: "status", payload: status, receivedAt: new Date() },
      deviceRegistry,
    );
}

/*
 * Android 宿主未打包 btleplug 的 Java 层，蓝牙不可用；系统也不向应用提供当前 Wi-Fi 名称。
 * 这两项只服务于蓝牙连接与新设备配网，Android 上跳过探测，避免每次刷新都显示错误。
 */
const androidHost = platform.os === "android";

/** 组合设备事件与会话视图，统一处理配对、断开和连接异常反馈。 */
export function createWorkspace(locale: Accessor<Locale>, checkpoints: Checkpoints, ready: Promise<unknown>) {
  const activePage = signal<PageKey>("overview");
  const sidebarCollapsed = signal(true);
  const toggleSidebar = () => sidebarCollapsed.update((value) => !value);
  const activeSessionId = signal<string | null>(null);
  const {
    sessions, visibleSessions, allAlarmSources, sessionNotice, knownSessionIds, connectionAttemptEvents,
    wifiStreamHealth, infusionStatusPoller, registerSession, removeSession, unregisterSession,
    loadLogStorageInto, observe,
  } = createWorkspaceSessions(locale, checkpoints);
  const selectedKind = signal<ConnectionKind>("bluetooth");
  const bluetoothDevices = signal<BleDevice[]>([]);
  const trustedDevices = signal<TrustedBleDevice[]>([]);
  const trustedWifiDevices = signal<TrustedWifiDevice[]>([]);
  const reachableWifiDeviceIds = signal<string[]>([]);
  const wifiPresenceError = signal("");
  const currentWifiNetwork = signal<CurrentWifiNetwork | null>(null);
  const isWifiNetworkLoading = signal(false);
  const isRefreshing = signal(false);
  const isConnecting = signal(false);
  const disconnectingSessionId = signal<string | null>(null);
  const connectionFeedback = signal(initialConnectionFeedback);
  function dispatchConnectionFeedback(action: Parameters<typeof reduceConnectionFeedback>[1]) {
    connectionFeedback.update(current => reduceConnectionFeedback(current, action));
  }
  let connectionFeedbackGeneration = 0;
  let bluetoothScanRequestId = 0;
  let wifiNetworkRequestId = 0;

  function resetConnectionFeedback() {
    const generation = connectionFeedbackGeneration + 1;
    connectionFeedbackGeneration = generation;
    dispatchConnectionFeedback({ type: "reset", generation });
    return generation;
  }

  function reportConnectionError(
    generation: number,
    message: LocalizedText,
  ) {
    dispatchConnectionFeedback({
      type: "report",
      generation,
      source: "connection-flow",
      message,
    });
  }

  function presentError(error: unknown, context: UserFacingErrorContext) {
    void recordUiErrorDiagnosticEvent(context, error);
    return userFacingErrorText(locale(), error, context);
  }

  function openSession(sessionId: string) {
    activeSessionId.set(sessionId);
    activePage.set("device");
  }

  // 后台探测更新设备列表和诊断，保留用户正在处理的连接提示。
  async function refresh({ background = false } = {}) {
    const feedbackGeneration = background ? null : resetConnectionFeedback();
    const requestId = bluetoothScanRequestId + 1;
    bluetoothScanRequestId = requestId;
    isRefreshing.set(true);
    try {
      const trustedDevicesRequest = loadTrustedBleDevices().then((devices) => {
        if (requestId === bluetoothScanRequestId) {
          trustedDevices.set(devices);
        }
      });
      const trustedWifiDevicesRequest = loadTrustedWifiDevices().then((devices) => {
        if (requestId === bluetoothScanRequestId) {
          trustedWifiDevices.set(coalesceTrustedWifiDevices(devices));
        }
      });
      // 空列表表示没有可达设备，探测失败时单独显示错误。
      const lanPresenceRequest = scanTrustedWifiPresence()
        .then((deviceIds) => {
          if (requestId === bluetoothScanRequestId) {
            reachableWifiDeviceIds.set(deviceIds);
            wifiPresenceError.set("");
          }
        })
        .catch((error) => {
          if (requestId !== bluetoothScanRequestId) return;
          reachableWifiDeviceIds.set([]);
          wifiPresenceError.set(presentError(error, "wifiPresence"));
        });
      const [devices] = await Promise.all([
        androidHost ? Promise.resolve([]) : scanBleDevices(),
        trustedDevicesRequest,
        trustedWifiDevicesRequest,
        lanPresenceRequest,
        selectedKind() === "wifi" && !androidHost
          ? refreshCurrentWifiNetwork(feedbackGeneration)
          : Promise.resolve(),
      ]);
      if (requestId === bluetoothScanRequestId) bluetoothDevices.set(devices);
    } catch (error) {
      if (requestId === bluetoothScanRequestId) {
        const message = presentError(error, "bluetoothScan");
        if (feedbackGeneration !== null) reportConnectionError(feedbackGeneration, message);
      }
    } finally {
      if (requestId === bluetoothScanRequestId) isRefreshing.set(false);
    }
  }

  async function refreshCurrentWifiNetwork(feedbackGeneration: number | null) {
    // 切换到 Wi-Fi 与设备扫描可能同时发起探测，只显示最后一次的网络结果。
    const requestId = ++wifiNetworkRequestId;
    isWifiNetworkLoading.set(true);
    try {
      const network = await getCurrentWifiNetwork();
      if (requestId === wifiNetworkRequestId) currentWifiNetwork.set(network);
    } catch (error) {
      if (requestId !== wifiNetworkRequestId) return;
      currentWifiNetwork.set(null);
      const message = presentError(error, "wifiNetwork");
      if (feedbackGeneration !== null) reportConnectionError(feedbackGeneration, message);
    } finally {
      if (requestId === wifiNetworkRequestId) isWifiNetworkLoading.set(false);
    }
  }

  async function connectSerialDevice(input: SerialConnectInput) {
    if (isConnecting()) return false;
    isConnecting.set(true);
    const feedback = resetConnectionFeedback();
    try {
      const connected = await connectSerial(input);
      const profile: DeviceProfile = {
        sessionId: `serial:${connected.id}`,
        transport: "serial",
        address: connected.id,
        trustedDeviceId: null,
        alias: `${connected.productNumber} · ${connected.portName}`,
        advertisedName: connected.productNumber,
        protocolVersion: "TSH1",
        profileId: connected.profileId,
        firmware: connected.firmware,
        productNumber: connected.productNumber,
      };
      const generation = connectionAttemptEvents.begin(profile.sessionId);
      registerSession(createDeviceSession(profile, deviceRegistry), generation);
      activeSessionId.set(profile.sessionId);
      activePage.set("device");
      return true;
    } catch (error) {
      reportConnectionError(feedback, userFacingErrorText(locale(), error, "general"));
      return false;
    } finally {
      isConnecting.set(false);
    }
  }

  function changeConnectionKind(kind: ConnectionKind) {
    const changed = kind !== selectedKind();
    const generation = resetConnectionFeedback();
    selectedKind.set(kind);
    if (changed && kind === "wifi" && !androidHost) void refreshCurrentWifiNetwork(generation);
  }

  async function connectWifi(
    host: string,
    port: number,
    retryUntilReady = false,
    trustedDevice?: Pick<BleDevice, "peripheralId" | "advertisedName" | "alias">,
    control?: {
      feedbackGeneration?: number;
      manageBusy?: boolean;
      isCancelled?: () => boolean;
      displayName?: string;
      trustedWifi?: {
        deviceId?: string;
        advertisedName: string;
        alias: string;
        profileId?: number;
      };
      pairingPin?: string;
      rememberTrust?: boolean;
      profileId?: number;
    },
  ) {
    const manageBusy = control?.manageBusy ?? true;
    if (manageBusy && isConnecting()) return false;
    const feedbackGeneration =
      control?.feedbackGeneration ?? resetConnectionFeedback();
    const isCancelled = control?.isCancelled ?? (() => false);
    if (manageBusy) {
      isConnecting.set(true);
    }
    let connectionAttempt: {
      sessionId: string;
      generation: number;
      wasKnown: boolean;
    } | null = null;
    let connectedEndpoint: string | null = null;
    try {
      let bootstrap: Awaited<ReturnType<typeof establishWifiTelemetrySession>> | undefined;
      let lastError: unknown;
      const attempts = retryUntilReady ? 8 : 1;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (isCancelled()) throw new Error("已取消 Wi-Fi 配网");
        const sessionId = `wifi:${host.trim()}:${port}`;
        wifiStreamHealth.remove(sessionId);
        const wasKnown = knownSessionIds.has(sessionId);
        const generation = connectionAttemptEvents.begin(sessionId);
        void recordTelemetryDiagnosticEvent({
          endpoint: `${host.trim()}:${port}`,
          attempt: attempt + 1,
          maxAttempts: attempts,
          outcome: "started",
        });
        try {
          bootstrap = await establishWifiTelemetrySession({
            host,
            port,
            pairingPin: control?.pairingPin,
            profileId: control?.profileId,
          });
          void recordTelemetryDiagnosticEvent({
            endpoint: `${host.trim()}:${port}`,
            attempt: attempt + 1,
            maxAttempts: attempts,
            outcome: "succeeded",
          });
          connectedEndpoint = bootstrap.connected.endpoint;
          connectionAttempt = { sessionId, generation, wasKnown };
          break;
        } catch (error) {
          void recordTelemetryDiagnosticEvent({
            endpoint: `${host.trim()}:${port}`,
            attempt: attempt + 1,
            maxAttempts: attempts,
            outcome: "failed",
            rawError: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
          });
          connectionAttemptEvents.cancel(sessionId, generation);
          restoreKnownSessionAfterFailedAttempt(
            knownSessionIds,
            sessionId,
            wasKnown,
          );
          wifiStreamHealth.remove(sessionId);
          lastError = error;
          const message = error instanceof Error ? error.message : String(error);
          if (/配对|PIN|认证/.test(message)) {
            break;
          }
          if (attempt + 1 < attempts) {
            await new Promise<void>(resolve => setTimeout(resolve, 750));
            if (isCancelled()) throw new Error("已取消 Wi-Fi 配网");
          }
        }
      }
      if (!bootstrap || connectionAttempt === null) {
        throw lastError ?? new Error("无法连接 Wi-Fi 设备");
      }
      const { connected, status } = bootstrap;
      if (isCancelled()) throw new Error("已取消 Wi-Fi 配网");
      const trustedWifi = control?.trustedWifi && control.rememberTrust
        ? await trustWifiDevice({
          deviceId: control.trustedWifi.deviceId,
          advertisedName: connected.productNumber ?? connected.model,
          alias: control.trustedWifi.alias,
          endpoint: connected.endpoint,
          productNumber: connected.productNumber,
          profileId: control.trustedWifi.profileId ?? connected.profileId,
          lastConnectedAt: new Date().toISOString(),
          pairingPin: control.pairingPin,
        })
        : null;
      if (trustedWifi) {
        trustedWifiDevices.update((current) =>
          upsertTrustedWifiDevice(current, trustedWifi),
        );
      }
      const profile: DeviceProfile = {
        sessionId: `wifi:${connected.endpoint}`,
        transport: "wifi",
        address: connected.endpoint,
        trustedDeviceId: trustedWifi ? `wifi:${trustedWifi.deviceId}` : null,
        alias:
          trustedWifi?.alias ??
          trustedDevice?.alias ??
          trustedDevice?.advertisedName ??
          connected.productNumber ??
          control?.displayName ??
          connected.endpoint,
        advertisedName:
          connected.productNumber ?? connected.model,
        protocolVersion: connected.protocolVersion,
        profileId: connected.profileId,
        firmware: connected.firmware,
        productNumber: connected.productNumber,
      };
      const session = createBootstrappedSession(profile, status);
      if (profile.sessionId !== connectionAttempt.sessionId) {
        connectionAttemptEvents.cancel(
          connectionAttempt.sessionId,
          connectionAttempt.generation,
        );
        throw new Error("Wi-Fi 会话地址与连接结果不一致");
      }
      if (isCancelled()) throw new Error("已取消 Wi-Fi 配网");
      registerSession(session, connectionAttempt.generation);
      connectionAttempt = null;
      activeSessionId.set(profile.sessionId);
      activePage.set("device");
      if (profile.profileId === 1) {
        loadLogStorageInto(profile.sessionId, () => loadWifiLogStorage(connected.endpoint));
      }
      return true;
    } catch (error) {
      if (connectionAttempt !== null) {
        connectionAttemptEvents.cancel(
          connectionAttempt.sessionId,
          connectionAttempt.generation,
        );
        restoreKnownSessionAfterFailedAttempt(
          knownSessionIds,
          connectionAttempt.sessionId,
          connectionAttempt.wasKnown,
        );
        wifiStreamHealth.remove(connectionAttempt.sessionId);
      }
      if (connectedEndpoint !== null) {
        try {
          await disconnectWifiDevice(connectedEndpoint);
        } catch {
          // 启动失败时传输层可能已经关闭。
        }
      }
      if (!isCancelled()) {
        const visibleError = presentError(error, "wifiConnect");
        reportConnectionError(
          feedbackGeneration,
          error instanceof WifiStreamStartError
            ? { key: "connection.streamUnavailable" }
            : visibleError,
        );
      }
      return false;
    } finally {
      if (manageBusy) {
        isConnecting.set(false);
      }
    }
  }

  async function connectWifiDevice(
    target: BleDevice,
    alias: string,
    pairingPin?: string,
  ) {
    if (isConnecting()) return "failed" as const;
    const feedbackGeneration = resetConnectionFeedback();
    isConnecting.set(true);
    let connectedPeripheralId: string | null = null;
    try {
      const lastConnectedAt = new Date().toISOString();
      // 配网使用临时 BLE 连接和本次输入的 PIN。传输凭据后关闭连接。
      const connected = await connectBleDevice({
        peripheralId: target.peripheralId,
        alias,
        advertisedName: target.advertisedName,
        lastConnectedAt,
        pairingPin,
        rememberTrust: false,
        telemetrySession: false,
      });
      connectedPeripheralId = connected.peripheralId;
      connectedPeripheralId = null;
      return "connected" as const;
    } catch (error) {
      if (connectedPeripheralId) {
        try {
          await disconnectBleDevice(connectedPeripheralId);
        } catch {
          // 尝试清理失败的配网连接。
        }
      }
      if (error instanceof BlePairingPinRequiredError) {
        resetConnectionFeedback();
        return "pairing-required" as const;
      }
      reportConnectionError(
        feedbackGeneration,
        presentError(error, "wifiConnect"),
      );
      return "failed" as const;
    } finally {
      isConnecting.set(false);
    }
  }

  async function connectOnboardedWifi(
    endpoint: WifiOnboardingEndpoint,
    result: WifiOnboardingStartResult,
    isCancelled: () => boolean,
    alias: string,
    pairingPin: string,
    rememberTrust: boolean,
  ) {
    const trustedDevice = result.sourcePeripheralId
      ? bluetoothDevices().find(
        (device) => device.peripheralId === result.sourcePeripheralId,
      )
      : undefined;
    return connectWifi(
      endpoint.host,
      endpoint.port,
      true,
      trustedDevice,
      {
        displayName: alias,
        isCancelled,
        trustedWifi: {
          advertisedName: result.advertisedName,
          alias,
        },
        pairingPin,
        rememberTrust,
        profileId: injectionPumpModelName(result.advertisedName) ? 3 : infusionPumpModelName(result.advertisedName) ? 2 : 1,
      },
    );
  }

  async function connectLanWifi(
    target: LanWifiDevice,
    alias: string,
    pairingPin: string,
    rememberTrust: boolean,
  ) {
    const separator = target.endpoint.lastIndexOf(":");
    const port = Number(target.endpoint.slice(separator + 1));
    if (separator <= 0 || !Number.isInteger(port) || port <= 0) {
      reportConnectionError(resetConnectionFeedback(), { key: "error.wifiConnect" });
      return false;
    }
    const existingTrust = coalesceTrustedWifiDevices(trustedWifiDevices()).find(
      (device) =>
        (target.productNumber !== null &&
          device.productNumber === target.productNumber) ||
        (target.productNumber === null &&
          device.productNumber === null &&
          device.endpoint === target.endpoint),
    );
    return connectWifi(
      target.endpoint.slice(0, separator),
      port,
      true,
      undefined,
      {
        displayName: alias,
        pairingPin,
        rememberTrust,
        profileId: target.profileId,
        trustedWifi: {
          deviceId: existingTrust?.deviceId ?? target.deviceId,
          advertisedName: canonicalDeviceName(
            target.advertisedName,
            target.profileId,
          ),
          alias,
          profileId: target.profileId,
        },
      },
    );
  }

  async function connectTrustedWifi(target: TrustedWifiDevice) {
    if (isConnecting()) return "failed" as const;
    const feedbackGeneration = resetConnectionFeedback();
    isConnecting.set(true);
    let connectedEndpoint: string | null = null;
    const attempt = { sessionId: "", generation: 0 };
    try {
      const bootstrap = await establishTrustedWifiTelemetrySession(target.deviceId, undefined, (connected) => {
        // IP 可能改变，使用解析后的端点缓存事件。
        attempt.sessionId = `wifi:${connected.endpoint}`;
        attempt.generation = connectionAttemptEvents.begin(attempt.sessionId);
        wifiStreamHealth.remove(attempt.sessionId);
      });
      const { connected, status } = bootstrap;
      connectedEndpoint = connected.endpoint;
      const refreshedTrust = await trustWifiDevice({
        deviceId: target.deviceId,
        advertisedName: connected.productNumber ?? connected.model,
        alias: target.alias,
        endpoint: connected.endpoint,
        productNumber: connected.productNumber,
        profileId: target.profileId ?? connected.profileId,
        lastConnectedAt: new Date().toISOString(),
      });
      const profile: DeviceProfile = {
        sessionId: `wifi:${connected.endpoint}`,
        transport: "wifi",
        address: connected.endpoint,
        trustedDeviceId: `wifi:${refreshedTrust.deviceId}`,
        alias: refreshedTrust.alias,
        advertisedName: refreshedTrust.advertisedName,
        protocolVersion: connected.protocolVersion,
        profileId: connected.profileId,
        firmware: connected.firmware,
        productNumber: connected.productNumber,
      };
      const session = createBootstrappedSession(profile, status);
      registerSession(session, attempt.generation);
      trustedWifiDevices.update((current) =>
        upsertTrustedWifiDevice(current, refreshedTrust),
      );
      activeSessionId.set(profile.sessionId);
      activePage.set("device");
      if (profile.profileId === 1) {
        loadLogStorageInto(profile.sessionId, () => loadWifiLogStorage(connected.endpoint));
      }
      return "connected" as const;
    } catch (error) {
      connectionAttemptEvents.cancel(attempt.sessionId, attempt.generation);
      wifiStreamHealth.remove(attempt.sessionId);
      if (connectedEndpoint !== null) {
        try {
          await disconnectWifiDevice(connectedEndpoint);
        } catch {
          // 启动失败时传输层可能已经关闭。
        }
      }
      if (error instanceof WifiPairingPinRequiredError) {
        reportConnectionError(feedbackGeneration, presentError(error, "wifiConnect"));
        return "pairing-required" as const;
      }
      const visibleError = presentError(error, "wifiConnect");
      reportConnectionError(
        feedbackGeneration,
        error instanceof WifiStreamStartError
          ? { key: "connection.streamUnavailable" }
          : visibleError,
      );
      return "failed" as const;
    } finally {
      isConnecting.set(false);
    }
  }

  async function connectBluetooth(
    target: BleDevice,
    alias: string,
    pairingPin: string | undefined,
    rememberTrust: boolean,
  ) {
    if (isConnecting()) return "failed" as const;
    const feedbackGeneration = resetConnectionFeedback();
    const pendingSessionId = `ble:${target.peripheralId}`;
    const wasKnown = knownSessionIds.has(pendingSessionId);
    const connectionGeneration = connectionAttemptEvents.begin(pendingSessionId);
    isConnecting.set(true);
    try {
      const lastConnectedAt = new Date().toISOString();
      const { connected, status } = await establishBleTelemetrySession({
        peripheralId: target.peripheralId,
        alias,
        advertisedName: target.advertisedName,
        lastConnectedAt,
        pairingPin,
        rememberTrust,
      });
      const profile: DeviceProfile = {
        sessionId: `ble:${connected.peripheralId}`,
        transport: "bluetooth",
        address: connected.peripheralId,
        trustedDeviceId: rememberTrust ? connected.peripheralId : null,
        alias: connected.alias,
        advertisedName: connected.advertisedName,
        protocolVersion: connected.protocolVersion,
        profileId: connected.profileId,
        firmware: connected.firmware,
        productNumber: connected.productNumber,
      };
      const session = createBootstrappedSession(profile, status);
      if (profile.sessionId !== pendingSessionId) {
        throw new Error("蓝牙会话地址与连接结果不一致");
      }
      registerSession(session, connectionGeneration);
      bluetoothDevices.update((current) => current.map((device) =>
        device.peripheralId === connected.peripheralId
          ? { ...device, alias: connected.alias, lastConnected: true, trusted: rememberTrust }
          : device,
      ));
      if (rememberTrust) {
        trustedDevices.update((current) => [
          {
            peripheralId: connected.peripheralId,
            advertisedName: connected.advertisedName,
            alias: connected.alias,
            lastConnectedAt,
            trusted: true,
          },
          ...current.filter((device) => device.peripheralId !== connected.peripheralId),
        ]);
      }
      activeSessionId.set(profile.sessionId);
      activePage.set("device");
      if (profile.profileId === 1) {
        loadLogStorageInto(
          profile.sessionId,
          () => loadBleLogStorage(connected.peripheralId),
        );
      }
      return "connected" as const;
    } catch (error) {
      connectionAttemptEvents.cancel(pendingSessionId, connectionGeneration);
      restoreKnownSessionAfterFailedAttempt(
        knownSessionIds,
        pendingSessionId,
        wasKnown,
      );
      if (error instanceof BlePairingPinRequiredError) {
        resetConnectionFeedback();
        return "pairing-required" as const;
      }
      const visibleError = presentError(error, "bluetoothConnect");
      reportConnectionError(
        feedbackGeneration,
        error instanceof BleStreamStartError
          ? { key: "connection.streamUnavailable" }
          : visibleError,
      );
      return "failed" as const;
    } finally {
      isConnecting.set(false);
    }
  }

  async function disconnectSession(sessionId: string) {
    if (disconnectingSessionId()) return;
    const session = sessions().find((item) => item.profile.sessionId === sessionId);
    if (!session) return;
    const feedbackGeneration = resetConnectionFeedback();
    disconnectingSessionId.set(sessionId);
    infusionStatusPoller.remove(sessionId);
    try {
      if (session.profile.transport === "bluetooth") await disconnectBleDevice(session.profile.address);
      else if (session.profile.transport === "serial") await disconnectSerial(session.profile.address);
      else await disconnectWifiDevice(session.profile.address);
      removeSession(sessionId);
      clearActiveSession(sessionId);
      void refresh({ background: true });
    } catch (error) {
      if (knownSessionIds.has(sessionId)) {
        infusionStatusPoller.register(session.profile, Date.now());
      }
      reportConnectionError(
        feedbackGeneration,
        presentError(error, "deviceDisconnect"),
      );
    } finally {
      disconnectingSessionId.update((current) => current === sessionId ? null : current);
    }
  }

  async function forgetTrustedDevice(trustedDeviceId: string) {
    const relatedSessions = sessions().filter(
      (item) => item.profile.trustedDeviceId === trustedDeviceId,
    );
    if (trustedDeviceId.startsWith("wifi:")) {
      for (const session of relatedSessions) {
        await disconnectWifiDevice(session.profile.address);
      }
      const deviceId = trustedDeviceId.slice("wifi:".length);
      await forgetTrustedWifiDevice(deviceId);
      trustedWifiDevices.update((current) =>
        current.filter((device) => device.deviceId !== deviceId),
      );
    } else {
      await forgetTrustedDeviceConnections(trustedDeviceId, relatedSessions, {
        disconnectWifiDevice,
        forgetBleDevice,
      });
    }

    relatedSessions.forEach((session) => unregisterSession(session.profile.sessionId));
    sessions.update((current) =>
      current.filter((item) => item.profile.trustedDeviceId !== trustedDeviceId),
    );
    bluetoothDevices.update((current) =>
      current.map((device) =>
        device.peripheralId === trustedDeviceId
          ? { ...device, alias: undefined, lastConnected: false, trusted: false }
          : device,
      ),
    );
    trustedDevices.update((current) =>
      current.filter((device) => device.peripheralId !== trustedDeviceId),
    );
    if (relatedSessions.some((item) => item.profile.sessionId === activeSessionId())) {
      activeSessionId.set(null);
    }
  }

  function clearActiveSession(sessionId: string) {
    if (activeSessionId() !== sessionId) return;
    activeSessionId.set(null);
    activePage.set("overview");
  }

  observe({
    clearActiveSession,
    refreshDevices: () => refresh({ background: true }),
    reportSessionError(message, context) {
      const visibleError = presentError(message, context);
      dispatchConnectionFeedback({
        type: "report",
        generation: connectionFeedbackGeneration,
        source: "session",
        message: visibleError,
      });
    },
  });

  const connectionError = computed(() => {
    const message = connectionFeedback().message;
    return message ? resolveLocalizedText(locale(), message) : "";
  });

  let disposed = false;
  cleanup(() => { disposed = true; });
  void ready.then(() => { if (!disposed) void refresh({ background: true }); });

  return {
    activePage, sidebarCollapsed, sessions, visibleSessions, activeSessionId, allAlarmSources,
    selectedKind, bluetoothDevices, trustedDevices, trustedWifiDevices, reachableWifiDeviceIds,
    wifiPresenceError, currentWifiNetwork, isWifiNetworkLoading, isRefreshing, isConnecting,
    disconnectingSessionId, sessionNotice, connectionError, toggleSidebar, resetConnectionFeedback,
    openSession, refresh, changeConnectionKind, connectSerialDevice,
    connectWifiDevice, connectOnboardedWifi, connectLanWifi, connectTrustedWifi, connectBluetooth,
    disconnectSession, forgetTrustedDevice,
  };
}

export type Workspace = ReturnType<typeof createWorkspace>;
