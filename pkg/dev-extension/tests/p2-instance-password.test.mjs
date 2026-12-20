// P2's design section 3, carried from P1: a provisioned Rancher's admin password is its own. Each new instance gets one
// made for it, kept in its own Secret rancher-admin, copied and never drawn. The shared literal is gone from the tree,
// and P1's guard refuses it. Nothing sets a new password on an instance (the person, 2026-11-30): no shared-password
// warning and no "Set a new password" on the card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  instancePasswordValues, instancePasswordOf, instancePasswordState, INSTANCE_PASSWORD_FIRST, INSTANCE_PASSWORD_SECRET, INSTANCE_PASSWORD_LENGTH,
} from '../instance-password.mjs';
import { scanText, compileIdentifiers, loadDigests } from './personal-data-guard.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const b64 = (s) => Buffer.from(s).toString('base64');

// The shared literal, assembled here so this file is not itself a hit of the guard it tests.
const SHARED = ['rancher', 'ha', 'change' + 'me'].join('-');

test('each new instance is made with a password of its own: 24 characters from the CSPRNG, different every time', () => {
  const one = instancePasswordValues({ agentToken: 'x' }, crypto.randomBytes);
  const two = instancePasswordValues({ agentToken: 'x' }, crypto.randomBytes);

  assert.equal(one.adminPassword.length, INSTANCE_PASSWORD_LENGTH);
  assert.equal(INSTANCE_PASSWORD_LENGTH, 24);
  assert.match(one.adminPassword, /^[A-Za-z0-9]{24}$/);
  assert.notEqual(one.adminPassword, two.adminPassword);
  assert.equal(one.agentToken, 'x');
  // ranchers.ts makes every instance through it.
  assert.match(read('ranchers.ts'), /const values: Record<string, string> = instancePasswordValues\(\{\n\s+\.\.\.RANCHER_INSTANCE_VALUES,/);
  assert.match(read('ranchers.ts'), /\}, newInstanceRandomBytes\);/);
});

test('the App has no literal password: an empty default, both Secrets rendered from the instance\'s own value, quoted', () => {
  const app = read('apps-rancher.ts');

  assert.ok(!app.includes(SHARED), 'the shared literal is gone');
  assert.match(app, /\n\s+adminPassword: "",\n/);
  assert.match(app, /bootstrapPassword: "\\\$\{adminPassword\}"/);
  assert.match(app, /name: rancher-admin\n\s+namespace: cattle-system[\s\S]*?password: "\\\$\{adminPassword\}"/);
});

test('P1\'s guard refuses the shared literal anywhere, and the tree has none', () => {
  const compiled = compileIdentifiers(loadDigests());
  const hits = scanText(`values:\n  adminPassword: "${ SHARED }"\n`, { compiled });

  assert.deepEqual(hits.map((h) => h.rule), ['shared default password']);
  for (const file of ['apps-rancher.ts', 'ranchers.ts', 'lte.ts', 'instance-password.mjs', 'instance-password.ts']) {
    assert.deepEqual(scanText(read(file), { compiled }).filter((h) => h.rule === 'shared default password'), [], file);
  }
});

test('where an instance stands: unknown until its cluster answers, own with a password, shared with none (made before)', () => {
  assert.equal(instancePasswordState(undefined), 'unknown');
  assert.equal(instancePasswordState(null), 'shared');
  assert.equal(instancePasswordState({ data: { password: '' } }), 'shared');
  assert.equal(instancePasswordState({ data: { password: b64('abc') } }), 'own');
  assert.equal(instancePasswordOf({ data: { password: b64('s3cretS3cret') } }), 's3cretS3cret');
  assert.equal(INSTANCE_PASSWORD_SECRET, 'rancher-admin');
  assert.equal(INSTANCE_PASSWORD_FIRST, 'Sign in as admin with the password from the menu.');
});

test('the card copies and never draws the password, and nothing sets one: no shared-password warning, no Set a new password', () => {
  const card = read('components/rancher/RancherAccess.vue');
  const page = read('instance-password.ts');
  const rules = read('instance-password.mjs');

  assert.doesNotMatch(card, /\{\{[^}]*password[^}]*\}\}/i, 'no password is interpolated into the card');
  assert.match(card, /mounted\(\) \{[\s\S]*?this\.read\(\);\n\s+\},/);
  assert.match(card, /\{ id: 'copy-password', label: 'Copy the admin password' \}/);
  assert.match(card, /return \{ id: 'open', label: 'Open Rancher' \};/, 'the face is always Open Rancher');
  assert.match(page, /await navigator\.clipboard\.writeText\(password\);/);
  for (const [name, text] of [['card', card], ['page', page], ['rules', rules]]) {
    assert.doesNotMatch(text, /setNewInstancePassword|instanceSetNewPassword|instancePasswordScript|keepInstancePassword|shared default password|'set'/, `${ name }: no Set a new password`);
  }
  assert.doesNotMatch(page, /method:/, 'the page side only reads');
  assert.match(read('components/DevSidebar.vue'), /<RancherAccess\n\s+v-if="row\.rancher\.kind === 'instance' && row\.rancher\.phase === 'ready'"/);
});
