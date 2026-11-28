// P2's design section 3, carried from P1: a provisioned Rancher's admin password is its own. Each new instance gets one
// made for it, kept in its own Secret rancher-admin, copied and never drawn; an instance made before says it still uses
// a shared default, and "Set a new password" acts only on a press and keeps the old one working on any failure. The
// shared literal is gone from the tree, and P1's guard refuses it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  instancePasswordValues, instancePasswordOf, instancePasswordState, instancePasswordScript, instancePasswordResult,
  instanceSetNewPassword, instancePasswordFailure, INSTANCE_PASSWORD_LINES, INSTANCE_PASSWORD_SECRET, INSTANCE_PASSWORD_LENGTH,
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
  assert.equal(INSTANCE_PASSWORD_LINES.first, 'Sign in as admin. The password is this Rancher\'s own; copy it from the menu.');
  assert.equal(INSTANCE_PASSWORD_LINES.shared, 'This Rancher still uses a shared default password.');
  assert.equal(instancePasswordFailure('example-rancher', 'Rancher answered 403'), 'Dev couldn\'t change the password on example-rancher: Rancher answered 403. Sign in to it and change it there.');
});

/** Run the script with stubbed curl and kubectl: what they were called with, and what it printed. */
function runScript(password, { setCode = '200', loginCode = '201', agent = true, admin = 'user-abc12' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p2-pw-'));
  const bin = path.join(dir, 'bin');

  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(dir, 'agent.yaml'), agent ? 'kind: Token\n    token: agentsecret123\n' : 'kind: Token\n');
  fs.writeFileSync(path.join(bin, 'kubectl'), `#!/bin/sh\necho "$@" >> ${ dir }/kubectl.args\n[ -n "${ admin }" ] && echo ${ admin }\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/sh\necho "$@" >> ${ dir }/curl.args\ncat >> ${ dir }/curl.stdin\ncase "$*" in *setpassword*) printf '${ setCode }' ;; *) printf '${ loginCode }' ;; esac\n`, { mode: 0o755 });
  const script = instancePasswordScript().replace('/bootstrap/agent.yaml', path.join(dir, 'agent.yaml'));
  const out = execFileSync('sh', ['-c', script], { input: `${ password }\n`, env: { ...process.env, PATH: `${ bin }:${ process.env.PATH }` }, encoding: 'utf8' });
  const file = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : '');

  return {
    out, args: file('curl.args') + file('kubectl.args'), stdin: file('curl.stdin'),
  };
}

test('the script sets the password through the instance\'s machine account, proves it signs in, and never puts it in a command', () => {
  const pw = 'Abcdefghjk23456789mnpqrs';
  const run = runScript(pw);

  assert.equal(run.out, 'set=200\nlogin=201\n');
  assert.deepEqual(instancePasswordResult(run.out), { changed: true, signedIn: true, why: '' });
  assert.ok(!run.args.includes(pw), 'the password is in no command line');
  assert.ok(!run.args.includes('agentsecret123'), 'nor is the machine account\'s token');
  assert.ok(!instancePasswordScript().includes(pw));
  assert.match(run.stdin, /header = "Authorization: Bearer dev-agent:agentsecret123"/);
  assert.match(run.stdin, new RegExp(`data = "\\{\\\\"newPassword\\\\":\\\\"${ pw }\\\\"\\}"`));
  assert.match(run.args, /users\/user-abc12\?action=setpassword/);
  assert.match(run.args, /v3-public\/localProviders\/local\?action=login/);
  // A refusal stops before the sign-in, and says what Rancher answered.
  const refused = runScript(pw, { setCode: '403' });

  assert.equal(refused.out, 'set=403\n');
  assert.deepEqual(instancePasswordResult(refused.out), { changed: false, signedIn: false, why: 'Rancher answered 403' });
  assert.equal(instancePasswordResult(runScript(pw, { agent: false }).out).why, 'it has no machine account for Dev to use');
  assert.equal(instancePasswordResult(runScript(pw, { admin: '' }).out).why, 'it has no local admin user');
});

test('"Set a new password" keeps a password only once Rancher took it; any failure before that changes nothing Dev keeps', async() => {
  const kept = [];
  const sent = [];
  const keep = async(pw) => {
    kept.push(pw);
  };
  const ok = await instanceSetNewPassword({
    name: 'example-rancher', randomBytes: crypto.randomBytes, keep, run: async(pw) => { sent.push(pw); return 'set=200\nlogin=201\n'; },
  });

  assert.deepEqual(ok, { ok: true, message: '' });
  assert.equal(kept.length, 1);
  assert.equal(kept[0], sent[0], 'the password kept is the one the instance took');
  for (const [run, why] of [
    [async() => { throw new Error('its Rancher pod could not be reached'); }, 'its Rancher pod could not be reached'],
    [async() => 'set=500\n', 'Rancher answered 500'],
    [async() => 'result=no-agent\n', 'it has no machine account for Dev to use'],
  ]) {
    const before = kept.length;
    const failed = await instanceSetNewPassword({ name: 'example-rancher', randomBytes: crypto.randomBytes, keep, run });

    assert.equal(failed.ok, false);
    assert.equal(failed.message, instancePasswordFailure('example-rancher', why));
    assert.equal(kept.length, before, 'nothing kept: the old password still works');
  }
  // Taken but not kept: said, with the way out, since the machine account needs no old password.
  const notKept = await instanceSetNewPassword({
    name: 'example-rancher', randomBytes: crypto.randomBytes, run: async() => 'set=200\nlogin=201\n', keep: async() => { throw new Error('403'); },
  });

  assert.equal(notKept.ok, false);
  assert.match(notKept.message, /^example-rancher has a new admin password, but Dev couldn't keep it: 403\. Press Set a new password again/);
});

test('the card copies and never draws the password, and sets one only on the press', () => {
  const card = read('components/rancher/RancherAccess.vue');
  const page = read('instance-password.ts');

  assert.doesNotMatch(card, /\{\{[^}]*password[^}]*\}\}/i, 'no password is interpolated into the card');
  assert.equal((card.match(/setNewInstancePassword\(/g) || []).length, 1);
  assert.match(card, /\} else if \(id === 'set'\) \{\n\s+this\.busy = true;\n\s+this\.failure = '';\n\s+const done = await setNewInstancePassword\(/);
  assert.match(card, /mounted\(\) \{[\s\S]*?this\.read\(\);\n\s+\},/);
  assert.match(card, /\{ id: 'copy-password', label: 'Copy the admin password' \}/);
  assert.match(card, /\{ id: 'set', label: 'Set a new password' \}/);
  assert.match(page, /await navigator\.clipboard\.writeText\(password\);/);
  // The new password reaches the pod on stdin, never in the exec URL, which the apiserver logs.
  assert.match(page, /socket\.onopen = \(\) => socket\.send\(`0\$\{ btoa\(`\$\{ stdin \}\\n`\) \}`\);/);
  assert.match(page, /for \(const word of \['sh', '-c', instancePasswordScript\(\)\]\)/);
  // Kept in the Installation's values first, so no later render of the bundle puts the old value back.
  assert.ok(page.indexOf('spec: { values: { adminPassword: password } }') < page.indexOf("method: 'PATCH', headers: { 'Content-Type': 'application/merge-patch+json' }, body: JSON.stringify(body)"));
  assert.match(read('components/DevSidebar.vue'), /<RancherAccess\n\s+v-if="card\.item\.kind === 'instance' && card\.item\.phase === 'ready'"/);
});
