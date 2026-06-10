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
    connected
      ? `${kindLabel(device.connectionKind)} · ${device.serial}`
      : `${kindLabel(device.connectionKind)} · 等待选择设备`
  );
</script>

<header
  class="navbar sticky top-0 z-30 min-h-14 gap-2 border-b border-base-300 bg-base-100/95 px-3 backdrop-blur sm:px-5"
>
  <div class="flex min-w-0 flex-1 items-center gap-2.5">
    <img
      class="h-7 w-[4.4rem] shrink-0 rounded-md bg-white/70 object-contain px-1 py-0.5"
      src="/logo.png"
      alt="通盛易达"
    />
    <p class="m-0 truncate text-sm font-bold leading-tight sm:text-base">
      TSYD CPR 用户端
    </p>
  </div>

  <div class="flex min-w-0 items-center gap-2 sm:gap-3">
    <span class={statusBadge(connectionTones[device.connectionState])}>
      {connectionLabels[device.connectionState]}
    </span>
    <div class="hidden min-w-0 items-center gap-2 md:flex">
      <strong class="truncate text-sm font-bold leading-tight">{deviceTitle}</strong>
      <span class="hidden truncate text-xs font-medium leading-tight text-base-content/55 lg:inline">
        {deviceDetail}
      </span>
    </div>
    {#if connected}
      <span class="h-5 w-px bg-base-300" aria-hidden="true"></span>
      <BatteryIndicator percent={device.batteryPercent} compact />
    {/if}
  </div>
</header>
