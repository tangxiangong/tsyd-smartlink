/**
 * Turns a silent local network into actionable guidance.
 *
 * iOS 14 and later gate all LAN traffic behind a per-app "local network"
 * permission that WeChat itself owns. There is no API to query it, and a denied
 * permission looks exactly like an absent device: every connect fails with a
 * routing error. So collect what the probes saw and explain the most likely
 * cause instead of reporting a bare "not found".
 */

export interface LanProbeDiagnostics {
  /** Probes that reported a routing failure rather than a silent timeout. */
  routeFailures: number;
  /** Probes that produced any transport error at all. */
  errors: number;
}

/**
 * Errors iOS and Android raise when the route to the LAN is unavailable.
 * `no route to host` (POSIX code 65) is what a denied iOS permission produces.
 */
const ROUTE_FAILURE_PATTERNS = [
  "no route to host",
  "network is unreachable",
  "network is down",
  "permission denied",
  "operation not permitted",
  "code:65",
  "errcode:65",
];

const IOS_BLOCKED_HINT =
  "iOS 返回了局域网路由拒绝：请确认「设置 → 隐私与安全性 → 本地网络 → 微信」已打开；若已打开，请检查手机与设备是否在同一 Wi-Fi，且路由器未开启访客网络或 AP 隔离。";
const IOS_ADVISORY_HINT =
  "请确认手机与设备连接同一 Wi-Fi；如果是 iOS，也请确认「设置 → 隐私与安全性 → 本地网络 → 微信」已打开。";
const ROUTER_HINT = "请确认手机与设备连接的是同一个 Wi-Fi，且路由器未开启访客网络或 AP 隔离。";

export function createLanProbeDiagnostics(): LanProbeDiagnostics {
  return { routeFailures: 0, errors: 0 };
}

export function recordProbeError(
  diagnostics: LanProbeDiagnostics | undefined,
  errMsg: string | undefined,
): void {
  if (!diagnostics) return;
  diagnostics.errors += 1;
  if (isRouteFailure(errMsg)) diagnostics.routeFailures += 1;
}

export function isRouteFailure(errMsg: string | undefined): boolean {
  if (typeof errMsg !== "string") return false;
  const text = errMsg.toLowerCase();
  return ROUTE_FAILURE_PATTERNS.some((pattern) => text.includes(pattern));
}

export function isIosClient(): boolean {
  try {
    const info = (wx as unknown as { getDeviceInfo?: () => { platform?: string } }).getDeviceInfo?.();
    return info?.platform?.toLowerCase() === "ios";
  } catch {
    // Without a platform the guidance simply stays generic.
    return false;
  }
}

/**
 * Appends the most likely explanation for an unreachable device.
 *
 * A routing failure on iOS is the strong case and names the permission directly;
 * everything else stays advisory so the message never asserts a cause it cannot
 * actually observe.
 */
export function withLanGuidance(
  message: string,
  diagnostics: LanProbeDiagnostics | undefined,
): string {
  const hint = lanGuidance(diagnostics);
  return hint === "" ? message : `${message}\n${hint}`;
}

export function lanGuidance(diagnostics: LanProbeDiagnostics | undefined): string {
  const blocked = (diagnostics?.routeFailures ?? 0) > 0;
  if (isIosClient()) return blocked ? IOS_BLOCKED_HINT : IOS_ADVISORY_HINT;
  return blocked ? ROUTER_HINT : "";
}
