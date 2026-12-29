# Menagerie Settings layout

Native Agents keeps Global and the agent choices in a shared selector. SettingsPage switches the section rail between global and agent sections. The Mod host exposes a fixed section list and an optional entity selector. Its imperative API has no way to change the section rail when the entity selection changes.

Menagerie keeps Details, Profile documents, Dreams and Autonomous visits in the fixed rail. Autonomous visits is the global category and loads only the visit configuration. The resident categories use a scrollable vertical inventory modeled on Connections → Models, with Add resident in the inventory header. The current resident is marked and brought into view when returning to a resident category.

Details and Dreams place the inventory beside the form when the workspace has room. Details retains the native compact avatar and reference photo rows. Profile documents keeps the resident inventory and the SOUL.md and ORIENTATION.md choices in the configuration pane. The host's document layout gives the Markdown editor its own pane and stacks the panes in narrow workspaces.

The host's unsaved-change guard covers resident, document and category navigation. Details, documents, Dreams and autonomous visits retain their own Save and Discard scopes. Image changes are staged with Details. Run Dream now remains an independent action.
