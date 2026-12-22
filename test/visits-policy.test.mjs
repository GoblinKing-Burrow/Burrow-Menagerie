import test from 'node:test';
import assert from 'node:assert/strict';
import { createSocialVisits, VISITS_SETTING_KEY, DEFAULT_VISIT_CONFIGURATION, visitConfiguration } from '../server/visits.mjs';

const clone = structuredClone;
const time = Date.parse('2026-11-06T12:00:00Z');
const event = (cursor, overrides = {}) => ({ cursor: String(cursor), agentId: 'parent', source: 'operator-chat', origin: 'operator', outcome: 'completed', durationMs: 1_200_000, completedAt: new Date(time).toISOString(), ...overrides });
function fixture() {
  const data = new Map(), feed = [], turns = new Map(), turnSessions = new Map(), requests = [], sessions = [], createdSessions = new Map(), logs = [];
  let handler, busy = [], uncertain = false, failRead = false, afterSession = null, random = () => 0, clock = time, directory = [{ id: 'parent', enabled: true }], residentList = [{ agentId: 'resident', ownerAgentId: 'parent', enabled: true, a2a: true }];
  const context = { agents: { runs: {
    async list({ cursor = null, limit = 100 }) { const offset = cursor == null ? 0 : feed.findIndex(e => e.cursor === cursor) + 1; const events = feed.slice(offset, offset + limit); return { events: clone(events), hasMore: offset + limit < feed.length, nextCursor: events.at(-1)?.cursor ?? cursor }; },
    async activity() { return { runs: clone(busy) }; }, onCompleted(fn) { handler = fn; },
  }, sessions: { async create(input) {
    sessions.push(clone(input));
    // Model Core's owner-scoped durable session idempotency, across mod reloads.
    const key = JSON.stringify([input.agentId, input.idempotencyKey]);
    if (!createdSessions.has(key)) createdSessions.set(key, { agentId: input.agentId, sessionId: `mod:${input.agentId}:${input.idempotencyKey}` });
    afterSession?.(); return clone(createdSessions.get(key));
  } }, turns: {
    async submit(input) { requests.push(clone(input)); const key = input.idempotencyKey; const previous = turns.get(key); if (previous && turnSessions.get(key) !== input.sessionId) throw Object.assign(Error('turn binding changed'), { code: 'mod_external_turn_idempotency_conflict' }); turnSessions.set(key, input.sessionId); const turn = previous ?? { id: `turn-${turns.size}`, agentId: input.agentId, status: 'queued' }; turns.set(key, turn); if (uncertain) { uncertain = false; throw Error('lost ack'); } return { turn: clone(turn), replayed: !!previous }; },
    async read(id) { if (failRead) throw Error('read unavailable'); const turn = [...turns.values()].find(t => t.id === id); if (!turn) throw Error('missing'); return clone(turn); },
  } }, settings: { async get(key, fallback) { return clone(data.get(key) ?? fallback); }, async set(key, value) { data.set(key, clone(value)); } }, logger: { error(...args) { logs.push(args); } } };
  const create = () => createSocialVisits(context, { now: () => clock, random: () => random(), ownerAgents: async () => clone(directory), residents: async () => clone(residentList) });
  return { context, data, feed, turns, turnSessions, requests, sessions, createdSessions, logs, create, async wake() { await handler({ cursor: feed.at(-1)?.cursor }); }, setDirectory(value) { directory = value; }, setResidents(value) { residentList = value; }, setTime(value) { clock = value; }, setBusy(value) { busy = value; }, setRandom(value) { random = () => value; }, setUncertain() { uncertain = true; }, setFailRead(value) { failRead = value; }, onSession(fn) { afterSession = fn; } };
}
const enabled = { ...DEFAULT_VISIT_CONFIGURATION, enabled: true, chancePercent: 100 };
test('settings exact shape and safe whole numeric range', () => {
  assert.deepEqual(visitConfiguration(enabled), enabled);
  assert.equal(visitConfiguration({ ...enabled, minRunMinutes: Number.MAX_SAFE_INTEGER }).minRunMinutes, Number.MAX_SAFE_INTEGER);
  for (const invalid of [{ ...enabled, chancePercent: 101 }, { ...enabled, cooldownMinutes: -1 }, { ...enabled, minRunMinutes: .1 }, { ...enabled, minRunMinutes: Infinity }, { ...enabled, enabled: 1 }, { ...enabled, extra: 1 }, null]) assert.throws(() => visitConfiguration(invalid));
});
test('first activation seeds retained feed; eligible completion visits once in isolated session, success alone never cools', async () => {
  const f = fixture(); f.feed.push(event(1)); const visits = f.create(); await visits.start(); assert.equal(f.requests.length, 0);
  await visits.save(enabled); f.feed.push(event(2)); await f.wake(); assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].agentId, 'parent'); assert.match(f.requests[0].sessionId, /^mod:parent:menagerie-visit-session:v1:/); assert.match(f.requests[0].message, /persistent group room/); assert.match(f.requests[0].message, /group_chats_add_participants/);
  await f.wake(); assert.equal(f.requests.length, 1); assert.equal(f.data.get(VISITS_SETTING_KEY).cursor, '2');
  f.turns.get(f.requests[0].idempotencyKey).status = 'succeeded'; f.feed.push(event(3)); await f.wake(); assert.equal(f.requests.length, 2);
  assert.deepEqual(f.data.get(VISITS_SETTING_KEY).cooldown, {});
});
test('A2A recipient in either direction cools pair, excludes chain and denies other origins or failures', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save(enabled);
  f.feed.push(event(1, { agentId: 'resident', peerAgentId: 'parent', source: 'a2a', origin: 'agent' }), event(2)); await f.wake(); assert.equal(f.requests.length, 0);
  f.feed.push(event(3, { agentId: 'parent', peerAgentId: 'resident', source: 'a2a', origin: 'agent' }), event(4, { source: 'mod/external', origin: 'mod' }), event(5, { outcome: 'failed' }), event(6, { origin: 'background' })); await f.wake(); assert.equal(f.requests.length, 0);
  assert.deepEqual(Object.values(f.data.get(VISITS_SETTING_KEY).cooldown), [time]);
});
test('busy owner and resident defer without queue; later wake dispatches; disabling removes unsubmitted only', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save(enabled); f.setBusy([{ agentId: 'parent' }]); f.feed.push(event(1)); await f.wake(); assert.equal(f.requests.length, 0);
  f.setBusy([{ agentId: 'resident' }]); await f.wake(); assert.equal(f.requests.length, 0);
  await visits.save({ ...enabled, enabled: false }); f.setBusy([]); await f.wake(); assert.equal(f.requests.length, 0);
  await visits.save(enabled); f.feed.push(event(2)); await f.wake(); assert.equal(f.requests.length, 1);
  await visits.save({ ...enabled, enabled: false }); assert.equal(f.data.get(VISITS_SETTING_KEY).pending.length, 1);
});
test('coin and duration gate, restart stable key on ambiguous ack, failure releases reservation', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save({ ...enabled, chancePercent: 50 });
  f.setRandom(.5); f.feed.push(event(1)); await f.wake(); assert.equal(f.requests.length, 0);
  f.setRandom(0); f.feed.push(event(2, { durationMs: 1_199_999 })); await f.wake(); assert.equal(f.requests.length, 0);
  f.setUncertain(); f.feed.push(event(3)); await f.wake(); assert.equal(f.requests.length, 1); assert.equal(f.data.get(VISITS_SETTING_KEY).pending[0].attempts, 1);
  visits.stop(); const restarted = f.create(); await restarted.start(); assert.equal(f.requests.length, 2); assert.deepEqual(f.requests[0], f.requests[1]);
  f.turns.get(f.requests[0].idempotencyKey).status = 'failed'; f.feed.push(event(4)); await f.wake(); assert.equal(f.requests.length, 3);
});
test('bad receipt read does not freeze feed or erase reservation', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save(enabled); f.feed.push(event(1)); await f.wake();
  f.setFailRead(true); f.feed.push(event(2, { source: 'a2a', origin: 'agent' })); await f.wake(); assert.equal(f.data.get(VISITS_SETTING_KEY).cursor, '2'); f.setFailRead(false);
  assert.equal(f.logs.some(([name]) => name === 'menagerie_visit_reconcile_failed'), true);
});
test('legacy expired reservation is retained, and uncertain admissions stop after three', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save(enabled);
  f.setBusy([{ agentId: 'parent' }]); f.feed.push(event(1)); await f.wake();
  const saved = f.data.get(VISITS_SETTING_KEY); saved.pending[0].expires = time - 1; f.data.set(VISITS_SETTING_KEY, saved);
  f.setBusy([]); await f.wake(); assert.equal(f.requests.length, 1); assert.equal(f.data.get(VISITS_SETTING_KEY).pending.length, 1);
  f.turns.get(f.requests[0].idempotencyKey).status = 'succeeded';
  f.feed.push(event(2)); f.setUncertain(); await f.wake(); assert.equal(f.requests.length, 2);
  const existing = f.data.get(VISITS_SETTING_KEY); existing.pending[0].attempts = 3; f.data.set(VISITS_SETTING_KEY, existing);
  await f.wake(); assert.equal(f.requests.length, 2); assert.equal(f.data.get(VISITS_SETTING_KEY).pending.length, 1);
  assert.equal((await visits.diagnostics()).pending[0].lastReason, 'uncertain_attempt_limit');
});
test('pending replayed submission can end interrupted without faking interaction', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save(enabled); f.feed.push(event(1)); await f.wake();
  f.turns.get(f.requests[0].idempotencyKey).status = 'interrupted'; await f.wake();
  assert.equal(f.data.get(VISITS_SETTING_KEY).pending.length, 0); assert.deepEqual(f.data.get(VISITS_SETTING_KEY).cooldown, {});
});

test('busy transition after session creation cannot queue the visit', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save(enabled);
  f.onSession(() => f.setBusy([{ agentId: 'resident' }]));
  f.feed.push(event(1)); await f.wake(); assert.equal(f.sessions.length, 1); assert.equal(f.requests.length, 0);
  assert.equal(f.data.get(VISITS_SETTING_KEY).pending[0].attempts, 0);
  f.onSession(null); f.setBusy([]); await f.wake(); assert.equal(f.requests.length, 1);
});


test('initialized feed catches a 55-minute delayed eligible completion across restart exactly once', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save(enabled); visits.stop();
  f.feed.push(event(1, { runId: 'long-work' })); f.setTime(time + 55 * 60_000);
  const restarted = f.create(); await restarted.start();
  assert.equal(f.requests.length, 1);
  await f.wake(); assert.equal(f.requests.length, 1);
  const { decisions } = await restarted.diagnostics();
  assert.equal(decisions.at(-1).reason, 'selected');
  assert.equal(decisions.at(-1).runId, 'long-work');
  assert.equal(decisions.at(-1).status, 'queued');
});

test('busy reserved visit survives more than 30 minutes and restart, preserving original key', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save(enabled);
  f.setBusy([{ agentId: 'resident' }]); f.feed.push(event(1)); await f.wake();
  assert.equal(f.requests.length, 0); const before = f.data.get(VISITS_SETTING_KEY).pending[0];
  visits.stop(); f.setTime(time + 3 * 60 * 60_000); f.setBusy([]);
  const restarted = f.create(); await restarted.start();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].idempotencyKey, `menagerie-visit:${before.eventCursor}:resident`);
  await f.wake(); assert.equal(f.requests.length, 1);
});

test('losing coin records probability, draw, configuration and survives restart without reroll', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save({ ...enabled, chancePercent: 85 });
  f.setRandom(.9); f.feed.push(event(1)); await f.wake();
  const before = await visits.diagnostics(), decision = before.decisions.at(-1);
  assert.equal(decision.reason, 'coin_lost'); assert.equal(decision.rollPercent, 90);
  assert.equal(decision.configuration.chancePercent, 85); assert.equal(decision.eligibleCount, 1);
  visits.stop(); f.setRandom(0); const restarted = f.create(); await restarted.start();
  assert.equal(f.requests.length, 0); assert.deepEqual(await restarted.diagnostics(), before);
});


test('old v1 state upgrades additively without replay, preserves settings/cursor/legacy reservation', async () => {
  const f = fixture();
  const legacy = { version: 1, configuration: { ...enabled, minRunMinutes: 10, chancePercent: 85 }, cursor: '1', initialized: true,
    cooldown: {}, pending: [{ owner: 'parent', resident: 'resident', eventCursor: '1', completedAt: time,
      expires: time - 1, attempts: 0, turnId: null }] };
  f.feed.push(event(1)); f.data.set(VISITS_SETTING_KEY, clone(legacy));
  const visits = f.create(); await visits.start();
  assert.equal(f.requests.length, 1); assert.equal(f.requests[0].idempotencyKey, 'menagerie-visit:1:resident');
  const diagnostics = await visits.diagnostics();
  assert.equal(diagnostics.historyStartCursor, '1'); assert.deepEqual(diagnostics.decisions, []);
  assert.deepEqual(await visits.read(), legacy.configuration);
  assert.equal(f.data.get(VISITS_SETTING_KEY).cursor, '1');
  assert.equal(f.sessions[0].idempotencyKey, 'menagerie-visit-session:v1:resident');
  assert.equal(diagnostics.pending[0].sessionIdempotencyKey, 'menagerie-visit-session:v1:resident');
});

test('catch-up consumes later actual interaction on another feed page before dispatch', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save(enabled); visits.stop();
  f.feed.push(event(1));
  for (let i = 2; i <= 101; i++) f.feed.push(event(i, { origin: 'background', source: 'scheduled' }));
  f.feed.push(event(102, { source: 'a2a', origin: 'agent', agentId: 'resident', peerAgentId: 'parent', completedAt: new Date(time + 10 * 60_000).toISOString() }));
  f.setTime(time + 55 * 60_000); const restarted = f.create(); await restarted.start();
  assert.equal(f.requests.length, 0); assert.equal((await restarted.diagnostics()).cursor, '102');
  assert.equal((await restarted.diagnostics()).decisions[0].lastReason, 'recent_interaction');
  assert.equal((await restarted.diagnostics()).pending.length, 0);
});

test('contact after the original completion cancels an old busy reservation even with cooldown zero', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save({ ...enabled, cooldownMinutes: 0 });
  f.setBusy([{ agentId: 'parent' }]); f.feed.push(event(1)); await f.wake(); visits.stop();
  f.setTime(time + 8 * 60 * 60_000); f.setBusy([]);
  f.feed.push(event(2, { source: 'a2a', origin: 'agent', agentId: 'resident', peerAgentId: 'parent', completedAt: new Date(time + 60_000).toISOString() }));
  const restarted = f.create(); await restarted.start(); assert.equal(f.requests.length, 0);
  assert.equal((await restarted.diagnostics()).decisions[0].lastReason, 'recent_interaction');
});

test('decision reasons distinguish each eligibility gate; snapshots are immutable to callers', async () => {
  const f = fixture(), visits = f.create(); await visits.start();
  f.feed.push(event(1)); await f.wake();
  await visits.save(enabled);
  for (const [cursor, overrides] of [[2, { origin: 'mod' }], [3, { outcome: 'failed' }], [4, { durationMs: 1 }], [5, { completedAt: 'invalid' }], [6, { completedAt: new Date(time + 1).toISOString() }]]) { f.feed.push(event(cursor, overrides)); await f.wake(); }
  f.setDirectory([]); f.feed.push(event(7)); await f.wake(); f.setDirectory([{ id: 'parent', enabled: true }]);
  f.setResidents([]); f.feed.push(event(8)); await f.wake();
  const result = await visits.diagnostics();
  assert.deepEqual(result.decisions.map(d => d.reason), ['disabled', 'ineligible_origin', 'incomplete_run', 'accumulating_work', 'invalid_completed_at', 'invalid_completed_at', 'owner_unavailable', 'no_available_companion']);
  result.decisions[0].reason = 'tampered'; assert.equal((await visits.diagnostics()).decisions[0].reason, 'disabled');
});

test('bounded decision ring does not trim pending receipts or cursor, survives restart', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save(enabled);
  f.setBusy([{ agentId: 'parent' }]); f.feed.push(event(1)); await f.wake();
  for (let i = 2; i <= 230; i++) f.feed.push(event(i, { source: 'scheduled', origin: 'background' }));
  await f.wake(); const d = await visits.diagnostics();
  assert.equal(d.decisions.length, 200); assert.equal(d.decisionLimit, 200); assert.equal(d.cursor, '230');
  assert.equal(d.decisions[0].eventCursor, '31'); assert.equal(d.pending.length, 1); assert.equal(d.pending[0].lastReason, 'participant_busy');
  visits.stop(); const restarted = f.create(); await restarted.start(); assert.deepEqual(await restarted.diagnostics(), d);
});

test('disabling retires deferred decision visibly; accepted uncertain work stays reserved', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save(enabled);
  f.setBusy([{ agentId: 'parent' }]); f.feed.push(event(1)); await f.wake(); await visits.save({ ...enabled, enabled: false });
  assert.equal((await visits.diagnostics()).decisions[0].lastReason, 'disabled');
  assert.equal((await visits.diagnostics()).pending.length, 0);
  f.setBusy([]); await visits.save(enabled); f.setUncertain(); f.feed.push(event(2)); await f.wake();
  assert.equal((await visits.diagnostics()).decisions[1].status, 'uncertain');
  await visits.save({ ...enabled, enabled: false }); visits.stop();
  const restarted = f.create(); await restarted.start();
  assert.equal(f.turns.size, 1); assert.deepEqual(f.requests[0], f.requests[1]);
  f.turns.get(f.requests[0].idempotencyKey).status = 'succeeded'; await f.wake();
  assert.equal((await restarted.diagnostics()).decisions[1].lastReason, 'turn_succeeded');
  assert.deepEqual(f.data.get(VISITS_SETTING_KEY).cooldown, {});
});

test('ownership change retires unsubmitted opportunity but preserves ambiguous accepted key', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save(enabled);
  f.setBusy([{ agentId: 'parent' }]); f.feed.push(event(1)); await f.wake(); f.setResidents([]); await f.wake();
  assert.equal((await visits.diagnostics()).decisions[0].lastReason, 'owner_or_resident_unavailable');
  f.setResidents([{ agentId: 'resident', ownerAgentId: 'parent', enabled: true, a2a: true }]); f.setBusy([]);
  f.setUncertain(); f.feed.push(event(2)); await f.wake(); f.setResidents([]); await f.wake();
  assert.equal(f.requests.length, 1); assert.equal((await visits.diagnostics()).pending[0].lastReason, 'uncertain_owner_changed');
});


test('delegated A2A work qualifies at duration threshold and is replay-safe across restart', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save(enabled);
  f.feed.push(event(1, { source: 'a2a', origin: 'agent', peerAgentId: 'delegator', durationMs: 1_199_999 }));
  await f.wake(); assert.equal(f.requests.length, 0);
  assert.equal((await visits.diagnostics()).decisions.at(-1).reason, 'accumulating_work');
  f.feed.push(event(2, { source: 'a2a', origin: 'agent', peerAgentId: 'delegator' }));
  await f.wake(); assert.equal(f.requests.length, 1);
  assert.equal((await visits.diagnostics()).decisions.at(-1).reason, 'selected');
  visits.stop(); const restarted = f.create(); await restarted.start(); await f.wake();
  assert.equal(f.requests.length, 1);
});

test('A2A keeps chance gate and rejects mismatched origins and autonomous visit turns', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save({ ...enabled, chancePercent: 25 });
  f.setRandom(.5);
  f.feed.push(event(1, { source: 'a2a', origin: 'agent', peerAgentId: 'delegator' }));
  await f.wake(); assert.equal(f.requests.length, 0);
  assert.equal((await visits.diagnostics()).decisions.at(-1).reason, 'coin_lost');
  for (const [cursor, overrides] of [
    [2, { source: 'a2a', origin: 'operator' }],
    [3, { source: 'mod/external', origin: 'mod' }],
    [4, { source: 'a2a', origin: 'mod' }],
  ]) { f.feed.push(event(cursor, overrides)); await f.wake(); assert.equal((await visits.diagnostics()).decisions.at(-1).reason, 'ineligible_origin'); }
  assert.equal(f.requests.length, 0);
});


test('repeated visits reuse one resident session before and after mod reload without deleting history', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save(enabled);
  f.feed.push(event(1)); await f.wake();
  const firstSession = f.requests[0].sessionId;
  f.turns.get(f.requests[0].idempotencyKey).status = 'succeeded';
  f.feed.push(event(2)); await f.wake();
  visits.stop();
  f.turns.get(f.requests[1].idempotencyKey).status = 'succeeded';
  const restarted = f.create(); await restarted.start();
  f.feed.push(event(3)); await f.wake();
  assert.equal(f.requests.length, 3);
  assert.deepEqual(f.requests.map(r => r.sessionId), [firstSession, firstSession, firstSession]);
  assert.equal(f.createdSessions.size, 1);
  assert.deepEqual(f.sessions, Array(3).fill({ agentId: 'parent', idempotencyKey: 'menagerie-visit-session:v1:resident' }));
  assert.equal(f.turns.size, 3);
  assert.deepEqual((await restarted.diagnostics()).decisions.map(d => d.eventCursor), ['1', '2', '3']);
});

test('visit sessions isolate residents and Core owner scope isolates the same resident after ownership change', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save(enabled);
  f.feed.push(event(1)); await f.wake();
  f.turns.get(f.requests[0].idempotencyKey).status = 'succeeded';
  f.setResidents([{ agentId: 'other-resident', ownerAgentId: 'parent', enabled: true, a2a: true }]);
  f.feed.push(event(2)); await f.wake();
  f.turns.get(f.requests[1].idempotencyKey).status = 'succeeded';
  f.setDirectory([{ id: 'other-owner', enabled: true }]);
  f.setResidents([{ agentId: 'resident', ownerAgentId: 'other-owner', enabled: true, a2a: true }]);
  f.feed.push(event(3, { agentId: 'other-owner' })); await f.wake();
  assert.equal(f.createdSessions.size, 3);
  assert.equal(new Set(f.requests.map(r => r.sessionId)).size, 3);
  assert.notEqual(f.sessions[0].idempotencyKey, f.sessions[1].idempotencyKey);
  assert.equal(f.sessions[0].idempotencyKey, f.sessions[2].idempotencyKey);
  assert.notEqual(f.sessions[0].agentId, f.sessions[2].agentId);
});

test('shared visit session keeps distinct per-event turns and retries replay only the ambiguous event', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save(enabled);
  f.feed.push(event(1)); await f.wake();
  f.turns.get(f.requests[0].idempotencyKey).status = 'succeeded';
  f.onSession(() => assert.equal(f.data.get(VISITS_SETTING_KEY).pending[0].sessionIdempotencyKey, 'menagerie-visit-session:v1:resident'));
  f.setUncertain(); f.feed.push(event(2)); await f.wake();
  assert.equal(f.data.get(VISITS_SETTING_KEY).pending[0].sessionIdempotencyKey, 'menagerie-visit-session:v1:resident');
  visits.stop(); const restarted = f.create(); await restarted.start(); await f.wake();
  assert.equal(f.createdSessions.size, 1);
  assert.equal(new Set(f.requests.map(r => r.sessionId)).size, 1);
  assert.deepEqual(f.requests.map(r => r.idempotencyKey), ['menagerie-visit:1:resident', 'menagerie-visit:2:resident', 'menagerie-visit:2:resident']);
  assert.deepEqual(f.requests[1], f.requests[2]);
  assert.equal(f.turns.size, 2);
  assert.notEqual(f.turns.get(f.requests[0].idempotencyKey).id, f.turns.get(f.requests[1].idempotencyKey).id);
  assert.equal((await restarted.diagnostics()).pending[0].turnId, f.turns.get(f.requests[1].idempotencyKey).id);
});


test('prechange lost acknowledgement retries in its original event session, then future visits share', async () => {
  const f = fixture();
  const eventKey = 'menagerie-visit:1:resident';
  const session = await f.context.agents.sessions.create({ agentId: 'parent', idempotencyKey: eventKey });
  f.setUncertain();
  await assert.rejects(f.context.agents.turns.submit({ agentId: 'parent', sessionId: session.sessionId, idempotencyKey: eventKey }), /lost ack/);
  // The fixture must enforce the Core conflict that makes migration necessary.
  await assert.rejects(f.context.agents.turns.submit({ agentId: 'parent', sessionId: 'different-session', idempotencyKey: eventKey }), { code: 'mod_external_turn_idempotency_conflict' });
  f.feed.push(event(1));
  f.data.set(VISITS_SETTING_KEY, { version: 1, configuration: enabled, cursor: '1', initialized: true,
    cooldown: {}, pending: [{ owner: 'parent', resident: 'resident', eventCursor: '1', completedAt: time, attempts: 1, turnId: null }] });
  f.onSession(() => assert.equal(f.data.get(VISITS_SETTING_KEY).pending[0].sessionIdempotencyKey, eventKey));
  const visits = f.create(); await visits.start();
  const pending = (await visits.diagnostics()).pending[0];
  assert.equal(pending.sessionIdempotencyKey, eventKey);
  assert.equal(pending.turnId, f.turns.get(eventKey).id);
  assert.equal(f.requests.at(-1).sessionId, session.sessionId);
  assert.equal(f.turns.size, 1);
  f.onSession(null); f.turns.get(eventKey).status = 'succeeded';
  f.feed.push(event(2)); await f.wake();
  assert.equal(f.sessions.at(-1).idempotencyKey, 'menagerie-visit-session:v1:resident');
  assert.equal(f.turns.size, 2);
});

test('prechange accepted receipt remains untouched and does not recreate a session', async () => {
  const f = fixture();
  const pending = { owner: 'parent', resident: 'resident', eventCursor: '1', completedAt: time, attempts: 1, turnId: 'accepted-old-turn' };
  f.turns.set('menagerie-visit:1:resident', { id: pending.turnId, agentId: 'parent', status: 'queued' });
  f.feed.push(event(1));
  f.data.set(VISITS_SETTING_KEY, { version: 1, configuration: enabled, cursor: '1', initialized: true, cooldown: {}, pending: [pending] });
  const visits = f.create(); await visits.start();
  assert.deepEqual((await visits.diagnostics()).pending, [pending]);
  assert.equal(f.sessions.length, 0); assert.equal(f.requests.length, 0);
});

test('optional pending session binding rejects malformed or unrelated keys before dispatch', async () => {
  for (const sessionIdempotencyKey of [null, 1, '', {}, 'menagerie-visit:2:resident', 'menagerie-visit-session:v1:other']) {
    const f = fixture();
    f.data.set(VISITS_SETTING_KEY, { version: 1, configuration: enabled, cursor: null, initialized: true, cooldown: {},
      pending: [{ owner: 'parent', resident: 'resident', eventCursor: '1', completedAt: time, attempts: 1, turnId: null, sessionIdempotencyKey }] });
    await assert.rejects(f.create().start(), { code: 'invalid_social_visits_state' });
    assert.equal(f.sessions.length, 0); assert.equal(f.requests.length, 0);
  }
});

test('emitted invitation preserves journal and lasting-gift duties while activities are optional', async () => {
  const f = fixture(), visits = f.create();
  await visits.start(); await visits.save(enabled);
  f.feed.push(event(1)); await f.wake();
  assert.equal(f.requests.length, 1);
  const { message } = f.requests[0];
  assert.match(message, /companion resident/);
  assert.match(message, /Load the managed skill "burrow-menagerie"/);
  assert.match(message, /Activities are optional; you and the resident shape the encounter together/);
  assert.match(message, /Before visiting, use menagerie_visit_log list/);
  assert.match(message, /After actual contact, use menagerie_visit_log record once with a factual recap/);
  assert.match(message, /genuinely unfinished thread.*stable operationKey/);
  assert.match(message, /If contact did not happen, do not record a completed visit/);
  assert.match(message, /journal tool is unavailable, converse without inventing a saved record/);
  assert.match(message, /record any established lasting gift in the same turn/);
  assert.match(message, /Follow the participants’ profiles and operator preferences for presentation/);
  assert.match(message, /Presentation does not replace journal or world-state writes/);
  assert.doesNotMatch(message, /short, unhurried|Bring a concrete activity|No required gift, snack, or inventory change/i);
});

test('completed group-chat sender/resident pairs cool in either direction without recursively triggering visits', async () => {
  for (const reverse of [false, true]) {
    const f = fixture(), visits = f.create(); await visits.start(); await visits.save({ ...enabled, cooldownMinutes: 0 });
    f.feed.push(event(1, { agentId: reverse ? 'resident' : 'parent', peerAgentId: reverse ? 'parent' : 'resident', source: 'group-chat', origin: 'agent' }));
    await f.wake();
    assert.deepEqual(Object.values(f.data.get(VISITS_SETTING_KEY).cooldown), [time]);
    assert.equal(f.requests.length, 0, 'resident contact never qualifies as work');
    assert.equal((await visits.diagnostics()).decisions.at(-1).reason, 'resident_contact');
  }
});

test('group-chat missing sender, invalid provenance and failed contacts do not cool or trigger', async () => {
  const f = fixture(), visits = f.create(); await visits.start(); await visits.save(enabled);
  f.feed.push(event(1, { source: 'group-chat', origin: 'agent' }),
    event(2, { source: 'group-chat', origin: 'operator', peerAgentId: 'stranger' }),
    event(3, { source: 'group-chat', origin: 'agent', peerAgentId: 'resident', outcome: 'failed' }));
  await f.wake();
  assert.deepEqual(f.data.get(VISITS_SETTING_KEY).cooldown, {});
  assert.equal(f.requests.length, 0);
});

test('setup failures defer without charging and recover on fresh service', async () => {
  for (const failure of ['throw', 'malformed', 'activity']) {
    const f = fixture(), v = f.create(); await v.start(); await v.save(enabled);
    const create = f.context.agents.sessions.create, activity = f.context.agents.runs.activity;
    f.context.agents.sessions.create = async input => {
      if (failure === 'throw') throw Error('offline');
      if (failure === 'malformed') return { agentId: 'other', sessionId: 'bad' };
      const result = await create(input); f.context.agents.runs.activity = async () => ({}); return result;
    };
    f.feed.push(event(1));
    for (let i = 0; i < 4; i++) { f.context.agents.runs.activity = activity; await v.wake(); }
    const p = (await v.diagnostics()).pending[0];
    assert.equal(p.attempts, 0); assert.equal(p.lastReason, 'setup_deferred'); assert.equal(f.requests.length, 0);
    v.stop(); f.context.agents.sessions.create = create; f.context.agents.runs.activity = activity;
    const fresh = f.create(); await fresh.start();
    assert.equal(f.requests.length, 1); assert.equal((await fresh.diagnostics()).pending[0].turnId, 'turn-0');
  }
});

test('prior uncertainty survives failed setup and exact-key restart recovers acknowledgement', async () => {
  const f = fixture(), v = f.create(); await v.start(); await v.save(enabled);
  f.setUncertain(); f.feed.push(event(1)); await v.wake();
  const original = f.context.agents.sessions.create;
  f.context.agents.sessions.create = async () => { throw Error('offline'); };
  await v.wake(); const p = (await v.diagnostics()).pending[0];
  assert.equal(p.attempts, 1); assert.equal(p.status, 'uncertain'); assert.equal(f.requests.length, 1);
  v.stop(); f.context.agents.sessions.create = original;
  const fresh = f.create(); await fresh.start();
  assert.equal(f.requests.length, 2); assert.deepEqual(f.requests[0], f.requests[1]); assert.equal(f.turns.size, 1);
});

test('three uncertain submissions remain charged and blocked after restart', async () => {
  const f = fixture(), v = f.create(); await v.start(); await v.save(enabled); f.feed.push(event(1));
  for (let i = 0; i < 3; i++) { f.setUncertain(); await v.wake(); }
  assert.equal(f.requests.length, 3); v.stop(); const fresh = f.create(); await fresh.start();
  assert.equal(f.requests.length, 3); assert.equal((await fresh.diagnostics()).pending[0].lastReason, 'uncertain_attempt_limit');
});

test('binding and attempt persistence failures never dispatch, ambiguous attempt commit stays charged', async () => {
  for (const stage of ['binding', 'attempt', 'committed-attempt']) {
    const f = fixture(), v = f.create(); await v.start(); await v.save(enabled);
    const set = f.context.settings.set;
    f.context.settings.set = async (key, state) => {
      const p = state.pending[0];
      if (p?.sessionIdempotencyKey && (stage === 'binding' || p.attempts === 1)) {
        if (stage === 'committed-attempt') await set(key, state);
        throw Error('write acknowledgement lost');
      }
      return set(key, state);
    };
    f.feed.push(event(1)); await v.wake(); assert.equal(f.requests.length, 0);
    assert.equal((await v.diagnostics()).pending[0].attempts, stage === 'committed-attempt' ? 1 : 0);
  }
});

const liveExample = { enabled: true, minRunMinutes: 20, chancePercent: 95, cooldownMinutes: 120 };
test('short completed work adds across channels and reload, not across idle gaps or owners', async () => {
  const f = fixture(); let visits = f.create();
  f.setDirectory([{ id: 'parent', enabled: true }, { id: 'another', enabled: true }]);
  f.setResidents([{ agentId: 'resident', ownerAgentId: 'parent', enabled: true, a2a: true },
    { agentId: 'sibling', ownerAgentId: 'another', enabled: true, a2a: true }]);
  await visits.start(); await visits.save(liveExample);
  const sources = [
    ['operator-chat', 'operator'], ['queue_next', 'operator'], ['task-board', 'operator'],
    ['group-channel', 'operator'], ['group-chat', 'agent'], ['a2a', 'agent'],
    ['scheduled', 'background'], ['workflow-event', 'background'],
    ['mod/follow-through', 'background'], ['workflow-follow-through', 'background'],
  ];
  for (const [i, [source, origin]] of sources.entries()) {
    f.feed.push(event(i + 1, { source, origin, peerAgentId: origin === 'agent' ? 'colleague' : null,
      durationMs: 120_000, completedAt: new Date(time - (9 - i) * 3_600_000).toISOString() }));
    if (i === 4) {
      await f.wake(); assert.equal(f.requests.length, 0);
      assert.equal((await visits.diagnostics()).decisions.at(-1).accumulatedWorkMs, 600_000);
      visits.stop(); visits = f.create(); await visits.start(); await f.wake();
    }
  }
  f.feed.push(event(11, { agentId: 'another', durationMs: 1_199_999 }));
  await f.wake(); await f.wake();
  const { decisions } = await visits.diagnostics();
  assert.deepEqual(decisions.slice(0, 10).map(d => d.accumulatedWorkMs), sources.map((_, i) => (i + 1) * 120_000));
  assert.deepEqual(decisions.filter(d => d.rollPercent != null).map(d => d.eventCursor), ['10']);
  assert.deepEqual(f.requests.map(r => r.idempotencyKey), ['menagerie-visit:10:resident']);
  assert.deepEqual(f.data.get(VISITS_SETTING_KEY).workMs, { another: 1_199_999 });
  f.feed.push(event(12, { agentId: 'another', durationMs: 1 })); await f.wake();
  assert.equal(f.requests.at(-1).idempotencyKey, 'menagerie-visit:12:sibling');
});

test('a lost draw consumes one work period; success cannot generate a burst of invitations', async () => {
  const f = fixture(), v = f.create(); await v.start(); await v.save(liveExample);
  f.setRandom(.95);
  f.feed.push(event(1, { durationMs: 900_000 }), event(2, { durationMs: 300_000 })); await f.wake();
  assert.equal((await v.diagnostics()).decisions.at(-1).reason, 'coin_lost');
  f.setRandom(.949); f.feed.push(event(3, { durationMs: 1 })); await f.wake();
  assert.equal(f.requests.length, 0);
  f.feed.push(event(4, { durationMs: 3_600_000 })); await f.wake();
  f.turns.get(f.requests[0].idempotencyKey).status = 'succeeded';
  f.feed.push(event(5, { durationMs: 1 })); await f.wake();
  assert.equal(f.requests.length, 1);
  assert.equal((await v.diagnostics()).decisions.at(-1).accumulatedWorkMs, 1);
});

test('work during cooldown is retained until the next work completion at or after the boundary', async () => {
  const f = fixture(), v = f.create(); await v.start(); await v.save(liveExample);
  f.feed.push(event(1, { source: 'group-chat', origin: 'agent', peerAgentId: 'resident' }),
    event(2, { durationMs: 480_000 }), event(3, { durationMs: 720_000 })); await f.wake();
  assert.equal((await v.diagnostics()).decisions.at(-1).reason, 'recent_interaction');
  f.setTime(time + 120 * 60_000); await f.wake(); assert.equal(f.requests.length, 0);
  f.feed.push(event(4, { completedAt: new Date(time + 120 * 60_000 - 1).toISOString(), durationMs: 1 })); await f.wake();
  assert.equal(f.requests.length, 0);
  f.feed.push(event(5, { completedAt: new Date(time + 120 * 60_000).toISOString(), durationMs: 1 })); await f.wake();
  assert.equal(f.requests.length, 1); assert.equal((await v.diagnostics()).decisions.at(-1).accumulatedWorkMs, 1_200_002);
});

test('visits cannot earn visits even with two companions, zero cooldown and partial work', async () => {
  const f = fixture(), v = f.create(); await v.start(); await v.save({ ...liveExample, cooldownMinutes: 0 });
  f.setResidents(['resident', 'sibling'].map(agentId => ({ agentId, ownerAgentId: 'parent', enabled: true, a2a: true })));
  f.feed.push(event(1, { durationMs: 600_000 }));
  for (const overrides of [
    { source: 'mod/external', origin: 'mod' }, { source: 'a2a', origin: 'agent', peerAgentId: 'resident' },
    { source: 'group-chat', origin: 'agent', peerAgentId: 'sibling' },
    { source: 'group-chat', origin: 'agent', agentId: 'sibling', peerAgentId: 'parent' },
    { outcome: 'failed' }, { outcome: 'cancelled' }, { durationMs: -1 }, { durationMs: 0.5 },
    { source: 'internal', origin: 'background' }, { source: 'scheduled', origin: 'operator' },
  ]) f.feed.push(event(f.feed.length + 1, overrides));
  await f.wake(); assert.equal(f.requests.length, 0);
  assert.deepEqual(f.data.get(VISITS_SETTING_KEY).workMs, { parent: 600_000 });
  assert.equal(Object.keys(f.data.get(VISITS_SETTING_KEY).cooldown).length, 2);
});

test('progress survives ring eviction and pending work, but disable clears it and off-time earns nothing', async () => {
  const f = fixture(), v = f.create(); await v.start(); await v.save(liveExample);
  f.feed.push(event(1)); await f.wake();
  f.feed.push(event(2, { durationMs: 900_000 }));
  for (let i = 3; i < 205; i++) f.feed.push(event(i, { agentId: 'unassigned' }));
  await f.wake(); v.stop(); const restarted = f.create(); await restarted.start();
  assert.deepEqual(f.data.get(VISITS_SETTING_KEY).workMs, { parent: 900_000 });
  await restarted.save({ ...liveExample, enabled: false }); f.feed.push(event(205)); await f.wake();
  f.turns.get(f.requests[0].idempotencyKey).status = 'succeeded';
  await restarted.save(liveExample); f.feed.push(event(206, { durationMs: 300_000 })); await f.wake();
  assert.equal(f.requests.length, 1); assert.deepEqual(f.data.get(VISITS_SETTING_KEY).workMs, { parent: 300_000 });
});
