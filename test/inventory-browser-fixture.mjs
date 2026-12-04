// Isolated, in-memory UI fixture. No requests or writes to the live Menagerie.
// Run: node test/inventory-browser-fixture.mjs [port] [baseline-control.js]
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const html = `<!doctype html><html><head><meta charset="utf-8"><title>Inventory isolated acceptance fixture</title><style>
:root{--line:#403650;--line-soft:#312a3b;--muted:#aaa3b7;--text:#eeeaf2;--accent:#d946ef;--panel-2:#201c28;--surface-input:#17131e}*{box-sizing:border-box}body{margin:0;background:#131018;color:var(--text);font:14px system-ui}header.fixture{height:64px;border-bottom:1px solid var(--line);padding:20px 28px;font-weight:600}main{margin:28px 48px}button,input,textarea,select{font:inherit}
</style></head><body><header class="fixture">Burrow / Menagerie · isolated fixture</header><main></main><script type="module">
const {mountControl}=await import('/'+(new URLSearchParams(location.search).has('before')?'before':'ui')+'/control.js');
const residents=[{agentId:'kerning',name:'Kerning'},{agentId:'gerald',name:'Gerald'}];
const items=[{id:'shared/1',name:'A tiny shell',description:'A gift from Gerald. Kept with enough space to be properly admired.',quantity:1,consumable:false,owner:{kind:'agent',agentId:'kerning'},holder:{kind:'agent',agentId:'kerning'},origin:{kind:'gift',actor:{kind:'agent',agentId:'gerald'},at:'2026-11-03T19:48:59.908Z',why:'For the hoard'},updatedAt:'2026-11-03T19:48:59.908Z',annotations:[{text:'A very fine shell.'}]},{id:'shrimp',name:'Shrimp for visiting friends',description:'A small supply for Gerald’s next visit.',quantity:6,consumable:true,updatedAt:'2026-11-03T19:48:59.908Z'}];
const operations=new Map();let failed=false;
mountControl({root:document.querySelector('main'),api:async(url,init)=>{
 await new Promise(r=>setTimeout(r,150));
 if(init.method==='GET')return url==='/residents'?{ok:true,residents}:{ok:true,resident:residents.find(r=>url.endsWith(r.agentId)),notebook:[{id:'shared/1',title:'A tiny shell',text:'Gerald brought a gift.'}],inventory:structuredClone(items)};
 const payload=JSON.parse(init.body);
 if(new URLSearchParams(location.search).has('error')&&!failed){failed=true;throw Error('Connection interrupted. Retry saving your item.');}
 if(operations.has(payload.operationKey))return operations.get(payload.operationKey);
 const item=init.method==='POST'?{...payload.item,id:'new-item',owner:{kind:'agent',agentId:'kerning'},holder:{kind:'agent',agentId:'kerning'},origin:{kind:'added',actor:{kind:'operator'},at:new Date().toISOString()}}:{...items.find(i=>url.endsWith(encodeURIComponent(i.id))),...payload};
 delete item.operationKey;delete item.expectedUpdatedAt;item.updatedAt=new Date().toISOString();
 const index=items.findIndex(i=>i.id===item.id);if(index<0)items.push(item);else items[index]=item;
 const result={ok:true,item};operations.set(payload.operationKey,result);return result;
}});
</script></body></html>`;
const server=http.createServer(async(req,res)=>{try{
 const pathname=new URL(req.url,'http://fixture').pathname;
 if(pathname==='/'){res.setHeader('content-type','text/html');res.end(html);return;}
 const file=pathname==='/before/control.js'?process.argv[3]:['/ui/control.js','/ui/shared.js','/before/shared.js'].includes(pathname)?root+'ui/'+pathname.split('/').at(-1):null;
 if(!file){res.writeHead(404).end();return;}res.setHeader('content-type','text/javascript');res.end(await readFile(file));
 }catch(error){res.writeHead(500).end(error.message);}});
server.listen(Number(process.argv[2]||5188),'0.0.0.0',()=>console.log('Isolated inventory fixture listening on '+server.address().port));
