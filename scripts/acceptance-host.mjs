#!/usr/bin/env node
/** Disposable native acceptance composition. Never accepts a deployed DB URL.
 * The mod is copied byte-for-byte and activated by Core's actual child loader.
 * Only the loopback OpenAI-compatible model is a mock. No generation is used.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { access, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

export const targetRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const backendRoot = resolve(process.env.BURROW_CORE_ROOT || resolve(targetRoot, '../Burrow-Backend'));
export const modId = 'burrow-menagerie';
export const referencePNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJ1sAAAAASUVORK5CYII=', 'base64');
const sourceNames = ['postgres-composition', 'agent-registry', 'agent-profile-store', 'app-runtime', 'mod-runtime', 'mod-agent-runtime', 'mod-capabilities', 'mod-external-turns', 'scheduled-job-runtime',
  'agent-run-completion-dispatch', 'group-chat-service', 'chat-turn-controller', 'forge-agent-tools', 'mod-continuity', 'curator-runtime'];

export async function nativeBackendAvailability() {
  try {
    for (const name of sourceNames) await access(join(backendRoot, 'src', `${name}.mjs`));
    createRequire(join(backendRoot, 'package.json')).resolve('pg');
    return { available: true };
  } catch (error) { return { available: false, reason: `Sibling native backend source/dependencies unavailable (${error.code || 'import resolution failed'}) at ${backendRoot}` }; }
}
async function nativeModules() {
  const modules = await Promise.all(sourceNames.map(name => import(pathToFileURL(join(backendRoot, 'src', `${name}.mjs`)))));
  return Object.assign({}, ...modules);
}
export function nativeCall(id, name, args) {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}
export const residentToolCall = (id, name, args) => nativeCall(id, 'mod_agent_tool', { name, arguments: args });
export const ordinaryToolCall = (id, name, args) => nativeCall(id, 'mcp_call', { provider: `mod.${modId}`, mcpToolName: name, mcpArguments: args });
export function currentTask(body) {
  return body.messages?.findLast(message => typeof message.content === 'string' && message.content.startsWith('# current-message\n'))?.content || '';
}
export function currentRoundResults(body) {
  const index = body.messages.findLastIndex(message => typeof message.content === 'string' && message.content.startsWith('# current-message\n'));
  return body.messages.slice(index + 1).filter(message => message.role === 'tool');
}
export async function until(check, label, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { const value = await check(); if (value) return value; await delay(25); }
  assert.fail(`Timed out waiting for ${label}`);
}
async function treeManifest(root) {
  const entries = [];
  async function walk(dir, prefix = '') {
    for (const entry of (await readdir(dir, { withFileTypes: true })).filter(entry => !['.git','node_modules'].includes(entry.name)).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(join(dir, entry.name), relative);
      else if (entry.isFile()) entries.push({ path: relative, sha256: createHash('sha256').update(await readFile(join(dir, entry.name))).digest('hex') });
      else throw new Error(`Acceptance source must be plain files/directories: ${relative}`);
    }
  }
  await walk(root);
  return entries;
}
function privateDatabaseURL() {
  const runtime = process.env.BURROW_RUNTIME_ROOT;
  const socket = process.env.BURROW_POSTGRES_HOST;
  assert.equal(process.env.BURROW_TRACE_ISOLATION, '1', 'Use the backend disposable runner, not a deployed URL');
  assert.ok(runtime && socket?.startsWith(resolve(runtime) + sep), 'PostgreSQL socket must belong to the isolated runner root');
  const url = new URL(process.env.BURROW_POSTGRES_TEST_URL || 'invalid:');
  assert.equal(url.protocol, 'postgresql:');
  assert.equal(url.hostname, 'localhost');
  assert.equal(url.searchParams.get('host'), socket);
  assert.equal(url.password, '', 'Acceptance uses the private trust-authenticated runner cluster only');
  return url;
}
const sendJson = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
async function readJsonBody(req) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > 30 * 1024 * 1024) throw new Error('fixture_body_too_large'); chunks.push(chunk); }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : null;
}
async function listen(server) { await new Promise((resolveListen, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolveListen); }); return `http://127.0.0.1:${server.address().port}`; }
async function closeServer(server) { if (server?.listening) { server.closeAllConnections(); await new Promise(resolveClose => server.close(resolveClose)); } }

export async function createAcceptanceHost({ evidenceParent = '/tmp/menagerie-acceptance', modelResponder = null, continuityClock = undefined, dispatchRunCompletions = false } = {}) {
  const url = privateDatabaseURL();
  const native = await nativeModules();
  const pg = createRequire(join(backendRoot, 'package.json'))('pg');
  await mkdir(evidenceParent, { recursive: true });
  const evidenceDir = await mkdtemp(join(evidenceParent, 'run-'));
  const runtimeRoot = await mkdtemp(join(process.env.BURROW_RUNTIME_ROOT, 'menagerie-acceptance-'));
  const schema = `menagerie_acceptance_${randomBytes(8).toString('hex')}`;
  const admin = new pg.Pool({ connectionString: url.href, max: 2 });
  let pool, app, scheduler, dispatcher, continuity, modelServer, apiServer, baseURL, modelURL;
  let mods = [], closing, completionDispatch, groupChat;
  const groupChannelRuns = new Map();
  const allMods = [], requests = [], httpRequests = [], events = [], modelErrors = [], plans = new Map(), checkpoints = [];
  const logger = Object.fromEntries(['info', 'warn', 'error'].map(level => [level, (...args) => events.push({ level, args })]));
  logger.event = (event, fields, extra) => events.push({ event, fields, extra });
  const writeEvidence = (name, value) => writeFile(join(evidenceDir, name), JSON.stringify(value, null, 2) + '\n');
  const resolveAgentRuntime = async id => {
    const agent = await app.stores.agents.get(id);
    if (!agent) throw new Error('agent_not_found');
    if (!agent.enabled) throw new Error('agent_disabled');
    native.assertModAgentAvailable(agent);
    return native.ensureAgentRoots({ runtimeState: { workspaceRoot: join(runtimeRoot, 'workspace') }, agent });
  };
  async function close() {
    closing ||= (async () => {
      const errors = [];
      const attempt = async (name, action) => { try { await action(); } catch (error) { errors.push({ name, error: error.message }); } };
      await attempt('completions', () => completionDispatch?.close());
      await attempt('scheduler', () => scheduler?.close());
      await attempt('room turns', () => groupChat?.close());
      await attempt('dispatcher', () => dispatcher?.close());
      await attempt('mods', () => native.cleanupMods(allMods, { logger }));
      await attempt('continuity', () => continuity?.close());
      await attempt('http', () => closeServer(apiServer));
      await attempt('mock-model', () => closeServer(modelServer));
      await attempt('application', () => app?.close());
      native.configureForgeStore(null);
      await attempt('scoped-pool', () => pool?.end());
      await attempt('schema', async () => {
        assert.match(schema, /^menagerie_acceptance_[a-f0-9]{16}$/);
        await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        const result = await admin.query('SELECT 1 FROM pg_namespace WHERE nspname=$1', [schema]);
        assert.equal(result.rowCount, 0);
      });
      await attempt('admin-pool', () => admin.end());
      await attempt('private-runtime', () => rm(runtimeRoot, { recursive: true, force: true }));
      await Promise.all([
        writeEvidence('model-wire.json', requests), writeEvidence('http.json', httpRequests), writeEvidence('lifecycle.json', events),
        writeEvidence('checkpoints.json', checkpoints), writeEvidence('model-errors.json', modelErrors),
        writeEvidence('cleanup.json', { schema, removedRuntimeRoot: runtimeRoot, status: errors.length ? 'failed' : 'passed', errors }),
      ]);
      if (errors.length) throw new AggregateError(errors.map(item => new Error(`${item.name}: ${item.error}`)), 'Acceptance cleanup failed');
    })();
    return closing;
  }
  try {
    const beforeCopy = await treeManifest(targetRoot);
    const installedRoot = join(runtimeRoot, 'mods', modId);
    await mkdir(dirname(installedRoot), { recursive: true });
    await cp(targetRoot, installedRoot, { recursive: true, errorOnExist: true, filter: source => !source.split(sep).some(part => ['.git','node_modules'].includes(part)) });
    const installed = await treeManifest(installedRoot);
    assert.deepEqual(installed, beforeCopy, 'Installed Menagerie must be an exact current source copy, not a patched fixture');
    await writeEvidence('source-copy.json', { targetRoot, backendRoot, installedRoot, files: installed });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ connectionString: url.href, options: `-c search_path=${schema}`, max: 12 });
    app = await native.createPostgresApplication({ pool, encryptionKey: randomBytes(32), runtimeRoot, bootstrapSampleIdentities: false,
      logger, resolveAgent: resolveAgentRuntime, connections: () => app.stores.models.list() });
    native.configureForgeStore(app.stores.forge);
    await app.stores.metadata.set('operator_timezone', { timezone: 'UTC' });
    modelServer = createServer(async (req, res) => {
      try {
        assert.equal(req.method, 'POST');
        assert.equal(req.url, '/v1/chat/completions', 'No paid media or other provider endpoint is permitted');
        const body = await readJsonBody(req);
        const task = currentTask(body), results = currentRoundResults(body);
        const request = { path: req.url, body };
        requests.push(request);
        const plan = [...plans].find(([marker]) => task.includes(marker))?.[1];
        let message;
        if (modelResponder) message = await modelResponder({ body, task, results, host });
        else if (plan) {
          if (typeof plan === 'function') message = await plan({ body, task, results, host });
          else message = !results.length && plan.calls?.length
            ? { role: 'assistant', content: null, tool_calls: plan.calls }
            : { role: 'assistant', content: plan.answer || 'Acceptance mock acknowledged the explicit tool receipts.' };
        } else message = { role: 'assistant', content: 'Local acceptance mock reply; no model or generation service was contacted.' };
        sendJson(res, 200, { id: 'menagerie-local-mock', choices: [{ index: 0, message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } });
      } catch (error) { modelErrors.push({ message: error.message, stack: error.stack }); sendJson(res, 500, { error: { message: 'Acceptance mock rejected unexpected request' } }); }
    });
    modelURL = await listen(modelServer);
    const connection = await app.stores.models.save({ provider: 'fixture', apiType: 'openai-chat-completions', baseUrl: `${modelURL}/v1`, apiKey: 'private-loopback-fixture-only',
      models: [{ id: 'menagerie-mock', selected: true, contextWindowOverride: 200000 }] });
    const groupChannelRoot = app.stores.scheduledJobs.rootDir;
    if (dispatchRunCompletions) {
      // Same shared activity map and advisory completion dispatcher as the UI
      // host. Reload replaces the child, not the feed, room service or scheduler.
      groupChat = native.createGroupChatService({ runtimeDataRoot: async () => groupChannelRoot, projectRoot: runtimeRoot,
        stores: app.stores, resolveAgentRuntime, executeTurn: native.runChatTurnFromBody, groupChannelRuns });
      await groupChat.start();
      completionDispatch = native.createAgentRunCompletionDispatch({ feed: app.stores.agentRuns, activeRuns: new Map(),
        getHosts: () => mods.filter(mod => mod.status === 'loaded').map(mod => mod.host) });
    }
    dispatcher = native.createModExternalTurnDispatcher({ store: app.stores.externalTurns, stores: app.stores, rootDir: runtimeRoot, resolveAgentRuntime });
    scheduler = native.createRuntimeScheduledJobScheduler({ storeFactory: () => app.stores.scheduledJobs, closeStore: async () => {},
      stores: app.stores, rootDir: runtimeRoot, resolveAgentRuntime, activeOwnerModIds: () => mods.filter(mod => mod.status === 'loaded').map(mod => mod.id) });
    // Configure recurrence in the actual scheduler store, but do not start an
    // unattended polling timer. Acceptance explicitly triggers its own jobs.
    await pool.query('INSERT INTO mod_lifecycle(mod_id,enabled,created_at,updated_at) VALUES($1,TRUE,$2,$2)', [modId, new Date().toISOString()]);
    continuity = native.createModContinuityService({ stores: app.stores, runtimeRoot, logger, ...(continuityClock ? { clock: continuityClock } : {}) });
    const loadOptions = { modContinuity: continuity, runtimeRoot, groupChannelRoot, groupChannelRuns, stores: app.stores, resolveAgentRuntime, scheduledJobScheduler: scheduler, externalTurnDispatcher: dispatcher,
      modStoreFactory: app.modStoreFactory, enabledModIds: app.enabledModIds, modCatalogWriter: app.modCatalogWriter, logger,
      activationTimeoutMs: 15000, routeTimeoutMs: 20000 };
    const load = async () => { mods = await native.loadMods(loadOptions); allMods.push(...mods); return mods; };
    await load();
    assert.equal(mods.length, 1);
    assert.equal(mods[0].status, 'loaded', `Actual Menagerie child activation failed: ${mods[0].error}; evidence ${evidenceDir}`);
    const handleModRoute = native.createModRoute({ getMods: () => mods, readJsonBody, sendJson });
    apiServer = createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      try {
        // Loopback fixture authentication is explicit, not inherited from body.
        req.burrowVerifiedAuth = Object.freeze({ enabled: true, authenticated: req.headers['x-acceptance-deny-auth'] !== '1' });
        httpRequests.push({ method: req.method, path: url.pathname, query: url.search });
        if (req.method === 'GET' && url.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(standaloneHTML); return; }
        const portrait = /^\/api\/agents\/([^/]+)\/reference-image\/content$/.exec(url.pathname);
        if (req.method === 'GET' && portrait) {
          const image = await app.stores.referenceImages.read(decodeURIComponent(portrait[1]), url.searchParams.get('id'));
          res.writeHead(200, { 'content-type': image.image.mimeType, 'cache-control': 'no-store' }); res.end(image.bytes); return;
        }
        if (!await handleModRoute({ req, res, url })) sendJson(res, 404, { ok: false, error: 'fixture_route_not_found' });
      } catch (error) { events.push({ event: 'fixture_http_failure', code: error.code || error.message }); sendJson(res, 500, { ok: false, error: 'fixture_http_failed' }); }
    });
    baseURL = await listen(apiServer);
    const host = {
      native, app, stores: app.stores, pool, schema, runtimeRoot, installedRoot, evidenceDir, baseURL, modelURL, connection,
      requests, httpRequests, events, modelErrors, checkpoints, resolveAgentRuntime, groupChannelRuns,
      get mod() { return mods[0]; }, get mods() { return mods; }, scheduler, dispatcher, continuity,
      plan(marker, plan) { assert.ok(marker && !plans.has(marker)); plans.set(marker, plan); },
      requestsFor(marker) { return requests.filter(request => currentTask(request.body).includes(marker)); },
      receipt(marker, callId) {
        const result = requests.filter(request => currentTask(request.body).includes(marker)).flatMap(request => currentRoundResults(request.body)).find(item => item.tool_call_id === callId);
        assert.ok(result, `Missing native continuation tool receipt ${marker}/${callId}`);
        return JSON.parse(result.content);
      },
      async api(path, { method = 'GET', body, denyAuth = false } = {}) {
        const result = await fetch(`${baseURL}/api/mods/${modId}${path}`, { method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(denyAuth ? { 'x-acceptance-deny-auth': '1' } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        return { status: result.status, body: await result.json() };
      },
      async run(agentId, message, { sessionId = `acceptance-${randomBytes(6).toString('hex')}`, runId = `acceptance-${randomBytes(6).toString('hex')}`, ...options } = {}) {
        return native.runAskChat({ rootDir: runtimeRoot, stores: app.stores, agentRuntime: await resolveAgentRuntime(agentId), resolveAgentRuntime, message, sessionId, runId, json: true, ...options });
      },
      async world() {
        const result = await pool.query('SELECT value_json::text AS value_json FROM mod_settings WHERE mod_id=$1 AND name=$2', [modId, 'world/v1']);
        return result.rows[0] ? JSON.parse(result.rows[0].value_json) : null;
      },
      async checkpoint(name, observed) { checkpoints.push({ name, observed, at: new Date().toISOString() }); await writeEvidence('checkpoints.json', checkpoints); },
      writeEvidence,
      async unload() { await native.cleanupMods(mods, { logger }); mods = []; },
      async reload({ enabled = true } = {}) {
        await native.cleanupMods(mods, { logger }); mods = [];
        await pool.query('UPDATE mod_lifecycle SET enabled=$2,updated_at=$3 WHERE mod_id=$1', [modId, enabled, new Date().toISOString()]);
        await load();
        assert.equal(mods[0].status, enabled ? 'loaded' : 'disabled', mods[0].error);
        return mods[0];
      },
      close,
    };
    await writeEvidence('receipt.json', { targetRoot, backendRoot, baseURL, modelURL, schema, runtimeRoot, evidenceDir, hostPid: process.pid, modChildPid: mods[0].host.child.pid, paidGeneration: false, nativeVisualAcceptance: false });
    return host;
  } catch (error) { await writeEvidence('setup-error.json', { message: error.message, stack: error.stack }); await close(); throw error; }
}

// Deliberately labelled standalone fixture: actual mod UI mount functions and
// Core mod HTTP transport, NOT the native Burrow navigation/shell acceptance.
const standaloneHTML = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Menagerie isolated acceptance fixture</title><style>:root{color-scheme:dark;--line:#3c434b;--surface-input:#1a2027;--panel-2:#232d37;--text:#e7edf3;--muted:#aab7c5;--accent:#66bdc8}body{margin:24px auto;max-width:1050px;padding:0 20px;background:#141b23;color:var(--text);font:15px system-ui}nav{display:flex;gap:10px;margin:20px 0}button{padding:9px}#root{border:1px solid var(--line);padding:18px}</style><h1>Menagerie · disposable fixture</h1><p>Actual mod mounts, native child and PostgreSQL; loopback MOCK model. Not native Burrow visual acceptance.</p><nav><button data-slot="control">Control</button><button data-slot="settings">Settings</button><button data-slot="archive">Archive</button></nav><main id="root"></main><script type="module">const root=document.querySelector('#root');let dispose;const api=async(path,options)=>{const response=await fetch('/api/mods/burrow-menagerie'+path,options);return response.json()};async function mount(slot){dispose?.();const module=await import('/api/mods/burrow-menagerie/ui/'+slot+'.js');dispose=module['mount'+slot[0].toUpperCase()+slot.slice(1)]({root,api})}for(const b of document.querySelectorAll('[data-slot]'))b.onclick=()=>mount(b.dataset.slot);mount('settings');</script></html>`;

async function hold() {
  if (!process.env.BURROW_POSTGRES_TEST_URL) {
    // Reuse the backend runner's ownership-checked private cluster lifecycle.
    // Its parent remains alive until this fixture exits, then stops/removes PG.
    const { runTestSuite } = await import(pathToFileURL(join(backendRoot, 'scripts/test-runtime.mjs')));
    const result = await runTestSuite({ argv: [fileURLToPath(import.meta.url), '--hold', '--private-child'], disposablePostgres: true, timeoutMs: 3_600_000 });
    process.exitCode = result.exitCode;
    return;
  }
  const host = await createAcceptanceHost();
  try {
    await host.api('/residents', { method: 'POST', body: { id: 'acceptance-resident', name: 'Acceptance resident', soul: 'A curious small tinkerer. This is an isolated test identity, not Gerald.', orientation: 'Keep explicit personal notes. Only local mock replies are available.', modelConnectionId: host.connection.id, model: 'menagerie-mock' } });
    await host.api('/residents/acceptance-resident/reference-image', { method: 'PUT', body: { fileName: 'acceptance.png', content: `data:image/png;base64,${referencePNG.toString('base64')}` } });
    console.log(JSON.stringify({ baseURL: host.baseURL, receiptPath: join(host.evidenceDir, 'receipt.json'), hostPid: process.pid, fixture: 'private PostgreSQL + actual mod + loopback mock model', nativeVisualAcceptance: false }));
    await new Promise(resolveSignal => { process.once('SIGTERM', resolveSignal); process.once('SIGINT', resolveSignal); });
  } finally { await host.close(); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv.includes('--hold')) throw new Error('Use --hold for a disposable browser fixture, or import createAcceptanceHost from the integration test');
  await hold();
}
