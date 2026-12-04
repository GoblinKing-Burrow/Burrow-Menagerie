# Native Agents structure used by Menagerie

This correction follows the actual current Burrow-UI components, not a screenshot approximation.

- `SettingsPage` places the native agent selector above the section sidebar and content workspace. The coordinated host change exposes that same row to extensions.
- Native `AgentToolbar` and the extension host use the same extracted `SettingsEntitySelector`. Menagerie supplies residents and guarded selection callbacks through `ctx.setEntitySelector`. The selector retains the native horizontal buttons and overflow arrows; there is no dropdown or side inventory.
- `AgentSettings` renders `AgentDetails` in the primary pane and optional minion settings in overflow. Menagerie uses the host's native `form` layout to keep its primary pane in the left half. It has no minion settings, so its right pane remains blank.
- `AgentDetails` starts with `operator-profile agent-profile` containing `agent-avatar-preview` and `operator-profile-details`, with an `avatar-file-control`. Menagerie uses that hierarchy and the same native classes.
- `AgentReferencePhoto` uses a second compact profile row with `agent-reference-preview`, `reference-photo-file-control`, readonly filename, Replace/Upload and Paste controls. Menagerie uses the same structure for its original reference image. It does not render a large image section below the form or in the right pane.
- The displayed name uses native `operator-profile-actions agent-profile-actions`; Menagerie-only A2A, Forge and Show in Agents controls remain grouped with explicit spacing below it.
- Profile documents retains the native document selector/editor layout. Resident selection remains in the shared header on every section, rather than becoming a document-section dropdown.
- Menu section changes and resident selection continue through the host unsaved-change guard. Details, documents, Dreams and immediate image actions retain separate save scopes.

Menagerie retains its explicit Save/Discard contract rather than adopting native AgentDetails' immediate field autosave. No new capability, minion option, engineering document, or backend route is introduced.

## Validation boundaries

Node/DOM tests check the shared header contract with 30 residents, compact native markup, blank right pane content, save isolation, dirty-navigation cancellation and async loading recovery. Coordinated Burrow-UI tests exercise the actual host/selector and native styles. DOM/CSS assertions are not browser pixel acceptance. A browser launch failure must be disclosed rather than treating these checks as screenshots.
