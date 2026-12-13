// Multi-user Phase 5 Wave 2 (Builder B): aggregator routes & reason passthrough, P5.11 project-adopt Finish &
// Go-back copy, P5.10 AccessGate, Settings -> People & sheets, Workspaces Mine/All + admin-with-reason, S32,
// Setup/Remove copy, and absence of unshipped Hooks / Phase 6 Shared surfaces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { uiAggDevApiAllowed, uiAggDevApiWrite } from '../ui-aggregator-api/dev-api-writes.mjs';
import { uiAggReadTarget, uiAggRead } from '../ui-aggregator-api/workspace-reads.mjs';
import { meRecordKeeps } from '../me-record.mjs';
import { admissionConfigS28Policy, admissionConfigS29Policy } from '../dev-api/admission-config.mjs';
import {
  FINISH_UPDATE_PROJECT_LABEL, FINISH_UPDATE_PROJECT_STATES, FINISH_UPDATE_PREVIEW_VARIANTS,
  finishUpdateFormFrom, finishUpdateUndoSteps, finishUpdateOwnSteps, finishUpdateSheet,
  finishUpdateVersion, finishUpdatePreview, finishUpdateCountsDiffer,
} from '../finish-update.mjs';
import { goBackAccessLine } from '../go-back-agents.mjs';
import { gateView } from '../gate-view.mjs';
import { installCreates } from '../install-objects.mjs';
import {
  WORKBENCH_USER, WORKBENCH_OWNER_ROLE, WORKBENCH_COLLABORATOR_ROLE, WORKBENCH_VIEWER_ROLE,
  WORKBENCH_ROLES_POLICY, WORKBENCH_NAMESPACES_POLICY, WORKBENCH_ADMISSION_CM, UI_AGG_AGGREGATE_LABEL,
  workbenchAccessObjects,
} from '../ui-aggregator-install.mjs';
import { variantFile, load, K } from './livedev-installers.mjs';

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

test('N=54 Blocker 1: ensureUiAggregatorApi wires P5.1 access objects (workbench-user, RoleTemplates, S28/S29 policies, workbench-admission)', async() => {
  const api = read('api.ts');
  const fn = api.slice(api.indexOf('export async function ensureUiAggregatorApi('), api.indexOf('\n}\n', api.indexOf('export async function ensureUiAggregatorApi(')));

  assert.match(fn, /objects\.installAccess\(\)/, 'ensureUiAggregatorApi invokes installAccess()');
  assert.match(fn, /access\.workbenchUserRole/);
  assert.match(fn, /access\.admissionConfigMap/);
  assert.match(fn, /access\.roleTemplates/);
  assert.match(fn, /access\.admissionPolicies/);

  // Run ensureUiAggregatorApi for real over the fake Steve cluster and verify all 4 kinds + admission ConfigMap are created.
  const file = variantFile('p5-w2-b-access', { api, ensure: read('ensure.ts'), apps: read('apps.ts') });
  const { state } = await load(file, {}, { run: 'p5-w2-b-fresh' });

  const userRole = state.get(`${ K }/v1/rbac.authorization.k8s.io.clusterroles/${ WORKBENCH_USER }`);

  assert.ok(userRole, 'ClusterRole/workbench-user created');
  assert.deepEqual(
    Object.keys(userRole.metadata?.labels || {}).filter((k) => UI_AGG_AGGREGATE_LABEL.test(k)),
    [],
    'workbench-user carries zero aggregate-to-* labels',
  );

  const admissionCm = state.get(`${ K }/v1/configmaps/dev-system/${ WORKBENCH_ADMISSION_CM }`);

  assert.ok(admissionCm, 'ConfigMap/dev-system/workbench-admission created');
  assert.equal(admissionCm.data.projects, '{}');
  assert.equal(admissionCm.data.admins, '[]');

  for (const name of [WORKBENCH_VIEWER_ROLE, WORKBENCH_COLLABORATOR_ROLE, WORKBENCH_OWNER_ROLE]) {
    const tpl = state.get(`${ K }/apis/management.cattle.io/v3/roletemplates/${ name }`);

    assert.ok(tpl, `RoleTemplate/${ name } created via raw k8s API`);
    assert.equal(state.has(`${ K }/v1/management.cattle.io.roletemplates/${ name }`), false, `RoleTemplate/${ name } not posted to Steve /v1`);
    assert.deepEqual(tpl.roleTemplateNames, [], `${ name } inherits no stock RoleTemplates`);
  }

  // Updating an existing RoleTemplate with differing rules uses PUT on the raw k8s path with resourceVersion preserved.
  const stalePath = `${ K }/apis/management.cattle.io/v3/roletemplates/${ WORKBENCH_VIEWER_ROLE }`;
  const existingWorld = {
    [stalePath]: {
      apiVersion:        'management.cattle.io/v3',
      kind:              'RoleTemplate',
      metadata:          { name: WORKBENCH_VIEWER_ROLE, resourceVersion: '42', labels: { 'dev.rancher.io/version': '0.0.1' } },
      displayName:       'Old viewer',
      description:       'stale',
      context:           'project',
      roleTemplateNames: [],
      rules:             [],
    },
  };
  const updated = await load(file, existingWorld, { run: 'p5-w2-b-update-rt' });
  const putWrite = updated.T.writes.find((w) => w.startsWith(`PUT ${ stalePath } `));

  assert.ok(putWrite, 'RoleTemplate updated via PUT on raw k8s API');
  assert.match(putWrite, /"resourceVersion":"42"/, 'PUT carries live resourceVersion');
  assert.equal(updated.state.get(stalePath).displayName, 'Workbench viewer');

  for (const name of [WORKBENCH_ROLES_POLICY, WORKBENCH_NAMESPACES_POLICY]) {
    const policy = state.get(`${ K }/v1/admissionregistration.k8s.io.validatingadmissionpolicies/${ name }`);
    const binding = state.get(`${ K }/v1/admissionregistration.k8s.io.validatingadmissionpolicybindings/${ name }`);

    assert.ok(policy, `ValidatingAdmissionPolicy/${ name } created`);
    assert.ok(binding, `ValidatingAdmissionPolicyBinding/${ name } created`);
    assert.equal(binding.spec.paramRef.name, WORKBENCH_ADMISSION_CM);
  }
});

test('N=54 Blocker 2: dev-api ClusterRole includes Phase 5 RBAC rules and ensureRules updates existing roles when rules differ', () => {
  const api = read('api.ts');
  const ensure = api.slice(api.indexOf('export async function ensureWorkspaceApi('));
  const role = ensure.slice(
    ensure.indexOf("await ensureApiRules('rbac.authorization.k8s.io.clusterroles', API_NAME, {"),
    ensure.indexOf("await ensureApi('rbac.authorization.k8s.io.clusterrolebindings', null, API_NAME, {"),
  );
  const rulesText = role.slice(role.indexOf('rules:') + 'rules:'.length, role.lastIndexOf('],') + 1);
  // eslint-disable-next-line no-new-func
  const rules = new Function('API_NAME', `return ${ rulesText };`)('dev-api');
  const has = (group, resource, verbs, resourceNames) => rules.some((r) => r.apiGroups.includes(group) &&
    r.resources.includes(resource) &&
    verbs.every((v) => r.verbs.includes(v)) &&
    (!resourceNames || resourceNames.every((n) => (r.resourceNames || []).includes(n))));

  assert.ok(has('management.cattle.io', 'projects', ['get', 'list', 'create', 'update', 'patch', 'delete', 'manage-namespaces', 'updatepsa']), 'projects CRUD + manage-namespaces + updatepsa');
  assert.ok(has('management.cattle.io', 'projectroletemplatebindings', ['get', 'list', 'create', 'update', 'patch', 'delete']), 'PRTBs CRUD');
  assert.ok(has('management.cattle.io', 'users', ['get', 'list']), 'users get/list');
  assert.ok(has('management.cattle.io', 'groups', ['get', 'list']), 'groups get/list');
  assert.ok(has('management.cattle.io', 'globalrolebindings', ['get', 'list']), 'globalrolebindings get/list');
  assert.ok(has('rbac.authorization.k8s.io', 'clusterrolebindings', ['get', 'list', 'create', 'update', 'patch', 'delete']), 'clusterrolebindings CRUD');
  assert.ok(has('rbac.authorization.k8s.io', 'clusterroles', ['get', 'list']), 'clusterroles get/list');
  assert.ok(has('rbac.authorization.k8s.io', 'clusterroles', ['bind'], ['workbench-user']), 'clusterroles bind scoped to workbench-user');
  assert.ok(has('', 'persistentvolumes', ['get', 'list', 'create', 'update', 'patch', 'delete']), 'PVs CRUD');
  assert.ok(has('', 'persistentvolumeclaims', ['get', 'list', 'create', 'update', 'patch', 'delete']), 'PVCs CRUD');
  assert.ok(has('admissionregistration.k8s.io', 'validatingadmissionpolicies', ['get', 'list']), 'VAPs get/list');
  assert.ok(has('admissionregistration.k8s.io', 'validatingadmissionpolicybindings', ['get', 'list']), 'VAPBindings get/list');

  // ensureRules updates an existing ClusterRole via PUT when rules differ (Phase 4 -> Phase 5 upgrade).
  const ensureRulesFn = api.slice(api.indexOf('async function ensureRules('), api.indexOf('\n}\n', api.indexOf('async function ensureRules(')));

  assert.match(ensureRulesFn, /JSON\.stringify\(existing\.rules\) !== JSON\.stringify\(body\.rules\)/);
  assert.match(ensureRulesFn, /method: 'PUT'/);
});

test('N=54 Polish 1: DevWorkspace type and WorkspacesPage prefer ownerDisplayName in All group headers and admin-with-reason dialog', () => {
  const api = read('api.ts');
  const iface = api.slice(api.indexOf('export interface DevWorkspace {'), api.indexOf('\n}\n', api.indexOf('export interface DevWorkspace {')));

  assert.match(iface, /owner\?:\s*string;/);
  assert.match(iface, /ownerDisplayName\?:\s*string;/);

  const wsSrc = read('pages/WorkspacesPage.vue');

  assert.match(wsSrc, /const displayOwner = String\(row\.workspace\.ownerDisplayName \|\| row\.ownerName \|\| row\.workspace\.owner \|\| 'Unknown'\)\.trim\(\)/);
  assert.match(wsSrc, /const ownerName = String\(workspace\.ownerDisplayName \|\| workspace\.ownerName \|\| workspace\.owner \|\| 'Unknown'\)\.trim\(\)/);
  assert.match(wsSrc, /const owner = String\(row\.workspace\?\.ownerDisplayName \|\| row\.ownerName \|\| row\.workspace\?\.owner \|\| 'this person'\)\.trim\(\)/);
});

test('N=56 Blocker 1: S28/S29 policies match admission-config.mjs CEL and ensureUiAggregatorApi updates stale policies on same-version load', async() => {
  const { workbenchRolesPolicy, workbenchNamespacesPolicy } = workbenchAccessObjects({ namespace: 'dev-system' });
  const aS28 = admissionConfigS28Policy({ namespace: 'dev-system' }).policy;
  const aS29 = admissionConfigS29Policy({ namespace: 'dev-system' }).policy;

  assert.deepEqual(workbenchRolesPolicy.spec.variables, aS28.spec.variables, 'S28 CEL variables match admission-config.mjs');
  assert.deepEqual(workbenchRolesPolicy.spec.validations, aS28.spec.validations, 'S28 CEL validations match admission-config.mjs');
  assert.deepEqual(workbenchNamespacesPolicy.spec.variables, aS29.spec.variables, 'S29 CEL variables match admission-config.mjs');
  assert.equal(workbenchNamespacesPolicy.spec.validations[0].expression, aS29.spec.validations[0].expression, 'S29 CEL expression matches admission-config.mjs');

  // Even when APIService is already stamped with OUR_VERSION, stale S28 policy is updated via PUT.
  const api = read('api.ts');
  const file = variantFile('p5-w2-b-s28-update', { api, ensure: read('ensure.ts'), apps: read('apps.ts') });
  const s28Path = `${ K }/v1/admissionregistration.k8s.io.validatingadmissionpolicies/${ WORKBENCH_ROLES_POLICY }`;
  const apiSvcPath = `${ K }/v1/apiregistration.k8s.io.apiservices/v1alpha1.ui.dev-extension.ourhome.dev`;
  const pkgJson = JSON.parse(read('package.json'));
  const world = {
    [apiSvcPath]: {
      apiVersion: 'apiregistration.k8s.io/v1',
      kind:       'APIService',
      metadata:   { name: 'v1alpha1.ui.dev-extension.ourhome.dev', labels: { 'dev.rancher.io/version': pkgJson.version } },
      spec:       { group: 'ui.dev-extension.ourhome.dev', version: 'v1alpha1' },
    },
    [s28Path]: {
      apiVersion: 'admissionregistration.k8s.io/v1',
      kind:       'ValidatingAdmissionPolicy',
      metadata:   { name: WORKBENCH_ROLES_POLICY, resourceVersion: '77', labels: { 'dev.rancher.io/version': pkgJson.version } },
      spec:       {
        failurePolicy:    'Fail',
        paramKind:        { apiVersion: 'v1', kind: 'ConfigMap' },
        matchConstraints: workbenchRolesPolicy.spec.matchConstraints,
        validations:      [{ expression: "!(has(params.data) && ('project.' + object.projectName) in params.data)", message: 'old' }],
      },
    },
  };
  const res = await load(file, world, { run: 'p5-w2-b-s28-same-ver' });
  const put = res.T.writes.find((w) => w.startsWith(`PUT ${ s28Path } `));

  assert.ok(put, 'stale S28 policy updated via PUT even when APIService is already at OUR_VERSION');
  assert.deepEqual(res.state.get(s28Path).spec.variables, aS28.spec.variables);
});

test('N=56 Blocker 3b: ui-aggregator-api filters /workspaces and /workspacestatuses to caller-owned items for non-admins', async() => {
  const registrar = {
    rev:        3,
    changedAt:  '2026-12-12T00:00:00Z',
    checkedAt:  '2026-12-12T00:00:00Z',
    workspaces: [
      { name: 'mu-b-ws1', namespace: 'dev-mu-b-ws1', owner: 'local---u-mub' },
      { name: 'mu-a-ws1', namespace: 'dev-mu-a-ws1', owner: 'local---u-mua' },
      { name: 'mu-d-ws1', namespace: 'dev-mu-d-ws1', owner: '' },
    ],
  };
  const statuses = {
    at:        '2026-12-12T00:00:00Z',
    checkedAt: '2026-12-12T00:00:00Z',
    holder:    'dev-api-0',
    error:     '',
    statuses:  {
      'mu-b-ws1': { stage: 'code' },
      'mu-a-ws1': { stage: 'review' },
      'mu-d-ws1': { stage: 'idle' },
    },
    stages: {
      'mu-b-ws1': { stage: 'code' },
      'mu-a-ws1': { stage: 'review' },
      'mu-d-ws1': { stage: 'idle' },
    },
  };
  const devApi = {
    get: async(_id, p) => (p === '/registrar' ? registrar : statuses),
  };
  const mub = { user: { username: 'u-mub', groups: ['system:authenticated'], extra: {} } };
  const admin = { user: { username: 'u-admin', groups: ['system:authenticated'], extra: {} } };
  const base = '/apis/ui.dev-extension.ourhome.dev/v1alpha1';

  // Non-admin list /workspaces -> only mu-b-ws1 (never mu-a-ws1 or unowned mu-d-ws1)
  const wsList = await uiAggRead({
    method: 'GET', target: uiAggReadTarget(`${ base }/workspaces`), query: new URLSearchParams(), identity: mub, devApi, isAdmin: false,
  });

  assert.equal(wsList.status, 200);
  assert.deepEqual(wsList.body.items.map((i) => i.metadata.name), ['mu-b-ws1']);

  // Non-admin get on unowned or other user's workspace -> 404
  const unownedGet = await uiAggRead({
    method: 'GET', target: uiAggReadTarget(`${ base }/namespaces/dev-mu-d-ws1/workspaces/mu-d-ws1`), query: new URLSearchParams(), identity: mub, devApi, isAdmin: false,
  });

  assert.equal(unownedGet.status, 404);

  // Non-admin list /workspacestatuses -> only mu-b-ws1 (and metadata.stages filtered)
  const stList = await uiAggRead({
    method: 'GET', target: uiAggReadTarget(`${ base }/workspacestatuses`), query: new URLSearchParams(), identity: mub, devApi, isAdmin: false,
  });

  assert.equal(stList.status, 200);
  assert.deepEqual(stList.body.items.map((i) => i.metadata.name), ['mu-b-ws1']);
  assert.deepEqual(Object.keys(stList.body.metadata.stages), ['mu-b-ws1']);

  // Admin sees all 3 workspaces and all 3 statuses
  const adminWs = await uiAggRead({
    method: 'GET', target: uiAggReadTarget(`${ base }/workspaces`), query: new URLSearchParams(), identity: admin, devApi, isAdmin: true,
  });

  assert.equal(adminWs.status, 200);
  assert.deepEqual(adminWs.body.items.map((i) => i.metadata.name), ['mu-b-ws1', 'mu-a-ws1', 'mu-d-ws1']);
});

test('N=56 Blocker 3c: meRecordKeeps and WorkspacesPage hide unowned workspaces from non-admin / non-adopted users', () => {
  const nonAdminMe = {
    owner: 'local---u-mub', userId: 'u-mub', name: 'mu-b', agentPod: 'dev-u-mub/agent', adopted: false, moved: [],
  };
  const adoptedMe = {
    owner: 'local---u-admin', userId: 'u-admin', name: 'admin', agentPod: 'dev-agents/agent', adopted: true, moved: [],
  };

  // Non-adopted user never sees unowned workspaces
  assert.equal(meRecordKeeps(nonAdminMe, 'local---u-mub'), true);
  assert.equal(meRecordKeeps(nonAdminMe, ''), false);
  assert.equal(meRecordKeeps(nonAdminMe, undefined), false);
  assert.equal(meRecordKeeps(nonAdminMe, 'local---u-mua'), false);

  // Explicit allowUnowned=false (WorkspacesPage non-admin) hides unowned even if adopted !== false
  assert.equal(meRecordKeeps(adoptedMe, '', false), false);
  assert.equal(meRecordKeeps(adoptedMe, 'local---u-admin', false), true);
  assert.equal(meRecordKeeps(adoptedMe, '', true), true);

  // WorkspacesPage passes `this.install?.admin !== false` to meRecordKeeps
  const wsSrc = read('pages/WorkspacesPage.vue');

  assert.match(wsSrc, /meRecordKeeps\(meNow\.record, workspace\.owner, this\.install\?\.admin !== false\)/);
});
