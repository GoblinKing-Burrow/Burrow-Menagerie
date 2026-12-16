import { createHash } from 'node:crypto';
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

function paged(pages) {
  const addressedResidents = [{ agentId: 'resident' }], calls = [];
  const service = createResidentContinuity({ continuity: { register() {}, async recall(query) {
    calls.push(query);
    return pages.shift();
  } } }, { residents: async () => addressedResidents });
  return { calls, read: maxBytes => service.recall({ agentId: 'goblin', addressedResidents, maxBytes }) };
}
const last = { id: '51', updatedAt: '2026-01-01', summary: '🦑\n"\\' };
function split() {
  const raw = JSON.stringify(last), chars = Array.from(raw);
  const digest = createHash('sha256').update(raw).digest('hex');
  const cut = chars.indexOf('🦑') + 1;
  return [[0, cut], [cut, chars.length]].map(([start, end]) => ({
    id: last.id, updatedAt: last.updatedAt, content: chars.slice(start, end).join(''),
    segment: { encoding: 'json', cardId: last.id, start, end, total: chars.length, digest }
  }));
}
test('continuation beyond 50 keeps scope and reconstructs only whole digest-verified JSON cards', async () => {
  const cards = Array.from({ length: 50 }, (_, i) => ({ id: String(i) }));
  const [a,b] = split();
  const f = paged([{ cards, hasMore:true, nextCursor:'C' }, { cards:[a], hasMore:true, nextCursor:'D' }, { cards:[b] }]);
  const [record] = await f.read();
  const [thread] = JSON.parse(record.content.split('\n')[1]);
  assert.deepEqual(thread.cards, [...cards, last]);
  assert.equal(thread.hasMore, false);
  assert.deepEqual(f.calls, [{}, {cursor:'C'}, {cursor:'D'}].map(q => ({agentId:'goblin', subjectId:'resident', ...q})));
});
test('broken segment or budget stop discloses omission without injecting fragments', async () => {
  for (const mode of ['gap','tamper','short','budget']) {
    const [a,b] = split();
    if (mode === 'gap') b.segment.start--;
    if (mode === 'tamper') b.content = b.content.replace('}', '!');
    const pages = [{cards:[a],hasMore:true,nextCursor:'C'}, {cards:[b]}];
    if (mode === 'short') pages[0].hasMore = false;
    if (mode === 'budget') a.segment.total = 99999;
    const [record] = await paged(pages).read(500);
    const [thread] = JSON.parse(record.content.split('\n')[1]);
    assert.deepEqual(thread.cards, []);
    assert.equal(thread.hasMore, true);
    assert.ok(Buffer.byteLength(JSON.stringify(record)) <= 500);
  }
});

test('omitted scope is disclosed even when the thread header cannot fit', async () => {
  const f = paged([]);
  const [record] = await f.read(180);
  assert.match(record.content, /omitted/);
  assert.ok(Buffer.byteLength(JSON.stringify(record)) <= 180);
  assert.equal(f.calls.length, 0);
});

test('a repeating cursor cannot loop; a second scope cannot silently disappear', async () => {
  const f = paged(['a','b'].map(id => ({ cards: [{id}], hasMore: true, nextCursor: 'same' })));
  const [record] = await f.read();
  assert.equal(f.calls.length, 2);
  assert.match(record.content, /"hasMore":true/);
  const addressedResidents = [{ agentId:'first' }, { agentId:'second' }];
  const service = createResidentContinuity({continuity:{register() {}, recall:async () => ({ cards:[last] })}}, {residents:async()=>addressedResidents});
  const args = { agentId:'goblin', addressedResidents };
  const [single] = await service.recall({...args, addressedResidents: addressedResidents.slice(0,1)});
  const maxBytes = Buffer.byteLength(JSON.stringify(single));
  const [limited] = await service.recall({...args, maxBytes});
  assert.ok(Buffer.byteLength(JSON.stringify(limited)) <= maxBytes);
  assert.match(limited.content, /additional threads omitted/);
  assert.deepEqual(JSON.parse(limited.content.split('\n')[1])[0].cards, [last]);
});
