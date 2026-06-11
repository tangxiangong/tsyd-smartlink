import { statusBadge } from "$lib/ui";
import type { DeviceState } from "$lib/types";
import BatteryIndicator from "./BatteryIndicator";

type Props = {
  device: DeviceState;
};

const connectionLabels = {
  disconnected: "未连接",
  discovering: "正在发现",
  connecting: "连接中",
  connected: "已连接",
  failed: "连接失败",
};

const connectionTones = {
  disconnected: "muted",
  discovering: "info",
  connecting: "info",
  connected: "ok",
  failed: "danger",
} as const;

function kindLabel(kind: DeviceState["connectionKind"]) {
  if (kind === "wifi") return "WiFi";
  if (kind === "bluetooth") return "蓝牙";
  return "未选择";
}

export default function StatusBar({ device }: Props) {
  const connected = device.connectionState === "connected";
  const deviceDetail = connected ? `${kindLabel(device.connectionKind)} · ${device.serial}` : "等待选择设备";

  return (
    <header className="navbar sticky top-0 z-30 min-h-14 gap-2 border-b border-base-300 bg-base-100/95 px-3 backdrop-blur sm:px-5">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <img
          className="h-7 w-[4.4rem] shrink-0 rounded-md bg-white/70 object-contain px-1 py-0.5"
          src="/logo.png"
          alt="通盛易达"
        />
        <p className="m-0 truncate text-sm font-bold leading-tight sm:text-base">TSYD CPR 用户端</p>
      </div>

      <div className="flex min-w-0 items-center gap-2 sm:gap-3">
        <span className={statusBadge(connectionTones[device.connectionState])}>
          {connectionLabels[device.connectionState]}
        </span>
        <div className="hidden min-w-0 items-center gap-2 md:flex">
          {connected && <strong className="truncate text-sm font-bold leading-tight">{device.name}</strong>}
          <span className="truncate text-xs font-medium leading-tight text-base-content/55">{deviceDetail}</span>
        </div>
        {connected && (
          <>
            <span className="h-5 w-px bg-base-300" aria-hidden="true" />
            <BatteryIndicator percent={device.batteryPercent} compact />
          </>
        )}
      </div>
    </header>
  );
}
