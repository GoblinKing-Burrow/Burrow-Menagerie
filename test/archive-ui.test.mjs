import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {mountArchive} from '../ui/archive.js';
const tick=()=>new Promise(r=>setTimeout(r,10));
const entry=(id,text='A gift')=>({id,kind:'gift',item:{name:text},from:{kind:'operator'},to:{kind:'agent',agentId:'gerald'},createdAt:'2026-11-03T02:00:00Z',source:{kind:'agent-tool',sessionId:'session-1',runId:'run-1'}});
function setup(api,context={}){const d=new JSDOM('<div id="root"></div>');globalThis.document=d.window.document;const root=document.getElementById('root');const calls=[];const mount=mountArchive({root,date:'2026-11-02',timeZone:'America/New_York',...context,api:async(p,i)=>{calls.push([p,i]);return p==='/archive/participants'?{ok:true,complete:true,participants:[{agentId:'gerald',name:'Gerald'},{agentId:'older-agent'}]}:api(p,i);}});return {d,root,calls,mount};}
const button=(root,label)=>[...root.querySelectorAll('button')].find(n=>n.textContent===label);
test('host owns date, names and details are readable; all calls remain GET',async()=>{
 const x=setup(async()=>({ok:true,entries:[entry('a')],hasMore:false}));await tick();
 assert.equal(x.root.querySelector('input[type=date]'),null);
 assert.match(x.calls[0][0],/date=2026-11-02&timeZone=America%2FNew_York/);
 assert.match(x.root.textContent,/Gerald/);assert.ok(x.root.querySelector('option[value=older-agent]'));assert.match(x.root.textContent,/Nov 2, 2026/);
 assert.match(x.root.querySelector('details').textContent,/session-1/);
 const select=x.root.querySelector('select');select.value='gerald';select.dispatchEvent(new x.d.window.Event('change'));await tick();assert.match(x.calls.at(-1)[0],/agentId=gerald/);
 x.mount.update({date:'2026-11-03',timeZone:'Asia/Kolkata'});await tick();assert.match(x.calls.at(-1)[0],/date=2026-11-03&timeZone=Asia%2FKolkata/);
 button(x.root,'Dreams').click();await tick();assert.match(x.calls.at(-1)[0],/^\/archive\/dreams\?.*date=2026-11-03/);assert.match(x.root.textContent,/separate from native Dreams/);
 assert.ok(x.calls.every(([,i])=>i.method==='GET'));x.mount.unmount();assert.equal(x.root.textContent,'');assert.ok(x.calls[0][1].signal.aborted);
});
test('pagination failure retains records; Retry appends once and stale requests do not overwrite newer day',async()=>{
 let fail=true,resolveOld;
 const x=setup(async p=>{if(p.includes('2026-11-04'))return new Promise(r=>resolveOld=r);if(p.includes('cursor=')){if(fail)throw Error('offline');return {ok:true,entries:[entry('b','Second')],hasMore:false};}return {ok:true,entries:[entry('a','First')],hasMore:true,nextCursor:'a'};});await tick();
 button(x.root,'Load more').click();await tick();assert.match(x.root.textContent,/First/);assert.match(x.root.textContent,/offline/);fail=false;button(x.root,'Retry').click();await tick();assert.equal(x.root.querySelectorAll('.ma-row').length,2);assert.equal(x.calls.filter(([p])=>p.includes('cursor=')).length,2);
 x.mount.update({date:'2026-11-04',timeZone:'UTC'});x.mount.update({date:'2026-11-05',timeZone:'UTC'});await tick();resolveOld({ok:true,entries:[entry('old','Stale')],hasMore:false});await tick();assert.doesNotMatch(x.root.textContent,/Stale/);assert.match(x.calls.at(-1)[0],/date=2026-11-05/);x.mount.unmount();
});
test('legacy timezone explicit, safe text, all dates and empty state',async()=>{
 const x=setup(async()=>({ok:true,entries:[entry('x','<img src=x onerror=alert(1)>')],hasMore:false}),{timeZone:undefined});await tick();assert.match(x.root.textContent,/UTC \(legacy Archive timezone\)/);assert.equal(x.root.querySelector('img'),null);x.mount.update({date:'',timeZone:'UTC'});await tick();assert.doesNotMatch(x.calls.at(-1)[0],/date=|timeZone=/);x.mount.unmount();
 const y=setup(async()=>({ok:true,entries:[],hasMore:false}));await tick();assert.match(y.root.textContent,/No gifts, loans & returns/);assert.ok(button(y.root,'Load more').hidden);y.mount.unmount();
});
test('failed participant catalog is explicitly incomplete and retries independently',async()=>{
 const d=new JSDOM('<div id="root"></div>');globalThis.document=d.window.document;const root=document.getElementById('root');let fail=true;let reads=0;
 const mount=mountArchive({root,date:'2026-11-02',timeZone:'UTC',api:async p=>{
  if(p==='/archive/participants'){if(fail)throw Error('offline');return {ok:true,complete:true,participants:[{agentId:'older-agent',name:'Older resident'}]};}
  reads++;return {ok:true,entries:[entry('a')],hasMore:false};
 }});await tick();assert.equal(root.querySelector('select').disabled,true);fail=false;button(root,'Retry participant list').click();await tick();assert.equal(reads,1);assert.ok(root.querySelector('option[value=older-agent]'));assert.equal(root.querySelector('select').disabled,false);mount.unmount();
});

test('integrated Archive owns controls and complete search/participant/category updates',async()=>{
 const headers=[];
 const x=setup(async()=>({ok:true,entries:[entry('a')],hasMore:false}),{configureHeader:config=>headers.push(config),filters:{search:'',participantId:'',category:''}});await tick();
 assert.equal(x.root.querySelector('select,input,.ma-categories'),null);
 assert.equal(x.root.querySelector('h2')?.textContent,'A gift');
 assert.equal(x.root.querySelector('.ma-day'),null);
 assert.equal(headers.at(-1).participantsDisabled,false);
 assert.ok(headers.at(-1).participants.some(p=>p.id==='older-agent'));
 assert.equal(headers.at(-1).searchMaxLength,500);
 const before=x.calls.length;
 x.mount.update({date:'2026-11-02',timeZone:'America/New_York',filters:{search:'',participantId:'',category:'gifts'}});await tick();assert.equal(x.calls.length,before,'host default category does not duplicate request');
 x.mount.update({date:'2026-11-02',timeZone:'America/New_York',filters:{search:'  ancient shell  ',participantId:'older-agent',category:'interactions'}});await tick();
 const query=new URL(x.calls.at(-1)[0],'https://test').searchParams;
 assert.equal(query.get('search'),'ancient shell');assert.equal(query.get('agentId'),'older-agent');assert.equal(query.get('date'),'2026-11-02');assert.match(x.calls.at(-1)[0],/^\/archive\/interactions/);
 assert.equal(x.root.querySelector('.archive-split-view')?.children.length,2);
 x.mount.unmount();
});
test('late participant names and pagination preserve focused rows, provenance and reader nodes',async()=>{
 const d=new JSDOM('<div id="root"></div>');globalThis.document=d.window.document;const root=document.getElementById('root');let resolveCatalog;
 const mount=mountArchive({root,date:'',timeZone:'UTC',configureHeader:()=>{},api:async p=>{
  if(p==='/archive/participants')return new Promise(resolve=>resolveCatalog=resolve);
  return {ok:true,entries:[entry(p.includes('cursor=')?'b':'a')],hasMore:!p.includes('cursor='),nextCursor:p.includes('cursor=')?null:'a'};
 }});await tick();
 const row=root.querySelector('.ma-row'),original=root.querySelector('details'),summary=original.querySelector('summary');original.open=true;summary.focus();
 resolveCatalog({ok:true,complete:true,participants:[{agentId:'gerald',name:'Gerald'}]});await tick();
 assert.equal(root.querySelector('details'),original);assert.equal(original.open,true);assert.equal(document.activeElement,summary);assert.match(root.textContent,/Gerald/);
 row.focus();button(root,'Load more').click();await tick();assert.equal(root.querySelector('.ma-row'),row);assert.equal(document.activeElement,row);assert.equal(root.querySelector('details'),original);assert.equal(original.open,true);assert.equal(root.querySelectorAll('.ma-row').length,2);mount.unmount();
});
