// Every workspace stage offers Delete the workspace in its menu (the person, 2026-12-07: "Workspaces always need a
// delete action"), last, and never as the face before the work is done.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { withDelete, applicableAction } from '../action-applies.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const DELETE = { label: 'Delete the workspace', run: 'remove' };

test('a stage menu gets Delete the workspace last, once', () => {
  const findings = { headline: 'Findings', primary: { label: 'Ask for changes', run: 'requestChanges' }, tools: [{ label: 'Ship it', run: 'openApprove' }] };

  assert.deepEqual(withDelete(findings).tools, [{ label: 'Ship it', run: 'openApprove' }, DELETE]);
  assert.equal(withDelete(findings).primary.run, 'requestChanges', 'the face is untouched');
  assert.deepEqual(withDelete({ headline: 'Merged', primary: null, tools: [DELETE] }).tools, [DELETE], 'never twice');
  assert.deepEqual(withDelete({ headline: 'x', primary: DELETE }).tools, undefined, 'not again when it is the face');
  assert.deepEqual(withDelete({ headline: 'Waiting', primary: null }).tools, [DELETE], 'a stage with no menu gets one');
  assert.equal(withDelete(null), null);
});

test('it is added after applicableAction, so it is never promoted to the face', () => {
  // Nothing applies: the face is promoted from the tools, which Delete is not yet among.
  const action = applicableAction({ headline: 'Review', primary: { label: 'Merge', run: 'merge' }, tools: [] }, { canMerge: false });

  assert.notEqual(withDelete(action).primary?.run, 'remove');
  const rail = read('components/WorkspaceRail.vue');

  assert.match(rail, /return withDelete\(applicableAction\(stageAction\(/);
  assert.match(rail, /return withDelete\(\{\n\s+headline: waiting\n\s+\? 'A triage step has something for you'/, 'a Jira workspace too, at every step');
  assert.doesNotMatch(rail, /bugPosition === 'bug-done' \? \[\{ label: 'Delete the workspace'/);
});
