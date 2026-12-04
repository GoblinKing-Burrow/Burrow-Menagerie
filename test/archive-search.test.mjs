import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorldStore, WORLD_SETTING_KEY } from '../server/world.mjs';
import { activate, MOD_ID } from '../server/index.mjs';
import { VISITS_SETTING_KEY } from '../server/visits.mjs';
import { fakeVisitAgents } from './visit-fixture.mjs';
const party = agentId => ({ kind: 'agent', agentId });
const streams = ['listRegistry', 'listInteractions', 'listDreams'];
async function fixture(count = 53) {
  let saved, writes = 0, seq = 0, now = '2026-11-02T05:00:00.000Z';
  let visitState;
  const settings = {
    get: async (key, fallback) => key === VISITS_SETTING_KEY ? structuredClone(visitState ?? fallback) : key === WORLD_SETTING_KEY && saved ? structuredClone(saved) : fallback,
    set: async (key, value) => { if (key === VISITS_SETTING_KEY) { visitState = structuredClone(value); return; } assert.equal(key, WORLD_SETTING_KEY); saved = structuredClone(value); writes++; },
  };
  const world = createWorldStore({ settings, clock: () => now, idFactory: kind => `${kind}-${String(++seq).padStart(5, '0')}` });
  await world.load();
  await world.addResident({ agentId: 'gerald', name: 'Gerald Sparkle', soul: 'Private soul phrase', orientation: 'Private orientation phrase', operationKey: 'resident' });
  const entries = [];
  for (let index = 0; index < count; index++) {
    now = new Date(Date.parse('2026-11-03T04:00:00Z') + index * 1000).toISOString();
    const marker = index < 3 ? 'Rare [treasure].*' : 'Ordinary';
    const meta = { actor: party('gerald'), source: { kind: 'agent-tool', agentId: 'gerald', sessionId: 'Archive session', runId: `source-run-${index}`, jobId: 'reflection-job' } };
    const { item } = await world.addInventory({ agentId: 'gerald', item: { name: `${marker} ${index}`, description: 'Copper keepsake', quantity: 1, consumable: false }, operationKey: `item-${index}`, ...meta });
    const gift = await world.exchange({ kind: 'gift', to: { kind: 'operator' }, itemId: item.id, why: 'Thoughtful reason', occasion: 'Harvest festival', notes: 'Exchange notes', operationKey: `gift-${index}`, ...meta });
    const interaction = await world.recordInteraction({ participants: [party('gerald'), party('ordinary-visitor')], what: `${marker} ${index}`, when: now, notes: 'Shared moment', projectRefs: ['project-lantern'], exchangeIds: [gift.entry.id], operationKey: `interaction-${index}`, ...meta });
    const dream = await world.writeDream({ agentId: 'gerald', title: `Night reflection ${index}`, text: `${marker} ${index}`, operationKey: `dream-${index}`, ...meta });
    entries.push({ gift: gift.entry, interaction: interaction.entry, dream: dream.entry });
  }
  const routes = new Map(), nativeTags = new Map(), forbidden = async () => { throw new Error('No native catalog'); };
  await activate({ id: MOD_ID, settings, agents: { owned: { list: async () => (await world.listResidents()).map(resident => ({ id: resident.agentId, enabled: true, modAgent: { ownerModId: MOD_ID, participantTags: ['menagerie'] } })), read: async id => ({ id, modAgent: { participantTags: nativeTags.get(id) || ['menagerie'] } }), create: forbidden,
    update: async (id, patch) => { nativeTags.set(id, structuredClone(patch.participantTags)); return { id, modAgent: { participantTags: nativeTags.get(id) } }; } }, context: { register() {}, registerShared() {} }, ...fakeVisitAgents }, tools: { register() {} }, api: Object.fromEntries(['get','post','put','delete'].map(method => [method, (path, fn) => routes.set(`${method} ${path}`, fn)])) });
  return { world, entries, get writes() { return writes; }, snapshot: () => structuredClone(saved), request: (kind, query) => routes.get(`get /archive/${kind}`)({ query, auth: { enabled: true, authenticated: true } }) };
}

test('search scans full history before pagination, combines every filter and leaves state unchanged', async () => {
  const f = await fixture(), before = f.snapshot(), writes = f.writes;
  for (const stream of streams) {
    const first = await f.world[stream]({ limit: 50 });
    assert.equal(first.entries.length, 50);
    assert.equal(first.entries.some(entry => /Rare/.test(entry.text || entry.what || entry.item.name)), false);
    const query = { search: '  RARE [TREASURE].*  ', date: '2026-11-02', timeZone: 'America/New_York', agentId: 'gerald', limit: 2 };
    const page = await f.world[stream](query);
    assert.equal(page.entries.length, 2);
    assert.equal(page.hasMore, true);
    const next = await f.world[stream]({ ...query, cursor: page.nextCursor });
    assert.equal(next.entries.length, 1);
    assert.equal(next.hasMore, false);
    assert.equal(new Set([...page.entries, ...next.entries].map(entry => entry.id)).size, 3);
    assert.equal((await f.world[stream]({ ...query, timeZone: 'UTC' })).entries.length, 0);
    assert.equal((await f.world[stream]({ ...query, agentId: 'missing' })).entries.length, 0);
    assert.equal((await f.world[stream]({ search: '^Rare' })).entries.length, 0, 'not a regex');
    await assert.rejects(f.world[stream]({ search: 'Ordinary 52', cursor: page.nextCursor }), { code: 'invalid_cursor' });
    for (const search of ['', ' \n\t ']) assert.deepEqual(await f.world[stream]({ search }), await f.world[stream]({}));
  }
  assert.equal(f.writes, writes); assert.deepEqual(f.snapshot(), before);
});

test('search covers current narrative, parties, saved names, IDs and source metadata without unrelated or historical content', async () => {
  const f = await fixture(1);
  for (const stream of streams) {
    for (const search of ['gerald sparkle', 'GERALD', 'source-run-0', 'reflection-job', 'archive SESSION', '2026-11-03T04:00:00', 'agent-tool']) assert.equal((await f.world[stream]({ search })).entries.length, 1, `${stream} ${search}`);
    for (const search of ['Private soul phrase', 'Private orientation phrase', 'invented-name', 'gerald sparkle source-run-0']) assert.equal((await f.world[stream]({ search })).entries.length, 0, 'no invented cross-field match');
  }
  for (const search of ['Copper keepsake', 'Thoughtful reason', 'Harvest festival', 'Exchange notes', 'operator', 'gift', f.entries[0].gift.id, f.entries[0].gift.itemId]) assert.equal((await f.world.listRegistry({ search })).entries.length, 1, search);
  for (const search of ['Shared moment', 'ordinary-visitor', 'project-lantern', f.entries[0].gift.id]) assert.equal((await f.world.listInteractions({ search })).entries.length, 1, search);
  assert.equal((await f.world.listDreams({ search: 'Night reflection' })).entries.length, 1);
  await f.world.updateInteraction({ interactionId: f.entries[0].interaction.id, what: 'New account', operationKey: 'edit', actor: party('gerald'), source: { kind: 'agent-tool', agentId: 'gerald', sessionId: 'edit-session', runId: 'edit-run' } });
  assert.equal((await f.world.listInteractions({ search: 'Rare' })).entries.length, 0, 'prior revisions are not current content');
  assert.equal((await f.world.listInteractions({ search: 'edit-run' })).entries.length, 1);
});

test('search is bounded and validated in world and real adapter routes, including empty and whitespace', async () => {
  const f = await fixture(1), before = f.snapshot(), writes = f.writes;
  for (const [kind, stream] of [['gifts', 'listRegistry'], ['interactions', 'listInteractions'], ['dreams', 'listDreams']]) {
    for (const search of [null, [], {}, 42, 'a'.repeat(501), ' '.repeat(501)]) {
      await assert.rejects(f.world[stream]({ search }), { code: 'invalid_search' });
      const response = await f.request(kind, { search });
      assert.equal(response.status, 400);
      assert.deepEqual(response.body, { ok: false, error: 'invalid_search' });
    }
    assert.equal((await f.request(kind, { search: 'a'.repeat(500) })).status, 200);
    for (const search of ['', '  ', 'RARE']) {
      const response = await f.request(kind, { search, limit: '1', date: '2026-11-02', timeZone: 'America/New_York', agentId: 'gerald' });
      assert.equal(response.status, 200);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.equal(response.body.entries.length, 1);
    }
    assert.equal((await f.request(kind, { search: 'Rare', unexpected: true })).status, 400);
  }
  assert.equal(f.writes, writes); assert.deepEqual(f.snapshot(), before);
});
test('concurrent historical acquisition fields remain searchable without changing recording-date semantics',async()=>{
 const f=await fixture(0),meta={actor:party('gerald'),source:{kind:'agent-tool',agentId:'gerald',sessionId:'history',runId:'history-run'}};
 const {item}=await f.world.addInventory({agentId:'gerald',item:{name:'Older keepsake',quantity:1,consumable:false},operationKey:'old-item',...meta});
 await f.world.recordAcquisition({agentId:'gerald',itemId:item.id,kind:'gift',what:'Remembered gift',where:'Moonlit workshop',when:'2020-01-02T03:00:00Z',operationKey:'historical',...meta});
 const before=f.snapshot(),writes=f.writes;
 for(const search of ['moonlit workshop','historical report','remembered gift'])assert.equal((await f.world.listRegistry({search})).entries.length,1);
 assert.equal((await f.world.listRegistry({search:'moonlit',date:'2020-01-02'})).entries.length,0);
 assert.equal((await f.world.listRegistry({search:'moonlit',date:'2026-11-02'})).entries.length,1);
 assert.deepEqual(f.snapshot(),before);assert.equal(f.writes,writes);
});
