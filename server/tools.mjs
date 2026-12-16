import { categories, lookup } from './memory.mjs';
import { WorldError, fieldLength } from './world.mjs';

export const MENAGERIE_TOOL_GUIDANCE = `Only the operator can assign or remove a resident's owner. The assigned owner may read or edit that resident's SOUL and ORIENTATION with menagerie_profile; other agents, including the resident, cannot edit these identity documents. An independent resident has no agent editor. Ownership does not grant notebook access or permission to rewrite identity without a reason. An assigned parent may use menagerie_inventory with agentId to list, add, update, delete, use, craft, annotate or record acquisition for their resident; saved ownership is checked each time, and all changes keep the actual caller as actor. Without agentId, resident inventory operations target the caller's own holdings. This does not grant notebook, profile, or exchange privileges. Use Menagerie's explicit tools during chat or light reflection when something meaningful is established. Record only what was actually supplied or what you personally did, experienced, or intend; never fill missing details or assert another person's private feelings. Your full notebook is private. Under pressure context samples whole entries randomly; absence is not evidence of loss. Use menagerie_notebook lookup with category notebook, inventory or recent-interactions, optionally entryId. Pass nextCursor as cursor with the same arguments until null; concatenate jsonPart per entry until complete. Notebook: keep compact life, relationship and project notes, revising an existing entry when appropriate. Inventory is for residents' lasting belongings and deliberately tracked supplies, not every object mentioned or offered. Record established lasting gifts in the same turn: an explicit offer or giving followed by the recipient's acceptance establishes the gift. Do not invent requirements for operator approval, physical handover, or making it official; do not decide another participant's acceptance for them. For an accepted untracked gift from another agent or resident, the recipient uses menagerie_inventory add for their new belonging, then record_acquisition on the returned itemId with kind:gift and from identifying the actual giver. This records an already-established acquisition; it does not require the giver to inventory ordinary untracked scene materials first. Include only supplied provenance, why, occasion and notes; omit unknown details. For a tracked belonging, use menagerie_exchange gift with its existing itemId to preserve ownership and history; do not create a replacement copy. When the operator gives you a lasting keepsake, such as a goblin coin, use menagerie_exchange receive_operator in the same turn to record the gift and holding together. An explicit request such as 'that goes in your inventory' calls for the appropriate tool action, not another acceptance scene or an out-of-character reminder. Follow the profile and operator preferences for presentation. Do not record the same gift twice: consult current holdings and registry when reconciling an already accepted gift, and preserve the original operationKey on retry. Ordinary food and drink, meals, and tossed snacks are conversational interactions by default: do not add inventory, create exchange/registry records, or use stock merely to acknowledge eating. Being offered as a gift is not by itself a reason to track a snack. A meaningful experience may merit a compact notebook or interaction note; routine feeding needs no bookkeeping. Keep an explicitly established secret food stash in inventory as a permanent belonging (consumable:false); its quantity represents the stash record, not the hidden food count. Snacking does not deplete that record; do not invent its contents, remaining quantity, or hiding place, create a new stash for each snack, or silently reclassify existing holdings. Explicitly counted supplies intended for stock management may still be consumable; decide from the stated purpose, not the item name. Mark tracked consumables honestly: using a screwdriver does not consume it; crafting consumes selected owned consumable quantities and creates the result together. Borrowed property has a separate owner: use nonconsumables, but do not give, consume or craft them. Use exchange for tracked gifts, loans and returns so stock and the shared registry agree. For outgoing exchange gifts, all agents must select an existing owned itemId; untracked gifts are recorded by the accepting recipient using inventory add then record_acquisition. For outgoing loans, residents select existing owned holdings; ordinary agents may supply an untracked item. The recipient-side add then record_acquisition path above is for an already-established untracked gift, not a transfer of tracked or borrowed property. Record who/what/why/occasion/meaningful notes only when known, preserving provenance if you later pass on something you own. receive_operator records an operator gift/loan explicitly stated in this chat to you, not a gift from another agent. Use inventory record_acquisition for supplied provenance of an already-established acquisition of a self-owned holding, including immediately after adding an accepted untracked gift; it does not transfer or create stock. If add already succeeded, reuse its returned itemId and finish the provenance record rather than adding again. Use separate stable operation keys for add and record_acquisition and reuse each key with identical input on retry. Mark a gift only when known, and omit unknown details. Shared interactions are participant-authored reports tied to this actual session/run, not A2A sending or invented actions. When interacting through A2A, include your dialogue and expressive actions in the message the other participant receives. Your final response in the operator's chat is not automatically sent to them. You may end an exchange naturally; do not narrate an additional reply as delivered unless you send it. Update one shared interaction by ID rather than duplicating it. A dream write saves your own explicit reflection, not an inferred transcript summary. Residents can discover who has visited with menagerie_visit_log operation "visitors", on demand: agent visits show only who/date; operator visits include the public note. This is separate from your private outgoing visitor journal. Supply a stable operationKey per intended write and reuse exactly that key and input on retry, including across a fresh run; use a new key for a new action.`;

const string = (maxLength = 256, minLength = 1) => ({ type: 'string', minLength, maxLength });
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const integer = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const boolean = { type: 'boolean' };
const consumable = { ...boolean, description: 'Whether use depletes tracked stock. False means a permanent belonging, including an established secret food stash; do not count its hidden contents. Ordinary meals/snacks are not inventory by default.' };
const array = (items, maxItems = 30, minItems = 0) => ({ type: 'array', items, minItems, maxItems, uniqueItems: true });
const party = { oneOf: [object({ kind: { const: 'agent' }, agentId: string() }, ['kind', 'agentId']), object({ kind: { const: 'operator' } }, ['kind'])] };
const item = object({ name: string(), quantity: integer, consumable, description: string(4000, 0) }, ['name', 'quantity', 'consumable']);
const operationKey = { ...string(), description: 'Stable key for this intended write. Reuse the identical key/input on retry; new action needs a new key.' };
const narrative = { why: string(4000, 0), occasion: string(4000, 0), notes: string(4000, 0) };
const note = { title: string(200, 0), tags: array(string(64), 20), aboutAgentIds: array(string()) };
const page = { agentId: string(), date: { ...string(10), pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, limit: { type: 'integer', minimum: 1, maximum: 200 }, cursor: string() };
const interaction = { what: string(4000), when: { ...string(100), description: 'Explicit event time, ISO timestamp with timezone; omit when not supplied.' }, exchangeIds: array(string()), projectRefs: array(string()), notes: string(4000, 0) };
const variant = (operation, properties = {}, required = [], extra = {}) => ({ ...object({ operation: { const: operation }, ...properties }, ['operation', ...required]), ...extra });
const writeVariant = (operation, properties, required = [], extra = {}) => variant(operation, { operationKey, ...properties }, ['operationKey', ...required], extra);
function operations(variants) {
  // Root remains an object for the Core catalog; each branch is closed and exact.
  const properties = Object.assign({}, ...variants.map(schema => schema.properties));
  properties.operation = { enum: variants.map(schema => schema.properties.operation.const) };
  return { ...object(properties, ['operation']), oneOf: variants };
}
const inventoryInput = object({ itemId: string(), quantity: integer }, ['itemId', 'quantity']);
const transferFields = { to: party, itemId: string(), quantity: integer, item, ...narrative };
const exactlyOneItem = { oneOf: [{ required: ['itemId'] }, { required: ['item'] }], dependencies: { quantity: ['itemId'] } };
const definitions = [
  {
    name: 'menagerie_profile',
    description: 'Read or update SOUL and ORIENTATION for a resident whose owning agent is you. Eligibility is checked from the saved owner relationship and trusted caller, never a task assignment or model claim. Only the operator assigns/removes owners. Independent residents have no agent editor. Preserve identity and scope; ownership is not automatic permission for arbitrary rewrites. Does not edit global documents or notebooks.',
    inputSchema: operations([
      variant('read', { agentId: string(96) }, ['agentId']),
      writeVariant('update', { agentId: string(96), soul: string(100000, 0), orientation: string(100000, 0) }, ['agentId'], { anyOf: ['soul', 'orientation'].map(key => ({ required: [key] })) }),
    ]),
  },
  {
    name: 'menagerie_notebook',
    description: 'Use lookup for paged private originals (optional entryId; repeat with cursor=nextCursor, join jsonPart until complete), read your full personal resident notebook, write a compact meaningful life/relationship/project note, or update one existing note. Express your perspective, not another person\'s unspoken feelings. No automatic extraction.',
    inputSchema: operations([
      variant('lookup', { category: { enum: categories }, entryId: string(), cursor: string() }, ['category']),
      variant('read'),
      writeVariant('write', { text: string(8000), ...note }, ['text']),
      writeVariant('update', { entryId: string(), text: string(8000), ...note }, ['entryId'], { anyOf: ['text', ...Object.keys(note)].map(key => ({ required: [key] })) }),
    ]),
  },
  {
    name: 'menagerie_inventory',
    description: 'Lasting resident belongings and deliberately tracked supplies/history. An assigned parent may target their resident using agentId; omitted agentId targets your own resident inventory. Only the saved owner relationship grants this scope; other agents are denied. Ordinary food/drink and tossed snacks are not inventory by default; established secret food stashes are permanent (consumable:false), not counted meals. List, explicitly add an item, use it (only consumables diminish), craft by consuming selected owned consumables and creating an item atomically, or append meaningful notes. Borrowed property cannot be consumed or crafted. Keep the actual caller as actor/source; do not impersonate the resident or operator. For an already accepted untracked gift from another agent or resident, use add then record_acquisition on the returned itemId with kind:gift and from identifying that giver, in the same turn; the giver need not stock ordinary scene materials. An explicit offer and acceptance are sufficient, without further operator approval or physical handover. For an already-tracked item use exchange gift with its existing itemId, not add. Check current holdings and registry to avoid duplicates; if add succeeded, finish provenance on that item instead of adding again.',
    inputSchema: operations([
      variant('list', { agentId: string(256), includeHistory: boolean }),
      writeVariant('add', { agentId: string(256), item, ...narrative }, ['item'], { description: 'Create your own lasting belonging. For an already accepted untracked gift, follow with record_acquisition using the returned itemId and actual giver; no donor stock prerequisite. Do not copy an already-tracked item.' }),
      writeVariant('update', { agentId: string(256), itemId: string(), expectedUpdatedAt: string(100), name: string(), description: string(4000, 0), quantity: integer, consumable }, ['itemId', 'expectedUpdatedAt'], { anyOf: ['name', 'description', 'quantity', 'consumable'].map(key => ({ required: [key] })) }),
      writeVariant('delete', { agentId: string(256), itemId: string(), expectedUpdatedAt: string(100) }, ['itemId', 'expectedUpdatedAt']),
      writeVariant('use', { agentId: string(256), itemId: string(), quantity: integer, why: narrative.why, notes: narrative.notes }, ['itemId']),
      writeVariant('craft', { agentId: string(256), inputs: array(inventoryInput, 100, 1), item, ...narrative }, ['inputs', 'item']),
      writeVariant('notes', { agentId: string(256), itemId: string(), text: string(4000) }, ['itemId', 'text']),
      writeVariant('record_acquisition', { agentId: string(256), itemId: string(), kind: { enum: ['gift', 'acquisition'] }, from: party, what: string(4000), where: string(4000), when: string(100), ...narrative }, ['itemId', 'kind'], { description: 'Record supplied provenance for an already-established acquisition of your self-owned holding, including immediately after add for an accepted untracked gift. Use kind:gift and from for the actual giver. Does not create or transfer stock. Omit unknown details and reuse the same operationKey/input on retry.' }),
    ]),
  },
  {
    name: 'menagerie_exchange',
    description: 'Shared gift/loan/return registry for lasting belongings and deliberately tracked supplies, with atomic resident holdings changes. Ordinary snacks/food are conversational interactions, not automatic inventory or registry entries; keep established secret food stashes permanent (consumable:false). For outgoing gift/loan, giver comes from your trusted caller identity. Outgoing gift requires an existing owned itemId for every agent; no new item is created by the giver for an untracked gift. Ordinary agents may supply an untracked item for a loan; residents select existing owned stock for loans. Use existing itemId for tracked gifts, preserving ownership and history. An already accepted untracked gift from another agent or resident is recorded by the recipient with inventory add then record_acquisition (kind:gift, from:actual giver), not receive_operator; no donor inventory prerequisite or additional approval for that recipient path. Return by loanId as the borrower. Use receive_operator in the same turn for a lasting gift from the operator (for example a goblin coin), including an explicit inventory request; a dialogue acceptance alone does not save it. Use tool receipts for claims about saved changes. receive_operator explicitly records an operator statement in this conversation giving/lending an item to you; never use it to impersonate another agent. Preserve supplied why/occasion/meaningful notes; no approval queue.',
    inputSchema: operations([
      writeVariant('gift', { to: party, itemId: string(), quantity: integer, ...narrative }, ['to', 'itemId'], { description: 'Transfer an existing owned itemId only. For an accepted untracked gift, the recipient uses inventory add then record_acquisition; do not create a second copy.' }),
      writeVariant('loan', transferFields, ['to'], exactlyOneItem),
      writeVariant('return', { loanId: string(), quantity: integer, why: narrative.why, notes: narrative.notes }, ['loanId']),
      writeVariant('receive_operator', { kind: { enum: ['gift', 'loan'] }, item, operatorStatement: string(4000), ...narrative }, ['kind', 'item', 'operatorStatement']),
    ]),
  },
  {
    name: 'menagerie_registry',
    description: 'Query the shared Kingdom registry of gifts, loans and returns, including exchanges involving ordinary agents without resident inventory. Filter by agent or UTC date and paginate by returned cursor.',
    inputSchema: operations([variant('query', page)]),
  },
  {
    name: 'menagerie_interaction',
    description: 'List shared meaningful interactions or record/update one as an actual participant from this session/run. Supply participants and what actually occurred, optional when/gift/project references. This saves an attributed report, does not send A2A messages or establish another person\'s private feelings. Update one existing entry by ID, without changing participants.',
    inputSchema: operations([
      variant('list', page),
      writeVariant('record', { participants: array(party, 50, 1), ...interaction }, ['participants', 'what']),
      writeVariant('update', { interactionId: string(), ...interaction }, ['interactionId'], { anyOf: Object.keys(interaction).map(key => ({ required: [key] })) }),
    ]),
  },
  {
    name: 'menagerie_visit_log',
    description: 'Use operation visitors as a resident to see your inbound visitors on demand (who/date only for agents, public note for the operator); it always targets your trusted identity. Operations list and record are your own visitor journal, separate from resident-controlled shared interactions, notebook and Brains. For automatic invitations and operator-requested/manual visits, retrieve recent visits before visiting a companion; after actual contact record one factual recap and optional genuinely unfinished thread. Do not log an invitation, failed contact or imagined response as a visit. The visitor and source come from your trusted caller; you cannot write or read another visitor\'s journal. Nothing is automatically injected into normal context. Use the same stable operationKey and input on retry.',
    inputSchema: operations([
      variant('visitors', { limit: page.limit, cursor: page.cursor }),
      variant('list', { agentId: string(96), limit: page.limit, cursor: page.cursor }),
      writeVariant('record', { agentId: string(96), summary: string(4000), unfinished: string(2000, 0) }, ['agentId', 'summary']),
    ]),
  },
  {
    name: 'menagerie_dream',
    description: 'Read your saved resident reflections or explicitly save your own light dream reflection for the operator Archive. No model/extraction/background action is performed. Meaningful personal notes can also be written with the notebook tool.',
    inputSchema: operations([
      variant('read', { date: page.date, limit: page.limit, cursor: page.cursor }),
      writeVariant('write', { text: string(20000), title: string(200, 0) }, ['text']),
    ]),
  },
];

// Core validates JSON schema at the IPC boundary. Validate the same closed schema
// here as well, so test/direct callers cannot bypass scope by adding stray fields.
function toolLength(value, path) {
  const key = path.at(-1) === '[]' ? path.at(-2) : path.at(-1);
  if (key === 'name') return fieldLength(value, 'item_name');
  if (key === 'operatorStatement') return fieldLength(value, 'operator_statement');
  return fieldLength(value, key);
}
function conforms(value, schema, stringLength = toolLength, path = []) {
  if (schema.oneOf && schema.oneOf.filter(branch => conforms(value, branch, stringLength, path)).length !== 1) return false;
  if (schema.anyOf && !schema.anyOf.some(branch => conforms(value, branch, stringLength, path))) return false;
  if (Object.hasOwn(schema, 'const') && value !== schema.const) return false;
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (schema.type === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return false;
    if (schema.additionalProperties === false && Object.keys(value).some(key => !Object.hasOwn(schema.properties, key))) return false;
    if (Object.entries(schema.properties || {}).some(([key, child]) => Object.hasOwn(value, key) && !conforms(value[key], child, stringLength, [...path, key]))) return false;
  }
  if (schema.required && (value === null || typeof value !== 'object' || schema.required.some(key => !Object.hasOwn(value, key)))) return false;
  if (schema.dependencies && Object.entries(schema.dependencies).some(([key, required]) => Object.hasOwn(value, key) && required.some(other => !Object.hasOwn(value, other)))) return false;
  if (schema.type === 'array') {
    if (!Array.isArray(value) || value.length < (schema.minItems || 0) || value.length > (schema.maxItems ?? Infinity) || value.some(entry => !conforms(entry, schema.items, stringLength, [...path, "[]"]))) return false;
    if (schema.uniqueItems && new Set(value.map(entry => JSON.stringify(entry))).size !== value.length) return false;
  }
  if (schema.type === 'string' && (typeof value !== 'string' || stringLength(value, path) < (schema.minLength || 0) || stringLength(value, path) > (schema.maxLength ?? Infinity) || (schema.pattern && !new RegExp(schema.pattern).test(value)))) return false;
  if (schema.type === 'boolean' && typeof value !== 'boolean') return false;
  if (schema.type === 'integer' && (!Number.isSafeInteger(value) || value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity))) return false;
  return true;
}
function trusted(caller) {
  if (typeof caller?.agentId !== 'string' || !caller.agentId.trim() || caller.agentId.length > 256) throw new WorldError('trusted_agent_caller_required', 403);
  const actor = { kind: 'agent', agentId: caller.agentId };
  const source = { kind: 'agent-tool', agentId: caller.agentId };
  for (const key of ['sessionId', 'runId']) if (caller[key] !== undefined && caller[key] !== null) {
    if (typeof caller[key] !== 'string' || !caller[key].trim() || caller[key].length > 256) throw new WorldError('invalid_trusted_caller', 403);
    source[key] = caller[key];
  }
  return { actor, source };
}

export function registerMenagerieTools(context, { world, isResident, profile } = {}) {
  if (typeof context?.tools?.register !== 'function' || !world) throw new TypeError('menagerie_world_and_tool_registrar_required');
  if (isResident !== undefined && typeof isResident !== 'function') throw new TypeError('is_resident_must_be_function');
  const residentSelf = async agentId => {
    if ((isResident && !await isResident(agentId)) || !await world.getResident(agentId)) throw new WorldError('resident_required', 403);
  };
  for (const definition of definitions) context.tools.register({
    ...structuredClone(definition), availability: 'mod-authorized',
    handler: async (supplied, caller) => {
      // Snapshot immediately: callers cannot mutate queued writes after validation.
      let input;
      try { input = structuredClone(supplied); } catch { throw new WorldError('invalid_tool_input'); }
      if (!conforms(input, definition.inputSchema)) throw new WorldError('invalid_tool_input');
      const { operation, ...args } = input;
      const meta = trusted(caller);
      const agentId = meta.actor.agentId;
      if (['menagerie_notebook', 'menagerie_dream'].includes(definition.name)) await residentSelf(agentId);
      const write = () => ({ ...args, agentId, ...meta });
      switch (definition.name) {
        case 'menagerie_profile':
          if (typeof profile !== 'function') throw new WorldError('resident_profile_unavailable', 503);
          return profile(input, meta);
        case 'menagerie_notebook':
          if (operation === 'lookup') return lookup(await world.read(), agentId, args);
          if (operation === 'read') return { ok: true, entries: await world.listNotebook(agentId) };
          return operation === 'write' ? world.writeNotebook(write()) : world.updateNotebook(write());
        case 'menagerie_inventory':
          if (operation === 'list') {
            const { agentId: target = agentId, ...options } = args;
            if (target === agentId) await residentSelf(agentId);
            return { ok: true, items: await world.listInventory(target, options, meta.actor) };
          }
          if ((args.agentId ?? agentId) === agentId) await residentSelf(agentId);
          return world[{ add: 'addInventory', update: 'updateInventory', delete: 'deleteInventory', use: 'useInventory', craft: 'craftInventory', notes: 'noteInventory', record_acquisition: 'recordAcquisition' }[operation]]({ ...args, agentId: args.agentId ?? agentId, ...meta });
        case 'menagerie_exchange':
          if (operation === 'return') return world.returnLoan({ ...args, ...meta });
          if (operation === 'receive_operator') return world.exchange({ ...args, to: meta.actor, receiveOperator: true, ...meta });
          return world.exchange({ ...args, kind: operation, ...meta });
        case 'menagerie_registry': return { ok: true, ...await world.listRegistry(args) };
        case 'menagerie_interaction':
          if (operation === 'list') return { ok: true, ...await world.listInteractions(args) };
          return world[operation === 'record' ? 'recordInteraction' : 'updateInteraction']({ ...args, ...meta });
        case 'menagerie_visit_log':
          if (operation === 'visitors') {
            await residentSelf(agentId);
            return { ok: true, ...await world.listInboundVisits(agentId, args, meta.actor) };
          }
          if (operation === 'list') return { ok: true, ...await world.listVisits(args, meta.actor) };
          return world.recordVisit({ ...args, ...meta });
        case 'menagerie_dream':
          if (operation === 'read') return { ok: true, ...await world.listDreams({ ...args, agentId }) };
          return world.writeDream(write());
        default: throw new WorldError('unknown_menagerie_tool');
      }
    },
  });
  return definitions.map(definition => definition.name);
}
