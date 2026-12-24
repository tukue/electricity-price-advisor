import {dayAfter,decodePriceResponse,PriceDataError,swedishDate} from './prices.ts';
import type {Zone,Day} from './prices.ts';
import {createPriceFeed,isFeedReason,unavailableDay} from './feed.ts';
import type {FeedReason,FeedDay} from './feed.ts';

export type PriceResult={days:FeedDay[];responseAt:string|null;receivedAt:string;mode:'server'|'direct'|'unavailable'};
type Fetcher=(input:string,init?:RequestInit)=>Promise<Response>;
const FALLBACK_COOLDOWN_MS=5*60*1000;
const SERVER_REFRESH_MS=30000;
function record(v:unknown):Record<string,unknown>|null{return v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;}
function timestamp(v:unknown):string|null{
  if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(v)||!Number.isFinite(Date.parse(v)))return null;
  const canonical=new Date(v).toISOString();
  return canonical===v||canonical.replace('.000Z','Z')===v?v:null;
}
function metadata(day:Day,raw:unknown,responseAt:string|null):FeedDay{
  const meta=record(raw);
  if(day.status!=='available')return unavailableDay(day.date,meta?.status==='unavailable'&&isFeedReason(meta.reason)?meta.reason:'invalid-data');
  const at=timestamp(meta?.fetchedAt);
  const known=at!==null&&responseAt!==null&&Date.parse(at)<=Date.parse(responseAt);
  return {...day,fetchedAt:known?at:null,publicationAt:null,retrieval:known&&(meta?.retrieval==='upstream'||meta?.retrieval==='cache')?meta.retrieval:null,reason:null};
}
export function createPriceLoader(options:{fetcher?:Fetcher;now?:()=>number}={}){
  const now=options.now??Date.now;
  const fetcher=options.fetcher??((input,init)=>fetch(input,init));
  const directFeed=createPriceFeed({fetcher,now});
  const cached=new Map<Zone,{day:string;until:number;result:PriceResult}>();
  const inflight=new Map<string,Promise<PriceResult>>();
  const received=()=>new Date(now()).toISOString();
  const unavailable=(today:string,reason:FeedReason):PriceResult=>({days:[today,dayAfter(today)].map(d=>unavailableDay(d,reason)),mode:'unavailable',responseAt:null,receivedAt:received()});
  async function fetchPrices(zone:Zone,today:string):Promise<PriceResult>{
    let r:Response;
    try{r=await fetcher('/api/prices?zone='+zone,{signal:AbortSignal.timeout(10000)});}catch{
      // One direct attempt per day via the same bounded adapter; never retry inside a request.
      const days=await Promise.all([today,dayAfter(today)].map(d=>directFeed.getDay(zone,d)));
      return {days,responseAt:null,receivedAt:received(),mode:'direct'};
    }
    if(r.status===404){
      // Missing same-origin endpoint (e.g. static-only host), not a provider 404.
      const days=await Promise.all([today,dayAfter(today)].map(d=>directFeed.getDay(zone,d)));
      return {days,responseAt:null,receivedAt:received(),mode:'direct'};
    }
    if(!r.ok&&r.status!==503)return unavailable(today,r.status===429?'rate-limited':'server-unavailable');
    try{
      const payload:unknown=await r.json(),obj=record(payload);
      const responseAt=timestamp(obj?.responseAt);
      const days=decodePriceResponse(payload,zone,today).map(day=>metadata(day,Array.isArray(obj?.days)?obj.days.find(v=>record(v)?.date===day.date):null,responseAt));
      // A server-side outage/503 is authoritative. Never re-query the same upstream from the browser.
      return {days,responseAt,receivedAt:received(),mode:'server'};
    }catch(e){
      // A proxy/CDN may return a non-JSON 503. It is an outage regardless of body shape.
      // Valid structured 503 responses above still preserve per-day failure reasons.
      return unavailable(today,r.status===503?'server-unavailable':e instanceof PriceDataError||e instanceof SyntaxError?'invalid-data':'server-unavailable');
    }
  }
  async function load(zone:Zone):Promise<PriceResult>{
    const today=swedishDate(new Date(now())),key=zone+'/'+today,entry=cached.get(zone);
    if(entry&&entry.day===today&&entry.until>now())return entry.result;
    const active=inflight.get(key);if(active)return active;
    const job=fetchPrices(zone,today);
    inflight.set(key,job);
    try{
      const result=await job,delay=result.mode==='server'&&result.days.some(d=>d.status==='available')?SERVER_REFRESH_MS:FALLBACK_COOLDOWN_MS;
      // Do not let a request from yesterday overwrite today's result after a midnight race.
      if(swedishDate(new Date(now()))===today)cached.set(zone,{day:today,until:now()+delay,result});
      return result;
    }finally{inflight.delete(key);}
  }
  return {load};
}
const formatTime=(v:string)=>new Date(v).toLocaleString('en-GB',{timeZone:'Europe/Stockholm',timeZoneName:'short'});
const reasonText=(reason:FeedReason|null)=>{
  switch(reason){
    case 'not-found':return 'prices not found (publication not confirmed)';
    case 'rate-limited':return 'source rate limited; try later';
    case 'timeout':return 'source timed out';
    case 'network-error':case 'server-unavailable':return 'price service unavailable';
    case 'invalid-data':return 'price data invalid or unavailable';
    default:return 'prices unavailable';
  }
};
export function describeFreshness(days:FeedDay[],result:PriceResult):string{
  const source=result.mode==='direct'?'Direct open-data fallback':result.mode==='server'?'Price service':'Price service unavailable';
  const instant=result.responseAt??(result.mode==='direct'?result.receivedAt:null);
  const details=days.map(d=>{
    if(d.status==='unavailable')return d.date+': '+reasonText(d.reason);
    if(!d.fetchedAt)return d.date+': prices available, fetch time unknown';
    const age=instant?Math.max(0,Math.floor((Date.parse(instant)-Date.parse(d.fetchedAt))/60000)):null;
    return d.date+': fetched '+formatTime(d.fetchedAt)+(d.retrieval==='cache'?' (cached)':'')+(age!==null?' · '+age+' min old when retrieved':'');
  });
  return source+' · '+details.join(' | ')+' · '+(result.responseAt?'API response '+formatTime(result.responseAt)+' · ':'')+'Upstream publication time not provided.';
}
