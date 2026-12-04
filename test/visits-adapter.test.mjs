import test from 'node:test';
import assert from 'node:assert/strict';
import { activate, MOD_ID } from '../server/index.mjs';
import { DEFAULT_VISIT_CONFIGURATION, VISITS_SETTING_KEY } from '../server/visits.mjs';
const clone = structuredClone;
test('real adapter routes enforce auth/closed settings, durable independent key and wire run callback', async () => {
  const data = new Map(), routes = new Map(); let wake;
  await activate({ id: MOD_ID, settings: { async get(k, fallback) { return clone(data.get(k) ?? fallback); }, async set(k, v) { data.set(k, clone(v)); } }, agents: {
    owned: { async list() { return []; }, async read() {}, async create() {}, async update() {} },
    context: { register() {}, registerShared() {} }, sessions: { async create() {} }, turns: { async submit() {}, async read() {} },
    runs: { async list() { return { events: [], nextCursor: null, hasMore: false }; }, async activity() { return { runs: [] }; }, onCompleted(fn) { wake = fn; } },
  }, tools: { register() {} }, api: Object.fromEntries(['get', 'post', 'put', 'delete'].map(method => [method, (path, fn) => routes.set(`${method} ${path}`, fn)])) });
  const get = (auth = { enabled: true, authenticated: true }) => routes.get('get /social-visits/settings')({ auth });
  const diagnostics = (auth = { enabled: true, authenticated: true }) => routes.get('get /social-visits/decisions')({ auth });
  const put = (body, auth = { enabled: true, authenticated: true }) => routes.get('put /social-visits/settings')({ auth, body });
  assert.deepEqual((await get()).body, { ok: true, configuration: DEFAULT_VISIT_CONFIGURATION });
  assert.equal((await get({ enabled: true, authenticated: false })).status, 401);
  assert.equal((await diagnostics({ enabled: true, authenticated: false })).status, 401);
  assert.deepEqual((await diagnostics()).body, { ok: true, cursor: null, initialized: true, historyStartCursor: null, decisionLimit: 200, decisions: [], pending: [] });
  assert.equal((await put({ ...DEFAULT_VISIT_CONFIGURATION, enabled: true }, { enabled: true, authenticated: false })).status, 401);
  for (const body of [{ enabled: false }, { ...DEFAULT_VISIT_CONFIGURATION, chancePercent: 101 }, { ...DEFAULT_VISIT_CONFIGURATION, cooldownMinutes: 1.1 }]) assert.equal((await put(body)).status, 400);
  const wanted = { ...DEFAULT_VISIT_CONFIGURATION, minRunMinutes: Number.MAX_SAFE_INTEGER, cooldownMinutes: 0 };
  assert.deepEqual((await put(wanted)).body, { ok: true, configuration: wanted });
  assert.deepEqual((await get()).body.configuration, wanted);
  assert.deepEqual(data.get(VISITS_SETTING_KEY).configuration, wanted);
  assert.equal(typeof wake, 'function'); await wake({ cursor: '1' });
});
