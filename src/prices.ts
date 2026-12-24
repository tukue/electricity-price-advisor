export type Zone = 'SE1'|'SE2'|'SE3'|'SE4';
export type Slot = {start:string; end:string; price:number};
export type Window = {start:string;end:string;average:number;minutes:number};
export type Day = {date:string;status:'available'|'unavailable';slots:Slot[]};
export const ZONES = ['SE1','SE2','SE3','SE4'] as const;
export function isZone(v:unknown): v is Zone {return typeof v==='string' && (ZONES as readonly string[]).includes(v)}
export const normalizePostcode = (v:string):string => v.trim().replace(/\s/g,'');
// Prefix mapping from Elsvar's CC0 electricity-zone reference, checked against Ei.
// Near-boundary unresolved postcodes intentionally return null.
const VERIFIED_PREFIX:Record<Zone,readonly number[]> = {
  SE1:[931,932,933,934,935,936,937,938,939],
  SE2:[816,817,921,922,923,924,925],
  SE3:[332,790,791,792,793,794,795,796,797,811,812,813,814,815,818,819],
  SE4:[331,333,334,335]
};
const BOUNDARY = new Set([330,336,337,338,339,798,799,810,920,926,927,928,929,930]);
export function zoneForPostcode(v:string):Zone|null {
  const code=normalizePostcode(v);
  if(!/^\d{5}$/.test(code))return null;
  const p3=Number(code.slice(0,3)),p2=Number(code.slice(0,2));
  if(BOUNDARY.has(p3))return null;
  for(const z of ZONES)if(VERIFIED_PREFIX[z].includes(p3))return z;
  if(p2>=94&&p2<=98)return 'SE1';
  if(p2>=82&&p2<=91)return 'SE2';
  if((p2>=10&&p2<=19)||(p2>=40&&p2<=78)||p2===80)return 'SE3';
  if((p2>=20&&p2<=32)||(p2>=34&&p2<=39))return 'SE4';
  return null;
}
export function nextWindow(slots:Slot[],minutes:number,notBefore:number):Window|null {
  const sorted=[...slots].sort((a,b)=>Date.parse(a.start)-Date.parse(b.start)),n=minutes/15;
  if(!Number.isInteger(n)||n<=0)return null;
  for(let i=0;i+n<=sorted.length;i++){
    const w=sorted.slice(i,i+n);if(Date.parse(w[0].start)<notBefore)continue;
    if(w.some((s,j)=>Date.parse(s.end)-Date.parse(s.start)!==900000||(j>0&&Date.parse(w[j-1].end)!==Date.parse(s.start))))continue;
    return {start:w[0].start,end:w[n-1].end,average:w.reduce((s,x)=>s+x.price,0)/n,minutes};
  }
  return null;
}
const stockholmDate = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Stockholm',year:'numeric',month:'2-digit',day:'2-digit'});
const stockholmClock = new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Stockholm',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZoneName:'shortOffset'});
export function swedishDate(t:Date):string {return stockholmDate.format(t);}
export function stockholmTime(instant:string):string {return stockholmClock.format(new Date(instant));}
export function dayAfter(date:string):string {const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+1);return d.toISOString().slice(0,10);}
export class PriceDataError extends Error {override name='PriceDataError';}
const record=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const quarterHour=15*60*1000;

// Explicit offsets are required: timezone-free wall-clock strings are ambiguous on DST days.
// The round trip additionally rejects invalid dates that Date.parse would otherwise roll over.
function instant(value:unknown):number {
  if(typeof value!=='string')throw new PriceDataError('Invalid timestamp');
  const match=value.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/);
  if(!match)throw new PriceDataError('Invalid timestamp');
  const wall=match[1]+(match[2]??'')+'Z',wallTime=Date.parse(wall),time=Date.parse(value);
  if(!Number.isFinite(wallTime)||!Number.isFinite(time)||new Date(wallTime).toISOString().slice(0,19)!==match[1])throw new PriceDataError('Invalid timestamp');
  return time;
}
function decodeDaySlots(data:unknown,day:string,fields:{price:string;start:string;end:string}):Slot[]{
  if(!Array.isArray(data)||![92,96,100].includes(data.length))throw new PriceDataError('Incomplete daily price data');
  const slots=data.map((r)=>{
    if(!record(r))throw new PriceDataError('Invalid price record');
    const price=r[fields.price],start=r[fields.start],end=r[fields.end];
    if(typeof price!=='number'||!Number.isFinite(price)||typeof start!=='string'||typeof end!=='string')throw new PriceDataError('Invalid price record');
    const begin=instant(start),finish=instant(end);
    if(begin%quarterHour!==0||finish-begin!==quarterHour||swedishDate(new Date(begin))!==day)throw new PriceDataError('Invalid interval');
    return {start,end,price};
  }).sort((a,b)=>Date.parse(a.start)-Date.parse(b.start));
  if(slots.some((s,i)=>i>0&&Date.parse(slots[i-1].end)!==Date.parse(s.start)))throw new PriceDataError('Incomplete daily price data');
  const first=Date.parse(slots[0].start),last=Date.parse(slots.at(-1)!.end);
  if(swedishDate(new Date(first-1))===day||swedishDate(new Date(last-1))!==day||swedishDate(new Date(last))!==dayAfter(day))throw new PriceDataError('Incomplete day boundaries');
  return slots;
}
export function decodeSlots(data:unknown,day:string):Slot[]{
  return decodeDaySlots(data,day,{price:'SEK_per_kWh',start:'time_start',end:'time_end'});
}

// The same-origin API is untrusted at runtime, even when it returns HTTP 200.
// A malformed day is never used for recommendations; retain an independently
// valid day when possible. Reject malformed envelopes or entirely corrupt data
// so the caller may try its validated fallback.
export function decodePriceResponse(payload:unknown,zone:Zone,today:string):Day[]{
  if(!record(payload)||payload.zone!==zone||!Array.isArray(payload.days)||payload.days.length!==2)throw new PriceDataError('Invalid price response');
  const rawDays:unknown[]=payload.days;
  let malformed=false;
  const days=[today,dayAfter(today)].map((date,i):Day=>{
    try{
      const raw=rawDays[i];
      if(!record(raw)||raw.date!==date)throw new PriceDataError('Invalid price date');
      if(raw.status==='available')return {date,status:'available',slots:decodeDaySlots(raw.slots,date,{price:'price',start:'start',end:'end'})};
      if(raw.status==='unavailable'&&Array.isArray(raw.slots)&&raw.slots.length===0)return {date,status:'unavailable',slots:[]};
      throw new PriceDataError('Invalid day status');
    }catch(error){if(!(error instanceof PriceDataError))throw error;malformed=true;return {date,status:'unavailable',slots:[]};}
  });
  if(malformed&&!days.some(d=>d.status==='available'))throw new PriceDataError('Invalid price response');
  return days;
}
export function bestWindows(slots:Slot[],minutes:number,notBefore:number):Window[]{
  if(![15,30,60,90,120,180,240,360].includes(minutes))throw Error('Invalid duration');
  const sorted=[...slots].sort((a,b)=>Date.parse(a.start)-Date.parse(b.start)),n=minutes/15;const candidates:Window[]=[];
  for(let i=0;i+n<=sorted.length;i++){const w=sorted.slice(i,i+n);if(Date.parse(w[0].start)<notBefore)continue;
    if(w.some((s,j)=>Date.parse(s.end)-Date.parse(s.start)!==900000||(j>0&&Date.parse(w[j-1].end)!==Date.parse(s.start))))continue;
    candidates.push({start:w[0].start,end:w[n-1].end,average:w.reduce((s,x)=>s+x.price,0)/n,minutes});
  }
  candidates.sort((a,b)=>a.average-b.average||Date.parse(a.start)-Date.parse(b.start));
  const distinct:Window[]=[];for(const w of candidates){if(!distinct.some(x=>Date.parse(w.start)<Date.parse(x.end)&&Date.parse(x.start)<Date.parse(w.end)))distinct.push(w);if(distinct.length===3)break;}return distinct;
}
