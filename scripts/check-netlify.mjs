import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import worker from '../dist/server/index.js';
import prices, {config} from '../netlify/functions/prices.mjs';
import {swedishDate,dayAfter} from '../dist/public/prices.js';
const origin='https://electricity.test';
const files=['index.html','style.css','client.js','prices.js','feed.js','price-client.js','reminders.js','notify-worker.js'];
assert.deepEqual((await readdir('dist/public')).sort(),files.sort());
for(const file of files){
  const res=await worker.fetch(new Request(origin+(file==='index.html'?'/':'/'+file)));
  assert.equal(res.status,200);
  assert.equal(await res.text(),await readFile('dist/public/'+file,'utf8'));
}
assert.equal(config.path,'/api/prices');
assert.equal((await prices(new Request(origin+'/api/prices?zone=invalid'))).status,400);
assert.equal((await prices(new Request(origin+'/api/prices',{method:'POST'}))).status,405);
// Generate complete synthetic Stockholm days, including DST boundaries, without external traffic.
function midnight(day){
  const center=Date.parse(day+'T00:00:00Z');
  for(let t=center-3*3600000;t<=center+3*3600000;t+=900000){
    if(swedishDate(new Date(t))===day&&swedishDate(new Date(t-1))!==day)return t;
  }
  throw Error('Could not resolve day boundary');
}
const original=globalThis.fetch;let calls=0;
const today=swedishDate(new Date());
try{
  globalThis.fetch=async (url)=>{
    calls++;const u=new URL(String(url));assert.equal(u.hostname,'www.elprisetjustnu.se');
    const match=u.pathname.match(/\/prices\/(\d{4})\/(\d{2}-\d{2})_(SE[1-4])\.json$/);
    assert.ok(match);
    const day=match[1]+'-'+match[2];
    if(match[3]==='SE1')return Response.json([{price:1}]);
    if(day!==today)return new Response('Not published',{status:404});
    const start=midnight(day),end=midnight(dayAfter(day));
    return Response.json(Array.from({length:(end-start)/900000},(_,i)=>({time_start:new Date(start+i*900000).toISOString(),time_end:new Date(start+(i+1)*900000).toISOString(),SEK_per_kWh:.5})));
  };
  const res=await prices(new Request(origin+'/api/prices?zone=SE4'));
  assert.equal(res.status,200);assert.equal(res.headers.get('cache-control'),'no-store');
  const data=await res.json();assert.equal(data.zone,'SE4');assert.equal(data.days[0].status,'available');assert.equal(data.days[1].status,'unavailable');
  assert.ok([92,96,100].includes(data.days[0].slots.length));
  assert.ok(data.responseAt);assert.ok(data.days[0].fetchedAt);assert.equal(data.days[0].publicationAt,null);assert.equal(data.days[0].retrieval,'upstream');assert.equal(data.days[1].reason,'not-found');
  const cached=await (await prices(new Request(origin+'/api/prices?zone=SE4'))).json();
  assert.equal(cached.days[0].retrieval,'cache');assert.equal(cached.days[0].fetchedAt,data.days[0].fetchedAt);assert.equal(calls,2);
  const invalid=await prices(new Request(origin+'/api/prices?zone=SE1'));assert.equal(invalid.status,503);
  const invalidData=await invalid.json();assert.ok(invalidData.days.every(d=>d.status==='unavailable'&&d.reason==='invalid-data'&&d.slots.length===0));
}finally{globalThis.fetch=original;}
console.log('Netlify static files and same-origin function passed.');
