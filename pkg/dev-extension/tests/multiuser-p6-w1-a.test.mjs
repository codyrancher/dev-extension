// Multi-user Phase 6 Wave 1 (Builder A): P6.1 project membership resolver/sync/revocation + P6.2 S31/S20 dev-api half.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PROJECT_MEMBERS_SYNC_EVERY_MS, PROJECT_MEMBERS_ENDED_FILE, PROJECT_MEMBERS_BELL_FILE,
  projectMembersClassifyRole, projectMembersResolveBindings, projectMembersLoadAll,
  projectMembersCallerRole, projectMembersSharedTreesFor, projectMembersMarkEndedTranscripts,
  projectMembersBellText, projectMembersSync,
} from '../dev-api/project-members.mjs';
import {
  COLLAB_EXEC_KIND, COLLAB_EXEC_CONTAINER, COLLAB_EXEC_IMAGE, COLLAB_EXEC_GID, COLLAB_EXEC_FS_GROUP, COLLAB_EXEC_UID_MIN, COLLAB_EXEC_UID_SPAN, COLLAB_EXEC_WS_SA,
  collabExecHash, collabExecUid, collabExecDeploymentName, collabExecDeployment,
  collabExecEnsure, collabExecRemove, collabExecPodFor, collabExecReconcileStaleEditBindings,
} from '../dev-api/collab-exec.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverSrc = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');

function fakeInst(name, owner, extra = {}) {
  return {
    metadata: {
      name,
      labels: {
        'dev.rancher.io/owner':     owner,
        'dev.rancher.io/cluster':   'local',
        'dev.rancher.io/workspace': name,
        ...(extra.labels || {}),
      },
    },
    spec: {
      app:       extra.app || 'lte-workspace',
      namespace: extra.namespace || `dev-${ name }`,
    },
  };
}

test('P6.1: classifies workbench roles and legacy stock roles (N2.10), granting zero Workbench access to stock roles (S13)', () => {
  assert.equal(projectMembersClassifyRole('workbench-owner'), 'owner');
  assert.equal(projectMembersClassifyRole('workbench-collaborator'), 'collaborator');
  assert.equal(projectMembersClassifyRole('workbench-viewer'), 'viewer');
  assert.equal(projectMembersClassifyRole('project-member'), 'stock-member');
  assert.equal(projectMembersClassifyRole('project-owner'), 'stock-owner');
  assert.equal(projectMembersClassifyRole('read-only'), 'stock-readonly');
  assert.equal(projectMembersClassifyRole('unknown-role'), 'other');

  const resolved = projectMembersResolveBindings({
    ownerUserId:      'u-alice',
    projectId:        'p-alice',
    backingNamespace: 'local-p-alice',
    prtbs:            [
      { metadata: { name: 'wb-owner' }, userName: 'u-alice', roleTemplateName: 'workbench-owner' },
      { metadata: { name: 'legacy-owner' }, userName: 'u-alice', roleTemplateName: 'project-owner' },
      { metadata: { name: 'b-collab' }, userName: 'u-bob', roleTemplateName: 'workbench-collaborator' },
      { metadata: { name: 'v-viewer' }, userName: 'u-vera', roleTemplateName: 'workbench-viewer' },
      { metadata: { name: 's-member' }, userName: 'u-stock', roleTemplateName: 'project-member' },
      { metadata: { name: 'deleting' }, userName: 'u-gone', roleTemplateName: 'workbench-collaborator', metadata: { name: 'deleting', deletionTimestamp: '2026-12-13T00:00:00Z' } },
    ],
  });

  // Owner's own bindings excluded from non-owner members list.
  assert.equal(resolved.members.some((m) => m.userId === 'u-alice'), false);
  assert.deepEqual(resolved.collaborators, ['u-bob']);
  assert.deepEqual(resolved.viewers, ['u-vera']);
  assert.equal(resolved.stockMembers.length, 1);
  assert.equal(resolved.stockMembers[0].userId, 'u-stock');
  assert.equal(resolved.stockMembers[0].role, 'none', 'stock role grants zero Workbench access (S13)');
  assert.equal(resolved.stockMembers[0].stockRoles[0].kind, 'stock-member');
});

test('P6.1: projectMembersLoadAll reads the PRTBs that name a project and projectMembersCallerRole enforces N3.2 & §8.4', async() => {
  const PRTBS = '/apis/management.cattle.io/v3/projectroletemplatebindings';
  const at = (name, binding, namespace = 'local-p-12345') => ({ metadata: { name, namespace }, projectName: 'local:p-12345', ...binding });
  const k8s = async(url) => {
    if (url.includes('/projects?')) {
      return {
        items: [{
          metadata: { name: 'p-12345', labels: { 'dev.rancher.io/kind': 'person-project', 'dev.rancher.io/user': 'u-alice' } },
          status:   { backingNamespace: 'local-p-12345' },
        }],
      };
    }
    if (url === `${ PRTBS }?limit=500`) {
      return {
        metadata: { continue: 'the/rest' },
        items:    [
          at('b1', { userName: 'u-alice', roleTemplateName: 'workbench-owner' }),
          at('b2', { userName: 'u-bob', roleTemplateName: 'workbench-collaborator' }),
          at('b3', { userName: 'u-vera', roleTemplateName: 'workbench-viewer' }),
        ],
      };
    }
    if (url === `${ PRTBS }?limit=500&continue=the%2Frest`) {
      return {
        metadata: {},
        items:    [
          at('b4', { userName: 'u-stock', roleTemplateName: 'project-member' }),
          // Made by hand in another project's namespace, where S28 lets it pass (V70).
          at('b5', { userName: 'u-stray', roleTemplateName: 'project-owner' }, 'local-p-other'),
          at('b6', { userName: 'u-other', roleTemplateName: 'workbench-collaborator' }, 'local-p-other'),
          at('b7', { userName: 'u-far', roleTemplateName: 'project-member', projectName: 'c-m-1:p-12345' }),
          at('b8', { userName: 'u-near', roleTemplateName: 'project-member', projectName: 'local:p-other' }),
        ],
      };
    }

    return { items: [] };
  };

  const memberships = await projectMembersLoadAll({ k8s, records: [{ userId: 'u-alice', state: 'active' }] });

  assert.deepEqual(memberships.byOwnerUserId.get('u-alice').members.map((m) => [m.userId, m.role]), [['u-bob', 'collaborator'], ['u-stock', 'none'], ['u-stray', 'none'], ['u-vera', 'viewer']]);
  // Shown like any other with one of Rancher's own roles, with where it is: that is what removes it.
  assert.deepEqual(
    memberships.byOwnerUserId.get('u-alice').stockMembers.map((m) => m.stockRoles.map((r) => [m.userId, r.kind, r.namespace, r.bindingName])).flat(),
    [['u-stock', 'stock-member', 'local-p-12345', 'b4'], ['u-stray', 'stock-owner', 'local-p-other', 'b5']],
  );
  const ws = { name: 'lte-ws1', owner: 'local---u-alice' };

  assert.equal(projectMembersCallerRole({ caller: { username: 'u-alice', names: ['local---u-alice'] }, workspace: ws, memberships }), 'owner');
  assert.equal(projectMembersCallerRole({ caller: { username: 'u-bob', names: ['local---u-bob'] }, workspace: ws, memberships }), 'collaborator');
  assert.equal(projectMembersCallerRole({ caller: { username: 'u-vera', names: ['local---u-vera'] }, workspace: ws, memberships }), 'viewer');
  assert.equal(projectMembersCallerRole({ caller: { username: 'u-stock', names: ['local---u-stock'] }, workspace: ws, memberships }), 'none', 'stock member has no access');
  assert.equal(projectMembersCallerRole({ caller: { username: 'u-other', names: ['local---u-other'] }, workspace: ws, memberships }), 'none', 'a Workbench role given in another project\'s namespace is none');
  assert.equal(projectMembersCallerRole({ caller: { username: 'u-admin', admin: true }, workspace: ws, memberships }), 'admin');

  // Owner removed (§8.4): collaborator downgrades to viewer.
  assert.equal(projectMembersCallerRole({
    caller: { username: 'u-bob', names: ['local---u-bob'] }, workspace: ws, memberships, ownerState: 'removed',
  }), 'viewer');

  // Private workspace (N3.2): only owner gets 'owner'; collaborator, viewer, stock member, admin get 'none'.
  const privWs = { name: 'hooks', owner: 'local---u-alice', labels: { 'dev.rancher.io/kind': 'private-workspace' } };

  assert.equal(projectMembersCallerRole({ caller: { username: 'u-alice', names: ['local---u-alice'] }, workspace: privWs, memberships }), 'owner');
  assert.equal(projectMembersCallerRole({ caller: { username: 'u-bob', names: ['local---u-bob'] }, workspace: privWs, memberships }), 'none');
  assert.equal(projectMembersCallerRole({ caller: { username: 'u-admin', admin: true }, workspace: privWs, memberships }), 'none');
});

test('P6.1: projectMembersSharedTreesFor mounts only shared workspaces, never hooks or private workspaces (N3.2, N3.3)', () => {
  const entry = projectMembersResolveBindings({
    ownerUserId: 'u-alice',
    prtbs:       [{ metadata: { name: 'b' }, userName: 'u-bob', roleTemplateName: 'workbench-collaborator' }],
  });
  const memberships = { byOwner: new Map([[entry.owner, entry]]) };
  const instances = [
    fakeInst('lte-ws1', 'local---u-alice'),
    fakeInst('lte-ws2', 'local---u-alice'),
    fakeInst('hooks', 'local---u-alice', { labels: { 'dev.rancher.io/kind': 'private-workspace' } }),
    fakeInst('lte-priv', 'local---u-alice', { labels: { 'dev.rancher.io/kind': 'private-workspace' } }),
    fakeInst('lte-live', 'local---u-alice'),
    fakeInst('lte-prev', 'local---u-alice', { app: 'dashboard-preview' }),
  ];

  assert.deepEqual(projectMembersSharedTreesFor({ userId: 'u-bob', memberships, instances }), ['lte-ws1', 'lte-ws2']);
  assert.deepEqual(projectMembersSharedTreesFor({ userId: 'u-vera', memberships, instances }), []);
});

test('P6.1: sync makes the collab-exec Deployment, then revokes/downgrades ending conversations without deleting B transcripts (N2.8)', async() => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'p6-w1-a-home-'));
  const transcriptFile = path.join(tmpHome, 'conversations', 'conv-b-1.jsonl');

  fs.mkdirSync(path.dirname(transcriptFile), { recursive: true });
  fs.writeFileSync(transcriptFile, '{"type":"user","text":"keep me"}\n', 'utf8');

  try {
    const store = new Map();
    const k8s = async(url, init = {}) => {
      const method = init.method || 'GET';

      if (method === 'POST') {
        const body = JSON.parse(init.body);
        const key = `${ url }/${ body.metadata.name }`;

        if (store.has(key)) {
          throw Object.assign(new Error('exists'), { status: 409 });
        }
        store.set(key, body);

        return body;
      }
      if (method === 'DELETE') {
        if (!store.has(url)) {
          throw Object.assign(new Error('not found'), { status: 404 });
        }
        store.delete(url);

        return {};
      }
      if (url.includes('?labelSelector=')) {
        // Of every namespace.
        return { items: [...store.entries()].filter(([k]) => k.includes(`/${ url.split('?')[0].split('/').pop() }/`)).map(([, v]) => v) };
      }
      if (store.has(url)) {
        return store.get(url);
      }
      const items = [...store.entries()].filter(([k]) => k.startsWith(`${ url }/`)).map(([, v]) => v);

      if (url.endsWith('/rolebindings') || url.endsWith('/deployments')) {
        return { items };
      }
      throw Object.assign(new Error(`404 ${ url }`), { status: 404 });
    };

    const instances = [fakeInst('lte-ws1', 'local---u-alice')];
    const m1 = projectMembersResolveBindings({
      ownerUserId: 'u-alice',
      prtbs:       [{ metadata: { name: 'b-collab' }, userName: 'u-bob', roleTemplateName: 'workbench-collaborator' }],
    });
    const snap1 = { byOwner: new Map([[m1.owner, m1]]) };

    const records = [{ userId: 'u-bob', owner: 'local---u-bob', state: 'active' }];
    const bobs = `/apis/apps/v1/namespaces/dev-lte-ws1/deployments/${ collabExecDeploymentName('lte-ws1', 'u-bob') }`;

    // Step 1: initial sync creates <ws>-u-<hash> Deployment.
    await projectMembersSync({
      k8s, memberships: snap1, instances, records,
    });
    assert.ok(store.has(bobs));

    // Step 2: downgrade Bob from collaborator to viewer -> ends running conversations, marks endedByShare, deletes Deployment, writes audit + bell.
    const m2 = projectMembersResolveBindings({
      ownerUserId: 'u-alice',
      prtbs:       [{ metadata: { name: 'b-view' }, userName: 'u-bob', roleTemplateName: 'workbench-viewer' }],
    });
    const snap2 = { byOwner: new Map([[m2.owner, m2]]) };
    const endedIds = [];
    const audits = [];

    const r2 = await projectMembersSync({
      k8s,
      fs,
      path,
      memberships:       snap2,
      prevMemberships:   snap1,
      instances,
      records,
      displayNameOf:     () => 'Alex Chen',
      homeOf:            () => tmpHome,
      conversationsOf:   async() => (endedIds.length ? [] : [{ id: 'conv-b-1', workspace: 'lte-ws1', title: 'Fix the list', cli: 'agy' }]),
      endConversations:  async({ userId }, ids) => {
        endedIds.push([userId, ...ids]);

        return { ended: ids, why: '' };
      },
      audit: (e) => audits.push(e),
      now:   () => '2026-12-13T01:00:00.000Z',
    });

    assert.deepEqual(endedIds, [['u-bob', 'conv-b-1']]);
    assert.ok(!store.has(bobs));
    assert.equal(r2.revocations.length, 1);
    assert.equal(r2.revocations[0].kind, 'downgraded');
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, 'share-revoke');

    // N2.8: B's transcript file is untouched, and ended-by-share.json records endedByShare metadata.
    assert.equal(fs.existsSync(transcriptFile), true, 'B transcript must never be deleted (N2.8)');
    const endedMeta = JSON.parse(fs.readFileSync(path.join(tmpHome, PROJECT_MEMBERS_ENDED_FILE), 'utf8'));

    assert.deepEqual(endedMeta['conv-b-1'], {
      kind:      'downgraded',
      owner:     'local---u-alice',
      ownerName: 'Alex Chen',
      workspace: 'lte-ws1',
      title:     'Fix the list',
      cli:       'agy',
      at:        '2026-12-13T01:00:00.000Z',
    });
    const bell = JSON.parse(fs.readFileSync(path.join(tmpHome, PROJECT_MEMBERS_BELL_FILE), 'utf8'));

    assert.equal(bell.length, 1);
    assert.equal(bell[0].kind, 'downgraded');
    assert.equal(bell[0].text, projectMembersBellText({ kind: 'downgraded', ownerName: 'Alex Chen', endedCount: 1 }));

    // Step 3: remove Bob completely -> writes 'removed' bell item & audit.
    const m3 = projectMembersResolveBindings({ ownerUserId: 'u-alice', prtbs: [] });
    const snap3 = { byOwner: new Map([[m3.owner, m3]]) };
    const r3 = await projectMembersSync({
      k8s,
      fs,
      path,
      memberships:     snap3,
      prevMemberships: snap2,
      instances,
      records,
      displayNameOf:   () => 'Alex Chen',
      homeOf:          () => tmpHome,
      audit:           (e) => audits.push(e),
      now:             () => '2026-12-13T01:05:00.000Z',
    });

    assert.equal(r3.revocations.length, 1);
    assert.equal(r3.revocations[0].kind, 'removed');
    assert.equal(audits.length, 2);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('P6.2 S20: collabExecDeployment creates <ws>-u-<hash> with deterministic non-1000 UID, gid 1000, automountServiceAccountToken: false, PVC tree', () => {
  const uidBob = collabExecUid('u-bob');
  const uidCarol = collabExecUid('u-carol');

  assert.equal(uidBob, collabExecUid('u-bob'), 'UID must be deterministic');
  assert.ok(uidBob >= COLLAB_EXEC_UID_MIN && uidBob < COLLAB_EXEC_UID_MIN + COLLAB_EXEC_UID_SPAN);
  assert.notEqual(uidBob, 1000);
  assert.notEqual(uidBob, 0);
  assert.notEqual(uidBob, uidCarol);

  const dep = collabExecDeployment({ workspace: 'lte-ws1', userId: 'u-bob', owner: 'local---u-alice' });

  assert.equal(dep.metadata.name, `lte-ws1-u-${ collabExecHash('u-bob') }`);
  assert.equal(dep.metadata.namespace, 'dev-lte-ws1');
  assert.equal(dep.metadata.labels['dev.rancher.io/kind'], COLLAB_EXEC_KIND);
  const podSpec = dep.spec.template.spec;

  assert.equal(podSpec.serviceAccountName, COLLAB_EXEC_WS_SA, 'collab exec pod uses dev-workspace SA');
  assert.equal(podSpec.automountServiceAccountToken, false, 'S31: no SA token mounted');
  assert.equal(podSpec.hostNetwork, false);
  assert.equal(podSpec.securityContext.runAsNonRoot, true);
  assert.equal(podSpec.securityContext.runAsUser, uidBob);
  assert.equal(podSpec.securityContext.runAsGroup, COLLAB_EXEC_GID);
  assert.equal(podSpec.securityContext.fsGroup, COLLAB_EXEC_FS_GROUP);
  const extVol = podSpec.volumes.find((v) => v.name === 'ext-api-token');

  assert.deepEqual(extVol, {
    name:      'ext-api-token',
    projected: {
      sources: [{
        serviceAccountToken: {
          audience:          'external-services-api',
          expirationSeconds: 3600,
          path:              'token',
        },
      }],
    },
  });
  const c = podSpec.containers[0];
  const extMount = c.volumeMounts.find((m) => m.name === 'ext-api-token');

  assert.deepEqual(extMount, {
    name:      'ext-api-token',
    mountPath: '/var/run/secrets/external-services-api',
    readOnly:  true,
  });

  assert.equal(COLLAB_EXEC_CONTAINER, 'workspace');
  assert.equal(c.name, 'workspace');
  assert.equal(c.securityContext.runAsUser, uidBob);
  assert.equal(c.securityContext.runAsGroup, COLLAB_EXEC_GID);
  assert.equal(c.securityContext.allowPrivilegeEscalation, false);
  assert.deepEqual(c.securityContext.capabilities, { drop: ['ALL'] });
  assert.ok(podSpec.volumes.some((v) => v.persistentVolumeClaim?.claimName === 'ws-tree-lte-ws1'));
  assert.equal(podSpec.volumes.some((v) => Boolean(v.hostPath)), false, 'zero hostPath under baseline PSS');
});

test('P6.2 S31: server.mjs wsFinishNamespace never creates ClusterRole/edit RoleBinding and reconciler deletes stale ones', async() => {
  const start = serverSrc.indexOf('async function wsFinishNamespace(');
  const finishBody = serverSrc.slice(start, serverSrc.indexOf('\n}\n', start) + 3);

  assert.doesNotMatch(finishBody, /create\([^)]*rolebindings/, 'wsFinishNamespace must not create edit RoleBinding (S31)');
  assert.match(finishBody, /staleRb\?\.roleRef\?\.kind === 'ClusterRole' && staleRb\?\.roleRef\?\.name === 'edit'/);

  const deleted = [];
  const k8s = async(url, init = {}) => {
    if (init.method === 'DELETE') {
      deleted.push(url);

      return {};
    }
    if (url === '/apis/rbac.authorization.k8s.io/v1/namespaces/dev-lte-ws1/rolebindings/dev-workspace') {
      return { roleRef: { kind: 'ClusterRole', name: 'edit' } };
    }
    if (url === '/apis/rbac.authorization.k8s.io/v1/namespaces/dev-lte-ws2/rolebindings/dev-workspace') {
      return { roleRef: { kind: 'Role', name: 'something-else' } };
    }
    throw Object.assign(new Error('not found'), { status: 404 });
  };

  const res = await collabExecReconcileStaleEditBindings({
    k8s,
    namespaces: ['dev-lte-ws1', 'dev-lte-ws2', 'dev-system', 'dev-u-alice', 'dev-lte-live', 'dev-x-rancher'],
  });

  assert.equal(res.checked, 2);
  assert.deepEqual(res.deleted, ['dev-lte-ws1/dev-workspace']);
  assert.deepEqual(deleted, ['/apis/rbac.authorization.k8s.io/v1/namespaces/dev-lte-ws1/rolebindings/dev-workspace']);
});

test('P6.2: collabExecPodFor resolves running collaborator pod and server.mjs wires proofs + 60 s sync loop', async() => {
  const deployName = collabExecDeploymentName('lte-ws1', 'u-bob');
  const k8s = async(url) => {
    if (url.includes('/pods?')) {
      return { items: [{ metadata: { name: `${ deployName }-7f9d-abc` }, status: { phase: 'Running' } }] };
    }

    return { items: [] };
  };
  const target = await collabExecPodFor({ k8s, workspace: 'lte-ws1', userId: 'u-bob' });

  assert.equal(target.execDeploy, deployName);
  assert.equal(target.execPod, `${ deployName }-7f9d-abc`);
  assert.equal(target.uid, collabExecUid('u-bob'));

  assert.equal(PROJECT_MEMBERS_SYNC_EVERY_MS, 60_000);
  assert.match(serverSrc, /projectMembersSyncRun\(\)/);
  assert.match(serverSrc, /collabExecReconcileEditRun\(\)/);
  assert.match(serverSrc, /execDeploy:\s*execTarget\.execDeploy/);
  assert.match(serverSrc, /execPod:\s*execTarget\.execDeploy/);
  assert.match(serverSrc, /execPodName:\s*execTarget\.execPod/);
});

test('N=60 Blocker 1: collabExecEnsure uses workspace container image from deploy/dev-<ws>', async() => {
  let posted = null;
  const k8sWithWs = async(url, init = {}) => {
    if (init.method === 'POST') {
      posted = JSON.parse(init.body);

      return posted;
    }
    if (url === '/apis/apps/v1/namespaces/dev-lte-ws1/deployments/dev-lte-ws1') {
      return {
        spec: {
          template: {
            spec: {
              containers: [
                { name: 'sidecar', image: 'busybox:latest' },
                { name: 'workspace', image: 'ghcr.io/rancher/dev-workspace@sha256:abc123' },
              ],
            },
          },
        },
      };
    }
    throw Object.assign(new Error('not found'), { status: 404 });
  };

  await collabExecEnsure({ k8s: k8sWithWs, workspace: 'lte-ws1', userId: 'u-bob', owner: 'local---u-alice' });
  assert.equal(posted.spec.template.spec.containers[0].name, 'workspace');
  assert.equal(posted.spec.template.spec.containers[0].image, 'ghcr.io/rancher/dev-workspace@sha256:abc123');

  // Fallback to COLLAB_EXEC_IMAGE when deploy/dev-<ws> is absent.
  posted = null;
  const k8sFallback = async(_url, init = {}) => {
    if (init.method === 'POST') {
      posted = JSON.parse(init.body);

      return posted;
    }
    throw Object.assign(new Error('not found'), { status: 404 });
  };

  await collabExecEnsure({ k8s: k8sFallback, workspace: 'lte-ws1', userId: 'u-bob', owner: 'local---u-alice' });
  assert.equal(posted.spec.template.spec.containers[0].image, COLLAB_EXEC_IMAGE);
});
