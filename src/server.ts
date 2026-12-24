import {isZone, swedishDate, dayAfter} from './prices.js';
import {createPriceFeed,createFeedMetrics} from './feed.ts';
import {HTML, CSS, CLIENT, LOGIC, FEED, PRICE_CLIENT, REMINDERS, NOTIFY_WORKER} from './assets.js';

const metrics=createFeedMetrics(Date.now,summary=>console.info(JSON.stringify({event:'price-feed-aggregate',...summary})));
const feed=createPriceFeed({metrics});
function json(value:unknown,status=200){return Response.json(value,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})}
export default {async fetch(req:Request):Promise<Response>{
  const url=new URL(req.url);
  if(req.method!=='GET')return json({error:'Method not allowed'},405);
  if(url.pathname==='/api/prices'){
    const zone=url.searchParams.get('zone');if(!isZone(zone))return json({error:'Choose a valid electricity zone'},400);
    const today=swedishDate(new Date()),tomorrow=dayAfter(today);
    const days=await Promise.all([feed.getDay(zone,today),feed.getDay(zone,tomorrow)]);
    const available=days.filter(d=>d.status==='available').length;metrics.response(days);
    return json({zone,days,responseAt:new Date().toISOString(),source:'Elpriset just nu'},available?200:503);
  }
  const assets:Record<string,[string,string]>={'/':[HTML,'text/html; charset=utf-8'],'/style.css':[CSS,'text/css; charset=utf-8'],'/client.js':[CLIENT,'text/javascript; charset=utf-8'],'/prices.js':[LOGIC,'text/javascript; charset=utf-8'],'/feed.js':[FEED,'text/javascript; charset=utf-8'],'/price-client.js':[PRICE_CLIENT,'text/javascript; charset=utf-8'],'/reminders.js':[REMINDERS,'text/javascript; charset=utf-8'],'/notify-worker.js':[NOTIFY_WORKER,'text/javascript; charset=utf-8']};
  const item=assets[url.pathname];return item?new Response(item[0],{headers:{'Content-Type':item[1],'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; connect-src 'self' https://www.elprisetjustnu.se; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'"}}):new Response('Not found',{status:404});
}};
