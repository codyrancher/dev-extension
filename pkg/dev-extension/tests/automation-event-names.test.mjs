// The Events dropdown's names (dev-api/automation-event-names.mjs, pages/AgentEdit.vue): the registry is written by
// hand, and workspace.cost-update was nearly left out of it, so dev-api adds every name it has recorded, under the
// source that sent it, and the editor offers dev-api's list rather than a copy of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { automationEventNames } from '../dev-api/automation-event-names.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('the registry in its order, then each recorded name it lacks, under the source that sent it', () => {
  const registry = { github: ['pr.opened', 'pr.merged'], workspace: ['stage.changed'] };
  const names = automationEventNames(registry, [
    { source: 'github', name: 'pr.merged' },
    { source: 'github', name: 'pr.auto-merge-enabled' },
    { source: 'workspace', name: 'workspace.cost-update' },
    { source: 'workspace', name: 'workspace.cost-update' },
    { source: 'kubernetes', name: 'management.cattle.io.cluster.updated' },
    { source: 'github' },
    null,
  ]);

  assert.deepEqual(names, {
    github:     ['pr.opened', 'pr.merged', 'pr.auto-merge-enabled'],
    workspace:  ['stage.changed', 'workspace.cost-update'],
    kubernetes: ['management.cattle.io.cluster.updated'],
  });
  assert.deepEqual(registry.github, ['pr.opened', 'pr.merged'], 'the registry itself is not changed');
});

test('dev-api answers with them, and the editor offers them whatever From says', () => {
  assert.match(read('dev-api/server.mjs'), /names: {3}automationEventNames\(\{ \.\.\.EVENT_NAMES, workspace: \[\.\.\.EVENT_NAMES\.workspace, WORKSPACE_COST_EVENT\] \}, auto\.events\),/);
  assert.match(read('automations.ts'), /export function readEventNames\(\)/);

  const edit = read('pages/AutomationEdit.vue');

  assert.match(edit, /readEventNames\(\)\.then\(\(names\) => \{\n\s+this\.liveNames = names;/);
  assert.match(edit, /knownNames\(\) \{\n\s+return Object\.values\(this\.namesBySource\)\.flat\(\);/, 'every source, not just From\'s');
  assert.match(edit, /:taggable="nameSearch\.includes\('\*'\)"/, 'a typed name is a tag only as a wildcard');
  assert.match(edit, /if \(this\.on\.event && this\.sourceMismatch\) \{/, 'a name From can never see stops the save');
});
