<script lang="ts">
  import { buttonBase, focusRing, pageShell, plainBadge, softSurface, statusBadge, surface } from "$lib/ui";
  import type { ConnectionState, DeviceState, ThemeMode } from "$lib/types";
  import BatteryIndicator from "./BatteryIndicator.svelte";
  import IconLabel from "./IconLabel.svelte";

  type Props = {
    device: DeviceState;
    themeMode: ThemeMode;
    onThemeChange: (theme: ThemeMode) => void;
  };

  let { device, themeMode, onThemeChange }: Props = $props();
  let cacheCleared = $state(false);

  const stateLabels: Record<ConnectionState, string> = {
    disconnected: "未连接",
    discovering: "发现设备中",
    connecting: "连接中",
    connected: "已连接",
    failed: "连接失败"
  };

  const stateTones: Record<ConnectionState, "muted" | "info" | "ok" | "danger"> = {
    disconnected: "muted",
    discovering: "info",
    connecting: "info",
    connected: "ok",
    failed: "danger"
  };

  const themeOptions: { value: ThemeMode; label: string; icon: string }[] = [
    { value: "light", label: "浅色", icon: "sun" },
    { value: "dark", label: "深色", icon: "moon" },
    { value: "system", label: "跟随系统", icon: "check-circle" }
  ];

  let connected = $derived(device.connectionState === "connected");
  let connectionKindLabel = $derived(
    device.connectionKind === "wifi" ? "WiFi" : device.connectionKind === "bluetooth" ? "蓝牙" : "未选择"
  );
  let deviceName = $derived(connected ? device.name : "等待选择设备");
  let serialLabel = $derived(connected ? device.serial : "未连接");

  let deviceItems = $derived([
    ["连接方式", connectionKindLabel],
    ["序列号", serialLabel],
    ["型号", device.model],
    ["固件版本", device.firmware]
  ]);

  function clearPreviewCache() {
    cacheCleared = true;
  }
</script>

<section class={pageShell} aria-labelledby="preferences-title">
  <div class="flex items-center justify-between gap-3">
    <h1 class="m-0 text-[1.15rem] font-black text-[var(--app-ink)]" id="preferences-title">设置</h1>
  </div>

  <section class={`grid gap-2 rounded-[0.55rem] p-2.5 ${surface}`} aria-label="设置内容">
    <div class={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-[0.42rem] px-2.5 py-2 ${softSurface}`} aria-label="设备状态">
      <div class="flex min-w-0 items-center gap-2.5">
        <span class={statusBadge(stateTones[device.connectionState])}>{stateLabels[device.connectionState]}</span>
        <strong class="overflow-hidden text-ellipsis whitespace-nowrap text-[0.94rem] font-black">{deviceName}</strong>
        <span class={plainBadge("muted")}>{connectionKindLabel}</span>
      </div>
      {#if connected}
        <BatteryIndicator percent={device.batteryPercent} compact />
      {/if}
    </div>

    <div class="grid grid-cols-[minmax(0,1.05fr)_minmax(22rem,0.85fr)] gap-2 max-[1180px]:grid-cols-1">
      <section class={`grid gap-2 rounded-[0.42rem] px-2.5 py-2 ${softSurface}`} aria-label="设备参数">
        <h2 class="m-0 text-[0.84rem] font-black text-[var(--app-ink)]">设备</h2>
        <dl class="m-0 grid grid-cols-2 gap-x-4 gap-y-1.5">
          {#each deviceItems as item}
            <div class="grid min-w-0 grid-cols-[4.8rem_minmax(0,1fr)] items-baseline gap-2">
              <dt class="overflow-hidden text-ellipsis whitespace-nowrap text-[0.68rem] font-[850] text-[var(--app-muted)]">{item[0]}</dt>
              <dd class="m-0 overflow-hidden text-ellipsis whitespace-nowrap text-[0.82rem] font-black tabular-nums">{item[1]}</dd>
            </div>
          {/each}
        </dl>
      </section>

      <section class={`grid gap-2 rounded-[0.42rem] px-2.5 py-2 ${softSurface}`} aria-label="软件参数">
        <div class="flex items-center justify-between gap-3">
          <h2 class="m-0 text-[0.84rem] font-black text-[var(--app-ink)]">软件</h2>
        </div>

        <div class="grid grid-cols-3 gap-1.5" role="group" aria-label="选择桌面应用主题">
          {#each themeOptions as option}
            <button
              class={`${focusRing} inline-flex min-h-8 items-center justify-center rounded-[0.36rem] border px-2 text-[0.74rem] font-[850] ${
                themeMode === option.value
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-strong)]"
                  : "border-[var(--app-border)] bg-[var(--surface)] text-[var(--app-ink)]"
              }`}
              type="button"
              aria-pressed={themeMode === option.value}
              onclick={() => onThemeChange(option.value)}
            >
              <IconLabel icon={option.icon} label={option.label} size={14} />
            </button>
          {/each}
        </div>

        <button
          class={`${buttonBase} ${focusRing} min-h-8 justify-self-start px-2.5 text-[0.74rem] disabled:cursor-not-allowed disabled:opacity-70`}
          type="button"
          disabled={cacheCleared}
          onclick={clearPreviewCache}
        >
          <IconLabel icon={cacheCleared ? "check-circle" : "refresh"} label={cacheCleared ? "缓存已清空" : "清除缓存"} size={14} />
        </button>
      </section>
    </div>
  </section>
</section>
