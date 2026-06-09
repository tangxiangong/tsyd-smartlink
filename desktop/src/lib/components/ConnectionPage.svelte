<script lang="ts">
  import IconLabel from "./IconLabel.svelte";
  import { signalText } from "$lib/format";
  import type { ConnectionKind, ConnectionState, WirelessDevice } from "$lib/types";

  type Props = {
    connectionKind: ConnectionKind;
    devices: WirelessDevice[];
    connectionState: ConnectionState;
    onKindChange: (kind: ConnectionKind) => void;
    onConnectDevice: (device: WirelessDevice) => void;
    onRefresh: () => void;
  };

  let {
    connectionKind,
    devices,
    connectionState,
    onKindChange,
    onConnectDevice,
    onRefresh
  }: Props = $props();

  const stateLabels = {
    disconnected: "未连接",
    discovering: "正在发现设备",
    connecting: "正在连接",
    connected: "已连接",
    failed: "连接失败"
  };

  const stateClasses = {
    disconnected: "status-muted",
    discovering: "status-info",
    connecting: "status-info",
    connected: "status-ok",
    failed: "status-danger"
  };

  let modeCopy = $derived(
    connectionKind === "wifi"
      ? "WiFi 模式会查找当前网络中的 TSYD 设备，选择设备后即可进入监护。"
      : "蓝牙连接会扫描附近设备，并从发现列表中选择机器进行连接。"
  );

  let refreshLabel = $derived(connectionKind === "wifi" ? "刷新同网设备" : "扫描附近设备");
  let emptyText = $derived(connectionKind === "wifi" ? "未发现同网设备" : "未发现附近蓝牙设备");
</script>

<section class="connection-page">
  <div class="page-heading">
    <div>
      <p class="eyebrow">连接入口</p>
      <h1>选择 TSYD CPR 设备</h1>
      <p>{modeCopy}</p>
    </div>
    <div class="mode-status">
      <span class={`status-pill ${stateClasses[connectionState]}`}>{stateLabels[connectionState]}</span>
      <button class="text-button focus-ring" type="button" onclick={onRefresh}>
        <IconLabel icon={connectionKind === "wifi" ? "refresh" : "search"} label={refreshLabel} />
      </button>
    </div>
  </div>

  <div class="segmented soft-surface" role="group" aria-label="连接方式">
    <button
      class:active={connectionKind === "wifi"}
      class="focus-ring"
      type="button"
      aria-pressed={connectionKind === "wifi"}
      onclick={() => onKindChange("wifi")}
    >
      <IconLabel icon="wifi" label="WiFi / 同网设备" />
    </button>
    <button
      class:active={connectionKind === "bluetooth"}
      class="focus-ring"
      type="button"
      aria-pressed={connectionKind === "bluetooth"}
      onclick={() => onKindChange("bluetooth")}
    >
      <IconLabel icon="bluetooth" label="蓝牙 / 附近设备" />
    </button>
  </div>

  <div class="device-grid" aria-live="polite">
    {#if devices.length === 0}
      <div class="empty surface">
        <IconLabel icon="search" label={emptyText} size={20} />
      </div>
    {:else}
      {#each devices as device (device.id)}
        <article class="device-card surface">
          <div class="device-icon">
            <span
              aria-hidden="true"
              class="device-kind-icon"
              style={`--device-icon-url: url('/icons/${device.kind}.svg');`}
            ></span>
          </div>
          <div class="device-main">
            <div class="device-title">
              <h2>{device.name}</h2>
              {#if device.lastConnected}
                <span class="last-tag">
                  <IconLabel icon="check-circle" label="最近连接" size={14} />
                </span>
              {/if}
            </div>
            <p>{device.serial}</p>
            <div class="meta-row">
              <span>{signalText(device.signal)}</span>
              <span>{device.hint}</span>
            </div>
          </div>
          <button
            class="text-button primary-button focus-ring"
            type="button"
            onclick={() => onConnectDevice(device)}
          >
            <IconLabel icon="check-circle" label="连接" />
          </button>
        </article>
      {/each}
    {/if}
  </div>
</section>

<style>
  .connection-page {
    display: grid;
    gap: 1rem;
  }

  .page-heading {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: start;
    gap: 1rem;
  }

  .eyebrow,
  .page-heading h1,
  .page-heading p {
    margin: 0;
  }

  .eyebrow {
    color: var(--accent-strong);
    font-size: 0.78rem;
    font-weight: 900;
  }

  .page-heading h1 {
    margin-top: 0.18rem;
    font-size: 1.45rem;
    font-weight: 950;
  }

  .page-heading p {
    max-width: 46rem;
    margin-top: 0.35rem;
    color: var(--app-muted);
    font-size: 0.92rem;
    line-height: 1.55;
  }

  .mode-status {
    display: flex;
    align-items: center;
    gap: 0.6rem;
  }

  .segmented {
    display: inline-grid;
    grid-template-columns: repeat(2, minmax(11rem, 1fr));
    width: min(100%, 30rem);
    border-radius: 0.5rem;
    padding: 0.25rem;
  }

  .segmented button {
    min-height: 2.4rem;
    border-radius: 0.38rem;
    padding: 0 0.75rem;
    color: var(--app-muted);
    font-size: 0.86rem;
    font-weight: 850;
  }

  .segmented button.active {
    background: var(--surface);
    color: var(--accent-strong);
    box-shadow: inset 0 0 0 1px var(--app-border);
  }

  .device-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.8rem;
  }

  .device-card {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 0.85rem;
    border-radius: 0.55rem;
    padding: 0.9rem;
  }

  .device-icon {
    display: grid;
    width: 2.9rem;
    height: 2.9rem;
    place-items: center;
    border-radius: 0.45rem;
    background: var(--accent-soft);
  }

  .device-kind-icon {
    display: inline-block;
    width: 1.35rem;
    height: 1.35rem;
    background: currentColor;
    color: var(--accent-strong);
    mask-image: var(--device-icon-url);
    mask-position: center;
    mask-repeat: no-repeat;
    mask-size: contain;
    -webkit-mask-image: var(--device-icon-url);
    -webkit-mask-position: center;
    -webkit-mask-repeat: no-repeat;
    -webkit-mask-size: contain;
  }

  .device-main {
    min-width: 0;
  }

  .device-title {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    min-width: 0;
  }

  .device-title h2 {
    overflow: hidden;
    margin: 0;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 1rem;
    font-weight: 920;
  }

  .device-main p {
    margin: 0.16rem 0 0;
    color: var(--app-muted);
    font-size: 0.8rem;
    font-weight: 750;
  }

  .last-tag {
    flex: 0 0 auto;
    color: var(--ok);
    font-size: 0.72rem;
    font-weight: 850;
  }

  .meta-row {
    display: flex;
    gap: 0.55rem;
    margin-top: 0.55rem;
    color: var(--app-muted);
    font-size: 0.78rem;
    font-weight: 750;
  }

  .empty {
    display: flex;
    min-height: 9rem;
    grid-column: 1 / -1;
    align-items: center;
    justify-content: center;
    border-radius: 0.55rem;
    color: var(--app-muted);
    font-weight: 850;
  }
</style>
