import test from 'node:test';
import assert from 'node:assert/strict';
import {APPLIANCES,makeReminder,readReminders,collectDue,reminderState,calendarEvent,foldCalendarLine,isAppliance} from '../src/reminders.ts';
import {bestWindows,nextWindow} from '../src/prices.ts';
const base=Date.parse('2026-12-23T12:00:00Z');
const w={start:new Date(base).toISOString(),end:new Date(base+7200000).toISOString(),average:.5,minutes:120};
const first={...w,average:1};
const reminder=()=>makeReminder('dishwasher','SE3',w,1.2,base-3600000,first);
test('all appliance presets match supported durations and energy estimates',()=>{for(const p of Object.values(APPLIANCES)){assert.ok([15,30,60,90,120,180,240,360].includes(p.minutes));assert.ok(p.kwh>=.1&&p.kwh<=200);}assert.equal(isAppliance('toString'),false);});
test('all appliance recommendations use complete cheapest intervals',()=>{const slots=Array.from({length:48},(_,i)=>({start:new Date(base+i*900000).toISOString(),end:new Date(base+(i+1)*900000).toISOString(),price:i>=20&&i<36?.4:1.5}));for(const p of Object.values(APPLIANCES)){const best=bestWindows(slots,p.minutes,base)[0];assert.equal(best.start,slots[20].start);assert.ok(Math.abs(best.average-.4)<1e-10);assert.ok(nextWindow(slots,p.minutes,base)!.average>best.average);}});
test('reminders snapshot selected zone, appliance, cost, savings and deterministic ID',()=>{const r=reminder();assert.equal(r.zone,'SE3');assert.equal(r.appliance,'dishwasher');assert.equal(r.cost,.75);assert.equal(r.saving,.75);assert.equal(r.id,reminder().id);assert.notEqual(r.id,makeReminder('dryer','SE3',w,2.5,base-1,null).id);});
test('future windows only and energy range validated',()=>{assert.throws(()=>makeReminder('washer','SE3',w,1,base+1,null));assert.throws(()=>makeReminder('washer','SE3',w,-1,base-1,null));assert.throws(()=>makeReminder('washer','SE3',w,NaN,base-1,null));});
test('lead time exactly 15 minutes, no premature or late alerts',()=>{const r=reminder();assert.equal(reminderState(r,base-900001),'upcoming');assert.equal(reminderState(r,base-900000),'due');assert.equal(collectDue([r],base-900001).length,0);assert.equal(collectDue([r],base-900000).length,1);assert.equal(collectDue([r],base-1).length,1);assert.equal(collectDue([r],base).length,0);assert.equal(reminderState(r,base),'started');assert.equal(reminderState(r,base+7200000),'expired');});
test('notified flag is persisted and prevents repeat alerts',()=>{const r=reminder();r.notified=true;const loaded=readReminders(JSON.stringify([r]));assert.deepEqual(loaded,[r]);assert.equal(collectDue(loaded,base-1000).length,0);});
test('storage corruption and invalid records are ignored',()=>{assert.deepEqual(readReminders('{'),[]);assert.deepEqual(readReminders('{}'),[]);assert.deepEqual(readReminders(JSON.stringify([null,{}, {...reminder(),zone:'BAD'},reminder()])),[reminder()]);});
test('calendar export includes UTC window and alarm, no address',()=>{const r=reminder();const ics=calendarEvent(r,base-1000);assert.match(ics,/DTSTART:20261223T120000Z\r\n/);assert.match(ics,/DTEND:20261223T140000Z\r\n/);assert.match(ics,/TRIGGER:-PT15M\r\nACTION:DISPLAY/);assert.ok(!ics.includes('16455'));assert.equal(ics.split('\r\n').every(l=>Buffer.byteLength(l,'utf8')<=75),true);});

const unfolded=(s:string)=>s.replace(/\r\n /g,'');
const physicalLines=(s:string)=>s.split('\r\n');
test('folding includes continuation space in the 75-byte boundary',()=>{
  const exact='a'.repeat(75),long='a'.repeat(150);
  assert.equal(foldCalendarLine(exact),exact);
  const folded=foldCalendarLine(long);
  assert.deepEqual(physicalLines(folded).map(x=>Buffer.byteLength(x,'utf8')),[75,75,2]);
  assert.equal(unfolded(folded),long);
});
test('folding preserves Swedish, combining marks, Ethiopic and emoji characters',()=>{
  for(const line of ['DESCRIPTION:'+ 'åäö'.repeat(60),'SUMMARY:'+ 'A'.repeat(65)+'⚡🌍'.repeat(30),'DESCRIPTION:'+ 'e\u0301ሰላም'.repeat(40)]){
    const folded=foldCalendarLine(line);
    assert.ok(physicalLines(folded).every(x=>Buffer.byteLength(x,'utf8')<=75));
    assert.ok(physicalLines(folded).slice(1).every(x=>x.startsWith(' ')));
    assert.equal(unfolded(folded),line);
    assert.ok(physicalLines(folded).every(x=>new TextDecoder('utf-8',{fatal:true}).decode(new TextEncoder().encode(x))===x));
  }
});
test('calendar export folds Unicode values without corruption and keeps alarm',()=>{
  const r={...reminder(),id:'tvättmaskin-🌍'.repeat(12)};
  const ics=calendarEvent(r,base-1000);
  assert.ok(physicalLines(ics).every(x=>Buffer.byteLength(x,'utf8')<=75));
  assert.ok(unfolded(ics).includes('UID:'+r.id+'@electricity-price-advisor'));
  assert.match(ics,/TRIGGER:-PT15M\r\nACTION:DISPLAY/);
});

test('cooking and flexible home tasks require complete slots during local waking hours',async()=>{
  const {applianceSlots}=await import('../src/reminders.ts');
  // December: Stockholm = UTC+1. Cheap overnight must not beat feasible daytime.
  const midnight=Date.parse('2026-12-23T00:00:00+01:00');
  const slots=Array.from({length:96},(_,i)=>({start:new Date(midnight+i*900000).toISOString(),end:new Date(midnight+(i+1)*900000).toISOString(),price:i<28||i>=84?.01:i>=68&&i<72?.4:1.5}));
  for(const kind of ['cooking','home'] as const){
    const eligible=applianceSlots(kind,slots);
    assert.equal(eligible.length,56);
    assert.equal(eligible[0].start,slots[28].start);
    assert.equal(eligible.at(-1)!.end,slots[83].end);
    assert.equal(bestWindows(eligible,APPLIANCES[kind].minutes,midnight)[0].start,slots[68].start);
    assert.equal(bestWindows(eligible,APPLIANCES[kind].minutes,Date.parse(slots[84].start)).length,0);

  }
  assert.equal(applianceSlots('washer',slots),slots);
});
test('Stockholm summer time and cook reminder use local time and chosen zone',async()=>{
  const {applianceSlots}=await import('../src/reminders.ts');
  const localStart=Date.parse('2027-07-01T06:45:00+02:00');
  const slots=Array.from({length:6},(_,i)=>({start:new Date(localStart+i*900000).toISOString(),end:new Date(localStart+(i+1)*900000).toISOString(),price:.3}));
  const eligible=applianceSlots('cooking',slots);
  assert.equal(eligible[0].start,'2027-07-01T05:00:00.000Z');
  const win=bestWindows(eligible,60,localStart)[0];
  const r=makeReminder('cooking','SE4',win,1.5,localStart,null);
  assert.equal(r.zone,'SE4');
  assert.match(calendarEvent(r,localStart),/SUMMARY:Cheapest time: Cooking \/ oven/);
});

test('general household use is the first live recommendation; cooking remains optional',async()=>{
  const {LIVE_APPLIANCES,applianceNote}=await import('../src/reminders.ts');
  assert.deepEqual(LIVE_APPLIANCES,['home','washer','dishwasher','dryer','ev']);
  assert.deepEqual(APPLIANCES.home,{label:'Flexible household use',minutes:60,kwh:1});
  assert.ok(isAppliance('cooking'));
  assert.match(applianceNote('home'),/cooking, ironing or vacuuming/);
});
