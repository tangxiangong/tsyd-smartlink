<script lang="ts">
  import { onMount } from "svelte";
  import ConnectionPage from "$lib/components/ConnectionPage.svelte";
  import DeviceInfoPage from "$lib/components/DeviceInfoPage.svelte";
  import ExportPage from "$lib/components/ExportPage.svelte";
  import LogsPage from "$lib/components/LogsPage.svelte";
  import RealtimePage from "$lib/components/RealtimePage.svelte";
  import SettingsPage from "$lib/components/SettingsPage.svelte";
  import Sidebar from "$lib/components/Sidebar.svelte";
  import StatusBar from "$lib/components/StatusBar.svelte";
  import {
    bluetoothDevices,
    machineLogs,
    mockDeviceState,
    mockExportJob,
    mockRealtime,
    mockSettings,
    trendPoints,
    wifiDevices
  } from "$lib/mock-data";
  import type { ConnectionKind, DeviceState, PageKey, ThemeMode, WirelessDevice } from "$lib/types";

  let activePage = $state<PageKey>("connect");
  let themeMode = $state<ThemeMode>(mockSettings.themeMode ?? "light");
  let device = $state<DeviceState>({ ...mockDeviceState });
  let selectedKind = $state<ConnectionKind>(device.connectionKind ?? "wifi");
  let systemPrefersDark = $state(false);

  let effectiveTheme = $derived(
    themeMode === "system" ? (systemPrefersDark ? "dark" : "light") : themeMode
  );
  let connected = $derived(device.connectionState === "connected");
  let visibleDevices = $derived(selectedKind === "wifi" ? wifiDevices : bluetoothDevices);

  onMount(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const updateSystemTheme = () => {
      systemPrefersDark = query.matches;
    };

    updateSystemTheme();
    query.addEventListener("change", updateSystemTheme);

    return () => {
      query.removeEventListener("change", updateSystemTheme);
    };
  });

  function nowTime() {
    return new Intl.DateTimeFormat("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false
    }).format(new Date());
  }

  function navigate(page: PageKey) {
    activePage = page;
  }

  function refresh() {
    device.lastSync = nowTime();
    if (activePage === "connect" && device.connectionState !== "connected") {
      device.connectionState = "discovering";
    }
  }

  function showConnectPage() {
    activePage = "connect";
  }

  function showExportPage() {
    activePage = "export";
  }

  function showLogsPage() {
    activePage = "logs";
  }

  function changeConnectionKind(kind: ConnectionKind) {
    const changedKind = kind !== device.connectionKind;
    selectedKind = kind;
    device.connectionKind = kind;
    if (changedKind || device.connectionState !== "connected") {
      device.connectionState = "discovering";
      device.name = "";
      device.serial = "";
    }
  }

  function connectDevice(target: WirelessDevice) {
    selectedKind = target.kind;
    device.connectionState = "connected";
    device.connectionKind = target.kind;
    device.name = target.name;
    device.serial = target.serial;
    device.lastSync = nowTime();
    activePage = "realtime";
  }

  function changeTheme(nextTheme: ThemeMode) {
    themeMode = nextTheme;
  }
</script>

<div class="app-shell" data-theme-mode={effectiveTheme}>
  <StatusBar
    {device}
    {activePage}
    onConnect={showConnectPage}
    onRefresh={refresh}
    onExport={showExportPage}
  />

  <div class="workspace">
    <Sidebar active={activePage} {connected} onNavigate={navigate} />

    <main class="content" aria-live="polite">
      {#if activePage === "connect"}
        <ConnectionPage
          connectionKind={selectedKind}
          devices={visibleDevices}
          connectionState={device.connectionState}
          onKindChange={changeConnectionKind}
          onConnectDevice={connectDevice}
          onRefresh={refresh}
        />
      {:else if activePage === "realtime"}
        <RealtimePage
          realtime={mockRealtime}
          points={trendPoints}
          recentLogs={machineLogs}
          onOpenLogs={showLogsPage}
        />
      {:else if activePage === "logs"}
        <LogsPage logs={machineLogs} />
      {:else if activePage === "export"}
        <ExportPage job={mockExportJob} />
      {:else if activePage === "device"}
        <DeviceInfoPage {device} />
      {:else if activePage === "settings"}
        <SettingsPage settings={mockSettings} {themeMode} onThemeChange={changeTheme} />
      {/if}
    </main>
  </div>
</div>

<style>
  .workspace {
    display: grid;
    min-height: 0;
    grid-template-columns: 13.5rem minmax(0, 1fr);
  }

  .content {
    min-width: 0;
    overflow: auto;
    padding: 1rem;
  }
</style>
