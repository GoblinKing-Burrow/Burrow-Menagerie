import {
  exceedsPoints,
  el,
  button,
  field,
  path,
  scope,
  modelSelector,
  modelValue,
} from "./shared.js";
export const settingsSections = [
  { id: "details", label: "Details", layout: "form-wide" },
  { id: "profile-documents", label: "Profile documents", layout: "document" },
  { id: "dreams", label: "Dreams", layout: "form-wide" },
  { id: "autonomous-visits", label: "Autonomous visits", layout: "form" },
];
function actionButton(text, onclick, variant = "secondary") {
  const action = button(text, onclick);
  action.className = `${variant} settings-action`;
  return action;
}

// Selection belongs to this browser document, not a mount. Host section changes
// remount imperative modules; never persist draft content or leak across windows.
const selections = new WeakMap();
export function mountSettings(ctx) {
  let session = selections.get(document);
  if (!session) selections.set(document, (session = new Map()));
  const key = ctx.modId || "burrow-menagerie";
  let selection = session.get(key);
  if (!selection || selection.external !== ctx.selectedAgentId) {
    selection = {
      external: ctx.selectedAgentId,
      residentId: ctx.selectedAgentId || "",
      document: "soul",
    };
    session.set(key, selection);
  }
  const section =
    ctx.section === "profile-documents" ||
    ctx.section === "dreams" ||
    ctx.section === "autonomous-visits"
      ? ctx.section
      : "details";
  const isDocuments = section === "profile-documents";
  const isVisits = section === "autonomous-visits";
  // Opt only mod-owned content into the shared flat section/action grammar.
  // The host retains ownership of pane tracks, scrolling and mount targets.
  const surface = () =>
    el("div", {
      className: "settings-content-normalized settings-content-standard",
      style: "overflow:visible",
    });
  const root = surface();
  const heading = el("h2", { text: "New resident" });
  const status = el("p", {
    className: "settings-status",
    role: "status",
    "aria-live": "polite",
  });
  const body = el("div");
  const node = el(
    "section",
    { className: "setting-section menagerie" },
    heading,
    status,
    body,
  );
  root.append(node);
  ctx.primary.replaceChildren(root);
  if (
    !["navigate", "setDraft", "confirm"].every(
      (k) => typeof ctx[k] === "function",
    )
  ) {
    status.textContent =
      "Update Burrow to edit residents safely (shared navigation and draft APIs required).";
    return () => ctx.primary.clear();
  }
  const s = scope(ctx.api, status);
  let models = [],
    revision = 0,
    selectedId = "",
    loadedResidentId = null,
    scopes = [],
    immediate = false;
  const list = el("div", { className: "menagerie-resident-list" });
  const add = actionButton("Add resident", addResident);
  add.disabled = true;
  const detail = el("div", { className: "menagerie-editor" });
  body.append(detail);
  if (!isVisits) {
    root.classList.add(
      isDocuments ? "menagerie-document-navigation" : "menagerie-resident-workspace",
    );
    root.prepend(
      el(
        "aside",
        { className: "menagerie-inventory", "aria-label": "Residents" },
        el(
          "header",
          { className: "menagerie-inventory-heading" },
          el("h3", { text: "Residents" }),
          add,
        ),
        list,
      ),
    );
  }
  if (!isDocuments && ctx.overflow) ctx.overflow.replaceChildren(surface());
  node.append(
    el("style", {
      text: `.menagerie [hidden]{display:none!important}
.menagerie-editor{min-width:0}
.menagerie-documents textarea{resize:vertical}
.menagerie-document-editor{min-width:0}
.menagerie-resident-workspace{display:flex;flex-wrap:wrap;align-items:start;gap:var(--settings-pane-gap,20px);container-type:inline-size}
.menagerie-resident-workspace > :is(.menagerie,.menagerie-inventory){flex:1 0 100%;min-width:0}
.menagerie-inventory{display:grid;align-content:start;justify-items:start;gap:8px;min-width:0}
.menagerie-inventory-heading{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;width:100%}
.menagerie-inventory h3{margin:0}
.menagerie-resident-list{display:grid;align-content:start;gap:4px;width:100%;max-height:clamp(10rem,45vh,25rem);overflow:auto;padding:3px;box-sizing:border-box}
.menagerie-resident-list button{text-align:left;white-space:normal;overflow-wrap:anywhere}
.menagerie-document-navigation > .menagerie{margin-top:16px}
.menagerie-document-navigation .menagerie-resident-list{max-height:clamp(7rem,24vh,15rem)}
@container (min-width:540px){
  .menagerie-resident-workspace > .menagerie-inventory{flex:0 0 clamp(10rem,21cqi,14rem);padding-right:12px;border-right:1px solid var(--line-soft)}
  .menagerie-resident-workspace > .menagerie{flex:1 1 0}
  .menagerie-resident-workspace .menagerie-editor{max-width:55rem}
}
@container settings-workspace (max-width:639px){
  .settings-content-standard.menagerie-document-navigation{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
  .menagerie-document-navigation > .setting-section.menagerie{margin-top:0}
  .menagerie-document-navigation .menagerie-resident-list{max-height:7rem}
  .menagerie-document-navigation .menagerie .profile-document-selector{display:grid}
}
.settings-content-standard :is(.menagerie,.menagerie-inventory,.menagerie-document-editor) button:is(.secondary.settings-action,.danger.settings-action,.menagerie-resident-choice,.menagerie-document-choice){
  border:1px solid var(--line);border-radius:6px;background:var(--panel-2);padding:6px 10px
}
.settings-content-standard :is(.menagerie,.menagerie-inventory,.menagerie-document-editor) button:is(.secondary.settings-action,.danger.settings-action,.menagerie-resident-choice,.menagerie-document-choice):is(:hover,:focus-visible,[aria-pressed="true"]){
  border-color:var(--accent)
}
.settings-content-standard :is(.menagerie,.menagerie-inventory,.menagerie-document-editor) button[aria-pressed="true"]{background:var(--surface-input);font-weight:600}
.menagerie-capabilities{display:flex;flex-wrap:wrap;gap:12px 24px;margin:16px 0}
.menagerie-capabilities .settings-checkbox-row{display:flex;gap:8px;align-items:center}
.menagerie .menagerie-avatar input.avatar-file-input{width:1px;min-height:0;padding:0}
.menagerie .avatar-file-input{position:absolute;width:1px;height:1px;opacity:0}
.menagerie .menagerie-reference .settings-status:empty{display:none}
.menagerie .settings-status:empty{display:none}`,
    }),
  );
  const alive = (v) => !s.signal.aborted && v === revision;
  function publish() {
    if (s.signal.aborted) return;
    ctx.setDraft({
      dirty: scopes.some((x) => x.dirty()),
      busy: immediate || scopes.some((x) => x.busy),
      save: async () => {
        for (const x of scopes)
          if (x.dirty() && !(await x.save())) return false;
        publish();
        return !scopes.some((x) => x.dirty());
      },
      discard: () => {
        for (const x of scopes) x.discard();
        publish();
      },
    });
  }
  function bind(form, read, restore, write, label, v, onSaved = () => {}) {
    let baseline = JSON.stringify(read());
    const feedback = el("p", { className: "settings-status", role: "status" }),
      save = el("button", {
        type: "submit",
        text: typeof label === "function" ? label() : label,
        className: "primary settings-action",
      });
    const state = {
      busy: false,
      dirty: () => JSON.stringify(read()) !== baseline,
      discard: () => {
        if (state.busy || immediate || !alive(v)) return;
        restore(JSON.parse(baseline));
        feedback.textContent = "";
        update();
      },
      save: async () => {
        if (immediate || scopes.some((x) => x.busy) || !alive(v)) return false;
        if (!form.reportValidity()) return false;
        if (!state.dirty()) return true;
        let payload;
        try {
          payload = read(true);
        } catch (e) {
          feedback.textContent = e.message;
          feedback.setAttribute("role", "alert");
          return false;
        }
        const snapshot = JSON.stringify(read());
        state.busy = true;
        update();
        let result;
        try {
          result = await write(payload);
          if (!alive(v)) return false;
          baseline = snapshot;
          feedback.textContent = "Saved.";
          feedback.setAttribute("role", "status");
        } catch (e) {
          if (alive(v)) {
            feedback.textContent = e.message;
            feedback.setAttribute("role", "alert");
            state.busy = false;
            update();
          }
          return false;
        }
        try {
          await onSaved(result);
        } catch (e) {
          if (alive(v)) {
            feedback.textContent = `Saved, but refresh failed: ${e.message}`;
            feedback.setAttribute("role", "alert");
          }
        } finally {
          state.busy = false;
          if (alive(v)) update();
        }
        return !state.dirty();
      },
    };
    function update() {
      save.disabled = state.busy || !state.dirty();
      save.textContent = state.busy
        ? "Saving…"
        : typeof label === "function"
          ? label()
          : label;
      publish();
    }
    form.append(
      el(
        "div",
        { className: "card-actions" },
        save,
        el("button", {
          type: "button",
          text: "Discard changes",
          className: "secondary settings-action",
          onclick: state.discard,
        }),
      ),
      feedback,
    );
    form.addEventListener("input", update);
    form.addEventListener("change", update);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      state.save();
    });
    scopes.push(state);
    update();
    return state;
  }
  function updateListSelection() {
    for (const choice of list.children) {
      const selected = choice.dataset.residentId === selectedId;
      choice.setAttribute("aria-pressed", String(selected));
      if (selected) {
        const row = choice.getBoundingClientRect();
        const viewport = list.getBoundingClientRect();
        if (row.bottom > viewport.bottom) list.scrollTop += row.bottom - viewport.bottom + 3;
        if (row.top < viewport.top) list.scrollTop -= viewport.top - row.top + 3;
      }
    }
  }
  function renderList(residents) {
    list.replaceChildren(...residents.map((resident) => {
      const choice = button(resident.name, () => choose(resident.agentId));
      choice.className = "menagerie-resident-choice";
      choice.dataset.residentId = resident.agentId;
      choice.setAttribute("aria-label", resident.name);
      return choice;
    }));
    updateListSelection();
  }
  async function loadList() {
    const { residents } = await s.request("/residents");
    renderList(residents);
  }

  function addResident() {
    if (section !== "details" && typeof ctx.navigateSection === "function") {
      ctx.navigateSection("details", () => {
        selection.residentId = "";
      });
    } else {
      ctx.navigate(() => s.run(() => edit("", true)));
    }
  }
  function choose(id) {
    if (id === selectedId && loadedResidentId === id) return;
    ctx.navigate(() => s.run(() => edit(id)));
  }
  async function edit(id = "", adding = false) {
    const v = ++revision;
    selectedId = id;
    updateListSelection();
    loadedResidentId = null;
    selection.residentId = id;
    scopes = [];
    publish();
    detail.replaceChildren(el("p", { text: "Loading resident…" }));
    if (isDocuments || adding) ctx.overflow?.clear();
    let data;
    try {
      data = id ? await s.request(path(id)) : { resident: {} };
    } catch (error) {
      if (alive(v))
        detail.replaceChildren(
          actionButton("Retry loading resident", () => s.run(() => edit(id))),
        );
      throw error;
    }
    if (!alive(v)) return;
    loadedResidentId = id;
    detail.replaceChildren();
    heading.textContent = adding
      ? "New resident"
      : isDocuments
        ? "Profile documents"
        : section === "dreams"
          ? "Dreams"
          : id
            ? "Resident details"
            : "New resident";
    if (isDocuments && !adding) {
      await profileDocuments(id, data.resident, v);
      return;
    }
    if (section === "dreams" && !adding) {
      if (id) dreams(id, data.dreamConfiguration, detail, v);
      else
        detail.append(
          el("p", {
            className: "settings-empty",
            text: "Choose a resident, or add one in Details, before configuring Dreams.",
          }),
        );
      return;
    }
    // Reuse native themed textarea fields; normalized surfaces alone only
    // supply layout and leave bare textareas on browser-default backgrounds.
    const r = data.resident,
      form = el("form", {
        className: "settings-form settings-stack dream-settings-fields",
      }),
      inputs = {};
    const details = el("div");
    const image = el("div");
    form.append(details);
    const identity = el("div", {
      className: id
        ? "operator-profile-actions agent-profile-actions"
        : "settings-stack",
    });
    for (const [key, label] of [
      ["id", "Resident ID"],
      ["name", "Displayed name"],
    ]) {
      if (id && key === "id") continue;
      inputs[key] = el("input", {
        value: r[key] || "",
        "aria-label": label,
        required: true,
        ...(key === "id" ? { maxLength: 96 } : {}),
      });
      identity.append(field(label, inputs[key]));
    }
    details.append(identity);
    // Ownership is part of this Details draft, never an immediate assignment.
    // Keep the saved value even while the independent directory request fails.
    let savedOwner = r.ownerAgentId || null,
      ownerAgents = [];
    const owner = el("select", { "aria-label": "Owner", disabled: true }),
      ownerStatus = el("p", { className: "settings-status", role: "status" }),
      retryOwner = actionButton("Retry loading owners", loadOwners);
    retryOwner.hidden = true;
    function showOwners(value = owner.value) {
      owner.replaceChildren(
        el("option", { value: "", text: "Independent resident" }),
      );
      for (const agent of ownerAgents) {
        if (agent.enabled !== true && agent.id !== savedOwner) continue;
        owner.append(
          el("option", {
            value: agent.id,
            text:
              agent.enabled === true ? agent.name : `${agent.name} (disabled)`,
            disabled: agent.enabled !== true,
          }),
        );
      }
      if (savedOwner && !ownerAgents.some((a) => a.id === savedOwner))
        owner.append(
          el("option", {
            value: savedOwner,
            text: `Unavailable owner · ${savedOwner}`,
            disabled: true,
          }),
        );
      owner.value = value;
    }
    async function loadOwners() {
      if (!alive(v)) return;
      owner.disabled = true;
      retryOwner.hidden = true;
      ownerStatus.textContent = "Loading owners…";
      ownerStatus.setAttribute("role", "status");
      try {
        const result = await s.request("/owner-agents");
        if (
          !Array.isArray(result.agents) ||
          !result.agents.every(
            (agent) =>
              agent &&
              typeof agent.id === "string" &&
              agent.id.length > 0 &&
              typeof agent.name === "string" &&
              typeof agent.enabled === "boolean",
          )
        )
          throw new Error("Invalid owner directory");
        if (!alive(v)) return;
        ownerAgents = result.agents;
        showOwners();
        owner.disabled = false;
        ownerStatus.textContent = "";
      } catch {
        if (!alive(v)) return;
        ownerStatus.textContent =
          "Owner directory unavailable. Current owner preserved.";
        ownerStatus.setAttribute("role", "alert");
        retryOwner.hidden = false;
      }
    }
    showOwners(savedOwner || "");
    details.append(field("Owner", owner), ownerStatus, retryOwner);
    loadOwners();
    const creating = !id,
      model = creating ? modelSelector(models, r) : null;
    if (model) identity.append(model);
    const flags = {},
      options = el("div", {
        className: "menagerie-capabilities",
        "aria-label": "Capabilities and visibility",
      });
    for (const [group, key, label] of [
      ["capabilities", "a2a", "A2A"],
      ["capabilities", "forge", "Forge"],
      ["visibility", "agents", "Show in Agents"],
    ]) {
      const input = el("input", {
        type: "checkbox",
        checked: id ? r[group]?.[key] === true : group === "capabilities",
      });
      flags[group + "." + key] = input;
      options.append(
        el(
          "label",
          { className: "settings-checkbox-row" },
          input,
          el("span", { text: label }),
        ),
      );
    }
    details.append(options);
    const avatarPanel = el("section", {
      className: "menagerie-avatar",
    });
    details.prepend(avatarPanel, image);
    if (id) avatar(id, r, avatarPanel, v);
    else
      avatarPanel.append(
        el("p", { text: "Save the resident before adding an avatar." }),
      );
    const read = (validate = false) => {
      if (validate && inputs.name.value.length > 64) throw new Error("Displayed name exceeds 64 UTF-16 units.");
      if (
        validate &&
        owner.value &&
        owner.value !== savedOwner &&
        !ownerAgents.some((a) => a.id === owner.value && a.enabled === true)
      )
        throw new Error("Select an available owner.");
      return {
        ownerAgentId: owner.value || null,
        ...Object.fromEntries(
          Object.entries(inputs).map(([k, x]) => [k, x.value]),
        ),
        ...(creating ? { soul: "", orientation: "" } : {}),
        ...(model
          ? validate
            ? modelValue(model)
            : { selection: model.value }
          : {}),
        capabilities: {
          a2a: flags["capabilities.a2a"].checked,
          forge: flags["capabilities.forge"].checked,
        },
        visibility: { agents: flags["visibility.agents"].checked },
      };
    };
    const restore = (x) => {
      owner.value = x.ownerAgentId || "";
      for (const k in inputs) inputs[k].value = x[k];
      if (model) model.value = x.selection;
      for (const k in flags) {
        const [g, f] = k.split(".");
        flags[k].checked = x[g][f];
      }
    };
    let savedName = r.name;
    bind(
      form,
      read,
      restore,
      async (p) => {
        let result;
        if (id) {
          const {
            id: ignored,
            selection,
            modelConnectionId,
            model: ignoredModel,
            soul: ignoredSoul,
            orientation: ignoredOrientation,
            ...update
          } = p;
          result = await s.request(path(id), "PUT", update);
        } else {
          result = await s.request("/residents", "POST", p);
        }
        if (alive(v)) {
          savedName = p.name;
          savedOwner = p.ownerAgentId;
          showOwners();
        }
        return result;
      },
      () => (id ? "Save resident" : "Add resident"),
      v,
      async (result) => {
        heading.textContent = "Resident details";
        if (!id) {
          id = result.resident.agentId;
          selectedId = id;
          selection.residentId = id;
          inputs.id.readOnly = true;
          addDeleteAction();
          avatarPanel.replaceChildren();
          avatar(id, result.resident, avatarPanel, v);
          image.replaceChildren();
          reference(id, image, v);
        }
        await ctx.refreshAgents?.();
        if (alive(v)) await loadList();
      },
    );
    function addDeleteAction() {
      const notice = el("p", { className: "settings-status", role: "alert" });
      const remove = button("Delete resident", () => act(async () => {
        const name = savedName || id;
        const confirmed = await ctx.confirm({
          title: `Delete ${name}?`,
          message: `Permanently delete ${name} (${id}) and retire this ID? Their own chats, portrait, schedules and personal records are permanently deleted. Those records include their profile, notebook, Dreams, visitor journal and private holdings. Other residents’ records and shared history stay. This cannot be undone.`,
          confirmLabel: "Delete resident",
          tone: "danger",
        });
        if (!confirmed || !alive(v)) return;
        remove.disabled = true;
        notice.textContent = "Deleting resident…";
        try {
          await s.request(path(id), "DELETE");
        } catch (error) {
          if (alive(v)) {
            const reasons = {
              return_outstanding_loans_before_deleting_resident: "Return all outstanding loans involving this resident, then try again.",
              agent_has_active_work: "Wait for this resident’s active or queued work to finish, then try again.",
              upgrade_core_for_owned_agent_removal: "Update Burrow Core to delete residents safely.",
            };
            notice.textContent = reasons[error.message] || error.message;
            remove.disabled = false;
            remove.focus();
          }
          return;
        }
        if (!alive(v)) return;
        status.textContent = `${name} deleted.`;
        try {
          await edit("", true);
          await loadList();
          if (!s.signal.aborted) await ctx.refreshAgents?.();
        } catch (error) {
          if (!s.signal.aborted) status.textContent = `${name} deleted, but refresh failed: ${error.message}`;
        }
      }));
      remove.className = "danger settings-action";
      form.querySelector(":scope > .card-actions").append(remove);
      form.append(notice);
    }
    if (id) addDeleteAction();
    detail.append(form);
    if (id) {
      reference(id, image, v);
    } else {
      image.append(
        el("p", { text: "Save the resident before adding a reference image." }),
      );
    }
  }
  async function profileDocuments(id, resident, v) {
    const editor = surface();
    editor.classList.add(
      "profile-document-overflow",
      "menagerie-document-editor",
    );
    if (ctx.overflow) ctx.overflow.replaceChildren(editor);
    else detail.append(editor);
    if (!id) {
      editor.append(
        el("p", {
          className: "settings-empty",
          text: "Choose a resident, or add one in Details, to edit profile documents.",
        }),
      );
      return;
    }
    const choices = el("div", {
      className: "profile-document-selector",
      "aria-label": "Profile document",
    });
    detail.append(choices);
    const form = el("form", {
      className:
        "setting-section settings-form dream-settings-fields menagerie-documents",
    });
    const title = el("h2");
    const fields = {};
    const labels = { soul: "SOUL.md", orientation: "ORIENTATION.md" };
    const buttons = {};
    for (const [key, label] of Object.entries(labels)) {
      fields[key] = el("textarea", {
        value: resident[key] || "",
        rows: 24,
        spellcheck: false,
        "aria-label": label,
      });
      buttons[key] = button("", () => {
        if (selection.document === key) return;
        ctx.navigate(() => {
          if (!alive(v)) return;
          selection.document = key;
          show();
        });
      });
      buttons[key].append(el("strong", { text: label }));
      choices.append(buttons[key]);
    }
    const content = el("label", { className: "field menagerie-field" });
    form.append(title, content);
    function show() {
      title.textContent = labels[selection.document];
      for (const key in buttons) {
        buttons[key].className = key === selection.document
          ? "menagerie-document-choice active"
          : "menagerie-document-choice";
        buttons[key].setAttribute(
          "aria-pressed",
          String(key === selection.document),
        );
      }
      content.replaceChildren(
        el("span", { text: "Markdown" }),
        fields[selection.document],
      );
    }
    show();
    editor.append(form);
    bind(
      form,
      (validate = false) => {
        if (validate) for (const [key, input] of Object.entries(fields)) {
          if (exceedsPoints(input.value, 100000)) throw new Error(`${labels[key]} exceeds 100000 code points.`);
        }
        return Object.fromEntries(Object.entries(fields).map(([k, input]) => [k, input.value]));
      },
      (values) => {
        for (const key in fields) fields[key].value = values[key];
      },
      (values) => s.request(path(id), "PUT", values),
      "Save profile documents",
      v,
    );
    // Keep the native editor’s three rows: title, stretchable field, actions.
    form.querySelector(".card-actions").prepend(form.lastElementChild);
  }
  function avatar(id, resident, parent, v) {
    if (typeof ctx.optimizeAvatar !== "function") {
      parent.append(
        el("p", { text: "Update Burrow to change resident avatars." }),
      );
      return;
    }
    let saved = resident.avatar || "";
    const preview = el("div", {
        className: "agent-avatar-preview",
        "aria-label": "Resident avatar",
      }),
      info = el("p", {
        className: "settings-status",
        role: "status",
        "aria-live": "polite",
      }),
      fileName = el("input", {
        readOnly: true,
        placeholder: "Paste an image or choose a file",
        "aria-label": "Avatar image",
      }),
      upload = el("input", {
        type: "file",
        accept: "image/*",
        className: "avatar-file-input",
        "aria-label": "Choose avatar file",
      }),
      choose = button("Change", () => upload.click()),
      remove = button("Remove image", () => run(() => save("")));
    const control = el(
      "div",
      { className: "avatar-file-control" },
      el(
        "label",
        { className: "avatar-file-name" },
        el("span", { text: "Paste or choose image" }),
        fileName,
      ),
      choose,
      upload,
    );
    choose.className = "secondary settings-action";
    remove.className = "avatar-remove secondary settings-action";
    parent.append(
      el(
        "div",
        { className: "operator-profile agent-profile" },
        preview,
        el("div", { className: "operator-profile-details" }, control, remove),
      ),
      info,
    );
    function show() {
      preview.replaceChildren();
      if (saved.startsWith("data:image/"))
        preview.append(el("img", { src: saved, alt: "" }));
      else preview.textContent = (resident.name?.[0] || "?").toUpperCase();
      remove.hidden = !saved;
    }
    async function save(value) {
      if (!alive(v)) return;
      const result = await s.request(`${path(id)}/avatar`, "PUT", {
        avatar: value,
      });
      if (!alive(v)) return;
      saved = result.resident.avatar || "";
      fileName.value = "";
      show();
      info.textContent = saved ? "Avatar saved." : "Avatar removed.";
      try {
        await ctx.refreshAgents?.();
        if (alive(v)) await loadList();
      } catch (e) {
        if (alive(v)) {
          info.textContent += ` Refresh failed: ${e.message}`;
          info.setAttribute("role", "alert");
        }
      }
    }
    async function put(file) {
      const value = await ctx.optimizeAvatar(file);
      if (alive(v)) await save(value);
    }
    async function run(fn) {
      if (!alive(v) || immediate || scopes.some((x) => x.busy)) return;
      await act(async () => {
        const controls = [upload, choose, remove];
        controls.forEach((x) => (x.disabled = true));
        info.textContent = "Saving avatar…";
        info.setAttribute("role", "status");
        try {
          await fn();
        } catch (e) {
          if (alive(v)) {
            info.textContent = e.message || "Could not save avatar.";
            info.setAttribute("role", "alert");
          }
        } finally {
          if (alive(v)) controls.forEach((x) => (x.disabled = false));
        }
      });
    }
    upload.addEventListener("change", () => {
      const file = upload.files?.[0];
      upload.value = "";
      if (file) run(() => put(file));
    });
    control.addEventListener("paste", (e) => {
      const file = [...(e.clipboardData?.files || [])].find((f) =>
        f.type.startsWith("image/"),
      );
      if (file) {
        e.preventDefault();
        run(() => put(file));
      }
    });
    show();
  }
  function reference(id, parent, v) {
    const base = `${path(id)}/reference-image`,
      info = el("p", { className: "settings-status", role: "status" }),
      preview = el("img", { alt: "Saved reference image" }),
      previewBox = el(
        "div",
        {
          className: "agent-avatar-preview agent-reference-preview",
          "aria-label": "Resident reference photo",
        },
        preview,
      ),
      fileName = el("input", {
        readOnly: true,
        "aria-label": "Reference photo file",
        placeholder: "Paste an image or choose a file",
      }),
      upload = el("input", {
        type: "file",
        accept: "image/png,image/jpeg,image/webp",
        className: "avatar-file-input",
        "aria-label": "Choose original image",
      });
    const panel = el("div", {
      className: "menagerie-reference",
      "aria-label": "Reference image",
    });
    const control = el(
      "div",
      { className: "avatar-file-control reference-photo-file-control" },
      el(
        "label",
        { className: "avatar-file-name" },
        el("span", { text: "Reference photo" }),
        fileName,
      ),
      upload,
    );
    const details = el(
      "div",
      { className: "operator-profile-details" },
      control,
    );
    panel.append(
      el(
        "div",
        { className: "operator-profile agent-profile" },
        previewBox,
        details,
      ),
      info,
    );
    let loaded = false,
      saving = false;
    const types = ["image/png", "image/jpeg", "image/webp"];
    function show(referenceImage) {
      if (!alive(v)) return;
      preview.hidden = !referenceImage?.contentUrl;
      if (referenceImage?.contentUrl) preview.src = referenceImage.contentUrl;
      else preview.removeAttribute("src");
      fileName.value = referenceImage?.fileName || "";
      info.textContent = "";
      info.setAttribute("role", "status");
      remove.hidden = !referenceImage;
      choose.textContent = referenceImage ? "Replace" : "Upload";
    }
    async function put(file) {
      if (!types.includes(file.type)) throw new Error("Use PNG, JPEG or WebP.");
      const content = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error("Could not read image"));
        reader.readAsDataURL(file);
      });
      if (!alive(v)) return;
      const extension = {
        "image/png": "png",
        "image/jpeg": "jpg",
        "image/webp": "webp",
      }[file.type];
      const r = await s.request(base, "PUT", {
        fileName: file.name || `reference.${extension}`,
        content,
      });
      if (!alive(v)) return;
      show(r.referenceImage);
      info.textContent = "Reference saved (original bytes).";
    }
    upload.addEventListener("change", () => {
      const file = upload.files?.[0];
      upload.value = "";
      if (file) run(() => put(file));
    });
    const paste = button("Paste", () =>
      run(async () => {
        if (!navigator.clipboard?.read) {
          info.textContent =
            "Clipboard access unavailable. Focus here and press Ctrl+V / ⌘V.";
          panel.focus();
          return;
        }
        let items;
        try {
          items = await navigator.clipboard.read();
        } catch {
          if (!alive(v)) return;
          info.textContent =
            "Clipboard access unavailable. Focus here and press Ctrl+V / ⌘V.";
          panel.focus();
          return;
        }
        if (!alive(v)) return;
        for (const item of items) {
          const type = item.types.find((t) => types.includes(t));
          if (type) {
            try {
              const blob = await item.getType(type);
              if (!alive(v)) return;
              await put(blob);
            } catch {
              if (!alive(v)) return;
              info.textContent =
                "Could not paste image. Focus here and press Ctrl+V / ⌘V.";
              panel.focus();
            }
            return;
          }
        }
        info.textContent = "No supported image on clipboard.";
      }),
    );
    const remove = button("Remove reference photo", () =>
      run(async () => {
        await s.request(base, "DELETE");
        if (!alive(v)) return;
        show(null);
        info.textContent = "Reference removed.";
      }),
    );
    const choose = button("Upload", () => upload.click());
    choose.className = paste.className = "secondary settings-action";
    remove.className = "avatar-remove secondary settings-action";
    control.append(choose, paste);
    details.append(remove);
    panel.tabIndex = 0;
    panel.addEventListener("paste", (e) => {
      const file = [...(e.clipboardData?.files || [])].find((f) =>
        types.includes(f.type),
      );
      if (file) {
        e.preventDefault();
        run(() => put(file));
      }
    });
    const retry = actionButton("Retry loading reference photo", () => load());
    retry.hidden = true;
    panel.append(retry);
    function lock() {
      for (const control of [upload, choose, paste, remove])
        control.disabled = !loaded || saving;
    }
    async function run(fn) {
      if (!loaded || saving || !alive(v)) return;
      await act(async () => {
        saving = true;
        lock();
        try {
          await fn();
        } finally {
          saving = false;
          if (alive(v)) lock();
        }
      });
    }
    async function load() {
      retry.hidden = true;
      info.textContent = "Loading reference photo…";
      lock();
      try {
        const result = await s.request(base);
        if (!alive(v)) return;
        show(result.referenceImage);
        loaded = true;
        lock();
      } catch (error) {
        if (!alive(v)) return;
        info.textContent = error.message || "Could not load reference photo.";
        info.setAttribute("role", "alert");
        retry.hidden = false;
      }
    }
    parent.append(panel);
    show(null);
    load();
  }
  async function act(fn) {
    if (immediate || scopes.some((x) => x.busy) || s.signal.aborted) return;
    immediate = true;
    publish();
    try {
      return await s.run(fn);
    } finally {
      immediate = false;
      publish();
    }
  }
  function dreams(id, config, parent, v) {
    const form = el("form", {
        className: "settings-form settings-stack dream-settings-fields",
      }),
      panel = el(
        "section",
        {
          className: "menagerie-dreams settings-stack",
          "aria-label": "Dreams",
        },
        el("p", {
          className: "settings-description",
          text: "Reflect on the previous day and save personal notes and a reflection in Archive.",
        }),
        form,
      );
    parent.append(panel);
    const enabled = el("input", { type: "checkbox" }),
      cron = el("input", { required: true }),
      prompt = el("textarea", { rows: 6 }),
      model = modelSelector(models, config || {}, {
        inherit: true,
        prefix: "Dream ",
      });
    const restore = (c) => {
      enabled.checked = c.enabled === true;
      cron.value = c.cron || "";
      prompt.value = c.prompt || "";
      model.value =
        c.selection ?? JSON.stringify([c.modelConnectionId, c.model]);
    };
    let acceptedPair;
    const setup = (c) => {
      if (!alive(v)) return;
      acceptedPair = JSON.stringify([c.modelConnectionId, c.model]);
      restore(c);
      form.append(
        el(
          "label",
          { className: "settings-checkbox-row" },
          enabled,
          el("span", { text: "Scheduled Dreams" }),
        ),
        field("Schedule (cron)", cron),
        el("p", {
          className: "settings-help",
          text: "Uses the operator’s timezone. Run now does not enable the schedule.",
        }),
        model,
        field("Reflection prompt", prompt),
      );
      bind(
        form,
        (validate = false) => {
          if (validate && prompt.value.length > 16000) throw new Error("Reflection prompt exceeds 16000 UTF-16 units.");
          return {
            enabled: enabled.checked,
            cron: cron.value,
            prompt: prompt.value,
            ...(validate
              ? modelValue(model, {
                  allowedPair: !enabled.checked ? acceptedPair : undefined,
                })
              : { selection: model.value }),
          };
        },
        restore,
        async (p) => {
          const result = await s.request(
            `${path(id)}/dreams/configuration`,
            "PUT",
            p,
          );
          if (alive(v))
            acceptedPair = JSON.stringify([p.modelConnectionId, p.model]);
          return result;
        },
        "Save Dream configuration",
        v,
      );
    };
    if (config) setup(config);
    else
      s.run(async () => {
        const r = await s.request(`${path(id)}/dreams/configuration`);
        setup(r.configuration);
      });
    panel.append(
      el(
        "div",
        { className: "card-actions settings-group" },
        el("button", {
          type: "button",
          text: "Run Dream now",
          className: "secondary settings-action",
          onclick: () =>
            act(async () => {
              const r = await s.request(`${path(id)}/dreams/run`, "POST", {});
              if (alive(v))
                status.textContent = `Dream queued${r.run?.id ? `: ${r.run.id}` : ""}. Read completed reflections in Archive.`;
            }),
        }),
      ),
    );
  }
  async function autonomousVisits() {
    const v = ++revision;
    scopes = [];
    publish();
    heading.textContent = "Autonomous visits";
    status.textContent = "Loading visit settings…";
    status.setAttribute("role", "status");
    detail.replaceChildren();
    let settings;
    try {
      const result = await s.request("/social-visits/settings");
      settings = result.configuration;
      if (
        !settings ||
        typeof settings.enabled !== "boolean" ||
        !["minRunMinutes", "chancePercent", "cooldownMinutes"].every((key) =>
          Number.isInteger(settings[key]),
        )
      )
        throw new Error("Invalid visit settings response.");
    } catch (error) {
      if (alive(v))
        detail.append(
          actionButton("Retry loading visit settings", () => s.run(autonomousVisits)),
        );
      throw error;
    }
    if (!alive(v)) return;
    status.textContent = "";
    const form = el("form", {
      className: "settings-form settings-stack dream-settings-fields",
    });
    const enabled = el("input", {
      type: "checkbox",
      checked: settings.enabled,
    });
    form.append(
      el("p", {
        className: "settings-description",
        text: "Let goblins visit companions in their care. Each goblin’s time adds up across completed work runs toward the minimum. Group Chat, scheduled work and workflow continuations count. Idle time and visits do not.",
      }),
      el(
        "label",
        { className: "settings-checkbox-row" },
        enabled,
        el("span", { text: "Enable autonomous visits" }),
      ),
    );
    const inputs = {};
    for (const [key, label, min, max] of [
      ["minRunMinutes", "Minimum work duration (minutes)", 0, undefined],
      ["chancePercent", "Visit chance (%)", 0, 100],
      ["cooldownMinutes", "Time between visits (minutes)", 0, undefined],
    ]) {
      inputs[key] = el("input", {
        type: "number",
        required: true,
        min,
        ...(max === undefined ? {} : { max }),
        step: 1,
        value: settings[key],
        "aria-label": label,
      });
      form.append(field(label, inputs[key]));
    }
    bind(
      form,
      (validate = false) => {
        const values = { enabled: enabled.checked };
        for (const [key, input] of Object.entries(inputs)) {
          if (
            validate &&
            (!input.validity.valid || !Number.isInteger(input.valueAsNumber))
          )
            throw new Error("Enter a whole number within the allowed range.");
          values[key] = validate ? input.valueAsNumber : input.value;
        }
        return values;
      },
      (values) => {
        enabled.checked = values.enabled;
        for (const key in inputs) inputs[key].value = values[key];
      },
      (values) => s.request("/social-visits/settings", "PUT", values),
      "Save visit settings",
      v,
    );
    detail.append(form);
  }
  if (isVisits) s.run(autonomousVisits);
  else
    s.run(async () => {
      status.textContent = "Loading residents…";
      const r = await s.request("/models");
      models = r.models;
      const residents = await s.request("/residents");
      if (s.signal.aborted) return;
      renderList(residents.residents);
      add.disabled = false;
      const id = residents.residents.some(
        (a) => a.agentId === selection.residentId,
      )
        ? selection.residentId
        : "";
      status.textContent = "";
      await edit(id);
    });
  const unmount = () => {
    revision++;
    s.dispose();
    ctx.setDraft(null);
    ctx.primary.clear();
    ctx.overflow?.clear();
  };
  unmount.unmount = unmount;
  return unmount;
}
