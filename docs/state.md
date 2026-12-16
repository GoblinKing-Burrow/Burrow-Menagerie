# Menagerie state and explicit tools

## Integration API

`server/world.mjs` exports `WORLD_SETTING_KEY = 'world/v1'`, `WorldError`, and synchronous `createWorldStore({settings, clock?, idFactory?})`. Supply Core's **async** `context.settings.get/set`; no DB handles. `clock()` returns an ISO string or Date; `idFactory(kind)` returns a unique nonempty string (default prefixed UUID). Create **one store per active mod host**. Call `await world.load()` during activation; `load()` and `read()` return detached aggregate snapshots. Native identity creation belongs to the parent: call `world.addResident` only after native identity creation succeeds. These modules never create/update native agents.

All methods below are async. Reads return detached records/arrays, not HTTP envelopes:

- `getResident(agentId)` => resident or null; `listResidents()` => residents.
- `listNotebook(agentId)` => all personal notebook entries.
- `listInventory(agentId, {includeHistory=false}={})` => resident holdings with positive quantity; history includes retained records previously held/owned/used by this resident.
- `listRegistry(query={})`, `listInteractions(query={})`, `listDreams(query={})` => `{entries,hasMore,nextCursor}`; world/HTTP query is `{agentId?,date?,timeZone?,search?,limit?,cursor?}` (`date` is YYYY-MM-DD, default limit 50, max 200, cursor is a returned record ID). Date uses UTC unless an explicit valid `timeZone` is supplied. Search is a trimmed, lowercase literal per-field substring, limited to 500 UTF-16 code units before trimming, applied before pagination. The tool schemas expose only `agentId?`, `date?`, `limit?`, `cursor?` (Dream read omits `agentId`); tools do not accept `timeZone` or `search`.

Writes take **one object** and return `{ok:true,replayed:false,...result}`; exact retries return the saved result with `replayed:true`. Every write requires a nonempty `operationKey` (max 256). Optional `actor` defaults to `{kind:'operator'}` for trusted operator routes. For tools it is always `{kind:'agent',agentId:caller.agentId}`. Optional trusted `source` is `{kind,agentId?,sessionId?,runId?,jobId?}`; never accept source/actor from model arguments.

- `addResident({agentId,name,soul,orientation,ownerAgentId?,operationKey,actor?,source?})` => `{resident}`. Soul/orientation may be empty strings, not invented defaults. New stored residents include `{agentId,name,soul,orientation,ownerAgentId,createdAt,updatedAt}`; omitted ownership becomes null, and missing ownership in older records means independent.
- `updateResident({agentId,name?,soul?,orientation?,ownerAgentId?,operationKey,actor?,source?})` => `{resident}` (operator or assigned owner for document fields only).
- `writeNotebook({agentId,text,title?,tags?,aboutAgentIds?,operationKey,actor?,source?})`, `updateNotebook({agentId,entryId,text?,title?,tags?,aboutAgentIds?,operationKey,actor?,source?})` => `{entry}`. Agent may only write its own resident notebook.
- `addInventory({agentId,item,why?,occasion?,notes?,operationKey,actor?,source?})` => `{item}`.
- `useInventory({agentId,itemId,quantity=1,why?,notes?,operationKey,actor?,source?})` => `{item,consumed}`. A nonconsumable's quantity is unchanged. Borrowed nonconsumables can be used, never consumed.
- `craftInventory({agentId,inputs:[{itemId,quantity}],item,why?,occasion?,notes?,operationKey,actor?,source?})` => `{item,inputs}`. Selected inputs must be owned, held consumables; all consumption and output creation persist in one update.
- `noteInventory({agentId,itemId,text,operationKey,actor?,source?})` => `{item}`; appends an annotation without changing original provenance.
- `recordAcquisition({agentId,itemId,kind,from?,what?,where?,when?,why?,occasion?,notes?,operationKey,actor?,source?})` => `{item,entry?}`. `kind` is `gift` or `acquisition`. Adds explicit historical provenance to positive, self-held, self-owned stock without changing quantity or original origin; a gift additionally creates a historical registry entry. Unknown giver stays absent.
- `exchange({kind:'gift'|'loan',to,itemId?,quantity?,item?,why?,occasion?,notes?,receiveOperator?,operatorStatement?,operationKey,actor?,source?})` => `{entry,item}`. Normal giver is **actor**, not a supplied giver. Outgoing gifts require existing owned `itemId` (quantity defaults to all) for every agent. Only the recipient records an accepted untracked gift with inventory add then recordAcquisition. Loans may use new `item` for nonresident lenders; resident lenders use stock. `receiveOperator:true` records an explicitly supplied operator gift/loan **to the recording agent itself**, requires `operatorStatement` and a real source session/run, and cannot claim another agent gave it.
- `returnLoan({loanId,quantity?,why?,notes?,operationKey,actor?,source?})` => `{entry,item,loan}`. Only current borrower may return; default quantity is all outstanding. Full/partial returns update the original loan's status/returned quantity and custody in the same aggregate.
- `recordInteraction({participants,what,when?,exchangeIds?,projectRefs?,notes?,operationKey,actor?,source?})` (`when`, if supplied, is an ISO timestamp with timezone), `updateInteraction({interactionId,what?,when?,exchangeIds?,projectRefs?,notes?,operationKey,actor?,source?})` => `{entry}`. Caller must participate; updates target one existing shared entry and cannot replace its participants. Agent writes require actual source session/run.
- `writeDream({agentId,text,title?,operationKey,actor?,source?})` => `{entry}`. Explicit reflection record only; no scheduler, extraction, or model calls here.

`item` input is `{name,quantity,consumable,description?}`. Quantities are positive safe integers. A party is `{kind:'agent',agentId}` or `{kind:'operator'}`. Narrative provenance (`why`, `occasion`, `notes`, titles, tags, dates) is copied only when explicitly supplied. Errors throw `WorldError` with `code`/`statusCode` (400 validation, 403 scope, 404 missing, 409 conflict); persistence errors propagate unchanged.

## Inventory admission

Inventory is for lasting belongings and deliberately tracked supplies, not every offered object. Ordinary food/drink, meals and tossed snacks remain conversational interactions by default: no inventory add/use or exchange registry transaction is needed. A gift offer alone does not establish stock-management intent. A meaningful experience may be recorded in a notebook or shared interaction; routine feeding needs no ledger.

An established secret food stash remains a **permanent** inventory belonging (`consumable:false`). Its unit represents the retained stash record, not a claim about the number of hidden food items or caches. Eating a snack does not deplete the stash record; do not invent its contents, quantity or hiding place, or add a new stash on every feeding. Explicitly counted supplies intended for stock management may still use consumable mechanics. Existing holdings are not bulk-deleted or reclassified by food names.

This is contextual admission guidance in the existing explicit-tool pipeline, not a keyword food ban or new item taxonomy. The same guidance is supplied to native resident chat and light reflection and summarized in inventory/exchange tool descriptions for ordinary agents too. `consumable:false` renders as **Permanent**; it does not prohibit deliberate gifting or other supported transfers.

## Durable model

The aggregate contains residents, item lots/history, notebook entries, exchange registry, shared interactions, reflections, and operation receipts. Core's supported settings API persists this in its existing mod-scoped PostgreSQL row; no direct SQL or new Core schema. A serialized queue makes inventory and registry effects indivisible within one live host. Failed saves never publish a draft, queue errors do not poison subsequent operations, and the next operation reloads durable state (including the ambiguous committed-but-unacknowledged case). Do not run competing writable store instances: settings get/set does not offer cross-host compare-and-swap.

Receipts are scoped by method + trusted actor + operation key, compare canonical semantic input (not session/run metadata), and survive reopen. Changed input under the same key is a conflict, not a second effect. A replay returns the **original result snapshot** (e.g. an originally open loan); query the registry/inventory for its current status. It never reapplies that snapshot. IDs are assigned only on first execution. Returned objects, loaded state, save values and results are detached. Unknown/corrupt state fails closed instead of silently resetting it.

Inventory is a projection of positive lots currently held by a **resident**, not a stock system for ordinary agents. Global item records also track gifts/loans held by nonresidents for shared provenance/returns, but inventory APIs reject nonresidents. Whole transfers preserve item IDs. Partial transfers split a lot, retain the same immutable original `origin` and `rootId`, and decrement the source, preventing ghost copies. Zero-quantity and transferred records remain available through history. `owner` and `holder` are separate: borrowed property cannot be gifted, reloaned, consumed or crafted. No blanket gift bans/approval queue; owned sentimental gifts may be passed on deliberately, retaining original provenance and annotations.

### Resident deletion lifecycle

The operator route persists an ID-only `residentDeletions` marker in `world/v1` on the same queue that admits tool writes. Older worlds without this array load with no markers. The `pending` phase blocks creation, personal writes and new transfers for that ID; it does not prove native removal. Startup skips participant-tag migration for pending identities and resumes each persisted pending removal independently. Only after a confirmed scoped Core removal (including an already-missing result under that intent) does the adapter clear visits state and the `adapter/v1` creation snapshot and atomically commit world cleanup and the `complete` receipt. Failures log a safe code and recovery action; one failed ID does not stop the others. An active-work rejection releases the temporary fence. Completed markers reserve the ID and never authorize a second native deletion. See [operator recovery and retention](guide/api.md#permanently-delete-a-resident).

## Tool integration

`server/tools.mjs` exports `MENAGERIE_TOOL_GUIDANCE` and `registerMenagerieTools(context,{world,isResident?,profile?})`. Registration is synchronous and returns the eight registered names. Optional async `isResident(agentId)` may narrow self-service availability; world membership/ownership checks remain authoritative. Register during activation, after constructing/loading the store.

All eight tools use `availability:'mod-authorized'`, closed operation-specific JSON schemas, and runtime validation even for direct handler calls:

- `menagerie_profile`: `read`, `update`; current assigned owner only, target `agentId` required. Update accepts `operationKey` and at least one of `soul`/`orientation`, never owner metadata or notebook fields.
- `menagerie_notebook`: `read`, `write`, `update`, `lookup`; self resident only. For `lookup`, choose `category` (notebook, inventory or recent-interactions), optionally `entryId`. Browse all current holdings, personal notes or participant interactions (including older interactions). Repeat with `cursor` from `nextCursor` until null; concatenate `jsonPart` per ID until `complete`, then parse. Restart on stale cursor; history is included.
- `menagerie_inventory`: `list`, `add`, `update`, `delete`, `use`, `craft`, `notes`, `record_acquisition`; resident self or currently assigned parent targeting `agentId`.
- `menagerie_exchange`: `gift`, `loan`, `return`, `receive_operator`; all authorized agents. Ordinary transfers derive giver from trusted caller; `receive_operator` derives receiver from caller.
- `menagerie_registry`: `query`; all authorized agents; tool filters are `agentId`, UTC `date`, `limit`, `cursor`, without HTTP-only `search` or `timeZone`.
- `menagerie_interaction`: `record`, `list`, `update`; shared participant-authored reports, no A2A send action.
- `menagerie_dream`: `read`, `write`; self resident only.

Read tool results are `{ok:true,entries}` / `{ok:true,items}` / `{ok:true,...page}`. Writes are the world result envelopes above. Schemas are the authoritative argument names; no tool accepts actor/source/giver/caller impersonation arguments. Handlers derive source `{kind:'agent-tool',agentId,sessionId?,runId?}` from the host's trusted caller, not model claims. Shared log text remains an attributed explicit report, not proof of another party's feelings or of an A2A action. The tools make no background calls, infer no relationship details, and do not synthesize missing narrative fields. Parent context provider should include **all current notebook entries** (it may omit their edit-history `revisions`), current inventory, recent interactions, and `MENAGERIE_TOOL_GUIDANCE`.

## Verification scope

Run `node --test test/world.test.mjs test/tools.test.mjs`. Tests use disposable in-memory settings with JSON round trips and injected failures; they test the **supported async API contract**, not a running PostgreSQL server or live Core/tool wiring. Coverage includes restart/idempotency, stable/split IDs, failed and ambiguous saves, serialized recovery, resident/nonresident gifts, loans/partial returns, borrowing restrictions, crafting/history, personal notebooks, shared-log update scope, and real trusted source attribution. No live state, migration, paid media, deployment, or git publication is part of these modules.

## Resident identity stewardship

Optional nullable `ownerAgentId` is persisted on resident records; missing legacy values mean independent. Only an operator sets/clears it. SOUL/ORIENTATION mutations allow the operator or exactly this agent, including authorization before replay receipt access. Owner profile editing does not grant notebook, native settings or global profile scope; assigned-parent inventory access is a separate explicit tool capability. `menagerie_profile` derives the caller from Core, has closed read/update inputs, and uses the existing durable operation-key receipt mechanism. No owner assignments are inferred or auto-migrated.


Visitor recaps are stored separately in `world/v1.visits`, never in `interactions`. Older worlds without `visits` load as an empty journal. `menagerie_visit_log` reads/writes the caller's own journal; the operator can browse all visitors. No journal context preload or background extraction.

## Explicit duplicate-gift reconciliation

`reconcileDuplicateGift({agentId,itemId,canonicalItemId,expectedUpdatedAt,canonicalExpectedUpdatedAt,operationKey,actor,source})` is operator-only. It retires the explicitly selected duplicate (quantity zero, `duplicateOf` original item), supersedes its registry gift (`duplicateOf` original gift), and cross-links both records in attributed history. Original origins, histories and retry receipts remain intact. Default registry/archive projections exclude superseded gifts. Both current item tokens are required; loans, split/used/moved/crafted stock and mismatched parties/counts are rejected. This is explicit correction, not name matching or automatic merging.
