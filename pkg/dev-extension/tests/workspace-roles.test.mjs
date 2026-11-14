// The part you play in a workspace: one rule for the nav's sections and the Create page's Role.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROLES, roleOf } from '../workspace-roles.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');

test('a label names the role; without one the name says it', () => {
  assert.deepEqual(ROLES.map((r) => r.id), ['developer', 'reviewer', 'jira', 'other']);
  assert.equal(roleOf({ name: 'lte-pr-19838' }), 'reviewer');
  assert.equal(roleOf({ name: 'lte-sure-12167' }), 'jira');
  assert.equal(roleOf({ name: 'lte-issue-19351' }), 'developer');
  assert.equal(roleOf({ name: 'lte-e2e-experiment' }), 'other');
  assert.equal(roleOf({ name: 'lte-e2e-experiment', role: 'developer' }), 'developer', 'a picked role wins over the name');
  assert.equal(roleOf({ name: 'lte-pr-9', role: 'other' }), 'other');
  assert.equal(roleOf({ name: 'x', role: 'jira-reproducer' }), 'jira', 'the two old Jira labels');
  assert.equal(roleOf({ name: 'lte-pr-9', role: 'nonsense' }), 'reviewer', 'a label nothing answers to falls back to the name');
});

test('the nav and the Create page share the rule', () => {
  const sidebar = source('components/DevSidebar.vue');

  assert.match(sidebar, /import \{ ROLES, roleOf \} from '\.\.\/workspace-roles\.mjs';/);
  assert.doesNotMatch(sidebar, /^const ROLES = \[|^function roleOf\(/m, 'no second copy');
});

test('Create Workspace has a Role, defaulting to the name\'s, and makes the workspace with it', () => {
  const page = source('components/CreateWorkspaceModal.vue');

  assert.match(page, /chosenRole\(\) \{\n\s*return this\.role \|\| this\.impliedRole;/);
  assert.match(page, /impliedRole\(\) \{\n\s*return roleOf\(\{ name: this\.finalName \}\);/);
  assert.match(page, /label="Role"/);
  assert.match(page, /await createWorkspace\(this\.\$store, name, this\.app, .*, '', this\.chosenRole\);/);
  const api = source('api.ts');
  const create = api.slice(api.indexOf('export async function createWorkspace('), api.indexOf('\n}\n', api.indexOf('export async function createWorkspace(')));

  assert.match(create, /title = '', role = ''\)/);
  assert.match(create, /role: role \|\| undefined/, 'to dev-api, which stamps dev.rancher.io/role on the Installation');
});
