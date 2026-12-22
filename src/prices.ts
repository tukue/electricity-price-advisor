export type Zone = 'SE1'|'SE2'|'SE3'|'SE4';
export type Slot = {start:string; end:string; price:number};
export type Window = {start:string;end:string;average:number;minutes:number};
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
export function swedishDate(t:Date):string {return new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Stockholm',year:'numeric',month:'2-digit',day:'2-digit'}).format(t);}
export function dayAfter(date:string):string {const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+1);return d.toISOString().slice(0,10);}
export function decodeSlots(data:unknown,day:string):Slot[]{
  if(!Array.isArray(data)||!data.length)throw Error('No price intervals');
  const slots=data.map((r)=>{if(!r||typeof r.SEK_per_kWh!=='number'||!Number.isFinite(r.SEK_per_kWh)||typeof r.time_start!=='string'||typeof r.time_end!=='string')throw Error('Invalid price record');
    const start=Date.parse(r.time_start),end=Date.parse(r.time_end);
    if(!Number.isFinite(start)||!Number.isFinite(end)||end-start!==900000||swedishDate(new Date(start))!==day)throw Error('Invalid interval');
    return {start:r.time_start,end:r.time_end,price:r.SEK_per_kWh};}).sort((a,b)=>Date.parse(a.start)-Date.parse(b.start));
  const counts=[92,96,100];if(!counts.includes(slots.length)||slots.some((s,i)=>i>0&&Date.parse(slots[i-1].end)!==Date.parse(s.start)))throw Error('Incomplete daily price data');
  if(swedishDate(new Date(Date.parse(slots[0].start)-1))===day||swedishDate(new Date(slots.at(-1)!.end))!==dayAfter(day))throw Error('Incomplete day boundaries');
  return slots;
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
