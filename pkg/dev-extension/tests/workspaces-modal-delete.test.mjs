// Deleting a workspace from the dialog it was opened in (My Work, the sidebar) closes the dialog: the person is back
// where they were. From the workspace's own page, which is gone with it, they go to the Workspaces page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deleteQuestion } from '../workspace-inventory.mjs';
import { questionCheckingHolds } from '../workspace-holds.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const rail = read('components/WorkspaceRail.vue');

function remover(deleted) {
  const at = rail.indexOf('\n    async remove() {\n');
  const body = rail.slice(at + 5, rail.indexOf('\n    },\n', at) + 6);
  const names = { deleteQuestion, questionCheckingHolds, workspaceHolds: async() => null, DEV_PRODUCT: 'dev', BLANK_CLUSTER: '_', WORKSPACES_ROUTE: 'workspaces' };

  return new Function('deleteWorkspace', ...Object.keys(names), `return ({ ${ body } }).remove;`)(async(store, name) => deleted.push(name), ...Object.values(names));
}
const page = (embedded, answer = true) => {
  const said = [];
  const asked = [];

  return {
    said, asked, embedded, title: 'Menu stays open', workspace: { name: 'w' }, $store: {}, askQuestion: async(question) => { asked.push(question.title); return answer; }, $emit: (what) => said.push(what), $router: { push: (to) => said.push(to.name) },
  };
};

test('in a dialog the host is told and closes; on its own page the person goes to the Workspaces page', async() => {
  const deleted = [];
  const remove = remover(deleted);
  const dialog = page(true);
  const own = page(false);
  const kept = page(true, false);

  await remove.call(dialog);
  await remove.call(own);
  await remove.call(kept);
  assert.deepEqual(dialog.said, ['deleted']);
  assert.deepEqual(own.said, ['workspaces']);
  assert.deepEqual(kept.said, [], 'not when they said no');
  assert.deepEqual(deleted, ['w', 'w']);
  assert.deepEqual(kept.asked, ['Delete the workspace “Menu stays open”?'], 'by what its page calls it');
});

test('the page hands it on, and the dialog closes on it', () => {
  assert.match(read('pages/WorkspaceDetail.vue'), /@deleted="\$emit\('deleted'\)"/);
  assert.match(read('components/WorkspaceModal.vue'), /embedded\n\s+@deleted="close\('deleted'\)"/);
});
