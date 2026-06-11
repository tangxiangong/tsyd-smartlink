import { useState } from "react";
import { buttonBase, eyebrow, pageShell, surface } from "$lib/ui";
import type { DeviceState, ThemeMode } from "$lib/types";
import IconLabel from "./IconLabel";

type Props = {
  device: DeviceState;
  themeMode: ThemeMode;
  onThemeChange: (theme: ThemeMode) => void;
};

const themeOptions: { value: ThemeMode; label: string; icon: string }[] = [
  { value: "light", label: "浅色", icon: "sun" },
  { value: "dark", label: "深色", icon: "moon" },
  { value: "system", label: "跟随系统", icon: "check-circle" },
];

export default function PreferencesPage({ device, themeMode, onThemeChange }: Props) {
  const [cacheCleared, setCacheCleared] = useState(false);

  const connected = device.connectionState === "connected";
  const connectionKindLabel =
    device.connectionKind === "wifi" ? "WiFi" : device.connectionKind === "bluetooth" ? "蓝牙" : "未选择";
  const serialLabel = connected ? device.serial : "等待选择";

  const deviceItems: [string, string][] = [
    ["连接方式", connectionKindLabel],
    ["序列号", serialLabel],
    ["型号", device.model],
    ["固件版本", device.firmware],
  ];

  return (
    <section className={pageShell} aria-labelledby="preferences-title">
      <div>
        <p className={eyebrow}>系统设置</p>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className={`grid content-start gap-3 p-4 ${surface}`} aria-label="设备参数">
          <h2 className="m-0 text-sm font-bold text-base-content">设备信息</h2>
          <dl className="m-0 grid gap-x-4 gap-y-2 sm:grid-cols-2">
            {deviceItems.map((item) => (
              <div
                key={item[0]}
                className="flex min-w-0 items-baseline justify-between gap-2 border-b border-base-200 pb-1.5"
              >
                <dt className="shrink-0 text-xs font-semibold text-base-content/55">{item[0]}</dt>
                <dd className="m-0 truncate text-sm font-bold tabular-nums">{item[1]}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className={`grid content-start gap-3 p-4 ${surface}`} aria-label="软件参数">
          <h2 className="m-0 text-sm font-bold text-base-content">外观与维护</h2>

          <div className="grid gap-1.5">
            <span className="text-xs font-semibold text-base-content/55">主题</span>
            <div className="join w-full" role="group" aria-label="选择桌面应用主题">
              {themeOptions.map((option) => (
                <button
                  key={option.value}
                  className={`btn join-item flex-1 ${themeMode === option.value ? "btn-primary" : "btn-outline"}`}
                  type="button"
                  aria-pressed={themeMode === option.value}
                  onClick={() => onThemeChange(option.value)}
                >
                  <IconLabel icon={option.icon} label={option.label} size={15} />
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-1.5">
            <span className="text-xs font-semibold text-base-content/55">本地缓存</span>
            <button
              className={`${buttonBase} justify-self-start`}
              type="button"
              disabled={cacheCleared}
              onClick={() => setCacheCleared(true)}
            >
              <IconLabel
                icon={cacheCleared ? "check-circle" : "refresh"}
                label={cacheCleared ? "缓存已清空" : "清除缓存"}
                size={15}
              />
            </button>
          </div>
        </section>
      </div>
    </section>
  );
}
