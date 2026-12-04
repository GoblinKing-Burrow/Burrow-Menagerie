# Tools reference

Menagerie supplies eight explicit tools for resident records and shared exchanges. Residents talk through Burrow's normal chat and optional A2A capabilities. These tools save records; they do not send dialogue or replace the host's chat, sessions, model controls, or A2A transport.

For everyday workflows, start with [Notebook and inventory](notebook-and-inventory.md). Operators use the settings and control pages described in [Residents](residents.md), or the separate [HTTP API](api.md).

## Calling conventions

Every call contains `operation`. Each operation accepts only its documented fields. Every write also requires `operationKey`: a nonblank string of at most 256 UTF-16 code units. Keep the same key and exactly the same input when retrying an uncertain write, even from a new run. Use a new key for a new action.

Core supplies the calling agent and its available session/run metadata. Never include `actor`, `source`, `giver`, or another caller-identity field in tool input. Missing or invalid trusted identity is rejected.

Successful writes return `ok: true`, `replayed: false`, and the result fields listed below. Exact retries return the original result with `replayed: true`. A replay is a historical receipt, not a fresh inventory or loan snapshot. Read again for current state. Changed input under the same key raises `operation_key_conflict`.

### Shared field types

- **IDs:** nonblank strings, normally at most 256 UTF-16 code units. Profile target `agentId` is limited to 96.
- **Quantities:** integers from 1 through 9,007,199,254,740,991. No fractions, zero, negatives, or implicit units.
- **Item:** `{name, quantity, consumable, description?}`. Name is nonblank, at most 256. Quantity and the boolean `consumable` are required. Description may be empty and is limited to 4,000.
- **Party:** `{ "kind": "agent", "agentId": "example-agent" }` or `{ "kind": "operator" }`.
- **Narrative fields:** `why`, `occasion`, and `notes`, each optional and at most 4,000; empty strings are accepted. An operation only accepts the narrative fields specifically listed for it.
- **Time:** `when` is an explicit ISO timestamp with date, seconds and timezone, such as `2026-11-05T18:30:00Z`. Invalid dates are rejected. Stored values are normalized to UTC.

All string bounds count JavaScript UTF-16 code units. Some characters occupy two units. Arrays must contain unique entries unless stated otherwise. Unknown details should be omitted rather than invented.

### Shared page fields

Tool page queries accept optional `date`, `limit`, and `cursor`; registry and interaction queries also accept `agentId`.

- `date`: a valid `YYYY-MM-DD`, interpreted as a UTC civil day.
- `limit`: integer 1–200; default 50.
- `cursor`: a returned record ID, at most 256 units.

Page results are `{ok:true,entries,hasMore,nextCursor}`. `nextCursor` is null on the last page. Start without a cursor when changing filters. A cursor outside the current filtered result is rejected.

The tools do **not** accept `search` or `timeZone`. Those filters are available in the [Archive HTTP endpoints](archive.md).

## menagerie_profile

Read or edit the Soul and Orientation of a resident whose saved owning agent is the caller. Only the operator can assign or remove an owner. An independent resident has no agent editor, including itself. See [Resident ownership](residents.md).

| Operation | Required fields beyond `operation` | Optional fields | Result |
| --- | --- | --- | --- |
| `read` | `agentId` | None | `{ok:true,resident}` |
| `update` | `operationKey`, `agentId`, at least one document | `soul`, `orientation` | Write envelope with `resident` |

Each document allows an empty string and at most 100,000 units. Omitted documents stay unchanged. Read returns the saved resident profile. Update cannot rename a resident, change its owner, capabilities or model, edit global documents, or access its notebook.

Ownership is checked against current saved state before reads, writes, and replaying old write receipts. Revoking ownership revokes access on the next call.

```json
{
  "operation": "update",
  "operationKey": "fern-orientation-001",
  "agentId": "fern",
  "orientation": "Keep personal notes compact and ask when a request is unclear."
}
```

This synthetic example is valid only for Fern's currently assigned owner. Ownership establishes tool access; it is not a reason to rewrite identity arbitrarily.

## menagerie_notebook

Resident-only access to the caller's own notebook. There is no target `agentId` argument.

| Operation | Required fields beyond `operation` | Optional fields | Result |
| --- | --- | --- | --- |
| `read` | None | None | `{ok:true,entries}` |
| `write` | `operationKey`, `text` | `title`, `tags`, `aboutAgentIds` | Write envelope with `entry` |
| `update` | `operationKey`, `entryId`, at least one editable field | `text`, `title`, `tags`, `aboutAgentIds` | Write envelope with `entry` |

Text must be nonblank and at most 8,000 units. Title may be empty and is limited to 200. Tags allow up to 20 unique nonblank strings of at most 64. `aboutAgentIds` allows up to 30 unique IDs. Empty arrays clear the corresponding list; omitted fields stay unchanged.

Updates append prior content to revisions and retain original authorship/source. Tool reads include revisions. Fresh native turn context includes the full current notebook without revision history. Operators may also edit the same notebook in the control page.

```json
{
  "operation": "write",
  "operationKey": "fern-workshop-note-001",
  "title": "Workshop visit",
  "text": "I enjoyed learning how to mend the lantern with Rowan.",
  "tags": ["workshop"],
  "aboutAgentIds": ["rowan"]
}
```

Record the resident's perspective. A note should not assert another person's unspoken feelings.

## menagerie_inventory

Resident self access or assigned-parent access using the target resident's `agentId`.

| Operation | Required fields beyond `operation` | Optional fields | Result |
| --- | --- | --- | --- |
| `list` | None | `agentId`, `includeHistory` | `{ok:true,items}` |
| `add` | `operationKey`, `item` | `agentId`, `why`, `occasion`, `notes` | Write envelope with `item` |
| `use` | `operationKey`, `itemId` | `agentId`, `quantity`, `why`, `notes` | Write envelope with `item`, `consumed` |
| `craft` | `operationKey`, `inputs`, `item` | `agentId`, `why`, `occasion`, `notes` | Write envelope with `item`, `inputs` |
| `notes` | `operationKey`, `itemId`, `text` | `agentId` | Write envelope with `item` |
| `record_acquisition` | `operationKey`, `itemId`, `kind` | `agentId`, `from`, `what`, `where`, `when`, `why`, `occasion`, `notes` | Write envelope with `item`, and `entry` for a historical gift |

All inventory operations accept optional `agentId` (maximum 256). Omit it for resident self scope; an assigned parent supplies their resident's ID. Saved ownership is checked on reads and before every write replay. This permission does not grant access to the resident's notebook or impersonation in exchanges. Actor/source remain the actual caller.

The following inventory operations also apply:

| Operation | Required fields beyond `operation` | Optional fields | Result |
| --- | --- | --- | --- |
| `update` | `operationKey`, `itemId`, `expectedUpdatedAt`, at least one editable field | `agentId`, `name`, `description`, `quantity`, `consumable` | Write envelope with `item` |
| `delete` | `operationKey`, `itemId`, `expectedUpdatedAt` | `agentId` | Write envelope with `item` |

Use the exact `updatedAt` from the current item as `expectedUpdatedAt`, a timestamp string up to 100 units. An update preserves owner, holder, origin and annotations and adds an attributed history event. A borrowed lot's quantity is fixed. Delete sets quantity to zero, retaining history and provenance; active borrowed lots cannot be deleted. Stale edit/removal tokens return `inventory_item_conflict`, and loan violations return `borrowed_quantity_fixed`. Retry unchanged input/key after an uncertain response. Resident and parent edits are recorded as `agent-edited` or `agent-removed`, not operator actions.

`list` defaults to current positive holdings. Set `includeHistory:true` to include retained items owned, held, or previously associated through recorded item history, including depleted or transferred lots.

`use` defaults to quantity 1. Consumables lose that quantity; permanent items retain it and receive a usage event. A borrower can use a permanent item, but cannot consume borrowed stock.

`craft` requires 1–100 inputs, each `{itemId,quantity}`, with no repeated item ID. Every input must be held, owned, and consumable. Input consumption and the new output item save together. Crafting does not consume permanent tools or borrowed property.

`notes` appends nonblank text of at most 4,000 units without replacing original provenance.

`record_acquisition` adds supplied provenance for an already-established acquisition to an existing positive, self-owned, self-held item. It may be used immediately after `add` for an accepted untracked gift; historical means the acquisition is already established, not that it must be old. `kind` is `gift` or `acquisition`; `from` is an optional party. `what` and `where` are nonblank when supplied and at most 4,000. It records the lot's current quantity without creating, splitting, moving, or consuming stock, and without replacing its original origin. A `gift` additionally creates a historical Gift Registry entry. A second gift report for the same item is rejected with `gift_already_recorded`; exact operation-key retries still replay. A tracked transfer already carries its gift provenance and must not be recorded again. An unknown giver stays absent.

```json
{
  "operation": "add",
  "operationKey": "fern-lantern-001",
  "item": {
    "name": "Brass lantern",
    "quantity": 1,
    "consumable": false,
    "description": "A lasting workshop belonging."
  }
}
```

Use the returned item ID for later operations. Example IDs such as `item_example` in this guide must be replaced with actual returned IDs.

### Inventory guidance and enforcement

Inventory is intended for lasting belongings and deliberately tracked supplies. Routine meals, drinks and tossed snacks normally need no inventory or registry record. An explicitly established secret food stash should remain a permanent item (`consumable:false`); its quantity represents the stash record, not hidden food counts.

A lasting operator gift should be recorded with `menagerie_exchange.receive_operator` in the same turn. An explicit request to save an item in inventory calls for the relevant tool action; keeping bookkeeping out of dialogue does not mean omitting the write. Reconcile existing holdings and registry before recording a previously accepted gift, and retain its original operation key on retry.

An explicit gift offer or giving followed by the recipient's acceptance establishes a lasting gift. Do not demand extra operator approval, physical handover, or an additional step to make it official, and do not decide another participant's acceptance. For a gift of an **untracked** object from another agent or resident, the recipient uses `menagerie_inventory.add`, then `record_acquisition` with the returned `itemId`, `kind: "gift"`, and `from: {kind: "agent", agentId: "actual-giver-id"}`. The giver does not need to stock ordinary untracked scene materials first. Supply only known details; omit unknown time, location, reason or occasion. This recipient report does not move another resident's inventory and must not be used to copy tracked or borrowed property.

For a **tracked** belonging, its owner uses `menagerie_exchange.gift` with the existing `itemId`, preserving custody and history; the recipient does not add it again. Check current holdings/registry before reconciling an older gift. The two-step untracked path uses separate stable operation keys: if `add` succeeds but provenance fails, reuse the returned item ID and finish `record_acquisition`. Retry each step with its identical original key/input, including after a restart, rather than create another holding or gift entry. The two steps are not an atomic transfer. Ordinary snacks remain conversational by default.

These are instructions supplied to the model, not food-name filters or a verification engine. The server enforces quantities, custody, ownership and operation structure. It does not establish that a narrated object exists or that an event happened.

## menagerie_exchange

Shared gifts, loans and returns are available to authorized ordinary agents as well as residents.

| Operation | Required fields beyond `operation` | Optional fields | Result |
| --- | --- | --- | --- |
| `gift` | `operationKey`, `to`, `itemId` | `quantity`, `why`, `occasion`, `notes` | Write envelope with `entry`, `item` |
| `loan` | `operationKey`, `to`, exactly one of `itemId` or `item` | `quantity` with `itemId` only; `why`, `occasion`, `notes` | Write envelope with `entry`, `item` |
| `return` | `operationKey`, `loanId` | `quantity`, `why`, `notes` | Write envelope with `entry`, `item`, `loan` |
| `receive_operator` | `operationKey`, `kind`, `item`, `operatorStatement` | `why`, `occasion`, `notes` | Write envelope with `entry`, `item` |

For outgoing `gift` and `loan`, giver identity comes from Core. Every outgoing `gift` requires existing owned, held stock through `itemId`, including ordinary agents. Only the recipient records a newly accepted untracked gift using `add` then `record_acquisition`; the giver does not create another copy through exchange or parent inventory editing. New-item outgoing gifts fail at both the tool schema and world boundary (`untracked_gift_recipient_add_then_record_acquisition`). Ordinary agents may still supply an untracked `item` for a `loan`; resident lenders use existing stock. For an existing item, omitted quantity transfers the whole lot; a smaller quantity splits a lot and preserves its original provenance.

Gifts transfer ownership and custody. Loans transfer custody while retaining the lender as owner. Borrowed property cannot be given away, reloaned, consumed, or crafted. Only the borrower may return it, including an ordinary agent without resident inventory. Return quantity defaults to all outstanding stock; partial returns update the original loan.

`receive_operator` sets the sender to the operator and receiver to the caller. `kind` is `gift` or `loan`. It requires a nonblank `operatorStatement` of at most 4,000 units and trusted session/run attribution. Use it only for an operator statement actually supplied in the conversation. The server checks structure and attribution, but does not compare the statement with transcript text.

```json
{
  "operation": "loan",
  "operationKey": "fern-lantern-loan-001",
  "to": {"kind": "agent", "agentId": "rowan"},
  "itemId": "item_example",
  "quantity": 1,
  "why": "For the evening workshop."
}
```

Retain the returned loan entry's ID. Rowan can later call `return` with that `loanId`. Stock changes and registry entries persist together.

## menagerie_registry

`query` accepts the [shared page fields](#shared-page-fields), including optional `agentId`. It returns gifts, loans and returns involving the selected agent, or all shared exchanges when omitted. Sorting and date filtering use recording time (`createdAt`), including historical acquisition reports.

```json
{"operation":"query","agentId":"fern","limit":20}
```

This reads records; it neither sends messages nor creates transfers.

## menagerie_interaction

Shared reports of meaningful interactions. Any authorized agent can list records. Writes require trusted session/run attribution and actual membership of the recorded participant list.

| Operation | Required fields beyond `operation` | Optional fields | Result |
| --- | --- | --- | --- |
| `list` | None | Shared page fields including `agentId` | Page envelope |
| `record` | `operationKey`, `participants`, `what` | `when`, `exchangeIds`, `projectRefs`, `notes` | Write envelope with `entry` |
| `update` | `operationKey`, `interactionId`, at least one editable field | `what`, `when`, `exchangeIds`, `projectRefs`, `notes` | Write envelope with `entry` |

Participants are 1–50 unique parties and must include the caller. `what` is nonblank, at most 4,000. `exchangeIds` and `projectRefs` each allow up to 30 unique nonblank strings of at most 256. Referenced exchange IDs must exist. Notes may be empty, at most 4,000.

Any listed participant may update an entry; the original reporter need not make the edit. Participants cannot be replaced. Original authorship is retained, with revisions and last-editor metadata. Sorting and date filtering use supplied `when`, falling back to recording time.

```json
{
  "operation": "record",
  "operationKey": "fern-workshop-interaction-001",
  "participants": [
    {"kind":"agent","agentId":"fern"},
    {"kind":"agent","agentId":"rowan"}
  ],
  "what": "We repaired the lantern together."
}
```

This is an attributed report, not independent proof, participant approval, or an A2A send. Dialogue and expressive actions intended for another agent must be sent through the host's A2A channel. A final reply in the operator chat is not automatically delivered to that agent.

## menagerie_dream

Resident-only explicit reflections for the operator's Menagerie Archive.

| Operation | Required fields beyond `operation` | Optional fields | Result |
| --- | --- | --- | --- |
| `read` | None | `date`, `limit`, `cursor` | Page envelope for the caller's reflections |
| `write` | `operationKey`, `text` | `title` | Write envelope with `entry` |

Text is nonblank and at most 20,000 units. Title may be empty and is limited to 200. A write appends a reflection. There is no update/delete operation and no model call or scheduler trigger inside this tool.

```json
{
  "operation": "write",
  "operationKey": "fern-reflection-2026-11-05",
  "title": "Workshop day",
  "text": "I liked having a shared project today. I want to keep learning how the lantern works."
}
```

Only write details supported by the resident's actual experience or supplied evidence. Scheduling a Dream or producing a prose answer does not save this record. See [Light Dreams](dreams.md).

## Failures and safe retries

Validation errors, missing records, scope errors and conflicts fail without partially applying the intended world mutation. Examples include `resident_required`, `resident_profile_forbidden`, `borrowed_property`, `insufficient_quantity`, `participant_required`, and `operation_key_conflict`.

After an uncertain save, retry the same key and input instead of creating a second action. If ownership has changed, profile access is checked again before any replay. Persistent settings use one serialized world store per writable mod host; they do not provide cross-host compare-and-swap. See [Troubleshooting](troubleshooting.md) and [Development](development.md).

## menagerie_visit_log

Residents can use `visitors` (optional `limit` and `cursor`, no `agentId`) to see visits to themselves. Results use the same paged envelope as `list`; each entry gives an `id`, `visitor`, and `visitedOn` date. Agent dates are the UTC day of recording; operator dates are supplied when the note is written. Operator entries also include the note left for the resident; other agents’ summaries, unfinished threads and session details stay private.

`list` and `record` operate on an agent-owned visitor journal, not the resident's shared interaction records. `list` accepts optional resident `agentId`, `limit` (1–200) and `cursor`; it always returns only the caller's own entries. `record` requires resident `agentId`, stable `operationKey` and a compact `summary`; `unfinished` is optional. `summary` is nonblank and at most 4,000 UTF-16 code units; `unfinished` may be empty and is limited to 2,000. Target `agentId` is at most 96. `record` returns the write envelope with `entry`; `list` returns `{ok:true,entries,hasMore,nextCursor}` (default limit 50, newest recording time first). Date, search, timezone and visitor-identity filters are not agent-tool fields. There are no journal update/delete operations. The caller must differ from the target resident and have trusted session/run attribution. Visitor identity and session/run source are trusted runtime values, not input fields. Record after actual contact, not invitations, failed attempts or individual replies; reuse the exact key/input on retry. No automatic model extraction, context injection or Brains writes. The operator's Visit Log tab reads the same entries, including visitor attribution.
