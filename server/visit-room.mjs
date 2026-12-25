// The trigger itself is a visible room entry. Keep it short and free of
// private history, work details, journal contents and operator instructions.
const prompt = ids => `Menagerie visit — continue here with ${JSON.stringify(ids)}. Check assignments and read your recent menagerie_visit_log for each first. Use group_chats_send in this room with all these still-assigned companions together as recipientAgentIds, not a broadcast or private message. Your final reply belongs here too; it won't wake them. Activities are optional. Check group_chats_read for replies; follow their lead, including a decline. Never invent responses or report the visit to an absent audience. Record one private menagerie_visit_log recap per companion only after actual contact (stable operationKey); record established lasting gifts with the appropriate tools in the same turn.`;
const name = owner => `Menagerie visit: ${owner}`;
const fail = reason => { throw Object.assign(Error(reason), { visitReason: reason }); };

// Discover the Mod-owned job again after a lost create acknowledgement. It
// cannot fire by itself. Never adopt an ordinary schedule or a Dream job.
function checkJob(job, owner) {
  if (typeof job?.id !== 'string' || !job.id || job.agentId !== owner || job.name !== name(owner) || !job.groupChannelId ||
      job.enabled !== false || job.jobKind !== 'prompt' || job.scheduleKind !== 'once' ||
      job.contextMode !== 'continue' || !Number.isFinite(Date.parse(job.runAt))) fail('visit_schedule_conflict');
  return job;
}
async function findJob(scheduler, owner) {
  let cursor, found;
  const seen = new Set();
  do {
    const page = await scheduler.list({ limit: 100, ...(cursor ? { cursor } : {}) });
    if (!Array.isArray(page?.jobs) || typeof page.hasMore !== 'boolean') fail('visit_schedule_unavailable');
    for (const item of page.jobs) {
      const job = item.detailRequired ? await scheduler.read(item.id) : item;
      if (job?.agentId !== owner || job.name !== name(owner)) continue;
      if (found) fail('visit_schedule_conflict');
      found = checkJob(job, owner);
    }
    if (!page.hasMore) return found;
    cursor = page.nextCursor;
    if (typeof cursor !== 'string' || !cursor || seen.has(cursor)) fail('visit_schedule_unavailable');
    seen.add(cursor);
  } while (true);
}

// Reuse the established channel ID across renames and room resets. Before
// the first binding require the naming convention AND the canonical roster.
// Never choose a different room just because a member is missing.
async function destination(context, agent, assigned, boundId) {
  const { rooms } = await context.groupChat.rooms();
  if (!Array.isArray(rooms)) fail('room_inventory_unavailable');
  const roster = [agent.id, ...assigned];
  const complete = room => roster.every(id => room.participantAgentIds.includes(id));
  const bound = rooms.find(room => room.id === boundId);
  if (bound) {
    if (!complete(bound)) fail('room_members_missing');
    return bound.id;
  }
  // Core trims room names and stores the first 240 UTF-16 code units.
  const title = `Menagerie - ${agent.name || agent.id}`.trim().slice(0, 240);
  const matches = rooms.filter(room => room.name === title && complete(room));
  if (matches.length > 1) fail('room_ambiguous');
  if (!matches[0]?.id) fail(rooms.some(room => room.name === title && room.participantAgentIds.includes(agent.id))
    ? 'room_members_missing' : 'room_unavailable');
  return matches[0].id;
}

export async function prepareVisit(context, p, agent, assigned, now) {
  if (!context.groupChat?.rooms || ['list', 'create', 'read', 'update', 'trigger'].some(m => typeof context.scheduler?.[m] !== 'function')) {
    fail('room_dispatch_unavailable');
  }
  const { scheduler } = context;
  const prior = p.jobId ? checkJob(await scheduler.read(p.jobId), p.owner) : await findJob(scheduler, p.owner);
  const roomId = await destination(context, agent, assigned, prior?.groupChannelId);
  const message = prompt(p.residentIds);
  if (p.attempts) {
    // No mutations after possible admission, including when recovering from
    // a restart or a lost trigger response. Only this occurrence can retry.
    if (prior.id !== p.jobId || roomId !== p.roomId || prior.groupChannelId !== roomId ||
        !sameInstant(prior.runAt, p.runAt) || prior.prompt !== message || prior.consumedAt) fail('visit_schedule_changed');
    return;
  }
  if (prior?.lastRun?.status === 'running') fail('visit_schedule_busy');
  const runAt = p.runAt ?? new Date(Math.max(now(), prior ? Date.parse(prior.runAt) + 1 : 0)).toISOString();
  const input = { agentId: p.owner, name: name(p.owner), jobKind: 'prompt', groupChannelId: roomId,
    prompt: message, contextMode: 'continue', scheduleKind: 'once', enabled: false, runAt };
  const job = checkJob(prior ? await scheduler.update(prior.id, input) : await scheduler.create(input), p.owner);
  if ((prior && prior.id !== job.id) || job.groupChannelId !== roomId || !sameInstant(job.runAt, runAt) ||
      job.prompt !== message || job.consumedAt) fail('visit_schedule_changed');
  Object.assign(p, { jobId: job.id, roomId, runAt });
}

// PostgreSQL embeds lastRun timestamps with its own offset; Core's other
// projections use UTC. The occurrence key is the same instant in both.
const sameInstant = (left, right) => Date.parse(left) === Date.parse(right);
export function matchesVisit(run, p) {
  return Boolean(typeof run?.id === 'string' && run.id && run.jobId === p.jobId && run.agentId === p.owner &&
    run.groupChannelId === p.roomId && sameInstant(run.scheduledFor, p.runAt) && (!p.turnId || run.id === p.turnId));
}
export async function visitReceipt(context, p) {
  const job = checkJob(await context.scheduler.read(p.jobId), p.owner);
  if (job.id !== p.jobId || job.groupChannelId !== p.roomId || !sameInstant(job.runAt, p.runAt)) fail('visit_schedule_changed');
  if (matchesVisit(job.lastRun, p)) return job.lastRun;
  if (job.consumedAt || p.turnId) fail('receipt_unavailable');
  return null;
}
