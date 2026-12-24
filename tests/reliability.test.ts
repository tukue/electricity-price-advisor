import test from 'node:test';
import assert from 'node:assert/strict';
import {createPriceFeed,createFeedMetrics,SOURCE_TIMEOUT_MS} from '../src/feed.ts';
import {createPriceLoader,describeFreshness} from '../src/price-client.ts';

const today='2026-12-24',tomorrow='2026-12-25',base=Date.parse(today+'T10:00:00Z');
const records=(d:string)=>Array.from({length:96},(_,i)=>({time_start:new Date(Date.parse(d+'T00:00:00+01:00')+900000*i).toISOString(),time_end:new Date(Date.parse(d+'T00:00:00+01:00')+900000*(i+1)).toISOString(),SEK_per_kWh:.5}));
const good=(d= today)=>Response.json(records(d));
const source=(input:string)=>input.includes('/12-24_')?today:tomorrow;
const meta=(d:string,available:boolean,fetchedAt=new Date(base).toISOString())=>available?{date:d,status:'available',slots:records(d).map(s=>({start:s.time_start,end:s.time_end,price:s.SEK_per_kWh})),fetchedAt,publicationAt:null,retrieval:'cache',reason:null}:{date:d,status:'unavailable',slots:[],fetchedAt:null,publicationAt:null,retrieval:null,reason:'not-found'};
const response=(available:boolean,status=200,second=false)=>Response.json({zone:'SE3',responseAt:new Date(base+10*60000).toISOString(),days:[meta(today,available),meta(tomorrow,second)]},{status});

test('feed caches validated data, coalesces in-flight requests and preserves actual fetch timestamp',async()=>{
  let t=base,calls=0;const feed=createPriceFeed({now:()=>t,fetcher:async(url,init)=>{calls++;assert.ok(init?.signal);t+=10;return good();}});
  const [a,b]=await Promise.all([feed.getDay('SE3',today),feed.getDay('SE3',today)]);
  assert.deepEqual(a,b);assert.equal(calls,1);assert.equal(a.retrieval,'upstream');assert.equal(a.publicationAt,null);
  t+=120000;const cached=await feed.getDay('SE3',today);
  assert.equal(cached.retrieval,'cache');assert.equal(cached.fetchedAt,a.fetchedAt);assert.equal(calls,1);
  t+=60*60000;assert.equal((await feed.getDay('SE3',today)).retrieval,'upstream');assert.equal(calls,2);
});
test('timeout, malformed data, upstream errors and bounded exponential backoff; no stale data',async()=>{
  let t=base,calls=0,outcome='good';const feed=createPriceFeed({now:()=>t,fetcher:async()=>{calls++;if(outcome==='good')return good();if(outcome==='timeout')throw new DOMException('timeout','TimeoutError');if(outcome==='invalid')return Response.json([{price:1}]);return new Response('error',{status:500});}});
  assert.equal((await feed.getDay('SE3',today)).status,'available');
  t+=3600001;outcome='timeout';const fail=await feed.getDay('SE3',today);assert.equal(fail.reason,'timeout');assert.deepEqual(fail.slots,[]);
  t+=29999;assert.equal((await feed.getDay('SE3',today)).reason,'timeout');assert.equal(calls,2);
  t++;outcome='invalid';assert.equal((await feed.getDay('SE3',today)).reason,'invalid-data');
  t+=59999;assert.equal((await feed.getDay('SE3',today)).reason,'invalid-data');assert.equal(calls,3);
  t++;outcome='http';assert.equal((await feed.getDay('SE3',today)).reason,'upstream-error');
  assert.equal(SOURCE_TIMEOUT_MS,8000);assert.equal(calls,4);
});
test('404 cooldown avoids repeated unpublished-date requests; 429 cools all uncached keys',async()=>{
  let t=base,calls=0,outcome=404;
  const feed=createPriceFeed({now:()=>t,fetcher:async()=>{calls++;return new Response('',{status:outcome,headers:{'retry-after':'1200'}});}});
  assert.equal((await feed.getDay('SE3',tomorrow)).reason,'not-found');
  t+=299999;await feed.getDay('SE3',tomorrow);assert.equal(calls,1);
  t++;outcome=429;assert.equal((await feed.getDay('SE3',tomorrow)).reason,'rate-limited');assert.equal(calls,2);
  t+=899999;assert.equal((await feed.getDay('SE2',today)).reason,'rate-limited');assert.equal(calls,2);
  t++;await feed.getDay('SE2',today);assert.equal(calls,3);
});
test('aggregate diagnostics distinguish fetch age, source errors and partial availability without identifiers',async()=>{
  let t=base;const summaries:unknown[]=[];const m=createFeedMetrics(()=>t,v=>summaries.push(v));
  const feed=createPriceFeed({now:()=>t,metrics:m,fetcher:async(url)=>{t+=50;return source(url)===today?good():new Response('',{status:404});}});
  const days=await Promise.all([feed.getDay('SE3',today),feed.getDay('SE3',tomorrow)]);
  m.response(days);assert.equal(summaries.length,1);
  const a=summaries[0] as Record<string,unknown>;assert.equal(a.attempts,2);assert.equal(a.successes,1);assert.deepEqual(a.errors,{'not-found':1});assert.deepEqual(a.availability,{complete:0,partial:1,unavailable:0});
  assert.equal('publicationUnknown' in a,false);assert.equal(JSON.stringify(a).includes('SE3'),false);assert.equal(JSON.stringify(a).includes(today),false);
  t+=1000;let cached=await Promise.all([feed.getDay('SE3',today),feed.getDay('SE3',tomorrow)]);m.response(cached);assert.equal(summaries.length,1);
  t+=60000;cached=await Promise.all([feed.getDay('SE3',today),feed.getDay('SE3',tomorrow)]);m.response(cached);assert.equal(summaries.length,2);
  const rest=summaries[1] as Record<string,unknown>;assert.equal(rest.cacheHits,2);assert.equal(rest.cooldownHits,2);assert.equal((rest.fetchAgeMs as {samples:number}).samples,2);
});
test('browser respects partial and 503 responses, never retries upstream after 503 and reports unknown publication',async()=>{
  let t=base,calls=0,all=false;
  const loader=createPriceLoader({now:()=>t,fetcher:async(input)=>{calls++;assert.equal(input,'/api/prices?zone=SE3');return all?response(false,503):response(true);}});
  const [a,b]=await Promise.all([loader.load('SE3'),loader.load('SE3')]);assert.equal(a,b);assert.equal(calls,1);assert.equal(a.days[0].status,'available');assert.equal(a.days[1].reason,'not-found');
  const label=describeFreshness(a.days,a);assert.match(label,/cached/);assert.match(label,/10 min old/);assert.match(label,/publication time not provided/);
  t+=30000;all=true;const bad=await loader.load('SE3');assert.equal(bad.days.every(d=>d.status==='unavailable'),true);assert.equal(bad.mode,'server');assert.ok(bad.days.every(d=>d.reason==='not-found'));assert.equal(bad.responseAt,new Date(base+10*60000).toISOString());assert.equal(calls,2);
  t+=299999;await loader.load('SE3');assert.equal(calls,2);
});
test('browser limits missing-route or transport-error fallback to one request per day and reuses result',async()=>{
  for(const kind of ['404','transport']){
    let calls=0,t=base;const loader=createPriceLoader({now:()=>t,fetcher:async(input)=>{
      calls++;if(input.startsWith('/')){if(kind==='404')return new Response('',{status:404});throw Error('network');}
      return source(input)===today?good():new Response('',{status:404});
    }});
    const result=await loader.load('SE3');assert.equal(result.mode,'direct');assert.equal(result.days[0].status,'available');assert.equal(result.days[1].status,'unavailable');assert.equal(calls,3);
    await loader.load('SE3');t+=299999;await loader.load('SE3');assert.equal(calls,3);
    t++;await loader.load('SE3');assert.equal(calls,5); // fresh server attempt + only unavailable day re-fetched
  }
});
test('browser reports rate-limited/malformed responses without direct retries or false metadata',async()=>{
  let calls=0,t=base,state='rate';
  const loader=createPriceLoader({now:()=>t,fetcher:async(input)=>{calls++;assert.ok(input.startsWith('/api/'));if(state==='rate')return new Response('',{status:429});if(state==='malformed')return Response.json({days:null});return Response.json({zone:'SE3',days:[meta(today,true,'untrusted'),meta(tomorrow,false)],responseAt:'bad'});}});
  assert.equal((await loader.load('SE3')).days[0].reason,'rate-limited');t+=300000;state='malformed';
  assert.equal((await loader.load('SE3')).days[0].status,'unavailable');t+=300000;state='metadata';
  const goodSlots=await loader.load('SE3');assert.equal(goodSlots.days[0].status,'available');assert.equal(goodSlots.days[0].fetchedAt,null);
  assert.match(describeFreshness(goodSlots.days,goodSlots),/fetch time unknown/);assert.equal(calls,3);
});

test('complete successful response describes both actual source fetch dates without inventing publication',async()=>{
  const loader=createPriceLoader({now:()=>base,fetcher:async()=>response(true,200,true)});
  const result=await loader.load('SE3');assert.equal(result.days.every(d=>d.status==='available'),true);
  const label=describeFreshness(result.days,result);assert.match(label,/2026-12-24: fetched/);assert.match(label,/2026-12-25: fetched/);assert.match(label,/API response/);assert.match(label,/Upstream publication time not provided/);
});

test('non-JSON or malformed 503 remains a service outage, unlike malformed 200, without direct fallback',async()=>{
  for(const [status,body,reason] of [[503,'<html>Service unavailable</html>','server-unavailable'],[503,'{"days":null}','server-unavailable'],[200,'<html>Unexpected body</html>','invalid-data']] as const){
    let calls=0;
    const loader=createPriceLoader({now:()=>base,fetcher:async(input)=>{
      calls++;assert.equal(input,'/api/prices?zone=SE3');
      return new Response(body,{status,headers:{'content-type':body.startsWith('<')?'text/html':'application/json'}});
    }});
    const result=await loader.load('SE3');
    assert.equal(result.mode,'unavailable');assert.equal(result.responseAt,null);
    assert.ok(result.days.every(d=>d.status==='unavailable'&&d.reason===reason&&d.slots.length===0));
    const label=describeFreshness(result.days,result);
    assert.match(label,status===503?/price service unavailable/:/price data invalid or unavailable/);
    await loader.load('SE3');assert.equal(calls,1);
  }
});
