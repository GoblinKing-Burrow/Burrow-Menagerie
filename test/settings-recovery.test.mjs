import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { mountSettings } from "../ui/settings.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
const people = ["first", "second"].map((agentId) => ({
  agentId,
  name: agentId,
  soul: "Soul",
  orientation: "Context",
  capabilities: { a2a: true, forge: true },
  visibility: { agents: false },
}));
function fixture(override) {
  const dom = new JSDOM('<div id="primary"></div><div id="overflow"></div>');
  globalThis.document = dom.window.document;
  globalThis.FileReader = dom.window.FileReader;
  const root = document.querySelector("#primary");
  const surface = (node) => ({
    replaceChildren: (...nodes) => node.replaceChildren(...nodes),
    clear: () => node.replaceChildren(),
  });
  const calls = [];
  let draft;
  const cleanup = mountSettings({
    section: "details",
    selectedAgentId: "first",
    primary: surface(root),
    overflow: surface(document.querySelector("#overflow")),
    confirm: async () => true,
    navigate: (fn) => fn(),
    setDraft: (x) => (draft = x),
    api: async (path, init) => {
      calls.push([path, init]);
      const result = override?.(path, init);
      if (result !== undefined) return result;
      if (path === "/models") return { ok: true, models: [] };
      if (path === "/residents") return { ok: true, residents: people };
      if (path.endsWith("/reference-image"))
        return { ok: true, referenceImage: null };
      return {
        ok: true,
        resident: people.find((person) => path.endsWith(person.agentId)),
      };
    },
  });
  return {
    dom,
    root,
    calls,
    get draft() { return draft; },
    cleanup,
  };
}
const button = (root, text) =>
  [...root.querySelectorAll("button")].find(
    (node) => node.textContent === text,
  );

for (const retryThrough of ["selector", "retry button"]) {
  test(`failed resident load can retry the same ID through ${retryThrough}`, async () => {
    let attempts = 0;
    const h = fixture((path) => {
      if (path !== "/residents/second") return undefined;
      attempts += 1;
      if (attempts === 1)
        return Promise.reject(new Error("Temporary resident outage"));
      return { ok: true, resident: people[1] };
    });
    try {
      await tick();
      button(h.root, "second").click();
      await tick();
      assert.equal(attempts, 1);
      assert.ok(button(h.root, "Retry loading resident"));
      assert.equal(
        h.root.querySelector('input[aria-label="Displayed name"]'),
        null,
      );
      if (retryThrough === "selector") button(h.root, "second").click();
      else button(h.root, "Retry loading resident").click();
      await tick();
      assert.equal(attempts, 2);
      assert.equal(
        h.root.querySelector('input[aria-label="Displayed name"]').value,
        "second",
      );
      assert.equal(button(h.root, "second").getAttribute("aria-pressed"), "true");
      assert.equal(button(h.root, "Retry loading resident"), undefined);
    } finally {
      h.cleanup();
    }
  });
}

test("reference mutations are blocked until initial GET settles, then upload replaces its snapshot", async () => {
  let resolveRead;
  const saved = {
    fileName: "new.png",
    contentUrl: "data:image/png;base64,bmV3",
  };
  const h = fixture((path, init) => {
    if (!path.endsWith("/reference-image")) return undefined;
    if (init.method === "GET")
      return new Promise((resolve) => {
        resolveRead = resolve;
      });
    return { ok: true, referenceImage: saved };
  });
  try {
    await tick();
    const panel = h.root.querySelector(".menagerie-reference");
    const upload = panel.querySelector('input[type="file"]');
    for (const node of [
      upload,
      button(panel, "Upload"),
      button(panel, "Paste"),
      button(panel, "Remove reference photo"),
    ])
      assert.equal(node.disabled, true);
    const file = new h.dom.window.File(["original"], "new.png", {
      type: "image/png",
    });
    Object.defineProperty(upload, "files", {
      configurable: true,
      value: [file],
    });
    upload.dispatchEvent(new h.dom.window.Event("change", { bubbles: true }));
    const paste = new h.dom.window.Event("paste", {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(paste, "clipboardData", { value: { files: [file] } });
    panel.dispatchEvent(paste);
    await tick();
    assert.equal(h.calls.filter(([, init]) => init.method === "PUT").length, 0);
    resolveRead({
      ok: true,
      referenceImage: {
        fileName: "old.png",
        contentUrl: "data:image/png;base64,b2xk",
      },
    });
    await tick();
    assert.equal(upload.disabled, false);
    assert.equal(
      panel.querySelector('input[aria-label="Reference photo file"]').value,
      "old.png",
    );
    upload.dispatchEvent(new h.dom.window.Event("change", { bubbles: true }));
    await tick();
    assert.equal(h.calls.filter(([, init]) => init.method === "PUT").length, 0);
    assert.equal(h.draft.dirty, true);
    assert.equal(panel.querySelector("img").src, "data:image/png;base64,b3JpZ2luYWw=");
    button(h.root, "Discard").click();
    assert.equal(panel.querySelector("img").src, "data:image/png;base64,b2xk");
    assert.equal(h.draft.dirty, false);
    upload.dispatchEvent(new h.dom.window.Event("change", { bubbles: true }));
    await tick();
    assert.equal(await h.draft.save(), true);
    assert.equal(h.calls.filter(([, init]) => init.method === "PUT").length, 1);
    assert.equal(
      panel.querySelector('input[aria-label="Reference photo file"]').value,
      "new.png",
    );
    assert.equal(
      panel.querySelector("img").getAttribute("src"),
      saved.contentUrl,
    );
    assert.equal(upload.value, "");
  } finally {
    h.cleanup();
  }
});

test("failed reference load keeps mutation controls locked and exposes a successful retry", async () => {
  let attempts = 0;
  const h = fixture((path, init) => {
    if (!path.endsWith("/reference-image") || init.method !== "GET")
      return undefined;
    attempts += 1;
    if (attempts === 1)
      return Promise.reject(new Error("Reference unavailable"));
    return { ok: true, referenceImage: null };
  });
  try {
    await tick();
    const panel = h.root.querySelector(".menagerie-reference");
    assert.equal(button(panel, "Upload").disabled, true);
    const retry = button(panel, "Retry loading reference photo");
    assert.equal(retry.hidden, false);
    retry.click();
    await tick();
    assert.equal(attempts, 2);
    assert.equal(retry.hidden, true);
    assert.equal(button(panel, "Upload").disabled, false);
    assert.equal(panel.querySelector('[role="alert"]')?.textContent ?? "", "");
  } finally {
    h.cleanup();
  }
});

test("Details checkpoints successful fields and retries only the failed reference removal", async () => {
  let fail = true;
  const h = fixture((path, init) => {
    if (!path.endsWith("/reference-image")) return;
    if (init.method === "GET") return {
      ok: true,
      referenceImage: { fileName: "old.png", contentUrl: "data:image/png;base64,b2xk" },
    };
    if (fail) return { ok: false, error: "Removal unavailable" };
    return { ok: true, referenceImage: null };
  });
  try {
    await tick();
    const writes = () => h.calls.filter(([, init]) => init.method !== "GET");
    const name = h.root.querySelector('[aria-label="Displayed name"]');
    const preview = h.root.querySelector(".menagerie-reference img");
    const remove = button(h.root, "Remove reference photo");
    remove.click();
    await tick();
    assert.equal(preview.hidden, true);
    assert.equal(h.draft.dirty, true);
    h.draft.discard();
    assert.equal(preview.hidden, false);
    assert.equal(h.draft.dirty, false);
    name.value = "Renamed";
    name.dispatchEvent(new h.dom.window.Event("input", { bubbles: true }));
    remove.click();
    await tick();
    assert.equal(writes().length, 0);
    const saving = h.draft.save();
    assert.equal(h.draft.busy, true);
    assert.equal(button(h.root, "Discard").disabled, true);
    assert.equal(remove.disabled, true);
    assert.equal(await saving, false);
    assert.equal(h.draft.dirty, true);
    assert.equal(h.draft.busy, false);
    assert.match(h.root.textContent, /Some changes saved. Removal unavailable/);
    assert.equal(preview.hidden, true);
    fail = false;
    assert.equal(await h.draft.save(), true);
    assert.deepEqual(writes().map(([, init]) => init.method), ["PUT", "DELETE", "DELETE"]);
    assert.equal(h.draft.dirty, false);
    assert.equal(name.value, "Renamed");
  } finally {
    h.cleanup();
  }
});
