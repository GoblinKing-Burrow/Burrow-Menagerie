import { exceedsPoints, el, button, field, path, scope, uuid } from './shared.js';

const visitorName = entry => entry.source?.kind === 'operator' ? 'Goblin King' : entry.visitorAgentId;
const calendarDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const formatVisitDate = day => calendarDate.format(new Date(`${day}T12:00:00Z`));
function localToday() {
  const today = new Date();
  return [today.getFullYear(), today.getMonth() + 1, today.getDate()].map(n => String(n).padStart(2, '0')).join('-');
}

// List reads belong to this tab; once submitted, a write belongs to the resident.
export function mountVisitLog({ root, actions, api, agentId, drafts, writeRequest }) {
  const entries = [];
  let selectedId = null, cursor = null, busy = false, retryAppend = false;
  const status = el('p', { role: 'status', 'aria-live': 'polite', className: 'home-visit-status' });
  const s = scope(api, status);
  const list = el('div', { className: 'home-entry-list', role: 'group', 'aria-label': 'Visit log entries' });
  const reader = el('div', { className: 'home-reader', tabIndex: 0, 'aria-label': 'Selected visit' });
  const count = el('span', { className: 'home-visit-count' });
  const more = button('Load more', () => load(true));
  const retry = button('Retry', () => load(retryAppend));
  more.hidden = retry.hidden = true;
  const feedback = el('div', { className: 'home-visit-feedback' }, status, retry);
  const footer = el('div', { className: 'home-visit-footer' }, count, more);
  const pane = el('div', { className: 'home-visit-list' }, feedback, list, footer);
  root.append(el('div', { className: 'home-workspace home-visit-workspace' }, pane, reader));
  const compose = button('Write an entry', openEditor);
  actions.append(compose);
  const draftKey = JSON.stringify([agentId, 'visit-log']);
  const draft = drafts.get(draftKey) || {};
  drafts.set(draftKey, draft);
  let editor;

  const timestamp = value => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
  };
  function show(entry) {
    editor = undefined;
    compose.disabled = false;
    selectedId = entry?.id ?? null;
    for (const row of list.children) row.setAttribute('aria-pressed', String(row.dataset.visitId === selectedId));
    reader.replaceChildren();
    if (!entry) return;
    const facts = el('dl');
    const add = (label, value) => facts.append(el('dt', { text: label }), el('dd', { text: value }));
    add('Visitor', visitorName(entry));
    if (entry.visitedOn) facts.append(el('dt', { text: 'Visited on' }), el('dd', {}, el('time', { dateTime: entry.visitedOn, text: formatVisitDate(entry.visitedOn) })));
    add('Resident', entry.agentId);
    facts.append(el('dt', { text: 'Recorded' }), el('dd', {}, el('time', { dateTime: entry.createdAt, title: entry.createdAt, text: timestamp(entry.createdAt) })));
    const article = el('article', {}, el('strong', { text: `Visit by ${visitorName(entry)}` }), facts,
      el('p', { text: entry.summary }));
    if (entry.unfinished) article.append(el('h4', { text: 'Unfinished threads' }), el('p', { text: entry.unfinished }));
    if (entry.source && entry.source.kind !== 'operator' && Object.keys(entry.source).length) article.append(el('details', {}, el('summary', { text: 'Source' }), el('pre', { text: JSON.stringify(entry.source, null, 2) })));
    reader.append(article);
    reader.scrollTop = 0;
  }
  function visitRow(entry) {
    const row = button('', () => show(entry));
    row.dataset.visitId = entry.id;
    row.setAttribute('aria-pressed', String(entry.id === selectedId));
    row.append(el('span', { className: 'home-entry-title', text: visitorName(entry) }),
      el('time', { className: 'home-entry-preview', dateTime: entry.visitedOn || entry.createdAt, title: entry.visitedOn || entry.createdAt,
        text: entry.visitedOn ? formatVisitDate(entry.visitedOn) : timestamp(entry.createdAt) }),
      el('span', { className: 'home-entry-preview', text: entry.summary }));
    return row;
  }
  function updateCount() {
    count.textContent = entries.length ? `${entries.length} ${entries.length === 1 ? 'visit' : 'visits'}${cursor ? ' loaded' : ''}` : '';
  }
  function clearDraft() {
    delete draft.summary; delete draft.visitedOn; delete draft.error;
    delete draft.operationKey; delete draft.fingerprint;
  }
  // A tab reopened during a pending write observes the same draft and receipt.
  draft.settled = entry => {
    if (entry) {
      if (!entries.some(known => known.id === entry.id)) {
        entries.unshift(entry); list.prepend(visitRow(entry));
      }
      updateCount();
      if (!busy && retry.hidden) status.textContent = '';
      if (editor || !selectedId) {
        const focus = !!editor;
        show(entry);
        if (focus) reader.focus({ preventScroll: true });
        list.scrollTop = 0;
      }
    } else editor?.refresh();
  };
  function openEditor() {
    draft.visitedOn ??= localToday();
    const date = el('input', { type: 'date', required: true, max: '9999-12-31', value: draft.visitedOn });
    const text = el('textarea', { className: 'home-draft-text', required: true, value: draft.summary || '' });
    const feedback = el('p', { 'aria-live': 'polite' });
    const save = el('button', { type: 'submit', className: 'primary', text: 'Save entry' });
    const cancel = button('Cancel', () => {
      clearDraft(); show(entries.find(entry => entry.id === selectedId) || entries[0]); compose.focus();
    });
    const form = el('form', { className: 'home-visit-editor', 'aria-label': 'Write an entry' },
      el('h4', { text: 'Write an entry' }), field('Visit date', date), field('Entry', text),
      el('p', { className: 'home-visit-signature', text: 'Signed by Goblin King' }),
      el('div', { className: 'card-actions' }, save, cancel), feedback);
    function refresh() {
      for (const control of [date, text, save, cancel]) control.disabled = !!draft.busy;
      save.textContent = draft.busy ? 'Saving…' : 'Save entry';
      feedback.setAttribute('role', draft.error ? 'alert' : 'status');
      feedback.textContent = draft.error || '';
    }
    date.addEventListener('input', () => { draft.visitedOn = date.value; });
    text.addEventListener('input', () => { draft.summary = text.value; text.setCustomValidity(''); });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (draft.busy || s.signal.aborted || !form.isConnected) return;
      text.setCustomValidity(!text.value.trim() ? 'Enter a visit log entry.' : exceedsPoints(text.value, 4000) ? 'Use at most 4000 code points.' : '');
      if (!form.reportValidity()) return;
      const payload = { visitedOn: date.value, summary: text.value };
      Object.assign(draft, payload);
      const fingerprint = JSON.stringify(payload);
      if (draft.fingerprint !== fingerprint) { draft.operationKey = uuid(); draft.fingerprint = fingerprint; }
      draft.busy = true; draft.error = ''; refresh();
      let saved;
      try {
        const { entry } = await writeRequest(`${path(agentId)}/visit-log`, 'POST', { operationKey: draft.operationKey, ...payload });
        if (!entry?.id || entry.agentId !== agentId || entry.source?.kind !== 'operator' || entry.visitedOn !== payload.visitedOn) throw new Error('Invalid visit entry response');
        saved = entry; clearDraft();
      } catch (error) {
        draft.error = error.message || 'Could not save entry.';
      } finally {
        draft.busy = false; draft.settled?.(saved);
      }
    });
    for (const row of list.children) row.setAttribute('aria-pressed', 'false');
    compose.disabled = true;
    editor = { refresh };
    refresh(); reader.replaceChildren(form); reader.scrollTop = 0;
    if (draft.busy) reader.focus({ preventScroll: true }); else text.focus();
  }
  async function load(append = false) {
    if (busy || (append && !cursor)) return;
    busy = true;
    more.disabled = retry.disabled = true;
    retry.hidden = true;
    status.setAttribute('role', 'status');
    status.textContent = 'Loading visits…';
    list.setAttribute('aria-busy', 'true');
    const query = new URLSearchParams({ agentId, limit: '50' });
    if (append) query.set('cursor', cursor);
    try {
      const response = await s.request(`/visit-log?${query}`);
      if (!Array.isArray(response.entries) || (response.nextCursor !== null && typeof response.nextCursor !== 'string')) throw new Error('Invalid visit log response');
      const known = new Set(entries.map(entry => entry.id));
      const page = response.entries.filter(entry => {
        if (known.has(entry.id)) return false;
        known.add(entry.id); return true;
      });
      entries.push(...page);
      cursor = response.nextCursor;
      list.append(...page.map(visitRow));
      if (!editor && selectedId === null) show(entries[0]);
      updateCount();
      status.textContent = entries.length ? '' : 'No visits logged yet.';
      more.hidden = !cursor;
      // Do not strand keyboard focus when the final Load more button vanishes.
      if ((more.hidden && document.activeElement === more) || document.activeElement === retry) reader.focus({ preventScroll: true });
    } catch (error) {
      if (s.signal.aborted) return;
      retryAppend = append;
      status.setAttribute('role', 'alert');
      status.textContent = `Could not load visits: ${error.message || 'Request failed'}`;
      more.hidden = true;
      retry.hidden = false;
    } finally {
      busy = false;
      if (!s.signal.aborted) {
        list.removeAttribute('aria-busy');
        more.disabled = retry.disabled = false;
      }
    }
  }
  load();
  return () => { delete draft.settled; s.dispose(); };
}
