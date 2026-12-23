// A page can display a device notification using this worker on supported mobile browsers.
// This worker has no background scheduler and deliberately does not intercept requests.
const worker = self as unknown as {
  addEventListener(type:'notificationclick',listener:(event:{notification:{close():void};waitUntil(p:Promise<unknown>):void})=>void):void;
  clients:{openWindow(url:string):Promise<unknown>};
};
worker.addEventListener('notificationclick',event=>{event.notification.close();event.waitUntil(worker.clients.openWindow('/'));});
