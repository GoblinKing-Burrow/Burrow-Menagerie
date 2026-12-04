import test from 'node:test';
import assert from 'node:assert/strict';
import { createAcceptanceHost, nativeBackendAvailability, nativeCall, until, backendRoot, targetRoot } from '../scripts/acceptance-host.mjs';
import { VISITS_SETTING_KEY } from '../server/visits.mjs';

const available = await nativeBackendAvailability();
const skip = !available.available ? available.reason : !process.env.BURROW_POSTGRES_TEST_URL
  ? `Requires owned disposable PostgreSQL: from ${backendRoot}, BURROW_TEST_DISPOSABLE_POSTGRES=1 npm run test:files -- ${targetRoot}/test/visits.integration.test.mjs` : false;

test('real child recovers delayed Core completion, retains decisions in PostgreSQL and sends one native companion A2A', { skip, timeout: 90000 }, async t => {
  const h = await createAcceptanceHost({ evidenceParent: '/tmp/menagerie-visits-reliability',
    modelResponder: ({ task, results }) => task.includes('visit with your Menagerie companion') && !results.length
      ? { role: 'assistant', content: null, tool_calls: [nativeCall('visit', 'agent_send_message', {
        recipientAgentId: 'visit-resident', content: 'Hello, little friend. What are you up to?',
        messageMode: 'request_reply_complete', reason: 'Spend a little time together',
      })] }
      : { role: 'assistant', content: 'A friendly local fixture reply.' },
  });
  t.after(() => h.close());
  const owner = await h.stores.agents.create({ id: 'visit-parent', name: 'Visit parent' });
  await h.stores.models.saveModelSelection({ agentId: owner.id, connectionId: h.connection.id, model: 'menagerie-mock' });
  assert.equal((await h.api('/residents', { method: 'POST', body: { id: 'visit-resident', name: 'Visit resident',
    soul: 'An independent curious creature.', orientation: 'Be yourself.', ownerAgentId: owner.id,
    modelConnectionId: h.connection.id, model: 'menagerie-mock' } })).status, 200);
  // Five native residents exceed the old per-resident RPC fan-out budget.
  // Keep only the target resident assigned to this owner so selection is deterministic.
  for (let i = 1; i <= 4; i++) {
    const added = await h.api('/residents', { method: 'POST', body: { id: `visit-bystander-${i}`, name: `Bystander ${i}`,
      soul: 'A fixture resident.', orientation: 'Be yourself.', modelConnectionId: h.connection.id, model: 'menagerie-mock' } });
    assert.equal(added.status, 200, JSON.stringify(added.body));
  }
  const roster = await h.api('/residents');
  assert.equal(roster.status, 200);
  assert.equal(roster.body.residents.length, 5);
  const config = { enabled: true, minRunMinutes: 10, chancePercent: 100, cooldownMinutes: 240 };
  assert.equal((await h.api('/social-visits/settings', { method: 'PUT', body: config })).status, 200);
  assert.equal((await h.api('/social-visits/decisions', { denyAuth: true })).status, 401);
  await h.unload();
  // Feed time, not test sleep: recreate the observed 55-minute catch-up delay.
  const completed = new Date(Date.now() - 55 * 60_000).toISOString();
  const completion = await h.stores.agentRuns.record({ agentId: owner.id, sessionId: 'operator', runId: 'delayed-long-work',
    source: 'operator-chat', origin: 'operator', startedAt: new Date(Date.parse(completed) - 120 * 60_000).toISOString(),
    completedAt: completed, durationMs: 120 * 60_000, outcome: 'completed' });
  await h.reload();
  await until(async () => (await h.stores.agentRuns.list()).events.some(e => e.source === 'a2a' && e.agentId === 'visit-resident'), 'actual native A2A recipient event');
  await until(async () => (await h.pool.query("SELECT status FROM mod_external_turns WHERE owner_mod_id='burrow-menagerie'")).rows[0]?.status === 'succeeded', 'visit turn complete');
  const first = await h.api('/social-visits/decisions');
  assert.equal(first.status, 200);
  assert.ok(BigInt(first.body.cursor) >= BigInt(completion.event.cursor));
  const selected = first.body.decisions.find(d => d.eventCursor === completion.event.cursor);
  assert.equal(selected.runId, 'delayed-long-work'); assert.equal(selected.reason, 'selected');
  assert.equal(selected.residentId, 'visit-resident'); assert.equal(selected.configuration.chancePercent, 100);
  assert.equal(selected.status, 'queued');
  await h.reload();
  const settled = await h.api('/social-visits/decisions');
  assert.equal(settled.body.decisions.find(d => d.eventCursor === completion.event.cursor).lastReason, 'turn_succeeded');
  assert.equal(settled.body.pending.length, 0);
  assert.equal(Object.keys((await h.mod.store.get(VISITS_SETTING_KEY)).cooldown).length, 1);
  assert.equal((await h.pool.query("SELECT count(*)::int AS n FROM mod_external_turns WHERE owner_mod_id='burrow-menagerie'")).rows[0].n, 1);
  assert.equal(h.requests.filter(r => r.body.messages.some(m => m.content?.includes?.('visit with your Menagerie companion')) && !r.body.messages.some(m => m.role === 'tool')).length, 1);
  await h.checkpoint('delayed-completion-native-visit', { first: first.body, settled: settled.body });
  t.diagnostic(`Real child, run-owned PostgreSQL, Core completion and native A2A with loopback model only; ${h.evidenceDir}`);
});
