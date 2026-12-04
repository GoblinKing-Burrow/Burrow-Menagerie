import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { mountSettings } from "../ui/settings.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
const agents = [
  { id: "hatchet", name: "Hatchet", enabled: true },
  { id: "smatchet", name: "Smatchet", enabled: true },
  { id: "retired", name: "Retired goblin", enabled: false },
];
function fixture({
  ownerAgentId,
  section = "details",
  creating = false,
  directory,
} = {}) {
  const dom = new JSDOM('<div id="primary"></div><div id="overflow"></div>');
  globalThis.document = dom.window.document;
  const primary = document.querySelector("#primary"),
    overflow = document.querySelector("#overflow");
  const calls = [];
  let draft, selector;
  let resident = {
    agentId: "fixture",
    name: "Fixture resident",
    ownerAgentId,
    soul: "Independent",
    orientation: "A resident",
    capabilities: { a2a: true, forge: true },
    visibility: { agents: true },
  };
  const surface = (node) => ({
    replaceChildren: (...children) => node.replaceChildren(...children),
    clear: () => node.replaceChildren(),
  });
  const cleanup = mountSettings({
    section,
    selectedAgentId: creating ? "" : "fixture",
    primary: surface(primary),
    overflow: surface(overflow),
    navigate: (proceed) => proceed(),
    confirm: async () => true,
    setDraft: (value) => {
      draft = value;
    },
    setEntitySelector: (value) => {
      selector = value;
    },
    api: async (path, init) => {
      calls.push({
        path,
        method: init.method,
        body: init.body && JSON.parse(init.body),
      });
      if (path === "/owner-agents")
        return directory ? directory() : { ok: true, agents };
      if (path === "/models")
        return { ok: true, models: [{ connectionId: "conn", model: "model" }] };
      if (init.method === "PUT" || init.method === "POST") {
        resident = { ...resident, ...JSON.parse(init.body) };
        return { ok: true, resident };
      }
      if (path === "/residents") return { ok: true, residents: [resident] };
      if (path.endsWith("/reference-image"))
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
  const change = (control, value) => {
    control.value = value;
    control.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  };
  return {
    primary,
    overflow,
    calls,
    cleanup,
    change,
    get owner() {
      return primary.querySelector('select[aria-label="Owner"]');
    },
    get draft() {
      return draft;
    },
    get selector() {
      return selector;
    },
    get writes() {
      return calls.filter((c) => ["POST", "PUT"].includes(c.method));
    },
  };
}

test("legacy unowned resident remains independent; owner draft saves explicitly and discards in Details", async () => {
  const h = fixture();
  try {
    await tick();
    assert.equal(h.owner.value, "");
    assert.equal(h.owner.options[0].textContent, "Independent resident");
    assert.equal(h.draft.dirty, false);
    assert.deepEqual(
      [...h.owner.options].map((o) => o.value),
      ["", "hatchet", "smatchet"],
    );
    h.change(h.owner, "smatchet");
    assert.equal(h.draft.dirty, true);
    assert.equal(h.writes.length, 0);
    h.draft.discard();
    assert.equal(h.owner.value, "");
    assert.equal(h.draft.dirty, false);
    h.change(h.owner, "hatchet");
    assert.equal(await h.draft.save(), true);
    assert.equal(h.writes[0].body.ownerAgentId, "hatchet");
    assert.equal(h.writes[0].path, "/residents/fixture");
    assert.equal("soul" in h.writes[0].body, false);
    h.change(h.owner, "");
    assert.equal(await h.draft.save(), true);
    assert.equal(h.writes[1].body.ownerAgentId, null);
  } finally {
    h.cleanup();
  }
});

for (const ownerAgentId of ["retired", "missing-owner"]) {
  test(`saved ${ownerAgentId} is displayed, preserved, not newly selectable`, async () => {
    const h = fixture({ ownerAgentId });
    try {
      await tick();
      assert.equal(h.owner.value, ownerAgentId);
      assert.equal(h.owner.selectedOptions[0].disabled, true);
      assert.match(
        h.owner.selectedOptions[0].textContent,
        ownerAgentId === "retired"
          ? /Retired goblin \(disabled\)/
          : /Unavailable owner · missing-owner/,
      );
      h.change(
        h.primary.querySelector('[aria-label="Displayed name"]'),
        "New name",
      );
      assert.equal(await h.draft.save(), true);
      assert.equal(h.writes[0].body.ownerAgentId, ownerAgentId);
      h.change(h.owner, "smatchet");
      h.draft.discard();
      assert.equal(h.owner.value, ownerAgentId);
      h.change(h.owner, "smatchet");
      assert.equal(await h.draft.save(), true);
      assert.equal(
        h.owner.querySelector(`option[value="${ownerAgentId}"]`),
        null,
      );
    } finally {
      h.cleanup();
    }
  });
}

test("directory failure is local; other Details edits preserve owner and retry keeps drafts", async () => {
  let fail = true;
  const h = fixture({
    ownerAgentId: "hatchet",
    directory: async () => {
      if (fail) throw new Error("Offline");
      return { ok: true, agents };
    },
  });
  try {
    await tick();
    assert.equal(h.owner.disabled, true);
    assert.equal(h.owner.value, "hatchet");
    assert.match(h.primary.textContent, /Owner directory unavailable/);
    h.change(
      h.primary.querySelector('[aria-label="Displayed name"]'),
      "Pending name",
    );
    assert.equal(await h.draft.save(), true);
    assert.equal(h.writes[0].body.ownerAgentId, "hatchet");
    h.change(
      h.primary.querySelector('[aria-label="Displayed name"]'),
      "Keep this draft",
    );
    fail = false;
    [...h.primary.querySelectorAll("button")]
      .find((b) => b.textContent === "Retry loading owners")
      .click();
    await tick();
    assert.equal(h.owner.disabled, false);
    assert.equal(h.owner.value, "hatchet");
    assert.equal(
      h.primary.querySelector('[aria-label="Displayed name"]').value,
      "Keep this draft",
    );
    assert.equal(h.draft.dirty, true);
    h.draft.discard();
    assert.equal(
      h.primary.querySelector('[aria-label="Displayed name"]').value,
      "Pending name",
    );
  } finally {
    h.cleanup();
  }
});

test("pending directory never blanks an owner or marks draft dirty", async () => {
  let resolve;
  const h = fixture({
    ownerAgentId: "hatchet",
    directory: () =>
      new Promise((r) => {
        resolve = r;
      }),
  });
  try {
    await tick();
    assert.equal(h.owner.value, "hatchet");
    assert.equal(h.draft.dirty, false);
    h.change(
      h.primary.querySelector('[aria-label="Displayed name"]'),
      "While loading",
    );
    assert.equal(await h.draft.save(), true);
    assert.equal(h.writes[0].body.ownerAgentId, "hatchet");
    resolve({ ok: true, agents });
    await tick();
    assert.equal(h.owner.value, "hatchet");
    assert.equal(h.draft.dirty, false);
  } finally {
    h.cleanup();
  }
});

for (const section of ["profile-documents", "dreams"]) {
  test(`${section} never depends on owner directory and writes no ownership`, async () => {
    const h = fixture({
      section,
      ownerAgentId: "hatchet",
      directory: () => {
        throw new Error("Offline");
      },
    });
    try {
      await tick();
      assert.equal(h.owner, null);
      assert.equal(
        h.calls.some((c) => c.path === "/owner-agents"),
        false,
      );
      const input =
        section === "profile-documents"
          ? h.overflow.querySelector("textarea")
          : h.primary.querySelector("textarea");
      assert.ok(input);
      h.change(input, "Changed content");
      assert.equal(await h.draft.save(), true);
      assert.equal("ownerAgentId" in h.writes[0].body, false);
    } finally {
      h.cleanup();
    }
  });
}

for (const ownerAgentId of [null, "smatchet"]) {
  test(`new resident supports ${ownerAgentId || "independent"} ownership without an immediate write`, async () => {
    const h = fixture({ creating: true });
    try {
      await tick();
      h.change(
        h.primary.querySelector('[aria-label="Resident ID"]'),
        "new-resident",
      );
      h.change(
        h.primary.querySelector('[aria-label="Displayed name"]'),
        "New resident",
      );
      h.primary.querySelector(".menagerie-model-picker").value = JSON.stringify(
        ["conn", "model"],
      );
      h.change(h.owner, ownerAgentId || "");
      assert.equal(h.writes.length, 0);
      assert.equal(await h.draft.save(), true);
      assert.equal(h.writes[0].method, "POST");
      assert.equal(h.writes[0].body.ownerAgentId, ownerAgentId);
    } finally {
      h.cleanup();
    }
  });
}

test("late directory completion cannot populate a switched or unmounted editor", async () => {
  const resolves = [];
  const h = fixture({
    ownerAgentId: "hatchet",
    directory: () => new Promise((r) => resolves.push(r)),
  });
  await tick();
  const oldOwner = h.owner;
  h.selector.onAdd();
  await tick();
  assert.notEqual(h.owner, oldOwner);
  resolves[0]({ ok: true, agents });
  await tick();
  assert.equal(oldOwner.disabled, true);
  assert.equal(h.owner.disabled, true);
  h.cleanup();
  resolves[1]({ ok: true, agents });
  await tick();
  assert.equal(h.primary.textContent, "");
});

for (const result of [{ ok: true }, { ok: true, agents: [null] }]) {
  test("malformed directory fails locally without clearing saved ownership", async () => {
    const h = fixture({
      ownerAgentId: "hatchet",
      directory: async () => result,
    });
    try {
      await tick();
      assert.equal(h.owner.value, "hatchet");
      assert.equal(h.owner.disabled, true);
      assert.equal(h.draft.dirty, false);
      h.change(
        h.primary.querySelector('[aria-label="Displayed name"]'),
        "Still editable",
      );
      assert.equal(await h.draft.save(), true);
      assert.equal(h.writes[0].body.ownerAgentId, "hatchet");
    } finally {
      h.cleanup();
    }
  });
}
