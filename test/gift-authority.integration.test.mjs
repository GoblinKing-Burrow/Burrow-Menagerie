import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeBackendAvailability, createAcceptanceHost, ordinaryToolCall, residentToolCall } from '../scripts/acceptance-host.mjs';
const available = await nativeBackendAvailability();
const skip = !available.available ? available.reason : !process.env.BURROW_POSTGRES_TEST_URL ? 'Requires guarded disposable PostgreSQL backend runner' : false;
const decode = r => typeof r.output === 'string' ? JSON.parse(r.output) : r.output;
test('single gift authority and operator duplicate reconciliation cross native IPC, PostgreSQL and child reload', {skip, timeout:120000}, async t => {
 const h = await createAcceptanceHost(); t.after(() => h.close()); t.diagnostic(`Evidence: ${h.evidenceDir}`);
 await h.stores.agents.create({id:'giver',name:'Fixture giver'});
 await h.stores.models.saveModelSelection({agentId:'giver',connectionId:h.connection.id,model:'menagerie-mock'});
 const api = async (path,body,method='GET',status=200) => { const r=await h.api(path,{method,...(body?{body}:{})});assert.equal(r.status,status,JSON.stringify(r.body));return r.body; };
 for (const id of ['recipient','other']) await api('/residents',{id,name:id,soul:'Fixture resident',orientation:'',modelConnectionId:h.connection.id,model:'menagerie-mock'},'POST');
 async function run(who,marker,calls) {h.plan(marker,{calls,answer:marker});const r=await h.run(who,marker,{sessionId:marker.toLowerCase(),runId:marker.toLowerCase()+'-run'});assert.equal(r.ok,true,JSON.stringify(r));}
 const gift={operation:'gift',operationKey:'gift',to:{kind:'agent',agentId:'recipient'},item:{name:'pod',quantity:1,consumable:false}};
 const before=await h.world();
 await run('giver','REJECT_UNTRACKED',[ordinaryToolCall('bad','menagerie_exchange',gift)]);
 assert.equal(h.receipt('REJECT_UNTRACKED','bad').ok,false);assert.deepEqual(await h.world(),before);
 await run('recipient','ACCEPT_NEW',[residentToolCall('add','menagerie_inventory',{operation:'add',operationKey:'add',item:gift.item})]);
 const original=decode(h.receipt('ACCEPT_NEW','add')).item;
 const acquisition={operation:'record_acquisition',operationKey:'provenance',itemId:original.id,kind:'gift',from:{kind:'agent',agentId:'giver'}};
 await run('recipient','RECORD_GIVER',[residentToolCall('record','menagerie_inventory',acquisition)]);
 const canonical=decode(h.receipt('RECORD_GIVER','record')).item;
 await run('giver','NO_SECOND_COPY',[ordinaryToolCall('bad','menagerie_exchange',gift)]);
 assert.equal(h.receipt('NO_SECOND_COPY','bad').ok,false);
 await run('recipient','RETRY_RECEIPT',[residentToolCall('record','menagerie_inventory',acquisition)]);
 assert.equal(decode(h.receipt('RETRY_RECEIPT','record')).replayed,true);
 assert.equal((await h.world()).registry.length,1);
 // Seed the historical second copy via actual tracked stock/transfer to exercise
 // correction without admitting the forbidden new-item giver path.
 await run('other','DONOR_STOCK',[residentToolCall('add','menagerie_inventory',{operation:'add',operationKey:'stock',item:gift.item})]);
 const stock=decode(h.receipt('DONOR_STOCK','add')).item;
 await run('other','TRACKED_GIFT',[residentToolCall('send','menagerie_exchange',{operation:'gift',operationKey:'tracked',itemId:stock.id,to:{kind:'agent',agentId:'recipient'}})]);
 // Use a second recipient-authored gift with the SAME known giver as original.
 // Operator correction must reject mismatched donors and keep all world state.
 const tracked=decode(h.receipt('TRACKED_GIFT','send')).item;
 const mismatched={operationKey:'wrong-pair',canonicalItemId:canonical.id,expectedUpdatedAt:tracked.updatedAt,canonicalExpectedUpdatedAt:canonical.updatedAt};
 const prior=await h.world();
 await api(`/residents/recipient/inventory/${tracked.id}/reconcile-duplicate`,mismatched,'POST',409);
 assert.deepEqual(await h.world(),prior);
 // Reproduce the real legacy shape in the isolated PostgreSQL aggregate only.
 // Existing pre-upgrade gift records are valid and must remain readable.
 const legacy=await h.world();
 const duplicate=legacy.items.find(i=>i.id===tracked.id), row=legacy.registry.find(r=>r.itemId===tracked.id);
 duplicate.origin.from={kind:'agent',agentId:'giver'};
 duplicate.origin.actor={kind:'agent',agentId:'giver'};
 if(duplicate.origin.source)duplicate.origin.source.agentId='giver';
 duplicate.history=duplicate.history.filter(e=>e.kind==='gift');
 duplicate.history[0].from={kind:'agent',agentId:'giver'};
 row.from={kind:'agent',agentId:'giver'};
 await h.pool.query('UPDATE mod_settings SET value_json=$3::jsonb WHERE mod_id=$1 AND name=$2',['burrow-menagerie','world/v1',JSON.stringify(legacy)]);
 await h.reload();
 const input={...mismatched,operationKey:'reconcile'};
 const corrected=await api(`/residents/recipient/inventory/${tracked.id}/reconcile-duplicate`,input,'POST');
 assert.equal(corrected.item.quantity,0);assert.equal(corrected.item.duplicateOf,canonical.id);
 assert.deepEqual(corrected.canonicalItem.origin,canonical.origin);
 assert.equal((await api('/residents/recipient/inventory')).items.length,1);
 assert.equal((await api('/archive/gifts?agentId=recipient')).entries.length,1);
 await h.reload();
 const replay=await api(`/residents/recipient/inventory/${tracked.id}/reconcile-duplicate`,input,'POST');
 assert.equal(replay.replayed,true);
 assert.equal((await h.world()).registry.length,2);
 await run('recipient','TRACKED_ALREADY_RECORDED',[residentToolCall('repeat','menagerie_inventory',{...acquisition,operationKey:'different-key'})]);
 assert.equal(h.receipt('TRACKED_ALREADY_RECORDED','repeat').ok,false);
 await h.checkpoint('one-gift-one-holding',{nativeRejectedGiverCreate:true,recipientReceipt:true,durableReconciliation:true,registryCount:1});
});
