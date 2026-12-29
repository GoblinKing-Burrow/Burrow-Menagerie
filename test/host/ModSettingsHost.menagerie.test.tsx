import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ConfirmProvider } from "../../app/ConfirmDialog";
import { UnsavedChangesProvider } from "../../app/UnsavedChanges";
import { ModSettingsHost } from "./ModSettingsHost";
import baseCss from "../../styles/base.css?raw";
import foundationCss from "./settingsFoundation.css?raw";
import settingsCss from "./settings.css?raw";
import workspaceCss from "./settingsWorkspace.css?raw";
import normalizedCss from "./normalizedWorkspace.css?raw";
import pickerCss from "./agentToolbarPicker.css?raw";
const nodes: HTMLElement[] = [];
afterEach(() => {
  cleanup();
  nodes.splice(0).forEach((n) => n.remove());
  vi.unstubAllGlobals();
});
const resident = (i: number) => ({
  agentId: `resident-${i}`,
  name: i === 0 ? "Gerald" : `Resident ${i + 1} with a long descriptive name`,
  soul: "An inquisitive resident.",
  orientation: "Explore thoughtfully.",
  capabilities: { a2a: true, forge: true },
  visibility: { agents: false },
  modelConnectionId: "conn",
  model: "model",
});
const configuration = {
  enabled: false,
  cron: "0 2 * * *",
  prompt: "Reflect on your day.",
  modelConnectionId: null,
  model: null,
};
function fixture(
  override?: (
    path: string,
    init?: RequestInit,
  ) => Response | Promise<Response> | undefined,
) {
  const style = document.createElement("style");
  // JSDOM does not resolve var() in background/border shorthands. Resolve only
  // the default theme's actual primitive tokens, leaving selectors/cascade intact.
  const rootTheme = baseCss.match(/:root\s*\{([\s\S]*?)\}/)![1];
  const tokens = Object.fromEntries(
    [...rootTheme.matchAll(/(--[\w-]+):\s*(#[\da-f]+);/gi)].map((m) => [
      m[1],
      m[2],
    ]),
  );
  style.textContent = (
    baseCss +
    foundationCss +
    settingsCss +
    workspaceCss +
    normalizedCss + pickerCss
  ).replace(
    /var\((--[\w-]+)\)/g,
    (original, token) => tokens[token] || original,
  );
  document.head.append(style);
  nodes.push(style);
  const shell = document.createElement("main");
  shell.className = "settings-blank-slate settings-fidgit has-agent-selector";
  const workspace = document.createElement("div");
  workspace.className =
    "settings-content-workspace settings-content-extension settings-content-normalized";
  workspace.dataset.composition = "extension";
  const primary = document.createElement("section"),
    overflow = document.createElement("section"),
    nav = document.createElement("nav");
  primary.className = "settings-blank-column settings-prototype-configuration";
  overflow.className = "settings-blank-column settings-prototype-overflow";
  workspace.append(primary, overflow);
  const selector = document.createElement("div");
  selector.className = "settings-prototype-agent-selector";
  nav.className = "settings-blank-column settings-prototype-sections";
  shell.append(selector, nav, workspace);
  document.body.append(shell);
  nodes.push(shell);
  const people = Array.from({ length: 24 }, (_, i) => resident(i));
  const requests = vi.fn(async (url: unknown, init?: RequestInit) => {
    const path = String(url).replace("/api/mods/burrow-menagerie", "");
    const custom = override?.(path, init);
    if (custom) return custom;
    let body: any;
    if (path === "/models")
      body = {
        models: [{ connectionId: "conn", model: "model", label: "Model" }],
      };
    else if (path === "/residents") body = { residents: people };
    else if (path === "/owner-agents") body = { agents: [] };
    else if (path.endsWith("/reference-image")) body = { referenceImage: null };
    else if (path.endsWith("/dreams/configuration")) body = { configuration };
    else if (path.endsWith("/dreams/run")) body = { run: { id: "receipt" } };
    else {
      const person = people.find((p) => path === `/residents/${p.agentId}`);
      if (!person) throw new Error(path);
      if (init?.method === "PUT")
        Object.assign(person, JSON.parse(String(init.body)));
      body = { resident: person, dreamConfiguration: configuration };
    }
    return new Response(JSON.stringify({ ok: true, ...body }), {
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", requests);
  const view = render(
    <ConfirmProvider>
      <UnsavedChangesProvider>
        <ModSettingsHost
          modId="burrow-menagerie"
          settingsUrl="../../../scripts/menagerie-settings-fixture/settings.js"
          agents={[]}
          selectedAgentId="resident-0"
          onAgentsChanged={async () => {}}
          navigationTarget={nav}
          overflowTarget={overflow}
          selectorTarget={selector}
        />
      </UnsavedChangesProvider>
    </ConfirmProvider>,
    { container: primary },
  );
  return { shell, workspace, primary, overflow, nav, selector, requests, ...view };
}
it("uses actual normalized host styling for both surfaces and every view without nested cards or stretched actions", async () => {
  const h = fixture();
  await screen.findByRole("heading", { name: "Resident details" });
  const host = h.primary.querySelector(".mod-settings-mount");
  const classes = h.workspace.className;
  await waitFor(() => expect(h.primary.querySelectorAll(".menagerie-resident-choice")).toHaveLength(24));
  expect(h.workspace.querySelector(".agent-toolbar")).toBeNull();
  expect(h.selector.childElementCount).toBe(0);
  expect(h.primary.querySelectorAll(".operator-profile.agent-profile")).toHaveLength(2);
  expect(h.primary.querySelector(".menagerie-reference .agent-avatar-preview")).toBeTruthy();
  expect(h.overflow.textContent).toBe("");
  const check = () => {
    expect(h.workspace.className).toBe(classes);
    expect(h.primary.querySelector(".mod-settings-mount")).toBe(host);
    for (const target of [h.primary, h.overflow]) {
      const owned = target.querySelector(
        ".mod-settings-surface",
      )!.firstElementChild!;
      if (!owned) continue;
      expect(owned.classList.contains("settings-content-standard")).toBe(true);
      expect(getComputedStyle(owned).overflow).toBe("visible");
    }
    for (const section of h.workspace.querySelectorAll(".setting-section")) {
      expect(section.querySelector(".setting-section")).toBeNull();
      const css = getComputedStyle(section);
      expect(css.paddingTop).toBe("0px");
      expect(css.borderTopWidth).toBe("0px");
      expect(css.backgroundColor).toBe("rgba(0, 0, 0, 0)");
    }
    for (const row of h.workspace.querySelectorAll(".card-actions")) {
      expect(getComputedStyle(row).display).toBe("flex");
      expect(getComputedStyle(row).flexWrap).toBe("wrap");
    }
  };
  check();
  const owned = h.primary.querySelector(
    ".mod-settings-surface",
  )!.firstElementChild!;
  const ownedClasses = owned.className;
  owned.className = "";
  expect(
    getComputedStyle(h.primary.querySelector(".setting-section")!).paddingTop,
  ).not.toBe("0px");
  owned.className = ownedClasses;
  expect(screen.queryByRole("button", { name: "Reference image" })).toBeNull();
  expect(h.primary.querySelector(".menagerie-reference")).toBeTruthy();
  for (const label of ["Profile documents", "Dreams", "Details"]) {
    fireEvent.click(within(h.nav).getByRole("button", { name: label }));
    await screen.findByRole("heading", { name: label === "Details" ? "Resident details" : label });
    await waitFor(() => check());
    expect(host?.getAttribute("data-settings-layout")).toBe(label === "Profile documents" ? "document" : "form-wide");
  }
  fireEvent.click(within(h.nav).getByRole("button", { name: "Profile documents" }));
  await screen.findByRole("textbox", { name: "SOUL.md" });
  expect(h.primary.querySelector(".profile-document-selector")).toBeTruthy();
  expect(h.overflow.querySelector(".profile-document-overflow")).toBeTruthy();
  fireEvent.click(within(h.primary).getByRole("button", { name: "ORIENTATION.md" }));
  expect(screen.getByRole("textbox", { name: "ORIENTATION.md" })).toBeTruthy();
  expect(h.workspace.textContent).not.toMatch(/Light (Dream|Orientation)/);
});
it("protects resident edits with real Stay, failed Save, and Discard across view navigation", async () => {
  fixture((p, init) =>
    p === "/residents/resident-0" && init?.method === "PUT"
      ? new Response(
          JSON.stringify({ ok: false, error: "Could not save resident" }),
          { headers: { "content-type": "application/json" } },
        )
      : undefined,
  );
  await screen.findByRole("heading", { name: "Resident details" });
  fireEvent.input(screen.getByRole("textbox", { name: "Displayed name" }), {
    target: { value: "Changed" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Dreams" }));
  await screen.findByRole("alertdialog");
  fireEvent.click(screen.getByRole("button", { name: "Stay" }));
  expect(
    screen.getByRole("textbox", { name: "Displayed name" }),
  ).toHaveProperty("value", "Changed");
  fireEvent.click(screen.getByRole("button", { name: "Dreams" }));
  await screen.findByRole("alertdialog");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(
    screen.getByRole("textbox", { name: "Displayed name" }),
  ).toHaveProperty("value", "Changed");
  expect(screen.getByRole("alert").textContent).toContain("Could not save");
  fireEvent.click(screen.getByRole("button", { name: "Dreams" }));
  await screen.findByRole("alertdialog");
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Discard" }));
  await screen.findByRole("checkbox", { name: "Scheduled Dreams" });
  expect(
    screen.queryByRole("textbox", { name: "Displayed name" }),
  ).toBeNull();
});
it("saves inherited Dream model as null/null and keeps Run now separate from an edited configuration", async () => {
  const h = fixture();
  await screen.findByRole("heading", { name: "Resident details" });
  fireEvent.click(screen.getByRole("button", { name: "Dreams" }));
  await screen.findByRole("combobox", { name: "Dream Provider" });
  expect(
    screen.getByRole("combobox", { name: "Dream Provider" }),
  ).toHaveProperty("value", "");
  fireEvent.input(screen.getByRole("textbox", { name: "Reflection prompt" }), {
    target: { value: "New reflection" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Run Dream now" }));
  await screen.findByText(/Dream queued/);
  expect(
    h.requests.mock.calls.filter(
      ([u, i]) =>
        String(u).endsWith("/dreams/configuration") && i?.method === "PUT",
    ),
  ).toHaveLength(0);
  fireEvent.click(
    screen.getByRole("button", { name: "Save changes" }),
  );
  await waitFor(() =>
    expect(
      h.requests.mock.calls.filter(
        ([u, i]) =>
          String(u).endsWith("/dreams/configuration") && i?.method === "PUT",
      ),
    ).toHaveLength(1),
  );
  const call = h.requests.mock.calls.find(
    ([u, i]) =>
      String(u).endsWith("/dreams/configuration") && i?.method === "PUT",
  )!;
  expect(JSON.parse(String(call[1]?.body))).toEqual({
    ...configuration,
    prompt: "New reflection",
  });
});

it("themes Soul, Orientation and Dream prompt through native fields without restoring cards", async () => {
  const h = fixture();
  await screen.findByRole("heading", { name: "Resident details" });
  const luminance = (hex: string) => {
    const rgb = hex
      .trim()
      .replace("#", "")
      .match(/.{2}/g)!
      .map((x) => parseInt(x, 16) / 255);
    const linear = rgb.map((x) =>
      x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4,
    );
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  };
  const theme = getComputedStyle(document.documentElement);
  const foreground = luminance(theme.getPropertyValue("--text"));
  const background = luminance(theme.getPropertyValue("--surface-input"));
  expect(
    (Math.max(foreground, background) + 0.05) /
      (Math.min(foreground, background) + 0.05),
  ).toBeGreaterThanOrEqual(4.5);
  for (const [view, label] of [
    ["Profile documents", "SOUL.md"],
    ["Profile documents", "ORIENTATION.md"],
    ["Dreams", "Reflection prompt"],
  ]) {
    fireEvent.click(screen.getByRole("button", { name: view }));
    await screen.findByRole("heading", { name: view });
    if (view === "Profile documents")
      await screen.findByRole("button", { name: label });
    if (view === "Profile documents")
      fireEvent.click(screen.getByRole("button", { name: label }));
    const textarea = await screen.findByRole("textbox", {
      name: label,
    }) as HTMLTextAreaElement;
    const css = getComputedStyle(textarea);
    expect(css.backgroundColor).toBe("rgb(16, 17, 21)");
    expect(css.color).toBe("rgb(238, 238, 242)");
    expect(css.padding).toBe("8px");
    expect(css.borderTopWidth).toBe("1px");
    expect(css.borderTopStyle).toBe("solid");
    expect(css.borderTopColor).toBe("rgb(52, 53, 60)");
    expect(css.borderRadius).toBe("6px");
    textarea.focus();
    expect(document.activeElement).toBe(textarea);
    // Focus-visible modality is browser-owned; assert the actual shared rule
    // remains available instead of pretending JSDOM simulates keyboard pixels.
    expect(baseCss).toMatch(
      /textarea:focus-visible,[\s\S]*?outline: 2px solid var\(--accent\);/,
    );
    const form = textarea.closest("form")!;
    form.classList.remove("dream-settings-fields");
    if (view === "Dreams")
      expect(getComputedStyle(textarea).backgroundColor).not.toBe("rgb(16, 17, 21)");
    form.classList.add("dream-settings-fields");
    expect(getComputedStyle(textarea).backgroundColor).toBe("rgb(16, 17, 21)");
    expect(
      h.primary.querySelector(".setting-section .setting-section"),
    ).toBeNull();
    expect(
      getComputedStyle(h.primary.querySelector(".setting-section")!)
        .borderTopWidth,
    ).toBe("0px");
  }
});

it.each(["Details", "Profile documents", "Dreams"])(
  "exposes Add resident and opens creation from %s",
  async (section) => {
    const h = fixture();
    fireEvent.click(
      await screen.findByRole("button", { name: "Gerald" }),
    );
    await screen.findByRole("heading", { name: "Resident details" });
    fireEvent.click(within(h.nav).getByRole("button", { name: section }));
    await screen.findByRole("heading", {
      name: section === "Details" ? "Resident details" : section,
    });
    const inventory = screen.getByRole("complementary", { name: "Residents" });
    const add = within(inventory).getByRole("button", { name: "Add resident" });
    fireEvent.click(add);
    await screen.findByRole("textbox", { name: "Resident ID" });
    expect(
      within(h.nav)
        .getByRole("button", { name: "Details" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(h.overflow.textContent).toBe("");
    expect(
      h.requests.mock.calls.some(([, init]) => init?.method === "POST"),
    ).toBe(false);
  },
);

it.each(["Profile documents", "Dreams"])(
  "protects dirty %s before Add resident and updates selection only after acceptance",
  async (section) => {
    const h = fixture();
    fireEvent.click(
      await screen.findByRole("button", { name: "Gerald" }),
    );
    await screen.findByRole("heading", { name: "Resident details" });
    fireEvent.click(within(h.nav).getByRole("button", { name: section }));
    if (section === "Profile documents")
      fireEvent.click(await screen.findByRole("button", { name: "SOUL.md" }));
    const editor = await screen.findByRole("textbox", {
      name: section === "Dreams" ? "Reflection prompt" : "SOUL.md",
    });
    fireEvent.input(editor, { target: { value: "Unfinished" } });
    fireEvent.click(
      within(screen.getByRole("complementary", { name: "Residents" })).getByRole("button", { name: "Add resident" }),
    );
    await screen.findByRole("alertdialog");
    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    expect(editor).toHaveProperty("value", "Unfinished");
    expect(
      h.primary
        .querySelector('[aria-pressed="true"]')
        ?.getAttribute("data-resident-id"),
    ).toBe("resident-0");
    fireEvent.click(
      within(screen.getByRole("complementary", { name: "Residents" })).getByRole("button", { name: "Add resident" }),
    );
    await screen.findByRole("alertdialog");
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Discard" }));
    await screen.findByRole("textbox", { name: "Resident ID" });
    expect(h.primary.querySelector('.menagerie-resident-choice[aria-pressed="true"]')).toBeNull();
  },
);
