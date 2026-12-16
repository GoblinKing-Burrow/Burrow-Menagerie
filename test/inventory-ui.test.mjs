import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountControl } from '../ui/control.js';
const tick = () => new Promise(r => setTimeout(r, 0));
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return {promise,resolve,reject}; };
const item = { id:'same/id', name:'Tiny shell', description:'A gift', quantity:2, consumable:false, updatedAt:'2026-11-03T19:48:59.908Z', owner:{kind:'agent',agentId:'gerald'}, holder:{kind:'agent',agentId:'kerning'}, origin:{kind:'gift',actor:{kind:'agent',agentId:'gerald'},at:'2026-11-03T19:48:59.908Z'}, annotations:[{text:'Keep the provenance'}] };
async function fixture(t, write, inventory = [item]) {
  const dom = new JSDOM('<main></main>');
  const oldDocument=globalThis.document, oldWindow=globalThis.window;
  globalThis.document=dom.window.document;globalThis.window=dom.window;
  const root=document.querySelector('main'), calls=[];
  const residents=[{agentId:'kerning',name:'Kerning'},{agentId:'gerald',name:'Gerald'}];
  const dispose=mountControl({root,api:async(url,init)=>{
    const call={url,...init,payload:init.body && JSON.parse(init.body)};calls.push(call);
    if(init.method!=='GET')return write(call);
    if(url==='/residents')return {ok:true,residents};
    return {ok:true,resident:residents.find(r=>url.endsWith(r.agentId)),notebook:[{id:item.id,title:'Note with same ID',text:'Notebook text'}],inventory:structuredClone(inventory)};
  }});
  t.after(()=>{dispose();dom.window.close();globalThis.document=oldDocument;globalThis.window=oldWindow;});
  const button=label=>[...root.querySelectorAll('button')].find(b=>b.textContent===label);
  const field=label=>[...root.querySelectorAll('label')].find(n=>n.querySelector('span')?.textContent===label)?.querySelector('input,textarea,select');
  const event=type=>new dom.window.Event(type,{bubbles:true,cancelable:true});
  const set=(label,value)=>{const input=field(label);input.value=String(value);input.dispatchEvent(event(input.tagName==='SELECT'?'change':'input'));};
  const submit=()=>root.querySelector('form').dispatchEvent(event('submit'));
  const writes=()=>calls.filter(c=>c.method!=='GET');
  const inventoryTab=()=>[...root.querySelectorAll('.home-tabs button')].find(b=>b.textContent.startsWith('Inventory ·')).click();
  await tick();inventoryTab();
  return {dom,root,calls,dispose,button,field,set,submit,writes,inventoryTab};
}

test('inventory create saves explicitly from empty state with exact payload and local returned item',async t=>{
  const h=await fixture(t,call=>({ok:true,item:{...call.payload.item,id:'new',origin:item.origin,owner:item.owner,holder:item.holder}}),[]);
  assert.match(h.root.textContent,/No inventory items/);
  h.button('Add item').click();
  assert.equal(document.activeElement,h.field('Name'));
  assert.equal(h.field('Quantity').value,'1');assert.equal(h.field('Use').value,'permanent');
  h.set('Name','New shell');h.set('Description','Keep it.\nGive it room.');h.set('Quantity',4);h.set('Use','consumable');
  assert.equal(h.writes().length,0);const before=h.calls.length;
  h.submit();await tick();
  const [call]=h.writes();assert.equal(call.url,'/residents/kerning/inventory');assert.equal(call.method,'POST');
  assert.deepEqual(Object.keys(call.payload).sort(),['item','operationKey']);
  assert.deepEqual(call.payload.item,{name:'New shell',description:'Keep it.\nGive it room.',quantity:4,consumable:true});
  assert.match(call.payload.operationKey,/^[0-9a-f-]{36}$/);
  assert.equal(h.calls.length,before+1,'no second refresh request');
  assert.equal(h.root.querySelector('form'),null);assert.match(h.root.querySelector('.home-reader').textContent,/New shell/);
  assert.ok(h.button('Inventory · 1'));assert.match(h.root.querySelector('[role=status]').textContent,/Item saved/);
  assert.equal(document.activeElement,h.root.querySelector('.home-reader'));
});

test('edit sends only editable fields plus concurrency token and preserves returned provenance',async t=>{
  const h=await fixture(t,call=>({ok:true,item:{...item,...call.payload,updatedAt:'2026-11-07T00:00:00.000Z'}}));
  h.button('Edit').click();
  assert.equal(h.field('Name').value,item.name);assert.equal(h.field('Description').value,item.description);
  assert.equal(h.root.querySelectorAll('input,textarea,select').length,4);
  h.set('Name','Updated shell');h.set('Description','');h.set('Quantity',3);h.set('Use','consumable');
  h.submit();await tick();
  const [call]=h.writes();assert.equal(call.method,'PUT');assert.equal(call.url,'/residents/kerning/inventory/same%2Fid');
  assert.deepEqual(Object.keys(call.payload).sort(),['consumable','description','expectedUpdatedAt','name','operationKey','quantity']);
  assert.equal(call.payload.expectedUpdatedAt,item.updatedAt);assert.equal(call.payload.description,'');
  const reader=h.root.querySelector('.home-reader');
  assert.match(reader.textContent,/Updated shell/);assert.match(reader.textContent,/Keep the provenance/);
  assert.match(reader.textContent,/Ownergerald/);assert.match(reader.textContent,/Held bykerning/);
});

test('Cancel discards new and existing item drafts, restores focus and never writes',async t=>{
  const h=await fixture(t,()=>{throw Error('must not write');});
  for(const action of ['Add item','Edit']) {
    h.button(action).click();h.set('Name','Discard');h.set('Description','Discard');h.set('Quantity',9);
    h.button('Cancel').click();assert.equal(document.activeElement,h.root.querySelector('.home-reader'));
    h.button(action).click();assert.equal(h.field('Name').value,action==='Edit'?item.name:'');
    assert.equal(h.field('Quantity').value,action==='Edit'?'2':'1');h.button('Cancel').click();
  }
  assert.equal(h.writes().length,0);
});

test('name, positive safe whole quantity and field length validation prevent invalid writes',async t=>{
  const h=await fixture(t,()=>{throw Error('must not write');});h.button('Add item').click();
  for(const [label,max] of [['Name',256],['Description',4000]]) {
    assert.equal(h.field(label).hasAttribute('maxlength'),false);
    const over='😀'.repeat(max+1);h.set(label,over);h.submit();
    assert.equal(h.field(label).value,over);assert.match(h.field(label).validationMessage,/code points/);
    h.set(label,'😀'.repeat(max));assert.equal(h.field(label).validationMessage,'');
  }
  h.set('Name','  \n');h.submit();assert.equal(h.field('Name').validationMessage,'Enter an item name.');
  h.set('Name','Valid');assert.equal(h.field('Name').validationMessage,'');
  for(const amount of ['0','-1','1.5','','9007199254740992']) {
    h.set('Quantity',amount);h.submit();assert.match(h.field('Quantity').validationMessage,/positive whole quantity/);
  }
  assert.equal(h.writes().length,0);
});

for(const action of ['Add item','Edit']) test(`${action} failure retains draft and uncertain retry operation key`,async t=>{
  let tries=0;
  const h=await fixture(t,call=>{if(++tries<4)throw Error('Connection interrupted');return {ok:true,item:{...item,...(call.payload.item||call.payload)}};});
  h.button(action).click();h.set('Name','Unsaved item');h.set('Description','Unsaved description');h.set('Quantity',7);
  h.submit();await tick();
  assert.equal(h.field('Name').value,'Unsaved item');assert.equal(h.button('Save').disabled,false);
  assert.match(h.root.querySelector('form [role=alert]').textContent,/Connection interrupted/);
  h.submit();await tick();assert.equal(h.writes()[0].payload.operationKey,h.writes()[1].payload.operationKey);
  h.set('Description','Changed');h.submit();await tick();
  assert.notEqual(h.writes()[1].payload.operationKey,h.writes()[2].payload.operationKey);
  h.submit();await tick();assert.equal(h.writes()[2].payload.operationKey,h.writes()[3].payload.operationKey);
  assert.equal(h.root.querySelector('form'),null);
});

test('drafts isolate resident, collection, existing item ID and new-item identity',async t=>{
  const h=await fixture(t,()=>{throw Error('must not write');},[item,{...item,id:'new',name:'Second'}]);
  h.button('Edit').click();h.set('Name','Local shell');
  h.button('Notebook · 1').click();h.button('Edit').click();
  assert.equal(h.root.querySelector('textarea').value,'Notebook text');
  h.root.querySelector('textarea').value='Local note';h.root.querySelector('textarea').dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));
  h.inventoryTab();h.button('Edit').click();assert.equal(h.field('Name').value,'Local shell');
  h.root.querySelectorAll('.home-entry-list button')[1].click();h.button('Edit').click();h.set('Name','Local second');
  h.button('Add item').click();assert.equal(h.field('Name').value,'');h.set('Name','Local new');
  h.root.querySelectorAll('.home-entry-list button')[1].click();h.button('Edit').click();assert.equal(h.field('Name').value,'Local second');
  h.button('Add item').click();assert.equal(h.field('Name').value,'Local new');
  h.root.querySelector('[aria-label=Gerald]').click();await tick();h.button('Edit').click();assert.equal(h.field('Name').value,item.name);
  h.root.querySelector('[aria-label=Kerning]').click();await tick();h.root.querySelectorAll('.home-entry-list button')[0].click();h.button('Edit').click();assert.equal(h.field('Name').value,'Local shell');
  h.button('Notebook · 1').click();h.button('Edit').click();assert.equal(h.root.querySelector('textarea').value,'Local note');
  assert.equal(h.writes().length,0);
});

for(const outcome of ['resolve','reject']) test(`pending ${outcome} after collection navigation correctly restores reopened form`,async t=>{
  const pending=deferred();const h=await fixture(t,()=>pending.promise);
  h.button('Edit').click();h.set('Name','Pending shell');h.submit();h.submit();assert.equal(h.writes().length,1);
  assert.equal(h.button('Saving…').disabled,true);assert.ok([...h.root.querySelectorAll('form input,form textarea,form select')].every(n=>n.disabled));
  assert.equal(h.button('Cancel').disabled,true);
  h.button('Notebook · 1').click();h.inventoryTab();h.button('Edit').click();assert.equal(h.button('Saving…').disabled,true);
  if(outcome==='resolve'){pending.resolve({ok:true,item:{...item,name:'Pending shell'}});await tick();assert.equal(h.root.querySelector('form'),null);assert.match(h.root.querySelector('.home-reader').textContent,/Pending shell/);}
  else {pending.reject(Error('Try again'));await tick();assert.equal(h.button('Save').disabled,false);assert.match(h.root.querySelector('form [role=alert]').textContent,/Try again/);h.submit();assert.equal(h.writes()[0].payload.operationKey,h.writes()[1].payload.operationKey);await tick();}
});

for(const outcome of ['resolve','reject']) for(const retire of ['resident','unmount','other-form']) test(`late ${outcome} after ${retire} cannot replace unrelated DOM or status`,async t=>{
  const pending=deferred();const h=await fixture(t,()=>pending.promise);
  h.button('Edit').click();h.set('Name','Late shell');h.submit();
  if(retire==='unmount')h.dispose();
  else if(retire==='resident'){h.root.querySelector('[aria-label=Gerald]').click();await tick();}
  else {h.button('Notebook · 1').click();h.button('Edit').click();}
  const before=h.root.innerHTML;
  if(outcome==='resolve')pending.resolve({ok:true,item:{...item,name:'Late shell'}});else pending.reject(Error('Late failure'));
  await tick();assert.equal(h.root.innerHTML,before);
});

test('invalid success response remains retryable with the same key',async t=>{
  const h=await fixture(t,()=>({ok:true,item:{name:'Missing ID'}}));h.button('Edit').click();h.submit();await tick();
  assert.match(h.root.querySelector('form [role=alert]').textContent,/Invalid inventory response/);
  h.submit();await tick();assert.equal(h.writes()[0].payload.operationKey,h.writes()[1].payload.operationKey);
});

test('conflicting edit preserves draft and original concurrency token rather than overwriting newer data',async t=>{
  const h=await fixture(t,()=>({ok:false,error:'This inventory item changed since you opened it. Cancel and reopen after reloading.'}));h.button('Edit').click();h.set('Name','My draft');h.submit();await tick();
  assert.equal(h.field('Name').value,'My draft');assert.equal(h.button('Save').disabled,false);
  assert.match(h.root.querySelector('form [role=alert]').textContent,/This inventory item changed since you opened it. Cancel and reopen after reloading./);
  h.submit();await tick();assert.equal(h.writes()[0].payload.expectedUpdatedAt,item.updatedAt);
  assert.deepEqual(h.writes()[1].payload,h.writes()[0].payload);
});

test('Inventory deletion confirms the exact item and stays separate from notebook deletion',async t=>{
  const h=await fixture(t,()=>{throw Error('must not write');});
  const buttons=[...h.root.querySelectorAll('.home-reader .home-record-actions button')];
  assert.deepEqual(buttons.map(b=>b.textContent),['Edit','Delete']);
  h.button('Delete').click();
  assert.match(h.root.querySelector('form').textContent,/Delete Tiny shell\?/);
  assert.match(h.root.querySelector('form').textContent,/provenance and history will be retained/);
  assert.equal(document.activeElement,h.button('Cancel'));
  assert.equal(h.writes().length,0);h.button('Cancel').click();
  assert.equal(document.activeElement,h.root.querySelector('.home-reader'));
  assert.match(h.root.querySelector('.home-reader').textContent,/Tiny shell/);
  h.button('Notebook · 1').click();h.button('Delete').click();assert.ok(h.button('Delete note'));assert.equal(h.button('Delete item'),undefined);
  assert.equal(h.writes().length,0);
});

test('confirmed deletion uses exact guarded DELETE contract, removes only inventory and selects next item',async t=>{
  const h=await fixture(t,()=>({ok:true,item:{...item,quantity:0}}),[item,{...item,id:'second',name:'Second shell'}]);
  h.button('Delete').click();const calls=h.calls.length;h.submit();await tick();
  const [call]=h.writes();assert.equal(call.method,'DELETE');assert.equal(call.url,'/residents/kerning/inventory/same%2Fid');
  assert.deepEqual(Object.keys(call.payload).sort(),['expectedUpdatedAt','operationKey']);
  assert.equal(call.payload.expectedUpdatedAt,item.updatedAt);assert.match(call.payload.operationKey,/^[0-9a-f-]{36}$/);
  assert.equal(h.calls.length,calls+1);assert.ok(h.button('Inventory · 1'));
  assert.match(h.root.querySelector('.home-reader').textContent,/Second shell/);
  assert.match(h.root.querySelector('[role=status]').textContent,/Item deleted/);
  assert.equal(document.activeElement,h.root.querySelector('.home-reader'));
  h.button('Notebook · 1').click();assert.match(h.root.querySelector('.home-reader').textContent,/Notebook text/);
});

for(const result of [()=>{throw Error('Connection interrupted');},()=>({ok:false,error:'Item changed; reload before deleting.'}),()=>({ok:true,item:{...item,quantity:1}}),()=>({ok:true,item:{id:'wrong',quantity:0}})])test('failed or invalid deletion retains item and same replay key across cancel/reopen',async t=>{
  const h=await fixture(t,result);h.button('Delete').click();h.submit();await tick();
  assert.ok(h.button('Delete item'));assert.ok(h.root.querySelector('form [role=alert]').textContent);
  h.button('Cancel').click();assert.ok(h.button('Inventory · 1'));assert.match(h.root.querySelector('.home-reader').textContent,/Tiny shell/);
  h.button('Delete').click();h.submit();await tick();assert.deepEqual(h.writes()[1].payload,h.writes()[0].payload);
});

for(const outcome of ['resolve','reject']) for(const retire of ['resident','unmount','other-form'])test(`late delete ${outcome} after ${retire} preserves unrelated DOM/status`,async t=>{
  const pending=deferred();const h=await fixture(t,()=>pending.promise);h.button('Delete').click();h.submit();h.submit();
  assert.equal(h.writes().length,1);assert.equal(h.button('Deleting…').disabled,true);assert.equal(h.button('Cancel').disabled,true);
  if(retire==='unmount')h.dispose();
  else if(retire==='resident'){h.root.querySelector('[aria-label=Gerald]').click();await tick();}
  else {h.button('Notebook · 1').click();h.button('Edit').click();}
  const before=h.root.innerHTML;
  if(outcome==='resolve')pending.resolve({ok:true,item:{...item,quantity:0}});else pending.reject(Error('Late failure'));
  await tick();assert.equal(h.root.innerHTML,before);
});

test('pending deletion disables competing edit/delete after navigation and removes item when result arrives',async t=>{
  const pending=deferred();const h=await fixture(t,()=>pending.promise);h.button('Delete').click();h.submit();
  h.button('Notebook · 1').click();h.inventoryTab();
  assert.equal(h.button('Edit').disabled,true);assert.equal(h.button('Delete').disabled,true);
  pending.resolve({ok:true,item:{...item,quantity:0}});await tick();
  assert.ok(h.button('Inventory · 0'));assert.match(h.root.querySelector('.home-reader').textContent,/No inventory items/);
});

test('pending edit cannot race an item deletion',async t=>{
  const pending=deferred();const h=await fixture(t,()=>pending.promise);h.button('Edit').click();h.submit();
  h.button('Notebook · 1').click();h.inventoryTab();assert.equal(h.button('Delete').disabled,true);
  pending.resolve({ok:true,item});await tick();
});

for(const otherForm of [false,true])test(`delete success preserves another item ${otherForm?'draft':'selection'}`,async t=>{
  const pending=deferred();const h=await fixture(t,()=>pending.promise,[item,{...item,id:'second',name:'Second shell'}]);
  h.button('Delete').click();h.submit();h.root.querySelectorAll('.home-entry-list button')[1].click();
  if(otherForm){h.button('Edit').click();h.set('Name','Unsaved second shell');}
  const form=h.root.querySelector('form');
  pending.resolve({ok:true,item:{...item,quantity:0}});await tick();
  if(otherForm){assert.equal(h.root.querySelector('form'),form);assert.equal(h.field('Name').value,'Unsaved second shell');}
  else {assert.ok(h.button('Inventory · 1'));assert.match(h.root.querySelector('.home-reader').textContent,/Second shell/);assert.doesNotMatch(h.root.querySelector('[role=status]').textContent,/Item deleted/);}
});

test('reopening deletion after an authoritative edit uses its fresh token and new operation key',async t=>{
  const fresh={...item,name:'Updated shell',updatedAt:'2026-11-08T00:00:00.000Z'};
  const h=await fixture(t,call=>call.method==='PUT'?{ok:true,item:fresh}:{ok:false,error:'Try again'});
  h.button('Delete').click();h.submit();await tick();h.button('Cancel').click();
  h.button('Edit').click();h.set('Name',fresh.name);h.submit();await tick();
  h.button('Delete').click();h.submit();await tick();
  assert.equal(h.writes()[2].payload.expectedUpdatedAt,fresh.updatedAt);
  assert.notEqual(h.writes()[2].payload.operationKey,h.writes()[0].payload.operationKey);
});
