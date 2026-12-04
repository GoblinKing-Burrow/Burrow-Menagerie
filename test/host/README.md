# Menagerie actual Settings host regression

This regression belongs in a Burrow-UI checkout because it imports the actual
ModSettingsHost, confirmation/unsaved providers, and shared production styles.
It is not a mock host and does not copy native CSS into the mod. Only API data is
synthetic; no live settings, native identities or model calls are used.

From a coordinated Burrow-UI checkout, substituting the Menagerie source path:

```sh
cp ../Burrow-Menagerie/test/host/ModSettingsHost.menagerie.test.tsx src/features/settings/
mkdir -p scripts/menagerie-settings-fixture
cp ../Burrow-Menagerie/ui/*.js scripts/menagerie-settings-fixture/
npx vitest run src/features/settings/ModSettingsHost.menagerie.test.tsx
```

Validated with the coordinated Burrow-UI imperative `document` layout change
based on `38c8b421ca4ee43e41f3cdcb489a4c1dea864a46`. The test uses the actual
extension-only wrapper classes that exposed earlier card/action regressions.

Coverage includes real host section navigation, normalized flat sections and
action rows, native document selector/editor placement, actual Stay/failed
Save/Discard, Dream inheritance and independent Run now. The textarea regression
checks SOUL.md, ORIENTATION.md and Reflection prompt background, foreground,
padding, border and default-theme contrast >= 4.5:1. It also checks DOM focus
and the real shared focus-visible rule without claiming keyboard pixel QA.

JSDOM cannot resolve custom properties in shorthand declarations, so the harness
resolves actual hexadecimal default-theme tokens from the imported base CSS
before injecting it. Selectors, rule order and layout declarations stay unchanged.
Computed-style checks are not browser screenshot acceptance. Rerun real browser
pixels/focus with Statistics open/closed on the final candidate head.
