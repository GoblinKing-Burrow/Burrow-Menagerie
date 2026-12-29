# Troubleshooting Menagerie

Start with the message shown in Burrow and the mod's status in **Settings → Mods → Installed mods**. Installing, enabling, and updating are separate actions.

## Menagerie is missing from the catalog

Check the Git source URL and its discovery status under **Mod sources**, then use **Refresh sources**. A source needs a discoverable version-tagged package with `burrow.mod.json`; documentation availability does not itself mean a package has been published.

Follow the [installation guide](getting-started.md#install-and-enable). Do not substitute an unrelated repository or remove existing mod state to force discovery.

## Activation reports an unavailable native contract

`menagerie_native_contract_unavailable` means the Core build lacks required mod-owned lifecycle or context support. Menagerie needs owned identity operations, per-resident context and shared mod context; it does not fall back to creating ordinary engineering agents.

Use compatible Core and UI builds. Updating only Menagerie cannot add host APIs. This release declares Core **2026.12.12 or later**; update Core first. The regular Mod room inventory and group prompt scheduling are needed for automatic visits.

`menagerie_visits_contract_unavailable` means run-feed, activity or legacy receipt read APIs are missing. These are activation requirements even when Autonomous visits is off. Use a matching Core build rather than bypassing activation checks.

## An autonomous visit does not happen

Check that **Autonomous visits** is saved as enabled, the owner is enabled, and the resident has that owner and A2A enabled. Check the owner's cumulative completed work, including Group Chat, A2A, scheduled work and workflow continuations. A draw resets the total even if it loses. Time between runs, resident contact and Mod-submitted external turns do not count. Recent owner/resident Group Chat or A2A, active work and the pending-reservation limit can prevent dispatch. A busy group waits for a later wake; an initialized feed or pending reservation no longer loses an opportunity merely because 30 minutes elapsed. Saving the setting is not a Run now action.

Authenticated `GET /social-visits/decisions` shows the last 200 gate/coin decisions with the exact configuration and draw, plus pending defer/block and settlement reasons. For `accumulating_work`, compare `accumulatedWorkMs` to the saved minimum in minutes × 60,000. `short_run` is the old single-run rule. Check `coin_lost`, `resident_contact`, `recent_interaction`, `participant_busy` or dispatch uncertainty rather than inferring from an empty pending list. `historyStartCursor` marks diagnostic introduction/initial seeding, not the rolling retention boundary. Reasons for already-processed events before that seed were never saved; older entries evicted from the 200-decision ring are also discarded and unavailable through this endpoint. The cursor does not recover either history. Pending work is retained independently, so an absent decision does not imply absent pending work. Do not reset the cursor to replay missing diagnostics.

After an uncertain room trigger, Menagerie reads the receipt before retrying that same one-shot occurrence (three attempts total); the reservation then stays for investigation. Disabling prevents new opportunities but does not cancel already accepted or uncertain work. Preserve settings and receipts. Inspect public error codes such as `dispatch_uncertain`, `uncertain_owner_changed` or `reconcile_failed` without exposing conversation content.

## An inventory edit is rejected

An item changed since opening it: keep any draft you need, cancel, reload and reopen before reconciling your change. Do not replace the concurrency token merely to force an overwrite. A borrowed lot's quantity is fixed by its loan/return records. Other valid metadata can be edited. Failed saves keep the local draft; retry unchanged input with its existing operation key after an uncertain result.

A borrowed item cannot be deleted while its loan is active; use the normal return process. Delete removes a current holding, not its provenance or historical gift record. If a delete acknowledgement was lost, retry the identical original operation key and update token, then read current inventory. Do not create a fresh operation or change the token to force removal. If the Delete button is absent, check the installed Menagerie version and normal update availability.

## The resident is not where I expected

Check **Show in Agents** in the resident's **Details** and save if you changed it. On places the same resident in Agents; off places it in Menagerie. If needed, enable the Menagerie rail panel under **Settings → Appearance → Rail Panels**.

Resident profiles are edited in **Settings → Menagerie**, or through **Edit in Menagerie** from chat. They are not normal Settings → Agents profiles. There is no separate resident chat composer or Show in Chat switch.

## Provider or model selection fails

Choose an available provider/model pair configured in Burrow. An unavailable saved model is shown explicitly rather than silently replaced. Existing conversation model and tuning changes belong in the native chat bar; the Settings model picker is for initial creation, and Dreams has its own selection.

If enabling a Dream schedule fails because its model is unavailable, select an available pair or **Use resident model**, then save. An existing schedule can still be paused without replacing its previously saved unavailable model.

## Creating a resident failed or timed out

Keep the original Resident ID and intended values when retrying an uncertain creation. Menagerie records creation intent to recover the same request without adopting an unrelated identity. Changing the creation input under the same ID can cause a conflict.

For a definite ID collision, choose a genuinely unused ID. Menagerie does not migrate or adopt an existing ordinary agent. Do not delete state or an existing identity as a retry mechanism. Integrators should follow the retry details in the [API reference](api.md).

## Settings changes disappeared or did not save

Details, Profile documents and Dreams have separate save actions. **Run Dream now** does not save pending Dream configuration. Image changes are part of Details. Choose **Save changes** to apply them or **Discard** to restore the saved previews.

On a failed form save, keep the draft and retry. If saving succeeded but refresh failed, reopen or refresh the resident to inspect the stored result. Unsaved browser drafts are not a durable backup.

If owners cannot load, use **Retry loading owners**. The saved owner is preserved; other Details edits do not require silently clearing it.

## An image cannot load or upload

- Reference photos must be PNG, JPEG or WebP and no larger than 20 MiB. Use the original file, not a pasted webpage URL.
- Use **Retry loading reference photo** after an initial load failure. Replacement and removal stay locked until the current state is known.
- If **Paste** cannot read the clipboard, focus the reference-photo area and press **Ctrl+V** or **⌘V**.
- “Update Burrow to change resident avatars” means the host lacks the avatar optimization helper.
- `reference_images_unavailable` means Core's canonical reference-image delegates are unavailable. There is no alternate portrait store fallback.

Avatar and reference photo are separate; uploading one does not set the other.

## Notes or Archive records do not load

Use **Retry loading resident** on the home page. During a resident switch, the previous space may remain visible but inactive until the new one loads; it is not an editable copy of the newly selected resident.

In Archive, **Retry** retries a failed page and preserves previously loaded rows. **Retry participant list** addresses the separate participant catalog. Check category, date, timezone, participant and search before concluding a record is missing. See [Archive](archive.md).

If a note save fails, the draft remains for retry while the page is mounted. Save or copy important unsaved text before leaving or reloading.

## A Dream ran but Archive is empty

“Dream queued” confirms an asynchronous scheduler receipt, not completion. Even a completed run creates an Archive reflection only when the resident explicitly writes one. **Run Dream now** does not enable recurring Dreams.

Review the saved configuration and the native run outcome. [Dreams](dreams.md) explains the prior-day evidence, schedule and reflection behavior.

## Back up before maintenance

Menagerie records and creation intents live in mod settings; native identities, sessions, model selection, canonical images and scheduler data are managed by Core. Back up the related stores together. Deleting mod state is not a supported migration or re-adoption procedure.

For technical diagnostics and verification boundaries, see [Development](development.md). Report the installed Core, UI and Menagerie versions, the relevant action, and the public error code. Remove credentials and private resident content before sharing logs or records.

[Menagerie overview](index.md)

## Visit Log is empty or unavailable

A visit invitation or successful native turn does not create a journal entry. The operator can leave a dated entry directly in the resident’s Visit Log. For agent visits the visitor must explicitly record a factual recap after contact using `menagerie_visit_log`; historical visits are not reconstructed. Agent list calls expose only that caller's entries, whereas the operator's resident Visit Log includes all visitors. Use Retry for a failed page without assuming an empty list proves no visits. The journal is not preloaded into context or stored in Brains.

## Parent inventory permission or gift recording fails

Confirm the current saved owner, target resident `agentId`, and current item update token. Reassignment revokes the old parent's authority even when retrying an earlier operation. It does not grant notebook access or exchange impersonation. A `gift_already_recorded` conflict means the item already has gift provenance: inspect the existing record rather than creating a replacement copy. Outgoing gifts require tracked `itemId` for every caller; the accepting resident records a new untracked gift with add then record_acquisition.

If two records truly represent one gift, only the authenticated operator can use [duplicate reconciliation](api.md#reconcile-an-explicitly-confirmed-duplicate-gift). Read both tokens and confirm the pair; do not guess from names. Changed, split, consumed, borrowed or previously reconciled holdings are intentionally rejected. Preserve state and receipts instead of repeatedly deleting or re-adding items.

## Visits create many sessions, or an older session is reused

Existing private visit histories remain in the session list. New invitations and final answers go directly to **Menagerie - <Agent>**. A private setup prompt can still run on assignment changes. Already accepted private turns can finish; an ambiguous legacy attempt without a receipt stays blocked (`legacy_dispatch_uncertain`) rather than risking another visit. Do not clear pending state to force delivery.

For `room_unavailable`, `room_members_missing` or `room_ambiguous`, check the assignment room title and canonical membership. Resolve duplicates rather than creating another room. `room_dispatch_unavailable` indicates missing host capabilities. A disabled Menagerie visit job is expected: it is manually triggered by the Mod, not a timer. `scheduled_job_owner_inactive` during activation defers dispatch until a later completion notification. No private fallback is used.
