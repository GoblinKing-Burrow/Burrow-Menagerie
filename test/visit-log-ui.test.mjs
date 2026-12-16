import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { mountControl } from '../ui/control.js';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const entry = (id = 'v1', agentId = 'r0') => ({ id, agentId, visitorAgentId: 'visitor-one', createdAt: '2026-11-09T15:00:00Z', summary: 'A <literal> visit summary.\nSecond line.', unfinished: 'Bring the sketches next time.', source: { sessionId: 'visit-session', runId: 'run-1' } });
function fixture(t, handler, write, mount = mountControl) {
  const dom = new JSDOM('<main></main>');
  const oldDocument = globalThis.document, oldWindow = globalThis.window;
  globalThis.document = dom.window.document; globalThis.window = dom.window;
  const root = document.querySelector('main'), calls = [];
  const residents = [{ agentId: 'r0', name: 'Resident Zero' }, { agentId: 'r1', name: 'Resident One' }];
  const api = async (url, init) => {
    calls.push({ url, ...init });
    if (init.method !== 'GET') { assert.ok(write, 'unexpected mutation'); return write(url, JSON.parse(init.body)); }
    if (url.startsWith('/visit-log?')) return handler ? handler(new URLSearchParams(url.split('?')[1]), init, calls) : { ok: true, entries: [entry()], nextCursor: null };
    if (url === '/residents') return { ok: true, residents };
    return { ok: true, resident: residents.find(r => url.endsWith(r.agentId)), notebook: [{ id: 'n', title: 'Resident note', text: 'Separate notebook text' }], inventory: [] };
  };
  const dispose = mount({ root, api });
  t.after(() => { dispose(); dom.window.close(); globalThis.document = oldDocument; globalThis.window = oldWindow; });
  const button = text => [...root.querySelectorAll('button')].find(b => b.textContent === text);
  const visitCalls = () => calls.filter(c => c.url.startsWith('/visit-log?'));
  return { dom, root, calls, dispose, button, visitCalls };
}

test('Browsing Visit Log is lazy, resident scoped, separate and nonmutating', async t => {
  const h = fixture(t); await tick();
  assert.equal(h.visitCalls().length, 0);
  h.button('Inventory · 0').click(); await tick();
  assert.equal(h.visitCalls().length, 0);
  h.button('Visit Log').click(); await tick();
  const query = new URLSearchParams(h.visitCalls()[0].url.split('?')[1]);
  assert.equal(query.get('agentId'), 'r0'); assert.equal(query.get('limit'), '50');
  assert.equal(h.root.querySelector('[aria-label="Visit log entries"]').querySelectorAll('button').length, 1);
  const reader = h.root.querySelector('.home-reader');
  assert.match(reader.textContent, /Visit by visitor-one/);
  assert.match(reader.textContent, /A <literal> visit summary\.\nSecond line\./);
  assert.match(reader.textContent, /Unfinished threadsBring the sketches next time/);
  assert.match(reader.textContent, /visit-session/);
  assert.equal(reader.querySelector('time').dateTime, '2026-11-09T15:00:00Z');
  assert.equal(reader.querySelector('literal'), null);
  assert.equal(h.button('Edit'), undefined); assert.equal(h.button('Add note'), undefined); assert.equal(h.button('Add item'), undefined);
  assert.ok(h.calls.every(c => c.method === 'GET' && c.body === undefined));
  h.button('Notebook · 1').click();
  assert.match(h.root.querySelector('.home-reader').textContent, /Separate notebook text/);
  assert.equal(h.visitCalls()[0].signal.aborted, true);
});

test('cursor pagination appends unique rows, retains selected reader and selection focus', async t => {
  const h = fixture(t, q => q.has('cursor')
    ? { ok: true, entries: [entry(), entry('v2')], nextCursor: null }
    : { ok: true, entries: [entry()], nextCursor: 'opaque/+? cursor' });
  await tick(); h.button('Visit Log').click(); await tick();
  const reader = h.root.querySelector('.home-reader'), article = reader.firstChild;
  reader.scrollTop = 80;
  assert.equal(h.root.querySelector('.home-visit-count').textContent, '1 visit loaded');
  h.button('Load more').focus(); h.button('Load more').click(); await tick();
  assert.equal(new URLSearchParams(h.visitCalls()[1].url.split('?')[1]).get('cursor'), 'opaque/+? cursor');
  assert.equal(h.root.querySelectorAll('.home-entry-list button').length, 2);
  assert.equal(reader.firstChild, article); assert.equal(reader.scrollTop, 80);
  assert.equal(document.activeElement, reader);
  assert.equal(h.root.querySelector('.home-visit-count').textContent, '2 visits');
  assert.equal(h.button('Load more').hidden, true);
  h.root.querySelectorAll('.home-entry-list button')[1].click();
  assert.equal(h.root.querySelector('[data-visit-id="v2"]').getAttribute('aria-pressed'), 'true');
});

test('empty state offers to write without inventing records', async t => {
  const h = fixture(t, () => ({ ok: true, entries: [], nextCursor: null }));
  await tick(); h.button('Visit Log').click(); await tick();
  assert.match(h.root.textContent, /No visits logged yet\./); assert.ok(h.button('Write an entry'));
  assert.equal(h.root.querySelectorAll('.home-entry-list button').length, 0);
  assert.equal(h.root.querySelector('.home-reader').textContent, '');
  assert.equal(h.button('Load more').hidden, true);
  assert.equal(h.root.querySelector('[role="alert"]'), null);
});

test('a hot-updated control opens the current Visit Log editor despite a previously imported read-only helper', async t => {
  // One module registry, two control URLs, just like a tab kept open across a mod update.
  const dir = await mkdtemp(join(tmpdir(), 'menagerie-ui-update-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = name => join(dir, name);
  const install = name => copyFile(new URL(`../ui/${name}`, import.meta.url), file(name));
  await writeFile(file('package.json'), '{"type":"module"}');
  await Promise.all([install('control.js'), install('shared.js')]);
  await writeFile(file('visit-log.js'), 'export function mountVisitLog() {}');
  const control = pathToFileURL(file('control.js')).href;
  await import(pathToFileURL(file('visit-log.js')).href); // legacy unversioned import
  await import(`${control}?v=previous`);
  await install('visit-log.js');
  const updated = await import(`${control}?v=current`);
  const h = fixture(t, () => ({ ok: true, entries: [], nextCursor: null }), undefined, updated.mountControl);
  await tick(); h.button('Visit Log').click(); await tick();
  const write = h.button('Write an entry');
  assert.ok(write, 'updated control reused an earlier Visit Log module');
  write.click();
  assert.match(h.root.querySelector('form').textContent, /Signed by Goblin King/);
  assert.ok(h.calls.every(call => call.method === 'GET'));
});

for (const append of [false, true]) test(`recoverable ${append ? 'next-page' : 'initial'} error retries the correct page without dropping records`, async t => {
  let failed = false;
  const h = fixture(t, q => {
    if (q.has('cursor') === append && !failed) { failed = true; return { ok: false, error: 'Temporary failure' }; }
    return { ok: true, entries: [entry(q.has('cursor') ? 'v2' : 'v1')], nextCursor: q.has('cursor') ? null : 'page-2' };
  });
  await tick(); h.button('Visit Log').click(); await tick();
  if (append) { h.button('Load more').click(); await tick(); }
  assert.match(h.root.querySelector('[role="alert"]').textContent, /Temporary failure/);
  assert.equal(h.root.querySelectorAll('.home-entry-list button').length, append ? 1 : 0);
  h.button('Retry').focus(); h.button('Retry').click(); await tick();
  assert.equal(document.activeElement, h.root.querySelector('.home-reader'));
  assert.equal(h.root.querySelector('[role="alert"]'), null);
  assert.equal(h.root.querySelectorAll('.home-entry-list button').length, append ? 2 : 1);
  assert.equal(new URLSearchParams(h.visitCalls().at(-1).url.split('?')[1]).has('cursor'), append);
});

for (const navigation of ['resident', 'tab', 'unmount']) test(`pending Visit Log response is aborted and ignored after ${navigation} navigation`, async t => {
  const pending = deferred();
  const h = fixture(t, q => q.get('agentId') === 'r0' ? pending.promise : { ok: true, entries: [entry('r1-visit', 'r1')], nextCursor: null });
  await tick(); h.button('Visit Log').click(); await tick();
  const call = h.visitCalls()[0];
  if (navigation === 'resident') h.root.querySelector('[aria-label="Resident One"]').click();
  else if (navigation === 'tab') h.button('Notebook · 1').click();
  else h.dispose();
  await tick(); assert.equal(call.signal.aborted, true);
  pending.resolve({ ok: true, entries: [{ ...entry(), summary: 'Stale response' }], nextCursor: null }); await tick();
  assert.doesNotMatch(h.root.textContent, /Stale response/);
  if (navigation === 'resident') {
    assert.match(h.root.querySelector('h3').textContent, /Resident One/);
    assert.equal(h.root.querySelector('[data-visit-id="r1-visit"]').getAttribute('aria-pressed'), 'true');
  } else if (navigation === 'tab') assert.match(h.root.querySelector('.home-reader').textContent, /Separate notebook text/);
  else assert.equal(h.root.childElementCount, 0);
});

test('loading is announced, repeat page requests are blocked and absent optional fields stay absent', async t => {
  const pending = deferred();
  const h = fixture(t, q => q.has('cursor') ? pending.promise : { ok: true, entries: [{ ...entry(), unfinished: undefined, source: {} }], nextCursor: 'page-2' });
  await tick(); h.button('Visit Log').click(); await tick();
  assert.doesNotMatch(h.root.querySelector('.home-reader').textContent, /Unfinished threads|Source/);
  h.button('Load more').click(); h.button('Load more').click();
  assert.equal(h.button('Load more').disabled, true);
  assert.equal(h.root.querySelector('.home-entry-list').getAttribute('aria-busy'), 'true');
  assert.match(h.root.querySelector('.home-visit-status').textContent, /Loading visits/);
  assert.equal(h.visitCalls().length, 2);
  pending.resolve({ ok: true, entries: [], nextCursor: null }); await tick();
  assert.equal(h.root.querySelector('.home-entry-list').hasAttribute('aria-busy'), false);
});

test('malformed pagination response yields an actionable retry rather than a false empty state', async t => {
  const h = fixture(t, () => ({ ok: true, entries: null }));
  await tick(); h.button('Visit Log').click(); await tick();
  assert.match(h.root.querySelector('[role="alert"]').textContent, /Invalid visit log response/);
  assert.equal(h.button('Retry').hidden, false);
  assert.doesNotMatch(h.root.textContent, /No visits logged/);
});

const operatorVisit = (values, agentId = 'r0') => ({ id: 'king-visit', agentId, source: { kind: 'operator' },
  createdAt: '2026-11-22T19:00:00Z', visitedOn: values.visitedOn, summary: values.summary });
async function composer(h) {
  await tick(); h.button('Visit Log').click(); h.button('Write an entry').click();
  return { date: h.root.querySelector('input[type=date]'), text: h.root.querySelector('textarea'),
    submit: () => h.root.querySelector('form').dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true })) };
}
test('explicit visit save sends the exact operator contract, selects the signed entry and keeps backdated day distinct from recorded time', async t => {
  const pending = deferred();
  const h = fixture(t, () => pending.promise, (url, values) => ({ ok: true, entry: operatorVisit(values) }));
  const f = await composer(h); await tick(); assert.equal(document.activeElement, f.text);
  assert.match(h.root.querySelector('form').textContent, /Signed by Goblin King/);
  assert.equal(f.text.hasAttribute('maxlength'), false); assert.ok(f.date.required);
  f.text.value = '😀'.repeat(4001); f.submit();
  assert.match(f.text.validationMessage, /4000 code points/);
  assert.equal(f.text.value, '😀'.repeat(4001));
  assert.equal(h.calls.filter(c => c.method !== 'GET').length, 0);
  f.date.value = '2026-11-01'; f.text.value = 'We crossed the bridge.\n<Literal> memory.';
  f.submit(); await tick();
  const [call] = h.calls.filter(c => c.method !== 'GET'); assert.equal(call.method, 'POST'); assert.equal(call.url, '/residents/r0/visit-log');
  const {operationKey, ...values} = JSON.parse(call.body); assert.match(operationKey, /^[0-9a-f-]{36}$/);
  assert.deepEqual(values, { visitedOn: '2026-11-01', summary: f.text.value });
  // The first list response may race the receipt; neither duplicate nor replace it.
  pending.resolve({ok:true,entries:[operatorVisit(values), entry()],nextCursor:null}); await tick();
  assert.equal(h.root.querySelector('.home-visit-count').textContent, '2 visits');
  assert.equal(h.root.querySelectorAll('[data-visit-id="king-visit"]').length, 1);
  const row = h.root.querySelector('[data-visit-id="king-visit"]'), reader = h.root.querySelector('.home-reader');
  assert.equal(row.getAttribute('aria-pressed'), 'true'); assert.equal(row.querySelector('.home-entry-title').textContent, 'Goblin King');
  for (const surface of [row, reader]) {
    const day = surface.querySelector('time[datetime="2026-11-01"]'); assert.ok(day);
    assert.equal(day.textContent, new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeZone:'UTC'}).format(Date.UTC(2026,10,1)));
  }
  assert.match(reader.textContent, /Visit by Goblin King/); assert.match(reader.textContent,/We crossed the bridge\.\n<Literal> memory\./);
  assert.doesNotMatch(reader.textContent,/undefined/); assert.ok(reader.querySelector('time[datetime="2026-11-22T19:00:00Z"]'));
  assert.equal(reader.querySelector('form,literal'), null); assert.equal(document.activeElement, reader);
});
test('empty date, blank text and Cancel do not write; a pending initial list cannot interrupt composition', async t => {
  const pending = deferred(), h = fixture(t, () => pending.promise); const f = await composer(h);
  f.date.value = ''; f.text.value = 'A visit'; f.submit(); assert.equal(f.date.validity.valueMissing, true);
  f.date.value = '2024-02-29'; f.text.value = ' \n '; f.submit(); assert.equal(f.text.validationMessage, 'Enter a visit log entry.');
  pending.resolve({ok:true,entries:[entry()],nextCursor:null}); await tick(); assert.equal(document.activeElement, f.text);
  h.button('Cancel').click(); assert.equal(h.calls.filter(c=>c.method!=='GET').length, 0);
  assert.match(h.root.querySelector('.home-reader').textContent,/Visit by visitor-one/); assert.equal(document.activeElement, h.button('Write an entry'));
});
test('uncertain visit write retains the draft across tabs, retries the same key, changes key for a changed day and blocks double-submit', async t => {
  const pending = deferred(); let tries = 0;
  const h = fixture(t, undefined, () => ++tries === 1 ? pending.promise : {ok:false,error:'Connection interrupted'});
  const f = await composer(h); f.date.value='2024-02-29'; f.text.value='Keep the lantern lit'; f.submit(); f.submit();
  assert.equal(tries, 1); assert.ok(f.text.disabled && f.date.disabled && h.button('Cancel').disabled);
  h.button('Notebook · 1').click(); h.button('Visit Log').click(); h.button('Write an entry').click(); await tick();
  assert.equal(h.button('Saving…').disabled, true);
  pending.resolve({ok:false,error:'Connection interrupted'}); await tick();
  assert.match(h.root.querySelector('form [role=alert]').textContent,/Connection interrupted/);
  assert.equal(h.root.querySelector('textarea').value,'Keep the lantern lit'); assert.equal(h.root.querySelector('input').value,'2024-02-29');
  f.submit(); await tick(); h.root.querySelector('input').value='2024-03-01'; f.submit(); await tick();
  const keys=h.calls.filter(c=>c.method==='POST').map(c=>JSON.parse(c.body).operationKey);
  assert.equal(keys[0],keys[1]); assert.notEqual(keys[1],keys[2]);
});
for (const retire of ['resident','unmount']) test(`late operator visit never appears after ${retire}`, async t => {
  const pending=deferred(), h=fixture(t,()=>({ok:true,entries:[],nextCursor:null}),()=>pending.promise);
  const f=await composer(h); f.date.value='2026-11-01'; f.text.value='Private to this resident'; f.submit();
  if(retire==='resident') h.root.querySelector('[aria-label="Resident One"]').click(); else h.dispose();
  await tick(); const before=h.root.innerHTML;
  pending.resolve({ok:true,entry:operatorVisit({visitedOn:'2026-11-01',summary:'Private to this resident'})}); await tick();
  assert.equal(h.root.innerHTML,before);
});
