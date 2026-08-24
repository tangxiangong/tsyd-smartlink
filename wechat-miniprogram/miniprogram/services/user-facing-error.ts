export type UserFacingErrorContext =
  | "general"
  | "bluetoothScan"
  | "bluetoothConnect"
  | "wifiScan"
  | "wifiPresence"
  | "wifiConnect"
  | "batteryRead"
  | "logStorage"
  | "logHistory"
  | "logExport"
  | "deviceForget";

export function rawErrorText(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/** Product-owned Chinese messages; raw transport and protocol text stays out of UI. */
export function userFacingErrorText(
  error: unknown,
  context: UserFacingErrorContext,
): string {
  const raw = rawErrorText(error);
  if (/(?:已取消|cancelled|canceled)/i.test(raw)) return "操作已取消";
  if (/(?:PIN|配对)/i.test(raw) && /(?:次数过多|暂时锁定|locked|too many)/i.test(raw)) {
    return "配对尝试次数过多，请 30 秒后重试";
  }
  if (/(?:PIN|配对码)/i.test(raw) && /(?:错误|格式不正确|无效|失效|incorrect|invalid)/i.test(raw)) {
    return "设备 PIN 不正确，请重新输入";
  }
  if (/(?:PIN|配对)/i.test(raw) && /(?:需要|要求|重新输入|尚未保存|认证|required|verify|saved)/i.test(raw)) {
    return "需要重新输入设备 PIN 完成配对";
  }
  if (/(?:访客网络|AP\/?客户端隔离|client isolation|guest network)/i.test(raw)) {
    return "当前 Wi-Fi 可能启用了客户端隔离，请让手机与设备接入同一普通局域网";
  }
  if (/(?:permission denied|not authorized|权限|授权)/i.test(raw)) {
    if (context === "bluetoothScan" || context === "bluetoothConnect") {
      return "无法使用蓝牙，请在系统设置中允许微信访问蓝牙";
    }
    if (context === "wifiScan" || context === "wifiPresence" || context === "wifiConnect") {
      return "无法访问局域网，请检查微信的本地网络和 Wi-Fi 权限";
    }
  }
  if (/(?:蓝牙适配器不可用|没有蓝牙适配器|bluetooth adapter unavailable)/i.test(raw)) {
    return "蓝牙当前不可用，请开启手机蓝牙后重试";
  }
  if (
    (context === "bluetoothConnect" || context === "wifiConnect") &&
    /(?:没有设备响应|未就绪|不可连接|找不到|未发现|无法访问|同一局域网|connection refused|host unreachable|network unreachable|offline)/i.test(raw)
  ) {
    return "设备当前不可连接，请确认设备已开机且位于可用连接范围内";
  }
  const timeout = /(?:超时|timed?\s*out|timeout)/i.test(raw);
  const fallback: Record<UserFacingErrorContext, string> = {
    general: timeout ? "操作超时，请重试" : "操作失败，请重试",
    bluetoothScan: "扫描蓝牙设备失败，请重试",
    bluetoothConnect: timeout ? "连接蓝牙设备超时，请重试" : "连接蓝牙设备失败，请重试",
    wifiScan: "查找局域网设备失败，请重试",
    wifiPresence: "无法确认已配网设备是否在线，请重试",
    wifiConnect: timeout ? "连接 Wi-Fi 设备超时，请重试" : "连接 Wi-Fi 设备失败，请重试",
    batteryRead: timeout ? "读取电池信息超时，请重试" : "读取电池信息失败，请重试",
    logStorage: timeout ? "读取日志占用超时，请重试" : "读取日志占用失败，请重试",
    logHistory: timeout ? "读取设备历史日志超时，请重试" : "读取设备历史日志失败，请重试",
    logExport: "导出日志失败，请重试",
    deviceForget: "忘记设备失败，请重试",
  };
  return fallback[context];
}
