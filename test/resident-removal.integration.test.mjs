import test from 'node:test';
import assert from 'node:assert/strict';
import { createAcceptanceHost, nativeBackendAvailability, targetRoot, until } from '../scripts/acceptance-host.mjs';

const available = await nativeBackendAvailability();
const skip = !available.available ? available.reason : !process.env.BURROW_POSTGRES_TEST_URL && 'Requires the guarded disposable Core PostgreSQL runner';

test('DELETE crosses the real child/native boundary, removes only the chosen identity and Dream schedule, and replays after reload', { skip, timeout: 60000 }, async t => {
  const h = await createAcceptanceHost();
  t.after(() => h.close());
  t.diagnostic(`Source: ${targetRoot}; evidence: ${h.evidenceDir}`);
  const api = async (method, path, body) => {
    const result = await h.api(path, { method, body });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body;
  };
  const removed = 'fixture-to-delete', kept = 'fixture-to-keep';
  const path = id => `/residents/${id}`;
  for (const id of [removed, kept]) {
    await api('POST', '/residents', { id, name: id, soul: `personal:${id}`, orientation: '', modelConnectionId: h.connection.id, model: 'menagerie-mock' });
    await api('PUT', `${path(id)}/dreams/configuration`, { enabled: true, cron: '0 2 * * *', prompt: 'Fixture', modelConnectionId: null, model: null });
    await api('POST', `${path(id)}/notebook`, { operationKey: id, text: `private notebook:${id}` });
  }
  const jobs = () => h.stores.scheduledJobs.listJobs({ ownerModId: 'burrow-menagerie' });
  assert.deepEqual((await jobs()).map(j => j.agentId).sort(), [removed, kept].sort());
  assert.equal((await h.api(path(removed), { method: 'DELETE', denyAuth: true })).status, 401);
  // Keep a real Core external turn running (loopback mock model). Removal
  // must not erase the Dream job or the resident to clear Core's busy guard.
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  h.plan('DELETE_BUSY_FIXTURE', async () => { await gate; return { role: 'assistant', content: 'done' }; });
  let turnId;
  try {
    const accepted = await h.api(`${path(removed)}/chat`, { method: 'POST', body: { sessionId: 'delete-busy', message: 'DELETE_BUSY_FIXTURE', idempotencyKey: 'delete-busy' } });
    assert.equal(accepted.status, 202); turnId = accepted.body.turn.id;
    await until(() => h.requestsFor('DELETE_BUSY_FIXTURE').length, 'mock model reached');
    const busy = await h.api(path(removed), { method: 'DELETE' });
    assert.equal(busy.status, 409, JSON.stringify(busy.body));
    assert.equal(busy.body.code, 'agent_has_active_work');
    assert.equal((await api('GET', path(removed))).notebook.length, 1);
    assert.equal((await jobs()).length, 2);
  } finally { release(); }
  await until(async () => (await api('GET', `/turns/${turnId}`)).turn.status === 'succeeded', 'mock turn settles');
  assert.equal((await api('DELETE', path(removed))).agentId, removed);
  assert.ok(!await h.stores.agents.get(removed));
  assert.ok(await h.stores.agents.get(kept));
  assert.deepEqual((await jobs()).map(j => j.agentId), [kept]);
  await h.reload();
  assert.equal((await api('DELETE', path(removed))).replayed, true);
  const world = await h.world();
  assert.deepEqual(world.notebook.map(n => n.agentId), [kept]);
  assert.ok(!JSON.stringify(world).includes(`personal:${removed}`));
  assert.ok(!JSON.stringify(world).includes(`private notebook:${removed}`));
  assert.deepEqual((await api('GET', '/residents')).residents.map(r => r.agentId), [kept]);
});
