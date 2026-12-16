import test from 'node:test';
import assert from 'node:assert/strict';
import { lookup, turnMemory } from '../server/memory.mjs';

const size = x => Buffer.byteLength(JSON.stringify(x));
test('exact escaped UTF-8 budget, one byte over, mandatory overflow and Dream isolation', () => {
  const profile = [{ name: 'SOUL.md', content: '💜' }];
  const rows = [[{ text: '"\\\n🐲' }], [], []];
  rows[0][0].text += 'x'.repeat(900000 - size(turnMemory(profile, rows)));
  assert.equal(size(turnMemory(profile, rows)), 900000);
  rows[0][0].text += 'x';
  const result = turnMemory(profile, rows);
  assert.deepEqual(result.profileFiles, profile);
  assert.equal(result.context[0].content, '[]');
  assert.equal(result.context[3].name, 'memory-selection');
  assert.throws(() => turnMemory(profile, rows, true), /resident_context_too_large/);
  assert.throws(() => turnMemory([{ content: 'x'.repeat(900000) }], rows), /resident_context_too_large/);
});

test('pressure samples across categories without editing or splitting originals', () => {
  const rows = [0,1,2].map(c => Array.from({ length: 30 }, (_, id) => ({ id, text: `${c}🐉`.repeat(3000) })));
  const copy = structuredClone(rows);
  const sample = random => {
    const result = turnMemory([], rows, false, random);
    assert.ok(size(result) <= 900000);
    return result.context.slice(0,3).map(({content}, i) => {
      const picked = JSON.parse(content);
      assert.ok(picked.length && picked.length < 30);
      for (const row of picked) assert.deepEqual(row, copy[i][row.id]);
      return picked.map(row => row.id);
    });
  };
  assert.notDeepEqual(sample(() => 0), sample(() => 0.999));
  assert.deepEqual(rows, copy);
});

test('lookup scopes all categories and detects changed records and borrowed cursors', () => {
  const self = { kind: 'agent', agentId: 'a' };
  const snapshot = { notebook: [{ id: 'n', agentId: 'a', text: '🐉'.repeat(6000) }, { id: 'private', agentId: 'b' }],
    items: [{ id: 'i', holder: self, quantity: 1 }], interactions: [{ id: 'j', participants: [self] }] };
  for (const category of ['inventory','recent-interactions']) {
    assert.equal(lookup(snapshot,'a',{ category }).total, 1);
    assert.equal(lookup(snapshot,'b',{ category }).total, 0);
  }
  const category = 'notebook';
  assert.throws(() => lookup(snapshot,'a',{ category, entryId: 'private' }), /memory_not_found/);
  const first = lookup(snapshot,'a',{ category });
  const next = { category, cursor: first.nextCursor };
  assert.ok(first.jsonPart.isWellFormed());
  assert.deepEqual(JSON.parse(first.jsonPart + lookup(snapshot,'a',next).jsonPart), snapshot.notebook[0]);
  assert.throws(() => lookup(snapshot,'b',next), /stale_memory_cursor/);
  snapshot.notebook[0].text += '!';
  assert.throws(() => lookup(snapshot,'a',next), /stale_memory_cursor/);
});
