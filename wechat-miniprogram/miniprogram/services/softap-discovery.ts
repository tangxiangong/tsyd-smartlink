export interface SoftApDevice {
  id: string;
  ssid: string;
  displayName: string;
  productSuffix: string;
  signalStrength: number;
}

const SOFT_AP_PATTERN = /^TSYD-(\d{8})-SETUP$/;

export function parseSoftApProductSuffix(ssid: string): string | null {
  return SOFT_AP_PATTERN.exec(ssid)?.[1] ?? null;
}

export function normalizeSoftApDevices(
  wifiList: ReadonlyArray<{ SSID: string; signalStrength?: number }>,
): SoftApDevice[] {
  const devices = new Map<string, SoftApDevice>();
  for (const network of wifiList) {
    const productSuffix = parseSoftApProductSuffix(network.SSID);
    if (!productSuffix) continue;
    const candidate: SoftApDevice = {
      id: `setup-${productSuffix}`,
      ssid: network.SSID,
      displayName: `TS-3003E${productSuffix}`,
      productSuffix,
      signalStrength: network.signalStrength ?? 0,
    };
    const existing = devices.get(candidate.id);
    if (!existing || candidate.signalStrength > existing.signalStrength) {
      devices.set(candidate.id, candidate);
    }
  }
  return [...devices.values()].sort((left, right) =>
    left.ssid.localeCompare(right.ssid) || right.signalStrength - left.signalStrength,
  );
}

export async function scanSoftApDevices(): Promise<SoftApDevice[]> {
  try {
    await wx.startWifi();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message.includes("not support API") ? "请使用真机扫描设备热点" : "无法启动 WiFi 扫描");
  }
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error("扫描热点超时")), 12_000);
    const listener: WechatMiniprogram.OnGetWifiListCallback = (result) => {
      finish(null, normalizeSoftApDevices(result.wifiList));
    };
    const cleanup = () => {
      clearTimeout(timeout);
      wx.offGetWifiList(listener);
    };
    const finish = (error: Error | null, devices: SoftApDevice[] = []) => {
      cleanup();
      if (error) reject(error);
      else resolve(devices);
    };
    wx.onGetWifiList(listener);
    wx.getWifiList({
      fail: (error) => finish(new Error(error.errMsg || "无法扫描设备热点")),
    });
  });
}
