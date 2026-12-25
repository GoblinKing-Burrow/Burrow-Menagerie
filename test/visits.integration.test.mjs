import test from 'node:test';
import assert from 'node:assert/strict';
import { createAcceptanceHost, nativeBackendAvailability, nativeCall, currentRoundResults, until, backendRoot, targetRoot, modId } from '../scripts/acceptance-host.mjs';
import { VISITS_SETTING_KEY } from '../server/visits.mjs';
import { ROOM_PROMPTS_SETTING_KEY } from '../server/rooms.mjs';

const available = await nativeBackendAvailability();
const skip = !available.available ? available.reason : !process.env.BURROW_POSTGRES_TEST_URL
  ? `Requires owned disposable PostgreSQL: from ${backendRoot}, BURROW_TEST_DISPOSABLE_POSTGRES=1 npm run test:files -- ${targetRoot}/test/visits.integration.test.mjs` : false;

test('native visits wake one owner in one persistent room with both residents across reloads, without private dispatch or recursive work', { skip, timeout: 120000 }, async t => {
  const setupMarker = 'Set up your Menagerie room';
  const roomName = 'Menagerie - Visit parent';
  const residents = ['visit-resident', 'visit-sibling'];
  const final = 'ROOM_VISIT_FINAL: I’ll be here by the workbench.';
  const h = await createAcceptanceHost({ evidenceParent: '/tmp/menagerie-visits-reliability', dispatchRunCompletions: true,
    modelResponder: async ({ body, task, results, host }) => {
      const call = (id, name, args) => ({ role: 'assistant', content: null, tool_calls: [nativeCall(id, name, args)] });
      const receipts = results.map(r => JSON.parse(r.content));
      for (const receipt of receipts) assert.equal(receipt.ok, true, JSON.stringify(receipt));
      if (task.includes(setupMarker)) {
        if (!results.length) return call('discover-room', 'group_chats_list', {});
        if (results.length === 1) {
          const existing = receipts[0].channels.find(c => c.name === roomName);
          const assigned = (await host.api('/residents')).body.residents.filter(r => r.ownerAgentId === 'visit-parent').map(r => r.agentId);
          if (!existing) return call('create-room', 'group_chats_create', { name: roomName, participantAgentIds: assigned });
          const missing = assigned.filter(id => !existing.participantAgentIds.includes(id));
          if (missing.length) return call('add-resident', 'group_chats_add_participants', { channelId: existing.id, participantAgentIds: missing });
        }
        return { role: 'assistant', content: 'Room setup complete; no visit started.' };
      }
      if (task.includes('Menagerie visit')) {
        assert.match(task, /\[Scheduler message\]:/);
        // Use only the actual scheduled invitation and shared room identity to
        // address the visit, not a separate registry lookup or private inbox.
        const header = body.messages.find(m => m.content?.startsWith?.('# shared-group-history\n'));
        assert.ok(header, 'Expected a room-scoped prompt');
        const { channelId } = JSON.parse(header.content.split('\n').find(line => line.startsWith('{')));
        const recipients = task.match(/\[\s*"visit-[^\]]+\]/);
        assert.ok(recipients, 'Expected explicit visit recipients in the scheduled prompt');
        const recipientAgentIds = JSON.parse(recipients[0]);
        assert.deepEqual([...recipientAgentIds].sort(), residents);
        if (!results.length) return call('visit-in-room', 'group_chats_send', { channelId, recipientAgentIds,
          content: 'ROOM_VISIT_CONTACT: Hello, little friends. What are you up to?' });
        assert.deepEqual(receipts[0].runs.map(r => r.agentId).sort(), residents);
        return { role: 'assistant', content: final };
      }
      if (task.includes('INSPECT_MENAGERIE_ROOM')) {
        if (!results.length) return call('inspect-rooms', 'group_chats_list', {});
        assert.equal(receipts[0].channels.length, 1);
        if (results.length === 1) return call('inspect-history', 'group_chats_read', { channelId: receipts[0].channels[0].id });
        return { role: 'assistant', content: 'Room history inspected.' };
      }
      if (task.includes('PRIVATE_WORK')) return { role: 'assistant', content: 'Private work complete.' };
      assert.ok(task.includes('ROOM_VISIT_CONTACT'), `Unexpected model task: ${task}`);
      return { role: 'assistant', content: 'ROOM_RESIDENT_REPLY: I am exploring the workbench.' };
    },
  });
  t.after(() => h.close());
  t.diagnostic(`Exact child + owned PostgreSQL + Core scheduler and room service; mock provider only; ${h.evidenceDir}`);
  const events = async () => (await h.stores.agentRuns.list({ limit: 100 })).events;
  const state = () => h.mod.store.get(VISITS_SETTING_KEY);
  const decisions = async () => (await h.api('/social-visits/decisions')).body;
  const createAgent = async (id, name) => {
    await h.stores.agents.create({ id, name });
    await h.stores.models.saveModelSelection({ agentId: id, connectionId: h.connection.id, model: 'menagerie-mock' });
    return id;
  };
  const owner = await createAgent('visit-parent', 'Visit parent');
  const colleague = await createAgent('colleague', 'Colleague');
  const addResident = async (id, assigned = false) => {
    const result = await h.api('/residents', { method: 'POST', body: { id, name: id, soul: 'An independent curious creature.', orientation: 'Be yourself.',
      ...(assigned ? { ownerAgentId: owner } : {}), modelConnectionId: h.connection.id, model: 'menagerie-mock' } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    if (assigned) {
      const receipt = (await h.mod.store.get(ROOM_PROMPTS_SETTING_KEY)).owners.find(r => r.agentId === owner);
      await until(async () => (await h.stores.externalTurns.getOwned(modId, receipt.turnId))?.status === 'succeeded', 'exact setup turn succeeds');
    }
  };
  await addResident(residents[0], true);
  const initialRoom = h.receipt(setupMarker, 'create-room').channel;
  assert.equal(initialRoom.name, roomName);
  assert.deepEqual(initialRoom.participantAgentIds.sort(), [owner, residents[0]].sort());
  await addResident(residents[1], true);
  const room = h.receipt(setupMarker, 'add-resident').channel;
  assert.equal(room.id, initialRoom.id);
  assert.deepEqual(room.participantAgentIds.sort(), [owner, ...residents].sort());
  // Preserve coverage beyond the former per-resident RPC fan-out budget.
  for (let i = 1; i <= 4; i++) await addResident(`visit-bystander-${i}`);
  assert.equal((await events()).filter(e => e.source === 'group-chat').length, 0, 'Setup must not wake residents');
  assert.equal((await h.api('/visit-log')).body.entries.length, 0, 'Setup is not a completed visit');
  const privateDispatch = async () => ({
    sessions: (await h.pool.query(`SELECT agent_id,session_id FROM conversation_sessions
      WHERE metadata->>'externalModOwnerId'=$1 ORDER BY agent_id,session_id`, [modId])).rows,
    turns: (await h.pool.query('SELECT id,session_id FROM mod_external_turns WHERE owner_mod_id=$1 ORDER BY id', [modId])).rows,
  });
  const setupOnly = await privateDispatch();
  assert.equal(setupOnly.sessions.length, 1);
  assert.equal(setupOnly.turns.length, 2);
  const config = { enabled: true, minRunMinutes: 20, chancePercent: 100, cooldownMinutes: 0 };
  const configure = async body => assert.equal((await h.api('/social-visits/settings', { method: 'PUT', body })).status, 200);
  await configure(config);
  assert.equal((await h.api('/social-visits/decisions', { denyAuth: true })).status, 401);
  const work = async (agentId, runId) => {
    const result = await h.run(agentId, 'PRIVATE_WORK', { sessionId: 'ordinary-work', runId, runSource: 'operator-chat' });
    assert.equal(result.ok, true, JSON.stringify(result));
    const event = (await events()).find(e => e.agentId === agentId && e.runId === runId);
    assert.equal(event?.outcome, 'completed');
    return event;
  };
  const settleVisit = async event => {
    const decision = await until(async () => {
      assert.deepEqual(h.modelErrors, []);
      const d = (await decisions()).decisions.find(d => d.eventCursor === event.cursor);
      return d?.turnId && d;
    }, `room admission for ${event.runId}`);
    assert.equal(decision.reason, 'selected');
    assert.deepEqual([...decision.residentIds].sort(), residents);
    assert.equal(decision.roomId, room.id);
    const run = await until(async () => {
      assert.deepEqual(h.modelErrors, []);
      const run = await h.stores.scheduledJobs.getRun(decision.turnId);
      return run && run.status !== 'running' && !h.groupChannelRuns.size && run;
    }, 'scheduler terminal and all room participants finished');
    assert.equal(run.jobId, decision.jobId);
    assert.equal(run.status, 'completed', JSON.stringify(run));
    assert.equal(run.agentId, owner);
    assert.equal(run.groupChannelId, room.id);
    assert.equal(run.result.answerText, final);
    const feed = await events();
    const visit = feed.find(e => e.runId === run.runId);
    assert.equal(visit?.source, 'scheduled');
    assert.equal(visit.agentId, owner);
    assert.equal(visit.outcome, 'completed');
    assert.equal(visit.origin, 'background');
    const contacts = feed.filter(e => e.source === 'group-chat' && e.peerAgentId === owner && BigInt(e.cursor) > BigInt(event.cursor));
    assert.deepEqual(contacts.map(e => e.agentId).sort(), residents);
    await until(async () => BigInt((await state()).cursor) >= BigInt(feed.at(-1).cursor), 'live completion cursor');
    assert.equal((await state()).workMs[owner], undefined, 'The invitation and resident replies must not earn another visit');
    await h.reload();
    const settled = await decisions();
    const job = await h.stores.scheduledJobs.getOwnedJob(modId, run.jobId);
    // PostgreSQL's nested JSON uses offsets; the native trigger returns UTC.
    assert.equal(job.lastRun.id, run.id);
    assert.equal(Date.parse(job.lastRun.scheduledFor), Date.parse(decision.runAt));
    assert.equal(settled.decisions.find(d => d.eventCursor === event.cursor).lastReason, 'turn_completed');
    assert.equal(settled.decisions.find(d => d.runId === run.runId).reason, 'visit_turn');
    assert.equal(settled.pending.length, 0);
    const cooldown = (await state()).cooldown;
    for (const id of residents) {
      const contact = contacts.findLast(c => c.agentId === id);
      assert.equal(contact?.outcome, 'completed');
      assert.ok(cooldown[JSON.stringify([owner, id].sort())] >= Date.parse(contact.completedAt));
    }
    assert.deepEqual(await privateDispatch(), setupOnly, 'No private visit sessions, external turns or repeated assignment setup');
    return { decision, run };
  };
  // Retained work while the child is unloaded; a real, unrelated post-load
  // completion resumes dispatch if the scheduler was unavailable at activation.
  const retained = async (runId, ago, minutes, source, origin, peerAgentId = null) => {
    const end = Date.now() - ago * 60_000;
    return (await h.stores.agentRuns.record({ agentId: owner, sessionId: `work-${source}`, runId, source, origin, peerAgentId,
      startedAt: new Date(end - minutes * 60_000).toISOString(), completedAt: new Date(end).toISOString(),
      durationMs: minutes * 60_000, outcome: 'completed' }, { notify: false })).event;
  };
  await h.unload();
  await retained('scheduled-work', 150, 6, 'scheduled', 'background');
  await retained('group-work', 130, 5, 'group-chat', 'agent', colleague);
  await h.reload();
  assert.equal((await state()).workMs[owner], 11 * 60_000);
  assert.equal((await decisions()).pending.length, 0);
  await h.unload();
  await retained('peer-work', 90, 4, 'a2a', 'agent', colleague);
  const delayed = await retained('continued-work', 55, 5, 'workflow-follow-through', 'background');
  await h.reload();
  await work(colleague, 'post-load-work');
  const first = await settleVisit(delayed);
  assert.equal(first.decision.accumulatedWorkMs, 20 * 60_000);
  assert.equal(first.decision.durationMs, 5 * 60_000);
  await configure({ ...config, minRunMinutes: 0 });
  const second = await settleVisit(await work(owner, 'subsequent-work'));
  assert.notEqual(first.run.scheduledFor, second.run.scheduledFor);
  assert.notEqual(first.run.id, second.run.id);
  assert.notEqual(first.run.runId, second.run.runId);
  assert.equal(first.run.jobId, second.run.jobId);
  const job = await h.stores.scheduledJobs.getOwnedJob(modId, first.run.jobId);
  assert.equal(job.enabled, false);
  assert.equal(job.groupChannelId, room.id);
  assert.equal(job.contextMode, 'continue');
  assert.equal((await h.stores.scheduledJobs.listRuns(job.id)).length, 2);
  const invitations = h.requestsFor('Menagerie visit').filter(({ body }) => !currentRoundResults(body).length);
  assert.equal(invitations.length, 2);
  const shared = invitations[1].body.messages.map(m => m.content).join('\n');
  assert.ok(shared.includes(final) && shared.includes('ROOM_RESIDENT_REPLY'), 'Second invitation must see prior shared dialogue');
  assert.ok(!shared.includes('PRIVATE_WORK'));
  await configure({ ...config, minRunMinutes: 0, cooldownMinutes: 240 });
  const recent = await work(owner, 'recent-contact-work');
  const blocked = await until(async () => (await decisions()).decisions.find(d => d.eventCursor === recent.cursor), 'cooldown decision');
  assert.equal(blocked.reason, 'recent_interaction');
  await configure({ ...config, enabled: false });
  const inspection = await h.run(owner, 'INSPECT_MENAGERIE_ROOM');
  assert.equal(inspection.ok, true, JSON.stringify(inspection));
  const history = h.receipt('INSPECT_MENAGERIE_ROOM', 'inspect-history');
  assert.equal(history.channel.id, room.id);
  for (const { run } of [first, second]) {
    const prompts = history.turns.filter(t => t.metadata.scheduledRunId === run.id);
    assert.equal(prompts.length, 1);
    assert.deepEqual(prompts[0].metadata.recipientAgentIds, [owner]);
    const send = history.turns.find(t => t.runId === run.runId && t.metadata.delivery === 'group-chat');
    assert.equal(send?.metadata.fromAgentId, owner);
    assert.equal(send.metadata.audience, 'targeted', 'Membership is not permission to wake the whole room');
    assert.deepEqual(send.metadata.recipientAgentIds.sort(), residents);
    const replies = history.turns.filter(t => t.metadata.replyToEntryId === send.id);
    assert.deepEqual(replies.map(t => t.metadata.fromAgentId).sort(), residents);
    const answer = history.turns.find(t => t.metadata.replyToEntryId === prompts[0].id);
    assert.equal(answer?.runId, run.runId);
    assert.equal(answer.metadata.fromAgentId, owner);
    assert.equal(answer.content, final);
  }
  assert.equal(history.turns.length, 10, 'Two scheduled prompts, two sends, two owner finals and four resident replies');
  assert.equal((await h.pool.query(`SELECT * FROM agent_message_deliveries WHERE request->>'kind' IS DISTINCT FROM 'group-chat'`)).rowCount, 0, 'No private A2A delivery');
  assert.equal((await h.api('/visit-log')).body.entries.length, 0, 'Group transport must not fabricate a journal recap');
  assert.deepEqual(h.modelErrors, []);
  await h.checkpoint('native-assignment-room-visits', { initialRoom, room, first, second, blocked, history });
});
