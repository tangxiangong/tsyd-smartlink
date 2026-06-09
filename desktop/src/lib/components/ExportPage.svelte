<script lang="ts">
  import { exportFormatLabel } from "$lib/format";
  import type { ExportFormat, ExportJob } from "$lib/types";
  import IconLabel from "./IconLabel.svelte";

  type Props = {
    job: ExportJob;
  };

  let { job }: Props = $props();

  const rangeOptions = ["今日", "近 7 天", "近 30 天", "全部预览"];
  const formatOptions: ExportFormat[] = ["csv", "txt", "bundle"];

  const stateLabels = {
    idle: "待预览",
    preparing: "准备预览",
    running: "预览生成中",
    complete: "预览完成",
    failed: "预览失败",
    retrying: "重新预览"
  };

  const stateClasses = {
    idle: "status-muted",
    preparing: "status-info",
    running: "status-info",
    complete: "status-ok",
    failed: "status-danger",
    retrying: "status-warn"
  };

  let selectedRangeOverride = $state<string | null>(null);
  let selectedFormatOverride = $state<ExportFormat | null>(null);
  let previewGenerated = $state(false);

  let selectedRange = $derived(selectedRangeOverride ?? job.rangeLabel);
  let selectedFormatValue = $derived(selectedFormatOverride ?? job.format);
  let selectedFormatLabel = $derived(exportFormatLabel(selectedFormatValue));
  let progressValue = $derived(Math.max(0, Math.min(100, job.progress)));
  let displayProgressValue = $derived(previewGenerated ? 100 : progressValue);
  let displayCompletedBytes = $derived(previewGenerated ? job.totalBytes : job.completedBytes);
  let previewStateLabel = $derived(previewGenerated ? stateLabels.complete : stateLabels[job.state]);
  let previewStateClass = $derived(previewGenerated ? "status-ok" : stateClasses[job.state]);

  function generatePreview() {
    previewGenerated = true;
  }
</script>

<section class="export-page" aria-labelledby="export-title">
  <div class="page-heading">
    <div>
      <p class="eyebrow">导出中心 / 机器日志</p>
      <h1 id="export-title">机器日志导出预览</h1>
      <p>只读预览工作流，用于核对日志范围、格式、记录数量和生成进度；不会写入文件或修改设备。</p>
    </div>
    <span class="read-only-note">只读预览</span>
  </div>

  <section class="export-status surface" aria-label="导出预览状态">
    <div class="status-main">
      <span class={`status-pill ${previewStateClass}`}>{previewStateLabel}</span>
      <strong>{job.fileName}</strong>
      <span>{displayCompletedBytes} / {job.totalBytes}</span>
    </div>
    <div class="progress-block">
      <div class="progress-meta">
        <span>预览进度</span>
        <strong>{displayProgressValue}%</strong>
      </div>
      <div class="progress-track" aria-label="导出预览进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow={displayProgressValue} role="progressbar">
        <span style={`width: ${displayProgressValue}%`}></span>
      </div>
    </div>
  </section>

  <div class="export-layout">
    <section class="options-panel soft-surface" aria-label="导出预览选项">
      <div class="panel-heading">
        <div>
          <p class="eyebrow">范围</p>
          <h2>日志范围预览</h2>
        </div>
        <span>{selectedRange}</span>
      </div>

      <div class="choice-grid" role="group" aria-label="选择预览日志范围">
        {#each rangeOptions as range}
          <button
            class="choice-button focus-ring"
            class:active={selectedRange === range}
            type="button"
            aria-pressed={selectedRange === range}
            onclick={() => {
              selectedRangeOverride = range;
              previewGenerated = false;
            }}
          >
            {range}
          </button>
        {/each}
      </div>

      <div class="panel-heading format-heading">
        <div>
          <p class="eyebrow">格式</p>
          <h2>文件格式预览</h2>
        </div>
        <span>{selectedFormatLabel}</span>
      </div>

      <div class="format-grid" role="group" aria-label="选择导出预览格式">
        {#each formatOptions as format}
          <button
            class="format-button focus-ring"
            class:active={selectedFormatValue === format}
            type="button"
            aria-pressed={selectedFormatValue === format}
            onclick={() => {
              selectedFormatOverride = format;
              previewGenerated = false;
            }}
          >
            <strong>{exportFormatLabel(format)}</strong>
            <span>{format === "bundle" ? "日志包预览" : "表格文本预览"}</span>
          </button>
        {/each}
      </div>
    </section>

    <aside class="summary-panel surface" aria-label="导出预览摘要">
      <div class="panel-heading">
        <div>
          <p class="eyebrow">摘要</p>
          <h2>预览清单</h2>
        </div>
        <span class={`status-pill ${job.warningCount > 0 ? "status-warn" : "status-ok"}`}>
          {job.warningCount > 0 ? "含复核项" : "记录正常"}
        </span>
      </div>

      <dl class="summary-grid">
        <div>
          <dt>预览文件名</dt>
          <dd>{job.fileName}</dd>
        </div>
        <div>
          <dt>记录数量</dt>
          <dd>{job.recordCount.toLocaleString("zh-CN")}</dd>
        </div>
        <div>
          <dt>需复核记录</dt>
          <dd>{job.warningCount.toLocaleString("zh-CN")}</dd>
        </div>
        <div>
          <dt>格式</dt>
          <dd>{selectedFormatLabel}</dd>
        </div>
        <div>
          <dt>范围</dt>
          <dd>{selectedRange}</dd>
        </div>
        <div>
          <dt>数据量</dt>
          <dd>{displayCompletedBytes} / {job.totalBytes}</dd>
        </div>
      </dl>

      <button class="text-button primary-button focus-ring preview-button" type="button" onclick={generatePreview}>
        <IconLabel icon={previewGenerated ? "check-circle" : "download"} label={previewGenerated ? "预览已生成" : "生成导出预览"} />
      </button>

      <p class="mock-note">当前页面仅生成界面预览，不调用下载、文件系统或设备接口。</p>
    </aside>
  </div>
</section>

<style>
  .export-page {
    display: grid;
    gap: 0.9rem;
  }

  .page-heading,
  .export-status,
  .panel-heading,
  .progress-meta {
    display: flex;
    align-items: start;
    justify-content: space-between;
    gap: 1rem;
  }

  .eyebrow,
  .page-heading h1,
  .page-heading p,
  .panel-heading h2,
  .mock-note {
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
    max-width: 51rem;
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

  .export-status {
    align-items: center;
    border-radius: 0.55rem;
    padding: 0.95rem 1rem;
  }

  .status-main {
    display: grid;
    min-width: 0;
    gap: 0.28rem;
  }

  .status-main strong {
    overflow: hidden;
    font-size: 1.02rem;
    font-weight: 920;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .status-main span:last-child {
    color: var(--app-muted);
    font-size: 0.78rem;
    font-weight: 800;
  }

  .progress-block {
    display: grid;
    width: min(36vw, 26rem);
    min-width: 18rem;
    gap: 0.4rem;
  }

  .progress-meta {
    color: var(--app-muted);
    font-size: 0.75rem;
    font-weight: 850;
  }

  .progress-meta strong {
    color: var(--app-ink);
    font-variant-numeric: tabular-nums;
  }

  .progress-track {
    height: 0.58rem;
    overflow: hidden;
    border-radius: 999px;
    background: var(--surface-3);
  }

  .progress-track span {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: var(--accent);
  }

  .export-layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(21rem, 0.45fr);
    gap: 0.9rem;
    align-items: start;
  }

  .options-panel,
  .summary-panel {
    display: grid;
    border-radius: 0.55rem;
    padding: 0.9rem;
  }

  .options-panel {
    gap: 0.72rem;
  }

  .summary-panel {
    gap: 0.86rem;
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

  .format-heading {
    margin-top: 0.28rem;
  }

  .choice-grid,
  .format-grid {
    display: grid;
    gap: 0.55rem;
  }

  .choice-grid {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }

  .format-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .choice-button,
  .format-button {
    min-width: 0;
    border: 1px solid var(--app-border);
    border-radius: 0.45rem;
    background: var(--surface);
    color: var(--app-ink);
  }

  .choice-button {
    min-height: 2.42rem;
    padding: 0 0.75rem;
    font-size: 0.84rem;
    font-weight: 850;
  }

  .format-button {
    display: grid;
    min-height: 4.3rem;
    align-content: center;
    gap: 0.2rem;
    padding: 0.72rem;
    text-align: left;
  }

  .format-button strong {
    font-size: 0.94rem;
    font-weight: 920;
  }

  .format-button span {
    color: var(--app-muted);
    font-size: 0.74rem;
    font-weight: 780;
  }

  .choice-button.active,
  .format-button.active {
    border-color: var(--accent);
    background: var(--accent-soft);
    color: var(--accent-strong);
    box-shadow: inset 0 0 0 1px var(--accent);
  }

  .summary-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.55rem;
    margin: 0;
  }

  .summary-grid div {
    min-width: 0;
    border-radius: 0.45rem;
    padding: 0.68rem;
    background: var(--surface-2);
  }

  .summary-grid dt {
    color: var(--app-muted);
    font-size: 0.72rem;
    font-weight: 850;
  }

  .summary-grid dd {
    overflow: hidden;
    margin: 0.16rem 0 0;
    font-size: 0.9rem;
    font-variant-numeric: tabular-nums;
    font-weight: 900;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .preview-button {
    width: 100%;
    min-height: 2.6rem;
  }

  .mock-note {
    color: var(--app-muted);
    font-size: 0.78rem;
    font-weight: 760;
    line-height: 1.45;
  }

  @media (max-width: 1180px) {
    .export-layout {
      grid-template-columns: 1fr;
    }

    .progress-block {
      width: min(44vw, 24rem);
    }
  }
</style>
