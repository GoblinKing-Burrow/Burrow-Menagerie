// Assignment setup uses agent tools to create rooms or add companions.
// Automatic visits discover and bind an existing room separately in visit-room.mjs.
export const ROOM_PROMPTS_SETTING_KEY = 'room-prompts/v1';
export const MENAGERIE_ROOM_GUIDANCE = `For assigned-resident visits, use your persistent group room named "Menagerie - <Agent>" (replace <Agent> with your own agent name). Room titles are labels, not unique identity. Use your canonical agent ID and current saved assignment roster, together with available room history and membership, to establish which existing room serves this assignment; membership alone is not proof of purpose. Discover and reuse that authorized assignment room with the existing group tools, including a room named for your prior agent name. Never select a room solely by matching its title, especially when agents share a display name. If room identity remains ambiguous, stop and report the ambiguity rather than guessing or creating a duplicate. Create a room only when you have established that the assignment room is absent, including yourself and your assigned residents. Add missing assigned residents with group_chats_add_participants using channelId and participantAgentIds; this is add-only, so preserve existing members. Speak through the group tools in that same room, not a private A2A thread, an operator reply or a simulated conversation. The room conversation is the running log; do not copy or migrate private history. The existing visitor journal remains separate: consult recent visits before contact and record one factual recap only after actual contact. Never treat room creation, membership or an invitation as completed contact.`;

export function createRoomPrompts(context, { residents, ownerAgents }) {
  return async function sync() {
    const records = await residents();
    const state = await context.settings.get(ROOM_PROMPTS_SETTING_KEY, { version: 1, owners: [] });
    if (state?.version !== 1 || !Array.isArray(state.owners)) throw Error('invalid_room_prompts_state');
    if (!records.some(r => r.ownerAgentId) && !state.owners.length) return;
    const directory = await ownerAgents();
    const save = () => context.settings.set(ROOM_PROMPTS_SETTING_KEY, structuredClone(state));
    const ids = new Set([...state.owners.map(r => r.agentId), ...records.map(r => r.ownerAgentId).filter(Boolean)]);
    for (const agentId of ids) {
      try {
        const agent = directory.find(a => a.id === agentId);
        const assigned = records.filter(r => r.ownerAgentId === agentId).map(r => r.agentId).sort();
        const signature = JSON.stringify([agent?.name ?? agentId, assigned]);
        let receipt = state.owners.find(r => r.agentId === agentId);
        // Accepted prompts do not repeat at startup. Failed native turns may
        // retry on a later assignment save/restart, with a new durable key.
        if (receipt?.turnId && !receipt.done && receipt.signature === signature) {
          const turn = await context.agents.turns.read(receipt.turnId);
          if (turn.id !== receipt.turnId || turn.agentId !== agentId) throw Error('invalid_room_prompt_turn');
          if (turn.status === 'succeeded') { receipt.done = true; await save(); }
          else if (['failed', 'cancelled', 'interrupted'].includes(turn.status)) {
            receipt.turnId = null; receipt.keyVersion = 2; receipt.attempt++; await save();
          } else continue;
        }
        if (!receipt || (receipt.signature !== signature && (receipt.done || receipt.turnId || !receipt.message))) {
          const generation = (receipt?.generation ?? 0) + 1;
          const next = { agentId, keyVersion: 2, signature, generation, attempt: 0, turnId: null, done: !assigned.length,
            message: assigned.length ? `Set up your Menagerie room for your current saved assignment. Your agent name is ${JSON.stringify(agent?.name ?? agentId)}; your agent ID is ${JSON.stringify(agentId)}; assigned resident agent IDs: ${JSON.stringify(assigned)}. This is an assignment snapshot; check the current saved resident directory before acting and use its current roster if assignments have changed. ${MENAGERIE_ROOM_GUIDANCE} This is room setup only, not a visit: do not start a conversation with residents or record a visit.` : null };
          if (receipt) state.owners[state.owners.indexOf(receipt)] = next;
          else state.owners.push(next);
          receipt = next; await save();
        }
        if (receipt.done || !agent?.enabled) continue;
        // Frozen message + keys precede dispatch. Lost acknowledgements replay
        // exactly the same turn, even if assignments changed in the meantime.
        const session = await context.agents.sessions.create({ agentId, idempotencyKey: 'menagerie-room-setup:v1' });
        if (!session?.sessionId || session.agentId !== agentId) throw Error('invalid_room_prompt_session');
        // Core scopes turn keys to the Mod, not to the agent as session creation does.
        const suffix = `${receipt.generation}:${receipt.attempt}`;
        const submit = () => context.agents.turns.submit({ agentId, sessionId: session.sessionId,
          idempotencyKey: receipt.keyVersion === 2 ? `menagerie-room-setup:v2:${agentId}:${suffix}`
            : `menagerie-room-setup:v1:${suffix}`, message: receipt.message });
        let result;
        try { result = await submit(); }
        catch (error) {
          // An unacknowledged legacy turn may already exist. Replay first; only
          // a confirmed collision proves this exact request was not accepted.
          if (receipt.keyVersion != null || error.message !== 'mod_external_turn_idempotency_conflict') throw error;
          receipt.keyVersion = 2;
          await save();
          result = await submit();
        }
        if (!result?.turn?.id || result.turn.agentId !== agentId) throw Error('invalid_room_prompt_turn');
        receipt.turnId = result.turn.id; await save();
        if (receipt.signature !== signature) return sync();
      } catch {
        // Assignment is already saved. Retain intent for an exact retry, not a
        // rollback or a claim that the room exists.
        context.logger?.error?.('menagerie_room_prompt_failed', { agentId });
      }
    }
  };
}
