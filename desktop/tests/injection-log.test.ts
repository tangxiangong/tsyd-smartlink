import { test } from "node:test";
import assert from "node:assert/strict";
import { historicalLogToMachineLog } from "../src/lib/historical-logs";
import { INJECTION_LOG_CODES, injectionLogSummary } from "../src/lib/injection-log";
test("injection history keeps local clock and unverified legacy storage",()=>{
 const log=historicalLogToMachineLog({dateYyyymmdd:20260911,recordIndex:1,timestampSec:43200,level:"INFO",module:"",eventName:"",summary:"",code:0x0303,arg0:1,arg1:4},3);
 assert.equal(log.module,"通道 C");assert.equal(log.event,"开始注射");assert.equal(log.time,"12:00:00");assert.equal(log.integrity,"需复核");assert.equal(log.summary,"开始注射；手动；体重模式");
});
test("injection catalog covers all 16 events on four sources",()=>{
 assert.equal(new Set(INJECTION_LOG_CODES).size,64);
 assert.equal(injectionLogSummary(0x0410,0,0),"注射完成；自动；常规模式");
});
