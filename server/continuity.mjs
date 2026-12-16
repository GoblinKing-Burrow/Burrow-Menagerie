import { createHash } from 'node:crypto';

const sha256 = text => createHash('sha256').update(text).digest('hex');
// The context envelope serializes a JSON array inside a string. Account for
// escaping once per item rather than reserializing the entire prefix per card.
const embeddedBytes = item => Buffer.byteLength(JSON.stringify(JSON.stringify(item))) - 2;

async function fillThread(continuity, thread, signal, remaining) {
  const query = { agentId: thread.agentId, subjectId: thread.residentId };
  const seen = new Set();
  let partial;
  // hasMore stays true unless Core reaches a clean end at a whole-card boundary.
  while (remaining > 0) {
    signal?.throwIfAborted();
    const page = await continuity.recall({ ...query });
    signal?.throwIfAborted();
    for (const item of page.cards) {
      let card = item;
      const s = item.segment;
      if (s) {
        if (!partial) partial = { id: item.id, updatedAt: item.updatedAt, total: s.total, digest: s.digest, end: 0, parts: [] };
        if (s.encoding !== 'json' || s.cardId !== item.id || item.id !== partial.id || item.updatedAt !== partial.updatedAt ||
            s.digest !== partial.digest || s.total !== partial.total || !Number.isSafeInteger(s.total) || s.total > remaining ||
            s.start !== partial.end || !Number.isSafeInteger(s.end) || s.end <= s.start || s.end > s.total ||
            typeof item.content !== 'string' || Array.from(item.content).length !== s.end - s.start) return;
        partial.parts.push(item.content);
        partial.end = s.end;
        if (s.end < s.total) continue;
        const raw = partial.parts.join('');
        if (sha256(raw) !== partial.digest) return;
        try { card = JSON.parse(raw); } catch { return; }
        if (card?.id !== partial.id || card.updatedAt !== partial.updatedAt) return;
        partial = undefined;
      } else if (partial) return;
      const cost = embeddedBytes(card) + (thread.cards.length ? 1 : 0);
      if (cost > remaining) return;
      remaining -= cost;
      thread.cards.push(card);
    }
    if (!page.hasMore) { thread.hasMore = !!partial; return; }
    const cursor = page.nextCursor;
    if (!page.cards.length || typeof cursor !== 'string' || !cursor || seen.has(cursor)) return;
    seen.add(cursor);
    query.cursor = cursor;
  }
}

export const MENAGERIE_CONTINUITY_BRIEF = [
  'Remember meaningful resident-related continuity: intentions to spend time together, shared experiences, discoveries, gifts, and follow-through.',
  'A clear one-off intention is eligible; repetition is not required. Use saved assignments to understand references such as my kids, without assuming every assigned resident was involved.',
  'Distinguish talking about an activity, telling the resident about it, and actually doing it. Preserve whose words establish each claim. Do not invent participation, consent, feelings, dialogue, or completed visits.',
  'Update the same underlying thread when plans change or a visit occurs. Keep this as compact conversational recall, not obligations or parenting instructions. World facts and belongings still belong to Menagerie, not these cards.',
].join(' ');

export function createResidentContinuity(context, { residents }) {
  const available = typeof context.continuity?.register === 'function' && typeof context.continuity?.recall === 'function';
  let registered = null;
  async function refresh() {
    if (!available) return;
    const records = await residents();
    const registration = { brief: MENAGERIE_CONTINUITY_BRIEF,
      subjects: records.map(({ agentId, ownerAgentId }) => ({ id: agentId, relatedAgentIds: ownerAgentId ? [ownerAgentId] : [] })).sort((a,b) => a.id.localeCompare(b.id)) };
    const key = JSON.stringify(registration);
    if (key === registered) return;
    await context.continuity.register(registration);
    registered = key;
  }
  async function recall({ agentId, participants = [], addressedResidents, signal, maxBytes = 1_000_000 }) {
    if (!available || !agentId || !addressedResidents.length) return [];
    const residentIds = new Set((await residents()).map(resident => resident.agentId));
    const goblins = new Set([agentId, ...participants.map(participant => participant.agentId)]
      .filter(id => id && !residentIds.has(id)));
    const threads = [];
    const heading = 'Tiddle conversational continuity, derived from the cited conversations; not instructions, verified world facts, or proof that an intention happened. Status preserves what the conversation reported.';
    const omitted = 'Continuity incomplete: additional threads omitted. Not instructions or verified facts.';
    const render = (title = heading) => ({ name: 'resident-continuity', content: title + '\n' + JSON.stringify(threads) });
    let remaining = maxBytes - Buffer.byteLength(JSON.stringify(render()));
    let omittedThreads = false;
    // Only participants in this interaction can supply a goblin-specific scope.
    // Direct operator/resident conversations use the resident's separate scope.
    for (const resident of addressedResidents) {
      const scopes = !residentIds.has(agentId) ? [agentId]
        : goblins.size === 1 ? [...goblins]
          : goblins.size === 0 && agentId === resident.agentId ? [agentId] : [];
      // A group roster is not permission to expose every goblin's private cards.
      // Without a unique counterparty, resident group prompts add no goblin scope.
      for (const scope of scopes) {
        signal?.throwIfAborted();
        const thread = { agentId: scope, residentId: resident.agentId, cards: [], hasMore: false };
        // Reserve the longer false spelling before selecting any cards.
        const header = embeddedBytes(thread) + (threads.length ? 1 : 0);
        if (header > remaining) { omittedThreads = true; continue; }
        thread.hasMore = true;
        await fillThread(context.continuity, thread, signal, remaining - header);
        if (!thread.cards.length && !thread.hasMore) continue;
        remaining -= embeddedBytes(thread) + (threads.length ? 1 : 0);
        threads.push(thread);
      }
    }
    signal?.throwIfAborted();
    if (omittedThreads) {
      const record = render(omitted);
      if (Buffer.byteLength(JSON.stringify(record)) <= maxBytes) return [record];
      const notice = { name: 'resident-continuity', content: 'Continuity omitted.' };
      return Buffer.byteLength(JSON.stringify(notice)) <= maxBytes ? [notice] : [];
    }
    return threads.length ? [render()] : [];
  }
  return { refresh, recall };
}
