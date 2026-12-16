// JSON Schema counts Unicode code points. Stop at the first excess point
// without allocating an array proportional to a pasted draft.
export function exceedsPoints(value, max) {
  if (value.length <= max) return false;
  let count = 0;
  for (const _ of value) if (++count > max) return true;
  return false;
}
export function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k,v] of Object.entries(attrs)) {
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'text') n.textContent = v;
    else if (k in n) n[k] = v;
    else n.setAttribute(k,v);
  }
  n.append(...children); return n;
}
export const button = (text, onclick) => el('button', {type:'button',text,onclick});
export const field = (text, input) => el('label',{className:'field menagerie-field'},el('span',{text}),input);
export const path = id => `/residents/${encodeURIComponent(id)}`;
export function scope(api, status) {
  const controller = new AbortController();
  const request = async (url, method = 'GET', body) => {
    const r = await api(url,{method,signal:controller.signal,...(body === undefined ? {} : {headers:{'content-type':'application/json'},body:JSON.stringify(body)})});
    if (controller.signal.aborted) throw new DOMException('Unmounted','AbortError');
    if (!r || r.ok !== true) throw new Error(r?.error || 'Invalid Menagerie response');
    return r;
  };
  const run = async fn => { try { return await fn(); } catch(e) { if (!controller.signal.aborted) { status.textContent = e.message || 'Request failed'; status.setAttribute('role','alert'); } } };
  return {request,run, signal:controller.signal,dispose:()=>controller.abort()};
}
export function shell(title) {
  const status = el('p',{role:'status','aria-live':'polite'});
  const body = el('div');
  const node = el('section',{className:'setting-section menagerie'},el('h2',{text:title}),status,body);
  const style = el('style',{text:'.menagerie{min-width:0;font-family:ui-sans-serif,system-ui,sans-serif}.menagerie input:not([type=checkbox]),.menagerie select,.menagerie textarea{box-sizing:border-box;width:100%;min-height:34px;padding:7px 9px;border:1px solid var(--line);border-radius:6px;background:var(--surface-input);color:var(--text);font:inherit}.menagerie button{padding:7px 11px;border:1px solid var(--line);border-radius:6px;background:var(--panel-2);color:var(--text);font:inherit;cursor:pointer}.menagerie button:disabled{opacity:.5;cursor:default}.menagerie :is(input,select,textarea,button,summary):focus-visible{outline:2px solid var(--accent);outline-offset:2px}.menagerie details{margin:10px 0}.menagerie summary{cursor:pointer;color:var(--muted)}.menagerie label:has(input[type=checkbox]){flex-direction:row;align-items:center;justify-content:space-between}.menagerie-field{display:flex;flex-direction:column;gap:.3rem;margin:.65rem 0}.menagerie textarea{width:100%;min-height:5rem}.menagerie .card-actions{display:flex;gap:.5rem;flex-wrap:wrap}.menagerie pre{white-space:pre-wrap;overflow-wrap:anywhere}.menagerie article{padding:.65rem 0;border-bottom:1px solid var(--border-color,#444)}'});
  node.prepend(style); return {node,status,body};
}
export function records(entries) {
  const list = el('div');
  if (!entries?.length) list.append(el('p',{text:'Nothing recorded yet.'}));
  const party=p=>p?.kind==='operator'?'Operator':p?.agentId || 'Not recorded';
  for (const entry of entries || []) {
    const facts=el('dl');
    const add=(label,value)=>{if(value!==undefined && value!==null && value!=='')facts.append(el('dt',{text:label}),el('dd',{text:String(value)}));};
    if(entry.from)add('From',party(entry.from));
    if(entry.to)add('To',party(entry.to));
    if(entry.participants)add('Participants',entry.participants.map(party).join(', '));
    for(const [key,label] of [['kind','Action'],['quantity','Quantity'],['status','Status'],['why','Why'],['occasion','Occasion'],['notes','Notes'],['when','When'],['where','Where'],['what','What'],['historical','Historical report'],['createdAt','Recorded'],['agentId','Resident'],['error','Error']])add(label,entry[key]);
    if(entry.recordedBy || entry.reportedBy)add('Recorded by',party(entry.recordedBy || entry.reportedBy));
    list.append(el('article',{},el('strong',{text:entry.title || entry.name || entry.item?.name || entry.kind || 'Entry'}),el('p',{text:entry.text || entry.what || entry.description || entry.answerText || entry.result?.answerText || ''}),...(facts.children.length?[el('details',{},el('summary',{text:'Details'}),facts)]:[])));
  }
  return list;
}
// A provider owns a catalog subset. Never make users scroll a combined model list.
export function modelSelector(
  models,
  selected = {},
  { inherit = false, prefix = "" } = {},
) {
  const root = el("div", {
    className: "settings-field-pair menagerie-model-picker",
  });
  const provider = el(
    "select",
    { required: !inherit, "aria-label": `${prefix}Provider` },
    el("option", {
      value: "",
      text: inherit ? "Use resident model" : "Select a provider",
    }),
  );
  const model = el("select", {
    required: true,
    "aria-label": `${prefix}Model`,
  });
  const connections = [
    ...new Map(models.map((item) => [item.connectionId, item])).values(),
  ];
  for (const connection of connections) {
    const name = connection.provider || connection.connectionId;
    const duplicates =
      connections.filter(
        (item) => (item.provider || item.connectionId) === name,
      ).length > 1;
    provider.append(
      el("option", {
        value: connection.connectionId,
        text: duplicates ? `${name} · ${connection.connectionId}` : name,
      }),
    );
  }
  function populate(selectedModel = "") {
    model.replaceChildren(
      el("option", {
        value: "",
        text: !provider.value && inherit ? "Resident model" : "Select a model",
      }),
    );
    const available = models.filter(
      (item) => item.connectionId === provider.value,
    );
    for (const item of available)
      model.append(
        el("option", { value: item.model, text: item.label || item.model }),
      );
    if (
      selectedModel &&
      !available.some((item) => item.model === selectedModel)
    ) {
      model.append(
        el("option", {
          value: selectedModel,
          text: `Unavailable model · ${selectedModel}`,
        }),
      );
    }
    model.disabled = !provider.value;
    model.value = selectedModel;
  }
  provider.addEventListener("change", () => populate());
  Object.defineProperty(root, "value", {
    get: () =>
      JSON.stringify(
        !provider.value && inherit
          ? [null, null]
          : [provider.value, model.value],
      ),
    set: (value) => {
      let pair;
      try {
        pair = JSON.parse(value);
      } catch {
        pair = ["", ""];
      }
      const [connectionId, selectedModel] = pair;
      // Missing saved providers stay explicitly invalid rather than becoming inheritance.
      const stale = provider.querySelector("[data-unavailable]");
      stale?.remove();
      if (
        connectionId &&
        !connections.some((item) => item.connectionId === connectionId)
      ) {
        provider.append(
          el("option", {
            value: connectionId,
            text: `Unavailable provider · ${connectionId}`,
            "data-unavailable": "true",
          }),
        );
      }
      provider.value = connectionId || "";
      populate(selectedModel || "");
    },
  });
  root.readSelection = ({ allowedPair } = {}) => {
    if (!provider.value && inherit)
      return { modelConnectionId: null, model: null };
    if (
      !models.some(
        (item) =>
          item.connectionId === provider.value && item.model === model.value,
      ) &&
      root.value !== allowedPair
    )
      throw new Error("Select an available provider and model.");
    return { modelConnectionId: provider.value, model: model.value };
  };
  root.append(
    field(`${prefix}Provider`, provider),
    field(`${prefix}Model`, model),
  );
  root.value = JSON.stringify([selected.modelConnectionId, selected.model]);
  return root;
}
export function modelValue(picker, options) {
  return picker.readSelection(options);
}

export function inventoryRecords(items) {
  const list=el('div');
  const party=p=>p?.kind==='operator'?'Operator':p?.agentId || 'Not recorded';
  if(!items?.length)list.append(el('p',{text:'Nothing recorded yet.'}));
  for(const item of items || []) {
    const facts=el('dl');
    const add=(label,value)=>facts.append(el('dt',{text:label}),el('dd',{text:String(value)}));
    add('Quantity',item.quantity);add('Use',item.consumable?'Consumable':'Permanent');
    add('Owner',party(item.owner));add('Held by',party(item.holder));
    if(item.loanId)add('Loan','Borrowed');
    if(item.origin) {
      add('Origin',`${item.origin.kind} · ${party(item.origin.actor)} · ${item.origin.at}`);
      for(const key of ['what','why','occasion','notes'])if(item.origin[key])add(key[0].toUpperCase()+key.slice(1),item.origin[key]);
    }
    for(const note of item.annotations || [])if(note.text)add('Note',note.text);
    list.append(el('article',{},el('strong',{text:item.name}),el('p',{text:item.description || ''}),el('details',{},el('summary',{text:'Details'}),facts)));
  }
  return list;
}

// randomUUID is secure-context-only; getRandomValues also works on LAN HTTP.
export function uuid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
