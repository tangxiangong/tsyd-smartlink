import { TcpSocketBudgetError } from "./tcp-socket-budget";
import { LanUnavailableError } from "./lan-discovery";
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
  | "deviceForget"
  | "deviceDisconnect";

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
  if (error instanceof TcpSocketBudgetError) return error.message;
  if (error instanceof LanUnavailableError) return error.message;
  const raw = rawErrorText(error);
  if (/(?:已取消|cancelled|canceled)/i.test(raw)) return "操作已取消。";
  if (/(?:invalid-payload|无法解码|无法解析|数据长度|格式无效)/i.test(raw)) {
    return "设备数据格式无效，已忽略本次数据。";
  }
  if (/(?:link lost|连接已中断|连接中断|连接断开)/i.test(raw)) {
    return "设备连接已中断，请重新连接。";
  }
  if (/(?:PIN|配对)/i.test(raw) && /(?:次数过多|暂时锁定|locked|too many)/i.test(raw)) {
    return "配对尝试次数过多，请 30 秒后重试。";
  }
  if (/(?:PIN|配对码)/i.test(raw) && /(?:错误|格式不正确|无效|失效|incorrect|invalid)/i.test(raw)) {
    return "设备 PIN 错误，请重新输入。";
  }
  if (/(?:PIN|配对)/i.test(raw) && /(?:需要|要求|重新输入|尚未保存|认证|required|verify|saved)/i.test(raw)) {
    return "设备需要重新验证 PIN，请重新输入后连接。";
  }
  if (/(?:访客网络|AP\/?客户端隔离|client isolation|guest network)/i.test(raw)) {
    return "当前 Wi-Fi 可能启用了客户端隔离，请让手机与设备接入同一普通局域网。";
  }
  if (/(?:permission denied|not authorized|权限|授权)/i.test(raw)) {
    if (context === "bluetoothScan" || context === "bluetoothConnect") {
      return "无法使用蓝牙，请在系统设置中允许微信访问蓝牙。";
    }
    if (context === "wifiScan" || context === "wifiPresence" || context === "wifiConnect") {
      return "无法访问局域网，请检查微信的本地网络和 Wi-Fi 权限。";
    }
  }
  if (/(?:蓝牙适配器不可用|没有蓝牙适配器|bluetooth adapter unavailable)/i.test(raw)) {
    return "蓝牙适配器不可用，请开启手机蓝牙后重试。";
  }
  if (
    (context === "bluetoothConnect" || context === "wifiConnect") &&
    /(?:没有设备响应|未就绪|不可连接|找不到|未发现|无法访问|同一局域网|connection refused|host unreachable|network unreachable|offline)/i.test(raw)
  ) {
    return "设备当前不可连接，请确认设备已开机且位于可用连接范围内。";
  }
  if (/(?:busy|in use|被占用|正在被使用)/i.test(raw)) {
    return "设备正在被其他客户端使用，请断开其他客户端后重试。";
  }
  if (/(?:service unavailable|service not ready|服务未就绪)/i.test(raw)) {
    return "Wi-Fi 服务尚未就绪，请稍后重试。";
  }
  if (context === "logExport") {
    if (/小程序进入后台/.test(raw)) return "小程序切到后台时中断了导出，可从断点继续。";
    if (/(?:permission denied|not authorized|权限)/i.test(raw)) return "没有文件写入权限，无法导出日志。";
    if (/(?:no space|disk full|磁盘已满|空间不足)/i.test(raw)) return "存储空间不足，无法导出日志。";
    if (/(?:超时|timed?\s*out|timeout)/i.test(raw)) return "导出日志超时，请重试。";
  }
  const timeout = /(?:超时|timed?\s*out|timeout)/i.test(raw);
  const fallback: Record<UserFacingErrorContext, string> = {
    general: timeout ? "操作超时，请重试。" : "操作失败，请重试。",
    bluetoothScan: "无法扫描蓝牙设备，请检查手机蓝牙后重试。",
    bluetoothConnect: timeout ? "连接蓝牙设备超时，请重试。" : "连接蓝牙设备失败，请重试。",
    wifiScan: "无法扫描局域网设备，请检查手机网络后重试。",
    wifiPresence: "无法确认已配网设备是否在线，请重试。",
    wifiConnect: timeout ? "连接 Wi-Fi 设备超时，请重试。" : "连接 Wi-Fi 设备失败，请重试。",
    batteryRead: timeout ? "读取电池详情超时，请重试。" : "读取电池详情失败，请重试。",
    logStorage: timeout ? "读取日志存储信息超时，请重试。" : "读取日志存储信息失败，请重试。",
    logHistory: timeout ? "读取设备日志超时，请重试。" : "读取设备日志失败，请重试。",
    logExport: "导出日志失败，请重试。",
    deviceForget: "忘记设备失败，请重试。",
    deviceDisconnect: "无法断开设备，请重试。",
  };
  return fallback[context];
}
