import test from 'node:test';
import assert from 'node:assert/strict';
import { MENAGERIE_ROLEPLAY_GUIDANCE } from '../server/roleplay.mjs';
import { MENAGERIE_TOOL_GUIDANCE } from '../server/tools.mjs';

test('shared roleplay preserves same-turn lasting-gift persistence', () => {
  assert.match(MENAGERIE_ROLEPLAY_GUIDANCE, /lasting gift or belonging/);
  assert.match(MENAGERIE_ROLEPLAY_GUIDANCE, /operator explicitly asks to save it in inventory/);
  assert.match(MENAGERIE_ROLEPLAY_GUIDANCE, /same turn/);
  assert.match(MENAGERIE_ROLEPLAY_GUIDANCE, /Ordinary snacks remain conversational by default/);
});

test('resident guidance pairs meaningful gift acceptance with atomic recording without repeat reminders', () => {
  assert.match(MENAGERIE_TOOL_GUIDANCE, /menagerie_exchange receive_operator in the same turn/);
  assert.match(MENAGERIE_TOOL_GUIDANCE, /that goes in your inventory/);
  assert.match(MENAGERIE_TOOL_GUIDANCE, /Do not record the same gift twice/);
  assert.match(MENAGERIE_TOOL_GUIDANCE, /Ordinary food and drink, meals, and tossed snacks are conversational interactions by default/);
});

test('shared guidance establishes accepted gifts without invented prerequisites or resident-specific assumptions', () => {
  for (const text of [MENAGERIE_ROLEPLAY_GUIDANCE, MENAGERIE_TOOL_GUIDANCE]) {
    assert.match(text, /explicit offer or giving followed by the recipient's acceptance/i);
    assert.match(text, /operator approval, physical handover/);
    assert.doesNotMatch(text, /\b(?:Gerald|Kerning|Quoth|shell|tank)\b/i);
  }
  assert.match(MENAGERIE_TOOL_GUIDANCE, /recipient uses menagerie_inventory add.*then record_acquisition/);
  assert.match(MENAGERIE_TOOL_GUIDANCE, /kind:gift and from identifying the actual giver/);
  assert.match(MENAGERIE_TOOL_GUIDANCE, /If add already succeeded, reuse its returned itemId/);
  assert.match(MENAGERIE_TOOL_GUIDANCE, /separate stable operation keys/);
  assert.match(MENAGERIE_TOOL_GUIDANCE, /tracked belonging.*existing itemId/);
  assert.doesNotMatch(MENAGERIE_TOOL_GUIDANCE, /residents give from their holdings/);
});

test('shared guidance assigns one writer for new gifts, tracked transfers do not create new copies', () => {
  assert.match(MENAGERIE_ROLEPLAY_GUIDANCE, /only the recipient records/);
  assert.match(MENAGERIE_ROLEPLAY_GUIDANCE, /giver does not also create it through exchange/);
  assert.match(MENAGERIE_ROLEPLAY_GUIDANCE, /recipient does not add or record the gift again/);
});
