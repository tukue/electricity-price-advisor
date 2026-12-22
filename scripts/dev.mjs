import http from 'node:http';
import worker from '../dist/server/index.js';
const port=Number(process.env.PORT??3000);
if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid PORT');
const server=http.createServer(async(req,res)=>{
 try{
   if(!req.url||!req.url.startsWith('/')){res.writeHead(400);res.end('Bad request');return;}
   const response=await worker.fetch(new Request('http://127.0.0.1:'+port+req.url,{method:req.method??'GET'}));
   if(response.status===101)throw Error('Upgrade is not supported');
   res.writeHead(response.status,Object.fromEntries(response.headers));
   res.end(Buffer.from(await response.arrayBuffer()));
 }catch{res.writeHead(500,{'Content-Type':'text/plain'});res.end('Internal server error');}
});
server.listen(port,'127.0.0.1',()=>console.log('Electricity Price Advisor: http://localhost:'+port));
