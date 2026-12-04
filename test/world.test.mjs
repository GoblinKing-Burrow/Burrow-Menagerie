import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorldStore, WORLD_SETTING_KEY, WorldError } from '../server/world.mjs';

const clone = value => structuredClone(value);
const p = agentId => ({ kind: 'agent', agentId });
const item = (name = 'tinkering part', count = 1, consumable = true) => ({ name, quantity: count, consumable });
const meta = (agentId, runId = 'run-1') => ({ actor: p(agentId), source: { kind: 'agent-tool', agentId, sessionId: `chat-${agentId}`, runId } });
function settingsFixture() {
  const values = new Map();
  let failure = null;
  let writes = 0;
  let gets = 0;
  return {
    settings: {
      async get(key, fallback = null) { gets += 1; return values.has(key) ? clone(values.get(key)) : clone(fallback); },
      async set(key, value) {
        writes += 1;
        assert.equal(key, WORLD_SETTING_KEY, 'only the mod aggregate is saved');
        const mode = failure; failure = null;
        if (mode === 'before') throw new Error('save_failed');
        // Match JSON persistence, not shared in-memory object references.
        values.set(key, JSON.parse(JSON.stringify(value)));
        if (mode === 'after') throw new Error('ack_lost');
        return value;
      },
    },
    failNext(mode = 'before') { failure = mode; },
    stored() { return clone(values.get(WORLD_SETTING_KEY)); },
    replace(value) { values.set(WORLD_SETTING_KEY, clone(value)); },
    get writes() { return writes; },
    get gets() { return gets; },
  };
}
async function fixture() {
  const backing = settingsFixture();
  let sequence = 0;
  let stamp = 0;
  const options = { settings: backing.settings, clock: () => new Date(Date.UTC(2026, 10, 2, 12, 0, stamp++)).toISOString(), idFactory: kind => `${kind}_${++sequence}` };
  const world = createWorldStore(options);
  await world.load();
  for (const agentId of ['gerald', 'moth']) await world.addResident({ agentId, name: agentId, soul: '', orientation: '', operationKey: `resident-${agentId}` });
  return { world, backing, reopen: () => createWorldStore(options) };
}
const code = expected => error => error instanceof WorldError && error.code === expected;
async function add(world, name = 'part', count = 1, consumable = true, agentId = 'gerald', operationKey = `add-${name}`) {
  return world.addInventory({ agentId, item: item(name, count, consumable), operationKey, ...meta(agentId) });
}

test('async settings aggregate reopens with stable resident/item IDs, detached reads and receipts', async () => {
  const { world, backing, reopen } = await fixture();
  const supplied = { agentId: 'gerald', item: item('copper bits', 3), operationKey: 'supplied', ...meta('gerald') };
  const pending = world.addInventory(supplied);
  supplied.item.name = 'tampered before queue';
  const first = await pending;
  assert.equal(first.item.name, 'copper bits');
  const id = first.item.id;
  first.item.quantity = 999;
  first.item.origin.why = 'fake';
  const read = await world.read();
  read.items[0].holder.agentId = 'intruder'; read.residents.pop(); read.operations.length = 0;
  const reopened = reopen();
  await reopened.load();
  assert.deepEqual(await reopened.listResidents(), await world.listResidents());
  const inventory = await reopened.listInventory('gerald');
  assert.equal(inventory.length, 1); assert.equal(inventory[0].id, id); assert.equal(inventory[0].quantity, 3);
  assert.equal(inventory[0].holder.agentId, 'gerald'); assert.ok(!Object.hasOwn(inventory[0].origin, 'why'));
  const writes = backing.writes;
  const replay = await reopened.addInventory({ agentId: 'gerald', item: item('copper bits', 3), operationKey: 'supplied', ...meta('gerald', 'fresh-run') });
  assert.equal(replay.replayed, true); assert.equal(replay.item.id, id); assert.equal(backing.writes, writes);
  await assert.rejects(reopened.addInventory({ agentId: 'gerald', item: item('different', 3), operationKey: 'supplied', ...meta('gerald') }), code('operation_key_conflict'));
  assert.deepEqual(Object.keys((await world.getResident('gerald'))).sort(), ['agentId', 'createdAt', 'name', 'orientation', 'ownerAgentId', 'soul', 'updatedAt']);
});

test('failed save publishes no ghost inventory/registry; queued work reloads and recovers', async () => {
  const { world, backing, reopen } = await fixture();
  const { item: held } = await add(world, 'treasured gear', 1, false);
  const before = backing.stored();
  backing.failNext();
  const failed = world.exchange({ kind: 'gift', to: p('moth'), itemId: held.id, why: 'workbench welcome', operationKey: 'failed-gift', ...meta('gerald') });
  const next = world.writeNotebook({ agentId: 'gerald', text: 'I want to build a tiny clock.', operationKey: 'next-note', ...meta('gerald') });
  await assert.rejects(failed, /save_failed/);
  await next;
  assert.equal((await world.listInventory('gerald'))[0].quantity, 1);
  assert.equal((await world.listInventory('moth')).length, 0);
  assert.equal((await world.listRegistry()).entries.length, 0);
  assert.equal((await world.read()).revision, before.revision + 1);
  assert.equal((await world.listNotebook('gerald')).length, 1);
  const retry = await world.exchange({ kind: 'gift', to: p('moth'), itemId: held.id, why: 'workbench welcome', operationKey: 'failed-gift', ...meta('gerald') });
  assert.equal(retry.replayed, false);
  const reopened = reopen(); await reopened.load();
  assert.equal((await reopened.listInventory('gerald')).length, 0);
  assert.equal((await reopened.listInventory('moth'))[0].id, held.id);
  assert.equal((await reopened.listRegistry()).entries.length, 1);
});

test('deleted agent reconciliation is replay safe and clears owner assignments and personal operator visits', async () => {
  const { world, reopen } = await fixture();
  await world.updateResident({ agentId: 'moth', ownerAgentId: 'gerald', operationKey: 'assign-owner' });
  await world.recordOperatorVisit({ agentId: 'gerald', visitedOn: '2026-11-24', summary: 'A shared visit worth keeping', operationKey: 'shared-visit' });
  await world.reconcileDeletedAgent('gerald');
  await world.reconcileDeletedAgent('gerald');
  const recovered = reopen(); await recovered.load();
  assert.equal(await recovered.deletionPhase('gerald'), 'complete');
  assert.equal((await recovered.getResident('moth')).ownerAgentId, undefined);
  assert.equal((await recovered.listResidents()).some(row => row.agentId === 'gerald'), false);
  assert.deepEqual((await recovered.read()).visits, []);
});

test('lost acknowledgement reloads a committed receipt instead of regranting on retry', async () => {
  const { world, backing, reopen } = await fixture();
  const { item: ribbon } = await add(world, 'Fringe ribbon', 1, false);
  backing.failNext('after');
  const input = { kind: 'gift', to: p('moth'), itemId: ribbon.id, operationKey: 'gift-ack', ...meta('gerald') };
  await assert.rejects(world.exchange(input), /ack_lost/);
  const replay = await world.exchange(input);
  assert.equal(replay.replayed, true);
  assert.equal((await world.listInventory('moth')).length, 1);
  const opened = reopen(); await opened.load();
  assert.equal((await opened.exchange(input)).entry.id, replay.entry.id);
  assert.equal((await opened.listRegistry()).entries.length, 1);
});

test('serialized concurrent attempts cannot overdraw, and identical concurrent gifts replay', async () => {
  const { world } = await fixture();
  const { item: stock } = await add(world, 'spring', 1);
  const result = await Promise.allSettled(['first', 'second'].map(operationKey => world.useInventory({ agentId: 'gerald', itemId: stock.id, quantity: 1, operationKey, ...meta('gerald') })));
  assert.equal(result.filter(entry => entry.status === 'fulfilled').length, 1);
  assert.equal(result.filter(entry => entry.status === 'rejected')[0].reason.code, 'insufficient_quantity');
  const { item: bead } = await add(world, 'bead', 1, false);
  const transfer = { kind: 'gift', to: p('moth'), itemId: bead.id, operationKey: 'same-concurrent-gift', ...meta('gerald') };
  const duplicates = await Promise.all([world.exchange(transfer), world.exchange(transfer)]);
  assert.deepEqual(duplicates.map(entry => entry.replayed), [false, true]);
  assert.equal(duplicates[0].entry.id, duplicates[1].entry.id);
  assert.equal((await world.listRegistry()).entries.length, 1);
});

test('Gerald/Fringe collision is blocked in both orders, with exact retries and intact provenance', async () => {
  for (const order of ['recipient-first', 'giver-first']) {
    const { world, backing, reopen } = await fixture();
    const attempt = { kind: 'gift', to: p('gerald'), item: item('Fringe pod', 1, false), operationKey: 'fringe-pod-gift', ...meta('fringe') };
    const receive = async () => {
      const added = await world.addInventory({ agentId: 'gerald', item: item('Fringe pod', 1, false), operationKey: 'gerald-pod-add', ...meta('gerald') });
      return world.recordAcquisition({ agentId: 'gerald', itemId: added.item.id, kind: 'gift', from: p('fringe'), operationKey: 'gerald-pod-provenance', ...meta('gerald') });
    };
    if (order === 'recipient-first') await receive();
    const before = backing.stored(), writes = backing.writes;
    for (let n = 0; n < 2; n++) await assert.rejects(world.exchange(attempt), code('untracked_gift_recipient_add_then_record_acquisition'));
    assert.equal(backing.writes, writes);
    assert.deepEqual(backing.stored(), before);
    if (order === 'giver-first') await receive();
    const opened = reopen(); await opened.load();
    assert.equal((await opened.listInventory('gerald')).length, 1);
    const registry = (await opened.listRegistry()).entries;
    assert.equal(registry.length, 1);
    assert.equal(registry[0].historical, true);
    assert.deepEqual(registry[0].from, p('fringe'));
    assert.equal((await opened.read()).operations.some(row => row.fingerprint.includes('fringe-pod-gift')), false);
    const previous = backing.stored();
    await assert.rejects(opened.exchange(attempt), code('untracked_gift_recipient_add_then_record_acquisition'));
    assert.deepEqual(backing.stored(), previous);
  }
});

test('preexisting new-item gift receipt replays without creating stock, while a fresh attempt is blocked', async () => {
  const { world, backing, reopen } = await fixture();
  const tracked = (await add(world, 'legacy pod', 1, false)).item;
  const gift = await world.exchange({ kind: 'gift', to: p('moth'), itemId: tracked.id, operationKey: 'legacy-base', ...meta('gerald') });
  const legacy = { kind: 'gift', to: p('moth'), item: item('legacy pod', 1, false), operationKey: 'legacy-key', ...meta('fringe') };
  const snapshot = backing.stored();
  // Simulate an already-committed receipt from a previous version; do not run
  // the forbidden creation branch in this version just to set up the fixture.
  snapshot.operations.push({ scope: '["exchange",{"agentId":"fringe","kind":"agent"},"legacy-key"]',
    fingerprint: '{"item":{"consumable":false,"name":"legacy pod","quantity":1},"kind":"gift","to":{"agentId":"moth","kind":"agent"}}',
    result: { entry: gift.entry, item: gift.item }, at: gift.entry.createdAt });
  backing.replace(snapshot);
  const opened = reopen();
  const before = backing.stored(), writes = backing.writes;
  const retry = await opened.exchange(legacy);
  assert.equal(retry.replayed, true);
  assert.equal(retry.item.id, gift.item.id);
  assert.equal(backing.writes, writes);
  assert.deepEqual(backing.stored(), before);
  await assert.rejects(opened.exchange({ ...legacy, operationKey: 'legacy-new' }), code('untracked_gift_recipient_add_then_record_acquisition'));
  assert.equal((await opened.listRegistry()).entries.length, 1);
  assert.equal((await opened.listInventory('moth')).length, 1);
});

test('ordinary agent outgoing gift needs tracked stock; operator incoming and untracked loan remain available', async () => {
  const { world, backing } = await fixture();
  const before = backing.stored();
  await assert.rejects(world.exchange({ kind: 'gift', to: p('hatchet'), item: item('blue chalk'), operationKey: 'ordinary-new-gift', ...meta('fringe') }), code('untracked_gift_recipient_add_then_record_acquisition'));
  assert.deepEqual(backing.stored(), before);
  const received = await world.exchange({ kind: 'gift', receiveOperator: true, to: p('gerald'), item: item('crown coin', 1, false), operatorStatement: 'It is yours.', operationKey: 'operator-coin', ...meta('gerald') });
  assert.equal(received.item.owner.agentId, 'gerald');
  const loan = await world.exchange({ kind: 'loan', to: p('gerald'), item: item('chalk', 2, false), operationKey: 'fringe-loan', ...meta('fringe') });
  assert.equal(loan.item.owner.agentId, 'fringe');
  assert.equal(loan.item.holder.agentId, 'gerald');
  assert.equal((await world.returnLoan({ loanId: loan.entry.id, operationKey: 'chalk-return', ...meta('gerald') })).loan.status, 'returned');
});

test('whole/partial giving removes holdings, retains history and immutable original origin with no ghost copies', async () => {
  const { world, reopen } = await fixture();
  const { item: original } = await add(world, 'screw', 6);
  const gifted = await world.exchange({ kind: 'gift', to: p('moth'), itemId: original.id, quantity: 2, notes: 'For the lantern', operationKey: 'two-screws', ...meta('gerald') });
  assert.notEqual(gifted.item.id, original.id); assert.equal(gifted.item.rootId, original.rootId);
  assert.deepEqual(gifted.item.origin, original.origin);
  assert.equal((await world.listInventory('gerald'))[0].quantity, 4);
  assert.equal((await world.listInventory('moth'))[0].quantity, 2);
  const passed = await world.exchange({ kind: 'gift', to: p('fringe'), itemId: gifted.item.id, operationKey: 'pass-owned-gift', ...meta('moth') });
  assert.equal(passed.item.id, gifted.item.id); assert.deepEqual(passed.item.origin, original.origin);
  assert.equal((await world.listInventory('moth')).length, 0);
  assert.equal((await world.listInventory('moth', { includeHistory: true })).length, 1);
  assert.equal((await world.read()).items.reduce((sum, record) => sum + record.quantity, 0), 6);
  const remaining = await world.exchange({ kind: 'gift', to: { kind: 'operator' }, itemId: original.id, operationKey: 'all-left', ...meta('gerald') });
  assert.equal(remaining.item.id, original.id); assert.equal(remaining.entry.quantity, 4);
  const opened = reopen(); await opened.load();
  assert.equal((await opened.listInventory('gerald')).length, 0);
  assert.ok((await opened.listInventory('gerald', { includeHistory: true })).some(record => record.id === original.id));
  assert.equal((await opened.listRegistry()).entries.length, 3);
});

test('gift acquisition cannot double-report a transferred or historical gift, but exact retry still replays', async () => {
  const { world, backing } = await fixture();
  const original = (await add(world, 'keepsake', 2, false)).item;
  const transferred = await world.exchange({ kind: 'gift', to: p('moth'), itemId: original.id, quantity: 1, operationKey: 'tracked-gift', ...meta('gerald') });
  const report = { agentId: 'moth', itemId: transferred.item.id, kind: 'gift', from: p('gerald'), operationKey: 'duplicate-report', ...meta('moth') };
  const before = backing.stored(), writes = backing.writes;
  await assert.rejects(world.recordAcquisition(report), code('gift_already_recorded'));
  assert.deepEqual(backing.stored(), before); assert.equal(backing.writes, writes);
  const added = (await add(world, 'untracked', 1, false, 'moth')).item;
  const historical = { ...report, itemId: added.id, operationKey: 'historical-once' };
  const saved = await world.recordAcquisition(historical);
  assert.equal((await world.recordAcquisition(historical)).entry.id, saved.entry.id);
  await assert.rejects(world.recordAcquisition({ ...historical, operationKey: 'historical-twice' }), code('gift_already_recorded'));
  assert.equal((await world.listRegistry()).entries.length, 2);
});

test('loan/return atomically track owner versus holder, partial returns and idempotency across reopen', async () => {
  const { world, reopen } = await fixture();
  const input = { kind: 'loan', to: p('gerald'), item: item('Fringe screwdriver', 3, false), why: 'Build together', operationKey: 'loan-tools', ...meta('fringe') };
  const loan = await world.exchange(input);
  assert.deepEqual(loan.item.owner, p('fringe')); assert.deepEqual(loan.item.holder, p('gerald'));
  assert.equal(loan.item.loanId, loan.entry.id);
  const used = await world.useInventory({ agentId: 'gerald', itemId: loan.item.id, operationKey: 'turn-screw', ...meta('gerald') });
  assert.equal(used.consumed, false); assert.equal(used.item.quantity, 3);
  await assert.rejects(world.exchange({ kind: 'gift', to: p('moth'), itemId: loan.item.id, operationKey: 'regift-borrowed', ...meta('gerald') }), code('borrowed_property'));
  await assert.rejects(world.exchange({ kind: 'loan', to: p('moth'), itemId: loan.item.id, operationKey: 'reloan-borrowed', ...meta('gerald') }), code('borrowed_property'));
  await assert.rejects(world.returnLoan({ loanId: loan.entry.id, operationKey: 'not-borrower', ...meta('moth') }), code('borrower_required'));
  const partialInput = { loanId: loan.entry.id, quantity: 1, operationKey: 'return-one', ...meta('gerald') };
  const partial = await world.returnLoan(partialInput);
  assert.equal(partial.loan.status, 'open'); assert.equal(partial.loan.returnedQuantity, 1);
  assert.deepEqual(partial.item.owner, p('fringe')); assert.deepEqual(partial.item.holder, p('fringe')); assert.ok(!Object.hasOwn(partial.item, 'loanId'));
  assert.equal((await world.listInventory('gerald'))[0].quantity, 2);
  const opened = reopen(); await opened.load();
  assert.equal((await opened.exchange(input)).replayed, true);
  assert.equal((await opened.returnLoan(partialInput)).replayed, true);
  assert.equal((await opened.listInventory('gerald'))[0].quantity, 2, 'replaying original loan must not regrant returned quantity');
  const returned = await opened.returnLoan({ loanId: loan.entry.id, operationKey: 'return-rest', ...meta('gerald') });
  assert.equal(returned.loan.status, 'returned'); assert.equal(returned.loan.returnedQuantity, 3);
  assert.equal((await opened.listInventory('gerald')).length, 0);
  const finalWorld = await opened.read();
  assert.equal(finalWorld.items.reduce((sum, record) => sum + record.quantity, 0), 3);
  assert.ok(finalWorld.items.every(record => record.holder.agentId === 'fringe'));
  assert.equal((await opened.listRegistry()).entries.length, 3);
  await assert.rejects(opened.returnLoan({ loanId: loan.entry.id, operationKey: 'second-return', ...meta('gerald') }), code('loan_already_returned'));
});

test('resident lends stock to ordinary agent, who can return without inventory prerequisite', async () => {
  const { world } = await fixture();
  const { item: tool } = await add(world, 'tiny drill', 1, false);
  const loan = await world.exchange({ kind: 'loan', to: p('hatchet'), itemId: tool.id, operationKey: 'lend-drill', ...meta('gerald') });
  assert.equal((await world.listInventory('gerald')).length, 0);
  assert.equal(loan.item.owner.agentId, 'gerald'); assert.equal(loan.item.holder.agentId, 'hatchet');
  const returned = await world.returnLoan({ loanId: loan.entry.id, operationKey: 'hatchet-returns', ...meta('hatchet') });
  assert.equal(returned.item.id, tool.id); assert.equal((await world.listInventory('gerald'))[0].id, tool.id);
  const external = await world.exchange({ kind: 'loan', to: p('hatchet'), item: item('ruler', 1, false), operationKey: 'external-loan', ...meta('fringe') });
  await world.returnLoan({ loanId: external.entry.id, operationKey: 'external-return', ...meta('hatchet') });
  assert.equal((await world.listRegistry({ agentId: 'hatchet' })).entries.length, 4);
});

test('borrowed consumables cannot be used or crafted; nonconsumables cannot be craft input', async () => {
  const { world } = await fixture();
  const borrowed = await world.exchange({ kind: 'loan', to: p('gerald'), item: item('borrowed wire', 2), operationKey: 'wire-loan', ...meta('fringe') });
  await assert.rejects(world.useInventory({ agentId: 'gerald', itemId: borrowed.item.id, operationKey: 'consume-wire', ...meta('gerald') }), code('borrowed_property'));
  await assert.rejects(world.craftInventory({ agentId: 'gerald', inputs: [{ itemId: borrowed.item.id, quantity: 1 }], item: item('widget', 1, false), operationKey: 'craft-wire', ...meta('gerald') }), code('borrowed_property'));
  const screwdriver = await add(world, 'screwdriver', 1, false);
  await assert.rejects(world.craftInventory({ agentId: 'gerald', inputs: [{ itemId: screwdriver.item.id, quantity: 1 }], item: item('widget', 1, false), operationKey: 'craft-tool', ...meta('gerald') }), code('craft_input_not_consumable'));
  assert.equal((await world.listInventory('gerald')).length, 2);
});

test('craft consumes selected quantities and creates output in one save, retains input history, retries once', async () => {
  const { world, backing, reopen } = await fixture();
  const screw = await add(world, 'screws', 2);
  const wire = await add(world, 'wire', 3);
  const descriptor = { agentId: 'gerald', inputs: [{ itemId: screw.item.id, quantity: 2 }, { itemId: wire.item.id, quantity: 1 }], item: item('clockwork lantern', 1, false), why: 'A light for our shared bench', notes: 'Fringe taught me to bend the wire', operationKey: 'build-lantern', ...meta('gerald') };
  const writes = backing.writes;
  const crafted = await world.craftInventory(descriptor);
  assert.equal(backing.writes, writes + 1);
  const current = await world.listInventory('gerald');
  assert.deepEqual(current.map(record => [record.name, record.quantity]), [['wire', 2], ['clockwork lantern', 1]]);
  const historical = await world.listInventory('gerald', { includeHistory: true });
  assert.equal(historical.find(record => record.id === screw.item.id).quantity, 0);
  assert.equal(historical.find(record => record.id === screw.item.id).history.at(-1).outputItemId, crafted.item.id);
  assert.deepEqual(crafted.item.origin.inputs, descriptor.inputs);
  assert.equal(crafted.item.origin.why, descriptor.why);
  const opened = reopen(); await opened.load();
  const retry = await opened.craftInventory(descriptor);
  assert.equal(retry.replayed, true); assert.equal(retry.item.id, crafted.item.id);
  assert.equal((await opened.listInventory('gerald')).find(record => record.name === 'wire').quantity, 2);
  const originalOrigin = clone(crafted.item.origin);
  const annotation = await opened.noteInventory({ agentId: 'gerald', itemId: crafted.item.id, text: 'I keep it near the bench.', operationKey: 'meaning', ...meta('gerald') });
  assert.deepEqual(annotation.item.origin, originalOrigin); assert.equal(annotation.item.annotations[0].text, 'I keep it near the bench.');
});

test('failed craft is all-or-nothing and invalid quantities/duplicate inputs do not change state', async () => {
  const { world, backing } = await fixture();
  const stock = await add(world, 'spring', 3);
  const input = { agentId: 'gerald', inputs: [{ itemId: stock.item.id, quantity: 2 }], item: item('hopper', 1, false), operationKey: 'failed-craft', ...meta('gerald') };
  const before = backing.stored();
  backing.failNext();
  await assert.rejects(world.craftInventory(input), /save_failed/);
  assert.deepEqual(await world.read(), before);
  for (const amount of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '1']) {
    await assert.rejects(world.useInventory({ agentId: 'gerald', itemId: stock.item.id, quantity: amount, operationKey: `bad-${String(amount)}`, ...meta('gerald') }), code('invalid_quantity'));
    await assert.rejects(world.addInventory({ agentId: 'gerald', item: item('bad', amount), operationKey: `bad-add-${String(amount)}`, ...meta('gerald') }), code('invalid_quantity'));
  }
  await assert.rejects(world.craftInventory({ ...input, operationKey: 'duplicate', inputs: [{ itemId: stock.item.id, quantity: 1 }, { itemId: stock.item.id, quantity: 1 }] }), code('duplicate_input'));
  await assert.rejects(world.craftInventory({ ...input, operationKey: 'excess', inputs: [{ itemId: stock.item.id, quantity: 4 }] }), code('insufficient_quantity'));
  await assert.rejects(world.craftInventory({ ...input, operationKey: 'zero-output', item: item('nothing', 0) }), code('invalid_quantity'));
  assert.deepEqual(await world.read(), before);
  const crafted = await world.craftInventory(input);
  assert.equal(crafted.replayed, false); assert.equal((await world.listInventory('gerald')).length, 2);
});

test('notebook and dream writes are personal explicit records; notebook updates preserve compact entry and revision', async () => {
  const { world, reopen } = await fixture();
  const first = await world.writeNotebook({ agentId: 'gerald', text: 'Fringe offered me a place at her workbench. I want to visit again.', aboutAgentIds: ['fringe'], tags: ['workbench'], operationKey: 'note-one', ...meta('gerald') });
  assert.ok(!Object.hasOwn(first.entry, 'title'));
  await assert.rejects(world.writeNotebook({ agentId: 'moth', text: 'I pretend to be Moth.', operationKey: 'forbidden', ...meta('gerald') }), code('resident_scope_forbidden'));
  await assert.rejects(world.updateNotebook({ agentId: 'gerald', entryId: first.entry.id, text: 'different', operationKey: 'forbidden-edit', ...meta('moth') }), code('resident_scope_forbidden'));
  const revised = await world.updateNotebook({ agentId: 'gerald', entryId: first.entry.id, text: 'I returned to the workbench and built a lantern.', operationKey: 'revise-note', ...meta('gerald') });
  assert.equal(revised.entry.id, first.entry.id); assert.equal(revised.entry.revisions.length, 1); assert.equal(revised.entry.revisions[0].text, first.entry.text);
  assert.deepEqual(revised.entry.aboutAgentIds, ['fringe']);
  const dream = await world.writeDream({ agentId: 'gerald', text: 'I feel hopeful about returning to the bench.', title: 'Small lights', operationKey: 'dream-1', ...meta('gerald') });
  assert.equal(dream.entry.source.runId, 'run-1');
  const opened = reopen(); await opened.load();
  assert.equal((await opened.listNotebook('gerald')).length, 1); assert.equal((await opened.listNotebook('moth')).length, 0);
  assert.equal((await opened.listDreams({ agentId: 'gerald' })).entries[0].id, dream.entry.id);
  assert.equal((await opened.listDreams({ agentId: 'moth' })).entries.length, 0);
});

test('shared interactions use participant identity and actual context source, update one existing record', async () => {
  const { world, reopen } = await fixture();
  const input = { participants: [p('gerald'), p('fringe')], what: 'Fringe offered me a place at her workbench.', projectRefs: ['lantern'], operationKey: 'bench-interaction', ...meta('gerald') };
  const recorded = await world.recordInteraction(input);
  assert.deepEqual(recorded.entry.source, meta('gerald').source);
  assert.ok(!Object.hasOwn(recorded.entry, 'when'), 'missing event time is not inferred from persistence time');
  await assert.rejects(world.recordInteraction({ ...input, operationKey: 'no-source', source: undefined }), code('interaction_source_required'));
  await assert.rejects(world.recordInteraction({ ...input, operationKey: 'fake-source', source: { kind: 'agent-tool', agentId: 'moth', runId: 'fake' } }), code('source_actor_mismatch'));
  await assert.rejects(world.recordInteraction({ ...input, operationKey: 'not-participant', ...meta('moth') }), code('participant_required'));
  await assert.rejects(world.updateInteraction({ interactionId: recorded.entry.id, notes: 'Invented by outsider', operationKey: 'outsider-update', ...meta('moth') }), code('participant_required'));
  await assert.rejects(world.updateInteraction({ interactionId: recorded.entry.id, participants: [p('moth')], operationKey: 'replace-participants', ...meta('gerald') }), code('invalid_fields'));
  const updated = await world.updateInteraction({ interactionId: recorded.entry.id, notes: 'I offered the bench during our chat.', operationKey: 'participant-update', ...meta('fringe', 'fringe-run') });
  assert.equal(updated.entry.id, recorded.entry.id); assert.equal(updated.entry.revisions.length, 1);
  assert.equal(updated.entry.lastEditSource.runId, 'fringe-run'); assert.deepEqual(updated.entry.participants, input.participants);
  const opened = reopen(); await opened.load();
  assert.equal((await opened.listInteractions({ agentId: 'fringe' })).entries.length, 1);
  assert.equal((await opened.listInteractions({ agentId: 'moth' })).entries.length, 0);
  assert.equal((await opened.recordInteraction(input)).replayed, true);
  assert.equal((await opened.listInteractions()).entries[0].notes, updated.entry.notes);
});

test('registry and interaction refs/page filters are route-friendly and records stay detached', async () => {
  const { world } = await fixture();
  const bell = (await add(world, 'bell', 1, false)).item;
  const gift = await world.exchange({ kind: 'gift', to: p('moth'), itemId: bell.id, operationKey: 'gift-bell', ...meta('gerald') });
  const first = await world.recordInteraction({ participants: [p('gerald'), p('fringe')], what: 'I received a bell.', exchangeIds: [gift.entry.id], when: '2026-11-01T22:00:00Z', operationKey: 'bell-chat', ...meta('gerald') });
  await assert.rejects(world.recordInteraction({ participants: [p('gerald')], what: 'unknown gift', exchangeIds: ['missing'], operationKey: 'bad-ref', ...meta('gerald') }), code('exchange_not_found'));
  const second = await world.recordInteraction({ participants: [p('gerald'), p('moth')], what: 'I showed Moth my bell.', operationKey: 'show-chat', ...meta('gerald') });
  const page1 = await world.listInteractions({ limit: 1 });
  assert.equal(page1.entries[0].id, second.entry.id); assert.equal(page1.hasMore, true); assert.equal(page1.nextCursor, second.entry.id);
  const page2 = await world.listInteractions({ limit: 1, cursor: page1.nextCursor });
  assert.equal(page2.entries[0].id, first.entry.id); assert.equal(page2.hasMore, false); assert.equal(page2.nextCursor, null);
  page2.entries[0].what = 'changed outside';
  assert.equal((await world.listInteractions({ date: '2026-11-01' })).entries[0].what, first.entry.what);
  assert.equal((await world.listInteractions({ agentId: 'moth' })).entries.length, 1);
  assert.equal((await world.listRegistry({ date: '2026-11-02', agentId: 'gerald' })).entries[0].id, gift.entry.id);
  await assert.rejects(world.listRegistry({ date: '2026-02-30' }), code('invalid_date'));
  await assert.rejects(world.listRegistry({ limit: 201 }), code('invalid_limit'));
  await assert.rejects(world.listRegistry({ cursor: 'missing' }), code('invalid_cursor'));
});

test('explicit incoming operator gift cannot impersonate another agent and requires source/statement', async () => {
  const { world } = await fixture();
  const input = { kind: 'gift', receiveOperator: true, to: p('gerald'), item: item('crown button', 1, false), operatorStatement: 'Gerald, this old crown button is yours.', operationKey: 'king-button', ...meta('gerald') };
  const gift = await world.exchange(input);
  assert.deepEqual(gift.entry.from, { kind: 'operator' }); assert.equal(gift.entry.recordedBy.agentId, 'gerald');
  assert.equal(gift.entry.operatorStatement, input.operatorStatement); assert.equal(gift.item.origin.from.kind, 'operator');
  await assert.rejects(world.exchange({ ...input, to: p('moth'), operationKey: 'operator-for-other' }), code('operator_receipt_scope_forbidden'));
  await assert.rejects(world.exchange({ ...input, operationKey: 'no-statement', operatorStatement: undefined }), code('invalid_operator_statement'));
  await assert.rejects(world.exchange({ ...input, operationKey: 'no-source', source: undefined }), code('interaction_source_required'));
  await assert.rejects(world.exchange({ ...input, operationKey: 'fake-giver', giver: p('fringe') }), code('invalid_fields'));
  assert.equal((await world.listInventory('gerald')).length, 1);
});

test('unowned resident profile updates are operator-only; missing details remain literal and startup rejects corrupt state', async () => {
  const { world, backing, reopen } = await fixture();
  assert.equal((await world.getResident('gerald')).soul, ''); assert.equal((await world.getResident('unknown')), null);
  const updated = await world.updateResident({ agentId: 'gerald', orientation: 'You may visit the workbench.', operationKey: 'orientation' });
  assert.equal(updated.resident.orientation, 'You may visit the workbench.'); assert.equal(updated.resident.soul, '');
  await assert.rejects(world.updateResident({ agentId: 'gerald', soul: 'model rewrite', operationKey: 'agent-soul', ...meta('gerald') }), code('resident_profile_forbidden'));
  await assert.rejects(world.addResident({ agentId: 'gerald', name: 'again', soul: '', orientation: '', operationKey: 'duplicate-resident' }), code('resident_exists'));
  await assert.rejects(world.addResident({ agentId: 'unknown', name: 'unknown', soul: '', operationKey: 'missing-orientation' }), code('invalid_orientation'));
  const broken = backing.stored(); broken.items.push({ id: 'bad', quantity: -1 }); backing.replace(broken);
  const opened = reopen(); await assert.rejects(opened.load(), code('invalid_world_state'));
  assert.deepEqual(backing.stored(), broken, 'bad state is never reset on load');
});

test('failed loan and return saves preserve exact custody/registry and are safely retried', async () => {
  const { world, backing, reopen } = await fixture();
  const loanInput = { kind: 'loan', to: p('gerald'), item: item('borrowed wrench', 2, false), operationKey: 'failure-loan', ...meta('fringe') };
  const initial = backing.stored();
  backing.failNext();
  await assert.rejects(world.exchange(loanInput), /save_failed/);
  assert.deepEqual(await world.read(), initial);
  const loan = await world.exchange(loanInput);
  const beforeReturn = backing.stored();
  const returnInput = { loanId: loan.entry.id, quantity: 1, operationKey: 'failure-return', ...meta('gerald') };
  backing.failNext();
  await assert.rejects(world.returnLoan(returnInput), /save_failed/);
  assert.deepEqual(await world.read(), beforeReturn);
  const returned = await world.returnLoan(returnInput);
  assert.equal(returned.loan.returnedQuantity, 1);
  const opened = reopen(); await opened.load();
  assert.equal((await opened.exchange(loanInput)).replayed, true);
  assert.equal((await opened.returnLoan(returnInput)).replayed, true);
  assert.equal((await opened.listInventory('gerald'))[0].quantity, 1);
  assert.equal((await opened.listRegistry()).entries.length, 2);
});

test('settings implementations cannot retain references that mutate published or returned state', async () => {
  let retained, persisted;
  const settings = {
    async get(_key, fallback = null) { return structuredClone(persisted || fallback); },
    async set(_key, value) { retained = value; persisted = structuredClone(value); return value; },
  };
  let id = 0;
  const options = { settings, clock: () => new Date('2026-11-02T12:00:00Z'), idFactory: kind => `${kind}-${++id}` };
  const world = createWorldStore(options);
  const created = await world.addResident({ agentId: 'gerald', name: 'Gerald', soul: '', orientation: '', operationKey: 'create' });
  retained.residents[0].name = 'external edit';
  created.resident.name = 'returned edit';
  assert.equal((await world.getResident('gerald')).name, 'Gerald');
  const opened = createWorldStore(options); await opened.load();
  retained.residents[0].name = 'later external edit';
  assert.equal((await opened.getResident('gerald')).name, 'Gerald');
  assert.equal((await world.getResident('gerald')).name, 'Gerald');
});

test('source-less and rollover interaction timestamps are rejected rather than invented or normalized', async () => {
  const { world } = await fixture();
  for (const when of ['2026-02-30T10:00:00Z', '2026-11-02T24:00:00Z', '2026-11-02', '2026-11-02T10:00:00', 'yesterday']) {
    await assert.rejects(world.recordInteraction({ participants: [p('gerald')], what: 'An explicit event', when, operationKey: `bad-time-${when}`, ...meta('gerald') }), code('invalid_time'));
  }
  assert.equal((await world.listInteractions()).entries.length, 0);
});

test('reopening fails closed on malformed borrowed ownership/loan accounting and can recover after load error', async () => {
  const { world, backing, reopen } = await fixture();
  const loan = await world.exchange({ kind: 'loan', to: p('gerald'), item: item('pliers', 1, false), operationKey: 'valid-loan', ...meta('fringe') });
  const valid = backing.stored();
  const variants = [
    state => { state.items[0].owner = p('gerald'); },
    state => { delete state.items[0].loanId; },
    state => { state.registry[0].returnedQuantity = 1; },
    state => { state.items[0].rootId = 'missing'; },
    state => { state.items.push({ ...clone(state.items[0]), id: 'ghost-copy' }); },
  ];
  for (const corrupt of variants) {
    const state = clone(valid); corrupt(state); backing.replace(state);
    const opened = reopen(); await assert.rejects(opened.load(), code('invalid_world_state'));
    backing.replace(valid);
    await opened.load();
    assert.equal((await opened.listInventory('gerald'))[0].id, loan.item.id);
  }
});


test('staged replacement rereads writes completed after its activation snapshot', async () => {
  let saved = null;
  const settings = {get: async () => structuredClone(saved), set: async (key, value) => {saved = structuredClone(value);}};
  const old = createWorldStore({settings});
  await old.addResident({agentId:'resident',name:'Resident',soul:'',orientation:'',operationKey:'resident'});
  const staged = createWorldStore({settings}); await staged.load();
  await old.writeNotebook({agentId:'resident',text:'Last old-host note',operationKey:'old-note'});
  await staged.writeNotebook({agentId:'resident',text:'First new-host note',operationKey:'new-note'});
  assert.deepEqual((await staged.listNotebook('resident')).map(note=>note.text).sort(), ['First new-host note','Last old-host note']);
});

test('world profile guard allows only operator or saved owner, including replay and metadata boundaries', async () => {
  const { world, reopen } = await fixture();
  await world.updateResident({ agentId: 'gerald', ownerAgentId: 'guardian', operationKey: 'assign' });
  const input = { agentId: 'gerald', soul: 'Explicit soul', operationKey: 'owner-soul', ...meta('guardian') };
  assert.equal((await world.updateResident(input)).resident.soul, 'Explicit soul');
  assert.equal((await world.updateResident(input)).replayed, true);
  for (const extra of [{ name: 'Rename' }, { ownerAgentId: 'guardian' }, { ownerAgentId: null }]) {
    await assert.rejects(world.updateResident({ ...input, ...extra, operationKey: 'forbidden' }), code('operator_required'));
  }
  await assert.rejects(world.updateResident({ ...input, ...meta('gerald'), operationKey: 'self' }), code('resident_profile_forbidden'));
  await world.updateResident({ agentId: 'gerald', ownerAgentId: null, operationKey: 'revoke' });
  await assert.rejects(world.updateResident(input), code('resident_profile_forbidden'));
  const reopened = reopen(); await reopened.load();
  await assert.rejects(reopened.updateResident(input), code('resident_profile_forbidden'));
  assert.equal((await reopened.getResident('gerald')).ownerAgentId, null);
});

test('operator inventory edits preserve provenance, validate fields, reject stale/foreign edits and replay across reopen', async () => {
  const {world,backing,reopen}=await fixture();
  const {item:original}=await add(world,'coin',2,false);
  const input={operationKey:'edit-coin',agentId:'gerald',itemId:original.id,expectedUpdatedAt:original.updatedAt,name:'Goblin Coin',description:'Shiny',quantity:3,consumable:false,actor:{kind:'operator'},source:{kind:'operator'}};
  backing.failNext('after');
  await assert.rejects(world.updateInventory(input),/ack_lost/);
  const restarted=reopen();
  const result=await restarted.updateInventory(input);
  assert.equal(result.replayed,true);
  assert.equal(result.item.name,'Goblin Coin'); assert.equal(result.item.quantity,3);
  for(const field of ['id','rootId','origin','owner','holder','annotations','createdAt']) assert.deepEqual(result.item[field],original[field]);
  assert.equal(result.item.history.at(-1).kind,'operator-edited');
  assert.equal(result.item.history.at(-1).before.name,'coin');
  assert.deepEqual(result.item.history.at(-1).actor,{kind:'operator'});
  assert.equal((await restarted.read()).registry.length,0);
  await assert.rejects(restarted.updateInventory({...input,operationKey:'stale'}),code('inventory_item_conflict'));
  await assert.rejects(restarted.updateInventory({...input,agentId:'moth'}),code('item_not_held'));
  for(const patch of [{name:''},{quantity:0},{quantity:1.5},{consumable:'false'},{owner:p('moth')}]) {
    await assert.rejects(restarted.updateInventory({...input,...patch,operationKey:'invalid',expectedUpdatedAt:result.item.updatedAt}),WorldError);
  }
  assert.equal((await restarted.listInventory('gerald'))[0].name,'Goblin Coin');
  const residentEdit = await restarted.updateInventory({ ...input, actor: p('gerald'), source: { kind: 'agent-tool', agentId: 'gerald' }, operationKey: 'resident-edit', expectedUpdatedAt: result.item.updatedAt, name: 'Resident-labeled coin' });
  assert.equal(residentEdit.item.history.at(-1).kind, 'agent-edited');
  assert.deepEqual(residentEdit.item.history.at(-1).actor, p('gerald'));
});

test('inventory edit token advances on same clock tick and borrowed quantities retain loan invariants', async () => {
  const {world,backing}=await fixture();
  const {item:owned}=await add(world,'borrowed tool',2,false);
  const {item:borrowed}=await world.exchange({operationKey:'loan-edit',kind:'loan',to:p('moth'),itemId:owned.id,quantity:2,...meta('gerald')});
  const sameClock=createWorldStore({settings:backing.settings,clock:()=>borrowed.updatedAt});
  const input={operationKey:'rename-loan',agentId:'moth',itemId:borrowed.id,name:'Borrowed tool',expectedUpdatedAt:borrowed.updatedAt};
  const edited=await sameClock.updateInventory(input);
  assert.notEqual(edited.item.updatedAt,borrowed.updatedAt);
  assert.equal(edited.item.loanId,borrowed.loanId);
  await assert.rejects(sameClock.updateInventory({...input,operationKey:'old-clock'}),code('inventory_item_conflict'));
  await assert.rejects(sameClock.updateInventory({...input,operationKey:'loan-count',quantity:1,expectedUpdatedAt:edited.item.updatedAt}),code('borrowed_quantity_fixed'));
  await sameClock.load();
  assert.equal((await sameClock.listInventory('moth'))[0].quantity,2);
});

test('operator removal is resident-scoped, conflict-safe, durable and does not rewrite gift history', async () => {
  const { world, reopen } = await fixture();
  const original = (await add(world, 'payment shrimp', 1, true)).item;
  const input = { agentId: 'gerald', itemId: original.id, expectedUpdatedAt: original.updatedAt, operationKey: 'remove-shrimp' };
  await assert.rejects(world.deleteInventory({ ...input, ...meta('moth') }), code('resident_scope_forbidden'));
  await assert.rejects(world.deleteInventory({ ...input, agentId: 'moth' }), code('item_not_held'));
  const edited = (await world.updateInventory({ agentId: 'gerald', itemId: original.id, expectedUpdatedAt: original.updatedAt, name: 'Relabeled shrimp', operationKey: 'edit-shrimp' })).item;
  await assert.rejects(world.deleteInventory(input), code('inventory_item_conflict'));
  const removed = (await world.deleteInventory({ ...input, expectedUpdatedAt: edited.updatedAt })).item;
  assert.equal(removed.quantity, 0); assert.deepEqual(removed.origin, original.origin);
  assert.deepEqual(removed.history.slice(0, -1), edited.history);
  assert.equal((await reopen().listInventory('gerald')).length, 0);
  assert.equal((await reopen().listInventory('gerald', { includeHistory: true }))[0].id, original.id);
  await assert.rejects(world.deleteInventory({ ...input, expectedUpdatedAt: removed.updatedAt, operationKey: 'another-delete' }), code('inventory_item_conflict'));
  await assert.rejects(world.deleteInventory({ ...input, itemId: 'missing' }), code('item_not_found'));
});

test('operator removal cannot corrupt active borrowed inventory or loan return accounting', async () => {
  const { world } = await fixture();
  const original = (await add(world, 'loaned gear', 1, false)).item;
  await world.exchange({ kind: 'loan', itemId: original.id, to: p('moth'), operationKey: 'loan-gear', ...meta('gerald') });
  const loaned = (await world.listInventory('moth'))[0];
  await assert.rejects(world.deleteInventory({ agentId: 'moth', itemId: loaned.id, expectedUpdatedAt: loaned.updatedAt, operationKey: 'remove-loan' }), code('borrowed_quantity_fixed'));
  assert.equal((await world.listInventory('moth'))[0].quantity, 1);
  assert.equal((await world.read()).registry.find(r => r.id === loaned.loanId).status, 'open');
});
