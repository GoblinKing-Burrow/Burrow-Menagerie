# Burrow-Menagerie

<p align="center">
  <img src="docs/assets/hero.png" alt="Burrow Menagerie — a home for the Kingdom’s residents" />
</p>

A mod-owned home for residents with a Soul, operator/owner-configurable light Orientation, full personal notebook, useful inventory, shared gifts/loans/returns and interaction records, canonical reference images, native chat/A2A, and optional light Dreams. These are native **mod-owned identities**, not regular engineering agents with a different prompt.

## Public guide

Start with the [Menagerie guide](docs/guide/index.md) or the [published documentation](https://docs.goblin-kingdom.com/burrow-menagerie/). The guide covers installation, first resident creation, ownership and images, notebooks and inventory, light Dreams, Archive, tools, API and troubleshooting. Package availability and compatible Core/UI support are separate from documentation publication.

## Status and Core boundary

This source uses the new generic Core `context.agents.owned.{list,create,read,update}` and per-native-turn `context.agents.context.register` APIs, plus the generic `context.agents.owned.referenceImages.{get,put,remove}` canonical agent-image delegates. Older Core versions without the lifecycle/context contract fail activation rather than falling back to a regular agent profile. A missing canonical reference delegate returns `reference_images_unavailable`; there is no mod-Forge portrait copy fallback.

The manifest declares `minCoreVersion: 2026.12.12`. Update Core before Menagerie: persistent visits require the regular Mod room inventory, group prompt scheduling, group tools, participant addition and completion sender metadata in the coordinated Core release. The date-only minimum accepts both Public calendar versions and Development revisions. It is an ordinary mod with control, settings and Archive mounts, not a system mod. No API-targets contribution is needed for these eight `mod-authorized` tools; normal Core mod authorization and trusted tool caller attribution still apply.

The standalone suite exercises disposable async-contract and jsdom UI fixtures. Optional native tests require a compatible sibling backend and a guarded disposable PostgreSQL fixture; separate host UI tests run in the coordinated UI setup. Historical acceptance notes apply only to their recorded snapshots. Standalone success does **not** establish live Core/PostgreSQL, actual scheduler dispatch, paid model/Forge execution, deployment or full-host UI acceptance. See [verification scope](docs/guide/development.md#verification). No existing Gerald identity, history, portrait, memories or live configuration is migrated, adopted, changed or deleted by activation.

## Resident defaults and lifecycle

`POST /residents` requires an operator-chosen stable `id`, `name`, `soul`, `orientation`, `modelConnectionId` and `model`. Soul/Orientation may be empty and are not filled with invented biography. Limits match native identity selection: ID 96 characters (`A–Z a–z 0–9 . _ -`, except `.` and `..`), name 64, model connection 128 and model 256. Soul and Orientation each allow 100,000 Unicode code points. Authored tool text (including titles, tags, item names and narratives) follows JSON Schema code-point counting, not UTF-16 length. This does not change native identity limits, atomic record counts or the independent context byte budget. Display names use the native 64 UTF-16 unit limit. Model selection comes from the safe authenticated Core model catalog.

When flags are omitted:

```json
{
  "capabilities": {"a2a": true, "forge": true, "brains": false, "mcp": false, "skills": false},
  "visibility": {"agents": false, "chat": false}
}
```

Operators may explicitly disable A2A or Forge. **Show in Agents** chooses sidebar placement: on lists the resident in the native Agents panel; off lists it in the separate Menagerie panel. Both panels use the same native agent cards, selection, sessions, and main chat. The stored `visibility.chat` field remains accepted for generic compatibility; it does not hide enabled residents from native chat. Resident profiles stay in Menagerie settings, never the normal Settings → Agents editor. Brains, MCP and skills are not available in the base resident contract; requests to enable them or unknown engineering capabilities are rejected. Native metadata is separate from the resident world's Soul/Orientation. No native engineering Rules/files, heavy Dream/Tiddle configuration, engineering tools or filesystem mutation are created by this adapter.

Creation persists exact intent in mod settings **before** calling native create, confirms the owned identity, then adds the world resident. Stable-ID/exact-body retries recover native or world saves whose acknowledgement was lost, including after host restart. Changed create input under the same ID is a conflict. Pre-existing native identities without the persisted creation intent are not adopted, even when owned by this mod. Regular/foreign identities cause a collision, never an update. Pending identity metadata must match the recorded intent; the adapter never silently overwrites it. Retry the original POST after an uncertain response. Keep one writable active mod host; settings get/set does not offer cross-host compare-and-swap.

Operator profile updates touch native metadata and world state separately, not a distributed transaction. A failed/uncertain PUT should be retried with the same intended values; the adapter does not delete or silently roll back native identity/history. Native context snapshots wait behind pending operator mutations so successful profile saves are observed together.

World state (`world/v1`) contains explicit notebook/inventory/registry/interactions/reflections and durable operation receipts. Adapter state (`adapter/v1`) contains creation intents. Images remain in Core's canonical agent reference store; scheduler rows remain Core-owned. Back up mod settings and the associated native stores together. Removing state is not a migration/re-adoption mechanism.

## Native chat and resident controls

Residents always use Burrow’s normal main chat: the same transcript, composer, sessions, run controls, and existing connection/model/effort/temperature bar as ordinary goblins. Choices are saved through the existing native per-agent model-selection route; tuning one resident does not change another agent. There is no alternate Menagerie message composer or Show in Chat switch. Native model support handling is reused, not reimplemented by this mod.

Choose the **Menagerie** rail panel through the existing Settings → Appearance → Rail Panels controls, just as for Agents or Workspace. Show in Agents moves a resident between these native lists without copying identities, conversations, or model settings. The owner panel remains available while residents are listed in Agents. From resident chat, **Edit in Menagerie** opens that resident’s owner-managed settings for identity, Soul, light Orientation, reference image, capabilities, and light Dreams. Initial creation still selects a model; later model/tuning changes use the native chat bar. Light Dream model selection remains independent.

The mod control page lets the operator add, edit and delete individual notebook notes with explicit Save/Cancel; inventory remains read-only. Operator edits share the resident notebook, preserving revisions and original authorship. Existing mod `/chat` and `/turns` APIs remain backward-compatible integration hooks, not a second operator chat UI.

## Fresh native context and tools

Every native resident turn obtains fresh records through the registered provider:

- `SOUL.md`: exactly the saved resident Soul.
- `ORIENTATION.md`: exactly the saved resident Orientation.
- `TOOL_GUIDANCE.md`: Burrow-owned fixed `MENAGERIE_TOOL_GUIDANCE`.
- Current notebook without revision history.
- Current positive inventory holdings, including provenance/annotations and owner vs holder, excluding verbose item history.
- Latest 30 shared participant-authored interaction records, without edit history.

No generic Core Rules are returned. Ordinary turns keep all three sections when they fit. Above 900,000 serialized UTF-8 bytes, memory-selection reports included and eligible counts for random whole entries drawn in rounds across categories. Identity and guidance stay mandatory. Dream handling is unchanged. Residents can privately browse originals with menagerie_notebook lookup (see docs/state.md). Core's native profile boundary still owns final validation/timeout/cancellation.

The world/tool implementation registers `menagerie_profile`, `menagerie_notebook`, `menagerie_inventory`, `menagerie_exchange`, `menagerie_registry`, `menagerie_interaction` and `menagerie_dream`. Inventory is for lasting belongings and deliberately tracked supplies, not routine meals or tossed snacks; established secret food stashes stay permanent (`consumable:false`) without hidden stock accounting. Models explicitly write their own notebook/holdings/reflections; ordinary authorized agents may give gifts without stock. Shared transfers and affected inventory persist together. Actor/source/session/run metadata comes from trusted Core caller identity, never model arguments. Missing who/why/meaning/feelings are not backfilled. See [state/tool contract](docs/state.md).

## Light Dreams

Configuration is exactly:

```json
{
  "enabled": false,
  "cron": "0 2 * * *",
  "prompt": "Reflect on the supplied day in your own voice. Keep meaningful personal notes and leave a light Dream for the operator.",
  "modelConnectionId": null,
  "model": null
}
```

The model pair is either both `null` (inherit the resident model) or an exact available Core catalog pair. Configuration PUT requires all five fields. `prompt` allows empty through 16,000 UTF-16 units; it is appended after fixed light-reflection/tooling guidance, never a replacement for that guidance. Cron parsing, recurrence, DST, overlap and effective operator timezone are Core scheduler responsibilities; this mod has no local timer or timezone override. Existing jobs can still be paused if their prior model becomes unavailable; enabling validates the catalog again.

No job is created at resident creation. Saving configuration creates/updates a single ordinary Core scheduler **prompt** job, disabled unless the operator supplied `enabled:true`. Run-now may create the default **disabled** job and manually trigger it without enabling recurrence. The dedicated session uses `menagerie-dream-${id}` with `contextMode:'fresh'`. For native IDs longer than 81 characters the suffix is the full SHA-256 digest of the ID, preserving deterministic uniqueness within Core’s existing 96-character session limit. Native resident creation accepts the full 96-character ID limit.

The Dream is a normal native tool-capable resident turn. Fixed guidance asks the resident to reflect in its own voice, update the notebook when warranted using `menagerie_notebook`, and explicitly save an operator-facing reflection using `menagerie_dream` operation `write`. A prose answer or scheduler success alone does **not** create a Dream Archive record. There is no `models.generateText`, heavy native Dream/Tiddle, background extraction, inferred relationships, or fun wake feature.

For this dedicated session, the provider additionally reads the **previous completed civil day in the operator timezone**, with exact inclusive `from`/`to` instants. It traverses native conversation-inventory pages, turn pages and reset archives, excluding the reflection session itself. Text/turn segments and reported gaps are retained as supplied; no summarizer invents words or fills blanks. Evidence declares its day, timezone, inclusive range, retained-history completeness, gaps and unavailable/partial status. API failures, missing timezone, bad/repeated cursors, content truncation and byte/page budgets never produce an invented complete-day claim. Cancellation aborts provider work. Limits bound evidence at 450 KB/1,000 API pages (less when the full notebook needs context space).

Run-now returns a safe asynchronous scheduler receipt (HTTP 202), not a synchronous model answer. Completed explicit reflections are in Menagerie Archive, not the native Dreams API.

## HTTP API

Paths below are relative to `/api/mods/burrow-menagerie`. Every route checks trusted Core operator auth (`auth.enabled`/`auth.authenticated`); absent/malformed auth is rejected, and Core's explicitly disabled-auth mode is supported. Responses are `cache-control:no-store`; failures use public error codes, not arbitrary exception messages, SQL, filesystem paths or provider details. Unknown failures return `{ok:false,error:'internal_error'}`.

| Method | Path | Request / successful response |
| --- | --- | --- |
| GET | `/residents` | `{ok:true,residents:[{agentId,name,avatar,enabled,modelConnectionId,model,capabilities,visibility,ownerAgentId,hasReferenceImage}]}` |
| POST | `/residents` | Stable `{id,name,soul,orientation,modelConnectionId,model,capabilities?,visibility?,ownerAgentId?}` → `{ok:true,resident,replayed}` |
| GET | `/residents/:agentId` | `{ok:true,resident,notebook,inventory,recentInteractions,dreamConfiguration}` |
| PUT | `/residents/:agentId` | `{name?,soul?,orientation?,modelConnectionId?,model?,capabilities?,visibility?,ownerAgentId?}` → `{ok:true,resident}`; model edits require the pair |
| DELETE | `/residents/:agentId` | Operator-only, bodyless permanent removal → `{ok:true,agentId,replayed}`. See [deletion scope, blockers and recovery](docs/guide/api.md#permanently-delete-a-resident). |
| PUT | `/residents/:agentId/avatar` | `{avatar}` → `{ok:true,resident}` native projection; empty clears, otherwise `data:image/` string up to 512,000 UTF-16 code units |
| GET | `/owner-agents` | `{ok:true,agents:[{id,name,enabled}]}` safe nonresident directory |
| GET | `/models` | `{ok:true,models}` safe Core catalog |
| GET / PUT / DELETE | `/residents/:agentId/reference-image` | `{ok:true,referenceImage}`; PUT `{fileName,content}` with full PNG/JPEG/WebP data URL; original bytes preserved, Core validates signatures, 20 MiB maximum |
| GET | `/residents/:agentId/notebook` | `{ok:true,entries}` |
| POST | `/residents/:agentId/notebook` | `{operationKey,text,title?,tags?,aboutAgentIds?}` → `{ok:true,entry,replayed}` |
| PUT | `/residents/:agentId/notebook/:entryId` | `{operationKey,text?,title?,tags?,aboutAgentIds?}` → `{ok:true,entry,replayed}`; omitted fields preserved, at least one field required |
| GET | `/residents/:agentId/inventory` | `{ok:true,items}` |
| GET / PUT | `/residents/:agentId/dreams/configuration` | `{ok:true,configuration:{enabled,cron,prompt,modelConnectionId,model}}` |
| POST | `/residents/:agentId/dreams/run` | Empty body/object → HTTP 202 `{ok:true,run}` scheduler receipt |
| POST | `/residents/:agentId/chat` | `{sessionId,message,idempotencyKey}` → HTTP 202 `{ok:true,turn,replayed}` native turn receipt; dedicated Dream namespace reserved |
| GET | `/turns/:turnId` | `{ok:true,turn}` mod-owned receipt with native `result.answerText`; must target a resident |
| GET | `/archive/participants` | Complete filter catalog: `{ok:true,participants:[{agentId,name?}],complete:true}`; no query fields |
| GET | `/archive/gifts` | Gift/loan/return records: `{ok:true,entries,hasMore,nextCursor}` |
| GET | `/archive/interactions` | Shared interaction records: same page envelope |
| GET | `/archive/dreams` | Explicit world reflections from `world.listDreams`: same page envelope |

The participant catalog reads one complete mod-owned snapshot: all saved residents plus agents in exchange parties, interaction participants and Dream authors, across every day and page. Resident names come from saved Menagerie profiles. Ordinary participants without a saved resident profile have only `agentId`; names are not inferred or fetched from unrelated native identities. The operator is not an agent filter entry. The result is deduplicated and ordered by stable agent ID; it is read-only and does not adopt identities.

Archive query fields: `date` (`YYYY-MM-DD`), optional `timeZone` (IANA timezone, including `UTC`), optional `search` (string, at most 500 UTF-16 code units), `agentId`, `limit` (1–200, default 50), `cursor` (returned record ID). Without `timeZone`, `date` retains the existing UTC civil-day behavior. When the host supplies its calendar timezone explicitly, the date filters that civil day, including DST changes; no server or operator timezone is inferred. Gifts and Dreams use creation time; interactions use their recorded occurrence time (`when`), falling back to creation time. A valid timezone without a date does not restrict the records. Requests are closed-field validated. These are read-only filters and do not rewrite stored timestamps, histories or scheduler configuration. Personal context is read fresh on each native resident turn; HTTP notebook responses may retain edit history while native context excludes it. See [coordination contract](docs/integration-contract.md).

## Archive search

The three Archive page endpoints apply `search` to all stored records **before pagination**, together with `date`, `timeZone` and `agentId`. The query is trimmed and compared using locale-independent JavaScript `toLowerCase()` and literal substring matching within each individual field. Empty or whitespace-only search adds no filter. There is no regex, token splitting, accent folding, fuzzy matching or cross-field phrase concatenation. The 500-code-unit bound applies before trimming. Changing search or another filter requires starting again without a cursor; returned cursors belong to the filtered results.

Search includes the current record's narrative (`title`, `text`, `what`, `why`, `occasion`, `notes`, `operatorStatement`), item name/description, action/status/quantity/returned quantity, record/item/loan IDs, creation/update/occurrence timestamps, exchange IDs and project references. It also includes agent IDs and current saved resident names for parties, participants, author/editor and source agents; recorded operator parties match `operator`. Source and last-edit source kind/session/run/job IDs are searchable. Nonresident names are not inferred. Previous revisions, unrelated notebooks, Soul/Orientation and other native identity data are excluded. Returned records, ordering and storage are unchanged; search is read-only.

## Verification

Node 22.13+ (package engine convention); no server build artifacts or third-party server dependencies.

```sh
node --test test/server.test.mjs
node --test test/world.test.mjs test/tools.test.mjs
npm run build
```

`test/server.test.mjs` activates the actual adapter/world/tools against disposable JSON-round-tripping async settings and fake native owned identity/reference/scheduler/conversation/turn APIs. It checks all exact routes, authentication, safe error responses, creation ordering/recovery/no-adoption, request limits/defaults, native metadata separation, fresh full context after explicit tool writes, original data URLs, chat receipt replay, Dream configuration/trigger/no synchronous model calls, retained conversation evidence/pagination/cancellation/gaps, Archive filtering and manifest conventions. It makes no paid media/model call and changes no live identity/settings. `npm test` includes local jsdom UI fixtures using this package's development dependency. Install with `npm ci --ignore-scripts`. Optional native integration tests skip without the required sibling backend/disposable PostgreSQL composition. The separate `test/host` tests require the coordinated Burrow-UI setup and are not part of this package's default test glob.

### Agent-aligned Settings navigation

Menagerie exposes **Details**, **Profile documents**, and **Dreams** in the host
Settings section selector. Details contains identity, capabilities, avatar, and
original reference image. Profile documents uses the native document selector
and editor panes for `SOUL.md` and `ORIENTATION.md`; it saves only those documents.
Dreams has its own configuration save scope. Resident and document selection
survive section remounts within the current browser document, while unsaved
changes remain protected by the host navigation dialog.

The two-pane profile editor uses the host's imperative `layout: "document"`
contract. Install the coordinated Burrow-UI document-layout support for native
selector/editor sizing. Older hosts still render both supplied surfaces but do
not apply document-specific pane proportions. No new resident document kinds or
engineering capabilities are introduced.


### Native resident selector and Details layout

The coordinated host selector API places residents in the **same horizontal
button row and overflow-arrow control used by Agents**, above the section menu.
Details and Dreams use the native left-half form layout; the unused right pane
stays blank. Avatar and original reference photo use the native compact
thumbnail/file rows. Profile documents keeps the resident selector in the header
and its document choices beside the editor. Older hosts receive a bounded inline
resident button row until updated, never the old side inventory or dropdown.

See [the source-to-source native mapping](docs/native-settings-mapping.md) for the
exact components and CSS hierarchy, deliberate save-behavior differences and
verification limits.


### Resident home review

The top-level Menagerie page now has a single horizontal row of square resident
avatars, with overflow arrows, keyboard Left/Right/Home/End navigation, and a
visible selected name. Missing or broken avatars use initials. The first resident
opens automatically. Notebook and Inventory are separate collections with bounded
record lists and a single readable detail pane; existing record details are reused.

**Edit** opens the selected notebook entry in the reader; **Add note** opens a new
note. **Save** persists through the operator notebook routes and **Cancel** discards
the draft. Drafts stay in memory per resident/entry while this page is mounted;
errors retain the text for retry. Inventory remains read-only. Original notebook
authorship/source and revision history are preserved by the server.

For a disposable 20-resident visual fixture, serve the repository with a static
HTTP server and open `/review/`. Its sample records are clearly labeled and never
contact a backend. It renders the actual module, but is not the complete Burrow
host. See `docs/resident-home-review.md` for verification and integration limits.

## Optional resident ownership

Each resident has an optional `ownerAgentId`. Missing/`null` means **Independent resident**; existing residents remain unassigned. The operator chooses or removes the owner in the existing Details form and saves explicitly. `/owner-agents` projects safe `{id,name,enabled}` directory fields and excludes Menagerie residents. New assignments require an enabled directory agent; unchanged disabled/unavailable owners remain saved until the operator changes them. Ownership is never inferred from task assignments, conversation, biography or mentions.

Only the operator or that saved owning agent may edit the resident's `SOUL` and `ORIENTATION`. The `menagerie_profile` read/update tool takes the target `agentId`, but editor identity is Core-attested, never a model-supplied actor. Update accepts only `operationKey`, `agentId`, `soul?`, `orientation?`; at least one document is required. It cannot assign owners, rename residents, alter capabilities, touch global documents or edit the notebook. Unowned residents have no agent editor, including themselves. The operator retains existing Settings/profile APIs. Normal notebook tools and operator notebook editing are unchanged.

Ownership checks happen against fresh durable state under the same mutation queue, including before replaying old profile-write receipts. Revoking/changing the owner therefore takes effect on the next tool call; a prior operation key does not preserve editing access. Save retries reuse the same operation key and input. Context reads observe completed owner/profile saves on the next native resident turn. This uses existing mod persistence, directory, trusted caller and native context mechanisms; no new Core permission system or host restart is introduced.

HTTP additions: `GET /owner-agents` returns `{ok:true,agents:[{id,name,enabled}]}`; existing `POST /residents` and `PUT /residents/:agentId` accept optional nullable `ownerAgentId`, and resident list/detail/create/update responses include it.

## Resident assignment directory

On every native turn, including ordinary agent conversations, the shared provider
contributes one compact `resident-directory` record listing all current residents.
It lists each resident's saved name and stable ID,
plus the assigned agent's current display name and ID, or **Independent** when
there is no assignment. A missing agent-directory entry falls back to the saved
owner ID; it does not invent independence. Empty Menageries add no directory.

The provider reads current saved state after queued operator edits, so renames,
reassignment and assignment removal appear on the next turn, including fresh
chats and A2A. It includes no biography, notebook, inventory, interaction history
or visit logs. Species is not a structured field and is not inferred. Disabling
the mod removes the contribution from fresh turns. No Core change, profile
rewrite, new service or memory preload is needed.

## Shared fiction and roleplay

When enabled, Menagerie contributes roleplay guidance only to turns involving a tagged Menagerie participant, including resident-involving A2A. Outgoing visit guidance is limited to addressed resident recipients. Ordinary conversations receive only the factual directory, not interaction guidance. The text lives in `server/roleplay.mjs`; it is not a global profile or a replacement for individual personalities. Disabling the mod removes its contribution from fresh turns. This requires Core's `agents.context.registerShared` contract; older Core versions report `menagerie_native_contract_unavailable` rather than silently omitting the guidance. Fiction can progress naturally without physical verification, while real actions and intended persistent changes still use their appropriate tools. The guidance also keeps irrelevant procedural meta-commentary out of companion dialogue and treats recalled scenes as meaningful history rather than scripts or accidental habits to imitate.


## Optional autonomous companion visits

Settings → **Autonomous visits** is opt-in and defaults to off. `GET /social-visits/settings` and authenticated `PUT /social-visits/settings` use exactly `{enabled:false,minRunMinutes:20,chancePercent:25,cooldownMinutes:240}` under `configuration`; PUT requires all four fields. Minutes and percent are nonnegative safe integers, percent at most 100; there is no arbitrary minute cap. Disabling prevents unsubmitted opportunities, without cancelling already accepted turns.

`minRunMinutes` is the **cumulative** minimum for each enabled ordinary agent with an enabled, A2A-capable companion. Menagerie adds Core's `durationMs` once per successful work completion across sessions: operator chat and queued turns, Task Board, operator and peer Group Chat, A2A, scheduled work, workflow events and follow-throughs. Time between runs (including waiting for a workflow), failed or cancelled runs, Mod-submitted external turns and resident exchanges do not contribute. This uses completion metadata, not conversation text or a timer. Concurrent runs contribute their individual durations.

When the minimum is met and a companion is eligible, Menagerie rolls once, then starts the next work period at zero whether the draw wins or loses. A long run does not bank multiple invitations. Work continues to accumulate through cooldown or a pending reservation. If blocked, eligibility is evaluated on the next successful work completion, not on an idle clock tick. A zero minimum keeps per-completion draws. Disabling clears partial work. Reloading preserves progress; upgrading starts counting from the saved cursor without crediting historical runs.

A winning draw invites **all eligible companions together**, not one at random. Menagerie wakes the owner directly in the existing **Menagerie - <Agent>** group room. The invitation is visible as a scheduler message. The owner addresses the current recipients with one targeted room send; replies and the owner's final stay in that transcript. Only the owner is woken by the scheduler. Resident replies are asynchronous, and a final answer isn't a wake or proof of contact. No private visit session is created or reused. Old histories remain separate and untouched.

Core's actual completed A2A or group-chat event with the owner/resident pair identified by `peerAgentId`, not turn acceptance or even turn success, advances pair cooldown. Busy owner or resident defers dispatch until a later completion wake; there is no timer or cron, so no future wake means no retry.

The separate `social-visits/v1` mod setting retains configuration, partial work by owner, one monotonic feed cursor, at most 32 pending reservations (each no more than three uncertain submission attempts), and one latest timestamp per owner/resident pair. Unsubmitted opportunities no longer expire on a wall-clock timeout: initialized-feed catch-up after downtime and busy-participant deferrals retain the same opportunity. Disabling the policy or losing the owner cancels an unsubmitted opportunity. Changed assignments, unavailability or later contact remove affected recipients; an empty invitation retires. Completed/failed/skipped/cancelled/interrupted turns release accepted reservations, without manufacturing an interaction. A pending accepted turn remains reserved until its terminal receipt. Ambiguous room admission retains the same job ID and one-shot occurrence; after three ambiguous failures it is held for manual inspection rather than risking duplicate dispatch. Settings and cursor outlive individual decisions; pruning pending cannot replay events already checkpointed. Latest interaction timestamps remain for currently assigned pairs, including outside the current cooldown window, so delayed completions cannot ignore later contact; timestamps for pairs no longer assigned are removed; a 10,000-active-pair safety limit fails closed if exceeded. Core retains completion rows independently. The first activation checkpoints preexisting backlog without generating historical visits. Do not enable this policy in a live installation merely to test it.

### Persistent Menagerie rooms

On assignment (including resident creation with an owner), Menagerie prompts the assigned agent through the existing sessions/turns API to discover and reuse **Menagerie - <Agent>**, or create it if missing, including the agent and its assigned residents. Existing assignments receive the same setup prompt on upgrade without reassignment. The agent uses the existing group tools and `group_chats_add_participants` (`channelId`, `participantAgentIds`) to add missing residents without removing existing members. This separate assignment setup is not a visit. Menagerie reads the regular room inventory for automatic dispatch; it never creates rooms directly or maintains its own membership ledger.

At first dispatch, Menagerie requires one matching room with the expected title, canonical owner ID and all enabled, A2A-capable assigned residents. It reuses the bound room ID across renames and reloads. Missing or ambiguous destinations defer the visit instead of falling back to private chat. Menagerie reuses a disabled, Mod-owned one-shot prompt job per owner, triggered only by visit policy. The job is not a recurring schedule. Its receipt identifies the owner's scheduled run so it earns no work credit. Other scheduled work still counts.

Automatic invitations and manual visit guidance use that same room: its conversation is the running log. For a manual assigned-resident visit, discover/reuse the room and send the actual dialogue there rather than opening a private A2A thread. The separate visitor journal and its before/after-contact duties are unchanged. No private history is copied or migrated.

The mod-scoped `room-prompts/v1` setting stores only the latest assignment snapshot and native prompt receipt per owner. Queued/running/successful setup prompts do not repeat on startup. Turn keys include the canonical owner ID. Pending legacy requests replay their original key first; a confirmed conflict moves only that request to the owner-specific key. Submission uncertainty retries the exact frozen message/session/turn key; a later assignment change gets a new generation after any ambiguous submission is resolved. Failed/cancelled/interrupted setup turns may retry with a new key on the next assignment save or restart. Setup failures are logged and do not undo saved assignments. There is no timer, extra probability roll or new retry cap. A native turn receipt is not proof a room was created; room discovery and tool execution remain the agent's responsibility.

Completed group-chat contact advances cooldown only for the actual sender/resident assigned pair (`peerAgentId`), in either direction. No sender, unrelated pairs and failed contacts do not count. Group work counts; exchanges with residents cannot recursively earn invitations.

### Companion visit decisions

Authenticated `GET /social-visits/decisions` is a read-only diagnostic route using the same operator access boundary as visit settings. It returns `cursor`, `initialized`, `historyStartCursor`, `decisionLimit`, `decisions`, and `pending`. The last 200 decisions retain the run/cursor, agent, completion metadata, exact configuration at evaluation, eligibility/coin reason (including the percentage draw), selected resident IDs when any, and dispatch/settlement status. Older decision-ring entries are discarded and unavailable through this endpoint. Pending reservations also retain their latest defer/block reason independently of the bounded decision ring; an absent decision does not imply absent pending work. No transcript, model call, cron, new Settings panel, or probability change is involved. No queued invitation alone counts as a visit.

Credited decisions include `accumulatedWorkMs` before any draw. Progress, cursor and decision snapshot are saved together; reloading or re-reading the feed never rerolls a recorded event. Upgrades preserve the configuration, cursor, cooldowns and legacy receipts. Unattempted legacy reservations move to the room. Accepted private turns are read to settlement; unknown private admissions are held as `legacy_dispatch_uncertain`, never resubmitted or duplicated in the room. `historyStartCursor` marks diagnostic introduction/initial seeding, not the rolling oldest-retained boundary, and does not advance with ring eviction; old already-processed decisions are **not reconstructed or replayed**. First-ever activation still checkpoints old history without generating visits. The feed is drained through its currently available pages before dispatch, so a later real interaction can cancel an older opportunity recovered from the same backlog.

### Companion visit skill source

The parent-only `burrow-menagerie` managed skill comes from `GoblinKing-Burrow/Burrow-Skills`, path `burrow-menagerie`, through the same managed catalog and refresh lifecycle as other Burrow skills. The copy under `skills/` documents the packaged contract; the public skills repository is the delivery source. A newly added skill becomes fetchable after the normal Skills Public promotion. No resident skill capability is enabled.

### Visitor journal and parent inventory

The resident detail **Visit Log** tab browses compact visitor-authored recaps, separately from resident-controlled meaningful interactions. `menagerie_visit_log` lists the trusted caller's own visits (optionally by resident) or records a recap with an optional unfinished thread. The operator can leave a dated note as Goblin King. Residents can look up their own visitors on demand: they see who visited and when, plus the text of operator notes, not another agent’s private recap. The operator can browse all visitors through `GET /visit-log` with `agentId`, `visitorAgentId`, `limit`, and `cursor`. Nothing is preloaded into ordinary agent or resident context, copied into Brains, or generated by a background summarizer. Random-visit invitations and the managed visit skill instruct the visitor to consult recent entries and write once after actual contact, in the existing visit run. Manual visits follow the same skill. Old worlds gain an empty journal; prior visits are not reconstructed.

Assigned parents can use the existing `menagerie_inventory` tool with `agentId` to manage their resident's inventory, including `update` and `delete` with the item's current `expectedUpdatedAt`. The saved assignment is checked at admission, including retries; unrelated agents remain denied. Changes preserve the actual agent/source, provenance, optimistic conflict handling and borrowed-property constraints. This grants no notebook or exchange impersonation privileges.

## Identity deletion cleanup

This version requires Core 2026.12.12 or later. Update Core before the mod. The mod consumes Core's durable identity-deletion lifecycle, removes exact deleted-identity operational references in its own store, and reconciles pre-existing missing identities. Disabled/hidden identities are retained. Shared credentials, connected accounts, and other identities' records are not deleted merely because one goblin is removed. Cleanup failures stay pending and retryable in Core's deletion receipts (`GET /api/agents/deletions`); this release does not install or restart live Core.
