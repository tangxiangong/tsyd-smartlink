<script lang="ts">
  import { onMount } from "svelte";
  import ConnectionPage from "$lib/components/ConnectionPage.svelte";
  import PreferencesPage from "$lib/components/PreferencesPage.svelte";
  import RealtimePage from "$lib/components/RealtimePage.svelte";
  import RecordsPage from "$lib/components/RecordsPage.svelte";
  import Sidebar from "$lib/components/Sidebar.svelte";
  import StatusBar from "$lib/components/StatusBar.svelte";
  import {
    bluetoothDevices,
    machineLogs,
    mockDeviceState,
    mockRealtime,
    mockSettings,
    trendPoints,
    wifiDevices
  } from "$lib/mock-data";
  import type { ConnectionKind, ConnectionState, DeviceState, PageKey, ThemeMode, WirelessDevice } from "$lib/types";

  let activePage = $state<PageKey>("connect");
  let themeMode = $state<ThemeMode>(mockSettings.themeMode ?? "light");
  let device = $state<DeviceState>({ ...mockDeviceState });
  let selectedKind = $state<ConnectionKind>("wifi");
  let connectionStates = $state<Record<ConnectionKind, ConnectionState>>({
    wifi: "disconnected",
    bluetooth: "disconnected"
  });
  let systemPrefersDark = $state(false);

  let effectiveTheme = $derived(
    themeMode === "system" ? (systemPrefersDark ? "dark" : "light") : themeMode
  );
  let selectedConnectionState = $derived(connectionStates[selectedKind]);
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
    if (activePage === "connect" && connectionStates[selectedKind] !== "connected") {
      connectionStates[selectedKind] = "discovering";
    }
  }

  function changeConnectionKind(kind: ConnectionKind) {
    selectedKind = kind;
  }

  function connectDevice(target: WirelessDevice) {
    selectedKind = target.kind;
    connectionStates[target.kind] = "connected";
    connectionStates[target.kind === "wifi" ? "bluetooth" : "wifi"] = "disconnected";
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

<div
  class="grid h-screen min-h-[720px] w-screen min-w-[1024px] grid-rows-[auto_minmax(0,1fr)] bg-[linear-gradient(180deg,rgb(255_255_255_/_0.52),transparent_260px),var(--app-bg)] data-[theme-mode=dark]:bg-[linear-gradient(180deg,rgb(255_255_255_/_0.035),transparent_260px),var(--app-bg)]"
  data-theme-mode={effectiveTheme}
>
  <StatusBar {device} />

  <div class="grid min-h-0 grid-cols-[13.5rem_minmax(0,1fr)]">
    <Sidebar active={activePage} onNavigate={navigate} />

    <main class="min-w-0 overflow-auto p-3" aria-live="polite">
      {#if activePage === "connect"}
        <ConnectionPage
          connectionKind={selectedKind}
          devices={visibleDevices}
          connectionState={selectedConnectionState}
          onKindChange={changeConnectionKind}
          onConnectDevice={connectDevice}
          onRefresh={refresh}
        />
      {:else if activePage === "realtime"}
        <RealtimePage
          realtime={mockRealtime}
          points={trendPoints}
          recentLogs={machineLogs}
        />
      {:else if activePage === "records"}
        <RecordsPage logs={machineLogs} />
      {:else if activePage === "preferences"}
        <PreferencesPage
          {device}
          {themeMode}
          onThemeChange={changeTheme}
        />
      {/if}
    </main>
  </div>
</div>
