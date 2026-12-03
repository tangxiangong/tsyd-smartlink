import { TcpSocketBudgetError } from "./tcp-socket-budget";
import { injectionModel, INJECTION_PROFILE_ID } from "../protocol/injection-protocol";
import {
  connectBleDevice,
  connectBleForWifiOnboarding,
  disconnectBleDevice,
  getBleStatus,
  getBleBattery,
  getBleUsageTime,
  loadBleLogStorage,
  provisionWifiOverBle,
  scanBleDevices,
  startBleStream,
  stopBleStream,
} from "../transports/ble-transport";
import {
  connectWifiDevice,
  disconnectWifiDevice,
  getWifiStatus,
  getWifiBattery,
  getWifiUsageTime,
  loadWifiLogStorage,
  startWifiStream,
  stopWifiStream,
} from "../transports/wifi-transport";
import {
  addSession,
  setSessionLogStorage,
  removeSession,
  setConnectionState,
  setDiscoveredDevices,
} from "../state/app-store";
import { trustedDeviceId } from "./lan-discovery";
import {
  canonicalDeviceName,
  defaultDeviceAlias,
  infusionPumpModelName,
} from "./device-identification";
import { createLanProbeDiagnostics, withLanGuidance } from "./lan-permission";
import { locateTrustedDevice, type DiscoveredLanDevice } from "./lan-reconnect";
import {
  deleteTrustedWifiPairingPin,
  loadTrustedWifiDevices,
  upsertTrustedWifiDevice,
  type TrustedWifiDevice,
} from "./trusted-wifi-store";
import type { BleDevice, DeviceProfile, DeviceSession, LogStorageInfo } from "./types";
import type { WifiSessionRequest } from "./wifi-onboarding";
import { refreshWifiInterface } from "./wifi-interface";
import { userFacingErrorText } from "./user-facing-error";
import { isExplicitWifiInvalidPin } from "./connection-recovery";
import { PairingPinRequiredError } from "../transports/ble-transport";

/** Outstanding storage summary requests keyed by connection instance. */
const logStorageRequests = new Map<number, Promise<LogStorageInfo>>();

export async function refreshBleDevices(): Promise<void> {
  setConnectionState("discovering");
  try {
    setDiscoveredDevices(await scanBleDevices());
  } catch (error) {
    setConnectionState("failed", userFacingErrorText(error, "bluetoothScan"));
    throw error;
  }
}

export async function establishBluetoothSession(
  device: BleDevice,
  alias: string,
  pairingPin?: string,
  rememberTrust = false,
): Promise<DeviceProfile> {
  setConnectionState("connecting");
  let profile: DeviceProfile | null = null;
  try {
    profile = await connectBleDevice(device, alias, pairingPin, rememberTrust);
    await startBleStream(profile.address);
    const status = await getBleStatus(profile.address);
    addSession(profile, status);
    return profile;
  } catch (error) {
    if (profile) await disconnectBleDevice(profile.address).catch(() => undefined);
    setConnectionState("failed", userFacingErrorText(error, "bluetoothConnect"));
    throw error;
  }
}

/**
 * Provisions Wi-Fi over a BLE control link and then opens the telemetry session.
 *
 * The BLE hop here is onboarding transport only: it is kept out of the Bluetooth
 * trusted-device store in both directions, so the PIN is always the one the user
 * just entered and a failed attempt leaves no Bluetooth trust behind.
 */
export async function provisionAndEstablishWifiSession(
  device: BleDevice,
  alias: string,
  pairingPin: string,
  ssid: string,
  password: string,
  rememberTrust = false,
): Promise<DeviceProfile> {
  setConnectionState("connecting");
  let bleProfile: DeviceProfile | null = null;
  let wifiProfile: DeviceProfile | null = null;
  try {
    bleProfile = await connectBleForWifiOnboarding(device, alias, pairingPin);
    const endpoint = await provisionWifiOverBle(bleProfile.address, ssid, password);
    await disconnectBleDevice(bleProfile.address);
    bleProfile = null;
    wifiProfile = await establishWifiEndpointSession({
      endpoint,
      deviceDisplayName: alias,
      advertisedName: device.advertisedName,
      profileId: injectionModel(device.advertisedName) ? INJECTION_PROFILE_ID : infusionPumpModelName(device.advertisedName) ? 2 : 1,
      // The PIN is one shared device credential; the telemetry link re-presents it.
      pairingPin,
      rememberTrust,
    });
    return wifiProfile;
  } catch (error) {
    if (bleProfile) await disconnectBleDevice(bleProfile.address).catch(() => undefined);
    if (wifiProfile) await disconnectWifiDevice(wifiProfile.address).catch(() => undefined);
    setConnectionState("failed", userFacingErrorText(error, "wifiConnect"));
    throw error;
  }
}

export async function establishWifiEndpointSession(
  handoff: WifiSessionRequest,
  isCancelled: () => boolean = () => false,
): Promise<DeviceProfile> {
  setConnectionState("connecting");
  let profile: DeviceProfile | null = null;
  try {
    // The SoftAP transaction has just switched the phone back to the target
    // WLAN. Refresh the BSSID before opening telemetry; otherwise Android can
    // keep routing the new socket over the stale setup-network binding.
    await refreshWifiInterface();
    const deadline = Date.now() + 30_000;
    let connected: DeviceProfile | null = null;
    while (!connected) {
      if (isCancelled()) throw new Error("已取消本次配网");
      try {
        connected = await connectWifiDevice(
          handoff.endpoint.host,
          handoff.endpoint.port,
          handoff.pairingPin,
          handoff.profileId ?? 1,
        );
      } catch (error) {
        if (error instanceof TcpSocketBudgetError || Date.now() >= deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 350));
        await refreshWifiInterface();
      }
    }
    if (isCancelled()) {
      await disconnectWifiDevice(connected.address).catch(() => undefined);
      throw new Error("已取消本次配网");
    }
    profile = {
      ...connected,
      alias: handoff.deviceDisplayName,
      advertisedName: connected.advertisedName,
    };
    await startWifiStream(profile.address);
    const status = await getWifiStatus(profile.address);
    if (isCancelled()) {
      await disconnectWifiDevice(profile.address).catch(() => undefined);
      throw new Error("已取消本次配网");
    }
    if (handoff.rememberTrust) await rememberWifiDevice(profile, handoff);
    addSession(profile, status);
    return profile;
  } catch (error) {
    if (profile) await disconnectWifiDevice(profile.address).catch(() => undefined);
    if (message(error) === "已取消本次配网") setConnectionState("disconnected");
    else setConnectionState("failed", userFacingErrorText(error, "wifiConnect"));
    throw error;
  }
}

export { PairingPinRequiredError };

export function getBatteryDetails(profile: Pick<DeviceProfile, "transport" | "address">) {
  return profile.transport === "bluetooth"
    ? getBleBattery(profile.address)
    : getWifiBattery(profile.address);
}

export function getUsageTime(profile: Pick<DeviceProfile, "transport" | "address">) {
  return profile.transport === "bluetooth"
    ? getBleUsageTime(profile.address)
    : getWifiUsageTime(profile.address);
}

/**
 * Refreshes a connected device's log storage summary and shares an outstanding read with concurrent callers.
 * @param session Connection instance whose storage summary is needed.
 * @returns The current summary, including the available record counts.
 * @throws If the transport or device cannot supply the summary.
 */
export function getDeviceLogStorage(session: Pick<DeviceSession, "connectionId" | "profile">): Promise<LogStorageInfo> {
  const { connectionId, profile } = session;
  const pending = logStorageRequests.get(connectionId);
  if (pending) return pending;
  const load = profile.transport === "bluetooth" ? loadBleLogStorage : loadWifiLogStorage;
  const request = Promise.resolve().then(() => {
    if (!setSessionLogStorage(connectionId, "loading")) throw new Error("设备连接已中断");
    return load(profile.address);
  }).then(
    (info) => {
      if (!setSessionLogStorage(connectionId, "ready", info)) throw new Error("设备连接已中断");
      return info;
    },
    (error: unknown) => {
      setSessionLogStorage(connectionId, "failed");
      throw error;
    },
  ).finally(() => logStorageRequests.delete(connectionId));
  logStorageRequests.set(connectionId, request);
  return request;
}

/**
 * Reconnects a device that was provisioned earlier, finding it again on the LAN.
 *
 * Mirrors desktop `wifi_connect_trusted`: a rejected PIN is final and clears the
 * stored credential, while an unreachable address only means the lease moved.
 */
export async function reconnectTrustedWifiDevice(
  device: TrustedWifiDevice,
  isCancelled: () => boolean = () => false,
): Promise<DeviceProfile> {
  setConnectionState("connecting");
  try {
    if (!device.pairingPin) {
      throw new PairingPinRequiredError("此设备尚未保存 PIN，请重新配网");
    }
    const diagnostics = createLanProbeDiagnostics();
    const located = await locateTrustedDevice(device, isCancelled, diagnostics);
    if (isCancelled()) throw new Error("已取消本次连接");
    if (!located) {
      throw new Error(
        withLanGuidance(
          `未能在当前局域网中找到 ${device.alias}，请确认设备已开机并接入同一 Wi-Fi。`,
          diagnostics,
        ),
      );
    }
    return await establishWifiEndpointSession(
      {
        endpoint: { host: located.host, port: located.port },
        deviceId: device.deviceId,
        deviceDisplayName: device.alias,
        advertisedName: device.advertisedName,
        profileId: device.profileId ?? located.profileId,
        pairingPin: device.pairingPin,
        rememberTrust: true,
      },
      isCancelled,
    );
  } catch (error) {
    if (isExplicitWifiInvalidPin(error)) {
      await deleteTrustedWifiPairingPin(device.deviceId).catch(() => undefined);
      const rejection = new PairingPinRequiredError(`保存的设备 PIN 已失效，请重新输入：${message(error)}`);
      setConnectionState("failed", userFacingErrorText(rejection, "wifiConnect"));
      throw rejection;
    }
    throw error;
  }
}

/**
 * Adopts a device already reachable on the LAN, without re-running onboarding.
 *
 * Mirrors desktop `connectLanWifi`: another phone may have provisioned it, so the
 * device PIN plus a local alias is all that is needed to trust it here.
 */
export async function connectLanWifiDevice(
  discovered: DiscoveredLanDevice,
  alias: string,
  pairingPin: string,
  rememberTrust = false,
): Promise<DeviceProfile> {
  const existingTrust = (await loadTrustedWifiDevices()).find(
    (device) =>
      (discovered.device.productNumber !== null &&
        device.productNumber === discovered.device.productNumber) ||
      (discovered.device.productNumber === null &&
        device.productNumber === null &&
        device.endpoint === discovered.device.endpoint),
  );
  const displayName = alias.trim() || defaultDeviceAlias(
    discovered.deviceId,
    discovered.alias,
    discovered.device.profileId,
  );
  return establishWifiEndpointSession({
    endpoint: { host: discovered.device.host, port: discovered.device.port },
    deviceId: existingTrust?.deviceId ?? discovered.deviceId,
    deviceDisplayName: displayName,
    advertisedName: canonicalDeviceName(
      discovered.deviceId,
      discovered.device.profileId,
    ),
    profileId: discovered.device.profileId,
    pairingPin,
    rememberTrust,
  });
}

async function rememberWifiDevice(
  profile: DeviceProfile,
  handoff: WifiSessionRequest,
): Promise<void> {
  const deviceId = trustedDeviceId(
    profile.productNumber,
    handoff.deviceId ?? handoff.advertisedName,
  );
  if (!deviceId) return;
  await upsertTrustedWifiDevice({
    deviceId,
    advertisedName: handoff.advertisedName,
    alias: handoff.deviceDisplayName,
    endpoint: profile.address,
    productNumber: profile.productNumber,
    profileId: handoff.profileId ?? profile.profileId,
    lastConnectedAt: new Date().toISOString(),
    pairingPin: handoff.pairingPin,
  });
}

export async function disconnectSession(profile: DeviceProfile): Promise<void> {
  if (profile.transport === "bluetooth") {
    await stopBleStream(profile.address).catch(() => undefined);
    await disconnectBleDevice(profile.address);
  } else {
    await stopWifiStream(profile.address).catch(() => undefined);
    await disconnectWifiDevice(profile.address);
  }
  removeSession(profile.sessionId);
}

function message(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "errMsg" in error && typeof error.errMsg === "string") {
    return error.errMsg;
  }
  return "操作失败，请重试";
}
