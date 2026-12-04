import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorldStore, WorldError } from '../server/world.mjs';
import { registerMenagerieTools } from '../server/tools.mjs';

const agent = agentId => ({ kind: 'agent', agentId });
const caller = agentId => ({ agentId, sessionId: `session-${agentId}`, runId: `run-${agentId}` });
const descriptor = (name, quantity = 1, consumable = false) => ({ name, quantity, consumable });
const denied = code => error => error instanceof WorldError && error.code === code;

async function fixture() {
  let stored = null, id = 0;
  const settings = {
    async get(_key, fallback) { return structuredClone(stored ?? fallback); },
    async set(_key, value) { stored = structuredClone(value); },
  };
  const world = createWorldStore({ settings, clock: () => '2026-11-03T12:00:00.000Z', idFactory: type => `${type}_${++id}` });
  await world.addResident({ agentId: 'child', name: 'Child', soul: '', orientation: '', ownerAgentId: 'parent', operationKey: 'child' });
  await world.addResident({ agentId: 'independent', name: 'Independent', soul: '', orientation: '', operationKey: 'independent' });
  const tools = new Map();
  registerMenagerieTools({ tools: { register(tool) { tools.set(tool.name, tool); } } }, { world });
  const invoke = (operation, input, who = 'parent') => tools.get(`menagerie_${operation}`).handler(input, caller(who));
  return { world, settings, invoke };
}

test('assigned parent inventory target supports all existing operations, update/delete, and real attribution', async () => {
  const { world, invoke } = await fixture();
  const target = { agentId: 'child' };
  const added = await invoke('inventory', { operation: 'add', operationKey: 'parent-add', ...target, item: descriptor('brass parts', 4, true) });
  assert.deepEqual(added.item.origin.actor, agent('parent'));
  assert.equal(added.item.origin.source.sessionId, 'session-parent');
  assert.deepEqual(added.item.owner, agent('child'));
  assert.deepEqual((await invoke('inventory', { operation: 'list', ...target })).items.map(item => item.id), [added.item.id]);
  const noted = await invoke('inventory', { operation: 'notes', operationKey: 'parent-note', ...target, itemId: added.item.id, text: 'Kept safe.' });
  assert.deepEqual(noted.item.annotations[0].actor, agent('parent'));
  const edited = await invoke('inventory', { operation: 'update', operationKey: 'parent-edit', ...target,
    itemId: added.item.id, expectedUpdatedAt: noted.item.updatedAt, name: 'labeled parts', quantity: 5 });
  assert.equal(edited.item.quantity, 5);
  assert.equal(edited.item.history.at(-1).kind, 'agent-edited');
  assert.deepEqual(edited.item.history.at(-1).actor, agent('parent'));
  assert.equal(edited.item.history.at(-1).source.runId, 'run-parent');
  await assert.rejects(invoke('inventory', { operation: 'update', operationKey: 'stale', ...target,
    itemId: added.item.id, expectedUpdatedAt: noted.item.updatedAt, name: 'stale' }), denied('inventory_item_conflict'));
  const report = await invoke('inventory', { operation: 'record_acquisition', operationKey: 'parent-provenance', ...target,
    itemId: added.item.id, kind: 'gift', from: agent('giver') });
  assert.deepEqual(report.entry.recordedBy, agent('parent'));
  assert.deepEqual(report.entry.to, agent('child'));
  const used = await invoke('inventory', { operation: 'use', operationKey: 'parent-use', ...target, itemId: added.item.id });
  assert.equal(used.item.quantity, 4);
  const crafted = await invoke('inventory', { operation: 'craft', operationKey: 'parent-craft', ...target,
    inputs: [{ itemId: added.item.id, quantity: 2 }], item: descriptor('small machine') });
  assert.deepEqual(crafted.item.origin.actor, agent('parent'));
  assert.equal((await invoke('inventory', { operation: 'list', ...target })).items.length, 2);
  const removed = await invoke('inventory', { operation: 'delete', operationKey: 'parent-delete', ...target,
    itemId: crafted.item.id, expectedUpdatedAt: crafted.item.updatedAt });
  assert.equal(removed.item.quantity, 0);
  assert.equal(removed.item.history.at(-1).kind, 'agent-removed');
  assert.deepEqual(removed.item.history.at(-1).actor, agent('parent'));
  assert.deepEqual((await invoke('inventory', { operation: 'list' }, 'child')).items.map(item => item.id), [added.item.id]);
  assert.equal((await invoke('inventory', { operation: 'list', ...target, includeHistory: true })).items.length, 2);
  assert.equal((await world.listRegistry()).entries.length, 1);
  assert.equal((await invoke('inventory', { operation: 'delete', operationKey: 'parent-delete', ...target,
    itemId: crafted.item.id, expectedUpdatedAt: crafted.item.updatedAt })).replayed, true);
});

test('ownership is checked at world admission on retry, without widening other tools or outsider access', async () => {
  const { world, invoke, settings } = await fixture();
  const add = { operation: 'add', operationKey: 'first', agentId: 'child', item: descriptor('keepsake') };
  const { item } = await invoke('inventory', add);
  for (const operation of [
    { operation: 'list', agentId: 'child' },
    { operation: 'add', operationKey: 'outsider-add', agentId: 'child', item: descriptor('forbidden') },
    { operation: 'update', operationKey: 'outsider-edit', agentId: 'child', itemId: item.id, expectedUpdatedAt: item.updatedAt, name: 'forbidden' },
    { operation: 'delete', operationKey: 'outsider-delete', agentId: 'child', itemId: item.id, expectedUpdatedAt: item.updatedAt },
    { operation: 'notes', operationKey: 'outsider-note', agentId: 'child', itemId: item.id, text: 'forbidden' },
  ]) await assert.rejects(invoke('inventory', operation, 'outsider'), denied('resident_scope_forbidden'));
  await assert.rejects(invoke('inventory', { operation: 'add', operationKey: 'independent-add', agentId: 'independent', item: descriptor('forbidden') }), denied('resident_scope_forbidden'));
  await assert.rejects(invoke('inventory', { operation: 'list' }), denied('resident_required'));
  await assert.rejects(invoke('notebook', { operation: 'read', agentId: 'child' }), denied('invalid_tool_input'));
  await assert.rejects(invoke('exchange', { operation: 'gift', operationKey: 'parent-exchange', to: agent('outsider'), itemId: item.id }), denied('item_not_held'));
  await world.updateResident({ agentId: 'child', ownerAgentId: 'other', operationKey: 'reassign' });
  await assert.rejects(invoke('inventory', add), denied('resident_scope_forbidden'));
  await assert.rejects(invoke('inventory', { operation: 'list', agentId: 'child' }), denied('resident_scope_forbidden'));
  const reopened = createWorldStore({ settings });
  await assert.rejects(reopened.deleteInventory({ agentId: 'child', itemId: item.id, expectedUpdatedAt: item.updatedAt,
    actor: agent('parent'), operationKey: 'direct-denied' }), denied('resident_scope_forbidden'));
  assert.equal((await invoke('inventory', { operation: 'list' }, 'child')).items.length, 1);
});

test('parent cannot remove borrowed stock or change its loan quantity', async () => {
  const { invoke } = await fixture();
  const loan = await invoke('exchange', { operation: 'loan', operationKey: 'loan', to: agent('child'), item: descriptor('lent brush') }, 'outsider');
  await assert.rejects(invoke('inventory', { operation: 'delete', agentId: 'child', operationKey: 'delete-loan',
    itemId: loan.item.id, expectedUpdatedAt: loan.item.updatedAt }), denied('borrowed_quantity_fixed'));
  await assert.rejects(invoke('inventory', { operation: 'update', agentId: 'child', operationKey: 'resize-loan',
    itemId: loan.item.id, expectedUpdatedAt: loan.item.updatedAt, quantity: 2 }), denied('borrowed_quantity_fixed'));
  const edited = await invoke('inventory', { operation: 'update', agentId: 'child', operationKey: 'label-loan',
    itemId: loan.item.id, expectedUpdatedAt: loan.item.updatedAt, name: 'labeled brush' });
  assert.deepEqual(edited.item.owner, agent('outsider'));
  assert.deepEqual(edited.item.holder, agent('child'));
});
