import {
  connectBleDevice,
  connectBleForWifiOnboarding,
  disconnectBleDevice,
  getBleStatus,
  getBleBattery,
  loadBleHistory,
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
  loadWifiHistory,
  loadWifiLogStorage,
  startWifiStream,
  stopWifiStream,
} from "../transports/wifi-transport";
import {
  addSession,
  mergeSessionHistory,
  setSessionLogStorage,
  removeSession,
  setConnectionState,
  setDiscoveredDevices,
} from "../state/app-store";
import { trustedDeviceId } from "./lan-discovery";
import { createLanProbeDiagnostics, withLanGuidance } from "./lan-permission";
import { locateTrustedDevice, type DiscoveredLanDevice } from "./lan-reconnect";
import {
  deleteTrustedWifiPairingPin,
  upsertTrustedWifiDevice,
  type TrustedWifiDevice,
} from "./trusted-wifi-store";
import type { BleDevice, DeviceProfile } from "./types";
import type { WifiSessionRequest } from "./wifi-onboarding";
import { PairingPinRequiredError } from "../transports/ble-transport";

export async function refreshBleDevices(): Promise<void> {
  setConnectionState("discovering");
  try {
    setDiscoveredDevices(await scanBleDevices());
  } catch (error) {
    setConnectionState("failed", message(error));
    throw error;
  }
}

export async function establishBluetoothSession(
  device: BleDevice,
  alias: string,
  pairingPin?: string,
): Promise<DeviceProfile> {
  setConnectionState("connecting");
  let profile: DeviceProfile | null = null;
  try {
    profile = await connectBleDevice(device, alias, pairingPin);
    await startBleStream(profile.address);
    const status = await getBleStatus(profile.address);
    addSession(profile, status);
    void loadBleHistory(profile.address, 50)
      .then((records) => mergeSessionHistory(profile!.sessionId, records))
      .catch((error) => console.warn("读取蓝牙历史日志失败", error));
    void loadBleLogStorage(profile.address)
      .then((info) => setSessionLogStorage(profile!.sessionId, "ready", info))
      .catch((error) => {
        console.warn("读取蓝牙日志占用失败", error);
        setSessionLogStorage(profile!.sessionId, "failed");
      });
    return profile;
  } catch (error) {
    if (profile) await disconnectBleDevice(profile.address).catch(() => undefined);
    setConnectionState("failed", message(error));
    throw error;
  }
}

/**
 * Provisions WiFi over a BLE control link and then opens the telemetry session.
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
): Promise<DeviceProfile> {
  if (!/^[0-9]{6}$/.test(pairingPin)) throw new PairingPinRequiredError("请输入六位设备 PIN");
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
      // The PIN is one shared device credential; the telemetry link re-presents it.
      pairingPin,
    });
    return wifiProfile;
  } catch (error) {
    if (bleProfile) await disconnectBleDevice(bleProfile.address).catch(() => undefined);
    if (wifiProfile) await disconnectWifiDevice(wifiProfile.address).catch(() => undefined);
    setConnectionState("failed", message(error));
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
    const deadline = Date.now() + 30_000;
    let connected: DeviceProfile | null = null;
    while (!connected) {
      if (isCancelled()) throw new Error("已取消本次配网");
      try {
        connected = await connectWifiDevice(
          handoff.endpoint.host,
          handoff.endpoint.port,
          handoff.pairingPin,
        );
      } catch (error) {
        if (Date.now() >= deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
    }
    if (isCancelled()) {
      await disconnectWifiDevice(connected.address).catch(() => undefined);
      throw new Error("已取消本次配网");
    }
    profile = {
      ...connected,
      alias: handoff.deviceDisplayName,
      advertisedName: handoff.advertisedName,
    };
    await startWifiStream(profile.address);
    const status = await getWifiStatus(profile.address);
    if (isCancelled()) {
      await disconnectWifiDevice(profile.address).catch(() => undefined);
      throw new Error("已取消本次配网");
    }
    addSession(profile, status);
    void rememberWifiDevice(profile, handoff).catch((error) =>
      console.warn("保存已配网设备凭据失败", error),
    );
    void loadWifiHistory(profile.address, 50)
      .then((records) => mergeSessionHistory(profile!.sessionId, records))
      .catch((error) => console.warn("读取 WiFi 历史日志失败", error));
    void loadWifiLogStorage(profile.address)
      .then((info) => setSessionLogStorage(profile!.sessionId, "ready", info))
      .catch((error) => {
        console.warn("读取 WiFi 日志占用失败", error);
        setSessionLogStorage(profile!.sessionId, "failed");
      });
    return profile;
  } catch (error) {
    if (profile) await disconnectWifiDevice(profile.address).catch(() => undefined);
    if (message(error) === "已取消本次配网") setConnectionState("disconnected");
    else setConnectionState("failed", message(error));
    throw error;
  }
}

export { PairingPinRequiredError };

export function getBatteryDetails(profile: Pick<DeviceProfile, "transport" | "address">) {
  return profile.transport === "bluetooth"
    ? getBleBattery(profile.address)
    : getWifiBattery(profile.address);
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
          `未能在当前局域网中找到 ${device.alias}，请确认设备已开机并接入同一 WiFi。`,
          diagnostics,
        ),
      );
    }
    return await establishWifiEndpointSession(
      {
        endpoint: { host: located.host, port: located.port },
        deviceDisplayName: device.alias,
        advertisedName: device.advertisedName,
        pairingPin: device.pairingPin,
      },
      isCancelled,
    );
  } catch (error) {
    if (isWifiPairingRejection(error)) {
      await deleteTrustedWifiPairingPin(device.deviceId).catch(() => undefined);
      const rejection = new PairingPinRequiredError(`保存的设备 PIN 已失效，请重新输入：${message(error)}`);
      setConnectionState("failed", rejection.message);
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
): Promise<DeviceProfile> {
  if (!/^[0-9]{6}$/.test(pairingPin)) throw new PairingPinRequiredError("请输入六位设备 PIN");
  const displayName = alias.trim() || discovered.alias || discovered.deviceId;
  return establishWifiEndpointSession({
    endpoint: { host: discovered.device.host, port: discovered.device.port },
    deviceDisplayName: displayName,
    advertisedName: discovered.deviceId,
    pairingPin,
  });
}

/** Device-side PIN rejections, as decoded by `decodeWifiAuthResult`. */
function isWifiPairingRejection(error: unknown): boolean {
  const text = message(error);
  return text.includes("WiFi 配对码错误") || text.includes("WiFi 配对认证");
}

async function rememberWifiDevice(
  profile: DeviceProfile,
  handoff: WifiSessionRequest,
): Promise<void> {
  const deviceId = trustedDeviceId(profile.productNumber, handoff.advertisedName);
  if (!deviceId) return;
  await upsertTrustedWifiDevice({
    deviceId,
    advertisedName: handoff.advertisedName,
    alias: handoff.deviceDisplayName,
    endpoint: profile.address,
    productNumber: profile.productNumber,
    lastConnectedAt: new Date().toISOString(),
    pairingPin: handoff.pairingPin,
  });
}

export async function disconnectSession(profile: DeviceProfile): Promise<void> {
  try {
    if (profile.transport === "bluetooth") {
      await stopBleStream(profile.address).catch(() => undefined);
      await disconnectBleDevice(profile.address);
    } else {
      await stopWifiStream(profile.address).catch(() => undefined);
      await disconnectWifiDevice(profile.address);
    }
  } finally {
    removeSession(profile.sessionId);
  }
}

function message(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "errMsg" in error && typeof error.errMsg === "string") {
    return error.errMsg;
  }
  return "操作失败，请重试";
}
