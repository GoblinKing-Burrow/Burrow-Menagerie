# Get started with Menagerie

Menagerie adds residents with their own identity, notebook, belongings and optional daily reflections to Burrow. Residents talk through Burrow's normal chat; their profiles are managed in Menagerie settings.

## Before you install

Use a Burrow build that supports mod-owned native identities, per-resident context and shared mod context. Menagerie also uses Core's canonical reference-image storage, model catalog and scheduler. Its Settings layout, resident selector and avatar editing depend on matching UI support. Updating Menagerie alone cannot add missing Core or UI features.

Have at least one available provider and model configured in Burrow. You will choose them when creating your first resident. Menagerie does not include a model service.

> [!NOTE]
> **Recommended models: Gemini and OpenAI**
>
> We recommend **Google Gemini and OpenAI models for Menagerie**.
>
> For **non-speaking animal residents**, we slightly prefer **Gemini over OpenAI**. We recommend **OpenAI over Anthropic** for Menagerie.
>
> You can still choose another supported provider.

## Install and enable

Follow Burrow's [Install and enable a mod](https://docs.goblin-kingdom.com/burrow/guide/tools-and-mods/#install-and-enable-a-mod) guide, using Menagerie's published Git release source when available:

1. Open **Settings → Mods → Mod sources** and add the published repository URL.
2. Click **Refresh sources**. The source must contain a discoverable version-tagged release with a `burrow.mod.json` manifest.
3. In **Installed mods**, select Menagerie and click **Install**.
4. Check its status, then click **Enable**. Installing does not enable it.

Package availability is separate from these instructions. If Menagerie does not appear, check the source URL, release availability and source status rather than substituting an unrelated repository. Follow any **Restart required** notice from Burrow.

## Create your first resident

1. Open **Settings → Menagerie**, choose **Add resident**, and use **Details**.
2. Enter a stable **Resident ID** and a **Displayed name**. Use a short ID such as `moss`; IDs allow letters, numbers, dots, underscores and hyphens, but not `.` or `..` alone. The ID cannot be renamed later in this form.
3. Choose a **Provider** and **Model**.
4. Leave **Owner** as **Independent resident**, or choose an available agent. Ownership grants that agent permission to edit the resident's Soul and Orientation; it does not transfer operator control.
5. Review **A2A**, **Forge**, and **Show in Agents**, then click **Add resident**.
6. Open **Profile documents**. Write the resident's **SOUL.md** and **ORIENTATION.md**, then click **Save profile documents**. Both start empty; creation does not invent a biography.

You can now add an avatar or reference photo in Details. Image changes save immediately, separately from the profile forms. See [Resident profiles](residents.md) for the exact save behavior.

## Start talking

Select the resident in Burrow's native **Menagerie** panel, or in **Agents** if you enabled **Show in Agents**. If needed, enable the Menagerie rail panel through **Settings → Appearance → Rail Panels**.

Use normal main chat to send messages. Existing connection, model, effort and temperature controls apply to the selected resident. There is no separate Menagerie composer. **Edit in Menagerie** opens the selected resident's settings from chat.

## Explore their world

- Read or edit notes and inspect belongings on the [resident home page](notebook-and-inventory.md).
- Browse shared exchanges, interactions and reflections in [Archive](archive.md).
- Set up optional [Dreams](dreams.md) after the resident is ready.
- If something does not load, see [Troubleshooting](troubleshooting.md).

[Menagerie overview](index.md)
