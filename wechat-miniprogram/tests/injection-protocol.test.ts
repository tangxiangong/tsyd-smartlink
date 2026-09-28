import { test } from "node:test";
import assert from "node:assert/strict";
const expect = (actual: unknown) => ({
  toBe: (expected: unknown) => assert.equal(actual, expected),
  toBeNull: () => assert.equal(actual, null),
  toEqual: (expected: unknown) => assert.deepEqual(actual, expected),
  toMatchObject: (expected: Record<string, unknown>) => { for (const [key, value] of Object.entries(expected)) assert.deepEqual((actual as Record<string, unknown>)[key], value); },
});
import { INJECTION_MODE_NAMES, injectionModel, injectionRateLimit, decodeInjectionFrame as decode, emptyInjectionState, reduceInjection } from "../miniprogram/protocol/injection-protocol";
const frame = (payload: number[], opcode = 0x20) => ({profileId:3,opcode,payload});
const live = (channel=0, generation=1) => [1,0,channel,generation,7,0,1,0,0xd2,4,0,0,0xff,0xff,0xff,0xff,100,0,0,0,60,0,0,0,120,0,244,1,50,0,255,255];
test("mode names and syringe-dependent limits match firmware",()=>{
 expect(INJECTION_MODE_NAMES).toEqual(["速度模式","微量模式","时间模式","药物模式","体重模式","编程模式","间断给药","新生儿模式"]);
 expect([1,2,5,10,20,30,50].map(size=>injectionRateLimit(0,size))).toEqual([50,100,250,500,1000,1500,2500]);
 expect([1,2,5,10,20,30,50].map(size=>injectionRateLimit(1,size))).toEqual([2,4,10,20,40,60,100]);
 expect([1,2,5,10,20,30,50].map(size=>injectionRateLimit(7,size))).toEqual([1,2,5,10,20,30,50]);
 expect(injectionRateLimit(0,null)).toBeNull();
});
test("A/B/C identity is independent of the current three-channel firmware",()=>{
 for(const [letter,count] of [["A",1],["B",2],["C",3]] as const) for(const suffix of ["","H","H12345678","H12345678-SETUP"]) expect(injectionModel(`TS-1002${letter}${suffix}`)?.channels).toBe(count);
 for(const name of ["TS-1002D","TS-1002CHjunk","TS-1003A","TS-1002A123"]) expect(injectionModel(name)).toBeNull();
});
test("firmware live golden vector preserves scales and unknown VTBI",()=>{
 const patch=decode(frame(live()));expect(patch?.kind).toBe("live");
 if(patch?.kind!=="live") throw Error();
 expect(patch.live).toMatchObject({rate:12.34,vtbi:null,infused:1,remaining:60,pressure:12,pressureLimit:50,syringeSize:50,connected:true,doseUnit:null,concentrationUnit:null});
});
test("status and all channel frames reject malformed fields",()=>{
 expect(decode(frame([1,3,1,0,0,0,0,0,14,3,1],4))?.kind).toBe("status");
 expect(decode(frame([1,1,1,0,0,0,0,0,14,3,1],4))).toBeNull();
 for(const [offset,value] of [[0,2],[2,3],[4,8],[5,8],[6,3],[7,30],[30,55],[31,20]]) {const p=live();p[offset]=value;expect(decode(frame(p))).toBeNull();}
 expect(decode(frame(live().slice(0,31)))).toBeNull();
 expect(decode({...frame(live()),profileId:2})).toBeNull();
});
test("interleaved channels remain isolated and generation clears old metadata",()=>{
 let s=emptyInjectionState();
 for(let c=0;c<3;c++){const p=live(c);p[8]=c; s=reduceInjection(s,decode(frame(p))!,1000);}
 expect(s.channels.map(c=>c.live?.rate)).toEqual([10.24,10.25,10.26]);
 s=reduceInjection(s,decode(frame([1,2,1,1,0,3,0,65,66,67]))!,1000);
 expect(s.channels[1].brand).toBe("ABC");expect(s.channels[0].brand).toBeNull();
 s=reduceInjection(s,decode(frame(live(1,2)))!,1000);expect(s.channels[1].brand).toBeNull();
 s=reduceInjection(s,decode(frame([0,1,0,0,0,0,255,255,0,0,0],4))!,1000);
 expect(reduceInjection(s,decode(frame(live(2)))!,1000)).toBe(s);
});
test("UTF8 chunks assemble only with matching starts and reject invalid encoding",()=>{
 let s=emptyInjectionState();
 const patch=(offset:number,bytes:number[])=>decode(frame([1,2,0,1,1,6,offset,...bytes]))!;
 expect(reduceInjection(s,patch(3,[230,150,135]))).toBe(s);
 s=reduceInjection(s,patch(0,[228,184]));expect(s.channels[0].drug).toBeNull();
 s=reduceInjection(s,patch(2,[173,230,150,135]));expect(s.channels[0].drug).toBe("中文");
 const old=s;s=reduceInjection(s,patch(0,[255,255,255,255,255,255]));expect(s).toBe(old);
});
test("12th program stage is supported and index 12 is rejected",()=>{
 const p=[1,3,2,1,11,1,60,0,0,0,100,0,0,0,200,0,0,0];
 const patch=decode(frame(p));expect(patch?.kind).toBe("stage");
 expect(reduceInjection(emptyInjectionState(),patch!).channels[2].stages[11]?.volume).toBe(1);
 p[4]=12;expect(decode(frame(p))).toBeNull();
});

test("status removes telemetry for channels outside the reported model", () => {
 let state = emptyInjectionState();
 for (let channel = 0; channel < 3; channel++) state = reduceInjection(state, decode(frame(live(channel)))!);
 state = reduceInjection(state, decode(frame([0,1,0,0,0,0,0,0,0,0,0],4))!);
 expect(state.channels[0].live?.connected).toBe(true);
 expect(state.channels[1].live).toBeNull();
 expect(state.channels[2].live).toBeNull();
});

test("sodium chloride drug text corrects the legacy name",()=>{
 for (const [input, expected] of [["氧化钠", "氯化钠"], ["氧化钠      ", "氯化钠      "], ["氯化钠", "氯化钠"], ["自定义氧化钠", "自定义氧化钠"]]) {
  const bytes=Array.from(new TextEncoder().encode(input));
  const patch=decode(frame([1,2,0,1,1,bytes.length,0,...bytes]))!;
  expect(reduceInjection(emptyInjectionState(),patch).channels[0].drug).toBe(expected);
 }
});
