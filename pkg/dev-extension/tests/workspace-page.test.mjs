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
  assert.match(page, /v-if="!stopped && !notReady && preview"[\s\S]{0,120}<WorkspacePreview/);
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
  // ── workspace design (2026-11-27) ── the one actions row, drawn only where there are stages.
  assert.match(rail, /v-if="railShown && steps\.length"/);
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
  // Onboarding P4 (design 4.3): the setup stage, whose Retry is the same retry.
  assert.match(rail, /<WorkspaceSetupStage\n\s+v-if="setupBanner && !prOnly"[\s\S]*?@retry="retrySetupNow"/);
  assert.match(rail, /this\.setup = await retrySetup\(this\.workspace\.name\) \|\| this\.setup;/);
});

test('Create Workspace is a dialog over the page, opened from anywhere, not a page of its own', () => {
  const shell = source('pages/DevShell.vue');

  assert.match(shell, /<CreateWorkspaceModal\n\s*v-if="createAsk\.open"\n\s*:key="createAsk\.seq"/);
  assert.equal(fs.existsSync(path.join(root, 'pages', 'CreateWorkspace.vue')), false);
  assert.doesNotMatch(source('routing/index.ts'), /CreateWorkspace|CREATE_ROUTE/);
  assert.doesNotMatch(source('config/constants.ts'), /CREATE_ROUTE|CREATE_PAGE/);
  assert.match(source('pages/Workspaces.vue'), /@click="openCreate"/);
  const modal = source('components/CreateWorkspaceModal.vue');

  assert.match(modal, /<UiModal\n\s*title="Create workspace"/, 'the one modal');
  assert.doesNotMatch(modal, /\$route\.query|\$fetchState/, 'what it starts from comes in as props');
});

test('each nav section\'s heading sits above its scrolling rows, not inside them, with a thin scrollbar', () => {
  const sidebar = source('components/DevSidebar.vue');
  const box = source('ui/layout/Box.vue');
  const workspaces = sidebar.slice(sidebar.indexOf('<RancherPicker />'), sidebar.indexOf('<DevList'));

  // The find box and the heading come before the scroller opens (only the desktop column, `column`, scrolls).
  assert.ok(workspaces.indexOf('placeholder="Find a workspace"') > 0);
  assert.ok(workspaces.indexOf('placeholder="Find a workspace"') < workspaces.indexOf('label="Workspaces"'));
  assert.ok(workspaces.indexOf('label="Workspaces"') < workspaces.indexOf(":scroll=\"column ? 'y' : 'none'\""));
  assert.match(sidebar, /<DevList\n\s*headless/, 'the list draws no heading of its own');
  assert.match(source('components/DevList.vue'), /<NavHead\n\s*v-if="!headless"/);
  const ranchers = sidebar.slice(sidebar.indexOf('data-testid="dev-ranchers"'), sidebar.indexOf('<NavRow'));

  assert.ok(ranchers.indexOf('label="Ranchers"') < ranchers.indexOf(":scroll=\"column ? 'y' : 'none'\""));
  assert.match(box, /&--scroll-y\s*\{[^}]*overflow-y:\s*auto;[^}]*scrollbar-width:\s*thin;/);
});

// ── The Workspaces page (2026-12-05): its own design, not the nav's list drawn wide ──────────────────────────────────

test('the Workspaces page is an inventory of its own: grouped by what needs you, one row per workspace, the nav\'s page mode gone', () => {
  const page = source('pages/WorkspacesPage.vue');
  const sidebar = source('components/DevSidebar.vue');

  assert.doesNotMatch(page, /<DevSidebar/, 'not the nav drawn on a page');
  assert.doesNotMatch(sidebar, /'page'|pageEmpty|this\.chores/, 'the sidebar has no page mode left');
  assert.doesNotMatch(source('components/DevList.vue'), /\bwide\b/, 'nor the list a wide one');
  // Groups in the order of what needs the person, each a table of aligned rows that open on a press.
  assert.match(page, /INVENTORY_GROUPS\n\s+\.map\(\(group\) => \(\{ \.\.\.group, rows: this\.shown\.filter\(\(row\) => row\.group === group\.id\)\.sort\(inventoryOrder\) \}\)\)/);
  assert.match(page, /<UiRowTable\n\s+:columns="columns"\n\s+:head="i === 0 \? head : \[\]"\n\s+:rows="group\.rows"\n\s+:label="group\.label"\n\s+press\n\s+@press="open"/);
  assert.match(page, /return this\.narrow \? \[\] : \['Workspace', 'Stage', 'State', 'Last moved', this\.scope === 'shared' \? 'Your chats' : 'Chats', ''\];/);
  // Stage and the nav's tones, read from the one store; an agent only when it is working or asking.
  assert.match(page, /signal:\s+agent === 'working' \|\| agent === 'input' \?/);
  assert.match(page, /const status = knownStatus\(name\);/);
  // The search is the nav's; the role is a chip, not a heading.
  assert.match(page, /workspaceHits\(row\.workspace, row\.status, this\.search\)/);
  assert.match(page, /<UiChip\n\s+v-for="chip in roleChips"[\s\S]{0,80}toggle/);
  assert.doesNotMatch(page, /<style|style="|class="/);
});

test('a row\'s actions are one split button, Open on its face, the old table\'s and the rail\'s in its caret, asked as there', () => {
  const page = source('pages/WorkspacesPage.vue');

  assert.match(page, /<UiSplitButton\n\s+v-else\n\s+variant="secondary"\n\s+small\n\s+:options="\[\{ id: 'open', label: 'Open' \}\]"/);
  assert.match(page, /:menu="row\.actions"/);
  assert.match(page, /more-sheet[\s\S]{0,700}@more="sheetFor = row\.name"/, 'a phone opens the caret as a sheet');
  assert.match(page, /<UiActionSheet\n\s+v-if="sheetRow"/);
  assert.match(page, /return this\.run\(row, \(\) => setWorkspaceRunning\(row\.name, id === 'start'\)\);/, 'stop and start as the old table did');
  assert.match(page, /await this\.askQuestion\(\{ \.\.\.deleteQuestion\(row\.name\), work: \(\) => deleteWorkspace\(this\.\$store, row\.name\) \}\)/);
  assert.match(page, /const question = working \? stopQuestion\(working, \{ agent: 'working' \}\) : null;/, 'stopping an agent mid-turn asks first, as its tab does');
  assert.match(page, /await restConversation\(id\);/);
  // The rail asks the delete the same question.
  const rail = source('components/WorkspaceRail.vue');

  assert.match(rail, /title: {8}`Delete the workspace \$\{ this\.workspace\.name \}\?`/);
  assert.match(rail, /message: {6}"The PR and the conversations' transcripts stay\.",/);
});

test('every row starts at the same edge: a one-column table\'s cell is first before it is last, so nothing is pushed in', () => {
  // 2026-12-05, the person on a phone: "This nesting for workspaces seems a little odd." The page's one column made its
  // one cell `--last` too, whose end-alignment (meant for a last column's actions) pushed every row shorter than the
  // width in by what it was short: 18 to 34px, measured, on fresh and unfresh rows alike.
  const table = source('ui/base/UiRowTable.vue');
  const css = table.slice(table.indexOf('<style'));
  const narrow = css.slice(css.indexOf('@media (max-width: 760px)'));

  assert.ok(css.indexOf('&--first { justify-content: flex-start; }') > css.indexOf('justify-content: flex-end;'), 'first wins over last, on every width');
  assert.match(narrow, /&--last \{ margin-left: auto; \}\n\n\s+\/\/[^\n]*\n\s+&--first \{\n\s+flex-basis: {2}100%;\n\s+margin-left: 0;/, 'and a phone\'s wrapped row does not push it either');
  // The row's content takes the cell's width, so a phone's Open sits at its end whatever the title's length.
  const page = source('pages/WorkspacesPage.vue');

  assert.match(page, /<Row\n\s+v-if="col === 0"\n\s+gap="3"\n\s+align="baseline"\n\s+fill\n\s+>/);
  // Something new is still said: the Open pulses, and a screen reader hears it, from a box that takes no room.
  assert.match(page, /<UiText\n\s+v-if="row\.fresh"\n\s+sr-only\n\s+>\n\s+Something new you have not seen\./);
  assert.match(page, /:pulse="row\.fresh"/);
  assert.match(source('ui/base/UiText.vue'), /&--sr-only \{\n\s+position: {4}absolute;\n\s+width: {7}1px;\n\s+height: {6}1px;/);
});
