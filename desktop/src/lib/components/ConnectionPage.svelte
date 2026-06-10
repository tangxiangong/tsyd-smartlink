<script lang="ts">
  import { buttonBase, focusRing, pageHeading, pageShell, pageTitle, primaryButton, softSurface, statusBadge } from "$lib/ui";
  import { signalText } from "$lib/format";
  import IconLabel from "./IconLabel.svelte";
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

  const stateTones = {
    disconnected: "muted",
    discovering: "info",
    connecting: "info",
    connected: "ok",
    failed: "danger"
  } as const;

  let refreshLabel = $derived(connectionKind === "wifi" ? "刷新同网设备" : "扫描附近设备");
  let emptyText = $derived(connectionKind === "wifi" ? "未发现同网设备" : "未发现附近蓝牙设备");

  function segmentClass(kind: ConnectionKind) {
    return `${focusRing} inline-flex min-h-10 items-center justify-center rounded-[0.38rem] px-3 text-[0.86rem] font-[850] ${
      connectionKind === kind
        ? "bg-[var(--surface)] text-[var(--accent-strong)] shadow-[inset_0_0_0_1px_var(--app-border)]"
        : "bg-transparent text-[var(--app-muted)]"
    }`;
  }
</script>

<section class={pageShell}>
  <div class={pageHeading}>
    <div>
      <p class="m-0 text-[0.78rem] font-black text-[var(--accent-strong)]">连接入口</p>
      <h1 class={pageTitle}>选择 TSYD CPR 设备</h1>
    </div>
    <div class="flex items-center gap-2.5">
      <span class={statusBadge(stateTones[connectionState])}>{stateLabels[connectionState]}</span>
      <button class={`${buttonBase} ${focusRing}`} type="button" onclick={onRefresh}>
        <IconLabel icon={connectionKind === "wifi" ? "refresh" : "search"} label={refreshLabel} />
      </button>
    </div>
  </div>

  <div class={`inline-grid w-[min(100%,30rem)] grid-cols-2 rounded-lg p-1 ${softSurface}`} role="group" aria-label="连接方式">
    <button
      class={segmentClass("wifi")}
      type="button"
      aria-pressed={connectionKind === "wifi"}
      onclick={() => onKindChange("wifi")}
    >
      <IconLabel icon="wifi" label="WiFi / 同网设备" />
    </button>
    <button
      class={segmentClass("bluetooth")}
      type="button"
      aria-pressed={connectionKind === "bluetooth"}
      onclick={() => onKindChange("bluetooth")}
    >
      <IconLabel icon="bluetooth" label="蓝牙 / 附近设备" />
    </button>
  </div>

  <div class="grid grid-cols-2 gap-3" aria-live="polite">
    {#if devices.length === 0}
      <div class="col-span-full grid min-h-36 place-items-center rounded-[0.55rem] border border-[var(--app-border)] bg-[var(--surface)] text-[var(--app-muted)] shadow-[var(--soft-shadow)]">
        <IconLabel icon="search" label={emptyText} size={20} />
      </div>
    {:else}
      {#each devices as device (device.id)}
        <article class="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-[0.55rem] border border-[var(--app-border)] bg-[var(--surface)] p-3.5 shadow-[var(--soft-shadow)]">
          <div class="grid size-[2.9rem] place-items-center rounded-[0.45rem] bg-[var(--accent-soft)]">
            <span
              aria-hidden="true"
              class="inline-block size-[1.35rem] bg-current text-[var(--accent-strong)] [mask-image:var(--device-icon-url)] [mask-position:center] [mask-repeat:no-repeat] [mask-size:contain] [-webkit-mask-image:var(--device-icon-url)] [-webkit-mask-position:center] [-webkit-mask-repeat:no-repeat] [-webkit-mask-size:contain]"
              style={`--device-icon-url: url('/icons/${device.kind}.svg');`}
            ></span>
          </div>
          <div class="min-w-0">
            <div class="flex min-w-0 items-center gap-2">
              <h2 class="m-0 overflow-hidden text-ellipsis whitespace-nowrap text-base font-[920]">{device.name}</h2>
              {#if device.lastConnected}
                <span class="shrink-0 text-[0.72rem] font-[850] text-[var(--ok)]">
                  <IconLabel icon="check-circle" label="最近连接" size={14} />
                </span>
              {/if}
            </div>
            <p class="mt-1 m-0 text-[0.8rem] font-[750] text-[var(--app-muted)]">{device.serial}</p>
            <div class="mt-2 flex gap-2 text-[0.78rem] font-[750] text-[var(--app-muted)]">
              <span>{signalText(device.signal)}</span>
              <span>{device.hint}</span>
            </div>
          </div>
          <button
            class={`${buttonBase} ${primaryButton} ${focusRing}`}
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
