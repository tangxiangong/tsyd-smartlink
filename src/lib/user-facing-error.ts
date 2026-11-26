import type { I18nKey, Locale } from "./i18n";
import { translate } from "./i18n";

export type UserFacingErrorContext =
  | "general"
  | "bluetoothScan"
  | "bluetoothConnect"
  | "wifiScan"
  | "wifiPresence"
  | "wifiNetwork"
  | "wifiConnect"
  | "batteryRead"
  | "logStorage"
  | "logHistory"
  | "logExport"
  | "deviceDisconnect"
  | "deviceForget"
  | "updateCheck"
  | "updateInstall";

export function rawErrorText(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

export function preservedLogExportPath(error: unknown): string | null {
  const text = rawErrorText(error);
  const marker = "Log export file preserved at ";
  const position = text.indexOf(marker);
  return position < 0 ? null : text.slice(position + marker.length);
}

function isTimeout(error: unknown): boolean {
  return /(?:超时|timed?\s*out|timeout)/i.test(rawErrorText(error));
}

function knownActionableErrorKey(
  error: unknown,
  context: UserFacingErrorContext,
): I18nKey | null {
  const raw = rawErrorText(error);
  if (/设备类型与选择不一致/.test(raw)) return "error.serialDeviceType";
  if (/串口响应超时/.test(raw)) return "error.serialTimeout";
  if (/连接密码错误或会话已过期/.test(raw)) return "error.serialAuthentication";
  if (/^(?:蓝牙|WiFi)\s*密码错误$/.test(raw)) return "error.pinInvalid";
  if (/(?:已取消|cancelled|canceled)/i.test(raw)) return "error.cancelled";
  if (/(?:PIN|配对)/i.test(raw) && /(?:次数过多|暂时锁定|locked|too many)/i.test(raw)) {
    return "error.pinLocked";
  }
  if (/PIN_INVALID/i.test(raw) || (/(?:PIN|配对)/i.test(raw) && /(?:错误|格式不正确|格式无效|无效|失效|incorrect|invalid)/i.test(raw))) return "error.pinInvalid";
  if (/(?:PIN|配对)/i.test(raw) && /(?:需要|要求|重新输入|尚未保存|认证|required|verify|saved)/i.test(raw)) {
    return "error.pinRequired";
  }
  if (/(?:被其他|另一个).*(?:占用|连接)|(?:device|connection).*(?:busy|in use)/i.test(raw)) {
    return "error.deviceBusy";
  }
  if (/(?:无法连接设备上报的 Wi-Fi 地址|访客网络|AP\/?客户端隔离|client isolation|guest network|No route to host|HostUnreachable|NetworkUnreachable)/i.test(raw)) {
    return "error.wifiUnreachable";
  }
  if (/(?:磁盘空间不足|no space left|disk full)/i.test(raw) && context === "logExport") {
    return "error.exportDiskFull";
  }
  if (context === "logExport" && raw.includes("Log export destination already exists")) {
    return "error.exportDestinationExists";
  }
  if (context === "logExport" && raw.includes("Log export file ownership changed")) {
    return "error.exportOwnershipChanged";
  }
  if (context === "logExport" && raw.includes("Another SmartLink process is using this log export")) {
    return "error.exportInUse";
  }
  if (/(?:permission denied|not authorized|权限|授权|钥匙串|keychain)/i.test(raw)) {
    if (context === "bluetoothScan" || context === "bluetoothConnect") {
      return "error.bluetoothPermission";
    }
    if (context === "wifiScan" || context === "wifiPresence" || context === "wifiNetwork" || context === "wifiConnect") {
      return "error.wifiPermission";
    }
    if (context === "logExport") return "error.exportPermission";
  }
  if (/(?:蓝牙适配器不可用|没有蓝牙适配器|bluetooth adapter unavailable|no bluetooth adapter)/i.test(raw)) {
    return "error.bluetoothUnavailable";
  }
  if (
    context === "wifiConnect"
    && /(?:Wi-?Fi 服务尚未就绪|connection refused|ConnectionRefused)/i.test(raw)
  ) {
    return "error.wifiServiceNotReady";
  }
  if (
    context === "bluetoothConnect"
    || context === "wifiConnect"
  ) {
    if (/(?:没有设备响应|设备.*未就绪|设备.*不可连接|找不到.*设备|未发现.*设备|无法访问设备|同一局域网|host unreachable|network unreachable|device not found|offline)/i.test(raw)) {
      return "error.deviceOffline";
    }
  }
  return null;
}

/**
 * Converts implementation errors into the product-owned error facade.
 *
 * Raw transport, protocol and operating-system text must never be returned from
 * this function. Callers may record `rawErrorText(error)` in the diagnostic log.
 */
export function userFacingErrorText(
  locale: Locale,
  error: unknown,
  context: UserFacingErrorContext,
): string {
  const preservedFile = context === "logExport" && preservedLogExportPath(error);
  if (preservedFile) return `${translate(locale, "error.exportFilePreserved")}\n${preservedFile}`;
  const actionableKey = knownActionableErrorKey(error, context);
  if (actionableKey) return translate(locale, actionableKey);
  const timeout = isTimeout(error);
  const key = (() => {
    switch (context) {
      case "bluetoothScan": return "error.bluetoothScan";
      case "bluetoothConnect": return timeout ? "error.bluetoothConnectTimeout" : "error.bluetoothConnect";
      case "wifiScan": return "error.wifiScan";
      case "wifiPresence": return "error.wifiPresence";
      case "wifiNetwork": return "error.wifiNetwork";
      case "wifiConnect": return timeout ? "error.wifiConnectTimeout" : "error.wifiConnect";
      case "batteryRead": return timeout ? "error.batteryReadTimeout" : "error.batteryRead";
      case "logStorage": return timeout ? "error.logStorageTimeout" : "error.logStorage";
      case "logHistory": return timeout ? "error.logHistoryTimeout" : "error.logHistory";
      case "logExport": return timeout ? "error.logExportTimeout" : "error.logExport";
      case "deviceDisconnect": return "error.deviceDisconnect";
      case "deviceForget": return "error.deviceForget";
      case "updateCheck": return "update.failed";
      case "updateInstall": return "update.installFailed";
      default: return timeout ? "error.generalTimeout" : "error.general";
    }
  })();
  return translate(locale, key);
}
