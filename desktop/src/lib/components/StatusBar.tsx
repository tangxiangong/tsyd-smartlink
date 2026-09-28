import { useI18n } from "$lib/i18n-react";
import { desktopPlatform, sidebarShortcut } from "$lib/desktop-platform";
import AppIcon from "./AppIcon";
import type { DeviceSession } from "$lib/device-kernel";
import type { PageKey } from "$lib/types";
import { statusBadge } from "$lib/ui";

type Props = { sessions: DeviceSession[]; onNavigate: (page: PageKey) => void; sidebarCollapsed: boolean; onToggleSidebar: () => void };

export default function StatusBar({ sessions, onNavigate, sidebarCollapsed, onToggleSidebar }: Props) {
  const { t } = useI18n();
  const platform = desktopPlatform();
  const draggableToolbar = platform === "macos" ? true : undefined;
  const toggleLabel = t(sidebarCollapsed ? "device.expandSidebar" : "device.collapseSidebar");
  const shortcut = sidebarShortcut(platform);
  const connected = sessions.filter((session) => session.connectionState === "connected").length;
  const alarms = sessions.reduce((count, session) => count + session.summary.alarmCount, 0);
  return (
    <header data-tauri-drag-region={draggableToolbar} className="liquid-topbar navbar sticky top-0 z-30 gap-3 px-3 sm:px-5">
      <button className="device-sidebar-toggle hidden shrink-0 items-center justify-center rounded-md sm:flex" type="button"
        title={`${toggleLabel} (${shortcut.label})`} aria-label={toggleLabel}
        aria-keyshortcuts={shortcut.aria} aria-expanded={!sidebarCollapsed} onClick={onToggleSidebar}>
        <AppIcon name="sidebar" className="size-4" />
      </button>
      <button className="flex min-w-0 shrink-0 items-center gap-2.5 rounded-lg text-left" type="button" onClick={() => onNavigate("overview")}>
        <img className="h-7 w-[4.4rem] shrink-0 rounded-md object-contain px-1 py-0.5" src="/logo.png" alt={t("app.logoAlt")} />
        <p className="m-0 truncate text-sm font-semibold leading-tight">{t("app.shortName")}</p>
      </button>
      <div data-tauri-drag-region={draggableToolbar} className="h-8 min-w-4 flex-1" aria-hidden="true" />
      <div className="liquid-topbar-actions flex items-center gap-2">
        <span className={`liquid-connection-capsule ${statusBadge(connected > 0 ? "ok" : "muted")}`}>{t("status.deviceOnline", { count: connected })}</span>
        {alarms > 0 && <span className={`liquid-connection-capsule liquid-connection-capsule-danger ${statusBadge("danger")}`}>{t("status.activeAlarms", { count: alarms })}</span>}
      </div>
    </header>
  );
}
