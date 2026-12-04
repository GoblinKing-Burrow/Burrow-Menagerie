// Empty Core run feed for pre-visit adapter route tests; no dispatch possible.
export const fakeVisitAgents = {
  sessions: { async create() { throw Error('Unexpected visit session'); } },
  turns: { async submit() { throw Error('Unexpected visit turn'); }, async read() { throw Error('Unexpected visit receipt'); } },
  runs: { async list() { return { events: [], nextCursor: null, hasMore: false }; },
    async activity() { return { runs: [] }; }, onCompleted() {} },
};
