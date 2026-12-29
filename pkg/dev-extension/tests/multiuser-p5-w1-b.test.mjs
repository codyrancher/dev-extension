// Phase 5 Wave 1 (Builder B):
//   - P5.1: workbench-user ClusterRole, three Rancher project RoleTemplates (Designer §2.3 copy, N2.9),
//           S28/S29 ValidatingAdmissionPolicy + Binding definitions and installer hooks.
//   - P5.2: PV/PVC tree volume mounts in lte.ts alongside hostPath fallback (S15, S16, F17.1).
//   - P5.8: Per-user browser-local storage scoping (local-scope.mjs, page-memory.mjs, recent.ts, F46.1).
//   - P5.9: UI primitives G3 (UiCombobox), G4 (DevDialog / N4), G5 (Page/Section phoneActions="foot"),
//           F25.4 (AgentPanel three-dot menu removed), and F18.8 (WorkspaceRail phone StickyBar at bottom).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  workbenchAccessObjects,
  uiAggregatorRoleTemplates,
  uiAggregatorAdmissionPolicies,
  UI_AGG_OWNED,
  UI_AGG_AGGREGATE_LABEL,
  uiAggMerge,
  WORKBENCH_USER,
  WORKBENCH_OWNER_ROLE,
  WORKBENCH_COLLABORATOR_ROLE,
  WORKBENCH_VIEWER_ROLE,
  WORKBENCH_ROLES_POLICY,
  WORKBENCH_ROLES_REFUSAL,
  WORKBENCH_NAMESPACES_POLICY,
  WORKBENCH_ADMISSION_CM,
} from '../ui-aggregator-install.mjs';
import { installAccessObjects } from '../install-objects.mjs';
import {
  setLocalOwner, getLocalOwner, clearLocalOwner, scopedKey, readScoped, writeScoped, LAST_OWNER_KEY,
} from '../local-scope.mjs';
import {
  readDraft, writeDraft, readKept, writeKept, DRAFT_KEY,
} from '../page-memory.mjs';
import { lastWorkspace, rememberWorkspace } from '../recent.ts';
import { LIVE_TOOL_KIND, LIVE_SERVE_PORT, LIVE_SERVICE_PORT, LIVE_CONFIG_MAP, LIVE_CONFIG_PATH, liveConfigFiles } from '../live-tool.mjs';
import { WORKSPACE_REAPER } from '../workspace-reaper.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

function loadLte() {
  const src = read('lte.ts');
  const marker = "import { GITHUB_BROWSER_CDP } from './api';";
  const body = stripTypeScriptTypes(src.slice(src.indexOf(marker) + marker.length)).replace(/\bexport\s+(?=(?:const|function|interface|type)\b)/g, '');
  const fn = new Function(
    'LABEL_WORKSPACE', 'LABEL_APP', 'LABEL_CLUSTER', 'LABEL_TOOL', 'LABEL_TOOL_OF',
    'APP_KIND_LABEL', 'APP_KIND_WORKSPACE', 'LTE_APP', 'TOOL_APPS',
    'WORKSPACE_PORT_ANNOTATION', 'WORKSPACE_SCHEME_ANNOTATION', 'DEV_API_IN_CLUSTER',
    'WORKSPACE_VUE_CONFIG', 'WORKSPACE_IMAGE_RELEASED', 'WORKSPACE_REAPER',
    'LIVE_TOOL_KIND', 'LIVE_SERVE_PORT', 'LIVE_SERVICE_PORT', 'LIVE_CONFIG_MAP', 'LIVE_CONFIG_PATH', 'liveConfigFiles',
    'GITHUB_BROWSER_CDP',
    `${ body }\nreturn { treeVolumes, treeStoreVolume, treePvcNames, lteWorkspaceApp, toolNamespaceTemplate, BASELINE_POD_SECURITY_LABELS, PROJECT_ID_ANNOTATION, EXEMPT_PROJECT_TOOLS };`,
  );

  return fn(
    'dev.rancher.io/workspace', 'dev.rancher.io/app', 'dev.rancher.io/cluster', 'dev.rancher.io/tool', 'dev.rancher.io/tool-of',
    'dev.rancher.io/kind', 'workspace', 'lte-workspace',
    { 'dev-server': 'lte-dev-server', storybook: 'lte-storybook', rancher: 'lte-rancher', firefox: 'lte-firefox', e2e: 'lte-e2e', [LIVE_TOOL_KIND]: 'lte-extension-live' },
    'dev.rancher.io/port', 'dev.rancher.io/scheme', 'http://dev-api.dev-system.svc:8080',
    'module.exports = {};', 'ghcr.io/rancher/ws:0.3.920', WORKSPACE_REAPER,
    LIVE_TOOL_KIND, LIVE_SERVE_PORT, LIVE_SERVICE_PORT, LIVE_CONFIG_MAP, LIVE_CONFIG_PATH, liveConfigFiles,
    'http://github-browser.dev-system.svc:9222',
  );
}

const {
  treeVolumes, treeStoreVolume, treePvcNames, lteWorkspaceApp, toolNamespaceTemplate,
  BASELINE_POD_SECURITY_LABELS, PROJECT_ID_ANNOTATION, EXEMPT_PROJECT_TOOLS,
} = loadLte();

function memoryStore() {
  const map = new Map();

  return {
    map,
    get length() {
      return map.size;
    },
    key:        (i) => [...map.keys()][i] ?? null,
    getItem:    (k) => (map.has(k) ? map.get(k) : null),
    setItem:    (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

// ── P5.1: RoleTemplates, workbench-user ClusterRole, S28/S29 admission policies ─────────────────

test('P5.1: workbench-user ClusterRole and three RoleTemplates match Designer §2.3 copy and N2.9', () => {
  const access = workbenchAccessObjects({ namespace: 'dev-system' });

  // S13: no aggregate-to-* labels on any access object.
  for (const obj of Object.values(access)) {
    const aggLabels = Object.keys(obj.metadata?.labels || {}).filter((k) => UI_AGG_AGGREGATE_LABEL.test(k));

    assert.deepEqual(aggLabels, [], `${ obj.kind } ${ obj.metadata?.name } must carry no aggregate-to-* labels`);
  }

  // workbench-user ClusterRole
  assert.equal(access.workbenchUserRole.kind, 'ClusterRole');
  assert.equal(access.workbenchUserRole.metadata.name, WORKBENCH_USER);
  assert.ok(access.workbenchUserRole.rules.length >= 8);

  // Designer §2.3 exact RoleTemplate display names & descriptions
  assert.equal(access.workbenchViewerRoleTemplate.metadata.name, WORKBENCH_VIEWER_ROLE);
  assert.equal(access.workbenchViewerRoleTemplate.displayName, 'Workbench viewer');
  assert.equal(access.workbenchViewerRoleTemplate.description, 'Follows the owner\'s workspaces: the stage, issue and pull request of each.');

  assert.equal(access.workbenchCollaboratorRoleTemplate.metadata.name, WORKBENCH_COLLABORATOR_ROLE);
  assert.equal(access.workbenchCollaboratorRoleTemplate.displayName, 'Workbench collaborator');
  assert.equal(
    access.workbenchCollaboratorRoleTemplate.description,
    'Works in the owner\'s workspaces as themselves, and can change the code the owner\'s commands run, so can act with the owner\'s GitHub and Rancher access through it.',
  );

  assert.equal(access.workbenchOwnerRoleTemplate.metadata.name, WORKBENCH_OWNER_ROLE);
  assert.equal(access.workbenchOwnerRoleTemplate.displayName, 'Workbench owner');
  assert.equal(access.workbenchOwnerRoleTemplate.description, 'The person this project belongs to. Not for anyone else.');

  // N2.9: none inherits any stock role; context is project; viewer has no pods/exec or secrets.
  for (const tpl of uiAggregatorRoleTemplates(access)) {
    assert.equal(tpl.body.kind, 'RoleTemplate');
    assert.equal(tpl.body.context, 'project');
    assert.deepEqual(tpl.body.roleTemplateNames, []);
    assert.equal(tpl.body.rules.some((r) => r.resources.includes('secrets')), false);
  }
  assert.equal(access.workbenchViewerRoleTemplate.rules.some((r) => r.resources.includes('pods/exec')), false);
  // What the page asks as the person, in a workspace and its tools (V74, V75): the owner's and a collaborator's, never a
  // viewer's. Opening a page runs its code as whoever opens it, so only who may write that code may open one (D14).
  const may = (tpl, resource) => tpl.rules.filter((r) => r.resources.includes(resource)).flatMap((r) => r.verbs).sort();

  for (const tpl of [access.workbenchOwnerRoleTemplate, access.workbenchCollaboratorRoleTemplate]) {
    assert.deepEqual(may(tpl, 'pods/exec'), ['create', 'get']);
    assert.deepEqual(may(tpl, 'deployments/scale'), ['get', 'patch', 'update']);
    assert.deepEqual(may(tpl, 'services/proxy'), ['create', 'delete', 'get', 'patch', 'update'], 'a dev server passes on whatever its page asks Rancher');
    for (const resource of ['pods', 'pods/log', 'services']) {
      assert.ok(may(tpl, resource).includes('get'), resource);
    }
  }
  assert.deepEqual([...new Set(access.workbenchViewerRoleTemplate.rules.flatMap((r) => r.verbs))].sort(), ['get', 'list', 'watch']);
  assert.deepEqual(may(access.workbenchViewerRoleTemplate, 'services/proxy'), []);
  // Only the owner shares (V76): Rancher writes this rule into the project's own namespace, unless it names an object.
  const { rules } = access.workbenchOwnerRoleTemplate;

  assert.deepEqual(rules.slice(0, -1), access.workbenchCollaboratorRoleTemplate.rules, 'an owner holds all they give, or Rancher refuses the binding');
  assert.deepEqual(rules.at(-1), { apiGroups: ['management.cattle.io'], resources: ['projectroletemplatebindings'], verbs: ['get', 'list', 'create', 'patch', 'delete'] });
});

test('P5.1: S28 and S29 ValidatingAdmissionPolicy + Binding definitions and installer hooks', () => {
  const access = workbenchAccessObjects({ namespace: 'dev-system' });
  const policies = uiAggregatorAdmissionPolicies(access);

  assert.equal(policies.length, 4);
  assert.equal(access.workbenchRolesPolicy.metadata.name, WORKBENCH_ROLES_POLICY);
  assert.equal(access.workbenchRolesPolicy.metadata.name, 'workbench-roles.dev.rancher.io');
  assert.equal(access.workbenchRolesPolicy.spec.validations[0].message, WORKBENCH_ROLES_REFUSAL);
  assert.equal(
    access.workbenchRolesPolicy.spec.validations[0].message,
    'This is a Workbench project, so it shares only through Workbench roles. Choose Workbench viewer or Workbench collaborator.',
  );
  const s28Vars = Object.fromEntries(access.workbenchRolesPolicy.spec.variables.map((v) => [v.name, v.expression]));
  const s28Expr = access.workbenchRolesPolicy.spec.validations[0].expression;

  assert.match(s28Vars.pid, /split\(':'\)\[1\]/);
  assert.match(s28Vars.projectKey, /'project\.' \+ variables\.pid/);
  assert.match(s28Vars.isWorkbench, /variables\.projectKey in params\.data/);
  assert.match(s28Vars.isOwner, /params\.data\[variables\.projectKey\] == variables\.user/);
  assert.match(s28Expr, /workbench-viewer/);
  assert.match(s28Expr, /workbench-collaborator/);
  assert.match(s28Expr, /variables\.isOwner/);
  assert.equal(access.workbenchRolesBinding.spec.policyName, WORKBENCH_ROLES_POLICY);
  assert.equal(access.workbenchRolesBinding.spec.paramRef.name, WORKBENCH_ADMISSION_CM);

  assert.equal(access.workbenchNamespacesPolicy.metadata.name, WORKBENCH_NAMESPACES_POLICY);
  const s29Vars = Object.fromEntries(access.workbenchNamespacesPolicy.spec.variables.map((v) => [v.name, v.expression]));
  const s29Expr = access.workbenchNamespacesPolicy.spec.validations[0].expression;

  assert.match(s29Vars.isDevName, /startsWith\('dev-'\)/);
  assert.match(s29Vars.hasDevLabel, /startsWith\('dev\.rancher\.io\/'\)/);
  assert.match(s29Vars.isAllowedActor, /system:serviceaccount:dev-system:dev-api/);
  assert.match(s29Vars.admins, /params\.data\['admins'\]/);
  assert.equal(s29Expr, '!variables.isWorkbenchNs || variables.isAllowedActor');
  assert.equal(access.workbenchNamespacesBinding.spec.policyName, WORKBENCH_NAMESPACES_POLICY);

  // Owned projections & merge helpers
  const merged = uiAggMerge('roleTemplate', { metadata: { resourceVersion: '9' } }, access.workbenchViewerRoleTemplate);

  assert.equal(merged.metadata.resourceVersion, '9');
  assert.deepEqual(UI_AGG_OWNED.roleTemplate(merged), UI_AGG_OWNED.roleTemplate(access.workbenchViewerRoleTemplate));

  // installAccessObjects lists all cluster-scoped objects with namespace ''
  const items = installAccessObjects();

  assert.equal(items.length, 8);
  assert.ok(items.every((o) => o.namespace === ''), 'all P5.1 access objects are cluster-scoped');
});

// ── P5.2: lte.ts PV/PVC tree volumes & baseline Pod Security ────────────────────────────────────

test('P5.2: treeVolumes(pvc: true) and lteWorkspaceApp(pvc: true) emit zero hostPath volumes and baseline Pod Security (S15, S16)', () => {
  const pvcNames = treePvcNames('lte-pr-42');

  assert.deepEqual(pvcNames, {
    tree:   'ws-tree-lte-pr-42',
    caches: {
      yarn:       'ws-cache-yarn',
      npm:        'ws-cache-npm',
      cypress:    'ws-cache-cypress',
      playwright: 'ws-cache-playwright',
    },
    storeObjects: 'ws-store-objects-lte-pr-42',
    store:        'ws-store-ro-lte-pr-42',
  });

  const pvcTree = treeVolumes('lte-pr-42', { pvc: true });

  assert.ok(pvcTree.volumes.every((v) => v.persistentVolumeClaim && !v.hostPath), 'all volumes use PVC');
  assert.equal(pvcTree.volumes.find((v) => v.name === 'tree').persistentVolumeClaim.claimName, 'ws-tree-lte-pr-42');
  for (const c of ['yarn', 'npm', 'cypress', 'playwright']) {
    assert.equal(pvcTree.volumes.find((v) => v.name === `cache-${ c }`).persistentVolumeClaim.claimName, `ws-cache-${ c }`);
  }
  assert.equal(pvcTree.volumes.find((v) => v.name === 'store-objects').persistentVolumeClaim.claimName, 'ws-store-objects-lte-pr-42');
  assert.equal(pvcTree.volumes.find((v) => v.name === 'store-objects').persistentVolumeClaim.readOnly, true);

  const pvcStore = treeStoreVolume('lte-pr-42', { pvc: true });

  assert.equal(pvcStore.persistentVolumeClaim.claimName, 'ws-store-ro-lte-pr-42');
  assert.equal(pvcStore.hostPath, undefined);

  // P5.12 (R2): treeVolumes and treeStoreVolume default to PVC with zero hostPath volumes;
  // lteWorkspaceApp never emits hostPath even without options or with legacy { pvc: false }.
  const defaultTree = treeVolumes('lte-pr-42');

  assert.ok(defaultTree.volumes.every((v) => v.persistentVolumeClaim && !v.hostPath), 'treeVolumes defaults to PVC in R2');
  assert.equal(treeStoreVolume('lte-pr-42').persistentVolumeClaim.claimName, 'ws-store-ro-lte-pr-42');
  assert.equal(treeStoreVolume('lte-pr-42').hostPath, undefined);

  const defaultWsDep = lteWorkspaceApp('ghcr.io/rancher/ws:0.3.920').spec.templates.find((t) => t.name === 'deployment.yaml').content;

  assert.doesNotMatch(defaultWsDep, /hostPath:/, 'P5.12 R2: lteWorkspaceApp emits zero hostPath volumes by default');
  assert.match(defaultWsDep, /persistentVolumeClaim:/);

  const forcedLegacyWsDep = lteWorkspaceApp('ghcr.io/rancher/ws:0.3.920', { pvc: false }).spec.templates.find((t) => t.name === 'deployment.yaml').content;

  assert.doesNotMatch(forcedLegacyWsDep, /hostPath:/, 'P5.12 R2: lteWorkspaceApp ignores legacy pvc: false');

  // Full rendered workspace App in PVC + projected mode has zero hostPath volumes and carries baseline + projectId
  const app = lteWorkspaceApp('ghcr.io/rancher/ws:0.3.920', { projectId: 'local:p-alice' });
  const nsYaml = app.spec.templates.find((t) => t.name === 'namespace.yaml').content;
  const depYaml = app.spec.templates.find((t) => t.name === 'deployment.yaml').content;

  assert.doesNotMatch(depYaml, /hostPath:/, 'projected PVC workspace deployment must contain zero hostPath volumes');
  assert.match(depYaml, /persistentVolumeClaim:/);
  assert.match(depYaml, /claimName: ws-tree-\$\{install\}/);
  assert.match(nsYaml, /pod-security\.kubernetes\.io\/enforce: baseline/);
  assert.match(nsYaml, /pod-security\.kubernetes\.io\/enforce-version: latest/);
  assert.match(nsYaml, /field\.cattle\.io\/projectId: local:p-alice/);

  // S16: non-privileged tools get projectId + baseline; rancher and extension-live stay outside any project
  const devServerNs = JSON.parse(toolNamespaceTemplate('dev-server', 8005, 'https', { projectId: 'local:p-alice' }).content);

  assert.equal(devServerNs.metadata.labels['pod-security.kubernetes.io/enforce'], BASELINE_POD_SECURITY_LABELS['pod-security.kubernetes.io/enforce']);
  assert.equal(devServerNs.metadata.annotations[PROJECT_ID_ANNOTATION], 'local:p-alice');

  for (const exempt of EXEMPT_PROJECT_TOOLS) {
    const ns = JSON.parse(toolNamespaceTemplate(exempt, 443, 'https', { projectId: 'local:p-alice' }).content);

    assert.equal(ns.metadata.annotations[PROJECT_ID_ANNOTATION], undefined, `${ exempt } must never carry projectId (S16)`);
    assert.equal(ns.metadata.labels['pod-security.kubernetes.io/enforce'], undefined, `${ exempt } must never carry baseline enforcement (S16)`);
  }
});

// ── P5.8: Browser-local state scoping (F46.1) ───────────────────────────────────────────────────

test('P5.8: browser-local keys are scoped per user id and switching accounts leaks zero state (F46.1)', () => {
  const local = memoryStore();
  const session = memoryStore();

  globalThis.window = { localStorage: local, sessionStorage: session };
  try {
    clearLocalOwner();
    assert.equal(scopedKey('k'), 'k', 'unscoped when no owner is set');

    // Alice signs in and writes drafts, kept page state, session state, and recent workspace.
    const r1 = setLocalOwner('u-alice', { local, session });

    assert.equal(r1.changed, false);
    assert.equal(getLocalOwner(), 'u-alice');
    assert.equal(local.getItem(LAST_OWNER_KEY), 'u-alice');

    writeDraft('pane-a1', 'Alice secret draft', { store: local });
    writeKept('conversation.lte-a', 'conv-a1', 'local');
    writeKept('conversations-open', '1', 'session');
    rememberWorkspace('lte-alice-ws');

    assert.equal(readDraft('pane-a1', { store: local }), 'Alice secret draft');
    assert.equal(readKept('conversation.lte-a', 'local'), 'conv-a1');
    assert.equal(readKept('conversations-open', 'session'), '1');
    assert.equal(lastWorkspace(), 'lte-alice-ws');
    assert.ok(local.getItem(`dev.u.u-alice.${ DRAFT_KEY }`), 'stored under Alice prefix');

    // Carol signs in on the same browser profile.
    const r2 = setLocalOwner('u-carol', { local, session });

    assert.equal(r2.changed, true);
    assert.equal(r2.previous, 'u-alice');
    assert.equal(r2.current, 'u-carol');
    assert.equal(session.length, 0, 'sessionStorage cleared on user change');

    // Carol reads zero bytes of Alice's drafts, kept state, or recent workspace.
    assert.equal(readDraft('pane-a1', { store: local }), '');
    assert.equal(readKept('conversation.lte-a', 'local'), '');
    assert.equal(readKept('conversations-open', 'session'), '');
    assert.equal(lastWorkspace(), '');

    // Carol writes her own state without overwriting Alice's.
    writeDraft('pane-c1', 'Carol draft', { store: local });
    rememberWorkspace('lte-carol-ws');
    assert.equal(readDraft('pane-c1', { store: local }), 'Carol draft');
    assert.equal(lastWorkspace(), 'lte-carol-ws');

    // What a release kept under the bare key is the first person's to sign in here, until they open another.
    local.removeItem('dev.u.u-alice.dev-extension.last-workspace');
    local.setItem('dev-extension.last-workspace', 'lte-before');
    assert.equal(lastWorkspace(), 'lte-carol-ws');
    assert.deepEqual([lastWorkspace('u-alice'), lastWorkspace('u-erin')], ['lte-before', '']);
    rememberWorkspace('lte-after', 'u-alice');
    assert.deepEqual([lastWorkspace('u-alice'), local.getItem('dev-extension.last-workspace')], ['lte-after', null]);

    // Legacy unscoped fallback only applies when legacyOwner matches current owner.
    local.setItem('legacy-key', 'old-alice-value');
    assert.equal(readScoped(local, 'legacy-key', { owner: 'u-carol', legacyOwner: 'u-alice' }), null);
    assert.equal(readScoped(local, 'legacy-key', { owner: 'u-alice', legacyOwner: 'u-alice' }), 'old-alice-value');
    writeScoped(local, 'legacy-key', 'new-carol-value', { owner: 'u-carol' });
    assert.equal(readScoped(local, 'legacy-key', { owner: 'u-carol' }), 'new-carol-value');
  } finally {
    clearLocalOwner();
    delete globalThis.window;
  }
});

// ── P5.9: UI primitives G3-G5 and 3 standing UI rule fixes (N4, F25.4, F18.8) ──────────────────

test('P5.9 G3: UiCombobox supports serverSearch, update:query debounce, loading/empty, and detail matching', () => {
  const src = read('ui/base/UiCombobox.vue');

  assert.match(src, /emits:\s*\['update:modelValue', 'select', 'update:query'\]/);
  assert.match(src, /loading:\s*\{/);
  assert.match(src, /empty:\s*\{/);
  assert.match(src, /serverSearch:\s*\{/);
  assert.match(src, /debounceMs:\s*\{[\s\S]*?default:\s*250/);
  assert.match(src, /if \(this\.serverSearch\)\s*\{\s*return this\.normalized;/, 'serverSearch passes server options through without dropping @user matches');
  assert.match(src, /o\.detail\.toLowerCase\(\)\.includes\(q\)/, 'local filter also matches detail');
  assert.match(src, /\$emit\('update:query'/);
});

test('P5.9 G4 / N4: DevDialog has zero Cancel button, wraps inputLabel in UiField, and disables confirm while empty', () => {
  const src = read('components/DevDialog.vue');

  assert.doesNotMatch(src, /cancelLabel/, 'N4.1: no Cancel button or cancelLabel in DevDialog');
  assert.doesNotMatch(src, /variant="secondary"/, 'N4.1: no secondary Cancel button in footer');
  assert.match(src, /inputLabel:/);
  assert.match(src, /<UiField[\s\S]*?:label="inputLabel"/);
  assert.match(src, /confirmDisabled\(\)\s*\{\s*return this\.busy \|\| \(this\.input && !this\.optional && !this\.text\.trim\(\)\);/, 'N4.2: confirm disabled while required input is empty');
  assert.match(src, /:disabled="confirmDisabled"/);
  assert.match(src, /@media \(max-width: 760px\)[\s\S]*?width:\s*100%/, 'phone confirm button is full width');
});

test('P5.9 G5: Page and Section support phoneActions="foot" with @media (max-width: 760px) rules inside primitives', () => {
  for (const [file, cls] of [['ui/layout/Page.vue', 'ui-page__foot-actions'], ['ui/layout/Section.vue', 'dev-section__foot-actions']]) {
    const src = read(file);

    assert.match(src, /phoneActions:\s*\{[\s\S]*?\['head', 'foot'\]/, `${ file } defines phoneActions prop`);
    assert.match(src, new RegExp(`class="${ cls }"`), `${ file } renders foot actions container`);
    assert.match(src, new RegExp(`@media \\(max-width: 760px\\)[\\s\\S]*?\\.${ cls }`), `${ file } keeps @media rule inside primitive`);
  }
});

test('P5.9 F25.4: AgentPanel has no three-dot options menu and reads drawerPlacement from prefs', () => {
  const src = read('components/AgentPanel.vue');

  assert.doesNotMatch(src, /Agent panel options/, 'F25.4: three-dot options menu removed');
  assert.doesNotMatch(src, /<SMenu/, 'F25.4: no SMenu in AgentPanel');
  assert.match(src, /prefs\?\.drawerPlacement/, 'F25.4: reads drawerPlacement from Settings prefs');
  assert.match(src, /onPrefs\(/);
});

test('P5.9 F18.8: WorkspaceRail renders phone primary action in StickyBar edge="bottom" below conversations and review links', () => {
  const src = read('components/WorkspaceRail.vue');
  const convIdx = src.indexOf('aria-label="Conversations"');
  const linksIdx = src.indexOf('<WorkspaceLinks\n        v-if="narrow"');
  const stickyIdx = src.indexOf('data-testid="dev-stage-phone-bar"');

  assert.ok(convIdx > 0, 'phone conversations stack present');
  assert.ok(linksIdx > convIdx, 'phone WorkspaceLinks after conversations');
  assert.ok(stickyIdx > linksIdx, 'F18.8: phone StickyBar action sits below conversations and review links');
  assert.match(src, /<StickyBar[\s\S]*?v-if="narrow && \(railShown \|\| railReading\) && steps\.length"[\s\S]*?edge="bottom"[\s\S]*?data-testid="dev-stage-phone-bar"/);
  assert.match(src, /<Row\s+v-if="!narrow"[\s\S]*?data-testid="dev-stage-row"/, 'top stage row is desktop-only');
});
