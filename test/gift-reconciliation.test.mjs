import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorldStore, WORLD_SETTING_KEY } from '../server/world.mjs';

const clone = structuredClone;
const who = agentId => ({ kind: 'agent', agentId });
const operator = { actor: { kind: 'operator' }, source: { kind: 'operator' } };
const agent = agentId => ({ actor: who(agentId), source: { kind: 'agent-tool', agentId, sessionId: `session-${agentId}` } });
const err = code => error => error.code === code;
function fixture() {
  let saved; let writes = 0; let tick = 0; let ids = 0; let failure = null;
  const settings = {
    async get(key, fallback) { assert.equal(key, WORLD_SETTING_KEY); return clone(saved ?? fallback); },
    async set(key, value) { assert.equal(key, WORLD_SETTING_KEY); writes++;
      if (failure === 'before') { failure = null; throw new Error('save_failed'); }
      saved = clone(value);
      if (failure === 'after') { failure = null; throw new Error('ack_lost'); }
    },
  };
  const open = () => createWorldStore({ settings, clock: () => new Date(Date.UTC(2026, 10, 2, 12, 0, tick++)).toISOString(), idFactory: kind => `${kind}_${++ids}` });
  return { open, state: () => clone(saved), replace: value => { saved = clone(value); }, failNext: mode => { failure = mode; }, get writes() { return writes; } };
}
async function setup(f) {
  const world = f.open();
  for (const agentId of ['gerald', 'fringe']) await world.addResident({ agentId, name: agentId, soul: '', orientation: '', operationKey: `resident-${agentId}` });
  const original = await world.addInventory({ agentId: 'gerald', item: { name: 'pod', quantity: 1, consumable: false }, operationKey: 'original', ...agent('gerald') });
  const originalGift = await world.recordAcquisition({ agentId: 'gerald', itemId: original.item.id, kind: 'gift', from: who('fringe'), operationKey: 'original-gift', ...agent('gerald') });
  const added = await world.addInventory({ agentId: 'fringe', item: { name: 'pod', quantity: 1, consumable: false }, operationKey: 'donor-stock', ...agent('fringe') });
  const duplicate = await world.exchange({ kind: 'gift', to: who('gerald'), itemId: added.item.id, operationKey: 'duplicate-tracked', ...agent('fringe') });
  return { world: f.open(), original: originalGift.item, originalGift: originalGift.entry, duplicate: duplicate.item, duplicateGift: duplicate.entry };
}
const request = ({ original, duplicate }, key = 'reconcile') => ({ agentId: 'gerald', itemId: duplicate.id, canonicalItemId: original.id,
  expectedUpdatedAt: duplicate.updatedAt, canonicalExpectedUpdatedAt: original.updatedAt, operationKey: key, ...operator });

test('atomic operator reconciliation keeps original provenance, audit history, raw receipts and filtered registry across reload', async () => {
  const f = fixture(); const records = await setup(f); const { world, original, duplicate, originalGift, duplicateGift } = records;
  assert.equal((await world.listRegistry()).entries.length, 2);
  const input = request(records); const first = await world.reconcileDuplicateGift(input);
  assert.equal(first.replayed, false);
  assert.equal(first.item.quantity, 0);
  assert.equal(first.item.duplicateOf, original.id);
  assert.equal(first.entry.duplicateOf, originalGift.id);
  assert.deepEqual(first.entry.source, duplicateGift.source);
  assert.equal(first.canonicalItem.quantity, 1);
  assert.deepEqual(first.canonicalItem.origin, original.origin);
  assert.equal(first.canonicalItem.history.at(-1).duplicateGiftId, duplicateGift.id);
  assert.deepEqual(first.canonicalItem.history.at(-1).duplicateSource, duplicateGift.source);
  assert.equal(first.item.history.at(-1).actor.kind, 'operator');
  assert.equal((await world.listInventory('gerald')).length, 1);
  assert.equal((await world.listRegistry()).entries.length, 1);
  assert.equal((await world.listRegistry({ agentId: 'gerald', search: 'pod' })).entries.length, 1);
  const stored = f.state(); assert.equal(stored.registry.length, 2);
  const reopened = f.open(); await reopened.load();
  assert.equal((await reopened.listRegistry()).entries.length, 1);
  assert.equal((await reopened.listInventory('gerald', { includeHistory: true })).length, 2);
  const writes = f.writes;
  assert.deepEqual(await reopened.reconcileDuplicateGift(input), { ...first, replayed: true });
  assert.equal(f.writes, writes);
  await assert.rejects(reopened.reconcileDuplicateGift({ ...input, canonicalItemId: duplicate.id }), err('operation_key_conflict'));
  await assert.rejects(reopened.reconcileDuplicateGift({ ...input, operationKey: 'stale' }), err('inventory_item_conflict'));
  await assert.rejects(reopened.reconcileDuplicateGift({ ...input, operationKey: 'agent', actor: who('gerald') }), err('operator_required'));
  assert.deepEqual(f.state(), stored);
});

test('conflicting token and ineligible loan, transfer, use, split, craft, consumption reject without writes', async () => {
  for (const scenario of ['token', 'loan', 'transferred', 'used', 'split', 'craft', 'consumed']) {
    const f = fixture(); const r = await setup(f); const input = request(r); const world = r.world;
    if (scenario === 'token') input.canonicalExpectedUpdatedAt = new Date(0).toISOString();
    if (scenario === 'loan') await world.exchange({ kind: 'loan', to: who('fringe'), itemId: r.original.id, operationKey: 'loan', ...agent('gerald') });
    if (scenario === 'transferred') await world.exchange({ kind: 'gift', to: who('fringe'), itemId: r.original.id, operationKey: 'move', ...agent('gerald') });
    if (scenario === 'used') await world.useInventory({ agentId: 'gerald', itemId: r.original.id, operationKey: 'used', ...agent('gerald') });
    if (scenario === 'split') {
      await world.updateInventory({ agentId: 'gerald', itemId: r.original.id, quantity: 2, expectedUpdatedAt: r.original.updatedAt, operationKey: 'enlarge', ...operator });
      await world.exchange({ kind: 'loan', to: who('fringe'), itemId: r.original.id, quantity: 1, operationKey: 'split', ...agent('gerald') });
    }
    if (scenario === 'craft' || scenario === 'consumed') {
      await world.updateInventory({ agentId: 'gerald', itemId: r.original.id, consumable: true, expectedUpdatedAt: r.original.updatedAt, operationKey: 'edible', ...operator });
      if (scenario === 'craft') await world.craftInventory({ agentId: 'gerald', inputs: [{ itemId: r.original.id, quantity: 1 }], item: { name: 'result', quantity: 1, consumable: false }, operationKey: 'craft', ...agent('gerald') });
      else await world.useInventory({ agentId: 'gerald', itemId: r.original.id, operationKey: 'consume', ...agent('gerald') });
    }
    const before = f.state(), writes = f.writes;
    await assert.rejects(world.reconcileDuplicateGift(input), error => error.code === 'inventory_item_conflict' || error.code === 'duplicate_gift_not_eligible', scenario);
    assert.equal(f.writes, writes, scenario); assert.deepEqual(f.state(), before, scenario);
  }
});

test('matching item labels do not substitute for explicitly matching gift parties, count and exact gift receipts', async () => {
  for (const mutate of [
    state => { state.registry.find(row => row.itemId === state.items.find(item => item.origin.kind === 'added' && item.owner.agentId === 'gerald').id).from = who('other'); },
    state => { state.registry.find(row => row.kind === 'gift' && row.from?.agentId === 'fringe' && !row.historical).quantity = 2; },
    state => { state.registry.splice(state.registry.findIndex(row => row.historical), 1); },
  ]) {
    const f = fixture(), r = await setup(f), input = request(r);
    const saved = f.state(); mutate(saved); f.replace(saved);
    const before = f.state(), writes = f.writes;
    await assert.rejects(f.open().reconcileDuplicateGift(input), err('duplicate_gift_not_eligible'));
    assert.equal(f.writes, writes); assert.deepEqual(f.state(), before);
  }
});

test('reload rejects broken duplicate pointers or gift cross-references', async () => {
  for (const mutate of [
    state => { state.items.find(item => item.duplicateOf).duplicateOf = 'missing'; },
    state => { state.registry.find(row => row.duplicateOf).duplicateOf = 'missing'; },
    state => { state.registry.find(row => row.duplicateOf).supersededBy = who('gerald'); },
    state => { state.items.find(item => item.duplicateOf).quantity = 1; },
  ]) {
    const f = fixture(), records = await setup(f); await records.world.reconcileDuplicateGift(request(records));
    const invalid = f.state(); mutate(invalid); f.replace(invalid);
    await assert.rejects(f.open().load(), err('invalid_world_state'));
  }
});

test('settings failure is atomic; lost acknowledgement replays only the committed reconciliation', async () => {
  for (const mode of ['before', 'after']) {
    const f = fixture(), records = await setup(f), input = request(records);
    const before = f.state(); f.failNext(mode);
    await assert.rejects(records.world.reconcileDuplicateGift(input), mode === 'before' ? /save_failed/ : /ack_lost/);
    assert.equal(f.state().revision, before.revision + (mode === 'after' ? 1 : 0));
    assert.equal((await f.open().listRegistry()).entries.length, mode === 'after' ? 1 : 2);
    const retried = await f.open().reconcileDuplicateGift(input);
    assert.equal(retried.replayed, mode === 'after');
    assert.equal((await f.open().listRegistry()).entries.length, 1);
  }
});

test('concurrent distinct operator attempts serialize; only first can reconcile', async () => {
  const f = fixture(), records = await setup(f);
  const [first, second] = await Promise.allSettled([
    records.world.reconcileDuplicateGift(request(records, 'first')),
    records.world.reconcileDuplicateGift(request(records, 'second')),
  ]);
  assert.equal(first.status, 'fulfilled');
  assert.equal(second.status, 'rejected');
  assert.equal(second.reason.code, 'inventory_item_conflict');
  assert.equal((await f.open().listRegistry()).entries.length, 1);
  assert.equal(f.state().items.filter(item => item.duplicateOf).length, 1);
});

test('reconciliation audit permits later deliberate regifting of the original and durable reload', async () => {
  const f = fixture(), records = await setup(f);
  await records.world.reconcileDuplicateGift(request(records));
  const moved = await records.world.exchange({ kind: 'gift', itemId: records.original.id, to: who('fringe'), operationKey: 'later-regift', ...agent('gerald') });
  assert.equal(moved.item.id, records.original.id);
  const reopened = f.open(); await reopened.load();
  assert.equal((await reopened.listInventory('fringe')).length, 1);
  assert.equal((await reopened.listInventory('gerald')).length, 0);
  assert.equal((await reopened.listRegistry()).entries.length, 2);
});

test('retired duplicate cannot be resurrected through operator or parent inventory updates', async () => {
  const f = fixture(), r = await setup(f);
  const result = await r.world.reconcileDuplicateGift(request(r));
  const before = f.state();
  await assert.rejects(r.world.updateInventory({ agentId: 'gerald', itemId: r.duplicate.id, expectedUpdatedAt: result.item.updatedAt,
    quantity: 1, operationKey: 'resurrect', ...operator }), err('duplicate_item_retired'));
  assert.deepEqual(f.state(), before);
  await f.open().load();
});
