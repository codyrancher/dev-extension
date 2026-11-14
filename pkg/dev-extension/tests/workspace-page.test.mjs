// One workspace page: the rail for every workspace, staged or not; a preview's panel for a preview.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const source = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('every workspace opens on the rail; a preview on its Preview panel; there are no tabs', () => {
  const page = source('pages/WorkspaceDetail.vue');

  assert.match(page, /<WorkspaceRail\n\s*v-if="!stopped && !notReady && !preview"/, 'Other workspaces too, not only ones named for an issue, a PR or a bug');
  assert.match(page, /<WorkspacePreview\n\s*v-if="!stopped && !notReady && preview"/);
  assert.doesNotMatch(page, /<Tabbed|<Tab\b|WorkspaceConversations|onTabChanged|railable|showRail/);
  assert.doesNotMatch(source('config/constants.ts'), /WORKSPACE_TABS|DEFAULT_WORKSPACE_TAB/);
  assert.doesNotMatch(source('recent.ts'), /lastTab|rememberTab/);
});

test('the components only the tabs used are gone', () => {
  for (const gone of ['WorkspaceConversations.vue', 'ConversationHeader.vue', 'DevTerminal.vue']) {
    assert.equal(fs.existsSync(path.join(root, 'components', gone)), false, gone);
  }
});

test('a workspace with no stages draws the rail without the stepper and the Actions row', () => {
  const rail = source('components/WorkspaceRail.vue');

  assert.match(rail, /<template v-if="status">/, 'the body is not gated on there being stages');
  assert.match(rail, /<StageSteps\n\s*v-if="steps\.length"/);
  assert.match(rail, /v-if="action && steps\.length"\n\s*class="workspace-rail__action"/);
  assert.match(rail, /if \(!this\.status \|\| \(!this\.shown && this\.steps\.length\)\) \{/, 'its column is read all the same');
  assert.doesNotMatch(rail, /This workspace is not named for an issue or a PR, so it has no stages\./);
  // What it holds: the change on its branch, its pull request if it has one, and its artifacts.
  const evidence = source('workspace-rail.ts');
  const other = evidence.slice(evidence.indexOf("  } else {\n    /*\n     * A workspace with no stages"));

  assert.match(other, /branchSection\(\);\n\s*prSection\(\);\n\s*artifactsSection\(\);/);
});

test('the setup banner, with Retry now, is on the rail - so on every workspace', () => {
  const rail = source('components/WorkspaceRail.vue');

  assert.match(rail, /data-testid="dev-setup-banner"/);
  assert.match(rail, /@click="retrySetupNow"/);
  assert.match(rail, /this\.setup = await retrySetup\(this\.workspace\.name\) \|\| this\.setup;/);
});

test('Create Workspace is a dialog over the page, opened from anywhere, not a page of its own', () => {
  const shell = source('pages/DevShell.vue');

  assert.match(shell, /<CreateWorkspaceModal\n\s*v-if="createAsk\.open"\n\s*:key="createAsk\.seq"/);
  assert.equal(fs.existsSync(path.join(root, 'pages', 'CreateWorkspace.vue')), false);
  assert.doesNotMatch(source('routing/index.ts'), /CreateWorkspace|CREATE_ROUTE/);
  assert.doesNotMatch(source('config/constants.ts'), /CREATE_ROUTE|CREATE_PAGE/);
  assert.match(source('components/DevSidebar.vue'), /create-label="New workspace"\n\s*@create="openCreateWorkspace\(\)"/, 'the nav\'s +');
  assert.match(source('pages/Workspaces.vue'), /@click="openCreate"/);
  const modal = source('components/CreateWorkspaceModal.vue');

  assert.match(modal, /<DevModal\n\s*title="Create workspace"/, 'the one modal');
  assert.doesNotMatch(modal, /\$route\.query|\$fetchState/, 'what it starts from comes in as props');
});

test('each nav section\'s heading sits above its scrolling rows, not inside them, with a thin scrollbar', () => {
  const sidebar = source('components/DevSidebar.vue');
  const block = (name) => sidebar.slice(sidebar.indexOf(`    &__${ name } {`), sidebar.indexOf('\n    }\n', sidebar.indexOf(`    &__${ name } {`)));
  const workspaces = sidebar.slice(sidebar.indexOf('<div class="dev-sidebar__workspaces">'), sidebar.indexOf('<DevList'));

  // The find box and the heading come before the scroller opens.
  assert.ok(workspaces.indexOf('class="dev-sidebar__find"') < workspaces.indexOf('label="Workspaces"'));
  assert.ok(workspaces.indexOf('label="Workspaces"') < workspaces.indexOf('class="dev-sidebar__scroll"'));
  assert.match(sidebar, /<DevList\n\s*class="dev-sidebar__app"\n\s*headless/, 'the list draws no heading of its own');
  assert.match(source('components/DevList.vue'), /<NavHead\n\s*v-if="!headless"/);
  const ranchers = sidebar.slice(sidebar.indexOf('class="dev-sidebar__ranchers"'), sidebar.indexOf('<NavRow'));

  assert.ok(ranchers.indexOf('dev-sidebar__ranchers-head') < ranchers.indexOf('class="dev-sidebar__ranchers-list"'));
  for (const name of ['scroll', 'ranchers-list']) {
    assert.match(block(name), /overflow-y: auto;/, name);
    assert.match(block(name), /@include thin-scroll;/, name);
  }
  for (const name of ['find', 'ranchers-head']) {
    assert.doesNotMatch(block(name), /position:\s+sticky/, `${ name } is outside the scroller, not pinned inside it`);
  }
});
