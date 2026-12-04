import test from 'node:test';
import assert from 'node:assert/strict';
import { backendRoot, targetRoot, referencePNG, nativeBackendAvailability, createAcceptanceHost } from '../scripts/acceptance-host.mjs';

const available = await nativeBackendAvailability();
const skip = !available.available ? available.reason : !process.env.BURROW_POSTGRES_TEST_URL
  ? `Requires disposable PostgreSQL: cd ${backendRoot} && BURROW_TEST_DISPOSABLE_POSTGRES=1 npm run test:files -- ${targetRoot}/test/avatar.integration.test.mjs` : false;

test('native child avatar PUT/read/list/clear preserves resident and reference identity', { skip, timeout: 60000 }, async t => {
  const h = await createAcceptanceHost();
  t.after(() => h.close());
  t.diagnostic(`Target: ${targetRoot}; backend: ${backendRoot}; evidence: ${h.evidenceDir}`);
  assert.ok(h.mod.host.child.pid && h.mod.host.child.pid !== process.pid);
  const id = 'avatar-integration-resident', path = `/residents/${id}`;
  const api = async (url, options) => {
    const result = await h.api(url, options);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.ok, true);
    return result.body;
  };
  const name = 'Avatar resident', soul = 'A soul that avatar updates must preserve.';
  await api('/residents', { method: 'POST', body: { id, name, soul, orientation: 'Preserve this orientation.', modelConnectionId: h.connection.id, model: 'menagerie-mock' } });
  const reference = (await api(`${path}/reference-image`, { method: 'PUT', body: { fileName: 'reference.png', content: `data:image/png;base64,${referencePNG.toString('base64')}` } })).referenceImage;
  const avatar = `data:image/png;base64,${referencePNG.toString('base64')}`;
  const assertState = async expected => {
    const detail = (await api(path)).resident;
    assert.equal(detail.avatar, expected); assert.equal(detail.name, name); assert.equal(detail.soul, soul);
    assert.equal(detail.orientation, 'Preserve this orientation.');
    const listed = (await api('/residents')).residents.find(row => row.agentId === id);
    assert.equal(listed.avatar, expected); assert.equal(listed.name, name); assert.equal(listed.hasReferenceImage, true);
    assert.equal((await h.stores.models.identities()).agents.find(row => row.id === id)?.avatar || '', expected);
    assert.equal((await h.stores.agents.get(id)).name, name);
    assert.deepEqual((await api(`${path}/reference-image`)).referenceImage, reference);
    assert.deepEqual((await h.stores.referenceImages.read(id)).bytes, referencePNG);
  };
  assert.equal((await api(`${path}/avatar`, { method: 'PUT', body: { avatar } })).resident.avatar, avatar);
  await assertState(avatar);
  await h.reload();
  await assertState(avatar);
  assert.equal((await api(`${path}/avatar`, { method: 'PUT', body: { avatar: '' } })).resident.avatar, '');
  await assertState('');
  await h.checkpoint('native-avatar-roundtrip', { id, childIpc: true, persistedAcrossReload: true, nativeChatIdentities: true, referencePreserved: true, cleared: true });
});
