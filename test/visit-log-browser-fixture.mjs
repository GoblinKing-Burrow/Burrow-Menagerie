// Isolated browser acceptance: sample data only, no live API or resident writes.
// node test/visit-log-browser-fixture.mjs [port] [path/to/base/ui/control.js]
// ?before serves all three UI modules from that snapshot. ?write-error fails the first mutation.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url));
const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Visit Log isolated acceptance</title><style>
:root{color-scheme:dark;--line:#443553;--accent:#b788f7;--panel:#11141c;--panel-2:#251c35;--surface-input:#0b0e14;--text:#e9e5f1;--muted:#a8a1b6}*{box-sizing:border-box}body{margin:0;background:#0a0d12;color:var(--text);font:14px system-ui,sans-serif;display:flex;flex-direction:column;height:100dvh}nav{height:64px;flex-shrink:0;display:flex;justify-content:center;align-items:center;gap:28px;border-bottom:1px solid var(--line);font-size:11px;letter-spacing:.06em}nav strong{padding:12px;border:1px solid var(--accent);border-radius:7px}main{padding:26px;margin:8px;border:1px solid var(--line);border-radius:9px;background:var(--panel);flex:1;min-height:0}footer{font-size:11px;color:var(--muted);padding:8px;text-align:center}button:hover{filter:brightness(1.2)}@media(max-width:600px){nav{gap:12px;height:48px}nav span:nth-child(-n+2){display:none}main{padding:10px}}
</style></head><body><nav><span>CHAT</span><span>TASKS</span><span>ARCHIVE</span><strong>MENAGERIE</strong><span>SETTINGS</span></nav><main></main><footer>Isolated Visit Log fixture · Sample records only · No live data or writes</footer><script type="module">
const params=new URLSearchParams(location.search);
const {mountControl}=await import('/'+(params.has('before')?'before':'ui')+'/control.js');
const residents=[{agentId:'kerning',name:'Kerning'},{agentId:'gerald',name:'Gerald'}];
const entries=Array.from({length:55},(_,i)=>({id:'visit-'+i,visitorAgentId:i%2?'hatchet':'smatchet',agentId:'kerning',createdAt:new Date(Date.UTC(2026,10,9,15,30-i)).toISOString(),summary:i===0?'We spent a quiet afternoon comparing shell displays. Kerning chose a wider space around the little spiral shell.\\n\\nWe left the next arrangement undecided so he could think about it.':'A sample visit to compare sketches and catch up. These are isolated layout fixtures, not resident history.',unfinished:i===0?'Bring the two display sketches next time; the final arrangement is still open.':undefined,source:{sessionId:'sample-visit-session',runId:'sample-run-'+i}}));
let failed=false, writeFailed=false;window.calls=[];
const notebooks=new Map(residents.map(r=>[r.agentId,[{id:'note-1',title:'Room for the little shell',text:'Leave a little more space around the spiral shell so its colors catch the light.',writtenBy:{kind:'operator'},updatedAt:'2026-11-09T16:00:00Z'},{id:'note-2',title:'A sketch for next time',text:'Try the arrangement near the window.',writtenBy:{kind:'agent',agentId:r.agentId},updatedAt:'2026-11-09T17:00:00Z'}]]));
mountControl({root:document.querySelector('main'),api:async(url,init)=>{
 window.calls.push({url,method:init.method});await new Promise(r=>setTimeout(r,120));
 if(init.method!=='GET'){
   const payload=JSON.parse(init.body);
   if(params.has('write-error')&&!writeFailed){writeFailed=true;return {ok:false,error:'Connection interrupted. Please try again.'};}
   const parts=url.split('/'), agentId=decodeURIComponent(parts[2]);
   if(init.method==='POST'&&parts[3]==='visit-log'){
     const entry={id:'operator-visit-'+window.calls.length,agentId,visitedOn:payload.visitedOn,summary:payload.summary,source:{kind:'operator'},createdAt:'2026-11-22T19:00:00Z'};
     entries.unshift(entry);return {ok:true,entry};
   }
   if(init.method==='DELETE'&&parts[3]==='notebook'){
     const entryId=decodeURIComponent(parts[4]),notes=notebooks.get(agentId);
     notebooks.set(agentId,notes.filter(n=>n.id!==entryId));return {ok:true,deleted:true,entryId};
   }
   throw Error('Unexpected fixture write');
 }
 if(url.startsWith('/visit-log?')){
   if(params.has('error')&&!failed){failed=true;return {ok:false,error:'Visit log is temporarily unavailable.'};}
   const q=new URLSearchParams(url.split('?')[1]);
   const data=entries.filter(e=>e.agentId===q.get('agentId')&&(!params.has('empty')||e.source.kind==='operator'));
   const offset=q.has('cursor')?data.findIndex(e=>e.id===q.get('cursor'))+1:0;
   const page=data.slice(offset,offset+50);
   return {ok:true,entries:page,nextCursor:offset+page.length<data.length?page.at(-1).id:null};
 }
 if(url==='/residents')return {ok:true,residents};
 return {ok:true,resident:residents.find(r=>url.endsWith(r.agentId)),notebook:notebooks.get(decodeURIComponent(url.split('/').at(-1))),inventory:[{id:'shell',name:'Little spiral shell',description:'A sample inventory item.',quantity:1}]};
}});
</script></body></html>`;
const server=http.createServer(async(req,res)=>{try{
 const pathname=new URL(req.url,'http://fixture').pathname;
 if(pathname==='/'){res.setHeader('content-type','text/html');res.end(html);return;}
 const match=/^\/(ui|before)\/(control|shared|visit-log)\.js$/.exec(pathname);
 if(!match || (match[1]==='before' && !process.argv[3])){res.writeHead(404).end();return;}
 const file=match[1]==='ui'?join(root,'ui',match[2]+'.js'):match[2]==='control'?process.argv[3]:join(dirname(process.argv[3]),match[2]+'.js');
 res.setHeader('content-type','text/javascript');res.end(await readFile(file));
}catch(error){res.writeHead(500).end(error.message);}});
server.listen(Number(process.argv[2]||5189),'0.0.0.0',()=>console.log('Isolated Visit Log fixture listening on '+server.address().port));
