import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('parent visit skill uses the existing public Burrow-Skills delivery source', async () => {
  const manifest = JSON.parse(await readFile(new URL('../burrow.mod.json', import.meta.url), 'utf8'));
  assert.deepEqual(manifest.managedSkills, [{
    id: 'burrow-menagerie',
    repository: 'https://github.com/GoblinKing-Burrow/Burrow-Skills.git',
    path: 'burrow-menagerie',
  }]);
  const skill = await readFile(new URL('../skills/burrow-menagerie/SKILL.md', import.meta.url), 'utf8');
  assert.match(skill, /Menagerie usage reference/);
  assert.match(skill, /ordinary-agent access/);
});


test('local skill remains a usage manual rather than visit workflow instructions', async () => {
  const skill = await readFile(new URL('../skills/burrow-menagerie/SKILL.md', import.meta.url), 'utf8');
  assert.match(skill, /menagerie_visit_log/);
  assert.match(skill, /visit guidance supplies the pre-visit read and post-contact recap behavior/);
  assert.match(skill, /Saved assigned agents can target their resident/);
  assert.match(skill, /same stable operation key/);
  assert.doesNotMatch(skill, /Before visiting|After actual contact|Bring something into the moment|Write quietly/);
});
