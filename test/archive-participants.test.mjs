import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorldStore, WORLD_SETTING_KEY } from '../server/world.mjs';
import { activate, MOD_ID } from '../server/index.mjs';
import { VISITS_SETTING_KEY } from '../server/visits.mjs';
import { fakeVisitAgents } from './visit-fixture.mjs';

const party = agentId => ({ kind: 'agent', agentId });
const meta = agentId => ({ actor: party(agentId), source: { kind: 'agent-tool', agentId, sessionId: 'fixture-session', runId: 'fixture-run' } });
async function fixture() {
  let saved, writes = 0, sequence = 0, now = '2026-10-01T12:00:00.000Z';
  let visitState;
  const settings = {
    get: async (key, fallback) => key === VISITS_SETTING_KEY ? structuredClone(visitState ?? fallback) : key === WORLD_SETTING_KEY && saved ? structuredClone(saved) : fallback,
    set: async (key, value) => { if (key === VISITS_SETTING_KEY) { visitState = structuredClone(value); return; } assert.equal(key, WORLD_SETTING_KEY); saved = structuredClone(value); writes++; },
  };
  const world = createWorldStore({ settings, clock: () => now, idFactory: kind => `${kind}-${++sequence}` });
  await world.load();
  for (const [agentId, name] of [['gerald', 'Gerald'], ['idle', 'Quiet Resident'], ['dreamer', 'Dreamer']]) await world.addResident({ agentId, name, soul: '', orientation: '', operationKey: `resident-${agentId}` });
  // The accepting recipient records an untracked gift and its giver.
  const holding = await world.addInventory({ agentId: 'gerald', item: { name: 'old gift', quantity: 1, consumable: false }, operationKey: 'gift-stock', ...meta('gerald') });
  await world.recordAcquisition({ agentId: 'gerald', itemId: holding.item.id, kind: 'gift', from: party('gift-only-outsider'), operationKey: 'gift', ...meta('gerald') });
  await world.recordInteraction({ participants: [party('gerald'), party('old-outsider'), party('gift-only-outsider'), { kind: 'operator' }], what: 'Old event', when: now, operationKey: 'old-event', ...meta('gerald') });
  await world.writeDream({ agentId: 'dreamer', text: 'A reflection', operationKey: 'dream', ...meta('dreamer') });
  now = '2026-11-03T12:00:00.000Z';
  for (let index = 0; index < 52; index++) await world.recordInteraction({ participants: [party('gerald')], what: `New event ${index}`, when: now, operationKey: `new-${index}`, ...meta('gerald') });
  const routes = new Map(), nativeTags = new Map();
  const forbidden = async () => { throw new Error('Native identity catalog must not be consulted'); };
  await activate({
    id: MOD_ID, settings,
    agents: { owned: { list: async () => (await world.listResidents()).map(resident => ({ id: resident.agentId, enabled: true, modAgent: { ownerModId: MOD_ID, participantTags: ['menagerie'] } })), read: async id => ({ id, modAgent: { participantTags: nativeTags.get(id) || ['menagerie'] } }), create: forbidden,
      update: async (id, patch) => { nativeTags.set(id, structuredClone(patch.participantTags)); return { id, modAgent: { participantTags: nativeTags.get(id) } }; } }, context: { register() {}, registerShared() {} }, ...fakeVisitAgents },
    tools: { register() {} },
    api: Object.fromEntries(['get', 'post', 'put', 'delete'].map(method => [method, (path, handler) => routes.set(`${method} ${path}`, handler)])),
  });
  return {
    world, snapshot: () => structuredClone(saved), get writes() { return writes; },
    request: (path = '/archive/participants', query = {}, auth = { enabled: true, authenticated: true }) => routes.get(`get ${path}`)({ query, auth }),
  };
}

test('participant catalog includes all archive history before day filtering and pagination, plus named residents', async () => {
  const f = await fixture();
  const before = f.snapshot(), writes = f.writes;
  const firstPage = await f.request('/archive/interactions', { limit: '50' });
  assert.equal(firstPage.body.hasMore, true);
  assert.equal(firstPage.body.entries.some(entry => entry.participants.some(p => p.agentId === 'old-outsider')), false);
  const selectedDay = await f.request('/archive/interactions', { date: '2026-11-03', timeZone: 'UTC', limit: '200' });
  assert.equal(selectedDay.body.entries.some(entry => entry.participants.some(p => p.agentId === 'old-outsider')), false);
  const response = await f.request();
  assert.equal(response.status, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(response.body, { ok: true, complete: true, participants: [
    { agentId: 'dreamer', name: 'Dreamer' },
    { agentId: 'gerald', name: 'Gerald' },
    { agentId: 'gift-only-outsider' },
    { agentId: 'idle', name: 'Quiet Resident' },
    { agentId: 'old-outsider' },
  ] });
  assert.deepEqual((await f.request()).body, response.body, 'stable and duplicate-free');
  const filtered = await f.request('/archive/interactions', { agentId: 'old-outsider' });
  assert.equal(filtered.body.entries.length, 1);
  assert.equal((await f.request('/archive/gifts', { agentId: 'gift-only-outsider' })).body.entries.length, 1);
  assert.equal((await f.request('/archive/dreams', { agentId: 'dreamer' })).body.entries.length, 1);
  assert.equal(f.writes, writes);
  assert.deepEqual(f.snapshot(), before);
});

test('participant catalog requires operator auth, rejects all query fields, and never writes', async () => {
  const f = await fixture();
  const before = f.snapshot(), writes = f.writes;
  for (const auth of [undefined, {}, { enabled: true, authenticated: false }]) {
    // undefined default arguments choose fixture's authenticated mode; use null for absent auth.
    const response = await f.request('/archive/participants', {}, auth === undefined ? null : auth);
    assert.equal(response.status, 401);
    assert.equal(response.body.error, 'operator_authentication_required');
  }
  assert.equal((await f.request('/archive/participants', {}, { enabled: false })).status, 200);
  for (const query of [{ date: '2026-11-03' }, { limit: '50' }, { agentId: 'gerald' }, { cursor: 'fake' }, []]) {
    assert.deepEqual((await f.request('/archive/participants', query)).body, { ok: false, error: 'invalid_fields' });
  }
  assert.equal(f.writes, writes);
  assert.deepEqual(f.snapshot(), before);
});


test('Archive catalog identities round-trip exactly through registered selection routes', async () => {
  const f = await fixture();
  const identities = ['a'.repeat(97), 'b'.repeat(256), '访客🦝', '访客🦝 ', 'A'.repeat(97)];
  for (const [index, identity] of identities.entries()) {
    await f.world.recordInteraction({ participants: [party('gerald'), party(identity)], what: `identity ${index}`, operationKey: `identity-${index}`, ...meta('gerald') });
  }
  const before = f.snapshot(), writes = f.writes;
  const catalog = await f.request();
  for (const [index, identity] of identities.entries()) {
    assert(catalog.body.participants.some(p => p.agentId === identity));
    const selected = await f.request('/archive/interactions', { agentId: identity, limit: '1' });
    assert.equal(selected.status, 200);
    assert.equal(selected.body.entries.length, 1);
    assert.equal(selected.body.entries[0].what, `identity ${index}`);
    assert.equal(selected.body.hasMore, false);
  }
  assert.equal(f.writes, writes);
  assert.deepEqual(f.snapshot(), before);
});

test('Archive selection rejects invalid identities and unauthorized reads without writes', async () => {
  const f = await fixture();
  const before = f.snapshot(), writes = f.writes;
  for (const path of ['/archive/interactions', '/archive/gifts', '/archive/dreams']) {
    for (const agentId of ['', '   ', 42, null, [], {}, 'x'.repeat(257)]) {
      const response = await f.request(path, { agentId });
      assert.equal(response.status, 400);
      assert.equal(response.body.error, 'invalid_agent_id');
    }
    for (const auth of [null, {}, { enabled: true, authenticated: false }]) {
      const response = await f.request(path, { agentId: '访客🦝' }, auth);
      assert.equal(response.status, 401);
      assert.equal(response.body.error, 'operator_authentication_required');
      assert.equal(response.body.entries, undefined);
    }
  }
  assert.equal(f.writes, writes);
  assert.deepEqual(f.snapshot(), before);
});


test('queued participant projection matches the full-world reference and observes fresh durable writes', async () => {
  const f = await fixture();
  await f.world.writeDream({ agentId: 'dreamer', text: 'x'.repeat(4000), operationKey: 'large-dream', ...meta('dreamer') });
  await f.world.writeNotebook({ agentId: 'gerald', text: '🦝'.repeat(4000), operationKey: 'large-note', ...meta('gerald') });
  const pending = f.world.recordInteraction({ participants: [party('访客🦝'), party('gerald')], what: 'fresh queued entry', operationKey: 'queued-catalog', ...meta('gerald') });
  const projected = f.world.archiveParticipants();
  await pending;
  const actual = await projected;
  const snapshot = await f.world.read();
  const participants = new Map(snapshot.residents.map(r => [r.agentId, { agentId: r.agentId, name: r.name }]));
  const include = id => { if (!participants.has(id)) participants.set(id, { agentId: id }); };
  const includeParty = p => { if (p?.kind === 'agent') include(p.agentId); };
  for (const row of snapshot.registry) { includeParty(row.from); includeParty(row.to); }
  for (const row of snapshot.interactions) row.participants.forEach(includeParty);
  for (const row of snapshot.dreams) include(row.agentId);
  const expected = { participants: [...participants.values()].sort((a,b) => a.agentId < b.agentId ? -1 : a.agentId > b.agentId ? 1 : 0), complete: true };
  assert.deepEqual(actual, expected);
  assert(actual.participants.some(p => p.agentId === '访客🦝'));
  const writes = f.writes;
  assert.deepEqual((await f.request()).body, { ok: true, ...expected });
  actual.participants[0].name = 'mutated output';
  assert.deepEqual(await f.world.archiveParticipants(), expected);
  // A separately admitted writer must be visible: the projection cannot use a cached world.
  await f.world.recordInteraction({ participants: [party('later'), party('gerald')], what: 'later', operationKey: 'later-catalog', ...meta('gerald') });
  assert((await f.request()).body.participants.some(p => p.agentId === 'later'));
  assert.equal(f.writes, writes + 1);
});
