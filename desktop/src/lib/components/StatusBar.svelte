<script lang="ts">
  import BatteryIndicator from "./BatteryIndicator.svelte";
  import IconLabel from "./IconLabel.svelte";
  import type { DeviceState, PageKey } from "$lib/types";

  type Props = {
    device: DeviceState;
    activePage: PageKey;
    onConnect: () => void;
    onRefresh: () => void;
    onExport: () => void;
  };

  let { device, activePage, onConnect, onRefresh, onExport }: Props = $props();

  const connectionLabels = {
    disconnected: "未连接",
    discovering: "正在发现",
    connecting: "连接中",
    connected: "已连接",
    failed: "连接失败"
  };

  const connectionClasses = {
    disconnected: "status-muted",
    discovering: "status-info",
    connecting: "status-info",
    connected: "status-ok",
    failed: "status-danger"
  };

  function kindLabel(kind: DeviceState["connectionKind"]) {
    if (kind === "wifi") return "WiFi";
    if (kind === "bluetooth") return "蓝牙";
    return "未选择";
  }

  let connected = $derived(device.connectionState === "connected");
  let deviceTitle = $derived(connected ? device.name : "未连接设备");
  let deviceDetail = $derived(
    connected ? `${kindLabel(device.connectionKind)} · ${device.serial}` : `${kindLabel(device.connectionKind)} · 等待选择设备`
  );
  let exportLabel = $derived(activePage === "export" ? "导出中心" : "导出预览");
</script>

<header class="statusbar">
  <section class="brand" aria-label="产品">
    <div class="brand-mark">TSYD</div>
    <div>
      <p class="brand-title">TSYD CPR 用户端</p>
      <p class="brand-subtitle">心肺复苏机监护工作台</p>
    </div>
  </section>

  <section class="status-cluster" aria-label="设备连接状态">
    <span class={`status-pill ${connectionClasses[device.connectionState]}`}>
      {connectionLabels[device.connectionState]}
    </span>
    <div class="device-copy">
      <strong>{deviceTitle}</strong>
      <span>{deviceDetail}</span>
    </div>
  </section>

  <section class="status-actions" aria-label="全局操作">
    <div class="sync-copy">
      <span>最近同步</span>
      <strong>{device.lastSync || "--:--:--"}</strong>
    </div>
    <BatteryIndicator percent={device.batteryPercent} />
    <button class="text-button focus-ring" type="button" onclick={onConnect}>
      <IconLabel icon="wifi" label="连接" />
    </button>
    <button class="text-button focus-ring" type="button" onclick={onRefresh}>
      <IconLabel icon="refresh" label="刷新" />
    </button>
    <button class="text-button focus-ring" type="button" onclick={onExport}>
      <IconLabel icon="download" label={exportLabel} />
    </button>
  </section>
</header>

<style>
  .statusbar {
    display: grid;
    grid-template-columns: minmax(210px, 0.75fr) minmax(230px, 1fr) minmax(0, auto);
    align-items: center;
    gap: 0.7rem;
    border-bottom: 1px solid var(--app-border);
    padding: 0.6rem 0.75rem;
    background: color-mix(in srgb, var(--surface) 93%, transparent);
  }

  .brand,
  .status-cluster,
  .status-actions {
    display: flex;
    align-items: center;
  }

  .brand {
    gap: 0.7rem;
    min-width: 0;
  }

  .brand-mark {
    display: grid;
    width: 3rem;
    height: 2.25rem;
    place-items: center;
    border-radius: 0.35rem;
    background: var(--accent);
    color: white;
    font-size: 0.82rem;
    font-weight: 900;
    letter-spacing: 0.08em;
  }

  .brand-title,
  .brand-subtitle {
    margin: 0;
  }

  .brand-title {
    font-size: 1rem;
    font-weight: 900;
  }

  .brand-subtitle {
    margin-top: 0.12rem;
    color: var(--app-muted);
    font-size: 0.76rem;
    font-weight: 700;
  }

  .status-cluster {
    gap: 0.75rem;
    min-width: 0;
  }

  .device-copy {
    display: grid;
    min-width: 0;
    gap: 0.12rem;
  }

  .device-copy strong,
  .device-copy span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .device-copy strong {
    font-size: 0.92rem;
    font-weight: 850;
  }

  .device-copy span,
  .sync-copy span {
    color: var(--app-muted);
    font-size: 0.74rem;
    font-weight: 700;
  }

  .status-actions {
    justify-content: flex-end;
    gap: 0.42rem;
    min-width: 0;
  }

  .sync-copy {
    display: grid;
    min-width: 4.6rem;
    gap: 0.1rem;
    text-align: right;
  }

  .sync-copy strong {
    font-size: 0.86rem;
    font-weight: 900;
  }

  .status-actions :global(.text-button) {
    flex: 0 0 auto;
    min-height: 2.1rem;
    padding-inline: 0.55rem;
    white-space: nowrap;
  }

  @media (max-width: 1120px) {
    .brand-subtitle,
    .sync-copy {
      display: none;
    }

    .brand-mark {
      width: 2.55rem;
    }
  }
</style>
