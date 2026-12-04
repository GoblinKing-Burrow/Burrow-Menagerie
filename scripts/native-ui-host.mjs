#!/usr/bin/env node
/**
 * Disposable native-shell acceptance support, not an alternative UI/server.
 * Run: node scripts/native-ui-host.mjs --hold
 * Stop the reported wrapperPid with SIGTERM; the wrapper waits for its private
 * child, native server and PostgreSQL runner to finish their owned teardown.
 * --smoke performs the same HTTP composition then closes it immediately.
 * No deployed database URL, credentials, .burrow, model, or character is used.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { networkInterfaces } from 'node:os';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { backendRoot, targetRoot, modId, referencePNG, currentTask, currentRoundResults, residentToolCall } from './acceptance-host.mjs';

const evidenceParent = '/tmp/menagerie-native-ui';
const uiRoot = resolve(targetRoot, '../Burrow-UI');
const uiDistRoot = resolve(process.env.MENAGERIE_UI_DIST_ROOT || join(uiRoot, 'dist'));
const browserHost = '10.10.20.105';
const residentId = 'native-ui-resident';
const ordinaryId = 'hatchet'; // Explicitly a disposable surrogate, never live Hatchet.
const modelId = 'menagerie-native-loopback-mock';
const alternateModelId = 'menagerie-native-loopback-alternate';
const allowedModelIds = new Set([modelId, alternateModelId]);
const seedMarker = '[MENAGERIE_NATIVE_UI_EXPLICIT_FIXTURE_SEED]';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const moduleAt = relative => import(pathToFileURL(join(backendRoot, relative)));
const jsonFile = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
const safeError = error => ({ code: /^[A-Za-z0-9_:.-]{1,160}$/.test(error?.code || '') ? error.code : 'native_fixture_failed', message: String(error?.message || 'native_fixture_failed').slice(0, 1200) });

async function manifest(root) {
  const files = [];
  async function walk(dir, prefix = '') {
    for (const entry of (await readdir(dir, { withFileTypes: true })).filter(entry => !['.git','node_modules'].includes(entry.name)).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(join(dir, entry.name), relative);
      else if (entry.isFile()) files.push({ path: relative, sha256: sha256(await readFile(join(dir, entry.name))) });
      else throw new Error('fixture_source_requires_plain_files');
    }
  }
  await walk(root);
  return { root, sha256: sha256(JSON.stringify(files)), files };
}

function privateDatabaseURL() {
  const runnerRoot = resolve(process.env.BURROW_RUNTIME_ROOT || '/invalid');
  const socket = process.env.BURROW_POSTGRES_HOST;
  assert.equal(process.env.BURROW_TRACE_ISOLATION, '1', 'run_owned_postgres_required');
  assert.ok(runnerRoot.startsWith('/tmp/burrow-test-runtime-') && socket?.startsWith(runnerRoot + sep), 'run_owned_postgres_socket_required');
  const url = new URL(process.env.BURROW_POSTGRES_TEST_URL || 'invalid:');
  assert.equal(url.protocol, 'postgresql:');
  assert.equal(url.hostname, 'localhost');
  assert.equal(url.searchParams.get('host'), socket);
  assert.equal(url.password, '', 'only_the_runner_private_trust_cluster_is_supported');
  return { url, runnerRoot };
}

async function listen(server, host = '127.0.0.1') {
  await new Promise((done, reject) => { server.once('error', reject); server.listen(0, host, done); });
  return server.address().port;
}
async function closeHttp(server) {
  if (!server?.listening) return;
  server.closeAllConnections();
  await new Promise(done => server.close(done));
}
async function waitUntil(check, label, signal, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    signal?.throwIfAborted();
    const result = await check();
    if (result) return result;
    await delay(75, undefined, signal ? { signal } : {});
  }
  throw new Error(`native_fixture_timeout:${label}`);
}
async function processChildren(pid) {
  try { return (await readFile(`/proc/${pid}/task/${pid}/children`, 'utf8')).trim().split(/\s+/).filter(Boolean).map(Number); }
  catch { return []; }
}
async function stopExactChild(child, closed) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return { forced: false };
  child.kill('SIGTERM');
  let forced = false;
  const timer = setTimeout(() => { forced = true; child.kill('SIGKILL'); }, 12_000);
  try { await closed; } finally { clearTimeout(timer); }
  return { forced };
}

export async function createNativeUIHost({ evidenceDir, signal } = {}) {
  const { url, runnerRoot } = privateDatabaseURL();
  assert.ok(evidenceDir && (await realpath(evidenceDir)).startsWith(evidenceParent + sep), 'wrapper_owned_evidence_directory_required');
  assert.ok(Object.values(networkInterfaces()).flat().some(item => item?.address === browserHost), 'selected_browser_network_address_not_present');
  const runtimeRoot = join(evidenceDir, 'runtime');
  const fixtureRoot = join(evidenceDir, 'source-root');
  const binRoot = join(evidenceDir, 'bin');
  const installedRoot = join(runtimeRoot, 'mods', modId);
  const schema = `menagerie_native_${randomBytes(8).toString('hex')}`;
  const encryptionKey = randomBytes(32);
  const modelSecret = randomBytes(32).toString('base64url');
  const pg = createRequire(join(backendRoot, 'package.json'))('pg');
  const admin = new pg.Pool({ connectionString: url.href, max: 2 });
  let pool, app, modelServer, server, serverClosed, receipt, closing, output = '', schemaCreated = false;
  const modelRequests = [], toolReceipts = [], smoke = [];
  let modelSummaryPending = Promise.resolve();
  // Serialize atomic snapshots so browser checks can read a complete, current
  // summary while the host is serving, without retaining prompts or headers.
  const flushModelSummary = () => {
    const summary = { requests: [...modelRequests], toolReceipts: [...toolReceipts], rawHeadersRetained: false, rawEnvironmentRetained: false };
    modelSummaryPending = modelSummaryPending.catch(() => {}).then(async () => {
      const temp = join(evidenceDir, `model-summary-${randomBytes(8).toString('hex')}.json`);
      try { await jsonFile(temp, summary); await rename(temp, join(evidenceDir, 'model-summary.json')); }
      finally { await rm(temp, { force: true }); }
    });
    return modelSummaryPending;
  };
  const redact = text => String(text).replaceAll(encryptionKey.toString('base64'), '[redacted]').replaceAll(modelSecret, '[redacted]');
  const logOutput = () => writeFile(join(evidenceDir, 'native-output.log'), redact(output), { mode: 0o600 });
  const checkpoint = (check, observed) => smoke.push({ check, observed, status: 'passed' });
  async function close() {
    closing ||= (async () => {
      const errors = [], warnings = [];
      const attempt = async (name, work) => { try { return await work(); } catch (error) { errors.push({ name, ...safeError(error) }); } };
      const stopped = await attempt('native-server', () => stopExactChild(server, serverClosed));
      if (stopped?.forced) warnings.push('native_server_required_SIGKILL');
      await attempt('loopback-model', () => closeHttp(modelServer));
      await attempt('seed-application', () => app?.close());
      await attempt('seed-pool', () => pool?.end());
      if (schemaCreated) await attempt('owned-schema', async () => {
        assert.match(schema, /^menagerie_native_[a-f0-9]{16}$/);
        await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        assert.equal((await admin.query('SELECT 1 FROM pg_namespace WHERE nspname=$1', [schema])).rowCount, 0);
      });
      await attempt('admin-pool', () => admin.end());
      await attempt('private-runtime', () => rm(runtimeRoot, { recursive: true, force: true }));
      await attempt('private-source-root', () => rm(fixtureRoot, { recursive: true, force: true }));
      await attempt('private-bin', () => rm(binRoot, { recursive: true, force: true }));
      await logOutput();
      await flushModelSummary();
      await jsonFile(join(evidenceDir, 'cleanup.json'), { status: errors.length ? 'failed' : 'passed', fixturePid: process.pid,
        nativeServerPid: server?.pid || null, ownedSchema: schema, removedRuntimeRoot: runtimeRoot,
        removedSourceRoot: fixtureRoot, errors, warnings, runnerCleanup: 'wrapper awaits runTestSuite then records runner-cleanup.json' });
      if (receipt) await jsonFile(join(evidenceDir, 'receipt.json'), { ...receipt, status: 'closed', closedAt: new Date().toISOString() });
      if (errors.length) throw new Error('native_fixture_cleanup_failed');
    })();
    return closing;
  }
  try {
    signal?.throwIfAborted();
    await Promise.all([mkdir(dirname(installedRoot), { recursive: true }), mkdir(join(fixtureRoot, 'public'), { recursive: true }), mkdir(binRoot, { recursive: true })]);
    const modSource = await manifest(targetRoot);
    const uiSource = await manifest(uiDistRoot);
    await cp(targetRoot, installedRoot, { recursive: true, errorOnExist: true, filter: source => !source.split(sep).some(part => ['.git','node_modules'].includes(part)) });
    await cp(uiDistRoot, join(fixtureRoot, 'public', 'ui'), { recursive: true, errorOnExist: true });
    const modInstalled = await manifest(installedRoot), uiInstalled = await manifest(join(fixtureRoot, 'public', 'ui'));
    assert.equal(modSource.sha256, modInstalled.sha256, 'installed_mod_must_equal_current_source');
    assert.equal(uiSource.sha256, uiInstalled.sha256, 'served_ui_must_equal_current_built_dist');
    await jsonFile(join(evidenceDir, 'source-copy.json'), { targetRoot, backendRoot, uiRoot, modSource, modInstalled, uiSource, uiInstalled, deployedBurrowUsed: false });
    // Established real-server test pattern (core-api-http.integration.test.mjs):
    // native startup unconditionally ticks managed skills, so PATH rejects Git
    // network verbs before execution. No Core import or source is replaced.
    await writeFile(join(binRoot, 'git'), '#!/bin/sh\nfor arg in "$@"; do\n case "$arg" in clone|fetch|pull|push|ls-remote|submodule) printf "git_network_rejected\\n" >> "$MENAGERIE_NATIVE_NETWORK_AUDIT"; exit 1;; esac\ndone\nexec /usr/bin/git "$@"\n', { mode: 0o700 });
    await admin.query(`CREATE SCHEMA ${schema}`); schemaCreated = true;
    pool = new pg.Pool({ connectionString: url.href, options: `-c search_path=${schema}`, max: 8 });
    const { createPostgresApplication } = await moduleAt('src/postgres-composition.mjs');
    app = await createPostgresApplication({ pool, encryptionKey, runtimeRoot, bootstrapSampleIdentities: false,
      logger: { info() {}, warn() {}, error() {}, event() {} } });
    await app.stores.brainEmbeddings.close();
    await app.stores.metadata.set('operator_timezone', { timezone: 'UTC' });
    await app.stores.metadata.set('mod_source_refresh', { enabled: false, intervalMs: 3_600_000, staleMs: 3_600_000, concurrency: 1, maxBackoffMs: 3_600_000 });
    modelServer = createServer(async (req, res) => {
      const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
      try {
        if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { send(404, { error: { message: 'Only local fixture chat completions are supported.' } }); return; }
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 4 * 1024 * 1024) throw new Error('fixture_model_request_too_large'); chunks.push(chunk); }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        assert.ok(allowedModelIds.has(body.model), 'fixture_model_not_allowed');
        const task = currentTask(body), results = currentRoundResults(body);
        for (const result of results) {
          const value = JSON.parse(result.content);
          const decoded = typeof value.output === 'string' ? JSON.parse(value.output) : value.output;
          toolReceipts.push({ callId: result.tool_call_id, ok: value.ok === true && decoded?.ok === true });
        }
        const seed = task.includes(seedMarker);
        const calls = seed && !results.length ? [
          residentToolCall('fixture-note', 'menagerie_notebook', { operation: 'write', operationKey: 'native-ui-fixture-note', title: 'Fixture workbench welcome',
            text: 'Explicit disposable acceptance fixture: the test operator welcomed this test resident to a small workbench. This is not Gerald or real character history.', tags: ['fixture', 'relationship'] }),
          residentToolCall('fixture-tool', 'menagerie_inventory', { operation: 'add', operationKey: 'native-ui-fixture-tool',
            item: { name: 'Fixture brass screwdriver', quantity: 1, consumable: false, description: 'A reusable test prop for inventory inspection.' }, notes: 'Explicit fixture inventory; no real-world possession is claimed.' }),
          residentToolCall('fixture-gift', 'menagerie_exchange', { operation: 'receive_operator', operationKey: 'native-ui-fixture-gift', kind: 'gift',
            item: { name: 'Fixture wrapped biscuits', quantity: 4, consumable: true, description: 'Disposable test gift stock.' },
            operatorStatement: 'For this disposable acceptance fixture, I give you four wrapped biscuits.', why: 'An explicit fixture welcome gift.', occasion: 'Native UI acceptance setup', notes: 'Only a test operator statement; not real character history.' }),
          residentToolCall('fixture-interaction', 'menagerie_interaction', { operation: 'record', operationKey: 'native-ui-fixture-interaction',
            participants: [{ kind: 'agent', agentId: residentId }, { kind: 'operator' }],
            what: 'The test operator supplied an explicit fixture workbench welcome and four test biscuits in this native chat.', notes: 'Attributed local mock fixture, not an inferred relationship or A2A event.' }),
          residentToolCall('fixture-dream', 'menagerie_dream', { operation: 'write', operationKey: 'native-ui-fixture-dream', title: 'Fixture light reflection',
            text: 'Explicit local mock reflection for Archive inspection. I intend to keep compact notes and use the fixture screwdriver without consuming it. No real character memory or automatic extraction is claimed.' }),
        ] : [];
        // Only an explicitly tagged test marker is retained; never log the
        // native chat message, credentials, headers, or arbitrary session data.
        const sessionMarker = /\[MENAGERIE_NATIVE_UI_SELECTION:([A-Za-z0-9_-]{1,64})\]/.exec(task)?.[1] ?? null;
        modelRequests.push({ number: modelRequests.length + 1, path: req.url, model: body.model,
          temperature: body.temperature ?? null, reasoning_effort: body.reasoning_effort ?? body.reasoning?.effort ?? null,
          reasoningEffortWireField: body.reasoning_effort !== undefined ? 'reasoning_effort' : body.reasoning?.effort !== undefined ? 'reasoning.effort' : null,
          sessionMarker, fixtureSeed: seed, streamingRequested: body.stream === true,
          continuationReceipts: results.length, toolNames: calls.map(call => JSON.parse(call.function.arguments).name), at: new Date().toISOString() });
        await flushModelSummary();
        const message = calls.length ? { role: 'assistant', content: null, tool_calls: calls }
          : { role: 'assistant', content: seed ? 'The explicit fixture notebook, inventory, gift, interaction and reflection were saved through native Menagerie tools. This is a disposable test resident, not Gerald.'
            : 'Local acceptance mock reply. No external model, Forge generation, or ongoing task was started.' };
        send(200, { id: 'menagerie-native-local-mock', object: 'chat.completion', model: body.model,
          choices: [{ index: 0, message, finish_reason: calls.length ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 } });
      } catch { send(500, { error: { message: 'Local fixture rejected the request.' } }); }
    });
    const modelPort = await listen(modelServer);
    const connection = await app.stores.models.save({ provider: `Native fixture ${randomBytes(4).toString('hex')}`, apiType: 'openai-chat-completions',
      baseUrl: `http://127.0.0.1:${modelPort}/v1`, apiKey: modelSecret,
      models: [
        { id: modelId, selected: true, manual: true, contextWindowOverride: 200_000 },
        { id: alternateModelId, selected: true, manual: true, contextWindowOverride: 200_000,
          reasoningEfforts: ['low', 'high'], supportsTemperature: true },
      ] });
    const alternateConnection = await app.stores.models.save({ provider: `Native alternate fixture ${randomBytes(4).toString('hex')}`,
      apiType: 'openai-chat-completions', baseUrl: `http://127.0.0.1:${modelPort}/v1`, apiKey: modelSecret,
      models: [{ id: alternateModelId, selected: true, manual: true, contextWindowOverride: 200_000,
        reasoningEfforts: ['low', 'high'], supportsTemperature: true }] });
    await app.stores.agents.create({ id: ordinaryId, name: 'Hatchet — native test surrogate', availableCapabilities: ['chat'] });
    await app.stores.models.saveModelSelection({ agentId: ordinaryId, connectionId: connection.id, model: modelId });
    await app.stores.models.saveIdentity({ kind: 'operator', id: 'default', name: 'Native acceptance test operator' });
    await app.stores.models.saveIdentity({ kind: 'agent', id: ordinaryId, name: 'Hatchet — native test surrogate' });
    const { AGENT_PROFILE_KINDS } = await moduleAt('src/agent-profile-store.mjs');
    await app.stores.profiles.replace(ordinaryId, AGENT_PROFILE_KINDS.map(kind => ({ kind, markdown: kind === 'SOUL'
      ? '# Fixture identity\nDisposable ordinary Hatchet surrogate for native Menagerie acceptance. Not the deployed Hatchet and not Gerald.'
      : kind === 'ORIENTATION' ? '# Fixture orientation\nOnly a loopback mock model is configured. Do not start external generation or unattended work.' : '' })));
    assert.equal((await app.stores.setupState.completeSetup()).wizardStep, 'ready');
    await pool.query('INSERT INTO mod_lifecycle(mod_id,enabled,created_at,updated_at) VALUES($1,TRUE,$2,$2)', [modId, new Date().toISOString()]);
    // The seed composition is fully closed before the native server owns stores.
    await app.close(); app = null;
    signal?.throwIfAborted();
    const reservation = createServer();
    const port = await listen(reservation, '0.0.0.0'); await closeHttp(reservation);
    const baseURL = `http://${browserHost}:${port}`, loopbackBaseURL = `http://127.0.0.1:${port}`;
    const postgresURL = new URL(url); postgresURL.searchParams.set('options', `-c search_path=${schema}`);
    const env = { ...process.env,
      BURROW_POSTGRES_URL: postgresURL.href, BURROW_SETTINGS_KEY: encryptionKey.toString('base64'),
      BURROW_SOURCE_ROOT: fixtureRoot, BURROW_RUNTIME_ROOT: runtimeRoot, BURROW_DATA_ROOT: runtimeRoot,
      BURROW_WORKSPACE_ROOT: join(runtimeRoot, 'workspace'), BURROW_AGENT_WORKSPACE_ROOT: join(runtimeRoot, 'workspace', ordinaryId),
      BURROW_CACHE_ROOT: join(runtimeRoot, 'cache'), BURROW_ARCHIVE_ROOT: join(runtimeRoot, 'archive'),
      BURROW_MCPORTER_ROOT: join(runtimeRoot, 'integrations', 'mcporter'),
      BURROW_UI_HOST: '0.0.0.0', BURROW_UI_PORT: String(port), BURROW_UI_AUTH_MODE: 'none',
      BURROW_UI_ALLOWED_HOSTS: `${browserHost}:${port},127.0.0.1:${port}`, BURROW_UI_TRUSTED_PROXIES: '', BURROW_UI_ALLOWED_ORIGINS: '', BURROW_UI_ORIGIN_CHECK: 'true',
      BURROW_DISABLE_BACKGROUND_SCHEDULERS: '1', BURROW_BOOTSTRAP_SAMPLE_IDENTITIES: '0', BURROW_SHUTDOWN_DRAIN_MS: '3000',
      BURROW_OTEL_ENABLED: 'false', OTEL_SDK_DISABLED: 'true', NODE_ENV: 'test',
      MENAGERIE_NATIVE_NETWORK_AUDIT: join(evidenceDir, 'network-audit.log'), PATH: `${binRoot}:${process.env.PATH}`,
    };
    server = spawn(process.execPath, [join(backendRoot, 'scripts', 'burrow-ui.mjs')], { cwd: fixtureRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
    serverClosed = new Promise((done, reject) => { server.once('error', reject); server.once('close', (code, signal) => done({ code, signal })); });
    serverClosed.catch(() => {});
    const collect = chunk => { output = (output + redact(chunk.toString())).slice(-180_000); };
    server.stdout.on('data', collect); server.stderr.on('data', collect);
    const api = async (path, { method = 'GET', body } = {}) => {
      const response = await fetch(loopbackBaseURL + path, { method, headers: { origin: loopbackBaseURL, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(25_000)]) });
      const value = await response.json();
      assert.ok(response.ok && value.ok !== false, `${method} ${path}: HTTP ${response.status} ${value.error || ''}`);
      return value;
    };
    const health = await waitUntil(async () => {
      if (server.exitCode !== null || server.signalCode !== null) throw new Error('native_server_exited_before_health');
      try { return await api('/api/health'); } catch { return false; }
    }, 'native_http_health', signal);
    const { buildIdentity } = await moduleAt('scripts/build-identity.mjs');
    assert.equal(health.runtime, 'burrow'); assert.equal(health.buildIdentity, await buildIdentity(backendRoot));
    checkpoint('real-native-server-health', { runtime: health.runtime, version: health.version, buildIdentity: health.buildIdentity });
    const index = await fetch(baseURL + '/', { signal: AbortSignal.timeout(5000) });
    assert.equal(index.status, 200);
    assert.equal(sha256(Buffer.from(await index.arrayBuffer())), uiSource.files.find(item => item.path === 'index.html').sha256);
    const mainAsset = uiSource.files.find(item => /^assets\/index-.*\.js$/.test(item.path));
    assert.ok(mainAsset);
    const bundle = await fetch(baseURL + '/' + mainAsset.path, { signal: AbortSignal.timeout(5000) });
    assert.equal(bundle.status, 200); assert.equal(sha256(Buffer.from(await bundle.arrayBuffer())), mainAsset.sha256);
    checkpoint('current-built-native-shell', { uiDistHash: uiSource.sha256, mainAsset: mainAsset.path, selectedNetworkHTTP: 200, sourceRoot: fixtureRoot });
    const mods = await api('/api/mods'), management = await api('/api/mod-management');
    const menagerie = mods.mods.find(mod => mod.id === modId);
    assert.equal(menagerie?.status, 'loaded');
    assert.equal(management.mods.find(mod => mod.id === modId)?.enabled, true);
    assert.equal(management.sourceRefresh.enabled, false); assert.deepEqual(management.sources, []);
    for (const slot of ['control', 'settings', 'archive']) {
      const path = menagerie.ui[`${slot}Url`]; assert.ok(path);
      const response = await fetch(baseURL + path); assert.equal(response.status, 200);
      assert.equal(sha256(Buffer.from(await response.arrayBuffer())), modSource.files.find(item => item.path === `ui/${slot}.js`).sha256);
    }
    assert.ok(menagerie.contributions.settings.length);
    checkpoint('actual-enabled-mod-manifest-and-slots', { modId, status: menagerie.status, enabled: true, ui: menagerie.ui, contributions: menagerie.contributions });
    assert.equal((await api('/api/setup/status')).wizardStep, 'ready');
    const profile = await api(`/api/agents/${ordinaryId}/profile-documents`);
    assert.ok(JSON.stringify(profile).includes('Disposable ordinary Hatchet surrogate'));
    await api('/api/settings/model-connections'); await api('/api/settings/timezone');
    checkpoint('native-settings-and-ordinary-profile', { agentId: ordinaryId, configured: true, wizardStep: 'ready' });
    // Resident creation happens only through the actual mod API after health.
    await api(`/api/mods/${modId}/residents`, { method: 'POST', body: { id: residentId, name: 'Native UI test resident',
      soul: 'A curious disposable fixture tinkerer. This is a test identity, not Gerald. No real character history is represented.',
      orientation: 'Keep explicit fixture provenance. Only local mock replies exist. No paid Forge generation or unattended work.',
      modelConnectionId: connection.id, model: modelId } });
    await api(`/api/mods/${modId}/residents/${residentId}/reference-image`, { method: 'PUT', body: { fileName: 'fixture-reference.png', content: `data:image/png;base64,${referencePNG.toString('base64')}` } });
    const identities = (await api('/api/agents')).agents;
    assert.equal(identities.length, 2);
    const resident = identities.find(agent => agent.id === residentId), ordinary = identities.find(agent => agent.id === ordinaryId);
    assert.equal(resident.enabled, true); assert.equal(resident.modAgent.ownerModId, modId);
    assert.equal(ordinary.enabled, true); assert.equal(ordinary.modAgent, undefined);
    assert.ok(!identities.some(agent => /gerald/i.test(agent.id + agent.name)));
    checkpoint('native-owned-agent-metadata', { ordinaryId, residentId, residentEnabled: resident.enabled, modAgent: resident.modAgent, realGeraldCreated: false });
    const turn = await api(`/api/mods/${modId}/residents/${residentId}/chat`, { method: 'POST', body: {
      sessionId: 'native-ui-fixture-welcome', idempotencyKey: 'native-ui-fixture-welcome-v1',
      message: `${seedMarker}\nExplicit acceptance fixture only. Write a notebook welcome, add a reusable fixture screwdriver, record this stated gift: For this disposable acceptance fixture, I give you four wrapped biscuits. Record our test interaction and one short fixture reflection. None of this is real character history.` } });
    const terminal = await waitUntil(async () => {
      const value = await api(`/api/mods/${modId}/turns/${turn.turn.id}`);
      return ['succeeded', 'failed', 'interrupted'].includes(value.turn.status) ? value.turn : false;
    }, 'native_resident_seed_turn', signal);
    assert.equal(terminal.status, 'succeeded');
    assert.equal(toolReceipts.length, 5); assert.ok(toolReceipts.every(item => item.ok), 'all_fixture_writes_require_native_success_receipts');
    await api('/api/chat', { method: 'POST', body: { agentId: ordinaryId, sessionId: 'native-ui-ordinary-smoke',
      message: 'Acknowledge this native private fixture with one local mock reply. Do not use tools or begin ongoing work.' } });
    const detail = await api(`/api/mods/${modId}/residents/${residentId}`);
    const gifts = await api(`/api/mods/${modId}/archive/gifts`), interactions = await api(`/api/mods/${modId}/archive/interactions`), dreams = await api(`/api/mods/${modId}/archive/dreams`);
    assert.equal(detail.notebook.length, 1); assert.equal(detail.inventory.length, 2);
    assert.equal(gifts.entries.length, 1); assert.equal(interactions.entries.length, 1); assert.equal(dreams.entries.length, 1);
    assert.equal(detail.dreamConfiguration.enabled, false);
    const image = await api(`/api/mods/${modId}/residents/${residentId}/reference-image`);
    const content = await fetch(baseURL + image.referenceImage.contentUrl); assert.equal(content.status, 200);
    assert.deepEqual(Buffer.from(await content.arrayBuffer()), referencePNG);
    checkpoint('native-tool-seeded-mod-states', { notebook: 1, inventoryLots: 2, gifts: 1, interactions: 1, reflections: 1, dreamScheduleEnabled: false,
      seedTurnId: terminal.id, seedSessionId: terminal.sessionId, seedRunId: terminal.runId, fixtureOnly: true, canonicalReferenceImageHTTP: 200 });
    const archive = await api(`/api/archive/sessions?agentId=${ordinaryId}&limit=10`);
    checkpoint('native-archive-read-route', { ok: archive.ok === true });
    for (const agentId of [ordinaryId, residentId]) assert.deepEqual((await api(`/api/chat/runs/active?agentId=${agentId}`)).runs, []);
    assert.deepEqual((await api(`/api/diagnostics/mods/${modId}/pending`)).operations, []);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM forge_jobs')).rows[0].count, 0);
    const requestsAfterSmoke = modelRequests.length;
    await delay(600, undefined, signal ? { signal } : {});
    assert.equal(modelRequests.length, requestsAfterSmoke, 'no_unattended_model_work_after_smoke');
    checkpoint('idle-after-explicit-smoke', { activeRuns: 0, pendingModOperations: 0, forgeJobs: 0, loopbackModelRequests: modelRequests.length, quietWindowMs: 600 });
    receipt = { status: 'serving', targetRoot, backendRoot, uiRoot, baseURL, loopbackBaseURL, bindHost: '0.0.0.0',
      wrapperPid: Number(process.env.MENAGERIE_NATIVE_WRAPPER_PID), fixturePid: process.pid, nativeServerPid: server.pid,
      nativeChildPids: await processChildren(server.pid), runnerRoot, runtimeRoot, sourceRoot: fixtureRoot, schema, evidenceDir,
      receiptPath: join(evidenceDir, 'receipt.json'), cleanupCommand: `kill -TERM ${process.env.MENAGERIE_NATIVE_WRAPPER_PID}`,
      cleanupOwnership: 'Exact child process objects and created schema/runtime only; runTestSuite owns private Unix-socket PostgreSQL and its runtime root.',
      ordinaryId, residentId, modelId, alternateModelId, connectionId: connection.id, alternateConnectionId: alternateConnection.id,
      model: 'loopback mock only', realGeraldCreated: false, paidGeneration: false,
      backgroundSchedulers: 'disabled', modSourceRefresh: 'disabled',
      managedSkills: 'startup network verbs rejected by established test PATH guard; no remote update',
      nativeShellHTTPVerified: true, nativeVisualAcceptance: false, sourceHashes: { mod: modSource.sha256, builtUI: uiSource.sha256 }, createdAt: new Date().toISOString(),
      expiresAfterMs: 3_600_000 };
    await Promise.all([jsonFile(join(evidenceDir, 'receipt.json'), receipt), jsonFile(join(evidenceDir, 'http-smoke.json'), smoke),
      flushModelSummary(), logOutput()]);
    return { receipt, api, close, serverClosed };
  } catch (error) {
    await jsonFile(join(evidenceDir, 'setup-error.json'), safeError(error));
    await logOutput();
    await close();
    throw error;
  }
}

async function main() {
  const hold = process.argv.includes('--hold'), smoke = process.argv.includes('--smoke');
  if (hold === smoke) throw new Error('Use_exactly_one_of_--hold_or_--smoke');
  if (!process.argv.includes('--private-child')) {
    // Refuse inherited database settings before constructing a minimal runner
    // environment. No ambient service environment is copied into this host.
    assert.ok(!Object.entries(process.env).some(([key, value]) => value && (key === 'DATABASE_URL' || key === 'BURROW_ACCESS_TEST_SOCKET' || key.startsWith('BURROW_POSTGRES_') || /^PG[A-Z_0-9]+$/.test(key))), 'inherited_database_configuration_rejected');
    await mkdir(evidenceParent, { recursive: true, mode: 0o700 });
    const evidenceDir = await mkdtemp(join(evidenceParent, 'run-'));
    await mkdir(join(evidenceDir, 'home'), { mode: 0o700 });
    const baseEnv = { PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin', HOME: join(evidenceDir, 'home'), LANG: 'C.UTF-8', TZ: 'UTC', NODE_ENV: 'test',
      MENAGERIE_NATIVE_EVIDENCE_DIR: evidenceDir, MENAGERIE_NATIVE_WRAPPER_PID: String(process.pid) };
    let child, stopping = false;
    const forward = () => { stopping = true; if (child?.exitCode === null && child?.signalCode === null) child.kill('SIGTERM'); };
    process.once('SIGTERM', forward); process.once('SIGINT', forward);
    const { runTestSuite } = await moduleAt('scripts/test-runtime.mjs');
    const result = await runTestSuite({ argv: [fileURLToPath(import.meta.url), hold ? '--hold' : '--smoke', '--private-child'], disposablePostgres: true,
      baseEnv, timeoutMs: 3_600_000, spawnProcess(command, argv, options) {
        child = spawn(command, argv, options);
        if (stopping) child.once('spawn', () => child.kill('SIGTERM'));
        return child;
      } });
    await jsonFile(join(evidenceDir, 'runner-cleanup.json'), { status: result.exitCode === 0 ? 'passed' : 'failed', wrapperPid: process.pid,
      fixturePid: child?.pid, exitCode: result.exitCode, removedRunnerRoot: result.runtime.root, privatePostgresStopped: true, liveChanges: result.liveChanges });
    process.exitCode = result.exitCode;
    return;
  }
  const controller = new AbortController();
  const stop = () => controller.abort(new Error('fixture_stop_requested'));
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
  let host;
  try {
    host = await createNativeUIHost({ evidenceDir: process.env.MENAGERIE_NATIVE_EVIDENCE_DIR, signal: controller.signal });
    const { baseURL, receiptPath, wrapperPid, fixturePid, nativeServerPid } = host.receipt;
    console.log(JSON.stringify({ baseURL, receiptPath, wrapperPid, fixturePid, nativeServerPid, nativeShellHTTPVerified: true, nativeVisualAcceptance: false }));
    if (hold && !controller.signal.aborted) await Promise.race([
      new Promise(done => controller.signal.addEventListener('abort', done, { once: true })),
      host.serverClosed.then(() => { throw new Error('native_server_exited_during_hold'); }),
    ]);
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally { await host?.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); }
  catch (error) { console.error(JSON.stringify({ ok: false, ...safeError(error) })); process.exitCode = 1; }
}
