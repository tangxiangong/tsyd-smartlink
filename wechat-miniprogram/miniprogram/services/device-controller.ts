import {
  connectBleDevice,
  disconnectBleDevice,
  getBleStatus,
  loadBleHistory,
  provisionWifiOverBle,
  scanBleDevices,
  startBleStream,
  stopBleStream,
} from "../transports/ble-transport";
import {
  connectWifiDevice,
  disconnectWifiDevice,
  getWifiStatus,
  loadWifiHistory,
  startWifiStream,
  stopWifiStream,
} from "../transports/wifi-transport";
import {
  addSession,
  mergeSessionHistory,
  removeSession,
  setConnectionState,
  setDiscoveredDevices,
} from "../state/app-store";
import type { BleDevice, DeviceProfile } from "./types";
import type { WifiOnboardingHandoff } from "./wifi-onboarding";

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
    return profile;
  } catch (error) {
    if (profile) await disconnectBleDevice(profile.address).catch(() => undefined);
    setConnectionState("failed", message(error));
    throw error;
  }
}

export async function provisionAndEstablishWifiSession(
  device: BleDevice,
  alias: string,
  pairingPin: string | undefined,
  ssid: string,
  password: string,
): Promise<DeviceProfile> {
  setConnectionState("connecting");
  let bleProfile: DeviceProfile | null = null;
  let wifiProfile: DeviceProfile | null = null;
  try {
    bleProfile = await connectBleDevice(device, alias, pairingPin);
    const endpoint = await provisionWifiOverBle(bleProfile.address, ssid, password);
    await disconnectBleDevice(bleProfile.address);
    bleProfile = null;

    wifiProfile = await establishWifiEndpointSession({
      method: "ble",
      endpoint,
      deviceDisplayName: alias,
      advertisedName: device.advertisedName,
      targetSsid: ssid,
      networkRecovery: "restored",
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
  handoff: WifiOnboardingHandoff,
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
        connected = await connectWifiDevice(handoff.endpoint.host, handoff.endpoint.port);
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
    void loadWifiHistory(profile.address, 50)
      .then((records) => mergeSessionHistory(profile!.sessionId, records))
      .catch((error) => console.warn("读取 WiFi 历史日志失败", error));
    return profile;
  } catch (error) {
    if (profile) await disconnectWifiDevice(profile.address).catch(() => undefined);
    if (message(error) === "已取消本次配网") setConnectionState("disconnected");
    else setConnectionState("failed", message(error));
    throw error;
  }
}

export { PairingPinRequiredError } from "../transports/ble-transport";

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
