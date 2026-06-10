<script lang="ts">
  import type { PageKey } from "$lib/types";

  type Props = {
    active: PageKey;
    onNavigate: (page: PageKey) => void;
  };

  let { active, onNavigate }: Props = $props();

  const items: Array<{ key: PageKey; label: string; icon: string }> = [
    { key: "connect", label: "连接设备", icon: "link" },
    { key: "realtime", label: "实时监护", icon: "activity" },
    { key: "records", label: "日志", icon: "clipboard-list" },
    { key: "preferences", label: "设置", icon: "settings" }
  ];
</script>

<!-- Persistent rail on desktop / nurse-station; mobile uses the bottom dock. -->
<aside
  class="hidden w-56 shrink-0 border-r border-base-300 bg-base-100 p-3 lg:block"
  aria-label="主导航"
>
  <nav class="sticky top-[4.5rem]">
    <ul class="menu w-full gap-1 p-0 [&_li>*]:rounded-field">
      {#each items as item (item.key)}
        <li>
          <button
            class={`!flex h-14 w-full items-center justify-center px-3.5 py-0 text-center font-semibold leading-none transition-colors ${
              active === item.key
                ? "bg-primary/12 font-bold text-primary hover:bg-primary/15"
                : "text-base-content/75 hover:bg-base-200"
            }`}
            type="button"
            aria-current={active === item.key ? "page" : undefined}
            onclick={() => onNavigate(item.key)}
          >
            <span class="grid grid-cols-[1.25rem_5rem] items-center gap-2">
              <span
                aria-hidden="true"
                class="inline-block size-5 bg-current [mask-image:var(--sidebar-icon-url)] [mask-position:center] [mask-repeat:no-repeat] [mask-size:18px_18px] [-webkit-mask-image:var(--sidebar-icon-url)] [-webkit-mask-position:center] [-webkit-mask-repeat:no-repeat] [-webkit-mask-size:18px_18px]"
                style={`--sidebar-icon-url: url('/icons/${item.icon}.svg');`}
              ></span>
              <span class="text-center">{item.label}</span>
            </span>
          </button>
        </li>
      {/each}
    </ul>
  </nav>
</aside>
