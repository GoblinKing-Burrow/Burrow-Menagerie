import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { activate, MOD_ID } from '../server/index.mjs';
import { WORLD_SETTING_KEY } from '../server/world.mjs';
import { mountControl } from '../ui/control.js';

// Disposable host and browser: the UI API is backed by handlers registered by
// activate(), rather than a separately invented inventory response stub.
const clone = structuredClone;
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
function host() {
  const settingsData = new Map(), natives = new Map(), tools = new Map();
  let routes = new Map(), contextProvider, failWorldOnce = false;
  const settings = {
    async get(key, fallback = null) { return clone(settingsData.has(key) ? settingsData.get(key) : fallback); },
    async set(key, value) {
      settingsData.set(key, clone(value));
      if (key === WORLD_SETTING_KEY && failWorldOnce) {
        failWorldOnce = false;
        throw Error('uncertain settings acknowledgement');
      }
    },
  };
  const owned = {
    async list() { return [...natives.values()].map(value => clone(value)); },
    async read(id) { if (!natives.has(id)) throw Error('mod_owned_agent_not_found'); return clone(natives.get(id)); },
    async create(input) {
      const native = { id: input.id, name: input.name, enabled: input.enabled,
        modelConnectionId: input.modelConnectionId, model: input.model,
        modAgent: { ownerModId: MOD_ID, capabilities: input.capabilities, visibility: input.visibility } };
      natives.set(native.id, clone(native)); return clone(native);
    },
    async update(id, patch) {
      if (!natives.has(id)) throw Error('mod_owned_agent_not_found');
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw Error('invalid native metadata patch');
      const updated = { ...natives.get(id), ...clone(patch) };
      natives.set(id, updated);
      return clone(updated);
    },
    referenceImages: { async get() { return null; }, async put() { throw Error('Unexpected image put'); }, async remove() { throw Error('Unexpected image remove'); } },
  };
  const context = {
    id: MOD_ID, settings,
    agents: { owned, context: { register(fn) { contextProvider = fn; }, registerShared() {} },
      sessions: { async create() { throw Error('Unexpected visit session'); } },
      turns: { async submit() { throw Error('Unexpected visit turn'); }, async read() { throw Error('Unexpected visit receipt'); } },
      runs: { async list() { return { events: [], nextCursor: null, hasMore: false }; },
        async activity() { return { runs: [] }; }, onCompleted() {} } },
    models: { async list() { return [{ connectionId: 'fixture', model: 'fixture/model' }]; } },
    scheduler: { async list() { return { jobs: [], hasMore: false, nextCursor: null }; },
      async create() { throw Error('Unexpected dream job creation'); },
      async update() { throw Error('Unexpected dream job update'); },
      async trigger() { throw Error('Unexpected dream job trigger'); } },
    tools: { register(definition) { tools.set(definition.name, definition); } },
    logger: { error() {} },
  };
  async function boot() {
    routes = new Map();
    context.api = Object.fromEntries(['get', 'post', 'put', 'delete'].map(method =>
      [method, (pattern, handler) => routes.set(`${method.toUpperCase()} ${pattern}`, handler)]));
    await activate(context);
  }
  async function request(method, url, body, auth = { enabled: true, authenticated: true }) {
    for (const [key, handler] of routes) {
      const [verb, pattern] = key.split(' ');
      if (verb !== method) continue;
      const names = [];
      const patternParts = pattern.split('/').map(part => part.startsWith(':') ? (names.push(part.slice(1)), '([^/]+)') : part);
      const match = new RegExp(`^${patternParts.join('/')}$`).exec(url);
      if (match) return handler({ auth, body, params: Object.fromEntries(names.map((name, i) => [name, decodeURIComponent(match[i + 1])])) });
    }
    throw Error(`No registered ${method} ${url}`);
  }
  async function api(url, init) {
    const result = await request(init.method, url, init.body === undefined ? undefined : JSON.parse(init.body));
    return result.body;
  }
  return { boot, request, api, settingsData, context: () => contextProvider,
    tool: (input) => tools.get('menagerie_inventory').handler(input, { agentId: 'kerning', sessionId: 'fixture-session', runId: 'fixture-run' }),
    loseNextWorldAcknowledgement() { failWorldOnce = true; } };
}
async function setup(t) {
  const h = host(); await h.boot();
  const created = await h.request('POST', '/residents', {
    id: 'kerning', name: 'Kerning', soul: '', orientation: '', modelConnectionId: 'fixture', model: 'fixture/model',
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal((await h.request('GET', '/residents')).status, 200, JSON.stringify((await h.request('GET', '/residents')).body));
  const dom = new JSDOM('<main></main>');
  const oldDocument = globalThis.document, oldWindow = globalThis.window;
  globalThis.document = dom.window.document; globalThis.window = dom.window;
  const root = document.querySelector('main');
  const dispose = mountControl({ root, api: h.api });
  t.after(() => { dispose(); dom.window.close(); globalThis.document = oldDocument; globalThis.window = oldWindow; });
  await tick();
  const button = label => [...root.querySelectorAll('button')].find(node => node.textContent === label);
  const field = label => [...root.querySelectorAll('label')].find(node => node.querySelector('span')?.textContent === label)?.querySelector('input,textarea,select');
  const set = (label, value) => {
    const node = field(label); assert.ok(node, `field ${label}`);
    node.value = String(value);
    node.dispatchEvent(new dom.window.Event(node.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  };
  const submit = async () => {
    const form = root.querySelector('form'); assert.ok(form);
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await tick();
  };
  const inventory = () => [...root.querySelectorAll('.home-tabs button')].find(node => node.textContent.startsWith('Inventory ·'))?.click();
  for (let i = 0; i < 20 && !root.querySelector('.home-tabs'); i++) await tick();
  assert.ok(root.querySelector('.home-tabs'), root.textContent);
  inventory();
  return { ...h, root, button, field, set, submit, inventory };
}

test('mounted inventory Add then Edit writes through registered routes into durable resident world', async t => {
  const h = await setup(t);
  assert.match(h.root.textContent, /No inventory items yet/);
  h.button('Add item').click();
  h.set('Name', 'Tiny shell'); h.set('Description', 'A keepsake'); h.set('Quantity', 3); h.set('Use', 'consumable');
  await h.submit();
  assert.match(h.root.querySelector('[role=status]').textContent, /Item saved/);
  let item = (await h.request('GET', '/residents/kerning/inventory')).body.items[0];
  assert.equal(item.name, 'Tiny shell'); assert.equal(item.quantity, 3); assert.equal(item.consumable, true);
  assert.deepEqual(item.origin.actor, { kind: 'operator' });
  assert.deepEqual(item.owner, { kind: 'agent', agentId: 'kerning' });
  assert.deepEqual(item.holder, { kind: 'agent', agentId: 'kerning' });
  assert.equal(h.settingsData.get(WORLD_SETTING_KEY).items.length, 1);
  h.button('Edit').click(); h.set('Name', 'Shiny shell'); h.set('Description', 'Kept safely');
  h.set('Quantity', 5); h.set('Use', 'permanent'); await h.submit();
  assert.match(h.root.querySelector('.home-reader').textContent, /Shiny shell/);
  const edited = (await h.request('GET', '/residents/kerning/inventory')).body.items[0];
  assert.equal(edited.id, item.id); assert.equal(edited.name, 'Shiny shell');
  assert.equal(edited.description, 'Kept safely'); assert.equal(edited.quantity, 5); assert.equal(edited.consumable, false);
  assert.deepEqual(edited.origin, item.origin); assert.deepEqual(edited.owner, item.owner);
  assert.equal(edited.history.at(-1).kind, 'operator-edited');
  assert.deepEqual(edited.history.at(-1).actor, { kind: 'operator' });
  await h.boot();
  assert.deepEqual((await h.request('GET', '/residents/kerning')).body.inventory[0], edited);
  const records = await h.context()({ agentId: 'kerning', sessionId: 'fixture-session' });
  assert.equal(JSON.parse(records.context.find(record => record.name === 'inventory').content)[0].name, 'Shiny shell');
});

test('resident-added provenance survives UI edit and uncertain add acknowledgement retries without duplicate', async t => {
  const h = await setup(t);
  const residentItem = (await h.tool({ operation: 'add', operationKey: 'resident-gift', item: {
    name: 'Resident hoard', quantity: 2, consumable: false,
  } })).item;
  // Fresh route-backed resident detail, not a fabricated UI item.
  const initial = await h.request('GET', '/residents/kerning');
  assert.equal(initial.body.inventory[0].id, residentItem.id);
  // Re-mount to obtain the updated inventory through the actual detail route.
  const unmount = mountControl({ root: h.root, api: h.api });
  t.after(unmount);
  await tick(); h.inventory();
  h.button('Edit').click(); h.set('Name', 'Resident hoard, labeled'); await h.submit();
  const preserved = (await h.request('GET', '/residents/kerning/inventory')).body.items[0];
  assert.deepEqual(preserved.origin, residentItem.origin);
  assert.deepEqual(preserved.history[0], residentItem.history[0]);
  h.button('Edit').click(); h.set('Name', 'Unsaved local label');
  const concurrent = await h.request('PUT', `/residents/kerning/inventory/${encodeURIComponent(preserved.id)}`, {
    operationKey: 'another-operator-edit', expectedUpdatedAt: preserved.updatedAt,
    name: 'Concurrent label',
  });
  assert.equal(concurrent.status, 200);
  await h.submit();
  assert.equal(h.field('Name').value, 'Unsaved local label');
  assert.match(h.root.querySelector('form [role=alert]').textContent, /changed since you opened it/);
  assert.equal((await h.request('GET', '/residents/kerning/inventory')).body.items[0].name, 'Concurrent label');
  h.button('Cancel').click();
  h.loseNextWorldAcknowledgement();
  h.button('Add item').click(); h.set('Name', 'Retry shell'); await h.submit();
  assert.equal(h.field('Name').value, 'Retry shell');
  assert.equal(h.root.querySelector('form [role=alert]').textContent, 'internal_error');
  const count = h.settingsData.get(WORLD_SETTING_KEY).items.length;
  await h.boot(); // a new activation loads the committed-but-unacknowledged world
  await h.submit();
  assert.equal(h.settingsData.get(WORLD_SETTING_KEY).items.length, count);
  assert.match(h.root.querySelector('[role=status]').textContent, /Item saved/);
  assert.equal((await h.request('GET', '/residents/kerning/inventory')).body.items.filter(item => item.name === 'Retry shell').length, 1);
});

test('operator delete persists removal and provenance, retries lost acknowledgement after restart once', async t => {
  const h = await setup(t);
  const original = (await h.tool({ operation: 'add', operationKey: 'gift-delete', item: { name: 'Jumbo shrimp', quantity: 1, consumable: true } })).item;
  const path = `/residents/kerning/inventory/${original.id}`;
  const body = { operationKey: 'delete-shrimp', expectedUpdatedAt: original.updatedAt };
  assert.equal((await h.request('DELETE', path, body, { enabled: true, authenticated: false })).status, 401);
  assert.equal((await h.request('DELETE', path, { ...body, expectedUpdatedAt: '2020-01-01T00:00:00.000Z' })).status, 409);
  h.loseNextWorldAcknowledgement();
  assert.equal((await h.request('DELETE', path, body)).status, 500);
  await h.boot();
  const retry = await h.request('DELETE', path, body);
  assert.equal(retry.status, 200); assert.equal(retry.body.replayed, true);
  assert.equal(retry.body.item.quantity, 0);
  assert.deepEqual((await h.request('GET', '/residents/kerning/inventory')).body.items, []);
  assert.deepEqual((await h.request('GET', '/residents/kerning')).body.inventory, []);
  const archived = h.settingsData.get(WORLD_SETTING_KEY).items.find(i => i.id === original.id);
  assert.deepEqual(archived.origin, original.origin);
  assert.deepEqual(archived.owner, original.owner); assert.deepEqual(archived.holder, original.holder);
  assert.equal(archived.history.filter(e => e.kind === 'operator-removed').length, 1);
  const records = await h.context()({ agentId: 'kerning', sessionId: 'fixture-session' });
  assert.deepEqual(JSON.parse(records.context.find(r => r.name === 'inventory').content), []);
});

test('mounted delete confirmation writes through real registered DELETE then survives reload', async t => {
  const h = await setup(t);
  h.button('Add item').click(); h.set('Name', 'Unwanted shrimp'); await h.submit();
  h.button('Delete').click();
  const confirm = [...h.root.querySelectorAll('button')].find(n => /Delete item/.test(n.textContent));
  assert.ok(confirm, h.root.textContent); confirm.click(); await tick();
  assert.deepEqual((await h.request('GET', '/residents/kerning/inventory')).body.items, []);
  await h.boot();
  assert.deepEqual((await h.request('GET', '/residents/kerning')).body.inventory, []);
});

test('mounted notebook create/edit accepts 8000 emoji through registered routes and survives restart', async t => {
  const h = await setup(t);
  h.button('Notebook · 0').click();
  for (const action of ['Add note', 'Edit']) {
    h.button(action).click();
    h.set('Note', '😀'.repeat(8001));
    const before = clone(h.settingsData.get(WORLD_SETTING_KEY));
    await h.submit();
    assert.deepEqual(h.settingsData.get(WORLD_SETTING_KEY), before);
    assert.equal(h.field('Note').value, '😀'.repeat(8001));
    h.set('Note', '😀'.repeat(8000));
    await h.submit();
    assert.equal(h.root.querySelector('form'), null);
    const saved = h.settingsData.get(WORLD_SETTING_KEY).notebook;
    assert.equal(saved.length, 1);
    assert.equal(saved[0].text, '😀'.repeat(8000));
  }
  await h.boot();
  const read = await h.request('GET', '/residents/kerning/notebook');
  assert.equal(read.body.entries[0].text, '😀'.repeat(8000));
  const before = clone(h.settingsData.get(WORLD_SETTING_KEY));
  for (const method of ['POST', 'PUT']) {
    const url = '/residents/kerning/notebook' + (method === 'PUT' ? `/${read.body.entries[0].id}` : '');
    const denied = await h.request(method, url, { operationKey: `denied-${method}`, text: '😀'.repeat(8000) }, { enabled: true, authenticated: false });
    assert.equal(denied.status, 401);
  }
  assert.deepEqual(h.settingsData.get(WORLD_SETTING_KEY), before);
});
