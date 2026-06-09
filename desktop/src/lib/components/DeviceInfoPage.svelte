<script lang="ts">
  import type { ConnectionState, DeviceState } from "$lib/types";
  import BatteryIndicator from "./BatteryIndicator.svelte";
  import IconLabel from "./IconLabel.svelte";

  type Props = {
    device: DeviceState;
  };

  let { device }: Props = $props();

  const stateLabels: Record<ConnectionState, string> = {
    disconnected: "未连接",
    discovering: "发现设备中",
    connecting: "连接中",
    connected: "已连接",
    failed: "连接失败"
  };

  const stateClasses: Record<ConnectionState, string> = {
    disconnected: "status-muted",
    discovering: "status-info",
    connecting: "status-info",
    connected: "status-ok",
    failed: "status-danger"
  };

  let connectionKindLabel = $derived(
    device.connectionKind === "wifi" ? "WiFi" : device.connectionKind === "bluetooth" ? "蓝牙" : "未选择"
  );
  let connected = $derived(device.connectionState === "connected");
  let deviceName = $derived(connected ? device.name : "等待选择设备");
  let serialLabel = $derived(connected ? device.serial : "未连接");
  let identityLine = $derived(connected ? `${device.model} · ${device.serial}` : `${device.model} · 等待连接`);
  let wifiStatus = $derived(connected && device.connectionKind === "wifi" ? device.wifiLabel : "待连接设备同步");
  let bluetoothStatus = $derived(connected && device.connectionKind === "bluetooth" ? device.bluetoothLabel : "待连接设备同步");
  let storageStatus = $derived(device.connectionState === "connected" ? "日志存储可读取（模拟状态）" : "等待连接状态同步");
  let co2Status = $derived(device.connectionState === "connected" ? "EtCO2 最近数据有效（模拟）" : "未同步");
</script>

<section class="device-info-page" aria-labelledby="device-title">
  <div class="page-heading">
    <div>
      <p class="eyebrow">设备信息</p>
      <h1 id="device-title">TSYD CPR 设备只读状态</h1>
      <p>展示当前选择设备的身份、连接摘要和存储状态；本页不提供任何设备控制操作。</p>
    </div>
    <span class="read-only-note">只读信息</span>
  </div>

  <section class="identity-panel surface" aria-label="设备身份">
    <div class="device-mark">
      <IconLabel icon={device.connectionKind === "bluetooth" ? "bluetooth" : "wifi"} label={connectionKindLabel} size={20} />
    </div>
    <div class="identity-main">
      <span class={`status-pill ${stateClasses[device.connectionState]}`}>{stateLabels[device.connectionState]}</span>
      <h2>{deviceName}</h2>
      <p>{identityLine}</p>
    </div>
    <BatteryIndicator percent={device.batteryPercent} />
  </section>

  <div class="info-layout">
    <section class="info-panel surface" aria-label="设备基础信息">
      <div class="panel-heading">
        <div>
          <p class="eyebrow">身份</p>
          <h2>设备档案</h2>
        </div>
      </div>

      <dl class="info-grid">
        <div>
          <dt>设备名称</dt>
          <dd>{deviceName}</dd>
        </div>
        <div>
          <dt>序列号</dt>
          <dd>{serialLabel}</dd>
        </div>
        <div>
          <dt>型号</dt>
          <dd>{device.model}</dd>
        </div>
        <div>
          <dt>固件版本</dt>
          <dd>{device.firmware}</dd>
        </div>
        <div>
          <dt>最近同步</dt>
          <dd>{device.lastSync || "--:--:--"}</dd>
        </div>
        <div>
          <dt>电池</dt>
          <dd>{device.batteryPercent}%</dd>
        </div>
      </dl>
    </section>

    <section class="info-panel soft-surface" aria-label="连接状态">
      <div class="panel-heading">
        <div>
          <p class="eyebrow">连接</p>
          <h2>通信摘要</h2>
        </div>
        <span class={`status-pill ${stateClasses[device.connectionState]}`}>{stateLabels[device.connectionState]}</span>
      </div>

      <dl class="status-list">
        <div>
          <dt>连接类型</dt>
          <dd>{connectionKindLabel}</dd>
        </div>
        <div>
          <dt>WiFi</dt>
          <dd>{wifiStatus}</dd>
        </div>
        <div>
          <dt>蓝牙</dt>
          <dd>{bluetoothStatus}</dd>
        </div>
        <div>
          <dt>CO2 状态</dt>
          <dd>{co2Status}</dd>
        </div>
        <div>
          <dt>日志存储</dt>
          <dd>{storageStatus}</dd>
        </div>
      </dl>
    </section>
  </div>
</section>

<style>
  .device-info-page {
    display: grid;
    gap: 0.9rem;
  }

  .page-heading,
  .identity-panel,
  .panel-heading {
    display: flex;
    align-items: start;
    justify-content: space-between;
    gap: 1rem;
  }

  .eyebrow,
  .page-heading h1,
  .page-heading p,
  .identity-main h2,
  .identity-main p,
  .panel-heading h2 {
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
    max-width: 49rem;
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

  .identity-panel {
    align-items: center;
    border-radius: 0.55rem;
    padding: 1rem;
  }

  .device-mark {
    display: grid;
    min-width: 8.8rem;
    min-height: 4rem;
    place-items: center;
    border-radius: 0.48rem;
    background: var(--accent-soft);
    color: var(--accent-strong);
    font-weight: 900;
  }

  .identity-main {
    display: grid;
    min-width: 0;
    flex: 1;
    gap: 0.28rem;
  }

  .identity-main h2 {
    overflow: hidden;
    font-size: 1.2rem;
    font-weight: 950;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .identity-main p {
    color: var(--app-muted);
    font-size: 0.84rem;
    font-weight: 800;
  }

  .info-layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(22rem, 0.44fr);
    gap: 0.9rem;
    align-items: start;
  }

  .info-panel {
    display: grid;
    gap: 0.75rem;
    border-radius: 0.55rem;
    padding: 0.9rem;
  }

  .panel-heading h2 {
    margin-top: 0.16rem;
    font-size: 1rem;
    font-weight: 920;
  }

  .info-grid,
  .status-list {
    display: grid;
    gap: 0.55rem;
    margin: 0;
  }

  .info-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .status-list {
    grid-template-columns: 1fr;
  }

  .info-grid div,
  .status-list div {
    min-width: 0;
    border-radius: 0.45rem;
    padding: 0.7rem;
    background: var(--surface-2);
  }

  .status-list div {
    display: grid;
    grid-template-columns: 7rem minmax(0, 1fr);
    align-items: center;
    gap: 0.75rem;
  }

  .info-grid dt,
  .status-list dt {
    color: var(--app-muted);
    font-size: 0.72rem;
    font-weight: 850;
  }

  .info-grid dd,
  .status-list dd {
    overflow: hidden;
    margin: 0.16rem 0 0;
    font-size: 0.91rem;
    font-variant-numeric: tabular-nums;
    font-weight: 900;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .status-list dd {
    margin: 0;
  }

  @media (max-width: 1180px) {
    .info-layout {
      grid-template-columns: 1fr;
    }
  }
</style>
