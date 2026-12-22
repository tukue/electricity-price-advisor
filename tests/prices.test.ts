import test from 'node:test';import assert from 'node:assert/strict';
import {bestWindows,nextWindow,normalizePostcode,zoneForPostcode,decodeSlots,dayAfter,swedishDate} from '../src/prices.ts';
const slots=(values:number[],base='2026-12-22T00:00:00Z')=>values.map((price,i)=>({start:new Date(Date.parse(base)+i*900000).toISOString(),end:new Date(Date.parse(base)+(i+1)*900000).toISOString(),price}));
test('Kista postcode and unknown postcode',()=>{assert.equal(normalizePostcode('164 55'),'16455');assert.equal(zoneForPostcode('16455'),'SE3');assert.equal(zoneForPostcode('12345'),'SE3');assert.equal(zoneForPostcode('00000'),null);});
test('cheapest contiguous hour and original average',()=>{let s=slots([9,8,7,5,1,1,2,2,8,8]);let best=bestWindows(s,60,0)[0];assert.equal(best.start,s[4].start);assert.equal(best.average,1.5);});
test('past intervals are excluded',()=>{let s=slots([0,0,0,0,4,4,4,4]);assert.equal(bestWindows(s,60,Date.parse(s[4].start))[0].average,4);});
test('gaps never qualify',()=>{let s=slots([1,1,1,1,9,9,9,9]);s.splice(2,1);assert.equal(bestWindows(s,60,0)[0].average,7);assert.equal(bestWindows(s,60,0)[0].start,s[2].start);});
test('negative prices and no future window',()=>{let s=slots([-1,-2]);assert.equal(bestWindows(s,15,0)[0].average,-2);assert.equal(bestWindows(s,60,0).length,0);});
test('midnight and DST dates',()=>{assert.equal(swedishDate(new Date('2026-12-22T23:15:00Z')),'2026-12-23');assert.equal(dayAfter('2026-12-31'),'2027-01-01');});
test('full day parser rejects gaps and validates 96 slots',()=>{let s=slots(Array(96).fill(1),'2026-12-21T23:00:00Z').map(x=>({SEK_per_kWh:x.price,time_start:x.start,time_end:x.end}));assert.equal(decodeSlots(s,'2026-12-22').length,96);s.pop();assert.throws(()=>decodeSlots(s,'2026-12-22'));});

test('all geographic zones and ambiguous boundary prefixes',()=>{
 for(const [p,z] of [['97231','SE1'],['90326','SE2'],['16455','SE3'],['21120','SE4'],['33235','SE3'],['33130','SE4'],['92131','SE2'],['93010',null],['79810',null],['33940',null],['1645',null]] as const)assert.equal(zoneForPostcode(p),z);
});
test('earliest available complete window, with a gap',()=>{let s=slots([9,9,8,7,5,1,1,2,2]);s.splice(1,1);const w=nextWindow(s,60,0)!;assert.equal(w.start,s[1].start);assert.equal(w.average,5.25);});
