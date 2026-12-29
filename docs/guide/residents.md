# Resident profiles

Manage residents in **Settings → Menagerie**. The resident selector stays above the section menu. Each resident has **Details**, **Profile documents**, and **Dreams** sections.

## Details

**Displayed name** is the name shown in the interface. The stable **Resident ID** is chosen at creation and is not an editable name field afterward. IDs allow up to 96 characters; displayed names allow up to 64.

Creation requires an available **Provider** and **Model**. To change an existing resident's conversation model or tuning, use the normal chat controls. Dream model selection is separate.

### Capabilities and placement

- **A2A** allows the resident's agent-to-agent capability. It starts on.
- **Forge** allows the resident's Forge capability. It starts on; it does not generate an image merely because you enable it or save a profile.
- **Show in Agents** places the resident in the native Agents panel instead of the separate Menagerie panel. It starts off. Moving between panels retains the same identity, sessions and model selection.

There is no **Show in Chat** switch. Enabled residents use native main chat regardless of their panel placement. Resident profiles remain in Menagerie, not the ordinary **Settings → Agents** editor.

Menagerie residents do not gain ordinary engineering tools, filesystem access, Brains, MCP tools or skills through these controls. See [Tools and permissions](tools.md) for the resident tool surface.

### Optional owner

Choose an enabled nonresident agent in **Owner**, or choose **Independent resident** to leave the resident unassigned. Save with **Save changes**; selecting an owner does not immediately assign it.

The operator and the saved owning agent may edit the resident's Soul and Orientation. An independent resident has no agent editor, including itself. Owning-agent profile edits cannot rename the resident, change capabilities, assign another owner or edit its notebook through the profile tool.

The saved parent can also use [inventory tools](tools.md#menagerie_inventory) with the resident's `agentId`, including conflict-guarded edits/removal. It does not gain notebook access or the ability to send exchanges as the resident. Reassignment removes this inventory authority on the next admission, including a retry.

A saved owner that becomes disabled or unavailable stays recorded until you change or remove it. If the directory fails, the current owner is preserved and **Retry loading owners** reloads the choices without discarding other Details edits.

## Delete a resident

In **Details**, only the operator can select **Delete resident**. Confirm the displayed name and ID before proceeding. Deletion is permanent and retires the ID; it removes the resident’s own chats, portrait, schedules and personal records, but preserves shared history and other agents’ records. Return outstanding loans and wait for active or queued work first. This needs compatible Burrow Core; see [deletion scope and recovery](api.md#permanently-delete-a-resident).

## Current assignments in agent context

In Development 2026.11.28, the factual directory is supplied on ordinary native turns and lists all saved names, IDs, and assigned agent names/IDs or **Independent**. Earlier addressed-only builds omit it on unrelated turns. Roleplay and outgoing visit guidance remain participant-scoped. The directory includes no biography, notebook, inventory, interaction history or visit logs.

## Soul and Orientation

In **Profile documents**, choose **SOUL.md** or **ORIENTATION.md**:

- **Soul** holds the resident's identity and voice.
- **Orientation** provides light context and guidance from the operator or owner.

Both documents start empty and can remain empty. Each allows up to 100,000 characters. These are resident documents, not ordinary engineering Rules or workspace files.

Click **Save changes** to save the document form. Switching document tabs does not save automatically. This save scope contains both documents and does not save Details or Dream configuration.

Saved documents and the current notebook and inventory enter subsequent native resident turns. Saving a profile does not rewrite old messages.

## Avatar and original reference photo

These serve different purposes:

- The **avatar** is the compact display image used in resident cards and selectors. **Change** selects an image; you can also paste into its image control. Burrow optimizes it. **Remove image** clears it.
- The **Reference photo** keeps the original PNG, JPEG or WebP image in Core's canonical agent reference store. Use **Upload** or **Replace**, **Paste**, or **Remove reference photo**. The maximum original file size is 20 MiB.

Save a new resident before adding either image. Uploads, replacements and removals are previews until you choose **Save changes** in Details. **Discard** restores the saved images and fields. Changing one image does not replace the other.

If the Paste button cannot access your clipboard, focus the reference-photo area and press **Ctrl+V** or **⌘V**. If an existing photo cannot load, use **Retry loading reference photo**; mutation controls stay locked until the load succeeds.

## Save deliberately

Details, Profile documents, Dreams and Autonomous visits each have their own **Save changes** and **Discard** buttons. The host handles navigation away from dirty Settings forms; choose whether to save, discard or stay when prompted.

A failed save retains unsaved changes for retry. Details fields, avatar and reference photo save in separate requests. If only some succeed, retry or discard applies only to the remaining changes. If the interface reports that saving succeeded but refreshing failed, the change may already be stored: refresh or reopen the resident before treating it as unsaved. Do not expect unsaved drafts to survive a page reload.

Next: [Notebook and inventory](notebook-and-inventory.md) · [Dreams](dreams.md) · [Troubleshooting](troubleshooting.md)

## Autonomous visits

Open **Settings → Menagerie → Autonomous visits** to configure optional companion visits. This is a global setting, not a per-resident editor. It is **off by default**. The defaults are a **20-minute** minimum work duration, **25%** chance and **240-minute** time between visits. Change the fields, then choose **Save changes**; edits do not autosave or immediately dispatch a visit. **Discard** restores saved values, and failed saves retain the draft.

The minimum adds up across successful work runs **per goblin**, even across sessions and reloads. For example, six minutes of scheduled work, five of Group Chat, four of A2A and five of workflow follow-through reach a 20-minute minimum. Direct and queued chats, Task Board runs and workflow events count too. Menagerie adds the duration Core reports for each run, not the gap between runs. It does not read messages to classify work. Failed or cancelled runs, Mod-submitted external turns and exchanges with residents do not count.

An enabled owner needs an enabled assigned resident with A2A enabled. Work during cooldown or a pending invitation still counts. Once the minimum is met and a resident is eligible, the next qualifying completion (including the one that reaches the minimum) gets one chance to invite all eligible residents together. The total resets on that draw, win or lose; a long run cannot bank multiple draws. With a zero minimum the chance applies to every otherwise eligible completion. Disabling clears partial work. An upgrade does not replay old completions.

The owner and all invited residents must be idle before dispatch. A pending opportunity can wait until a later completion notification or mod startup; elapsed time alone no longer discards it. Catch-up on an initialized feed also accepts older eligible completions. First-ever activation still skips retained historical completions. Newer contact or a changed relationship removes the affected resident from an unsubmitted invitation. An empty invitation or disabling visits retires the opportunity. A completed Group Chat or A2A exchange between owner and resident, in either direction, starts the pair's cooldown; completion of the prompted visit turn alone is not proof that an exchange happened.

The owner receives a visible scheduler invitation in the existing **Menagerie - <Agent>** room and uses one targeted room send for the eligible companions. Its final answer appears in the same room, possibly before the individual replies. The invitation and replies do not count as work. Old private histories are preserved, not continued, merged or deleted. A separate private assignment setup prompt may create or extend the room; it is not a visit. If the Mod can't identify the room or an assigned member is missing, dispatch waits instead of falling back to a private session.

The [Public Menagerie companion skill](https://github.com/GoblinKing-Burrow/Burrow-Skills/blob/main/burrow-menagerie/SKILL.md) supplies a usage reference when loaded. Its declared source and the mod’s visit prompt are separate. The visit prompt and journal tool guidance direct visitors to read their recent visitor journal first and record one factual recap after actual contact, for automatic and operator-requested/manual visits. Retries reuse the same operation key and input. Activities are optional; visitor and resident shape the encounter together. Visit guidance keeps dialogue naturally in character and routine journal/inventory bookkeeping out of the conversation without skipping the required writes. Operational boundaries are explained when they materially affect the interaction; this does not hide errors or override an operator request to discuss records. No gift or shared interaction record is required. Established accepted lasting gifts still call for same-turn recording with the appropriate world-state tools and supplied provenance. If the journal tool is unavailable, the agent can converse without claiming a record was saved. Residents retain their normal capability restrictions.

Disabling visits removes opportunities not yet submitted. It does not cancel an accepted turn or discard an uncertain submission receipt. After an ambiguous response, Menagerie checks the receipt and may retry the same one-shot occurrence (three attempts total), then retains the reservation for investigation rather than risking a duplicate. Do not clear mod state to retry. See [troubleshooting](troubleshooting.md#an-autonomous-visit-does-not-happen).

For read-only decision history, use the [visit diagnostics endpoint](api.md#autonomous-visits). It retains the last 200 decisions and independent pending reasons; it is not a new Settings panel or a replay control.

Current Core must provide the run-completion feed, activity inspection, group inventory, group prompt scheduling, and separate assignment setup and legacy receipt APIs. Updating the mod alone cannot add these host capabilities. See [compatibility](development.md#compatibility-contracts).




When the current outgoing recipient set includes an addressed Menagerie resident, the sender also receives the small `menagerie-visit` context record. It encourages natural interaction while leaving the resident free to decline. It does not impose an exchange count, replace identity, grant tools, or attach Menagerie guidance to unrelated operator turns. This is selected from trusted routing metadata, not message-text matching.
