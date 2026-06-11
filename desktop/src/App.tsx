import { useEffect, useMemo, useState } from "react";
import ConnectionPage from "$lib/components/ConnectionPage";
import PreferencesPage from "$lib/components/PreferencesPage";
import RealtimePage from "$lib/components/RealtimePage";
import RecordsPage from "$lib/components/RecordsPage";
import Sidebar from "$lib/components/Sidebar";
import BottomNav from "$lib/components/BottomNav";
import StatusBar from "$lib/components/StatusBar";
import {
  bluetoothDevices,
  machineLogs,
  mockDeviceState,
  mockRealtime,
  mockSettings,
  trendPoints,
  wifiDevices,
} from "$lib/mock-data";
import type { ConnectionKind, DeviceState, PageKey, ThemeMode, WirelessDevice } from "$lib/types";

function nowTime() {
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date());
}

export default function App() {
  const [activePage, setActivePage] = useState<PageKey>("connect");
  const [themeMode, setThemeMode] = useState<ThemeMode>(mockSettings.themeMode ?? "light");
  const [device, setDevice] = useState<DeviceState>({ ...mockDeviceState });
  const [selectedKind, setSelectedKind] = useState<ConnectionKind>("wifi");
  const [systemPrefersDark, setSystemPrefersDark] = useState(false);

  const effectiveTheme = useMemo(
    () =>
      (themeMode === "system" ? (systemPrefersDark ? "dark" : "light") : themeMode) === "dark"
        ? "cpr-dark"
        : "cpr-light",
    [themeMode, systemPrefersDark],
  );
  const visibleDevices = selectedKind === "wifi" ? wifiDevices : bluetoothDevices;

  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const updateSystemTheme = () => {
      setSystemPrefersDark(query.matches);
    };

    updateSystemTheme();
    query.addEventListener("change", updateSystemTheme);

    return () => {
      query.removeEventListener("change", updateSystemTheme);
    };
  }, []);

  // Keep <html data-theme> in sync so daisyUI components paint correctly even
  // outside this subtree (dialogs, portals).
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", effectiveTheme);
  }, [effectiveTheme]);

  function navigate(page: PageKey) {
    setActivePage(page);
  }

  function refresh() {}

  function changeConnectionKind(kind: ConnectionKind) {
    setSelectedKind(kind);
  }

  function connectDevice(target: WirelessDevice) {
    setSelectedKind(target.kind);
    setDevice((prev) => ({
      ...prev,
      connectionState: "connected",
      connectionKind: target.kind,
      name: target.name,
      serial: target.serial,
      lastSync: nowTime(),
    }));
    setActivePage("realtime");
  }

  function changeTheme(nextTheme: ThemeMode) {
    setThemeMode(nextTheme);
  }

  return (
    <div className="flex min-h-dvh flex-col bg-base-200 text-base-content" data-theme={effectiveTheme}>
      <a href="#main-content" className="skip-link btn btn-primary btn-sm">
        跳转到主内容
      </a>

      <StatusBar device={device} />

      <div className="flex min-h-0 flex-1">
        <Sidebar active={activePage} onNavigate={navigate} />

        <main
          id="main-content"
          className="min-w-0 flex-1 overflow-y-auto px-3 pb-24 pt-3 sm:px-5 sm:pt-5 lg:pb-6"
          aria-live="polite"
        >
          <div key={activePage} className="page-enter mx-auto w-full max-w-6xl">
            {activePage === "connect" ? (
              <ConnectionPage
                connectionKind={selectedKind}
                devices={visibleDevices}
                onKindChange={changeConnectionKind}
                onConnectDevice={connectDevice}
                onRefresh={refresh}
              />
            ) : activePage === "realtime" ? (
              <RealtimePage realtime={mockRealtime} points={trendPoints} recentLogs={machineLogs} />
            ) : activePage === "records" ? (
              <RecordsPage logs={machineLogs} />
            ) : activePage === "preferences" ? (
              <PreferencesPage device={device} themeMode={themeMode} onThemeChange={changeTheme} />
            ) : null}
          </div>
        </main>
      </div>

      <BottomNav active={activePage} onNavigate={navigate} />
    </div>
  );
}
