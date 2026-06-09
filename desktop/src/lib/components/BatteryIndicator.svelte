<script lang="ts">
  type Props = {
    percent: number;
  };

  let { percent }: Props = $props();
  let clamped = $derived(Math.min(100, Math.max(0, Math.round(percent))));
  let tone = $derived(clamped <= 20 ? "danger" : clamped <= 40 ? "warn" : "ok");
</script>

<div class="battery" role="img" aria-label={`电池电量 ${clamped}%`}>
  <div class="battery-case" data-tone={tone}>
    <div class="battery-fill" style={`width: ${clamped}%;`}></div>
  </div>
  <div class="battery-nub"></div>
  <span class="battery-text">{clamped}%</span>
</div>

<style>
  .battery {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    color: var(--app-ink);
    font-size: 0.8rem;
    font-weight: 800;
  }

  .battery-case {
    position: relative;
    width: 2.35rem;
    height: 1.14rem;
    overflow: hidden;
    border: 2px solid currentColor;
    border-radius: 0.2rem;
    background: var(--surface-3);
  }

  .battery-nub {
    width: 0.18rem;
    height: 0.52rem;
    border-radius: 0 0.16rem 0.16rem 0;
    background: currentColor;
  }

  .battery-fill {
    height: 100%;
    border-radius: 0.08rem;
    background: var(--ok);
  }

  .battery-case[data-tone="warn"] .battery-fill {
    background: var(--warn);
  }

  .battery-case[data-tone="danger"] .battery-fill {
    background: var(--danger);
  }

  .battery-text {
    min-width: 2.35rem;
    color: var(--app-muted);
    text-align: right;
  }
</style>
