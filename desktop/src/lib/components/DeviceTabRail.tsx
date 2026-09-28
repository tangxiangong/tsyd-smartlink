import { useEffect, useRef, useState } from "react";
import type { DeviceSession } from "$lib/device-kernel";
import { identifyDevice } from "$lib/device-identification";
import { useI18n } from "$lib/i18n-react";
import { desktopPlatform, isSidebarShortcut, sidebarShortcut, SIDEBAR_TOGGLE_EVENT } from "$lib/desktop-platform";
import type { PageKey } from "$lib/types";
import AppIcon from "./AppIcon";
import DeviceTypeIcon from "./DeviceTypeIcon";

type Props = {
  onOpenSettings: () => void;
  sessions: DeviceSession[];
  activePage: PageKey;
  activeSessionId: string | null;
  onOpenHome: () => void;
  onSelectSession: (sessionId: string) => void;
};

export default function DeviceTabRail({ sessions, activePage, activeSessionId, onOpenHome, onSelectSession, onOpenSettings }: Props) {
  const { locale, t } = useI18n();
  const [collapsed, setCollapsed] = useState(true);
  const [width, setWidth] = useState(200);
  const [maxWidth, setMaxWidth] = useState(480);
  const railRef = useRef<HTMLElement>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; width: number } | null>(null);
  const minWidth = 160;
  const toggleLabel = t(collapsed ? "device.expandSidebar" : "device.collapseSidebar");
  const platform = desktopPlatform();
  const shortcut = sidebarShortcut(platform);

  useEffect(() => {
    const container = railRef.current?.parentElement;
    if (!container) return;
    const observer = new ResizeObserver(() => {
      const limit = Math.max(minWidth, Math.floor(container.clientWidth * 0.45));
      setMaxWidth(limit);
      setWidth((value) => Math.min(value, limit));
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (collapsed) dragRef.current = null;
  }, [collapsed]);

  function resizeSidebar(value: number) {
    setWidth(Math.round(Math.min(maxWidth, Math.max(minWidth, value))));
  }

  useEffect(() => {
    function toggleWithShortcut(event: KeyboardEvent) {
      if (platform === "macos" && document.documentElement.dataset.nativeMenuReady) return;
      if (document.querySelector("dialog[open]")) return;
      if (!isSidebarShortcut(event, platform)) return;
      event.preventDefault();
      setCollapsed((value) => !value);
    }
    const toggle = () => setCollapsed((value) => !value);
    window.addEventListener(SIDEBAR_TOGGLE_EVENT, toggle);
    window.addEventListener("keydown", toggleWithShortcut);
    return () => {
      window.removeEventListener(SIDEBAR_TOGGLE_EVENT, toggle);
      window.removeEventListener("keydown", toggleWithShortcut);
    };
  }, [platform]);

  return (
    <aside ref={railRef} className="liquid-tab-rail hidden shrink-0 px-2 py-3 sm:flex sm:flex-col" style={collapsed ? undefined : { width }} data-collapsed={collapsed} aria-label={t("device.switcher")}>
      <button
        className="device-sidebar-row mb-2"
        type="button"
        title={`${toggleLabel} (${shortcut.label})`}
        aria-label={toggleLabel}
        aria-keyshortcuts={shortcut.aria}
        aria-expanded={!collapsed}
        onClick={() => setCollapsed((value) => !value)}
      >
        <AppIcon name="sidebar" className="size-4 shrink-0" />
        {!collapsed && <span className="min-w-0 truncate">{toggleLabel}</span>}
      </button>
      <button
        className="device-sidebar-row"
        type="button"
        title={t("nav.connectShort")}
        aria-label={t("nav.connectShort")}
        aria-current={activePage === "overview" ? "page" : undefined}
        onClick={onOpenHome}
      >
        <AppIcon name="devices" className="size-4 shrink-0" />
        {!collapsed && <span className="min-w-0 truncate">{t("nav.connectShort")}</span>}
      </button>

      <div className="my-3 h-px bg-base-300" />

      <div className="grid min-h-0 flex-1 auto-rows-max gap-2 overflow-y-auto">
        {sessions.map((session) => {
          const presentation = identifyDevice(
            session.profile.advertisedName,
            locale,
            session.profile.profileId,
          );
          const selected = activePage === "device" && session.profile.sessionId === activeSessionId;
          const fault = session.summary.runState === "fault";
          const online = session.connectionState === "connected";
          return (
            <button
              key={session.profile.sessionId}
              className="device-sidebar-row"
              type="button"
              title={session.profile.alias}
              aria-label={`${session.profile.alias} · ${t(online ? "status.connected" : "status.disconnected")}${online && session.profile.transport !== "serial" ? ` · ${t(`device.state.${session.summary.runState}`)}` : ""}`}
              aria-current={selected ? "page" : undefined}
              onClick={() => onSelectSession(session.profile.sessionId)}
            >
              <DeviceTypeIcon type={presentation.type} className="size-4 shrink-0" />
              {!collapsed && <span className="min-w-0 flex-1 truncate">{session.profile.alias}</span>}
              <span aria-hidden="true" className={`device-sidebar-status size-1.5 shrink-0 rounded-full ${fault ? "bg-error" : online ? "bg-success" : "bg-base-content/25"}`} />
            </button>
          );
        })}
      </div>
      <div className="device-sidebar-footer">
        <button className="device-sidebar-row" type="button" title={t("settings.title")} aria-label={t("settings.title")} aria-current={activePage === "settings" ? "page" : undefined} onClick={onOpenSettings}>
          <AppIcon name="settings" className="size-4 shrink-0" />
          {!collapsed && <span>{t("settings.title")}</span>}
        </button>
      </div>
      {!collapsed && (
        <div
          className="device-sidebar-resizer"
          role="separator"
          tabIndex={0}
          aria-label={t("device.resizeSidebar")}
          aria-orientation="vertical"
          aria-valuemin={minWidth}
          aria-valuemax={maxWidth}
          aria-valuenow={width}
          onPointerDown={(event) => {
            if (event.button !== 0 || dragRef.current) return;
            event.preventDefault();
            event.currentTarget.focus();
            event.currentTarget.setPointerCapture(event.pointerId);
            dragRef.current = { pointerId: event.pointerId, startX: event.clientX, width };
          }}
          onPointerMove={(event) => {
            const drag = dragRef.current;
            if (drag?.pointerId === event.pointerId) {
              resizeSidebar(drag.width + event.clientX - drag.startX);
            }
          }}
          onPointerUp={(event) => {
            if (dragRef.current?.pointerId !== event.pointerId) return;
            dragRef.current = null;
            event.currentTarget.releasePointerCapture(event.pointerId);
          }}
          onPointerCancel={() => { dragRef.current = null; }}
          onLostPointerCapture={() => { dragRef.current = null; }}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") resizeSidebar(width - 10);
            else if (event.key === "ArrowRight") resizeSidebar(width + 10);
            else if (event.key === "Home") resizeSidebar(minWidth);
            else if (event.key === "End") resizeSidebar(maxWidth);
            else return;
            event.preventDefault();
          }}
        />
      )}
    </aside>
  );
}
