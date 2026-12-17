import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { mountSettings } from '../ui/settings.js';

test('resident deletion binds to saved identity, keeps draft on cancel/error, refreshes on success', async () => {
  const dom = new JSDOM('<main></main>');
  globalThis.document = dom.window.document;
  const resident = { agentId: 'fixture-moss', name: 'Moss' };
  let confirms = false, fails = true, removed = false, attempts = 0;
  const root = document.querySelector('main');
  const cleanup = mountSettings({
    section: 'details', selectedAgentId: resident.agentId,
    primary: {replaceChildren: (...nodes) => root.replaceChildren(...nodes), clear: () => root.replaceChildren()},
    navigate: fn => fn(), setDraft() {},
    confirm: async options => {
      assert.equal(options.title, 'Delete Moss?');
      assert.match(options.message, /fixture-moss/);
      assert.match(options.message, /Their own chats, portrait, schedules and personal records are permanently deleted/);
      assert.match(options.message, /Other residents’ records and shared history stay/);
      return confirms;
    },
    api: async (path, {method}) => {
      if (method === 'DELETE') {
        attempts++;
        assert.equal(path, '/residents/fixture-moss');
        if (fails) throw Error('Fixture removal temporarily unavailable.');
        removed = true;
      }
      return {ok:true, resident, residents:removed ? [] : [resident], models:[], agents:[], referenceImage:null};
    },
  });
  try {
    await settle();
    const field = document.querySelector('[aria-label="Displayed name"]');
    field.value = 'Unsaved';
    field.dispatchEvent(new dom.window.Event('input', { bubbles:true }));
    const remove = [...document.querySelectorAll('button')].find(b => b.textContent === 'Delete resident');
    remove.click(); await settle();
    assert.equal(attempts, 0);
    confirms = true;
    remove.click(); await settle();
    assert.match(root.textContent, /Fixture removal temporarily unavailable/);
    assert.equal(document.querySelector('.menagerie-resident-choice[aria-pressed=true]').dataset.residentId, resident.agentId);
    assert.equal(field.value, 'Unsaved');
    fails = false;
    remove.click(); await settle();
    assert.equal(attempts, 2);
    assert.equal(document.querySelector('.menagerie-resident-choice'), null);
    assert.match(root.textContent, /Moss deleted/);
    assert.equal(remove.isConnected, false);
  } finally { cleanup(); dom.window.close(); delete globalThis.document; }
});
