/**
 * Keeps LAN sockets on the Wi-Fi interface.
 *
 * Android keeps cellular as the active network whenever the joined Wi-Fi has no
 * internet access — exactly the case for a device setup hotspot — and silently
 * routes TCP off-box. `TCPSocket.bindWifi` pins the socket to the current BSSID.
 * The call is Android-only and best-effort: iOS has no equivalent and instead
 * gates LAN traffic behind the system "local network" permission.
 */

export interface LanTcpSocket {
  connect(options: { address: string; port: number; timeout?: number }): void;
  write(data: ArrayBuffer): void;
  close(): void;
  onConnect(callback: () => void): void;
  onMessage(callback: (result: { message: ArrayBuffer }) => void): void;
  onError(callback: (error: { errMsg?: string }) => void): void;
  onClose(callback: () => void): void;
  bindWifi?(options: { BSSID: string; success?: () => void; fail?: () => void }): void;
}

let cachedBssid: string | null = null;

function isAndroidClient(): boolean {
  try {
    const platform = (wx as unknown as { getDeviceInfo?: () => { platform?: string } }).getDeviceInfo?.().platform;
    return typeof platform === "string" && platform.toLowerCase() === "android";
  } catch {
    return false;
  }
}

/** Refreshes the BSSID used for Android binding; iOS must not enter Wi-Fi APIs for LAN TCP. */
export async function refreshWifiInterface(): Promise<void> {
  cachedBssid = null;
  if (!isAndroidClient()) return;
  try {
    await wx.startWifi();
    const current = await wx.getConnectedWifi({ partialInfo: false });
    const bssid = current.wifi?.BSSID;
    cachedBssid = typeof bssid === "string" && bssid !== "" ? bssid : null;
  } catch {
    // Without a BSSID the socket uses the system default route.
  }
}

export function bindSocketToWifi(socket: LanTcpSocket): void {
  if (cachedBssid === null || typeof socket.bindWifi !== "function") return;
  try {
    socket.bindWifi({ BSSID: cachedBssid });
  } catch {
    // Android-only API; any failure leaves the default route in place.
  }
}

export function currentWifiBssid(): string | null {
  return cachedBssid;
}
