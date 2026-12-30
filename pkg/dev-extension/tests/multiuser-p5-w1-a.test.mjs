import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ADMISSION_CONFIG_MANAGED_BY_LABEL, ADMISSION_CONFIG_MANAGED_BY_VALUE,
} from '../dev-api/admission-config.mjs';
import {
  PERSON_PROJECT_ANNOTATION, PERSON_PROJECT_CREATOR_RBAC,
  personProjectBackingNamespace, personProjectDisplayName, personProjectIsExcludedNamespace, personProjectAssertUnprojected,
  personProjectBody, personProjectEnsure, personProjectsMark, PERSON_PROJECT_OWNER_LABEL,
} from '../dev-api/person-project.mjs';
import { COLLAB_EXEC_WHO } from '../dev-api/collab-exec.mjs';
import {
  TREE_VOLUMES_STORAGE_CLASS,
  treeVolumesObjects, treeVolumesPodSpec, treeVolumesNamespacePatch, treeVolumesEnsure, treeVolumesDelete,
} from '../dev-api/tree-volumes.mjs';
import {
  callerClassFor, callerClassDownstreamMint, callerClassDownstreamVerify,
} from '../dev-api/caller-class.mjs';
import {
  routeGuardMode, routeGuardWorkspaceMode, routeGuardFor,
} from '../dev-api/route-guard.mjs';
import {
  WORKBENCH_COMMANDS_POLICY, WORKBENCH_COMMANDS_REFUSAL, WORKBENCH_COMMANDS_WHO, WORKBENCH_ELSEWHERE_REFUSAL, WORKBENCH_NAMESPACES_POLICY, WORKBENCH_NAMESPACES_REFUSAL, WORKBENCH_PROJECT_OWNER, WORKBENCH_ROLES_POLICY, WORKBENCH_ROLES_REFUSAL,
  workbenchAccessObjects,
} from '../ui-aggregator-install.mjs';
import {
  askNamespaces, askRoles, workbenchCommandsBinding, workbenchCommandsPolicy, workbenchNamespacesBinding, workbenchNamespacesPolicy, workbenchRolesBinding, workbenchRolesPolicy,
} from './admission-cel.mjs';
import { devApiAsSent } from './dev-api-shipped.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

// ── P5.0: Soft-line bump ────────────────────────────────────────────────────────────────────────

test('P5.0: all 7 soft-line pins enforce 800,000 with Phase 5 Q1 + Live hooks LH2.0 notes and dev-api is under it', () => {
  const pins = ['livedev-phase0b', 'livedev-phase1', 'livedev-phase3', 'livedev-phase5a', 'livedev-phase5b', 'livedev-phase5c', 'refactor-step21'];

  for (const pin of pins) {
    const src = fs.readFileSync(path.join(here, `${ pin }.test.mjs`), 'utf8');

    assert.ok(src.includes('assert.ok(devApiAsSent() < 800_000,'), `${ pin } uses 800_000`);
    assert.ok(src.includes('Multi-user phase 5 (Q1, 2026-12-12)'), `${ pin } documents Q1`);
    assert.ok(src.includes('Live hooks phase 2 (LH2.0, 2026-12-13)'), `${ pin } documents LH2.0`);
  }
  assert.ok(devApiAsSent() < 800_000, `dev-api asSent (${ devApiAsSent() }) < 800,000`);
});

// ── P5.1: Admission policies (S28, S29) and namespace provenance ────────────────────────────────

test('P5.1 S28, S29: the manifests, which take nothing from a ConfigMap (V70)', () => {
  for (const [policy, binding, name, message, operations] of [
    [workbenchRolesPolicy, workbenchRolesBinding, WORKBENCH_ROLES_POLICY, 'This is a Workbench project, so it shares only through Workbench roles. Choose Workbench viewer or Workbench collaborator.', ['CREATE']],
    [workbenchNamespacesPolicy, workbenchNamespacesBinding, WORKBENCH_NAMESPACES_POLICY, WORKBENCH_NAMESPACES_REFUSAL, ['CREATE', 'UPDATE']],
    [workbenchCommandsPolicy, workbenchCommandsBinding, WORKBENCH_COMMANDS_POLICY, WORKBENCH_COMMANDS_REFUSAL, ['CONNECT']],
  ]) {
    assert.deepEqual([policy.apiVersion, policy.kind, policy.metadata.name], ['admissionregistration.k8s.io/v1', 'ValidatingAdmissionPolicy', name]);
    assert.equal(policy.spec.validations[0].message, message);
    assert.deepEqual(policy.spec.matchConstraints.resourceRules[0].operations, operations);
    assert.deepEqual([binding.kind, binding.metadata.name], ['ValidatingAdmissionPolicyBinding', name]);
    // An apiserver that has stopped its watch of ConfigMaps never starts it again, so a parameter is as it was then.
    assert.deepEqual(binding.spec, { policyName: name, validationActions: ['Deny'] });
    assert.equal('paramKind' in policy.spec, false);
    assert.doesNotMatch(JSON.stringify(policy.spec), /params/);
  }
  assert.equal(WORKBENCH_ROLES_POLICY, 'workbench-roles.dev.rancher.io');
  assert.deepEqual([WORKBENCH_PROJECT_OWNER, WORKBENCH_COMMANDS_WHO], [PERSON_PROJECT_OWNER_LABEL, COLLAB_EXEC_WHO], 'what dev-api writes is what the policies read');
});

test('P5.1 S28: a Workbench project is shared through Workbench roles only, whoever asks', () => {
  const namespace = { metadata: { name: 'local-p-alex', labels: { [WORKBENCH_PROJECT_OWNER]: 'u-alex' } } };
  const asked = (object, actor = 'u-alex', where = namespace) => askRoles({
    object: { projectName: 'local:p-alex', ...object }, request: { operation: 'CREATE', namespace: where.metadata.name, userInfo: { username: actor, groups: ['system:authenticated'] } }, namespace: where, may: actor === 'u-admin',
  });

  for (const [object, actor] of [
    [{ roleTemplateName: 'project-member', userName: 'u-bo' }, 'u-admin'],
    [{ roleTemplateName: 'project-owner', userName: 'u-bo' }],
    [{ roleTemplateName: 'read-only', userName: 'u-bo' }],
    [{ roleTemplateName: 'workbench-owner', userName: 'u-bo' }],
    // A group's, or somebody's from the login provider, has no `userName`.
    [{ roleTemplateName: 'project-owner', groupPrincipalName: 'github_team://1' }],
    [{}],
  ]) {
    assert.deepEqual(asked(object, actor), { allowed: false, message: WORKBENCH_ROLES_REFUSAL, asked: [] }, JSON.stringify(object));
  }
  for (const object of [
    { roleTemplateName: 'workbench-viewer', userName: 'u-bo' }, { roleTemplateName: 'workbench-collaborator', groupPrincipalName: 'github_team://1' },
    { roleTemplateName: 'project-owner', userName: 'u-alex' }, { roleTemplateName: 'workbench-owner', userName: 'u-alex' },
  ]) {
    assert.equal(asked(object).allowed, true, JSON.stringify(object));
  }
  // Any other project, on a Rancher without Workbench projects too, is none of ours: also with nothing on its namespace.
  for (const metadata of [{ name: 'local-p-other' }, { name: 'local-p-other', labels: {} }, { name: 'local-p-other', labels: { env: 'dev' }, annotations: {} }]) {
    for (const object of [{ roleTemplateName: 'project-member', userName: 'u-bo' }, { groupPrincipalName: 'github_team://1' }, {}]) {
      assert.equal(asked({ projectName: 'local:p-other', ...object }, 'system:serviceaccount:cattle-system:rancher', { metadata }).allowed, true);
    }
  }
});

test('V84: every list in a policy holds plain strings: the apiserver refuses one with a computed value in it, and keeps the old policy', () => {
  for (const [name, object] of Object.entries(workbenchAccessObjects()).filter(([, o]) => o.kind === 'ValidatingAdmissionPolicy')) {
    for (const { expression } of [...(object.spec.variables || []), ...object.spec.validations]) {
      for (const [, list] of expression.matchAll(/ in \[([^\]]*)\]/g)) {
        assert.match(list, /^'[^']*'(?:, '[^']*')*$/, `${ name }: ${ expression }`);
      }
    }
  }
});

test('V76: a project is shared from its own namespace, so nobody passes on one that is not theirs', () => {
  const asked = (role, projectName, metadata, userName = 'u-cam') => askRoles({
    object: { ...(projectName ? { projectName } : {}), roleTemplateName: role, userName }, request: { operation: 'CREATE', namespace: metadata.name, userInfo: { username: 'u-bo', groups: [] } }, namespace: { metadata },
  });
  const theirs = { name: 'local-p-bo', labels: { [WORKBENCH_PROJECT_OWNER]: 'u-bo' } };
  const workspace = { name: 'dev-lte-one', annotations: { 'field.cattle.io/projectId': 'local:p-bo' } };

  // Bo works in Alex's project, so holds there what they would give, and may write bindings where their own project is.
  for (const role of ['workbench-viewer', 'workbench-collaborator', 'project-member']) {
    for (const metadata of [theirs, workspace]) {
      assert.deepEqual(asked(role, 'local:p-alex', metadata), {
        allowed: false, message: metadata === theirs && role === 'project-member' ? WORKBENCH_ROLES_REFUSAL : WORKBENCH_ELSEWHERE_REFUSAL, asked: [],
      }, `${ role } from ${ metadata.name }`);
    }
  }
  assert.equal(asked('project-member', 'local:p-bo', workspace).allowed, false, 'nor their own with another role, from where the project is not known');
  assert.equal(asked('project-owner', 'local:p-alex', theirs, 'u-bo').message, WORKBENCH_ELSEWHERE_REFUSAL, 'nor what is theirs in their own');
  assert.equal(asked('workbench-viewer', 'local:p-bo', theirs).allowed, true);
  // An older Rancher's namespace is the project's name, another cluster's has that cluster's.
  assert.equal(asked('workbench-viewer', 'local:p-bo', { ...theirs, name: 'p-bo' }).allowed, true);
  assert.equal(asked('workbench-viewer', 'c-m-1:p-2', { name: 'c-m-1-p-2' }).allowed, true);
  assert.equal(asked('workbench-viewer', 'local:p-bo', { name: 'elsewhere' }).allowed, false);
  // And what has nothing to do with Workbench is none of ours, a binding Rancher itself has yet to refuse too.
  for (const projectName of ['local:p-other', '']) {
    assert.equal(asked('project-member', projectName, { name: 'elsewhere' }).allowed, true);
  }
});

test('P5.1 S29: only Workbench and administrators make a dev-* namespace or one with a dev.rancher.io/* mark', () => {
  const asked = (metadata, username, { may = false, groups = ['system:authenticated'] } = {}) => askNamespaces({
    object: { metadata }, request: { userInfo: { username, groups } }, namespace: null, may,
  });
  const ours = [
    { name: 'dev-fake' },
    { name: 'ordinary', labels: { 'dev.rancher.io/workspace': 'x' } },
    { name: 'ordinary', annotations: { 'dev.rancher.io/owner': 'local---u-c' } },
  ];

  for (const metadata of ours) {
    assert.deepEqual(asked(metadata, 'u-cam'), { allowed: false, message: WORKBENCH_NAMESPACES_REFUSAL, asked: [['*', '*', '*']] });
    // Whoever may do everything, as the apiserver has it now: a second setup's administrator, and Rancher itself.
    for (const actor of ['u-admin', 'system:serviceaccount:cattle-system:rancher']) {
      assert.equal(asked(metadata, actor, { may: true }).allowed, true, actor);
    }
    for (const actor of ['dev-system:dev-api', 'cattle-fleet-system:fleet-agent', 'cattle-fleet-local-system:fleet-agent']) {
      assert.equal(asked(metadata, `system:serviceaccount:${ actor }`).allowed, true, actor);
    }
    assert.equal(asked(metadata, 'kube-admin', { groups: ['system:masters'] }).allowed, true);
  }
  // Everybody else's namespaces, whoever makes them, and the apiserver is not even asked.
  for (const metadata of [{ name: 'my-app' }, { name: 'my-app', labels: { env: 'dev' }, annotations: { 'field.cattle.io/projectId': 'c-1:p-1' } }, { name: 'c-m-1', labels: {}, annotations: {} }]) {
    assert.deepEqual(asked(metadata, 'u-cam'), { allowed: true, message: '', asked: [] });
  }
});

test('V70: every person\'s project is marked as theirs, those of an earlier setup or release too', async() => {
  const project = (name, user, more = {}) => ({ metadata: { name, labels: { 'dev.rancher.io/kind': 'person-project', 'dev.rancher.io/user': user }, ...more }, status: { backingNamespace: `local-${ name }` } });
  const cluster = (projects, marked = {}, fails = () => false) => {
    const it = { patched: [] };

    it.k8s = async(url, init = {}) => {
      if (init.method === 'PATCH') {
        if (fails(url)) {
          throw new Error('no answer');
        }
        it.patched.push([url, JSON.parse(init.body).metadata.labels[PERSON_PROJECT_OWNER_LABEL]]);

        return {};
      }

      return url.startsWith('/api/v1/namespaces?') ? { items: Object.entries(marked).map(([name, owner]) => ({ metadata: { name, labels: { [PERSON_PROJECT_OWNER_LABEL]: owner } } })) } : { items: projects };
    };

    return it;
  };
  const all = [project('p-1', 'u-ann'), project('p-2', 'u-bob'), project('p-3', 'u-cat', { deletionTimestamp: '2026-12-28T00:00:00Z' }), project('p-4', '')];
  const c = cluster(all, { 'local-p-1': 'u-ann', 'local-p-2': 'u-ann' });

  await personProjectsMark({ k8s: c.k8s });
  assert.deepEqual(c.patched, [['/api/v1/namespaces/local-p-2', 'u-bob']], 'what is marked right is left, and what is going too');
  const none = cluster([]);

  await personProjectsMark({ k8s: none.k8s });
  assert.deepEqual(none.patched, []);
  const one = cluster(all, {}, (url) => url.endsWith('/local-p-1'));

  await assert.rejects(personProjectsMark({ k8s: one.k8s }), /not refused yet for local-p-1: no answer/);
  assert.deepEqual(one.patched, [['/api/v1/namespaces/local-p-2', 'u-bob']], 'and the others are marked');
});

// ── P5.2: Per-person projects, S16 exclusion, baseline PSS, and PV/PVC tree volumes ─────────────

test('P5.2 N1.1 & S16: personProjectEnsure creates project without creator RBAC, strips stray admin PRTB, and guards dev-u-<id>', async() => {
  assert.equal(personProjectDisplayName('Alex Chen', 'u-alex'), 'Workbench: Alex Chen');
  const body = personProjectBody({ userId: 'u-alex', displayName: 'Alex Chen' });

  assert.equal(body.metadata.annotations[PERSON_PROJECT_CREATOR_RBAC], '{"created":[]}');
  assert.equal(body.spec.displayName, 'Workbench: Alex Chen');

  // S16 excluded namespaces
  for (const ns of ['dev-system', 'dev-agents', 'dev-u-alex', 'dev-lte-live', 'dev-lte-live-extension-live', 'dev-ws1-rancher']) {
    assert.equal(personProjectIsExcludedNamespace(ns), true, `${ ns } must stay outside any project`);
    assert.throws(() => personProjectAssertUnprojected({
      metadata: { name: ns, annotations: { [PERSON_PROJECT_ANNOTATION]: 'local:p-1' } },
    }), /S16/);
  }
  assert.equal(personProjectIsExcludedNamespace('dev-ws1'), false);
  assert.equal(personProjectIsExcludedNamespace('dev-ws1-storybook'), false);

  // Full ensure flow: creates project, deletes stray D project-owner PRTB, creates ONLY u-alex workbench-owner (never project-owner), marks the project's namespace
  const prtbs = [
    { metadata: { name: 'creator-project-owner' }, userName: 'u-admin', roleTemplateName: 'project-owner' },
    { metadata: { name: 'prtb-given' }, userName: 'u-admin', roleTemplateName: 'project-owner' },
  ];
  const deletedPrtbs = [];
  const createdPrtbs = [];
  let marked = null;

  const k8s = async(url, init = {}) => {
    const method = init.method || 'GET';

    if (url === '/api/v1/namespaces/dev-u-u-alex') {
      return { metadata: { name: 'dev-u-u-alex', annotations: {}, labels: {} } };
    }
    if (url.startsWith('/apis/management.cattle.io/v3/namespaces/local/projects?')) {
      return { items: [] };
    }
    if (url === '/apis/management.cattle.io/v3/namespaces/local/projects' && method === 'POST') {
      const req = JSON.parse(init.body);

      assert.equal(req.metadata.annotations[PERSON_PROJECT_CREATOR_RBAC], '{"created":[]}');

      return { ...req, metadata: { ...req.metadata, name: 'p-alex123' } };
    }
    if (url === '/apis/management.cattle.io/v3/namespaces/p-alex123/projectroletemplatebindings' && method === 'GET') {
      return { items: prtbs };
    }
    if (url.startsWith('/apis/management.cattle.io/v3/namespaces/p-alex123/projectroletemplatebindings/') && method === 'DELETE') {
      deletedPrtbs.push(url.split('/').pop());

      return {};
    }
    if (url === '/apis/management.cattle.io/v3/namespaces/p-alex123/projectroletemplatebindings' && method === 'POST') {
      const b = JSON.parse(init.body);

      createdPrtbs.push(b);

      return b;
    }
    if (url === '/api/v1/namespaces/p-alex123' && method === 'PATCH') {
      marked = JSON.parse(init.body);

      return {};
    }
    throw new Error(`unexpected ${ method } ${ url }`);
  };

  const result = await personProjectEnsure({
    k8s, userId: 'u-alex', displayName: 'Alex Chen', pollTimeoutMs: 0,
  });

  assert.equal(result.projectId, 'p-alex123');
  assert.equal(result.fullProjectId, 'local:p-alex123');
  assert.equal(result.backingNamespace, 'p-alex123');
  assert.equal(result.created, true);
  assert.deepEqual(deletedPrtbs, ['creator-project-owner'], 'and not the one somebody gave by hand');
  assert.deepEqual(createdPrtbs.map((b) => [b.userName, b.roleTemplateName]), [
    ['u-alex', 'workbench-owner'],
  ]);
  assert.deepEqual(marked, { metadata: { labels: { [PERSON_PROJECT_OWNER_LABEL]: 'u-alex' } } });
});

test('P5.2 (N=55 Blocker 2): personProjectEnsure polls for status.backingNamespace and uses it for all PRTB calls', async() => {
  assert.equal(personProjectBackingNamespace({ metadata: { name: 'p-6gklz' }, status: { backingNamespace: 'local-p-6gklz' } }), 'local-p-6gklz');
  assert.equal(personProjectBackingNamespace({ metadata: { name: 'p-6gklz' } }), 'p-6gklz');

  let pollCount = 0;
  const slept = [];
  const deletedPrtbs = [];
  const createdPrtbs = [];
  let marked = null;

  const k8s = async(url, init = {}) => {
    const method = init.method || 'GET';

    if (url === '/api/v1/namespaces/dev-u-u-g2f2f') {
      throw Object.assign(new Error('not found'), { status: 404 });
    }
    if (url.startsWith('/apis/management.cattle.io/v3/namespaces/local/projects?')) {
      return { items: [] };
    }
    if (url === '/apis/management.cattle.io/v3/namespaces/local/projects' && method === 'POST') {
      const req = JSON.parse(init.body);

      return { ...req, metadata: { ...req.metadata, name: 'p-6gklz' } };
    }
    if (url === '/apis/management.cattle.io/v3/namespaces/local/projects/p-6gklz' && method === 'GET') {
      pollCount += 1;

      // Populate status.backingNamespace on the 2nd poll (simulating Rancher v2.9+ controller).
      return {
        metadata: { name: 'p-6gklz' },
        spec:     { displayName: 'Workbench: Test B' },
        ...(pollCount >= 2 ? { status: { backingNamespace: 'local-p-6gklz' } } : {}),
      };
    }
    if (url === '/apis/management.cattle.io/v3/namespaces/local-p-6gklz/projectroletemplatebindings' && method === 'GET') {
      return {
        items: [{ metadata: { name: 'creator-project-owner' }, userName: 'u-admin', roleTemplateName: 'project-owner' }],
      };
    }
    if (url === '/apis/management.cattle.io/v3/namespaces/local-p-6gklz/projectroletemplatebindings/creator-project-owner' && method === 'DELETE') {
      deletedPrtbs.push(url);

      return {};
    }
    if (url === '/apis/management.cattle.io/v3/namespaces/local-p-6gklz/projectroletemplatebindings' && method === 'POST') {
      const b = JSON.parse(init.body);

      createdPrtbs.push(b);

      return b;
    }
    if (url === '/api/v1/namespaces/local-p-6gklz' && method === 'PATCH') {
      marked = JSON.parse(init.body);

      return {};
    }
    throw new Error(`unexpected ${ method } ${ url }`);
  };

  const result = await personProjectEnsure({
    k8s,
    userId:         'u-g2f2f',
    displayName:    'Test B',
    pollTimeoutMs:  5000,
    pollIntervalMs: 500,
    sleep:          async(ms) => {
      slept.push(ms);
    },
  });

  assert.equal(pollCount, 2);
  assert.deepEqual(slept, [500, 500]);
  assert.equal(result.projectId, 'p-6gklz');
  assert.equal(result.fullProjectId, 'local:p-6gklz');
  assert.equal(result.backingNamespace, 'local-p-6gklz');
  assert.deepEqual(deletedPrtbs, ['/apis/management.cattle.io/v3/namespaces/local-p-6gklz/projectroletemplatebindings/creator-project-owner']);
  assert.deepEqual(createdPrtbs.map((b) => ({
    ns:          b.metadata.namespace,
    projectName: b.projectName,
    userName:    b.userName,
    role:        b.roleTemplateName,
  })), [
    {
      ns: 'local-p-6gklz', projectName: 'local:p-6gklz', userName: 'u-g2f2f', role: 'workbench-owner',
    },
  ]);
  assert.deepEqual(marked, { metadata: { labels: { [PERSON_PROJECT_OWNER_LABEL]: 'u-g2f2f' } } });
});

test('P5.2 S15 & S16: treeVolumes emits zero hostPath on Pod specs, baseline PSS on workspace namespaces, and deletes PVC before PV', async() => {
  const { volumes, mounts } = treeVolumesPodSpec('ws-demo', { caches: true, objects: true, store: true });

  assert.ok(volumes.length >= 6);
  assert.equal(volumes.length, mounts.length);
  for (const v of volumes) {
    assert.equal(v.hostPath, undefined, `volume ${ v.name } must not use hostPath under baseline PSS`);
    assert.ok(v.persistentVolumeClaim?.claimName, `volume ${ v.name } uses persistentVolumeClaim`);
  }

  const { pvs, pvcs } = treeVolumesObjects({ workspace: 'ws-demo', userId: 'u-alex' });

  assert.equal(pvs.length, pvcs.length);
  for (let i = 0; i < pvs.length; i++) {
    assert.equal(pvs[i].spec.persistentVolumeReclaimPolicy, 'Retain');
    assert.equal(pvs[i].spec.storageClassName, TREE_VOLUMES_STORAGE_CLASS);
    assert.deepEqual(pvs[i].spec.claimRef, { namespace: 'dev-ws-demo', name: pvcs[i].metadata.name });
    assert.equal(pvcs[i].spec.volumeName, pvs[i].metadata.name);
  }

  // The namespace's patch is its provenance alone: baseline PSS follows the pod the workspace runs
  // (tests/pod-security-fit.test.mjs), and its Rancher project its owner (tests/dev-api-workspace-project.test.mjs).
  assert.deepEqual(treeVolumesNamespacePatch({ workspace: 'ws-demo' }), {
    metadata: { labels: { [ADMISSION_CONFIG_MANAGED_BY_LABEL]: ADMISSION_CONFIG_MANAGED_BY_VALUE, 'dev.rancher.io/workspace': 'ws-demo' } },
  });

  // Ensure creates PVs before PVCs; delete deletes PVCs before PVs
  const ops = [];
  const k8s = async(url, init = {}) => {
    ops.push(`${ init.method || 'GET' } ${ url }`);

    return {};
  };

  await treeVolumesEnsure({ k8s, workspace: 'ws-demo' });
  const firstPvcCreate = ops.findIndex((o) => o.includes('/persistentvolumeclaims'));
  const lastPvCreate = ops.findLastIndex((o) => o.includes('/persistentvolumes'));

  assert.ok(lastPvCreate < firstPvcCreate, 'PVs must be created before PVCs');

  ops.length = 0;
  await treeVolumesDelete({ k8s, workspace: 'ws-demo' });
  const lastPvcDelete = ops.findLastIndex((o) => o.includes('/persistentvolumeclaims/'));
  const firstPvDelete = ops.findIndex((o) => o.includes('/persistentvolumes/'));

  assert.ok(lastPvcDelete < firstPvDelete, 'PVCs must be deleted before PVs');
});

// ── P5.6: Downstream dev-api enforcement (S1 downstream) ────────────────────────────────────────

test('P5.6 S1 downstream: routeGuardMode and routeGuardWorkspaceMode default to enforce even when local is false', () => {
  assert.equal(routeGuardMode('', { local: false }), 'enforce');
  assert.equal(routeGuardMode(''), 'enforce');
  assert.equal(routeGuardMode('report', { local: false }), 'report');
  assert.equal(routeGuardMode('', { local: false, byDefault: false }), 'report');

  assert.equal(routeGuardWorkspaceMode('', { local: false }), 'enforce');
  assert.equal(routeGuardWorkspaceMode(''), 'enforce');
  assert.equal(routeGuardWorkspaceMode('compat', { local: false }), 'compat');
  assert.equal(routeGuardWorkspaceMode('', { local: false, byDefault: false }), 'compat');
});

test('P5.6 S1 downstream: downstream HMAC proof mint/verify and guard enforcement', async() => {
  const keys = { current: crypto.randomBytes(32), previous: crypto.randomBytes(32) };
  const now = 1_700_000_000_000;
  const proof = callerClassDownstreamMint({
    crypto, keys, actor: 'registrar-state', cluster: 'c-down-1', at: now, ttlMs: 60_000,
  });

  // Valid proof passes with current key and with rotated previous key
  const claims = callerClassDownstreamVerify({
    crypto, keys, proof, cluster: 'c-down-1', at: now + 1000,
  });

  assert.equal(claims.a, 'registrar-state');
  assert.equal(callerClassDownstreamVerify({
    crypto, keys: { current: crypto.randomBytes(32), previous: keys.current }, proof, cluster: 'c-down-1', at: now + 1000,
  }).a, 'registrar-state');

  // Rejects expired, wrong cluster, tampered signature, wrong key
  assert.throws(() => callerClassDownstreamVerify({
    crypto, keys, proof, cluster: 'c-down-1', at: now + 61_000,
  }), /expired/);
  assert.throws(() => callerClassDownstreamVerify({
    crypto, keys, proof, cluster: 'c-other', at: now + 1000,
  }), /another cluster/);
  assert.throws(() => callerClassDownstreamVerify({
    crypto, keys: { current: crypto.randomBytes(32), previous: null }, proof, cluster: 'c-down-1', at: now + 1000,
  }), /signature/);

  // Simulated downstream dev-api (local: false): unproven -> 401, valid d1 proof -> allowed, bad d1 proof -> 401
  const classifier = callerClassFor({
    pods:             async() => [],
    instance:         async() => null,
    review:           async() => ({ allowed: false }),
    verifyDownstream: ({ proof: p }) => callerClassDownstreamVerify({
      crypto, keys, proof: p, cluster: 'c-down-1', at: now + 1000,
    }),
  });
  const guard = routeGuardFor({
    classify: (req) => classifier.of({ ip: req.ip, proof: req.headers?.['x-dev-proof'] }),
    objectOf: async() => null,
    tables:   () => [[['GET', /^\/workspaces$/, null, 'p']]],
    local:    async() => false,
  });

  const denied = await guard.check({ ip: '10.42.0.99', headers: {} }, 'GET', '/workspaces');

  assert.equal(denied?.status, 401, 'unproven caller on downstream dev-api must get 401');

  const badProof = await guard.check({ ip: '10.42.0.99', headers: { 'x-dev-proof': `${ proof.slice(0, -4) }AAAA` } }, 'GET', '/workspaces');

  assert.equal(badProof?.status, 401, 'invalid downstream proof must get 401');

  const allowed = await guard.check({ ip: '10.42.0.99', headers: { 'x-dev-proof': proof } }, 'GET', '/workspaces');

  assert.equal(allowed, null, 'valid downstream proof passes');
});
