import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { mountControl } from "../ui/control.js";

const tick = () => new Promise((r) => setTimeout(r, 10));
const resident = { agentId: "kerning", name: "Kerning" };
const note = { id: "note/1", updatedAt: "2026-11-01T00:30:00.000Z", title: "Shell", text: "A gift", tags: ["hoard"], aboutAgentIds: ["gerald"], writtenBy: { kind: "agent", agentId: "kerning" } };
async function fixture(write, entries = [note]) {
  const d = new JSDOM('<div id="root"></div>', { url: "https://burrow.local" });
  globalThis.document = d.window.document;
  const root = document.querySelector("#root"), calls = [];
  const cleanup = mountControl({ root, api: async (p, i) => {
    calls.push({ p, ...i, payload: i.body && JSON.parse(i.body) });
    if (i.method !== "GET") return write(p, i);
    if (p === "/residents") return { ok: true, residents: [resident, { agentId: "gerald", name: "Gerald" }] };
    return { ok: true, resident: p.endsWith("gerald") ? { agentId: "gerald", name: "Gerald" } : resident, notebook: structuredClone(entries), inventory: [{ name: "Shell", quantity: 1 }] };
  } });
  const event = name => new d.window.Event(name, { bubbles: true, cancelable: true });
  await tick();
  const button = label => [...root.querySelectorAll("button")].find(b => b.textContent === label);
  const submit = () => root.querySelector("form").dispatchEvent(event("submit"));
  const writes = () => calls.filter(c => c.method !== "GET");
  return { d, root, calls, cleanup, event, button, submit, writes };
}

test("notebook create saves only explicitly, replaces empty state and keeps inventory editor separate", async () => {
  const h = await fixture(async (p, i) => ({ ok: true, entry: { ...JSON.parse(i.body), id: "new", writtenBy: { kind: "operator" } } }), []);
  h.button("Add note").click();
  const form = h.root.querySelector("form"), title = form.querySelector("input"), text = form.querySelector("textarea");
  assert.equal(h.d.window.document.activeElement, text);
  title.value = "New shell";
  text.value = "Keep this one.\nGive it room.";
  text.dispatchEvent(h.event("input"));
  assert.equal(h.writes().length, 0);
  h.submit();
  await tick();
  const [write] = h.writes();
  assert.equal(write.p, "/residents/kerning/notebook");
  assert.equal(write.method, "POST");
  assert.deepEqual(Object.keys(write.payload).sort(), ["operationKey", "text", "title"]);
  assert.match(write.payload.operationKey, /^[0-9a-f-]{36}$/);
  assert.equal(write.payload.text, text.value);
  assert.match(h.root.textContent, /New shell/);
  assert.doesNotMatch(h.root.textContent, /Nothing recorded yet/);
  assert.equal(h.root.querySelector("form"), null);
  assert.match(h.root.querySelector("[role=status]").textContent, /Note saved/);
  h.button("Inventory · 1").click();
  const inventory = h.root.querySelector(".home-reader");
  assert.equal(inventory.querySelector("button").textContent, "Edit");
  assert.equal(inventory.querySelector("input,textarea,form"), null);
  h.cleanup();
});

test("notebook edit uses entry PUT without overwriting metadata; Cancel never writes", async () => {
  const h = await fixture(async (p, i) => ({ ok: true, entry: { ...note, ...JSON.parse(i.body) } }));
  h.button("Edit").click();
  assert.equal(h.root.querySelector("input").value, "Shell");
  assert.equal(h.root.querySelector("textarea").value, "A gift");
  h.root.querySelector("textarea").value = "Discard";
  h.button("Cancel").click();
  assert.equal(h.writes().length, 0);
  h.button("Edit").click();
  h.root.querySelector("input").value = "";
  h.root.querySelector("textarea").value = "Updated gift";
  h.submit();
  await tick();
  const [write] = h.writes();
  assert.equal(write.p, "/residents/kerning/notebook/note%2F1");
  assert.equal(write.method, "PUT");
  assert.deepEqual(Object.keys(write.payload).sort(), ["operationKey", "text", "title"]);
  assert.equal(write.payload.title, "");
  assert.equal(write.payload.text, "Updated gift");
  assert.match(h.root.textContent, /Updated gift/);
  assert.equal(h.root.querySelector("form"), null);
  h.cleanup();
});

test("failed create and edit retain text, re-enable Save, and reuse keys only for identical retry payloads", async () => {
  for (const action of ["Add note", "Edit"]) {
    const h = await fixture(async () => ({ ok: false, error: "Write unavailable" }));
    h.button(action).click();
    const title = h.root.querySelector("input"), text = h.root.querySelector("textarea");
    title.value = "Unsaved title"; text.value = "Unsaved text";
    h.submit(); await tick();
    assert.equal(title.value, "Unsaved title");
    assert.equal(text.value, "Unsaved text");
    assert.match(h.root.querySelector("form [role=alert]").textContent, /Write unavailable/);
    assert.equal(h.button("Save").disabled, false);
    h.submit(); await tick();
    assert.equal(h.writes()[0].payload.operationKey, h.writes()[1].payload.operationKey);
    text.value += " changed";
    h.submit(); await tick();
    assert.notEqual(h.writes()[1].payload.operationKey, h.writes()[2].payload.operationKey);
    assert.equal(h.writes()[2].payload.text, "Unsaved text changed");
    h.cleanup();
  }
});

test("blank notebook text does not write and field lengths match world limits", async () => {
  const h = await fixture(async () => { throw Error("must not write"); });
  h.button("Add note").click();
  assert.equal(h.root.querySelector("input").hasAttribute("maxlength"), false);
  const text = h.root.querySelector("textarea");
  assert.equal(text.hasAttribute("maxlength"), false);
  text.value = "   \n";
  h.submit(); await tick();
  assert.equal(h.writes().length, 0);
  assert.equal(text.validationMessage, "Enter a note.");
  text.value = "Valid";
  text.dispatchEvent(h.event("input"));
  assert.equal(text.validationMessage, "");
  h.cleanup();
});

test("pending Save prevents duplicate submission and locks its inputs until completion", async () => {
  let resolve;
  const h = await fixture(() => new Promise(r => { resolve = r; }));
  h.button("Add note").click();
  h.root.querySelector("textarea").value = "One note";
  h.submit(); h.submit();
  assert.equal(h.writes().length, 1);
  assert.equal(h.button("Saving…").disabled, true);
  assert.equal(h.root.querySelector("textarea").disabled, true);
  assert.equal(h.button("Cancel").disabled, true);
  resolve({ ok: true, entry: { id: "new", text: "One note" } }); await tick();
  assert.equal(h.root.querySelector("form"), null);
  h.cleanup();
});

test("late save responses after resident change or unmount cannot update current DOM or status", async () => {
  for (const retire of ["change", "unmount"]) {
    let resolve;
    const h = await fixture(() => new Promise(r => { resolve = r; }));
    h.button("Add note").click();
    h.root.querySelector("textarea").value = "Late result";
    h.submit();
    if (retire === "unmount") h.cleanup();
    else { h.root.querySelector('[aria-label="Gerald"]').click(); await tick(); }
    const before = h.root.innerHTML;
    resolve({ ok: true, entry: { id: "new", text: "Late result" } }); await tick();
    assert.equal(h.root.innerHTML, before);
    h.cleanup();
  }
});

test("in-flight draft reopened after collection navigation unlocks on error and retries the same operation", async () => {
  let resolve;
  const h = await fixture(() => new Promise(r => { resolve = r; }));
  h.button("Edit").click();
  h.root.querySelector("textarea").value = "Survive navigation";
  h.submit();
  h.button("Inventory · 1").click();
  h.button("Notebook · 1").click();
  h.button("Edit").click();
  assert.equal(h.button("Saving…").disabled, true);
  assert.equal(h.root.querySelector("textarea").value, "Survive navigation");
  resolve({ ok: false, error: "Try again" }); await tick();
  assert.equal(h.button("Save").disabled, false);
  assert.match(h.root.querySelector("form [role=alert]").textContent, /Try again/);
  h.submit();
  assert.equal(h.writes().length, 2);
  assert.equal(h.writes()[0].payload.operationKey, h.writes()[1].payload.operationKey);
  resolve({ ok: true, entry: { ...note, text: "Survive navigation" } }); await tick();
  assert.equal(h.root.querySelector("form"), null);
  assert.match(h.root.querySelector(".home-reader").textContent, /Survive navigation/);
  h.cleanup();
});

for (const writtenBy of [{kind:'operator'}, {kind:'agent',agentId:'kerning'}]) test(`confirmed ${writtenBy.kind}-authored note deletion targets only the selected version`, async () => {
  const original={...note,writtenBy}; const other={...note,id:'keep',title:'Keep this',text:'Another record'};
  const h=await fixture(async()=>({ok:true,deleted:true,entryId:original.id}),[other,original]);
  h.root.querySelectorAll('.home-entry-list button')[1].click(); h.button('Delete').click();
  assert.match(h.root.querySelector('form').textContent,/Delete “Shell”\?/); assert.equal(document.activeElement,h.button('Cancel'));
  h.button('Cancel').click(); assert.equal(h.writes().length,0); assert.equal(document.activeElement,h.root.querySelector('.home-reader'));
  h.button('Delete').click(); h.submit(); await tick();
  const [call]=h.writes(); assert.equal(call.p,'/residents/kerning/notebook/note%2F1'); assert.equal(call.method,'DELETE');
  const {operationKey,...guard}=call.payload; assert.match(operationKey,/^[0-9a-f-]{36}$/); assert.deepEqual(guard,{expectedUpdatedAt:original.updatedAt});
  assert.ok(h.button('Notebook · 1'));assert.ok(h.button('Inventory · 1'));assert.match(h.root.querySelector('.home-reader').textContent,/Another record/);
  assert.match(h.root.querySelector('[role=status]').textContent,/Note deleted/); h.cleanup();
});
test('note removal retains uncertain operation across cancel/reopen; rejects a mismatched deletion receipt', async () => {
  let tries=0;const h=await fixture(()=>++tries===1?{ok:true,deleted:true,entryId:'wrong'}:{ok:true,deleted:true,entryId:note.id});
  h.button('Delete').click(); h.submit(); await tick(); assert.match(h.root.querySelector('form [role=alert]').textContent,/Invalid notebook deletion/);
  h.button('Cancel').click(); h.button('Delete').click(); h.submit(); await tick();assert.deepEqual(h.writes()[0].payload,h.writes()[1].payload);
  assert.ok(h.button('Notebook · 0')); assert.match(h.root.querySelector('.home-reader').textContent,/No notebook entries/); h.cleanup();
});
test('stale note prompts a reload and fresh confirmation, never an automatic retry', async () => {
  const notes=[{...note}];const h=await fixture(()=>({ok:false,error:'notebook_entry_conflict'}),notes);
  h.button('Delete').click();h.submit();await tick();assert.ok(h.button('Delete note').disabled);assert.equal(h.button('Reload notebook').hidden,false);
  notes[0]={...note,title:'Updated title',updatedAt:'2026-11-22T21:55:00Z'};h.submit();h.button('Reload notebook').click();await tick();
  assert.equal(h.writes().length,1); assert.match(h.root.querySelector('.home-reader').textContent,/Updated title/);
  h.button('Delete').click(); assert.match(h.root.querySelector('form').textContent,/Delete “Updated title”/);h.submit();await tick();
  assert.equal(h.writes()[1].payload.expectedUpdatedAt,notes[0].updatedAt);assert.notEqual(h.writes()[0].payload.operationKey,h.writes()[1].payload.operationKey); h.cleanup();
});
test('pending note deletion cannot replace another draft or leave a stale deleted row', async () => {
  let resolve;const h=await fixture(()=>new Promise(r=>{resolve=r}),[note,{...note,id:'keep',title:'Keep this'}]);
  h.button('Delete').click();h.submit();h.submit();assert.equal(h.writes().length,1);assert.ok(h.button('Deleting…').disabled);
  h.root.querySelectorAll('.home-entry-list button')[1].click();h.button('Edit').click();const input=h.root.querySelector('textarea');input.value='Unsubmitted';
  resolve({ok:true,deleted:true,entryId:note.id});await tick();assert.equal(h.root.querySelector('textarea'),input);assert.equal(input.value,'Unsubmitted');
  assert.ok(h.button('Notebook · 1'));assert.equal(h.root.querySelectorAll('.home-entry-list button').length,1);h.button('Cancel').click();
  assert.match(h.root.querySelector('.home-reader').textContent,/Keep this/);h.cleanup();
});

for (const action of ['Add note', 'Edit']) test(`mounted notebook ${action} counts code points and preserves rejected draft`, async () => {
  const h = await fixture(async (_p, i) => ({ ok: true, entry: { ...note, ...JSON.parse(i.body) } }));
  try {
    h.button(action).click();
    const text = h.root.querySelector('textarea');
    assert.equal(text.hasAttribute('maxlength'), false);
    text.value = '😀'.repeat(8001);
    text.dispatchEvent(h.event('input'));
    h.submit(); await tick();
    assert.equal(h.writes().length, 0);
    assert.equal(text.value, '😀'.repeat(8001));
    assert.match(text.validationMessage, /8000 code points/);
    h.button('Inventory · 1').click();
    h.button('Notebook · 1').click();
    h.button(action).click();
    const reopened = h.root.querySelector('textarea');
    assert.equal(reopened.value, '😀'.repeat(8001));
    const title = h.root.querySelector('input');
    title.value = '😀'.repeat(201); title.dispatchEvent(h.event('input'));
    reopened.value = '😀'.repeat(8000);
    reopened.dispatchEvent(h.event('input'));
    assert.equal(reopened.validationMessage, '');
    h.submit(); assert.equal(h.writes().length, 0); assert.match(title.validationMessage, /200 code points/);
    title.value = '😀'.repeat(200); title.dispatchEvent(h.event('input'));
    h.submit(); await tick();
    assert.equal(h.writes().length, 1);
    assert.equal(h.writes()[0].method, action === 'Edit' ? 'PUT' : 'POST');
    assert.equal(h.writes()[0].payload.text, '😀'.repeat(8000));
    assert.equal(h.root.querySelector('form'), null);
  } finally { h.cleanup(); }
});
