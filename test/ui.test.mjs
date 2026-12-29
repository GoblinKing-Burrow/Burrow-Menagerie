import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(new URL("../package.json", import.meta.url));
const { JSDOM } = require("jsdom");
import { mountControl } from "../ui/control.js";
import { mountSettings, settingsSections } from "../ui/settings.js";
import { mountArchive } from "../ui/archive.js";
const tick = () => new Promise((r) => setTimeout(r, 15));
function dom() {
  const d = new JSDOM('<div id="root"></div>', { url: "https://burrow.local" });
  globalThis.document = d.window.document;
  globalThis.FileReader = d.window.FileReader;
  return { d, root: document.getElementById("root") };
}
const event = (d, name) =>
  new d.window.Event(name, { bubbles: true, cancelable: true });
const resident = {
  agentId: "gerald",
  name: "Gerald",
  soul: "Colors",
  orientation: "Be kind",
  modelConnectionId: "conn",
  model: "exact/model",
  capabilities: { a2a: true },
  visibility: { chat: false },
};
const catalog = [
  { connectionId: "conn", model: "exact/model", label: "Exact" },
];
test("control retains notebook and inventory without a separate conversation", async () => {
  const { d, root } = dom();
  const calls = [];
  const cleanup = mountControl({
    root,
    api: async (p, init) => {
      calls.push([p, init]);
      return p === "/residents"
        ? { ok: true, residents: [resident] }
        : {
            ok: true,
            resident,
            notebook: [{ text: "My note" }],
            inventory: [{ name: "Screwdriver", quantity: 1 }],
          };
    },
  });
  await tick();
  assert.equal(root.querySelector("select"), null);
  assert.match(root.textContent, /My note/);
  [...root.querySelectorAll("button")].find(b => b.textContent.startsWith("Inventory ·")).click();
  assert.match(root.textContent, /Screwdriver/);
  assert.equal(root.querySelector("textarea, form"), null);
  assert.equal(
    calls.some(([p]) => /chat|turns/.test(p)),
    false,
  );
  cleanup();
  assert.equal(root.textContent, "");
  assert.ok(calls[0][1].signal.aborted);
});
test("settings host surface creates exact catalog selection, draft and optional capabilities", async () => {
  const { d, root } = dom();
  let draft;
  const calls = [];
  const api = async (p, init) => {
    calls.push([p, init]);
    if (p === "/models") return { ok: true, models: catalog };
    if (p === "/residents" && init.method === "POST")
      return { ok: true, resident };
    if (p === "/residents") return { ok: true, residents: [] };
    if (p.endsWith("/reference-image"))
      return { ok: true, referenceImage: null };
    return { ok: true, resident, dreamConfiguration: { enabled: false } };
  };
  const cleanup = mountSettings({
    confirm: async () => true,
    setDraft: () => {},
    api,
    primary: {
      replaceChildren: (...n) => root.replaceChildren(...n),
      clear: () => root.replaceChildren(),
    },
    setDraft: (d) => (draft = d),
    navigate: (f) => f(),
  });
  await tick();
  let form = root.querySelector("form");
  const inputs = form.querySelectorAll("input");
  inputs[0].value = "gerald";
  inputs[1].value = "Gerald";
  const select = form.querySelector(".menagerie-model-picker");
  select.value = JSON.stringify(["conn", "exact/model"]);
  select.dispatchEvent(event(d, "change"));
  assert.equal(draft.dirty, true);
  form.dispatchEvent(event(d, "submit"));
  await tick();
  const body = JSON.parse(
    calls.find(([p, i]) => p === "/residents" && i.method === "POST")[1].body,
  );
  assert.equal(
    root.querySelector(".menagerie > h2").textContent,
    "Resident details",
  );
  assert.equal(
    form.querySelector("button[type=submit]").textContent,
    "Save changes",
  );
  assert.equal(body.model, "exact/model");
  assert.equal(body.modelConnectionId, "conn");
  assert.deepEqual(body.capabilities, { a2a: true, forge: true });
  assert.equal(draft.dirty, false);
  cleanup();
});
test("Archive dates, pagination, filters and update reset cursor", async () => {
  const { root } = dom();
  const calls = [];
  const mounted = mountArchive({
    root,
    date: "2026-11-02",
    api: async (p) => {
      if (p === "/archive/participants")
        return { ok: true, complete: true, participants: [] };
      calls.push(p);
      return {
        ok: true,
        entries: [{ id: "bolt", kind: "gift", item: { name: "Bolt" } }],
        hasMore: true,
        nextCursor: "next",
      };
    },
  });
  await tick();
  assert.match(calls[0], /date=2026-11-02/);
  [...root.querySelectorAll("button")]
    .find((b) => b.textContent === "Load more")
    .click();
  await tick();
  assert.match(calls[1], /cursor=next/);
  mounted.update({ date: "2026-11-03" });
  await tick();
  assert.match(calls[2], /date=2026-11-03/);
  assert.doesNotMatch(calls[2], /cursor/);
  mounted.unmount();
  assert.equal(root.textContent, "");
});
test("unmounted slow requests never repopulate DOM", async () => {
  const { root } = dom();
  let resolve;
  const cleanup = mountControl({
    root,
    api: () => new Promise((r) => (resolve = r)),
  });
  cleanup();
  resolve({ ok: true, residents: [resident] });
  await tick();
  assert.equal(root.textContent, "");
});
test("reference upload preserves encoded original bytes", async () => {
  const { d, root } = dom();
  const calls = [];
  const api = async (p, i) => {
    calls.push([p, i]);
    if (p === "/models") return { ok: true, models: catalog };
    if (p === "/residents") return { ok: true, residents: [resident] };
    if (p.endsWith("/reference-image"))
      return { ok: true, referenceImage: null };
    return { ok: true, resident, dreamConfiguration: { enabled: false } };
  };
  const cleanup = mountSettings({
    confirm: async () => true,
    setDraft: () => {},
    api,
    primary: {
      replaceChildren: (...n) => root.replaceChildren(...n),
      clear: () => root.replaceChildren(),
    },
    navigate: (f) => f(),
  });
  await tick();
  [...root.querySelectorAll("button")]
    .find((b) => b.getAttribute("aria-label") === "Gerald")
    .click();
  await tick();
  const upload = root.querySelector("input[type=file]");
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 255, 7]);
  const file = new d.window.File([bytes], "original.png", {
    type: "image/png",
  });
  Object.defineProperty(upload, "files", { value: [file] });
  upload.dispatchEvent(event(d, "change"));
  await tick();
  assert.equal(calls.some(([, i]) => i.method !== "GET"), false);
  root.querySelector("button[type=submit]").click();
  await tick();
  const body = JSON.parse(
    calls.find(
      ([p, i]) => p.endsWith("/reference-image") && i.method === "PUT",
    )[1].body,
  );
  assert.equal(body.fileName, "original.png");
  assert.equal(
    body.content,
    `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`,
  );
  cleanup();
});

test("reference preview, clipboard unnamed blob and no-image message", async () => {
  const { d, root } = dom();
  const calls = [];
  let image = { contentUrl: "data:image/png;base64,AQID" };
  const api = async (p, i) => {
    calls.push([p, i]);
    if (p === "/models") return { ok: true, models: catalog };
    if (p === "/residents") return { ok: true, residents: [resident] };
    if (p.endsWith("/reference-image")) {
      if (i.method === "PUT") return { ok: true, referenceImage: image };
      return { ok: true, referenceImage: image };
    }
    return { ok: true, resident, dreamConfiguration: { enabled: false } };
  };
  const cleanup = mountSettings({
    confirm: async () => true,
    setDraft: () => {},
    api,
    primary: {
      replaceChildren: (...n) => root.replaceChildren(...n),
      clear: () => root.replaceChildren(),
    },
    navigate: (f) => f(),
  });
  await tick();
  [...root.querySelectorAll("button")]
    .find((b) => b.getAttribute("aria-label") === "Gerald")
    .click();
  await tick();
  const panel = root.querySelector(".menagerie-reference");
  assert.equal(panel.querySelector("img").src, image.contentUrl);
  const prior = globalThis.navigator;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        read: async () => [
          {
            types: ["text/plain", "image/jpeg"],
            getType: async () =>
              new d.window.Blob([new Uint8Array([0, 255, 1])], {
                type: "image/jpeg",
              }),
          },
        ],
      },
    },
  });
  try {
    [...panel.querySelectorAll("button")]
      .find((b) => b.textContent === "Paste")
      .click();
    await tick();
    assert.equal(calls.some(([, i]) => i.method !== "GET"), false);
    root.querySelector("button[type=submit]").click();
    await tick();
    const body = JSON.parse(
      calls.find(
        ([p, i]) => p.endsWith("/reference-image") && i.method === "PUT",
      )[1].body,
    );
    assert.equal(body.fileName, "reference.jpg");
    assert.equal(body.content, "data:image/jpeg;base64,AP8B");
    navigator.clipboard.read = async () => [{ types: ["text/plain"] }];
    [...panel.querySelectorAll("button")]
      .find((b) => b.textContent === "Paste")
      .click();
    await tick();
    assert.match(
      panel.querySelector("[role=status]").textContent,
      /No supported image/,
    );
    assert.notEqual(d.activeElement, panel);
    navigator.clipboard.read = async () => {
      throw Error("denied");
    };
    [...panel.querySelectorAll("button")]
      .find((b) => b.textContent === "Paste")
      .click();
    await tick();
    assert.match(
      panel.querySelector("[role=status]").textContent,
      /Clipboard access unavailable/,
    );
    assert.equal(d.window.document.activeElement, panel);
  } finally {
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: prior,
    });
    cleanup();
  }
});

test("existing resident preserves disabled optional capabilities", async () => {
  const { d, root } = dom();
  const calls = [];
  const saved = {
    ...resident,
    capabilities: {
      a2a: false,
      forge: false,
      brains: false,
      mcp: false,
      skills: false,
    },
  };
  const cleanup = mountSettings({
    confirm: async () => true,
    setDraft: () => {},
    navigate: (f) => f(),
    api: async (p, i) => {
      calls.push([p, i]);
      if (p === "/models") return { ok: true, models: catalog };
      if (p === "/residents") return { ok: true, residents: [saved] };
      if (p.endsWith("/reference-image"))
        return { ok: true, referenceImage: null };
      return {
        ok: true,
        resident: saved,
        dreamConfiguration: { enabled: false },
      };
    },
    primary: {
      replaceChildren: (...n) => root.replaceChildren(...n),
      clear: () => root.replaceChildren(),
    },
  });
  await tick();
  [...root.querySelectorAll("button")]
    .find((b) => b.getAttribute("aria-label") === "Gerald")
    .click();
  await tick();
  root.querySelector('input[aria-label="Displayed name"]').value = "Changed";
  root.querySelector("form").dispatchEvent(event(d, "submit"));
  await tick();
  const body = JSON.parse(
    calls.find(([p, i]) => p === "/residents/gerald" && i.method === "PUT")[1]
      .body,
  );
  assert.deepEqual(body.capabilities, { a2a: false, forge: false });
  cleanup();
});
test("inventory presents ownership and provenance without JSON", async () => {
  const { inventoryRecords } = await import("../ui/shared.js");
  const { root } = dom();
  root.append(
    inventoryRecords([
      {
        name: "Screwdriver",
        quantity: 1,
        consumable: false,
        owner: { kind: "operator" },
        holder: { kind: "agent", agentId: "gerald" },
        loanId: "loan1",
        origin: {
          kind: "loan",
          actor: { kind: "operator" },
          at: "2026-11-02",
          why: "Repair the shelf",
        },
      },
      { name: "Sample consumable", quantity: 1, consumable: true },
    ]),
  );
  const useLabels = [...root.querySelectorAll("details dt")]
    .filter((label) => label.textContent === "Use")
    .map((label) => label.nextElementSibling.textContent);
  assert.deepEqual(useLabels, ["Permanent", "Consumable"]);
  assert.match(root.textContent, /OwnerOperator/);
  assert.match(root.textContent, /Held bygerald/);
  assert.match(root.textContent, /Borrowed/);
  assert.match(root.textContent, /Repair the shelf/);
  assert.equal(root.querySelector("pre"), null);
  assert.ok(root.querySelector("details dl"));
});

test("LAN HTTP UUID fallback preserves version, variant and uniqueness", async () => {
  const { uuid } = await import("../ui/shared.js");
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  const real = globalThis.crypto;
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: { getRandomValues: real.getRandomValues.bind(real) },
  });
  try {
    const ids = Array.from({ length: 100 }, () => uuid());
    assert.equal(new Set(ids).size, 100);
    for (const id of ids)
      assert.match(
        id,
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
  } finally {
    Object.defineProperty(globalThis, "crypto", original);
  }
});

test("archive explains exchange parties and interaction participants without raw JSON", async () => {
  const { records } = await import("../ui/shared.js");
  const { root } = dom();
  root.append(
    records([
      {
        kind: "loan",
        item: { name: "Driver" },
        from: { kind: "operator" },
        to: { kind: "agent", agentId: "gerald" },
        quantity: 1,
        why: "Repair",
      },
      {
        participants: [
          { kind: "agent", agentId: "gerald" },
          { kind: "operator" },
        ],
        what: "Worked together",
      },
    ]),
  );
  assert.match(root.textContent, /FromOperator/);
  assert.match(root.textContent, /Togerald/);
  assert.match(root.textContent, /Actionloan/);
  assert.match(root.textContent, /Participantsgerald, Operator/);
  assert.equal(root.querySelector("pre"), null);
});

test("settings requires shared guard APIs instead of unsafe fallback", () => {
  const { root } = dom();
  let requests = 0;
  const cleanup = mountSettings({
    primary: {
      replaceChildren: (...n) => root.replaceChildren(...n),
      clear: () => root.replaceChildren(),
    },
    api: () => requests++,
  });
  assert.match(root.textContent, /Update Burrow/);
  assert.equal(root.querySelector("form"), null);
  assert.equal(requests, 0);
  cleanup();
});
test("settings baseline reversion, discard and failed guarded save preserve editor", async () => {
  const { d, root } = dom();
  let draft;
  const cleanup = mountSettings({
    confirm: async () => true,
    navigate: (f) => f(),
    setDraft: (x) => (draft = x),
    primary: {
      replaceChildren: (...n) => root.replaceChildren(...n),
      clear: () => root.replaceChildren(),
    },
    api: async (p, i) =>
      p === "/models"
        ? { ok: true, models: catalog }
        : p === "/residents" && i.method === "GET"
          ? { ok: true, residents: [] }
          : { ok: false, error: "Write unavailable" },
  });
  await tick();
  const form = root.querySelector("form"),
    name = form.querySelectorAll("input")[1];
  name.value = "Changed";
  name.dispatchEvent(event(d, "input"));
  assert.equal(draft.dirty, true);
  name.value = "";
  name.dispatchEvent(event(d, "input"));
  assert.equal(draft.dirty, false);
  name.value = "New";
  form.querySelector("input").value = "new";
  form.querySelector(".menagerie-model-picker").value = JSON.stringify([
    "conn",
    "exact/model",
  ]);
  name.dispatchEvent(event(d, "input"));
  assert.equal(await draft.save(), false);
  assert.equal(name.value, "New");
  assert.equal(draft.dirty, true);
  assert.equal(draft.busy, false);
  assert.match(form.textContent, /Write unavailable/);
  draft.discard();
  assert.equal(name.value, "");
  assert.equal(draft.dirty, false);
  cleanup();
});

test("owned inventory stays outside editor and newer edits survive delayed save", async () => {
  const { d, root } = dom();
  const overflow = document.createElement("aside");
  let draft, resolveSave;
  const surface = (n) => ({
    replaceChildren: (...children) => n.replaceChildren(...children),
    clear: () => n.replaceChildren(),
  });
  const cleanup = mountSettings({
    confirm: async () => true,
    navigate: (f) => f(),
    setDraft: (x) => (draft = x),
    primary: surface(root),
    overflow: surface(overflow),
    api: async (p, i) => {
      if (p === "/models") return { ok: true, models: catalog };
      if (p === "/residents") return { ok: true, residents: [resident] };
      if (i.method === "PUT") return new Promise((r) => (resolveSave = r));
      if (p.endsWith("/reference-image"))
        return { ok: true, referenceImage: null };
      return { ok: true, resident, dreamConfiguration: { enabled: false } };
    },
  });
  await tick();
  assert.equal(root.textContent.includes("Resident inventory"), false);
  assert.equal(overflow.querySelector("form"), null);
  [...root.querySelectorAll("button")]
    .find((b) => b.getAttribute("aria-label") === "Gerald")
    .click();
  await tick();
  const name = root.querySelector('input[aria-label="Displayed name"]');
  name.value = "Submitted";
  name.dispatchEvent(event(d, "input"));
  const saving = draft.save();
  assert.equal(draft.busy, true);
  name.value = "Newer";
  name.dispatchEvent(event(d, "input"));
  draft.discard();
  assert.equal(name.value, "Newer");
  resolveSave({ ok: true, resident });
  assert.equal(await saving, false);
  assert.equal(name.value, "Newer");
  assert.equal(draft.dirty, true);
  assert.equal(draft.busy, false);
  draft.discard();
  assert.equal(name.value, "Submitted");
  assert.equal(draft.dirty, false);
  cleanup();
  assert.equal(overflow.children.length, 0);
});

test("accepted create with newer edits becomes update even if refresh fails", async () => {
  const { d, root } = dom();
  let draft, resolvePost;
  const calls = [];
  const cleanup = mountSettings({
    confirm: async () => true,
    navigate: (f) => f(),
    setDraft: (x) => (draft = x),
    refreshAgents: async () => {
      throw Error("offline");
    },
    primary: {
      replaceChildren: (...n) => root.replaceChildren(...n),
      clear: () => root.replaceChildren(),
    },
    api: async (p, i) => {
      calls.push([p, i]);
      if (p === "/models") return { ok: true, models: catalog };
      if (p === "/residents" && i.method === "GET")
        return { ok: true, residents: [] };
      if (i.method === "POST") return new Promise((r) => (resolvePost = r));
      if (p.endsWith("/reference-image"))
        return { ok: true, referenceImage: null };
      if (p.endsWith("/dreams/configuration"))
        return { ok: true, configuration: { cron: "0 0 * * *" } };
      return { ok: true, resident };
    },
  });
  await tick();
  const form = root.querySelector("form"),
    [id, name] = form.querySelectorAll("input");
  id.value = "gerald";
  name.value = "First";
  form.querySelector(".menagerie-model-picker").value = JSON.stringify([
    "conn",
    "exact/model",
  ]);
  name.dispatchEvent(event(d, "input"));
  const saving = draft.save();
  name.value = "Newer";
  name.dispatchEvent(event(d, "input"));
  resolvePost({ ok: true, resident });
  assert.equal(await saving, false);
  assert.match(form.textContent, /Saved, but refresh failed/);
  assert.equal(name.value, "Newer");
  assert.equal(draft.dirty, true);
  assert.equal(await draft.save(), true);
  const put = calls.find(
    ([p, i]) => p === "/residents/gerald" && i.method === "PUT",
  );
  assert.ok(put);
  assert.equal(JSON.parse(put[1].body).name, "Newer");
  assert.equal("id" in JSON.parse(put[1].body), false);
  assert.equal(
    calls.filter(([p, i]) => p === "/residents" && i.method === "POST").length,
    1,
  );
  cleanup();
});

test("retired clipboard read cannot upload or alter old editor", async () => {
  const { root } = dom();
  let resolveRead;
  const calls = [];
  const prior = globalThis.navigator;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { clipboard: { read: () => new Promise((r) => (resolveRead = r)) } },
  });
  const cleanup = mountSettings({
    confirm: async () => true,
    navigate: (f) => f(),
    setDraft: () => {},
    primary: {
      replaceChildren: (...n) => root.replaceChildren(...n),
      clear: () => root.replaceChildren(),
    },
    api: async (p, i) => {
      calls.push([p, i]);
      if (p === "/models") return { ok: true, models: catalog };
      if (p === "/residents") return { ok: true, residents: [resident] };
      if (p.endsWith("/reference-image"))
        return { ok: true, referenceImage: null };
      return { ok: true, resident, dreamConfiguration: { enabled: false } };
    },
  });
  try {
    await tick();
    [...root.querySelectorAll("button")]
      .find((b) => b.getAttribute("aria-label") === "Gerald")
      .click();
    await tick();
    const panel = root.querySelector(".menagerie-reference");
    [...panel.querySelectorAll("button")]
      .find((b) => b.textContent === "Paste")
      .click();
    [...root.querySelectorAll("button")]
      .find((b) => b.textContent === "Add resident")
      .click();
    await tick();
    const before = panel.textContent;
    resolveRead([]);
    await tick();
    assert.equal(panel.textContent, before);
    assert.equal(
      calls.filter(
        ([p, i]) => p.endsWith("/reference-image") && i.method === "PUT",
      ).length,
      0,
    );
  } finally {
    cleanup();
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: prior,
    });
  }
});

test("regular selected agent mounts resident add/list without requesting its resident detail", async () => {
  const { root } = dom(),
    calls = [];
  const mounted = mountSettings({
    selectedAgentId: "hatchet",
    confirm: async () => true,
    setDraft: () => {},
    navigate: (f) => f(),
    primary: {
      replaceChildren: (...n) => root.replaceChildren(...n),
      clear: () => root.replaceChildren(),
    },
    api: async (p, i) => {
      calls.push([p, i]);
      if (p === "/models") return { ok: true, models: catalog };
      if (p === "/residents") return { ok: true, residents: [resident] };
      throw Error(`Unexpected request: ${p}`);
    },
  });
  await tick();
  assert.equal(
    calls.some(([p]) => p === "/residents/hatchet"),
    false,
  );
  assert.match(root.textContent, /Add resident/);
  assert.match(root.textContent, /Gerald/);
  assert.match(root.textContent, /New resident/);
  assert.equal(typeof mounted.update, "undefined");
  mounted.unmount();
});

test("valid resident deep link opens resident editor on initial mount", async () => {
  const { root } = dom(),
    calls = [];
  const mounted = mountSettings({
    selectedAgentId: "gerald",
    confirm: async () => true,
    setDraft: () => {},
    navigate: (f) => f(),
    primary: {
      replaceChildren: (...n) => root.replaceChildren(...n),
      clear: () => root.replaceChildren(),
    },
    api: async (p, i) => {
      calls.push([p, i]);
      if (p === "/models") return { ok: true, models: catalog };
      if (p === "/residents") return { ok: true, residents: [resident] };
      if (p.endsWith("/reference-image"))
        return { ok: true, referenceImage: null };
      return {
        ok: true,
        resident,
        dreamConfiguration: {
          enabled: false,
          cron: "0 0 * * *",
          modelConnectionId: "conn",
          model: "exact/model",
        },
      };
    },
  });
  await tick();
  assert.ok(calls.some(([p]) => p === "/residents/gerald"));
  assert.match(root.querySelector("form").textContent, /Save changes/);
  assert.equal(
    [...root.querySelector("form").querySelectorAll("label")].some(
      (x) => x.textContent === "Model",
    ),
    false,
  );
  mounted.unmount();
});

async function avatarEditor(overrides = {}) {
  const { d, root } = dom();
  let draft,
    saved = { ...resident, avatar: "data:image/webp;base64,b2xk" };
  const calls = [],
    optimized = [];
  const cleanup = mountSettings({
    selectedAgentId: "gerald",
    confirm: async () => true,
    navigate: (f) => f(),
    setDraft: (x) => (draft = x),
    optimizeAvatar: async (file) => {
      optimized.push(file);
      return "data:image/webp;base64,bmV3";
    },
    primary: {
      replaceChildren: (...n) => root.replaceChildren(...n),
      clear: () => root.replaceChildren(),
    },
    api: async (p, i) => {
      calls.push([p, i]);
      if (p === "/models") return { ok: true, models: catalog };
      if (p === "/residents") return { ok: true, residents: [saved] };
      if (p.endsWith("/avatar")) {
        saved = { ...saved, ...JSON.parse(i.body) };
        return { ok: true, resident: saved };
      }
      if (p.endsWith("/reference-image"))
        return { ok: true, referenceImage: null };
      return {
        ok: true,
        resident: saved,
        dreamConfiguration: { enabled: false },
      };
    },
    ...overrides,
  });
  await tick();
  return {
    d,
    root,
    calls,
    optimized,
    cleanup,
    get draft() {
      return draft;
    },
  };
}
const avatarButton = (root, name) =>
  [...root.querySelectorAll(".menagerie-avatar button")].find(
    (b) => b.textContent === name,
  );
const avatarPaste = (d, root) => {
  const e = event(d, "paste"),
    file = new d.window.File(["image"], "avatar.png", { type: "image/png" });
  Object.defineProperty(e, "clipboardData", { value: { files: [file] } });
  root.querySelector(".menagerie-avatar .avatar-file-control").dispatchEvent(e);
  return file;
};
test("Details stages and discards both name and avatar; avatar-only save and removal are explicit", async () => {
  const h = await avatarEditor();
  const { d, root, calls } = h;
  const name = root.querySelector('input[aria-label="Displayed name"]');
  const writes = () => calls.filter(([, i]) => i.method !== "GET");
  const preview = () => root.querySelector(".menagerie-avatar img")?.src;
  name.value = "Unsaved name";
  name.dispatchEvent(event(d, "input"));
  const file = avatarPaste(d, root);
  await tick();
  assert.deepEqual(h.optimized, [file]);
  assert.equal(preview(), "data:image/webp;base64,bmV3");
  assert.equal(h.draft.dirty, true);
  assert.equal(writes().length, 0);
  h.draft.discard();
  assert.equal(name.value, "Gerald");
  assert.equal(preview(), "data:image/webp;base64,b2xk");
  assert.equal(h.draft.dirty, false);
  avatarPaste(d, root);
  await tick();
  assert.equal(h.draft.dirty, true);
  assert.equal(writes().length, 0);
  assert.equal(await h.draft.save(), true);
  assert.equal(writes().length, 1);
  assert.equal(writes()[0][0], "/residents/gerald/avatar");
  assert.deepEqual(JSON.parse(writes()[0][1].body), { avatar: preview() });
  assert.equal(root.querySelector('.menagerie-inventory button[aria-label="Gerald"]').getAttribute("aria-pressed"), "true");
  avatarButton(root, "Remove image").click();
  await tick();
  assert.equal(preview(), undefined);
  assert.equal(writes().length, 1);
  assert.equal(await h.draft.save(), true);
  assert.deepEqual(JSON.parse(writes()[1][1].body), { avatar: "" });
  assert.equal(h.draft.dirty, false);
  h.cleanup();
});
test("avatar file chooser processes image, failures retain preview and allow retry", async () => {
  let fail = true;
  const h = await avatarEditor({
    optimizeAvatar: async () => {
      if (fail) throw Error("Unreadable avatar");
      return "data:image/webp;base64,bmV3";
    },
  });
  const upload = h.root.querySelector(".menagerie-avatar input[type=file]");
  Object.defineProperty(upload, "files", {
    value: [new h.d.window.File(["x"], "broken.png", { type: "image/png" })],
  });
  upload.dispatchEvent(event(h.d, "change"));
  await tick();
  assert.match(
    h.root.querySelector(".menagerie-avatar [role=alert]").textContent,
    /Unreadable avatar/,
  );
  assert.equal(
    h.root.querySelector(".menagerie-avatar img").getAttribute("src"),
    "data:image/webp;base64,b2xk",
  );
  assert.equal(
    h.calls.some(([p]) => p.endsWith("/avatar")),
    false,
  );
  fail = false;
  upload.dispatchEvent(event(h.d, "change"));
  await tick();
  assert.match(
    h.root.querySelector(".menagerie-avatar [role=status]").textContent,
    /Unsaved avatar change/,
  );
  h.cleanup();
});
test("retired avatar processing cannot write or repopulate editor", async () => {
  let resolve;
  const h = await avatarEditor({
    optimizeAvatar: () => new Promise((r) => (resolve = r)),
  });
  avatarPaste(h.d, h.root);
  assert.equal(h.draft.busy, true);
  h.cleanup();
  resolve("data:image/webp;base64,bmV3");
  await tick();
  assert.equal(
    h.calls.some(([p]) => p.endsWith("/avatar")),
    false,
  );
  assert.equal(h.root.textContent, "");
});
test("avatar API failures stay local and retry does not save resident profile", async () => {
  // Reject just the avatar write through the same response validation path.
  let fail = true;
  const x = await avatarEditor({
    api: async (p, i) => {
      if (p === "/models") return { ok: true, models: catalog };
      if (p === "/residents") return { ok: true, residents: [resident] };
      if (p.endsWith("/avatar"))
        return fail
          ? { ok: false, error: "Avatar unavailable" }
          : {
              ok: true,
              resident: { ...resident, avatar: "data:image/webp;base64,bmV3" },
            };
      return { ok: true, resident, dreamConfiguration: { enabled: false } };
    },
  });
  avatarPaste(x.d, x.root);
  await tick();
  assert.equal(await x.draft.save(), false);
  assert.match(x.root.querySelector("form > [role=alert]").textContent, /Avatar unavailable/);
  assert.equal(x.draft.busy, false);
  assert.equal(x.draft.dirty, true);
  fail = false;
  assert.equal(await x.draft.save(), true);
  assert.equal(x.draft.dirty, false);
  assert.equal(x.optimized.length, 1);
  x.cleanup();
});

test("Dreams can retain the inherited resident model without inventing a model selection", async () => {
  const calls = [];
  const h = await avatarEditor({
    section: "dreams",
    api: async (p, i) => {
      calls.push([p, i]);
      if (p === "/models") return { ok: true, models: catalog };
      if (p === "/residents") return { ok: true, residents: [resident] };
      if (p.endsWith("/reference-image"))
        return { ok: true, referenceImage: null };
      return {
        ok: true,
        resident,
        dreamConfiguration: {
          enabled: false,
          cron: "0 2 * * *",
          prompt: "Reflect",
          modelConnectionId: null,
          model: null,
        },
      };
    },
  });
  const form = h.root.querySelector(".menagerie-dreams form");
  assert.equal(
    form.querySelector(".menagerie-model-picker").value,
    "[null,null]",
  );
  form.querySelector("textarea").value = "Remember";
  form.dispatchEvent(event(h.d, "input"));
  form.dispatchEvent(event(h.d, "submit"));
  await tick();
  const write = calls.find(
    ([p, i]) => p.endsWith("/dreams/configuration") && i.method === "PUT",
  );
  assert.deepEqual(JSON.parse(write[1].body), {
    enabled: false,
    cron: "0 2 * * *",
    prompt: "Remember",
    modelConnectionId: null,
    model: null,
  });
  h.cleanup();
});

test("model pickers separate providers, filter large catalogs, reset cross-provider choices and restore exact pairs", async () => {
  const { modelSelector, modelValue } = await import("../ui/shared.js");
  const { d, root } = dom();
  const models = ["first", "second"].flatMap((connectionId, i) =>
    Array.from({ length: 30 }, (_, n) => ({
      connectionId,
      provider: "Same provider",
      model: `${i}/model-${n}`,
      label: `Model ${n}`,
    })),
  );
  const picker = modelSelector(models);
  root.append(picker);
  const [provider, model] = picker.querySelectorAll("select");
  assert.deepEqual(
    [...provider.options].map((o) => o.textContent),
    ["Select a provider", "Same provider · first", "Same provider · second"],
  );
  assert.equal(model.options.length, 1);
  assert.equal(model.disabled, true);
  provider.value = "first";
  provider.dispatchEvent(event(d, "change"));
  assert.equal(model.options.length, 31);
  assert.equal(
    [...model.options].some((o) => o.value.startsWith("1/")),
    false,
  );
  model.value = "0/model-29";
  assert.deepEqual(modelValue(picker), {
    modelConnectionId: "first",
    model: "0/model-29",
  });
  provider.value = "second";
  provider.dispatchEvent(event(d, "change"));
  assert.equal(model.value, "");
  assert.throws(() => modelValue(picker), /Select an available/);
  assert.equal(
    [...model.options].some((o) => o.value.startsWith("0/")),
    false,
  );
  picker.value = '["first","0/model-29"]';
  assert.equal(provider.value, "first");
  assert.equal(model.value, "0/model-29");
  const dream = modelSelector(
    models,
    { modelConnectionId: null, model: null },
    { inherit: true, prefix: "Dream " },
  );
  root.append(dream);
  assert.deepEqual(modelValue(dream), { modelConnectionId: null, model: null });
  assert.equal(dream.querySelectorAll("select")[1].disabled, true);
});

test("unavailable saved Dream models can be paused but cannot be enabled without a valid provider/model", async () => {
  const calls = [];
  const h = await avatarEditor({
    section: "dreams",
    api: async (p, i) => {
      calls.push([p, i]);
      if (p === "/models") return { ok: true, models: [] };
      if (p === "/residents") return { ok: true, residents: [resident] };
      if (p.endsWith("/reference-image"))
        return { ok: true, referenceImage: null };
      return {
        ok: true,
        resident,
        dreamConfiguration: {
          enabled: true,
          cron: "0 2 * * *",
          prompt: "Reflect",
          modelConnectionId: "gone",
          model: "old",
        },
      };
    },
  });
  const form = h.root.querySelector(".menagerie-dreams form");
  const enabled = form.querySelector("input[type=checkbox]");
  assert.equal(
    form.querySelector(".menagerie-model-picker").value,
    '["gone","old"]',
  );
  enabled.checked = false;
  enabled.dispatchEvent(event(h.d, "change"));
  form.dispatchEvent(event(h.d, "submit"));
  await tick();
  const writes = () =>
    calls.filter(
      ([p, i]) => p.endsWith("/dreams/configuration") && i.method === "PUT",
    );
  assert.equal(writes().length, 1);
  assert.deepEqual(JSON.parse(writes()[0][1].body), {
    enabled: false,
    cron: "0 2 * * *",
    prompt: "Reflect",
    modelConnectionId: "gone",
    model: "old",
  });
  enabled.checked = true;
  enabled.dispatchEvent(event(h.d, "change"));
  form.dispatchEvent(event(h.d, "submit"));
  await tick();
  assert.equal(writes().length, 1);
  assert.equal(h.draft.dirty, true);
  assert.match(form.textContent, /Select an available provider and model/);
  h.cleanup();
});

test("real sections replace inner pseudo-tabs, preserve resident on remount and isolate save payloads", async () => {
  const { d, root } = dom();
  const overflow = document.createElement("div");
  document.body.append(overflow);
  let draft, cleanup;
  const calls = [];
  let saved = { ...resident };
  const config = {
    enabled: false,
    cron: "0 2 * * *",
    prompt: "Reflect",
    modelConnectionId: null,
    model: null,
  };
  const context = {
    confirm: async () => true,
    navigate: (f) => f(),
    setDraft: (x) => (draft = x),
    primary: {
      replaceChildren: (...n) => root.replaceChildren(...n),
      clear: () => root.replaceChildren(),
    },
    overflow: {
      replaceChildren: (...n) => overflow.replaceChildren(...n),
      clear: () => overflow.replaceChildren(),
    },
    api: async (p, i) => {
      calls.push([p, i]);
      if (p === "/models") return { ok: true, models: catalog };
      if (p === "/residents") return { ok: true, residents: [saved] };
      if (p.endsWith("/reference-image"))
        return { ok: true, referenceImage: null };
      if (i.method === "PUT" && p === "/residents/gerald")
        saved = { ...saved, ...JSON.parse(i.body) };
      return { ok: true, resident: saved, dreamConfiguration: config };
    },
  };
  async function mount(section) {
    cleanup?.();
    cleanup = mountSettings({ ...context, section });
    await tick();
  }
  assert.deepEqual(
    settingsSections.map((x) => x.id),
    ["details", "profile-documents", "dreams", "autonomous-visits"],
  );
  await mount("details");
  [...root.querySelectorAll("button")]
    .find((x) => x.getAttribute("aria-label") === "Gerald")
    .click();
  await tick();
  assert.equal(root.querySelector(".menagerie-subviews"), null);
  assert.ok(root.querySelector(".menagerie-reference"));
  assert.equal(root.querySelector("textarea"), null);
  const name = root.querySelector('input[aria-label="Displayed name"]');
  name.value = "New name";
  name.dispatchEvent(event(d, "input"));
  assert.equal(await draft.save(), true);
  assert.equal(
    "soul" in
      JSON.parse(calls.filter(([, i]) => i.method === "PUT").at(-1)[1].body),
    false,
  );
  await mount("profile-documents");
  assert.equal(
    root
      .querySelector(
        '.menagerie-inventory button[aria-label="New name"]',
      )
      .getAttribute("aria-pressed"),
    "true",
  );
  assert.deepEqual(
    [...root.querySelectorAll(".profile-document-selector button")].map(
      (x) => x.textContent,
    ),
    ["SOUL.md", "ORIENTATION.md"],
  );
  assert.equal(root.querySelector("textarea"), null);
  const soul = overflow.querySelector("textarea");
  soul.value = "Updated soul";
  soul.dispatchEvent(event(d, "input"));
  assert.equal(draft.dirty, true);
  assert.equal(await draft.save(), true);
  assert.deepEqual(
    JSON.parse(calls.filter(([, i]) => i.method === "PUT").at(-1)[1].body),
    { soul: "Updated soul", orientation: "Be kind" },
  );
  [...root.querySelectorAll(".profile-document-selector button")][1].click();
  assert.equal(
    overflow.querySelector("textarea").getAttribute("aria-label"),
    "ORIENTATION.md",
  );
  await mount("dreams");
  assert.equal(root.querySelectorAll("form").length, 1);
  const prompt = root.querySelector("textarea");
  prompt.value = "Dream only";
  prompt.dispatchEvent(event(d, "input"));
  assert.equal(await draft.save(), true);
  assert.ok(
    calls
      .filter(([, i]) => i.method === "PUT")
      .at(-1)[0]
      .endsWith("/dreams/configuration"),
  );
  await mount("profile-documents");
  assert.equal(
    overflow.querySelector("textarea").getAttribute("aria-label"),
    "ORIENTATION.md",
  );
  cleanup();
});

test("document and resident choices stay put when host rejects navigation", async () => {
  const h = await avatarEditor({
    section: "profile-documents",
    navigate: () => {},
  });
  const buttons = h.root.querySelectorAll(".profile-document-selector button");
  const input = h.root.querySelector("textarea");
  input.value = "Unsaved";
  input.dispatchEvent(event(h.d, "input"));
  buttons[1].click();
  assert.equal(h.root.querySelector("textarea"), input);
  assert.equal(buttons[0].getAttribute("aria-pressed"), "true");
  const picker = h.root.querySelector(
    '.menagerie-inventory button[aria-label="Gerald"]',
  );
  picker.click();
  assert.equal(picker.getAttribute("aria-pressed"), "true");
  assert.equal(h.draft.dirty, true);
  h.draft.discard();
  assert.equal(input.value, "Colors");
  h.cleanup();
});
