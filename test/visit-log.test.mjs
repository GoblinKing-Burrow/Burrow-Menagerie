import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorldStore, WORLD_SETTING_KEY } from '../server/world.mjs';
import { registerMenagerieTools } from '../server/tools.mjs';
const caller = id => ({ agentId: id, sessionId: 'actual-visit-session', runId: 'actual-visit-run' });
async function fixture() {
  const data = new Map(); let id = 0, loseAck = false;
  const settings = {
    async get(k, fallback) { return structuredClone(data.get(k) ?? fallback); },
    async set(k, v) { data.set(k, structuredClone(v)); if (loseAck) { loseAck = false; throw Error('ack_lost'); } },
  };
  const world = createWorldStore({ settings, clock: () => '2026-11-09T12:00:00.000Z', idFactory: kind => `${kind}_${++id}` });
  await world.addResident({ agentId: 'raccoon', name: 'Raccoon', soul: '', orientation: '', ownerAgentId: 'parent', operationKey: 'create' });
  const tools = new Map(); registerMenagerieTools({ tools: { register(t) { tools.set(t.name, t); } } }, { world });
  return { world, data, settings, loseAck() { loseAck = true; },
    invoke: (args, who = 'parent') => tools.get('menagerie_visit_log').handler(args, caller(who)) };
}
const record = (key, summary = 'Rolled a ball together.') => ({ operation: 'record', operationKey: key, agentId: 'raccoon', summary });
test('visitor journal is caller-owned, separate, durable, paginated and detached', async () => {
  const f = await fixture();
  const first = await f.invoke({ ...record('one'), unfinished: 'Try the bank shot next time.' });
  assert.equal(first.entry.visitorAgentId, 'parent');
  assert.equal(first.entry.source.sessionId, 'actual-visit-session');
  await f.invoke(record('other', 'A different visitor.'), 'friend');
  const second = await f.invoke(record('two', 'Tried the bank shot.'));
  const page = await f.invoke({ operation: 'list', agentId: 'raccoon', limit: 1 });
  assert.equal(page.entries[0].id, second.entry.id);
  assert.equal(page.hasMore, true);
  const older = await f.invoke({ operation: 'list', agentId: 'raccoon', limit: 1, cursor: page.nextCursor });
  assert.equal(older.entries[0].id, first.entry.id);
  assert.equal(older.nextCursor, null);
  assert.equal((await f.invoke({ operation: 'list' }, 'friend')).entries.length, 1);
  assert.equal((await f.invoke({ operation: 'list' }, 'raccoon')).entries.length, 0, 'Resident does not read another visitor journal');
  assert.equal((await f.world.listVisits({ agentId: 'raccoon' })).entries.length, 3, 'Operator can browse all visitors');
  assert.equal((await f.world.listVisits({ visitorAgentId: 'friend' })).entries.length, 1);
  for (const key of ['interactions', 'notebook', 'dreams', 'registry', 'items']) assert.deepEqual((await f.world.read())[key], []);
  page.entries[0].summary = 'mutation';
  const restarted = createWorldStore({ settings: f.settings });
  assert.equal((await restarted.listVisits({ visitorAgentId: 'parent' })).entries[0].summary, 'Tried the bank shot.');
  await assert.rejects(f.invoke({ operation: 'list', cursor: 'not-a-record' }), /invalid_cursor/);
});
test('journal exact retry survives lost acknowledgement; rejects spoofing and corrupt state', async () => {
  const f = await fixture(); f.loseAck();
  await assert.rejects(f.invoke(record('retry')), /ack_lost/);
  assert.equal((await f.invoke(record('retry'))).replayed, true);
  assert.equal((await f.world.listVisits()).entries.length, 1);
  await assert.rejects(f.invoke(record('retry', 'different')), /operation_key_conflict/);
  for (const extra of [{ visitorAgentId: 'friend' }, { source: { agentId: 'friend' } }, { actor: { kind: 'operator' } }]) await assert.rejects(f.invoke({ ...record('bad'), ...extra }), /invalid_tool_input/);
  await assert.rejects(f.invoke(record('self'), 'raccoon'), /visit_visitor_required/);
  await assert.rejects(f.invoke({ ...record('missing'), agentId: 'missing' }), /resident_not_found/);
  await assert.rejects(f.world.recordVisit({ ...record('no-source'), operation: undefined, actor: { kind: 'agent', agentId: 'parent' } }), /invalid_fields/);
  await assert.rejects(f.world.recordVisit({ operationKey: 'no-source', agentId: 'raccoon', summary: 'hello', actor: { kind: 'agent', agentId: 'parent' } }), /interaction_source_required/);
  const saved = f.data.get(WORLD_SETTING_KEY); saved.visits[0].source.agentId = 'forged';
  f.data.set(WORLD_SETTING_KEY, saved);
  await assert.rejects(createWorldStore({ settings: f.settings }).load(), /invalid_world_state/);
});
test('old worlds upgrade without historical visit fabrication and reject malformed journals', async () => {
  const f = await fixture(); const old = f.data.get(WORLD_SETTING_KEY); delete old.visits;
  f.data.set(WORLD_SETTING_KEY, old);
  const reopened = createWorldStore({ settings: f.settings });
  assert.deepEqual((await reopened.load()).visits, []);
  assert.deepEqual((await reopened.listVisits()).entries, []);
  old.visits = 'bad'; f.data.set(WORLD_SETTING_KEY, old);
  await assert.rejects(createWorldStore({ settings: f.settings }).load(), /invalid_world_state/);
});

test('operator public visits and resident inbound projection preserve journal privacy and pagination', async () => {
  const f = await fixture();
  await f.invoke({ ...record('private', 'PRIVATE SUMMARY'), unfinished: 'PRIVATE THREAD' });
  const input = { agentId: 'raccoon', operationKey: 'public', visitedOn: '2024-02-29', summary: 'We explored the kingdom.' };
  f.loseAck();
  await assert.rejects(f.world.recordOperatorVisit(input), /ack_lost/);
  const publicVisit = await f.world.recordOperatorVisit(input);
  assert.equal(publicVisit.replayed, true);
  assert.deepEqual(publicVisit.entry.source, { kind: 'operator' });
  assert.equal(Object.hasOwn(publicVisit.entry, 'visitorAgentId'), false);
  await assert.rejects(f.world.recordOperatorVisit({ ...input, summary: 'different' }), /operation_key_conflict/);
  const first = await f.invoke({ operation: 'visitors', limit: 1 }, 'raccoon');
  assert.deepEqual(first.entries[0], { id: publicVisit.entry.id, visitor: { kind: 'operator', name: 'Goblin King' }, visitedOn: '2024-02-29', summary: input.summary });
  const second = await f.invoke({ operation: 'visitors', limit: 1, cursor: first.nextCursor }, 'raccoon');
  assert.deepEqual(second.entries[0].visitor, { kind: 'agent', agentId: 'parent' });
  assert.equal(second.entries[0].visitedOn, '2026-11-09');
  assert.deepEqual(Object.keys(second.entries[0]).sort(), ['id', 'visitedOn', 'visitor']);
  assert.equal(second.nextCursor, null);
  assert.doesNotMatch(JSON.stringify([first, second]), /PRIVATE|session|runId|source|revision|unfinished/);
  assert.equal((await f.invoke({ operation: 'list' })).entries.length, 1);
  await assert.rejects(f.invoke({ operation: 'visitors' }, 'parent'), /resident_required/);
  for (const extra of [{ agentId: 'raccoon' }, { visitorAgentId: 'parent' }, { source: {} }])
    await assert.rejects(f.invoke({ operation: 'visitors', ...extra }, 'raccoon'), /invalid_tool_input/);
  await assert.rejects(f.world.listInboundVisits('raccoon', {}, { kind: 'agent', agentId: 'parent' }), /visit_log_forbidden/);
  for (const visitedOn of ['2025-02-29', '2024-02-30', '2026-13-01', '2026-1-01', '2026-01-01T00:00:00Z', null])
    await assert.rejects(f.world.recordOperatorVisit({ ...input, operationKey: 'bad', visitedOn }));
  await assert.rejects(f.world.recordOperatorVisit({ ...input, operationKey: 'spoof', actor: { kind: 'agent', agentId: 'parent' } }), /operator_required/);
  const restarted = createWorldStore({ settings: f.settings });
  assert.equal((await restarted.listVisits()).entries.length, 2);
  const saved = f.data.get(WORLD_SETTING_KEY);
  saved.visits.find(v => v.source.kind === 'operator').visitorAgentId = 'fake-operator';
  f.data.set(WORLD_SETTING_KEY, saved);
  await assert.rejects(restarted.load(), /invalid_world_state/);
});

test('resident removal purges operator public visits but preserves other agents outgoing journals', async () => {
  const f = await fixture();
  await f.invoke(record('journal'));
  await f.world.recordOperatorVisit({ agentId: 'raccoon', operationKey: 'public', visitedOn: '2026-11-01', summary: 'PUBLIC REMOVABLE' });
  await f.world.beginResidentDeletion('raccoon');
  await assert.rejects(f.invoke({ operation: 'visitors' }, 'raccoon'), /resident_required/);
  await f.world.finishResidentDeletion('raccoon');
  const saved = await f.world.read();
  assert.equal(saved.visits.length, 1);
  assert.equal(saved.visits[0].visitorAgentId, 'parent');
  assert.doesNotMatch(JSON.stringify(saved), /PUBLIC REMOVABLE/);
  assert.equal((await f.world.listVisits({ agentId: 'raccoon' })).entries.length, 1);
});

test('notebook deletion is operator-only even for self, assigned owner and exact retry', async () => {
  const f = await fixture();
  const note = (await f.world.writeNotebook({ agentId: 'raccoon', operationKey: 'note', text: 'A note' })).entry;
  const deletion = { agentId: 'raccoon', entryId: note.id, operationKey: 'delete', expectedUpdatedAt: note.updatedAt };
  for (const agentId of ['raccoon', 'parent', 'outsider'])
    await assert.rejects(f.world.deleteNotebook({ ...deletion, actor: { kind: 'agent', agentId } }), /operator_required/);
  assert.equal((await f.world.listNotebook('raccoon')).length, 1);
  await f.world.deleteNotebook(deletion);
  await assert.rejects(f.world.deleteNotebook({ ...deletion, actor: { kind: 'agent', agentId: 'raccoon' } }), /operator_required/);
  assert.equal((await f.world.deleteNotebook(deletion)).replayed, true);
});


test('same-tick notebook edits invalidate stale deletion tokens', async () => {
  const f = await fixture();
  const entry = (await f.world.writeNotebook({ agentId: 'raccoon', operationKey: 'create', text: 'Original' })).entry;
  const edited = (await f.world.updateNotebook({ agentId: 'raccoon', entryId: entry.id, operationKey: 'edit', text: 'New revision' })).entry;
  assert.ok(edited.updatedAt > entry.updatedAt);
  await assert.rejects(f.world.deleteNotebook({ agentId: 'raccoon', entryId: entry.id, operationKey: 'delete', expectedUpdatedAt: entry.updatedAt }), /notebook_entry_conflict/);
  assert.equal((await f.world.listNotebook('raccoon'))[0].text, 'New revision');
  assert.equal((await f.world.deleteNotebook({ agentId: 'raccoon', entryId: entry.id, operationKey: 'delete', expectedUpdatedAt: edited.updatedAt })).deleted, true);
});

test('deleted visitor cleanup erases its exact outgoing journal, retains another author, and cannot reattribute it to a reused identity', async () => {
  const f=await fixture();
  await f.invoke(record('deleted-author','DELETED AUTHOR PRIVATE'),'parent');
  await f.invoke(record('kept-author','OTHER AUTHOR RETAINED'),'friend');
  await f.world.reconcileDeletedAgent('parent');
  const saved=await f.world.read();
  assert.equal(saved.residents.length,1,'deleting an ordinary owner must not delete its resident');
  assert.equal(saved.residents[0].ownerAgentId,undefined);
  assert.deepEqual(saved.visits.map(row=>row.visitorAgentId),['friend']);
  assert.doesNotMatch(JSON.stringify(saved),/DELETED AUTHOR PRIVATE/);
  assert.match(JSON.stringify(saved),/OTHER AUTHOR RETAINED/);
  const restarted=createWorldStore({settings:f.settings});
  assert.deepEqual((await restarted.listVisits({visitorAgentId:'parent'})).entries,[]);
  await restarted.reconcileDeletedAgent('parent');
  assert.equal((await restarted.listVisits()).entries.length,1,'cleanup replay preserves the other visitor');
});


test('deleted ordinary visitor with no resident ownership still loses its private journal', async () => {
  const f=await fixture();
  await f.invoke(record('unrelated-author','PRIVATE OUTSIDER'),'outsider');
  await f.invoke(record('retained-author','KEEP FRIEND'),'friend');
  await f.world.reconcileDeletedAgent('outsider');
  const restored=createWorldStore({settings:f.settings});
  assert.deepEqual((await restored.listVisits()).entries.map(row=>row.visitorAgentId),['friend']);
  assert.equal((await restored.getResident('raccoon')).ownerAgentId,'parent');
});
