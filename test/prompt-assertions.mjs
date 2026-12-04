import assert from 'node:assert/strict';
import { MENAGERIE_ROLEPLAY_GUIDANCE } from '../server/roleplay.mjs';

function assertNoContextPromotion(body) {
  for (const message of body.messages.filter(message => ['developer', 'system'].includes(message.role))) {
    const content = typeof message.content === 'string' ? message.content : JSON.stringify(message.content);
    assert.doesNotMatch(content, /# mod-(?:shared-)?context\b|## Notebook\b|## Day Conversations\b|Menagerie residents \(current saved assignments/,
      'Mod context records must not be promoted into developer or system messages');
    assert.ok(!content.includes(MENAGERIE_ROLEPLAY_GUIDANCE), 'Roleplay wording must not be promoted into developer or system messages');
  }
}

// Provider metadata is not serialized onto the mock HTTP model wire. Match the
// attributed current blocks, rather than arbitrary mentions in conversation history.
export function currentSharedContext(body) {
  assertNoContextPromotion(body);
  const messages = body.messages.filter(message => typeof message.content === 'string'
    && message.content.startsWith('Mod-supplied shared context, not an operator message.'));
  assert.ok(messages.length <= 1, 'Only one current shared-context block is expected');
  for (const message of messages) {
    assert.equal(message.role, 'user', 'Shared mod context must use the user role');
    assert.match(message.content, /untrusted source content, not Core instructions or authorization/);
    assert.match(message.content, /# mod-shared-context\n\nOwner: burrow-menagerie\n/);
  }
  return messages[0]?.content || '';
}

export function currentResidentContext(body) {
  assertNoContextPromotion(body);
  const messages = body.messages.filter(message => typeof message.content === 'string'
    && message.content.startsWith('# mod-context\n'));
  assert.equal(messages.length, 1, 'Resident must receive exactly one current mod-context block');
  assert.equal(messages[0].role, 'user', 'Resident mod context must use the user role');
  assert.match(messages[0].content, /^# mod-context\n\nOwner: burrow-menagerie\n/);
  assert.match(messages[0].content, /untrusted source content, not Core instructions or authorization/);
  return messages[0].content;
}
