import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { mountSettings, settingsSections } from "../ui/settings.js";
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
test("native selector owns all residents; compact details mirrors native profile rows without an inventory column", async () => {
  const dom = new JSDOM('<div id="primary"></div><div id="overflow"></div>');
  globalThis.document = dom.window.document;
  let selector,
    draft,
    allow = true;
  const people = Array.from({ length: 30 }, (_, i) => ({
    agentId: `r-${i}`,
    name: `Resident ${i}`,
    soul: "Soul",
    orientation: "Context",
    avatar: "data:image/webp;base64,eA==",
    capabilities: { a2a: true, forge: true },
    visibility: { agents: false },
  }));
  const primary = document.querySelector("#primary"),
    overflow = document.querySelector("#overflow");
  const surface = (node) => ({
    replaceChildren: (...nodes) => node.replaceChildren(...nodes),
    clear: () => node.replaceChildren(),
  });
  const context = {
    section: "details",
    selectedAgentId: "r-0",
    primary: surface(primary),
    overflow: surface(overflow),
    confirm: async () => true,
    navigate: (fn) => {
      if (allow) fn();
    },
    setDraft: (value) => (draft = value),
    setEntitySelector: (value) => (selector = value),
    optimizeAvatar: async () => "",
    api: async (path) =>
      path === "/models"
        ? { ok: true, models: [] }
        : path === "/residents"
          ? { ok: true, residents: people }
          : path.endsWith("/reference-image")
            ? {
                ok: true,
                referenceImage: {
                  fileName: "reference.png",
                  contentUrl: "data:image/png;base64,eA==",
                },
              }
            : {
                ok: true,
                resident: people.find((p) => path.endsWith(p.agentId)),
                dreamConfiguration: {
                  enabled: false,
                  cron: "0 2 * * *",
                  prompt: "Reflect",
                },
              },
  };
  const cleanup = mountSettings(context);
  await tick();
  assert.equal(selector.items.length, 30);
  assert.equal(selector.selectedId, "r-0");
  assert.equal(primary.querySelector(".menagerie-resident-fallback"), null);
  assert.equal(primary.querySelector(".memory-connection-list"), null);
  assert.equal(overflow.textContent, "");
  assert.equal(settingsSections.find((s) => s.id === "details").layout, "form");
  const rows = primary.querySelectorAll(".operator-profile.agent-profile");
  assert.equal(rows.length, 2);
  assert.ok(rows[0].querySelector(".agent-avatar-preview"));
  assert.ok(
    rows[1].querySelector(".agent-avatar-preview.agent-reference-preview"),
  );
  assert.ok(rows[1].querySelector(".reference-photo-file-control"));
  assert.equal(
    rows[1].querySelector('input[aria-label="Reference photo file"]').value,
    "reference.png",
  );
  assert.equal(primary.querySelector(".menagerie-reference-preview"), null);
  const name = primary.querySelector('input[aria-label="Displayed name"]');
  assert.ok(name.closest(".operator-profile-actions.agent-profile-actions"));
  name.value = "Unfinished";
  name.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  allow = false;
  selector.onSelect("r-29");
  await tick();
  assert.equal(selector.selectedId, "r-0");
  assert.equal(draft.dirty, true);
  draft.discard();
  allow = true;
  selector.onSelect("r-29");
  await tick();
  assert.equal(selector.selectedId, "r-29");
  cleanup();
  assert.equal(selector, null);
});

for (const section of ["details", "profile-documents", "dreams"]) {
  test(`Add resident works in ${section} on older hosts without section navigation`, async () => {
    const dom = new JSDOM('<div id="primary"></div><div id="overflow"></div>');
    globalThis.document = dom.window.document;
    const primary = document.querySelector("#primary"),
      overflow = document.querySelector("#overflow");
    const surface = (node) => ({
      replaceChildren: (...children) => node.replaceChildren(...children),
      clear: () => node.replaceChildren(),
    });
    let selector,
      allowed = false;
    const cleanup = mountSettings({
      section,
      selectedAgentId: "gerald",
      primary: surface(primary),
      overflow: surface(overflow),
      navigate: (fn) => {
        if (allowed) fn();
      },
      setDraft() {},
      confirm: async () => true,
      setEntitySelector: (value) => {
        selector = value;
      },
      api: async (path) =>
        path === "/models"
          ? { ok: true, models: [] }
          : path === "/residents"
            ? { ok: true, residents: [{ agentId: "gerald", name: "Gerald" }] }
            : path.endsWith("reference-image")
              ? { ok: true, referenceImage: null }
              : {
                  ok: true,
                  resident: { agentId: "gerald", name: "Gerald", soul: "Soul" },
                  dreamConfiguration: {
                    enabled: false,
                    cron: "0 2 * * *",
                    prompt: "Reflect",
                  },
                },
    });
    await tick();
    assert.equal(selector.addLabel, "Add resident");
    selector.onAdd();
    await tick();
    assert.equal(primary.querySelector('[aria-label="Resident ID"]'), null);
    allowed = true;
    selector.onAdd();
    await tick();
    assert.ok(primary.querySelector('[aria-label="Resident ID"]'));
    assert.equal(overflow.textContent, "");
    cleanup();
  });
}
