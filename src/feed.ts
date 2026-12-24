import {decodeSlots,PriceDataError} from './prices.ts';
import type {Zone,Slot} from './prices.ts';

export type FeedReason='not-found'|'rate-limited'|'timeout'|'network-error'|'upstream-error'|'invalid-data'|'server-unavailable';
export type DayMetadata={fetchedAt:string|null;publicationAt:null;retrieval:'upstream'|'cache'|null;reason:FeedReason|null};
export type FeedDay={date:string;status:'available'|'unavailable';slots:Slot[]}&DayMetadata;
export const unavailableDay=(date:string,reason:FeedReason):FeedDay=>({date,status:'unavailable',slots:[],fetchedAt:null,publicationAt:null,retrieval:null,reason});
const reasons:readonly FeedReason[]=['not-found','rate-limited','timeout','network-error','upstream-error','invalid-data','server-unavailable'];
export const isFeedReason=(v:unknown):v is FeedReason=>typeof v==='string'&&(reasons as readonly string[]).includes(v);
export const SOURCE_TIMEOUT_MS=8000;
const CACHE_MS=60*60*1000;
const LIMIT_KEYS=24;
const BACKOFF_MAX_MS=5*60*1000;
const RATE_LIMIT_MAX_MS=15*60*1000;
type Fetcher=(input:string,init?:RequestInit)=>Promise<Response>;
type SourceOutcome='success'|FeedReason;
type Metrics={
  attempts:number;successes:number;errors:Partial<Record<FeedReason,number>>;
  sourceLatencyMs:{total:number;max:number};fetchAgeMs:{total:number;max:number;samples:number};publicationUnknown:number;cacheHits:number;cooldownHits:number;
  availability:{complete:number;partial:number;unavailable:number};
};
const emptyMetrics=():Metrics=>({attempts:0,successes:0,errors:{},sourceLatencyMs:{total:0,max:0},fetchAgeMs:{total:0,max:0,samples:0},publicationUnknown:0,cacheHits:0,cooldownHits:0,availability:{complete:0,partial:0,unavailable:0}});
// A single bounded in-memory aggregate per runtime instance; no user, network, zone or date fields.
export function createFeedMetrics(now:()=>number,sink:(summary:Metrics)=>void){
  let pending=emptyMetrics(),lastEmit:number|null=null;
  return {
    source(outcome:SourceOutcome,ms:number){const elapsed=Math.max(0,ms);pending.attempts++;pending.sourceLatencyMs.total+=elapsed;pending.sourceLatencyMs.max=Math.max(pending.sourceLatencyMs.max,elapsed);if(outcome==='success')pending.successes++;else pending.errors[outcome]=(pending.errors[outcome]??0)+1;},
    cache(){pending.cacheHits++;},cooldown(){pending.cooldownHits++;},
    response(days:FeedDay[]){const available=days.filter(d=>d.status==='available');pending.availability[available.length===days.length?'complete':available.length?'partial':'unavailable']++;const t=now();for(const d of available){if(d.fetchedAt){const age=Math.max(0,t-Date.parse(d.fetchedAt));pending.fetchAgeMs.total+=age;pending.fetchAgeMs.max=Math.max(pending.fetchAgeMs.max,age);pending.fetchAgeMs.samples++;}if(d.publicationAt===null)pending.publicationUnknown++;}if(lastEmit===null||t-lastEmit>=60000){const snapshot=pending;pending=emptyMetrics();lastEmit=t;try{sink(snapshot);}catch{/* Diagnostics must not cause price failures. */}}},
  };
}
type MetricsCollector=ReturnType<typeof createFeedMetrics>;
type Failure={reason:FeedReason,attempts:number,until:number};
function bound<T>(map:Map<string,T>,key:string,value:T){map.delete(key);map.set(key,value);if(map.size>LIMIT_KEYS)map.delete(map.keys().next().value!);}
function retryAfter(r:Response,now:number){
  const header=r.headers.get('retry-after');if(header===null)return BACKOFF_MAX_MS;
  const supplied=/^\d+$/.test(header)?Number(header)*1000:Date.parse(header)-now;
  return Number.isFinite(supplied)?Math.min(RATE_LIMIT_MAX_MS,Math.max(BACKOFF_MAX_MS,supplied)):BACKOFF_MAX_MS;
}
// One upstream attempt per date/zone, per cache/cooldown interval; never retry inside a request.
export function createPriceFeed(options:{fetcher?:Fetcher;now?:()=>number;metrics?:MetricsCollector}={}){
  const now=options.now??Date.now;
  const fetcher=options.fetcher??((input,init)=>fetch(input,init));
  const metrics=options.metrics;
  const cache=new Map<string,{slots:Slot[];at:number}>();
  const failures=new Map<string,Failure>();
  const inflight=new Map<string,Promise<FeedDay>>();
  let rateLimitUntil=0;
  async function getDay(zone:Zone,date:string):Promise<FeedDay>{
    const key=zone+'/'+date,t=now(),hit=cache.get(key);
    if(hit&&t-hit.at<CACHE_MS){metrics?.cache();return {date,status:'available',slots:hit.slots,fetchedAt:new Date(hit.at).toISOString(),publicationAt:null,retrieval:'cache',reason:null};}
    const active=inflight.get(key);if(active)return active;
    const failure=failures.get(key);
    if(t<rateLimitUntil||failure&&t<failure.until){metrics?.cooldown();return unavailableDay(date,t<rateLimitUntil?'rate-limited':failure!.reason);}
    const job=(async():Promise<FeedDay>=>{
      const started=now();let reason:FeedReason='network-error',rateDelay=BACKOFF_MAX_MS;
      const signal=AbortSignal.timeout(SOURCE_TIMEOUT_MS);
      try{
        const r=await fetcher('https://www.elprisetjustnu.se/api/v1/prices/'+date.slice(0,4)+'/'+date.slice(5)+'_'+zone+'.json',{signal});
        if(!r.ok){
          reason=r.status===404?'not-found':r.status===429?'rate-limited':'upstream-error';
          if(reason==='rate-limited')rateDelay=retryAfter(r,now());
        }else{
          reason='invalid-data';
          const slots=decodeSlots(await r.json(),date),at=now();
          bound(cache,key,{slots,at});failures.delete(key);
          metrics?.source('success',at-started);
          return {date,status:'available',slots,fetchedAt:new Date(at).toISOString(),publicationAt:null,retrieval:'upstream',reason:null};
        }
      }catch(e){if(signal.aborted||(e instanceof Error&&(e.name==='TimeoutError'||e.name==='AbortError')))reason='timeout';else if(reason==='invalid-data'&&!(e instanceof PriceDataError||e instanceof SyntaxError))reason='upstream-error';}
      const at=now(),attempts=Math.min(5,(failure?.attempts??0)+1),delay=reason==='not-found'?BACKOFF_MAX_MS:reason==='rate-limited'?rateDelay:Math.min(BACKOFF_MAX_MS,30000*2**(attempts-1));
      if(reason==='rate-limited')rateLimitUntil=Math.max(rateLimitUntil,at+delay);
      bound(failures,key,{reason,attempts,until:at+delay});metrics?.source(reason,at-started);
      return unavailableDay(date,reason);
    })();
    inflight.set(key,job);
    try{return await job;}finally{inflight.delete(key);}
  }
  return {getDay};
}
