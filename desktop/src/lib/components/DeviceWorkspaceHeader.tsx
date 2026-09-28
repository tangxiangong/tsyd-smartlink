import BatteryIndicator from "./BatteryIndicator";
import AppIcon from "./AppIcon";
import { useI18n } from "$lib/i18n-react";
import type { BatteryChargeState } from "$lib/types";

export type DeviceWorkspaceTab = "monitor" | "device" | "logs";

type Props = {
  alias: string;
  modelName: string;
  /** Omit to hide the battery indicator (e.g. serial sessions without telemetry). */
  batteryPercent?: number | null;
  chargeState?: BatteryChargeState | null;
  disconnecting: boolean;
  onDisconnect: () => void;
} & ({
  activeTab: DeviceWorkspaceTab;
  tabGroupId: string;
  onSelectTab: (tab: DeviceWorkspaceTab) => void;
} | {
  /** Log-only serial sessions do not have tabs. */
  activeTab?: undefined;
  tabGroupId?: undefined;
  onSelectTab?: undefined;
});

export default function DeviceWorkspaceHeader({ alias, modelName, batteryPercent, chargeState, activeTab, tabGroupId, onSelectTab, disconnecting, onDisconnect }: Props) {
  const { t } = useI18n();
  return (
    <header className="liquid-workspace-header liquid-surface overflow-hidden rounded-box border border-base-300 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-5">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="m-0 truncate text-2xl font-extrabold tracking-[-0.025em] text-primary sm:text-3xl">{alias}</h1>
            <span className="badge badge-info badge-soft badge-sm font-bold">{modelName}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-3">
          {batteryPercent !== undefined && <BatteryIndicator percent={batteryPercent} chargeState={chargeState ?? null} />}
          {activeTab && onSelectTab && (
            <div role="tablist" aria-label={alias} className="liquid-tab-switcher grid min-w-[21rem] grid-cols-3 rounded-xl p-1">
              {(["monitor", "device", "logs"] as const).map((tab) => (
                <button key={tab} role="tab" id={`${tabGroupId}-tab-${tab}`} aria-controls={`${tabGroupId}-panel-${tab}`} className={`liquid-tab-button min-h-10 rounded-lg px-4 text-sm font-bold ${activeTab === tab ? "liquid-tab-button-active text-primary" : "text-base-content/55 hover:text-base-content"}`} aria-selected={activeTab === tab} tabIndex={activeTab === tab ? 0 : -1} onKeyDown={(event) => {
                  const tabs = ["monitor", "device", "logs"] as const;
                  const index = tabs.indexOf(tab);
                  const next = event.key === "ArrowRight" ? (index + 1) % 3 : event.key === "ArrowLeft" ? (index + 2) % 3
                    : event.key === "Home" ? 0 : event.key === "End" ? 2 : null;
                  if (next === null) return;
                  event.preventDefault();
                  event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("[role=tab]")[next]?.focus();
                  onSelectTab(tabs[next]);
                }} onClick={() => onSelectTab(tab)}>
                  {t(tab === "monitor" ? "device.monitorTab" : tab === "device" ? "device.deviceTab" : "device.logsTab")}
                </button>
              ))}
            </div>
          )}
          <button className="btn btn-ghost min-h-10 gap-2 px-3 font-bold text-error hover:bg-error/10" type="button" disabled={disconnecting} onClick={onDisconnect}>
            {disconnecting ? <span className="loading loading-spinner loading-sm" /> : <AppIcon name="disconnect" className="size-5" />}
            <span>{t(disconnecting ? "device.disconnecting" : "device.disconnect")}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
