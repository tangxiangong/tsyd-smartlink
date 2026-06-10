<script lang="ts">
    import {
        buttonBase,
        eyebrow,
        focusRing,
        pageShell,
        primaryButton,
    } from "$lib/ui";
    import { signalText } from "$lib/format";
    import IconLabel from "./IconLabel.svelte";
    import type { ConnectionKind, WirelessDevice } from "$lib/types";

    type Props = {
        connectionKind: ConnectionKind;
        devices: WirelessDevice[];
        onKindChange: (kind: ConnectionKind) => void;
        onConnectDevice: (device: WirelessDevice) => void;
        onRefresh: () => void;
    };

    let {
        connectionKind,
        devices,
        onKindChange,
        onConnectDevice,
        onRefresh,
    }: Props = $props();

    const signalTones = {
        strong: "ok",
        medium: "warn",
        weak: "danger",
    } as const;

    let refreshLabel = $derived("刷新");
    let emptyText = $derived("未发现");
</script>

<section class={pageShell} aria-labelledby="connection-title">
    <div>
        <p id="connection-title" class={eyebrow}>连接</p>
    </div>

    <div class="flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" class="tabs tabs-box w-full max-w-md p-1">
            <button
                role="tab"
                class={`tab flex-1 gap-2 font-semibold ${focusRing} ${connectionKind === "wifi" ? "tab-active" : ""}`}
                aria-selected={connectionKind === "wifi"}
                onclick={() => onKindChange("wifi")}
            >
                <IconLabel icon="wifi" label="WiFi" />
            </button>
            <button
                role="tab"
                class={`tab flex-1 gap-2 font-semibold ${focusRing} ${connectionKind === "bluetooth" ? "tab-active" : ""}`}
                aria-selected={connectionKind === "bluetooth"}
                onclick={() => onKindChange("bluetooth")}
            >
                <IconLabel icon="bluetooth" label="蓝牙" />
            </button>
        </div>
        <button
            class={`${buttonBase}`}
            type="button"
            onclick={onRefresh}
        >
            <IconLabel
                icon={connectionKind === "wifi"
                    ? "refresh"
                    : "search"}
                label={refreshLabel}
            />
        </button>
    </div>

    <div class="grid gap-3 sm:grid-cols-2" aria-live="polite">
        {#if devices.length === 0}
            <div
                class="col-span-full grid min-h-40 place-items-center gap-2 rounded-box border border-dashed border-base-300 bg-base-100 text-base-content/55"
            >
                <IconLabel
                    icon="search"
                    label={emptyText}
                    size={22}
                />
            </div>
        {:else}
            {#each devices as device (device.id)}
                <article
                    class="card border border-base-300 bg-base-100 shadow-sm transition-shadow hover:shadow-md"
                >
                    <div
                        class="card-body grid grid-cols-[auto_minmax(0,1fr)] gap-x-3.5 gap-y-3 p-4"
                    >
                        <div
                            class="grid size-12 place-items-center self-start rounded-box bg-primary/12 text-primary"
                        >
                            <span
                                aria-hidden="true"
                                class="inline-block size-6 bg-current [mask-image:var(--device-icon-url)] [mask-position:center] [mask-repeat:no-repeat] [mask-size:contain] [-webkit-mask-image:var(--device-icon-url)] [-webkit-mask-position:center] [-webkit-mask-repeat:no-repeat] [-webkit-mask-size:contain]"
                                style={`--device-icon-url: url('/icons/${device.kind}.svg');`}
                            ></span>
                        </div>
                        <div class="min-w-0">
                            <div
                                class="flex min-w-0 items-center gap-2"
                            >
                                <h2
                                    class="card-title m-0 truncate text-base"
                                >
                                    {device.name}
                                </h2>
                                {#if device.lastConnected}
                                    <span
                                        class="badge badge-soft badge-success badge-sm shrink-0 font-semibold"
                                        >最近连接</span
                                    >
                                {/if}
                            </div>
                            <p
                                class="m-0 mt-0.5 truncate text-sm font-medium text-base-content/60"
                            >
                                {device.serial}
                            </p>
                            <div
                                class="mt-2 flex flex-wrap items-center gap-1.5"
                            >
                                <span
                                    class={`badge badge-soft badge-sm ${signalTones[device.signal] === "ok" ? "badge-success" : signalTones[device.signal] === "warn" ? "badge-warning" : "badge-error"}`}
                                >
                                    {signalText(device.signal)}
                                </span>
                                <span
                                    class="text-xs font-medium text-base-content/55"
                                    >{device.hint}</span
                                >
                            </div>
                        </div>
                        <div class="col-span-2 flex justify-end">
                            <button
                                class={`${buttonBase} ${primaryButton}`}
                                type="button"
                                onclick={() =>
                                    onConnectDevice(device)}
                            >
                                <IconLabel icon="link" label="连接" />
                            </button>
                        </div>
                    </div>
                </article>
            {/each}
        {/if}
    </div>
</section>
