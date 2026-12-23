import {isZone} from './prices.ts';
import type {Zone, Window, Slot} from './prices.ts';
export const APPLIANCES = {
  washer: {label:'Washing machine',minutes:90,kwh:1},
  dishwasher:{label:'Dishwasher',minutes:120,kwh:1.2},
  dryer:{label:'Tumble dryer',minutes:90,kwh:2.5},
  ev:{label:'EV charging',minutes:240,kwh:20},
  cooking:{label:'Cooking / oven',minutes:60,kwh:1.5},
  home:{label:'Flexible household use',minutes:60,kwh:1},
  custom:{label:'Custom appliance',minutes:120,kwh:2}
} as const;
export type Appliance = keyof typeof APPLIANCES;
export const LIVE_APPLIANCES = ['home','washer','dishwasher','dryer','ev'] as const;
const clock = new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Stockholm',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const localMinutes = (time:string) => {
  const parts=clock.formatToParts(new Date(time));
  return Number(parts.find(p=>p.type==='hour')!.value)*60+Number(parts.find(p=>p.type==='minute')!.value);
};
// Keep attended tasks within normal waking hours; other appliances retain all published slots.
export function applianceSlots(kind:Appliance, slots:Slot[]):Slot[] {
  return kind==='cooking'||kind==='home'?slots.filter(s=>localMinutes(s.start)>=7*60&&localMinutes(s.end)>localMinutes(s.start)&&localMinutes(s.end)<=21*60):slots;
}
export function applianceNote(kind:Appliance):string {
  if(kind==='cooking')return 'Compare 07:00–21:00; cook at a suitable mealtime and stay with the stove or oven.';
  if(kind==='home')return 'Compare 07:00–21:00 for household tasks such as cooking, ironing or vacuuming. Adjust duration and energy to your needs.';
  return 'Check your appliance instructions; run only when safe.';
}
export const LEAD_MINUTES = 15;
export type Reminder = {id:string; appliance:Appliance; zone:Zone; start:string; end:string; price:number; cost:number; saving:number|null; notified:boolean};
export function isAppliance(v:unknown):v is Appliance {return typeof v==='string'&&Object.hasOwn(APPLIANCES,v);}
export function makeReminder(appliance:Appliance,zone:Zone,window:Window,kwh:number,now:number,earliest:Window|null):Reminder {
  const start=Date.parse(window.start),end=Date.parse(window.end);
  if(!isAppliance(appliance)||!isZone(zone)||!Number.isFinite(kwh)||kwh<.1||kwh>200||!Number.isFinite(start)||!Number.isFinite(end)||start<now||end<=start||!Number.isFinite(window.average))throw Error('Choose a valid future recommendation.');
  const price=window.average*1.25;
  return {id:`${appliance}:${zone}:${start}:${end}`,appliance,zone,start:new Date(start).toISOString(),end:new Date(end).toISOString(),price,cost:price*kwh,saving:earliest?Math.max(0,(earliest.average-window.average)*1.25*kwh):null,notified:false};
}
export function readReminders(raw:string|null):Reminder[] {
  try {const data:unknown=JSON.parse(raw??'[]');if(!Array.isArray(data))return [];
    return data.filter((r):r is Reminder=>r!==null&&typeof r==='object'&&typeof r.id==='string'&&isAppliance(r.appliance)&&isZone(r.zone)&&typeof r.start==='string'&&typeof r.end==='string'&&Number.isFinite(Date.parse(r.start))&&Date.parse(r.end)>Date.parse(r.start)&&Number.isFinite(r.price)&&Number.isFinite(r.cost)&&(r.saving===null||Number.isFinite(r.saving))&&typeof r.notified==='boolean').slice(0,30);
  }catch{return [];}
}
export function reminderState(r:Reminder,now:number):'upcoming'|'due'|'started'|'expired' {
  const start=Date.parse(r.start),end=Date.parse(r.end);
  if(now>=end)return 'expired';if(now>=start)return 'started';if(now>=start-LEAD_MINUTES*60000)return 'due';return 'upcoming';
}
export function collectDue(reminders:Reminder[],now:number):Reminder[]{return reminders.filter(r=>!r.notified&&reminderState(r,now)==='due');}
const stamp=(x:string)=>new Date(x).toISOString().replace(/[-:]|\.\d{3}/g,'');
const esc=(x:string)=>x.replace(/\\/g,'\\\\').replace(/\r?\n/g,'\\n').replace(/([,;])/g,'\\$1');
// RFC 5545 §3.1: each physical line is at most 75 UTF-8 bytes,
// including the single leading space on continuation lines.
export function foldCalendarLine(line:string):string {
  const encoder=new TextEncoder();
  let folded='',bytes=0;
  for(const character of line){
    const size=encoder.encode(character).byteLength;
    if(bytes+size>75){folded+='\r\n ';bytes=1;}
    folded+=character;bytes+=size;
  }
  return folded;
}
export function calendarEvent(r:Reminder,now:number):string {
  return ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Electricity Price Advisor//Appliance reminder//EN','BEGIN:VEVENT','UID:'+r.id.replace(/:/g,'-')+'@electricity-price-advisor','DTSTAMP:'+stamp(new Date(now).toISOString()),'DTSTART:'+stamp(r.start),'DTEND:'+stamp(r.end),'SUMMARY:'+esc('Cheapest time: '+APPLIANCES[r.appliance].label),'DESCRIPTION:'+esc(`${r.zone} spot-cost estimate ${r.cost.toFixed(2)} SEK incl. VAT. Use the appliance safely. Grid fees and taxes excluded.`),'BEGIN:VALARM','TRIGGER:-PT15M','ACTION:DISPLAY','DESCRIPTION:'+esc('Upcoming low-price appliance window'),'END:VALARM','END:VEVENT','END:VCALENDAR',''].map(foldCalendarLine).join('\r\n');
}
