// Multi-user Phase 5 Wave 2 (Builder B): aggregator routes & reason passthrough, P5.11 project-adopt Finish &
// Go-back copy, P5.10 AccessGate, Settings -> People & sheets, Workspaces Mine/All + admin-with-reason, S32,
// Setup/Remove copy, and absence of unshipped Hooks / Phase 6 Shared surfaces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { uiAggDevApiAllowed, uiAggDevApiWrite } from '../ui-aggregator-api/dev-api-writes.mjs';
import {
  FINISH_UPDATE_PROJECT_LABEL, FINISH_UPDATE_PROJECT_STATES, FINISH_UPDATE_PREVIEW_VARIANTS,
  finishUpdateFormFrom, finishUpdateUndoSteps, finishUpdateOwnSteps, finishUpdateSheet,
  finishUpdateVersion, finishUpdatePreview, finishUpdateCountsDiffer,
} from '../finish-update.mjs';
import { goBackAccessLine } from '../go-back-agents.mjs';
import { gateView } from '../gate-view.mjs';
import { installCreates } from '../install-objects.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.join(here, '..');
const read = (rel) => fs.readFileSync(path.join(pkg, rel), 'utf8');

test('aggregator allows Phase 5 /access and /people write routes and passes x-dev-admin-reason under 96,000 bytes', () => {
  // /access write routes
  assert.equal(uiAggDevApiAllowed('POST', '/access/users'), true);
  assert.equal(uiAggDevApiAllowed('DELETE', '/access/users/u-alex'), true);
  assert.equal(uiAggDevApiAllowed('POST', '/access/groups'), true);
  assert.equal(uiAggDevApiAllowed('DELETE', '/access/groups/eng-ui'), true);
  assert.equal(uiAggDevApiAllowed('PATCH', '/access/users'), false);
  assert.equal(uiAggDevApiAllowed('DELETE', '/access/users'), false);

  // /people write routes
  assert.equal(uiAggDevApiAllowed('POST', '/people'), true);
  assert.equal(uiAggDevApiAllowed('DELETE', '/people/u-alex'), true);
  assert.equal(uiAggDevApiAllowed('POST', '/people/u-alex/restore'), true);
  assert.equal(uiAggDevApiAllowed('POST', '/people/u-alex/stop-agent'), true);
  assert.equal(uiAggDevApiAllowed('DELETE', '/people/u-alex/data'), true);
  assert.equal(uiAggDevApiAllowed('DELETE', '/people/u-alex/old-copies/secrets'), true);
  assert.equal(uiAggDevApiAllowed('PUT', '/people/group'), true);
  assert.equal(uiAggDevApiAllowed('DELETE', '/people/group'), true);

  // x-dev-admin-reason passthrough through uiAggDevApiWrite -> devApi.write
  let seen = null;
  const mockDevApi = {
    write(identity, opts) {
      seen = { identity, opts };

      return { status: 200, type: 'application/json', text: '{}' };
    },
  };
  const ans = uiAggDevApiWrite({
    method:   'POST',
    target:   { namespace: 'dev-system', path: '/workspaces/lte-1/running' },
    reason:   'Node is low on memory.',
    identity: { user: { username: 'u-dana' } },
    devApi:   mockDevApi,
  });

  assert.equal(ans.status, 200);
  assert.equal(seen.opts.reason, 'Node is low on memory.');

  // Bundle size stays strictly under 96,000 bytes
  const generated = read('ui-aggregator-api.generated.ts');
  const source = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));
  const asSent = JSON.stringify({ 'server.mjs': source, version: '0.0.0' }).length;

  assert.ok(asSent < 96_000, `ui-aggregator-api asSent=${ asSent } must stay under 96000`);
});

test('P5.11 project-adopt Finish form, copy, counts and Go-back non-admin access line match design spec', () => {
  const migs = [
    { name: 'person-adopt', phase: 2, applied: true },
    { name: 'browser-adopt', phase: 4, applied: true },
    { name: 'project-adopt', phase: 5, applied: false },
  ];

  assert.equal(finishUpdateFormFrom(migs), 'project');
  assert.deepEqual(finishUpdateOwnSteps(migs, 'project'), ['project-adopt']);
  assert.deepEqual(finishUpdateUndoSteps(migs), ['project-adopt']);
  assert.equal(FINISH_UPDATE_PROJECT_LABEL, 'Move existing workspaces into their person\'s Rancher project');
  assert.ok(FINISH_UPDATE_PROJECT_STATES.includes('planned'));
  assert.ok(Object.prototype.hasOwnProperty.call(FINISH_UPDATE_PREVIEW_VARIANTS, 'project-planned-for'));

  // About line for viewer=A, viewer=D, unread
  const verA = finishUpdateVersion('project', '0.3.921', { person: { userId: 'u-alex', name: 'Alex Chen' }, mine: true });
  const verD = finishUpdateVersion('project', '0.3.921', { person: { userId: 'u-alex', name: 'Alex Chen' }, mine: false });
  const verU = finishUpdateVersion('project', '0.3.921', { person: null, mine: false });

  assert.equal(verA.text, 'One more step moves your workspaces into your own Rancher project.');
  assert.equal(verD.text, 'One more step moves Alex Chen\'s workspaces into their own Rancher project.');
  assert.equal(verU.text, 'One more step moves Workbench\'s first workspaces into their owner\'s own Rancher project.');
  assert.equal(verA.fix, 'Until then Workbench works as it does now.');
  assert.equal(verA.bell, 'Workbench 0.3.921 needs one more step to finish its update.');

  // Sheet planned copy for A, D, unread, plus changed and done
  const sheetA = finishUpdateSheet(finishUpdatePreview('project-planned'));
  const sheetD = finishUpdateSheet(finishUpdatePreview('project-planned-for'));
  const sheetU = finishUpdateSheet({ ...finishUpdatePreview('project-planned'), choice: { adopt: null, candidates: [], picked: '', hint: '', others: 0 }, me: '' });

  assert.equal(sheetA.title, 'Finish the update');
  assert.equal(sheetA.blocks[0].text, 'This step moves your workspaces into your own Rancher project.');
  assert.equal(sheetD.blocks[0].text, 'This step moves Alex Chen\'s workspaces into their own Rancher project.');
  assert.equal(sheetU.blocks[0].text, 'This step moves Workbench\'s first workspaces into their owner\'s own Rancher project.');
  assert.equal(sheetA.blocks[1].text, 'From now on each person\'s workspaces live in their own Rancher project. Running workspaces restart once; open conversations keep running, and your files stay where they are.');

  const sheetChanged = finishUpdateSheet(finishUpdatePreview('project-changed'));

  assert.equal(sheetChanged.blocks[2].text, 'Something changed while this was open. Workbench checked again.');

  const sheetDone = finishUpdateSheet(finishUpdatePreview('project-done'));

  assert.equal(sheetDone.blocks[0].text, 'The update is finished.');
  assert.equal(sheetDone.blocks[0].fix, 'Everything is where it was.');

  // Count words for projectedWorkspaces
  assert.deepEqual(
    finishUpdateCountsDiffer({ counts: { projectedWorkspaces: 3 } }, { counts: { projectedWorkspaces: 2 } }),
    { kind: 'projectedWorkspaces', before: 3, after: 2 },
  );

  // Go-back non-admin access line
  assert.equal(goBackAccessLine({ target: '0.3.920', people: [{ name: 'Dana', admin: true }], phase5Version: '0.3.921' }), null);
  assert.equal(goBackAccessLine({ target: '0.3.921', people: [{ name: 'Alex Chen', admin: false }], phase5Version: '0.3.921' }), null);

  const one = goBackAccessLine({ target: '0.3.920', people: [{ name: 'Alex Chen', admin: false }], phase5Version: '0.3.921' });

  assert.equal(one.state, 'warn');
  assert.equal(one.text, 'Alex Chen loses access to Workbench until it is updated again.');
  assert.equal(one.fix, 'Their agent and browser stop, and everything they have is kept.');

  const five = goBackAccessLine({
    target:        '0.3.920',
    phase5Version: '0.3.921',
    people:        ['Alex Chen', 'Bo Park', 'Cam Ruiz', 'Eli Tan', 'Fay Wu'].map((name) => ({ name, admin: false })),
  });

  assert.equal(five.text, 'Alex Chen, Bo Park, Cam Ruiz and 2 others lose access to Workbench until it is updated again.');
  assert.equal(five.fix, 'Their agents and browsers stop, and everything they have is kept.');
});

test('AccessGate, gateView, and DevShell implement design.md §6.5 without Phase 3 drawerOnly stand-in', () => {
  assert.equal(gateView({ noAccess: true }), 'no-access');
  assert.equal(gateView({ drawerOnly: true }), '');
  assert.equal(gateView({ preview: 'access-removed' }), 'access-removed');

  const gateSrc = read('components/AccessGate.vue');

  assert.match(gateSrc, /You don\\'t have access to Workbench yet/);
  assert.match(gateSrc, /Your access to Workbench was removed/);
  assert.match(gateSrc, /Copy a note for your administrator/);
  assert.match(gateSrc, /checkAccess/);
  assert.match(gateSrc, /30_000/);
  assert.doesNotMatch(gateSrc, /<style\b/);

  const shellSrc = read('pages/DevShell.vue');

  assert.match(shellSrc, /<AccessGate/);
  assert.doesNotMatch(shellSrc, /dev-drawer-only/);
});

test('Settings -> People, PersonSheet, GiveAccessSheet, GroupAccessSheet follow design spec and omit Hooks', () => {
  const settingsSrc = read('pages/Settings.vue');
  const peopleSrc = read('components/settings/PeopleSection.vue');
  const personSrc = read('components/settings/PersonSheet.vue');
  const giveSrc = read('components/settings/GiveAccessSheet.vue');
  const groupSrc = read('components/settings/GroupAccessSheet.vue');

  // Wired in Settings under "For everyone on this Rancher" for admins only
  assert.match(settingsSrc, /<PeopleSection v-if="isAdmin" \/>/);

  // PeopleSection: phoneActions="foot", no Hooks column, reason dialogs with inputLabel="Why"
  assert.match(peopleSrc, /phone-actions="foot"/);
  assert.match(peopleSrc, /Give access/);
  assert.match(peopleSrc, /Give a group access/);
  assert.match(peopleSrc, /No longer have access/);
  assert.match(peopleSrc, /inputLabel:\s*'Why'/);
  assert.doesNotMatch(peopleSrc, /'Hooks'/);
  assert.doesNotMatch(peopleSrc, /<style\b/);

  // PersonSheet: M5 Old copies disclosure, no Hooks section, omits Remove for admin/group-only
  assert.match(personSrc, /Old copies/);
  assert.match(personSrc, /!this\.isAdmin && !this\.isGroupOnly/);
  assert.doesNotMatch(personSrc, /HOOKS|Turn off…|Turn back on/);
  assert.doesNotMatch(personSrc, /<style\b/);

  // GiveAccessSheet & GroupAccessSheet: UiCombobox with server-search, 250ms debounce, loading, empty
  for (const src of [giveSrc, groupSrc]) {
    assert.match(src, /<UiCombobox/);
    assert.match(src, /server-search/);
    assert.match(src, /:debounce-ms="250"/);
    assert.match(src, /:loading="searching"/);
    assert.match(src, /:empty="emptyText"/);
    assert.doesNotMatch(src, /<style\b/);
  }
  assert.match(giveSrc, /Give access to Workbench/);
  assert.match(groupSrc, /Give a group access/);
});

test('Workspaces Mine/All, admin-with-reason, S32, Setup consent & Remove table match spec and omit Phase 6 Shared/Members', () => {
  const wsSrc = read('pages/WorkspacesPage.vue');

  assert.match(wsSrc, /<UiTabBar/);
  assert.match(wsSrc, /v-if="isAdmin"/);
  assert.match(wsSrc, /aria-label="Whose workspaces"/);
  assert.match(wsSrc, /label:\s*'Mine'/);
  assert.match(wsSrc, /label:\s*'All'/);
  assert.match(wsSrc, /no longer has access/);
  assert.match(wsSrc, /Stop the workspace…/);
  assert.match(wsSrc, /Start the workspace…/);
  assert.match(wsSrc, /Delete the workspace…/);
  assert.match(wsSrc, /inputLabel:\s*'Why'/);
  // Phase 6 surfaces strictly absent in Phase 5
  assert.doesNotMatch(wsSrc, /Shared with me/);
  assert.doesNotMatch(wsSrc, /Members/);

  // S32 as D: WorkspaceTools hides Open when adminView is true
  const toolsSrc = read('components/WorkspaceTools.vue');

  assert.match(toolsSrc, /adminView:/);
  assert.match(toolsSrc, /!adminView && opened\.tool\.href/);

  // Setup consent card (F2.2)
  const agentItem = installCreates().find((i) => i.id === 'agent');

  assert.equal(agentItem.title, 'An agent pod for each person, while they use it');
  assert.match(agentItem.text, /Workbench: <their name>/);
  assert.ok(agentItem.objects.some((o) => o.kind === 'Namespace' && o.name === 'dev-u-<each person>'));

  // RemoveDevSheet per-person table (F2.3)
  const removeSrc = read('components/setup/RemoveDevSheet.vue');

  assert.match(removeSrc, /UiRowTable/);
  assert.match(removeSrc, /remove-dev-per-person/);
  assert.match(removeSrc, /Removes Workbench for/);
});
