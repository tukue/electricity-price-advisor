import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
mkdirSync('dist/server',{recursive:true});
const src=n=>readFileSync('src/'+n,'utf8');
const js=n=>stripTypeScriptTypes(src(n),{mode:'transform'});
const assets={HTML:src('index.html'),CSS:src('style.css'),CLIENT:js('client.ts'),LOGIC:js('prices.ts')};
const constants=Object.entries(assets).map(([k,v])=>'const '+k+'='+JSON.stringify(v)+';').join('\n');
const worker=js('server.ts').replace(/^import .*?;\n/gm,'');
writeFileSync('dist/server/index.js',assets.LOGIC+'\n'+constants+'\n'+worker);
