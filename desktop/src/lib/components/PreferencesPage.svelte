<script lang="ts">
    import {
        buttonBase,
        eyebrow,
        pageShell,
        surface,
    } from "$lib/ui";
    import type { DeviceState, ThemeMode } from "$lib/types";
    import IconLabel from "./IconLabel.svelte";

    type Props = {
        device: DeviceState;
        themeMode: ThemeMode;
        onThemeChange: (theme: ThemeMode) => void;
    };

    let { device, themeMode, onThemeChange }: Props = $props();
    let cacheCleared = $state(false);

    const themeOptions: {
        value: ThemeMode;
        label: string;
        icon: string;
    }[] = [
        { value: "light", label: "浅色", icon: "sun" },
        { value: "dark", label: "深色", icon: "moon" },
        { value: "system", label: "跟随系统", icon: "check-circle" },
    ];

    let connected = $derived(device.connectionState === "connected");
    let connectionKindLabel = $derived(
        device.connectionKind === "wifi"
            ? "WiFi"
            : device.connectionKind === "bluetooth"
              ? "蓝牙"
              : "未选择",
    );
    let serialLabel = $derived(connected ? device.serial : "等待选择");

    let deviceItems = $derived([
        ["连接方式", connectionKindLabel],
        ["序列号", serialLabel],
        ["型号", device.model],
        ["固件版本", device.firmware],
    ]);

    function clearPreviewCache() {
        cacheCleared = true;
    }
</script>

<section class={pageShell} aria-labelledby="preferences-title">
    <div>
        <p class={eyebrow}>系统设置</p>
    </div>

    <div class="grid gap-4 lg:grid-cols-2">
        <section
            class={`grid content-start gap-3 p-4 ${surface}`}
            aria-label="设备参数"
        >
            <h2 class="m-0 text-sm font-bold text-base-content">
                设备信息
            </h2>
            <dl class="m-0 grid gap-x-4 gap-y-2 sm:grid-cols-2">
                {#each deviceItems as item}
                    <div
                        class="flex min-w-0 items-baseline justify-between gap-2 border-b border-base-200 pb-1.5"
                    >
                        <dt
                            class="shrink-0 text-xs font-semibold text-base-content/55"
                        >
                            {item[0]}
                        </dt>
                        <dd
                            class="m-0 truncate text-sm font-bold tabular-nums"
                        >
                            {item[1]}
                        </dd>
                    </div>
                {/each}
            </dl>
        </section>

        <section
            class={`grid content-start gap-3 p-4 ${surface}`}
            aria-label="软件参数"
        >
            <h2 class="m-0 text-sm font-bold text-base-content">
                外观与维护
            </h2>

            <div class="grid gap-1.5">
                <span
                    class="text-xs font-semibold text-base-content/55"
                    >主题</span
                >
                <div
                    class="join w-full"
                    role="group"
                    aria-label="选择桌面应用主题"
                >
                    {#each themeOptions as option}
                        <button
                            class={`btn join-item flex-1 ${themeMode === option.value ? "btn-primary" : "btn-outline"}`}
                            type="button"
                            aria-pressed={themeMode === option.value}
                            onclick={() =>
                                onThemeChange(option.value)}
                        >
                            <IconLabel
                                icon={option.icon}
                                label={option.label}
                                size={15}
                            />
                        </button>
                    {/each}
                </div>
            </div>

            <div class="grid gap-1.5">
                <span
                    class="text-xs font-semibold text-base-content/55"
                    >本地缓存</span
                >
                <button
                    class={`${buttonBase} justify-self-start`}
                    type="button"
                    disabled={cacheCleared}
                    onclick={clearPreviewCache}
                >
                    <IconLabel
                        icon={cacheCleared
                            ? "check-circle"
                            : "refresh"}
                        label={cacheCleared
                            ? "缓存已清空"
                            : "清除缓存"}
                        size={15}
                    />
                </button>
            </div>
        </section>
    </div>
</section>
