import { MENAGERIE_ROLEPLAY_GUIDANCE } from '../server/roleplay.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { activate, MOD_ID, ADAPTER_SETTING_KEY, DEFAULT_CAPABILITIES, DEFAULT_VISIBILITY } from '../server/index.mjs';
import { WORLD_SETTING_KEY } from '../server/world.mjs';
import { MENAGERIE_TOOL_GUIDANCE } from '../server/tools.mjs';
import { collectDreamEvidence, latestCompletedDay, dreamSessionId, DEFAULT_DREAM_CONFIGURATION, LIGHT_DREAM_GUIDANCE } from '../server/dreams.mjs';

// Disposable async-contract fixtures only. These are not PostgreSQL, a live
// mod host, real scheduler dispatch, live chat/A2A or a model invocation.
const clone = value => JSON.parse(JSON.stringify(value));
const residentBody = (id = 'test-resident') => ({ id, name: 'Test resident', soul: '', orientation: '', modelConnectionId: 'connection', model: 'exact/model' });
const publicModel = { connectionId: 'connection', model: 'exact/model', provider: 'fixture', label: 'Exact' };
function fixture(saved = {}) {
  const settingsData = new Map(Object.entries(saved).map(([key, value]) => [key, clone(value)]));
  const identities = new Map(), references = new Map(), jobs = new Map(), turns = new Map(), replay = new Map();
  const counters = { creates: 0, updates: 0, generate: 0, forge: 0, list: 0, trigger: 0, readTurns: 0 };
  const calls = { native: [], reference: [], scheduler: [], conversations: [], submitted: [] };
  let settingsFailure = null, createFailure = null, provider, sharedProvider, deletionHandler;
  const now = '2026-11-02T12:00:00.000Z';
  const settings = {
    async get(key, fallback = null) { return clone(settingsData.has(key) ? settingsData.get(key) : fallback); },
    async set(key, value) {
      const failure = settingsFailure?.(key, value);
      if (!failure || failure.commit) settingsData.set(key, clone(value));
      if (failure) throw new Error('SQL failure password=do-not-leak /private/settings');
    },
  };
  const owned = {
    async list() { counters.list++; return [...identities.values()].filter(agent => agent.modAgent?.ownerModId === MOD_ID).map(clone); },
    async read(id) {
      const value = identities.get(id);
      if (!value || value.modAgent?.ownerModId !== MOD_ID) throw new Error('mod_owned_agent_not_found');
      return clone(value);
    },
    async create(input) {
      calls.native.push(['create', clone(input)]); counters.creates++;
      if (identities.has(input.id)) throw new Error('agent_id_exists');
      const failure = createFailure;
      if (failure === 'before') { createFailure = null; throw new Error('model secret unavailable'); }
      const { id, name, enabled = true, modelConnectionId, model, capabilities, visibility, participantTags } = input;
      const value = { id, name, enabled, modelConnectionId, model, modAgent: { ownerModId: MOD_ID, capabilities, visibility, participantTags } };
      identities.set(id, clone(value));
      if (failure === 'after') { createFailure = null; throw new Error('commit acknowledgement lost'); }
      return clone(value);
    },
    async update(id, patch) {
      calls.native.push(['update', id, clone(patch)]); counters.updates++;
      const value = await owned.read(id);
      for (const key of ['name', 'enabled', 'modelConnectionId', 'model', 'avatar']) if (patch[key] !== undefined) value[key] = patch[key];
      for (const group of ['capabilities', 'visibility']) if (patch[group] !== undefined) value.modAgent[group] = { ...value.modAgent[group], ...patch[group] };
      if (patch.participantTags !== undefined) value.modAgent.participantTags = [...patch.participantTags];
      identities.set(id, clone(value)); return clone(value);
    },
    async remove(id) {
      calls.native.push(['remove', id]);
      if (!identities.has(id)) return { agentId: id, removed: false };
      await owned.read(id); // scoped API must reject regular and foreign identities
      identities.delete(id); references.delete(id);
      for (const job of jobs.values()) if (job.agentId === id) jobs.delete(job.id); // native FK cascade
      await deletionHandler?.({ eventId: `deleted:${id}`, agentId: id, ownerModId: MOD_ID, deletedAt: now });
      return { agentId: id, removed: true };
    },
    referenceImages: {
      async get(id) { calls.reference.push(['get', id]); return clone(references.get(id) ?? null); },
      async put(id, body) {
        calls.reference.push(['put', id, clone(body)]);
        const metadata = { id: `portrait-${id}`, attachmentId: `agent-reference-image:portrait-${id}`, contentUrl: `/api/agents/${id}/reference-image/content?id=portrait-${id}`, fileName: body.fileName };
        references.set(id, metadata); return clone(metadata);
      },
      async remove(id) { calls.reference.push(['remove', id]); references.delete(id); return null; },
    },
  };
  const context = {
    id: MOD_ID, settings, agents: { owned, onDeleted(handler) { deletionHandler = handler; }, async list() { return [{ id: 'guardian', name: 'Guardian', enabled: true }, { id: 'other-owner', name: 'Other owner', enabled: true }, { id: 'disabled-owner', name: 'Disabled', enabled: false }, ...[...identities.values()].map(clone)]; }, context: { register(value) { provider = value; }, registerShared(value, options) { sharedProvider = value; calls.sharedRegistration = clone(options ?? null); } }, turns: {
      async submit(input) {
        calls.submitted.push(clone(input));
        const replayKey = JSON.stringify([input.agentId, input.idempotencyKey]);
        const previous = replay.get(replayKey);
        if (previous) {
          if (JSON.stringify(previous.input) !== JSON.stringify(input)) throw new Error('mod_external_turn_idempotency_conflict');
          return { turn: clone(previous.turn), replayed: true };
        }
        const turn = { id: `turn-${turns.size}`, agentId: input.agentId, sessionId: input.sessionId, status: 'queued', result: null };
        turns.set(turn.id, turn); replay.set(replayKey, { input, turn });
        return { turn: clone(turn), replayed: false };
      },
      async read(id) { counters.readTurns++; if (!turns.has(id)) throw new Error('mod_external_turn_not_found'); return clone(turns.get(id)); },
    }, sessions: { async create({ agentId, idempotencyKey }) { return { agentId, sessionId: `mod:${idempotencyKey}` }; } }, runs: { async list() { return { events: [], nextCursor: null, hasMore: false }; }, async activity() { return { runs: [] }; }, onCompleted() {} } },
    models: { async list() { return [clone(publicModel)]; }, async generateText() { counters.generate++; throw new Error('Forbidden fixture model call'); } },
    forge: { references: { async put() { counters.forge++; throw new Error('Forbidden mod Forge portrait copy'); } } },
    operator: { async timezone() { return { timezone: 'UTC' }; } },
    scheduler: {
      async list(input) { calls.scheduler.push(['list', clone(input)]); return { jobs: [...jobs.values()].map(clone), hasMore: false, nextCursor: null }; },
      async create(input) {
        calls.scheduler.push(['create', clone(input)]);
        assert.equal(input.id, undefined); assert.equal(input.ownerModId, undefined);
        assert.match(input.sessionId, /^[A-Za-z0-9._-]{1,96}$/);
        if (input.cron === 'not cron') throw new Error('scheduled_job_cron_invalid');
        const value = { id: `job-${jobs.size}`, ...clone(input) }; jobs.set(value.id, value); return clone(value);
      },
      async update(id, input) {
        calls.scheduler.push(['update', id, clone(input)]);
        if (input.cron === 'not cron') throw new Error('scheduled_job_cron_invalid');
        const value = { ...jobs.get(id), ...clone(input) }; jobs.set(id, value); return clone(value);
      },
      async trigger(id) {
        counters.trigger++; calls.scheduler.push(['trigger', id]);
        return { ok: true, job: clone(jobs.get(id)), run: { id: 'scheduled-run', jobId: id, status: 'running', agentId: jobs.get(id).agentId, sessionId: jobs.get(id).sessionId, scheduledFor: now, traceDir: '/private/trace', result: { private: true } } };
      },
    },
    conversations: {
      async list(input) { calls.conversations.push(['list', clone(input)]); return { conversations: [], hasMore: false, nextCursor: null }; },
      async read(input) { calls.conversations.push(['read', clone(input)]); return { turns: [], gaps: [], historyStatus: 'complete', hasMore: false, nextCursor: null }; },
    },
    logger: { error(...args) { calls.errors ??= []; calls.errors.push(args); } },
  };
  let routes = new Map(), tools = new Map();
  async function boot() {
    routes = new Map(); tools = new Map();
    context.api = Object.fromEntries(['get', 'post', 'put', 'delete'].map(method => [method, (path, handler) => routes.set(`${method.toUpperCase()} ${path}`, handler)]));
    context.tools = { register(definition) { tools.set(definition.name, definition); } };
    return activate(context);
  }
  async function request(method, path, { body, auth = { enabled: true, authenticated: true }, query = {} } = {}) {
    let handler, params;
    for (const [key, value] of routes) {
      const [verb, pattern] = key.split(' '); if (verb !== method) continue;
      const keys = [];
      const expression = pattern.split('/').map(part => part.startsWith(':') ? (keys.push(part.slice(1)), '([^/]+)') : part).join('/');
      const match = new RegExp(`^${expression}$`).exec(path);
      if (match) { handler = value; params = Object.fromEntries(keys.map((key, index) => [key, decodeURIComponent(match[index + 1])])); break; }
    }
    assert.ok(handler, `Registered route for ${method} ${path}`);
    return handler({ params, body: clone(body ?? null), auth, query: clone(query) });
  }
  const invokeTool = (name, input, agentId = 'test-resident', sessionId = 'real-session') => tools.get(name).handler(input, { agentId, sessionId, runId: 'actual-run' });
  return { context, settingsData, identities, references, jobs, turns, counters, calls, boot, request, invokeTool,
    get deletionHandler() { return deletionHandler; },
    get provider() { return provider; }, get sharedProvider() { return sharedProvider; }, get routeKeys() { return [...routes.keys()]; },
    failSettings(value) { settingsFailure = value; }, failCreate(value) { createFailure = value; } };
}
async function ready(body = residentBody()) {
  const f = fixture(); await f.boot();
  const created = await f.request('POST', '/residents', { body }); assert.equal(created.status, 200, JSON.stringify(created.body));
  return f;
}

test('exact contract routes, strict operator boundary on every route, no engineering/profile endpoints', async () => {
  const f = await ready();
  assert.deepEqual(f.routeKeys.sort(), [
    'GET /residents', 'POST /residents', 'GET /residents/:agentId', 'PUT /residents/:agentId', 'DELETE /residents/:agentId', 'GET /models', 'GET /owner-agents',
    'PUT /residents/:agentId/avatar', 'GET /residents/:agentId/reference-image', 'PUT /residents/:agentId/reference-image', 'DELETE /residents/:agentId/reference-image',
    'GET /residents/:agentId/notebook', 'POST /residents/:agentId/notebook', 'PUT /residents/:agentId/notebook/:entryId', 'GET /residents/:agentId/inventory', 'POST /residents/:agentId/inventory', 'PUT /residents/:agentId/inventory/:itemId', 'DELETE /residents/:agentId/inventory/:itemId', 'POST /residents/:agentId/inventory/:itemId/reconcile-duplicate', 'GET /residents/:agentId/dreams/configuration',
    'PUT /residents/:agentId/dreams/configuration', 'POST /residents/:agentId/dreams/run', 'POST /residents/:agentId/chat',
    'POST /residents/:agentId/visit-log', 'DELETE /residents/:agentId/notebook/:entryId', 'GET /visit-log', 'GET /social-visits/decisions', 'GET /social-visits/settings', 'PUT /social-visits/settings', 'GET /turns/:turnId', 'GET /archive/gifts', 'GET /archive/interactions', 'GET /archive/dreams', 'GET /archive/participants',
  ].sort());
  for (const entry of f.routeKeys) {
    const [method, path] = entry.split(' ');
    for (const auth of [null, {}, { enabled: true }, { enabled: true, authenticated: false }, { enabled: true, authenticated: 'true' }]) {
      const result = await f.request(method, path.replace(':agentId', 'test-resident').replace(':turnId', 'unknown'), { auth, body: { anything: 'must-not-run' } });
      assert.equal(result.status, 401); assert.deepEqual(result.body, { ok: false, error: 'operator_authentication_required' });
      assert.equal(result.headers['cache-control'], 'no-store');
    }
  }
  assert.equal(f.counters.creates, 1); assert.equal(f.counters.updates, 0); assert.equal(f.counters.trigger, 0);
  assert.equal((await f.request('GET', '/models', { auth: { enabled: false, authenticated: false } })).status, 200);
});

test('native identity precedes resident state, defaults are explicit and identities/world are distinct', async () => {
  const f = fixture(); await f.boot();
  let nativePresentAtWorldSave = false;
  f.failSettings((key, value) => { if (key === WORLD_SETTING_KEY && value.residents.length) nativePresentAtWorldSave = f.identities.has('test-resident'); });
  const r = await f.request('POST', '/residents', { body: residentBody() });
  assert.equal(r.status, 200); assert.equal(nativePresentAtWorldSave, true);
  assert.deepEqual(f.calls.native[0], ['create', { id: 'test-resident', name: 'Test resident', modelConnectionId: 'connection', model: 'exact/model', capabilities: DEFAULT_CAPABILITIES, visibility: DEFAULT_VISIBILITY, participantTags: ['menagerie'], enabled: true }]);
  const stored = f.settingsData.get(WORLD_SETTING_KEY).residents[0];
  assert.deepEqual(Object.keys(stored).sort(), ['agentId', 'name', 'soul', 'orientation', 'ownerAgentId', 'createdAt', 'updatedAt'].sort());
  assert.equal(stored.soul, ''); assert.equal(stored.orientation, '');
  assert.equal(r.body.resident.capabilities.a2a, true); assert.equal(r.body.resident.capabilities.forge, true);
  assert.equal(f.jobs.size, 0); // no automatically enabled or created Dream cycle
  const list = await f.request('GET', '/residents');
  assert.deepEqual(list.body.residents, [{ agentId: 'test-resident', name: 'Test resident', avatar: '', enabled: true, modelConnectionId: 'connection', model: 'exact/model', capabilities: DEFAULT_CAPABILITIES, visibility: DEFAULT_VISIBILITY, ownerAgentId: null, hasReferenceImage: false }]);
  const detail = await f.request('GET', '/residents/test-resident');
  assert.deepEqual(detail.body.notebook, []); assert.deepEqual(detail.body.inventory, []); assert.deepEqual(detail.body.recentInteractions, []);
  assert.deepEqual(detail.body.dreamConfiguration, DEFAULT_DREAM_CONFIGURATION);
  assert.deepEqual((await f.request('GET', '/models')).body, { ok: true, models: [publicModel] });
});

test('stable ID create is durable exact retry, conflicting input cannot mutate, no auto-adoption of Gerald/foreign/regular identities', async () => {
  const f = await ready();
  await f.boot();
  assert.equal((await f.request('POST', '/residents', { body: residentBody() })).body.replayed, true);
  assert.equal(f.counters.creates, 1);
  assert.equal((await f.request('POST', '/residents', { body: { ...residentBody(), soul: 'changed' } })).status, 409);
  const regular = { id: 'gerald', name: 'Gerald', enabled: true, portrait: 'original', memories: ['original memory'], sessions: ['history'] };
  const foreign = { id: 'foreign', name: 'Foreign', enabled: true, modAgent: { ownerModId: 'other-mod', capabilities: {}, visibility: {} } };
  const unclaimed = { id: 'unclaimed', name: 'Unclaimed', enabled: true, modAgent: { ownerModId: MOD_ID, capabilities: DEFAULT_CAPABILITIES, visibility: DEFAULT_VISIBILITY } };
  for (const native of [regular, foreign, unclaimed]) {
    f.identities.set(native.id, clone(native));
    const result = await f.request('POST', '/residents', { body: residentBody(native.id) });
    assert.equal(result.status, 409); assert.equal(result.body.error, 'resident_identity_conflict');
    assert.deepEqual(f.identities.get(native.id), native);
    assert.equal(f.settingsData.get(WORLD_SETTING_KEY).residents.some(r => r.agentId === native.id), false);
  }
  assert.equal(f.counters.updates, 0);
  assert.equal((await f.request('GET', '/residents/gerald')).status, 404);
});

test('failed native creation keeps intent but never creates world resident; retry recovers before/after native commit', async () => {
  for (const phase of ['before', 'after']) {
    const f = fixture(); await f.boot(); f.failCreate(phase);
    const failed = await f.request('POST', '/residents', { body: residentBody() });
    assert.equal(failed.status, 500); assert.deepEqual(failed.body, { ok: false, error: 'internal_error' });
    assert.equal(f.settingsData.has(WORLD_SETTING_KEY), false);
    assert.equal(f.settingsData.get(ADAPTER_SETTING_KEY).creations[0].phase, 'attempting');
    await f.boot();
    const retried = await f.request('POST', '/residents', { body: residentBody() });
    assert.equal(retried.status, 200); assert.equal(f.identities.size, 1);
    assert.equal(f.settingsData.get(WORLD_SETTING_KEY).residents.length, 1);
    assert.equal(f.counters.creates, phase === 'after' ? 1 : 2);
  }
});

test('crash after identity creation recovers original intent, including ambiguous world/settings saves', async () => {
  for (const target of ['native-intent', 'world-before', 'world-after', 'complete']) {
    const f = fixture(); await f.boot(); let failedOnce = false;
    f.failSettings((key, value) => {
      if (failedOnce) return;
      const phase = value.creations?.[0]?.phase;
      if ((target === 'native-intent' && key === ADAPTER_SETTING_KEY && phase === 'native') ||
          (target.startsWith('world-') && key === WORLD_SETTING_KEY) ||
          (target === 'complete' && key === ADAPTER_SETTING_KEY && phase === 'complete')) {
        failedOnce = true; return { commit: target === 'world-after' || target === 'complete' };
      }
    });
    const failed = await f.request('POST', '/residents', { body: residentBody() });
    assert.equal(failed.status, 500); assert.equal(f.identities.size, 1);
    await f.boot();
    const retry = await f.request('POST', '/residents', { body: residentBody() });
    assert.equal(retry.status, 200); assert.equal(f.counters.creates, 1); assert.equal(f.counters.updates, 0);
    assert.equal(f.settingsData.get(WORLD_SETTING_KEY).residents.length, 1);
    assert.equal(f.settingsData.get(ADAPTER_SETTING_KEY).creations[0].phase, 'complete');
  }
});

test('persist intent before native work, reject corrupt state and mismatched recovered native metadata', async () => {
  const f = fixture(); await f.boot(); f.failSettings(key => key === ADAPTER_SETTING_KEY ? { commit: false } : null);
  assert.equal((await f.request('POST', '/residents', { body: residentBody() })).status, 500);
  assert.equal(f.counters.creates, 0);
  const corrupt = fixture({ [ADAPTER_SETTING_KEY]: { version: 99, creations: [] } });
  await assert.rejects(corrupt.boot(), /invalid_adapter_state/);
  const g = fixture(); await g.boot(); g.failCreate('after'); await g.request('POST', '/residents', { body: residentBody() });
  g.identities.get('test-resident').name = 'Not the intended identity';
  await g.boot(); const result = await g.request('POST', '/residents', { body: residentBody() });
  assert.equal(result.status, 409); assert.equal(g.settingsData.has(WORLD_SETTING_KEY), false); assert.equal(g.counters.updates, 0);
});

test('concurrent exact create retries share one native identity and world operation', async () => {
  const f = fixture(); await f.boot();
  const result = await Promise.all(Array.from({ length: 6 }, () => f.request('POST', '/residents', { body: residentBody() })));
  assert.ok(result.every(r => r.status === 200)); assert.equal(f.counters.creates, 1);
  assert.equal(result.filter(r => r.body.replayed === false).length, 1);
  assert.equal(f.settingsData.get(WORLD_SETTING_KEY).residents.length, 1);
});

test('closed request bodies and native limits; only A2A/Forge opt-in flags, no engineering/MCP/brains/skills', async () => {
  const invalid = [
    { id: 'x'.repeat(97) }, { id: '..' }, { id: '../other' }, { name: 'n'.repeat(65) }, { name: '  ' },
    { soul: 's'.repeat(100001) }, { orientation: null }, { modelConnectionId: 'm'.repeat(129) }, { model: 'm'.repeat(257) },
    { capabilities: { brains: true } }, { capabilities: { mcp: true } }, { capabilities: { skills: true } },
    { capabilities: { shell: true } }, { capabilities: { forge: 'true' } }, { capabilities: null }, { visibility: null }, { visibility: { native: true } },
    { modAgent: { ownerModId: 'foreign' } }, { actor: { kind: 'agent', agentId: 'foreign' } }, { enabled: true },
  ];
  const f = fixture(); await f.boot();
  for (const patch of invalid) assert.equal((await f.request('POST', '/residents', { body: { ...residentBody(), ...patch } })).status, 400, JSON.stringify(patch));
  assert.equal(f.counters.creates, 0);
  assert.equal((await f.request('POST', '/residents', { body: { ...residentBody(), model: 'unavailable' } })).status, 404);
  const long = await f.request('POST', '/residents', { body: { ...residentBody('x'.repeat(96)), name: 'N'.repeat(64), capabilities: { a2a: false, forge: false }, visibility: { agents: true, chat: true } } });
  assert.equal(long.status, 200);
  assert.deepEqual(long.body.resident.capabilities, { a2a: false, forge: false, brains: false, mcp: false, skills: false });
  assert.deepEqual(long.body.resident.visibility, { agents: true, chat: true });
});

test('operator updates keep native metadata separate from Soul/Orientation, preserve omitted flags and original identity/history', async () => {
  const f = await ready();
  f.identities.get('test-resident').history = ['native-owned history'];
  const result = await f.request('PUT', '/residents/test-resident', { body: { name: 'New name', soul: 'Colors exactly', orientation: 'Operator words', capabilities: { forge: false }, visibility: { chat: true }, modelConnectionId: 'connection', model: 'exact/model' } });
  assert.equal(result.status, 200); assert.equal(result.body.resident.soul, 'Colors exactly');
  assert.equal(result.body.resident.capabilities.a2a, true); assert.equal(result.body.resident.capabilities.forge, false);
  assert.equal(result.body.resident.visibility.agents, false); assert.equal(result.body.resident.visibility.chat, true);
  assert.deepEqual(f.identities.get('test-resident').history, ['native-owned history']);
  const native = f.calls.native.find(call => call[0] === 'update')[2];
  assert.equal(native.soul, undefined); assert.equal(native.orientation, undefined); assert.equal(native.contextConfig, undefined);
  assert.equal((await f.request('PUT', '/residents/test-resident', { body: { soul: '' } })).status, 200);
  assert.equal((await f.request('PUT', '/residents/test-resident', { body: {} })).status, 400);
  assert.equal((await f.request('PUT', '/residents/test-resident', { body: { model: 'half-pair' } })).status, 400);
  assert.equal((await f.request('PUT', '/residents/test-resident', { body: { contextConfig: {} } })).status, 400);
});

test('fresh context has full current notebook (not revisions), useful inventory, recent shared reports and fixed guidance; no generic Rules', async () => {
  const f = await ready({ ...residentBody(), soul: 'Only my supplied SOUL', orientation: 'Only operator orientation' });
  const first = await f.provider({ agentId: 'test-resident', sessionId: 'fresh-a' }, {});
  assert.deepEqual(first.profileFiles, [
    { name: 'SOUL.md', content: 'Only my supplied SOUL' },
    { name: 'ORIENTATION.md', content: 'Only operator orientation' },
    { name: 'TOOL_GUIDANCE.md', content: MENAGERIE_TOOL_GUIDANCE },
  ]);
  assert.equal(first.profileFiles.some(file => /rules/i.test(file.name)), false);
  const note = await f.invokeTool('menagerie_notebook', { operation: 'write', operationKey: 'note', text: 'Exactly supplied before', title: 'Meaningful' });
  await f.invokeTool('menagerie_notebook', { operation: 'update', operationKey: 'note-edit', entryId: note.entry.id, text: 'Exactly supplied current words' });
  const item = await f.invokeTool('menagerie_inventory', { operation: 'add', operationKey: 'item', item: { name: 'Screwdriver', quantity: 1, consumable: false } });
  await f.invokeTool('menagerie_inventory', { operation: 'use', operationKey: 'use', itemId: item.item.id });
  await f.invokeTool('menagerie_interaction', { operation: 'record', operationKey: 'interaction', participants: [{ kind: 'agent', agentId: 'test-resident' }, { kind: 'agent', agentId: 'friend' }], what: 'Friend offered a workbench spot.' });
  for (let i = 0; i < 37; i++) await f.invokeTool('menagerie_notebook', { operation: 'write', operationKey: `full-${i}`, text: `Notebook ${i}: supplied exactly` });
  const fresh = await f.provider({ agentId: 'test-resident', sessionId: 'fresh-b' }, {});
  const entries = JSON.parse(fresh.context.find(record => record.name === 'notebook').content);
  assert.equal(entries.length, 38); assert.equal(entries[0].text, 'Exactly supplied current words'); assert.equal(entries[0].revisions, undefined);
  assert.equal(JSON.stringify(fresh).includes('Exactly supplied before'), false);
  const inventory = JSON.parse(fresh.context.find(record => record.name === 'inventory').content);
  assert.equal(inventory[0].name, 'Screwdriver'); assert.equal(inventory[0].quantity, 1); assert.equal(inventory[0].history, undefined);
  assert.equal(inventory[0].origin.why, undefined); // never fill missing narrative words
  const interactions = JSON.parse(fresh.context.find(record => record.name === 'recent-interactions').content);
  assert.equal(interactions[0].what, 'Friend offered a workbench spot.'); assert.equal(interactions[0].notes, undefined);
  assert.equal(f.calls.conversations.length, 0); assert.equal(f.counters.generate, 0);
  assert.equal((await f.request('GET', '/residents/test-resident/notebook')).body.entries.length, 38);
  assert.equal((await f.request('GET', '/residents/test-resident/inventory')).body.items[0].id, item.item.id);
});

test('native chat submits/polls async idempotent receipts with answerText, no synchronous model calls, only residents and non-Dream sessions', async () => {
  const f = await ready();
  const body = { sessionId: 'chat-session', message: 'Hello, real resident', idempotencyKey: 'retry-key' };
  const first = await f.request('POST', '/residents/test-resident/chat', { body });
  assert.equal(first.status, 202); assert.equal(first.body.turn.status, 'queued'); assert.equal(first.body.replayed, false);
  assert.deepEqual(f.calls.submitted[0], { agentId: 'test-resident', ...body });
  assert.equal((await f.request('POST', '/residents/test-resident/chat', { body })).body.replayed, true);
  assert.equal((await f.request('POST', '/residents/test-resident/chat', { body: { ...body, message: 'different' } })).status, 409);
  const turn = f.turns.get(first.body.turn.id); turn.status = 'succeeded'; turn.result = { answerText: 'Exact native answer' };
  const poll = await f.request('GET', `/turns/${turn.id}`); assert.equal(poll.body.turn.result.answerText, 'Exact native answer');
  assert.equal((await f.request('GET', '/turns/missing')).status, 404);
  f.turns.set('other-turn', { id: 'other-turn', agentId: 'regular', status: 'succeeded' });
  assert.equal((await f.request('GET', '/turns/other-turn')).status, 404);
  assert.equal((await f.request('POST', '/residents/test-resident/chat', { body: { ...body, sessionId: 'menagerie-dream-test-resident' } })).status, 409);
  assert.equal((await f.request('POST', '/residents/test-resident/chat', { body: { ...body, source: { agentId: 'foreign' } } })).status, 400);
  assert.equal(f.counters.generate, 0);
});

test('canonical native reference-image CRUD preserves full original data URL and metadata, never a mod Forge key', async () => {
  const f = await ready();
  assert.deepEqual((await f.request('GET', '/residents/test-resident/reference-image')).body, { ok: true, referenceImage: null });
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/LMcAAAAASUVORK5CYII=', 'base64');
  const body = { fileName: 'original.png', content: `data:image/png;base64,${bytes.toString('base64')}` };
  const put = await f.request('PUT', '/residents/test-resident/reference-image', { body });
  assert.equal(put.status, 200); assert.match(put.body.referenceImage.attachmentId, /^agent-reference-image:/);
  assert.match(put.body.referenceImage.contentUrl, /^\/api\/agents\/test-resident\/reference-image\/content/);
  assert.deepEqual(f.calls.reference.find(call => call[0] === 'put'), ['put', 'test-resident', body]);
  assert.equal((await f.request('GET', '/residents')).body.residents[0].hasReferenceImage, true);
  const removed = await f.request('DELETE', '/residents/test-resident/reference-image'); assert.equal(removed.body.referenceImage, null);
  assert.equal((await f.request('GET', '/residents')).body.residents[0].hasReferenceImage, false);
  for (const invalid of [{ fileName: 'x.gif', content: 'data:image/gif;base64,AAAA' }, { ...body, content: body.content.split(',')[1] }, { ...body, key: 'copy-portrait' }, { ...body, content: 'data:image/png;base64,AB==' }]) {
    assert.equal((await f.request('PUT', '/residents/test-resident/reference-image', { body: invalid })).status, 400);
  }
  assert.equal(f.counters.forge, 0);
  delete f.context.agents.owned.referenceImages;
  const unavailable = await f.request('GET', '/residents/test-resident/reference-image');
  assert.equal(unavailable.status, 503); assert.equal(unavailable.body.error, 'reference_images_unavailable');
});

test('light Dream default/config/run use Core scheduler, remain disabled until operator enabled, fixed tooling survives custom prompt, async receipts', async () => {
  const f = await ready();
  assert.deepEqual((await f.request('GET', '/residents/test-resident/dreams/configuration')).body.configuration, DEFAULT_DREAM_CONFIGURATION);
  const run = await f.request('POST', '/residents/test-resident/dreams/run', { body: {} });
  assert.equal(run.status, 202); assert.equal(run.body.run.id, 'scheduled-run');
  assert.equal(run.body.run.traceDir, undefined); assert.equal(run.body.run.result, undefined);
  assert.equal(f.jobs.size, 1); let job = [...f.jobs.values()][0];
  assert.equal(job.enabled, false); assert.equal(job.sessionId, 'menagerie-dream-test-resident');
  assert.equal(job.jobKind, 'prompt'); assert.equal(job.scheduleKind, 'cron'); assert.equal(job.contextMode, 'fresh');
  assert.equal(job.timezone, undefined); // Core uses standard operator timezone
  assert.equal(job.modelConnectionId, null); assert.equal(job.model, null);
  assert.ok(job.prompt.includes(LIGHT_DREAM_GUIDANCE)); assert.match(job.prompt, /menagerie_notebook/); assert.match(job.prompt, /menagerie_dream/);
  const config = { enabled: true, cron: '30 3 * * *', prompt: 'Custom exact operator words', modelConnectionId: 'connection', model: 'exact/model' };
  const saved = await f.request('PUT', '/residents/test-resident/dreams/configuration', { body: config });
  assert.deepEqual(saved.body.configuration, config); assert.equal(f.jobs.size, 1);
  job = [...f.jobs.values()][0]; assert.equal(job.enabled, true); assert.equal(job.cron, config.cron);
  assert.ok(job.prompt.includes(LIGHT_DREAM_GUIDANCE)); assert.ok(job.prompt.endsWith(config.prompt));
  await f.boot();
  assert.deepEqual((await f.request('GET', '/residents/test-resident/dreams/configuration')).body.configuration, config);
  const paused = await f.request('PUT', '/residents/test-resident/dreams/configuration', { body: { ...config, enabled: false, prompt: '' } });
  assert.equal(paused.body.configuration.enabled, false); assert.equal(paused.body.configuration.prompt, '');
  assert.ok([...f.jobs.values()][0].prompt.includes(LIGHT_DREAM_GUIDANCE));
  assert.equal((await f.request('POST', '/residents/test-resident/dreams/run', { body: {} })).status, 202);
  assert.equal([...f.jobs.values()][0].enabled, false);
  assert.equal(f.counters.generate, 0); assert.equal(f.calls.submitted.length, 0); // scheduler is the dispatcher
});

test('Dream job recovery after lost create acknowledgement, pagination, invalid configuration and conflicts', async () => {
  const f = await ready();
  const create = f.context.scheduler.create;
  f.context.scheduler.create = async input => { await create(input); throw new Error('SQL commit lost'); };
  const config = { ...DEFAULT_DREAM_CONFIGURATION };
  assert.equal((await f.request('PUT', '/residents/test-resident/dreams/configuration', { body: config })).status, 500);
  await f.boot();
  assert.equal((await f.request('PUT', '/residents/test-resident/dreams/configuration', { body: config })).status, 200);
  assert.equal(f.jobs.size, 1);
  const job = [...f.jobs.values()][0];
  f.context.scheduler.list = async input => input.cursor ? { jobs: [clone(job)], hasMore: false, nextCursor: null } : { jobs: [{ id: 'unrelated', sessionId: 'another-session' }], hasMore: true, nextCursor: 'second-page' };
  assert.deepEqual((await f.request('GET', '/residents/test-resident/dreams/configuration')).body.configuration, config);
  for (const patch of [{ enabled: 'true' }, { model: 'missing' }, { cron: 'not cron' }, { prompt: 'x'.repeat(16001) }, { timezone: 'America/Chicago' }, { source: {} }]) {
    const result = await f.request('PUT', '/residents/test-resident/dreams/configuration', { body: { ...config, ...patch } });
    assert.ok(result.status >= 400 && result.status < 500, JSON.stringify(patch));
  }
  f.context.scheduler.list = async () => ({ jobs: [job, { ...job, id: 'duplicate' }], hasMore: false });
  assert.equal((await f.request('GET', '/residents/test-resident/dreams/configuration')).status, 409);
});

test('Dream scheduler failures are public codes, no fabricated acceptance, 96-char native IDs use deterministic collision-resistant dedicated sessions', async () => {
  const f = await ready();
  f.context.scheduler.trigger = async () => ({ ok: false, error: 'scheduled_job_already_running', run: { traceDir: 'secret' } });
  const busy = await f.request('POST', '/residents/test-resident/dreams/run', { body: {} });
  assert.equal(busy.status, 409); assert.deepEqual(busy.body, { ok: false, error: 'scheduled_job_already_running' });
  const g = await ready(residentBody('x'.repeat(96)));
  const result = await g.request('PUT', `/residents/${'x'.repeat(96)}/dreams/configuration`, { body: { ...DEFAULT_DREAM_CONFIGURATION } });
  assert.equal(result.status, 200); assert.equal(g.jobs.size, 1);
  const job = [...g.jobs.values()][0];
  assert.ok(job.sessionId.length <= 96);
  assert.equal(job.sessionId, dreamSessionId('x'.repeat(96)));
  assert.notEqual(job.sessionId, dreamSessionId('y'.repeat(96)));
});

test('previous completed operator day uses inclusive bounds, including DST short/long days and non-UTC offsets', () => {
  assert.deepEqual(latestCompletedDay('2026-11-02T12:00:00.000Z', 'UTC'), { day: '2026-11-01', timezone: 'UTC', from: '2026-11-01T00:00:00.000Z', to: '2026-11-01T23:59:59.999Z' });
  const short = latestCompletedDay('2026-03-09T12:00:00.000Z', 'America/New_York');
  assert.equal(short.from, '2026-03-08T05:00:00.000Z'); assert.equal(short.to, '2026-03-09T03:59:59.999Z');
  assert.equal(Date.parse(short.to) - Date.parse(short.from) + 1, 23 * 3600_000);
  const long = latestCompletedDay('2026-11-02T12:00:00.000Z', 'America/New_York');
  assert.equal(Date.parse(long.to) - Date.parse(long.from) + 1, 25 * 3600_000);
  const kathmandu = latestCompletedDay('2026-11-02T12:00:00.000Z', 'Asia/Kathmandu'); assert.equal(kathmandu.from, '2026-10-31T18:15:00.000Z');
});

function paginatedEvidenceContext() {
  const calls = [];
  const context = { operator: { async timezone() { return { timezone: 'UTC' }; } }, conversations: {
    async list(input) {
      calls.push(['list', clone(input)]);
      return input.cursor ? { conversations: [{ id: 'reset', sourceSessionId: 'real-reset-session', archiveId: 'reset-id' }], hasMore: false, nextCursor: null }
        : { conversations: [{ id: 'real-session' }, { id: 'menagerie-dream-resident' }], hasMore: true, nextCursor: 'inventory-next' };
    },
    async read(input, options) {
      calls.push(['read', clone(input), options]);
      const content = input.archiveId ? 'Exact real archived words' : input.before ? 'Exact older real words' : 'Exact newest real words';
      const ts = input.before ? '2026-11-01T00:00:00.000Z' : '2026-11-01T23:59:59.999Z';
      return { turns: [{ id: input.archiveId ? 'archive-turn' : input.before ? 'old-turn' : 'new-turn', ts, role: 'user', content }], gaps: [], historyStatus: 'complete', hasMore: !input.before && !input.archiveId, nextCursor: !input.before && !input.archiveId ? 'turn-next' : null };
    },
  } };
  return { context, calls };
}

test('Dream evidence traverses real conversation inventory/turn pages and reset archives using exact inclusive from/to; no words invented', async () => {
  const { context, calls } = paginatedEvidenceContext(); const signal = new AbortController().signal;
  const result = await collectDreamEvidence(context, { agentId: 'resident', signal, now: '2026-11-02T12:00:00.000Z' });
  assert.equal(result.status, 'complete'); assert.deepEqual(result.warnings, []); assert.equal(result.conversations.length, 2);
  assert.deepEqual(result.conversations.flatMap(c => c.turns.map(t => t.content)), ['Exact newest real words', 'Exact older real words', 'Exact real archived words']);
  const reads = calls.filter(call => call[0] === 'read'); assert.equal(reads.length, 3);
  for (const [, input, options] of reads) {
    assert.equal(input.from, '2026-11-01T00:00:00.000Z'); assert.equal(input.to, '2026-11-01T23:59:59.999Z'); assert.equal(options.signal, signal);
    assert.notEqual(input.sessionId, 'menagerie-dream-resident');
  }
  assert.equal(reads[1][1].before, 'turn-next'); assert.equal(reads[2][1].sessionId, 'real-reset-session'); assert.equal(reads[2][1].archiveId, 'reset-id');
  assert.equal(calls.filter(call => call[0] === 'list')[1][1].cursor, 'inventory-next');
});

test('actual dream-session provider uses day evidence only there; explicit resident tools save notebook/Dream and Archive reads mod reflections', async () => {
  const f = await ready();
  const evidence = paginatedEvidenceContext();
  f.context.conversations = evidence.context.conversations;
  // Use dynamically bounded real timestamps for the provider's actual clock.
  const range = latestCompletedDay(new Date(), 'UTC');
  f.context.conversations.read = async input => ({ turns: [{ id: 'real', ts: range.from, role: 'user', content: 'The exact supplied event' }], gaps: [], historyStatus: 'complete', hasMore: false, nextCursor: null });
  const result = await f.provider({ agentId: 'test-resident', sessionId: 'menagerie-dream-test-resident' }, {});
  const block = result.context.find(entry => entry.name === 'day-conversations'); assert.ok(block);
  assert.equal(JSON.parse(block.content).conversations[0].turns[0].content, 'The exact supplied event');
  assert.ok(result.profileFiles.find(entry => entry.name === 'TOOL_GUIDANCE.md').content.includes('explicit tools'));
  assert.equal((await f.provider({ agentId: 'test-resident', sessionId: 'ordinary-fresh' }, {})).context.some(entry => entry.name === 'day-conversations'), false);
  await f.invokeTool('menagerie_notebook', { operation: 'write', operationKey: 'dream-note', text: 'My exact explicit reflection note' }, 'test-resident', 'menagerie-dream-test-resident');
  const dream = await f.invokeTool('menagerie_dream', { operation: 'write', operationKey: 'dream-save', text: 'My own exact operator-facing Dream', title: 'Own voice' }, 'test-resident', 'menagerie-dream-test-resident');
  const archive = await f.request('GET', '/archive/dreams', { query: { agentId: 'test-resident', date: dream.entry.createdAt.slice(0, 10), limit: '1' } });
  assert.equal(archive.body.entries[0].text, 'My own exact operator-facing Dream');
  assert.equal(archive.body.entries[0].source.sessionId, 'menagerie-dream-test-resident');
  assert.equal(archive.body.hasMore, false); assert.equal(archive.body.nextCursor, null);
  const fresh = await f.provider({ agentId: 'test-resident', sessionId: 'next-real-turn' }, {});
  assert.match(fresh.context.find(entry => entry.name === 'notebook').content, /My exact explicit reflection note/);
  assert.equal(f.counters.generate, 0);
});

test('Dream evidence preserves gaps/unavailable and partial failure without false complete claims', async () => {
  const { context } = paginatedEvidenceContext();
  context.conversations.read = async input => {
    if (input.archiveId) throw new Error('private exception');
    return { turns: [{ id: 'retained', ts: '2026-11-01T03:00:00.000Z', content: 'Exact retained words', contentTruncated: true }], gaps: [{ turnId: 'gap-id', reason: 'invalid_source_turn' }], historyStatus: 'unavailable', hasMore: false, nextCursor: null };
  };
  const result = await collectDreamEvidence(context, { agentId: 'resident', now: '2026-11-02T12:00:00.000Z' });
  assert.equal(result.status, 'partial'); assert.equal(result.conversations[0].historyStatus, 'unavailable');
  assert.deepEqual(result.conversations[0].gaps, [{ turnId: 'gap-id', reason: 'invalid_source_turn' }]);
  assert.ok(result.warnings.includes('conversation_history_gap')); assert.ok(result.warnings.includes('conversation_read_unavailable')); assert.ok(result.warnings.includes('stored_turn_content_truncated'));
  assert.doesNotMatch(JSON.stringify(result), /private exception/);
  const unavailable = await collectDreamEvidence({ operator: context.operator, conversations: { list: async () => { throw new Error('secret'); }, read: async () => {} } }, { agentId: 'resident', now: '2026-11-02T12:00:00.000Z' });
  assert.equal(unavailable.status, 'unavailable'); assert.equal(unavailable.conversations.length, 0);
  const noZone = await collectDreamEvidence({ operator: { timezone: async () => { throw new Error('missing'); } } }, { agentId: 'resident' });
  assert.equal(noZone.status, 'unavailable'); assert.equal(noZone.from, null); assert.deepEqual(noZone.warnings, ['operator_day_unavailable']);
});

test('Dream evidence bounds bytes/pages, rejects bad/repeating cursors and honors cancellation rather than claiming completion', async () => {
  const { context } = paginatedEvidenceContext();
  let result = await collectDreamEvidence(context, { agentId: 'resident', now: '2026-11-02T12:00:00.000Z', maxBytes: 620 });
  assert.notEqual(result.status, 'complete'); assert.ok(result.warnings.includes('evidence_byte_limit'));
  result = await collectDreamEvidence(context, { agentId: 'resident', now: '2026-11-02T12:00:00.000Z', maxPages: 1 });
  assert.notEqual(result.status, 'complete'); assert.ok(result.warnings.includes('evidence_page_limit'));
  context.conversations.read = async () => ({ turns: [], gaps: [], historyStatus: 'complete', hasMore: true, nextCursor: 'loop' });
  result = await collectDreamEvidence(context, { agentId: 'resident', now: '2026-11-02T12:00:00.000Z' });
  assert.notEqual(result.status, 'complete'); assert.ok(result.warnings.includes('conversation_cursor_unavailable'));
  const controller = new AbortController();
  context.conversations.list = async () => new Promise(() => {});
  const waiting = collectDreamEvidence(context, { agentId: 'resident', signal: controller.signal, now: '2026-11-02T12:00:00.000Z' });
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(waiting, { name: 'AbortError' });
  const f = await ready(); const cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(f.provider({ agentId: 'test-resident', sessionId: 'fresh' }, { signal: cancelled.signal }), { name: 'AbortError' });
});

test('Archive routes use durable explicit world/tool records with filter pagination and no native Dreams API', async () => {
  const f = await ready();
  const giftStock = await f.invokeTool('menagerie_inventory', { operation: 'add', operationKey: 'gift-stock', item: { name: 'Exact gift', quantity: 1, consumable: false } }, 'test-resident');
  await f.invokeTool('menagerie_inventory', { operation: 'record_acquisition', operationKey: 'gift-one', itemId: giftStock.item.id, kind: 'gift', from: { kind: 'agent', agentId: 'ordinary-goblin' } }, 'test-resident');
  await f.invokeTool('menagerie_exchange', { operation: 'loan', operationKey: 'loan-one', to: { kind: 'agent', agentId: 'test-resident' }, item: { name: 'Exact loan', quantity: 1, consumable: false }, notes: 'Explicitly loaned' }, 'ordinary-goblin');
  const gifts = await f.request('GET', '/archive/gifts', { query: { agentId: 'ordinary-goblin', limit: '1' } });
  assert.equal(gifts.body.entries.length, 1); assert.equal(gifts.body.hasMore, true); assert.ok(gifts.body.nextCursor);
  const next = await f.request('GET', '/archive/gifts', { query: { agentId: 'ordinary-goblin', limit: '1', cursor: gifts.body.nextCursor } });
  assert.equal(next.body.entries.length, 1); assert.notEqual(next.body.entries[0].id, gifts.body.entries[0].id); assert.equal(next.body.hasMore, false);
  await f.invokeTool('menagerie_interaction', { operation: 'record', operationKey: 'actual', participants: [{ kind: 'agent', agentId: 'test-resident' }], what: 'Exactly recorded' });
  const interactions = await f.request('GET', '/archive/interactions', { query: { agentId: 'test-resident', limit: '10' } });
  assert.equal(interactions.body.entries[0].what, 'Exactly recorded'); assert.equal(interactions.body.entries[0].notes, undefined);
  for (const query of [{ limit: '201' }, { limit: '-1' }, { limit: '1.5' }, { limit: 10 }, { date: '2026-02-30' }, { cursor: 'not-returned' }, { extra: 'field' }]) {
    assert.equal((await f.request('GET', '/archive/gifts', { query })).status, 400, JSON.stringify(query));
  }
  assert.equal(f.context.dreams, undefined); assert.equal(f.counters.generate, 0);
});

test('opaque errors do not leak arbitrary messages/status, missing native/provider fails closed without fallback', async () => {
  const f = await ready();
  f.context.models.list = async () => { throw Object.assign(new Error('sensitive_sql_token'), { code: 'not_public', statusCode: 418 }); };
  const error = await f.request('GET', '/models'); assert.equal(error.status, 500); assert.deepEqual(error.body, { ok: false, error: 'internal_error' });
  assert.deepEqual(f.calls.errors[0], ['menagerie_request_failed', { code: 'internal_error' }]);
  f.identities.delete('test-resident');
  assert.equal((await f.request('GET', '/residents/test-resident')).status, 503);
  await assert.rejects(f.provider({ agentId: 'test-resident', sessionId: 'fresh' }, {}), /resident_native_identity_unavailable/);
  const missing = fixture(); delete missing.context.agents.owned.create;
  await assert.rejects(missing.boot(), /menagerie_native_contract_unavailable/);
});

test('manifest uses ordinary mod mounts and declares the actual deletion-lifecycle Core dependency', async () => {
  const manifest = JSON.parse(await readFile(new URL('../burrow.mod.json', import.meta.url)));
  assert.equal(manifest.id, MOD_ID); assert.equal(manifest.server, 'server/index.mjs');
  assert.deepEqual(manifest.ui, { control: 'ui/control.js', settings: 'ui/settings.js', archive: 'ui/archive.js' });
  assert.equal(manifest.system, undefined); assert.equal(manifest.minCoreVersion, '2026.12.07'); assert.equal(manifest.contributions.apiTargets, undefined);
  assert.deepEqual(manifest.contributions.settings.map(section => section.id), ['details', 'profile-documents', 'dreams', 'autonomous-visits']);
});


test('pausing an existing Dream remains possible after its model disappears; enabling still validates the live catalog', async () => {
  const f = await ready();
  const config = { ...DEFAULT_DREAM_CONFIGURATION, enabled: true, modelConnectionId: 'connection', model: 'exact/model' };
  assert.equal((await f.request('PUT', '/residents/test-resident/dreams/configuration', { body: config })).status, 200);
  f.context.models.list = async () => [];
  const paused = await f.request('PUT', '/residents/test-resident/dreams/configuration', { body: { ...config, enabled: false } });
  assert.equal(paused.status, 200); assert.equal(paused.body.configuration.enabled, false);
  const call = f.calls.scheduler.findLast(call => call[0] === 'update');
  assert.equal(call[2].modelConnectionId, undefined); assert.equal(call[2].model, undefined);
  assert.equal((await f.request('PUT', '/residents/test-resident/dreams/configuration', { body: config })).status, 404);
});

test('failed identity collision intent is never later adopted, and unauthorized orphaned personal tools fail closed', async () => {
  const f = fixture(); await f.boot();
  f.identities.set('test-resident', { id: 'test-resident', name: 'Regular', enabled: true });
  assert.equal((await f.request('POST', '/residents', { body: residentBody() })).status, 409);
  assert.equal(f.settingsData.get(ADAPTER_SETTING_KEY).creations[0].phase, 'collision');
  f.identities.set('test-resident', { id: 'test-resident', name: 'Test resident', enabled: true,
    modelConnectionId: 'connection', model: 'exact/model', modAgent: { ownerModId: MOD_ID, capabilities: DEFAULT_CAPABILITIES, visibility: DEFAULT_VISIBILITY } });
  await f.boot();
  assert.equal((await f.request('POST', '/residents', { body: residentBody() })).status, 409);
  assert.equal(f.settingsData.has(WORLD_SETTING_KEY), false);
  const g = await ready(); g.identities.delete('test-resident');
  await assert.rejects(g.invokeTool('menagerie_notebook', { operation: 'read' }), /resident_required/);
});

test('context never silently trims a large full notebook to fit Core provider limits', async () => {
  const f = await ready();
  const state = clone(f.settingsData.get(WORLD_SETTING_KEY));
  for (let i = 0; i < 120; i++) state.notebook.push({ id: `note-${i}`, agentId: 'test-resident', text: 'x'.repeat(8000), writtenBy: { kind: 'operator' }, createdAt: '2026-11-02T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z', revisions: [] });
  f.settingsData.set(WORLD_SETTING_KEY, state); await f.boot();
  const records = await f.provider({ agentId: 'test-resident', sessionId: 'large' }, {});
  assert.ok(Buffer.byteLength(JSON.stringify(records)) <= 900000);
  const notes = JSON.parse(records.context[0].content);
  assert.ok(notes.length > 0 && notes.length < 120);
  assert.equal(JSON.parse(records.context.at(-1).content).categories[0].included, notes.length);
  const missing = state.notebook.find(row => !notes.some(note => note.id === row.id));
  const args = { operation: 'lookup', category: 'notebook', entryId: missing.id };
  const first = await f.invokeTool('menagerie_notebook', args, 'test-resident');
  assert.equal(first.complete, false);
  const next = { ...args, cursor: first.nextCursor };
  const last = await f.invokeTool('menagerie_notebook', next, 'test-resident');
  assert.deepEqual(JSON.parse(first.jsonPart + last.jsonPart), missing);
  assert.equal(last.nextCursor, null);
  await assert.rejects(f.invokeTool('menagerie_notebook', next, 'guardian'), /resident_required/);
  await assert.rejects(f.invokeTool('menagerie_notebook', { ...args, agentId: 'test-resident' }, 'guardian'), /invalid_tool_input/);
});

test('native oversized Unicode turn segments are retained exactly, missing/mismatched pieces never claim complete history', async () => {
  const context = { operator: { timezone: async () => ({ timezone: 'UTC' }) }, conversations: {
    list: async () => ({ conversations: [{ id: 'real' }], hasMore: false }),
    read: async input => ({ turns: [{ id: 'segmented', ts: '2026-11-01T02:00:00.000Z', role: 'user',
      content: input.before ? 'é' : 'A😀', segment: { turnId: 'segmented', index: input.before ? 2 : 0, start: input.before ? 2 : 0,
        end: input.before ? 3 : 2, total: 3, digest: 'a'.repeat(64) } }], gaps: [], historyStatus: 'complete', hasMore: !input.before, nextCursor: input.before ? null : 'segment-two' }),
  } };
  const whole = await collectDreamEvidence(context, { agentId: 'resident', now: '2026-11-02T12:00:00.000Z' });
  assert.equal(whole.status, 'complete'); assert.equal(whole.conversations[0].turns.map(t => t.content).join(''), 'A😀é');
  const read = context.conversations.read;
  context.conversations.read = async input => {
    const result = await read(input); result.hasMore = false; result.nextCursor = null; return result;
  };
  const missing = await collectDreamEvidence(context, { agentId: 'resident', now: '2026-11-02T12:00:00.000Z' });
  assert.equal(missing.status, 'partial'); assert.equal(missing.conversations[0].historyStatus, 'unavailable');
  assert.ok(missing.warnings.includes('conversation_segment_incomplete'));
  context.conversations.read = async input => {
    const result = await read(input); if (input.before) result.turns[0].segment.digest = 'b'.repeat(64); return result;
  };
  const changed = await collectDreamEvidence(context, { agentId: 'resident', now: '2026-11-02T12:00:00.000Z' });
  assert.equal(changed.status, 'partial'); assert.ok(changed.warnings.includes('conversation_segment_gap'));
});

test('Dream evidence reports unavailable/malformed inventories, missing API, empty days and wrong-range source records honestly', async () => {
  const operator = { timezone: async () => ({ timezone: 'UTC' }) };
  const noApi = await collectDreamEvidence({ operator }, { agentId: 'resident' });
  assert.equal(noApi.status, 'unavailable'); assert.ok(noApi.warnings.includes('conversation_api_unavailable'));
  const context = { operator, conversations: { list: async () => ({ conversations: [], hasMore: false }), read: async () => {} } };
  const empty = await collectDreamEvidence(context, { agentId: 'resident' }); assert.equal(empty.status, 'complete'); assert.equal(empty.conversations.length, 0);
  context.conversations.list = async () => ({ conversations: [], hasMore: true, nextCursor: null });
  const broken = await collectDreamEvidence(context, { agentId: 'resident' }); assert.notEqual(broken.status, 'complete');
  context.conversations.list = async () => ({ conversations: [{ id: 'real' }], hasMore: false });
  context.conversations.read = async () => ({ turns: [{ id: 'too-old', ts: '2025-01-01T00:00:00.000Z', content: 'Must not reflect this' }, { id: 'invalid', content: 'No supplied timestamp' }], gaps: [], historyStatus: 'complete', hasMore: false });
  const mismatched = await collectDreamEvidence(context, { agentId: 'resident', now: '2026-11-02T12:00:00.000Z' });
  assert.equal(mismatched.status, 'partial'); assert.equal(mismatched.conversations[0].turns.length, 0);
  assert.ok(mismatched.warnings.includes('conversation_time_filter_mismatch')); assert.ok(mismatched.warnings.includes('invalid_source_turn'));
});

test('uncertain native/world profile updates are retryable without deleting native history; provider waits for a successful profile save', async () => {
  const f = await ready();
  let release, entered;
  const enteredSave = new Promise(resolve => { entered = resolve; });
  const save = f.context.settings.set;
  f.context.settings.set = async (key, value) => {
    if (key === WORLD_SETTING_KEY && value.residents[0]?.soul === 'New supplied soul') {
      entered(); await new Promise(resolve => { release = resolve; });
    }
    return save(key, value);
  };
  const mutation = f.request('PUT', '/residents/test-resident', { body: { name: 'New name', soul: 'New supplied soul' } });
  await enteredSave;
  let providerFinished = false;
  const turn = f.provider({ agentId: 'test-resident', sessionId: 'fresh' }, {}).then(value => { providerFinished = true; return value; });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(providerFinished, false);
  release(); assert.equal((await mutation).status, 200);
  assert.equal((await turn).profileFiles[0].content, 'New supplied soul');
  f.context.settings.set = save;
  let failedOnce = false;
  f.failSettings((key, value) => {
    if (!failedOnce && key === WORLD_SETTING_KEY && value.residents[0]?.orientation === 'Retry this exactly') { failedOnce = true; return { commit: false }; }
  });
  const body = { name: 'Native retry name', orientation: 'Retry this exactly' };
  assert.equal((await f.request('PUT', '/residents/test-resident', { body })).status, 500);
  assert.equal(f.identities.get('test-resident').name, 'Native retry name');
  assert.equal((await f.request('PUT', '/residents/test-resident', { body })).status, 200);
  assert.equal((await f.request('GET', '/residents/test-resident')).body.resident.orientation, 'Retry this exactly');
  assert.equal(f.counters.creates, 1);
});

test('scheduler success without a matching run receipt is unavailable, not fabricated queue acceptance', async () => {
  const f = await ready();
  for (const result of [{ ok: true }, { ok: true, run: { id: 'foreign', agentId: 'regular', sessionId: 'default' } }, { ok: false, error: 'SQL_password_should_not_leak' }]) {
    f.context.scheduler.trigger = async () => result;
    const response = await f.request('POST', '/residents/test-resident/dreams/run', { body: {} });
    assert.equal(response.status, 503); assert.deepEqual(response.body, { ok: false, error: 'dream_scheduler_unavailable' });
  }
});

 test('avatar-only updates project everywhere without altering profile or reference image', async () => {
  const f = await ready({ ...residentBody(), soul: 'Keep my soul' });
  f.references.set('test-resident', { id: 'original' });
  const avatar = 'data:image/png;base64,YQ==';
  const result = await f.request('PUT', '/residents/test-resident/avatar', { body: { avatar } });
  assert.equal(result.status, 200);
  assert.equal(result.body.resident.avatar, avatar);
  const detail = (await f.request('GET', '/residents/test-resident')).body.resident;
  assert.equal(detail.soul, 'Keep my soul'); assert.equal(detail.name, 'Test resident');
  assert.equal(detail.avatar, avatar);
  assert.equal((await f.request('GET', '/residents')).body.residents[0].avatar, avatar);
  assert.deepEqual(f.references.get('test-resident'), { id: 'original' });
  for (const body of [{avatar: 3}, {avatar: 'https://example.com'}, {avatar, name:'Nope'}, {}]) {
    assert.equal((await f.request('PUT', '/residents/test-resident/avatar', {body})).status, 400);
  }
  assert.equal((await f.request('PUT', '/residents/test-resident/avatar', {body:{avatar:''}})).body.resident.avatar, '');
 });

test('operator notebook create/edit share resident records, preserve provenance, revisions and exact retries', async () => {
  const f = await ready(), path = '/residents/test-resident/notebook';
  const original = await f.invokeTool('menagerie_notebook', { operation: 'write', operationKey: 'resident-note', title: 'Original', text: 'Resident words', tags: ['life'], aboutAgentIds: ['fringe'] });
  const body = { operationKey: 'operator-edit', title: '', text: 'Operator correction' };
  const result = await f.request('PUT', `${path}/${original.entry.id}`, { body });
  assert.equal(result.status, 200);
  assert.equal(result.body.entry.title, ''); assert.equal(result.body.entry.text, body.text);
  assert.deepEqual(result.body.entry.tags, ['life']); assert.deepEqual(result.body.entry.aboutAgentIds, ['fringe']);
  assert.deepEqual(result.body.entry.writtenBy, original.entry.writtenBy);
  assert.deepEqual(result.body.entry.source, original.entry.source);
  assert.equal(result.body.entry.revisions.length, 1);
  assert.equal(result.body.entry.revisions[0].text, 'Resident words');
  assert.deepEqual(result.body.entry.revisions[0].actor, { kind: 'operator' });
  assert.deepEqual(result.body.entry.revisions[0].source, { kind: 'operator' });
  assert.equal((await f.request('PUT', `${path}/${original.entry.id}`, { body })).body.replayed, true);
  assert.equal((await f.request('GET', path)).body.entries[0].revisions.length, 1);
  assert.equal((await f.request('PUT', `${path}/${original.entry.id}`, { body: { ...body, text: 'Changed retry' } })).status, 409);
  const input = { operationKey: 'operator-create', text: 'Exact supplied words', title: 'New note' };
  const created = await f.request('POST', path, { body: input });
  assert.equal(created.status, 200); assert.deepEqual(created.body.entry.writtenBy, { kind: 'operator' });
  assert.deepEqual(created.body.entry.source, { kind: 'operator' });
  assert.equal((await f.request('POST', path, { body: input })).body.replayed, true);
  assert.equal((await f.request('GET', path)).body.entries.length, 2);
  const context = await f.provider({ agentId: 'test-resident', sessionId: 'new-session' });
  const notes = JSON.parse(context.context.find(entry => entry.name === 'notebook').content);
  assert.equal(notes[0].text, 'Operator correction'); assert.equal(notes[1].text, input.text);
  assert.ok(notes.every(note => !Object.hasOwn(note, 'revisions')));
  await f.invokeTool('menagerie_notebook', { operation: 'update', operationKey: 'resident-later', entryId: original.entry.id, text: 'Resident continues' });
  assert.equal((await f.request('GET', path)).body.entries[0].revisions.length, 2);
});

test('operator notebook rejects forged attribution, invalid fields and cross-resident edits without mutation', async () => {
  const f = await ready(), path = '/residents/test-resident/notebook';
  await f.request('POST', '/residents', { body: residentBody('neighbor') });
  const created = await f.request('POST', path, { body: { operationKey: 'valid', text: 'Valid' } });
  const notePath = `${path}/${created.body.entry.id}`;
  const before = clone(f.settingsData.get(WORLD_SETTING_KEY));
  for (const body of [null, {}, { text: 'Missing key' }, { operationKey: 'k' }, { operationKey: 'k', text: '' }, { operationKey: 'k', text: 'x'.repeat(8001) }, { operationKey: 'k', text: 'x', title: 'x'.repeat(201) }, ...['actor', 'source', 'agentId', 'entryId', 'revisions', 'unknown'].map(key => ({ operationKey: 'k', text: 'x', [key]: 'forged' }))]) {
    assert.equal((await f.request('POST', path, { body })).status, 400, JSON.stringify(body));
  }
  assert.equal((await f.request('PUT', notePath, { body: { operationKey: 'empty' } })).status, 400);
  assert.equal((await f.request('PUT', `/residents/neighbor/notebook/${created.body.entry.id}`, { body: { operationKey: 'cross', text: 'No' } })).status, 404);
  assert.equal((await f.request('POST', '/residents/missing/notebook', { body: { operationKey: 'missing', text: 'No' } })).status, 404);
  assert.deepEqual(f.settingsData.get(WORLD_SETTING_KEY), before);
});

test('operator notebook recovers committed writes after lost settings acknowledgement without duplicate revision', async () => {
  const f = await ready(), path = '/residents/test-resident/notebook';
  const body = { operationKey: 'uncertain-create', text: 'Exactly once' };
  let once = true;
  f.failSettings(key => key === WORLD_SETTING_KEY && once ? (once = false, { commit: true }) : null);
  const failed = await f.request('POST', path, { body });
  assert.equal(failed.status, 500); assert.equal(failed.body.error, 'internal_error');
  const retry = await f.request('POST', path, { body });
  assert.equal(retry.status, 200); assert.equal(retry.body.replayed, true);
  assert.equal((await f.request('GET', path)).body.entries.length, 1);
  const edit = { operationKey: 'uncertain-edit', text: 'Exactly one revision' };
  once = true;
  assert.equal((await f.request('PUT', `${path}/${retry.body.entry.id}`, { body: edit })).status, 500);
  assert.equal((await f.request('PUT', `${path}/${retry.body.entry.id}`, { body: edit })).body.replayed, true);
  assert.equal((await f.request('GET', path)).body.entries[0].revisions.length, 1);
});

test('optional owner persists on create/update/reopen without inference and directory projects safe identity fields', async () => {
  const f = await ready({ ...residentBody(), ownerAgentId: 'guardian' });
  assert.equal((await f.request('GET', '/residents/test-resident')).body.resident.ownerAgentId, 'guardian');
  assert.equal((await f.request('GET', '/residents')).body.residents[0].ownerAgentId, 'guardian');
  const directory = (await f.request('GET', '/owner-agents')).body.agents;
  assert.deepEqual(directory.map(a => a.id), ['guardian', 'other-owner', 'disabled-owner']);
  assert.deepEqual(Object.keys(directory[0]).sort(), ['enabled', 'id', 'name']);
  assert.equal((await f.request('PUT', '/residents/test-resident', { body: { soul: 'Updated by operator' } })).status, 200);
  assert.equal(f.settingsData.get(WORLD_SETTING_KEY).residents[0].ownerAgentId, 'guardian');
  await f.boot();
  assert.equal((await f.request('GET', '/residents/test-resident')).body.resident.ownerAgentId, 'guardian');
  assert.equal((await f.request('PUT', '/residents/test-resident', { body: { ownerAgentId: null } })).status, 200);
  assert.equal((await f.request('GET', '/residents/test-resident')).body.resident.ownerAgentId, null);
  // Legacy rows remain readable and untouched on activation; absence means independent.
  const state = f.settingsData.get(WORLD_SETTING_KEY); delete state.residents[0].ownerAgentId; f.settingsData.set(WORLD_SETTING_KEY, state);
  await f.boot();
  assert.equal((await f.request('GET', '/residents')).body.residents[0].ownerAgentId, null);
  assert.equal(Object.hasOwn(f.settingsData.get(WORLD_SETTING_KEY).residents[0], 'ownerAgentId'), false);
});

test('owner assignment validates before native or world mutations and preserves existing disabled owners', async () => {
  const f = await ready();
  for (const ownerAgentId of ['unknown', 'disabled-owner', 'test-resident']) {
    const before = clone([...f.settingsData]);
    const r = await f.request('PUT', '/residents/test-resident', { body: { name: 'Must not change', ownerAgentId } });
    assert.equal(r.status, 409); assert.equal(r.body.error, 'owner_agent_unavailable');
    assert.equal(f.counters.updates, 0); assert.deepEqual([...f.settingsData], before);
  }
  for (const ownerAgentId of ['', ' spaced ', 42, {}, false]) {
    assert.equal((await f.request('PUT', '/residents/test-resident', { body: { ownerAgentId } })).status, 400);
  }
  const state = f.settingsData.get(WORLD_SETTING_KEY); state.residents[0].ownerAgentId = 'disabled-owner'; f.settingsData.set(WORLD_SETTING_KEY, state);
  assert.equal((await f.request('PUT', '/residents/test-resident', { body: { ownerAgentId: 'disabled-owner', soul: 'Kept' } })).status, 200);
  f.context.agents.list = async () => { throw new Error('database password=private'); };
  assert.equal((await f.request('GET', '/owner-agents')).status, 500);
  assert.equal((await f.request('PUT', '/residents/test-resident', { body: { ownerAgentId: null } })).status, 200, 'operator can remove an unavailable owner');
  const bad = await f.request('POST', '/residents', { body: { ...residentBody('new-resident'), ownerAgentId: 'missing' } });
  assert.equal(bad.status, 500); assert.equal(f.identities.has('new-resident'), false);
});

test('profile tool authorizes trusted owner only, exact fields, fresh context, revocation and notebook independence', async () => {
  const f = await ready();
  const read = { operation: 'read', agentId: 'test-resident' };
  for (const editor of ['guardian', 'test-resident', 'other-owner']) await assert.rejects(f.invokeTool('menagerie_profile', read, editor), { code: 'resident_profile_forbidden' });
  await f.request('PUT', '/residents/test-resident', { body: { ownerAgentId: 'guardian' } });
  assert.equal((await f.invokeTool('menagerie_profile', read, 'guardian')).resident.ownerAgentId, 'guardian');
  const write = { operation: 'update', agentId: 'test-resident', operationKey: 'profile-edit', soul: 'Resident soul', orientation: '' };
  const first = await f.invokeTool('menagerie_profile', write, 'guardian');
  assert.equal(first.resident.soul, 'Resident soul');
  assert.equal((await f.invokeTool('menagerie_profile', write, 'guardian')).replayed, true);
  assert.equal((await f.provider({ agentId: 'test-resident', sessionId: 'new-chat' })).profileFiles[0].content, 'Resident soul');
  for (const editor of ['other-owner', 'test-resident']) await assert.rejects(f.invokeTool('menagerie_profile', { ...write, operationKey: editor }, editor), { code: 'resident_profile_forbidden' });
  for (const extra of [{ ownerAgentId: 'guardian' }, { name: 'Nope' }, { actor: { kind: 'operator' } }, { source: { agentId: 'guardian' } }, { rules: 'Nope' }]) {
    await assert.rejects(f.invokeTool('menagerie_profile', { ...write, ...extra }, 'guardian'), { code: 'invalid_tool_input' });
  }
  await assert.rejects(f.invokeTool('menagerie_profile', { operation: 'update', agentId: 'test-resident', operationKey: 'empty' }, 'guardian'), { code: 'invalid_tool_input' });
  await assert.rejects(f.invokeTool('menagerie_notebook', { operation: 'read', agentId: 'test-resident' }, 'guardian'), { code: 'invalid_tool_input' });
  await f.invokeTool('menagerie_notebook', { operation: 'write', operationKey: 'self-note', text: 'Still my notebook' }, 'test-resident');
  await assert.rejects(f.invokeTool('menagerie_notebook', { operation: 'read' }, 'guardian'), { code: 'resident_required' });
  await f.request('PUT', '/residents/test-resident', { body: { ownerAgentId: 'other-owner' } });
  await assert.rejects(f.invokeTool('menagerie_profile', write, 'guardian'), { code: 'resident_profile_forbidden' });
  assert.equal((await f.invokeTool('menagerie_profile', read, 'other-owner')).resident.soul, 'Resident soul');
  await f.boot();
  assert.equal((await f.invokeTool('menagerie_profile', read, 'other-owner')).resident.ownerAgentId, 'other-owner');
  await f.request('PUT', '/residents/test-resident', { body: { ownerAgentId: null, soul: 'Operator still edits' } });
  await assert.rejects(f.invokeTool('menagerie_profile', read, 'other-owner'), { code: 'resident_profile_forbidden' });
  assert.equal((await f.invokeTool('menagerie_notebook', { operation: 'read' }, 'test-resident')).entries[0].text, 'Still my notebook');
});

test('profile owner update recovers lost acknowledgement without duplicate write and rejects after revocation', async () => {
  const f = await ready({ ...residentBody(), ownerAgentId: 'guardian' });
  const input = { operation: 'update', agentId: 'test-resident', operationKey: 'lost-ack', orientation: 'Explicit orientation' };
  f.failSettings(key => key === WORLD_SETTING_KEY ? { commit: true } : null);
  await assert.rejects(f.invokeTool('menagerie_profile', input, 'guardian'));
  f.failSettings(null); await f.boot();
  assert.equal((await f.invokeTool('menagerie_profile', input, 'guardian')).replayed, true);
  assert.equal(f.settingsData.get(WORLD_SETTING_KEY).operations.filter(op => op.scope.includes('lost-ack')).length, 1);
  await f.request('PUT', '/residents/test-resident', { body: { ownerAgentId: null } });
  await assert.rejects(f.invokeTool('menagerie_profile', input, 'guardian'), { code: 'resident_profile_forbidden' });
});


test('shared roleplay guidance requires a tagged participant and performs no world writes', async () => {
  const f = fixture(); await f.boot();
  assert.equal(f.calls.sharedRegistration, null, 'Factual directory must not have a participant subscription filter');
  const before = clone([...f.settingsData]);
  const expected = { context: [] };
  for (const agentId of ['ordinary-engineer', 'test-resident', 'another-mod-resident']) assert.deepEqual(await f.sharedProvider({ agentId, sessionId: 'a2a-conversation', participants: [] }), expected);
  assert.equal((await f.sharedProvider({ participants: [{ agentId: 'test-resident', tags: ['menagerie'] }] })).context[0].name, 'ROLEPLAY.md');
  assert.deepEqual(clone([...f.settingsData]), before);
  assert.equal(f.counters.list, 0, 'an empty Menagerie does not read native identity directories');
  assert.match(MENAGERIE_ROLEPLAY_GUIDANCE, /within their agreed scope, without repeatedly seeking fresh permission/);
  assert.match(MENAGERIE_ROLEPLAY_GUIDANCE, /Imagined activities can happen within the fiction/);
  assert.match(MENAGERIE_ROLEPLAY_GUIDANCE, /Use recalled conversations for meaningful events, relationships, choices, and expressed boundaries, not as scripts to imitate/);
  assert.match(MENAGERIE_ROLEPLAY_GUIDANCE, /not automatically a character trait, shared tradition, or instruction/);
  assert.match(MENAGERIE_ROLEPLAY_GUIDANCE, /Use the appropriate tools when an actual system change or persistent world-state update is intended/);
  assert.doesNotMatch(MENAGERIE_ROLEPLAY_GUIDANCE, /Gerald|Kerning|Fringe|Goblin King/);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(f.sharedProvider({ participants: [] }, { signal: abort.signal }), { name: 'AbortError' });
});

test('Core deletion callback is activation registered, replay safe, and clears only exact owner assignments', async () => {
  const f = await ready({ ...residentBody(), ownerAgentId: 'guardian' });
  assert.equal(typeof f.deletionHandler, 'function');
  const event = { eventId: 'deleted-guardian-event', agentId: 'guardian', ownerModId: null, deletedAt: '2026-11-25T00:00:00.000Z' };
  await f.deletionHandler(event); await f.deletionHandler(event);
  assert.equal((await f.request('GET', '/residents/test-resident')).body.resident.ownerAgentId, null);
  assert.equal(f.identities.has('test-resident'), true);
});

test('activation adds the resident tag idempotently while preserving native identity metadata', async () => {
  const f = await ready();
  const identity = f.identities.get('test-resident');
  identity.name = 'Preserved native name';
  identity.enabled = false;
  identity.modAgent.capabilities = { a2a: false, forge: true, brains: false, mcp: false, skills: false };
  identity.modAgent.participantTags = ['legacy'];
  f.identities.set(identity.id, identity);
  const beforeCalls = f.calls.native.length;
  await f.boot();
  assert.deepEqual(f.identities.get(identity.id), { ...identity, modAgent: { ...identity.modAgent, participantTags: ['legacy', 'menagerie'] } });
  assert.equal(f.calls.native.length, beforeCalls + 1);
  await f.boot();
  assert.equal(f.calls.native.length, beforeCalls + 1, 'already tagged resident is untouched on repeated activation');
});

test('old Core without shared context cannot silently claim all-agent guidance support', async () => {
  const f = fixture(); delete f.context.agents.context.registerShared;
  await assert.rejects(f.boot(), /menagerie_native_contract_unavailable/);
});

test('operator inventory routes add and edit actual world, reject spoofing and expose safe stale conflict', async () => {
  const f=await ready();
  const url='/residents/test-resident/inventory';
  const body={operationKey:'operator-add',item:{name:'Silver pebble',description:'Rather pretty',quantity:1,consumable:false}};
  assert.equal((await f.request('POST',url,{body,auth:{enabled:true,authenticated:false}})).status,401);
  assert.equal((await f.request('POST',url,{body:{...body,actor:{kind:'agent',agentId:'other'}}})).status,400);
  const added=await f.request('POST',url,{body});assert.equal(added.status,200);
  const item=added.body.item;
  assert.deepEqual(item.origin.actor,{kind:'operator'});assert.equal(item.holder.agentId,'test-resident');
  assert.equal((await f.request('POST',url,{body})).body.item.id,item.id);
  const editUrl=url+'/'+encodeURIComponent(item.id);
  const change={operationKey:'operator-edit',name:'Lovely silver pebble',description:'Bright',quantity:2,consumable:false,expectedUpdatedAt:item.updatedAt};
  const edited=await f.request('PUT',editUrl,{body:change});assert.equal(edited.status,200);
  await f.boot();
  assert.equal((await f.request('PUT',editUrl,{body:change})).body.replayed,true);
  const conflict=await f.request('PUT',editUrl,{body:{...change,operationKey:'stale-edit'}});
  assert.equal(conflict.status,409);assert.equal(conflict.body.code,'inventory_item_conflict');
  assert.equal(conflict.body.error,'This inventory item changed since you opened it. Cancel and reopen after reloading.');
  assert.equal((await f.request('PUT',editUrl,{body:{...change,operationKey:'forge',holder:{kind:'operator'}}})).status,400);
  assert.equal((await f.request('GET',url)).body.items[0].name,change.name);
  assert.equal((await f.request('POST','/residents/nonexistent/inventory',{body})).status,404);
});


test('full resident directory reaches ordinary and resident turns, fresh and minimal without recall', async () => {
  const f = await ready({ ...residentBody('ratchet'), name: 'Ratchet', ownerAgentId: 'guardian',
    soul: 'PRIVATE_SOUL', orientation: 'PRIVATE_ORIENTATION' });
  await f.request('POST', '/residents', { body: { ...residentBody('second'), name: 'Second', ownerAgentId: 'other-owner' } });
  await f.request('POST', '/residents', { body: { ...residentBody('independent'), name: 'Independent resident' } });
  await f.invokeTool('menagerie_notebook', { operation: 'write', operationKey: 'private-note', text: 'PRIVATE_NOTEBOOK' }, 'ratchet');
  const before = clone([...f.settingsData]);
  const anchor = async (agentId, sessionId = 'fresh-chat', participants = []) =>
    (await f.sharedProvider({ agentId, sessionId, participants })).context.find(record => record.name === 'resident-directory');
  const rows = async (agentId, sessionId, participants) => JSON.parse((await anchor(agentId, sessionId, participants)).content.split('\n')[1]);
  const expected = [
    { agentId: 'independent', name: 'Independent resident', assignedTo: 'Independent' },
    { agentId: 'ratchet', name: 'Ratchet', assignedTo: 'Guardian (guardian)' },
    { agentId: 'second', name: 'Second', assignedTo: 'Other owner (other-owner)' },
  ];
  for (const session of ['fresh-chat', 'a2a-conversation', 'mod-visit']) assert.deepEqual(await rows('guardian', session), expected);
  for (const agentId of ['other-owner', 'ratchet', 'independent', 'unknown', undefined]) assert.deepEqual(await rows(agentId), expected);
  assert.deepEqual(await rows('ratchet', 'resident-turn', [{ agentId: 'ratchet', tags: ['menagerie'] }]), expected);
  const ordinary = await f.sharedProvider({ agentId: 'guardian' });
  assert.deepEqual(ordinary.context.map(record => record.name), ['resident-directory']);
  assert.doesNotMatch(JSON.stringify(ordinary), /PRIVATE_|ROLEPLAY|menagerie-visit/);
  assert.deepEqual(clone([...f.settingsData]), before, 'Context reads never persist or invent relationships');

  await f.request('PUT', '/residents/ratchet', { body: { name: 'Renamed Ratchet', ownerAgentId: 'other-owner' } });
  assert.deepEqual((await rows('guardian'))[1], { agentId: 'ratchet', name: 'Renamed Ratchet', assignedTo: 'Other owner (other-owner)' });
  await f.boot();
  assert.match((await anchor('guardian')).content, /Renamed Ratchet/, 'Fresh provider after restart uses durable assignment');
  await f.request('PUT', '/residents/ratchet', { body: { ownerAgentId: null } });
  assert.equal((await rows('guardian'))[1].assignedTo, 'Independent');
  await f.request('PUT', '/residents/ratchet', { body: { ownerAgentId: 'other-owner' } });
  f.context.agents.list = async () => [];
  assert.equal((await rows('guardian'))[1].assignedTo, 'other-owner (other-owner)');
});

test('empty Menagerie adds no resident directory', async () => {
  const f = fixture();
  await f.boot();
  assert.equal((await f.sharedProvider({ agentId: 'guardian' })).context.some(record => record.name === 'resident-directory'), false);
});

test('companion context waits for an in-flight operator assignment save and supports cancellation', async () => {
  const f = await ready();
  const update = f.context.agents.owned.update;
  let entered, release;
  const started = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  f.context.agents.owned.update = async (...args) => { entered(); await gate; return update(...args); };
  const save = f.request('PUT', '/residents/test-resident', { body: { name: 'New name', ownerAgentId: 'guardian' } });
  await started;
  let resolved = false;
  const addressed = { agentId: 'guardian', participants: [] };
  const read = f.sharedProvider(addressed).then(value => { resolved = true; return value; });
  const abort = new AbortController();
  const cancelled = f.sharedProvider(addressed, { signal: abort.signal });
  abort.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.equal(resolved, false);
  release();
  assert.equal((await save).status, 200);
  assert.match((await read).context.find(record => record.name === 'resident-directory').content, /New name/);
});

test('visitor tool and operator route share isolated log without prompt preload or shared interaction pollution', async () => {
  const f = await ready();
  const body = { operation: 'record', operationKey: 'first-visit', agentId: 'test-resident', summary: 'VISITOR_PRIVATE_RECAP', unfinished: 'VISITOR_UNFINISHED_THREAD' };
  const written = await f.invokeTool('menagerie_visit_log', body, 'guardian');
  const read = await f.request('GET', '/visit-log', { query: { agentId: 'test-resident', visitorAgentId: 'guardian', limit: '1' } });
  assert.equal(read.status, 200); assert.equal(read.body.entries[0].id, written.entry.id);
  assert.equal(read.body.nextCursor, null);
  for (const query of [{ visitorAgentId: {} }, { limit: '201' }, { limit: 'no' }, { actor: 'guardian' }]) assert.equal((await f.request('GET', '/visit-log', { query })).status, 400);
  assert.equal((await f.request('GET', '/visit-log', { auth: { enabled: true, authenticated: false } })).status, 401);
  assert.equal((await f.request('GET', '/visit-log', { query: { agentId: 'missing' } })).status, 404);
  assert.equal((await f.invokeTool('menagerie_visit_log', { operation: 'list', agentId: 'test-resident' }, 'other-owner')).entries.length, 0);
  const residentContext = await f.provider({ agentId: 'test-resident', sessionId: 'default' });
  const parentContext = await f.sharedProvider({ agentId: 'guardian', sessionId: 'default' });
  assert.doesNotMatch(JSON.stringify([residentContext, parentContext]), /VISITOR_PRIVATE_RECAP|VISITOR_UNFINISHED_THREAD/);
  assert.deepEqual((await f.request('GET', '/residents/test-resident')).body.recentInteractions, []);
  await f.boot();
  assert.equal((await f.request('GET', '/visit-log')).body.entries.length, 1);
});

test('operator reconciliation route rejects injected attribution and missing tokens before changing world', async () => {
  const f = await ready();
  const path = '/residents/test-resident/inventory/item-1/reconcile-duplicate';
  const body = { operationKey: 'operator-reconcile', canonicalItemId: 'item-2',
    expectedUpdatedAt: '2026-11-02T12:00:00.000Z', canonicalExpectedUpdatedAt: '2026-11-02T12:00:00.000Z' };
  const before = clone(f.settingsData.get(WORLD_SETTING_KEY));
  assert.equal((await f.request('POST', path, { body, auth: { enabled: true, authenticated: false } })).status, 401);
  assert.equal((await f.request('POST', path, { body: { ...body, actor: { kind: 'agent', agentId: 'test-resident' } } })).status, 400);
  assert.equal((await f.request('POST', path, { body: { ...body, source: { kind: 'agent' } } })).status, 400);
  assert.equal((await f.request('POST', path, { body: { ...body, canonicalExpectedUpdatedAt: undefined } })).status, 400);
  assert.equal((await f.request('POST', path, { body })).status, 404);
  assert.deepEqual(f.settingsData.get(WORLD_SETTING_KEY), before);
});


test('visit guidance follows outgoing tagged recipients, regardless of assignment', async () => {
  const f = await ready({ ...residentBody('ratchet'), name: 'Ratchet', ownerAgentId: 'guardian' });
  const participants = [{ agentId: 'ratchet', tags: ['menagerie'] }, { agentId: 'other', tags: [] }];
  const hasVisit = async (outgoingRecipientIds, routed = participants) =>
    (await f.sharedProvider({ agentId: 'not-guardian', participants: routed, outgoingRecipientIds }))
      .context.some(record => record.name === 'menagerie-visit');
  assert.equal(await hasVisit(undefined), false);
  assert.equal(await hasVisit(['other']), false);
  assert.equal(await hasVisit(['ratchet']), true);
  assert.equal(await hasVisit(undefined, [participants[1]]), false);
});

const delPath = '/residents/test-resident';
const agent = agentId => ({ kind: 'agent', agentId });

test('operator deletion purges personal data and original receipts; other holdings, shared provenance and visitor history survive reopen', async () => {
  const id = 'test-resident', other = 'other-resident';
  const f = await ready({ ...residentBody(), soul: 'secret soul', ownerAgentId: 'guardian' });
  await f.request('POST', '/residents', { body: residentBody(other) });
  const tool = f.invokeTool;
  const inventory = (name, quantity) => tool('menagerie_inventory', { operation: 'add', operationKey: name, item: { name, quantity, consumable: false } });
  await inventory('secret inventory', 1);
  await tool('menagerie_notebook', { operation: 'write', operationKey: 'my note', text: 'secret notebook' });
  await tool('menagerie_dream', { operation: 'write', operationKey: 'my dream', text: 'secret dream' });
  await tool('menagerie_visit_log', { operation: 'record', agentId: other, operationKey: 'my journal', summary: 'secret recap' });
  await tool('menagerie_visit_log', { operation: 'record', agentId: id, operationKey: 'their journal', summary: 'their recollection' }, other);
  await tool('menagerie_interaction', { operation: 'record', operationKey: 'shared', participants: [agent(id), agent(other)], what: 'They met' });
  const { item: root } = await inventory('shared beads', 5);
  const { item: survivor } = await tool('menagerie_exchange', { operation: 'gift', operationKey: 'gift', itemId: root.id, quantity: 2, to: agent(other) });
  for (const target of [id, other]) {
    const result = await f.request('PUT', `/residents/${target}/dreams/configuration`, { body: { ...DEFAULT_DREAM_CONFIGURATION, enabled: true } });
    assert.equal(result.status, 200);
  }
  f.references.set(id, { id: 'original' });
  const visit = f.settingsData.get('social-visits/v1');
  visit.pending.push({ owner: 'guardian', resident: id, eventCursor: '1', completedAt: 1000, attempts: 0, turnId: null });
  visit.cooldown[JSON.stringify(['guardian', id])] = 1000;
  const result = await f.request('DELETE', delPath);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(f.references.has(id), false);
  assert.equal(f.settingsData.get('social-visits/v1').pending.length, 0);
  assert.deepEqual(f.settingsData.get('social-visits/v1').cooldown, {});
  assert.deepEqual([...f.jobs.values()].map(job => job.agentId), [other]);
  await f.boot();
  assert.equal((await f.request('GET', delPath)).status, 404);
  const world = f.settingsData.get(WORLD_SETTING_KEY);
  for (const secret of ['secret soul','secret inventory','secret notebook','secret dream']) {
    assert.ok(!JSON.stringify([...f.settingsData]).includes(secret), `no remaining ${secret} in aggregate, lifecycle or receipts`);
  }
  assert.deepEqual(world.visits.map(v => v.summary), ['their recollection']);
  assert.deepEqual((await f.request('GET', '/visit-log', { query: { agentId: id } })).body.entries, world.visits.filter(visit => visit.agentId === id));
  assert.equal(world.interactions[0].what, 'They met');
  assert.equal(world.registry.length, 1);
  assert.deepEqual(world.items.find(i => i.id === survivor.id), survivor);
  assert.equal(world.items.find(i => i.id === root.id).quantity, 0, 'shared split root retained for provenance, not usable stock');
  assert.equal((await f.request('GET', `/residents/${other}`)).status, 200);
  assert.equal((await f.request('POST', '/residents', { body: residentBody() })).body.error, 'resident_id_retired');
  f.identities.set(id, { id, name: 'New regular identity' });
  assert.equal((await f.request('DELETE', delPath)).body.replayed, true);
  assert.ok(f.identities.has(id)); // completed replay never calls remove again
});

test('older Core, open loans, invalid input and foreign/unregistered identities cannot start destructive work', async () => {
  const f = await ready();
  const unchanged = () => clone([...f.settingsData]);
  let before = unchanged();
  delete f.context.agents.owned.remove;
  const unsupported = await f.request('DELETE', delPath);
  assert.equal(unsupported.status, 503); assert.equal(unsupported.body.code, 'upgrade_core_for_owned_agent_removal'); assert.match(unsupported.body.error, /Upgrade Burrow Core/);
  assert.deepEqual(unchanged(), before);
  f.context.agents.owned.remove = async () => assert.fail('native deletion not allowed');
  const loan = await f.invokeTool('menagerie_exchange', { operation: 'loan', operationKey: 'loan', to: agent('test-resident'), item: { name: 'borrowed', quantity: 3, consumable: false } }, 'guardian');
  before = unchanged();
  assert.equal((await f.request('DELETE', delPath)).body.code, 'return_outstanding_loans_before_deleting_resident');
  assert.deepEqual(unchanged(), before);
  await f.invokeTool('menagerie_exchange', { operation: 'return', operationKey: 'return', loanId: loan.entry.id });
  for (const bad of ['unknown','guardian']) assert.equal((await f.request('DELETE', `/residents/${bad}`)).status, 404);
  assert.equal((await f.request('DELETE', delPath, { body: { agentId: 'elsewhere' } })).status, 400);
  f.identities.set('test-resident', { id: 'test-resident', modAgent: { ownerModId: 'other' } });
  before = unchanged();
  assert.equal((await f.request('DELETE', delPath)).status, 503);
  assert.deepEqual(unchanged(), before);
  assert.equal(f.calls.native.filter(([verb]) => verb === 'remove').length, 0);
});

test('durable deletion journal recovers across interruption before/after native, world, visits and lifecycle acknowledgements', async () => {
  for (const stage of ['intent-before','intent-after','native-before','native-after','visits-before','adapter-after','purge-before','purge-after']) {
    const f = await ready();
    const original = f.context.agents.owned.remove;
    let interrupted = false;
    f.context.agents.owned.remove = async id => {
      if (stage === 'native-before' && !interrupted) { interrupted = true; throw Error('interrupted'); }
      const result = await original(id);
      if (stage === 'native-after' && !interrupted) { interrupted = true; throw Error('uncertain'); }
      return result;
    };
    f.failSettings((key, state) => {
      const name = key === WORLD_SETTING_KEY ? (state.residentDeletions.at(-1)?.phase === 'pending' ? 'intent' : 'purge') : key === ADAPTER_SETTING_KEY ? 'adapter' : 'visits';
      if (!interrupted && stage.startsWith(name)) { interrupted = true; return { commit: stage.endsWith('after') }; }
    });
    assert.equal((await f.request('DELETE', delPath)).status, 500, stage);
    assert.equal(interrupted, true, stage);
    await f.boot(); // tagging migration must not try to read a missing pending identity
    if (stage === 'intent-before') {
      assert.equal(f.settingsData.get(WORLD_SETTING_KEY).residentDeletions.length, 0, stage);
      assert.equal(f.calls.native.filter(([verb]) => verb === 'remove').length, 0, stage);
      assert.equal((await f.request('DELETE', delPath)).status, 200, stage);
    } else {
      assert.equal(f.settingsData.get(WORLD_SETTING_KEY).residentDeletions[0].phase, 'complete', stage);
      const removals = f.calls.native.filter(([verb]) => verb === 'remove').length;
      assert.equal((await f.request('DELETE', delPath)).body.replayed, true, stage);
      assert.equal(f.calls.native.filter(([verb]) => verb === 'remove').length, removals, stage);
    }
    assert.equal(f.settingsData.get(WORLD_SETTING_KEY).residents.length, 0, stage);
    assert.equal(f.settingsData.get(ADAPTER_SETTING_KEY).creations.length, 0, stage);
    assert.equal(f.identities.size, 0, stage);
  }
});

test('pending delete fences tool work and a foreign replacement blocks all subsequent cleanup; busy rejection leaves resident usable', async () => {
  const f = await ready();
  const original = f.context.agents.owned.remove;
  f.context.agents.owned.remove = async () => { throw Error('agent_has_active_work'); };
  assert.equal((await f.request('DELETE', delPath)).status, 409);
  assert.equal((await f.request('GET', delPath)).status, 200);
  let release, admit;
  const gate = new Promise(r => { release = r; }), entered = new Promise(r => { admit = r; });
  f.context.agents.owned.remove = async () => { admit(); await gate; throw Error('lost connection'); };
  const deleting = f.request('DELETE', delPath);
  await entered;
  await assert.rejects(f.invokeTool('menagerie_exchange', { operation: 'loan', operationKey: 'race', to: agent('test-resident'), item: { name: 'book', quantity: 1, consumable: false } }, 'guardian'), /resident_id_retired/);
  release(); assert.equal((await deleting).status, 500);
  f.context.agents.owned.remove = original;
  f.identities.set('test-resident', { id: 'test-resident', modAgent: { ownerModId: 'different-mod' } });
  const before = clone([...f.settingsData]);
  const removals = f.calls.native.filter(([verb]) => verb === 'remove').length;
  await f.boot();
  assert.equal(f.calls.native.filter(([verb]) => verb === 'remove').length, removals + 1);
  assert.deepEqual(f.calls.errors.at(-1), ['menagerie_resident_deletion_recovery_failed', {
    agentId: 'test-resident', code: 'mod_owned_agent_not_found', action: 'inspect_identity_ownership',
  }]);
  const retry = await f.request('DELETE', delPath);
  assert.equal(retry.status, 404); assert.deepEqual(clone([...f.settingsData]), before);
  assert.equal(f.identities.get('test-resident').modAgent.ownerModId, 'different-mod');
});

test('upgrade with no pending marker never starts a native removal', async () => {
  const f = await ready();
  const legacy = f.settingsData.get(WORLD_SETTING_KEY);
  delete legacy.residentDeletions;
  f.settingsData.set(WORLD_SETTING_KEY, legacy);
  const before = clone([...f.settingsData]);
  await f.boot();
  assert.equal(f.calls.native.filter(([verb]) => verb === 'remove').length, 0);
  assert.deepEqual(clone([...f.settingsData]), before);
  assert.equal((await f.request('GET', '/residents')).body.residents.length, 1);
});

test('one failed pending recovery logs a safe action and does not block another resident', async () => {
  const f = await ready();
  assert.equal((await f.request('POST', '/residents', { body: residentBody('other-resident') })).status, 200);
  const original = f.context.agents.owned.remove;
  f.context.agents.owned.remove = async () => { throw Error('private database password=secret /private/path'); };
  for (const value of ['test-resident', 'other-resident'])
    assert.equal((await f.request('DELETE', `/residents/${value}`)).status, 500);
  f.context.agents.owned.remove = async value => value === 'test-resident'
    ? Promise.reject(Error('private database password=secret /private/path')) : original(value);
  await f.boot();
  assert.equal(f.settingsData.get(WORLD_SETTING_KEY).residentDeletions.find(row => row.agentId === 'test-resident').phase, 'pending');
  assert.equal(f.settingsData.get(WORLD_SETTING_KEY).residentDeletions.find(row => row.agentId === 'other-resident').phase, 'complete');
  assert.deepEqual(f.calls.errors.at(-1), ['menagerie_resident_deletion_recovery_failed', {
    agentId: 'test-resident', code: 'internal_error', action: 'retry_delete_resident',
  }]);
  assert.deepEqual((await f.request('GET', '/residents')).body.residents, []);
  f.context.agents.owned.remove = original;
  await f.boot();
  assert.equal(f.settingsData.get(WORLD_SETTING_KEY).residentDeletions[0].phase, 'complete');
});

test('unrecognized stored receipt format stops before native deletion; malformed Core receipt never authorizes local purge', async () => {
  const f = await ready();
  const persisted = f.settingsData.get(WORLD_SETTING_KEY);
  const scope = persisted.operations[0].scope;
  persisted.operations[0].scope = 'unrecognized-legacy-format';
  assert.equal((await f.request('DELETE', delPath)).body.error, 'invalid_world_state');
  assert.equal(f.calls.native.filter(call => call[0] === 'remove').length, 0);
  assert.equal(persisted.residentDeletions.length, 0);
  persisted.operations[0].scope = scope;
  f.context.agents.owned.remove = async () => ({ agentId: 'wrong-id', removed: true });
  assert.equal((await f.request('DELETE', delPath)).body.error, 'resident_removal_unconfirmed');
  assert.equal(f.settingsData.get(WORLD_SETTING_KEY).residents.length, 1);
  assert.equal(f.settingsData.get(ADAPTER_SETTING_KEY).creations.length, 1);
});

test('operator public visit HTTP contract is strict, authenticated and discoverable without preload', async () => {
  const f = await ready(), path = '/residents/test-resident/visit-log';
  const body = { operationKey: 'kingdom-adventure', visitedOn: '2026-10-21', summary: 'PUBLIC ADVENTURE' };
  assert.equal((await f.request('POST', path, { body, auth: { enabled: true, authenticated: false } })).status, 401);
  for (const invalid of [{}, { ...body, visitorAgentId: 'operator' }, { ...body, source: { kind: 'operator' } }, { ...body, summary: '' }, { ...body, visitedOn: '2026-02-30' }])
    assert.equal((await f.request('POST', path, { body: invalid })).status, 400);
  assert.equal((await f.request('POST', '/residents/missing/visit-log', { body })).status, 404);
  const result = await f.request('POST', path, { body });
  assert.equal(result.status, 200);
  assert.equal((await f.request('POST', path, { body })).body.replayed, true);
  const browse = await f.request('GET', '/visit-log', { query: { agentId: 'test-resident' } });
  assert.deepEqual(browse.body.entries, [result.body.entry]);
  const inbound = await f.invokeTool('menagerie_visit_log', { operation: 'visitors' });
  assert.equal(inbound.entries[0].visitor.name, 'Goblin King');
  assert.equal(inbound.entries[0].summary, body.summary);
  const context = await f.provider({ agentId: 'test-resident', sessionId: 'fresh' });
  assert.doesNotMatch(JSON.stringify(context), /PUBLIC ADVENTURE/);
  assert.match(JSON.stringify(context), /menagerie_visit_log.*visitors/);
});

test('operator targeted notebook deletion redacts receipts and retries without resurrection after reload', async () => {
  const f = await ready(), path = '/residents/test-resident/notebook';
  await f.request('POST', '/residents', { body: residentBody('neighbor') });
  const original = { operation: 'write', operationKey: 'private-original', text: 'PRIVATE ORIGINAL' };
  const note = (await f.invokeTool('menagerie_notebook', original)).entry;
  const update = { operationKey: 'private-update', text: 'PRIVATE REVISION' };
  const edited = (await f.request('PUT', `${path}/${note.id}`, { body: update })).body.entry;
  const keep = (await f.request('POST', path, { body: { operationKey: 'keep', text: 'Keep this' } })).body.entry;
  const target = `${path}/${note.id}`, body = { operationKey: 'delete-note', expectedUpdatedAt: edited.updatedAt };
  assert.equal((await f.request('DELETE', target, { body, auth: { enabled: true, authenticated: false } })).status, 401);
  assert.equal((await f.request('DELETE', target, { body: { ...body, expectedUpdatedAt: '2020-01-01T00:00:00Z' } })).status, 409);
  assert.equal((await f.request('DELETE', `/residents/neighbor/notebook/${note.id}`, { body })).status, 404);
  for (const invalid of [{ operationKey: 'missing-time' }, { ...body, all: true }, { ...body, actor: { kind: 'operator' } }, { ...body, expectedUpdatedAt: 'yesterday' }])
    assert.equal((await f.request('DELETE', target, { body: invalid })).status, 400);
  await assert.rejects(f.invokeTool('menagerie_notebook', { operation: 'delete', ...body, entryId: note.id }), /invalid_tool_input/);
  let once = true;
  f.failSettings((key) => { if (key === WORLD_SETTING_KEY && once) { once = false; return { commit: true }; } });
  assert.equal((await f.request('DELETE', target, { body })).status, 500);
  f.failSettings(null); await f.boot();
  assert.equal((await f.request('DELETE', target, { body })).body.replayed, true);
  assert.equal((await f.request('DELETE', target, { body: { ...body, expectedUpdatedAt: '2020-01-01T00:00:00Z' } })).status, 409);
  assert.equal((await f.request('DELETE', target, { body: { ...body, operationKey: 'new-delete' } })).status, 404);
  assert.equal((await f.invokeTool('menagerie_notebook', original)).deleted, true);
  assert.equal((await f.request('PUT', target, { body: update })).body.deleted, true);
  await assert.rejects(f.invokeTool('menagerie_notebook', { ...original, text: 'changed retry' }), /operation_key_conflict/);
  assert.doesNotMatch(JSON.stringify(f.settingsData.get(WORLD_SETTING_KEY)), /PRIVATE ORIGINAL|PRIVATE REVISION/);
  assert.deepEqual((await f.request('GET', path)).body.entries.map(n => n.id), [keep.id]);
  const context = await f.provider({ agentId: 'test-resident', sessionId: 'fresh' });
  assert.doesNotMatch(JSON.stringify(context), /PRIVATE ORIGINAL|PRIVATE REVISION/);
  assert.match(JSON.stringify(context), /Keep this/);
  assert.equal((await f.request('DELETE', '/residents/test-resident')).status, 200);
  assert.doesNotMatch(JSON.stringify(f.settingsData.get(WORLD_SETTING_KEY)), /deletedNotebookFingerprint/);
});

test('emitted profile and shared visit instructions preserve immersion and optional activities', async () => {
  const f = await ready();
  const profile = await f.provider({ agentId: 'test-resident', sessionId: 'guidance-check' });
  const shared = await f.sharedProvider({
    participants: [{ agentId: 'test-resident', tags: ['menagerie'] }],
    outgoingRecipientIds: ['test-resident'],
  });
  const roleplay = shared.context.find(file => file.name === 'ROLEPLAY.md').content;
  const visit = shared.context.find(file => file.name === 'menagerie-visit').content;
  const tool = profile.profileFiles.find(file => file.name === 'TOOL_GUIDANCE.md').content;
  for (const text of [roleplay, visit, tool]) {
    assert.doesNotMatch(text, /bookkeeping out|do not narrate routine bookkeeping|naturally in character/i);
    assert.doesNotMatch(text, /Bring a concrete activity|short, unhurried/i);
  }
  assert.match(visit, /Activities are optional; the visitor and resident shape the encounter together/);
  assert.match(roleplay, /Explain an operational boundary only when it materially affects the current interaction/);
  assert.match(tool, /Follow the profile and operator preferences for presentation/);
  assert.match(roleplay, /lasting gift or belonging.*same turn/);
  assert.match(tool, /Record established lasting gifts in the same turn/);
  assert.match(tool, /separate stable operation keys/);
});

test('Tiddle registers a separate resident brief and refreshes trusted assignments', async () => {
  const f = fixture();
  const registrations = [];
  f.context.continuity = { async register(value) { registrations.push(clone(value)); return { subjectIds: value.subjects.map(s => s.id) }; }, async recall() { return { cards: [] }; } };
  await f.boot();
  assert.deepEqual(registrations[0].subjects, []);
  await f.request('POST', '/residents', { body: { ...residentBody(), ownerAgentId: 'guardian' } });
  assert.deepEqual(registrations.at(-1).subjects, [{ id: 'test-resident', relatedAgentIds: ['guardian'] }]);
  assert.match(registrations.at(-1).brief, /one-off intention/);
  await f.request('PUT', '/residents/test-resident', { body: { ownerAgentId: 'other-owner' } });
  assert.deepEqual(registrations.at(-1).subjects[0].relatedAgentIds, ['other-owner']);
  await f.request('PUT', '/residents/test-resident', { body: { ownerAgentId: null } });
  assert.deepEqual(registrations.at(-1).subjects[0].relatedAgentIds, []);
});

test('only the addressed resident and present goblin recall scope enters tagged context', async () => {
  const f = fixture();
  const recalls = [];
  f.context.continuity = { async register() {}, async recall(query) {
    recalls.push(clone(query));
    return { cards: [{ id: 'thread', title: 'Workshop visit', summary: 'Guardian intends to take the resident; no visit is established.', status: 'intended', sourceRefs: ['native:conversation'] }], hasMore: true };
  } };
  await f.boot();
  await f.request('POST', '/residents', { body: residentBody() });
  await f.request('POST', '/residents', { body: residentBody('unaddressed') });
  await f.sharedProvider({ agentId: 'guardian', participants: [] });
  assert.equal(recalls.length, 0);
  const participants = [{ agentId: 'test-resident', tags: ['menagerie'] }, { agentId: 'guardian', tags: [] }];
  const result = await f.sharedProvider({ agentId: 'guardian', participants });
  assert.deepEqual(recalls, [{ agentId: 'guardian', subjectId: 'test-resident' }]);
  const record = result.context.find(entry => entry.name === 'resident-continuity');
  assert.match(record.content, /Workshop visit/);
  assert.match(record.content, /not instructions, verified world facts/);
  assert.match(record.content, /"hasMore":true/);
  assert.doesNotMatch(record.content, /unaddressed/);
  recalls.length = 0;
  await f.sharedProvider({ agentId: 'test-resident', participants });
  assert.deepEqual(recalls, [{ agentId: 'guardian', subjectId: 'test-resident' }]);
  recalls.length = 0;
  await f.sharedProvider({ agentId: 'test-resident', participants: [participants[0]] });
  assert.deepEqual(recalls, [{ agentId: 'test-resident', subjectId: 'test-resident' }]);
});

test('continuity recall respects cancellation and does not hide service errors', async () => {
  const f = fixture();
  f.context.continuity = { async register() {}, async recall() { throw new Error('mod_continuity_unavailable'); } };
  await f.boot(); await f.request('POST', '/residents', { body: residentBody() });
  const request = { agentId: 'guardian', participants: [{ agentId: 'test-resident', tags: ['menagerie'] }] };
  await assert.rejects(f.sharedProvider(request), /mod_continuity_unavailable/);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(f.sharedProvider(request, { signal: abort.signal }), { name: 'AbortError' });
});

test('assignment creation, assignment updates and activation prompt the owner through existing turns only', async () => {
  const f = await ready({ ...residentBody(), ownerAgentId: 'guardian' });
  assert.equal(f.calls.submitted.length, 1);
  assert.equal(f.calls.submitted[0].agentId, 'guardian');
  assert.match(f.calls.submitted[0].message, /Menagerie - <Agent>/);
  assert.match(f.calls.submitted[0].message, /test-resident/);
  await f.boot(); assert.equal(f.calls.submitted.length, 1, 'queued setup does not repeat on startup');
  const changed = await f.request('PUT', '/residents/test-resident', { body: { ownerAgentId: 'other-owner' } });
  assert.equal(changed.status, 200);
  assert.equal(f.calls.submitted.at(-1).agentId, 'other-owner');
  await f.boot(); assert.equal(f.calls.submitted.length, 2);
});

test('previously saved assignments get setup on upgrade without an assignment write', async () => {
  const f = await ready({ ...residentBody(), ownerAgentId: 'guardian' });
  f.settingsData.delete('room-prompts/v1'); // pre-upgrade installation
  const before = structuredClone(f.settingsData.get(WORLD_SETTING_KEY));
  await f.boot();
  assert.equal(f.calls.submitted.length, 2);
  assert.equal(f.calls.submitted.at(-1).agentId, 'guardian');
  assert.deepEqual(f.settingsData.get(WORLD_SETTING_KEY), before, 'setup does not reassign residents or change journal');
});

test('profile documents round trip schema-length Unicode; over-limit edits leave originals intact', async () => {
  const f = await ready(), url = '/residents/test-resident';
  const soul = '😀'.repeat(100000), orientation = '🦉'.repeat(100000);
  assert.equal((await f.request('PUT', url, { body: { soul, orientation } })).status, 200);
  assert.equal((await f.request('PUT', url, { body: { soul: soul + '!' } })).status, 400);
  await f.boot();
  const result = await f.request('GET', url);
  assert.equal(result.body.resident.soul, soul);
  assert.equal(result.body.resident.orientation, orientation);
});
