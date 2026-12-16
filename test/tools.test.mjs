import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorldStore, WorldError } from '../server/world.mjs';
import { registerMenagerieTools, MENAGERIE_TOOL_GUIDANCE } from '../server/tools.mjs';

const agent = agentId => ({ kind: 'agent', agentId });
const caller = (agentId = 'gerald', extra = {}) => ({ agentId, sessionId: `chat-${agentId}`, runId: `run-${agentId}`, ...extra });
const descriptor = (name = 'gear', quantity = 1, consumable = true) => ({ name, quantity, consumable });
const code = value => error => error instanceof WorldError && error.code === value;
async function fixture(options = {}) {
  let saved = null;
  let id = 0;
  let fail = false;
  let writes = 0;
  const settings = {
    async get(_key, fallback) { return saved === null ? fallback : structuredClone(saved); },
    async set(_key, value) { writes += 1; if (fail) { fail = false; throw new Error('save_failed'); } saved = JSON.parse(JSON.stringify(value)); return value; },
  };
  const world = createWorldStore({ settings, clock: () => '2026-11-02T12:00:00.000Z', idFactory: kind => `${kind}_${++id}` });
  await world.load();
  for (const agentId of ['gerald', 'moth']) await world.addResident({ agentId, name: agentId, soul: '', orientation: '', operationKey: `create-${agentId}` });
  const tools = new Map();
  const names = registerMenagerieTools({ tools: { register(value) { tools.set(value.name, value); } } }, { world, ...options });
  const invoke = (name, input, identity = caller()) => tools.get(`menagerie_${name}`).handler(input, identity);
  return { world, tools, names, invoke, failNext() { fail = true; }, get writes() { return writes; }, settings };
}
function closed(schema) {
  if (schema.type === 'object') assert.equal(schema.additionalProperties, false, 'every advertised object schema is closed');
  if (schema.properties) Object.values(schema.properties).forEach(closed);
  if (schema.items) closed(schema.items);
  for (const key of ['oneOf', 'anyOf', 'allOf']) if (schema[key]) schema[key].forEach(closed);
}

test('registers exactly eight mod-authorized explicit tools, closed schemas and personal tool guidance', async () => {
  const { tools, names } = await fixture();
  assert.deepEqual(names, ['menagerie_profile', 'menagerie_notebook', 'menagerie_inventory', 'menagerie_exchange', 'menagerie_registry', 'menagerie_interaction', 'menagerie_visit_log', 'menagerie_dream']);
  for (const definition of tools.values()) {
    assert.equal(definition.availability, 'mod-authorized');
    assert.equal(definition.inputSchema.type, 'object');
    assert.equal(typeof definition.handler, 'function');
    assert.ok(definition.description.length > 30);
    closed(definition.inputSchema);
    const json = JSON.stringify(definition.inputSchema);
    for (const key of ['actor', 'source', 'giver', 'sessionId', 'runId']) assert.equal(json.includes(`"${key}":`), false, `${key} must not be model-settable`);
    assert.deepEqual(JSON.parse(json), definition.inputSchema);
  }
  for (const guidance of ['full notebook', 'private feelings', 'screwdriver', 'Borrowed', 'operationKey', 'receive_operator', 'not A2A']) assert.ok(MENAGERIE_TOOL_GUIDANCE.includes(guidance));
});

test('shared guidance distinguishes delivered A2A dialogue and gestures from local closing narration', () => {
  assert.match(MENAGERIE_TOOL_GUIDANCE, /When interacting through A2A, include your dialogue and expressive actions in the message the other participant receives/);
  assert.match(MENAGERIE_TOOL_GUIDANCE, /Your final response in the operator's chat is not automatically sent to them/);
  assert.match(MENAGERIE_TOOL_GUIDANCE, /You may end an exchange naturally; do not narrate an additional reply as delivered unless you send it/);
});

test('shared tool instructions are generic rather than assuming specific residents or an operator persona', async () => {
  const { tools } = await fixture();
  assert.match(MENAGERIE_TOOL_GUIDANCE, /Ordinary food and drink, meals, and tossed snacks are conversational interactions by default/);
  for (const instructions of [MENAGERIE_TOOL_GUIDANCE, ...[...tools.values()].map(({ description, inputSchema }) => JSON.stringify({ description, inputSchema }))]) {
    assert.doesNotMatch(instructions, /\b(?:Gerald|Kerning|Goblin King)\b/i);
  }
});

test('inventory admission guidance skips routine food while preserving permanent secret stashes and deliberate stock', async () => {
  const { tools, invoke, settings } = await fixture();
  for (const rule of [
    'lasting belongings and deliberately tracked supplies',
    'do not add inventory, create exchange/registry records, or use stock merely to acknowledge eating',
    'Being offered as a gift is not by itself a reason to track a snack',
    'routine feeding needs no bookkeeping',
    'secret food stash in inventory as a permanent belonging (consumable:false)',
    'quantity represents the stash record, not the hidden food count',
    'do not invent its contents, remaining quantity, or hiding place',
    'not the item name',
  ]) assert.ok(MENAGERIE_TOOL_GUIDANCE.includes(rule), rule);
  for (const name of ['menagerie_inventory', 'menagerie_exchange']) {
    const tool = tools.get(name);
    assert.match(tool.description, /Ordinary.*(?:food|snacks)/);
    assert.match(tool.description, /stashes.*permanent/);
    assert.match(tool.inputSchema.properties.item.properties.consumable.description, /permanent belonging/);
  }
  const stash = await invoke('inventory', { operation: 'add', operationKey: 'private-stash',
    item: descriptor('Private shrimp stash (uncounted lot)', 1, false) });
  const snack = await invoke('inventory', { operation: 'use', operationKey: 'stash-snack', itemId: stash.item.id });
  assert.equal(snack.consumed, false);
  assert.equal(snack.item.quantity, 1);
  assert.deepEqual(snack.item.origin, stash.item.origin);
  const reopened = createWorldStore({ settings });
  await reopened.load();
  assert.equal((await reopened.listInventory('gerald')).find(item => item.id === stash.item.id).consumable, false);
  // Existing storage semantics remain unchanged; other deliberate supplies can still deplete.
  const supplies = await invoke('inventory', { operation: 'add', operationKey: 'supplies', item: descriptor('Counted project supplies', 2, true) });
  assert.equal((await invoke('inventory', { operation: 'use', operationKey: 'use-supply', itemId: supplies.item.id })).item.quantity, 1);
});

test('notebook read/write/update use trusted self only, preserve explicit blanks and personal perspective', async () => {
  const { world, invoke } = await fixture();
  const initial = await invoke('notebook', { operation: 'read' });
  assert.deepEqual(initial, { ok: true, entries: [] });
  const written = await invoke('notebook', { operation: 'write', operationKey: 'life-note', text: 'Fringe invited me to her workbench. I felt welcome.', aboutAgentIds: ['fringe'] });
  assert.equal(written.entry.agentId, 'gerald'); assert.equal(written.entry.text, 'Fringe invited me to her workbench. I felt welcome.');
  assert.deepEqual(written.entry.writtenBy, agent('gerald'));
  assert.deepEqual(written.entry.source, { kind: 'agent-tool', agentId: 'gerald', sessionId: 'chat-gerald', runId: 'run-gerald' });
  assert.ok(!Object.hasOwn(written.entry, 'title')); assert.ok(!Object.hasOwn(written.entry, 'tags'));
  const updated = await invoke('notebook', { operation: 'update', operationKey: 'note-update', entryId: written.entry.id, title: '', text: 'I built a lantern at the bench.' });
  assert.equal(updated.entry.id, written.entry.id); assert.equal(updated.entry.title, ''); assert.equal(updated.entry.revisions.length, 1);
  assert.equal((await invoke('notebook', { operation: 'read' })).entries.length, 1);
  assert.deepEqual(await world.listNotebook('moth'), []);
  await assert.rejects(invoke('notebook', { operation: 'read', agentId: 'moth' }), code('invalid_tool_input'));
  await assert.rejects(invoke('notebook', { operation: 'write', operationKey: 'fake-author', text: 'fake', actor: agent('moth') }), code('invalid_tool_input'));
  await assert.rejects(invoke('notebook', { operation: 'update', operationKey: 'other-note', entryId: written.entry.id, text: 'not mine' }, caller('moth')), code('notebook_entry_not_found'));
  await assert.rejects(invoke('notebook', { operation: 'read' }, caller('fringe')), code('resident_required'));
});

test('inventory list/add/use/craft/notes are resident-only and tools preserve nonconsumable stock', async () => {
  const { invoke } = await fixture();
  const tool = await invoke('inventory', { operation: 'add', operationKey: 'add-driver', item: descriptor('screwdriver', 1, false) });
  const stock = await invoke('inventory', { operation: 'add', operationKey: 'add-parts', item: descriptor('tinkering parts', 3), why: 'For the lantern' });
  const used = await invoke('inventory', { operation: 'use', operationKey: 'use-driver', itemId: tool.item.id });
  assert.equal(used.consumed, false); assert.equal(used.item.quantity, 1);
  const crafted = await invoke('inventory', { operation: 'craft', operationKey: 'build-lantern', inputs: [{ itemId: stock.item.id, quantity: 3 }], item: descriptor('lantern', 1, false), notes: 'My first light' });
  assert.equal(crafted.item.origin.kind, 'craft'); assert.equal(crafted.item.origin.notes, 'My first light');
  const noted = await invoke('inventory', { operation: 'notes', operationKey: 'lantern-meaning', itemId: crafted.item.id, text: 'I hope to share its light.' });
  assert.equal(noted.item.annotations[0].text, 'I hope to share its light.');
  const current = await invoke('inventory', { operation: 'list' });
  assert.deepEqual(current.items.map(item => item.name), ['screwdriver', 'lantern']);
  const history = await invoke('inventory', { operation: 'list', includeHistory: true });
  assert.equal(history.items.find(item => item.id === stock.item.id).quantity, 0);
  await assert.rejects(invoke('inventory', { operation: 'list' }, caller('fringe')), code('resident_required'));
  await assert.rejects(invoke('inventory', { operation: 'add', operationKey: 'nonresident-add', item: descriptor() }, caller('fringe')), code('resident_required'));
  await assert.rejects(invoke('inventory', { operation: 'use', operationKey: 'other-use', itemId: tool.item.id }, caller('moth')), code('item_not_held'));
});

test('ordinary and resident giver untracked gifts are rejected at schema; tracked gift derives trusted giver', async () => {
  const { world, invoke } = await fixture();
  const input = { operation: 'gift', operationKey: 'bench-token', to: agent('gerald'), item: descriptor('bench token', 1, false) };
  const before = await world.read();
  for (const identity of [caller('fringe'), caller('moth')]) await assert.rejects(invoke('exchange', input, identity), code('invalid_tool_input'));
  assert.deepEqual(await world.read(), before);
  const stock = await invoke('inventory', { operation: 'add', operationKey: 'moth-stock', item: descriptor('bench token', 1, false) }, caller('moth'));
  const transfer = { operation: 'gift', operationKey: 'bench-transfer', to: agent('gerald'), itemId: stock.item.id };
  const gift = await invoke('exchange', transfer, caller('moth'));
  assert.deepEqual(gift.entry.from, agent('moth'));
  assert.equal((await invoke('exchange', transfer, caller('moth', { runId: 'retry-run' }))).replayed, true);
  for (const field of ['from', 'giver', 'actor', 'agentId', 'source', 'caller']) {
    await assert.rejects(invoke('exchange', { ...transfer, operationKey: `fake-${field}`, [field]: agent('hatchet') }, caller('moth')), code('invalid_tool_input'));
  }
  await assert.rejects(invoke('exchange', transfer, {}), code('trusted_agent_caller_required'));
});

test('resident stock gifts remove holdings and preserve history, using only trusted owner scope', async () => {
  const { invoke } = await fixture();
  const stock = await invoke('inventory', { operation: 'add', operationKey: 'add-rivet', item: descriptor('rivet', 2), notes: 'From my first project' });
  const gift = await invoke('exchange', { operation: 'gift', operationKey: 'give-rivets', to: agent('fringe'), itemId: stock.item.id, quantity: 2, why: 'For our next project' });
  assert.equal(gift.item.id, stock.item.id);
  assert.equal((await invoke('inventory', { operation: 'list' })).items.length, 0);
  const history = await invoke('inventory', { operation: 'list', includeHistory: true });
  assert.equal(history.items[0].id, stock.item.id); assert.equal(history.items[0].origin.notes, 'From my first project');
  await assert.rejects(invoke('exchange', { operation: 'gift', operationKey: 'take-rivet', to: agent('moth'), itemId: stock.item.id }), code('item_not_held'));
});

test('gift/loan/return tools maintain borrowed custody and regular borrower can return without inventory', async () => {
  const { world, invoke } = await fixture();
  const input = { operation: 'loan', operationKey: 'driver-loan', to: agent('gerald'), item: descriptor('Fringe screwdriver', 1, false), why: 'Try the workbench' };
  const loan = await invoke('exchange', input, caller('fringe'));
  assert.equal(loan.item.owner.agentId, 'fringe'); assert.equal(loan.item.holder.agentId, 'gerald');
  await assert.rejects(invoke('exchange', { operation: 'gift', operationKey: 'bad-regift', to: agent('moth'), itemId: loan.item.id }), code('borrowed_property'));
  const used = await invoke('inventory', { operation: 'use', operationKey: 'use-borrowed', itemId: loan.item.id });
  assert.equal(used.consumed, false); assert.equal(used.item.quantity, 1);
  const returned = await invoke('exchange', { operation: 'return', operationKey: 'return-driver', loanId: loan.entry.id });
  assert.equal(returned.loan.status, 'returned'); assert.equal(returned.item.id, loan.item.id);
  assert.equal((await invoke('exchange', input, caller('fringe'))).replayed, true);
  assert.equal((await invoke('inventory', { operation: 'list' })).items.length, 0, 'repeat loan after return cannot regrant stock');
  assert.equal((await invoke('exchange', { operation: 'return', operationKey: 'return-driver', loanId: loan.entry.id })).replayed, true);
  const ordinaryLoan = await invoke('exchange', { operation: 'loan', operationKey: 'ordinary-loan', to: agent('hatchet'), item: descriptor('ruler', 1, false) }, caller('fringe'));
  await assert.rejects(invoke('exchange', { operation: 'return', operationKey: 'not-borrower', loanId: ordinaryLoan.entry.id }), code('borrower_required'));
  await invoke('exchange', { operation: 'return', operationKey: 'ordinary-return', loanId: ordinaryLoan.entry.id }, caller('hatchet'));
  assert.equal((await world.listRegistry()).entries.length, 4);
});

test('incoming operator gift/loan must contain supplied statement and actual caller source, derives receiver', async () => {
  const { invoke } = await fixture();
  const gift = await invoke('exchange', { operation: 'receive_operator', kind: 'gift', operationKey: 'king-gift', item: descriptor('crown button', 1, false), operatorStatement: 'This crown button is yours, Gerald.' });
  assert.deepEqual(gift.entry.from, { kind: 'operator' }); assert.deepEqual(gift.entry.to, agent('gerald'));
  assert.equal(gift.entry.source.sessionId, 'chat-gerald'); assert.equal(gift.entry.operatorStatement, 'This crown button is yours, Gerald.');
  await assert.rejects(invoke('exchange', { operation: 'receive_operator', kind: 'gift', operationKey: 'fake-receiver', to: agent('moth'), item: descriptor(), operatorStatement: 'For Moth.' }), code('invalid_tool_input'));
  await assert.rejects(invoke('exchange', { operation: 'receive_operator', kind: 'gift', operationKey: 'no-chat', item: descriptor(), operatorStatement: 'For you.' }, { agentId: 'gerald' }), code('interaction_source_required'));
  const loan = await invoke('exchange', { operation: 'receive_operator', kind: 'loan', operationKey: 'king-loan', item: descriptor('King ruler', 1, false), operatorStatement: 'You can borrow this ruler.' }, caller('hatchet'));
  assert.equal(loan.item.owner.kind, 'operator'); assert.equal(loan.item.holder.agentId, 'hatchet');
  const returned = await invoke('exchange', { operation: 'return', operationKey: 'king-return', loanId: loan.entry.id }, caller('hatchet'));
  assert.equal(returned.loan.status, 'returned'); assert.equal(returned.item.holder.kind, 'operator');
});

test('shared interactions enforce participant/source trust, allow participant update, and list for all', async () => {
  const { invoke } = await fixture();
  const first = await invoke('interaction', { operation: 'record', operationKey: 'bench-chat', participants: [agent('gerald'), agent('fringe')], what: 'Fringe offered me a spot at her workbench.', projectRefs: ['lantern'] });
  assert.equal(first.entry.source.runId, 'run-gerald'); assert.equal(first.entry.reportedBy.agentId, 'gerald');
  assert.ok(!Object.hasOwn(first.entry, 'when'));
  const updated = await invoke('interaction', { operation: 'update', operationKey: 'clarify-bench', interactionId: first.entry.id, notes: 'I said he could use the tools with me.' }, caller('fringe'));
  assert.equal(updated.entry.id, first.entry.id); assert.equal(updated.entry.lastEditedBy.agentId, 'fringe');
  const listed = await invoke('interaction', { operation: 'list', agentId: 'gerald' }, caller('hatchet'));
  assert.equal(listed.entries.length, 1); assert.equal(listed.entries[0].id, first.entry.id);
  await assert.rejects(invoke('interaction', { operation: 'update', operationKey: 'outsider', interactionId: first.entry.id, what: 'I was there' }, caller('hatchet')), code('participant_required'));
  await assert.rejects(invoke('interaction', { operation: 'record', operationKey: 'fake-participants', participants: [agent('fringe'), agent('hatchet')], what: 'They talked.' }), code('participant_required'));
  await assert.rejects(invoke('interaction', { operation: 'record', operationKey: 'missing-source', participants: [agent('gerald')], what: 'Something.' }, { agentId: 'gerald' }), code('interaction_source_required'));
  await assert.rejects(invoke('interaction', { operation: 'record', operationKey: 'model-source', participants: [agent('gerald')], what: 'Something.', source: { kind: 'a2a', sessionId: 'invented' } }), code('invalid_tool_input'));
  await assert.rejects(invoke('interaction', { operation: 'update', operationKey: 'swap-participants', interactionId: first.entry.id, participants: [agent('hatchet')] }), code('invalid_tool_input'));
});

test('dream read/write save explicit personal reflection without model or background work', async () => {
  const { invoke } = await fixture();
  const result = await invoke('dream', { operation: 'write', operationKey: 'dream-note', title: 'A small light', text: 'I want to try making another lantern with Fringe.' });
  assert.equal(result.entry.agentId, 'gerald'); assert.equal(result.entry.source.runId, 'run-gerald');
  const read = await invoke('dream', { operation: 'read', date: '2026-11-02' });
  assert.equal(read.entries.length, 1); assert.equal(read.entries[0].id, result.entry.id);
  assert.equal((await invoke('dream', { operation: 'read' }, caller('moth'))).entries.length, 0);
  await assert.rejects(invoke('dream', { operation: 'read', agentId: 'moth' }), code('invalid_tool_input'));
  await assert.rejects(invoke('dream', { operation: 'write', operationKey: 'ordinary-dream', text: 'Not a resident.' }, caller('fringe')), code('resident_required'));
});

test('strict operation schemas reject invalid/extra fields and unsafe quantities before side effects', async () => {
  const f = await fixture();
  const { invoke, world } = f;
  const before = await world.read();
  const bad = [
    ['notebook', {}],
    ['notebook', { operation: 'write', operationKey: 'missing-text' }],
    ['notebook', { operation: 'update', operationKey: 'empty-update', entryId: 'x' }],
    ['inventory', { operation: 'add', operationKey: 'missing-consumable', item: { name: 'x', quantity: 1 } }],
    ['inventory', { operation: 'use', operationKey: 'zero', itemId: 'x', quantity: 0 }],
    ['inventory', { operation: 'use', operationKey: 'negative', itemId: 'x', quantity: -1 }],
    ['inventory', { operation: 'use', operationKey: 'fraction', itemId: 'x', quantity: 1.1 }],
    ['inventory', { operation: 'use', operationKey: 'unsafe', itemId: 'x', quantity: Number.MAX_SAFE_INTEGER + 1 }],
    ['inventory', { operation: 'use', operationKey: 'coerce', itemId: 'x', quantity: '1' }],
    ['inventory', { operation: 'craft', operationKey: 'no-inputs', inputs: [], item: descriptor() }],
    ['exchange', { operation: 'gift', operationKey: 'ambiguous-item', to: agent('moth'), itemId: 'x', item: descriptor() }],
    ['exchange', { operation: 'gift', operationKey: 'missing-item', to: agent('moth') }],
    ['exchange', { operation: 'gift', operationKey: 'ambiguous-quantity', to: agent('moth'), item: descriptor(), quantity: 2 }],
    ['exchange', { operation: 'receive_operator', kind: 'gift', operationKey: 'missing-statement', item: descriptor() }],
    ['exchange', { operation: 'return', operationKey: 'unknown-return-field', loanId: 'x', item: descriptor() }],
    ['registry', { operation: 'query', limit: 201 }],
    ['registry', { operation: 'query', date: 'tomorrow' }],
    ['interaction', { operation: 'record', operationKey: 'no-participants', participants: [], what: 'x' }],
    ['interaction', { operation: 'update', operationKey: 'empty-update', interactionId: 'x' }],
    ['dream', { operation: 'extract', operationKey: 'hidden-inference' }],
  ];
  for (const [name, input] of bad) await assert.rejects(invoke(name, input), code('invalid_tool_input'), `${name}: ${JSON.stringify(input)}`);
  assert.deepEqual(await world.read(), before);
});

test('failed tool persistence leaves no published holdings and retry succeeds exactly once', async () => {
  const f = await fixture();
  const stock = await f.invoke('inventory', { operation: 'add', operationKey: 'bead-stock', item: descriptor('bead', 1, false) });
  const input = { operation: 'gift', operationKey: 'save-fails', to: agent('moth'), itemId: stock.item.id };
  f.failNext();
  await assert.rejects(f.invoke('exchange', input, caller('gerald')), /save_failed/);
  assert.equal((await f.world.listInventory('moth')).length, 0); assert.equal((await f.world.listRegistry()).entries.length, 0);
  assert.equal((await f.invoke('exchange', input, caller('gerald'))).replayed, false);
  assert.equal((await f.invoke('exchange', input, caller('gerald'))).replayed, true);
  assert.equal((await f.world.listInventory('moth')).length, 1);
});

test('optional isResident narrows self-service but never grants access or tracked gifts', async () => {
  const { invoke } = await fixture({ isResident: async id => id === 'moth' || id === 'fringe' });
  await assert.rejects(invoke('inventory', { operation: 'list' }), code('resident_required'));
  await assert.rejects(invoke('inventory', { operation: 'list' }, caller('fringe')), code('resident_required'));
  assert.deepEqual((await invoke('inventory', { operation: 'list' }, caller('moth'))).items, []);
  const stock = await invoke('inventory', { operation: 'add', operationKey: 'moth-gift', item: descriptor() }, caller('moth'));
  const gift = await invoke('exchange', { operation: 'gift', operationKey: 'not-gated', to: agent('gerald'), itemId: stock.item.id }, caller('moth'));
  assert.equal(gift.entry.to.agentId, 'gerald');
});

test('historical acquisition reports preserve stock and attribute gift separately', async () => {
  const f = await fixture();
  const added = await f.invoke('inventory', { operation: 'add', operationKey: 'stock', item: descriptor('clock', 2, false) });
  const itemId = added.item.id;
  const report = { operation: 'record_acquisition', operationKey: 'history', itemId, kind: 'gift', from: agent('moth'), what: 'a clock', where: 'workshop', when: '2025-01-02T03:04:05Z', why: 'friendship' };
  const result = await f.invoke('inventory', report);
  assert.equal(result.item.quantity, 2); assert.deepEqual(result.item.owner, agent('gerald'));
  assert.deepEqual(result.entry.from, agent('moth')); assert.deepEqual(result.entry.recordedBy, agent('gerald'));
  assert.equal(result.entry.where, 'workshop'); assert.equal(result.entry.when, '2025-01-02T03:04:05.000Z');
  assert.equal((await f.invoke('inventory', report)).replayed, true);
  await assert.rejects(f.invoke('inventory', { ...report, where: 'elsewhere' }), code('operation_key_conflict'));
  await assert.rejects(f.invoke('inventory', { ...report, operationKey: 'foreign' }, caller('moth')), code('item_not_held'));
  const reopened = createWorldStore({ settings: f.settings });
  assert.equal((await reopened.listRegistry()).entries.length, 1);
  const unknown = await f.invoke('inventory', { operation: 'record_acquisition', operationKey: 'other', itemId, kind: 'acquisition' });
  assert.equal(unknown.entry, undefined); assert.equal((await f.world.listRegistry()).entries.length, 1);
  assert.equal((await f.world.listInventory('gerald'))[0].quantity, 2);
});

test('historical reports survive uncertain saves and omit unknown gift giver', async () => {
  const f = await fixture();
  const { item } = await f.invoke('inventory', { operation: 'add', operationKey: 'stock', item: descriptor() });
  const report = { operation: 'record_acquisition', operationKey: 'report', itemId: item.id, kind: 'gift' };
  f.failNext(); await assert.rejects(f.invoke('inventory', report), /save_failed/);
  assert.equal((await f.world.listRegistry()).entries.length, 0);
  const saved = await f.invoke('inventory', report);
  assert.equal(Object.hasOwn(saved.entry, 'from'), false);
  assert.equal((await f.invoke('inventory', report)).replayed, true);
  assert.equal((await f.world.listRegistry()).entries.length, 1);
});

test('untracked accepted gift uses recipient add and acquisition provenance without donor stock, with durable retries', async () => {
  const f = await fixture();
  const recipient = caller('moth');
  const add = { operation: 'add', operationKey: 'accepted-keepsake-add',
    item: descriptor('Tiny carved token', 1, false), why: 'A welcome gift' };
  const { item } = await f.invoke('inventory', add, recipient);
  const report = { operation: 'record_acquisition', operationKey: 'accepted-keepsake-provenance',
    itemId: item.id, kind: 'gift', from: agent('gerald'), why: 'A welcome gift',
    notes: 'Offered by the giver and accepted in this conversation.' };
  // Simulate a failed provenance save after the holding was already saved.
  f.failNext(); await assert.rejects(f.invoke('inventory', report, recipient), /save_failed/);
  assert.equal((await f.world.listInventory('moth')).length, 1);
  const saved = await f.invoke('inventory', report, recipient);
  assert.deepEqual(saved.entry.from, agent('gerald'));
  assert.deepEqual(saved.entry.to, agent('moth'));
  assert.deepEqual(saved.entry.recordedBy, agent('moth'));
  assert.equal(saved.item.quantity, 1);
  assert.equal(saved.item.consumable, false);
  for (const key of ['where', 'when', 'occasion']) assert.equal(Object.hasOwn(saved.entry, key), false);
  assert.deepEqual(await f.world.listInventory('gerald'), []);
  const reopened = createWorldStore({ settings: f.settings });
  const tools = new Map();
  registerMenagerieTools({ tools: { register(tool) { tools.set(tool.name, tool); } } }, { world: reopened });
  const invoke = input => tools.get('menagerie_inventory').handler(input, recipient);
  assert.equal((await invoke(add)).replayed, true);
  assert.equal((await invoke(report)).replayed, true);
  assert.equal((await reopened.listInventory('moth')).length, 1);
  assert.equal((await reopened.listRegistry()).entries.length, 1);
  assert.deepEqual(await reopened.listInventory('gerald'), []);
});

test('tool and operation descriptions align untracked receipts with tracked transfers and operator-only receipts', async () => {
  const { tools } = await fixture();
  for (const name of ['menagerie_inventory', 'menagerie_exchange']) {
    const description = tools.get(name).description;
    assert.match(description, /add then record_acquisition/);
    assert.match(description, /existing itemId/);
  }
  const branches = tools.get('menagerie_inventory').inputSchema.oneOf;
  assert.match(branches.find(s => s.properties.operation.const === 'add').description, /no donor stock prerequisite/);
  assert.match(branches.find(s => s.properties.operation.const === 'record_acquisition').description, /immediately after add/);
  assert.match(tools.get('menagerie_exchange').description, /not receive_operator/);
  assert.match(tools.get('menagerie_exchange').description, /never use it to impersonate another agent/);
  const gift = tools.get('menagerie_exchange').inputSchema.oneOf.find(s => s.properties.operation.const === 'gift');
  assert.ok(gift.required.includes('itemId'));
  assert.equal(Object.hasOwn(gift.properties, 'item'), false);
  assert.ok(tools.get('menagerie_exchange').inputSchema.oneOf.find(s => s.properties.operation.const === 'loan').properties.item);
});

test('emitted tool descriptions retain visit journals and immersive gift recording', async () => {
  const { tools } = await fixture();
  const journal = tools.get('menagerie_visit_log').description;
  assert.match(journal, /automatic invitations and operator-requested\/manual visits/);
  assert.match(journal, /retrieve recent visits before visiting.*after actual contact record one factual recap/);
  assert.match(journal, /genuinely unfinished thread/);
  assert.match(journal, /Do not log an invitation, failed contact or imagined response/);
  assert.match(journal, /same stable operationKey and input on retry/);
  for (const { description } of tools.values()) {
    assert.doesNotMatch(description, /keep.*(?:brief|concise)/i);
  }
  assert.match(tools.get('menagerie_exchange').description, /receive_operator in the same turn/);
  assert.match(tools.get('menagerie_exchange').description, /Use tool receipts for claims about saved changes/);
});

test('notebook registered handlers preserve code-point boundaries through durable restart and replay', async t => {
  const { mkdtemp, readFile, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'men-notebook-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'world.json');
  let writes = 0;
  const settings = {
    async get(_key, fallback) { try { return JSON.parse(await readFile(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return fallback; throw error; } },
    async set(_key, value) { await writeFile(file, JSON.stringify(value)); writes++; },
  };
  const boot = async () => {
    const world = createWorldStore({ settings }); await world.load();
    const tools = new Map();
    registerMenagerieTools({ tools: { register(tool) { tools.set(tool.name, tool); } } }, { world });
    return { world, invoke: (input, identity = caller()) => tools.get('menagerie_notebook').handler(input, identity), tools };
  };
  let h = await boot();
  await h.world.addResident({ agentId: 'gerald', name: 'Gerald', soul: '', orientation: '', operationKey: 'resident' });
  for (const glyph of ['😀', 'a']) for (const length of [4001, 7999, 8000]) {
    const text = glyph.repeat(length);
    const input = { operation: 'write', operationKey: `${glyph}-${length}`, text };
    const result = await h.invoke(input);
    assert.equal(result.entry.text, text);
    const update = { operation: 'update', operationKey: `update-${input.operationKey}`, entryId: result.entry.id, text: text.slice(0, -glyph.length) + (glyph === 'a' ? 'b' : '🦉') };
    const updated = await h.invoke(update);
    h = await boot();
    assert.equal((await h.invoke({ operation: 'read' })).entries.find(e => e.id === result.entry.id).text, update.text);
    assert.equal(JSON.parse(await readFile(file, 'utf8')).notebook.find(e => e.id === result.entry.id).text, update.text);
    const before = writes;
    assert.deepEqual(await h.invoke(input), { ...result, replayed: true });
    assert.deepEqual(await h.invoke(update), { ...updated, replayed: true });
    assert.equal(writes, before);
    const unchanged = await readFile(file, 'utf8');
    for (const invalid of [glyph.repeat(8001), '', ' \n ']) {
      for (const operation of ['write', 'update']) {
        const bad = { operation, operationKey: `bad-${operation}`, text: invalid, ...(operation === 'update' ? { entryId: result.entry.id } : {}) };
        await assert.rejects(h.invoke(bad), WorldError);
        await assert.rejects(operation === 'write'
          ? h.world.writeNotebook({ ...bad, agentId: 'gerald', actor: agent('gerald') })
          : h.world.updateNotebook({ ...bad, agentId: 'gerald', actor: agent('gerald') }), WorldError);
      }
    }
    await assert.rejects(h.invoke({ ...update, text: 'changed' }), WorldError);
    await assert.rejects(h.invoke(update, null), code('trusted_agent_caller_required'));
    await assert.rejects(h.invoke(update, caller('outsider')), code('resident_required'));
    await assert.rejects(h.invoke({ ...input, operationKey: 'title', title: '😀'.repeat(201) }), code('invalid_tool_input'));
    assert.equal(writes, before);
    assert.equal(await readFile(file, 'utf8'), unchanged);
  }
  const before = writes;
  await assert.rejects(h.tools.get('menagerie_dream').handler({ operation: 'write', operationKey: 'dream', text: '😀'.repeat(20001) }, caller()), code('invalid_tool_input'));
  assert.equal(writes, before);
  const title = '😀'.repeat(200), tag = '🦉'.repeat(64), body = '😀'.repeat(20000);
  await h.invoke({ operation: 'write', operationKey: 'unicode-title', title, tags: [tag], text: 'note' });
  await h.tools.get('menagerie_dream').handler({ operation: 'write', operationKey: 'dream', title, text: body }, caller());
  const item = { name: '😀'.repeat(256), description: '🦉'.repeat(4000), quantity: 1, consumable: false };
  await h.tools.get('menagerie_inventory').handler({ operation: 'add', operationKey: 'unicode-item', item }, caller());
  h = await boot();
  const saved = await h.world.read();
  assert.equal(saved.notebook.at(-1).title, title);
  assert.deepEqual(saved.notebook.at(-1).tags, [tag]);
  assert.equal(saved.dreams.at(-1).text, body);
  assert.equal(saved.items.at(-1).name, item.name);
  assert.equal(saved.items.at(-1).description, item.description);
  const exact = ' \n😀e\u0301\r\n🦉 ' ;
  const literal = await h.invoke({ operation: 'write', operationKey: 'literal', text: exact });
  h = await boot();
  assert.equal((await h.invoke({ operation: 'read' })).entries.find(e => e.id === literal.entry.id).text, exact);
  // Durable validation also rejects oversized stored bodies rather than truncating.
  const state = JSON.parse(await readFile(file, 'utf8'));
  state.notebook[0].text = '😀'.repeat(8001);
  await writeFile(file, JSON.stringify(state));
  await assert.rejects(boot(), /invalid_world_state/);
});
