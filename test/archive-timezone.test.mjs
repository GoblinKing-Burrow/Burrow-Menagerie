import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorldStore, WORLD_SETTING_KEY } from '../server/world.mjs';
import { activate, MOD_ID } from '../server/index.mjs';
import { VISITS_SETTING_KEY } from '../server/visits.mjs';
import { fakeVisitAgents } from './visit-fixture.mjs';

const party = agentId => ({ kind: 'agent', agentId });
const streams = ['listRegistry', 'listInteractions', 'listDreams'];
async function fixture(stamps) {
  let stored, writes = 0, now = '2026-01-01T00:00:00.000Z', sequence = 0;
  let visitState;
  const settings = {
    async get(key, fallback) { return key === VISITS_SETTING_KEY ? structuredClone(visitState ?? fallback) : key === WORLD_SETTING_KEY && stored ? structuredClone(stored) : fallback; },
    async set(key, value) { if (key === VISITS_SETTING_KEY) { visitState = structuredClone(value); return; } assert.equal(key, WORLD_SETTING_KEY); writes++; stored = structuredClone(value); },
  };
  const world = createWorldStore({ settings, clock: () => now, idFactory: kind => `${kind}-${++sequence}` });
  await world.load();
  await world.addResident({ agentId: 'gerald', name: 'Gerald', soul: '', orientation: '', operationKey: 'resident' });
  for (const stamp of stamps) {
    now = stamp;
    const meta = { actor: party('gerald'), source: { kind: 'agent-tool', agentId: 'gerald', sessionId: 'test-session', runId: stamp } };
    const { item } = await world.addInventory({ agentId: 'gerald', item: { name: stamp, quantity: 1, consumable: false }, operationKey: `item-${stamp}`, ...meta });
    await world.exchange({ kind: 'gift', to: { kind: 'operator' }, itemId: item.id, operationKey: `gift-${stamp}`, ...meta });
    await world.recordInteraction({ participants: [party('gerald'), { kind: 'operator' }], what: stamp, when: stamp, operationKey: `interaction-${stamp}`, ...meta });
    await world.writeDream({ agentId: 'gerald', text: stamp, operationKey: `dream-${stamp}`, ...meta });
  }
  return { world, settings, get writes() { return writes; }, snapshot: () => structuredClone(stored) };
}
const times = page => page.entries.map(entry => entry.createdAt);

test('explicit calendar timezone changes day boundaries in all streams, legacy stays UTC, reads preserve data', async () => {
  const f = await fixture(['2026-11-02T04:59:59.999Z', '2026-11-02T05:00:00.000Z', '2026-11-03T04:59:59.999Z', '2026-11-03T05:00:00.000Z']);
  const before = f.snapshot(), writes = f.writes;
  for (const stream of streams) {
    assert.deepEqual(times(await f.world[stream]({ date: '2026-11-02' })), ['2026-11-02T05:00:00.000Z', '2026-11-02T04:59:59.999Z']);
    assert.deepEqual(times(await f.world[stream]({ date: '2026-11-02', timeZone: 'America/New_York' })), ['2026-11-03T04:59:59.999Z', '2026-11-02T05:00:00.000Z']);
    assert.deepEqual(await f.world[stream]({ date: '2026-11-02', timeZone: 'UTC' }), await f.world[stream]({ date: '2026-11-02' }));
    const first = await f.world[stream]({ date: '2026-11-02', timeZone: 'America/New_York', agentId: 'gerald', limit: 1 });
    assert.equal(first.hasMore, true);
    const second = await f.world[stream]({ date: '2026-11-02', timeZone: 'America/New_York', agentId: 'gerald', limit: 1, cursor: first.nextCursor });
    assert.deepEqual(times(second), ['2026-11-02T05:00:00.000Z']);
    assert.equal(second.hasMore, false);
    assert.equal(second.nextCursor, null);
    assert.deepEqual(times(await f.world[stream]({ date: '2026-11-02', timeZone: 'America/New_York', agentId: 'absent' })), []);
  }
  assert.equal(f.writes, writes);
  assert.deepEqual(f.snapshot(), before);
});

test('spring-forward and fall-back civil days include the correct 23/25 hour intervals', async () => {
  for (const [date, stamps] of [
    ['2026-03-08', ['2026-03-08T04:59:59.999Z', '2026-03-08T05:00:00.000Z', '2026-03-09T03:59:59.999Z', '2026-03-09T04:00:00.000Z']],
    ['2026-11-01', ['2026-11-01T03:59:59.999Z', '2026-11-01T04:00:00.000Z', '2026-11-02T04:59:59.999Z', '2026-11-02T05:00:00.000Z']],
  ]) {
    const { world } = await fixture(stamps);
    for (const stream of streams) assert.deepEqual(times(await world[stream]({ date, timeZone: 'America/New_York' })), [stamps[2], stamps[1]]);
  }
});

test('non-whole-hour zones, leap dates and strict invalid queries are supported', async () => {
  const { world } = await fixture(['2024-02-28T18:14:59.999Z', '2024-02-28T18:15:00.000Z', '2024-02-29T18:14:59.999Z', '2024-02-29T18:15:00.000Z']);
  for (const stream of streams) {
    assert.deepEqual(times(await world[stream]({ date: '2024-02-29', timeZone: 'Asia/Kathmandu' })), ['2024-02-29T18:14:59.999Z', '2024-02-28T18:15:00.000Z']);
    for (const date of ['2026-02-29', '2026-04-31', '2026-1-01', '', '2026-01-01T00:00:00Z']) await assert.rejects(world[stream]({ date, timeZone: 'UTC' }), { code: 'invalid_date' });
    for (const timeZone of ['No/Such_Zone', '', ' UTC ', '+05:00', 5, null, ['UTC']]) await assert.rejects(world[stream]({ date: '2024-02-29', timeZone }), { code: 'invalid_time_zone' });
    await assert.rejects(world[stream]({ timeZone: 'UTC', timezone: 'UTC' }), { code: 'invalid_fields' });
    assert.equal((await world[stream]({ timeZone: 'UTC' })).entries.length, 4);
  }
});

test('interaction civil day follows occurrence time rather than record creation', async () => {
  const f = await fixture([]);
  await f.world.recordInteraction({ participants: [party('gerald')], what: 'Later recorded event', when: '2026-11-03T04:59:00Z', operationKey: 'occurrence', actor: party('gerald'), source: { kind: 'agent-tool', agentId: 'gerald', sessionId: 'test-session', runId: 'test-run' } });
  const page = await f.world.listInteractions({ date: '2026-11-02', timeZone: 'America/New_York' });
  assert.equal(page.entries.length, 1);
  assert.equal(page.entries[0].createdAt, '2026-01-01T00:00:00.000Z');
});

test('real adapter passes timezone through all read-only routes and reports safe validation errors', async () => {
  const f = await fixture(['2026-11-03T04:59:59.999Z']);
  const routes = new Map();
  const noop = async () => {};
  const nativeTags = new Map();
  await activate({
    id: MOD_ID, settings: f.settings,
    agents: { owned: { list: async () => [{ id: 'gerald', enabled: true, modAgent: { ownerModId: MOD_ID, participantTags: ['menagerie'] } }], create: noop,
      read: async id => ({ id, modAgent: { participantTags: nativeTags.get(id) || ['menagerie'] } }),
      update: async (id, patch) => { nativeTags.set(id, structuredClone(patch.participantTags)); return { id, modAgent: { participantTags: nativeTags.get(id) } }; } }, context: { register() {}, registerShared() {} }, ...fakeVisitAgents },
    tools: { register() {} },
    api: Object.fromEntries(['get', 'post', 'put', 'delete'].map(method => [method, (path, fn) => routes.set(`${method} ${path}`, fn)])),
  });
  const before = f.snapshot(), writes = f.writes;
  for (const stream of ['gifts', 'interactions', 'dreams']) {
    const call = (query, auth = { enabled: true, authenticated: true }) => routes.get(`get /archive/${stream}`)({ query, auth });
    const response = await call({ date: '2026-11-02', timeZone: 'America/New_York', limit: '1' });
    assert.equal(response.status, 200);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.body.entries.length, 1);
    assert.equal((await call({ date: '2026-11-02' })).body.entries.length, 0);
    assert.deepEqual((await call({ date: '2026-11-02', timeZone: 'secret/private/not-a-zone' })).body, { ok: false, error: 'invalid_time_zone' });
    assert.equal((await call({ timeZone: ['UTC'] })).status, 400);
    assert.equal((await call({ date: '2026-02-29', timeZone: 'UTC' })).status, 400);
    assert.equal((await call({ timeZone: 'UTC', limit: '201' })).status, 400);
    assert.equal((await call({ timeZone: 'UTC', unexpected: 'field' })).status, 400);
    assert.equal((await call({ timeZone: 'UTC' }, { enabled: true, authenticated: false })).status, 401);
  }
  assert.equal(f.writes, writes);
  assert.deepEqual(f.snapshot(), before);
});
