// Multi-user Phase 6 Wave 2+3 tests (Builder B): P6.4 aggregator & client API + P6.6 MembersSheet + P6.7 Shared views.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_NAMESPACE, UI_AGG_DEVAPIS, UI_AGG_PROXY,
} from '../ui-aggregator-api/names.mjs';
import { uiAggDevApiAllowed, uiAggDevApiTarget, uiAggDevApiRefusal } from '../ui-aggregator-api/dev-api-writes.mjs';
import { uiAggStreamReadOnly, uiAggPipeReadOnly } from '../ui-aggregator-api/streams.mjs';
import { personRoute, heldForAdmin } from '../admin-hold.mjs';
import p6w2bSize from './mu-p6-sizes/p6-w2-b.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.join(here, '..');
const readPkg = (rel) => fs.readFileSync(path.join(pkgRoot, rel), 'utf8');

function wsFrame(opcode, payload, masked = true) {
  const data = Buffer.from(payload || '');
  const maskKey = Buffer.from([0x12, 0x34, 0x56, 0x78]);
  const b0 = 0x80 | (opcode & 0x0f);
  const b1 = (masked ? 0x80 : 0) | data.length;
  const out = [Buffer.from([b0, b1])];

  if (masked) {
    out.push(maskKey);
    const body = Buffer.alloc(data.length);

    for (let i = 0; i < data.length; i++) {
      body[i] = data[i] ^ maskKey[i & 3];
    }
    out.push(body);
  } else {
    out.push(data);
  }

  return Buffer.concat(out);
}

test('P6.4 aggregator: dev-api-writes allows POST /members/notify and POST /workspaces/:w/seen and stays under 96 KB budget', () => {
  assert.equal(uiAggDevApiAllowed('POST', '/members/notify'), true);
  assert.equal(uiAggDevApiAllowed('POST', '/workspaces/lte-issue-42/seen'), true);
  assert.equal(uiAggDevApiAllowed('DELETE', '/members/notify'), false);

  const notifyUrl = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }/namespaces/${ UI_AGG_NAMESPACE }/${ UI_AGG_DEVAPIS }/members/${ UI_AGG_PROXY }/notify`;
  const seenUrl = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }/namespaces/${ UI_AGG_NAMESPACE }/${ UI_AGG_DEVAPIS }/workspaces/${ UI_AGG_PROXY }/lte-issue-42/seen`;
  const notifyTarget = uiAggDevApiTarget(notifyUrl);
  const seenTarget = uiAggDevApiTarget(seenUrl);

  assert.deepEqual(notifyTarget, { namespace: UI_AGG_NAMESPACE, path: '/members/notify' });
  assert.deepEqual(seenTarget, { namespace: UI_AGG_NAMESPACE, path: '/workspaces/lte-issue-42/seen' });
  assert.equal(uiAggDevApiRefusal({ method: 'POST', target: notifyTarget, devApi: {} }), null);
  assert.equal(uiAggDevApiRefusal({ method: 'POST', target: seenTarget, devApi: {} }), null);

  const generated = readPkg('ui-aggregator-api.generated.ts');
  const source = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));
  const asSent = Buffer.byteLength(JSON.stringify({ data: { 'server.mjs': source } }));

  assert.ok(asSent < 96_000, `ui-aggregator-api asSent ${ asSent } must stay under 96,000 bytes`);
  assert.ok(p6w2bSize.aggregator > 0, 'size record tracks aggregator delta');
});

test('P6.4 aggregator F26.3: read-only WebSocket stream guard drops client data frames and forwards control frames', () => {
  assert.equal(uiAggStreamReadOnly({ 'x-dev-stream-readonly': '1' }), true);
  assert.equal(uiAggStreamReadOnly({ 'x-stream-readonly': 'true' }), true);
  assert.equal(uiAggStreamReadOnly({}), false);

  const client = new EventEmitter();
  const written = [];
  const up = { write: (chunk) => written.push(Buffer.from(chunk)) };

  const textFrame = wsFrame(0x1, 'rm -rf /');
  const binFrame = wsFrame(0x2, Buffer.from([1, 2, 3]));
  const pingFrame = wsFrame(0x9, 'hi');
  const closeFrame = wsFrame(0x8, '');

  uiAggPipeReadOnly(client, up, textFrame);
  assert.equal(written.length, 0, 'head text data frame is dropped');

  client.emit('data', binFrame);
  assert.equal(written.length, 0, 'binary data frame is dropped');

  // Split ping frame across two chunks to verify buffering.
  client.emit('data', pingFrame.subarray(0, 3));
  client.emit('data', pingFrame.subarray(3));
  assert.equal(written.length, 1, 'ping control frame is forwarded');
  assert.deepEqual(written[0], pingFrame);

  client.emit('data', closeFrame);
  assert.equal(written.length, 2, 'close control frame is forwarded');
  assert.deepEqual(written[1], closeFrame);
});

test('P6.4 client API & admin-hold: Phase 6 member and seen routes are allowed for standard users', () => {
  assert.equal(personRoute('GET', '/members'), true);
  assert.equal(personRoute('GET', '/members/search'), true);
  assert.equal(personRoute('POST', '/members/notify'), true);
  assert.equal(personRoute('POST', '/workspaces/lte-issue-99/seen'), true);

  const base = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }/namespaces/${ UI_AGG_NAMESPACE }/${ UI_AGG_DEVAPIS }`;

  assert.equal(heldForAdmin(`${ base }/members/${ UI_AGG_PROXY }`, 'GET'), false);
  assert.equal(heldForAdmin(`${ base }/members/${ UI_AGG_PROXY }/search?q=bo`, 'GET'), false);
  assert.equal(heldForAdmin(`${ base }/members/${ UI_AGG_PROXY }/notify`, 'POST'), false);
  assert.equal(heldForAdmin(`${ base }/workspaces/${ UI_AGG_PROXY }/lte-issue-99/seen`, 'POST'), false);

  const apiSrc = readPkg('api.ts');

  for (const fn of [
    'listMembers', 'searchMembers', 'notifyMembers', 'markWorkspaceSeen',
    'listSharedWorkspaces', 'createMemberBinding', 'patchMemberBinding', 'deleteMemberBinding',
  ]) {
    assert.ok(apiSrc.includes(`export async function ${ fn }`), `api.ts exports ${ fn }`);
  }
  assert.ok(apiSrc.includes('/v3/principals?action=search'), 'searchMembers tries Rancher principal search first (Q2 (a))');
  assert.ok(apiSrc.includes('/members/search?q='), 'searchMembers falls back to GET /members/search on 403');
  assert.ok(apiSrc.includes('/workspaces?scope=shared'), 'listSharedWorkspaces calls GET /workspaces?scope=shared');
});

test('P6.6 MembersSheet: exact Designer copy for N2.10 stock roles, N2.11 warning, N4.1 dialogs, and InboxPanel bell items', () => {
  const sheet = readPkg('components/MembersSheet.vue');

  assert.ok(sheet.includes('The people who can see your workspaces.'));
  assert.ok(sheet.includes('Members see every workspace you have, now and later, but not your hooks.'));
  assert.ok(sheet.includes('server-search'), 'uses UiCombobox server-search (G3)');
  assert.ok(sheet.includes('can change the code your commands run, and through it act with your GitHub and Rancher access.'), 'N2.11 warning');
  assert.ok(sheet.includes("Rancher's Member role gives"), 'N2.10 member sentence');
  assert.ok(sheet.includes("Rancher's Owner role gives"), 'N2.10 owner sentence');
  assert.ok(sheet.includes("Rancher's Read-only role gives"), 'N2.10 read-only sentence');
  assert.ok(sheet.includes('state="warn"') || sheet.includes(":state=\"isStockRow(m) ? 'warn' : ''\""));
  assert.ok(sheet.includes('Add as collaborator'));
  assert.ok(sheet.includes('Add as viewer'));
  assert.ok(sheet.includes('Remove from your workspaces'));
  assert.ok(sheet.includes('Add back'));
  assert.ok(sheet.includes('Nobody else can see your workspaces yet.'));
  assert.ok(sheet.includes('<UiDialog'), 'uses no-Cancel UiDialog (N4.1)');
  assert.ok(!sheet.includes('<style'), 'no <style> block outside ui/');

  const inbox = readPkg('components/InboxPanel.vue');

  assert.ok(inbox.includes('Open Members'), 'InboxPanel wires stock-role Open Members bell action');
  assert.ok(inbox.includes('open-shared') && inbox.includes('read-transcripts'), 'InboxPanel handles sharing/removal bell actions');
});

test('P6.7 Shared views: WorkspacesPage, WorkspacesWidget, WorkspaceRail N2.12, Viewer Tools D14 (a), and GlobalConversations N2.8', () => {
  const wsPage = readPkg('pages/WorkspacesPage.vue');

  assert.ok(wsPage.includes('Shared with me'));
  assert.ok(wsPage.includes('Your chats'));
  assert.ok(wsPage.includes('markWorkspaceSeen'));
  assert.ok(wsPage.includes('MembersSheet'));
  assert.ok(wsPage.includes(':badge="membersBadge"'), 'Members button uses G2 badge');
  assert.ok(wsPage.includes('pulse: this.hasUnseenShared'), 'Shared with me tab uses G1 pulse');
  assert.ok(wsPage.includes("'s pass") && wsPage.includes("'s review"), 'F18.7 owner-named stage words');

  const widget = readPkg('components/home/widgets/WorkspacesWidget.vue');

  assert.ok(widget.includes('listSharedWorkspaces'), 'My Work WorkspacesWidget loads shared workspaces');
  assert.ok(widget.includes('#context'), 'WorkspacesWidget shows owner context line');

  const rail = readPkg('components/WorkspaceRail.vue');

  assert.ok(
    rail.includes('Your commands here, and the pages you open from this workspace, run code ${ this.ownerFirstName } and other collaborators can change, with your GitHub and Rancher access.'),
    'WorkspaceRail renders exact Designer N2.12 warning copy',
  );
  assert.ok(rail.includes('<UiResultLine'), 'N2.12 uses UiResultLine');
  assert.ok(rail.includes('tone="attention"'), 'N2.12 uses attention tone');
  assert.ok(rail.includes("'s pass") && rail.includes("'s review"), 'WorkspaceRail applies F18.7 owner-named stages');

  const tools = readPkg('components/WorkspaceTools.vue');

  assert.ok(tools.includes("The tools for this workspace."));
  assert.ok(tools.includes("Only the owner and collaborators can open a workspace's pages."));
  assert.ok(tools.includes("Viewers can't open this workspace's tools"));
  assert.ok(tools.includes('Ask ${ this.ownerFirstName } to make you a collaborator if you need to open them.'));
  assert.ok(tools.includes('This workspace is read-only while ${ this.ownerFirstName } has no access.'));
  assert.ok(tools.includes("open === 'tools'") || tools.includes("val === 'tools'"), 'direct ?open=tools opens stacked Tools modal');

  const convs = readPkg('components/GlobalConversations.vue');

  assert.ok(convs.includes('Ended when ${ owner } removed you'), 'N2.8 Divider label: removed');
  assert.ok(convs.includes('Ended when ${ owner } made you a viewer'), 'N2.8 Divider label: downgraded');
  assert.ok(convs.includes('Ended when ${ owner } lost access'), 'N2.8 Divider label: owner-removed');
  assert.ok(convs.includes('<Divider :label="group.label" />'));
});

test('N=59 fixes: UiSplitButton default slots, MembersSheet @select + username, WorkspaceDetail shared resolution, WorkspacesWidget count', () => {
  const wsPage = readPkg('pages/WorkspacesPage.vue');
  const sheet = readPkg('components/MembersSheet.vue');
  const detail = readPkg('pages/WorkspaceDetail.vue');
  const widget = readPkg('components/home/widgets/WorkspacesWidget.vue');
  const widgetsReg = readPkg('home/widgets.ts');

  // Blocker 1: no self-closing <UiSplitButton ... /> (which falls back to '+') in WorkspacesPage.vue or MembersSheet.vue.
  for (const [name, src] of [['WorkspacesPage.vue', wsPage], ['MembersSheet.vue', sheet]]) {
    const selfClosing = src.match(/<UiSplitButton\b[^>]*\/>/g) || [];

    assert.equal(selfClosing.length, 0, `${ name } must not have self-closing <UiSplitButton /> without slot text`);
  }
  assert.ok(wsPage.includes('testid="dev-workspaces-members-btn"'), 'WorkspacesPage Members button passes testid');
  assert.ok(/testid="dev-workspaces-members-btn"[\s\S]*?>\s*Members\s*<\/UiSplitButton>/.test(wsPage), 'WorkspacesPage Members button renders Members in default slot');
  assert.ok(/testid="members-add-button"[\s\S]*?>\s*\{\{\s*addFaceLabel\s*\}\}\s*<\/UiSplitButton>/.test(sheet), 'MembersSheet footer button renders addFaceLabel in default slot');
  assert.ok(/\{\{\s*rowSplitOptions\(m\)\[0\]\.label\s*\}\}\s*<\/UiSplitButton>/.test(sheet), 'MembersSheet row action button renders rowSplitOptions label in default slot');

  // Blocker 2 & Polish 1: MembersSheet @select resolves string value from UiCombobox options and displays m.username || m.login.
  assert.ok(sheet.includes("typeof selected === 'string'"), 'MembersSheet onSelect handles UiCombobox string value payload');
  assert.ok(sheet.includes('this.options.find((o) => o.value === selected)'), 'MembersSheet onSelect looks up full option by value');
  assert.ok(sheet.includes('member.username || member.login'), 'MembersSheet rowMeta/rowDetail uses member.username || member.login');
  assert.ok(sheet.includes('m.username || m.login'), 'MembersSheet row title/filter uses m.username || m.login');

  // Blocker 3 (UI side): WorkspaceDetail resolves shared workspaces before notYours() and preserves shared metadata.
  assert.ok(detail.includes('listSharedWorkspaces'), 'WorkspaceDetail imports and calls listSharedWorkspaces');
  assert.ok(detail.includes('sharedMeta()'), 'WorkspaceDetail checks sharedRecord / workspace / registrarState for shareRole');
  assert.ok(detail.includes('await this.resolveShared()'), 'WorkspaceDetail resolves shared workspace before notYours()');
  assert.ok(detail.includes('!this.isSharedViewer'), 'WorkspaceDetail does not auto-start stopped shared workspaces for viewers');

  // Polish 2: WorkspacesWidget publishes own + shared count to home.counts and widgets.ts reads it.
  assert.ok(widget.includes('home.counts = { ...home.counts, [this.widget.id]:'), 'WorkspacesWidget updates home.counts with own + shared rows');
  assert.ok(widgetsReg.includes('home.counts[widget.id] ??'), 'home/widgets.ts workspaces count uses home.counts[widget.id]');
});

test('N=60 fixes: MembersSheet rowSplitMenu caret + Viewer empty conversation pane and failed-setup Retry', () => {
  const sheet = readPkg('components/MembersSheet.vue');
  const rail = readPkg('components/WorkspaceRail.vue');
  const setupStage = readPkg('components/WorkspaceSetupStage.vue');

  // Defect 1: rowSplitMenu never puts divider: true on the remove item itself (otherwise SplitButton hides the caret).
  const menuMatch = sheet.match(/rowSplitMenu\(member\)\s*\{[\s\S]*?\n\s{4}\},/);

  assert.ok(menuMatch, 'MembersSheet defines rowSplitMenu(member)');
  const menuBody = menuMatch[0];

  assert.ok(
    menuBody.includes("items.push({ id: 'remove', label: 'Remove from your workspaces', danger: true });"),
    'remove item must not set divider: true',
  );
  assert.ok(
    !menuBody.includes("id: 'remove', label: 'Remove from your workspaces', danger: true, divider: true"),
    'remove item must never combine id: remove with divider: true',
  );
  assert.ok(
    menuBody.includes('if (items.length)') && menuBody.includes('items.push({ divider: true });'),
    'divider row is emitted only when a preceding menu item exists (stock-role rows)',
  );

  // Defect 2: Viewer empty conversation pane omits New conversation button and shows owner-named copy.
  assert.ok(
    rail.includes('return `${ this.ownerFirstName } has no conversations here yet.`;'),
    'WorkspaceRail emptyWords returns "<Owner first name> has no conversations here yet." for Viewers',
  );
  assert.ok(
    /<template\s+v-if="closedConversations\.length \|\| !isViewer"\s+#actions\s*>/.test(rail),
    'desktop empty conversation pane omits #actions slot for Viewers with no closed conversations',
  );
  assert.ok(
    /<UiButton\s+v-if="!isViewer"[\s\S]*?data-testid="dev-conversation-new-first"/.test(rail),
    'desktop empty conversation pane omits New conversation button for Viewers',
  );
  assert.ok(
    rail.includes('data-testid="dev-conversation-empty-viewer-phone"'),
    'phone empty conversation view renders owner-named empty copy for Viewers',
  );
  assert.ok(
    rail.includes(":empty=\"isViewer ? '' : (steps.length ? 'Nothing to show for this stage yet.' : 'Nothing to show yet.')\""),
    'WorkspaceLinks suppresses generic "Nothing to show yet." duplication for Viewers',
  );

  // Polish: hide failed-setup Retry button for Viewers.
  assert.ok(
    /<WorkspaceSetupStage[\s\S]*?:read-only="isViewer"/.test(rail),
    'WorkspaceRail passes :read-only="isViewer" to WorkspaceSetupStage',
  );
  assert.ok(
    setupStage.includes('readOnly: { type: Boolean, default: false }') && setupStage.includes('v-if="view.retry && !readOnly"'),
    'WorkspaceSetupStage hides Retry button when readOnly is true',
  );
});
