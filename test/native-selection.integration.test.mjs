import test from 'node:test';
import assert from 'node:assert/strict';
import { backendRoot, targetRoot, nativeBackendAvailability, createAcceptanceHost } from '../scripts/acceptance-host.mjs';

const available = await nativeBackendAvailability();
const skip = !available.available ? available.reason : !process.env.BURROW_POSTGRES_TEST_URL
  ? `Requires run-owned disposable PostgreSQL. From ${backendRoot}: BURROW_TEST_DISPOSABLE_POSTGRES=1 npm run test:files -- ${targetRoot}/test/native-selection.integration.test.mjs` : false;

test('native resident model selection controls its ordinary ask wire without changing an ordinary sibling', { skip, timeout: 90000 }, async t => {
  const h = await createAcceptanceHost();
  t.diagnostic(`Target: ${targetRoot}; native backend: ${backendRoot}; evidence: ${h.evidenceDir}`);
  t.after(async () => { await h.close(); });

  const residentId = 'native-selection-resident', siblingId = 'native-selection-sibling';
  const resident = await h.api('/residents', { method: 'POST', body: {
    id: residentId, name: 'Selection test resident', soul: 'Disposable native selection test identity.',
    orientation: 'Only a local fixture model is available.', modelConnectionId: h.connection.id, model: 'menagerie-mock',
  } });
  assert.equal(resident.status, 200, JSON.stringify(resident.body));
  assert.equal(resident.body.ok, true);
  await h.stores.agents.create({ id: siblingId, name: 'Ordinary selection test sibling' });
  await h.stores.models.saveModelSelection({ agentId: siblingId, connectionId: h.connection.id, model: 'menagerie-mock' });
  const siblingBefore = await h.stores.models.modelSelection(siblingId);
  const residentBefore = await h.stores.models.modelSelection(residentId);
  assert.equal(residentBefore.connectionId, h.connection.id);
  assert.equal(residentBefore.model, 'menagerie-mock');

  const alternate = await h.stores.models.save({ provider: 'native-selection-loopback-alternate', apiType: 'openai-chat-completions',
    baseUrl: `${h.modelURL}/v1`, apiKey: 'disposable-loopback-fixture-only',
    models: [{ id: 'menagerie-selection-alternate', selected: true, manual: true, reasoningEfforts: ['low', 'high'], supportsTemperature: true }] });
  assert.deepEqual(alternate.models[0].reasoningEfforts, ['low', 'high']);
  assert.equal(alternate.models[0].supportsTemperature, true);
  const selected = await h.stores.models.saveModelSelection({ agentId: residentId, connectionId: alternate.id,
    model: 'menagerie-selection-alternate', reasoningEffort: 'high', temperature: 0.73 });
  assert.equal(selected.connectionId, alternate.id);
  assert.equal(selected.model, 'menagerie-selection-alternate');
  assert.equal(selected.reasoningEffort, 'high');
  assert.equal(selected.temperature, 0.73);

  const residentReply = await h.run(residentId, 'NATIVE_SELECTION_RESIDENT', { sessionId: 'native-selection-resident', runId: 'native-selection-resident-run' });
  assert.equal(residentReply.ok, true, JSON.stringify(residentReply));
  const residentWire = h.requestsFor('NATIVE_SELECTION_RESIDENT');
  assert.equal(residentWire.length, 1);
  assert.equal(residentWire[0].body.model, selected.model);
  assert.equal(residentWire[0].body.temperature, 0.73);
  assert.equal(residentWire[0].body.reasoning?.effort ?? residentWire[0].body.reasoning_effort, 'high');

  const siblingReply = await h.run(siblingId, 'NATIVE_SELECTION_SIBLING', { sessionId: 'native-selection-sibling', runId: 'native-selection-sibling-run' });
  assert.equal(siblingReply.ok, true, JSON.stringify(siblingReply));
  const siblingWire = h.requestsFor('NATIVE_SELECTION_SIBLING');
  assert.equal(siblingWire.length, 1);
  assert.equal(siblingWire[0].body.model, siblingBefore.model);
  assert.equal(siblingWire[0].body.temperature, siblingBefore.temperature);
  assert.equal(siblingWire[0].body.reasoning?.effort ?? siblingWire[0].body.reasoning_effort, undefined);
  assert.deepEqual(await h.stores.models.modelSelection(siblingId), siblingBefore);
  assert.deepEqual(await h.stores.models.modelSelection(residentId), selected);
  assert.deepEqual(await h.stores.forge.list(), [], 'No paid generation was started');
  await h.checkpoint('native-resident-selection-and-ordinary-sibling-isolation', {
    residentId, siblingId, residentModel: selected.model, residentTemperature: residentWire[0].body.temperature,
    residentReasoningEffort: residentWire[0].body.reasoning?.effort ?? residentWire[0].body.reasoning_effort,
    siblingModel: siblingWire[0].body.model, siblingTemperature: siblingWire[0].body.temperature,
    siblingSelectionUnchanged: true, forgeJobs: 0,
  });
});
