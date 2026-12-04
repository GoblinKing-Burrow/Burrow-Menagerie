import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeBackendAvailability, createAcceptanceHost, ordinaryToolCall } from '../scripts/acceptance-host.mjs';
const available = await nativeBackendAvailability();
const skip = !available.available ? available.reason : !process.env.BURROW_POSTGRES_TEST_URL ? 'Requires guarded disposable PostgreSQL backend runner' : false;
const decode = r => typeof r.output === 'string' ? JSON.parse(r.output) : r.output;
test('native visitor journal and parent inventory persist through child IPC and PG without prompt preload', { skip, timeout: 120000 }, async t => {
 const h = await createAcceptanceHost(); t.after(() => h.close()); t.diagnostic(`Evidence: ${h.evidenceDir}; loopback mock model`);
 for (const id of ['parent','other']) { await h.stores.agents.create({id,name:id}); await h.stores.models.saveModelSelection({agentId:id,connectionId:h.connection.id,model:'menagerie-mock'}); }
 const api = async (path,body,method='GET') => { const r=await h.api(path,{method,...(body?{body}:{})}); assert.equal(r.status,200,JSON.stringify(r.body)); return r.body; };
 await api('/residents',{id:'pet',name:'Fixture',ownerAgentId:'parent',soul:'fixture',orientation:'',modelConnectionId:h.connection.id,model:'menagerie-mock'},'POST');
 async function run(who,marker,calls=[]) { h.plan(marker,{calls,answer:marker}); const r=await h.run(who,marker,{sessionId:marker.toLowerCase(),runId:marker.toLowerCase()+'-run'}); assert.equal(r.ok,true,JSON.stringify(r)); }
 await run('parent','WRITE',[ordinaryToolCall('log','menagerie_visit_log',{operation:'record',operationKey:'visit',agentId:'pet',summary:'PRIVATE_JOURNAL_MARKER',unfinished:'PRIVATE_THREAD_MARKER'}),ordinaryToolCall('add','menagerie_inventory',{operation:'add',operationKey:'add',agentId:'pet',item:{name:'fixture keepsake',quantity:1,consumable:false}})]);
 const entry=decode(h.receipt('WRITE','log')).entry, item=decode(h.receipt('WRITE','add')).item;
 assert.equal(entry.visitorAgentId,'parent'); assert.equal(entry.source.sessionId,'write'); assert.equal(item.origin.actor.agentId,'parent'); assert.equal(item.owner.agentId,'pet');
 assert.equal((await api('/visit-log?agentId=pet&visitorAgentId=parent')).entries[0].id,entry.id);
 await run('parent','EDIT',[ordinaryToolCall('edit','menagerie_inventory',{operation:'update',operationKey:'edit',agentId:'pet',itemId:item.id,expectedUpdatedAt:item.updatedAt,name:'edited keepsake'})]);
 const edited=decode(h.receipt('EDIT','edit')).item; assert.equal(edited.name,'edited keepsake'); assert.equal(edited.history.at(-1).actor.agentId,'parent');
 await run('other','OUTSIDER',[ordinaryToolCall('read','menagerie_visit_log',{operation:'list',agentId:'pet'}),ordinaryToolCall('inventory','menagerie_inventory',{operation:'list',agentId:'pet'})]);
 assert.deepEqual(decode(h.receipt('OUTSIDER','read')).entries,[]); assert.equal(h.receipt('OUTSIDER','inventory').ok,false);
 await h.reload();
 for (const [who,marker] of [['parent','NORMAL_WORK'],['pet','RESIDENT_CHAT']]) {await run(who,marker); assert.doesNotMatch(JSON.stringify(h.requestsFor(marker)[0].body.messages),/PRIVATE_JOURNAL_MARKER|PRIVATE_THREAD_MARKER/);}
 await run('parent','READ',[ordinaryToolCall('read','menagerie_visit_log',{operation:'list',agentId:'pet'})]); assert.equal(decode(h.receipt('READ','read')).entries[0].id,entry.id);
 await api('/residents/pet',{ownerAgentId:'other'},'PUT');
 await run('parent','REVOKED',[ordinaryToolCall('delete','menagerie_inventory',{operation:'delete',operationKey:'delete',agentId:'pet',itemId:item.id,expectedUpdatedAt:edited.updatedAt})]); assert.equal(h.receipt('REVOKED','delete').ok,false);
 const world=await h.world(); assert.equal(world.visits.length,1); assert.equal(world.interactions.length,0); assert.equal(world.notebook.length,0);
 await h.checkpoint('visitor-journal-parent-inventory',{durableReload:true,noPreload:true,currentAssignment:true});
});
