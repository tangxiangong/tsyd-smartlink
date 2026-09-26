import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeStoredLogPayload } from "../miniprogram/protocol/cpr-protocol";
import { historicalLogToMachineLog } from "../miniprogram/state/app-store";
import { INJECTION_LOG_CODES } from "../miniprogram/protocol/injection-log";
import { historyRecordMatchesFilters } from "../miniprogram/services/history-page";
/** Pads a 16-byte event header to the 32-byte Profile 3 STORED_LOG. */
const stored = (header: number[]) => [...header, ...new Array(32 - header.length).fill(0)];
const DETAIL = new Array(32).fill(0);
test("unknown RTC golden frame preserves the event and displays placeholders", () => {
 const payload = stored([255,255,255,255,0,3,3,3,1,0,4,0,0,0,0,0]);
 const record = decodeStoredLogPayload(payload,0,0,3,DETAIL);
 const log = historicalLogToMachineLog(record);
 assert.equal(log.date,"--"); assert.equal(log.time,"--");
 assert.equal(log.event,"开始输液"); assert.equal(log.module,"通道 C");
 assert.equal(historyRecordMatchesFilters(record,{query:"06:28:15",startDate:"",endDate:"",level:"all"}),false);
 const unknownDate = { ...record, timestampSec: 43200 };
 assert.equal(historyRecordMatchesFilters(unknownDate,{query:"--",startDate:"",endDate:"",level:"all"}),true);
 assert.equal(historyRecordMatchesFilters(unknownDate,{query:"0000-00-00",startDate:"",endDate:"",level:"all"}),false);
 for (const time of [0,86399,86400,0xfffffffe]) {
  const candidate = [...payload];
  for(let i=0;i<4;i++) candidate[i]=(time >>> (i*8)) & 255;
  if(time<86400) assert.equal(decodeStoredLogPayload(candidate,0,0,3,DETAIL).timestampSec,time);
  else assert.throws(()=>decodeStoredLogPayload(candidate,0,0,3,DETAIL));
 }
});
test("injection history golden frame preserves channel, local clock, trigger and mode",()=>{
 const r=decodeStoredLogPayload(stored([192,168,0,0,0,3,3,3,1,0,4,0,47,40,53,1]),20260911,1,3,DETAIL);
 assert.equal(r.dateYyyymmdd,20260911);assert.equal(r.module,"通道 C");assert.equal(r.eventName,"开始输液");
 assert.equal(r.summary,"开始输液；手动；体重模式；速度 0.00 mL/h；待入量 0.00 mL；已入量 0.00 mL；剂量 0.00 g/kg/min；压力等级 50 kPa；注射器 1 mL");
 const log=historicalLogToMachineLog(r);assert.equal(log.time,"12:00:00");assert.equal(log.integrity,"需复核");
});
test("every legacy event and channel decodes only within profile 3",()=>{
 for(const code of INJECTION_LOG_CODES){const p=[0,0,0,0,0,code>>8,code&255,code>>8,0,0,0,0];assert.equal(decodeStoredLogPayload(stored(p),20260911,0,3,DETAIL).code,code);}
 for(const [offset,value] of [[5,5],[6,17],[8,3],[10,8]]){const p=[0,0,0,0,0,1,1,1,0,0,0,0];p[offset]=value;assert.throws(()=>decodeStoredLogPayload(stored(p),20260911,0,3,DETAIL));}
});

test("injection storage-order records require their own date field", () => {
 const old = [192,168,0,0,0,3,3,3,1,0,4,0];
 assert.throws(() => decodeStoredLogPayload(old, 0, 0, 3));
 assert.throws(() => decodeStoredLogPayload([...old,47,40,53,1], 0, 2, 3, DETAIL));
 const current = stored([...old,47,40,53,1]);
 assert.equal(decodeStoredLogPayload(current, 0, 2, 3, DETAIL).dateYyyymmdd, 20260911);
 assert.throws(() => decodeStoredLogPayload(current, 0, 2, 3));
 assert.throws(() => decodeStoredLogPayload(current, 0, 2, 2));
});

test("injection history shows record detail page values", () => {
 const record = stored([192,168,0,0,0,3,3,3,1,0,4,0,47,40,53,1]);
 [[16,1234],[20,5000],[24,120],[28,99]].forEach(([offset,value])=>{for(let i=0;i<4;i++) record[offset+i]=(value>>>(i*8))&255;});
 const detail = [6,6,12,1,12,7,0xe5,0xb9,0xb3,0xe5,0xae,0x89,0x58, ...new Array(19).fill(0)];
 const r = decodeStoredLogPayload(record,0,0,3,detail);
 assert.equal(r.summary,"开始输液；手动；体重模式；速度 12.34 mL/h；待入量 50.00 mL；已入量 1.20 mL；剂量 0.99 mg/kg/min；压力等级 80 kPa；注射器 平安X 50 mL");
 assert.deepEqual(r.injection,{rate:1234,vtbd:5000,total:120,dose:99,syringeSize:6,pressureLevel:6,doseUnit:12,stage:1,stageCount:12,brand:"平安X"});
 assert.equal(historyRecordMatchesFilters(r,{query:"平安",startDate:"",endDate:"",level:"all"}),true);
 record[10]=5;
 assert.match(decodeStoredLogPayload(record,0,0,3,detail).summary,/注射器 平安X 50 mL；阶段 2\/12$/);
 assert.throws(()=>decodeStoredLogPayload(record,0,0,3,[...detail.slice(0,5),27,...detail.slice(6)]));
 assert.throws(()=>decodeStoredLogPayload(record,0,0,3,[...detail.slice(0,5),2,0xe5,0xb9,...detail.slice(8)]));
 assert.throws(()=>decodeStoredLogPayload(record,0,0,3,detail.slice(0,31)));
});
