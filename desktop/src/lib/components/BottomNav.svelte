<script lang="ts">
  import type { PageKey } from "$lib/types";

  type Props = {
    active: PageKey;
    onNavigate: (page: PageKey) => void;
  };

  let { active, onNavigate }: Props = $props();

  const items: Array<{ key: PageKey; label: string; icon: string }> = [
    { key: "connect", label: "连接", icon: "link" },
    { key: "realtime", label: "监护", icon: "activity" },
    { key: "records", label: "日志", icon: "clipboard-list" },
    { key: "preferences", label: "设置", icon: "settings" }
  ];
</script>

<!-- Mobile / tablet primary navigation. Hidden on desktop (sidebar takes over). -->
<nav
  class="app-bottom-nav dock dock-md z-30 border-t border-base-300 bg-base-100 lg:hidden"
  aria-label="主导航"
>
  {#each items as item (item.key)}
    <button
      class={active === item.key ? "dock-active" : ""}
      type="button"
      aria-current={active === item.key ? "page" : undefined}
      onclick={() => onNavigate(item.key)}
    >
      <span
        aria-hidden="true"
        class="inline-block size-6 bg-current [mask-image:var(--icon-url)] [mask-position:center] [mask-repeat:no-repeat] [mask-size:contain] [-webkit-mask-image:var(--icon-url)] [-webkit-mask-position:center] [-webkit-mask-repeat:no-repeat] [-webkit-mask-size:contain]"
        style={`--icon-url: url('/icons/${item.icon}.svg');`}
      ></span>
      <span class="dock-label font-semibold">{item.label}</span>
    </button>
  {/each}
</nav>
