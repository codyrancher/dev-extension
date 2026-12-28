// Regression tests for:
// 1. dev-api secretOwnerOf(req) resolving an agent pod's owner via personOf(req) so POST /workspaces works from dev-agents/agent and dev-u-<id>/agent.
// 2. My Work Next up actions (review-response, conflicts, thin, and custom prompts on issue/Jira/advisory cards) creating a workspace when one does not exist.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { faceRuleOf, nextUpRowActions } from '../next-up.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('dev-api secretOwnerOf falls back to personOf(req) for agent pods and stays empty for unproven callers', async() => {
  const src = read('dev-api/server.mjs');
  const start = src.indexOf('async function secretOwnerOf(req)');
  const end = src.indexOf('\n}\n', start) + 2;
  const fnSrc = src.slice(start, end);

  assert.match(fnSrc, /ownerOfCaller\(req\)/);
  assert.match(fnSrc, /personOf\(req\)/);

  const make = (deps) => new Function(...Object.keys(deps), `${ fnSrc }\nreturn secretOwnerOf;`)(...Object.values(deps));

  // Browser page (req.devCaller): uses secretOwnerForPerson as before.
  const pageFn = make({
    secretStores:         { get: async() => ({ items: [{ name: 's1' }] }) },
    secretOwnerForPerson: () => 'local---user-page',
    ownerOfCaller:        async() => '',
    personOf:             async() => ({ owner: 'local---user-agent' }),
  });

  assert.equal(await pageFn({ devCaller: { username: 'u-page' } }), 'local---user-page');

  // Workspace pod: uses ownerOfCaller without needing personOf.
  let personCalled = false;
  const wsFn = make({
    secretStores:         { get: async() => null },
    secretOwnerForPerson: () => '',
    ownerOfCaller:        async() => 'local---user-ws',
    personOf:             async() => {
      personCalled = true;

      return { owner: 'local---user-other' };
    },
  });

  assert.equal(await wsFn({}), 'local---user-ws');
  assert.equal(personCalled, false);

  // Global/per-person agent pod (ownerOfCaller is ''): resolves owner via personOf(req).
  const agentFn = make({
    secretStores:         { get: async() => null },
    secretOwnerForPerson: () => '',
    ownerOfCaller:        async() => '',
    personOf:             async() => ({ owner: 'local---user-agent' }),
  });

  assert.equal(await agentFn({}), 'local---user-agent');

  // Unproven / service caller: returns '' so POST /workspaces still refuses with 409.
  const nobodyFn = make({
    secretStores:         { get: async() => null },
    secretOwnerForPerson: () => '',
    ownerOfCaller:        async() => '',
    personOf:             async() => null,
  });

  assert.equal(await nobodyFn({}), '');
});

test('My Work Next up actions (review-response, conflicts, thin) start and create a workspace when none exists', () => {
  const cases = [
    ['review-response', 'review-again', 'See the new commits', 'See the new commits'],
    ['conflicts', 'resolve-conflicts', 'Resolve conflicts', 'See the conflicts'],
    ['thin', 'describe', 'Describe it', 'See the description'],
  ];

  for (const [task, expectedId, startLabel, wsLabel] of cases) {
    const bare = {
      task, key: `k-${ task }`, repo: 'rancher/dashboard', number: 20073, url: 'https://github.com/rancher/dashboard/pull/20073', subject: 'rancher/dashboard#20073', data: {},
    };
    const withoutWs = nextUpRowActions(bare).primary;

    assert.equal(faceRuleOf(bare), 'start', `${ task } without workspace starts`);
    assert.equal(withoutWs.rule, 'start', `${ task } primary rule`);
    assert.equal(withoutWs.id, expectedId, `${ task } primary id`);
    assert.equal(withoutWs.label, startLabel, `${ task } start label`);
    assert.equal(withoutWs.starts, true, `${ task } marks starts`);

    const withWs = nextUpRowActions({ ...bare, workspace: 'lte-pr-20073' }).primary;

    assert.equal(faceRuleOf({ ...bare, workspace: 'lte-pr-20073' }), 'workspace', `${ task } with workspace opens it`);
    assert.equal(withWs.label, wsLabel, `${ task } workspace label`);
  }
});

test('home/next-up-run.ts creates workspaces for review-again and for issue/Jira/advisory prompt actions', () => {
  const src = read('home/next-up-run.ts');

  // review-again creates workspace via startSkill -> workspaceFor and runs review-new-commits.
  assert.match(src, /case 'review-again':\n\s+return await startSkill\(item, 'Review the new commits'/);
  // workspaceFor handles issue, Jira bug, and advisory cards in addition to PRs: each is a plan (workspacePlanOf, which
  // Open workspace makes the same one from), made by makeWorkspace.
  assert.match(src, /async function workspaceFor\(item: Json\): Promise<string> \{[\s\S]{0,120}return \(await makeWorkspace\(item, await workspacePlanOf\(item\)\)\)\.name;/);
  assert.match(src, /name: `issue-\$\{ item\.number \}`/);
  assert.match(src, /name: jiraWorkspaceName\(key\)/);
  assert.match(src, /name: alertWorkspaceName\(group\)/);
});

test('AgentPanel omits global conversation tabs and New conversation button on mobile (narrow)', () => {
  const panel = read('components/AgentPanel.vue');

  assert.match(panel, /<Box v-if="agentOwn && !narrow && !refused">\s*<SplitButton\s+label="New conversation"/);
  assert.match(panel, /<template v-if="!narrow">\s*<Tab\s+v-for="\(session, i\) in orderedSessions"/);
});

test('DevShell pulses the mobile nav menu toggle instead of the title when Live has changes', () => {
  const shell = read('pages/DevShell.vue');

  assert.match(shell, /:pulse="brandPulse && !drawer"[\s\S]{0,160}data-testid="dev-drawer-toggle"/);
  assert.match(shell, /:pulse="!narrow && brandPulse"[\s\S]{0,120}data-testid="dev-menu-toggle"/);
  assert.match(shell, /drawer\(open\) \{\n\s+this\.drawerMoved\(open\);\n\s+this\.menuShown\(open\);/);
});

test('Live tour renders inline on the same line as the Live switch with clear Make/Play affordance and status note', () => {
  const sw = read('ui/base/UiSwitch.vue');
  const live = read('components/LiveMenu.vue');
  const tour = read('components/LiveTourRow.vue');
  const shell = read('pages/DevShell.vue');
  const gc = read('components/GlobalConversations.vue');

  assert.match(sw, /<slot name="action" \/>/);
  assert.match(sw, /margin-left:\s+auto;/);
  assert.match(live, /<slot name="tour" \/>/);
  assert.match(live, /tourNote && tourNote\.text/);
  assert.match(tour, /inline:\s*\{ type: Boolean, default: false \}/);
  assert.match(tour, /'Play tour' : 'Make tour'/);
  assert.match(shell, /<LiveTourRow\n\s+inline/);
  assert.match(gc, /hide-close\n\s+title="Conversations"/);
});
