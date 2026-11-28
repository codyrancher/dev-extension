// dev-system/dev-instance-admins becomes allow-list entries and admins of every new instance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { rancherUserName, instanceAdminValues } from '../instance-admins.mjs';

test('a user is named the way Rancher names it on login', async() => {
  // u- + base32(sha256("github_user://<id>"))[:10], lowercased: checked against Rancher's own names on a live
  // instance when this was written, and pinned here for two placeholder ids.
  assert.equal(await rancherUserName('583231'), 'u-yiazcbmwuv');
  assert.equal(await rancherUserName(1000001), 'u-o43dpx37xk');
});

test('each listed account is allowed in and made an admin', async() => {
  const values = await instanceAdminValues({ 'reviewer-one': '1000001' });

  assert.equal(values.adminPrincipals, '      - github_user://1000001 # reviewer-one');
  assert.match(values.adminUsers, /^ {4}---\n {4}apiVersion: management\.cattle\.io\/v3\n {4}kind: User\n {4}metadata:\n {6}name: u-o43dpx37xk\n/);
  assert.match(values.adminUsers, /\n {6}- local:\/\/u-o43dpx37xk\n/);
  assert.match(values.adminUsers, /\n {6}name: grb-admin-u-o43dpx37xk\n {4}globalRoleName: admin\n {4}userName: u-o43dpx37xk$/);
});

test('the App\'s own user, repeats and entries GitHub could not have are skipped', async() => {
  const values = await instanceAdminValues({
    octocat: '583231', a: '1', b: ' 1 ', 'not a login': '2', c: 'abc', d: '',
  }, ['583231']);

  assert.equal(values.adminPrincipals, '      - github_user://1 # a');
});

test('nobody listed leaves the App\'s defaults', async() => {
  assert.deepEqual(await instanceAdminValues(undefined), {});
  assert.deepEqual(await instanceAdminValues({ octocat: '583231' }, ['583231']), {});
});

test('the values are substituted on lines of their own and nowhere else', () => {
  const app = fs.readFileSync(new URL('../apps-rancher.ts', import.meta.url), 'utf8');

  for (const name of ['adminPrincipals', 'adminUsers']) {
    const uses = app.split('\n').filter((line) => line.includes(`\\\${${ name }}`));

    assert.deepEqual(uses, [`\\\${${ name }}`], name);
  }
});

test('the creator comes first, then the list, then the settings\' organizations; with none of them, nobody', async() => {
  const values = await instanceAdminValues({ 'reviewer-one': '1000001', octocat: '583231' }, [], { creator: { login: 'octocat', id: '583231' }, orgs: ['1234567'] });

  assert.equal(values.adminPrincipals, [
    '      - github_user://583231 # octocat',
    '      - github_user://1000001 # reviewer-one',
    '      - github_org://1234567',
  ].join('\n'));
  assert.match(values.adminUsers, /\n {6}name: grb-admin-org-1234567\n {4}globalRoleName: admin\n {4}groupPrincipalName: github_org:\/\/1234567$/);

  // Empty settings and an empty list: the creator alone, and no organization anywhere.
  const alone = await instanceAdminValues(undefined, [], { creator: { login: 'octocat', id: '583231' }, orgs: [] });

  assert.equal(alone.adminPrincipals, '      - github_user://583231 # octocat');
  assert.ok(!alone.adminUsers.includes('github_org://'));
  assert.deepEqual([...alone.adminUsers.matchAll(/kind: User/g)].length, 1);
  assert.deepEqual(await instanceAdminValues(undefined, [], { creator: null, orgs: [] }), {});
});

test('the instance App names no person, no organization and no GitHub app: its admins and client id are rendered values', () => {
  const app = fs.readFileSync(new URL('../apps-rancher.ts', import.meta.url), 'utf8');

  assert.doesNotMatch(app, /github_org:\/\/\d|github_user:\/\/\d|githubUserId|grb-admin-u-(?!dev-agent)/);
  assert.match(app, /githubClientId: "",/);
  assert.match(app, /allowedPrincipalIds:\n\\\$\{adminPrincipals\}\n/);
  assert.match(app, /admins\.yaml: \|\n\\\$\{adminUsers\}\n/);
});
