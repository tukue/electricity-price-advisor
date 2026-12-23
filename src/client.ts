import {bestWindows, nextWindow, normalizePostcode, zoneForPostcode, decodeSlots, swedishDate, dayAfter,isZone} from './prices.js';
import type {Slot,Zone,Window} from './prices.js';
import {APPLIANCES,LIVE_APPLIANCES,applianceSlots,applianceNote,isAppliance,makeReminder,readReminders,reminderState,collectDue,calendarEvent} from './reminders.js';
import type {Appliance,Reminder} from './reminders.js';
const $=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
const postcode=$<HTMLInputElement>('postcode'),zone=$<HTMLSelectElement>('zone'),form=$<HTMLFormElement>('form'),status=$('status'),cards=$('cards'),chart=$('chart'),btn=form.querySelector('button')!;
const time=(x:string)=>new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Stockholm',weekday:'short',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(x));
const number=(x:number)=>new Intl.NumberFormat('sv-SE',{maximumFractionDigits:2,minimumFractionDigits:2}).format(x);
const text=(tag:string,str:string,cls?:string)=>{const e=document.createElement(tag);e.textContent=str;if(cls)e.className=cls;return e};
function locationLabel(){let pc=normalizePostcode(postcode.value),found=zoneForPostcode(pc);
  if(found){zone.value=found;$('location').textContent=found+' · mapped from postcode prefix';}else {if(pc)zone.value='';$('location').textContent=!pc?'Select your electricity zone.':/^\d{5}$/.test(pc)?'Zone uncertain for this postcode. Check your grid invoice and select the correct zone.':'Enter a five-digit Swedish postcode or leave blank.';}}
postcode.addEventListener('change',locationLabel);
zone.addEventListener('change',()=>{if(zoneForPostcode(postcode.value)&&zone.value!==zoneForPostcode(postcode.value)){postcode.value='';$('location').textContent='Electricity zone selected manually.';}});
const appliance=$<HTMLSelectElement>('appliance');
const durationInput=$<HTMLSelectElement>('duration'),energyInput=$<HTMLInputElement>('kwh');
const STORAGE='electricity-advisor-reminders-v1';
let reminders:Reminder[]=[];let storageAvailable=true;
try{reminders=readReminders(localStorage.getItem(STORAGE));}catch{storageAvailable=false;}
let notificationWorker:ServiceWorkerRegistration|undefined;
const notificationStatus=$('notification-status'),alertBox=$('reminder-alert');
function notice(message:string){alertBox.className='reminder-alert';alertBox.textContent=message;}
function saveLocal(){try{localStorage.setItem(STORAGE,JSON.stringify(reminders));}catch{storageAvailable=false;}}
function action(label:string,fn:()=>void){const b=document.createElement('button');b.type='button';b.className='secondary';b.textContent=label;b.addEventListener('click',fn);return b;}
function message(r:Reminder){return `${APPLIANCES[r.appliance].label} · ${time(r.start)} – ${time(r.end)} · est. ${number(r.cost)} SEK${r.saving!==null&&r.saving>0?' · save '+number(r.saving)+' SEK':''}`;}
function renderReminders(){for(const b of document.querySelectorAll<HTMLButtonElement>('[data-reminder-id]'))b.textContent=reminders.some(r=>r.id===b.dataset.reminderId)?'Reminder saved':'Save reminder';const container=$('reminders');container.replaceChildren();if(!reminders.length){container.append(text('p','No reminders yet. Choose Save reminder on any recommended time.','hint'));return;}
 for(const r of [...reminders].sort((a,b)=>Date.parse(a.start)-Date.parse(b.start))){const card=document.createElement('article');card.className='reminder-card';const state=reminderState(r,Date.now());card.append(text('strong',APPLIANCES[r.appliance].label+' · '+r.zone),text('p',time(r.start)+' – '+time(r.end)),text('p','Estimated spot cost: '+number(r.cost)+' SEK'+(r.saving!==null&&r.saving>0?' · save '+number(r.saving)+' SEK':'')),text('p',state==='due'?'Starts within 15 minutes':state==='started'?'Window in progress; full run may no longer fit':state==='expired'?'Window ended':'Reminder scheduled for '+time(new Date(Date.parse(r.start)-15*60000).toISOString()),'hint'));
 const controls=document.createElement('div');controls.className='reminder-actions';if(state==='upcoming'||state==='due')controls.append(action('Add to calendar',()=>{const url=URL.createObjectURL(new Blob([calendarEvent(r,Date.now())],{type:'text/calendar'}));const a=document.createElement('a');a.href=url;a.download='electricity-reminder.ics';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}));controls.append(action('Remove',()=>{reminders=reminders.filter(x=>x.id!==r.id);saveLocal();renderReminders();notice('Reminder removed. If you imported a calendar event, remove it there too.');}));card.append(controls);container.append(card);}
}
async function deviceAlert(r:Reminder){try{if(typeof Notification==='undefined'||Notification.permission!=='granted')return;const title='Low-price window starts soon';if(notificationWorker)await notificationWorker.showNotification(title,{body:message(r),tag:r.id});else new Notification(title,{body:message(r),tag:r.id});}catch{/* In-app alert remains available. */}}
function checkDue(){const due=collectDue(reminders,Date.now());if(!due.length)return;for(const r of due)r.notified=true;saveLocal();notice('Starting soon: '+due.map(message).join(' | '));for(const r of due)void deviceAlert(r);renderReminders();}
function saveReminder(kind:Appliance,z:Zone,w:Window,kwh:number,earliest:Window|null,button:HTMLButtonElement){try{const r=makeReminder(kind,z,w,kwh,Date.now(),earliest);if(!reminders.some(x=>x.id===r.id)){reminders=reminders.filter(x=>reminderState(x,Date.now())!=='expired');if(reminders.length>=30)throw Error('Remove an old reminder first.');reminders.push(r);saveLocal();}button.textContent='Reminder saved';notice(storageAvailable?'Saved: '+message(r)+'. We’ll alert you 15 minutes before the start while the app stays open.':'Saved for this open page only; browser storage is unavailable. Use Add to calendar for later.');renderReminders();checkDue();}catch(e){notice(e instanceof Error?e.message:'Unable to save reminder.');}}
function reminderButton(kind:Appliance,z:Zone,w:Window,kwh:number,earliest:Window|null){const b=action('Save reminder',()=>saveReminder(kind,z,w,kwh,earliest,b));b.dataset.reminderId=`${kind}:${z}:${Date.parse(w.start)}:${Date.parse(w.end)}`;if(reminders.some(r=>r.id===b.dataset.reminderId))b.textContent='Reminder saved';return b;}
$('notifications').addEventListener('click',async()=>{if(typeof Notification==='undefined'||!window.isSecureContext){notificationStatus.textContent='Device notifications are unavailable here. In-app and calendar reminders still work.';return;}try{const permission=await Notification.requestPermission();if(permission!=='granted'){notificationStatus.textContent='Device notifications were not enabled. In-app and calendar reminders still work.';return;}if('serviceWorker' in navigator){try{notificationWorker=await navigator.serviceWorker.register('/notify-worker.js');notificationWorker=await navigator.serviceWorker.ready;}catch{/* Desktop constructor can be used if supported. */}}notificationStatus.textContent='Device alerts enabled where supported. Keep this page open; use your calendar if you close it.';}catch{notificationStatus.textContent='Device notification setup failed. In-app and calendar reminders still work.';}});
if('serviceWorker' in navigator&&typeof Notification!=='undefined'&&Notification.permission==='granted')void navigator.serviceWorker.register('/notify-worker.js').then(()=>navigator.serviceWorker.ready).then(r=>{notificationWorker=r;}).catch(()=>{});
window.addEventListener('storage',e=>{if(e.key===STORAGE){reminders=readReminders(e.newValue);renderReminders();checkDue();}});
window.addEventListener('focus',()=>{renderReminders();checkDue();});
document.addEventListener('visibilitychange',()=>{if(!document.hidden){renderReminders();checkDue();void run();}});
window.setInterval(checkDue,15000);
window.setInterval(()=>{if(!document.activeElement?.closest('#reminders'))renderReminders();},60000);
appliance.addEventListener('change',()=>{if(isAppliance(appliance.value)){const setting=APPLIANCES[appliance.value];durationInput.value=String(setting.minutes);energyInput.value=String(setting.kwh);}});
function renderAppliances(slots:Slot[],z:Zone,now:number,unavailable:boolean){const panel=$('appliance-recommendations');panel.replaceChildren();$('live-status').textContent=z+' · '+(unavailable?'Some dates not published yet · ':'')+'Updated '+time(new Date(now).toISOString())+' (Stockholm time)';for(const kind of LIVE_APPLIANCES){const p=APPLIANCES[kind],eligible=applianceSlots(kind,slots),w=bestWindows(eligible,p.minutes,now)[0],card=document.createElement('article');card.className='appliance-card';card.append(text('h3',p.label),text('p',`${p.minutes} min · ${p.kwh} kWh estimate`,'hint'));if(w){const earliest=nextWindow(eligible,p.minutes,now),cost=w.average*1.25*p.kwh,saving=earliest?Math.max(0,(earliest.average-w.average)*1.25*p.kwh):0;card.append(text('p',time(w.start)+' – '+time(w.end),'recommendation'),text('p',number(cost)+' SEK','price'),text('p',saving>0?'Est. spot cost · save '+number(saving)+' SEK vs earliest run':'Lowest available spot cost','hint'),reminderButton(kind,z,w,p.kwh,earliest));}else card.append(text('p','No complete future window published.','hint'));card.append(text('p',applianceNote(kind),'hint'));panel.append(card);}}
type Day={date:string,status:string,slots:Slot[]}; 
async function direct(z:Zone):Promise<Day[]>{
 const date=swedishDate(new Date());return await Promise.all([date,dayAfter(date)].map(async d=>{
 try{const r=await fetch('https://www.elprisetjustnu.se/api/v1/prices/'+d.slice(0,4)+'/'+d.slice(5)+'_'+z+'.json',{signal:AbortSignal.timeout(8000)});if(!r.ok)throw Error('Feed unavailable');return {date:d,status:'available',slots:decodeSlots(await r.json(),d)};}catch{return {date:d,status:'unavailable',slots:[]};}
 }));
}
let requestId=0;
async function run(){
 const request=++requestId;
 cards.replaceChildren();$('appliance-recommendations').replaceChildren();$('live-status').textContent='Refreshing recommendations…';chart.replaceChildren();$('freshness').textContent='';status.textContent='Fetching open price data…';btn.disabled=true;
 try{const chosen=zone.value;if(!isZone(chosen))throw Error('Select an electricity zone');
  const pc=normalizePostcode(postcode.value);if(pc&&!/^\d{5}$/.test(pc))throw Error('Enter a valid five-digit postcode or leave it blank.');
  const horizon=$<HTMLSelectElement>('horizon').value;const duration=Number(durationInput.value),energy=Number(energyInput.value),kind=isAppliance(appliance.value)?appliance.value:'custom';
  let days:Day[];try{const r=await fetch('/api/prices?zone='+chosen);if(!r.ok)throw Error('Server unavailable');days=(await r.json()).days;}catch{days=await direct(chosen);}
  if(request!==requestId)return;
  const eligible=(horizon==='today'?days.slice(0,1):horizon==='tomorrow'?days.slice(1):days);
  const slots=eligible.flatMap(d=>d.slots);renderAppliances(slots,chosen,Date.now(),eligible.some(d=>d.status!=='available'));if(!slots.length)throw Error('Price data is not available for the selected day. Try a different day or return later.');
  if(!Number.isFinite(energy)||energy<.1||energy>200)throw Error('Enter energy use between 0.1 and 200 kWh.');
  const now=Date.now();
  const taskSlots=applianceSlots(kind,slots);
  const choices=bestWindows(taskSlots,duration,now);
  status.textContent=eligible.some(d=>d.status!=='available')?'Some selected dates are unavailable. Results use published intervals only.':'Ranked by lowest average spot price in available future intervals.';
  if(kind==='cooking'||kind==='home')status.textContent+=' For attended home tasks, only 07:00–21:00 Stockholm time is considered.';
  $('heading').textContent=chosen+' · '+(horizon==='tomorrow'?'Tomorrow':'Upcoming windows');
  if(!choices.length){cards.append(text('p','No remaining complete window for this duration. Try tomorrow or a shorter run.'));return;}
  const immediate=nextWindow(taskSlots,duration,now);
  if(immediate&&immediate.start!==choices[0].start){const saving=(immediate.average-choices[0].average)*1.25*energy;const box=document.createElement('p');box.className='saving';box.textContent='Potential spot-price saving vs earliest available run: '+number(Math.max(0,saving))+' SEK.';cards.append(box);}
  for(const [i,w] of choices.entries()){const box=document.createElement('article');box.className=i===0?'result best':'result';box.append(text('h3',i===0?'Best available time: '+APPLIANCES[kind].label:'Alternative '+i),text('p',time(w.start)+' – '+time(w.end)),text('p',number(w.average*1.25)+' SEK/kWh','price'),text('p','Estimated spot cost: '+number(w.average*1.25*energy)+' SEK for '+energy+' kWh'),text('p','Assumes even energy use during the run; VAT included.','hint'),reminderButton(kind,chosen,w,energy,immediate));cards.append(box);}
  chart.append(text('p','Quarter-hour price trend · selected days','hint'));
  const all=slots.map(s=>s.price),lo=Math.min(...all),hi=Math.max(...all);const bars=document.createElement('canvas');bars.width=700;bars.height=150;bars.setAttribute('role','img');bars.setAttribute('aria-label','Spot price trend, lowest '+number(lo)+' and highest '+number(hi)+' SEK/kWh excluding VAT');bars.style.width='100%';
  const ctx=bars.getContext('2d');if(ctx){const bw=bars.width/all.length;all.forEach((v,i)=>{const h=18+125*(hi===lo?.5:(v-lo)/(hi-lo));ctx.fillStyle=v<=choices[0].average?'#0f775a':'#b0d1c0';ctx.fillRect(i*bw,150-h,Math.max(1,bw-1),h)});chart.append(bars);chart.append(text('p',time(slots[0].start)+' · '+time(slots.at(-1)!.end)+' | Range '+number(lo*1.25)+'–'+number(hi*1.25)+' SEK/kWh incl. VAT','hint'));}
  $('freshness').textContent='Price dates: '+eligible.filter(d=>d.status==='available').map(d=>d.date).join(', ')+' · Retrieved '+new Date().toLocaleString('en-GB',{timeZone:'Europe/Stockholm'});
 }catch(e){if(request===requestId){status.textContent=e instanceof Error?e.message:'Unable to load prices. Try again.';if(!$('appliance-recommendations').children.length)$('live-status').textContent=status.textContent;}}finally{if(request===requestId)btn.disabled=false;}
}
form.addEventListener('submit',e=>{e.preventDefault();void run()});locationLabel();renderReminders();checkDue();void run();window.setInterval(()=>void run(),5*60*1000);zone.addEventListener('change',()=>void run());postcode.addEventListener('change',()=>void run());$('horizon').addEventListener('change',()=>void run());appliance.addEventListener('change',()=>void run());durationInput.addEventListener('change',()=>void run());energyInput.addEventListener('change',()=>void run());
