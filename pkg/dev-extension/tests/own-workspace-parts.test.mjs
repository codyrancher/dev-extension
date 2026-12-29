// The parts a member's own workspace page stands on (V74), each by itself; own-workspace-page.test.mjs opens the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { heldForAdmin } from '../admin-hold.mjs';
import { startView } from '../workspace-start-view.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
/** A fresh admin-hold.mjs, its state its own. */
const hold = (tag) => import(`${ pathToFileURL(path.join(PKG, 'admin-hold.mjs')).href }?parts-${ tag }`);
const local = (at) => `https://rancher.example.test/k8s/clusters/local${ at }`;

test('a workspace\'s pods and services are not held for administrators; its namespace, its Deployment and Workbench\'s own are', () => {
  for (const at of ['/v1/pods/dev-lte-issue-101', '/v1/services/dev-lte-issue-101/dev-lte-issue-101', '/v1/pods/dev-agentsmith', '/v1/pods/dev-systems']) {
    assert.equal(heldForAdmin(local(at)), false, at);
  }
  for (const at of [
    '/v1/pods/dev-system', '/v1/pods/dev-agents/agent', '/v1/services/dev-system/dev-api', '/v1/namespaces/dev-lte-issue-101', '/v1/apps.deployments/dev-lte-issue-101', '/v1/secrets/dev-lte-issue-101', '/v1/configmaps/dev-lte-issue-101', '/v1/appsplus.io.appinstances/lte-issue-101',
  ]) {
    assert.equal(heldForAdmin(local(at)), true, at);
  }
});

test('whether the person is an administrator is waited for, and unknown once the wait ran out', async() => {
  const answered = await hold('answered');
  const asked = answered.adminAnswer();

  answered.takeAdminAnswer(false);
  assert.equal(await asked, false);
  assert.equal(await answered.adminAnswer(), false, 'and is known from then on');
  const lapsed = await hold('lapsed');

  lapsed.adminHold.waitMs = 5;
  // The wait's own timer holds nothing open, so something here does.
  const [answer] = await Promise.all([lapsed.adminAnswer(), new Promise((resolve) => setTimeout(resolve, 30))]);

  assert.equal(answer, null);
  assert.equal(await lapsed.adminAnswer(), null);
});

/** One top-level function of a file, over these names. */
function functionOf(file, name, given) {
  const source = read(file);
  const at = source.search(new RegExp(`\\n(?:export )?async function ${ name }\\(`)) + 1;
  const body = stripTypeScriptTypes(source.slice(at, source.indexOf('\n}\n', at) + 2)).replace(/^export /, '');

  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(given), `${ body }\nreturn ${ name };`)(...Object.values(given));
}

test('a stage\'s refresh that was refused is not dev-api not answering; one with no answer is', async() => {
  for (const [status, failed] of [[403, false], [502, true], [undefined, true]]) {
    const statusDoc = { failed: false };
    const refresh = functionOf('workspace-status.ts', 'serverRefresh', {
      devApi: () => Promise.reject(Object.assign(new Error('no'), { status })), statusDoc, serverTaken: { take: () => false }, persist: () => {},
    });

    await refresh('lte-issue-101');
    assert.equal(statusDoc.failed, failed, String(status));
  }
});

/** The page's `notListed`, for a workspace the list was read without, whose setup dev-api answers with. */
async function notListed(setup, over = {}) {
  const page = read('pages/WorkspaceDetail.vue');
  const at = page.indexOf('\n    async notListed(over) {\n') + 5;
  // eslint-disable-next-line no-new-func
  const method = new Function('readSetup', 'setupActive', 'workspaceFromSetup', `return ({ ${ page.slice(at, page.indexOf('\n    },\n', at) + 6) } }).notListed;`)(
    async() => setup, (it) => it?.state === 'working', (it) => ({ name: it.name, state: 'starting' }),
  );
  const it = {
    wsName: 'lte-issue-101', setup: null, isSharedWorkspace: false, listedAs: '{"name":"lte-issue-101"}', restarting: true, polled: false, ...over,
  };

  it.pollWhileStarting = () => {
    it.polled = true;
  };
  await method.call(it, () => false);

  return it;
}

test('one the list was read without: starting while its setup runs, looked for again, and taken from the same row when it is back', async() => {
  const made = await notListed({ name: 'lte-issue-101', state: 'working' });

  assert.deepEqual([made.workspace, made.restarting, made.polled], [{ name: 'lte-issue-101', state: 'starting' }, false, true]);
  const gone = await notListed(null);

  assert.deepEqual([gone.workspace, gone.restarting], [null, false]);
  // The page reads again when a push's row is not this.
  assert.equal(gone.listedAs, 'null');
  assert.match(read('pages/WorkspaceDetail.vue'), /const row = JSON\.stringify\(listed\);[\s\S]{0,120}if \(row !== this\.listedAs\) \{\n\s+this\.listedAs = row;\n\s+this\.refresh\(\);/);
  assert.equal((await notListed({ name: 'lte-issue-101', state: 'working' }, { isSharedWorkspace: true })).workspace, null, 'one that is not shared with them any more has no setup of theirs');
});

test('a command that Rancher refuses reads as not yet for a person, and as the connection that failed for an administrator', () => {
  const tools = read('workspace-tools.ts');
  const at = tools.indexOf('\nfunction notYet(') + 1;
  const adminHold = { admin: false };
  // eslint-disable-next-line no-new-func
  const podError = new Function('adminHold', `${ stripTypeScriptTypes(tools.slice(at, tools.indexOf('\n}\n', tools.indexOf('\nfunction podError(')) + 2)) }\nreturn podError;`)(adminHold);
  const failed = new Error('the connection to the pod failed');

  assert.equal(podError(failed).notYet, true);
  assert.equal(podError(new Error('timed out')).notYet, undefined);
  adminHold.admin = true;
  assert.equal(podError(failed), failed);
});

const paused = (over) => startView({ kind: 'stopped', name: 'lte-issue-101', title: 'Fix the list', ...over }, Date.now());

test('a paused workspace someone may only look at: no button, and who can start it', () => {
  assert.ok(paused().action);
  const alex = paused({ viewOnly: true, owner: 'Alex' });

  assert.equal(alex.action, null);
  assert.match(JSON.stringify(alex), /Alex or a collaborator can start it\./);
  assert.match(JSON.stringify(paused({ viewOnly: true, owner: 'Alex', ownerRemoved: true })), /It can't be started while Alex has no access to Workbench\./);
});

/** The rail's actions for the row of decisions, for somebody it is shared with as `role`. */
function decisions(role, admin) {
  const rail = read('components/WorkspaceRail.vue');
  const at = rail.indexOf('\n    actionsFor(kind) {\n') + 5;
  // eslint-disable-next-line no-new-func
  const actionsFor = new Function('adminHold', `return ({ ${ rail.slice(at, rail.indexOf('\n    },\n', at) + 6) } }).actionsFor;`)({ admin });

  return actionsFor.call({
    isOwner: role === 'owner', agentSide: () => false, action: { primary: { run: 'merge' }, tools: [{ run: 'markReady' }, { run: 'remove' }] },
  }, 'call').map((a) => a.run);
}

test('Delete the workspace is its owner\'s and an administrator\'s: dev-api refuses anybody else', () => {
  assert.deepEqual(decisions('owner', false), ['markReady', 'remove', 'merge']);
  assert.deepEqual(decisions('collaborator', false), ['markReady', 'merge']);
  assert.deepEqual(decisions('collaborator', true), ['markReady', 'remove', 'merge']);
});
