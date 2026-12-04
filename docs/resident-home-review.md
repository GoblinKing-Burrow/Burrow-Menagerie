# Resident home experiment

Scope: top-level Menagerie control only. No Settings, Archive, server, API,
storage, release or deployment changes. Based on main 52efd10855b3aabb068edea588394f177962fe11.

## Interaction

- Square resident avatars in one horizontal, non-wrapping strip. Native touch
  overflow, previous/more arrows, pressed selection and names on hover/focus or
  selection. Native button Enter/Space plus Left/Right/Home/End navigation.
- The first resident opens automatically. Loading and request failures have
  explicit status/retry. Late results/errors cannot replace a newer selection.
- Notebook and Inventory have independent selected records. Long lists and long
  record bodies scroll inside the workspace. Narrow screens put the bounded list
  above the detail rather than squeezing both into thin columns.
- The existing record renderers retain narrative, ownership, quantity, provenance,
  annotations and details. No records are summarized or modified.
- Notebook editor is explicitly a local-only preview. No save/persistence path.
  Draft title/text is retained only for this mount and isolated by resident/entry.
  Hatchet can connect a real backend contract later. The preview has no write API.

## Verification

- `npm run build`: passed (repository syntax checks).
- `npm test`: 130 passed, 3 skipped, zero failures. Includes ten new control tests:
  20-resident keyboard/click selection; scroll arrow state; latest response wins;
  stale failures; unmount; collection selection; editor isolation/no mutations;
  list/detail errors and retries. Existing tests updated for the new selector.
- Full native integration tests were skipped by their existing prerequisites:
  the current sibling Burrow-Backend checkout/dependencies are absent. The native
  host harness also requires sibling Burrow-UI and an isolated Postgres runtime.
- Browser visual/touch verification is **not complete**. Cloud Chromium launch
  failed at process singleton socket creation (`Operation not permitted`), also
  after the permitted execution escalation. The supplied cloud browser could not
  reach the fixture HTTP server (`ERR_CONNECTION_REFUSED`). A portable data URL
  was rejected by browser URL policy. No screenshot or visual-pass claim is made.

## Review fixture

Run `python -m http.server 8776` from the repo, then open
`http://localhost:8776/review/` in a normal browser. This uses the actual control
module and sample-only data (20 residents, 12 notes, 18 inventory items), with a
minimal dark shell. It is not a substitute for full native-host verification.

Before acceptance, inspect in current Burrow at desktop and narrow sizes: avatar
images and long names, scroll arrows, keyboard/touch, very long notes, details,
empty/error states, and local-only editor. Check that outer host scroll remains
comfortable and theme variables inherit correctly. Do not merge/deploy until the
user has reviewed this experimental layout.

## Review follow-up

[Owner review on the original head 8ecef2e](https://github.com/NightShaman/Burrow-Menagerie/pull/6#pullrequestreview-5764225862)
reports successful full-host desktop/phone visual checks, 15 native integration
checks with zero skips, 14 mod-host tests and full UI typecheck/build. Those results
supersede the initial missing-host coverage for that original commit, not a fresh
visual verification of this follow-up.

This follow-up constrains name labels to their square avatar's width, preventing
centered text from extending beyond either rail edge. Full names remain available
through the button title, accessible name and selected resident heading. Returning
from editor preview now focuses the record reader without moving outer scroll.
Also removed the extra EOF blank line identified in review.

Follow-up validation: build passed; 132 tests passed, 3 native integration tests
skipped in this cloud workspace; diff whitespace check clean. Added assertions for
first/last names, a 24-resident overflow rail, Home/End navigation and repeated
editor/back focus restoration with draft retention and GET-only requests. Computed
CSS assertions do not claim pixel or touch verification. Fresh browser screenshots
and native-host reruns of these fixes remain pending because the cloud limitations
above remain. No deployment or live-data changes.

## Use the native page card

The owner requested the resident row and collections directly in Burrow's existing
main card. This follow-up is based on main 363d631 (release 2026.11.04.6), after PR #6.
The screenshot and current host source were inspected before editing:
`ModPanelHost.tsx` supplies plain mount divs within `.page-view.mod-panel-page`;
Burrow's workspace owns the outer border/background and `.page-view` owns padding.
The mod's use of `.setting-section` added an unnecessary settings card.

The home now drops that settings-card class, fills the available content width,
and has no centered 1440px cap, outer padding, border, radius or background. The
collection workspace also loses its perimeter card styling. The meaningful
list/reader divider, bounded scrolling, responsive stacked narrow layout, avatars,
selection, error/retry, provenance and local-only editor are unchanged. The sample
fixture now supplies one host-like main card and 24 residents.

Checks: repository build passed; 133 tests passed, 3 native-host checks skipped in
this cloud workspace. Tests include no nested settings card, full-width/no-margin
root, transparent borderless surfaces, retained scrolling/narrow rules, plus all
24-resident navigation/focus and disconnected editor regression tests. Independent
source review is separate from visual verification. Widescreen, normal desktop
and narrow screenshot checks of this new layout are not claimed: the previously
reported cloud browser/socket limitations remain, and no user computer was used.

## Compact record details

The Details disclosure now presents the existing semantic definition list as
aligned label/value rows with subtle row separators, rather than a vertical stack
of labels above values. Desktop uses an 8rem label column; narrow screens use
5.5rem and give remaining space to the value. Values wrap long unbroken source
identifiers and preserve newlines. Nothing is truncated or omitted; repeated
annotations remain separate rows. The styles are scoped to this home reader, so
Settings and Archive renderers are unaffected. The sample inventory fixture now
includes a long provenance value and repeated annotations.

Checks include exact full inventory fields, source text and repeated annotation
values, notebook metadata, grid constraints, narrow-screen CSS and GET-only
behavior. Real-browser narrow/wide screenshot verification remains subject to the
cloud limitation above; these are DOM/CSS tests, not pixel tests.
