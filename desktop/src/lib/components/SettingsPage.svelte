<script lang="ts">
  import type { SettingsState, ThemeMode } from "$lib/types";
  import IconLabel from "./IconLabel.svelte";

  type Props = {
    settings: SettingsState;
    themeMode: ThemeMode;
    onThemeChange: (theme: ThemeMode) => void;
  };

  let { settings, themeMode, onThemeChange }: Props = $props();

  const themeOptions: { value: ThemeMode; label: string; icon: string; hint: string }[] = [
    { value: "light", label: "浅色", icon: "sun", hint: "明亮工作台" },
    { value: "dark", label: "深色", icon: "moon", hint: "低亮环境" },
    { value: "system", label: "跟随系统", icon: "check-circle", hint: "使用系统偏好" }
  ];

  let cacheCleared = $state(false);
  let cacheLabel = $derived(cacheCleared ? "本次导出预览缓存已在界面中标记清空" : settings.localCacheLabel);

  function clearPreviewCache() {
    cacheCleared = true;
  }
</script>

<section class="settings-page" aria-labelledby="settings-title">
  <div class="page-heading">
    <div>
      <p class="eyebrow">软件设置</p>
      <h1 id="settings-title">桌面应用偏好</h1>
      <p>仅调整本机界面显示和预览状态，不发送设备控制命令，也不修改机器参数。</p>
    </div>
    <span class="read-only-note">软件偏好</span>
  </div>

  <div class="settings-layout">
    <section class="settings-panel surface" aria-label="外观设置">
      <div class="panel-heading">
        <div>
          <p class="eyebrow">外观</p>
          <h2>主题模式</h2>
        </div>
        <span>{themeMode === "system" ? "跟随系统" : themeMode === "dark" ? "深色" : "浅色"}</span>
      </div>

      <div class="theme-grid" role="group" aria-label="选择桌面应用主题">
        {#each themeOptions as option}
          <button
            class="theme-button focus-ring"
            class:active={themeMode === option.value}
            type="button"
            aria-pressed={themeMode === option.value}
            onclick={() => onThemeChange(option.value)}
          >
            <IconLabel icon={option.icon} label={option.label} />
            <span>{option.hint}</span>
          </button>
        {/each}
      </div>
    </section>

    <section class="settings-panel soft-surface" aria-label="显示单位">
      <div class="panel-heading">
        <div>
          <p class="eyebrow">显示</p>
          <h2>单位和时间</h2>
        </div>
      </div>

      <dl class="settings-grid">
        <div>
          <dt>时间格式</dt>
          <dd>{settings.timeFormat === "24h" ? "24 小时制" : "12 小时制"}</dd>
        </div>
        <div>
          <dt>EtCO2 单位</dt>
          <dd>{settings.etco2Unit}</dd>
        </div>
        <div>
          <dt>潮气量单位</dt>
          <dd>{settings.tidalVolumeUnit}</dd>
        </div>
      </dl>
    </section>

    <section class="settings-panel surface cache-panel" aria-label="本机缓存">
      <div class="panel-heading">
        <div>
          <p class="eyebrow">本机</p>
          <h2>预览缓存</h2>
        </div>
        <span class={`status-pill ${cacheCleared ? "status-ok" : "status-info"}`}>
          {cacheCleared ? "已标记" : "仅本地"}
        </span>
      </div>

      <p>{cacheLabel}</p>
      <button
        class="text-button focus-ring"
        type="button"
        disabled={cacheCleared}
        onclick={clearPreviewCache}
      >
        <IconLabel icon={cacheCleared ? "check-circle" : "refresh"} label={cacheCleared ? "本次缓存已标记清空" : "清除预览缓存（本地状态）"} />
      </button>
      <small>按钮只更新当前界面的缓存状态提示，不删除文件或访问文件系统。</small>
    </section>
  </div>
</section>

<style>
  .settings-page {
    display: grid;
    gap: 0.9rem;
  }

  .page-heading,
  .panel-heading {
    display: flex;
    align-items: start;
    justify-content: space-between;
    gap: 1rem;
  }

  .eyebrow,
  .page-heading h1,
  .page-heading p,
  .panel-heading h2,
  .cache-panel p {
    margin: 0;
  }

  .eyebrow {
    color: var(--accent-strong);
    font-size: 0.78rem;
    font-weight: 900;
  }

  .page-heading h1 {
    margin-top: 0.18rem;
    font-size: 1.42rem;
    font-weight: 950;
  }

  .page-heading p {
    max-width: 48rem;
    margin-top: 0.3rem;
    color: var(--app-muted);
    font-size: 0.92rem;
    line-height: 1.5;
  }

  .read-only-note {
    flex: 0 0 auto;
    border: 1px solid var(--app-border);
    border-radius: 999px;
    padding: 0.34rem 0.62rem;
    background: var(--surface);
    color: var(--app-muted);
    font-size: 0.78rem;
    font-weight: 850;
  }

  .settings-layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(18rem, 0.45fr);
    gap: 0.9rem;
    align-items: start;
  }

  .settings-panel {
    display: grid;
    gap: 0.75rem;
    border-radius: 0.55rem;
    padding: 0.9rem;
  }

  .cache-panel {
    grid-column: 1 / -1;
  }

  .panel-heading h2 {
    margin-top: 0.16rem;
    font-size: 1rem;
    font-weight: 920;
  }

  .panel-heading > span:not(.status-pill) {
    align-self: center;
    color: var(--app-muted);
    font-size: 0.78rem;
    font-weight: 850;
  }

  .theme-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 0.55rem;
  }

  .theme-button {
    display: grid;
    min-height: 4.5rem;
    align-content: center;
    gap: 0.28rem;
    border: 1px solid var(--app-border);
    border-radius: 0.45rem;
    padding: 0.72rem;
    background: var(--surface);
    color: var(--app-ink);
    text-align: left;
    font-weight: 850;
  }

  .theme-button span:last-child {
    color: var(--app-muted);
    font-size: 0.74rem;
    font-weight: 760;
  }

  .theme-button.active {
    border-color: var(--accent);
    background: var(--accent-soft);
    color: var(--accent-strong);
    box-shadow: inset 0 0 0 1px var(--accent);
  }

  .settings-grid {
    display: grid;
    gap: 0.55rem;
    margin: 0;
  }

  .settings-grid div {
    display: grid;
    grid-template-columns: 8rem minmax(0, 1fr);
    align-items: center;
    gap: 0.75rem;
    border-radius: 0.45rem;
    padding: 0.7rem;
    background: var(--surface);
  }

  .settings-grid dt {
    color: var(--app-muted);
    font-size: 0.72rem;
    font-weight: 850;
  }

  .settings-grid dd {
    overflow: hidden;
    margin: 0;
    font-size: 0.92rem;
    font-weight: 900;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .cache-panel p {
    color: var(--app-ink);
    font-size: 0.92rem;
    font-weight: 820;
    line-height: 1.5;
  }

  .cache-panel button {
    justify-self: start;
  }

  .cache-panel button:disabled {
    cursor: not-allowed;
    opacity: 0.72;
  }

  .cache-panel small {
    color: var(--app-muted);
    font-size: 0.76rem;
    font-weight: 760;
  }

  @media (max-width: 1180px) {
    .settings-layout {
      grid-template-columns: 1fr;
    }
  }
</style>
