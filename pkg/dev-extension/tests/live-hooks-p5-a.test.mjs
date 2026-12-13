// Unit tests for Live Hooks Phase 5 Builder A (LH5.0, LH5.1).
// Covers:
// - LH5.0: hooksToolsEnabled/Users/Images/Limits settings, kind:tool YAML validator (422 field errors, T-4, D4, D5),
//   hooks-store.mjs tool CRUD / cascade-stop / metadata-only runningInstances (S-6) / recordToolStopped (T-9),
//   and HOOKS.md "env is not for secrets" (T-12).
// - LH5.1: user-tools.mjs restricted manifests (T-1, T-3, T-5), impersonation headers & 403 pass-through (T-2),
//   per-person limit naming only caller's own tools (T-8), cluster switch off (T-11), server.mjs wiring
//   (T-6 NetworkPolicy annotations, T-7 reapTools owner/UID log, D11 member Open-only, admin stop),
//   ui-aggregator-api +7 B widen, and service bundle size budgets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEV_SETTINGS_HOOKS_TOOLS_IMAGES_DEFAULT,
  DEV_SETTINGS_HOOKS_TOOLS_LIMITS_DEFAULT,
  DEV_SETTINGS_KEYS,
  devSettingsFrom,
} from '../dev-settings.mjs';
import {
  HOOKS_VALIDATE_KINDS,
  hooksValidateHook,
  hooksValidateImageAllowed,
  hooksValidateParseCpu,
  hooksValidateParseMemory,
  hooksValidateToolYaml,
} from '../dev-api/hooks-validate.mjs';
import { hooksStoreCreate } from '../dev-api/hooks-store.mjs';
import { hooksGuideMarkdown } from '../dev-api/hooks-guide.mjs';
import {
  USER_TOOL_LABEL,
  USER_TOOL_LABEL_ANNOTATION,
  USER_TOOL_OWNER_LABEL,
  USER_TOOL_OWNER_UID_LABEL,
  USER_TOOL_PORT_ANNOTATION,
  USER_TOOL_SCHEME_ANNOTATION,
  USER_TOOL_SCRATCH_LIMIT,
  userToolAllowedForCaller,
  userToolApply,
  userToolDeployment,
  userToolImageAllowed,
  userToolImpersonateHeaders,
  userToolIsKind,
  userToolK8sAsUser,
  userToolLimitCheck,
  userToolNamespace,
  userToolService,
} from '../dev-api/user-tools.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { devApiAsSent } from './dev-api-shipped.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');

const VALID_TOOL_YAML = [
  'kind: tool',
  'apiVersion: 1',
  'name: notebook',
  'label: Notebook server',
  'what: Interactive Jupyter notebook for this workspace.',
  'image: quay.io/jupyter/base-notebook:2026-11-01',
  'command: [start-notebook.py]',
  'args: ["--port=8888"]',
  'env:',
  '  NOTEBOOK_ARGS: "--NotebookApp.token=\'\'"',
  'port: 8888',
  'scheme: http',
  'mounts: [scratch, workspace]',
  'resources: { cpu: "1", memory: 2Gi }',
  'lease: 90',
  'ready: /api',
].join('\n');

/** In-memory Kubernetes ConfigMap fake scoped by namespace + name. */
function makeFakeK8s() {
  const store = new Map();
  let rv = 1;

  const k8s = async(urlPath, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const [pathname, query = ''] = urlPath.split('?');
    const listMatch = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps$/.exec(pathname);
    const itemMatch = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps\/([^/]+)$/.exec(pathname);

    if (listMatch) {
      const ns = listMatch[1];

      if (method === 'GET') {
        const params = new URLSearchParams(query);
        const sel = params.get('labelSelector') || '';
        const [lk, lv] = sel ? sel.split('=') : ['', ''];
        const items = [...store.values()].filter((cm) => cm.metadata.namespace === ns && (!lk || cm.metadata.labels?.[lk] === lv));

        return { items };
      }
      if (method === 'POST') {
        const body = JSON.parse(init.body);
        const key = `${ ns }/${ body.metadata.name }`;

        if (store.has(key)) {
          throw Object.assign(new Error('AlreadyExists'), { status: 409 });
        }
        const saved = { ...body, metadata: { ...body.metadata, namespace: ns, resourceVersion: String(rv++) } };

        store.set(key, saved);

        return saved;
      }
    }
    if (itemMatch) {
      const [, ns, name] = itemMatch;
      const key = `${ ns }/${ name }`;

      if (method === 'GET') {
        if (!store.has(key)) {
          throw Object.assign(new Error('NotFound'), { status: 404 });
        }

        return store.get(key);
      }
      if (method === 'PUT') {
        if (!store.has(key)) {
          throw Object.assign(new Error('NotFound'), { status: 404 });
        }
        const body = JSON.parse(init.body);
        const saved = { ...body, metadata: { ...body.metadata, namespace: ns, resourceVersion: String(rv++) } };

        store.set(key, saved);

        return saved;
      }
      if (method === 'DELETE') {
        if (!store.has(key)) {
          throw Object.assign(new Error('NotFound'), { status: 404 });
        }
        store.delete(key);

        return { status: 'Success' };
      }
    }
    throw Object.assign(new Error(`Unexpected k8s call: ${ method } ${ urlPath }`), { status: 500 });
  };

  return { k8s, store };
}

// ── LH5.0: Tool settings, validator, store, HOOKS.md ─────────────────────────────────────────────

test('LH5.0: dev-settings parses hooksToolsEnabled, hooksToolsUsers, hooksToolsImages, hooksToolsLimits with defaults and env overrides', () => {
  assert.equal(DEV_SETTINGS_KEYS.hooksToolsEnabled.env, 'DEV_HOOKS_TOOLS_ENABLED');
  assert.equal(DEV_SETTINGS_KEYS.hooksToolsUsers.env, 'DEV_HOOKS_TOOLS_USERS');
  assert.equal(DEV_SETTINGS_KEYS.hooksToolsImages.env, 'DEV_HOOKS_TOOLS_IMAGES');
  assert.equal(DEV_SETTINGS_KEYS.hooksToolsLimits.env, 'DEV_HOOKS_TOOLS_LIMITS');

  const def = devSettingsFrom();

  assert.equal(def.hooksToolsEnabled, true);
  assert.deepEqual(def.hooksToolsUsers, []);
  assert.deepEqual(def.hooksToolsImages, [...DEV_SETTINGS_HOOKS_TOOLS_IMAGES_DEFAULT]);
  assert.deepEqual(def.hooksToolsLimits, { ...DEV_SETTINGS_HOOKS_TOOLS_LIMITS_DEFAULT });

  const custom = devSettingsFrom({
    hooksToolsEnabled: 'false',
    hooksToolsUsers:   JSON.stringify([{ id: 'u-1', login: 'alice', name: 'Alice' }, 'u-2']),
    hooksToolsImages:  JSON.stringify(['quay.io/', 'ghcr.io/org']),
    hooksToolsLimits:  JSON.stringify({
      cpu: 4, memory: '8Gi', maxRunning: 3, maxLeaseHours: 12,
    }),
  });

  assert.equal(custom.hooksToolsEnabled, false);
  assert.deepEqual(custom.hooksToolsUsers, [
    { id: 'u-1', login: 'alice', name: 'Alice' },
    { id: 'u-2', login: '', name: '' },
  ]);
  assert.deepEqual(custom.hooksToolsImages, ['quay.io', 'ghcr.io/org']);
  assert.deepEqual(custom.hooksToolsLimits, {
    cpu: 4, memory: '8Gi', maxRunning: 3, maxLeaseHours: 12,
  });

  // Env override and clamping
  const clamped = devSettingsFrom(
    { hooksToolsEnabled: 'false', hooksToolsLimits: JSON.stringify({ cpu: 999, memory: 'bad', maxRunning: 99, maxLeaseHours: 99 }) },
    { DEV_HOOKS_TOOLS_ENABLED: 'true', DEV_HOOKS_TOOLS_IMAGES: 'registry.example.com/team\nghcr.io' },
  );

  assert.equal(clamped.hooksToolsEnabled, true);
  assert.deepEqual(clamped.hooksToolsImages, ['registry.example.com/team', 'ghcr.io']);
  assert.deepEqual(clamped.hooksToolsLimits, {
    cpu: 64, memory: '4Gi', maxRunning: 20, maxLeaseHours: 24,
  });
});

test('LH5.0: hooksValidateToolYaml accepts valid YAML and rejects forbidden fields, disallowed images, and over-ceiling resources (T-4, D4, D5)', () => {
  assert.ok(HOOKS_VALIDATE_KINDS.includes('tool'));
  assert.equal(hooksValidateParseCpu('500m'), 500);
  assert.equal(hooksValidateParseCpu('1.5'), 1500);
  assert.equal(hooksValidateParseMemory('2Gi'), 2 * 1024 ** 3);
  assert.equal(hooksValidateImageAllowed('quay.io/jupyter/base:1', ['quay.io']), true);
  assert.equal(hooksValidateImageAllowed('quay.io.evil.com/x:1', ['quay.io']), false);
  assert.equal(userToolImageAllowed('docker.io/library/nginx:alpine'), true);
  assert.equal(userToolImageAllowed('docker.io/evil/nginx:alpine'), false);

  const ok = hooksValidateToolYaml(VALID_TOOL_YAML);

  assert.equal(ok.ok, true, ok.errors.join('; '));
  assert.equal(ok.spec.name, 'notebook');
  assert.equal(ok.spec.toolKind, 'u-notebook');
  assert.equal(ok.spec.port, 8888);
  assert.deepEqual(ok.spec.mounts, ['scratch', 'workspace']);
  assert.equal(ok.spec.env.NOTEBOOK_ARGS, '--NotebookApp.token=\'\'');

  // Forbidden fields (T-4)
  for (const [field, line] of [
    ['privileged', 'privileged: true'],
    ['securityContext', 'securityContext:\n  runAsUser: 0'],
    ['hostPath', 'hostPath: /var/lib/rancher'],
    ['hostNetwork', 'hostNetwork: true'],
    ['serviceAccount', 'serviceAccount: cluster-admin'],
    ['secret', 'secret: my-secret'],
    ['envFrom', 'envFrom: []'],
    ['volumes', 'volumes: []'],
  ]) {
    const res = hooksValidateToolYaml(`${ VALID_TOOL_YAML }\n${ line }\n`);

    assert.equal(res.ok, false, `must reject ${ field }`);
    assert.ok(res.errors.some((e) => e.includes(field)), `error must name ${ field }: ${ res.errors.join('; ') }`);
    assert.ok(res.fields[field], `fields must include ${ field }`);
  }

  // Nested secretKeyRef / valueFrom under env
  const nestedEnv = hooksValidateToolYaml(VALID_TOOL_YAML.replace('  NOTEBOOK_ARGS: "--NotebookApp.token=\'\'"', '  TOKEN:\n    valueFrom:\n      secretKeyRef: foo'));

  assert.equal(nestedEnv.ok, false);
  assert.ok(nestedEnv.errors.some((e) => /env|secret|valueFrom/i.test(e)));

  // Disallowed image including prefix boundary spoof
  const badImg = hooksValidateToolYaml(VALID_TOOL_YAML.replace('quay.io/jupyter/base-notebook:2026-11-01', 'quay.io.evil.com/img:latest'));

  assert.equal(badImg.ok, false);
  assert.ok(badImg.fields.image);

  // Over-ceiling CPU & memory
  const badRes = hooksValidateToolYaml(VALID_TOOL_YAML.replace('{ cpu: "1", memory: 2Gi }', '{ cpu: "4", memory: 8Gi }'));

  assert.equal(badRes.ok, false);
  assert.ok(badRes.fields['resources.cpu']);
  assert.ok(badRes.fields['resources.memory']);

  // Out-of-range port & lease & invalid mount
  const badBounds = hooksValidateToolYaml(
    VALID_TOOL_YAML
      .replace('port: 8888', 'port: 70000')
      .replace('lease: 90', 'lease: 600')
      .replace('mounts: [scratch, workspace]', 'mounts: [hostPath]'),
  );

  assert.equal(badBounds.ok, false);
  assert.ok(badBounds.fields.port);
  assert.ok(badBounds.fields.lease);
  assert.ok(badBounds.fields.mounts);

  // hooksValidateHook populates tool meta
  const hookCheck = hooksValidateHook({ id: 'notebook', kind: 'tool', source: VALID_TOOL_YAML });

  assert.equal(hookCheck.ok, true);
  assert.equal(hookCheck.meta.title, 'Notebook server');
  assert.equal(hookCheck.meta.toolKind, 'u-notebook');
  assert.equal(hookCheck.meta.port, 8888);
});

test('LH5.0: hooksStore enforces 422 on bad tool YAML, D3 permission on create, cascade-stop on delete, S-6 runningInstances, and T-9 recordToolStopped', async() => {
  const { k8s } = makeFakeK8s();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-p5-store-'));
  let clock = 1_760_000_000_000;
  let allowB = false;
  const deletedTools = [];
  const audits = [];
  const userB = { admin: false, userId: 'u-b2222', owner: 'mu-b', name: 'User B' };
  const adminD = { admin: true, userId: 'u-a1111', owner: 'mu-a', name: 'Admin A' };

  try {
    const store = hooksStoreCreate({
      k8s,
      hooksRootFor:        (p) => path.join(tmp, p.userId, 'hooks'),
      now:                 () => (clock += 1000),
      toolPolicy:          () => ({
        allowed:       allowB,
        reason:        'An administrator has not allowed you to add tools.',
        allowedImages: ['quay.io'],
        limits:        { cpu: 2, memory: '4Gi', maxRunning: 2, maxLeaseHours: 8 },
      }),
      onToolDeleted:       async(person, toolKind) => { deletedTools.push({ userId: person.userId, toolKind }); },
      runningToolsForUser: async(uid) => (uid === userB.userId ? [{ toolKind: 'u-notebook', workspace: 'ws-alpha' }] : []),
    });

    // D3: refused when not granted
    await assert.rejects(
      () => store.put(userB, 'notebook', { kind: 'tool', source: VALID_TOOL_YAML }),
      (e) => e.status === 403,
    );

    // Grant permission -> 422 on invalid YAML
    allowB = true;
    await assert.rejects(
      () => store.put(userB, 'notebook', { kind: 'tool', source: `${ VALID_TOOL_YAML }\nprivileged: true\n` }),
      (e) => e.status === 422 && Boolean(e.fields?.privileged),
    );

    // Valid save succeeds and mirrors .yaml
    const canaryYaml = VALID_TOOL_YAML.replace('Interactive Jupyter notebook for this workspace.', 'CANARY_SECRET_TOOL_SOURCE_999');
    const saved = await store.put(userB, 'notebook', { kind: 'tool', source: canaryYaml });

    assert.equal(saved.version, 1);
    assert.equal(saved.meta.toolKind, 'u-notebook');
    assert.ok(fs.existsSync(path.join(tmp, userB.userId, 'hooks', 'work', 'notebook.yaml')));

    // Revoking permission still allows editing existing tool hook
    allowB = false;
    const updated = await store.put(userB, 'notebook', { kind: 'tool', source: canaryYaml.replace('lease: 90', 'lease: 120') });

    assert.equal(updated.version, 2);

    // S-6: adminListForPerson attaches metadata-only runningInstances and zero source/env/error
    const view = await store.adminListForPerson(adminD, userB.userId);
    const serialized = JSON.stringify(view);

    assert.equal(view.hooks.length, 1);
    assert.equal(view.hooks[0].kind, 'tool');
    assert.equal(view.hooks[0].toolKind, 'u-notebook');
    assert.deepEqual(view.hooks[0].runningInstances, [{ workspace: 'ws-alpha' }]);
    assert.ok(!serialized.includes('CANARY_SECRET_TOOL_SOURCE_999'), 'S-6: source must never leak');
    assert.ok(!serialized.includes('NOTEBOOK_ARGS'), 'S-6: env must never leak');

    // T-9: recordToolStopped requires non-empty reason (400 if blank), writes stop-tool notice & audit
    await assert.rejects(
      () => store.recordToolStopped(adminD, userB.userId, { toolKind: 'u-notebook', toolLabel: 'Notebook server', workspace: 'ws-alpha', reason: '   ' }),
      (e) => e.status === 400,
    );
    const stopped = await store.recordToolStopped(adminD, userB.userId, {
      toolKind:  'u-notebook',
      toolLabel: 'Notebook server',
      workspace: 'ws-alpha',
      reason:    'High memory',
      audit:     (e) => audits.push(e),
    });

    assert.equal(stopped.ok, true);
    assert.equal(stopped.notice.action, 'stop-tool');
    assert.equal(stopped.notice.by, 'Admin A');
    assert.equal(stopped.notice.reason, 'High memory');
    assert.equal(stopped.notice.toolLabel, 'Notebook server');
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, 'tool-stop');

    const listedB = await store.list(userB);

    assert.equal(listedB.notices.length, 1);
    assert.equal(listedB.notices[0].action, 'stop-tool');
    assert.equal(listedB.notices[0].reason, 'High memory');

    // Delete cascades to stop running instances
    await store.remove(userB, 'notebook');
    assert.deepEqual(deletedTools, [{ userId: userB.userId, toolKind: 'u-notebook' }]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('LH5.0 (T-12): HOOKS.md documents kind: tool and explicitly warns that env is not for secrets', () => {
  const md = hooksGuideMarkdown();

  assert.match(md, /kind:\s*tool/i);
  assert.match(md, /env is not for secrets/i);
  assert.match(md, /tools start u-<name>/);
});

// ── LH5.1: Manifests, impersonation, limits, cluster switch, server & aggregator ─────────────────

test('LH5.1 (T-1, T-3, T-5): userToolNamespace, userToolDeployment, userToolService enforce PSS restricted, locked securityContext, zero hostPath, and ClusterIP', () => {
  assert.equal(userToolIsKind('u-notebook'), true);
  assert.equal(userToolIsKind('dev-server'), false);
  assert.equal(userToolIsKind('u-BAD'), false);

  const { spec } = hooksValidateToolYaml(VALID_TOOL_YAML);
  const ns = userToolNamespace({
    workspace:      'ws-1',
    kind:           'u-notebook',
    spec,
    owner:          'mu-b',
    ownerUid:       'u-b2222',
    projectId:      'local:p-xyz12',
    lease:          { expires: '2026-12-13T18:00:00.000Z', minutes: 90 },
    appInstanceUid: 'uid-inst-1',
  });

  assert.equal(ns.metadata.name, 'dev-ws-1-u-notebook');
  assert.equal(ns.metadata.labels['pod-security.kubernetes.io/enforce'], 'restricted');
  assert.equal(ns.metadata.labels['field.cattle.io/projectId'], 'p-xyz12');
  assert.equal(ns.metadata.annotations['field.cattle.io/projectId'], 'local:p-xyz12');
  assert.equal(ns.metadata.labels[USER_TOOL_LABEL], 'true');
  assert.equal(ns.metadata.labels[USER_TOOL_OWNER_LABEL], 'mu-b');
  assert.equal(ns.metadata.labels[USER_TOOL_OWNER_UID_LABEL], 'u-b2222');
  assert.equal(ns.metadata.annotations[USER_TOOL_PORT_ANNOTATION], '8888');
  assert.equal(ns.metadata.annotations[USER_TOOL_SCHEME_ANNOTATION], 'http');
  assert.equal(ns.metadata.annotations[USER_TOOL_LABEL_ANNOTATION], 'Notebook server');
  assert.equal(ns.metadata.ownerReferences[0].kind, 'AppInstance');
  assert.equal(ns.metadata.ownerReferences[0].uid, 'uid-inst-1');

  const dep = userToolDeployment({
    workspace: 'ws-1', kind: 'u-notebook', spec, owner: 'mu-b', ownerUid: 'u-b2222',
  });
  const podSpec = dep.spec.template.spec;
  const c = podSpec.containers[0];

  assert.equal(podSpec.automountServiceAccountToken, false);
  assert.equal(podSpec.hostNetwork, false);
  assert.equal(podSpec.hostPID, false);
  assert.equal(podSpec.hostIPC, false);
  assert.equal(podSpec.securityContext.runAsNonRoot, true);
  assert.equal(podSpec.securityContext.seccompProfile.type, 'RuntimeDefault');
  assert.equal(c.securityContext.runAsNonRoot, true);
  assert.equal(c.securityContext.allowPrivilegeEscalation, false);
  assert.deepEqual(c.securityContext.capabilities.drop, ['ALL']);
  assert.equal(c.securityContext.seccompProfile.type, 'RuntimeDefault');
  assert.equal(c.securityContext.privileged, undefined);
  assert.deepEqual(c.resources, { requests: { cpu: '1', memory: '2Gi' }, limits: { cpu: '1', memory: '2Gi' } });
  assert.equal(podSpec.volumes.some((v) => v.hostPath), false, 'T-3: zero hostPath');
  assert.deepEqual(podSpec.volumes.find((v) => v.name === 'scratch'), { name: 'scratch', emptyDir: { sizeLimit: USER_TOOL_SCRATCH_LIMIT } });
  assert.deepEqual(podSpec.volumes.find((v) => v.name === 'tree'), { name: 'tree', persistentVolumeClaim: { claimName: 'ws-tree-ws-1' } });

  const svc = userToolService({ workspace: 'ws-1', kind: 'u-notebook', spec });

  assert.equal(svc.spec.type, 'ClusterIP');
  assert.equal(svc.spec.ports[0].port, 8888);
});

test('LH5.1 (T-2): userToolApply impersonates caller on Namespace, PVC, Deployment, and Service and propagates apiserver 403', async() => {
  const calls = [];
  const k8s = async(urlPath, init = {}) => {
    calls.push({ urlPath, method: init.method || 'GET', headers: init.headers || {} });

    return {};
  };
  const caller = { admin: false, userId: 'u-b2222', owner: 'mu-b' };
  const { spec } = hooksValidateToolYaml(VALID_TOOL_YAML);

  assert.deepEqual(userToolImpersonateHeaders(caller), {
    'Impersonate-User':  'u-b2222',
    'Impersonate-Group': 'system:authenticated',
  });

  await userToolApply({
    k8s,
    caller,
    workspace:      'ws-1',
    kind:           'u-notebook',
    spec,
    owner:          'mu-b',
    ownerUid:       'u-b2222',
    projectId:      'local:p-xyz12',
    lease:          { expires: '2026-12-13T18:00:00.000Z', minutes: 90 },
    appInstanceUid: 'uid-inst-1',
  });

  // Namespace, PVC, Deployment, Service all carry Impersonate-User; cluster-scoped PV does not.
  const nsCall = calls.find((c) => c.urlPath === '/api/v1/namespaces');
  const pvCall = calls.find((c) => c.urlPath === '/api/v1/persistentvolumes');
  const pvcCall = calls.find((c) => c.urlPath.endsWith('/persistentvolumeclaims'));
  const depCall = calls.find((c) => c.urlPath.endsWith('/deployments'));
  const svcCall = calls.find((c) => c.urlPath.endsWith('/services'));

  for (const c of [nsCall, pvcCall, depCall, svcCall]) {
    assert.equal(c.headers['Impersonate-User'], 'u-b2222', `impersonation header on ${ c.urlPath }`);
    assert.equal(c.headers['Impersonate-Group'], 'system:authenticated');
  }
  assert.equal(pvCall.headers['Impersonate-User'], undefined, 'cluster-scoped static PV is created by dev-api');

  // Apiserver 403 propagates directly
  const deniedK8s = userToolK8sAsUser(async() => {
    throw Object.assign(new Error('namespaces is forbidden'), { status: 403 });
  }, caller);

  await assert.rejects(() => deniedK8s('/api/v1/namespaces', { method: 'POST', body: '{}' }), (e) => e.status === 403);
});

test('LH5.1 (D3, T-8, T-11): userToolAllowedForCaller and userToolLimitCheck enforce cluster switch, grants, and per-person limits naming only own tools', () => {
  const admin = { admin: true, userId: 'u-a1', owner: 'mu-a' };
  const granted = { admin: false, userId: 'u-b2', owner: 'mu-b' };
  const ungranted = { admin: false, userId: 'u-c3', owner: 'mu-c' };

  // Cluster switch OFF refuses everyone including admins (T-11)
  assert.equal(userToolAllowedForCaller(admin, { hooksToolsEnabled: false }).allowed, false);
  assert.equal(userToolAllowedForCaller(granted, { hooksToolsEnabled: false, hooksToolsUsers: [{ id: 'u-b2' }] }).allowed, false);

  // Cluster switch ON allows admins & granted users, refuses ungranted (D3)
  const onSettings = { hooksToolsEnabled: true, hooksToolsUsers: [{ id: 'u-b2', login: 'mu-b', name: 'B' }] };

  assert.equal(userToolAllowedForCaller(admin, onSettings).allowed, true);
  assert.equal(userToolAllowedForCaller(granted, onSettings).allowed, true);
  assert.equal(userToolAllowedForCaller(ungranted, onSettings).allowed, false);

  // Per-person limit (T-8): counts only caller's own tools, excludes same (ws, kind), never names other users' tools
  const running = [
    { metadata: { labels: { 'dev.rancher.io/tool': 'u-nb', 'dev.rancher.io/tool-of': 'ws-1', [USER_TOOL_LABEL]: 'true', [USER_TOOL_OWNER_UID_LABEL]: 'u-b2' }, annotations: { [USER_TOOL_LABEL_ANNOTATION]: 'Notebook' } } },
    { metadata: { labels: { 'dev.rancher.io/tool': 'u-pg', 'dev.rancher.io/tool-of': 'ws-2', [USER_TOOL_LABEL]: 'true', [USER_TOOL_OWNER_UID_LABEL]: 'u-b2' }, annotations: { [USER_TOOL_LABEL_ANNOTATION]: 'Postgres' } } },
    { metadata: { labels: { 'dev.rancher.io/tool': 'u-secret', 'dev.rancher.io/tool-of': 'ws-other', [USER_TOOL_LABEL]: 'true', [USER_TOOL_OWNER_UID_LABEL]: 'u-c3' }, annotations: { [USER_TOOL_LABEL_ANNOTATION]: 'OtherSecretTool' } } },
  ];

  // Idempotent re-start of an existing tool succeeds
  assert.equal(userToolLimitCheck('u-b2', 'ws-1', 'u-nb', running, 2).refused, false);
  // 3rd tool for u-b2 is refused naming ONLY u-b2's own tools
  const refused = userToolLimitCheck('u-b2', 'ws-3', 'u-redis', running, 2);

  assert.equal(refused.refused, true);
  assert.ok(refused.message.includes('Notebook (ws-1)'));
  assert.ok(refused.message.includes('Postgres (ws-2)'));
  assert.ok(!refused.message.includes('OtherSecretTool'), 'T-8: must never leak other users tools');
  assert.ok(!refused.message.includes('ws-other'));
});

test('LH5.1: server.mjs wires T-6 NetworkPolicy annotations, T-7 reapTools owner/UID log, D11/T-9 admin stop, ui-aggregator-api +7 B, and bundle budgets', () => {
  const serverSrc = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');

  assert.match(serverSrc, /\['POST',\s*\/\^\\\/tools\\\/\(\[a-z0-9-\]\+\)\\\/\(\[a-z0-9-\]\+\)\\\/stop\$\//);
  assert.match(serverSrc, /USER_TOOL_PORT_ANNOTATION/);
  assert.match(serverSrc, /USER_TOOL_SCHEME_ANNOTATION/);
  assert.match(serverSrc, /owner=\$\{ ownerName \|\| owner \} uid=\$\{ ownerUid \}/);
  assert.match(serverSrc, /memberOpenOnly:\s*true/);
  assert.match(serverSrc, /userToolRequireOwner/);

  // ui-aggregator-api allowlist (+7 B widen)
  assert.equal(uiAggDevApiAllowed('POST', '/tools/ws-1/u-notebook'), true);
  assert.equal(uiAggDevApiAllowed('DELETE', '/tools/ws-1/u-notebook'), true);
  assert.equal(uiAggDevApiAllowed('POST', '/tools/ws-1/u-notebook/renew'), true);
  assert.equal(uiAggDevApiAllowed('POST', '/tools/ws-1/u-notebook/stop'), true);
  assert.equal(uiAggDevApiAllowed('POST', '/tools/ws-1/u-notebook/other'), false);

  // Service bundle size budgets
  const devSent = devApiAsSent();

  assert.ok(devSent < 760_000, `dev-api asSent (${ devSent } B) must stay under 760,000 B soft line`);
  const aggGen = fs.readFileSync(path.join(PKG, 'ui-aggregator-api.generated.ts'), 'utf8');
  const aggShipped = JSON.parse(aggGen.slice(aggGen.indexOf('= "') + 2, aggGen.lastIndexOf('";') + 1));
  const aggSent = JSON.stringify({ 'server.mjs': aggShipped, version: '0.0.0' }).length;

  assert.ok(aggSent < 96_000, `ui-aggregator-api asSent (${ aggSent } B) must stay under 96,000 B hard cap`);
});

test('LH5.1 (N=73 Blocker 1): startUserTool resolves ownerRec via people.byOwner and zero people.byUserId calls exist in dev-api/', () => {
  const devApiDir = path.join(PKG, 'dev-api');
  const serverSrc = fs.readFileSync(path.join(devApiDir, 'server.mjs'), 'utf8');
  const startFnMatch = /async function startUserTool\b[\s\S]*?\n\}/.exec(serverSrc);

  assert.ok(startFnMatch, 'startUserTool must exist in dev-api/server.mjs');
  assert.match(startFnMatch[0], /people\.byOwner\(caller\.owner\)/, 'startUserTool must resolve ownerRec via people.byOwner(caller.owner)');
  assert.doesNotMatch(startFnMatch[0], /people\.byUserId\b/, 'startUserTool must not call nonexistent people.byUserId');

  for (const entry of fs.readdirSync(devApiDir, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.(?:m?js|ts)$/.test(entry.name)) {
      continue;
    }
    const src = fs.readFileSync(path.join(devApiDir, entry.name), 'utf8');

    assert.doesNotMatch(src, /people\.byUserId\b/, `dev-api/${ entry.name } must not call nonexistent people.byUserId`);
  }
});
