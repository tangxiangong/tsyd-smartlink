import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { decodeStoredLogPayload } from "../miniprogram/protocol/cpr-protocol";
import {
  SUPPORTED_INFUSION_STORED_LOG_CODES,
  infusionStoredLogEventName,
  infusionStoredLogModuleLabel,
} from "../miniprogram/protocol/infusion-protocol";
import { historyRecordMatchesFilters, loadDeviceHistoryPage } from "../miniprogram/services/history-page";
import { historicalLogToMachineLog } from "../miniprogram/state/app-store";

test("Profile 2 stored action and alarm records use the infusion catalog", () => {
  const date = 20260901;
  const action = decodeStoredLogPayload(
    [0x10, 0x0e, 0, 0, 0, 1, 0x05, 0x01, 0, 0, 0, 0],
    date,
    7,
    2,
  );
  assert.equal(action.profileId, 2);
  assert.equal(action.module, "输液操作");
  assert.equal(action.eventName, "开始输注");
  assert.equal(action.summary, "滴数模式");
  assert.equal(historicalLogToMachineLog(action).time, "01:00:00");

  const alarm = decodeStoredLogPayload(
    [0x4e, 0x27, 0, 0, 2, 2, 0x10, 0x02, 0, 0, 0, 0],
    date,
    8,
    2,
  );
  assert.equal(alarm.module, "输液报警");
  assert.equal(alarm.eventName, "下压力传感器故障");
  assert.equal(alarm.summary, "下游压力采样或标定状态异常");
  assert.equal(historicalLogToMachineLog(alarm).time, "02:47:42");
  assert.throws(() => decodeStoredLogPayload(
    [0, 0, 0, 0, 0, 1, 0x03, 0x01, 0, 0, 0, 0],
    date,
    9,
    2,
  ));
});

test("recovery and cancelled shutdown records retain their outcome and reason", () => {
  for (const [id, arg0, arg1, name, summary] of [
    [0x10, 3, 0, "报警暂停", "触发报警：下游阻塞"],
    [0x11, 3, 2, "自动恢复", "触发报警：下游阻塞，本次开机累计恢复 2 次"],
    [0x12, 3, 0, "取消恢复", "等待恢复超时"],
    [0x02, 2, 0, "关机", "日志保存失败，关机已取消"],
  ] as const) {
    const log = decodeStoredLogPayload([0, 0, 0, 0, 1, 1, id, 1, arg0, 0, arg1, 0], 20261201, 0, 2);
    assert.equal(log.eventName, name);
    assert.equal(log.summary, summary);
  }
});

test("Profile 2 missing dates do not hide the stored time of day", () => {
  const record = decodeStoredLogPayload(
    [0xaa, 0x26, 0, 0, 1, 2, 0x14, 0x02, 0, 0, 0, 0], 0, 0, 2,
  );
  assert.equal(historicalLogToMachineLog(record).date, "--");
  assert.equal(historicalLogToMachineLog(record).time, "02:44:58");
  assert.equal(historicalLogToMachineLog({ ...record, timestampSec: 0 }).time, "00:00:00");
  for (const timestampSec of [-1, 86400, NaN, 1.5]) {
    assert.equal(historicalLogToMachineLog({ ...record, timestampSec }).time, "--");
  }
});

test("Profile 2 history filters accept its independent catalog without CPR collisions", async () => {
  assert.equal(SUPPORTED_INFUSION_STORED_LOG_CODES.length, 30);
  assert.equal(infusionStoredLogModuleLabel(1), "输液操作");
  assert.equal(infusionStoredLogEventName(0x0102), "关机");
  assert.equal(infusionStoredLogEventName(0x0201), "下气泡报警");

  const page = await loadDeviceHistoryPage(
    {
      requestId: 1,
      cursor: null,
      profileId: 2,
      filters: { startDate: "", endDate: "", level: "all", moduleId: 2, eventCode: 0x0201 },
      pageSize: 10,
      scanSize: 10,
    },
    {
      isCurrent: () => true,
      requestDay: async () => ({ totalDays: 1, valid: true, dateYyyymmdd: 20260901, recordCount: 1 }),
      requestRecord: async () => decodeStoredLogPayload(
        [0, 0, 0, 0, 2, 2, 1, 2, 0, 0, 0, 0],
        20260901,
        0,
        2,
      ),
    },
  );
  assert.equal(page.records.length, 1);
  assert.equal(historyRecordMatchesFilters(page.records[0], {
    startDate: "",
    endDate: "",
    level: "all",
  }), true);
});

test("infusion log page reuses remote cursor pagination and resumable export", () => {
  const wrapper = readFileSync("miniprogram/workspace/infusion-logs/infusion-logs.tsx", "utf8");
  const shared = readFileSync("miniprogram/workspace/logs/logs-content.tsx", "utf8");
  const transport = readFileSync("miniprogram/transports/ble-transport.ts", "utf8");
  const wifiTransport = readFileSync("miniprogram/transports/wifi-transport.ts", "utf8");
  const storageBar = readFileSync("miniprogram/components/log-storage-bar/log-storage-bar.tsx", "utf8");
  const refreshButton = readFileSync("miniprogram/components/log-refresh-button/log-refresh-button.tsx", "utf8");
  const overlay = readFileSync("miniprogram/components/log-export-overlay/log-export-overlay.tsx", "utf8");
  const diagnostics = readFileSync("miniprogram/transports/log-protocol-diagnostics.ts", "utf8");
  const lifecycle = readFileSync("miniprogram/transports/request-write-lifecycle.ts", "utf8");
  assert.match(wrapper, /export \{ default \} from "\.\.\/logs\/logs"/);
  assert.doesNotMatch(wrapper, /getSessionLogs|paginateLogs|slice\(/);
  assert.match(shared, /loadBleHistoryPage/);
  assert.match(shared, /logExportTask\.start/);
  assert.match(shared, /refreshDeviceLogs/);
  assert.match(shared, /<LogRefreshButton/);
  assert.match(storageBar, /<LogRefreshButton/);
  assert.match(refreshButton, /label=\{loading \? "刷新中" : "刷新"\}/);
  assert.match(shared, /async function refreshDeviceLogs[\s\S]*?await queryHistory\("reset", true\)/);
  assert.match(shared, /let result = targetPage === 1 \? selection\.firstPage : null/);
  assert.match(shared, /historyCursors\.current = \[null\]/);
  assert.match(shared, /historyTotalRecordCount/);
  assert.match(transport, /profileId: session\.profileId/);
  assert.match(transport, /decodeStoredLogPayload\([^)]*session\.profileId/s);
  assert.match(transport, /decodeLogModuleUsagePayload\(usageFrame\.payload, session\.profileId\)/);
  assert.match(wifiTransport, /decodeLogModuleUsagePayload\(usageFrame\.payload, session\.profileId\)/);
  assert.match(shared, /共 \$\{historyTotalRecordCount\} 条/);
  assert.match(storageBar, /USAGE_WATERMARK_RATIO/);
  assert.match(storageBar, /已使用 \$\{formatBytes\(usage\.usedBytes\)\} \/ \$\{formatBytes\(usage\.capacityBytes\)\}/);
  assert.match(storageBar, /\["输液操作", "输液报警"\]/);
  assert.match(storageBar, /storage-bar-composition/);
  assert.doesNotMatch(overlay, /autoResume|profile\.profileId !== 2|重连后自动继续|等待重连/);
  assert.match(overlay, /连接已中断，请重新连接后手动继续/);
  assert.match(overlay, /等待手动继续/);
  assert.equal(overlay.match(/logExportTask\.resume\(profile \?\? undefined\)/g)?.length, 1);
  assert.doesNotMatch(diagnostics, /payload=\$\{hexBytes\(frame\.payload\)\}/);
  assert.doesNotMatch(diagnostics, /function hexBytes/);
  assert.match(diagnostics, /STORED_LOG_TRACE_SAMPLE_INTERVAL = 50/);
  assert.match(transport, /logOperationQueue: LogOperationQueue/);
  assert.match(transport, /return runLogOperation\(session/);
  assert.match(transport, /requestAfterWriteStarts/);
  assert.match(wifiTransport, /requestAfterWriteStarts/);
  assert.match(lifecycle, /await write\(\(\) =>/);
  assert.match(lifecycle, /clearPending\(error\)/);
  assert.doesNotMatch(transport, /Promise\.allSettled\(\[write, response\]\)/);
  assert.match(wifiTransport, /logOperationQueue: LogOperationQueue/);
  assert.match(wifiTransport, /return runLogOperation\(session/);
});


test("firmware power-on golden record is valid and searchable", async () => {
  const powerOn = decodeStoredLogPayload([0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0], 20260928, 0, 2);
  assert.equal(powerOn.code, 0x0101);
  assert.equal(powerOn.eventName, "开机");
  const page = await loadDeviceHistoryPage({
    requestId: 1, cursor: null, profileId: 2,
    filters: { startDate: "2026-09-28", endDate: "", level: "INFO", moduleId: 1, eventCode: 0x0101 },
  }, {
    isCurrent: () => true,
    requestDay: async () => ({ totalDays: 1, valid: true, dateYyyymmdd: 20260928, recordCount: 1 }),
    requestRecord: async () => powerOn,
  });
  assert.deepEqual(page.records, [powerOn]);
});
