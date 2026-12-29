import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { mountSettings } from "../ui/settings.js";
const until = async (check) => {
  for (let i = 0; i < 80; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.fail("UI did not settle");
};
for (const section of ["details", "profile-documents", "dreams"]) {
  test(`${section} exposes a styled non-submit Discard button that restores the draft without saving`, async () => {
    const dom = new JSDOM('<div id="primary"></div><div id="overflow"></div>');
    globalThis.document = dom.window.document;
    let draft,
      failRun = true;
    const requests = [];
    const resident = {
      agentId: "gerald",
      name: "Gerald",
      soul: "Original soul",
      orientation: "Original orientation",
      capabilities: { a2a: true, forge: true },
      visibility: { agents: false },
    };
    const configuration = {
      enabled: false,
      cron: "0 2 * * *",
      prompt: "Original reflection",
      modelConnectionId: null,
      model: null,
    };
    const surface = (id) => ({
      replaceChildren: (...nodes) =>
        document.querySelector(id).replaceChildren(...nodes),
      clear: () => document.querySelector(id).replaceChildren(),
    });
    const cleanup = mountSettings({
      section,
      selectedAgentId: "gerald",
      primary: surface("#primary"),
      overflow: surface("#overflow"),
      navigate: (fn) => fn(),
      confirm: async () => true,
      setDraft: (v) => (draft = v),
      setEntitySelector() {},
      api: async (path, init = {}) => {
        requests.push({ path, ...init });
        if (path === "/models") return { ok: true, models: [] };
        if (path === "/residents") return { ok: true, residents: [resident] };
        if (path === "/owner-agents") return { ok: true, agents: [] };
        if (path.endsWith("/reference-image"))
          return { ok: true, referenceImage: null };
        if (path.endsWith("/dreams/run"))
          return failRun
            ? { ok: false, error: "Synthetic Dream failure" }
            : { ok: true, run: { id: "queued" } };
        return { ok: true, resident, dreamConfiguration: configuration };
      },
    });
    try {
      const label =
        section === "details"
          ? "Displayed name"
          : section === "profile-documents"
            ? "SOUL.md"
            : "Reflection prompt";
      await until(
        () =>
          document.querySelector(`[aria-label="${label}"]`) ||
          (section === "dreams" && document.querySelector("textarea")),
      );
      const field =
        section === "dreams"
          ? document.querySelector("textarea")
          : document.querySelector(`[aria-label="${label}"]`);
      const buttons = () => [...document.querySelectorAll("button")];
      await until(() =>
        buttons().some((b) => b.textContent === "Discard"),
      );
      const discard = buttons().find(
        (b) => b.textContent === "Discard",
      );
      const save = buttons().find((b) => b.textContent === "Save changes");
      assert.equal(save.type, "submit");
      assert.equal(save.disabled, true);
      assert.equal(discard.disabled, true);
      assert.equal(discard.type, "button");
      assert.ok(
        discard.classList.contains("secondary"),
        "Discard needs existing secondary button style",
      );
      assert.ok(
        discard.classList.contains("settings-action"),
        "Discard needs existing action treatment",
      );
      const baseline = field.value;
      assert.equal(field.hasAttribute('maxlength'), false);
      const max = section === 'details' ? 64 : section === 'dreams' ? 16000 : 100000;
      const over = '😀'.repeat(section === 'profile-documents' ? max : max / 2) + 'x';
      field.value = over;
      field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      assert.equal(save.disabled, false);
      assert.equal(discard.disabled, false);
      const before = requests.length;
      field.form.requestSubmit();
      assert.equal(field.value, over);
      assert.equal(draft.dirty, true);
      assert.equal(requests.length, before);
      assert.match(field.form.textContent, new RegExp(`exceeds ${max}`));
      field.value = "Changed draft";
      field.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      assert.equal(draft.dirty, true);
      if (section === "dreams") {
        const run = buttons().find((b) => b.textContent === "Run Dream now");
        assert.equal(run.type, "button");
        assert.ok(run.classList.contains("secondary"));
        assert.ok(run.classList.contains("settings-action"));
        run.click();
        await until(() =>
          document
            .querySelector('[role="alert"]')
            ?.textContent.includes("Synthetic Dream failure"),
        );
        assert.equal(field.value, "Changed draft");
        assert.equal(draft.dirty, true);
        failRun = false;
        run.click();
        await until(() =>
          document.body.textContent.includes("Dream queued: queued"),
        );
        assert.equal(field.value, "Changed draft");
        assert.equal(draft.dirty, true);
        assert.equal(
          requests.filter((r) => r.path.endsWith("/dreams/run")).length,
          2,
        );
      }
      discard.click();
      assert.equal(field.value, baseline);
      assert.equal(save.disabled, true);
      assert.equal(discard.disabled, true);
      assert.equal(draft.dirty, false);
      assert.equal(requests.filter((r) => r.method === "PUT").length, 0);
    } finally {
      cleanup();
      dom.window.close();
    }
  });
}
