import test from 'node:test';
import assert from 'node:assert/strict';
import { backendRoot, targetRoot, nativeBackendAvailability, createAcceptanceHost, nativeCall } from '../scripts/acceptance-host.mjs';
const available = await nativeBackendAvailability();
const skip = !available.available ? available.reason : !process.env.BURROW_POSTGRES_TEST_URL
  ? `Requires disposable PostgreSQL from ${backendRoot} with BURROW_CORE_ROOT=${backendRoot} and ${targetRoot}/test/continuity.integration.test.mjs` : false;

test('actual Menagerie child registers Tiddle, recalls intentions on contact, updates completion and stops when disabled', { skip, timeout: 90000 }, async t => {
  let now = Date.now();
  let curated = 0;
  const h = await createAcceptanceHost({ continuityClock: () => new Date(now).toISOString(), modelResponder: async ({body, task, results}) => {
    const text = body.messages.at(-1).content;
    if (text.startsWith('You are Tiddle curating optional mod')) {
      curated++;
      const input = JSON.parse(text.split('\n\n').at(-1));
      const turn = input.turns.findLast(turn => turn.answer.includes('workshop'));
      const status = turn?.answer.includes('We visited') ? 'completed' : 'intended';
      const updates = turn ? [{ targetId: input.cards[0]?.id ?? null, subjectId: input.subject.id,
        title: 'Workshop visit', summary: status === 'completed' ? 'The resident reported a workshop visit with Guardian.' : 'Guardian intends to take the kids to the workshop; taking them has not been established.',
        status, sourceRef: turn.ref, field: 'answer', quote: turn.answer }] : [];
      return { role: 'assistant', content: JSON.stringify({updates}) };
    }
    if (!results.length && (task.includes('SEND_CONTACT') || task.includes('SEND_REPORT'))) return { role: 'assistant', content: null, tool_calls: [nativeCall('visit', 'agent_send_message', { recipientAgentId: 'chord-fixture', targetSessionId: 'continuity-contact', messageMode: 'request_reply_complete', content: task.includes('SEND_REPORT') ? 'REPORT_VISIT' : 'FIRST_CONTACT', reason: 'Visit the resident' })] };
    return { role: 'assistant', content: task.includes('STATE_INTENT') ? "I'll take the kids to the workshop." : task.includes('REPORT_VISIT') ? 'We visited the workshop together.' : 'Acknowledged.' };
  } });
  t.after(() => h.close());
  await h.stores.agents.create({ id: 'guardian', name: 'Guardian' });
  await h.stores.models.saveModelSelection({ agentId: 'guardian', connectionId: h.connection.id, model: 'menagerie-mock' });
  await h.native.saveCuratorSelection({ kind: 'external', connectionId: h.connection.id, model: 'menagerie-mock' }, { stores: h.stores });
  const added = await h.api('/residents', { method: 'POST', body: { id: 'chord-fixture', name: 'Chord fixture', ownerAgentId: 'guardian', soul: 'A curious creature.', orientation: '', modelConnectionId: h.connection.id, model: 'menagerie-mock' } });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  assert.equal((await h.run('guardian', 'STATE_INTENT')).decision, 'answered');
  await h.continuity.tick();
  assert.equal(curated, 1);
  const scope = ['guardian', 'burrow-menagerie', 'chord-fixture'];
  const cards = async () => (await h.pool.query("SELECT value_json FROM tiddle_envelopes WHERE agent_id=$1 AND project=$2 AND scope=$3 AND kind='tiddle-mod-cards'", scope)).rows[0]?.value_json.cards;
  const [first] = await cards();
  assert.equal(first.status, 'intended');
  assert.ok(first.sources[0].entryId);
  assert.equal(first.sources[0].speakerId, 'guardian');
  const contact = await h.run('guardian', 'SEND_CONTACT');
  assert.equal(contact.decision, 'answered');
  const wire = JSON.stringify(h.requestsFor('FIRST_CONTACT')[0].body.messages);
  assert.match(wire, /resident-continuity|Resident Continuity/);
  assert.match(wire, /taking them has not been established/);
  now += 4 * 60 * 60 * 1000 + 1;
  assert.equal((await h.run('guardian', 'SEND_REPORT')).decision, 'answered');
  await h.continuity.tick();
  const [completed] = await cards();
  assert.equal(completed.id, first.id);
  assert.equal(completed.status, 'completed');
  assert.ok(completed.sources.some(source => source.speakerId === 'chord-fixture'));
  assert.ok(completed.sources.some(source => source.speakerId === 'guardian'), 'the original intention dependency is retained');
  const callsBefore = curated;
  const count = async () => (await h.pool.query("SELECT count(*) FROM tiddle_entries t JOIN tiddle_envelopes e USING(envelope_id) WHERE e.project='burrow-menagerie'")).rows[0].count;
  const countBefore = await count();
  await h.reload({ enabled: false });
  assert.equal((await h.run('guardian', 'DISABLED_STATE_INTENT')).decision, 'answered');
  await h.continuity.tick();
  assert.equal(curated, callsBefore);
  assert.equal(await count(), countBefore);
  assert.doesNotMatch(JSON.stringify(h.requestsFor('DISABLED_STATE_INTENT')[0].body.messages), /resident-continuity|Resident Continuity/);
  assert.equal(h.modelErrors.length, 0);
  t.diagnostic(`Actual child/PostgreSQL/model-wire receipts: ${h.evidenceDir}; curator fixture, not live semantic judgment.`);
});
