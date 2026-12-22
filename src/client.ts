import {bestWindows, nextWindow, normalizePostcode, zoneForPostcode, decodeSlots, swedishDate, dayAfter,isZone} from './prices.js';
import type {Slot,Zone} from './prices.js';
const $=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
const postcode=$<HTMLInputElement>('postcode'),zone=$<HTMLSelectElement>('zone'),form=$<HTMLFormElement>('form'),status=$('status'),cards=$('cards'),chart=$('chart'),btn=form.querySelector('button')!;
const time=(x:string)=>new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Stockholm',weekday:'short',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(x));
const number=(x:number)=>new Intl.NumberFormat('sv-SE',{maximumFractionDigits:2,minimumFractionDigits:2}).format(x);
const text=(tag:string,str:string,cls?:string)=>{const e=document.createElement(tag);e.textContent=str;if(cls)e.className=cls;return e};
function locationLabel(){let pc=normalizePostcode(postcode.value),found=zoneForPostcode(pc);
  if(found){zone.value=found;$('location').textContent=(pc==='16455'?'Kista · ':'')+found+' · mapped from postcode prefix';}else {if(pc)zone.value='';$('location').textContent=!pc?'Select your electricity zone.':/^\d{5}$/.test(pc)?'Zone uncertain for this postcode. Check your grid invoice and select the correct zone.':'Enter a five-digit Swedish postcode or leave blank.';}}
postcode.addEventListener('change',locationLabel);
zone.addEventListener('change',()=>{if(zoneForPostcode(postcode.value)&&zone.value!==zoneForPostcode(postcode.value)){postcode.value='';$('location').textContent='Electricity zone selected manually.';}});
type Day={date:string,status:string,slots:Slot[]}; 
async function direct(z:Zone):Promise<Day[]>{
 const date=swedishDate(new Date());return await Promise.all([date,dayAfter(date)].map(async d=>{
 try{const r=await fetch('https://www.elprisetjustnu.se/api/v1/prices/'+d.slice(0,4)+'/'+d.slice(5)+'_'+z+'.json',{signal:AbortSignal.timeout(8000)});if(!r.ok)throw Error('Feed unavailable');return {date:d,status:'available',slots:decodeSlots(await r.json(),d)};}catch{return {date:d,status:'unavailable',slots:[]};}
 }));
}
async function run(){
 cards.replaceChildren();chart.replaceChildren();$('freshness').textContent='';status.textContent='Fetching open price data…';btn.disabled=true;
 try{const chosen=zone.value;if(!isZone(chosen))throw Error('Select an electricity zone');
  const pc=normalizePostcode(postcode.value);if(pc&&!/^\d{5}$/.test(pc))throw Error('Enter a valid five-digit postcode or leave it blank.');
  let days:Day[];try{const r=await fetch('/api/prices?zone='+chosen);if(!r.ok)throw Error('Server unavailable');days=(await r.json()).days;}catch{days=await direct(chosen);}
  const horizon=$<HTMLSelectElement>('horizon').value;
  const eligible=(horizon==='today'?days.slice(0,1):horizon==='tomorrow'?days.slice(1):days);
  const slots=eligible.flatMap(d=>d.slots);if(!slots.length)throw Error('Price data is not available for the selected day. Try a different day or return later.');
  const duration=Number($<HTMLSelectElement>('duration').value),energy=Number($<HTMLInputElement>('kwh').value);
  if(!Number.isFinite(energy)||energy<.1||energy>200)throw Error('Enter energy use between 0.1 and 200 kWh.');
  const now=Date.now();
  const choices=bestWindows(slots,duration,now);
  status.textContent=eligible.some(d=>d.status!=='available')?'Some selected dates are unavailable. Results use published intervals only.':'Ranked by lowest average spot price in available future intervals.';
  $('heading').textContent=chosen+' · '+(horizon==='tomorrow'?'Tomorrow':'Upcoming windows');
  if(!choices.length){cards.append(text('p','No remaining complete window for this duration. Try tomorrow or a shorter run.'));return;}
  const immediate=nextWindow(slots,duration,now);
  if(immediate&&immediate.start!==choices[0].start){const saving=(immediate.average-choices[0].average)*1.25*energy;const box=document.createElement('p');box.className='saving';box.textContent='Potential spot-price saving vs earliest available run: '+number(Math.max(0,saving))+' SEK.';cards.append(box);}
  for(const [i,w] of choices.entries()){const box=document.createElement('article');box.className=i===0?'result best':'result';box.append(text('h3',i===0?'Best available time':'Alternative '+i),text('p',time(w.start)+' – '+time(w.end)),text('p',number(w.average*1.25)+' SEK/kWh','price'),text('p','Estimated spot cost: '+number(w.average*1.25*energy)+' SEK for '+energy+' kWh'),text('p','Assumes even energy use during the run; VAT included.','hint'));cards.append(box);}
  chart.append(text('p','Quarter-hour price trend · selected days','hint'));
  const all=slots.map(s=>s.price),lo=Math.min(...all),hi=Math.max(...all);const bars=document.createElement('canvas');bars.width=700;bars.height=150;bars.setAttribute('role','img');bars.setAttribute('aria-label','Spot price trend, lowest '+number(lo)+' and highest '+number(hi)+' SEK/kWh excluding VAT');bars.style.width='100%';
  const ctx=bars.getContext('2d');if(ctx){const bw=bars.width/all.length;all.forEach((v,i)=>{const h=18+125*(hi===lo?.5:(v-lo)/(hi-lo));ctx.fillStyle=v<=choices[0].average?'#0f775a':'#b0d1c0';ctx.fillRect(i*bw,150-h,Math.max(1,bw-1),h)});chart.append(bars);chart.append(text('p',time(slots[0].start)+' · '+time(slots.at(-1)!.end)+' | Range '+number(lo*1.25)+'–'+number(hi*1.25)+' SEK/kWh incl. VAT','hint'));}
  $('freshness').textContent='Price dates: '+eligible.filter(d=>d.status==='available').map(d=>d.date).join(', ')+' · Retrieved '+new Date().toLocaleString('en-GB',{timeZone:'Europe/Stockholm'});
 }catch(e){status.textContent=e instanceof Error?e.message:'Unable to load prices. Try again.';}finally{btn.disabled=false;}
}
form.addEventListener('submit',e=>{e.preventDefault();run()});locationLabel();run();
