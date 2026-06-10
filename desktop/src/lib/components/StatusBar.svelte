<script lang="ts">
  import { statusBadge } from "$lib/ui";
  import BatteryIndicator from "./BatteryIndicator.svelte";
  import type { DeviceState } from "$lib/types";

  type Props = {
    device: DeviceState;
  };

  let { device }: Props = $props();

  const connectionLabels = {
    disconnected: "未连接",
    discovering: "正在发现",
    connecting: "连接中",
    connected: "已连接",
    failed: "连接失败"
  };

  const connectionTones = {
    disconnected: "muted",
    discovering: "info",
    connecting: "info",
    connected: "ok",
    failed: "danger"
  } as const;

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
</script>

<header class="grid min-h-[2.85rem] grid-cols-[minmax(250px,0.9fr)_minmax(220px,1fr)_max-content] items-center gap-3 whitespace-nowrap border-b border-[var(--app-border)] bg-[color-mix(in_srgb,var(--surface)_93%,transparent)] px-3 py-1.5">
  <section class="flex min-w-0 items-center gap-2.5" aria-label="产品">
    <img
      class="h-[1.62rem] w-[4.65rem] shrink-0 rounded bg-[color-mix(in_srgb,var(--surface)_78%,white)] object-contain px-1 py-0.5 max-[1080px]:w-[4.5rem]"
      src="/logo.png"
      alt="通盛易达"
    />
    <div class="min-w-0">
      <p class="m-0 overflow-hidden text-ellipsis py-px text-base font-black leading-tight">
        TSYD CPR 用户端
      </p>
    </div>
  </section>

  <section class="flex min-w-0 items-center gap-3" aria-label="设备连接状态">
    <span class={statusBadge(connectionTones[device.connectionState])}>
      {connectionLabels[device.connectionState]}
    </span>
    <div class="flex min-w-0 items-center gap-2">
      <strong class="overflow-hidden text-ellipsis whitespace-nowrap py-px text-[0.92rem] font-[850] leading-tight">{deviceTitle}</strong>
      <span class="overflow-hidden text-ellipsis whitespace-nowrap py-px text-[0.74rem] font-bold leading-tight text-[var(--app-muted)] max-[1024px]:hidden">{deviceDetail}</span>
    </div>
  </section>

  <section class="flex min-w-0 items-center justify-end" aria-label="设备电量">
    {#if connected}
      <BatteryIndicator percent={device.batteryPercent} compact />
    {/if}
  </section>
</header>
