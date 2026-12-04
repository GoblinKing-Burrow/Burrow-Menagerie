# Implementation coordination contract

Approved generic extension: mod-owned native agents. This document specifies working interfaces for parallel builders, not live capability claims.

## Native registry projection

`agent.modAgent` is null/absent for regular agents; mod-owned agents carry:

```js
{ ownerModId: 'burrow-menagerie',
  capabilities: { a2a: true, forge: true, brains: false, mcp: false, skills: false },
  visibility: { agents: false, chat: false } }
```

No engineering/shell/files/git/tasks/minion native tools for this base generic mod-agent contract. Additional future capability groups need deliberate interface work; avoid broad native-tool wildcard. Mod-owned agents receive owning mod tool bridge directly, independent of external MCP. Optional A2A/Forge/Brains/skills/MCP reuse existing interfaces. Ordinary agents unchanged.

## Mod server interface (new generic Core integration)

```js
context.agents.owned.list() // own registered identities, model selection safe fields
context.agents.owned.create({ id, name, enabled?, modelConnectionId, model,
  capabilities?, visibility?, participantTags? }) // returns agent (not response envelope); repeats fail id collision
context.agents.owned.read(agentId) // own only
context.agents.owned.update(agentId, { name?, enabled?, modelConnectionId?, model?, capabilities?, visibility?, participantTags? })
context.agents.context.register(async ({agentId, sessionId}, {signal}) => ({
  profileFiles: [{ name:'SOUL.md', content:'...' }, { name:'ORIENTATION.md', content:'...' }, { name:'TOOL_GUIDANCE.md', content:'...' }],
  context: [{ name:'notebook', content:'...' }, { name:'inventory', content:'...' }, { name:'recent-interactions', content:'...' }]
}))
```

`registerShared` receives Core's trusted `{participants:[{agentId,tags}]}` routing projection on each invocation. Menagerie registers without a participant filter: its factual resident directory is available on ordinary and resident turns, listing all current residents and their saved assignments (or Independent). Only roleplay and outgoing visit guidance depend on tagged addressed participants. Message text and history do not activate interaction guidance. Core remains generic; Menagerie owns these projections.

Trusted owner comes from host, never arguments. Provider registered only during activation, invoked on every native turn using isolated host IPC and timeout/cancellation. Missing owner/provider blocks dependent turn; no fallback profile. Other agents do not call/wait on provider. Generic child context record has no tools/secrets/authority fields. Core adds provenance/validates shape.

Core helper APIs proposed for runtime integration: `resolveModAgentContext(agentRuntime,{sessionId,signal})` returns validated provider result or throws `mod_agent_unavailable`; `assertModAgentAvailable(agent)` checks active owning host/provider synchronously; `modAgentToolSchemas(agentRuntime)` supplies native bridge schema; `executeModAgentTool(action,executionContext)` routes only own live mod tools through trusted host with caller identity. Exact exported functions coordinated by Hatchet.

## Menagerie API (mod-scoped paths)

- GET `/residents` => `{ok:true,residents:[{agentId,name,enabled,modelConnectionId,model,capabilities,visibility,hasReferenceImage}]}`
- POST `/residents` => create resident; body `{id,name,soul,orientation,modelConnectionId,model,capabilities?,visibility?}`
- GET `/residents/:agentId` => `{ok:true,resident,notebook,inventory,recentInteractions,dreamConfiguration}`
- PUT `/residents/:agentId` => save `{name?,soul?,orientation?,modelConnectionId?,model?,capabilities?,visibility?}`
- GET `/models` => `{ok:true,models}` safe Core catalog
- DELETE `/residents/:agentId` => `{ok:true,agentId,replayed}`; operator only, no body, matching owned-removal Core required; [deletion and retry contract](guide/api.md#permanently-delete-a-resident)
- GET/PUT/DELETE `/residents/:agentId/reference-image` => agent-style `{ok:true,referenceImage}`; PUT `{fileName,content}` preserves original PNG/JPEG/WebP bytes; provide upload, visible Paste + native keyboard fallback matching current reference pattern
- GET `/residents/:agentId/notebook` => `{ok:true,entries}`
- GET `/residents/:agentId/inventory` => `{ok:true,items}`
- GET/PUT `/residents/:agentId/dreams/configuration` => `{ok:true,configuration:{enabled,cron,prompt,modelConnectionId,model}}`; PUT same fields, Core scheduler owns recurrence/timezone
- POST `/residents/:agentId/dreams/run` => async scheduler receipt, no synchronous model wait
- POST `/residents/:agentId/chat` => `{sessionId,message,idempotencyKey}` -> `{ok:true,turn,replayed}` using native external turn API
- GET `/turns/:turnId` => `{ok:true,turn}` native mod-owned receipt (answerText)
- GET `/archive/participants` => `{ok:true,participants:[{agentId,name?}],complete:true}`; no query fields. Complete read-only projection from one world snapshot, before day/category/page filtering: saved residents with their saved names, exchange from/to agents, interaction participants and Dream agent IDs. Unknown nonresident names are omitted, never fabricated or resolved through a global native catalog. Deduplicated and sorted by agent ID; operator is not an agent entry.
- GET `/archive/gifts`, `/archive/interactions`, `/archive/dreams` => `{ok:true,entries,hasMore,nextCursor}` query `date`, optional `timeZone`, optional `search`, `agentId`, `limit`, `cursor`; `date` remains UTC when `timeZone` is absent, or the explicitly supplied IANA civil day otherwise (DST-aware). A valid timezone without a date has no filtering effect. Archive queries supported, control may use path routes only.

Resident control shows notebook/inventory only. All enabled residents use normal native main chat and its existing connection/model/effort/temperature controls and session/run behavior, regardless of stored visibility.chat. Show in Agents uses visibility.agents only for native sidebar placement (Agents on; owner-named Menagerie panel off), never for inclusion in the normal Settings Agents editor. Resident settings own Soul/Orientation/optional capabilities/reference/Dream config; initial creation selects a model, later model editing uses native chat. On hosts with `configureHeader`, Archive categories (gifts, interactions, Dreams), search and participant controls live in the native host header. Older hosts use compact local fallback controls; there are no duplicate internal tabs on integrated hosts. UI reuses existing mounts, no native Dreams feature or normal engineering profile UI. Do not migrate live Gerald or generate paid media for acceptance.

## Owner editor navigation (native UI integration correction)

The generic Settings mount context optionally supplies `selectedAgentId` for navigation from an owned agent’s native chat. It is a UI selection hint, not authority or an ownership change. The module resolves it against `/residents` before opening the resident; an ordinary/unknown selection opens the normal add/list view without reading a foreign resident. Native chat resolves the owning mod’s Settings contribution generically from `ownerModId` and the mod catalog. Rail panel IDs are host-owned `owner-agents:<modId>` and use the existing panel selection/storage and AgentCard callbacks. Neither model settings nor conversations are duplicated in mod state.

The `visibility.chat` flag and mod external-turn HTTP routes remain wire-compatible future hooks; the operator UI does not expose a second chat visibility toggle or receipt-polling composer. No native backend model-control change is required.

## Archive search query

`search` is an optional string bounded to 500 UTF-16 code units before trimming. All three Archive page routes match trimmed, locale-independent lowercase literal substrings within individual current record fields, before sorting/pagination and in conjunction with date/timezone/participant filters. Empty or whitespace-only search is unfiltered. Reset the cursor whenever any filter changes.

Searchable values: current narrative/title/text/notes/operator statement; item name/description; action/status/quantities; record/item/loan IDs; creation/update/occurrence timestamps; exchange/project references; parties, participants, author/editor agent IDs and their saved resident names; operator parties; source/last-edit source kind, agent ID/name, session/run/job IDs. No revision history, unrelated resident profile/notebook, fabricated nonresident names, regex, fuzzy matching or concatenation across fields. This is a complete persisted-record search, never a loaded-page-only client filter, and makes no writes or native catalog calls.

## Native Archive header integration

A host may provide `configureHeader({categories:[{id,label}], participants:[{id,label}], participantLabel, participantsStatus, participantsDisabled, searchPlaceholder, searchMaxLength})` and `filters:{search,participantId,category}` in the Archive mount/update context. The host owns filter values and renders the controls in its existing header; Menagerie registers its three categories and complete `/archive/participants` catalog. It never substitutes the host's enabled-agent list for recorded participants. Names remain limited to saved resident names; other participants use explicit IDs.

With this capability, the mod renders only native Archive list/reader panes: no duplicate title, calendar, category buttons, search or participant selector inside the panel. Date/timezone remain host-owned. Empty initial category means gifts. Filter changes reset pagination and stale responses cannot overwrite newer selections. Search is sent to the backend before pagination, not applied to loaded rows. Without this optional capability, compact local category/search/participant controls remain usable on older hosts.

Catalog failure disables participant selection and shows a retryable, explicit unavailable state. Successful refreshes do not reset valid search/category/participant filters. Source records, source timestamps/timezone and exact original data remain in the reader. Header integration does not merge resident reflections with native Dreams.

## Historical acquisition provenance

Residents may call `menagerie_inventory` with `operation: "record_acquisition"`, a stable `operationKey`, existing self-held and self-owned `itemId`, and `kind: "gift"` or `"acquisition"`. Supply `from` as an agent or operator party only when known, and optional `what`, `where`, ISO timezone-bearing `when`, `why`, `occasion`, and `notes` only when supplied by evidence. This records the current lot quantity in its history without creating, splitting, moving or consuming stock; it does not rewrite original stock origin. A reported gift additionally appears in the shared Gift Registry, marked historical, with the resident as `recordedBy` and the reported giver separately as `from` when known. Other acquisitions do not become gifts. Archive date filtering remains by recording date; event time is separately displayed. Retry the identical input and operation key, including after restart or an uncertain save; a new key represents a new report and can duplicate it.

## Optional owner and profile stewardship

Residents persist nullable `ownerAgentId` in `world/v1`; old missing fields mean independent and activation does not assign or rewrite them. Operator POST/PUT resident bodies accept it. GET `/owner-agents` returns only safe directory `{id,name,enabled}` fields, excluding Menagerie native residents. Newly selected owners must be enabled; preserving/removing a previously saved unavailable owner works without a new valid directory choice.

The seventh tool, `menagerie_profile`, supports `read {agentId}` and `update {agentId,operationKey,soul?,orientation?}`. Only the current persisted owner (trusted Core caller) can use it. Operator profile routes remain operator-authenticated. World mutation repeats the owner check against current state before exact retry lookup. Neither task assignment nor tool arguments can grant ownership. No-owner/self/peer profile rewrites are denied; owner metadata and all non-document settings are operator-only. Notebook scope is unchanged. No global document edits, inferred owner mapping or Core schema change.


## Optional resident continuity (Tiddle)

With the matching Core `context.continuity` API, enabling Menagerie registers a
second Tiddle job with its own brief, roster, cards and checkpoints. No new
system capability, grant, task, timer or Settings switch is needed. Ordinary
Tiddle cards and Preferences are unchanged. Older Core without this optional
API retains existing Menagerie behavior but cannot provide these cards.

The pass uses the configured Tiddle curator to notice meaningful one-off
intentions, experiences and follow-through in newly completed conversations.
Assignments help interpret indirect references such as “the kids”; literal name
matching is not a relevance filter. Every card cites native conversation
entries and preserves who said what. `mentioned`, `intended`, and `completed`
refer to attributed conversation reports, not independently verified facts.
Explicit corrections can retract earlier reports. World facts, inventory and
notebooks keep their existing owners and tools.

The existing participant-tag context hook recalls cards when a resident is
actually addressed. A goblin gets only its own scoped cards. A resident gets the
unique goblin counterparty's cards on an A2A interaction, or its separate direct
operator-chat scope. An ambiguous multi-goblin group roster does not expose
every goblin's private cards to the resident. Ordinary turns without an
addressed resident do not preload continuity cards. Recall uses the existing
shared-context byte budget; `hasMore` signals omitted cards.

Saved assignment/identity changes refresh the roster; identical refreshes do
not invalidate an active turn. Disabling/unloading Menagerie stops new capture,
processing and recall and cancels in-flight curation. Historical transcripts
are not rewritten. This is forward capture, not a historical backfill: installing
it does not claim to recover the old workshop conversation automatically.

The native child/PostgreSQL acceptance test is
`test/continuity.integration.test.mjs`; its model is a loopback fixture, so it
verifies persistence, real native A2A dispatch and context delivery rather than
live-model relevance judgment. The retained legacy `/residents/:id/chat`
external-turn endpoint is not treated as an authenticated native operator turn
for continuity capture; the main native chat path is supported.
