import { matchesVisit, prepareVisit, visitReceipt } from './visit-room.mjs';
export const VISITS_SETTING_KEY = 'social-visits/v1';
export const DEFAULT_VISIT_CONFIGURATION = Object.freeze({ enabled: false, minRunMinutes: 20, chancePercent: 25, cooldownMinutes: 240 });
const MAX_DECISIONS = 200;
const MAX_PENDING = 32;
const MAX_COOLDOWN_ENTRIES = 10_000;
const copy = value => structuredClone(value);
const key = (a, b) => JSON.stringify([a, b].sort());
const validCursor = value => value === null || (typeof value === 'string' && /^[1-9]\d*$/.test(value));
const terminal = new Set(['succeeded', 'completed', 'failed', 'cancelled', 'skipped', 'interrupted']);
const recipients = p => p.residentIds ?? [p.resident];
const id = value => typeof value === 'string' && value.length > 0;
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
    if (state.visitRuns === undefined) state.visitRuns = {};
    if (!state.visitRuns || typeof state.visitRuns !== 'object' || Array.isArray(state.visitRuns) ||
        !Object.values(state.visitRuns).every(id)) throw Error();
    state.visitRuns = Object.assign(Object.create(null), state.visitRuns);
    for (const p of state.pending) {
      if (!p || !id(p.owner) || !p.eventCursor || !validCursor(p.eventCursor) || !Number.isSafeInteger(p.completedAt) ||
          (p.expires !== undefined && !Number.isSafeInteger(p.expires)) || !Number.isSafeInteger(p.attempts) ||
          p.attempts < 0 || p.attempts > 3 || (p.turnId !== null && !id(p.turnId))) throw Error();
      if (p.residentIds === undefined) {
        // Pre-room dispatch records are read-only once an attempt was charged.
        if (!id(p.resident) || p.jobId !== undefined || (p.sessionIdempotencyKey !== undefined &&
            p.sessionIdempotencyKey !== `menagerie-visit-session:v1:${p.resident}` &&
            p.sessionIdempotencyKey !== `menagerie-visit:${p.eventCursor}:${p.resident}`)) throw Error();
      } else {
        if (!Array.isArray(p.residentIds) || !p.residentIds.length || !p.residentIds.every(id) ||
            new Set(p.residentIds).size !== p.residentIds.length || p.resident !== undefined || p.sessionIdempotencyKey !== undefined) throw Error();
        if ((p.attempts || p.turnId || p.jobId !== undefined || p.roomId !== undefined || p.runAt !== undefined) &&
            (!id(p.jobId) || !id(p.roomId) || !id(p.runAt) || new Date(p.runAt).toISOString() !== p.runAt)) throw Error();
      }
    }
    return state;
  } catch { throw Object.assign(new Error('invalid_social_visits_state'), { code: 'invalid_social_visits_state', statusCode: 409 }); }
}
// Serialize policy, receipt correlation and cursor writes in this Mod. Core
// owns the one-shot claim and the scheduled room turn, not a private session.
export function createSocialVisits(context, { residents, ownerAgents, now = () => Date.now(), random = Math.random } = {}) {
  const runs = context.agents.runs;
  if (['list', 'activity', 'onCompleted'].some(method => typeof runs?.[method] !== 'function') ||
      typeof context.agents.turns?.read !== 'function') throw Error('menagerie_visits_contract_unavailable');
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
    const decision = state.decisions.find(d => d.eventCursor === p.eventCursor);
    const changed = p.status !== status || p.lastReason !== lastReason || (decision && decision.attempts !== p.attempts);
    if (changed) Object.assign(p, { status, lastReason, updatedAt: now() });
    if (decision) {
      Object.assign(decision, { status, lastReason, updatedAt: p.updatedAt, attempts: p.attempts, turnId: p.turnId });
      if (p.residentIds) { delete decision.residentId; decision.residentIds = [...p.residentIds]; }
      if (p.jobId) Object.assign(decision, { jobId: p.jobId, roomId: p.roomId, runAt: p.runAt });
    }
    return changed;
  }
  async function retire(state, p, reason, status = 'cancelled') {
    note(state, p, status, reason);
    state.pending.splice(state.pending.indexOf(p), 1); await save(state);
  }
  async function settle(state) {
    for (const p of [...state.pending]) {
      if (!p.turnId && !p.attempts) continue;
      let turn;
      try {
        if (p.jobId) {
          turn = await visitReceipt(context, p);
          if (!turn) continue;
        } else {
          // There is no read-by-key for a lost private acknowledgement. A
          // submit here might start a brand new private visit on upgrade.
          if (!p.turnId) continue;
          turn = await context.agents.turns.read(p.turnId);
          if (turn?.id !== p.turnId || turn.agentId !== p.owner) throw Error('invalid_legacy_receipt');
        }
      } catch {
        if (note(state, p, p.turnId ? 'queued' : 'uncertain', 'receipt_unavailable')) await save(state);
        context.logger?.error?.('menagerie_visit_reconcile_failed', { code: 'receipt_unavailable' });
        continue;
      }
      if (p.jobId) {
        p.turnId = turn.id;
        // Core commits the work feed before the scheduler becomes terminal.
        // Keep the run identity through retirement, independent of the ring.
        if (turn.runId) state.visitRuns[p.owner] = turn.runId;
      }
      if (terminal.has(turn.status)) await retire(state, p, `turn_${turn.status}`, 'settled');
      else if (p.jobId && note(state, p, 'queued', 'turn_accepted')) await save(state);
    }
  }
  async function busy(p) {
    const agentIds = [p.owner, ...p.residentIds];
    for (let i = 0; i < agentIds.length; i += 100) {
      const batch = agentIds.slice(i, i + 100);
      const activity = await runs.activity({ agentIds: batch });
      if (!Array.isArray(activity?.runs)) throw Error('invalid_visit_activity');
      if (activity.runs.some(r => batch.includes(r.agentId))) return true;
    }
    return false;
  }
  async function reconcile(state) {
    for (const p of [...state.pending]) {
      if (p.turnId !== null) continue;
      if (p.attempts && !p.jobId) {
        if (note(state, p, 'blocked', 'legacy_dispatch_uncertain')) await save(state);
        continue;
      }
      if (p.attempts >= 3) {
        if (note(state, p, 'blocked', 'uncertain_attempt_limit')) await save(state);
        continue;
      }
      if (!state.configuration.enabled) {
        if (!p.attempts) await retire(state, p, 'disabled');
        continue;
      }
      const agent = (await ownerAgents()).find(a => a.id === p.owner && a.enabled);
      const assigned = (await residents()).filter(r => r.ownerAgentId === p.owner && r.enabled && r.a2a).map(r => r.agentId);
      const available = recipients(p).filter(id => assigned.includes(id));
      const eligible = available.filter(id => (state.cooldown[key(p.owner, id)] ?? -1) <= p.completedAt - state.configuration.cooldownMinutes * 60_000);
      if (!agent || !eligible.length || (p.attempts && eligible.length !== p.residentIds.length)) {
        const changed = !agent || available.length !== recipients(p).length;
        if (p.attempts) {
          if (note(state, p, 'blocked', changed ? 'uncertain_owner_changed' : 'uncertain_contact')) await save(state);
        } else await retire(state, p, changed ? 'owner_or_resident_unavailable' : 'recent_interaction');
        continue;
      }
      p.residentIds = eligible;
      delete p.resident; delete p.sessionIdempotencyKey;
      try {
        if (await busy(p)) { note(state, p, 'deferred', 'participant_busy'); await save(state); continue; }
        await prepareVisit(context, p, agent, assigned, now);
      } catch (error) {
        note(state, p, p.attempts ? 'uncertain' : 'deferred', error.visitReason || 'setup_deferred');
        await save(state); continue;
      }
      // A write failure must never fall through to trigger. Freeze the exact
      // occurrence and recheck activity after the scheduler setup round trip.
      note(state, p, 'reserved', 'room_ready'); await save(state);
      let occupied;
      try {
        // Assignment edits use a separate queue. Don't send a frozen invite
        // to a companion reassigned or disabled during schedule setup.
        const fresh = (await residents()).filter(r => r.ownerAgentId === p.owner && r.enabled && r.a2a);
        if (!p.residentIds.every(id => fresh.some(r => r.agentId === id)) ||
            !(await ownerAgents()).some(a => a.id === p.owner && a.enabled)) {
          note(state, p, 'deferred', 'assignment_changed'); await save(state); continue;
        }
        occupied = await busy(p);
      } catch { note(state, p, 'deferred', 'setup_deferred'); await save(state); continue; }
      if (occupied) { note(state, p, 'deferred', 'participant_busy'); await save(state); continue; }
      if (stopped) return;
      p.attempts++; note(state, p, 'dispatching', 'submission_started'); await save(state);
      if (stopped) return;
      let result;
      try { result = await context.scheduler.trigger(p.jobId); }
      catch { /* A lost response is not evidence of non-admission. */ }
      if (matchesVisit(result?.run, p)) {
        p.turnId = result.run.id;
        note(state, p, 'queued', 'turn_accepted');
      } else if (result?.ok === false && ['scheduled_job_owner_inactive', 'scheduled_job_scheduler_stopped'].includes(result.error)) {
        // Activation drains retained events before Core publishes this Mod.
        p.attempts--; note(state, p, 'deferred', result.error);
      } else {
        note(state, p, 'uncertain', 'dispatch_uncertain');
        context.logger?.error?.('menagerie_visit_dispatch_uncertain', { code: 'dispatch_uncertain' });
      }
      await save(state);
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
    if (event.source === 'scheduled' && event.runId) {
      // A notification can race markDispatched after settle's read. Query
      // again for an unresolved occurrence, never trust text or session IDs.
      const p = state.pending.find(p => p.owner === event.agentId && p.jobId && p.attempts);
      if (p && state.visitRuns[p.owner] !== event.runId) {
        try {
          const run = await visitReceipt(context, p);
          if (run?.runId) state.visitRuns[p.owner] = run.runId;
        } catch { return record('visit_receipt_unavailable'); }
      }
      if (state.visitRuns[event.agentId] === event.runId) return record('visit_turn');
    }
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
    const unreserved = companions.filter(r => !state.pending.some(p => recipients(p).includes(r.agentId)));
    if (!unreserved.length) return record('resident_reserved');
    const eligible = unreserved.filter(r => (state.cooldown[key(event.agentId, r.agentId)] ?? -1) <= completedAt - state.configuration.cooldownMinutes * 60_000);
    if (!eligible.length) return record('recent_interaction');
    // A minimum, not a queue of tickets: one draw per work period, win or
    // lose. A long run can't create a burst or reroll on each subsequent turn.
    delete state.workMs[event.agentId];
    const rollPercent = random() * 100;
    if (rollPercent >= state.configuration.chancePercent) return record('coin_lost', { rollPercent, eligibleCount: eligible.length });
    const residentIds = eligible.map(r => r.agentId).sort();
    record('selected', { status: 'reserved', rollPercent, eligibleCount: eligible.length, residentIds });
    state.pending.push({ owner: event.agentId, residentIds, eventCursor: event.cursor, completedAt, attempts: 0, turnId: null });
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
      state.pending = state.pending.filter(p => {
        if (!recipients(p).includes(agentId)) return true;
        // Keep tracking possibly admitted room turns until their receipt is
        // terminal; never rewrite the audience of a charged occurrence.
        if (p.jobId && p.attempts) return true;
        if (p.residentIds?.length > 1) {
          p.residentIds = p.residentIds.filter(id => id !== agentId);
          note(state, p, 'reserved', 'resident_removed'); return true;
        }
        note(state, p, 'retired', 'resident_removed'); return false;
      });
      for (const pair of cooldownKeys) delete state.cooldown[pair];
      await save(state);
    }),
    wake: () => serial(drain),
    stop() { stopped = true; },
  };
}
