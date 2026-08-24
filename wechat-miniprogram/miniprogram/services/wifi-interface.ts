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
  onMessage(callback: (message: ArrayBuffer) => void): void;
  onError(callback: (error: { errMsg?: string }) => void): void;
  onClose(callback: () => void): void;
  bindWifi?(options: { BSSID: string; success?: () => void; fail?: () => void }): void;
}

let cachedBssid: string | null = null;

/** Refreshes the BSSID used for binding; call after joining or leaving a network. */
export async function refreshWifiInterface(): Promise<void> {
  cachedBssid = null;
  try {
    await wx.startWifi();
    const current = await wx.getConnectedWifi({ partialInfo: false });
    const bssid = current.wifi?.BSSID;
    cachedBssid = typeof bssid === "string" && bssid !== "" ? bssid : null;
  } catch {
    // Without a BSSID the socket simply uses the system default route.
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
