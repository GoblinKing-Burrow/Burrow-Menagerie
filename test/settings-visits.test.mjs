import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { activate, MOD_ID } from "../server/index.mjs";
import { fakeVisitAgents } from "./visit-fixture.mjs";
import { mountSettings, settingsSections } from "../ui/settings.js";

const defaults = {
  enabled: false,
  minRunMinutes: 20,
  chancePercent: 25,
  cooldownMinutes: 240,
};
const tick = () => new Promise((r) => setTimeout(r, 10));
async function until(check) {
  for (let i = 0; i < 80; i++) {
    if (check()) return;
    await tick();
  }
  assert.fail("Visit settings did not settle");
}
function fixture(override, modern = true) {
  const dom = new JSDOM(
    '<div id="primary"></div><div id="overflow">stale</div>',
  );
  globalThis.document = dom.window.document;
  const primary = document.querySelector("#primary"),
    overflow = document.querySelector("#overflow");
  const surface = (node) => ({
    replaceChildren: (...n) => node.replaceChildren(...n),
    clear: () => node.replaceChildren(),
  });
  let draft;
  const selectorUpdates = [];
  const calls = [];
  const cleanup = mountSettings({
    modId: "burrow-menagerie",
    section: "autonomous-visits",
    selectedAgentId: "kerning",
    primary: surface(primary),
    overflow: surface(overflow),
    navigate: (fn) => {
      if (!draft?.dirty) fn();
    },
    confirm: async () => true,
    setDraft: (v) => {
      draft = v;
    },
    ...(modern
      ? {
          setEntitySelector: (v) => {
            selectorUpdates.push(v);
          },
        }
      : {}),
    api: async (path, init) => {
      calls.push({ path, ...init });
      if (path !== "/social-visits/settings")
        throw new Error("Unexpected resident/model API: " + path);
      return override
        ? override(path, init)
        : { ok: true, configuration: { ...defaults } };
    },
  });
  const input = (key) =>
    primary.querySelector(
      key === "enabled"
        ? 'input[type="checkbox"]'
        : `input[aria-label="${{ minRunMinutes: "Minimum work duration (minutes)", chancePercent: "Visit chance (%)", cooldownMinutes: "Time between visits (minutes)" }[key]}"]`,
    );
  return {
    dom,
    primary,
    overflow,
    cleanup,
    calls,
    input,
    get draft() {
      return draft;
    },
    selectorUpdates,
    edit(key, value) {
      const x = input(key);
      if (key === "enabled") x.checked = value;
      else x.value = String(value);
      x.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    },
    button(text) {
      return [...primary.querySelectorAll("button")].find(
        (b) => b.textContent === text,
      );
    },
  };
}
for (const modern of [true, false])
  test(`global settings load off defaults, without resident UI/APIs (${modern ? "current" : "older"} host)`, async () => {
    const h = fixture(undefined, modern);
    try {
      await until(() => h.input("enabled"));
      assert.equal(
        settingsSections.find((s) => s.id === "autonomous-visits").layout,
        "form",
      );

      const description = h.primary.querySelector("form .settings-description").textContent;
      assert.match(description, /Each goblin’s time adds up across completed work runs toward the minimum/);
      assert.match(description, /Group Chat, scheduled work and workflow continuations count/);
      assert.match(description, /Idle time and visits do not/);
      assert.equal(h.input("enabled").checked, false);
      for (const key of ["minRunMinutes", "chancePercent", "cooldownMinutes"])
        assert.equal(h.input(key).value, String(defaults[key]));
      assert.equal(h.draft.dirty, false);
      assert.equal(h.button("Save visit settings").disabled, true);
      assert.equal(
        h.primary.querySelector(".menagerie-inventory"),
        null,
      );
      assert.equal(h.primary.querySelector("select"), null);
      assert.deepEqual(h.selectorUpdates, []);
      assert.equal(h.overflow.textContent, "");
      assert.equal(h.calls.length, 1);
      assert.equal(h.calls[0].method, "GET");
    } finally {
      h.cleanup();
      h.dom.window.close();
    }
  });

test("toggle and thresholds stage, shared/local discard restores, shared Save sends only global fields", async () => {
  const h = fixture();
  try {
    await until(() => h.input("enabled"));
    h.edit("enabled", true);
    h.edit("minRunMinutes", 45);
    h.edit("chancePercent", 75);
    h.edit("cooldownMinutes", 360);
    assert.equal(h.draft.dirty, true);
    assert.equal(h.calls.length, 1, "editing must not autosave or visit");
    h.draft.discard();
    assert.equal(h.input("enabled").checked, false);
    assert.equal(h.input("minRunMinutes").value, "20");
    assert.equal(h.draft.dirty, false);
    h.edit("enabled", true);
    h.button("Discard changes").click();
    assert.equal(h.draft.dirty, false);
    h.edit("enabled", true);
    h.edit("minRunMinutes", 0);
    h.edit("chancePercent", 100);
    h.edit("cooldownMinutes", 600000);
    assert.equal(await h.draft.save(), true);
    assert.deepEqual(JSON.parse(h.calls[1].body), {
      enabled: true,
      minRunMinutes: 0,
      chancePercent: 100,
      cooldownMinutes: 600000,
    });
    assert.equal(h.calls[1].method, "PUT");
    assert.equal(h.draft.dirty, false);
    h.edit("chancePercent", 0);
    h.draft.discard();
    assert.equal(h.input("chancePercent").value, "100");
  } finally {
    h.cleanup();
    h.dom.window.close();
  }
});

test("invalid blank, negative, fractional and over-100 chance drafts never PUT", async () => {
  const h = fixture();
  try {
    await until(() => h.input("enabled"));
    for (const [key, value] of [
      ["minRunMinutes", ""],
      ["minRunMinutes", -1],
      ["minRunMinutes", 0.5],
      ["cooldownMinutes", -1],
      ["cooldownMinutes", 1.5],
      ["chancePercent", 101],
      ["chancePercent", -1],
      ["chancePercent", 1.5],
    ]) {
      h.edit(key, value);
      assert.equal(await h.draft.save(), false, `${key}=${value}`);
      assert.equal(h.draft.dirty, true);
      h.draft.discard();
    }
    assert.equal(h.calls.length, 1);
  } finally {
    h.cleanup();
    h.dom.window.close();
  }
});

test("failed GET has retry rather than writable defaults; successful retry loads saved values", async () => {
  let attempts = 0;
  const h = fixture(() =>
    ++attempts === 1
      ? { ok: false, error: "Settings offline" }
      : {
          ok: true,
          configuration: { ...defaults, enabled: true, chancePercent: 10 },
        },
  );
  try {
    await until(() => h.button("Retry loading visit settings"));
    assert.equal(h.input("enabled"), null);
    assert.equal(h.draft.dirty, false);
    assert.match(
      h.primary.querySelector('[role="alert"]').textContent,
      /Settings offline/,
    );
    h.button("Retry loading visit settings").click();
    await until(() => h.input("enabled"));
    assert.equal(h.input("enabled").checked, true);
    assert.equal(h.input("chancePercent").value, "10");
    assert.equal(h.primary.querySelector('[role="alert"]'), null);
    assert.equal(h.calls.length, 2);
  } finally {
    h.cleanup();
    h.dom.window.close();
  }
});

test("malformed GET cannot silently replace saved settings with defaults", async () => {
  const h = fixture(() => ({ ok: true, configuration: { enabled: false } }));
  try {
    await until(() => h.button("Retry loading visit settings"));
    assert.equal(h.input("enabled"), null);
    assert.match(h.primary.textContent, /Invalid visit settings response/);
  } finally {
    h.cleanup();
    h.dom.window.close();
  }
});

test("failed PUT retains draft for retry and busy save cannot duplicate PUT or discard", async () => {
  let resolvePut,
    count = 0;
  const h = fixture((path, init) => {
    if (init.method === "GET") return { ok: true, configuration: { ...defaults } };
    count++;
    if (count === 1) return { ok: false, error: "Save unavailable" };
    return new Promise((resolve) => {
      resolvePut = resolve;
    });
  });
  try {
    await until(() => h.input("enabled"));
    h.edit("enabled", true);
    assert.equal(await h.draft.save(), false);
    assert.equal(h.draft.dirty, true);
    assert.equal(h.input("enabled").checked, true);
    assert.match(h.primary.textContent, /Save unavailable/);
    const pending = h.draft.save();
    assert.equal(h.draft.busy, true);
    h.draft.discard();
    assert.equal(h.input("enabled").checked, true);
    assert.equal(await h.draft.save(), false);
    assert.equal(count, 2);
    resolvePut({ ok: true, configuration: { ...defaults, enabled: true } });
    assert.equal(await pending, true);
    assert.equal(h.draft.busy, false);
    assert.equal(h.draft.dirty, false);
  } finally {
    h.cleanup();
    h.dom.window.close();
  }
});

test("pending GET cannot mount controls or republish draft after unmount", async () => {
  let finish;
  const h = fixture(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await until(() => finish);
  h.cleanup();
  finish({ ok: true, configuration: { ...defaults } });
  await tick();
  assert.equal(h.primary.textContent, "");
  assert.equal(h.draft, null);
  assert.equal(h.calls[0].signal.aborted, true);
  h.dom.window.close();
});

test("activate(adapter) GET/PUT configuration is consumed by mountSettings and survives remount", async () => {
  // Only platform capabilities are doubles. The registered adapter routes,
  // validation, durable store and response bodies below are production code.
  const stored = new Map(), routes = new Map(), responses = [];
  let writes = 0;
  await activate({
    id: MOD_ID,
    settings: {
      async get(key, fallback) { return structuredClone(stored.get(key) ?? fallback); },
      async set(key, value) { writes++; stored.set(key, structuredClone(value)); },
    },
    agents: {
      ...fakeVisitAgents,
      owned: {
        async list() { return []; },
        async read() { throw new Error("Unexpected resident read"); },
        async create() { throw new Error("Unexpected resident create"); },
        async update() { throw new Error("Unexpected resident update"); },
      },
      context: { register() {}, registerShared() {} },
    },
    tools: { register() {} },
    api: Object.fromEntries(["get", "post", "put", "delete"].map(method =>
      [method, (path, handler) => routes.set(`${method.toUpperCase()} ${path}`, handler)])),
  });
  writes = 0; // Exclude activation initialization; observe settings-route writes.
  const api = async (path, init) => {
    const handler = routes.get(`${init.method} ${path}`);
    assert.equal(typeof handler, "function", "UI must use a registered adapter route");
    const result = await handler({
      auth: { enabled: true, authenticated: true },
      ...(init.body ? { body: JSON.parse(init.body) } : {}),
    });
    assert.equal(result.status, 200);
    assert.deepEqual(Object.keys(result.body).sort(), ["configuration", "ok"]);
    responses.push(structuredClone(result.body));
    return result.body; // No mapping to a mock-specific envelope.
  };
  let h = fixture(api);
  try {
    await until(() => h.input("enabled"));
    assert.equal(h.input("enabled").checked, false);
    for (const key of ["minRunMinutes", "chancePercent", "cooldownMinutes"])
      assert.equal(h.input(key).value, String(defaults[key]));
    assert.equal(writes, 0, "GET is read-only");
    h.edit("enabled", true);
    h.edit("minRunMinutes", 37);
    h.edit("chancePercent", 61);
    h.edit("cooldownMinutes", 511);
    assert.equal(await h.draft.save(), true);
    const expected = { enabled: true, minRunMinutes: 37, chancePercent: 61, cooldownMinutes: 511 };
    assert.deepEqual(responses[1], { ok: true, configuration: expected });
    assert.equal(h.draft.dirty, false);
    assert.equal(writes, 1);
    h.cleanup(); h.dom.window.close();
    h = fixture(api);
    await until(() => h.input("enabled"));
    assert.equal(h.input("enabled").checked, true);
    for (const key of ["minRunMinutes", "chancePercent", "cooldownMinutes"])
      assert.equal(h.input(key).value, String(expected[key]));
    assert.equal(h.draft.dirty, false);
    assert.deepEqual(responses[2], { ok: true, configuration: expected });
    assert.equal(writes, 1, "remount does not persist or dispatch anything");
  } finally {
    h.cleanup(); h.dom.window.close();
  }
});
