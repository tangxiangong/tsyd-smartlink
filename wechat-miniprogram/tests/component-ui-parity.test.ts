import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(path, "utf8");

const cssRulesForClass = (source: string, className: string) =>
  [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors.split(",").some((selector) => selector.includes(`.${className}`)))
    .map(([, , declarations]) => declarations);

test("global chrome keeps page navigation and device switching without a second status row", () => {
  const chrome = read("miniprogram/components/app-chrome/app-chrome.tsx");
  const chromeCss = read("miniprogram/components/app-chrome/app-chrome.css");
  const appCss = read("miniprogram/app.css");

  for (const contract of [
    /通盛易达智联平台/,
    /device-tab-rail/,
    /snapshot\.sessions\.map/,
  ]) {
    assert.match(chrome, contract);
  }
  assert.match(appCss, /button\s*\{[^}]*min-width:\s*88rpx;[^}]*min-height:\s*88rpx;/s);
  assert.match(chrome, /<LogExportOverlay\s*\/>[\s\S]*<\/View>/);
  assert.doesNotMatch(chrome, /检查更新|选择主题|app-update/);
  assert.doesNotMatch(chrome, /aria-label="关于"|pages\/settings\/settings/);
  assert.doesNotMatch(chrome, /在线|告警|topbar-tools|topbar-status-group|chrome-status/);
  assert.doesNotMatch(chromeCss, /topbar-tools|topbar-status-group|chrome-status/);
  assert.match(chrome, /page === "overview" \?/);
  assert.match(chrome, /logs:\s*"日志"/);
  assert.doesNotMatch(chrome, /className="topbar-page"/);
  assert.match(chromeCss, /\.topbar-context\s*\{[^}]*position:\s*relative;[^}]*padding:\s*0;[^}]*justify-content:\s*center/s);
  assert.match(chromeCss, /\.topbar-back\s*\{[^}]*left:\s*0;[^}]*margin:\s*0;/s);
  assert.doesNotMatch(chromeCss, /\.topbar-page\s*\{/);
  assert.doesNotMatch(chrome, /<IconLabel/);
  assert.match(chrome, /device-tab-divider/);
  assert.match(chrome, /device-tab-name">\{label\}/);
  assert.match(chrome, /device-tab-index">\{index \+ 1\}/);
  assert.match(chrome, /device-tab-fault[\s\S]*device-tab-online[\s\S]*device-tab-offline/);
  assert.match(chromeCss, /\.device-tab-button\s*\{[^}]*width:\s*84rpx;[^}]*flex:\s*0 0 84rpx/s);
  assert.match(chrome, /const deviceRailContentWidth = 73 \+ snapshot\.sessions\.length \* 156/);
  assert.match(chrome, /const deviceRailViewportWidth = Math\.min\(layout\.windowWidth - 32, deviceRailContentWidth\)/);
  assert.match(chrome, /style=\{\{ width: `\$\{deviceRailViewportWidth\}px` \}\}/);
  assert.match(chrome, /style=\{\{ width: `\$\{deviceRailContentWidth\}px` \}\}/);
  assert.doesNotMatch(chromeCss, /width:\s*max-content/);
  assert.match(chromeCss, /\.device-tab-surface\s*\{[^}]*width:\s*72rpx;[^}]*height:\s*72rpx/s);
  assert.match(chromeCss, /\.device-tab-surface \.app-icon\s*\{[^}]*width:\s*60rpx;[^}]*height:\s*60rpx/s);
  assert.match(chromeCss, /\.device-tab-surface\s*\{[^}]*border:\s*1rpx solid var\(--base-300\);[^}]*background:\s*var\(--base-100\)/s);
  assert.match(chromeCss, /\.device-tab-divider\s*\{[^}]*width:\s*2rpx;[^}]*height:\s*60rpx/s);
  assert.match(chromeCss, /\.device-tab-rail\s*\{[^}]*position:\s*relative;[^}]*height:\s*84rpx;[^}]*margin:\s*0 auto env\(safe-area-inset-bottom\);[^}]*flex:\s*0 0 84rpx/s);
  assert.match(chromeCss, /\.device-tab-rail\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;[^}]*box-shadow:\s*none/s);
  assert.doesNotMatch(chromeCss, /\.device-tab-rail\s*\{[^}]*position:\s*fixed/s);
  assert.match(chromeCss, /\.app-content-with-rail \.screen-scroll\s*\{[^}]*padding-bottom:\s*0/s);
  assert.match(chromeCss, /\.app-content-with-rail \.screen-scroll-content\s*\{[^}]*padding-bottom:\s*92rpx/s);
});

test("all icon and text buttons keep one horizontal Skyline layout", () => {
  const iconLabel = read("miniprogram/components/icon-label/icon-label.tsx");
  const iconLabelCss = read("miniprogram/components/icon-label/icon-label.css");
  const appCss = read("miniprogram/app.css");
  const overviewCss = read("miniprogram/pages/overview/overview.css");
  const logsCss = read("miniprogram/workspace/logs/logs.css");
  const exportCss = read("miniprogram/components/log-export-overlay/log-export-overlay.css");
  const chromeCss = read("miniprogram/components/app-chrome/app-chrome.css");

  assert.match(iconLabel, /maxLines=\{1\}/);
  assert.match(iconLabel, /overflow="clip"/);
  assert.match(iconLabelCss, /\.icon-label\s*\{[^}]*flex-direction:\s*row;[^}]*flex-wrap:\s*nowrap;[^}]*align-items:\s*center;[^}]*justify-content:\s*center/s);
  assert.match(iconLabelCss, /\.icon-label-text\s*\{[^}]*word-break:\s*keep-all;[^}]*white-space:\s*nowrap/s);
  assert.match(appCss, /button\s*\{[^}]*flex-direction:\s*row;[^}]*flex-wrap:\s*nowrap/s);

  const allowedCompositeButtons = [
    "device-option-select",
    "filter-panel-toggle",
    "log-export-float is-minimized",
    "device-tab-button",
  ];
  for (const path of globSync("miniprogram/{pages,components}/**/*.tsx")) {
    const source = read(path);
    for (const match of source.matchAll(/<Button\b[\s\S]*?<\/Button>/g)) {
      const button = match[0];
      assert.doesNotMatch(button, /loading=\{/, `${path} must not use the native loading glyph beside text`);
      if (!button.includes("<AppIcon") || !button.includes("<Text")) continue;
      assert.ok(
        button.includes("<IconLabel") || allowedCompositeButtons.some((className) => button.includes(className)),
        `${path} has an unwrapped icon and text button`,
      );
    }
  }

  assert.match(overviewCss, /\.device-option-select\s*\{[^}]*flex-direction:\s*row;[^}]*flex-wrap:\s*nowrap/s);
  assert.match(logsCss, /\.filter-panel-toggle\s*\{[^}]*flex-direction:\s*row;[^}]*flex-wrap:\s*nowrap/s);
  assert.match(exportCss, /\.log-export-float\.is-minimized\s*\{[^}]*flex-direction:\s*row;[^}]*flex-wrap:\s*nowrap/s);
  assert.match(exportCss, /\.log-export-float-heading,[^{]*\.log-export-float-copy\s*\{[^}]*width:\s*0;[^}]*flex:\s*1 1 auto;[^}]*overflow:\s*hidden/s);
  assert.match(exportCss, /\.log-export-minimize\s*\{[^}]*width:\s*88rpx;[^}]*min-width:\s*88rpx;[^}]*max-width:\s*88rpx;[^}]*flex:\s*0 0 88rpx/s);
  assert.match(exportCss, /\.log-export-actions\s*\{[^}]*flex-wrap:\s*nowrap/s);
  assert.match(exportCss, /\.log-export-action\s*\{[^}]*width:\s*160rpx;[^}]*max-width:\s*160rpx;[^}]*flex:\s*0 0 160rpx/s);
  assert.match(exportCss, /\.log-export-spinner\s*\{[^}]*border-radius:\s*999rpx;[^}]*box-sizing:\s*border-box/s);
  assert.match(chromeCss, /\.device-tab-surface\s*\{[^}]*flex-direction:\s*row;[^}]*flex-wrap:\s*nowrap/s);
});

test("overview uses semantic signal and complete trust and pairing actions", () => {
  const source = read("miniprogram/pages/overview/overview.tsx");
  const css = read("miniprogram/pages/overview/overview.css");
  const controller = read("miniprogram/services/device-controller.ts");
  const trustedSection = source.match(
    /<View className="device-section trusted-section">([\s\S]*?)<View className="device-section active-section">/,
  )?.[1] ?? "";
  const activeSection = source.match(
    /<View className="device-section active-section">([\s\S]*?)<\/ScrollView>/,
  )?.[1] ?? "";

  assert.match(source, /<SignalIndicator/);
  assert.doesNotMatch(source, /dBm/);
  assert.match(source, /断开并忘记/);
  assert.match(source, /正在连接/);
  assert.match(source, /连接局域网设备/);
  assert.match(source, /设备别名/);
  assert.match(source, /设备 PIN/);
  assert.match(source, /信任此设备/);
  assert.match(source, /aria-checked=\{rememberTrust\}/);
  assert.match(source, /connectLanWifiDevice\([\s\S]*rememberTrust/);
  assert.match(source, /establishBluetoothSession\([\s\S]*rememberTrust/);
  assert.match(source, /startSoftApOnboarding\([\s\S]*rememberTrust/);
  assert.match(css, /\.trust-device-row/);
  assert.match(controller, /if \(handoff\.rememberTrust\) await rememberWifiDevice/);
  assert.match(source, /配对并连接/);
  assert.match(source, /settings-button" size="mini" aria-label="关于"/);
  assert.match(source, /about-modal/);
  assert.match(source, /AboutContactRow/);
  assert.match(source, /role="dialog" aria-modal="true" aria-label="关于通盛易达智联平台"/);
  assert.doesNotMatch(source, /makePhoneCall|copyAbout|about-contact-row" onClick/);
  assert.match(source, /className="add-button" size="mini"[\s\S]*className="settings-button" size="mini" aria-label="关于"/);
  assert.doesNotMatch(source, /about-modal-title|<Text className="about-modal-title">关于/);
  assert.match(source, /className="about-version">v\{version\}/);
  assert.match(source, /const version = __APP_VERSION__/);
  assert.doesNotMatch(source, /getAccountInfoSync|开发版/);
  assert.match(css, /\.overview-actions\s*\{[^}]*margin-left:\s*auto/s);
  assert.match(css, /\.about-modal\s*\{[^}]*position:\s*relative/s);
  assert.match(css, /\.about-backdrop\s*\{[^}]*justify-content:\s*center/s);
  assert.match(css, /\.about-modal-close\s*\{[^}]*position:\s*absolute;[^}]*right:\s*12rpx;[^}]*width:\s*88rpx/s);
  assert.match(css, /\.about-heading\s*\{[^}]*flex-direction:\s*column;[^}]*text-align:\s*center/s);
  assert.match(css, /\.about-contact-value\s*\{[^}]*text-align:\s*left/s);
  assert.doesNotMatch(source, /overview-empty-action/);
  assert.match(source, /className="overview-empty-title">尚未连接设备/);
  assert.doesNotMatch(source, /device-empty-title|device-empty-detail|暂未发现设备|请确认设备已开机/);
  assert.doesNotMatch(css, /word-break:\s*(?:break-all|anywhere)/);
  assert.match(source, /<ConnectionBody layoutKey=/);
  assert.doesNotMatch(css, /height:\s*62vh/);
  assert.match(source, /const bleScanning = snapshot\.connectionState === "discovering"/);
  // Scanning uses aria-disabled to preserve the neutral busy-state background; handlers
  // prevent duplicate scans while native disabled remains tied to busy state.
  for (const state of ["bleScanning", "softApScanning"]) {
    const button = [...source.matchAll(/<Button\b[\s\S]*?<\/Button>/g)]
      .find(([markup]) => markup.includes(`scan-button \${${state} ? "is-scanning" : ""}`))?.[0] ?? "";
    assert.notEqual(button, "", `${state} scan button must exist`);
    assert.match(button, /disabled=\{busy\}/);
    assert.match(button, new RegExp(`aria-disabled=\\{${state}\\}`));
    assert.match(button, new RegExp(`label=\\{${state} \\? "扫描中" : "扫描"\\}`));
    assert.match(button, /tone="content"/);
  }
  assert.match(source, /async function scan\(\): Promise<void>\s*\{\s*if \(busy \|\| snapshot\.connectionState === "discovering"\) return;/);
  const lanSection = source.slice(source.indexOf('<View className="lan-device-section'), source.indexOf('<View className="connection-divider'));
  assert.match(lanSection, /className="unavailable-label">暂不可用/);
  assert.doesNotMatch(lanSection, /<Button\b/);
  assert.doesNotMatch(lanSection, /onClick=.*scanLan/);
  assert.match(source, /if \(lanDiscoveryUnavailable\) return;/);
  assert.match(source, /async function scanSoftAp\(\): Promise<void>\s*\{\s*if \(busy \|\| softApScanning\) return;/);
  assert.doesNotMatch(source, /正在扫描附近设备/);
  assert.match(css, /\.device-empty\s*\{[^}]*border:\s*1rpx dashed var\(--base-300\)/s);

  // The trusted-device card mirrors the desktop card's content and state cues.
  // Keep these assertions scoped to the trusted section so similarly named
  // session-card elements cannot accidentally satisfy the contract.
  assert.notEqual(trustedSection, "");
  assert.match(trustedSection, /trustedDevice\.alias \|\| presentation\.displayName/);
  assert.match(trustedSection, /device\.alias \|\| presentation\.displayName/);
  assert.match(trustedSection, /trustedDevice\.advertisedName/);
  assert.match(trustedSection, /device\.productNumber \?\? device\.advertisedName/);
  assert.match(trustedSection, /上次连接 \{formatLastConnected\(trustedDevice\.lastConnectedAt\)\}/);
  assert.match(trustedSection, /上次连接 \{formatLastConnected\(device\.lastConnectedAt\)\}/);
  assert.match(trustedSection, /<SignalIndicator rssi=\{scannedDevice\.rssi\}/);
  assert.doesNotMatch(trustedSection, /loading=\{/);
  assert.match(trustedSection, /<IconLabel icon="refresh" label="连接中…" tone="content" iconClassName="inline-spinner" \/>/);
  assert.match(trustedSection, /className="trusted-connect is-ready has-arrow"[\s\S]*?<IconLabel icon="arrow" label="打开" tone="content" iconPosition="end"/);

  const footerRules = cssRulesForClass(css, "trusted-card-footer");
  assert.ok(footerRules.length > 0, "trusted-card-footer must have an explicit layout rule");
  for (const declarations of footerRules) {
    assert.doesNotMatch(declarations, /flex-direction:\s*column/);
    assert.doesNotMatch(declarations, /align-items:\s*stretch/);
  }

  const actionRules = [
    ...cssRulesForClass(css, "trusted-actions"),
    ...cssRulesForClass(css, "trusted-connect"),
  ];
  assert.ok(actionRules.length > 0, "trusted actions must have explicit sizing rules");
  for (const declarations of actionRules) {
    assert.doesNotMatch(declarations, /width:\s*100%/);
    assert.doesNotMatch(declarations, /flex:\s*1(?:\s|;|$)/);
  }

  for (const declarations of cssRulesForClass(css, "trusted-last-seen-text")) {
    assert.doesNotMatch(declarations, /overflow:\s*hidden/);
    assert.doesNotMatch(declarations, /text-overflow:\s*ellipsis/);
    assert.doesNotMatch(declarations, /white-space:\s*nowrap/);
  }
  assert.match(css, /\.trusted-last-seen-text\s*\{[^}]*white-space:\s*normal/s);

  // Skyline does not stretch intrinsic-width View children consistently, so
  // scan results declare their sheet width and badge wrapping explicitly.
  assert.match(css, /\.device-options\s*\{[^}]*width:\s*100%;[^}]*align-items:\s*stretch/s);
  assert.match(css, /\.device-option\s*\{[^}]*width:\s*100%/s);
  assert.match(css, /\.device-option-select\s*\{[^}]*width:\s*0;[^}]*flex:\s*1/s);
  assert.match(css, /\.device-option-badges \.badge\s*\{[^}]*white-space:\s*nowrap/s);
  assert.match(css, /\.scan-button\.is-scanning[^{]*\{[^}]*opacity:\s*1 !important;[^}]*background-image:\s*none !important;[^}]*background:\s*var\(--button-surface, #e9e9ee\) !important;[^}]*color:\s*var\(--base-content\) !important/s);

  // Keep a full 88rpx touch target while the visible button layers stay close
  // to desktop sizing instead of filling half of a mobile card.
  assert.doesNotMatch(source, /overview-action-visual|add-button-visual|settings-button-visual/);
  assert.doesNotMatch(source, /trusted-forget-visual|trusted-connect-visual|trusted-connect-spinner/);
  for (const button of source.matchAll(/<Button\b[\s\S]*?<\/Button>/g)) {
    assert.doesNotMatch(button[0], /loading=\{/);
  }
  assert.match(source, /<IconLabel icon="refresh" label="连接中…" tone="content" iconClassName="inline-spinner" \/>/);
  assert.match(source, /device-option-forget-visual/);
  assert.match(css, /\.add-button\s*\{[^}]*width:\s*152rpx;[^}]*height:\s*72rpx/s);
  assert.match(css, /\.settings-button\s*\{[^}]*width:\s*72rpx;[^}]*height:\s*72rpx/s);
  assert.match(css, /\.trusted-forget\s*\{[^}]*width:\s*64rpx;[^}]*height:\s*64rpx/s);
  assert.match(css, /\.trusted-connect\s*\{[^}]*width:\s*136rpx;[^}]*height:\s*64rpx/s);
  assert.match(css, /\.device-option-forget-visual\s*\{[^}]*width:\s*64rpx;[^}]*height:\s*64rpx/s);
  assert.match(css, /\.trusted-refresh\s*\{[^}]*right:\s*0;[^}]*width:\s*160rpx/s);
  assert.match(trustedSection, /aria-disabled=\{wifiScanning \|\| snapshot\.connectionState === "discovering"\}/);
  assert.match(trustedSection, /iconClassName=\{wifiScanning \? "inline-spinner" : ""\}/);
  assert.match(source, /<AppIcon name="refresh" tone="content" className="inline-spinner session-action-spinner" \/>/);
  assert.doesNotMatch(css, /\.inline-spinner\s*\{[^}]*border:/s);
  assert.match(css, /\.trusted-card,\s*\.session-card\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*640rpx/s);

  // Current-session cards keep the desktop action skeleton: disconnect,
  // forget and open are compact icon controls beside the transport label.
  assert.notEqual(activeSection, "");
  assert.match(activeSection, /<AppIcon name="disconnect"/);
  assert.match(activeSection, /<AppIcon name="trash" tone="error"/);
  assert.match(activeSection, /<AppIcon name="arrow" tone="content"/);
  assert.doesNotMatch(activeSection, />\s*(?:断开|忘记|打开)\s*</);

  for (const declarations of cssRulesForClass(css, "session-footer")) {
    assert.doesNotMatch(declarations, /flex-direction:\s*column/);
    assert.doesNotMatch(declarations, /align-items:\s*stretch/);
  }
  for (const declarations of [
    ...cssRulesForClass(css, "session-actions"),
    ...cssRulesForClass(css, "session-action"),
  ]) {
    assert.doesNotMatch(declarations, /width:\s*100%/);
    assert.doesNotMatch(declarations, /flex:\s*1(?:\s|;|$)/);
  }
});

test("device workspace exposes desktop tabs, alarms, auxiliary readings and truthful empty values", () => {
  const source = read("miniprogram/workspace/device/device.tsx");
  const alarmSource = read("miniprogram/components/realtime-alarm-center/realtime-alarm-center.tsx");
  const workspaceSource = `${source}\n${alarmSource}\n${read("miniprogram/components/device-version-info/device-version-info.tsx")}`;
  const header = read("miniprogram/components/device-workspace-header/device-workspace-header.tsx");
  const headerCss = read("miniprogram/components/device-workspace-header/device-workspace-header.css");
  const css = read("miniprogram/workspace/device/device.css");
  const chart = read("miniprogram/components/metric-chart/metric-chart.tsx");

  for (const label of [
    "警告",
    "故障",
    "清除全部",
    "当前故障",
    "关键监护指标",
    "按压模式",
    "按压深度",
    "按压频率",
    "潮气量",
    "辅助监护传感器",
    "呼吸率",
    "实时接收",
    "监护曲线",
    "连接设备版本",
    "设备固件版本",
    "通信协议",
    "连接方式",
    "型号",
    "设备编号",
    "电池状态",
    "健康度",
    "电池信息",
    "循环次数",
    "当前容量",
    "满充容量",
    "设备暂未提供有效电量计数据。",
  ]) {
    assert.match(workspaceSource, new RegExp(label));
  }
  for (const label of ["监护", "设备", "日志"]) {
    assert.match(header, new RegExp(label));
  }
  assert.match(header, /aria-label=\{disconnecting \? "正在断开" : "断开"\}/);
  assert.doesNotMatch(header, /<Text>\{disconnecting \? "正在断开…" : "断开"\}<\/Text>/);
  assert.match(headerCss, /\.workspace-disconnect-visual\s*\{[^}]*background:\s*transparent/s);
  assert.match(headerCss, /\.battery\s*\{[^}]*color:\s*var\(--base-content\)/s);
  assert.match(headerCss, /\.battery-shell\s*\{[^}]*background:\s*var\(--base-300\)/s);
  assert.match(headerCss, /\.battery-reading\s*\{[^}]*color:\s*rgba\(18, 36, 38, 0\.6\)/s);
  assert.doesNotMatch(headerCss, /\.battery-charging \.battery-fill\s*\{[^}]*background-color:\s*var\(--primary\)/s);
  assert.match(header, /aria-selected=\{activeTab === tab\}/);
  assert.match(source, /modelName=\{CPR_MODEL_NAME\}/);
  assert.match(header, /disconnecting[\s\S]*workspace-inline-spinner/);
  assert.match(header, /percent === null \? "--" : `\$\{normalizedPercent\}%`/);
  assert.doesNotMatch(header, /设备电量 --|设备电量 \$\{normalizedPercent\}%/);
  assert.match(source, /设备报告运行故障，请检查对应硬件和连接；详细原因可在设备日志中查看。/);
  assert.match(source, /sample\?\.respirationRateBpm/);
  assert.doesNotMatch(source, /SensorReading value=\{null\} unit="次\/分"/);
  assert.match(source, /<Text className="battery-health-unit">%<\/Text>/);
  assert.match(source, /remaining === null \? "--"/);
  assert.match(chart, /暂无有效读数/);
  assert.match(chart, /lineColor/);
  assert.match(chart, /bezierCurveTo/);
  assert.doesNotMatch(source, /连接已建立，但当前版本暂不支持|unsupported-workspace-action|unsupported-workspace-icon/);
  assert.match(css, /\.metric-list\s*\{[^}]*display:\s*flex;[^}]*flex-wrap:\s*wrap;[^}]*align-items:\s*stretch;[^}]*gap:\s*10rpx/s);
  assert.match(css, /\.metric-card\s*\{[^}]*min-width:\s*160rpx;[^}]*flex:\s*1 1 160rpx;[^}]*min-height:\s*142rpx/s);
  assert.doesNotMatch(css, /@media \(max-width:\s*340px\)\s*\{[^}]*\.metric-card/s);
  assert.match(css, /\.version-item\s*\{[^}]*width:\s*50%;[^}]*flex:\s*0 0 50%/s);
  assert.match(css, /\.compact-window \.version-item\s*\{[^}]*width:\s*100%/s);
  assert.match(read("miniprogram/components/app-chrome/app-chrome.tsx"), /layout\.windowWidth <= 340 \? "compact-window"/);
  assert.match(css, /\.battery-page-header\s*\{[^}]*flex-wrap:\s*nowrap;[^}]*justify-content:\s*space-between/s);
  assert.match(workspaceSource, /className="version-panel-heading"/);
  assert.match(css, /\.version-panel-heading\s*\{[^}]*gap:\s*22rpx/s);
  assert.match(css, /\.battery-page-heading\s*\{[^}]*flex:\s*1 1 auto;[^}]*overflow:\s*hidden/s);
  assert.match(css, /\.battery-page-heading\s*\{[^}]*gap:\s*22rpx/s);
  assert.match(css, /\.battery-page-title\s*\{[^}]*white-space:\s*nowrap/s);
  assert.match(source, /aria-label=\{loading \? "正在读取电池状态" : "刷新电池状态"\}/);
  assert.doesNotMatch(source, /<Text>\{loading \? "读取中…" : "刷新"\}<\/Text>/);
  assert.match(css, /\.battery-refresh-button\s*\{[^}]*width:\s*88rpx;[^}]*min-height:\s*88rpx;[^}]*margin-left:\s*auto/s);
  assert.match(css, /\.battery-refresh-visual\s*\{[^}]*width:\s*64rpx;[^}]*height:\s*64rpx/s);
  assert.match(workspaceSource, /className="alarm-floating-spacer"/);
  assert.match(alarmSource, /className="alarm-history-row-heading"/);
  assert.match(css, /\.alarm-floating-spacer\s*\{[^}]*height:\s*112rpx;[^}]*flex:\s*0 0 112rpx/s);
  assert.match(css, /\.alarm-history-row\s*\{[^}]*flex-direction:\s*column/s);
  assert.match(css, /\.alarm-clear-all\s*\{[^}]*margin-left:\s*auto/s);
  assert.match(css, /\.alarm-summary-button\s*\{[^}]*position:\s*absolute;[^}]*right:\s*0;[^}]*bottom:\s*0;[^}]*width:\s*236rpx;[^}]*height:\s*88rpx/s);
});

test("logs render only desktop list fields and keep filters and storage meaning visible", () => {
  const source = read("miniprogram/workspace/logs/logs.tsx");
  const css = read("miniprogram/workspace/logs/logs.css");
  const storage = read("miniprogram/components/log-storage-bar/log-storage-bar.tsx");
  const storageCss = read("miniprogram/components/log-storage-bar/log-storage-bar.css");
  const refresh = read("miniprogram/components/log-refresh-button/log-refresh-button.tsx");
  const refreshCss = read("miniprogram/components/log-refresh-button/log-refresh-button.css");
  const diagnostics = read("miniprogram/transports/log-protocol-diagnostics.ts");
  const chrome = read("miniprogram/components/app-chrome/app-chrome.tsx");
  const device = read("miniprogram/workspace/device/device.tsx");

  assert.match(source, /日志筛选/);
  assert.match(source, /refreshDeviceLogs/);
  assert.match(source, /profile\?\.profileId === 3\) void refreshLogStorage\(profile\)/);
  assert.match(source, /historyFilters = useMemo<HistoryFilters>\(\(\) => profileId === 3\s*\? \{ query: "", startDate: "", endDate: "", level: "all" \}/);
  assert.match(source, /remotePageItems\.map/);
  assert.match(source, /queryHistoryAndReturnToList\(item\)/);
  assert.match(source, /disabled=\{exportLocked\}\s*value=\{query\}/);
  assert.match(source, /<LogRefreshButton/);
  assert.match(storage, /<LogRefreshButton/);
  assert.match(refresh, /label={loading \? "刷新中" : "刷新"}/);
  assert.match(source, /共 \$\{historyTotalRecordCount\} 条/);
  assert.match(source, /const \[filtersOpen, setFiltersOpen\] = useState\(false\)/);
  assert.match(source, /aria-expanded=\{filtersOpen\}/);
  assert.match(source, /\{filtersOpen && \(/);
  assert.match(source, /清除筛选/);
  assert.match(source, /<DeviceWorkspaceHeader[\s\S]*activeTab="logs"/);
  assert.match(source, /onSelectTab=\{selectWorkspaceTab\}/);
  assert.match(source, /\/workspace\/device\/device\?tab=\$\{tab\}/);
  assert.match(source, /className="logs-section-heading"><Text>日志<\/Text>/);
  assert.doesNotMatch(source, /logs-device-context|logs-device-open/);
  assert.match(device, /<DeviceWorkspaceHeader/);
  assert.match(device, /useWorkspaceTab\(\)/);
  assert.match(read("miniprogram/services/use-workspace-tab.ts"), /params.tab === "device" \? "device" : "monitor"/);
  assert.match(chrome, /logs:\s*"日志"/);
  assert.doesNotMatch(chrome, /page === "logs" && activeSessionId/);
  assert.match(source, /todayIsoDate\(\)/);
  assert.doesNotMatch(source, /2026-01-01/);
  assert.doesNotMatch(source, /log\.date|log\.integrity|已校验/);
  assert.match(storage, />占用构成<\/Text>/);
  assert.match(storage, /storage-free-value/);
  assert.doesNotMatch(storage, /<Text[^>]*>[^<]*(?:总占用|剩余可用|水位|超过水位|已用空间构成)/);
  assert.doesNotMatch(storage, /点击下方模块查看容量与条数/);
  assert.doesNotMatch(storage, /`读取失败：\$\{error\}`/);
  assert.match(css, /\.filter-panel-title text\s*\{[^}]*word-break:\s*keep-all;[^}]*white-space:\s*nowrap/s);
  assert.match(source, /aria-label="清除筛选"/);
  assert.doesNotMatch(source, /<Text>清除筛选<\/Text>/);
  assert.match(css, /\.clear-button\s*\{[^}]*width:\s*88rpx;[^}]*height:\s*88rpx;[^}]*flex:\s*0 0 auto;[^}]*background:\s*transparent/s);
  assert.match(css, /\.clear-button-visual\s*\{[^}]*height:\s*56rpx/s);
  assert.match(css, /\.log-list-toolbar\s*\{[^}]*padding:\s*8rpx 22rpx/s);
  assert.match(css, /\.export-button\s*\{[^}]*width:\s*144rpx;[^}]*max-width:\s*144rpx;[^}]*flex:\s*0 0 auto/s);
  assert.match(css, /\.log-pagination\s*\{[^}]*flex-wrap:\s*nowrap/s);
  assert.match(css, /\.log-page-buttons\s*\{[^}]*flex:\s*0 0 auto;[^}]*flex-wrap:\s*nowrap/s);
  assert.match(css, /\.page-button\s*\{[^}]*width:\s*64rpx;[^}]*max-width:\s*64rpx;[^}]*height:\s*64rpx/s);
  assert.match(storageCss, /\.storage-legend\s*\{[^}]*flex-wrap:\s*wrap/s);
  assert.match(storageCss, /\.storage-legend\s*\{[^}]*gap:\s*14rpx 28rpx/s);
  assert.match(storageCss, /\.storage-legend-item text\s*\{[^}]*word-break:\s*keep-all;[^}]*white-space:\s*nowrap/s);
  assert.match(refreshCss, /\.log-refresh-button\s*\{[^}]*width:\s*144rpx;[^}]*height:\s*88rpx;[^}]*background:\s*transparent/s);
  assert.match(refreshCss, /\.log-refresh-visual\s*\{[^}]*width:\s*144rpx;[^}]*height:\s*56rpx;[^}]*border:\s*1rpx solid var\(--base-300\);[^}]*background:\s*var\(--base-100\)/s);
  assert.match(refreshCss, /\.log-refresh-label\s*\{[^}]*flex:\s*0 0 auto;[^}]*overflow:\s*visible;[^}]*white-space:\s*nowrap/s);
  assert.match(refresh, /iconClassName=\{loading \? "log-refresh-icon is-spinning" : "log-refresh-icon"\}/);
  assert.match(refresh, /labelClassName="log-refresh-label"/);
  assert.doesNotMatch(storageCss, /\.storage-refresh/);
  assert.doesNotMatch(diagnostics, /payload=\$\{hexBytes/);
  assert.match(diagnostics, /sample_count=\$\{sample\.count\}/);
  assert.match(source, /<AppIcon name="refresh" tone="primary" className="query-state-spinner" \/>/);
  assert.doesNotMatch(css, /\.query-state-spinner\s*\{[^}]*border:/s);
});

test("fixed overlays leave room for the persistent device rail", () => {
  const exportCss = read("miniprogram/components/log-export-overlay/log-export-overlay.css");
  const deviceCss = read("miniprogram/workspace/device/device.css");
  const alarmCss = read("miniprogram/components/realtime-alarm-center/realtime-alarm-center.css");
  assert.match(alarmCss, /bottom:\s*calc\(68PX/);
  assert.match(exportCss, /\.log-export-float\.with-device-rail\s*\{[^}]*bottom:\s*calc\(68PX/s);
  assert.match(exportCss, /\.log-export-float\s*\{[^}]*width:\s*620rpx;[^}]*max-width:\s*calc\(100vw - 48rpx\)/s);
  assert.match(exportCss, /\.log-export-float\.is-minimized\s*\{[^}]*width:\s*430rpx;[^}]*max-width:\s*calc\(100vw - 48rpx\)/s);
  assert.doesNotMatch(exportCss, /width:\s*min\(/);
  assert.match(deviceCss, /\.alarm-floating-shell\s*\{[^}]*bottom:\s*calc\(68PX/s);
  assert.match(deviceCss, /\.alarm-toast-region\s*\{[^}]*top:\s*calc\(env\(safe-area-inset-top\) \+ 280rpx\)/s);
  assert.match(deviceCss, /\.has-session-notice \.alarm-toast-region\s*\{[^}]*368rpx/s);
});

test("disconnect failures keep the session available for retry", () => {
  const controller = read("miniprogram/services/device-controller.ts");
  const disconnectBody = controller.match(/export async function disconnectSession[\s\S]*?\n\}/)?.[0] ?? "";

  assert.doesNotMatch(disconnectBody, /finally/);
  assert.match(disconnectBody, /await disconnect(?:Ble|Wifi)Device[\s\S]*removeSession/);
});

test("Skyline-facing presentation does not depend on Grid and keeps visible text readable", () => {
  const cssFiles = globSync("miniprogram/{pages,components}/**/*.css");
  const gridFiles: string[] = [];
  const tinyText: string[] = [];

  for (const path of cssFiles) {
    const source = read(path);
    const visibleTextSource = source
      .replace(/\.battery-state-mark\s*\{[^}]*\}/s, "")
      .replace(/\.sensor-icon\s*\{[^}]*\}/s, "");
    if (/display:\s*grid|grid-template/.test(source)) gridFiles.push(path);
    if (/font-size:\s*(?:1[0-9]|2[0-3])rpx/.test(visibleTextSource)) tinyText.push(path);
  }

  assert.deepEqual(gridFiles, []);
  assert.deepEqual(tinyText, []);
});
