<script lang="ts">
  import { focusRing } from "$lib/ui";
  import IconLabel from "./IconLabel.svelte";
  import type { PageKey } from "$lib/types";

  type Props = {
    active: PageKey;
    onNavigate: (page: PageKey) => void;
  };

  let { active, onNavigate }: Props = $props();

  const items: Array<{ key: PageKey; label: string; icon: string }> = [
    { key: "connect", label: "连接设备", icon: "link" },
    { key: "realtime", label: "实时监护", icon: "activity" },
    { key: "records", label: "机器日志", icon: "clipboard-list" },
    { key: "preferences", label: "设置", icon: "settings" }
  ];
</script>

<aside class="border-r border-[var(--app-border)] bg-[var(--surface-2)] px-3 py-3.5" aria-label="主导航">
  <nav class="grid content-start gap-1 p-0">
    {#each items as item}
      <button
        class={`${focusRing} inline-flex min-h-[2.55rem] w-full items-center justify-start rounded-[0.42rem] border px-3 text-left text-[0.9rem] font-[800] leading-none active:translate-y-px ${
          active === item.key
            ? "border-[color-mix(in_srgb,var(--accent)_36%,var(--app-border))] bg-[var(--accent-soft)] text-[var(--accent-strong)]"
            : "border-transparent bg-transparent text-[var(--app-muted)] hover:border-[var(--app-border)] hover:bg-[var(--surface)] hover:text-[var(--app-ink)]"
        }`}
        type="button"
        aria-current={active === item.key ? "page" : undefined}
        onclick={() => onNavigate(item.key)}
      >
        <IconLabel icon={item.icon} label={item.label} size={17} />
      </button>
    {/each}
  </nav>
</aside>
