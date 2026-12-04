import test from 'node:test';
import assert from 'node:assert/strict';
import { currentSharedContext } from './prompt-assertions.mjs';
import { backendRoot, targetRoot, nativeBackendAvailability, createAcceptanceHost } from '../scripts/acceptance-host.mjs';

const available = await nativeBackendAvailability();
const skip = !available.available ? available.reason : !process.env.BURROW_POSTGRES_TEST_URL
  ? `Requires guarded disposable PostgreSQL: from ${backendRoot}, BURROW_TEST_DISPOSABLE_POSTGRES=1 npm run test:files -- ${targetRoot}/test/companion-context.integration.test.mjs` : false;
const owner = 'companion-owner', other = 'companion-other', resident = 'companion-raccoon';

test('full resident directory reaches ordinary turns, follows reassignment and disappears when mod disabled', { skip, timeout: 120000 }, async t => {
  const h = await createAcceptanceHost();
  t.after(() => h.close());
  t.diagnostic(`Disposable child/PostgreSQL evidence: ${h.evidenceDir}; model is loopback mock`);
  const api = async (path, body, method = 'PUT') => {
    const result = await h.api(path, { method, body });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body;
  };
  for (const id of [owner, other]) {
    await h.stores.agents.create({ id, name: id });
    await h.stores.models.saveModelSelection({ agentId: id, connectionId: h.connection.id, model: 'menagerie-mock' });
  }
  await api('/residents', { id: resident, name: 'Ratchet fixture', ownerAgentId: owner,
    soul: 'PRIVATE_COMPANION_SOUL', orientation: 'PRIVATE_COMPANION_ORIENTATION',
    modelConnectionId: h.connection.id, model: 'menagerie-mock' }, 'POST');
  await api('/residents', { id: 'companion-independent', name: 'Independent fixture',
    soul: 'PRIVATE_COMPANION_SECOND', orientation: '',
    modelConnectionId: h.connection.id, model: 'menagerie-mock' }, 'POST');
  const run = async (id, marker) => {
    h.plan(marker, { calls: [], answer: marker });
    const result = await h.run(id, marker);
    assert.equal(result.ok, true, JSON.stringify(result));
    return currentSharedContext(h.requestsFor(marker)[0].body);
  };
  const before = await h.world();
  for (const id of [owner, other]) {
    const ordinary = await run(id, `COMPANION_ORDINARY_${id}`);
    assert.match(ordinary, /Ratchet fixture/);
    assert.match(ordinary, /Independent fixture/);
    assert.ok(ordinary.includes('\"assignedTo\":\"Independent\"'));
    assert.match(ordinary, /Mod-supplied shared context, not an operator message/);
    assert.doesNotMatch(ordinary, /PRIVATE_COMPANION_|## Roleplay|menagerie-visit/);
  }
  const prompt = await run(resident, 'COMPANION_ASSIGNED');
  assert.match(prompt, /Menagerie residents/);
  assert.ok(prompt.includes(JSON.stringify({ agentId: resident, name: 'Ratchet fixture', assignedTo: `${owner} (${owner})` })));
  assert.match(prompt, /Independent fixture/);
  assert.match(prompt, /## Roleplay/);
  assert.doesNotMatch(prompt, /PRIVATE_COMPANION_/);

  assert.deepEqual(await h.world(), before, 'Context reads do not mutate world state');
  await api(`/residents/${resident}`, { ownerAgentId: other, name: 'Renamed fixture' });
  assert.ok((await run(resident, 'COMPANION_PREVIOUS_OWNER')).includes(`${other} (${other})`));
  assert.match(await run(resident, 'COMPANION_NEW_OWNER'), /Renamed fixture/);
  assert.match(await run(owner, 'COMPANION_OWNER_REASSIGNED'), /Renamed fixture/);
  assert.ok((await run(other, 'COMPANION_OTHER_REASSIGNED')).includes(`${other} (${other})`));
  await h.reload();
  assert.match(await run(owner, 'COMPANION_RELOADED'), /Renamed fixture/);
  await api(`/residents/${resident}`, { ownerAgentId: null });
  assert.match(await run(owner, 'COMPANION_REMOVED'), /Independent/);
  await api(`/residents/${resident}`, { ownerAgentId: owner });
  await h.reload({ enabled: false });
  await assert.rejects(h.run(resident, 'COMPANION_DISABLED_RESIDENT'), /mod_agent_unavailable/);
  assert.equal(h.requestsFor('COMPANION_DISABLED_RESIDENT').length, 0, 'Disabled resident never reaches the model');
  assert.equal(await run(owner, 'COMPANION_DISABLED_MOD'), '');
  await h.reload();
  assert.match(await run(resident, 'COMPANION_REENABLED'), /Renamed fixture/);
  await h.checkpoint('assigned-companion-native-prompt', { allTurnDirectory: true, unrelatedRoleplayExcluded: true, freshReassignment: true,
    durableReload: true, removal: true, disabledMod: true, privateRecordsExcluded: true });
});
