import { test } from "node:test";
import assert from "node:assert/strict";
import { historicalLogToMachineLog } from "../src/lib/historical-logs";
import { INJECTION_LOG_CODES, injectionLogSummary } from "../src/lib/injection-log";
test("injection history keeps local clock and unverified legacy storage",()=>{
 const log=historicalLogToMachineLog({dateYyyymmdd:20260911,recordIndex:1,timestampSec:43200,level:"INFO",module:"",eventName:"",summary:"",code:0x0303,arg0:1,arg1:4},3);
 assert.equal(log.module,"通道 C");assert.equal(log.event,"开始输液");assert.equal(log.time,"12:00:00");assert.equal(log.integrity,"需复核");assert.equal(log.summary,"开始输液；手动；体重模式");
});
test("injection history shows record detail page values",()=>{
 const injection={rate:1234,vtbd:5000,total:120,dose:99,syringeSize:6,pressureLevel:6,doseUnit:12,stage:1,stageCount:12,brand:"平安X"};
 const log=historicalLogToMachineLog({dateYyyymmdd:20260911,recordIndex:1,timestampSec:43200,level:"INFO",module:"",eventName:"",summary:"",code:0x0303,arg0:1,arg1:4,injection},3);
 assert.equal(log.summary,"开始输液；手动；体重模式；速度 12.34 mL/h；待入量 50.00 mL；已入量 1.20 mL；剂量 0.99 mg/kg/min；压力等级 80 kPa；注射器 平安X 50 mL");
 assert.equal(injectionLogSummary(0x0303,1,5,injection),"开始输液；手动；编程模式；速度 12.34 mL/h；待入量 50.00 mL；已入量 1.20 mL；压力等级 80 kPa；注射器 平安X 50 mL；阶段 2/12");
 assert.equal(injectionLogSummary(0x0303,1,3,{...injection,syringeSize:7,pressureLevel:21,doseUnit:55,brand:""}),"开始输液；手动；药物模式；速度 12.34 mL/h；待入量 50.00 mL；已入量 1.20 mL；剂量 0.99");
});
test("injection catalog covers all 16 events on four sources",()=>{
 assert.equal(new Set(INJECTION_LOG_CODES).size,64);
 assert.equal(injectionLogSummary(0x0410,0,0),"输液完成；自动；速度模式");
});
