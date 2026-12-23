import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoomPrompts, ROOM_PROMPTS_SETTING_KEY, MENAGERIE_ROOM_GUIDANCE } from '../server/rooms.mjs';
import { MENAGERIE_VISIT_GUIDANCE } from '../server/roleplay.mjs';

function fixture() {
  const data = new Map(), requests = [], turns = new Map(), logs = [];
  let directory = [{ id: 'parent', name: 'Parent', enabled: true }, { id: 'other', name: 'Other', enabled: true }];
  let assignments = [{ agentId: 'child', ownerAgentId: 'parent' }], uncertain = false, failSave = false;
  const context = {
    settings: { async get(k, fallback) { return structuredClone(data.get(k) ?? fallback); }, async set(k, v) {
      data.set(k, structuredClone(v));
      if (failSave && v.owners.some(r => r.turnId)) { failSave = false; throw Error('lost save ack'); }
    } },
    agents: { sessions: { async create({ agentId }) { return { agentId, sessionId: `session:${agentId}` }; } }, turns: {
      async submit(input) {
        requests.push(structuredClone(input));
        const key = input.idempotencyKey;
        const previous = turns.get(key);
        if (previous && previous.agentId !== input.agentId) throw Error('mod_external_turn_idempotency_conflict');
        if (previous) assert.deepEqual(previous.input, input);
        else turns.set(key, { input: structuredClone(input), id: `turn-${turns.size}`, agentId: input.agentId, status: 'queued' });
        if (uncertain) { uncertain = false; throw Error('lost turn ack'); }
        return { turn: structuredClone(turns.get(key)) };
      },
      async read(id) { return structuredClone([...turns.values()].find(t => t.id === id)); },
    } },
    logger: { error(...args) { logs.push(args); } },
  };
  const create = () => createRoomPrompts(context, { residents: async () => structuredClone(assignments), ownerAgents: async () => structuredClone(directory) });
  return { context, data, requests, turns, logs, create, setDirectory(value) { directory = value; }, setAssignments(a) { assignments = a; }, loseAck() { uncertain = true; }, loseSaveAck() { failSave = true; } };
}

test('existing assignment receives setup without reassignment; startup and queued/completed turns never repeat', async () => {
  const f = fixture(); await f.create()();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].agentId, 'parent');
  assert.match(f.requests[0].message, /"Parent"/);
  assert.match(f.requests[0].message, /assigned resident agent IDs: \["child"\]/);
  assert.match(f.requests[0].message, /setup only, not a visit/);
  assert.ok(f.requests[0].message.includes(MENAGERIE_ROOM_GUIDANCE));
  assert.ok(MENAGERIE_VISIT_GUIDANCE.includes(MENAGERIE_ROOM_GUIDANCE));
  await f.create()(); assert.equal(f.requests.length, 1);
  [...f.turns.values()][0].status = 'succeeded';
  await f.create()(); await f.create()(); assert.equal(f.requests.length, 1);
});

test('changed assignments prompt same owner with full roster while previous setup queued; new owner gets setup', async () => {
  const f = fixture(); await f.create()();
  f.setAssignments([{ agentId: 'child', ownerAgentId: 'parent' }, { agentId: 'sibling', ownerAgentId: 'parent' }]);
  await f.create()();
  assert.equal(f.requests.length, 2); assert.match(f.requests[1].message, /\["child","sibling"\]/);
  assert.notEqual(f.requests[0].idempotencyKey, f.requests[1].idempotencyKey);
  f.setAssignments([{ agentId: 'child', ownerAgentId: 'other' }]); await f.create()();
  assert.equal(f.requests.at(-1).agentId, 'other');
  assert.equal(f.data.get(ROOM_PROMPTS_SETTING_KEY).owners.find(r => r.agentId === 'parent').done, true);
});

test('lost submit acknowledgement freezes exact input across restart and changed assignment, then catches up', async () => {
  const f = fixture(); f.loseAck(); await f.create()();
  f.setAssignments([{ agentId: 'child', ownerAgentId: 'parent' }, { agentId: 'sibling', ownerAgentId: 'parent' }]);
  await f.create()();
  assert.deepEqual(f.requests[0], f.requests[1]);
  assert.equal(f.turns.size, 2); assert.match(f.requests[2].message, /sibling/);
  await f.create()(); assert.equal(f.requests.length, 3);
});

test('lost receipt save acknowledgement does not duplicate; terminal failure gets new retry key', async () => {
  const f = fixture(); f.loseSaveAck(); await f.create()(); await f.create()();
  assert.equal(f.requests.length, 1);
  [...f.turns.values()][0].status = 'interrupted'; await f.create()();
  assert.equal(f.requests.length, 2);
  assert.notEqual(f.requests[0].idempotencyKey, f.requests[1].idempotencyKey);
  assert.equal(f.requests[0].message, f.requests[1].message);
});

test('unassignment followed by reassignment issues a fresh setup, without room removal or private history migration', async () => {
  const f = fixture(); await f.create()(); f.setAssignments([]); await f.create()();
  assert.equal(f.requests.length, 1);
  f.setAssignments([{ agentId: 'child', ownerAgentId: 'parent' }]); await f.create()();
  assert.equal(f.requests.length, 2);
  assert.notEqual(f.requests[0].idempotencyKey, f.requests[1].idempotencyKey);
  assert.match(f.requests[1].message, /preserve existing members/);
  assert.match(f.requests[1].message, /do not copy or migrate private history/);
});

// Prompt-contract evidence only: these fixtures do not execute room tools or
// establish actual authorized room reuse.
function assertIdentityGuidance(message) {
  assert.match(message, /Room titles are labels, not unique identity/);
  assert.match(message, /canonical agent ID and current saved assignment roster/);
  assert.match(message, /available room history and membership/);
  assert.match(message, /membership alone is not proof of purpose/);
  assert.match(message, /Never select a room solely by matching its title/);
  assert.match(message, /stop and report the ambiguity rather than guessing or creating a duplicate/);
  assert.match(message, /only when you have established that the assignment room is absent/);
  assert.match(message, /preserve existing members/);
}

test('duplicate display names retain distinct canonical dispatch and identity-aware discovery guidance', async () => {
  const f = fixture();
  f.setDirectory(['parent', 'other'].map(id => ({ id, name: 'Same', enabled: true })));
  f.setAssignments([{ agentId: 'child', ownerAgentId: 'parent' }, { agentId: 'sibling', ownerAgentId: 'other' }]);
  await f.create()();
  assert.equal(f.requests.length, 2);
  for (const [index, id] of ['parent', 'other'].entries()) {
    const request = f.requests[index];
    assert.equal(request.agentId, id);
    assert.equal(request.sessionId, `session:${id}`);
    assert.ok(request.message.includes(`your agent ID is "${id}"`));
    assert.ok(request.message.includes(`assigned resident agent IDs: ["${index ? 'sibling' : 'child'}"]`));
    assertIdentityGuidance(request.message);
  }
});

test('rename retains canonical dispatch and directs discovery to established prior-name rooms', async () => {
  const f = fixture(); await f.create()();
  const original = structuredClone(f.requests[0]);
  f.setDirectory([{ id: 'parent', name: 'Renamed', enabled: true }]);
  await f.create()();
  assert.equal(f.requests.length, 2);
  const renamed = f.requests[1];
  assert.equal(renamed.agentId, original.agentId);
  assert.equal(renamed.sessionId, original.sessionId);
  assert.notEqual(renamed.idempotencyKey, original.idempotencyKey);
  assert.match(renamed.message, /agent name is "Renamed"/);
  assert.match(renamed.message, /including a room named for your prior agent name/);
  assertIdentityGuidance(renamed.message);
  assert.deepEqual(f.requests[0], original);
  await f.create()(); assert.equal(f.requests.length, 2);
});

test('simultaneous first assignments use distinct Mod-wide keys', async () => {
  const f = fixture();
  f.setAssignments([{ agentId: 'child', ownerAgentId: 'parent' }, { agentId: 'second', ownerAgentId: 'other' }]);
  await f.create()(); await f.create()();
  assert.equal(f.turns.size, 2);
  assert.equal(f.requests.length, 2);
  assert.equal(f.logs.length, 0);
});

test('upgrade replays lost legacy acknowledgment and recovers a blocked owner without duplicating either', async () => {
  const f = fixture();
  f.setAssignments([{ agentId: 'child', ownerAgentId: 'parent' }, { agentId: 'second', ownerAgentId: 'other' }]);
  await f.create()();
  const state = f.data.get(ROOM_PROMPTS_SETTING_KEY);
  for (const r of state.owners) { delete r.keyVersion; r.turnId = null; }
  f.turns.clear();
  const legacy = 'menagerie-room-setup:v1:1:0';
  await f.context.agents.turns.submit({ ...f.requests[0], idempotencyKey: legacy });
  await f.create()(); await f.create()();
  assert.equal(f.logs.length, 0);
  assert.deepEqual([...f.turns.keys()], [legacy, 'menagerie-room-setup:v2:other:1:0']);
  assert.deepEqual(f.data.get(ROOM_PROMPTS_SETTING_KEY).owners.map(r => r.turnId), ['turn-0','turn-1']);
});
