<script lang="ts">
  import { onMount } from "svelte";
  import ConnectionPage from "$lib/components/ConnectionPage.svelte";
  import PreferencesPage from "$lib/components/PreferencesPage.svelte";
  import RealtimePage from "$lib/components/RealtimePage.svelte";
  import RecordsPage from "$lib/components/RecordsPage.svelte";
  import Sidebar from "$lib/components/Sidebar.svelte";
  import BottomNav from "$lib/components/BottomNav.svelte";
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
    (themeMode === "system" ? (systemPrefersDark ? "dark" : "light") : themeMode) === "dark"
      ? "cpr-dark"
      : "cpr-light"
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

  // Keep <html data-theme> in sync so daisyUI components paint correctly even
  // outside this subtree (dialogs, portals).
  $effect(() => {
    document.documentElement.setAttribute("data-theme", effectiveTheme);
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
  class="flex min-h-dvh flex-col bg-base-200 text-base-content"
  data-theme={effectiveTheme}
>
  <a href="#main-content" class="skip-link btn btn-primary btn-sm">跳转到主内容</a>

  <StatusBar {device} />

  <div class="flex min-h-0 flex-1">
    <Sidebar active={activePage} onNavigate={navigate} />

    <main
      id="main-content"
      class="min-w-0 flex-1 overflow-y-auto px-3 pb-24 pt-3 sm:px-5 sm:pt-5 lg:pb-6"
      aria-live="polite"
    >
      {#key activePage}
        <div class="page-enter mx-auto w-full max-w-6xl">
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
        </div>
      {/key}
    </main>
  </div>

  <BottomNav active={activePage} onNavigate={navigate} />
</div>
