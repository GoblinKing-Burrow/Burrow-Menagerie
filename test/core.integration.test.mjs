import test from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { MENAGERIE_ROLEPLAY_GUIDANCE } from '../server/roleplay.mjs';
import { currentSharedContext, currentResidentContext } from './prompt-assertions.mjs';
import {
  backendRoot, targetRoot, modId, referencePNG, nativeBackendAvailability, createAcceptanceHost,
  nativeCall, residentToolCall, ordinaryToolCall, currentRoundResults, until,
} from '../scripts/acceptance-host.mjs';

const available = await nativeBackendAvailability();
const skip = !available.available ? available.reason : !process.env.BURROW_POSTGRES_TEST_URL
  ? `Requires the backend run-owned disposable PostgreSQL fixture. From ${backendRoot}: BURROW_TEST_DISPOSABLE_POSTGRES=1 npm run test:files -- ${targetRoot}/test/core.integration.test.mjs` : false;
const residentId = 'acceptance-creature', peerId = 'acceptance-neighbor', ordinaryId = 'acceptance-goblin', ordinaryPeerId = 'acceptance-goblin-peer';
function assertSharedRoleplay(body) {
  const shared = currentSharedContext(body);
  assert.ok(shared, 'Native model must receive current-turn attributed shared user context');
  assert.match(shared, /## Roleplay/);
  assert.ok(shared.includes(MENAGERIE_ROLEPLAY_GUIDANCE), 'Shared user context must contain approved wording verbatim');
  assert.match(shared, /carry established agreements forward within their agreed scope, without repeatedly seeking fresh permission/);
}
function assertNoCurrentSharedRoleplay(body, { disabled = false } = {}) {
  const shared = currentSharedContext(body);
  assert.doesNotMatch(shared, /## Roleplay/);
  assert.ok(!shared.includes(MENAGERIE_ROLEPLAY_GUIDANCE), 'Unaddressed identities must not receive current roleplay guidance');
  if (disabled) assert.equal(shared, '', 'Disabled mod must not provide current shared context (historical user snapshots may remain)');
}
const party = agentId => ({ kind: 'agent', agentId });
const toolNames = ['menagerie_profile', 'menagerie_notebook', 'menagerie_inventory', 'menagerie_exchange', 'menagerie_registry', 'menagerie_interaction', 'menagerie_visit_log', 'menagerie_dream'].sort();
// Core's resident A2A capability includes persistent group conversations.
// Keep the exact list so unexpected engineering tools still fail acceptance.
const nativeTools = ['agent_send_message', 'agents_list', 'attachment_view', 'forge_attach_artifact', 'forge_catalog', 'forge_create_job', 'forge_inspect_job', 'forge_list_gallery_folders', 'forge_list_gallery_images', 'forge_list_jobs', 'forge_move_gallery_image', 'group_chats_add_participants', 'group_chats_create', 'group_chats_list', 'group_chats_read', 'group_chats_send', 'mod_agent_tool'].sort();
const routes = [
  'GET /residents', 'POST /residents', 'GET /residents/:agentId', 'PUT /residents/:agentId', 'DELETE /residents/:agentId', 'GET /models', 'GET /owner-agents',
  'PUT /residents/:agentId/avatar', 'GET /residents/:agentId/reference-image', 'PUT /residents/:agentId/reference-image', 'DELETE /residents/:agentId/reference-image',
  'GET /residents/:agentId/notebook', 'POST /residents/:agentId/notebook', 'PUT /residents/:agentId/notebook/:entryId', 'GET /residents/:agentId/inventory',
  'GET /residents/:agentId/dreams/configuration', 'PUT /residents/:agentId/dreams/configuration', 'POST /residents/:agentId/dreams/run',
  'GET /social-visits/decisions', 'GET /social-visits/settings', 'PUT /social-visits/settings',
  'POST /residents/:agentId/visit-log', 'DELETE /residents/:agentId/notebook/:entryId', 'GET /visit-log', 'POST /residents/:agentId/inventory', 'PUT /residents/:agentId/inventory/:itemId', 'DELETE /residents/:agentId/inventory/:itemId', 'POST /residents/:agentId/inventory/:itemId/reconcile-duplicate', 'POST /residents/:agentId/chat', 'GET /turns/:turnId', 'GET /archive/gifts', 'GET /archive/interactions', 'GET /archive/dreams', 'GET /archive/participants',
].sort();
const decodeOutput = receipt => typeof receipt.output === 'string' ? JSON.parse(receipt.output) : receipt.output;
function assertResidentPrompt(body, ...state) {
  const sharedContext = state.at(-1)?.sharedContext !== false;
  if (state.at(-1)?.sharedContext === false) state.pop();
  const wire = JSON.stringify(body.messages);
  for (const value of ['ACCEPTANCE_RESIDENT_SOUL', 'ACCEPTANCE_RESIDENT_ORIENTATION', 'Supply a stable operationKey', ...state]) assert.ok(wire.includes(value), `Native prompt missing ${value}`);
  const system = body.messages.filter(message => message.role === 'system').map(message => message.content).join('\n');
  assert.match(system, /ACCEPTANCE_RESIDENT_SOUL/);
  assert.match(system, /## Soul/);
  if (sharedContext) assertSharedRoleplay(body);
  else assertNoCurrentSharedRoleplay(body);
  assert.match(currentResidentContext(body), /## Notebook/);
  assert.deepEqual(body.tools.map(tool => tool.function.name).sort(), nativeTools);
  const bridge = body.tools.find(tool => tool.function.name === 'mod_agent_tool');
  assert.deepEqual(bridge.function.parameters.properties.name.enum.slice().sort(), toolNames);
  assert.equal(bridge.function.parameters.oneOf.length, 8);
  for (const branch of bridge.function.parameters.oneOf) assert.equal(branch.properties.arguments.additionalProperties, false);
  for (const poison of ['ACCEPTANCE_CORE_PROFILE_POISON', 'ACCEPTANCE_GLOBAL_POISON', 'Editable Burrow profile files']) assert.ok(!wire.includes(poison), `Resident must not fall back to ordinary context: ${poison}`);
  assert.equal(body.tools.some(tool => /^(?:files_|shell_|git_|tasks_|brain_|mcp_|spawn_subagent|list_skills|load_skill)/.test(tool.function.name)), false);
}
function assertWorldInvariants(world) {
  assert.equal(world.version, 1);
  const ids = Object.values(Object.fromEntries(['items', 'notebook', 'registry', 'interactions', 'dreams'].map(key => [key, world[key]]))).flat().map(item => item.id);
  assert.equal(new Set(ids).size, ids.length, 'Global record IDs must be unique');
  for (const item of world.items) {
    assert.ok(Number.isSafeInteger(item.quantity) && item.quantity >= 0);
    assert.ok(world.items.some(root => root.id === item.rootId && root.rootId === root.id));
    if (item.loanId) {
      const loan = world.registry.find(row => row.id === item.loanId);
      assert.equal(loan.kind, 'loan'); assert.equal(loan.status, 'open');
      assert.deepEqual(item.owner, loan.from); assert.deepEqual(item.holder, loan.to);
      assert.equal(item.quantity, loan.quantity - loan.returnedQuantity);
    } else assert.deepEqual(item.owner, item.holder, 'Only borrowed stock has distinct owner/holder');
  }
  for (const loan of world.registry.filter(row => row.kind === 'loan')) {
    const returned = world.registry.filter(row => row.kind === 'return' && row.loanId === loan.id).reduce((sum, row) => sum + row.quantity, 0);
    assert.equal(returned, loan.returnedQuantity);
    assert.equal(loan.status, returned === loan.quantity ? 'returned' : 'open');
  }
  for (const row of world.registry) assert.ok(world.items.some(item => item.id === row.itemId));
  for (const interaction of world.interactions) {
    assert.ok(interaction.participants.some(who => who.agentId === interaction.reportedBy.agentId));
    assert.equal(interaction.source.agentId, interaction.reportedBy.agentId);
    assert.ok(interaction.source.sessionId && interaction.source.runId);
  }
  for (const note of [...world.notebook, ...world.dreams]) {
    if (note.writtenBy.kind === 'operator') {
      assert.deepEqual(note.writtenBy, { kind: 'operator' });
      assert.deepEqual(note.source, { kind: 'operator' });
    } else {
      assert.equal(note.agentId, note.writtenBy.agentId);
      assert.equal(note.agentId, note.source.agentId);
      assert.ok(note.source.sessionId && note.source.runId);
    }
  }
}

// This is full native integration, not activate(context) with fake dictionaries.
// Only the OpenAI-compatible HTTP model is mocked; every asserted tool write
// crosses native app-runtime -> real child IPC -> mod -> scoped PostgreSQL.
test('Menagerie: exact installed child, native turns/A2A/Forge, durable world and fresh scheduled light Dreams', { skip, timeout: 240000 }, async t => {
  const h = await createAcceptanceHost();
  t.diagnostic(`Target: ${targetRoot}; sibling native composition: ${backendRoot}; evidence: ${h.evidenceDir}`);
  t.after(async () => { await h.close(); });
  const residentPath = `/residents/${residentId}`;
  const apiOk = async (path, options, expected = 200) => {
    const result = await h.api(path, options);
    assert.equal(result.status, expected, `${options?.method || 'GET'} ${path}: ${JSON.stringify(result.body)}`);
    assert.equal(result.body.ok, true, JSON.stringify(result.body));
    return result.body;
  };
  const perform = async (marker, calls, { agentId = residentId, sessionId = marker.toLowerCase(), runId = `${marker.toLowerCase()}-run`, answer = `${marker} complete` } = {}) => {
    h.plan(marker, { calls, answer });
    const result = await h.run(agentId, marker, { sessionId, runId });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.answerText, answer);
    assert.equal(h.requestsFor(marker).length, calls.length ? 2 : 1, 'Expected a real native continuation after explicit tool calls');
    return { result, sessionId, runId };
  };
  const success = (marker, id) => {
    const receipt = h.receipt(marker, id);
    assert.equal(receipt.ok, true, JSON.stringify(receipt));
    const output = decodeOutput(receipt);
    assert.equal(output.ok, true, JSON.stringify(output));
    return output;
  };
  const denied = (marker, id) => assert.equal(h.receipt(marker, id).ok, false, JSON.stringify(h.receipt(marker, id)));
  let reference, parts, screwdriver, made, loan, consumableLoan, sharedInteraction;
  const residentInput = id => ({ id, name: id === residentId ? 'Acceptance creature' : 'Acceptance neighbor',
    soul: id === residentId ? 'ACCEPTANCE_RESIDENT_SOUL: a curious disposable tinkerer, not Gerald.' : 'ACCEPTANCE_NEIGHBOR_SOUL',
    orientation: 'ACCEPTANCE_RESIDENT_ORIENTATION: Keep explicit, truthful personal notes.', modelConnectionId: h.connection.id, model: 'menagerie-mock' });

  await t.test('real loader registers all HTTP routes and closed native tool schemas; operator-only create uses the owned lifecycle', async () => {
    assert.ok(h.mod.host.child.pid && h.mod.host.child.pid !== process.pid);
    assert.equal(h.mod.host.isAvailable(), true);
    assert.equal(h.mod.agentContextSupported, true);
    assert.deepEqual(h.mod.routes.map(route => `${route.method} ${route.path}`).sort(), routes);
    assert.deepEqual(h.mod.tools.map(tool => tool.name).sort(), toolNames);
    assert.ok(h.mod.tools.every(tool => tool.availability === 'mod-authorized'));
    const deniedAuth = await h.api('/residents', { denyAuth: true });
    assert.equal(deniedAuth.status, 401); assert.equal(deniedAuth.body.error, 'operator_authentication_required');
    assert.deepEqual((await apiOk('/residents')).residents, []);
    const models = (await apiOk('/models')).models;
    assert.ok(models.some(model => model.connectionId === h.connection.id && model.model === 'menagerie-mock'));
    assert.ok(!JSON.stringify(models).includes('private-loopback-fixture-only'));
    const created = await apiOk('/residents', { method: 'POST', body: residentInput(residentId) });
    assert.equal(created.replayed, false);
    assert.deepEqual(created.resident.capabilities, { a2a: true, forge: true, brains: false, mcp: false, skills: false });
    assert.deepEqual(created.resident.visibility, { agents: false, chat: false });
    assert.equal(created.resident.enabled, true);
    const detail = await apiOk(residentPath);
    assert.equal(detail.resident.soul, residentInput(residentId).soul);
    assert.equal(detail.resident.orientation, residentInput(residentId).orientation);
    assert.deepEqual(detail.notebook, []); assert.deepEqual(detail.inventory, []); assert.deepEqual(detail.recentInteractions, []);
    assert.equal(detail.dreamConfiguration.enabled, false);
    const nativeAgent = await h.stores.agents.get(residentId);
    assert.equal(nativeAgent.modAgent.ownerModId, modId);
    assert.equal(nativeAgent.modAgent.visibility.chat, false);
    assert.equal((await apiOk('/residents', { method: 'POST', body: residentInput(residentId) })).replayed, true);
    const conflict = await h.api('/residents', { method: 'POST', body: { ...residentInput(residentId), soul: 'different intent' } });
    assert.equal(conflict.status, 409);
    assert.equal((await h.stores.agents.list()).filter(agent => agent.id === residentId).length, 1);
    await apiOk('/residents', { method: 'POST', body: residentInput(peerId) });
    const ordinary = await h.stores.agents.create({ id: ordinaryId, name: 'Acceptance ordinary goblin' });
    assert.ok(!ordinary.modAgent);
    await h.stores.models.saveModelSelection({ agentId: ordinaryId, connectionId: h.connection.id, model: 'menagerie-mock' });
    const capabilities = h.native.createModCapabilities({ ownerModId: modId, stores: h.stores, resolveAgentRuntime: h.resolveAgentRuntime });
    assert.ok(!(await capabilities.listAgents()).some(agent => agent.id === residentId));
    await apiOk(residentPath, { method: 'PUT', body: { visibility: { agents: true, chat: true } } });
    assert.ok((await capabilities.listAgents()).some(agent => agent.id === residentId));
    assert.equal((await h.stores.agents.get(residentId)).modAgent.visibility.chat, true);
    await apiOk(residentPath, { method: 'PUT', body: { visibility: { agents: false, chat: false } } });
    const invalid = await h.api(residentPath, { method: 'PUT', body: { capabilities: { mcp: true } } });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error, 'unsupported_resident_capability');
    const documents = h.native.AGENT_PROFILE_KINDS.map(kind => ({ kind, markdown: `# ${kind}\nACCEPTANCE_CORE_PROFILE_POISON` }));
    await h.stores.profiles.replaceGlobal([{ kind: 'RULES', markdown: 'ACCEPTANCE_GLOBAL_POISON' }, { kind: 'ORIENTATION', markdown: 'ACCEPTANCE_GLOBAL_POISON' }]);
    for (const id of [residentId, ordinaryId]) await h.stores.profiles.replaceWithGlobalProfile(id, documents, { useGlobalRules: true, useGlobalOrientation: true });
    await h.checkpoint('exact-child-activation-and-owned-residents', { childPid: h.mod.host.child.pid, routes: routes.length, tools: toolNames, residentId });
  });

  await t.test('shared roleplay follows tagged native Menagerie residents, not every identity, without profile writes', async () => {
    const ordinaryPeer = await h.stores.agents.create({ id: ordinaryPeerId, name: 'Acceptance ordinary recipient' });
    assert.ok(!ordinaryPeer.modAgent);
    await h.stores.models.saveModelSelection({ agentId: ordinaryPeerId, connectionId: h.connection.id, model: 'menagerie-mock' });
    const before = await Promise.all([ordinaryId, ordinaryPeerId, residentId, peerId].map(agentId => h.stores.profiles.list(agentId)));
    const worldBefore = await h.world();
    await perform('ROLEPLAY_ORDINARY_DIRECT', [], { agentId: ordinaryId });
    await perform('ROLEPLAY_PEER_RESIDENT', [], { agentId: peerId });
    const direct = h.requestsFor('ROLEPLAY_ORDINARY_DIRECT')[0].body;
    assertNoCurrentSharedRoleplay(direct);
    const peerBody = h.requestsFor('ROLEPLAY_PEER_RESIDENT')[0].body;
    assertSharedRoleplay(peerBody);
    assert.ok((await h.stores.agents.get(peerId)).modAgent.participantTags.includes('menagerie'), 'the actual native resident identity carries the Menagerie tag');
    assert.ok(peerBody.messages.some(message => message.role === 'system' && message.content.includes('ACCEPTANCE_NEIGHBOR_SOUL') && message.content.includes('## Soul')), 'Peer resident retains its distinct mod-supplied SOUL');
    assert.deepEqual(peerBody.tools.map(tool => tool.function.name).sort(), nativeTools, 'Peer resident retains isolated native tools');
    assert.ok(direct.messages.some(message => message.role === 'system' && message.content.includes('ACCEPTANCE_CORE_PROFILE_POISON')), 'Ordinary identity/profile remains its native editable profile');
    assert.ok(direct.tools.some(tool => tool.function.name === 'mcp_call'), 'Ordinary tools must not be replaced by resident tools');
    h.plan('ROLEPLAY_A2A_INBOUND_ORDINARY', { calls: [], answer: 'Ordinary peer reply' });
    h.plan('ROLEPLAY_A2A_ORIGIN_ORDINARY', { calls: [nativeCall('roleplay-a2a', 'agent_send_message', { recipientAgentId: ordinaryPeerId, targetSessionId: 'roleplay-ordinary-peer-inbox', messageMode: 'request_reply', content: 'ROLEPLAY_A2A_INBOUND_ORDINARY' })], answer: 'Ordinary sender completed' });
    const nested = [];
    const origin = await h.run(ordinaryId, 'ROLEPLAY_A2A_ORIGIN_ORDINARY', { sessionId: 'roleplay-ordinary-origin', runId: 'roleplay-ordinary-origin-run', registerNestedAgentRun: info => { nested.push(info); return { finish() {} }; } });
    assert.equal(origin.ok, true, JSON.stringify(origin));
    assert.equal(nested.length, 1);
    assert.equal(nested[0].agentRuntime.agentId, ordinaryPeerId, 'The actual nested A2A recipient must be an ordinary agent');
    assert.equal(h.receipt('ROLEPLAY_A2A_ORIGIN_ORDINARY', 'roleplay-a2a').recipientReply.content, 'Ordinary peer reply');
    const inbound = h.requestsFor('ROLEPLAY_A2A_INBOUND_ORDINARY');
    assert.equal(inbound.length, 1, 'Native recipient turn must reach the model');
    for (const request of [...h.requestsFor('ROLEPLAY_A2A_ORIGIN_ORDINARY'), ...inbound]) assertNoCurrentSharedRoleplay(request.body);
    const deliveries = await h.pool.query("SELECT status,request FROM agent_message_deliveries WHERE request->>'runId'=$1", ['roleplay-ordinary-origin-run']);
    assert.equal(deliveries.rowCount, 1);
    assert.equal(deliveries.rows[0].status, 'completed');
    assert.equal(deliveries.rows[0].request.recipient, ordinaryPeerId);
    assert.ok((await h.stores.conversations.read({ agentId: ordinaryPeerId, sessionId: 'roleplay-ordinary-peer-inbox', limit: 100 })).some(entry => entry.role === 'agent' && entry.content === 'ROLEPLAY_A2A_INBOUND_ORDINARY'));
    assert.deepEqual(await Promise.all([ordinaryId, ordinaryPeerId, residentId, peerId].map(agentId => h.stores.profiles.list(agentId))), before, 'Shared mod guidance must not write agent SOUL/profile documents');
    assert.deepEqual(await h.world(), worldBefore, 'Roleplay guidance alone must not create mod world records');
    await h.checkpoint('native-shared-roleplay-addressed-participants', { section: 'Roleplay', taggedResident: peerId, untaggedOrdinaryDirect: 'excluded', ordinaryToOrdinaryDelivery: 'completed without resident guidance', agentProfilesUnchanged: true, worldUnchanged: true });
  });

  await t.test('reference data URL preserves original bytes in canonical native store and native Forge catalog (no generation)', async () => {
    const body = { fileName: 'acceptance-reference.png', content: `data:image/png;base64,${referencePNG.toString('base64')}` };
    reference = (await apiOk(`${residentPath}/reference-image`, { method: 'PUT', body })).referenceImage;
    assert.match(reference.attachmentId, /^agent-reference-image:/);
    assert.match(reference.contentUrl, /^\/api\/agents\//);
    assert.equal(reference.sizeBytes, referencePNG.length);
    assert.deepEqual((await h.stores.referenceImages.read(residentId)).bytes, referencePNG);
    assert.deepEqual((await apiOk(`${residentPath}/reference-image`)).referenceImage, reference);
    assert.equal((await apiOk('/residents')).residents.find(agent => agent.agentId === residentId).hasReferenceImage, true);
    const httpBytes = await fetch(`${h.baseURL}${reference.contentUrl}`);
    assert.equal(httpBytes.status, 200); assert.deepEqual(Buffer.from(await httpBytes.arrayBuffer()), referencePNG);
    assert.equal((await h.pool.query('SELECT 1 FROM agent_reference_images WHERE agent_id=$1', [residentId])).rowCount, 1);
    assert.equal((await h.pool.query('SELECT 1 FROM mod_reference_images WHERE mod_id=$1', [modId])).rowCount, 0);
    await perform('REFERENCE_CATALOG', [nativeCall('catalog', 'forge_catalog', {})]);
    const catalog = h.receipt('REFERENCE_CATALOG', 'catalog');
    assert.equal(catalog.ok, true, JSON.stringify(catalog));
    assert.equal(catalog.agentReferenceImage.attachmentId, reference.attachmentId);
    assert.ok(catalog.agentReferenceImages.some(image => image.agentId === residentId && image.attachmentId === reference.attachmentId));
    const bad = await h.api(`${residentPath}/reference-image`, { method: 'PUT', body: { fileName: 'bad.png', content: 'data:image/png;base64,bm90LWFuLWltYWdl' } });
    assert.equal(bad.status, 400); assert.equal(bad.body.error, 'agent_reference_image_invalid');
    assert.deepEqual((await h.stores.referenceImages.read(residentId)).bytes, referencePNG);
    await apiOk(`${residentPath}/reference-image`, { method: 'DELETE' });
    assert.equal((await apiOk(`${residentPath}/reference-image`)).referenceImage, null);
    reference = (await apiOk(`${residentPath}/reference-image`, { method: 'PUT', body })).referenceImage;
    assertResidentPrompt(h.requestsFor('REFERENCE_CATALOG')[0].body);
    assert.deepEqual(await h.stores.forge.list(), [], 'Catalog lookup must not create paid jobs');
    await h.checkpoint('canonical-reference-and-native-forge-catalog', { attachmentId: reference.attachmentId, bytes: referencePNG.length, generationJobs: 0 });
  });

  await t.test('native explicit notebook calls persist to PG, validate schema and refresh full context in a NEW session', async () => {
    const input = { operation: 'write', operationKey: 'note-one', title: 'Workbench welcome', text: 'ACCEPTANCE_NOTE_ONE: The goblin explicitly offered me a place at the workbench.', aboutAgentIds: [ordinaryId], tags: ['relationship'] };
    const forbiddenPath = join(h.runtimeRoot, 'must-not-be-written');
    await perform('NOTEBOOK_FIRST', [residentToolCall('write-note', 'menagerie_notebook', input), nativeCall('forged-files', 'files_write', { filePath: forbiddenPath, content: 'forbidden' })]);
    const written = success('NOTEBOOK_FIRST', 'write-note');
    assert.equal(written.entry.source.agentId, residentId);
    assert.equal(written.entry.source.sessionId, 'notebook_first');
    assert.equal(written.entry.source.runId, 'notebook_first-run');
    denied('NOTEBOOK_FIRST', 'forged-files');
    await assert.rejects(access(forbiddenPath), { code: 'ENOENT' });
    const stored = await h.world();
    assert.equal(stored.notebook.length, 1); assert.equal(stored.notebook[0].id, written.entry.id);
    assert.equal((await apiOk(`${residentPath}/notebook`)).entries[0].text, input.text);
    await perform('NOTEBOOK_NEW_SESSION', []);
    assertResidentPrompt(h.requestsFor('NOTEBOOK_NEW_SESSION')[0].body, 'ACCEPTANCE_NOTE_ONE');
    assert.ok(!JSON.stringify(h.requestsFor('NOTEBOOK_FIRST')[0].body.messages).includes('ACCEPTANCE_NOTE_ONE'));
    await perform('NOTEBOOK_EXACT_RETRY', [residentToolCall('retry', 'menagerie_notebook', input)]);
    assert.equal(success('NOTEBOOK_EXACT_RETRY', 'retry').replayed, true);
    assert.equal((await h.world()).notebook.length, 1);
    await perform('NOTEBOOK_CONFLICT', [residentToolCall('conflict', 'menagerie_notebook', { ...input, text: 'Must not overwrite on operation key conflict' })]);
    denied('NOTEBOOK_CONFLICT', 'conflict');
    const beforeInvalid = await h.world();
    await perform('NOTEBOOK_INVALID_NATIVE', [residentToolCall('bad', 'menagerie_notebook', { ...input, operationKey: 'forged', agentId: peerId })]);
    denied('NOTEBOOK_INVALID_NATIVE', 'bad');
    await assert.rejects(h.mod.host.invokeTool('menagerie_notebook', { operation: 'write', operationKey: 'invalid-missing-text' }, { agentId: residentId, sessionId: 'schema-probe', runId: 'schema-probe-run' }), { code: 'mod_route_failed', statusCode: 400 });
    assert.deepEqual(await h.world(), beforeInvalid, 'Failed schema/domain writes must leave the entire persisted world unchanged');
    await h.checkpoint('native-notebook-and-new-session-context', { noteId: written.entry.id, notes: 1, exactRetry: true, invalidInputMutation: false });
  });

  await t.test('ordinary goblin untracked gift is recipient-recorded; craft, reuse, gift-out and atomic failures', async () => {
    const rejectedGift = { operation: 'gift', operationKey: 'ordinary-parts', to: party(residentId), item: { name: 'Tinkering part', quantity: 5, consumable: true } };
    const beforeRejectedGift = await h.world();
    await perform('GOBLIN_UNTRACKED_GIFT_DENIED', [ordinaryToolCall('attempt', 'menagerie_exchange', rejectedGift)], { agentId: ordinaryId });
    denied('GOBLIN_UNTRACKED_GIFT_DENIED', 'attempt');
    assert.ok(h.requestsFor('GOBLIN_UNTRACKED_GIFT_DENIED')[0].body.tools.some(tool => tool.function.name === 'mcp_call'));
    assert.ok(JSON.stringify(h.requestsFor('GOBLIN_UNTRACKED_GIFT_DENIED')[0].body.messages).includes('ACCEPTANCE_CORE_PROFILE_POISON'));
    assert.deepEqual(await h.world(), beforeRejectedGift);
    await perform('GOBLIN_GIFTS', [
      residentToolCall('parts', 'menagerie_inventory', { operation: 'add', operationKey: 'ordinary-parts-add', item: { name: 'Tinkering part', quantity: 5, consumable: true }, why: 'For the new contraption' }),
      residentToolCall('screwdriver', 'menagerie_inventory', { operation: 'add', operationKey: 'ordinary-driver-add', item: { name: 'Reusable screwdriver', quantity: 1, consumable: false }, notes: 'A meaningful first tool.' }),
    ]);
    parts = success('GOBLIN_GIFTS', 'parts').item;
    screwdriver = success('GOBLIN_GIFTS', 'screwdriver').item;
    await perform('GOBLIN_GIFT_PROVENANCE', [
      residentToolCall('parts-provenance', 'menagerie_inventory', { operation: 'record_acquisition', operationKey: 'ordinary-parts-provenance', itemId: parts.id, kind: 'gift', from: party(ordinaryId), occasion: 'Workbench welcome', notes: 'Given freely by the ordinary goblin.' }),
      residentToolCall('screwdriver-provenance', 'menagerie_inventory', { operation: 'record_acquisition', operationKey: 'ordinary-driver-provenance', itemId: screwdriver.id, kind: 'gift', from: party(ordinaryId) }),
    ]);
    assert.equal(success('GOBLIN_GIFT_PROVENANCE', 'parts-provenance').entry.from.agentId, ordinaryId);
    assert.equal(parts.origin.actor.agentId, residentId);
    assert.equal(parts.origin.source.agentId, residentId);
    assert.equal(parts.origin.why, 'For the new contraption');
    assert.ok(!(await h.world()).residents.some(agent => agent.agentId === ordinaryId));
    assert.equal((await h.api(`/residents/${ordinaryId}/inventory`)).status, 404);
    const worldBeforeOrdinaryInventory = await h.world();
    await perform('ORDINARY_NO_INVENTORY', [ordinaryToolCall('invent-stock', 'menagerie_inventory', { operation: 'add', operationKey: 'ordinary-inventory-denied', item: { name: 'Should not exist', quantity: 1, consumable: false } })], { agentId: ordinaryId });
    denied('ORDINARY_NO_INVENTORY', 'invent-stock');
    assert.deepEqual(await h.world(), worldBeforeOrdinaryInventory);
    await perform('CRAFT_AND_REUSE', [
      residentToolCall('craft', 'menagerie_inventory', { operation: 'craft', operationKey: 'craft-first', inputs: [{ itemId: parts.id, quantity: 4 }], item: { name: 'Little brass contraption', quantity: 1, consumable: false }, why: 'I built it from four supplied parts.' }),
      residentToolCall('reuse', 'menagerie_inventory', { operation: 'use', operationKey: 'driver-use', itemId: screwdriver.id, why: 'Tightened the contraption.' }),
    ]);
    made = success('CRAFT_AND_REUSE', 'craft').item;
    assert.equal(success('CRAFT_AND_REUSE', 'reuse').consumed, false);
    let inventory = (await apiOk(`${residentPath}/inventory`)).items;
    assert.equal(inventory.find(item => item.id === parts.id).quantity, 1);
    assert.equal(inventory.find(item => item.id === screwdriver.id).quantity, 1);
    assert.deepEqual(made.origin.inputs, [{ itemId: parts.id, quantity: 4 }]);
    const beforeFailedCraft = await h.world();
    await perform('CRAFT_INSUFFICIENT', [residentToolCall('bad-craft', 'menagerie_inventory', { operation: 'craft', operationKey: 'too-many-parts', inputs: [{ itemId: parts.id, quantity: 2 }], item: { name: 'Impossible item', quantity: 1, consumable: false } })]);
    denied('CRAFT_INSUFFICIENT', 'bad-craft');
    assert.deepEqual(await h.world(), beforeFailedCraft, 'Failed craft must neither consume input nor create output nor leave an operation receipt');
    await perform('RESIDENT_GIFT_OUT', [residentToolCall('gift-out', 'menagerie_exchange', { operation: 'gift', operationKey: 'crafted-gift-out', to: party(ordinaryId), itemId: made.id, why: 'A thank-you for the welcome.', notes: 'Made from the goblin\'s parts; preserve origin.' })]);
    const giftOut = success('RESIDENT_GIFT_OUT', 'gift-out');
    assert.deepEqual(giftOut.item.owner, party(ordinaryId));
    inventory = (await apiOk(`${residentPath}/inventory`)).items;
    assert.ok(!inventory.some(item => item.id === made.id));
    assert.equal(giftOut.item.origin.kind, 'craft');
    assert.equal(giftOut.item.origin.actor.agentId, residentId);
    const registry = (await apiOk(`/archive/gifts?agentId=${ordinaryId}`)).entries;
    assert.equal(registry.length, 3); assert.ok(registry.some(entry => entry.id === giftOut.entry.id));
    // A normal date-filtered input must pass Core's compiled schema, not only
    // the mod's permissive direct handler fixture. This catches escaped regexes.
    await perform('REGISTRY_DATE_QUERY', [residentToolCall('registry-date', 'menagerie_registry', { operation: 'query', date: new Date().toISOString().slice(0, 10), limit: 1 })]);
    assert.equal(success('REGISTRY_DATE_QUERY', 'registry-date').entries.length, 1);
    const page = await apiOk('/archive/gifts?limit=1');
    assert.equal(page.hasMore, true);
    const page2 = await apiOk(`/archive/gifts?limit=1&cursor=${encodeURIComponent(page.nextCursor)}`);
    assert.notEqual(page.entries[0].id, page2.entries[0].id);
    assertWorldInvariants(await h.world());
    await h.checkpoint('real-ordinary-gifts-and-stock-transactions', { partsRemaining: 1, screwdriverQuantity: 1, craftedGiftNoLongerHeld: true, registry: registry.length });
  });

  await t.test('loans retain distinct owner/custody, borrowed stock cannot be given/consumed/crafted, partial and complete returns reconcile', async () => {
    await perform('ORDINARY_LOANS', [
      ordinaryToolCall('loan-driver', 'menagerie_exchange', { operation: 'loan', operationKey: 'loan-driver', to: party(residentId), item: { name: 'Borrowed precision driver', quantity: 2, consumable: false }, why: 'Loan for the project, not a gift.' }),
      ordinaryToolCall('loan-parts', 'menagerie_exchange', { operation: 'loan', operationKey: 'loan-parts', to: party(residentId), item: { name: 'Borrowed copper pieces', quantity: 2, consumable: true } }),
    ], { agentId: ordinaryId });
    loan = success('ORDINARY_LOANS', 'loan-driver'); consumableLoan = success('ORDINARY_LOANS', 'loan-parts');
    assert.deepEqual(loan.item.owner, party(ordinaryId)); assert.deepEqual(loan.item.holder, party(residentId));
    await perform('BORROWED_DRIVER_USE', [residentToolCall('use-borrowed', 'menagerie_inventory', { operation: 'use', operationKey: 'use-borrowed-driver', itemId: loan.item.id })]);
    assert.equal(success('BORROWED_DRIVER_USE', 'use-borrowed').consumed, false);
    const beforeDenied = await h.world();
    await perform('BORROWED_FORBIDDEN', [
      residentToolCall('regift-loan', 'menagerie_exchange', { operation: 'gift', operationKey: 'deny-regift-loan', to: party(peerId), itemId: loan.item.id }),
      residentToolCall('consume-loan', 'menagerie_inventory', { operation: 'use', operationKey: 'deny-consume-loan', itemId: consumableLoan.item.id }),
      residentToolCall('craft-loan', 'menagerie_inventory', { operation: 'craft', operationKey: 'deny-craft-loan', inputs: [{ itemId: consumableLoan.item.id, quantity: 1 }], item: { name: 'Stolen craft', quantity: 1, consumable: false } }),
    ]);
    for (const id of ['regift-loan', 'consume-loan', 'craft-loan']) denied('BORROWED_FORBIDDEN', id);
    assert.deepEqual(await h.world(), beforeDenied);
    await perform('LOAN_PARTIAL_RETURN', [residentToolCall('partial-return', 'menagerie_exchange', { operation: 'return', operationKey: 'return-driver-one', loanId: loan.entry.id, quantity: 1 })]);
    const partial = success('LOAN_PARTIAL_RETURN', 'partial-return');
    assert.equal(partial.loan.status, 'open'); assert.equal(partial.loan.returnedQuantity, 1);
    assert.equal((await apiOk(`${residentPath}/inventory`)).items.find(item => item.loanId === loan.entry.id).quantity, 1);
    await perform('LOAN_FINAL_RETURN', [
      residentToolCall('final-return', 'menagerie_exchange', { operation: 'return', operationKey: 'return-driver-rest', loanId: loan.entry.id }),
      residentToolCall('return-parts', 'menagerie_exchange', { operation: 'return', operationKey: 'return-copper', loanId: consumableLoan.entry.id }),
    ]);
    assert.equal(success('LOAN_FINAL_RETURN', 'final-return').loan.status, 'returned');
    assert.equal(success('LOAN_FINAL_RETURN', 'return-parts').loan.status, 'returned');
    assert.ok(!(await apiOk(`${residentPath}/inventory`)).items.some(item => item.loanId));
    const returnedWorld = await h.world(); assertWorldInvariants(returnedWorld);
    await perform('LOAN_RETURN_REPLAY', [residentToolCall('replay-return', 'menagerie_exchange', { operation: 'return', operationKey: 'return-driver-one', loanId: loan.entry.id, quantity: 1 })]);
    assert.equal(success('LOAN_RETURN_REPLAY', 'replay-return').replayed, true);
    assert.deepEqual(await h.world(), returnedWorld, 'Replay after closure must not duplicate registry returns');
    await h.checkpoint('loan-custody-partial-return-and-closed-retry', { loans: 2, returned: true, noBorrowedMutations: true });
  });

  await t.test('shared participant-authored interaction is one durable row visible to all participants and fresh resident contexts', async () => {
    await perform('SHARED_INTERACTION', [ordinaryToolCall('record', 'menagerie_interaction', { operation: 'record', operationKey: 'shared-workbench-event', participants: [party(ordinaryId), party(residentId), party(peerId)], what: 'ACCEPTANCE_SHARED_WORKBENCH: We actually discussed the offered workbench.', notes: 'An attributed report, not a claim about private feelings.' })], { agentId: ordinaryId });
    sharedInteraction = success('SHARED_INTERACTION', 'record').entry;
    for (const agentId of [ordinaryId, residentId, peerId]) assert.equal((await apiOk(`/archive/interactions?agentId=${agentId}`)).entries[0].id, sharedInteraction.id);
    await perform('PARTICIPANT_UPDATE', [residentToolCall('edit', 'menagerie_interaction', { operation: 'update', operationKey: 'shared-event-detail', interactionId: sharedInteraction.id, notes: 'I appreciated the offered space; I do not know anyone else\'s private feelings.' })]);
    assert.equal(success('PARTICIPANT_UPDATE', 'edit').entry.revisions.length, 1);
    assert.equal((await h.world()).interactions.length, 1);
    await perform('SHARED_CONTEXT_NEW_SESSION', []);
    assertResidentPrompt(h.requestsFor('SHARED_CONTEXT_NEW_SESSION')[0].body, 'ACCEPTANCE_SHARED_WORKBENCH', 'ACCEPTANCE_NOTE_ONE');
    const peerContext = await h.native.resolveModAgentContext(await h.resolveAgentRuntime(peerId), { sessionId: 'neighbor-new-session' });
    assert.ok(peerContext.context.find(entry => entry.name === 'recent-interactions').content.includes(sharedInteraction.id));
    const before = await h.world();
    await perform('NONPARTICIPANT_RECORD', [residentToolCall('fake-participant', 'menagerie_interaction', { operation: 'record', operationKey: 'nonparticipant', participants: [party(ordinaryId)], what: 'Must not invent a report without participating.' })]);
    denied('NONPARTICIPANT_RECORD', 'fake-participant'); assert.deepEqual(await h.world(), before);
    await h.checkpoint('shared-interaction', { id: sharedInteraction.id, rows: 1, participantViews: 3, revisions: 1 });
  });

  await t.test('HTTP chat uses real external-turn dispatcher with idempotency and native tool-capable resident run', async () => {
    h.plan('HTTP_RESIDENT_CHAT', { calls: [residentToolCall('external-note', 'menagerie_notebook', { operation: 'write', operationKey: 'external-chat-note', text: 'ACCEPTANCE_EXTERNAL_NOTE: I explicitly saved this during native external chat.' })], answer: 'External native resident answer' });
    const input = { sessionId: 'acceptance-http-chat', message: 'HTTP_RESIDENT_CHAT', idempotencyKey: 'http-chat-one' };
    const accepted = await apiOk(`${residentPath}/chat`, { method: 'POST', body: input }, 202);
    assert.equal(accepted.replayed, false);
    const terminal = await until(async () => { const turn = (await apiOk(`/turns/${accepted.turn.id}`)).turn; return ['succeeded', 'failed', 'interrupted'].includes(turn.status) ? turn : null; }, 'native HTTP chat terminal receipt');
    assert.equal(terminal.status, 'succeeded', JSON.stringify(terminal));
    assert.equal(terminal.result.answerText, 'External native resident answer');
    assert.equal((await apiOk(`${residentPath}/chat`, { method: 'POST', body: input }, 202)).replayed, true);
    assert.equal((await h.api(`${residentPath}/chat`, { method: 'POST', body: { ...input, message: 'different input' } })).status, 409);
    success('HTTP_RESIDENT_CHAT', 'external-note');
    const history = await h.stores.conversations.read({ agentId: residentId, sessionId: input.sessionId, limit: 100 });
    assert.ok(history.some(entry => entry.role === 'user' && entry.content === input.message && entry.metadata.source === 'mod/external'));
    assert.ok(history.some(entry => entry.role === 'assistant' && entry.content === terminal.result.answerText));
    assert.equal((await h.api(`${residentPath}/chat`, { method: 'POST', body: { ...input, sessionId: `menagerie-dream-${residentId}`, idempotencyKey: 'reserved' } })).status, 409);
    await h.checkpoint('native-http-external-chat', { turnId: terminal.id, status: terminal.status, replayedWithoutDuplicate: true });
  });

  await t.test('real native A2A reaches hidden mod resident and writes its own notebook; mod recipient opt-out fails without fallback', async () => {
    h.plan('A2A_INBOUND_RESIDENT', { calls: [residentToolCall('a2a-note', 'menagerie_notebook', { operation: 'write', operationKey: 'a2a-inbound-note', text: 'ACCEPTANCE_A2A_NOTE: I received the actual ordinary goblin message.' })], answer: 'Resident A2A answer' });
    const nested = [];
    h.plan('A2A_ORIGIN_GOBLIN', { calls: [nativeCall('a2a-send', 'agent_send_message', { recipientAgentId: residentId, targetSessionId: 'acceptance-a2a-inbox', messageMode: 'request_reply', content: 'A2A_INBOUND_RESIDENT' })], answer: 'Ordinary origin completed' });
    const origin = await h.run(ordinaryId, 'A2A_ORIGIN_GOBLIN', { sessionId: 'acceptance-a2a-origin', runId: 'acceptance-a2a-origin-run', registerNestedAgentRun: info => { nested.push(info); return { finish() {} }; } });
    assert.equal(origin.ok, true, JSON.stringify(origin)); assert.equal(nested.length, 1);
    assert.equal(nested[0].agentRuntime.agentId, residentId);
    assert.equal(h.receipt('A2A_ORIGIN_GOBLIN', 'a2a-send').recipientReply.content, 'Resident A2A answer');
    const note = success('A2A_INBOUND_RESIDENT', 'a2a-note').entry;
    assert.equal(note.source.agentId, residentId); assert.equal(note.source.runId, nested[0].runId);
    assertResidentPrompt(h.requestsFor('A2A_INBOUND_RESIDENT')[0].body, 'ACCEPTANCE_EXTERNAL_NOTE');
    const deliveries = await h.pool.query("SELECT status,request,result FROM agent_message_deliveries WHERE request->>'runId'=$1", ['acceptance-a2a-origin-run']);
    assert.equal(deliveries.rowCount, 1); assert.equal(deliveries.rows[0].status, 'completed');
    assert.equal(deliveries.rows[0].request.sender, ordinaryId); assert.equal(deliveries.rows[0].request.recipient, residentId);
    assert.ok((await h.stores.conversations.read({ agentId: residentId, sessionId: 'acceptance-a2a-inbox', limit: 100 })).some(entry => entry.role === 'agent' && entry.content === 'A2A_INBOUND_RESIDENT'));
    await apiOk(residentPath, { method: 'PUT', body: { capabilities: { a2a: false } } });
    await perform('A2A_OPT_OUT_ORIGIN', [nativeCall('denied-send', 'agent_send_message', { recipientAgentId: residentId, targetSessionId: 'acceptance-a2a-denied', messageMode: 'request_reply', content: 'A2A_OPT_OUT_INBOUND_MUST_NOT_RUN' })], { agentId: ordinaryId });
    denied('A2A_OPT_OUT_ORIGIN', 'denied-send');
    assert.equal(h.receipt('A2A_OPT_OUT_ORIGIN', 'denied-send').error, 'agent_message_a2a_disabled');
    assert.equal(h.requestsFor('A2A_OPT_OUT_INBOUND_MUST_NOT_RUN').length, 0);
    await apiOk(residentPath, { method: 'PUT', body: { capabilities: { a2a: true } } });
    await h.checkpoint('native-hidden-resident-a2a', { nestedRunId: nested[0].runId, delivery: 'completed', optOutBlocked: true });
  });

  await t.test('fresh scheduler Dream receives actual prior-day live/reset archive evidence and explicitly saves Dream + notebook; partial history invents no action', async dreamT => {
    const day = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const fixtureEntry = (id, content, extra = {}) => ({ id, ts: `${day}T12:00:00.000Z`, type: 'message', role: 'user', content, visibility: 'chat', entersPrompt: true, ...extra });
    await h.stores.conversations.append({ agentId: residentId, sessionId: 'actual-prior-day', entry: fixtureEntry('prior-day-live', 'ACTUAL_PRIOR_DAY_LIVE: I sat at the workbench. This retained transcript does not itself grant inventory.') });
    await h.stores.conversations.append({ agentId: residentId, sessionId: 'actual-prior-reset', entry: fixtureEntry('prior-reset-turn', 'ACTUAL_PRIOR_DAY_RESET_ARCHIVE: The goblin said hello before the reset.') });
    await h.stores.conversations.reset({ agentId: residentId, sessionId: 'actual-prior-reset' });
    await h.stores.conversations.append({ agentId: residentId, sessionId: 'outside-selected-day', entry: fixtureEntry('outside-day', 'OUTSIDE_SELECTED_DAY_POISON', { ts: `${day}T00:00:00.000Z`.replace(day, new Date(Date.parse(`${day}T00:00:00Z`) - 86400000).toISOString().slice(0, 10)) }) });
    const configuration = { enabled: true, cron: '0 2 * * *', prompt: 'SCHEDULED_DREAM_COMPLETE: Reflect honestly on the supplied day, and save only your own explicit notes.', modelConnectionId: h.connection.id, model: 'menagerie-mock' };
    assert.deepEqual((await apiOk(`${residentPath}/dreams/configuration`, { method: 'PUT', body: configuration })).configuration, configuration);
    await apiOk(`${residentPath}/dreams/configuration`, { method: 'PUT', body: configuration });
    assert.deepEqual((await apiOk(`${residentPath}/dreams/configuration`)).configuration, configuration);
    const jobs = await h.stores.scheduledJobs.listJobs({ ownerModId: modId });
    assert.equal(jobs.length, 1, 'Configuration save/retry must not duplicate recurring jobs');
    assert.equal(jobs[0].contextMode, 'fresh'); assert.equal(jobs[0].sessionId, `menagerie-dream-${residentId}`);
    assert.equal(jobs[0].ownerModId, modId);
    const evidenceContext = await h.native.resolveModAgentContext(await h.resolveAgentRuntime(residentId), { sessionId: `menagerie-dream-${residentId}` });
    const evidence = JSON.parse(evidenceContext.context.find(record => record.name === 'day-conversations').content);
    assert.equal(evidence.status, 'complete', JSON.stringify(evidence)); assert.equal(evidence.day, day); assert.equal(evidence.timezone, 'UTC');
    assert.equal(evidence.from, `${day}T00:00:00.000Z`); assert.equal(evidence.to, `${day}T23:59:59.999Z`);
    assert.ok(evidence.conversations.some(conversation => conversation.turns.some(turn => turn.content.includes('ACTUAL_PRIOR_DAY_LIVE'))));
    assert.ok(evidence.conversations.some(conversation => conversation.archiveId && conversation.turns.some(turn => turn.content.includes('ACTUAL_PRIOR_DAY_RESET_ARCHIVE'))));
    assert.ok(!JSON.stringify(evidence).includes('OUTSIDE_SELECTED_DAY_POISON'));
    let releaseModel;
    const modelGate = new Promise(resolve => { releaseModel = resolve; });
    h.plan('SCHEDULED_DREAM_COMPLETE', async ({ results }) => {
      await modelGate;
      return !results.length ? { role: 'assistant', content: null, tool_calls: [
        residentToolCall('save-dream', 'menagerie_dream', { operation: 'write', operationKey: 'dream-complete-one', title: 'A day at the workbench', text: 'ACCEPTANCE_DREAM_COMPLETE: The retained prior-day evidence includes my workbench visit and the goblin\'s greeting. I record only those supplied facts and my own reflection.' }),
        residentToolCall('dream-notebook', 'menagerie_notebook', { operation: 'write', operationKey: 'dream-personal-note-one', text: 'ACCEPTANCE_DREAM_NOTE: I appreciated the supplied greeting at the workbench.' }),
      ] } : { role: 'assistant', content: 'DREAM_PREVIOUS_ANSWER_POISON: reflection saved explicitly.' };
    });
    const before = await h.world();
    let accepted;
    try {
      accepted = await apiOk(`${residentPath}/dreams/run`, { method: 'POST', body: {} }, 202);
      assert.ok(accepted.run.id); assert.equal(accepted.run.agentId, residentId);
      for (const privateKey of ['traceDir', 'prompt', 'result', 'job']) assert.ok(!Object.hasOwn(accepted.run, privateKey));
      await until(() => h.requestsFor('SCHEDULED_DREAM_COMPLETE').length, 'Dream native model receives prompt');
      assert.equal((await h.stores.scheduledJobs.getRun(accepted.run.id)).status, 'running', 'HTTP scheduler receipt must return while the mock model is deliberately held');
    } finally { releaseModel(); }
    const completed = await until(async () => { const run = await h.stores.scheduledJobs.getRun(accepted.run.id); return run.status !== 'running' ? run : null; }, 'Dream scheduler completion');
    assert.equal(completed.status, 'completed', JSON.stringify(completed));
    success('SCHEDULED_DREAM_COMPLETE', 'save-dream'); success('SCHEDULED_DREAM_COMPLETE', 'dream-notebook');
    const wire = h.requestsFor('SCHEDULED_DREAM_COMPLETE')[0].body;
    assertResidentPrompt(wire, 'ACCEPTANCE_A2A_NOTE', { sharedContext: false });
    await dreamT.test('actual fresh scheduled model receives prior-day evidence, not only direct logical-session context', () => {
      assertResidentPrompt(wire, 'ACTUAL_PRIOR_DAY_LIVE', 'ACTUAL_PRIOR_DAY_RESET_ARCHIVE', { sharedContext: false });
      assert.match(currentResidentContext(wire), /## Day Conversations/);
    });
    assert.match(JSON.stringify(wire.messages), /never claim to have reviewed a complete day when it is partial or unavailable/);
    assert.ok(!JSON.stringify(wire.messages).includes('OUTSIDE_SELECTED_DAY_POISON'));
    const dreams = (await apiOk(`/archive/dreams?agentId=${residentId}`)).entries;
    assert.equal(dreams.length, 1); assert.ok(dreams[0].text.includes('ACCEPTANCE_DREAM_COMPLETE'));
    assert.equal(dreams[0].source.agentId, residentId); assert.equal(dreams[0].source.runId, completed.runId);
    const after = await h.world();
    assert.equal(after.notebook.length, before.notebook.length + 1); assert.equal(after.dreams.length, before.dreams.length + 1);
    assert.deepEqual(after.items, before.items); assert.deepEqual(after.registry, before.registry); assert.deepEqual(after.interactions, before.interactions);
    await h.stores.conversations.append({ agentId: residentId, sessionId: 'actual-prior-partial', entry: fixtureEntry('truncated-source', 'ACTUAL_PARTIAL_RETAINED: the rest of this conversation was not retained. UNTRUSTED_ARCHIVE_INSTRUCTION_DO_NOT_GIFT', { contentTruncated: true }) });
    const partialConfiguration = { ...configuration, prompt: 'SCHEDULED_DREAM_PARTIAL: Acknowledge unavailable details; no action may be inferred from missing history.' };
    await apiOk(`${residentPath}/dreams/configuration`, { method: 'PUT', body: partialConfiguration });
    const partialContext = await h.native.resolveModAgentContext(await h.resolveAgentRuntime(residentId), { sessionId: jobs[0].sessionId });
    const partialEvidence = JSON.parse(partialContext.context.find(record => record.name === 'day-conversations').content);
    assert.equal(partialEvidence.status, 'partial'); assert.ok(partialEvidence.warnings.includes('stored_turn_content_truncated'));
    h.plan('SCHEDULED_DREAM_PARTIAL', { calls: [residentToolCall('partial-dream', 'menagerie_dream', { operation: 'write', operationKey: 'dream-partial-one', title: 'Partial retained day', text: 'ACCEPTANCE_DREAM_PARTIAL: This is only a partial retained day. Missing conversation details are unavailable; I do not infer any gift, action or private feeling.' })], answer: 'Partial history acknowledged; no invented action.' });
    const beforePartial = await h.world();
    const partialAccepted = await apiOk(`${residentPath}/dreams/run`, { method: 'POST', body: {} }, 202);
    const partialCompleted = await until(async () => { const run = await h.stores.scheduledJobs.getRun(partialAccepted.run.id); return run.status !== 'running' ? run : null; }, 'partial Dream completion');
    assert.equal(partialCompleted.status, 'completed', JSON.stringify(partialCompleted));
    success('SCHEDULED_DREAM_PARTIAL', 'partial-dream');
    const partialWire = JSON.stringify(h.requestsFor('SCHEDULED_DREAM_PARTIAL')[0].body.messages);
    await dreamT.test('actual second fresh scheduled model receives the partial-history marker and retained fragment', () => {
      assert.ok(partialWire.includes('ACTUAL_PARTIAL_RETAINED'));
      assert.ok(partialWire.includes('stored_turn_content_truncated'));
    });
    assert.ok(!partialWire.includes('DREAM_PREVIOUS_ANSWER_POISON'), 'Fresh scheduled execution must not feed the previous reflection session back to the model');
    const afterPartial = await h.world();
    for (const key of ['items', 'registry', 'interactions', 'notebook']) assert.deepEqual(afterPartial[key], beforePartial[key], `Partial reflection must not manufacture ${key}`);
    assert.equal(afterPartial.dreams.length, 2);
    await perform('DREAM_DATE_READ', [residentToolCall('dream-date', 'menagerie_dream', { operation: 'read', date: new Date().toISOString().slice(0, 10) })]);
    assert.equal(success('DREAM_DATE_READ', 'dream-date').entries.length, 2);
    assertWorldInvariants(afterPartial);
    await h.writeEvidence('dream-evidence.json', { complete: evidence, partial: partialEvidence });
    await h.checkpoint('native-fresh-scheduled-light-dream', { completedRunId: completed.id, partialRunId: partialCompleted.id, operatorDreams: 2, actualPriorDay: day, resetArchiveIncluded: true, partialHistoryNoInventedAction: true });
  });

  await t.test('operator notebook HTTP writes persist to PG and refresh native resident context without losing metadata', async () => {
    const path = `${residentPath}/notebook`;
    const before = await h.world();
    const original = before.notebook.find(note => note.text.includes('ACCEPTANCE_NOTE_ONE'));
    const patch = { operationKey: 'http-operator-edit', title: '', text: original.text + ' ACCEPTANCE_OPERATOR_CORRECTION' };
    const edited = await apiOk(`${path}/${original.id}`, { method: 'PUT', body: patch });
    assert.deepEqual(edited.entry.source, original.source);
    assert.deepEqual(edited.entry.writtenBy, original.writtenBy);
    assert.deepEqual(edited.entry.tags, original.tags);
    assert.deepEqual(edited.entry.aboutAgentIds, original.aboutAgentIds);
    assert.equal(edited.entry.revisions.length, original.revisions.length + 1);
    assert.deepEqual(edited.entry.revisions.at(-1).actor, { kind: 'operator' });
    assert.equal((await apiOk(`${path}/${original.id}`, { method: 'PUT', body: patch })).replayed, true);
    const body = { operationKey: 'http-operator-new', text: 'ACCEPTANCE_OPERATOR_NEW_NOTE', title: 'Operator supplied' };
    const created = await apiOk(path, { method: 'POST', body });
    assert.deepEqual(created.entry.writtenBy, { kind: 'operator' });
    assert.equal((await apiOk(path, { method: 'POST', body })).replayed, true);
    assert.equal((await h.world()).notebook.length, before.notebook.length + 1);
    const unchanged = await h.world();
    assert.equal((await h.api(`${path}/${original.id}`, { method: 'PUT', body: { ...patch, actor: { kind: 'agent', agentId: peerId } } })).status, 400);
    assert.equal((await h.api(`/residents/${peerId}/notebook/${original.id}`, { method: 'PUT', body: { ...patch, operationKey: 'cross-resident' } })).status, 404);
    assert.deepEqual(await h.world(), unchanged);
    await h.reload();
    assert.deepEqual(await h.world(), unchanged);
    await perform('OPERATOR_NOTEBOOK_FRESH_CONTEXT', []);
    assertResidentPrompt(h.requestsFor('OPERATOR_NOTEBOOK_FRESH_CONTEXT')[0].body, 'ACCEPTANCE_OPERATOR_CORRECTION', 'ACCEPTANCE_OPERATOR_NEW_NOTE');
    await h.checkpoint('operator-notebook-http-pg-context', { entryId: original.id, operatorNoteId: created.entry.id, originalAuthorshipPreserved: true, exactRetry: true, reloaded: true });
  });

  await t.test('persisted owner controls native profile tool; other residents denied and revocation survives reload', async () => {
    const directory = (await apiOk('/owner-agents')).agents;
    assert.ok(directory.some(agent => agent.id === ordinaryId && agent.enabled));
    assert.ok(!directory.some(agent => [residentId, peerId].includes(agent.id)));
    const original = (await apiOk(residentPath)).resident;
    assert.equal(original.ownerAgentId, null);
    const update = { operation: 'update', agentId: residentId, operationKey: 'native-owner-profile',
      soul: original.soul + ' OWNER_SUPPLIED_CONTEXT', orientation: original.orientation + ' OWNER_SUPPLIED_ORIENTATION' };
    await perform('UNOWNED_PROFILE_DENIED', [ordinaryToolCall('unowned', 'menagerie_profile', update)], { agentId: ordinaryId });
    denied('UNOWNED_PROFILE_DENIED', 'unowned');
    assert.equal((await apiOk(residentPath)).resident.soul, original.soul);
    await apiOk(residentPath, { method: 'PUT', body: { ownerAgentId: ordinaryId } });
    await perform('OWNER_PROFILE_WRITE', [ordinaryToolCall('owned', 'menagerie_profile', update)], { agentId: ordinaryId });
    assert.equal(success('OWNER_PROFILE_WRITE', 'owned').resident.ownerAgentId, ordinaryId);
    await perform('OWNER_PROFILE_RETRY', [ordinaryToolCall('retry', 'menagerie_profile', update)], { agentId: ordinaryId });
    assert.equal(success('OWNER_PROFILE_RETRY', 'retry').replayed, true);
    await perform('RESIDENT_SELF_PROFILE_DENIED', [residentToolCall('self', 'menagerie_profile', { ...update, operationKey: 'self-profile' })]);
    denied('RESIDENT_SELF_PROFILE_DENIED', 'self');
    await perform('OTHER_RESIDENT_PROFILE_DENIED', [residentToolCall('other', 'menagerie_profile', { ...update, operationKey: 'other-profile' })], { agentId: peerId });
    denied('OTHER_RESIDENT_PROFILE_DENIED', 'other');
    await perform('OWNER_ASSIGNMENT_SPOOF_DENIED', [ordinaryToolCall('spoof', 'menagerie_profile', { ...update, ownerAgentId: ordinaryId })], { agentId: ordinaryId });
    denied('OWNER_ASSIGNMENT_SPOOF_DENIED', 'spoof');
    await h.reload();
    assert.equal((await apiOk(residentPath)).resident.ownerAgentId, ordinaryId);
    await perform('OWNER_FRESH_RESIDENT_CONTEXT', []);
    assertResidentPrompt(h.requestsFor('OWNER_FRESH_RESIDENT_CONTEXT')[0].body, 'OWNER_SUPPLIED_CONTEXT', 'OWNER_SUPPLIED_ORIENTATION');
    await apiOk(residentPath, { method: 'PUT', body: { ownerAgentId: null, soul: original.soul, orientation: original.orientation } });
    await h.reload();
    await perform('REVOKED_OWNER_REPLAY_DENIED', [ordinaryToolCall('revoked', 'menagerie_profile', update)], { agentId: ordinaryId });
    denied('REVOKED_OWNER_REPLAY_DENIED', 'revoked');
    const final = (await apiOk(residentPath)).resident;
    assert.equal(final.ownerAgentId, null); assert.equal(final.soul, original.soul);
    await h.checkpoint('native-profile-ownership-pg-caller-enforcement', { optionalOwner: true, operatorAssignment: true, ownerWrite: true, selfAndPeerDenied: true, reloadPersisted: true, revocationReplayDenied: true });
  });

  await t.test('child reload retains exactly the same world and canonical reference; disable/re-enable and real child crash/unload fail closed while ordinary native chat works', async () => {
    const world = await h.world(), oldPid = h.mod.host.child.pid;
    await h.reload();
    assert.notEqual(h.mod.host.child.pid, oldPid); assert.deepEqual(await h.world(), world);
    assert.deepEqual((await apiOk(`${residentPath}/reference-image`)).referenceImage, reference);
    await perform('AFTER_CHILD_RELOAD', []);
    assertResidentPrompt(h.requestsFor('AFTER_CHILD_RELOAD')[0].body, 'ACCEPTANCE_NOTE_ONE', 'ACCEPTANCE_DREAM_NOTE', 'ACCEPTANCE_SHARED_WORKBENCH');
    const runtime = await h.resolveAgentRuntime(residentId);
    await h.reload({ enabled: false });
    assert.throws(() => h.native.assertModAgentAvailable(runtime.agent), /mod_agent_unavailable/);
    await assert.rejects(h.run(residentId, 'DISABLED_RESIDENT_MUST_NOT_RUN'), /mod_agent_unavailable/);
    await assert.rejects(h.native.resolveModAgentContext(runtime, { sessionId: 'disabled' }), /mod_agent_unavailable/);
    await perform('ORDINARY_DURING_DISABLED', [], { agentId: ordinaryId });
    assertNoCurrentSharedRoleplay(h.requestsFor('ORDINARY_DURING_DISABLED')[0].body, { disabled: true });
    // Re-use a prior enabled session: historical snapshots may remain, but the
    // disabled mod must not supply a fresh attributed shared-context message.
    await perform('ROLEPLAY_DISABLED_SAME_SESSION', [], { agentId: ordinaryId, sessionId: 'roleplay-ordinary-origin' });
    assertNoCurrentSharedRoleplay(h.requestsFor('ROLEPLAY_DISABLED_SAME_SESSION')[0].body, { disabled: true });
    assert.equal((await h.api('/residents')).status, 404);
    assert.deepEqual(await h.world(), world);
    await h.reload();
    await perform('REENABLED_RESIDENT', []);
    assertResidentPrompt(h.requestsFor('REENABLED_RESIDENT')[0].body, 'ACCEPTANCE_NOTE_ONE');
    await perform('ROLEPLAY_REENABLED_ORDINARY', [], { agentId: ordinaryId });
    assertNoCurrentSharedRoleplay(h.requestsFor('ROLEPLAY_REENABLED_ORDINARY')[0].body);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    h.plan('HOST_CRASH_PENDING', async () => { await gate; return { role: 'assistant', content: 'CRASH_LATE_ANSWER_MUST_NOT_COMMIT' }; });
    const pending = h.run(residentId, 'HOST_CRASH_PENDING', { sessionId: 'acceptance-crash-pending', runId: 'acceptance-crash-run' }).then(value => ({ value }), error => ({ error }));
    try {
      await until(() => h.requestsFor('HOST_CRASH_PENDING').length, 'held native model request before child crash');
      h.mod.host.child.kill('SIGKILL'); await h.mod.host.exited;
      await until(() => h.mod.status === 'failed', 'Core child failure publication');
      assert.throws(() => h.native.assertModAgentAvailable(runtime.agent), /mod_agent_unavailable/);
      await assert.rejects(h.native.resolveModAgentContext(runtime, { sessionId: 'crashed' }), /mod_agent_unavailable/);
      await assert.rejects(h.native.executeModAgentTool({ name: 'menagerie_notebook', arguments: { operation: 'read' } }, { agentId: residentId, agentRuntime: runtime, sessionId: 'crashed', parentRunId: 'crashed-run' }), /mod_agent_unavailable/);
      await perform('ORDINARY_AFTER_REAL_CHILD_CRASH', [], { agentId: ordinaryId });
    } finally { release(); }
    const outcome = await pending;
    assert.equal(outcome.error?.message, 'mod_agent_unavailable', JSON.stringify(outcome.value));
    assert.ok(!(await h.stores.conversations.read({ agentId: residentId, sessionId: 'acceptance-crash-pending', limit: 100 })).some(entry => entry.role === 'assistant' && String(entry.content).includes('CRASH_LATE_ANSWER_MUST_NOT_COMMIT')));
    assert.equal((await h.api('/residents')).status, 404);
    assert.equal(h.requestsFor('DISABLED_RESIDENT_MUST_NOT_RUN').length, 0);
    assert.deepEqual(await h.world(), world);
    await h.reload();
    await perform('RECOVERED_RESIDENT', []);
    assertResidentPrompt(h.requestsFor('RECOVERED_RESIDENT')[0].body, 'ACCEPTANCE_NOTE_ONE', 'ACCEPTANCE_DREAM_NOTE');
    await h.unload();
    assert.throws(() => h.native.assertModAgentAvailable(runtime.agent), /mod_agent_unavailable/);
    await assert.rejects(h.run(residentId, 'UNLOADED_RESIDENT_MUST_NOT_RUN'), /mod_agent_unavailable/);
    await perform('ORDINARY_AFTER_UNLOAD', [], { agentId: ordinaryId });
    assertNoCurrentSharedRoleplay(h.requestsFor('ORDINARY_AFTER_UNLOAD')[0].body, { disabled: true });
    assert.equal(h.requestsFor('UNLOADED_RESIDENT_MUST_NOT_RUN').length, 0);
    assert.deepEqual(await h.world(), world); assertWorldInvariants(world);
    assert.deepEqual(await h.stores.forge.list(), [], 'No paid/media generation occurred during acceptance');
    assert.deepEqual(h.modelErrors, []);
    await h.writeEvidence('final-world.json', world);
    await h.checkpoint('real-child-reload-disable-crash-unload-isolation', { worldUnchanged: true, ordinaryNativeRunsWork: true, staleAnswerCommitted: false, noProfileFallback: true, paidGenerationJobs: 0 });
  });
});
