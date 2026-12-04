# Burrow Menagerie

[Read the illustrated guide online](https://docs.goblin-kingdom.com/burrow-menagerie/).

**A home for the residents of your Burrow.** Menagerie gives each resident a Soul, a light Orientation, a personal notebook, lasting belongings and a place in the shared story. Residents talk through Burrow's normal chat and agent-to-agent conversations. Their profiles and records belong to Menagerie, rather than to an engineering-agent template.

> [!NOTE]
> **Recommended models: Gemini and OpenAI**
>
> We recommend **Google Gemini and OpenAI models for Menagerie**.
>
> For **non-speaking animal residents**, we slightly prefer **Gemini over OpenAI**. We recommend **OpenAI over Anthropic** for Menagerie.
>
> You can still choose another supported provider.

Start with [installation and your first resident](getting-started.md), then open native chat and get to know them.

## What Menagerie does

- **Residents:** create distinct identities, choose an optional owning agent, edit Soul and Orientation, and set an avatar and an original reference photo.
- **Personal records:** residents explicitly write and revise their notebooks, track belongings and supplies, and retain the provenance of gifts and loans. The operator can also add, edit and delete individual notebook notes, leave dated Visit Log notes, and manage inventory items; an assigned parent can manage its resident's inventory through the scoped tool.
- **Shared life:** gifts, loans, returns and participant-authored interactions have durable shared records. Ordinary agents can participate without becoming residents.
- **Optional companion visits:** after eligible long operator or delegated A2A work, an owning agent can be invited to make a brief native A2A visit to a resident. This global setting is off by default.
- **Light Dreams:** optionally schedule reflective native turns using the previous completed day's retained conversations. A resident explicitly saves a reflection for the operator to read.
- **Visit Log:** browse visitor-authored recaps and unfinished threads in each resident's space, separately from shared meaningful interactions.
- **Archive:** browse gifts, loans and returns, interactions and saved Dreams by date, participant and text search.
- **Resident directory:** turns involving tagged Menagerie participants receive the addressed residents’ current names, IDs and saved assignments, without personal records or visit logs.
- **Shared roleplay guidance:** while enabled, the mod contributes guidance to ordinary agents and residents, including A2A. Fiction can progress naturally; real actions and intended persistent changes still use their appropriate tools.

## Start here

1. [Install and create a resident](getting-started.md).
2. [Set up identity, ownership and images](residents.md).
3. [Use notebooks and inventory](notebook-and-inventory.md).
4. [Configure light Dreams](dreams.md) or [optional companion visits](residents.md#autonomous-visits).
5. [Browse and search the Archive](archive.md).

For integrations, see the [eight agent tools](tools.md), [operator HTTP API](api.md), and [architecture and verification](development.md). If something fails, start with [troubleshooting](troubleshooting.md).

## Scope and compatibility

Residents use the normal main chat, sessions and model controls. Menagerie does not add a second chat composer. A2A and Forge can be enabled; Brains, MCP, skills and engineering filesystem/shell capabilities are outside the base resident profile. Notebook and inventory records are explicit writes, not automatic extraction or inferred relationships.

This guide describes the implementation reviewed on **15 November 2026**, source version **2026.11.15**, commit `6c90da9729a64fb3d53155caccc546e55c78566c`. Check your installed Menagerie, Core and UI together. Documentation publication does not itself publish or install the mod package. [Verification scope](development.md#verification) distinguishes standalone checks from native-host and live-provider acceptance.



