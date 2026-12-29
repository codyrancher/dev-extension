import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ADMISSION_CONFIG_MAP,
  ADMISSION_CONFIG_MANAGED_BY_LABEL, ADMISSION_CONFIG_MANAGED_BY_VALUE, ADMISSION_CONFIG_WORKSPACE_LABEL,
  admissionConfigMapBody, admissionConfigParse, admissionConfigSync,
  admissionConfigNamespaceProvenance,
} from '../dev-api/admission-config.mjs';
import {
  PERSON_PROJECT_ANNOTATION, PERSON_PROJECT_CREATOR_RBAC,
  personProjectBackingNamespace, personProjectDisplayName, personProjectIsExcludedNamespace, personProjectAssertUnprojected,
  personProjectBody, personProjectEnsure,
} from '../dev-api/person-project.mjs';
import {
  TREE_VOLUMES_STORAGE_CLASS,
  treeVolumesObjects, treeVolumesPodSpec, treeVolumesNamespacePatch, treeVolumesEnsure, treeVolumesDelete,
} from '../dev-api/tree-volumes.mjs';
import {
  callerClassPlace, callerClassFor, callerClassDownstreamMint, callerClassDownstreamVerify,
} from '../dev-api/caller-class.mjs';
import {
  routeGuardMode, routeGuardWorkspaceMode, routeGuardFor,
} from '../dev-api/route-guard.mjs';
import {
  WORKBENCH_ELSEWHERE_REFUSAL, WORKBENCH_NAMESPACES_POLICY, WORKBENCH_NAMESPACES_REFUSAL, WORKBENCH_ROLES_POLICY, WORKBENCH_ROLES_REFUSAL,
  workbenchAccessObjects,
} from '../ui-aggregator-install.mjs';
import {
  askNamespaces, askRoles, workbenchNamespacesBinding, workbenchNamespacesPolicy, workbenchRolesBinding, workbenchRolesPolicy,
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

test('P5.1 S28: policy manifest uses exact Designer §2.3 name and refusal sentence', () => {
  const [policy, binding] = [workbenchRolesPolicy, workbenchRolesBinding];

  assert.equal(policy.apiVersion, 'admissionregistration.k8s.io/v1');
  assert.equal(policy.kind, 'ValidatingAdmissionPolicy');
  assert.equal(policy.metadata.name, 'workbench-roles.dev.rancher.io');
  assert.equal(policy.spec.validations[0].message, 'This is a Workbench project, so it shares only through Workbench roles. Choose Workbench viewer or Workbench collaborator.');
  assert.equal(binding.kind, 'ValidatingAdmissionPolicyBinding');
  assert.equal(binding.metadata.name, WORKBENCH_ROLES_POLICY);
  assert.equal(binding.spec.policyName, WORKBENCH_ROLES_POLICY);
  assert.deepEqual(binding.spec.validationActions, ['Deny']);
  assert.equal(binding.spec.paramRef.name, ADMISSION_CONFIG_MAP);
  // Verify S28 CEL extracts bare project id from `local:p-...` and checks flat `project.<id>` key in params.data
  const vars = Object.fromEntries(policy.spec.variables.map((v) => [v.name, v.expression]));

  assert.match(vars.pid, /contains\(':'\).*split\(':'\)\[1\]/);
  assert.equal(vars.projectKey, "'project.' + variables.pid");
  assert.match(vars.isWorkbench, /variables\.projectKey in params\.data/);
  assert.match(vars.isOwner, /params\.data\[variables\.projectKey\] == variables\.user/);
});

test('P5.1 S28: CEL evaluator enforces Workbench roles on Workbench projects', () => {
  const params = admissionConfigMapBody({ projects: { 'local:p-alex': 'u-alex', 'local:p-6gklz': 'u-4xw7c' }, admins: ['u-admin'] });

  // Flat ConfigMap keys are written alongside JSON `projects` with `<cluster>:` stripped (N=56 Blocker 1)
  assert.equal(params.data['project.p-alex'], 'u-alex');
  assert.equal(params.data['project.p-6gklz'], 'u-4xw7c');
  assert.equal(params.data['project.local:p-6gklz'], undefined);

  // Refused for another user B (even when requested by admin D or owner A)
  for (const [actor, role] of [
    ['u-admin', 'project-member'],
    ['u-alex', 'project-owner'],
    ['u-alex', 'read-only'],
    ['u-alex', 'workbench-owner'],
  ]) {
    const res = askRoles({
      object:  { projectName: 'local:p-alex', roleTemplateName: role, userName: 'u-bo' },
      request: { operation: 'CREATE', namespace: 'local-p-alex', userInfo: { username: actor, groups: ['system:authenticated'] } },
      params,
    });

    assert.equal(res.allowed, false, `${ actor } adding u-bo as ${ role } must be refused`);
    assert.equal(res.message, WORKBENCH_ROLES_REFUSAL);
  }

  // N=56 Blocker 1: explicitly verify local:p-6gklz denies project-owner and project-member for non-owner
  for (const role of ['project-owner', 'project-member']) {
    const denied = askRoles({
      object:  { projectName: 'local:p-6gklz', roleTemplateName: role, userName: 'u-g2f2f' },
      request: { operation: 'CREATE', namespace: 'local-p-alex', userInfo: { username: 'u-admin', groups: ['system:authenticated'] } },
      params,
    });

    assert.equal(denied.allowed, false, `local:p-6gklz must deny ${ role } for non-owner`);
    assert.equal(denied.message, WORKBENCH_ROLES_REFUSAL);
  }

  // Allowed for B: workbench-viewer and workbench-collaborator
  for (const role of ['workbench-viewer', 'workbench-collaborator']) {
    const res = askRoles({
      object:  { projectName: 'local:p-alex', roleTemplateName: role, userName: 'u-bo' },
      request: { operation: 'CREATE', namespace: 'local-p-alex', userInfo: { username: 'u-alex', groups: ['system:authenticated'] } },
      params,
    });

    assert.equal(res.allowed, true, `u-bo as ${ role } must be allowed`);
  }

  // Allowed for owner's own project-owner / workbench-owner
  for (const role of ['project-owner', 'workbench-owner']) {
    const res = askRoles({
      object:  { projectName: 'local:p-alex', roleTemplateName: role, userName: 'u-alex' },
      request: { operation: 'CREATE', namespace: 'local-p-alex', userInfo: { username: 'system:serviceaccount:dev-system:dev-api', groups: [] } },
      params,
    });

    assert.equal(res.allowed, true, `owner u-alex as ${ role } must be allowed`);
  }

  // Non-Workbench project is unaffected
  const other = askRoles({
    object:  { projectName: 'local:p-other', roleTemplateName: 'project-member', userName: 'u-bo' },
    request: { operation: 'CREATE', namespace: 'local-p-alex', userInfo: { username: 'u-admin', groups: [] } },
    params,
  });

  assert.equal(other.allowed, true);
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
  const params = admissionConfigMapBody({ projects: { 'local:p-alex': 'u-alex', 'local:p-bo': 'u-bo' }, admins: [] });
  const asked = (role, projectName, namespace, operation = 'CREATE') => askRoles({
    object: { projectName, roleTemplateName: role, userName: 'u-cam' }, request: { operation, namespace, userInfo: { username: 'u-bo', groups: [] } }, params,
  });

  // Bo works in Alex's project, so holds there what they would give, and may write bindings where their own project is.
  for (const role of ['workbench-viewer', 'workbench-collaborator']) {
    for (const namespace of ['local-p-bo', 'dev-lte-one']) {
      assert.deepEqual(asked(role, 'local:p-alex', namespace), { allowed: false, message: WORKBENCH_ELSEWHERE_REFUSAL }, `${ role } from ${ namespace }`);
    }
    assert.equal(asked(role, 'local:p-bo', 'local-p-bo').allowed, true);
  }
  assert.equal(asked('project-member', 'local:p-bo', 'dev-lte-one').message, WORKBENCH_ROLES_REFUSAL, 'nor their own with another role');
  // An older Rancher's namespace is the project's name, another cluster's has that cluster's.
  assert.equal(asked('workbench-viewer', 'local:p-bo', 'p-bo').allowed, true);
  assert.equal(asked('workbench-viewer', 'c-m-1:p-2', 'c-m-1-p-2').allowed, true);
  // Rancher finishes with one that is there already, wherever it is, and a role of Rancher's own is none of ours.
  assert.equal(asked('workbench-viewer', 'local:p-alex', 'dev-lte-one', 'UPDATE').allowed, true);
  assert.equal(asked('project-member', 'local:p-other', 'elsewhere').allowed, true);
});

test('P5.1 S29: policy manifest and CEL evaluator block non-Workbench dev-* and dev.rancher.io/* namespaces', () => {
  const [policy, binding] = [workbenchNamespacesPolicy, workbenchNamespacesBinding];

  assert.equal(policy.metadata.name, WORKBENCH_NAMESPACES_POLICY);
  assert.equal(binding.spec.policyName, WORKBENCH_NAMESPACES_POLICY);

  const params = admissionConfigMapBody({ projects: {}, admins: ['u-admin'] });

  // Standard user C refused for dev-* name, dev.rancher.io/* label, or dev.rancher.io/* annotation
  for (const object of [
    { metadata: { name: 'dev-fake' } },
    { metadata: { name: 'ordinary', labels: { 'dev.rancher.io/workspace': 'x' } } },
    { metadata: { name: 'ordinary', annotations: { 'dev.rancher.io/owner': 'local---u-c' } } },
  ]) {
    const res = askNamespaces({
      object,
      request: { userInfo: { username: 'u-cam', groups: ['system:authenticated'] } },
      params,
    });

    assert.equal(res.allowed, false);
    assert.equal(res.message, WORKBENCH_NAMESPACES_REFUSAL);
  }

  // Standard user C allowed on ordinary namespace without dev.rancher.io/*
  assert.equal(askNamespaces({
    object:  { metadata: { name: 'my-app', labels: { env: 'dev' } } },
    request: { userInfo: { username: 'u-cam', groups: ['system:authenticated'] } },
    params,
  }).allowed, true);

  // Allowed actors: dev-api, Fleet agent, admin, system:masters
  for (const userInfo of [
    { username: 'system:serviceaccount:dev-system:dev-api', groups: [] },
    { username: 'system:serviceaccount:cattle-fleet-local-system:fleet-agent', groups: [] },
    { username: 'u-admin', groups: ['system:authenticated'] },
    { username: 'kube-admin', groups: ['system:masters'] },
  ]) {
    assert.equal(askNamespaces({
      object:  { metadata: { name: 'dev-ws1' } },
      request: { userInfo },
      params,
    }).allowed, true);
  }
});

test('P5.1: admissionConfigSync creates, skips identical, and patches on change', async() => {
  const store = new Map();
  const calls = [];
  const k8s = async(url, init = {}) => {
    const method = init.method || 'GET';

    calls.push(`${ method } ${ url }`);
    if (method === 'GET') {
      if (!store.has(url)) {
        throw Object.assign(new Error('not found'), { status: 404 });
      }

      return store.get(url);
    }
    if (method === 'POST') {
      const body = JSON.parse(init.body);

      store.set(`${ url }/${ body.metadata.name }`, body);

      return body;
    }
    if (method === 'PATCH') {
      const held = store.get(url);
      const patch = JSON.parse(init.body);
      const nextData = { ...held.data };

      for (const [k, v] of Object.entries(patch.data || {})) {
        if (v === null) {
          delete nextData[k];
        } else {
          nextData[k] = v;
        }
      }
      const next = { ...held, data: nextData };

      store.set(url, next);

      return next;
    }
    throw new Error(`unexpected ${ method }`);
  };

  const r1 = await admissionConfigSync({ k8s, projects: { 'local:p-1': 'u-a' }, admins: ['u-d'] });

  assert.deepEqual(r1, { wrote: true, created: true });
  const cmUrl = `/api/v1/namespaces/dev-system/configmaps/${ ADMISSION_CONFIG_MAP }`;

  assert.equal(store.get(cmUrl).data['project.p-1'], 'u-a');
  assert.equal(store.get(cmUrl).data['project.local:p-1'], undefined);
  const r2 = await admissionConfigSync({ k8s, projects: { 'p-1': 'u-a' }, admins: ['u-d'] });

  assert.deepEqual(r2, { wrote: false, created: false });
  const r3 = await admissionConfigSync({ k8s, projects: { 'p-1': 'u-a', 'local:p-2': 'u-c' }, admins: ['u-d'] });

  assert.deepEqual(r3, { wrote: true, created: false });
  assert.equal(store.get(cmUrl).data['project.p-1'], 'u-a');
  assert.equal(store.get(cmUrl).data['project.p-2'], 'u-c');
  assert.deepEqual(admissionConfigParse(store.get(cmUrl)).projects, { 'p-1': 'u-a', 'p-2': 'u-c' });

  // Added to, never written over: a project out of the map is one Rancher's own sharing works on again.
  assert.deepEqual(await admissionConfigSync({ k8s, projects: { 'p-3': 'u-e' } }), { wrote: true, created: false });
  assert.deepEqual(admissionConfigParse(store.get(cmUrl)), { projects: { 'p-1': 'u-a', 'p-2': 'u-c', 'p-3': 'u-e' }, admins: ['u-d'] });

  // Another's project written between the read and the write is kept: the write is refused, and made again over it.
  let between = true;
  const contended = async(url, init = {}) => {
    if (init.method === 'PATCH' && between) {
      between = false;
      const held = store.get(url);

      store.set(url, { ...held, data: { ...held.data, projects: JSON.stringify({ ...JSON.parse(held.data.projects), 'p-4': 'u-f' }), 'project.p-4': 'u-f' } });
      throw Object.assign(new Error('the object has been modified'), { status: 409 });
    }

    return k8s(url, init);
  };

  await admissionConfigSync({ k8s: contended, projects: { 'p-5': 'u-g' } });
  assert.deepEqual(Object.keys(admissionConfigParse(store.get(cmUrl)).projects), ['p-1', 'p-2', 'p-3', 'p-4', 'p-5']);

  // And one that cannot be read is not one with nothing in it.
  calls.length = 0;
  await assert.rejects(admissionConfigSync({
    k8s: async(url, init = {}) => {
      if (url === cmUrl && !init.method) {
        throw Object.assign(new Error('no answer'), { status: 503 });
      }

      return k8s(url, init);
    },
    projects: { 'p-6': 'u-h' },
  }), (e) => e.status === 503);
  assert.deepEqual(calls.filter((c) => !c.startsWith('GET')), []);
});

test('P5.1 S29: callerClassPlace rejects unmanaged namespace and wrong-cluster Installation', () => {
  const pod = {
    metadata: { name: 'ws-0', namespace: 'dev-hijack', uid: 'uid-1' },
    status:   { phase: 'Running' },
    spec:     {},
  };
  const instance = {
    metadata: { name: 'hijack', labels: { 'dev.rancher.io/owner': 'local---u-a' } },
    spec:     { namespace: 'dev-hijack', targets: [{ clusterName: 'local' }] },
  };

  // Unmanaged namespace -> unproven
  const unmanaged = callerClassPlace([pod], {
    instance,
    namespaceObj: { metadata: { name: 'dev-hijack', labels: {} } },
    clusterId:    'local',
  });

  assert.equal(unmanaged.class, 'unproven');
  assert.match(unmanaged.why, /lacks Workbench provenance/);

  // Wrong cluster -> unproven
  const wrongCluster = callerClassPlace([pod], {
    instance,
    namespaceObj: { metadata: { name: 'dev-hijack', labels: { [ADMISSION_CONFIG_MANAGED_BY_LABEL]: ADMISSION_CONFIG_MANAGED_BY_VALUE, [ADMISSION_CONFIG_WORKSPACE_LABEL]: 'hijack' } } },
    clusterId:    'c-m-other',
  });

  assert.equal(wrongCluster.class, 'unproven');
  assert.match(wrongCluster.why, /does not target cluster/);

  // Valid provenance + matching cluster -> workspace
  const valid = callerClassPlace([pod], {
    instance,
    namespaceObj: { metadata: { name: 'dev-hijack', labels: { [ADMISSION_CONFIG_MANAGED_BY_LABEL]: ADMISSION_CONFIG_MANAGED_BY_VALUE, [ADMISSION_CONFIG_WORKSPACE_LABEL]: 'hijack' } } },
    clusterId:    'local',
  });

  assert.equal(valid.class, 'workspace');
  assert.equal(valid.workspace, 'hijack');
  assert.equal(admissionConfigNamespaceProvenance({ metadata: { labels: { [ADMISSION_CONFIG_MANAGED_BY_LABEL]: ADMISSION_CONFIG_MANAGED_BY_VALUE, [ADMISSION_CONFIG_WORKSPACE_LABEL]: 'hijack' } } }, 'hijack'), true);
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

  // Full ensure flow: creates project, deletes stray D project-owner PRTB, creates ONLY u-alex workbench-owner (never project-owner), syncs admission CM
  const prtbs = [
    { metadata: { name: 'creator-prtb' }, userName: 'u-admin', roleTemplateName: 'project-owner' },
  ];
  const deletedPrtbs = [];
  const createdPrtbs = [];
  let admissionCm = null;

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
    if (url === `/api/v1/namespaces/dev-system/configmaps/${ ADMISSION_CONFIG_MAP }` && method === 'GET') {
      if (!admissionCm) {
        throw Object.assign(new Error('not found'), { status: 404 });
      }

      return admissionCm;
    }
    if (url === '/api/v1/namespaces/dev-system/configmaps' && method === 'POST') {
      admissionCm = JSON.parse(init.body);

      return admissionCm;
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
  assert.deepEqual(deletedPrtbs, ['creator-prtb']);
  assert.deepEqual(createdPrtbs.map((b) => [b.userName, b.roleTemplateName]), [
    ['u-alex', 'workbench-owner'],
  ]);
  assert.deepEqual(admissionConfigParse(admissionCm).projects, { 'p-alex123': 'u-alex' });
  assert.equal(admissionCm.data['project.p-alex123'], 'u-alex');
});

test('P5.2 (N=55 Blocker 2): personProjectEnsure polls for status.backingNamespace and uses it for all PRTB calls', async() => {
  assert.equal(personProjectBackingNamespace({ metadata: { name: 'p-6gklz' }, status: { backingNamespace: 'local-p-6gklz' } }), 'local-p-6gklz');
  assert.equal(personProjectBackingNamespace({ metadata: { name: 'p-6gklz' } }), 'p-6gklz');

  let pollCount = 0;
  const slept = [];
  const deletedPrtbs = [];
  const createdPrtbs = [];
  let admissionCm = null;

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
        items: [{ metadata: { name: 'stray-admin-prtb' }, userName: 'u-admin', roleTemplateName: 'project-owner' }],
      };
    }
    if (url === '/apis/management.cattle.io/v3/namespaces/local-p-6gklz/projectroletemplatebindings/stray-admin-prtb' && method === 'DELETE') {
      deletedPrtbs.push(url);

      return {};
    }
    if (url === '/apis/management.cattle.io/v3/namespaces/local-p-6gklz/projectroletemplatebindings' && method === 'POST') {
      const b = JSON.parse(init.body);

      createdPrtbs.push(b);

      return b;
    }
    if (url === `/api/v1/namespaces/dev-system/configmaps/${ ADMISSION_CONFIG_MAP }` && method === 'GET') {
      throw Object.assign(new Error('not found'), { status: 404 });
    }
    if (url === '/api/v1/namespaces/dev-system/configmaps' && method === 'POST') {
      admissionCm = JSON.parse(init.body);

      return admissionCm;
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
  assert.deepEqual(deletedPrtbs, ['/apis/management.cattle.io/v3/namespaces/local-p-6gklz/projectroletemplatebindings/stray-admin-prtb']);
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
  assert.deepEqual(admissionConfigParse(admissionCm).projects, { 'p-6gklz': 'u-g2f2f' });
  assert.equal(admissionCm.data['project.p-6gklz'], 'u-g2f2f');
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
