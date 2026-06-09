<script lang="ts">
  import ConnectionPage from "$lib/components/ConnectionPage.svelte";
  import LogsPage from "$lib/components/LogsPage.svelte";
  import RealtimePage from "$lib/components/RealtimePage.svelte";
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
  import type { ConnectionKind, DeviceState, PageKey, ThemeMode, WirelessDevice } from "$lib/types";

  let activePage = $state<PageKey>("connect");
  let themeMode = $state<ThemeMode>(mockSettings.themeMode ?? "light");
  let device = $state<DeviceState>({ ...mockDeviceState });
  let selectedKind = $state<ConnectionKind>(device.connectionKind ?? "wifi");
  let refreshTick = $state(0);

  let effectiveTheme = $derived(themeMode === "dark" ? "dark" : "light");
  let connected = $derived(device.connectionState === "connected");
  let visibleDevices = $derived(selectedKind === "wifi" ? wifiDevices : bluetoothDevices);

  const placeholderCopy: Record<Exclude<PageKey, "connect" | "realtime">, { title: string; body: string }> = {
    logs: {
      title: "机器日志",
      body: "后续任务会在这里展示机器日志筛选、阅读和导出入口。"
    },
    export: {
      title: "导出中心",
      body: "后续任务会在这里展示导出任务、文件格式和进度状态。"
    },
    device: {
      title: "设备信息",
      body: "后续任务会在这里展示设备型号、序列号、固件版本和只读状态。"
    },
    settings: {
      title: "软件设置",
      body: "后续任务会在这里展示软件外观、本地缓存和单位显示设置。"
    }
  };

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
    refreshTick += 1;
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
      {:else}
        <section class="placeholder surface">
          <p class="eyebrow">临时占位</p>
          <h1>{placeholderCopy[activePage].title}</h1>
          <p>{placeholderCopy[activePage].body}</p>
          <dl>
            <div>
              <dt>当前设备</dt>
              <dd>{connected ? device.name : "未连接"}</dd>
            </div>
            <div>
              <dt>最近同步</dt>
              <dd>{device.lastSync || "--:--:--"}</dd>
            </div>
            <div>
              <dt>刷新次数</dt>
              <dd>{refreshTick}</dd>
            </div>
          </dl>
        </section>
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

  .placeholder {
    display: grid;
    max-width: 58rem;
    gap: 0.5rem;
    border-radius: 0.55rem;
    padding: 1.25rem;
  }

  .placeholder .eyebrow,
  .placeholder h1,
  .placeholder p {
    margin: 0;
  }

  .placeholder .eyebrow {
    color: var(--accent-strong);
    font-size: 0.78rem;
    font-weight: 900;
  }

  .placeholder h1 {
    font-size: 1.35rem;
    font-weight: 950;
  }

  .placeholder p {
    max-width: 42rem;
    color: var(--app-muted);
    line-height: 1.55;
  }

  .placeholder dl {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 0.7rem;
    margin: 1rem 0 0;
  }

  .placeholder dl div {
    border-radius: 0.45rem;
    padding: 0.75rem;
    background: var(--surface-2);
  }

  .placeholder dt {
    color: var(--app-muted);
    font-size: 0.74rem;
    font-weight: 850;
  }

  .placeholder dd {
    margin: 0.18rem 0 0;
    font-size: 0.95rem;
    font-weight: 900;
  }
</style>
