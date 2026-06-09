<script lang="ts">
  import IconLabel from "./IconLabel.svelte";
  import type { PageKey } from "$lib/types";

  type Props = {
    active: PageKey;
    connected: boolean;
    onNavigate: (page: PageKey) => void;
  };

  let { active, connected, onNavigate }: Props = $props();

  const items: Array<{ key: PageKey; label: string; icon: string }> = [
    { key: "connect", label: "连接设备", icon: "wifi" },
    { key: "realtime", label: "实时监护", icon: "check-circle" },
    { key: "logs", label: "机器日志", icon: "file-text" },
    { key: "export", label: "导出中心", icon: "download" },
    { key: "device", label: "设备信息", icon: "search" },
    { key: "settings", label: "软件设置", icon: "moon" }
  ];
</script>

<aside class="sidebar" aria-label="主导航">
  <nav class="nav-list">
    {#each items as item}
      {@const muted = !connected && item.key !== "connect"}
      <button
        class:active={active === item.key}
        class:muted
        class="nav-item focus-ring"
        type="button"
        aria-current={active === item.key ? "page" : undefined}
        aria-disabled={muted ? "true" : undefined}
        onclick={() => onNavigate(item.key)}
      >
        <IconLabel icon={item.icon} label={item.label} size={17} />
      </button>
    {/each}
  </nav>

  <div class="sidebar-footer soft-surface">
    <span>当前模式</span>
    <strong>{connected ? "监护工作流" : "等待连接"}</strong>
  </div>
</aside>

<style>
  .sidebar {
    display: grid;
    grid-template-rows: minmax(0, 1fr) auto;
    gap: 0.85rem;
    border-right: 1px solid var(--app-border);
    padding: 0.9rem 0.7rem;
    background: var(--surface-2);
  }

  .nav-list {
    display: grid;
    align-content: start;
    gap: 0.28rem;
  }

  .nav-item {
    justify-content: flex-start;
    min-height: 2.55rem;
    border: 1px solid transparent;
    border-radius: 0.42rem;
    padding: 0 0.7rem;
    color: var(--app-muted);
    font-size: 0.9rem;
    font-weight: 800;
    text-align: left;
  }

  .nav-item:hover {
    border-color: var(--app-border);
    background: var(--surface);
    color: var(--app-ink);
  }

  .nav-item.active {
    border-color: color-mix(in srgb, var(--accent) 36%, var(--app-border));
    background: var(--accent-soft);
    color: var(--accent-strong);
  }

  .nav-item.muted {
    opacity: 0.48;
  }

  .sidebar-footer {
    display: grid;
    gap: 0.16rem;
    border-radius: 0.45rem;
    padding: 0.7rem;
  }

  .sidebar-footer span {
    color: var(--app-muted);
    font-size: 0.72rem;
    font-weight: 800;
  }

  .sidebar-footer strong {
    font-size: 0.88rem;
    font-weight: 900;
  }
</style>
