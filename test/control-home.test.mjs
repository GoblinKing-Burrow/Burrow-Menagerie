import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountControl } from '../ui/control.js';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return { promise, resolve, reject }; };
function fixture(t, handler, count = 20) {
  const dom = new JSDOM('<main></main>');
  const oldDocument = globalThis.document, oldWindow = globalThis.window;
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  const residents = Array.from({ length: count }, (_, i) => ({ agentId: `r${i}`, name: `Resident ${i}` }));
  const data = i => ({ ok: true, resident: residents[i], notebook: [
    { id: 'same-id', title: `Note ${i} A`, text: `Text ${i} A` },
    { id: 'second', title: `Note ${i} B`, text: `Text ${i} B` },
  ], inventory: [{ id: 'item', name: `Item ${i}`, description: `Description ${i}`, quantity: 2 }] });
  const root = document.querySelector('main'), calls = [];
  const api = async (url, init) => {
    calls.push({ url, ...init });
    const result = handler?.(url, init, { data, residents, calls });
    if (result !== undefined) return result;
    return url === '/residents' ? { ok: true, residents } : data(Number(url.slice('/residents/r'.length)));
  };
  const dispose = mountControl({ root, api });
  t.after(() => { dispose(); dom.window.close(); globalThis.document=oldDocument; globalThis.window=oldWindow; });
  const button = text => [...root.querySelectorAll('button')].find(b => b.textContent === text);
  const choose = i => root.querySelector(`[aria-label="Resident ${i}"]`).click();
  return { dom, root, calls, data, dispose, choose, button };
}

test('20 residents use roving focus with arrow, Home, End and click selection', async t => {
  const h=fixture(t); await tick();
  const choices=[...h.root.querySelectorAll('.home-resident')];
  assert.equal(choices.length,20);
  const key=(node,key)=>node.dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
  key(choices[0],'End'); await tick();
  assert.equal(document.activeElement,choices[19]);
  assert.equal(choices.filter(b=>b.tabIndex===0).length,1);
  assert.equal(choices[19].getAttribute('aria-pressed'),'true');
  assert.match(h.root.querySelector('h3').textContent,/Resident 19/);
  key(choices[19],'ArrowLeft'); await tick();
  assert.equal(document.activeElement,choices[18]);
  key(choices[18],'Home'); await tick();
  assert.equal(document.activeElement,choices[0]);
  key(choices[0],'ArrowRight'); await tick();
  assert.equal(document.activeElement,choices[1]);
  h.choose(12); await tick();
  assert.equal(choices[12].getAttribute('aria-pressed'),'true');
});

test('overflow arrows reflect scroll position and move the horizontal rail', async t => {
  const h=fixture(t); await tick();
  const rail=h.root.querySelector('.home-residents');
  Object.defineProperties(rail,{ clientWidth:{value:320},scrollWidth:{value:1600} });
  let movement;
  rail.scrollBy=options=>{ movement=options; };
  rail.dispatchEvent(new h.dom.window.Event('scroll'));
  const previous=h.root.querySelector('[aria-label="Previous residents"]');
  const next=h.root.querySelector('[aria-label="More residents"]');
  assert.equal(previous.disabled,true); assert.equal(next.disabled,false);
  next.click(); assert.ok(movement.left>0);
  rail.scrollLeft=1280; rail.dispatchEvent(new h.dom.window.Event('scroll'));
  assert.equal(previous.disabled,false); assert.equal(next.disabled,true);
  previous.click(); assert.ok(movement.left<0);
});

for (const outcome of ['resolve','reject']) test(`late resident ${outcome} cannot replace current content or status`, async t=>{
  const pending=deferred();
  const h=fixture(t,url=>url==='/residents/r1'?pending.promise:undefined);
  await tick(); h.choose(1);
  assert.match(h.root.querySelector('h3').textContent,/Resident 0/);
  assert.equal(h.root.querySelector('.home-space').inert,true);
  h.choose(2); await tick();
  pending[outcome](outcome==='resolve'?h.data(1):new Error('Stale failure'));
  await tick();
  assert.match(h.root.querySelector('h3').textContent,/Resident 2/);
  assert.doesNotMatch(h.root.textContent,/Stale failure/);
  assert.equal(h.root.querySelector('[aria-busy]'),null);
});

for (const target of ['/residents','/residents/r0']) test(`unmount aborts pending ${target} and does not render after resolution`, async t=>{
  const pending=deferred(); const h=fixture(t,url=>url===target?pending.promise:undefined);
  await tick(); const residentList=Array.from({length:20},(_,i)=>({agentId:`r${i}`,name:`Resident ${i}`}));
  h.dispose(); assert.ok(h.calls.every(call=>call.signal.aborted));
  pending.resolve(target==='/residents'?{ok:true,residents:residentList}:h.data(0));
  await tick(); assert.equal(h.root.childElementCount,0);
  assert.equal(h.calls.length,target==='/residents'?1:2);
});

test('Notebook and Inventory have independent compact list selection', async t=>{
  const h=fixture(t); await tick();
  h.root.querySelectorAll('.home-entry-list button')[1].click();
  assert.match(h.root.querySelector('.home-reader').textContent,/Text 0 B/);
  assert.doesNotMatch(h.root.querySelector('.home-reader').textContent,/Text 0 A/);
  h.button('Inventory · 1').click();
  assert.equal(h.root.querySelectorAll('.home-entry-list button').length,1);
  assert.match(h.root.querySelector('.home-reader').textContent,/Item 0/);
  assert.ok(h.button('Edit'));
  assert.ok(h.button('Add item'));
  h.button('Notebook · 2').click();
  assert.match(h.root.querySelector('.home-reader').textContent,/Text 0 B/);
});

test('editor drafts stay isolated by resident and record until Save; Cancel discards', async t=>{
  const h=fixture(t); await tick(); const initialCalls=h.calls.length;
  const draft=()=>h.root.querySelector('[aria-label="Draft text"]');
  const edit=value=>{ draft().value=value; draft().dispatchEvent(new h.dom.window.Event('input',{bubbles:true})); };
  h.button('Edit').click(); assert.ok(h.button('Save'));
  edit('Local first'); h.root.querySelectorAll('.home-entry-list button')[1].click();
  h.root.querySelectorAll('.home-entry-list button')[0].click();
  assert.match(h.root.querySelector('.home-reader').textContent,/Text 0 A/);
  assert.doesNotMatch(h.root.querySelector('.home-reader').textContent,/Local first/);
  h.root.querySelectorAll('.home-entry-list button')[1].click(); h.button('Edit').click();
  assert.equal(draft().value,'Text 0 B'); edit('Local second');
  h.root.querySelectorAll('.home-entry-list button')[0].click(); h.button('Edit').click();
  assert.equal(draft().value,'Local first');
  assert.equal(h.calls.length,initialCalls);
  h.choose(1); await tick(); h.button('Edit').click();
  assert.equal(draft().value,'Text 1 A');
  h.choose(0); await tick(); h.button('Edit').click(); assert.equal(draft().value,'Local first');
  h.button('Cancel').click(); h.button('Edit').click(); assert.equal(draft().value,'Text 0 A');
  assert.ok(h.calls.every(call=>call.method==='GET' && call.body===undefined));
});

for (const target of ['/residents','/residents/r0']) test(`load failure at ${target} is visible and retry succeeds`,async t=>{
  let failed=false;
  const h=fixture(t,url=>{if(url===target&&!failed){failed=true;return {ok:false,error:'Temporarily unavailable'};}});
  await tick(); assert.match(h.root.querySelector('[role="alert"]').textContent,/Temporarily unavailable/);
  h.button(target==='/residents'?'Retry loading residents':'Retry loading resident').click();
  await tick(); assert.match(h.root.querySelector('h3').textContent,/Resident 0/);
  assert.equal(h.root.querySelector('[role="alert"]'),null);
});

test('first and last avatar names stay inside their tiles in an overflowing 24-resident rail', async t => {
  const h=fixture(t, undefined, 24); await tick();
  const choices=[...h.root.querySelectorAll('.home-resident')];
  const rail=h.root.querySelector('.home-residents');
  Object.defineProperties(rail,{ clientWidth:{value:240}, scrollWidth:{value:1840} });
  const first=choices[0], last=choices.at(-1);
  // jsdom cannot measure layout; these computed constraints guard the overflow
  // regression without pretending to be a browser pixel/layout assertion.
  for (const choice of [first,last]) {
    const name=choice.querySelector('.home-resident-name');
    const css=h.dom.window.getComputedStyle(name);
    assert.equal(css.left,'0px');
    assert.equal(css.right,'0px');
    assert.equal(css.maxWidth,'100%');
    assert.ok(['','none'].includes(css.transform));
    assert.equal(choice.title,name.textContent);
    assert.equal(choice.getAttribute('aria-label'),name.textContent);
  }
  first.focus();
  first.dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key:'End',bubbles:true}));
  await tick();
  assert.equal(document.activeElement,last);
  rail.scrollLeft=1600; rail.dispatchEvent(new h.dom.window.Event('scroll'));
  assert.equal(h.root.querySelector('[aria-label="More residents"]').disabled,true);
  assert.equal(h.root.querySelector('[aria-label="Previous residents"]').disabled,false);
  last.dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key:'Home',bubbles:true}));
  await tick();
  assert.equal(document.activeElement,first);
  rail.scrollLeft=0; rail.dispatchEvent(new h.dom.window.Event('scroll'));
  assert.equal(h.root.querySelector('[aria-label="Previous residents"]').disabled,true);
});

test('Cancel returns keyboard focus to the reader and discards drafts without writing', async t => {
  const h=fixture(t); await tick();
  const initialCalls=h.calls.length;
  for (const index of [0,1,0]) {
    h.root.querySelectorAll('.home-entry-list button')[index].click();
    h.button('Edit').click();
    assert.equal(document.activeElement,h.root.querySelector('[aria-label="Draft title"]'));
    const draft=h.root.querySelector('[aria-label="Draft text"]');
    draft.value='Unsaved local preview';
    draft.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));
    const back=h.button('Cancel');
    back.focus();
    assert.equal(document.activeElement,back);
    back.click();
    const reader=h.root.querySelector('.home-reader');
    assert.equal(document.activeElement,reader);
    assert.equal(reader.tabIndex,0);
    assert.match(reader.textContent,new RegExp(`Text 0 ${index?'B':'A'}`));
    assert.doesNotMatch(reader.textContent,/Unsaved local preview/);
    h.button('Edit').click();
    assert.equal(h.root.querySelector('[aria-label="Draft text"]').value,`Text 0 ${index?'B':'A'}`);
    h.button('Cancel').click();
    assert.equal(document.activeElement,reader);
  }
  assert.equal(h.calls.length,initialCalls);
  assert.ok(h.calls.every(call=>call.method==='GET' && call.body===undefined));
});

test('resident home uses the native page surface without nested cards or a centered width cap', async t => {
  const h=fixture(t, undefined, 24); await tick();
  const home=h.root.querySelector('.menagerie-home');
  const workspace=h.root.querySelector('.home-workspace');
  assert.equal(h.root.querySelector('.setting-section'),null);
  for (const node of [home,workspace]) {
    const css=h.dom.window.getComputedStyle(node);
    assert.equal(css.borderTopWidth,'0px');
    assert.equal(css.borderRadius,'0px');
    assert.equal(css.backgroundColor,'rgba(0, 0, 0, 0)');
  }
  const css=h.dom.window.getComputedStyle(home);
  assert.equal(css.width,'100%');
  assert.equal(css.maxWidth,'none');
  assert.equal(css.marginLeft,'0px');
  assert.equal(css.marginRight,'0px');
  assert.equal(css.padding,'0px');
  assert.equal(h.root.querySelectorAll('.home-resident').length,24);
  assert.equal(h.dom.window.getComputedStyle(workspace).display,'grid');
  assert.equal(h.dom.window.getComputedStyle(h.root.querySelector('.home-entry-list')).overflow,'auto');
  assert.equal(h.dom.window.getComputedStyle(h.root.querySelector('.home-reader')).overflow,'auto');
  // CSS rule evidence only: viewport layout itself requires a real browser.
  const styles=[...home.querySelectorAll('style')].map(n=>n.textContent).join('\n');
  assert.match(styles,/@media\(max-width:600px\)/);
  assert.match(styles,/grid-template-rows:120px minmax\(0,1fr\)/);
  assert.doesNotMatch(styles,/max-width:1440px|margin:0 auto|padding:20px!important/);
});

test('record details use aligned semantic label/value rows and retain full long provenance', async t => {
  const source='Source archive '+ 'abcdef0123456789'.repeat(80)+'\nSecond source line.';
  const annotation='A full annotation with <literal markup> and no truncation.';
  const h=fixture(t,(url,init,{data})=>{
    if(url!=='/residents/r0') return;
    const value=data(0);
    value.inventory[0]={...value.inventory[0],consumable:false,owner:{agentId:'gerald'},holder:{agentId:'gerald'},loanId:'loan-1',origin:{kind:'added',actor:{agentId:'smatchet'},at:'2026-11-03T19:48:59.908Z',why:'Operator-authorized restoration; not a new acquisition.',notes:source},annotations:[{text:annotation},{text:'Second annotation'}]};
    value.notebook[0]={...value.notebook[0],notes:source,recordedBy:{agentId:'gerald'}};
    return value;
  });
  await tick(); h.button('Inventory · 1').click();
  const reader=h.root.querySelector('.home-reader');
  const details=reader.querySelector('details'); details.open=true;
  const facts=details.querySelector('dl');
  const rows=[...facts.querySelectorAll('dt')].map(label=>[label.textContent,label.nextElementSibling.textContent]);
  assert.deepEqual(rows,[['Quantity','2'],['Use','Permanent'],['Owner','gerald'],['Held by','gerald'],['Loan','Borrowed'],['Origin','added · smatchet · 2026-11-03T19:48:59.908Z'],['Why','Operator-authorized restoration; not a new acquisition.'],['Notes',source],['Note',annotation],['Note','Second annotation']]);
  const css=h.dom.window.getComputedStyle(facts);
  assert.equal(css.display,'grid');
  assert.equal(css.gridTemplateColumns,'8rem minmax(0,1fr)');
  for(const value of facts.querySelectorAll('dd')) {
    const style=h.dom.window.getComputedStyle(value);
    assert.equal(style.whiteSpace,'pre-wrap');
    assert.equal(style.overflowWrap,'anywhere');
    assert.equal(parseFloat(style.minWidth),0);
  }
  const styles=[...h.root.querySelectorAll('style')].map(n=>n.textContent).join('\n');
  assert.match(styles,/@media\(max-width:600px\).*?grid-template-columns:5\.5rem minmax\(0,1fr\)/);
  h.button('Notebook · 2').click();
  assert.equal([...h.root.querySelectorAll('.home-reader dd')].find(n=>n.textContent===source).textContent,source);
  assert.ok(h.calls.every(call=>call.method==='GET'));
});


test('resident loading retains the space and rail until an atomic successful replacement', async t => {
  const pending=deferred();
  const h=fixture(t,url=>url==='/residents/r1'?pending.promise:undefined);
  await tick();
  const space=h.root.querySelector('.home-space'), heading=h.root.querySelector('h3');
  const rail=h.root.querySelector('.home-residents'), collection=h.root.querySelector('.home-collection');
  const reader=h.root.querySelector('.home-reader'); reader.scrollTop=120;
  h.choose(1);
  assert.equal(h.root.querySelector('h3'),heading);
  assert.equal(h.root.querySelector('.home-collection'),collection);
  assert.equal(reader.scrollTop,120);
  assert.equal(space.inert,true);
  assert.equal(space.getAttribute('aria-busy'),'true');
  assert.equal(h.root.querySelector('[role=status]').classList.contains('home-loading-status'),true);
  h.choose(1); h.choose(1);
  assert.equal(h.calls.filter(c=>c.url==='/residents/r1').length,1);
  pending.resolve(h.data(1)); await tick();
  assert.equal(h.root.querySelector('.home-residents'),rail);
  assert.match(h.root.querySelector('h3').textContent,/Resident 1/);
  assert.notEqual(h.root.querySelector('.home-collection'),collection);
  assert.equal(space.inert,false);
  assert.equal(space.hasAttribute('aria-busy'),false);
  assert.equal(h.root.querySelector('.home-loading-status'),null);
});

test('same resident clicks and boundary navigation preserve draft, focus and requests', async t => {
  const h=fixture(t); await tick();
  h.button('Edit').click();
  const input=h.root.querySelector('textarea'); input.value='Retain my draft';
  input.dispatchEvent(new h.dom.window.Event('input',{bubbles:true})); input.focus();
  const calls=h.calls.length, heading=h.root.querySelector('h3');
  h.choose(0); h.choose(0);
  h.root.querySelector('.home-resident').dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key:'Home',bubbles:true}));
  assert.equal(h.calls.length,calls);
  assert.equal(h.root.querySelector('h3'),heading);
  assert.equal(h.root.querySelector('textarea'),input);
  assert.equal(input.value,'Retain my draft');
  h.button('Cancel').click(); h.button('Edit').click();
  assert.equal(h.root.querySelector('textarea').value,'Text 0 A');
});

test('failed switch retains inert previous space with reachable retry and no duplicate buttons', async t => {
  let failures=2;
  const h=fixture(t,url=>url==='/residents/r1'&&failures-->0?{ok:false,error:'Unavailable'}:undefined);
  await tick(); const heading=h.root.querySelector('h3');
  h.choose(1); await tick();
  assert.equal(h.root.querySelector('h3'),heading);
  assert.equal(h.root.querySelector('.home-space').inert,true);
  assert.equal(h.button('Retry loading resident').closest('.home-space'),null);
  h.button('Retry loading resident').click(); await tick();
  assert.equal([...h.root.querySelectorAll('button')].filter(b=>b.textContent==='Retry loading resident').length,1);
  h.button('Retry loading resident').click(); await tick();
  assert.match(h.root.querySelector('h3').textContent,/Resident 1/);
  assert.equal(h.root.querySelector('.home-space').inert,false);
  assert.equal(h.button('Retry loading resident'),undefined);
});

test('return to displayed resident while another load is pending stays stable and ignores stale data', async t => {
  const pending=deferred();
  const h=fixture(t,url=>url==='/residents/r1'?pending.promise:undefined);
  await tick(); h.choose(1); h.choose(0); await tick();
  pending.resolve(h.data(1)); await tick();
  assert.match(h.root.querySelector('h3').textContent,/Resident 0/);
  assert.equal(h.root.querySelector('.home-space').inert,false);
  assert.equal(h.root.querySelector('[aria-busy]'),null);
});

test('home propagates the native page height without a capped viewport estimate and cleans root class', async t => {
  const h=fixture(t);await tick();
  assert.equal(h.root.classList.contains('menagerie-home-root'),true);
  for(const selector of ['.menagerie-home','.home-body','.home-space','.home-collection']){
    const css=h.dom.window.getComputedStyle(h.root.querySelector(selector));
    assert.equal(css.display,'flex');assert.equal(css.flexDirection,'column');assert.equal(parseFloat(css.minHeight),0);
  }
  const styles=[...h.root.querySelectorAll('style')].map(n=>n.textContent).join('\n');
  assert.doesNotMatch(styles,/height:clamp|100dvh\s*-|680px/);
  assert.match(styles,/\.mod-panel-page\[data-mod-id="burrow-menagerie"\]>div\{height:100%;min-height:0\}/);
  assert.match(styles,/flex:1;min-height:180px/);
  assert.match(styles,/@media\(max-width:600px\).*height:auto/);
  h.dispose();assert.equal(h.root.classList.contains('menagerie-home-root'),false);
});
