import { randomUUID, createHash } from 'node:crypto';

export const WORLD_SETTING_KEY = 'world/v1';
export class WorldError extends Error {
  constructor(code, statusCode = 400) { super(code); this.name = 'WorldError'; this.code = code; this.statusCode = statusCode; }
}
const fail = (code, status = 400) => { throw new WorldError(code, status); };
const copy = value => structuredClone(value);
const own = (value, key) => Object.hasOwn(value, key);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function object(value, allowed, required = []) {
  if (!plain(value) || Object.keys(value).some(key => !allowed.includes(key)) || required.some(key => !own(value, key))) fail('invalid_fields');
  return value;
}
// Match JSON Schema maxLength for authored fields only. Identity, source,
// operation and storage keys retain their existing code-unit contracts.
const editorial = new Set(['text', 'title', 'tags', 'soul', 'orientation', 'item_name', 'description',
  'what', 'where', 'why', 'occasion', 'notes', 'operator_statement', 'summary', 'unfinished']);
export function fieldLength(value, field) {
  if (!editorial.has(field)) return value.length;
  let count = 0;
  for (const _ of value) count++;
  return count;
}
function text(value, name, max = 4000, empty = false) {
  if (typeof value !== 'string' || fieldLength(value, name) > max || (!empty && !value.trim())) fail(`invalid_${name}`);
  return value;
}
const notebookText = value => text(value, 'text', 8000);
function ownerId(value) {
  if (value === null) return null;
  if (typeof value !== 'string' || !/^[A-Za-z0-9._-]{1,96}$/.test(value) || ['.', '..'].includes(value)) fail('invalid_owner_agent_id');
  return value;
}
function profileEditor(entry, input, actor) {
  if (actor.kind === 'operator') return;
  if (!entry.ownerAgentId || actor.agentId !== entry.ownerAgentId) fail('resident_profile_forbidden', 403);
  if (own(input, 'name') || own(input, 'ownerAgentId')) fail('operator_required', 403);
}
function quantity(value) {
  if (!Number.isSafeInteger(value) || value <= 0) fail('invalid_quantity');
  return value;
}
function party(value) {
  if (value?.kind === 'operator') { object(value, ['kind'], ['kind']); return { kind: 'operator' }; }
  object(value, ['kind', 'agentId'], ['kind', 'agentId']);
  if (value.kind !== 'agent') fail('invalid_party');
  return { kind: 'agent', agentId: text(value.agentId, 'agent_id', 256) };
}
const agentParty = agentId => ({ kind: 'agent', agentId });
const same = (a, b) => Boolean(a && b && a.kind === b.kind && (a.kind === 'operator' || a.agentId === b.agentId));
function sourceValue(value) {
  if (value === undefined) return undefined;
  object(value, ['kind', 'agentId', 'sessionId', 'runId', 'jobId'], ['kind']);
  const result = { kind: text(value.kind, 'source_kind', 100) };
  for (const key of ['agentId', 'sessionId', 'runId', 'jobId']) if (value[key] !== undefined) result[key] = text(value[key], `source_${key}`, 256);
  return result;
}
function strings(value, name, maxCount = 30, maxLength = 256) {
  if (!Array.isArray(value) || value.length > maxCount) fail(`invalid_${name}`);
  const result = value.map(entry => text(entry, name, maxLength));
  if (new Set(result).size !== result.length) fail(`duplicate_${name}`);
  return result;
}
function narrative(input) {
  const result = {};
  for (const key of ['why', 'occasion', 'notes']) if (input[key] !== undefined) result[key] = text(input[key], key, 4000, true);
  return result;
}
function itemInput(value) {
  object(value, ['name', 'quantity', 'consumable', 'description'], ['name', 'quantity', 'consumable']);
  const result = { name: text(value.name, 'item_name', 256), quantity: quantity(value.quantity), consumable: value.consumable };
  if (typeof result.consumable !== 'boolean') fail('invalid_consumable');
  if (value.description !== undefined) result.description = text(value.description, 'description', 4000, true);
  return result;
}
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (plain(value)) return `{${Object.keys(value).filter(key => value[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function dateStamp(value) {
  if (!(value instanceof Date)) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)) fail('invalid_time');
    // Reject rollover dates rather than changing a participant's supplied date.
    const day = new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
    if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value.slice(0, 10)) fail('invalid_time');
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) fail('invalid_time');
  return date.toISOString();
}
const digest = value => createHash('sha256').update(value).digest('hex');
function civilDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail('invalid_visited_on');
  if (dateStamp(`${value}T00:00:00.000Z`).slice(0, 10) !== value) fail('invalid_visited_on');
  return value;
}
function emptyWorld() {
  return { version: 1, revision: 0, residents: [], items: [], notebook: [], registry: [], interactions: [], dreams: [], visits: [], operations: [], residentDeletions: [] };
}
// Validate durable records before using them; never silently replace unfamiliar/corrupt state.
function validateWorld(state) {
  try {
    object(state, Object.keys(emptyWorld()), Object.keys(emptyWorld()).filter(key => !['visits', 'residentDeletions'].includes(key)));
    // Additive upgrade: old worlds have no journal; never manufacture past visits.
    if (!own(state, 'visits')) state.visits = [];
    if (!own(state, 'residentDeletions')) state.residentDeletions = [];
    if (state.version !== 1 || !Number.isSafeInteger(state.revision) || state.revision < 0) fail('invalid_state');
    for (const key of ['residents', 'items', 'notebook', 'registry', 'interactions', 'dreams', 'visits', 'operations', 'residentDeletions']) if (!Array.isArray(state[key])) fail('invalid_state');
    const ids = new Set();
    for (const resident of state.residents) {
      object(resident, ['agentId', 'name', 'soul', 'orientation', 'ownerAgentId', 'createdAt', 'updatedAt'], ['agentId', 'name', 'soul', 'orientation', 'createdAt', 'updatedAt']);
      text(resident.agentId, 'agent_id', 256); text(resident.name, 'name', 256); text(resident.soul, 'soul', 100000, true); text(resident.orientation, 'orientation', 100000, true);
      if (own(resident, 'ownerAgentId')) { ownerId(resident.ownerAgentId); if (resident.ownerAgentId === resident.agentId) fail('invalid_owner_agent_id'); }
      if (ids.has(`resident:${resident.agentId}`)) fail('invalid_state');
      ids.add(`resident:${resident.agentId}`); dateStamp(resident.createdAt); dateStamp(resident.updatedAt);
    }
    const retired = new Set();
    for (const entry of state.residentDeletions) {
      object(entry, ['agentId', 'phase'], ['agentId', 'phase']);
      if (!ownerId(entry.agentId) || retired.has(entry.agentId) || !['pending', 'complete'].includes(entry.phase) ||
          (entry.phase === 'pending') !== ids.has(`resident:${entry.agentId}`)) fail('invalid_state');
      retired.add(entry.agentId);
    }
    const allIds = new Set();
    for (const key of ['items', 'notebook', 'registry', 'interactions', 'dreams', 'visits']) for (const entry of state[key]) {
      if (!plain(entry)) fail('invalid_state');
      text(entry.id, 'id', 256);
      if (allIds.has(entry.id)) fail('invalid_state');
      allIds.add(entry.id); dateStamp(entry.createdAt); dateStamp(entry.updatedAt);
    }
    for (const item of state.items) {
      text(item.name, 'item_name', 256); text(item.rootId, 'root_id', 256);
      if (!Number.isSafeInteger(item.quantity) || item.quantity < 0 || typeof item.consumable !== 'boolean' || !plain(item.origin) || !Array.isArray(item.history) || !Array.isArray(item.annotations)) fail('invalid_state');
      party(item.owner); party(item.holder); party(item.origin.actor); dateStamp(item.origin.at); sourceValue(item.origin.source); narrative(item.origin);
      const root = state.items.find(entry => entry.id === item.rootId);
      if (!root || root.rootId !== root.id || canonical(root.origin) !== canonical(item.origin)) fail('invalid_state');
      if (!same(item.owner, item.holder) && !item.loanId) fail('invalid_state');
      if (item.loanId !== undefined) {
        const loan = state.registry.find(entry => entry.id === item.loanId && entry.kind === 'loan');
        if (!loan || loan.status !== 'open' || loan.itemId !== item.id || !same(loan.from, item.owner) || !same(loan.to, item.holder) || item.quantity !== loan.quantity - loan.returnedQuantity) fail('invalid_state');
      }
      for (const event of item.history) { if (!plain(event)) fail('invalid_state'); text(event.kind, 'history_kind', 100); dateStamp(event.at); party(event.actor); }
      for (const annotation of item.annotations) { text(annotation.text, 'text', 4000); dateStamp(annotation.at); party(annotation.actor); sourceValue(annotation.source); }
    }
    // A reconciled duplicate remains an auditable zero-quantity holding. Its
    // gift is retained in the raw aggregate, but cannot count as a second gift.
    for (const item of state.items) {
      const gift = state.registry.filter(row => row.kind === 'gift' && row.itemId === item.id);
      if (item.duplicateOf === undefined) {
        if (gift.some(row => row.duplicateOf !== undefined)) fail('invalid_state');
        continue;
      }
      text(item.duplicateOf, 'duplicate_of', 256);
      const canonicalItem = state.items.find(row => row.id === item.duplicateOf);
      const canonicalGift = state.registry.filter(row => row.kind === 'gift' && row.itemId === item.duplicateOf && row.id === gift[0]?.duplicateOf);
      if (!canonicalItem || canonicalItem.id === item.id || canonicalItem.duplicateOf !== undefined ||
          item.quantity !== 0 || item.loanId !== undefined || gift.length !== 1 || canonicalGift.length !== 1 ||
          gift[0].duplicateOf !== canonicalGift[0].id || canonicalGift[0].duplicateOf !== undefined ||
          !same(gift[0].from, canonicalGift[0].from) || !same(gift[0].to, canonicalGift[0].to) ||
          gift[0].quantity !== canonicalGift[0].quantity ||
          !item.history.some(event => event.kind === 'duplicate-reconciled' && event.canonicalItemId === canonicalItem.id && event.exchangeId === gift[0].id && event.actor?.kind === 'operator' && event.at === gift[0].supersededAt) ||
          !canonicalItem.history.some(event => event.kind === 'duplicate-evidence' && event.duplicateItemId === item.id && event.duplicateGiftId === gift[0].id && event.canonicalGiftId === canonicalGift[0].id && event.actor?.kind === 'operator' && event.at === gift[0].supersededAt)) fail('invalid_state');
    }
    for (const key of ['notebook', 'dreams']) for (const entry of state[key]) {
      if (!state.residents.some(resident => resident.agentId === entry.agentId)) fail('invalid_state');
      if (key === 'notebook') notebookText(entry.text); else text(entry.text, 'text', 20000);
      party(entry.writtenBy); sourceValue(entry.source);
      if (entry.writtenBy.kind === 'agent' && entry.writtenBy.agentId !== entry.agentId) fail('invalid_state');
      if (entry.title !== undefined) text(entry.title, 'title', 200, true);
      if (key === 'notebook' && !Array.isArray(entry.revisions)) fail('invalid_state');
    }
    for (const entry of state.registry) {
      if (!['gift', 'loan', 'return'].includes(entry.kind)) fail('invalid_state');
      if (entry.from !== undefined) party(entry.from); else if (!entry.historical || entry.kind !== 'gift') fail('invalid_state'); party(entry.to); party(entry.recordedBy); quantity(entry.quantity); sourceValue(entry.source);
      if (entry.duplicateOf !== undefined) {
        if (entry.kind !== 'gift') fail('invalid_state');
        text(entry.duplicateOf, 'duplicate_of', 256); dateStamp(entry.supersededAt);
        if (entry.supersededBy?.kind !== 'operator' || Object.keys(entry.supersededBy).length !== 1) fail('invalid_state');
        const duplicate = state.items.find(item => item.id === entry.itemId);
        if (!duplicate || duplicate.duplicateOf === undefined) fail('invalid_state');
      } else if (entry.supersededAt !== undefined || entry.supersededBy !== undefined) fail('invalid_state');
      if (entry.historical !== undefined && entry.historical !== true) fail('invalid_state');
      if (entry.when !== undefined) dateStamp(entry.when);
      for (const key of ['what', 'where']) if (entry[key] !== undefined) text(entry[key], key, 4000);
      if (same(entry.from, entry.to) || !state.items.some(item => item.id === entry.itemId)) fail('invalid_state');
      if (entry.kind === 'loan') {
        if (!['open', 'returned'].includes(entry.status) || !Number.isSafeInteger(entry.returnedQuantity) || entry.returnedQuantity < 0 || entry.returnedQuantity > entry.quantity || (entry.status === 'returned') !== (entry.returnedQuantity === entry.quantity)) fail('invalid_state');
        const returned = state.registry.filter(row => row.kind === 'return' && row.loanId === entry.id);
        if (returned.reduce((sum, row) => sum + row.quantity, 0) !== entry.returnedQuantity) fail('invalid_state');
        if (entry.status === 'open' && !state.items.some(item => item.id === entry.itemId && item.loanId === entry.id)) fail('invalid_state');
      }
      if (entry.kind === 'return') {
        const loan = state.registry.find(row => row.id === entry.loanId && row.kind === 'loan');
        if (!loan || !same(entry.from, loan.to) || !same(entry.to, loan.from)) fail('invalid_state');
      }
    }
    for (const entry of state.interactions) {
      if (!Array.isArray(entry.participants) || !entry.participants.length || new Set(entry.participants.map(canonical)).size !== entry.participants.length || !Array.isArray(entry.revisions)) fail('invalid_state');
      entry.participants.forEach(party); text(entry.what, 'what', 4000); party(entry.reportedBy); sourceValue(entry.source); assertSource(entry.reportedBy, entry.source); interactionFields(state, entry);
      if (!entry.participants.some(who => same(who, entry.reportedBy))) fail('invalid_state');
    }
    for (const entry of state.visits) {
      object(entry, ['id', 'agentId', 'visitorAgentId', 'visitedOn', 'summary', 'unfinished', 'source', 'createdAt', 'updatedAt'], ['id', 'agentId', 'summary', 'source', 'createdAt', 'updatedAt']);
      if ((!ids.has(`resident:${entry.agentId}`) && !retired.has(entry.agentId)) || entry.agentId === entry.visitorAgentId) fail('invalid_state');
      text(entry.summary, 'summary', 4000);
      if (entry.source?.kind === 'operator') {
        object(entry.source, ['kind'], ['kind']); civilDate(entry.visitedOn);
        if (own(entry, 'visitorAgentId') || own(entry, 'unfinished')) fail('invalid_state');
      } else {
        text(entry.visitorAgentId, 'visitor_agent_id', 256);
        if (own(entry, 'visitedOn')) fail('invalid_state');
        assertSource(agentParty(entry.visitorAgentId), entry.source);
      }
      if (entry.unfinished !== undefined) text(entry.unfinished, 'unfinished', 2000, true);
      sourceValue(entry.source);
    }
    const receipts = new Set();
    for (const receipt of state.operations) {
      if (!plain(receipt) || !plain(receipt.result)) fail('invalid_state');
      text(receipt.scope, 'scope', 5000); text(receipt.fingerprint, 'fingerprint', 2000000); dateStamp(receipt.at);
      if (receipts.has(receipt.scope)) fail('invalid_state'); receipts.add(receipt.scope);
    }
    return state;
  } catch { fail('invalid_world_state', 409); }
}
const common = ['operationKey', 'actor', 'source'];
const noteFields = ['title', 'tags', 'aboutAgentIds'];
function notebookFields(input, requireText = false) {
  const result = {};
  if (input.text !== undefined || requireText) result.text = notebookText(input.text);
  if (input.title !== undefined) result.title = text(input.title, 'title', 200, true);
  if (input.tags !== undefined) result.tags = strings(input.tags, 'tags', 20, 64);
  if (input.aboutAgentIds !== undefined) result.aboutAgentIds = strings(input.aboutAgentIds, 'about_agent_ids');
  return result;
}
function assertSource(actor, source) {
  if (actor.kind === 'agent' && (!source || source.agentId !== actor.agentId || (!source.sessionId && !source.runId))) fail('interaction_source_required', 403);
}
function interactionFields(state, input) {
  const result = {};
  if (input.what !== undefined) result.what = text(input.what, 'what', 4000);
  if (input.when !== undefined) result.when = dateStamp(text(input.when, 'when', 100));
  if (input.notes !== undefined) result.notes = text(input.notes, 'notes', 4000, true);
  if (input.projectRefs !== undefined) result.projectRefs = strings(input.projectRefs, 'project_refs');
  if (input.exchangeIds !== undefined) {
    result.exchangeIds = strings(input.exchangeIds, 'exchange_ids');
    if (result.exchangeIds.some(id => !state.registry.some(entry => entry.id === id))) fail('exchange_not_found', 404);
  }
  return result;
}

// Literal, field-local search over the record currently displayed. Deliberately
// exclude prior revisions and unrelated resident notebook/profile content.
function archiveSearchValues(entry, names) {
  const values = [];
  const add = value => { if (typeof value === 'string' || typeof value === 'number') values.push(String(value)); };
  const agent = agentId => { add(agentId); if (names.has(agentId)) add(names.get(agentId)); };
  const actor = value => {
    if (value?.kind === 'agent') agent(value.agentId);
    else if (value?.kind === 'operator') add('operator');
  };
  for (const key of ['id', 'kind', 'quantity', 'status', 'returnedQuantity', 'duplicateOf', 'why', 'occasion', 'notes', 'operatorStatement', 'itemId', 'loanId', 'title', 'text', 'what', 'where', 'when', 'createdAt', 'updatedAt']) add(entry[key]);
  if (entry.historical === true) add('historical report');
  for (const key of ['name', 'description']) add(entry.item?.[key]);
  for (const key of ['from', 'to', 'recordedBy', 'reportedBy', 'writtenBy', 'lastEditedBy']) actor(entry[key]);
  for (const value of entry.participants || []) actor(value);
  if (entry.agentId !== undefined) agent(entry.agentId);
  for (const key of ['exchangeIds', 'projectRefs']) for (const value of entry[key] || []) add(value);
  for (const source of [entry.source, entry.lastEditSource]) if (source) {
    for (const key of ['kind', 'sessionId', 'runId', 'jobId']) add(source[key]);
    if (source.agentId !== undefined) agent(source.agentId);
  }
  return values;
}

export function createWorldStore({ settings, clock = () => new Date().toISOString(), idFactory = kind => `${kind}_${randomUUID()}` } = {}) {
  if (typeof settings?.get !== 'function' || typeof settings?.set !== 'function') throw new TypeError('settings_get_set_required');
  if (typeof clock !== 'function' || typeof idFactory !== 'function') throw new TypeError('clock_and_id_factory_must_be_functions');
  let state = null;
  let tail = Promise.resolve();
  const enqueue = action => {
    const result = tail.then(action);
    tail = result.catch(() => {});
    return result;
  };
  const ensureLoaded = async () => {
    // Activation of a staged replacement may precede the old host's final
    // completed write. Always reread the durable row at operation admission;
    // never let an activation-time snapshot overwrite a later gift or note.
    const stored = await settings.get(WORLD_SETTING_KEY, null);
    state = stored === null || stored === undefined ? emptyWorld() : validateWorld(copy(stored));
    return state;
  };
  const readWith = action => enqueue(async () => copy(action(await ensureLoaded())));
  const resident = (draft, agentId) => {
    text(agentId, 'agent_id', 256);
    return draft.residents.find(entry => entry.agentId === agentId) || fail('resident_not_found', 404);
  };
  const self = (draft, agentId, actor) => {
    resident(draft, agentId);
    if (actor.kind === 'agent' && actor.agentId !== agentId) fail('resident_scope_forbidden', 403);
  };
  const inventoryEditor = (draft, agentId, actor) => {
    const entry = resident(draft, agentId);
    if (actor.kind === 'agent' && actor.agentId !== agentId && entry.ownerAgentId !== actor.agentId) fail('resident_scope_forbidden', 403);
  };
  const operatorOnly = actor => { if (actor.kind !== 'operator') fail('operator_required', 403); };
  const newId = (draft, kind) => {
    const id = text(idFactory(kind), 'generated_id', 256);
    if (['items', 'notebook', 'registry', 'interactions', 'dreams', 'visits'].some(key => draft[key].some(entry => entry.id === id))) fail('id_collision', 409);
    return id;
  };
  const findItem = (draft, id) => draft.items.find(item => item.id === text(id, 'item_id', 256)) || fail('item_not_found', 404);
  const held = (item, holder) => { if (item.duplicateOf !== undefined) fail('duplicate_item_retired', 409); if (!same(item.holder, holder)) fail('item_not_held', 403); };
  const owned = (item, owner) => { if (!same(item.owner, owner) || item.loanId) fail('borrowed_property', 403); };
  const enough = (item, amount) => { quantity(amount); if (amount > item.quantity) fail('insufficient_quantity', 409); };
  const history = (item, event) => { item.history.push(copy(event)); item.updatedAt = event.at; };
  const createItem = (draft, description, owner, origin, at) => {
    const id = newId(draft, 'item');
    const item = { id, rootId: id, ...description, owner: copy(owner), holder: copy(owner), origin: copy(origin), createdAt: at, updatedAt: at, history: [], annotations: [] };
    draft.items.push(item);
    return item;
  };
  const split = (draft, item, amount, actor, at) => {
    enough(item, amount);
    if (amount === item.quantity) return item;
    const lot = { ...copy(item), id: newId(draft, 'item'), quantity: amount, createdAt: at, updatedAt: at };
    item.quantity -= amount;
    history(item, { kind: 'split-out', quantity: amount, itemId: lot.id, at, actor, from: copy(item.holder), to: copy(item.holder) });
    history(lot, { kind: 'split-in', quantity: amount, itemId: item.id, at, actor, from: copy(item.holder), to: copy(item.holder) });
    draft.items.push(lot);
    return lot;
  };
  // Only a single writable host is supported. Admission, the durable deletion
  // fence and final cleanup share the same world queue as ALL tool writes.
  const deletion = (draft, agentId) => draft.residentDeletions.find(row => row.agentId === agentId);
  const fence = (draft, agentId) => {
    if (agentId && deletion(draft, agentId)) fail('resident_id_retired', 409);
  };
  async function changeLifecycle(change) {
    return enqueue(async () => {
      const draft = copy(await ensureLoaded());
      if (!change(draft)) return;
      draft.revision++;
      await settings.set(WORLD_SETTING_KEY, validateWorld(draft));
    });
  }
  function personalReceipt(receipt, who) {
    // A format change must fail *before* deleting the native identity.
    try {
      const [method, actor] = JSON.parse(receipt.scope), input = JSON.parse(receipt.fingerprint);
      if (typeof method !== 'string' || !plain(input)) fail('invalid_world_state', 409);
      return same(party(actor), who) || (method !== 'recordVisit' && input.agentId === who.agentId);
    } catch { fail('invalid_world_state', 409); }
  }
  function purgePersonalRecords(draft, agentId) {
    const who = agentParty(agentId);
    for (const key of ['residents', 'notebook', 'dreams']) draft[key] = draft[key].filter(row => row.agentId !== agentId);
    // The outgoing journal belongs to its visitor; preserve other visitors'
    // histories about this resident, not this deleted author's private records.
    draft.visits = draft.visits.filter(row => row.visitorAgentId !== agentId && !(row.source.kind === 'operator' && row.agentId === agentId));

    // Shared registry entries and surviving lots depend on stable item IDs,
    // including split roots, craft inputs and superseded gifts. Keep their
    // transitive provenance; only destroy lots private to this resident.
    const byId = new Map(draft.items.map(item => [item.id, item]));
    const keep = new Set(), todo = [...draft.registry.map(row => row.itemId),
      ...draft.items.filter(item => !same(item.owner, who) || !same(item.holder, who)).map(item => item.id)];
    while (todo.length) {
      const id = todo.pop(), item = byId.get(id);
      if (!item || keep.has(id)) continue;
      keep.add(id); todo.push(item.rootId, item.duplicateOf);
      for (const event of [item.origin, ...item.history]) {
        todo.push(event.itemId, event.outputItemId, event.canonicalItemId, event.duplicateItemId);
        for (const input of event.inputs || []) todo.push(input.itemId);
      }
    }
    draft.items = draft.items.filter(item => keep.has(item.id));
    const at = dateStamp(clock());
    for (const item of draft.items) if (same(item.owner, who) && same(item.holder, who) && item.quantity > 0) {
      history(item, { kind: 'resident-removed', actor: { kind: 'operator' }, quantity: item.quantity, at });
      item.quantity = 0;
    }
    // Receipts include full prior profile/notebook/Dream/item snapshots. Do
    // not erase unrelated receipts just because their free text mentions ID.
    draft.operations = draft.operations.filter(receipt => !personalReceipt(receipt, who));
  }
  function write(method, supplied, fields, action, admit = null) {
    let input;
    try { input = copy(supplied); } catch { return Promise.reject(new WorldError('invalid_input')); }
    return enqueue(async () => {
      object(input, [...fields, ...common], ['operationKey']);
      const operationKey = text(input.operationKey, 'operation_key', 256);
      const actor = input.actor === undefined ? { kind: 'operator' } : party(input.actor);
      const source = sourceValue(input.source);
      if (actor.kind === 'agent' && source?.agentId !== undefined && source.agentId !== actor.agentId) fail('source_actor_mismatch', 403);
      const semantic = Object.fromEntries(Object.entries(input).filter(([key]) => !common.includes(key)));
      const fingerprint = canonical(semantic);
      const scope = canonical([method, actor, operationKey]);
      const current = await ensureLoaded();
      fence(current, actor.agentId); fence(current, input.agentId); fence(current, input.to?.agentId);
      // Authorization is evaluated against current ownership even on an exact retry.
      admit?.(current, input, { actor, source });
      const prior = current.operations.find(entry => entry.scope === scope);
      if (prior) {
        const redacted = ['writeNotebook', 'updateNotebook'].includes(method) && JSON.parse(prior.fingerprint).deletedNotebookFingerprint;
        if (prior.fingerprint !== fingerprint && (!redacted || redacted !== digest(fingerprint))) fail('operation_key_conflict', 409);
        return { ok: true, ...copy(prior.result), replayed: true };
      }
      const draft = copy(current);
      const at = dateStamp(clock());
      const result = action(draft, input, { actor, source, at });
      draft.revision += 1;
      draft.operations.push({ scope, fingerprint, result: copy(result), at });
      // Pass a separate value: neither returned state nor a settings implementation can mutate our published draft.
      try { await settings.set(WORLD_SETTING_KEY, copy(draft)); }
      catch (error) { state = null; throw error; }
      state = draft;
      return { ok: true, ...copy(result), replayed: false };
    });
  }
  const origin = (kind, input, { actor, source, at }, extra = {}) => ({ kind, actor: copy(actor), at, ...(source ? { source: copy(source) } : {}), ...narrative(input), ...extra });
  function page(entries, query = {}, matches = () => true, timeKey = 'createdAt', residents = []) {
    object(query, ['agentId', 'date', 'timeZone', 'search', 'limit', 'cursor']);
    const search = query.search === undefined ? '' : text(query.search, 'search', 500, true).trim().toLowerCase();
    const names = search ? new Map(residents.map(resident => [resident.agentId, resident.name])) : null;
    if (query.agentId !== undefined) text(query.agentId, 'agent_id', 256);
    if (query.date !== undefined) {
      text(query.date, 'date', 10);
      const date = new Date(`${query.date}T00:00:00.000Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(query.date) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== query.date) fail('invalid_date');
    }
    // Existing callers keep UTC civil-day semantics. A host may explicitly supply
    // its calendar's IANA timezone; never infer it from server/operator settings.
    let dayFormatter;
    if (query.timeZone !== undefined) {
      text(query.timeZone, 'time_zone', 100);
      if (query.timeZone !== query.timeZone.trim() || /^[+-]/.test(query.timeZone)) fail('invalid_time_zone');
      try {
        dayFormatter = new Intl.DateTimeFormat('en-US', {
          timeZone: query.timeZone, calendar: 'iso8601', numberingSystem: 'latn',
          year: 'numeric', month: '2-digit', day: '2-digit', era: 'short',
        });
      } catch { fail('invalid_time_zone'); }
    }
    const dayOf = stamp => {
      if (!dayFormatter) return stamp.slice(0, 10);
      const parts = Object.fromEntries(dayFormatter.formatToParts(new Date(stamp)).map(part => [part.type, part.value]));
      const year = parts.era === 'BC' ? 1 - Number(parts.year) : Number(parts.year);
      return `${String(year).padStart(4, '0')}-${parts.month}-${parts.day}`;
    };
    const limit = query.limit === undefined ? 50 : quantity(query.limit);
    if (limit > 200) fail('invalid_limit');
    const ordered = entries.filter(entry => matches(entry, query.agentId) && (!search || archiveSearchValues(entry, names).some(value => value.toLowerCase().includes(search))) && (!query.date || dayOf(entry[timeKey] || entry.createdAt) === query.date)).sort((a, b) => (b[timeKey] || b.createdAt).localeCompare(a[timeKey] || a.createdAt) || b.id.localeCompare(a.id));
    let start = 0;
    if (query.cursor !== undefined) {
      text(query.cursor, 'cursor', 256);
      const index = ordered.findIndex(entry => entry.id === query.cursor);
      if (index < 0) fail('invalid_cursor');
      start = index + 1;
    }
    const selected = ordered.slice(start, start + limit);
    const hasMore = start + selected.length < ordered.length;
    return { entries: selected, hasMore, nextCursor: hasMore ? selected.at(-1).id : null };
  }
  const store = {
    load: () => readWith(value => value),
    read: () => readWith(value => value),
    archiveParticipants: () => readWith(draft => {
      const participants = new Map(draft.residents.map(resident => [resident.agentId, { agentId: resident.agentId, name: resident.name }]));
      const include = agentId => {
        if (!participants.has(agentId)) participants.set(agentId, { agentId });
      };
      const includeParty = party => { if (party?.kind === 'agent') include(party.agentId); };
      for (const entry of draft.registry) { includeParty(entry.from); includeParty(entry.to); }
      for (const entry of draft.interactions) for (const party of entry.participants) includeParty(party);
      for (const entry of draft.dreams) include(entry.agentId);
      return { participants: [...participants.values()].sort((a, b) => a.agentId < b.agentId ? -1 : a.agentId > b.agentId ? 1 : 0), complete: true };
    }),
    getResident: agentId => readWith(draft => { text(agentId, 'agent_id', 256); return !deletion(draft, agentId) && draft.residents.find(entry => entry.agentId === agentId) || null; }),
    listResidents: () => readWith(draft => draft.residents.filter(row => !deletion(draft, row.agentId))),
    deletionPhase: agentId => readWith(draft => deletion(draft, agentId)?.phase ?? null),
    pendingResidentDeletions: () => readWith(draft => draft.residentDeletions.filter(row => row.phase === 'pending').map(row => row.agentId)),
    beginResidentDeletion: agentId => changeLifecycle(draft => {
      resident(draft, agentId);
      if (deletion(draft, agentId)) return false;
      const who = agentParty(agentId);
      // Never destroy a lender's property, silently change custody, or leave
      // an outstanding loan with a borrower/lender who no longer exists.
      if (draft.registry.some(row => row.kind === 'loan' && row.status === 'open' &&
          (same(row.from, who) || same(row.to, who)))) fail('return_outstanding_loans_before_deleting_resident', 409);
      for (const receipt of draft.operations) personalReceipt(receipt, who);
      draft.residentDeletions.push({ agentId, phase: 'pending' });
      return true;
    }),
    releaseResidentDeletion: agentId => changeLifecycle(draft => {
      if (deletion(draft, agentId)?.phase !== 'pending') return false;
      draft.residentDeletions = draft.residentDeletions.filter(row => row.agentId !== agentId);
      return true;
    }),
    finishResidentDeletion: agentId => changeLifecycle(draft => {
      const intent = deletion(draft, agentId);
      if (!intent) fail('resident_deletion_not_pending', 409);
      if (intent.phase === 'complete') return false;
      purgePersonalRecords(draft, agentId);
      intent.phase = 'complete';
      return true;
    }),
    reconcileDeletedAgent: agentId => changeLifecycle(draft => {
      text(agentId, 'agent_id', 256);
      const before = JSON.stringify(draft);
      const residentRecord = draft.residents.find(entry => entry.agentId === agentId);
      if (residentRecord) {
        if (!deletion(draft, agentId)) draft.residentDeletions.push({ agentId, phase: 'pending' });
        const intent = deletion(draft, agentId);
        if (intent.phase === 'pending') { purgePersonalRecords(draft, agentId); intent.phase = 'complete'; }
      }
      // An ordinary goblin can own outgoing visit logs and private lots too.
      // It need not have a Menagerie resident profile for those to be erased.
      if (!residentRecord) purgePersonalRecords(draft, agentId);
      let changed = Boolean(residentRecord);
      for (const resident of draft.residents) if (resident.ownerAgentId === agentId) {
        delete resident.ownerAgentId;
        changed = true;
      }
      return changed || JSON.stringify(draft) !== before;
    }),
    listNotebook: agentId => readWith(draft => { resident(draft, agentId); return draft.notebook.filter(entry => entry.agentId === agentId); }),
    listInventory: (agentId, options = {}, actor = { kind: 'operator' }) => {
      const opts = copy(options);
      return readWith(draft => {
        inventoryEditor(draft, agentId, party(actor)); object(opts, ['includeHistory']);
        if (opts.includeHistory !== undefined && typeof opts.includeHistory !== 'boolean') fail('invalid_include_history');
        const who = agentParty(agentId);
        return draft.items.filter(item => opts.includeHistory
          ? same(item.owner, who) || same(item.holder, who) || item.history.some(event => ['from', 'to', 'owner', 'holder'].some(key => same(event[key], who)))
          : item.quantity > 0 && same(item.holder, who));
      });
    },
    listRegistry: (query = {}) => { const q = copy(query); return readWith(draft => page(draft.registry, q, (entry, id) => entry.duplicateOf === undefined && (!id || [entry.from, entry.to].some(value => same(value, agentParty(id)))), 'createdAt', draft.residents)); },
    listInteractions: (query = {}) => { const q = copy(query); return readWith(draft => page(draft.interactions, q, (entry, id) => !id || entry.participants.some(value => same(value, agentParty(id))), 'when', draft.residents)); },
    listDreams: (query = {}) => { const q = copy(query); return readWith(draft => page(draft.dreams, q, (entry, id) => !id || entry.agentId === id, 'createdAt', draft.residents)); },
    listVisits: (query = {}, actor = { kind: 'operator' }) => {
      const q = copy(query), who = party(actor);
      return readWith(draft => {
        object(q, ['agentId', 'visitorAgentId', 'limit', 'cursor']);
        if (q.agentId !== undefined && deletion(draft, q.agentId)?.phase !== 'complete') resident(draft, q.agentId);
        if (q.visitorAgentId !== undefined) text(q.visitorAgentId, 'visitor_agent_id', 256);
        if (who.kind === 'agent' && q.visitorAgentId !== undefined && q.visitorAgentId !== who.agentId) fail('visit_log_forbidden', 403);
        const visitor = who.kind === 'agent' ? who.agentId : q.visitorAgentId;
        const { visitorAgentId, ...paging } = q;
        return page(draft.visits, paging, (entry, id) => (!id || entry.agentId === id) && (!visitor || entry.visitorAgentId === visitor));
      });
    },
    listInboundVisits: (agentId, query = {}, actor) => {
      const q = copy(query), who = party(actor);
      return readWith(draft => {
        if (who.kind !== 'agent' || who.agentId !== agentId) fail('visit_log_forbidden', 403);
        resident(draft, agentId); fence(draft, agentId);
        object(q, ['limit', 'cursor']);
        const result = page(draft.visits, { ...q, agentId }, (entry, id) => entry.agentId === id);
        return { ...result, entries: result.entries.map(entry => entry.source.kind === 'operator'
          ? { id: entry.id, visitor: { kind: 'operator', name: 'Goblin King' }, visitedOn: entry.visitedOn, summary: entry.summary }
          : { id: entry.id, visitor: agentParty(entry.visitorAgentId), visitedOn: entry.createdAt.slice(0, 10) }) };
      });
    },
    recordOperatorVisit: input => write('recordOperatorVisit', input, ['agentId', 'visitedOn', 'summary'], (draft, value, meta) => {
      resident(draft, value.agentId);
      const entry = { id: newId(draft, 'visit'), agentId: value.agentId, visitedOn: civilDate(value.visitedOn),
        summary: text(value.summary, 'summary', 4000), source: { kind: 'operator' }, createdAt: meta.at, updatedAt: meta.at };
      draft.visits.push(entry); return { entry };
    }, (draft, value, meta) => { operatorOnly(meta.actor); resident(draft, value.agentId); }),
    recordVisit: input => write('recordVisit', input, ['agentId', 'summary', 'unfinished'], (draft, value, meta) => {
      resident(draft, value.agentId);
      if (meta.actor.kind !== 'agent' || meta.actor.agentId === value.agentId) fail('visit_visitor_required', 403);
      assertSource(meta.actor, meta.source);
      const entry = { id: newId(draft, 'visit'), agentId: value.agentId, visitorAgentId: meta.actor.agentId,
        summary: text(value.summary, 'summary', 4000), source: copy(meta.source), createdAt: meta.at, updatedAt: meta.at };
      if (value.unfinished !== undefined) entry.unfinished = text(value.unfinished, 'unfinished', 2000, true);
      draft.visits.push(entry); return { entry };
    }),
    addResident: input => write('addResident', input, ['agentId', 'name', 'soul', 'orientation', 'ownerAgentId'], (draft, value, { actor, at }) => {
      operatorOnly(actor);
      const agentId = text(value.agentId, 'agent_id', 256);
      if (draft.residents.some(entry => entry.agentId === agentId)) fail('resident_exists', 409);
      const entry = { agentId, name: text(value.name, 'name', 256), soul: text(value.soul, 'soul', 100000, true), orientation: text(value.orientation, 'orientation', 100000, true), createdAt: at, updatedAt: at };
      entry.ownerAgentId = value.ownerAgentId === undefined ? null : ownerId(value.ownerAgentId);
      if (entry.ownerAgentId === agentId) fail('invalid_owner_agent_id');
      draft.residents.push(entry); return { resident: entry };
    }),
    updateResident: input => write('updateResident', input, ['agentId', 'name', 'soul', 'orientation', 'ownerAgentId'], (draft, value, { actor, at }) => {
      const entry = resident(draft, value.agentId);
      if (!['name', 'soul', 'orientation', 'ownerAgentId'].some(key => value[key] !== undefined)) fail('empty_update');
      for (const key of ['name', 'soul', 'orientation']) if (value[key] !== undefined) entry[key] = text(value[key], key, key === 'name' ? 256 : 100000, key !== 'name');
      if (own(value, 'ownerAgentId')) { entry.ownerAgentId = ownerId(value.ownerAgentId); if (entry.ownerAgentId === entry.agentId) fail('invalid_owner_agent_id'); }
      entry.updatedAt = at; return { resident: entry };
    }, (current, value, { actor }) => profileEditor(resident(current, value.agentId), value, actor)),
    writeNotebook: input => write('writeNotebook', input, ['agentId', 'text', ...noteFields], (draft, value, meta) => {
      self(draft, value.agentId, meta.actor);
      const entry = { id: newId(draft, 'note'), agentId: value.agentId, ...notebookFields(value, true), writtenBy: meta.actor, ...(meta.source ? { source: meta.source } : {}), createdAt: meta.at, updatedAt: meta.at, revisions: [] };
      draft.notebook.push(entry); return { entry };
    }),
    updateNotebook: input => write('updateNotebook', input, ['agentId', 'entryId', 'text', ...noteFields], (draft, value, meta) => {
      self(draft, value.agentId, meta.actor);
      const entry = draft.notebook.find(note => note.id === text(value.entryId, 'entry_id', 256) && note.agentId === value.agentId) || fail('notebook_entry_not_found', 404);
      const fields = notebookFields(value);
      if (!Object.keys(fields).length) fail('empty_update');
      entry.revisions.push({ ...Object.fromEntries(['text', ...noteFields].filter(key => own(entry, key)).map(key => [key, copy(entry[key])])), at: meta.at, actor: meta.actor, ...(meta.source ? { source: meta.source } : {}) });
      const updatedAt = new Date(Math.max(Date.parse(meta.at), Date.parse(entry.updatedAt) + 1)).toISOString();
      Object.assign(entry, fields, { updatedAt }); return { entry };
    }),
    deleteNotebook: input => write('deleteNotebook', input, ['agentId', 'entryId', 'expectedUpdatedAt'], (draft, value) => {
      const entryId = text(value.entryId, 'entry_id', 256);
      const entry = draft.notebook.find(note => note.id === entryId && note.agentId === value.agentId) || fail('notebook_entry_not_found', 404);
      dateStamp(value.expectedUpdatedAt);
      if (entry.updatedAt !== value.expectedUpdatedAt) fail('notebook_entry_conflict', 409);
      draft.notebook = draft.notebook.filter(note => note !== entry);
      // Preserve retry fingerprints, but erase snapshots (including revisions)
      // so old write/update retries neither disclose nor resurrect a deleted note.
      for (const receipt of draft.operations) {
        const [method] = JSON.parse(receipt.scope);
        if (['writeNotebook', 'updateNotebook'].includes(method) && receipt.result.entry?.id === entryId && receipt.result.entry.agentId === value.agentId) {
          receipt.fingerprint = canonical({ agentId: value.agentId, deletedNotebookFingerprint: digest(receipt.fingerprint) });
          receipt.result = { deleted: true, entryId };
        }
      }
      return { deleted: true, entryId };
    }, (draft, value, meta) => { operatorOnly(meta.actor); resident(draft, value.agentId); }),
    addInventory: input => write('addInventory', input, ['agentId', 'item', 'why', 'occasion', 'notes'], (draft, value, meta) => {
      inventoryEditor(draft, value.agentId, meta.actor);
      const who = agentParty(value.agentId);
      const item = createItem(draft, itemInput(value.item), who, origin('added', value, meta), meta.at);
      history(item, { kind: 'added', quantity: item.quantity, at: meta.at, actor: meta.actor, to: who }); return { item };
    }, (current, value, { actor }) => inventoryEditor(current, value.agentId, actor)),
    updateInventory: input => write('updateInventory', input, ['agentId', 'itemId', 'name', 'description', 'quantity', 'consumable', 'expectedUpdatedAt'], (draft, value, meta) => {
      const item = findItem(draft, value.itemId);
      dateStamp(value.expectedUpdatedAt);
      if (value.expectedUpdatedAt !== item.updatedAt) fail('inventory_item_conflict', 409);
      const fields = Object.fromEntries(['name', 'description', 'quantity', 'consumable'].filter(key => own(value, key)).map(key => [key, value[key]]));
      if (!Object.keys(fields).length) fail('empty_update');
      const descriptor = itemInput({ name: item.name, quantity: item.quantity, consumable: item.consumable, ...(item.description !== undefined ? { description: item.description } : {}), ...fields });
      // A loan's remaining quantity is derived from its exchange/return records.
      // Metadata is editable, but changing that count would corrupt the loan.
      if (item.loanId && descriptor.quantity !== item.quantity) fail('borrowed_quantity_fixed', 409);
      const before = Object.fromEntries(['name', 'description', 'quantity', 'consumable'].filter(key => own(item, key)).map(key => [key, copy(item[key])]));
      Object.assign(item, descriptor);
      // Two edits can land in one clock tick. Keep the optimistic edit token
      // strictly increasing so the second writer cannot overwrite stale state.
      const at = new Date(Math.max(Date.parse(meta.at), Date.parse(item.updatedAt) + 1)).toISOString();
      history(item, { kind: meta.actor.kind === 'operator' ? 'operator-edited' : 'agent-edited', before, after: copy(descriptor), at, actor: meta.actor, ...(meta.source ? { source: meta.source } : {}) });
      return { item };
    }, (current, value, { actor }) => {
      inventoryEditor(current, value.agentId, actor);
      held(findItem(current, value.itemId), agentParty(value.agentId));
    }),
    deleteInventory: input => write('deleteInventory', input, ['agentId', 'itemId', 'expectedUpdatedAt'], (draft, value, meta) => {
      const item = findItem(draft, value.itemId);
      dateStamp(value.expectedUpdatedAt);
      if (value.expectedUpdatedAt !== item.updatedAt) fail('inventory_item_conflict', 409);
      if (item.loanId) fail('borrowed_quantity_fixed', 409);
      if (item.quantity === 0) fail('inventory_item_conflict', 409);
      const amount = item.quantity;
      item.quantity = 0;
      const at = new Date(Math.max(Date.parse(meta.at), Date.parse(item.updatedAt) + 1)).toISOString();
      history(item, { kind: meta.actor.kind === 'operator' ? 'operator-removed' : 'agent-removed', quantity: amount, at, actor: meta.actor, ...(meta.source ? { source: meta.source } : {}) });
      return { item };
    }, (current, value, { actor }) => {
      inventoryEditor(current, value.agentId, actor);
      held(findItem(current, value.itemId), agentParty(value.agentId));
    }),
    reconcileDuplicateGift: input => write('reconcileDuplicateGift', input,
      ['agentId', 'itemId', 'canonicalItemId', 'expectedUpdatedAt', 'canonicalExpectedUpdatedAt'], (draft, value, meta) => {
        operatorOnly(meta.actor);
        resident(draft, value.agentId);
        const duplicate = findItem(draft, value.itemId), canonicalItem = findItem(draft, value.canonicalItemId);
        dateStamp(value.expectedUpdatedAt); dateStamp(value.canonicalExpectedUpdatedAt);
        if (duplicate.id === canonicalItem.id || duplicate.updatedAt !== value.expectedUpdatedAt ||
            canonicalItem.updatedAt !== value.canonicalExpectedUpdatedAt) fail('inventory_item_conflict', 409);
        const who = agentParty(value.agentId);
        const eligible = item => item.rootId === item.id && item.quantity > 0 && item.loanId === undefined &&
          item.duplicateOf === undefined && same(item.owner, who) && same(item.holder, who) &&
          !draft.items.some(child => child.id !== item.id && child.rootId === item.id) &&
          item.history.every(event => ['added', 'historical-acquisition', 'gift'].includes(event.kind));
        if (!eligible(duplicate) || !eligible(canonicalItem)) fail('duplicate_gift_not_eligible', 409);
        const giftFor = item => draft.registry.filter(row => row.itemId === item.id);
        const duplicateRows = giftFor(duplicate), canonicalRows = giftFor(canonicalItem);
        if (duplicateRows.length !== 1 || canonicalRows.length !== 1 || duplicateRows[0].kind !== 'gift' || canonicalRows[0].kind !== 'gift') fail('duplicate_gift_not_eligible', 409);
        const [duplicateGift] = duplicateRows, [canonicalGift] = canonicalRows;
        const giftEvent = (item, gift) => item.history.filter(event =>
          ['gift', 'historical-acquisition'].includes(event.kind) && event.exchangeId === gift.id);
        if (duplicateGift.duplicateOf !== undefined || canonicalGift.duplicateOf !== undefined ||
            !duplicateGift.from || !canonicalGift.from ||
            !same(duplicateGift.from, canonicalGift.from) || !same(duplicateGift.to, canonicalGift.to) ||
            !same(duplicateGift.to, who) || duplicateGift.quantity !== canonicalGift.quantity ||
            duplicate.quantity !== canonicalItem.quantity || duplicate.quantity !== duplicateGift.quantity ||
            giftEvent(duplicate, duplicateGift).length !== 1 || giftEvent(canonicalItem, canonicalGift).length !== 1 ||
            [duplicate, canonicalItem].some(item => item.history.some(event =>
              event.exchangeId !== undefined && event.exchangeId !== (item === duplicate ? duplicateGift.id : canonicalGift.id))) ||
            draft.registry.some(row => row.duplicateOf === duplicateGift.id)) fail('duplicate_gift_not_eligible', 409);
        const at = new Date(Math.max(Date.parse(meta.at), Date.parse(duplicate.updatedAt) + 1,
          Date.parse(canonicalItem.updatedAt) + 1, Date.parse(duplicateGift.updatedAt) + 1)).toISOString();
        const quantityRemoved = duplicate.quantity;
        duplicate.quantity = 0;
        duplicate.duplicateOf = canonicalItem.id;
        duplicateGift.duplicateOf = canonicalGift.id;
        duplicateGift.supersededAt = at;
        duplicateGift.supersededBy = copy(meta.actor);
        duplicateGift.updatedAt = at;
        history(duplicate, { kind: 'duplicate-reconciled', canonicalItemId: canonicalItem.id, exchangeId: duplicateGift.id,
          quantity: quantityRemoved, at, actor: meta.actor, ...(meta.source ? { source: meta.source } : {}) });
        history(canonicalItem, { kind: 'duplicate-evidence', duplicateItemId: duplicate.id,
          duplicateGiftId: duplicateGift.id, canonicalGiftId: canonicalGift.id,
          ...(duplicateGift.source ? { duplicateSource: copy(duplicateGift.source) } : {}),
          at, actor: meta.actor, ...(meta.source ? { source: meta.source } : {}) });
        return { item: duplicate, canonicalItem, entry: duplicateGift, canonicalEntry: canonicalGift };
      }, (_current, _value, { actor }) => operatorOnly(actor)),
    useInventory: input => write('useInventory', input, ['agentId', 'itemId', 'quantity', 'why', 'notes'], (draft, value, meta) => {
      inventoryEditor(draft, value.agentId, meta.actor);
      const item = findItem(draft, value.itemId); held(item, agentParty(value.agentId));
      const amount = value.quantity === undefined ? 1 : quantity(value.quantity); enough(item, amount);
      const consumed = item.consumable;
      if (consumed) { owned(item, agentParty(value.agentId)); item.quantity -= amount; }
      history(item, { kind: consumed ? 'consumed' : 'used', quantity: amount, at: meta.at, actor: meta.actor, holder: copy(item.holder), ...narrative(value), ...(meta.source ? { source: meta.source } : {}) });
      return { item, consumed };
    }, (current, value, { actor }) => inventoryEditor(current, value.agentId, actor)),
    craftInventory: input => write('craftInventory', input, ['agentId', 'inputs', 'item', 'why', 'occasion', 'notes'], (draft, value, meta) => {
      inventoryEditor(draft, value.agentId, meta.actor);
      if (!Array.isArray(value.inputs) || !value.inputs.length || value.inputs.length > 100) fail('invalid_inputs');
      const seen = new Set();
      const selected = value.inputs.map(input => {
        object(input, ['itemId', 'quantity'], ['itemId', 'quantity']);
        const item = findItem(draft, input.itemId); const amount = quantity(input.quantity);
        if (seen.has(item.id)) fail('duplicate_input'); seen.add(item.id);
        held(item, agentParty(value.agentId)); owned(item, agentParty(value.agentId)); enough(item, amount);
        if (!item.consumable) fail('craft_input_not_consumable');
        return { item, quantity: amount };
      });
      const descriptor = itemInput(value.item);
      const inputs = selected.map(({ item, quantity: amount }) => ({ itemId: item.id, quantity: amount }));
      const item = createItem(draft, descriptor, agentParty(value.agentId), origin('craft', value, meta, { inputs }), meta.at);
      for (const { item: input, quantity: amount } of selected) {
        input.quantity -= amount;
        history(input, { kind: 'craft-input', quantity: amount, outputItemId: item.id, at: meta.at, actor: meta.actor, holder: copy(input.holder), ...narrative(value) });
      }
      history(item, { kind: 'crafted', quantity: item.quantity, inputs, at: meta.at, actor: meta.actor, to: agentParty(value.agentId) });
      return { item, inputs };
    }, (current, value, { actor }) => inventoryEditor(current, value.agentId, actor)),
    noteInventory: input => write('noteInventory', input, ['agentId', 'itemId', 'text'], (draft, value, meta) => {
      inventoryEditor(draft, value.agentId, meta.actor);
      const item = findItem(draft, value.itemId); held(item, agentParty(value.agentId));
      item.annotations.push({ text: text(value.text, 'text', 4000), actor: meta.actor, at: meta.at, ...(meta.source ? { source: meta.source } : {}) }); item.updatedAt = meta.at;
      return { item };
    }, (current, value, { actor }) => inventoryEditor(current, value.agentId, actor)),
    recordAcquisition: input => write('recordAcquisition', input, ['agentId', 'itemId', 'kind', 'from', 'what', 'where', 'when', 'why', 'occasion', 'notes'], (draft, value, meta) => {
      inventoryEditor(draft, value.agentId, meta.actor);
      const who = agentParty(value.agentId);
      const item = findItem(draft, value.itemId); held(item, who); owned(item, who); quantity(item.quantity);
      if (!['gift', 'acquisition'].includes(value.kind)) fail('invalid_acquisition_kind');
      const from = value.from === undefined ? undefined : party(value.from);
      if (from && same(from, who)) fail('same_exchange_party');
      const details = { ...narrative(value) };
      for (const key of ['what', 'where']) if (value[key] !== undefined) details[key] = text(value[key], key, 4000);
      if (value.when !== undefined) details.when = dateStamp(value.when);
      const event = { kind: 'historical-acquisition', acquisitionKind: value.kind, quantity: item.quantity, ...(from ? { from } : {}), to: who, ...details, at: meta.at, actor: meta.actor, ...(meta.source ? { source: meta.source } : {}) };
      let entry;
      if (value.kind === 'gift') {
        // A tracked gift already carries its registry provenance; a second report
        // against the same holding would describe a second acquisition.
        if (draft.registry.some(row => row.kind === 'gift' && row.itemId === item.id)) fail('gift_already_recorded', 409);
        entry = { id: newId(draft, 'exchange'), kind: 'gift', historical: true, ...(from ? { from } : {}), to: who, itemId: item.id, item: { name: item.name, consumable: item.consumable, ...(item.description !== undefined ? { description: item.description } : {}) }, quantity: item.quantity, ...details, recordedBy: meta.actor, ...(meta.source ? { source: meta.source } : {}), createdAt: meta.at, updatedAt: meta.at };
        event.exchangeId = entry.id; draft.registry.push(entry);
      }
      history(item, event);
      return { item, ...(entry ? { entry } : {}) };
    }, (current, value, { actor }) => inventoryEditor(current, value.agentId, actor)),
    exchange: input => write('exchange', input, ['kind', 'to', 'itemId', 'quantity', 'item', 'why', 'occasion', 'notes', 'receiveOperator', 'operatorStatement'], (draft, value, meta) => {
      if (!['gift', 'loan'].includes(value.kind)) fail('invalid_exchange_kind');
      const to = party(value.to);
      if (value.receiveOperator !== undefined && typeof value.receiveOperator !== 'boolean') fail('invalid_receive_operator');
      const incoming = value.receiveOperator === true;
      if (incoming) {
        if (meta.actor.kind !== 'agent' || !same(to, meta.actor)) fail('operator_receipt_scope_forbidden', 403);
        text(value.operatorStatement, 'operator_statement', 4000); assertSource(meta.actor, meta.source);
        if (value.itemId !== undefined) fail('operator_receipt_requires_new_item');
      } else if (value.operatorStatement !== undefined) fail('unexpected_operator_statement');
      const from = incoming ? { kind: 'operator' } : meta.actor;
      if (same(from, to)) fail('same_exchange_party');
      const hasId = value.itemId !== undefined;
      if (!incoming && value.kind === 'gift' && !hasId) fail('untracked_gift_recipient_add_then_record_acquisition', 400);
      if (hasId === (value.item !== undefined)) fail('select_item_or_item_id');
      if (value.quantity !== undefined && !hasId) fail('quantity_belongs_in_item');
      let item;
      if (hasId) {
        const current = findItem(draft, value.itemId); held(current, from); owned(current, from);
        const amount = value.quantity === undefined ? quantity(current.quantity) : quantity(value.quantity);
        item = split(draft, current, amount, meta.actor, meta.at);
      } else {
        if (from.kind === 'agent' && draft.residents.some(entry => entry.agentId === from.agentId)) fail('resident_stock_required', 403);
        item = createItem(draft, itemInput(value.item), from, origin(value.kind, value, meta, { from, to, ...(incoming ? { operatorStatement: value.operatorStatement } : {}) }), meta.at);
      }
      const id = newId(draft, 'exchange');
      const entry = { id, kind: value.kind, from: copy(from), to: copy(to), itemId: item.id, item: { name: item.name, consumable: item.consumable, ...(item.description !== undefined ? { description: item.description } : {}) }, quantity: item.quantity, ...narrative(value), recordedBy: meta.actor, ...(meta.source ? { source: meta.source } : {}), ...(incoming ? { operatorStatement: value.operatorStatement } : {}), createdAt: meta.at, updatedAt: meta.at, ...(value.kind === 'loan' ? { status: 'open', returnedQuantity: 0 } : {}) };
      item.holder = copy(to);
      if (value.kind === 'gift') item.owner = copy(to);
      else item.loanId = id;
      history(item, { kind: value.kind, exchangeId: id, quantity: item.quantity, from, to, owner: copy(item.owner), at: meta.at, actor: meta.actor, ...narrative(value), ...(meta.source ? { source: meta.source } : {}) });
      draft.registry.push(entry); return { entry, item };
    }),
    returnLoan: input => write('returnLoan', input, ['loanId', 'quantity', 'why', 'notes'], (draft, value, meta) => {
      const loan = draft.registry.find(entry => entry.id === text(value.loanId, 'loan_id', 256) && entry.kind === 'loan') || fail('loan_not_found', 404);
      if (!same(meta.actor, loan.to)) fail('borrower_required', 403);
      if (loan.status !== 'open') fail('loan_already_returned', 409);
      const current = findItem(draft, loan.itemId);
      if (current.loanId !== loan.id || !same(current.holder, loan.to) || !same(current.owner, loan.from)) fail('loan_custody_conflict', 409);
      const amount = value.quantity === undefined ? quantity(loan.quantity - loan.returnedQuantity) : quantity(value.quantity);
      if (amount > loan.quantity - loan.returnedQuantity) fail('return_exceeds_loan', 409);
      const item = split(draft, current, amount, meta.actor, meta.at);
      const entry = { id: newId(draft, 'exchange'), kind: 'return', loanId: loan.id, from: copy(loan.to), to: copy(loan.from), itemId: item.id, item: copy(loan.item), quantity: amount, ...narrative(value), recordedBy: meta.actor, ...(meta.source ? { source: meta.source } : {}), createdAt: meta.at, updatedAt: meta.at };
      item.holder = copy(loan.from); delete item.loanId;
      history(item, { kind: 'returned', exchangeId: entry.id, quantity: amount, from: loan.to, to: loan.from, owner: copy(item.owner), at: meta.at, actor: meta.actor, ...narrative(value) });
      loan.returnedQuantity += amount; loan.updatedAt = meta.at;
      if (loan.returnedQuantity === loan.quantity) loan.status = 'returned';
      draft.registry.push(entry); return { entry, item, loan };
    }),
    recordInteraction: input => write('recordInteraction', input, ['participants', 'what', 'when', 'exchangeIds', 'projectRefs', 'notes'], (draft, value, meta) => {
      assertSource(meta.actor, meta.source);
      if (!Array.isArray(value.participants) || !value.participants.length || value.participants.length > 50) fail('invalid_participants');
      const participants = value.participants.map(party);
      if (new Set(participants.map(canonical)).size !== participants.length) fail('duplicate_participant');
      if (!participants.some(who => same(who, meta.actor))) fail('participant_required', 403);
      const fields = interactionFields(draft, value); text(fields.what, 'what', 4000);
      const entry = { id: newId(draft, 'interaction'), participants, ...fields, reportedBy: meta.actor, ...(meta.source ? { source: meta.source } : {}), createdAt: meta.at, updatedAt: meta.at, revisions: [] };
      draft.interactions.push(entry); return { entry };
    }),
    updateInteraction: input => write('updateInteraction', input, ['interactionId', 'what', 'when', 'exchangeIds', 'projectRefs', 'notes'], (draft, value, meta) => {
      assertSource(meta.actor, meta.source);
      const entry = draft.interactions.find(candidate => candidate.id === text(value.interactionId, 'interaction_id', 256)) || fail('interaction_not_found', 404);
      if (!entry.participants.some(who => same(who, meta.actor))) fail('participant_required', 403);
      const fields = interactionFields(draft, value);
      if (!Object.keys(fields).length) fail('empty_update');
      entry.revisions.push({ ...Object.fromEntries(['what', 'when', 'exchangeIds', 'projectRefs', 'notes'].filter(key => own(entry, key)).map(key => [key, copy(entry[key])])), at: meta.at, actor: meta.actor, ...(meta.source ? { source: meta.source } : {}) });
      Object.assign(entry, fields, { updatedAt: meta.at, lastEditedBy: meta.actor, ...(meta.source ? { lastEditSource: meta.source } : {}) });
      return { entry };
    }),
    writeDream: input => write('writeDream', input, ['agentId', 'text', 'title'], (draft, value, meta) => {
      self(draft, value.agentId, meta.actor);
      const entry = { id: newId(draft, 'dream'), agentId: value.agentId, text: text(value.text, 'text', 20000), ...(value.title !== undefined ? { title: text(value.title, 'title', 200, true) } : {}), writtenBy: meta.actor, ...(meta.source ? { source: meta.source } : {}), createdAt: meta.at, updatedAt: meta.at };
      draft.dreams.push(entry); return { entry };
    }),
  };
  return Object.freeze(store);
}
