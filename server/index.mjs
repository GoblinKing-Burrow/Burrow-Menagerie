import { createRoomPrompts } from './rooms.mjs';
import { createResidentContinuity } from './continuity.mjs';
import { createSocialVisits, visitConfiguration } from './visits.mjs';
import { MENAGERIE_ROLEPLAY_GUIDANCE, MENAGERIE_VISIT_GUIDANCE } from './roleplay.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { createWorldStore, WorldError } from './world.mjs';
import { registerMenagerieTools, MENAGERIE_TOOL_GUIDANCE } from './tools.mjs';
import { createLightDreams, collectDreamEvidence, checkCancelled, cancellable, dreamSessionId } from './dreams.mjs';

export const MOD_ID = 'burrow-menagerie';
export const ADAPTER_SETTING_KEY = 'adapter/v1';
export const DEFAULT_CAPABILITIES = Object.freeze({ a2a: true, forge: true, brains: false, mcp: false, skills: false });
export const DEFAULT_VISIBILITY = Object.freeze({ agents: false, chat: false });
const CAPABILITY_KEYS = Object.keys(DEFAULT_CAPABILITIES), VISIBILITY_KEYS = Object.keys(DEFAULT_VISIBILITY);
const copy = value => structuredClone(value);
const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : plain(value)
  ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}` : JSON.stringify(value);
const fingerprint = value => createHash('sha256').update(canonical(value)).digest('hex');
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
class AdapterError extends Error { constructor(code, statusCode = 400) { super(code); this.code = code; this.statusCode = statusCode; } }
const fail = (code, status = 400) => { throw new AdapterError(code, status); };
function object(value, allowed, required = []) {
  if (!plain(value) || Object.keys(value).some(key => !allowed.includes(key)) || required.some(key => !Object.hasOwn(value, key))) fail('invalid_fields');
  return value;
}
function text(value, field, max, empty = false) {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim())) fail(`invalid_${field}`);
  return value;
}
function id(value, field = 'agent_id', max = 96) {
  text(value, field, max);
  if (!/^[A-Za-z0-9._-]+$/.test(value) || value === '.' || value === '..') fail(`invalid_${field}`);
  return value;
}
function flags(value, keys, defaults, field) {
  object(value, keys);
  if (Object.values(value).some(flag => typeof flag !== 'boolean')) fail(`invalid_${field}`);
  if (field === 'capabilities' && ['brains', 'mcp', 'skills'].some(key => value[key] === true)) fail('unsupported_resident_capability');
  return { ...defaults, ...value };
}
function residentInput(supplied, create = false) {
  const input = object(supplied, ['name', 'soul', 'orientation', 'modelConnectionId', 'model', 'capabilities', 'visibility', 'ownerAgentId', ...(create ? ['id'] : [])], create ? ['id', 'name', 'soul', 'orientation', 'modelConnectionId', 'model'] : []);
  if (!create && !Object.keys(input).length) fail('empty_update');
  const out = {};
  if (create) out.id = id(input.id);
  for (const [key, max] of [['name', 64], ['soul', 100000], ['orientation', 100000], ['modelConnectionId', 128], ['model', 256]]) if (Object.hasOwn(input, key)) {
    out[key] = text(input[key], key, max, ['soul', 'orientation'].includes(key));
    if (['name', 'modelConnectionId', 'model'].includes(key) && out[key] !== out[key].trim()) fail(`invalid_${key}`);
  }
  if (Object.hasOwn(input, 'ownerAgentId')) out.ownerAgentId = input.ownerAgentId === null ? null : id(input.ownerAgentId, 'owner_agent_id');
  if (Object.hasOwn(input, 'modelConnectionId') !== Object.hasOwn(input, 'model')) fail('model_pair_required');
  if (create || Object.hasOwn(input, 'capabilities')) out.capabilities = flags(input.capabilities === undefined ? {} : input.capabilities, CAPABILITY_KEYS, create ? DEFAULT_CAPABILITIES : {}, 'capabilities');
  if (create || Object.hasOwn(input, 'visibility')) out.visibility = flags(input.visibility === undefined ? {} : input.visibility, VISIBILITY_KEYS, create ? DEFAULT_VISIBILITY : {}, 'visibility');
  return out;
}
function nativeInput(input) {
  return Object.fromEntries(['id', 'name', 'modelConnectionId', 'model', 'capabilities', 'visibility', 'participantTags'].filter(key => Object.hasOwn(input, key)).map(key => [key, copy(input[key])]));
}
function publicNative(agent) {
  return { agentId: agent.id, name: agent.name, avatar: agent.avatar || '', enabled: agent.enabled === true,
    modelConnectionId: agent.modelConnectionId ?? null, model: agent.model ?? null,
    capabilities: copy(agent.modAgent.capabilities), visibility: copy(agent.modAgent.visibility) };
}
const response = (status, body) => ({ status, headers: { 'cache-control': 'no-store' }, body });
// An allowlist, not an arbitrary exception message/status passthrough. SQL,
// paths, tokens and provider diagnostics must not become HTTP response text.
const CORE_ERRORS = Object.freeze({
  agent_id_exists: 409, agent_has_active_work: 409, agent_disabled: 409, agent_not_found: 404,
  mod_owned_agent_not_found: 404, mod_owned_agents_unavailable: 503,
  mod_capability_input_invalid: 400, mod_capability_unavailable: 503,
  mod_capability_cancelled: 503, mod_capability_output_limit: 503, mod_store_unavailable: 503,
  mod_agent_unavailable: 503, mod_external_turns_unavailable: 503,
  mod_external_turn_not_found: 404, mod_external_turn_idempotency_conflict: 409,
  mod_external_turn_conflict: 409, mod_session_not_found: 404,
  model_not_found: 404, model_selection_required: 400, model_connection_not_found: 404,
  model_not_enabled_for_connection: 409, model_connection_auth_required: 409, model_selection_unavailable: 409,
  mod_agent_metadata_invalid: 400,
  agent_reference_image_invalid: 400, agent_reference_image_too_large: 413,
  agent_reference_image_not_found: 404, reference_images_unavailable: 503,
  scheduled_job_not_found: 404, scheduled_job_cron_invalid: 400,
  scheduled_job_next_run_unresolvable: 400, scheduled_job_model_pair_required: 400,
  scheduled_job_model_unavailable: 409, scheduled_job_session_id_invalid: 400,
  scheduled_job_scheduler_unavailable: 503, scheduled_job_scheduler_stopped: 503,
  scheduled_job_owner_inactive: 503, scheduled_job_already_running: 409,
});
const PUBLIC_MESSAGES = Object.freeze({
  inventory_item_conflict: 'This inventory item changed since you opened it. Cancel and reopen after reloading.',
  upgrade_core_for_owned_agent_removal: 'Upgrade Burrow Core to a version supporting mod-owned agent removal, then retry Delete. Nothing was deleted.',
  return_outstanding_loans_before_deleting_resident: 'Return all outstanding loans to and from this resident before deleting them.',
  agent_has_active_work: 'Wait for the resident’s active or queued work to finish, then retry Delete.',
});
function errorResponse(error, logger) {
  const candidate = error?.code || error?.message;
  const trusted = error instanceof AdapterError || error instanceof WorldError;
  const status = trusted ? error.statusCode : CORE_ERRORS[candidate] || 500;
  const code = trusted || Object.hasOwn(CORE_ERRORS, candidate || '') ? candidate : 'internal_error';
  if (status === 500) logger?.error?.('menagerie_request_failed', { code: 'internal_error' });
  const message = PUBLIC_MESSAGES[code];
  return response(status, { ok: false, error: message ?? code, ...(message ? { code } : {}) });
}
function requireOperator(request) {
  if (!plain(request?.auth) || typeof request.auth.enabled !== 'boolean' ||
      (request.auth.enabled && request.auth.authenticated !== true)) fail('operator_authentication_required', 401);
}
function archiveQuery(query = {}) {
  object(query, ['date', 'timeZone', 'search', 'agentId', 'limit', 'cursor']);
  const out = {};
  if (query.date !== undefined) out.date = text(query.date, 'date', 10);
  if (query.timeZone !== undefined) out.timeZone = text(query.timeZone, 'time_zone', 100);
  if (query.search !== undefined) out.search = text(query.search, 'search', 500, true);
  if (query.agentId !== undefined) out.agentId = id(query.agentId);
  if (query.cursor !== undefined) out.cursor = text(query.cursor, 'cursor', 256);
  if (query.limit !== undefined) {
    if (typeof query.limit !== 'string' || !/^[1-9]\d{0,2}$/.test(query.limit) || Number(query.limit) > 200) fail('invalid_limit');
    out.limit = Number(query.limit);
  }
  return out;
}
function validateReference(body) {
  object(body, ['fileName', 'content'], ['fileName', 'content']);
  text(body.fileName, 'reference_file_name', 256);
  if (typeof body.content !== 'string') fail('agent_reference_image_invalid');
  const maxBytes = 20 * 1024 * 1024;
  if (body.content.length > Math.ceil(maxBytes / 3) * 4 + 64) fail('agent_reference_image_too_large', 413);
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(body.content);
  if (!match || match[2].length % 4) fail('agent_reference_image_invalid');
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.toString('base64') !== match[2]) fail('agent_reference_image_invalid');
  if (bytes.length > maxBytes) fail('agent_reference_image_too_large', 413);
  // Core's canonical store checks decoded image signatures and stores the
  // original bytes. Never convert, resize or copy into a mod Forge namespace.
  return body;
}
function initialAdapter() { return { version: 1, creations: [] }; }
function validateAdapter(value) {
  try {
    object(value, ['version', 'creations'], ['version', 'creations']);
    if (value.version !== 1 || !Array.isArray(value.creations)) throw new Error();
    const ids = new Set();
    for (const intent of value.creations) {
      object(intent, ['id', 'input', 'fingerprint', 'phase'], ['id', 'input', 'fingerprint', 'phase']);
      const input = residentInput(intent.input, true);
      if (input.id !== intent.id || ids.has(intent.id) || fingerprint(input) !== intent.fingerprint || !['prepared', 'attempting', 'native', 'complete', 'collision'].includes(intent.phase)) throw new Error();
      ids.add(intent.id);
    }
  } catch { fail('invalid_adapter_state', 409); }
  return value;
}

export async function activate(context) {
  if (context?.id !== MOD_ID || ['list', 'create', 'read', 'update'].some(key => typeof context.agents?.owned?.[key] !== 'function') ||
      typeof context.agents?.context?.register !== 'function' || typeof context.agents?.context?.registerShared !== 'function') fail('menagerie_native_contract_unavailable', 503);
  const world = createWorldStore({ settings: context.settings });
  await world.load();
  let continuity;
  let tail = Promise.resolve();
  const serial = work => { const result = tail.then(work, work); tail = result.catch(() => {}); return result; };
  let adapterTail = Promise.resolve();
  const withAdapter = work => { const result = adapterTail.then(work, work); adapterTail = result.catch(() => {}); return result; };
  const adapterState = async () => validateAdapter(copy(await context.settings.get(ADAPTER_SETTING_KEY, null) ?? initialAdapter()));
  const saveAdapter = value => context.settings.set(ADAPTER_SETTING_KEY, copy(value));
  const owned = context.agents.owned;
  const cleanupDeletedAgent = async event => {
    if (!event || typeof event.agentId !== 'string' || !event.agentId ||
        !(event.ownerModId === null || typeof event.ownerModId === 'string') || typeof event.eventId !== 'string' || typeof event.deletedAt !== 'string') fail('agent_deletion_event_invalid', 503);
    await world.reconcileDeletedAgent(event.agentId);
    await continuity?.refresh();
    await withAdapter(async () => {
      const adapter = await adapterState();
      const remaining = adapter.creations.filter(intent => intent.id !== event.agentId);
      if (remaining.length !== adapter.creations.length) { adapter.creations = remaining; await saveAdapter(adapter); }
    });
  };
  if (typeof context.agents.onDeleted === 'function') context.agents.onDeleted(cleanupDeletedAgent);
  // Reconcile complete native and agent directories before any per-resident
  // reads. Disabled identities remain in these directories and are retained.
  const residentsAtStartup = await world.listResidents();
  const savedAdapter = await adapterState();
  const needsDirectory = residentsAtStartup.length > 0 || savedAdapter.creations.some(intent => ['native', 'complete'].includes(intent.phase));
  const nativeResidents = needsDirectory ? await owned.list() : [];
  const allAgents = needsDirectory && typeof context.agents.list === 'function' ? await context.agents.list({ includeHidden: true }) : needsDirectory ? null : [];
  if (!Array.isArray(nativeResidents) || (allAgents !== null && !Array.isArray(allAgents))) fail('owner_directory_unavailable', 503);
  const nativeIds = new Set(nativeResidents.map(agent => agent.id));
  const agentIds = allAgents && new Set(allAgents.map(agent => agent.id));
  for (const resident of residentsAtStartup) if (needsDirectory && !nativeIds.has(resident.agentId)) {
    try { await cleanupDeletedAgent({ eventId: `startup:${resident.agentId}`, agentId: resident.agentId, ownerModId: MOD_ID, deletedAt: new Date().toISOString() }); }
    catch (error) { context.logger?.error?.('menagerie_missing_identity_reconciliation_failed', { agentId: resident.agentId, code: error?.code || 'reconciliation_failed' }); }
  }
  for (const resident of residentsAtStartup) if (agentIds && resident.ownerAgentId && !agentIds.has(resident.ownerAgentId)) {
    try { await world.reconcileDeletedAgent(resident.ownerAgentId); }
    catch (error) { context.logger?.error?.('menagerie_missing_owner_reconciliation_failed', { agentId: resident.ownerAgentId, code: error?.code || 'reconciliation_failed' }); }
  }
  if (agentIds) {
    try {
      await withAdapter(async () => {
        const adapter = await adapterState();
        const remaining = adapter.creations.filter(intent => !['native', 'complete'].includes(intent.phase) || agentIds.has(intent.id));
        if (remaining.length !== adapter.creations.length) { adapter.creations = remaining; await saveAdapter(adapter); }
      });
    } catch (error) { context.logger?.error?.('menagerie_creation_reconciliation_failed', { code: error?.code || 'reconciliation_failed' }); }
  }
  // Existing residents gain the semantic routing tag without replacing their
  // identity or capability choices. Core updates participantTags independently.
  for (const resident of await world.listResidents()) if (nativeIds.has(resident.agentId)) {
    const agent = await owned.read(resident.agentId);
    const tags = agent.modAgent?.participantTags ?? [];
    if (!tags.includes('menagerie')) await owned.update(resident.agentId, { participantTags: [...tags, 'menagerie'] });
  }
  continuity = createResidentContinuity(context, { residents: () => world.listResidents() });
  await continuity.refresh();
  context.agents.context.registerShared(async ({ agentId, participants, outgoingRecipientIds } = {}, { signal } = {}) => {
    checkCancelled(signal);
    const addressedIds = new Set((Array.isArray(participants) ? participants : []).filter(participant => Array.isArray(participant?.tags) && participant.tags.includes('menagerie')).map(participant => participant.agentId));
    // Factual directory is shared on all turns; interaction guidance stays participant-scoped.
    // Read saved assignments after queued operator edits.
    const residents = await cancellable(serial(() => world.listResidents()), signal);
    const records = addressedIds.size ? [{ name: 'ROLEPLAY.md', content: MENAGERIE_ROLEPLAY_GUIDANCE }] : [];
    if (Array.isArray(outgoingRecipientIds) && outgoingRecipientIds.some(id => addressedIds.has(id))) {
      records.push({ name: 'menagerie-visit', content: MENAGERIE_VISIT_GUIDANCE });
    }
    if (residents.length) {
      const agents = typeof context.agents.list === 'function'
        ? await cancellable(context.agents.list(), signal) : [];
      const names = new Map(agents.map(({ id, name }) => [id, name]));
      const directory = residents.map(({ agentId, name, ownerAgentId }) => ({
        agentId, name,
        assignedTo: ownerAgentId
          ? `${names.get(ownerAgentId) || ownerAgentId} (${ownerAgentId})` : 'Independent',
      })).sort((a, b) => a.agentId.localeCompare(b.agentId));
      records.push({ name: 'resident-directory',
        content: `Menagerie residents (current saved assignments; Independent means no assigned agent):\n${JSON.stringify(directory)}` });
    }
    const addressedResidents = residents.filter(resident => addressedIds.has(resident.agentId));
    records.push(...await continuity.recall({ agentId, participants, addressedResidents, signal,
      maxBytes: 1_000_000 - Buffer.byteLength(JSON.stringify({ context: records })) - 2 }));
    checkCancelled(signal);
    return { context: records };
  });
  await adapterState(); // Do not silently reset unknown lifecycle state.
  function verifyOwned(agent, agentId) {
    if (!agent || agent.id !== agentId || agent.modAgent?.ownerModId !== MOD_ID || !plain(agent.modAgent.capabilities) || !plain(agent.modAgent.visibility)) fail('resident_native_identity_unavailable', 503);
    return agent;
  }
  async function maybeNative(agentId) {
    try { return verifyOwned(await owned.read(agentId), agentId); }
    catch (error) { if ((error?.code || error?.message) === 'mod_owned_agent_not_found') return null; throw error; }
  }
  async function requireResident(agentId) {
    id(agentId);
    const resident = await world.getResident(agentId);
    if (!resident) fail('resident_not_found', 404);
    const agent = await maybeNative(agentId);
    if (!agent) fail('resident_native_identity_unavailable', 503);
    return { resident, agent };
  }
  const residentProfile = resident => ({ ...resident, ownerAgentId: resident.ownerAgentId ?? null });
  async function ownerAgents() {
    if (typeof context.agents.list !== 'function') fail('owner_directory_unavailable', 503);
    const [agents, residents] = await Promise.all([context.agents.list(), owned.list()]);
    if (!Array.isArray(agents) || !Array.isArray(residents)) fail('owner_directory_unavailable', 503);
    const residentIds = new Set(residents.map(agent => agent.id));
    return agents.filter(agent => !residentIds.has(agent.id)).map(agent => ({ id: agent.id, name: agent.name, enabled: agent.enabled === true }));
  }
  async function validateOwner(ownerAgentId, residentId, previous = null) {
    if (ownerAgentId === null || ownerAgentId === previous) return;
    if (ownerAgentId === residentId || !(await ownerAgents()).some(agent => agent.id === ownerAgentId && agent.enabled)) fail('owner_agent_unavailable', 409);
  }
  function requireProfileOwner(resident, caller) {
    if (!resident.ownerAgentId || caller !== resident.ownerAgentId) fail('resident_profile_forbidden', 403);
  }
  async function validateSelection(connectionId, model) {
    if (!(await context.models.list()).some(item => item.connectionId === connectionId && item.model === model)) fail('model_not_found', 404);
  }
  const roomPrompts = createRoomPrompts(context, { residents: () => world.listResidents(), ownerAgents });
  const syncRoomPrompts = async () => {
    try { await roomPrompts(); }
    catch { context.logger?.error?.('menagerie_room_prompt_failed', { code: 'setup_unavailable' }); }
  };
  const dreams = createLightDreams(context, { fail, validateConfiguration: async (supplied, previous) => {
    object(supplied, ['enabled', 'cron', 'prompt', 'modelConnectionId', 'model'], ['enabled', 'cron', 'prompt', 'modelConnectionId', 'model']);
    if (typeof supplied.enabled !== 'boolean') fail('invalid_dream_enabled');
    text(supplied.cron, 'dream_cron', 256);
    text(supplied.prompt, 'dream_prompt', 16000, true);
    const bothNull = supplied.modelConnectionId === null && supplied.model === null;
    if (!bothNull) {
      text(supplied.modelConnectionId, 'modelConnectionId', 128); text(supplied.model, 'model', 256);
      const preservingPausedSelection = supplied.enabled === false && previous?.modelConnectionId === supplied.modelConnectionId && previous?.model === supplied.model;
      if (!preservingPausedSelection) await validateSelection(supplied.modelConnectionId, supplied.model);
    }
    return copy(supplied);
  } });
  const withResidentMetadata = async (value, work) => {
    // Native name/capability updates precede the world profile write. Hold
    // context reads behind the mutation queue so successful saves are visible
    // together. A failed cross-store update remains an operator retry, not an
    // atomic transaction or a native identity rollback claim.
    return serial(async () => work(await requireResident(value)));
  };
  const referenceStore = () => {
    if (['get', 'put', 'remove'].some(key => typeof owned.referenceImages?.[key] !== 'function')) fail('reference_images_unavailable', 503);
    return owned.referenceImages;
  };
  async function createResident(input) {
    return withAdapter(async () => {
    if (await world.deletionPhase(input.id)) fail('resident_id_retired', 409);
    const state = await adapterState();
    let intent = state.creations.find(record => record.id === input.id);
    if (intent && intent.fingerprint !== fingerprint(input)) fail('resident_creation_conflict', 409);
    let agent;
    if (!intent) {
      // A registered world resident or pre-existing mod-owned native identity
      // is not an invitation to adopt it. In particular, never adopt Gerald.
      if (await world.getResident(input.id) || await maybeNative(input.id)) fail('resident_identity_conflict', 409);
      if (Object.hasOwn(input, 'ownerAgentId')) await validateOwner(input.ownerAgentId, input.id);
      intent = { id: input.id, input: copy(input), fingerprint: fingerprint(input), phase: 'prepared' };
      state.creations.push(intent);
      await saveAdapter(state); // Persist the exact operator intent before native creation.
    }
    if (intent.phase === 'collision') fail('resident_identity_conflict', 409);
    if (intent.phase === 'complete') {
      const current = await requireResident(input.id);
      await continuity.refresh();
      await syncRoomPrompts();
      return { ok: true, resident: { ...residentProfile(current.resident), ...publicNative(current.agent) }, replayed: true };
    }
    agent = await maybeNative(input.id);
    if (agent && intent.phase === 'prepared') fail('resident_identity_conflict', 409);
    if (!agent) {
      if (intent.phase === 'native') fail('resident_native_identity_unavailable', 503);
      await validateSelection(input.modelConnectionId, input.model);
      intent.phase = 'attempting'; await saveAdapter(state);
      try { agent = verifyOwned(await owned.create({ ...nativeInput(input), participantTags: ['menagerie'], enabled: true }), input.id); }
      catch (error) {
        if ((error?.code || error?.message) === 'agent_id_exists') {
          intent.phase = 'collision'; await saveAdapter(state);
          fail('resident_identity_conflict', 409);
        }
        // A lost acknowledgement may have committed. Preserve the intent and
        // verify the native identity on retry; do not delete or overwrite it.
        throw error;
      }
    }
    const expected = nativeInput(input), actual = { id: agent.id, name: agent.name,
      modelConnectionId: agent.modelConnectionId, model: agent.model,
      capabilities: agent.modAgent.capabilities, visibility: agent.modAgent.visibility };
    if (canonical(expected) !== canonical(actual)) fail('resident_identity_conflict', 409);
    if (intent.phase !== 'native') { intent.phase = 'native'; await saveAdapter(state); }
    // Native identity is confirmed first. world.addResident has a durable exact
    // retry receipt, including the committed-but-unacknowledged save case.
    await world.addResident({ agentId: input.id, name: input.name, soul: input.soul,
      orientation: input.orientation, ...(Object.hasOwn(input, 'ownerAgentId') ? { ownerAgentId: input.ownerAgentId } : {}), operationKey: `create:${input.id}` });
    intent.phase = 'complete'; await saveAdapter(state);
    const current = await requireResident(input.id);
    await continuity.refresh();
    await syncRoomPrompts();
    return { ok: true, resident: { ...residentProfile(current.resident), ...publicNative(current.agent) }, replayed: false };
    });
  }
  async function updateResident(agentId, input) {
    const { agent: current, resident: currentResident } = await requireResident(agentId);
    if (Object.hasOwn(input, 'ownerAgentId')) await validateOwner(input.ownerAgentId, agentId, currentResident.ownerAgentId ?? null);
    const native = nativeInput(input);
    if (native.capabilities) native.capabilities = { ...current.modAgent.capabilities, ...native.capabilities };
    if (native.visibility) native.visibility = { ...current.modAgent.visibility, ...native.visibility };
    if (input.modelConnectionId !== undefined) await validateSelection(input.modelConnectionId, input.model);
    if (Object.keys(native).length) verifyOwned(await owned.update(agentId, native), agentId);
    const values = Object.fromEntries(['name', 'soul', 'orientation', 'ownerAgentId'].filter(key => Object.hasOwn(input, key)).map(key => [key, input[key]]));
    if (Object.keys(values).length) await world.updateResident({ agentId, ...values, operationKey: `update:${randomUUID()}` });
    const currentValue = await requireResident(agentId);
    await continuity.refresh();
    await syncRoomPrompts();
    return { ok: true, resident: { ...residentProfile(currentValue.resident), ...publicNative(currentValue.agent) } };
  }
  registerMenagerieTools(context, { world, isResident: async agentId => Boolean(await maybeNative(agentId)),
    profile: async (input, meta) => serial(async () => {
      const { resident } = await requireResident(input.agentId);
      requireProfileOwner(resident, meta.actor.agentId);
      if (input.operation === 'read') return { ok: true, resident: residentProfile(resident) };
      const { operation: _operation, ...fields } = input;
      return world.updateResident({ ...fields, ...meta });
    }),
  });
  context.agents.context.register(async ({ agentId, sessionId }, { signal } = {}) => {
    checkCancelled(signal);
    // A new aggregate snapshot on every native turn, not an activation cache.
    const snapshot = await cancellable(withResidentMetadata(agentId, () => world.read()), signal);
    const resident = snapshot.residents.find(entry => entry.agentId === agentId);
    if (!resident) fail('resident_not_found', 404);
    const omitRevisions = ({ revisions: _history, ...entry }) => entry;
    const notebook = snapshot.notebook.filter(entry => entry.agentId === agentId).map(omitRevisions);
    const inventory = snapshot.items.filter(item => item.quantity > 0 && item.holder.kind === 'agent' && item.holder.agentId === agentId)
      .map(({ history: _history, ...item }) => item);
    const interactions = snapshot.interactions.filter(entry => entry.participants.some(who => who.kind === 'agent' && who.agentId === agentId))
      .sort((a, b) => (b.when || b.createdAt).localeCompare(a.when || a.createdAt) || b.id.localeCompare(a.id)).slice(0, 30).map(omitRevisions);
    const records = { profileFiles: [
      { name: 'SOUL.md', content: resident.soul },
      { name: 'ORIENTATION.md', content: resident.orientation },
      { name: 'TOOL_GUIDANCE.md', content: MENAGERIE_TOOL_GUIDANCE },
    ], context: [
      { name: 'notebook', content: JSON.stringify(notebook) },
      { name: 'inventory', content: JSON.stringify(inventory) },
      { name: 'recent-interactions', content: JSON.stringify(interactions) },
    ] };
    const baseBytes = Buffer.byteLength(JSON.stringify(records));
    // Full current notebook is mandatory: fail closed rather than silently trim
    // it to fit the host context boundary. Dream evidence can report truncation.
    if (baseBytes > 900_000) fail('resident_context_too_large', 503);
    if (sessionId === dreamSessionId(agentId)) records.context.push({ name: 'day-conversations',
      content: JSON.stringify(await collectDreamEvidence(context, { agentId, signal, maxBytes: Math.min(450_000, 900_000 - baseBytes) })) });
    checkCancelled(signal);
    return records;
  });
  const visits = createSocialVisits(context, {
    residents: async () => {
      // One host capability call regardless of population; per-resident reads
      // can exceed the mod host's concurrent-capability budget.
      const [records, identities] = await Promise.all([world.listResidents(), owned.list()]);
      const byId = new Map(identities.map(agent => [agent.id, agent]));
      return records.map(record => {
        const identity = byId.get(record.agentId);
        const native = identity ? verifyOwned(identity, record.agentId) : null;
        return { agentId: record.agentId, ownerAgentId: record.ownerAgentId ?? null,
          enabled: native?.enabled === true, a2a: native?.modAgent?.capabilities?.a2a === true };
      });
    },
    ownerAgents,
  });
  await visits.start();
  await syncRoomPrompts();
  async function removeResident(value) {
    if (typeof owned.remove !== 'function') fail('upgrade_core_for_owned_agent_removal', 503);
    const phase = await world.deletionPhase(value);
    if (phase === 'complete') return true;
    if (!phase) await requireResident(value);
    await visits.withDeletion(value, async () => {
      if (!phase) await world.beginResidentDeletion(value);
      // Only a durable, exact pending intent permits a native removal. The
      // scoped Core API rejects a foreign identity that replaced this ID.
      if (await world.deletionPhase(value) !== 'pending') fail('resident_deletion_not_pending', 409);
      try {
        const result = await owned.remove(value);
        if (result?.agentId !== value || typeof result.removed !== 'boolean') fail('resident_removal_unconfirmed', 503);
      } catch (error) {
        if ((error?.code || error?.message) === 'agent_has_active_work') await world.releaseResidentDeletion(value);
        throw error;
      }
    });
    await withAdapter(async () => {
      const state = await adapterState();
      state.creations = state.creations.filter(intent => intent.id !== value);
      await saveAdapter(state);
    });
    if (await world.deletionPhase(value) === 'pending') await world.finishResidentDeletion(value);
    await continuity.refresh();
    return phase === 'pending';
  }
  // Recovery is limited to committed operator intents. A failure for one ID
  // remains visible in logs and cannot prevent other residents from loading.
  for (const value of await world.pendingResidentDeletions()) {
    try { await serial(() => removeResident(value)); }
    catch (error) {
      const candidate = error?.code || error?.message;
      const code = error instanceof AdapterError || error instanceof WorldError || Object.hasOwn(CORE_ERRORS, candidate || '')
        ? candidate : 'internal_error';
      context.logger?.error?.('menagerie_resident_deletion_recovery_failed', { agentId: value, code,
        action: code === 'upgrade_core_for_owned_agent_removal' ? 'upgrade_core' :
          code === 'mod_owned_agent_not_found' ? 'inspect_identity_ownership' : 'retry_delete_resident' });
    }
  }
  const route = (handler, { mutation = false } = {}) => async (request, options) => {
    try { requireOperator(request); return await (mutation ? serial(() => handler(request, options)) : handler(request, options)); }
    catch (error) { return errorResponse(error, context.logger); }
  };
  const add = (method, path, handler, mutation = false) => context.api[method](path, route(handler, { mutation }));
  const ok = body => response(200, { ok: true, ...body });
  const agentId = request => id(request.params?.agentId);
  add('get', '/residents', async () => {
    const identities = await owned.list();
    const residents = [];
    for (const record of await world.listResidents()) {
      const agent = verifyOwned(identities.find(item => item.id === record.agentId), record.agentId);
      residents.push({ ...publicNative(agent), ownerAgentId: record.ownerAgentId ?? null, hasReferenceImage: Boolean(await referenceStore().get(agent.id)) });
    }
    return ok({ residents });
  });
  add('post', '/residents', async request => response(200, await createResident(residentInput(request.body, true))), true);
  add('delete', '/residents/:agentId', async request => {
    const value = agentId(request);
    if (request.body != null) object(request.body, []);
    return ok({ agentId: value, replayed: await removeResident(value) });
  }, true);
  add('get', '/residents/:agentId', async request => {
    const value = agentId(request), { resident, agent } = await requireResident(value);
    return ok({ resident: { ...residentProfile(resident), ...publicNative(agent) }, notebook: await world.listNotebook(value),
      inventory: await world.listInventory(value), recentInteractions: (await world.listInteractions({ agentId: value, limit: 30 })).entries,
      dreamConfiguration: await dreams.read(value) });
  });
  add('put', '/residents/:agentId', async request => response(200, await updateResident(agentId(request), residentInput(request.body))), true);
  add('put', '/residents/:agentId/avatar', async request => {
    const value = agentId(request);
    await requireResident(value);
    object(request.body, ['avatar'], ['avatar']);
    const { avatar } = request.body;
    if (typeof avatar !== 'string' || avatar.length > 512_000 || (avatar && !avatar.startsWith('data:image/'))) fail('invalid_avatar');
    const agent = verifyOwned(await owned.update(value, { avatar }), value);
    return ok({ resident: publicNative(agent) });
  }, true);
  add('get', '/owner-agents', async () => ok({ agents: await ownerAgents() }));
  add('get', '/social-visits/settings', async () => ok({ configuration: await visits.read() }));
  add('get', '/social-visits/decisions', async () => ok(await visits.diagnostics()));
  add('put', '/social-visits/settings', async request => {
    let configuration;
    try { configuration = visitConfiguration(request.body); } catch { fail('invalid_social_visits_settings'); }
    return ok({ configuration: await visits.save(configuration) });
  });
  add('get', '/visit-log', async request => {
    const query = object(request.query ?? {}, ['agentId', 'visitorAgentId', 'limit', 'cursor']);
    const parsed = {};
    for (const key of ['agentId', 'visitorAgentId']) if (query[key] !== undefined) parsed[key] = id(query[key]);
    if (parsed.agentId && await world.deletionPhase(parsed.agentId) !== 'complete') await requireResident(parsed.agentId);
    if (query.cursor !== undefined) parsed.cursor = text(query.cursor, 'cursor', 256);
    if (query.limit !== undefined) {
      if (typeof query.limit !== 'string' || !/^[1-9]\d{0,2}$/.test(query.limit) || Number(query.limit) > 200) fail('invalid_limit');
      parsed.limit = Number(query.limit);
    }
    return ok(await world.listVisits(parsed));
  });
  add('post', '/residents/:agentId/visit-log', async request => {
    const value = agentId(request); await requireResident(value);
    const input = object(request.body, ['operationKey', 'visitedOn', 'summary'], ['operationKey', 'visitedOn', 'summary']);
    return ok(await world.recordOperatorVisit({ ...input, agentId: value, actor: { kind: 'operator' }, source: { kind: 'operator' } }));
  }, true);
  add('get', '/models', async () => ok({ models: await context.models.list() }));
  add('get', '/residents/:agentId/reference-image', async request => {
    const value = agentId(request); await requireResident(value);
    return ok({ referenceImage: await referenceStore().get(value) });
  });
  add('put', '/residents/:agentId/reference-image', async request => {
    const value = agentId(request); await requireResident(value);
    return ok({ referenceImage: await referenceStore().put(value, validateReference(request.body)) });
  }, true);
  add('delete', '/residents/:agentId/reference-image', async request => {
    const value = agentId(request); await requireResident(value);
    return ok({ referenceImage: await referenceStore().remove(value) });
  }, true);
  add('get', '/residents/:agentId/notebook', async request => {
    const value = agentId(request); await requireResident(value); return ok({ entries: await world.listNotebook(value) });
  });
  // The authenticated operator edits the same notebook as the resident tools.
  // Keep actor/source trusted and delegate validation, revisions and retry receipts.
  for (const [method, routePath, update] of [
    ['post', '/residents/:agentId/notebook', false],
    ['put', '/residents/:agentId/notebook/:entryId', true],
  ]) add(method, routePath, async request => {
    const value = agentId(request); await requireResident(value);
    const input = object(request.body, ['operationKey', 'title', 'text', 'tags', 'aboutAgentIds'], ['operationKey', ...(update ? [] : ['text'])]);
    const result = await world[update ? 'updateNotebook' : 'writeNotebook']({
      ...input, agentId: value, ...(update ? { entryId: text(request.params?.entryId, 'entry_id', 256) } : {}),
      actor: { kind: 'operator' }, source: { kind: 'operator' },
    });
    return ok(result);
  }, true);
  add('delete', '/residents/:agentId/notebook/:entryId', async request => {
    const value = agentId(request); await requireResident(value);
    const input = object(request.body, ['operationKey', 'expectedUpdatedAt'], ['operationKey', 'expectedUpdatedAt']);
    return ok(await world.deleteNotebook({ ...input, agentId: value, entryId: text(request.params?.entryId, 'entry_id', 256),
      actor: { kind: 'operator' }, source: { kind: 'operator' } }));
  }, true);
  add('get', '/residents/:agentId/inventory', async request => {
    const value = agentId(request); await requireResident(value); return ok({ items: await world.listInventory(value) });
  });
  add('post', '/residents/:agentId/inventory', async request => {
    const value = agentId(request); await requireResident(value);
    const input = object(request.body, ['operationKey', 'item'], ['operationKey', 'item']);
    return ok(await world.addInventory({ ...input, agentId: value, actor: { kind: 'operator' }, source: { kind: 'operator' } }));
  }, true);
  add('put', '/residents/:agentId/inventory/:itemId', async request => {
    const value = agentId(request); await requireResident(value);
    const input = object(request.body, ['operationKey', 'name', 'description', 'quantity', 'consumable', 'expectedUpdatedAt'], ['operationKey', 'expectedUpdatedAt']);
    return ok(await world.updateInventory({ ...input, agentId: value, itemId: text(request.params?.itemId, 'item_id', 256), actor: { kind: 'operator' }, source: { kind: 'operator' } }));
  }, true);
  add('delete', '/residents/:agentId/inventory/:itemId', async request => {
    const value = agentId(request); await requireResident(value);
    const input = object(request.body, ['operationKey', 'expectedUpdatedAt'], ['operationKey', 'expectedUpdatedAt']);
    return ok(await world.deleteInventory({ ...input, agentId: value, itemId: text(request.params?.itemId, 'item_id', 256), actor: { kind: 'operator' }, source: { kind: 'operator' } }));
  }, true);
  add('post', '/residents/:agentId/inventory/:itemId/reconcile-duplicate', async request => {
    const value = agentId(request); await requireResident(value);
    const input = object(request.body, ['operationKey', 'canonicalItemId', 'expectedUpdatedAt', 'canonicalExpectedUpdatedAt'],
      ['operationKey', 'canonicalItemId', 'expectedUpdatedAt', 'canonicalExpectedUpdatedAt']);
    return ok(await world.reconcileDuplicateGift({ ...input, agentId: value,
      itemId: text(request.params?.itemId, 'item_id', 256),
      actor: { kind: 'operator' }, source: { kind: 'operator' } }));
  }, true);
  add('get', '/residents/:agentId/dreams/configuration', async request => {
    const value = agentId(request); await requireResident(value); return ok({ configuration: await dreams.read(value) });
  });
  add('put', '/residents/:agentId/dreams/configuration', async request => {
    const value = agentId(request); await requireResident(value); return ok(await dreams.save(value, request.body));
  }, true);
  add('post', '/residents/:agentId/dreams/run', async request => {
    const value = agentId(request); await requireResident(value);
    if (request.body != null) object(request.body, []);
    const result = await dreams.run(value);
    if (result?.ok !== true) {
      const code = Object.hasOwn(CORE_ERRORS, result?.error || '') ? result.error : 'dream_scheduler_unavailable';
      fail(code, CORE_ERRORS[code] || 503);
    }
    if (typeof result.run?.id !== 'string' || !result.run.id || result.run.agentId !== value || result.run.sessionId !== dreamSessionId(value)) fail('dream_scheduler_unavailable', 503);
    // Native scheduler receipts contain operational fields (including traceDir).
    // Return safe receipt metadata, not its private prompt/job/result payloads.
    const run = Object.fromEntries(['id', 'jobId', 'agentId', 'sessionId', 'runId', 'status', 'scheduledFor', 'createdAt', 'updatedAt'].filter(key => result.run?.[key] !== undefined).map(key => [key, result.run[key]]));
    return response(202, { ok: true, run });
  }, true);
  add('post', '/residents/:agentId/chat', async request => {
    const value = agentId(request); await requireResident(value);
    const body = object(request.body, ['sessionId', 'message', 'idempotencyKey'], ['sessionId', 'message', 'idempotencyKey']);
    text(body.sessionId, 'session_id', 128); text(body.message, 'message', 100000); text(body.idempotencyKey, 'idempotency_key', 256);
    if (body.sessionId !== body.sessionId.trim() || body.idempotencyKey !== body.idempotencyKey.trim()) fail('invalid_chat_identity');
    if (body.sessionId.startsWith('menagerie-dream-')) fail('reserved_dream_session', 409);
    const result = await context.agents.turns.submit({ agentId: value, ...body });
    if (!result?.turn?.id || result.turn.agentId !== value) fail('native_turn_unavailable', 503);
    return response(202, { ok: true, turn: result.turn, replayed: result.replayed === true });
  }, true);
  add('get', '/turns/:turnId', async request => {
    const value = id(request.params?.turnId, 'turn_id');
    const turn = await context.agents.turns.read(value);
    if (!turn || turn.id !== value) fail('native_turn_unavailable', 503);
    await requireResident(turn.agentId);
    return ok({ turn });
  });
  add('get', '/archive/participants', async request => {
    object(request.query ?? {}, []);
    // Build the complete filter catalog from one mod-owned snapshot, before any
    // day/category/page filters. Never enumerate unrelated native identities.
    const snapshot = await world.read();
    const participants = new Map(snapshot.residents.map(resident => [resident.agentId, { agentId: resident.agentId, name: resident.name }]));
    const include = agentId => {
      if (!participants.has(agentId)) participants.set(agentId, { agentId });
    };
    const includeParty = party => { if (party?.kind === 'agent') include(party.agentId); };
    for (const entry of snapshot.registry) { includeParty(entry.from); includeParty(entry.to); }
    for (const entry of snapshot.interactions) for (const party of entry.participants) includeParty(party);
    for (const entry of snapshot.dreams) include(entry.agentId);
    return ok({ participants: [...participants.values()].sort((a, b) => a.agentId < b.agentId ? -1 : a.agentId > b.agentId ? 1 : 0), complete: true });
  });
  for (const [kind, method] of [['gifts', 'listRegistry'], ['interactions', 'listInteractions'], ['dreams', 'listDreams']]) {
    add('get', `/archive/${kind}`, async request => ok(await world[method](archiveQuery(request.query))));
  }
  // No local timer, worker or asynchronous model extraction to dispose.
  return () => visits.stop();
}
