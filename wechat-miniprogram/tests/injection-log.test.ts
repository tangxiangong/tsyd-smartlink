import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeStoredLogPayload } from "../miniprogram/protocol/cpr-protocol";
import { historicalLogToMachineLog } from "../miniprogram/state/app-store";
import { INJECTION_LOG_CODES } from "../miniprogram/protocol/injection-log";
import { historyRecordMatchesFilters } from "../miniprogram/services/history-page";
test("unknown RTC golden frame preserves the event and displays placeholders", () => {
 const payload = [255,255,255,255,0,3,3,3,1,0,4,0,0,0,0,0];
 const record = decodeStoredLogPayload(payload,0,0,3);
 const log = historicalLogToMachineLog(record);
 assert.equal(log.date,"--"); assert.equal(log.time,"--");
 assert.equal(log.event,"开始注射"); assert.equal(log.module,"通道 C");
 assert.equal(historyRecordMatchesFilters(record,{query:"06:28:15",startDate:"",endDate:"",level:"all"}),false);
 const unknownDate = { ...record, timestampSec: 43200 };
 assert.equal(historyRecordMatchesFilters(unknownDate,{query:"--",startDate:"",endDate:"",level:"all"}),true);
 assert.equal(historyRecordMatchesFilters(unknownDate,{query:"0000-00-00",startDate:"",endDate:"",level:"all"}),false);
 for (const time of [0,86399,86400,0xfffffffe]) {
  const candidate = [...payload];
  for(let i=0;i<4;i++) candidate[i]=(time >>> (i*8)) & 255;
  if(time<86400) assert.equal(decodeStoredLogPayload(candidate,0,0,3).timestampSec,time);
  else assert.throws(()=>decodeStoredLogPayload(candidate,0,0,3));
 }
});
test("injection history golden frame preserves channel, local clock, trigger and mode",()=>{
 const r=decodeStoredLogPayload([192,168,0,0,0,3,3,3,1,0,4,0,47,40,53,1],20260911,1,3);
 assert.equal(r.dateYyyymmdd,20260911);assert.equal(r.module,"通道 C");assert.equal(r.eventName,"开始注射");assert.equal(r.summary,"开始注射；手动；体重模式");
 const log=historicalLogToMachineLog(r);assert.equal(log.time,"12:00:00");assert.equal(log.integrity,"需复核");
});
test("every legacy event and channel decodes only within profile 3",()=>{
 for(const code of INJECTION_LOG_CODES){const p=[0,0,0,0,0,code>>8,code&255,code>>8,0,0,0,0];assert.equal(decodeStoredLogPayload([...p,0,0,0,0],20260911,0,3).code,code);}
 for(const [offset,value] of [[5,5],[6,17],[8,3],[10,8]]){const p=[0,0,0,0,0,1,1,1,0,0,0,0];p[offset]=value;assert.throws(()=>decodeStoredLogPayload([...p,0,0,0,0],20260911,0,3));}
});

test("injection storage-order records require their own date field", () => {
 const old = [192,168,0,0,0,3,3,3,1,0,4,0];
 assert.throws(() => decodeStoredLogPayload(old, 0, 0, 3));
 const current = [...old,47,40,53,1];
 assert.equal(decodeStoredLogPayload(current, 0, 2, 3).dateYyyymmdd, 20260911);
 assert.throws(() => decodeStoredLogPayload(current, 0, 2, 2));
});
