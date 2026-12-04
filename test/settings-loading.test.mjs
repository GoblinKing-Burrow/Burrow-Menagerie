import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { mountSettings } from "../ui/settings.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 15));
function fixture() {
  const dom = new JSDOM('<div id="primary"></div><div id="overflow"></div>');
  globalThis.document = dom.window.document;
  const primary = document.querySelector("#primary");
  const overflow = document.querySelector("#overflow");
  const residents = [
    {
      agentId: "first",
      name: "First",
      soul: "First soul",
      orientation: "First context",
    },
    {
      agentId: "second",
      name: "Second",
      soul: "Second soul",
      orientation: "Second context",
    },
  ];
  let resolveSecond, rejectSecond, draft;
  const calls = [];
  const surface = (node) => ({
    replaceChildren: (...children) => node.replaceChildren(...children),
    clear: () => node.replaceChildren(),
  });
  const cleanup = mountSettings({
    section: "profile-documents",
    selectedAgentId: "first",
    primary: surface(primary),
    overflow: surface(overflow),
    confirm: async () => true,
    navigate: (proceed) => proceed(),
    setDraft: (value) => {
      draft = value;
    },
    api: async (path, init) => {
      calls.push([path, init]);
      if (path === "/models") return { ok: true, models: [] };
      if (path === "/residents") return { ok: true, residents };
      if (path === "/residents/first")
        return { ok: true, resident: residents[0] };
      assert.equal(path, "/residents/second");
      return new Promise((resolve, reject) => {
        resolveSecond = resolve;
        rejectSecond = reject;
      });
    },
  });
  return {
    dom,
    primary,
    overflow,
    calls,
    cleanup,
    get draft() {
      return draft;
    },
    resolve: () => resolveSecond({ ok: true, resident: residents[1] }),
    reject: () => rejectSecond(new Error("Resident unavailable")),
    chooseSecond() {
      primary.querySelector('button[aria-label="Second"]').click();
    },
  };
}

for (const outcome of ["resolve", "reject"]) {
  test(`document editor retires immediately while resident switch is pending and ${outcome}s`, async () => {
    const h = fixture();
    try {
      await tick();
      const previousEditor = h.overflow.querySelector("textarea");
      const previousSave = h.draft.save;
      assert.equal(previousEditor.value, "First soul");
      h.chooseSecond();
      assert.equal(previousEditor.isConnected, false);
      assert.equal(h.overflow.querySelector("textarea"), null);
      assert.match(h.primary.textContent, /Loading resident/);
      assert.equal(h.draft.dirty, false);
      // Retained callbacks cannot write the old resident after selection changes.
      previousEditor.value = "Detached edit";
      assert.equal(await previousSave(), true);
      assert.equal(
        h.calls.some(([, init]) => init.method === "PUT"),
        false,
      );
      h[outcome]();
      await tick();
      if (outcome === "resolve") {
        assert.equal(h.overflow.querySelector("textarea").value, "Second soul");
        assert.equal(
          h.primary
            .querySelector('button[aria-label="Second"]')
            .getAttribute("aria-pressed"),
          "true",
        );
      } else {
        assert.equal(h.overflow.querySelector("textarea"), null);
        assert.match(
          h.primary.querySelector('[role="alert"]').textContent,
          /Resident unavailable/,
        );
      }
    } finally {
      h.cleanup();
    }
  });
}
