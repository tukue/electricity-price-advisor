import test from 'node:test';
import assert from 'node:assert/strict';
import {bestWindows,dayAfter,decodePriceResponse,decodeSlots,nextWindow,PriceDataError,stockholmTime,swedishDate} from '../src/prices.ts';
import {applianceSlots,calendarEvent,collectDue,makeReminder,readReminders} from '../src/reminders.ts';

const quarter=15*60*1000;
const explicitStockholm=(t:number)=>{
  // Fixed fixture offsets, independent of production Intl date/time formatting.
  const summer=t>=Date.parse('2026-03-29T01:00:00Z')&&t<Date.parse('2026-10-25T01:00:00Z');
  const hours=summer?2:1;
  return new Date(t+hours*3600000).toISOString().slice(0,19)+`+0${hours}:00`;
};
const rawDay=(start:string,count:number,price:(i:number)=>number=()=>1)=>{
  const midnight=Date.parse(start);
  return Array.from({length:count},(_,i)=>({time_start:explicitStockholm(midnight+i*quarter),time_end:explicitStockholm(midnight+(i+1)*quarter),SEK_per_kWh:price(i)}));
};
const spring='2026-03-29',autumn='2026-10-25';
const springStart='2026-03-29T00:00:00+01:00',autumnStart='2026-10-25T00:00:00+02:00';

test('complete 23-, 24- and 25-hour Stockholm days decode with real quarter-hour instants',()=>{
  for(const [date,start,count] of [[spring,springStart,92],['2026-01-15','2026-01-15T00:00:00+01:00',96],[autumn,autumnStart,100]] as const){
    const raw=rawDay(start,count);
    const slots=decodeSlots([...raw].reverse(),date);
    assert.equal(slots.length,count);
    assert.equal(Date.parse(slots[0].start),Date.parse(start));
    assert.equal(Date.parse(slots.at(-1)!.end)-Date.parse(slots[0].start),count*quarter);
    assert.equal(swedishDate(new Date(slots.at(-1)!.end)),dayAfter(date));
    assert.ok(slots.every((slot,i)=>Date.parse(slot.end)-Date.parse(slot.start)===quarter&&(!i||Date.parse(slots[i-1].end)===Date.parse(slot.start))));
  }
});

test('spring transition skips clock hour, not elapsed time; attended-task safety is retained',()=>{
  const slots=decodeSlots(rawDay(springStart,92,i=>i===7||i===8?.2:1),spring);
  assert.equal(slots[7].start,'2026-03-29T01:45:00+01:00');
  assert.equal(slots[7].end,'2026-03-29T03:00:00+02:00');
  assert.match(stockholmTime(slots[7].start),/01:45 GMT\+1/);
  assert.match(stockholmTime(slots[7].end),/03:00 GMT\+2/);
  const win=bestWindows(slots,30,Date.parse(springStart))[0];
  assert.equal(win.start,slots[7].start);
  assert.equal(win.end,slots[8].end);
  assert.equal(Date.parse(win.end)-Date.parse(win.start),30*60000);
  assert.equal(win.average,.2);
  assert.equal(nextWindow(slots,30,Date.parse(springStart))!.average,1);
  assert.equal(applianceSlots('home',slots).length,56);
});

test('autumn repeated hours have distinct labels, savings, reminder IDs and UTC calendar instants',()=>{
  const slots=decodeSlots(rawDay(autumnStart,100,i=>i===8||i===12?.2:1),autumn);
  assert.equal(slots[11].start,'2026-10-25T02:45:00+02:00');
  assert.equal(slots[11].end,'2026-10-25T02:00:00+01:00');
  assert.match(stockholmTime(slots[11].start),/02:45 GMT\+2/);
  assert.match(stockholmTime(slots[11].end),/02:00 GMT\+1/);
  const midnight=Date.parse(autumnStart);
  const [first,second]=bestWindows(slots,15,midnight);
  assert.equal(first.start,'2026-10-25T02:00:00+02:00');
  assert.equal(second.start,'2026-10-25T02:00:00+01:00');
  assert.match(stockholmTime(first.start),/02:00 GMT\+2/);
  assert.match(stockholmTime(second.start),/02:00 GMT\+1/);
  assert.notEqual(stockholmTime(first.start),stockholmTime(second.start));
  const baseline=nextWindow(slots,15,midnight)!;
  const r1=makeReminder('custom','SE3',first,1,midnight,baseline),r2=makeReminder('custom','SE3',second,1,midnight,baseline);
  assert.notEqual(r1.id,r2.id);
  assert.equal(r1.saving,1);
  assert.equal(r2.saving,1);
  assert.equal(r1.cost,.25);
  assert.deepEqual(readReminders(JSON.stringify([r1,r2])),[r1,r2]);
  assert.deepEqual(collectDue([r1,r2],Date.parse(r1.start)-quarter),[r1]);
  assert.deepEqual(collectDue([r1,r2],Date.parse(r2.start)-quarter),[r2]);
  assert.match(calendarEvent(r1,midnight),/DTSTART:20261025T000000Z\r\nDTEND:20261025T001500Z/);
  assert.match(calendarEvent(r2,midnight),/DTSTART:20261025T010000Z\r\nDTEND:20261025T011500Z/);
  assert.equal(applianceSlots('home',slots).length,56);
});

test('autumn backward-clock quarter-hour can be part of a complete elapsed-time window',()=>{
  const slots=decodeSlots(rawDay(autumnStart,100,i=>i===11||i===12?.1:1),autumn);
  const win=bestWindows(slots,30,Date.parse(autumnStart))[0];
  assert.equal(win.start,'2026-10-25T02:45:00+02:00');
  assert.equal(win.end,'2026-10-25T02:15:00+01:00');
  assert.equal(Date.parse(win.end)-Date.parse(win.start),30*60000);
  assert.match(calendarEvent(makeReminder('custom','SE3',win,1,Date.parse(autumnStart),null),Date.parse(autumnStart)),/DTSTART:20261025T004500Z\r\nDTEND:20261025T011500Z/);
});

test('upstream decoder rejects malformed raw records, missing/duplicate/gapped/off-grid data',()=>{
  const cases:(raw:ReturnType<typeof rawDay>)=>unknown[]=(raw)=>[
    null, {}, [], [null],raw.slice(1),[...raw.slice(0,15),...raw.slice(16),raw[99]],
    [...raw.slice(0,15),raw[14],...raw.slice(16)],
    [...raw.slice(0,99),{...raw[99],time_end:'2026-10-26T00:15:00+01:00'}],
    [{...raw[0],SEK_per_kWh:NaN},...raw.slice(1)],[{...raw[0],SEK_per_kWh:Infinity},...raw.slice(1)],
    [{...raw[0],SEK_per_kWh:'0.3'},...raw.slice(1)],
    [{...raw[0],time_start:'2026-10-25T00:00:00'},...raw.slice(1)],
    [{...raw[0],time_start:'2026-10-24T24:00:00+02:00'},...raw.slice(1)],
    [{...raw[0],time_start:'not a date'},...raw.slice(1)],
    raw.map(x=>({...x,time_start:new Date(Date.parse(x.time_start)+60000).toISOString(),time_end:new Date(Date.parse(x.time_end)+60000).toISOString()}))
  ];
  for(const raw of cases(rawDay(autumnStart,100)))assert.throws(()=>decodeSlots(raw,autumn));
  // Wrong counts cannot masquerade as another DST day even if all intervals are adjacent.
  assert.throws(()=>decodeSlots(rawDay(autumnStart,96),autumn));
  assert.throws(()=>decodeSlots(rawDay(springStart,96),spring));
});

test('same-origin HTTP 200 schema independently validates normalized slots and dates',()=>{
  const slots=decodeSlots(rawDay(autumnStart,100),autumn),tomorrow=dayAfter(autumn);
  const next=decodeSlots(rawDay('2026-10-26T00:00:00+01:00',96),tomorrow);
  const a={date:autumn,status:'available',slots};
  const b={date:tomorrow,status:'available',slots:next};
  const unavailable={date:tomorrow,status:'unavailable',slots:[]};
  const payload=(days:unknown,zone='SE3')=>({zone,days,retrievedAt:'2026-10-25T00:00:00Z',source:'Elpriset just nu'});
  assert.deepEqual(decodePriceResponse(payload([a,b]),'SE3',autumn),[a,b]);
  assert.deepEqual(decodePriceResponse(payload([a,unavailable]),'SE3',autumn),[a,unavailable]);
  for(const invalid of [
    {...b,status:'invented'}, {...b,date:autumn}, {...b,slots:[...next.slice(1)]},
    {...b,slots:[...next.slice(0,95),{...next[95],price:'0.1'}]},
    {...b,status:'unavailable'}, {...b,slots:[...next.slice(0,95),{...next[95],end:'2026-10-27T00:00:00'}]}
  ])assert.deepEqual(decodePriceResponse(payload([a,invalid]),'SE3',autumn),[a,unavailable]);
  // One independently valid tomorrow survives a bad today.
  assert.deepEqual(decodePriceResponse(payload([null,b]),'SE3',autumn),[{date:autumn,status:'unavailable',slots:[]},b]);
  for(const invalid of [null,{},payload([a]),payload([a,b],'SE1'),payload([null,unavailable]),payload([b,a]),payload([{...a,slots:[]},null])])assert.throws(()=>decodePriceResponse(invalid,'SE3',autumn));
});

test('normalized decoder downgrades expected validation failures but propagates unexpected errors',()=>{
  const slots=decodeSlots(rawDay(autumnStart,100),autumn);
  const a={date:autumn,status:'available',slots};
  const next=dayAfter(autumn);
  const payload=(b:unknown)=>({zone:'SE3',days:[a,b]});
  assert.deepEqual(decodePriceResponse(payload({date:next,status:'available',slots:null}),'SE3',autumn),[a,{date:next,status:'unavailable',slots:[]}]);
  const unexpected=new TypeError('unexpected runtime fault');
  const corrupt={date:next,status:'available',get slots(){throw unexpected;}};
  assert.throws(()=>decodePriceResponse(payload(corrupt),'SE3',autumn),e=>e===unexpected);
  assert.throws(()=>decodePriceResponse({zone:'SE1',days:[]},'SE3',autumn),PriceDataError);
});
