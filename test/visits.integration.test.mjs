import test from 'node:test';
import assert from 'node:assert/strict';
import { createAcceptanceHost, nativeBackendAvailability, nativeCall, until, backendRoot, targetRoot, currentTask } from '../scripts/acceptance-host.mjs';
import { VISITS_SETTING_KEY } from '../server/visits.mjs';
import { ROOM_PROMPTS_SETTING_KEY } from '../server/rooms.mjs';

const available = await nativeBackendAvailability();
const skip = !available.available ? available.reason : !process.env.BURROW_POSTGRES_TEST_URL
  ? `Requires owned disposable PostgreSQL: from ${backendRoot}, BURROW_TEST_DISPOSABLE_POSTGRES=1 npm run test:files -- ${targetRoot}/test/visits.integration.test.mjs` : false;

test('native assignment setup, cumulative and delayed visits and added resident share one persistent room; real group completion drives cooldown', { skip, timeout: 120000 }, async t => {
  const setupMarker = 'Set up your Menagerie room';
  const visitMarker = 'visit with your Menagerie companion';
  const roomName = 'Menagerie - Visit parent';
  const h = await createAcceptanceHost({ evidenceParent: '/tmp/menagerie-visits-reliability',
    modelResponder: async ({ task, results, host }) => {
      const call = (id, name, args) => ({ role: 'assistant', content: null, tool_calls: [nativeCall(id, name, args)] });
      const setup = task.includes(setupMarker), visit = task.includes(visitMarker);
      if (setup || visit) {
        const receipts = results.map(r => JSON.parse(r.content));
        for (const receipt of receipts) assert.equal(receipt.ok, true, JSON.stringify(receipt));
        if (!results.length) return call('discover-room', 'group_chats_list', {});
        if (results.length === 1) {
          const existing = receipts[0].channels.find(c => c.name === roomName);
          const assigned = (await host.api('/residents')).body.residents.filter(r => r.ownerAgentId === 'visit-parent').map(r => r.agentId);
          if (!existing) {
            assert.ok(setup, 'Assignment setup must create the room before a visit');
            return call('create-room', 'group_chats_create', { name: roomName, participantAgentIds: assigned });
          }
          const missing = assigned.filter(id => !existing.participantAgentIds.includes(id));
          if (setup && missing.length) return call('add-resident', 'group_chats_add_participants', { channelId: existing.id, participantAgentIds: missing });
          if (visit) return call('visit-in-room', 'group_chats_send', { channelId: existing.id, recipientAgentIds: ['visit-resident'], content: 'ROOM_VISIT_CONTACT: Hello, little friend. What are you up to?' });
        }
        return { role: 'assistant', content: setup ? 'Room setup complete; no visit started.' : 'The room message was admitted; no resident response is invented.' };
      }
      if (task.includes('INSPECT_MENAGERIE_ROOM')) {
        if (!results.length) return call('inspect-rooms', 'group_chats_list', {});
        if (results.length === 1) {
          const rooms = JSON.parse(results[0].content);
          assert.equal(rooms.ok, true); assert.equal(rooms.channels.length, 1);
          return call('inspect-history', 'group_chats_read', { channelId: rooms.channels[0].id });
        }
        return { role: 'assistant', content: 'Room history inspected.' };
      }
      assert.ok(task.includes('ROOM_VISIT_CONTACT'), `Unexpected model task: ${task}`);
      return { role: 'assistant', content: 'ROOM_RESIDENT_REPLY: I am exploring the workbench.' };
    },
  });
  t.after(() => h.close());
  const owner = await h.stores.agents.create({ id: 'visit-parent', name: 'Visit parent' });
  await h.stores.models.saveModelSelection({ agentId: owner.id, connectionId: h.connection.id, model: 'menagerie-mock' });
  const addResident = async (id, assigned = false) => {
    const result = await h.api('/residents', { method: 'POST', body: { id, name: id, soul: 'An independent curious creature.', orientation: 'Be yourself.',
      ...(assigned ? { ownerAgentId: owner.id } : {}), modelConnectionId: h.connection.id, model: 'menagerie-mock' } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
  };
  await addResident('visit-resident', true);
  // Preserve coverage beyond the former per-resident RPC fan-out budget.
  for (let i = 1; i <= 4; i++) await addResident(`visit-bystander-${i}`);
  // Query by immutable receipt ID, never an arbitrary first external turn: setup
  // and visits are now distinct concurrent native turns owned by the same mod.
  const turnSucceeded = async id => (await h.pool.query('SELECT status FROM mod_external_turns WHERE id=$1', [id])).rows[0]?.status === 'succeeded';
  const waitSetupSQL = async () => {
    const receipt = (await h.mod.store.get(ROOM_PROMPTS_SETTING_KEY)).owners.find(r => r.agentId === owner.id);
    assert.ok(receipt.turnId);
    await until(() => turnSucceeded(receipt.turnId), 'exact setup turn succeeds');
  };
  await waitSetupSQL();
  assert.equal((await h.stores.agentRuns.list()).events.filter(e => e.source === 'group-chat').length, 0, 'Setup must not wake residents');
  assert.equal((await h.api('/visit-log')).body.entries.length, 0, 'Setup is not a completed visit');
  const listRoom = async () => {
    const request = h.requests.filter(r => currentTask(r.body).includes(setupMarker)).flatMap(r => r.body.messages.filter(m => m.role === 'tool')).map(r => JSON.parse(r.content));
    return request.filter(r => r.channel).at(-1).channel;
  };
  const initialRoom = await listRoom();
  assert.equal(initialRoom.name, roomName);
  assert.deepEqual(initialRoom.participantAgentIds.slice().sort(), [owner.id, 'visit-resident'].sort());
  const config = { enabled: true, minRunMinutes: 20, chancePercent: 100, cooldownMinutes: 0 };
  assert.equal((await h.api('/social-visits/settings', { method: 'PUT', body: config })).status, 200);
  assert.equal((await h.api('/social-visits/decisions', { denyAuth: true })).status, 401);
  const recordWork = async (runId, completedAt, minutes = 120, source = 'operator-chat', origin = 'operator', peerAgentId = null) =>
    (await h.stores.agentRuns.record({ agentId: owner.id, sessionId: `work-${source}`, runId, source, origin, peerAgentId,
      startedAt: new Date(Date.parse(completedAt) - minutes * 60_000).toISOString(),
      completedAt, durationMs: minutes * 60_000, outcome: 'completed' })).event;
  const settleVisit = async (event, contactCount) => {
    const selected = await until(async () => {
      const decision = (await h.api('/social-visits/decisions')).body.decisions.find(d => d.eventCursor === event.cursor);
      return decision?.turnId ? decision : null;
    }, 'specific completion has a visit turn');
    assert.equal(selected.reason, 'selected'); assert.equal(selected.residentId, 'visit-resident');
    await until(() => turnSucceeded(selected.turnId), 'exact selected visit turn succeeds');
    const contact = await until(async () => {
      const contacts = (await h.stores.agentRuns.list()).events.filter(e => e.source === 'group-chat' && e.agentId === 'visit-resident' && e.peerAgentId === owner.id && e.outcome === 'completed');
      return contacts.length === contactCount ? contacts.at(-1) : null;
    }, 'actual native resident group completion');
    await h.reload();
    const settled = (await h.api('/social-visits/decisions')).body;
    assert.equal(settled.decisions.find(d => d.eventCursor === event.cursor).lastReason, 'turn_succeeded');
    assert.equal(settled.pending.length, 0);
    assert.ok(BigInt(settled.cursor) >= BigInt(event.cursor));
    const cooldown = (await h.mod.store.get(VISITS_SETTING_KEY)).cooldown;
    assert.ok(cooldown[JSON.stringify([owner.id, 'visit-resident'].sort())] >= Date.parse(contact.completedAt));
    return { selected, contact, settled };
  };
  await h.unload();
  const past = minutes => new Date(Date.now() - minutes * 60_000).toISOString();
  await recordWork('scheduled-work', past(150), 6, 'scheduled', 'background');
  const groupWork = await recordWork('group-work', past(130), 5, 'group-chat', 'agent', 'colleague');
  await h.reload();
  const progress = (await h.mod.store.get(VISITS_SETTING_KEY)).workMs;
  assert.equal(progress[owner.id], 11 * 60_000);
  assert.equal((await h.api('/social-visits/decisions')).body.pending.length, 0);
  await h.unload();
  await recordWork('peer-work', past(90), 4, 'a2a', 'agent', 'colleague');
  const delayed = await recordWork('continued-work', past(55), 5, 'workflow-follow-through', 'background');
  await h.reload();
  const first = await settleVisit(delayed, 1);
  assert.equal(first.selected.accumulatedWorkMs, 20 * 60_000);
  assert.equal(first.selected.durationMs, 5 * 60_000);
  assert.equal((await h.mod.store.get(VISITS_SETTING_KEY)).workMs[owner.id], undefined);
  const secondEvent = await recordWork('subsequent-long-work', new Date().toISOString());
  await h.reload(); // Direct retained-feed fixture writes do not emit a runtime completion notification.
  const second = await settleVisit(secondEvent, 2);
  assert.notEqual(first.selected.turnId, second.selected.turnId);
  const sends = h.requests.flatMap(r => r.body.messages.filter(m => m.role === 'assistant').flatMap(m => m.tool_calls || [])).filter(c => c.function.name === 'group_chats_send').map(c => JSON.parse(c.function.arguments));
  assert.ok(sends.length >= 2);
  assert.ok(sends.every(s => s.channelId === initialRoom.id));
  assert.equal((await h.stores.agentRuns.list()).events.filter(e => e.source === 'group-chat' && e.agentId === 'visit-resident' && e.outcome === 'completed').length, 2);
  assert.equal((await h.pool.query('SELECT count(*)::int AS n FROM agent_message_deliveries WHERE request->>\'recipient\'=\'visit-resident\'')).rows[0].n, 0, 'No private A2A delivery');
  assert.ok(!h.requests.some(r => JSON.stringify(r.body.messages).includes('"name":"agent_send_message"')));
  assert.equal((await h.api('/social-visits/settings', { method: 'PUT', body: { ...config, cooldownMinutes: 240 } })).status, 200);
  const recent = await recordWork('recent-contact-work', new Date().toISOString());
  await h.reload();
  const blocked = await until(async () => (await h.api('/social-visits/decisions')).body.decisions.find(d => d.eventCursor === recent.cursor), 'cooldown decision');
  assert.equal(blocked.reason, 'recent_interaction');
  await addResident('visit-sibling', true);
  await waitSetupSQL();
  const enlarged = await listRoom();
  assert.equal(enlarged.id, initialRoom.id);
  assert.deepEqual(enlarged.participantAgentIds.slice().sort(), [owner.id, 'visit-resident', 'visit-sibling'].sort());
  const setupsBefore = h.requests.filter(r => currentTask(r.body).includes(setupMarker)).length;
  await h.reload();
  assert.equal(h.requests.filter(r => currentTask(r.body).includes(setupMarker)).length, setupsBefore, 'Restart must not replay accepted setup');
  assert.equal((await h.stores.agentRuns.list()).events.filter(e => e.source === 'group-chat' && e.cursor !== groupWork.cursor).length, 2, 'Adding membership must not start contact');
  const inspection = await h.run(owner.id, 'INSPECT_MENAGERIE_ROOM');
  assert.equal(inspection.ok, true, JSON.stringify(inspection));
  const history = h.receipt('INSPECT_MENAGERIE_ROOM', 'inspect-history');
  assert.equal(history.ok, true, JSON.stringify(history));
  assert.equal(history.channel.id, initialRoom.id);
  assert.equal(history.turns.filter(turn => turn.content.includes('ROOM_VISIT_CONTACT')).length, 2);
  assert.equal(history.turns.filter(turn => turn.content.includes('ROOM_RESIDENT_REPLY')).length, 2);
  assert.equal((await h.api('/visit-log')).body.entries.length, 0, 'Group transport must not fabricate a journal recap');
  assert.deepEqual(h.modelErrors, []);
  await h.checkpoint('native-assignment-room-visits', { initialRoom, enlarged, first, second, blocked });
  t.diagnostic(`Exact child + owned PostgreSQL + real group tools; mock provider only; ${h.evidenceDir}`);
});
