import test from 'node:test';
import assert from 'node:assert/strict';
import { createResidentContinuity } from '../server/continuity.mjs';

test('group rosters cannot broaden a goblin recall scope or guess a resident counterparty', async () => {
  const calls = [];
  const residents = [{agentId:'resident'}];
  const service = createResidentContinuity({continuity:{register:async()=>{},recall:async q=>{calls.push(q);return {cards:[]};}}}, {residents:async()=>residents});
  const participants = [{agentId:'resident'}, {agentId:'goblin-a'}, {agentId:'goblin-b'}, {agentId:'goblin-c'}];
  await service.recall({agentId:'goblin-a',participants,addressedResidents:residents});
  assert.deepEqual(calls,[{agentId:'goblin-a',subjectId:'resident'}]);
  calls.length=0;
  await service.recall({agentId:'resident',participants,addressedResidents:residents});
  assert.deepEqual(calls,[]);
});

test('aggregate recall stays within the existing context envelope budget and signals omission', async () => {
  const residents = [{agentId:'resident-a'},{agentId:'resident-b'}];
  const cards=Array.from({length:50},(_,i)=>({id:String(i),summary:'x'.repeat(1800)}));
  const service=createResidentContinuity({continuity:{register:async()=>{},recall:async()=>({cards})}}, {residents:async()=>residents});
  const records=await service.recall({agentId:'goblin',participants:[],addressedResidents:residents,maxBytes:12000});
  assert.ok(Buffer.byteLength(JSON.stringify(records[0]))<=12000);
  assert.match(records[0].content,/"hasMore":true/);
  assert.ok(JSON.parse(records[0].content.split('\n')[1])[0].cards.length<50);
});
