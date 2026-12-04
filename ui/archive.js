import {el,button,field,scope} from './shared.js';

// The host owns the calendar and, when available, Archive header controls.
export function mountArchive({root,api,date,timeZone,configureHeader,filters={}}) {
  const integrated=typeof configureHeader==='function';
  const labels={gifts:'Gifts, loans & returns',interactions:'Interactions',dreams:'Dreams'};
  let selectedDate=date || '', zone=timeZone || 'UTC';
  let tab=Object.hasOwn(labels,filters.category)?filters.category:'gifts';
  let participantId=filters.participantId || '', search=filters.search || '';
  let revision=0,entries=[],selectedId=null,cursor=null,busy=false,retryAppend=false;
  let catalogReady=false,catalogStatus='Loading participants…';
  const names=new Map(),participantIds=new Set();
  const node=el('section',{className:`ma-native${integrated?' ma-integrated':' ma-fallback'}`,'aria-label':'Menagerie records'});
  const status=el('p',{role:'status','aria-live':'polite',className:'ma-status'});
  const s=scope(api,status);
  const list=el('div',{className:'archive-session-list ma-list','aria-label':'Archive records'});
  const detail=el('section',{className:'archive-reader-pane ma-detail','aria-label':'Record details'});
  const count=el('strong');
  const categoryLabel=el('span',{className:'eyebrow'});
  const more=button('Load more',()=>load(true));more.className='archive-load-more';more.hidden=true;
  const retry=button('Retry',()=>load(retryAppend));retry.hidden=true;
  const retryParticipants=button('Retry participant list',()=>loadParticipants());retryParticipants.hidden=true;
  const results=el('section',{className:'archive-results-pane','aria-label':'Menagerie record list'},el('div',{className:'archive-pane-heading'},categoryLabel,count),status,retryParticipants,retry,list,more);
  const split=el('div',{className:'archive-split-view'},results,detail);
  const who=p=>p?.kind==='operator'?'Operator':names.get(p?.agentId)||p?.agentId||'Not recorded';
  const resident=id=>names.get(id)||id||'Not recorded';
  const title=e=>e.title || e.item?.name || (tab==='interactions'?e.what:'') || (tab==='dreams'?'Untitled Dream':tab==='interactions'?'Interaction':'Exchange');
  const content=e=>e.text || e.what || e.description || e.item?.description || '';
  const stamp=e=>tab==='interactions'?(e.when || e.createdAt):e.createdAt;
  const timestamp=value=>{
    if(!value)return 'Time not recorded';
    const parsed=new Date(value);if(Number.isNaN(parsed.getTime()))return value;
    try{return new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short',timeZone:zone}).format(parsed);}catch{return value;}
  };
  const parties=e=>e.from||e.to?`${who(e.from)} → ${who(e.to)}`:e.participants?e.participants.map(who).join(', '):resident(e.agentId);
  let fallbackParticipant,fallbackSearch,fallbackCategories,detailEntry;
  let nameBindings=[];
  function namedText(tag,read,attrs={}){const node=el(tag,{...attrs,text:read()});nameBindings.push({node,read});return node;}
  function refreshNames(){nameBindings=nameBindings.filter(binding=>binding.node.isConnected);for(const {node,read} of nameBindings){const value=read();if(node.textContent!==value)node.textContent=value;}}

  function participantOptions(){
    const duplicates=new Map();for(const name of names.values())duplicates.set(name,(duplicates.get(name)||0)+1);
    return [...participantIds].sort((a,b)=>resident(a).localeCompare(resident(b))).map(id=>{
      const name=names.get(id);return {id,label:name?(duplicates.get(name)>1?`${name} (${id})`:name):`Participant · ${id}`};
    });
  }
  function publishHeader(){
    categoryLabel.textContent=labels[tab];
    if(integrated){
      configureHeader({categories:Object.entries(labels).map(([id,label])=>({id,label})),participants:participantOptions(),participantLabel:'Participant',participantsStatus:catalogStatus,participantsDisabled:!catalogReady,searchPlaceholder:'Search Menagerie records',searchMaxLength:500});
    }else{
      fallbackParticipant.replaceChildren(el('option',{value:'',text:'All participants'}),...participantOptions().map(p=>el('option',{value:p.id,text:p.label})));
      fallbackParticipant.value=participantId;fallbackParticipant.disabled=!catalogReady;
      for(const b of fallbackCategories.children)b.setAttribute('aria-pressed',String(b.dataset.category===tab));
    }
  }
  function facts(entry){
    const dl=el('dl',{className:'ma-facts'});
    const add=(label,value)=>{if(value!==undefined&&value!==null&&value!=='')dl.append(el('dt',{text:label}),el('dd',{text:String(value)}));};
    const addName=(label,read)=>dl.append(el('dt',{text:label}),namedText('dd',read));
    if(entry.from)addName('From',()=>who(entry.from));
    if(entry.to)addName('To',()=>who(entry.to));
    if(entry.participants)addName('Participants',()=>entry.participants.map(who).join(', '));
    if(entry.agentId)addName('Resident',()=>resident(entry.agentId));
    for(const [key,label] of [['kind','Action'],['quantity','Quantity'],['status','Status'],['returnedQuantity','Returned quantity'],['why','Why'],['occasion','Occasion'],['notes','Notes'],['what','What'],['where','Where'],['historical','Historical report'],['operatorStatement','Operator statement']])add(label,entry[key]);
    if(entry.when)add('Occurred',`${timestamp(entry.when)} (${zone})`);
    if(entry.createdAt)add('Recorded',`${timestamp(entry.createdAt)} (${zone})`);
    if(entry.updatedAt&&entry.updatedAt!==entry.createdAt)add('Updated',`${timestamp(entry.updatedAt)} (${zone})`);
    if(entry.recordedBy||entry.reportedBy||entry.writtenBy)addName('Recorded by',()=>who(entry.recordedBy||entry.reportedBy||entry.writtenBy));
    if(entry.lastEditedBy)addName('Last edited by',()=>who(entry.lastEditedBy));
    if(entry.exchangeIds?.length)add('Linked exchanges',entry.exchangeIds.join(', '));
    if(entry.projectRefs?.length)add('Project references',entry.projectRefs.map(v=>typeof v==='string'?v:JSON.stringify(v)).join(', '));
    return dl;
  }
  function showDetail(entry){
    if(detailEntry===entry && detail.childNodes.length){refreshNames();return;}
    detailEntry=entry;detail.replaceChildren();
    if(!entry){detail.append(el('div',{className:'archive-empty-state'},el('p',{text:'Select a record to read its details.'})));return;}
    const toolbar=el('div',{className:'archive-reader-toolbar'},el('div',{},namedText('span',()=>parties(entry),{className:'eyebrow'}),el('h2',{text:title(entry)}),el('p',{text:`${timestamp(stamp(entry))} · ${zone}${timeZone?'':' (legacy Archive timezone)'}`})));
    const provenance=el('details',{},el('summary',{text:'Source & original record'}),el('pre',{text:JSON.stringify(entry,null,2)}));
    const reader=el('article',{className:'archive-reader ma-record'},el('p',{className:'ma-prose',text:content(entry)}),facts(entry),provenance);
    if(tab==='dreams')reader.append(el('p',{className:'ma-muted',text:'Explicit resident reflection, separate from native Dreams.'}));
    detail.append(toolbar,el('div',{className:'archive-content-body'},reader));
  }
  function render(){
    categoryLabel.textContent=labels[tab];
    const wanted=new Set(entries.map(e=>e.id));
    for(const row of [...list.children])if(!wanted.has(row.dataset.recordId))row.remove();
    for(const entry of entries){
      let row=Array.from(list.children).find(n=>n.dataset.recordId===entry.id);
      if(!row){
        row=button('',()=>{
          selectedId=entry.id;
          for(const n of list.children){const selected=n===row;n.setAttribute('aria-pressed',String(selected));n.classList.toggle('selected',selected);}
          showDetail(entry);
        });
        row.className='archive-session-card ma-row';row.dataset.recordId=entry.id;
        row.append(el('div',{className:'archive-session-main'},el('div',{className:'archive-session-meta'},namedText('span',()=>parties(entry)),el('span',{text:timestamp(stamp(entry))})),el('h3',{text:title(entry)}),el('p',{text:content(entry)})),el('div',{className:'archive-session-side'},el('span',{text:entry.kind || (tab==='dreams'?'Dream':'Interaction')})));
        list.append(row);
      }
      row.setAttribute('aria-pressed',String(entry.id===selectedId));row.classList.toggle('selected',entry.id===selectedId);
    }
    count.textContent=`${entries.length} ${entries.length===1?'record':'records'}${cursor?' loaded':''}`;
    showDetail(entries.find(e=>e.id===selectedId));refreshNames();
  }
  async function load(append=false){
    if(append&&(busy||!cursor))return;
    const current=++revision;busy=true;more.disabled=true;retry.hidden=true;
    status.setAttribute('role','status');status.textContent='Loading records…';
    if(!append){cursor=null;entries=[];selectedId=null;render();more.hidden=true;}
    const query=new URLSearchParams({limit:'50'});
    if(selectedDate){query.set('date',selectedDate);query.set('timeZone',zone);}
    if(participantId)query.set('agentId',participantId);
    if(search.trim())query.set('search',search.trim());
    if(append&&cursor)query.set('cursor',cursor);
    try{
      const response=await s.request(`/archive/${tab}?${query}`);if(current!==revision)return;
      const known=new Set(entries.map(e=>e.id));entries.push(...(response.entries||[]).filter(e=>!known.has(e.id)));
      cursor=response.hasMore?response.nextCursor:null;selectedId??=entries[0]?.id || null;
      render();more.hidden=!cursor;
      status.textContent=entries.length?'':`No ${labels[tab].toLowerCase()} match. Try another search, date, or participant.`;
    }catch(error){
      if(current!==revision||s.signal.aborted)return;
      status.textContent=`Could not load records: ${error.message || 'Request failed'}.`;status.setAttribute('role','alert');retryAppend=append;retry.hidden=false;
    }finally{if(current===revision){busy=false;more.disabled=false;}}
  }
  async function loadParticipants(){
    retryParticipants.disabled=true;
    try{
      const response=await s.request('/archive/participants');
      if(response.complete!==true||!Array.isArray(response.participants))throw new Error('Incomplete participant catalog');
      names.clear();participantIds.clear();
      for(const p of response.participants){participantIds.add(p.agentId);if(p.name)names.set(p.agentId,p.name);}
      catalogReady=true;catalogStatus='';retryParticipants.hidden=true;
      publishHeader();render();
    }catch{
      if(!s.signal.aborted){catalogStatus='Participant list unavailable. Retry to load the complete list.';catalogReady=false;publishHeader();retryParticipants.hidden=false;}
    }finally{retryParticipants.disabled=false;}
  }
  if(!integrated){
    fallbackParticipant=el('select',{'aria-label':'Participant'});
    fallbackSearch=el('input',{type:'search','aria-label':'Search Menagerie records',placeholder:'Search Menagerie records',maxLength:500,value:search});
    fallbackCategories=el('div',{className:'ma-categories','aria-label':'Record type'});
    for(const [key,label] of Object.entries(labels)){const b=button(label,()=>{if(tab!==key){tab=key;publishHeader();load();}});b.dataset.category=key;fallbackCategories.append(b);}
    fallbackParticipant.addEventListener('change',()=>{participantId=fallbackParticipant.value;load();});
    fallbackSearch.addEventListener('input',()=>{search=fallbackSearch.value;load();});
    node.append(el('div',{className:'ma-fallback-controls'},fallbackCategories,field('Search',fallbackSearch),field('Participant',fallbackParticipant)));
  }
  node.append(split,el('style',{text:`
.ma-native{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0;height:100%;overflow:hidden}
.ma-native .ma-status:empty{display:none}.ma-native .ma-status{margin:0 0 10px}
.ma-native .ma-record{box-sizing:border-box;line-height:1.6}
.ma-native .ma-prose,.ma-native dd{white-space:pre-wrap;overflow-wrap:anywhere}
.ma-native .ma-facts{display:grid;grid-template-columns:minmax(90px,auto) minmax(0,1fr);gap:.55rem 1rem}
.ma-native dt,.ma-native .ma-muted{color:var(--muted)}.ma-native dd{margin:0}
.ma-native .archive-reader-toolbar h2{overflow-wrap:anywhere}
.ma-native pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:24rem;overflow:auto}
.ma-native details{margin-top:1rem}.ma-native summary{cursor:pointer}
.ma-native button:focus-visible,.ma-native summary:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.ma-native .ma-fallback-controls{display:flex;align-items:end;flex-wrap:wrap;gap:12px;margin-bottom:12px}
.ma-native .ma-categories{display:flex;flex-wrap:wrap;gap:6px}
.ma-native.ma-fallback{min-height:400px}.ma-native.ma-fallback .ma-categories button[aria-pressed=true]{border-color:var(--accent)}
@media(max-width:760px){.ma-native .ma-facts{grid-template-columns:1fr;gap:.2rem}.ma-native dd{margin-bottom:.6rem}}
`}));
  root.replaceChildren(node);publishHeader();load();loadParticipants();
  return {
    update:ctx=>{
      const previous=JSON.stringify([selectedDate,zone,tab,participantId,search]);
      selectedDate=ctx.date || '';timeZone=ctx.timeZone;zone=timeZone || 'UTC';
      if(ctx.filters){tab=Object.hasOwn(labels,ctx.filters.category)?ctx.filters.category:'gifts';participantId=ctx.filters.participantId || '';search=ctx.filters.search || '';}
      categoryLabel.textContent=labels[tab];
      if(JSON.stringify([selectedDate,zone,tab,participantId,search])!==previous)load();
    },
    unmount:()=>{revision++;s.dispose();root.replaceChildren();},
  };
}
