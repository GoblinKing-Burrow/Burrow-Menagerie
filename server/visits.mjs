import { MENAGERIE_ROOM_GUIDANCE } from './rooms.mjs';
export const VISITS_SETTING_KEY = 'social-visits/v1';
export const DEFAULT_VISIT_CONFIGURATION = Object.freeze({ enabled: false, minRunMinutes: 20, chancePercent: 25, cooldownMinutes: 240 });
const MAX_DECISIONS = 200;
const MAX_PENDING = 32;
const MAX_COOLDOWN_ENTRIES = 10_000;
const copy = value => structuredClone(value);
const key = (a, b) => JSON.stringify([a, b].sort());
const validCursor = value => value === null || (typeof value === 'string' && /^[1-9]\d*$/.test(value));
const terminal = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);
// Core reports execution time per admitted run, not time spent waiting between
// runs. Keep the provenance check: a generic background wake isn't work.
const workSources = new Map([
  ['operator', new Set(['operator-chat', 'queue_next', 'chat', 'operator', 'task-board', 'group-channel'])],
  ['agent', new Set(['a2a', 'group-chat'])],
  ['background', new Set(['scheduled', 'workflow-event', 'workflow-follow-through', 'mod/follow-through'])],
]);
export function visitConfiguration(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== Object.keys(DEFAULT_VISIT_CONFIGURATION).sort().join(',') ||
      typeof value.enabled !== 'boolean' ||
      ['minRunMinutes', 'chancePercent', 'cooldownMinutes'].some(field => !Number.isSafeInteger(value[field]) || value[field] < 0) ||
      value.chancePercent > 100) throw Object.assign(new Error('invalid_social_visits_settings'), { code: 'invalid_social_visits_settings', statusCode: 400 });
  return copy(value);
}
const initial = () => ({ version: 1, configuration: copy(DEFAULT_VISIT_CONFIGURATION), cursor: null, initialized: false, pending: [], cooldown: {}, workMs: {}, decisions: [], historyStartCursor: null });
function validate(state) {
  try {
    if (state.version !== 1 || typeof state.initialized !== 'boolean' || !validCursor(state.cursor) || !Array.isArray(state.pending) || state.pending.length > MAX_PENDING || !state.cooldown || typeof state.cooldown !== 'object' || Array.isArray(state.cooldown)) throw Error();
    visitConfiguration(state.configuration);
    // Additive v1 upgrade: retain existing configuration, cursor and pending
    // idempotency keys. Past decisions cannot be reconstructed from the cursor.
    if (state.decisions === undefined) { state.decisions = []; state.historyStartCursor = state.cursor; }
    if (!validCursor(state.historyStartCursor) || !Array.isArray(state.decisions) || state.decisions.length > MAX_DECISIONS) throw Error();
    for (const d of state.decisions) {
      if (!d || !validCursor(d.eventCursor) || !d.eventCursor || typeof d.reason !== 'string' || typeof d.status !== 'string' || !Number.isSafeInteger(d.decidedAt)) throw Error();
      visitConfiguration(d.configuration);
    }
    // Start at the existing cursor on upgrade. Never reconstruct work from
    // the bounded decision history or reroll an already processed event.
    if (state.workMs === undefined) state.workMs = {};
    if (!state.workMs || typeof state.workMs !== 'object' || Array.isArray(state.workMs)) throw Error();
    for (const value of Object.values(state.workMs)) if (!Number.isSafeInteger(value) || value < 0) throw Error();
    state.workMs = Object.assign(Object.create(null), state.workMs);
    if (Object.keys(state.cooldown).length > MAX_COOLDOWN_ENTRIES) throw Error();
    for (const value of Object.values(state.cooldown)) if (!Number.isSafeInteger(value) || value < 0) throw Error();
    for (const p of state.pending) if (!p || typeof p.owner !== 'string' || typeof p.resident !== 'string' || typeof p.eventCursor !== 'string' || !validCursor(p.eventCursor) || !Number.isSafeInteger(p.completedAt) || (p.expires !== undefined && !Number.isSafeInteger(p.expires)) || !Number.isSafeInteger(p.attempts) || p.attempts < 0 || p.attempts > 3 || (p.turnId !== null && typeof p.turnId !== 'string') || (p.sessionIdempotencyKey !== undefined && p.sessionIdempotencyKey !== `menagerie-visit-session:v1:${p.resident}` && p.sessionIdempotencyKey !== `menagerie-visit:${p.eventCursor}:${p.resident}`)) throw Error();
    return state;
  } catch { throw Object.assign(new Error('invalid_social_visits_state'), { code: 'invalid_social_visits_state', statusCode: 409 }); }
}
const prompt = resident => `A visit with your Menagerie companion ${resident}. Load the managed skill "burrow-menagerie" if available. ${MENAGERIE_ROOM_GUIDANCE} Activities are optional; you and the resident shape the encounter together. Follow the participants’ profiles and operator preferences for presentation. Presentation does not replace journal or world-state writes. Follow their actual reactions to a natural pause; there is no mandatory exchange count. If they are unavailable or uninterested, leave them alone. Do not invent their words or responses. No required gift or snack; record any established lasting gift in the same turn using the appropriate world-state tools. Before visiting, use menagerie_visit_log list for this companion to consult your recent visits. After actual contact, use menagerie_visit_log record once with a factual recap and any genuinely unfinished thread, using a stable operationKey. Keep routine visits out of the resident's shared interaction records and Brains. If contact did not happen, do not record a completed visit. If the journal tool is unavailable, converse without inventing a saved record. End this visit without reopening it or spawning another task.`;

// All reads/decisions/dispatches use a single mod-local queue; settings.set is
// atomic per key. Core's idempotency key is the durable dispatch receipt on lost ack.
export function createSocialVisits(context, { residents, ownerAgents, now = () => Date.now(), random = Math.random } = {}) {
  const runs = context.agents.runs;
  if (['list', 'activity', 'onCompleted'].some(method => typeof runs?.[method] !== 'function') ||
      typeof context.agents.sessions?.create !== 'function' ||
      typeof context.agents.turns?.submit !== 'function' || typeof context.agents.turns?.read !== 'function') throw Error('menagerie_visits_contract_unavailable');
  let tail = Promise.resolve(), stopped = false;
  const serial = action => { const result = tail.then(action, action); tail = result.catch(error => context.logger?.error?.('menagerie_visits_failed', { code: error?.code || 'internal_error' })); return result; };
  const read = async () => validate(copy(await context.settings.get(VISITS_SETTING_KEY, null) ?? initial()));
  const save = async state => context.settings.set(VISITS_SETTING_KEY, copy(state));
  async function seed(state) {
    // On first installation, old retained events are history, not fresh invitations.
    let cursor = null;
    while (true) {
      const page = await runs.list({ cursor, limit: 100 });
      if (!Array.isArray(page?.events) || typeof page.hasMore !== 'boolean') throw Error('invalid_visit_feed');
      if (page.events.length) cursor = page.events.at(-1).cursor;
      if (!page.hasMore) break;
      if (!validCursor(page.nextCursor) || !page.nextCursor || page.nextCursor !== cursor) throw Error('invalid_visit_feed');
      cursor = page.nextCursor;
    }
    state.cursor = cursor; state.historyStartCursor = cursor; state.initialized = true; await save(state);
  }
  function note(state, p, status, lastReason) {
    if (p.status === status && p.lastReason === lastReason) return false;
    Object.assign(p, { status, lastReason, updatedAt: now() });
    const decision = state.decisions.find(d => d.eventCursor === p.eventCursor);
    if (decision) Object.assign(decision, { status, lastReason, updatedAt: p.updatedAt, attempts: p.attempts, turnId: p.turnId });
    return true;
  }
  async function retire(state, p, reason, status = 'cancelled') {
    note(state, p, status, reason);
    state.pending.splice(state.pending.indexOf(p), 1); await save(state);
  }
  async function settle(state) {
    for (const p of [...state.pending]) {
      if (p.turnId === null) continue;
      try {
        const turn = await context.agents.turns.read(p.turnId);
        if (terminal.has(turn.status)) await retire(state, p, `turn_${turn.status}`, 'settled');
      } catch {
        if (note(state, p, 'queued', 'receipt_unavailable')) await save(state);
        context.logger?.error?.('menagerie_visit_reconcile_failed', { code: 'receipt_unavailable' });
      }
    }
  }
  async function reconcile(state) {
    for (const p of [...state.pending]) {
      if (p.turnId !== null) continue;
      // Never abandon an ambiguous submission: a delayed accepted turn might
      // still run. Bounded retries; hold reservation after three uncertain acks.
      if (p.attempts >= 3) {
        if (note(state, p, 'blocked', 'uncertain_attempt_limit')) await save(state);
        continue;
      }
      if (!state.configuration.enabled && p.attempts === 0) { await retire(state, p, 'disabled'); continue; }
      // No clock expiry: busy participants, an offline host or a delayed feed
      // must not silently erase the opportunity. Real contact cancels it below.
      const directory = await ownerAgents();
      const residentList = await residents();
      if (!directory.some(a => a.id === p.owner && a.enabled) || !residentList.some(r => r.agentId === p.resident && r.ownerAgentId === p.owner && r.enabled && r.a2a)) {
        if (p.attempts > 0) {
          if (note(state, p, 'blocked', 'uncertain_owner_changed')) await save(state);
          context.logger?.error?.('menagerie_visit_uncertain_owner_changed', { code: 'uncertain_owner_changed' }); continue;
        }
        await retire(state, p, 'owner_or_resident_unavailable'); continue;
      }
      if (p.attempts === 0 && (state.cooldown[key(p.owner, p.resident)] ?? -1) > p.completedAt - state.configuration.cooldownMinutes * 60_000) {
        await retire(state, p, 'recent_interaction'); continue;
      }
      const activity = await runs.activity({ agentIds: [p.owner, p.resident] });
      if (!Array.isArray(activity?.runs)) throw Error('invalid_visit_activity');
      if (activity.runs.some(r => r.agentId === p.owner || r.agentId === p.resident)) {
        if (note(state, p, 'deferred', 'participant_busy')) await save(state);
        continue;
      }
      // Persist the session binding before dispatch. Legacy attempted records may
      // already have an accepted turn with a lost acknowledgement in the old
      // event session; replaying its turn key in a shared session would conflict.
      p.sessionIdempotencyKey ??= p.attempts > 0
        ? `menagerie-visit:${p.eventCursor}:${p.resident}`
        : `menagerie-visit-session:v1:${p.resident}`;
      await save(state);
      let session;
      try {
        // Core scopes session keys by owner/mod. Preserve this pending binding
        // across retries, including the legacy migration exception above.
        session = await context.agents.sessions.create({ agentId: p.owner, idempotencyKey: p.sessionIdempotencyKey });
        if (!session?.sessionId || session.agentId !== p.owner) throw Error('invalid_visit_session');
        const latest = await runs.activity({ agentIds: [p.owner, p.resident] });
        if (!Array.isArray(latest?.runs)) throw Error('invalid_visit_activity');
        if (latest.runs.some(r => r.agentId === p.owner || r.agentId === p.resident)) {
          note(state, p, 'deferred', 'participant_busy'); await save(state); continue;
        }
      } catch {
        // Setup failure proves nothing about earlier submissions. Retain their
        // uncertainty/count and the frozen binding, but charge no new attempt.
        note(state, p, p.attempts > 0 ? 'uncertain' : 'deferred', 'setup_deferred');
        await save(state); continue;
      }
      // Keep persistence outside the dispatch catch: a failed/ambiguous write
      // must never fall through to submit or be overwritten as a setup failure.
      p.attempts++; note(state, p, 'dispatching', 'submission_started'); await save(state);
      try {
        const result = await context.agents.turns.submit({ agentId: p.owner, sessionId: session.sessionId,
          idempotencyKey: `menagerie-visit:${p.eventCursor}:${p.resident}`, message: prompt(p.resident) });
        if (!result?.turn?.id || result.turn.agentId !== p.owner) throw Error('invalid_visit_turn');
        p.turnId = result.turn.id; note(state, p, 'queued', 'turn_accepted'); await save(state);
      } catch (error) {
        const code = error?.code || error?.message;
        if (['agent_not_found', 'agent_disabled', 'mod_external_turn_conflict', 'mod_external_turn_idempotency_conflict', 'mod_capability_input_invalid'].includes(code)) {
          await retire(state, p, code, 'rejected');
        } else {
          note(state, p, 'uncertain', 'dispatch_uncertain'); await save(state);
          context.logger?.error?.('menagerie_visit_dispatch_uncertain', { code: 'dispatch_uncertain' });
        }
      }
    }
  }
  async function decide(state, event) {
    let all;
    if (['a2a', 'group-chat'].includes(event?.source) && event.peerAgentId && event.outcome === 'completed') {
      all = await residents();
      const pair = all.find(r => r.agentId === event.agentId && r.ownerAgentId === event.peerAgentId) ||
        all.find(r => r.agentId === event.peerAgentId && r.ownerAgentId === event.agentId);
      const time = Date.parse(event.completedAt);
      if (pair && Number.isFinite(time)) {
        state.cooldown[key(pair.ownerAgentId, pair.agentId)] = Math.max(state.cooldown[key(pair.ownerAgentId, pair.agentId)] ?? 0, time);
        // Retain the latest contact for live pairs: delayed completions may be
        // older than the current cooldown window. Never trim the
        // cursor or pending reservations when compacting cooldown timestamps.
        const live = new Set(all.filter(r => r.ownerAgentId).map(r => key(r.ownerAgentId, r.agentId)));
        for (const pairKey of Object.keys(state.cooldown)) if (!live.has(pairKey)) delete state.cooldown[pairKey];
        if (Object.keys(state.cooldown).length > MAX_COOLDOWN_ENTRIES) throw Error('visit_cooldown_capacity');
      }
    }
    const completedAt = Date.parse(event.completedAt);
    const decision = {
      eventCursor: event.cursor, runId: event.runId ?? null, agentId: event.agentId,
      source: event.source, origin: event.origin, outcome: event.outcome,
      durationMs: event.durationMs, completedAt: event.completedAt,
      decidedAt: now(), configuration: copy(state.configuration), status: 'skipped',
    };
    const record = (reason, fields = {}) => {
      Object.assign(decision, { reason }, fields);
      state.decisions.push(decision);
      if (state.decisions.length > MAX_DECISIONS) state.decisions.splice(0, state.decisions.length - MAX_DECISIONS);
    };
    if (!state.configuration.enabled) return record('disabled');
    if (!workSources.get(event.origin)?.has(event.source) ||
        (event.source === 'group-chat' && !event.peerAgentId)) return record('ineligible_origin');
    if (event.outcome !== 'completed') return record('incomplete_run');
    if (!Number.isSafeInteger(event.durationMs) || event.durationMs < 0) return record('invalid_duration');
    if (!Number.isFinite(completedAt) || completedAt > now()) return record('invalid_completed_at');
    all ??= await residents();
    // Resident dialogue is contact, not work, even with zero cooldown or
    // another available companion. Never infer the nature of work from text.
    if (all.some(r => r.agentId === event.agentId || r.agentId === event.peerAgentId)) return record('resident_contact');
    const companions = all.filter(r => r.ownerAgentId === event.agentId && r.enabled && r.a2a);
    if (!companions.length) {
      delete state.workMs[event.agentId];
      return record('no_available_companion');
    }
    const directory = await ownerAgents();
    if (!directory.some(a => a.id === event.agentId && a.enabled)) {
      delete state.workMs[event.agentId];
      return record('owner_unavailable');
    }
    // The feed cursor, progress, decision and optional reservation commit
    // together. Cooldown and outstanding reservations defer a draw, not credit.
    const total = (state.workMs[event.agentId] ?? 0) + event.durationMs;
    state.workMs[event.agentId] = decision.accumulatedWorkMs = total;
    if (total < state.configuration.minRunMinutes * 60_000) return record('accumulating_work');
    if (state.pending.length >= MAX_PENDING) return record('pending_capacity');
    if (state.pending.some(p => p.owner === event.agentId)) return record('owner_reserved');
    const unreserved = companions.filter(r => !state.pending.some(p => p.resident === r.agentId));
    if (!unreserved.length) return record('resident_reserved');
    const eligible = unreserved.filter(r => (state.cooldown[key(event.agentId, r.agentId)] ?? -1) <= completedAt - state.configuration.cooldownMinutes * 60_000);
    if (!eligible.length) return record('recent_interaction');
    // A minimum, not a queue of tickets: one draw per work period, win or
    // lose. A long run can't create a burst or reroll on each subsequent turn.
    delete state.workMs[event.agentId];
    const rollPercent = random() * 100;
    if (rollPercent >= state.configuration.chancePercent) return record('coin_lost', { rollPercent, eligibleCount: eligible.length });
    const resident = eligible[Math.min(eligible.length - 1, Math.floor(random() * eligible.length))];
    record('selected', { status: 'reserved', rollPercent, eligibleCount: eligible.length, residentId: resident.agentId });
    state.pending.push({ owner: event.agentId, resident: resident.agentId, eventCursor: event.cursor, completedAt, attempts: 0, turnId: null });
  }

  async function drain() {
    if (stopped) return;
    const state = await read();
    if (!state.initialized) { await seed(state); return; }
    // Settlement first, but feed remains independently drainable even if a
    // read fails; fresh events must never be frozen behind a broken receipt.
    try { await settle(state); } catch (error) { context.logger?.error?.('menagerie_visit_reconcile_failed', { code: 'reconcile_failed' }); }
    while (true) {
      const page = await runs.list({ cursor: state.cursor, limit: 100 });
      if (!Array.isArray(page?.events) || typeof page.hasMore !== 'boolean') throw Error('invalid_visit_feed');
      for (const event of page.events) {
        if (!validCursor(event.cursor) || !event.cursor || (state.cursor !== null && BigInt(event.cursor) <= BigInt(state.cursor))) throw Error('invalid_visit_feed');
        await decide(state, event); state.cursor = event.cursor; await save(state);
      }
      if (!page.hasMore) break;
      if (!page.events.length || page.nextCursor !== state.cursor) throw Error('invalid_visit_feed');
    }
    // Consume all retained contact events before dispatching a recovered visit.
    // A newer actual interaction must suppress an older pending opportunity.
    try { await reconcile(state); } catch (error) { context.logger?.error?.('menagerie_visit_reconcile_failed', { code: 'reconcile_failed' }); }
  }
  return {
    async start() {
      await serial(drain);
      runs.onCompleted(() => serial(drain));
      // Cover the registration race with a second feed read.
      await serial(drain);
    },
    read: () => read().then(state => state.configuration),
    diagnostics: () => serial(async () => {
      const state = await read();
      return copy({ cursor: state.cursor, initialized: state.initialized, historyStartCursor: state.historyStartCursor,
        decisionLimit: MAX_DECISIONS, decisions: state.decisions, pending: state.pending });
    }),
    save: value => serial(async () => {
      const configuration = visitConfiguration(value), state = await read();
      state.configuration = configuration;
      if (!configuration.enabled) {
        state.workMs = {};
        for (const p of [...state.pending]) if (p.turnId === null && p.attempts === 0) await retire(state, p, 'disabled');
      }
      await save(state);
      return configuration;
    }),
    // Drain an already admitted visit before removal. Hold the visit queue
    // across the native ownership check/deletion and pending-state cleanup so
    // a stale reservation cannot dispatch while the companion is disappearing.
    withDeletion: (agentId, removeNative) => serial(async () => {
      const state = await read();
      const cooldownKeys = Object.keys(state.cooldown).filter(pair => {
        const ids = JSON.parse(pair);
        if (!Array.isArray(ids) || ids.length !== 2 || ids.some(id => typeof id !== 'string')) throw Error('invalid_social_visits_state');
        return ids.includes(agentId);
      });
      await removeNative();
      for (const p of state.pending.filter(p => p.resident === agentId)) {
        note(state, p, 'retired', 'resident_removed');
      }
      state.pending = state.pending.filter(p => p.resident !== agentId);
      for (const pair of cooldownKeys) delete state.cooldown[pair];
      await save(state);
    }),
    wake: () => serial(drain),
    stop() { stopped = true; },
  };
}
