import {isZone, swedishDate, dayAfter, decodeSlots} from './prices.js';
import type {Zone, Slot} from './prices.js';
import {HTML, CSS, CLIENT, LOGIC, REMINDERS, NOTIFY_WORKER} from './assets.js';

const cache=new Map<string,{data:Slot[],at:number}>();
let inflight=new Map<string,Promise<Slot[]>>();
async function getDay(zone:Zone,date:string):Promise<Slot[]>{
  const k=zone+'/'+date;const hit=cache.get(k);
  if(hit&&Date.now()-hit.at<60*60*1000)return hit.data;
  if(inflight.has(k))return inflight.get(k)!;
  const job=(async()=>{const r=await fetch('https://www.elprisetjustnu.se/api/v1/prices/'+date.slice(0,4)+'/'+date.slice(5)+'_'+zone+'.json',{signal:AbortSignal.timeout(8000)});
    if(!r.ok)throw Error('Price feed temporarily unavailable');
    const data=decodeSlots(await r.json(),date); cache.set(k,{data,at:Date.now()}); if(cache.size>24)cache.delete(cache.keys().next().value!);return data;})();
  inflight.set(k,job);try{return await job;}finally{inflight.delete(k);}
}
function json(value:unknown,status=200){return Response.json(value,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})}
export default {async fetch(req:Request):Promise<Response>{
  const url=new URL(req.url);
  if(req.method!=='GET')return json({error:'Method not allowed'},405);
  if(url.pathname==='/api/prices'){
    const zone=url.searchParams.get('zone');if(!isZone(zone))return json({error:'Choose a valid electricity zone'},400);
    const today=swedishDate(new Date()),tomorrow=dayAfter(today);
    const results=await Promise.allSettled([getDay(zone,today),getDay(zone,tomorrow)]);
    const days=results.map((r,i)=>({date:[today,tomorrow][i],status:r.status==='fulfilled'?'available':'unavailable',slots:r.status==='fulfilled'?r.value:[]}));
    return json({zone,days,retrievedAt:new Date().toISOString(),source:'Elpriset just nu'},days.every(d=>!d.slots.length)?503:200);
  }
  const assets:Record<string,[string,string]>={'/':[HTML,'text/html; charset=utf-8'],'/style.css':[CSS,'text/css; charset=utf-8'],'/client.js':[CLIENT,'text/javascript; charset=utf-8'],'/prices.js':[LOGIC,'text/javascript; charset=utf-8'],'/reminders.js':[REMINDERS,'text/javascript; charset=utf-8'],'/notify-worker.js':[NOTIFY_WORKER,'text/javascript; charset=utf-8']};
  const item=assets[url.pathname];return item?new Response(item[0],{headers:{'Content-Type':item[1],'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; connect-src 'self' https://www.elprisetjustnu.se; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'"}}):new Response('Not found',{status:404});
}};
