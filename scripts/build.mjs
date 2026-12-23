import {readFileSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
mkdirSync('dist/server',{recursive:true});
// Netlify can restore generated files from a previous deploy. Never publish stale artifacts.
rmSync('dist/public',{recursive:true,force:true});
mkdirSync('dist/public',{recursive:true});
const src=n=>readFileSync('src/'+n,'utf8');
const js=n=>stripTypeScriptTypes(src(n),{mode:'transform'}).replace(/(['"]\.\/[^'"]+)\.ts(['"])/g,'$1.js$2');
const assets={HTML:src('index.html'),CSS:src('style.css'),CLIENT:js('client.ts'),LOGIC:js('prices.ts'),REMINDERS:js('reminders.ts'),NOTIFY_WORKER:js('notify-worker.ts')};
const publicAssets = { 'index.html': assets.HTML, 'style.css': assets.CSS, 'client.js': assets.CLIENT, 'prices.js': assets.LOGIC, 'reminders.js': assets.REMINDERS, 'notify-worker.js': assets.NOTIFY_WORKER };
for (const [file, body] of Object.entries(publicAssets)) writeFileSync('dist/public/'+file,body);
const constants=Object.entries(assets).map(([k,v])=>'const '+k+'='+JSON.stringify(v)+';').join('\n');
const worker=js('server.ts').replace(/^import .*?;\n/gm,'');
writeFileSync('dist/server/index.js',assets.LOGIC+'\n'+constants+'\n'+worker);
