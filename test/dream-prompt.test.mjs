import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { createLightDreams } from '../server/dreams.mjs';

function fixture(list) {
  const jobs = [], calls = { create: 0, update: 0, trigger: 0 };
  const api = createLightDreams({ scheduler: {
    list: async input => list ? list(input, jobs) : ({ jobs: structuredClone(jobs), hasMore: false }),
    create: async body => { calls.create++; const job = { ...body, prompt: body.prompt.trim(), id: String(jobs.length) }; jobs.push(job); return structuredClone(job); },
    update: async (id, body) => { calls.update++; const job = jobs.find(j => j.id === id); Object.assign(job, body, { prompt: body.prompt.trim() }); return structuredClone(job); },
    trigger: async id => { calls.trigger++; return { id }; },
  } }, {
    fail: (code, status) => { throw Object.assign(new Error(code), { status }); },
    validateConfiguration: async (supplied, prior) => ({ ...prior, ...supplied }),
  });
  return { api, jobs, calls };
}
for (const agentId of ['independent', 'assigned']) {
  for (const prompt of ['', '   \n\t', 'keep']) test(`${agentId}: trimmed ${JSON.stringify(prompt)} round-trips`, async () => {
    const { api, jobs, calls } = fixture();
    const saved = await api.save(agentId, { prompt });
    assert.equal(saved.configuration.prompt, prompt.trim());
    assert.equal((await api.read(agentId)).prompt, prompt.trim());
    await api.save(agentId, { enabled: true });
    await api.run(agentId);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].agentId, agentId);
    assert.deepEqual(calls, { create: 1, update: 1, trigger: 1 });
  });
}
for (const mutation of ['name', 'jobKind', 'scheduleKind', 'contextMode', 'duplicate', 'foreign', 'nonstring']) {
  test(`conflict ${mutation} is preserved before update or trigger`, async () => {
    const { api, jobs, calls } = fixture();
    await api.save('independent', { prompt: 'keep' });
    if (mutation === 'duplicate') jobs.push({ ...jobs[0], id: 'duplicate' });
    else if (mutation === 'foreign') jobs[0].prompt = 'foreign prose';
    else if (mutation === 'nonstring') jobs[0].prompt = null;
    else jobs[0][mutation] = 'impostor';
    const original = structuredClone(jobs);
    for (const operation of [() => api.read('independent'), () => api.save('independent', { prompt: 'replace' }), () => api.run('independent')]) {
      await assert.rejects(operation, { message: 'dream_schedule_conflict', status: 409 });
    }
    assert.deepEqual(jobs, original);
    assert.deepEqual(calls, { create: 1, update: 0, trigger: 0 });
  });
}

function pagedFixture(page) {
  let reads = 0;
  const fixtureValue = fixture(async (input, jobs) => {
    reads++;
    assert.equal(input.limit, 100);
    return page(input.cursor === undefined ? 0 : Number(input.cursor), jobs, input);
  });
  return { ...fixtureValue, reads: () => reads };
}

test('discovery reaches a final job beyond 1,000 advancing pages', async () => {
  const f = pagedFixture((offset, jobs) => offset < 1001
    ? { jobs: [], hasMore: true, nextCursor: String(offset + 1) }
    : { jobs, hasMore: false });
  await f.api.save('independent', { prompt: 'final job' });
  assert.equal(f.reads(), 1002);
  assert.equal((await f.api.read('independent')).prompt, 'final job');
  assert.equal(f.reads(), 2004);
  assert.deepEqual(f.calls, { create: 1, update: 0, trigger: 0 });
});

test('later-page duplicate beyond 1,000 pages blocks mutation and trigger', async () => {
  const f = pagedFixture((offset, jobs) => ({
    jobs: offset === 0 ? jobs : offset === 1001 ? jobs.map(job => ({ ...job, id: 'duplicate' })) : [],
    hasMore: offset < 1001, ...(offset < 1001 ? { nextCursor: String(offset + 1) } : {}),
  }));
  await f.api.save('independent', { prompt: 'original' });
  const before = structuredClone(f.jobs);
  for (const operation of [() => f.api.read('independent'), () => f.api.save('independent', { prompt: 'replace' }), () => f.api.run('independent')]) {
    await assert.rejects(operation, { message: 'dream_schedule_conflict', status: 409 });
  }
  assert.deepEqual(f.jobs, before);
  assert.deepEqual(f.calls, { create: 1, update: 0, trigger: 0 });
});

test('healthy multi-page discovery preserves the saved job', async () => {
  const f = pagedFixture((offset, jobs) => offset < 2
    ? { jobs: [], hasMore: true, nextCursor: String(offset + 1) }
    : { jobs, hasMore: false });
  await f.api.save('independent', { prompt: 'healthy' });
  assert.equal((await f.api.read('independent')).prompt, 'healthy');
  assert.equal(f.reads(), 6);
});

for (const [label, page, expectedReads] of [
  ['missing cursor', () => ({ jobs: [], hasMore: true }), 1],
  ['empty cursor', () => ({ jobs: [], hasMore: true, nextCursor: '' }), 1],
  ['non-string cursor', () => ({ jobs: [], hasMore: true, nextCursor: 1 }), 1],
  ['repeated cursor', () => ({ jobs: [], hasMore: true, nextCursor: '1' }), 2],
  ['invalid jobs', () => ({ jobs: null, hasMore: false }), 1],
  ['invalid hasMore', () => ({ jobs: [], hasMore: 'false' }), 1],
]) test(`discovery rejects ${label} without mutation`, async () => {
  const f = pagedFixture(page);
  await assert.rejects(() => f.api.run('independent'), { message: 'dream_scheduler_unavailable', status: 503 });
  assert.equal(f.reads(), expectedReads);
  assert.deepEqual(f.calls, { create: 0, update: 0, trigger: 0 });
});

test('scheduler list errors propagate without mutation', async () => {
  const error = new Error('synthetic list failure');
  const f = pagedFixture(() => { throw error; });
  await assert.rejects(() => f.api.run('independent'), value => value === error);
  assert.deepEqual(f.calls, { create: 0, update: 0, trigger: 0 });
});

// Scheduler double enforces the checked Core session-ID contract; shared rows
// survive constructing a fresh Mod service (not PostgreSQL persistence proof).
function identityFixture() {
  const jobs = [], calls = { create: 0, update: 0, trigger: 0 };
  const validate = body => assert.match(body.sessionId, /^[A-Za-z0-9._-]{1,96}$/);
  const context = { scheduler: {
    list: async () => ({ jobs: structuredClone(jobs), hasMore: false }),
    create: async body => {
      validate(body); calls.create++;
      const job = { ...body, id: `saved-job-${jobs.length}` };
      jobs.push(job); return structuredClone(job);
    },
    update: async (id, body) => {
      validate(body); calls.update++;
      const job = jobs.find(row => row.id === id);
      assert.ok(job); Object.assign(job, body); return structuredClone(job);
    },
    trigger: async id => { assert.ok(jobs.some(row => row.id === id)); calls.trigger++; return { id }; },
  } };
  const fresh = () => createLightDreams(context, {
    fail: (code, status) => { throw Object.assign(new Error(code), { status }); },
    validateConfiguration: async (supplied, prior) => ({ ...prior, ...supplied }),
  });
  return { jobs, calls, fresh };
}
for (const length of [80, 81, 82, 96]) test(`resident length ${length}: stable identity across fresh service/update/trigger`, async () => {
  const f = identityFixture(), agentId = 'a'.repeat(length);
  const expectedSession = `menagerie-dream-${length <= 80 ? agentId : createHash('sha256').update(agentId).digest('hex')}`;
  await f.fresh().save(agentId, { prompt: 'original' });
  const originalId = f.jobs[0].id;
  assert.equal(f.jobs[0].sessionId, expectedSession);
  assert.equal(f.jobs[0].agentId, agentId);
  const restarted = f.fresh();
  assert.equal((await restarted.read(agentId)).prompt, 'original');
  await restarted.save(agentId, { prompt: 'updated', enabled: true });
  assert.deepEqual(await restarted.run(agentId), { id: originalId });
  assert.equal((await f.fresh().read(agentId)).prompt, 'updated');
  assert.equal(f.jobs.length, 1);
  assert.equal(f.jobs[0].id, originalId);
  assert.equal(f.jobs[0].sessionId, expectedSession);
  assert.deepEqual(f.calls, { create: 1, update: 1, trigger: 1 });
});
test('distinct 81-character residents retain distinct full-digest sessions and jobs', async () => {
  const f = identityFixture(), ids = ['a'.repeat(81), 'a'.repeat(80) + 'b'];
  for (const id of ids) await f.fresh().save(id, { prompt: id });
  assert.equal(f.jobs.length, 2);
  assert.notEqual(f.jobs[0].id, f.jobs[1].id);
  assert.notEqual(f.jobs[0].sessionId, f.jobs[1].sessionId);
  for (const [index, id] of ids.entries()) {
    assert.equal(f.jobs[index].sessionId, `menagerie-dream-${createHash('sha256').update(id).digest('hex')}`);
    assert.equal((await f.fresh().read(id)).prompt, id);
    await f.fresh().run(id);
  }
  assert.deepEqual(f.calls, { create: 2, update: 0, trigger: 2 });
});

test('empty supplemental prompt survives scheduler normalization and restart across resident ID lengths', async () => {
  for (let length = 1; length <= 96; length++) {
    const f = identityFixture(), id = 'a'.repeat(length);
    await f.fresh().save(id, { prompt: '' });
    f.jobs[0].prompt = f.jobs[0].prompt.trim();
    assert.equal((await f.fresh().read(id)).prompt, '');
    assert.deepEqual(await f.fresh().run(id), { id: f.jobs[0].id });
    assert.deepEqual(f.calls, { create: 1, update: 0, trigger: 1 });
  }
});
