// Settings without Apps and Activity; the install check that looked for a pod that is not there;
// the Automations list without its template and team rows; templates in the new-automation editor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');

test('Settings has no Apps or Activity section, and nothing hides apps any more', () => {
  const settings = source('pages/Settings.vue');

  assert.doesNotMatch(settings, /settings-apps-toggle|<h3>Apps<\/h3>|<h3>Activity<\/h3>|showActivity|dev-settings__log|from '\.\.\/dev-log\.mjs'/);
  for (const file of ['prefs.ts', 'pages/MyWork.vue', 'components/DevSidebar.vue', 'components/CreateWorkspaceModal.vue', 'pages/Settings.vue']) {
    assert.doesNotMatch(source(file), /hiddenApps|shownApps/, file);
  }
});

test('the global terminal account is only asked for where a dev pod serves the page', () => {
  const constants = source('config/constants.ts');
  const api = source('api-bootstrap.ts');
  const rbac = api.slice(api.indexOf('export async function ensureDevRbac('), api.indexOf('\n}\n', api.indexOf('export async function ensureDevRbac(')));

  assert.match(constants, /export const DEV_POD_SERVED = SERVED_FROM\.pod;/);
  assert.match(constants, /\{ namespace: 'barn', service: 'barn-dev-extension', pod: false \}/);
  assert.ok(rbac.indexOf('if (!DEV_POD_SERVED) {') > -1 && rbac.indexOf('if (!DEV_POD_SERVED) {') < rbac.indexOf("ensure('serviceaccounts', DEV_POD_NAMESPACE, GLOBAL_SERVICE_ACCOUNT"), 'before the account in a namespace that may not exist');
  assert.ok(rbac.indexOf("ensure('namespaces', null, DEV_SYSTEM_NAMESPACE") < rbac.indexOf('if (!DEV_POD_SERVED) {'), 'and after everything else, which is always made');
});

test('Automations: no Start from or Team rows; a line in place of the list until a team is set', () => {
  const tab = source('components/automations/AutomationsTab.vue');

  assert.doesNotMatch(tab, /Start from|automation-template|autos__templates/);
  // A line rather than an info banner since the notification work (no info banners).
  assert.match(tab, /<UiText\n\s*v-if="teamUnset"/);
  assert.match(tab, /<UiTable\n\s*v-(?:else-)?if="!teamUnset"/);
  assert.match(tab, /teamUnset\(\) \{\n\s*return Array\.isArray\(this\.status\?\.team\) && !this\.status\.team\.length;/, 'not before dev-api has answered');
});

test('the templates are a Start from choice in the new-automation editor', () => {
  const edit = source('pages/AutomationEdit.vue');

  assert.match(edit, /<LabeledSelect\n\s*v-if="!editing"\n\s*:value="startedFrom"\n\s*label="Start from"/);
  for (const id of ['review-requests', 'review-new-commits', 'address-feedback', 'fix-when-assigned', 'stage-script']) {
    assert.match(edit, new RegExp(`  '${ id }': \\{\\n    label: `), id);
  }
  assert.doesNotMatch(edit, /\$route\.query\?\.template/, 'nothing links with ?template= any more');
});
