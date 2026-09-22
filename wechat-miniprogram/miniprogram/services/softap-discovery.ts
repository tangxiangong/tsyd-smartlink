import { parseSoftApIdentity } from "./softap-identity";

export interface SoftApDevice {
  id: string;
  ssid: string;
  displayName: string;
  productSuffix: string;
  signalStrength: number;
}

export function normalizeSoftApDevices(
  wifiList: ReadonlyArray<{ SSID: string; signalStrength?: number }>,
): SoftApDevice[] {
  const devices = new Map<string, SoftApDevice>();
  for (const network of wifiList) {
    const identity = parseSoftApIdentity(network.SSID);
    if (!identity) continue;
    const candidate: SoftApDevice = {
      id: identity.ssid,
      ssid: identity.ssid,
      displayName: identity.displayName,
      productSuffix: identity.productSuffix,
      signalStrength: network.signalStrength ?? 0,
    };
    const existing = devices.get(candidate.id);
    if (!existing || candidate.signalStrength > existing.signalStrength) {
      devices.set(candidate.id, candidate);
    }
  }
  return [...devices.values()].sort((left, right) =>
    right.signalStrength - left.signalStrength || left.ssid.localeCompare(right.ssid),
  );
}

export async function scanSoftApDevices(): Promise<SoftApDevice[]> {
  const isIos = (wx as unknown as { getDeviceInfo(): { platform: string } }).getDeviceInfo().platform === "ios";
  try {
    await wx.startWifi();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message.includes("not support API") ? "请使用真机扫描设备热点" : "无法启动 Wi-Fi 扫描");
  }
  return new Promise((resolve, reject) => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let background = false;
    let settled = false;
    let receivedList = false;
    const networks: Array<{ SSID: string; signalStrength?: number }> = [];
    const armTimeout = () => {
      clearTimeout(timeout);
      timeout = setTimeout(() => finish(new Error("扫描热点超时")), 12_000);
    };
    const onHide = () => { background = true; clearTimeout(timeout); };
    const onShow = () => {
      background = false;
      if (receivedList) finish(null, normalizeSoftApDevices(networks));
      else armTimeout();
    };
    const listener: WechatMiniprogram.OnGetWifiListCallback = (result) => {
      if (settled) return;
      if (!isIos) return finish(null, normalizeSoftApDevices(result.wifiList));
      // Acknowledge each iOS list. Joining is still performed by connectWifi
      // only after the user selects the device and starts provisioning.
      wx.setWifiList({ wifiList: [], fail: (error) => finish(new Error(error.errMsg)) });
      receivedList = true;
      networks.push(...result.wifiList);
      if (!background) finish(null, normalizeSoftApDevices(networks));
    };
    const cleanup = () => {
      clearTimeout(timeout);
      wx.offGetWifiList(listener);
      if (isIos) {
        wx.offAppHide(onHide);
        wx.offAppShow(onShow);
      }
    };
    const finish = (error: Error | null, devices: SoftApDevice[] = []) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve(devices);
    };
    wx.onGetWifiList(listener);
    if (isIos) {
      wx.onAppHide(onHide);
      wx.onAppShow(onShow);
    }
    armTimeout();
    wx.getWifiList({
      fail: (error) => finish(new Error(error.errMsg || "无法扫描设备热点")),
    });
  });
}
