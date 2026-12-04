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
    const render = () => ({ name: 'resident-continuity', content: heading + '\n' + JSON.stringify(threads) });
    const fits = () => Buffer.byteLength(JSON.stringify(render())) <= maxBytes;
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
        const result = await context.continuity.recall({ agentId: scope, subjectId: resident.agentId });
        if (!result.cards.length && !result.hasMore) continue;
        const thread = { agentId: scope, residentId: resident.agentId, cards: [], hasMore: true };
        threads.push(thread);
        if (!fits()) { threads.pop(); break; }
        for (const card of result.cards) {
          thread.cards.push(card);
          if (!fits()) { thread.cards.pop(); break; }
        }
        thread.hasMore = result.hasMore === true || thread.cards.length < result.cards.length;
      }
    }
    signal?.throwIfAborted();
    return threads.length ? [render()] : [];
  }
  return { refresh, recall };
}
