import { exceedsPoints, el, button, field, path, scope, shell, records, inventoryRecords, uuid } from "./shared.js";

// Legacy hosts version control.js by query. Relative imports keep the directory
// (including a newer host's generation) but otherwise drop that version.
const visitLogUrl = new URL("./visit-log.js", import.meta.url);
visitLogUrl.search = new URL(import.meta.url).search;
const { mountVisitLog } = await import(visitLogUrl.href);

export function mountControl({ root, api }) {
  const { node, status, body } = shell("Menagerie");
  // The native page already owns the card. Keep only the unstyled semantic
  // section and shared control styles, not the settings-card presentation.
  node.classList.remove("setting-section");
  node.classList.add("menagerie-home");
  node.append(el("style", { text: homeStyles }));
  root.classList.add("menagerie-home-root");
  body.classList.add("home-body");
  root.replaceChildren(node);
  const s = scope(api, status);
  let revision = 0, selectedId = "", activeTab = "notebook", current;
  let residents = [], disposeVisitLog, refreshRecordList;
  const choices = new Map(), drafts = new Map(), deletions = new Map(), selectedRecords = new Map();
  const rail = el("div", { className: "home-residents", role: "group", "aria-label": "Residents" });
  const previous = button("‹", () => scrollRail(-1));
  const next = button("›", () => scrollRail(1));
  previous.setAttribute("aria-label", "Previous residents");
  next.setAttribute("aria-label", "More residents");
  previous.disabled = next.disabled = true;
  const detail = el("div", { className: "home-space" });
  const strip = el("div", { className: "home-resident-strip" }, previous, rail, next);
  body.append(strip, detail);
  const resize = typeof ResizeObserver === "function" ? new ResizeObserver(updateArrows) : null;
  resize?.observe(rail);
  rail.addEventListener("scroll", updateArrows);
  globalThis.window?.addEventListener("resize", updateArrows);
  function updateArrows() {
    previous.disabled = rail.scrollLeft <= 1;
    next.disabled = rail.scrollLeft + rail.clientWidth >= rail.scrollWidth - 1;
  }
  function scrollRail(direction) {
    rail.scrollBy?.({ left: direction * Math.max(80, rail.clientWidth - 80), behavior: globalThis.window?.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }
  function avatar(resident) {
    const fallback = el("span", { text: (resident.name || resident.agentId).slice(0, 2).toUpperCase(), "aria-hidden": "true" });
    if (!resident.avatar) return fallback;
    const image = el("img", { src: resident.avatar, alt: "", draggable: false });
    image.addEventListener("error", () => image.replaceWith(fallback), { once: true });
    return image;
  }
  function select(id) {
    // Re-selecting the current (or pending) resident must not reload their space.
    if (id === selectedId) return;
    selectedId = id;
    for (const [key, choice] of choices) {
      choice.setAttribute("aria-pressed", String(key === id));
      choice.tabIndex = key === id ? 0 : -1;
    }
    choices.get(id)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    return loadResident(id);
  }
  async function loadResident(id) {
    disposeVisitLog?.();
    disposeVisitLog = undefined;
    const version = ++revision;
    current = undefined;
    // Keep the last space in place until its replacement is ready. It is not
    // interactive while it belongs to a different/pending selection.
    detail.inert = true;
    status.classList.toggle("home-loading-status", detail.childElementCount > 0);
    status.setAttribute("role", "status");
    status.textContent = "Loading resident…";
    detail.setAttribute("aria-busy", "true");
    try {
      const data = await s.request(path(id));
      if (version !== revision) return;
      current = data;
      status.textContent = "";
      status.classList.remove("home-loading-status");
      renderSpace();
      detail.inert = false;
    } catch (error) {
      if (version !== revision || s.signal.aborted) return;
      status.classList.remove("home-loading-status");
      status.setAttribute("role", "alert");
      status.textContent = error.message || "Could not load resident.";
      // Retry remains reachable outside the inert previous resident's space.
      status.append(" ", button("Retry loading resident", () => loadResident(id)));
    } finally {
      if (version === revision) detail.removeAttribute("aria-busy");
    }
  }
  function renderSpace() {
    refreshRecordList = undefined;
    disposeVisitLog?.();
    disposeVisitLog = undefined;
    if (!current) return;
    const data = current, agentId = selectedId, version = revision;
    const alive = () => !s.signal.aborted && version === revision && current === data;
    const name = current.resident.name || current.resident.agentId;
    const heading = el("header", { className: "home-heading" },
      el("div", { className: "home-portrait" }, avatar(current.resident)),
      el("h3", { text: name + "'s space" }));
    const tabs = el("div", { className: "home-tabs", role: "group", "aria-label": "Resident collections" });
    for (const key of ["notebook", "inventory", "visit-log"]) {
      const label = { notebook: "Notebook", inventory: "Inventory", "visit-log": "Visit Log" }[key];
      const tab = button(label + (key === "visit-log" ? "" : " · " + (current[key]?.length || 0)), () => { activeTab = key; renderSpace(); detail.querySelector(".home-tabs [aria-pressed=true]")?.focus(); });
      tab.setAttribute("aria-pressed", String(activeTab === key));
      tabs.append(tab);
    }
    if (activeTab === "visit-log") {
      const content = el("section", { className: "home-collection" }, tabs);
      detail.replaceChildren(heading, content);
      disposeVisitLog = mountVisitLog({ root: content, actions: tabs, api, agentId, drafts, writeRequest: s.request });
      return;
    }
    if (activeTab === "notebook") tabs.append(button("Add note", () => edit(null, -1)));
    else tabs.append(button("Add item", () => editItem(null, -1)));
    const collection = activeTab;
    const entries = current[collection] || [];
    const collectionKey = selectedId + ":" + activeTab;
    const selected = Math.min(selectedRecords.get(collectionKey) || 0, Math.max(0, entries.length - 1));
    const list = el("div", { className: "home-entry-list", role: "group", "aria-label": activeTab === "notebook" ? "Notebook entries" : "Inventory items" });
    const reader = el("div", { className: "home-reader", tabIndex: 0, "aria-label": "Selected record" });
    const workspace = el("div", { className: "home-workspace" }, list, reader);
    const content = el("section", { className: "home-collection" }, tabs, workspace);
    detail.replaceChildren(heading, content);
    function show(index) {
      selectedRecords.set(collectionKey, index);
      Array.from(list.children).forEach((choice, i) => choice.setAttribute("aria-pressed", String(i === index)));
      reader.replaceChildren();
      const entry = entries[index];
      if (!entry) {
        reader.append(el("p", { className: "home-empty", text: activeTab === "notebook" ? "No notebook entries yet." : "No inventory items yet." }));
        return;
      }
      // Reuse the existing record renderer so provenance, quantities, ownership,
      // annotations and all previously displayed details remain available.
      reader.append(activeTab === "notebook" ? records([entry]) : inventoryRecords([entry]));
      const notebook = activeTab === "notebook";
      const editButton = button("Edit", () => notebook ? edit(entry, index) : editItem(entry, index));
      editButton.setAttribute("aria-label", `Edit ${notebook ? entry.title || "note" : entry.name || "item"}`);
      const actions = el("div", { className: "home-record-actions" }, editButton);
      const key = JSON.stringify([agentId, collection, entry.id]);
      const remove = button("Delete", () => deleteRecord(entry));
      remove.setAttribute("aria-label", `Delete ${notebook ? entry.title || "note" : entry.name || "item"}`);
      editButton.disabled = !!deletions.get(key)?.busy;
      remove.disabled = !!(drafts.get(key)?.busy || deletions.get(key)?.busy);
      actions.append(remove);
      const pending = deletions.get(key)?.busy ? deletions.get(key) : drafts.get(key);
      if (pending?.busy) pending.refresh = () => { if (alive() && actions.isConnected) show(entries.findIndex(item => item.id === entry.id)); };
      reader.append(actions);
      reader.scrollTop = 0;
    }
    function edit(entry, index) {
      const key = JSON.stringify([agentId, "notebook", entry?.id ?? null]);
      const draft = drafts.get(key) || { title: entry?.title || "", text: entry?.text || "" };
      drafts.set(key, draft);
      status.textContent = "";
      status.setAttribute("role", "status");
      const form = el("form", { "aria-label": entry ? "Edit note" : "New note" });
      const title = el("input", { value: draft.title, "aria-label": "Draft title" });
      const text = el("textarea", { value: draft.text, required: true, "aria-label": "Draft text", className: "home-draft-text" });
      const feedback = el("p", { role: draft.error ? "alert" : "status", "aria-live": "polite", text: draft.error || "" });
      const save = el("button", { type: "submit", text: "Save", className: "primary" });
      const cancel = button("Cancel", () => {
        drafts.delete(key);
        show(entry ? entries.findIndex(item => item.id === entry.id) : selectedRecords.get(collectionKey) || 0);
        reader.focus({ preventScroll: true });
      });
      title.addEventListener("input", () => { draft.title = title.value; title.setCustomValidity(""); });
      text.addEventListener("input", () => { draft.text = text.value; text.setCustomValidity(""); });
      function pending() {
        for (const control of [title, text, save, cancel]) control.disabled = !!draft.busy;
        save.textContent = draft.busy ? "Saving…" : "Save";
      }
      draft.refresh = () => { if (alive() && form.isConnected) edit(entry, index); };
      pending();
      form.append(el("h4", { text: entry ? "Edit note" : "Add note" }),
        field("Title", title), field("Note", text),
        el("div", { className: "card-actions" }, save, cancel), feedback);
      reader.replaceChildren(form);
      (entry ? title : text).focus();
      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (draft.busy || !alive() || !form.isConnected) return;
        title.setCustomValidity(exceedsPoints(title.value, 200) ? "Use at most 200 code points." : "");
        text.setCustomValidity(!text.value.trim() ? "Enter a note." : exceedsPoints(text.value, 8000) ? "Use at most 8000 code points." : "");
        if (!form.reportValidity()) return;
        draft.title = title.value; draft.text = text.value;
        const payload = { title: draft.title, text: draft.text };
        const fingerprint = JSON.stringify(payload);
        // Keep the key after uncertain writes; changing the payload starts a new operation.
        if (fingerprint !== draft.fingerprint) {
          draft.fingerprint = fingerprint;
          draft.operationKey = uuid();
        }
        draft.busy = true; draft.error = "";
        pending(); feedback.textContent = ""; feedback.setAttribute("role", "status");
        try {
          const result = await s.request(
            `${path(agentId)}/notebook${entry ? `/${encodeURIComponent(entry.id)}` : ""}`,
            entry ? "PUT" : "POST", { operationKey: draft.operationKey, ...payload });
          if (!result.entry?.id) throw new Error("Invalid notebook response");
          drafts.delete(key);
          if (s.signal.aborted || selectedId !== agentId || !current) return;
          const notes = current.notebook ||= [];
          const existing = notes.findIndex(note => note.id === result.entry.id);
          if (existing < 0) notes.push(result.entry);
          else notes[existing] = result.entry;
          if (detail.querySelector("form")?.dataset.draftKey !== key) return;
          selectedRecords.set(agentId + ":notebook", existing < 0 ? notes.length - 1 : existing);
          renderSpace();
          detail.querySelector(".home-reader")?.focus({ preventScroll: true });
          status.textContent = "Note saved.";
          status.setAttribute("role", "status");
        } catch (error) {
          draft.error = error.message || "Could not save note.";
          if (alive() && form.isConnected) {
            feedback.textContent = draft.error;
            feedback.setAttribute("role", "alert");
          }
        } finally {
          draft.busy = false;
          // Another view may have reopened this draft while the write was pending.
          if (alive() && form.isConnected) pending();
          else draft.refresh?.();
        }
      });
      form.dataset.draftKey = key;
    }
    function deleteRecord(entry) {
      const notebook = collection === "notebook";
      const noun = notebook ? "note" : "item";
      const key = JSON.stringify([agentId, collection, entry.id]);
      if (drafts.get(key)?.busy) return;
      let deletion = deletions.get(key);
      // A refreshed authoritative record starts a new guarded operation. Merely
      // cancelling/reopening the same snapshot must retain an uncertain key.
      if (!deletion || (!deletion.busy && deletion.expectedUpdatedAt !== entry.updatedAt)) {
        deletion = { operationKey: uuid(), expectedUpdatedAt: entry.updatedAt };
      }
      deletions.set(key, deletion);
      status.textContent = "";
      status.setAttribute("role", "status");
      const form = el("form", { "aria-label": `Delete ${noun} confirmation`, className: notebook ? "home-note-removal" : "" });
      form.dataset.deleteKey = key;
      const feedback = el("p", { role: deletion.error ? "alert" : "status", "aria-live": "polite", text: deletion.error || "" });
      const confirm = el("button", { type: "submit", text: `Delete ${noun}` });
      const cancel = button("Cancel", () => { show(entries.indexOf(entry)); reader.focus({ preventScroll: true }); });
      const reload = button("Reload notebook", async () => {
        await loadResident(agentId);
        if (selectedId === agentId && activeTab === "notebook") detail.querySelector(".home-reader")?.focus({ preventScroll: true });
      });
      function pending() {
        reload.hidden = !deletion.stale;
        confirm.hidden = !!deletion.stale;
        confirm.disabled = !!(deletion.busy || deletion.stale);
        cancel.disabled = !!deletion.busy;
        confirm.textContent = deletion.busy ? "Deleting…" : `Delete ${noun}`;
      }
      deletion.refresh = () => { if (alive() && form.isConnected) deleteRecord(entry); };
      pending();
      const label = notebook ? entry.title || entry.text?.slice(0, 80) || "Untitled entry" : entry.name || "item";
      form.append(el("h4", { text: notebook ? `Delete “${label}”?` : `Delete ${label}?` }),
        el("p", { text: notebook ? "This will permanently remove the entry from the notebook." : "Remove this item from inventory? Its provenance and history will be retained." }),
        el("div", { className: "card-actions" }, confirm, ...(notebook ? [reload] : []), cancel), feedback);
      reader.replaceChildren(form);
      // Default focus is the reversible action, not the destructive one.
      cancel.focus({ preventScroll: true });
      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (deletion.busy || deletion.stale || !alive() || !form.isConnected) return;
        deletion.busy = true; deletion.error = "";
        pending(); feedback.textContent = ""; feedback.setAttribute("role", "status");
        try {
          const result = await s.request(`${path(agentId)}/${collection}/${encodeURIComponent(entry.id)}`, "DELETE", {
            operationKey: deletion.operationKey, expectedUpdatedAt: deletion.expectedUpdatedAt,
          });
          if (notebook) {
            if (result.deleted !== true || result.entryId !== entry.id) throw new Error("Invalid notebook deletion response");
          } else if (result.item?.id !== entry.id || result.item.quantity !== 0) throw new Error("Invalid inventory deletion response");
          deletions.delete(key);
          drafts.delete(key);
          if (s.signal.aborted || selectedId !== agentId || !current) return;
          const items = current[collection] || [];
          const removed = items.findIndex(item => item.id === entry.id);
          if (removed === -1) return;
          const selectedEntry = items[selectedRecords.get(collectionKey) || 0];
          items.splice(removed, 1);
          const affected = selectedEntry?.id === entry.id;
          const nextIndex = affected ? Math.max(0, Math.min(removed, items.length - 1)) : Math.max(0, items.indexOf(selectedEntry));
          selectedRecords.set(collectionKey, nextIndex);
          if (activeTab !== collection) return;
          const visibleForm = detail.querySelector(".home-reader form");
          if (visibleForm && visibleForm.dataset.deleteKey !== key) {
            refreshRecordList?.(); // Keep the unrelated editor and its keyboard focus.
            return;
          }
          renderSpace();
          if (affected) {
            detail.querySelector(".home-reader")?.focus({ preventScroll: true });
            status.textContent = notebook ? "Note deleted." : "Item deleted.";
            status.setAttribute("role", "status");
          }
        } catch (error) {
          deletion.stale = notebook && ["notebook_entry_conflict", "notebook_entry_not_found"].includes(error.message);
          deletion.error = deletion.stale
            ? "This entry changed or was removed. Reload the notebook before deleting."
            : error.message || `Could not delete ${noun}.`;
          if (alive() && form.isConnected) {
            feedback.textContent = deletion.error;
            feedback.setAttribute("role", "alert");
          }
        } finally {
          deletion.busy = false;
          if (alive() && form.isConnected) pending();
          else deletion.refresh?.();
        }
      });
    }
    function editItem(entry, index) {
      const key = JSON.stringify([agentId, "inventory", entry?.id ?? null]);
      if (deletions.get(key)?.busy) return;
      const draft = drafts.get(key) || {
        name: entry?.name || "", description: entry?.description || "",
        quantity: String(entry?.quantity ?? 1), consumable: !!entry?.consumable,
        expectedUpdatedAt: entry?.updatedAt,
      };
      drafts.set(key, draft);
      status.textContent = "";
      status.setAttribute("role", "status");
      const form = el("form", { "aria-label": entry ? "Edit item" : "New item" });
      form.dataset.draftKey = key;
      const name = el("input", { value: draft.name, required: true });
      const description = el("textarea", { value: draft.description });
      const quantity = el("input", { type: "number", value: draft.quantity, required: true, min: 1, max: Number.MAX_SAFE_INTEGER, step: 1 });
      const use = el("select", {}, el("option", { value: "permanent", text: "Permanent" }), el("option", { value: "consumable", text: "Consumable" }));
      use.value = draft.consumable ? "consumable" : "permanent";
      const feedback = el("p", { role: draft.error ? "alert" : "status", "aria-live": "polite", text: draft.error || "" });
      const save = el("button", { type: "submit", text: "Save", className: "primary" });
      const cancel = button("Cancel", () => {
        drafts.delete(key);
        show(entry ? entries.findIndex(item => item.id === entry.id) : selectedRecords.get(collectionKey) || 0);
        reader.focus({ preventScroll: true });
      });
      name.addEventListener("input", () => { draft.name = name.value; name.setCustomValidity(""); });
      description.addEventListener("input", () => { draft.description = description.value; description.setCustomValidity(""); });
      quantity.addEventListener("input", () => { draft.quantity = quantity.value; quantity.setCustomValidity(""); });
      use.addEventListener("change", () => { draft.consumable = use.value === "consumable"; });
      function pending() {
        for (const control of [name, description, quantity, use, save, cancel]) control.disabled = !!draft.busy;
        save.textContent = draft.busy ? "Saving…" : "Save";
      }
      draft.refresh = () => { if (alive() && form.isConnected) editItem(entry, index); };
      pending();
      form.append(el("h4", { text: entry ? "Edit item" : "Add item" }),
        field("Name", name), field("Description", description), field("Quantity", quantity), field("Use", use),
        el("div", { className: "card-actions" }, save, cancel), feedback);
      reader.replaceChildren(form);
      name.focus();
      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (draft.busy || !alive() || !form.isConnected) return;
        name.setCustomValidity(!name.value.trim() ? "Enter an item name." : exceedsPoints(name.value, 256) ? "Use at most 256 code points." : "");
        description.setCustomValidity(exceedsPoints(description.value, 4000) ? "Use at most 4000 code points." : "");
        const amount = Number(quantity.value);
        quantity.setCustomValidity(Number.isSafeInteger(amount) && amount > 0 ? "" : "Enter a positive whole quantity.");
        if (!form.reportValidity()) return;
        draft.name = name.value; draft.description = description.value;
        draft.quantity = quantity.value; draft.consumable = use.value === "consumable";
        const item = { name: draft.name, description: draft.description, quantity: amount, consumable: draft.consumable };
        const payload = entry ? { ...item, expectedUpdatedAt: draft.expectedUpdatedAt } : { item };
        const fingerprint = JSON.stringify(payload);
        // Retain the operation identity after an uncertain write, including across navigation.
        if (fingerprint !== draft.fingerprint) {
          draft.fingerprint = fingerprint;
          draft.operationKey = uuid();
        }
        draft.busy = true; draft.error = "";
        pending(); feedback.textContent = ""; feedback.setAttribute("role", "status");
        try {
          const result = await s.request(
            `${path(agentId)}/inventory${entry ? `/${encodeURIComponent(entry.id)}` : ""}`,
            entry ? "PUT" : "POST", { operationKey: draft.operationKey, ...payload });
          if (!result.item?.id) throw new Error("Invalid inventory response");
          drafts.delete(key);
          if (s.signal.aborted || selectedId !== agentId || !current) return;
          // The returned item is authoritative. Do not turn a successful save into
          // an apparent failure with a second refresh request.
          const items = current.inventory ||= [];
          const existing = items.findIndex(item => item.id === result.item.id);
          if (existing < 0) items.push(result.item);
          else items[existing] = result.item;
          if (detail.querySelector("form")?.dataset.draftKey !== key) return;
          selectedRecords.set(agentId + ":inventory", existing < 0 ? items.length - 1 : existing);
          renderSpace();
          detail.querySelector(".home-reader")?.focus({ preventScroll: true });
          status.textContent = "Item saved.";
          status.setAttribute("role", "status");
        } catch (error) {
          draft.error = error.message || "Could not save item.";
          if (alive() && form.isConnected) {
            feedback.textContent = draft.error;
            feedback.setAttribute("role", "alert");
          }
        } finally {
          draft.busy = false;
          if (alive() && form.isConnected) pending();
          else draft.refresh?.();
        }
      });
    }
    refreshRecordList = () => {
      const active = tabs.querySelector('[aria-pressed="true"]');
      active.textContent = `${collection === "notebook" ? "Notebook" : "Inventory"} · ${entries.length}`;
      list.replaceChildren();
      entries.forEach((entry, index) => {
        const title = entry.title || entry.name || entry.item?.name || entry.kind || "Untitled entry";
        const choice = button("", () => show(index));
        choice.append(el("span", { className: "home-entry-title", text: title }),
          el("span", { className: "home-entry-preview", text: entry.text || entry.description || entry.what || "" }));
        choice.setAttribute("aria-pressed", String(index === (selectedRecords.get(collectionKey) || 0)));
        choice.title = title;
        list.append(choice);
      });
      if (!entries.length) list.append(el("p", { className: "home-empty", text: "Nothing recorded yet." }));
    };
    refreshRecordList();
    show(selected);
  }
  async function loadResidents() {
    status.setAttribute("role", "status");
    status.textContent = "Loading residents…";
    detail.replaceChildren();
    try {
      const result = await s.request("/residents");
      residents = result.residents;
      rail.replaceChildren();
      choices.clear();
      residents.forEach((resident, index) => {
        const choice = button("", () => select(resident.agentId));
        choice.className = "home-resident";
        choice.title = resident.name || resident.agentId;
        choice.setAttribute("aria-label", choice.title);
        choice.setAttribute("aria-pressed", "false");
        choice.tabIndex = index === 0 ? 0 : -1;
        choice.append(avatar(resident), el("span", { className: "home-resident-name", text: choice.title }));
        choice.addEventListener("keydown", event => {
          let target;
          if (event.key === "ArrowRight") target = Math.min(index + 1, residents.length - 1);
          if (event.key === "ArrowLeft") target = Math.max(index - 1, 0);
          if (event.key === "Home") target = 0;
          if (event.key === "End") target = residents.length - 1;
          if (target === undefined) return;
          event.preventDefault();
          const id = residents[target].agentId;
          choices.get(id).focus();
          select(id);
        });
        choices.set(resident.agentId, choice);
        rail.append(choice);
      });
      updateArrows();
      if (residents.length) await select(residents[0].agentId);
      else status.textContent = "No residents. Add one in Menagerie settings.";
    } catch (error) {
      if (s.signal.aborted) return;
      status.setAttribute("role", "alert");
      status.textContent = error.message || "Could not load residents.";
      detail.replaceChildren(button("Retry loading residents", loadResidents));
    }
  }
  loadResidents();
  return () => {
    revision++;
    disposeVisitLog?.();
    s.dispose();
    resize?.disconnect();
    globalThis.window?.removeEventListener("resize", updateArrows);
    drafts.clear();
    deletions.clear();
    root.replaceChildren();
    root.classList.remove("menagerie-home-root");
  };
}

// The host owns the viewport and padding; pass its available height through the
// two native mount wrappers. Narrow Core layouts use natural document scrolling.
const homeStyles = `
.mod-panel-page[data-mod-id="burrow-menagerie"]>div{height:100%;min-height:0}
.menagerie-home-root{height:100%;min-height:0}
.menagerie-home{height:100%;display:flex;flex-direction:column;min-height:0;--home-line:var(--line,#403650);--home-muted:var(--muted,#aaa3b7);padding:0;box-sizing:border-box;width:100%;max-width:none;margin:0;border:0;border-radius:0;background:transparent}
.menagerie-home .home-body,.menagerie-home .home-space,.menagerie-home .home-collection{display:flex;flex-direction:column;flex:1;min-height:0}
.menagerie-home :is(h2,.home-resident-strip,.home-heading,.home-tabs){flex-shrink:0}
.menagerie-home .home-loading-status{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.menagerie-home h2{font-size:16px;margin:0 0 12px}.menagerie-home>p:empty{display:none}
.menagerie-home .home-resident-strip{display:flex;align-items:center;gap:10px;min-width:0;border-bottom:1px solid var(--home-line);padding-bottom:10px}
.menagerie-home .home-resident-strip>button{flex:0 0 34px;height:40px;padding:0;font-size:24px}
.menagerie-home .home-residents{display:flex;flex:1;gap:12px;min-width:0;overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:thin;padding:5px 3px 24px;scroll-snap-type:x proximity}
.menagerie-home .home-resident{position:relative;flex:0 0 64px;width:64px;height:64px;padding:3px;border:2px solid transparent;scroll-snap-align:start;border-radius:10px}
.menagerie-home .home-resident[aria-pressed=true]{border-color:var(--accent,#a88be8);box-shadow:0 0 0 2px var(--home-line)}
.menagerie-home .home-resident img,.menagerie-home .home-portrait img{width:100%;height:100%;object-fit:cover;border-radius:6px}
.menagerie-home .home-resident>span:first-child,.menagerie-home .home-portrait>span{display:grid;place-items:center;height:100%;font-size:20px;font-weight:600}
.menagerie-home .home-resident-name{display:none;position:absolute;top:65px;left:0;right:0;max-width:100%;text-align:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:20px}
.menagerie-home .home-resident:is(:hover,:focus-visible,[aria-pressed=true]) .home-resident-name{display:block}
.menagerie-home .home-heading{display:flex;align-items:center;gap:14px;padding:18px 0}
.menagerie-home .home-heading h3{font-size:24px;margin:0;font-weight:600;overflow-wrap:anywhere}
.menagerie-home .home-portrait{flex:0 0 48px;height:48px;border-radius:8px;background:var(--panel-2,#201c28)}
.menagerie-home .home-tabs{display:flex;flex-wrap:wrap;gap:6px;border-bottom:1px solid var(--home-line);padding:0 0 10px}
.menagerie-home [aria-pressed=true]{background:var(--surface-active,var(--panel-2,#292136));border-color:var(--accent,#a88be8)}
.menagerie-home .home-workspace{display:grid;grid-template-columns:minmax(200px,30%) minmax(0,1fr);flex:1;min-height:180px;border:0;border-radius:0;margin-top:12px;overflow:hidden;background:transparent}
.menagerie-home .home-visit-list{display:flex;flex-direction:column;min-height:0;min-width:0;border-right:1px solid var(--home-line)}
.menagerie-home .home-visit-list .home-entry-list{flex:1;min-height:0;border-right:0}
.menagerie-home .home-visit-footer{flex-shrink:0;padding:10px;display:flex;flex-wrap:wrap;align-items:center;gap:8px;border-top:1px solid var(--home-line)}
.menagerie-home .home-visit-footer:has(.home-visit-count:empty){display:none}
.menagerie-home .home-visit-feedback{flex-shrink:0;padding:16px;display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.menagerie-home .home-visit-feedback:has(.home-visit-status:empty){display:none}
.menagerie-home .home-visit-count,.menagerie-home .home-visit-status{color:var(--home-muted);font-size:12px;margin:0;overflow-wrap:anywhere}
.menagerie-home .home-visit-status:empty,.menagerie-home .home-visit-count:empty{display:none}
.menagerie-home .home-visit-status[role=alert]{flex-basis:100%;color:var(--text)}
.menagerie-home .home-entry-list{min-width:0;overflow:auto;padding:8px;border-right:1px solid var(--home-line);overscroll-behavior:contain}
.menagerie-home .home-entry-list>button{display:flex;flex-direction:column;gap:5px;width:100%;text-align:left;margin-bottom:5px;padding:12px;border-color:transparent;background:transparent}
.menagerie-home .home-entry-list>button[aria-pressed=true]{border-color:var(--accent,#a88be8);background:var(--panel-2,#292136)}
.menagerie-home .home-entry-title{font-weight:600;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.menagerie-home .home-entry-preview{font-size:12px;color:var(--home-muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.menagerie-home .home-reader{min-width:0;overflow:auto;padding:24px;overscroll-behavior:contain;overflow-wrap:anywhere;line-height:1.65}
.menagerie-home .home-reader article{padding:0 0 16px;border:0}
.menagerie-home .home-reader article>strong{font-size:20px;line-height:1.35;display:block}
.menagerie-home .home-reader article>p{white-space:pre-wrap}
.menagerie-home .home-reader dl{display:grid;grid-template-columns:8rem minmax(0,1fr);margin:10px 0 0;font-size:13px;line-height:1.5}
.menagerie-home .home-reader :is(dt,dd){min-width:0;margin:0;padding:8px 0;border-bottom:1px solid var(--line-soft,var(--home-line));overflow-wrap:anywhere}
.menagerie-home .home-reader dt{font-weight:600;color:var(--home-muted)}
.menagerie-home .home-reader dd{padding-left:16px;white-space:pre-wrap}
.menagerie-home .home-record-actions{display:flex;gap:8px;flex-wrap:wrap}
.menagerie-home .home-empty{color:var(--home-muted);padding:8px}
.menagerie-home .home-reader h4{margin:0}
.menagerie-home textarea.home-draft-text{min-height:180px;resize:vertical;line-height:1.6}
.menagerie-home :is(.home-note-removal,.home-visit-editor) [role=alert]{color:var(--danger,#f79c9c)}
.menagerie-home .home-visit-editor{max-width:56rem}
.menagerie-home .home-visit-editor input[type=date]{width:11rem;max-width:100%}
.menagerie-home .home-visit-signature{margin:.6rem 0 1rem;color:var(--home-muted);font-size:13px}
@media(max-width:600px){.mod-workspace:has(>.mod-panel-page[data-mod-id="burrow-menagerie"]){flex:1}.mod-panel-page[data-mod-id="burrow-menagerie"],.mod-panel-page[data-mod-id="burrow-menagerie"]>div,.menagerie-home-root{display:flex;flex-direction:column;flex:1;height:auto}.menagerie-home{height:auto;flex:1;padding:0}.menagerie-home .home-reader dl{grid-template-columns:5.5rem minmax(0,1fr)}.menagerie-home .home-reader dd{padding-left:10px}.menagerie-home .home-workspace{grid-template-columns:minmax(0,1fr);grid-template-rows:120px minmax(0,1fr);flex:1 0 320px;min-height:320px;contain:size}.menagerie-home .home-entry-list{border-right:0;border-bottom:1px solid var(--home-line)}.menagerie-home .home-visit-list{border-right:0;border-bottom:1px solid var(--home-line)}.menagerie-home .home-visit-list .home-entry-list{border-bottom:0}.menagerie-home .home-visit-workspace{grid-template-rows:200px minmax(0,1fr);flex-basis:480px;min-height:480px}.menagerie-home .home-reader{padding:16px}.menagerie-home .home-heading{padding:12px 0}.menagerie-home .home-heading h3{font-size:21px}.menagerie-home h2{display:none}.menagerie-home .home-resident{width:52px;height:52px;flex-basis:52px}.menagerie-home .home-resident-name{top:53px}.menagerie-home .home-resident-strip{gap:6px}}
@media(prefers-reduced-motion:reduce){.menagerie-home .home-residents{scroll-behavior:auto}}
`;
