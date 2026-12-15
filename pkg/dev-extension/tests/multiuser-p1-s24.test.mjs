// Multi-user P1.11 (S24): no shared service mounts a person's store. /system/health lists every dev-system
// Deployment that reads a `dev-secrets-*` Secret, by the Deployment's name only, and asks for attention while any does.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { systemHealthStoreMounts, systemHealthOf } from '../dev-api/system-health.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');
const STORE = 'dev-secrets-local---u-a';

const deployment = (name, spec) => ({ metadata: { name }, spec: { template: { spec } } });

test('every way a pod template reads a store counts, and only a store does', () => {
  const deployments = [
    deployment('figma-mcp', { volumes: [{ name: 's', secret: { secretName: STORE } }], containers: [{ name: 'c' }] }),
    deployment('dev-extension-repo', { containers: [{ name: 'git', env: [{ name: 'GH_TOKEN', valueFrom: { secretKeyRef: { name: STORE, key: 'GH_TOKEN' } } }] }] }),
    deployment('projected', { volumes: [{ name: 'p', projected: { sources: [{ configMap: { name: 'x' } }, { secret: { name: STORE } }] } }] }),
    deployment('from-env', { initContainers: [{ name: 'i', envFrom: [{ secretRef: { name: STORE } }] }] }),
    // Its own Secrets, and the shared Claude login, are not a person's store.
    deployment('dev-extension-repo-fixed', { containers: [{ name: 'git', env: [{ name: 'GH_TOKEN', valueFrom: { secretKeyRef: { name: 'dev-extension-repo-token', key: 'token' } } }] }] }),
    deployment('external-services-api', { volumes: [{ name: 'k', secret: { secretName: 'dev-proof-key' } }], containers: [{ name: 'api' }] }),
    deployment('bare', {}),
    { metadata: { name: 'odd' } },
  ];
  const mounts = systemHealthStoreMounts(deployments);

  assert.equal(mounts.state, 'mounted');
  assert.deepEqual(mounts.deployments, ['dev-extension-repo', 'figma-mcp', 'from-env', 'projected']);
  assert.match(mounts.warn, /^dev-extension-repo, figma-mcp, from-env, projected read a person's secret store/);
  assert.ok(!JSON.stringify(mounts).includes('u-a'), 'never the store\'s name: it is a person\'s id');
  assert.equal(systemHealthOf({ systemDeployments: deployments }).attention, 1);
});

test('none mounting one is clear; unread is unknown, not clear', () => {
  assert.deepEqual(systemHealthStoreMounts([deployment('ui-aggregator-api', { containers: [{ name: 'api' }] })]), { state: 'clear', deployments: [] });
  assert.equal(systemHealthOf({ systemDeployments: [] }).attention, 0);
  assert.equal(systemHealthStoreMounts(undefined), null);
  assert.equal(systemHealthOf({}).storeMounts, null);
});

test('server.mjs reads every dev-system Deployment once, for the services and for S24', () => {
  const read = server.slice(server.indexOf('async function readSystemHealth('), server.indexOf('\n}\n', server.indexOf('async function readSystemHealth(')));

  assert.match(read, /maybe\(k8s\(`\/apis\/apps\/v1\/namespaces\/\$\{ NAMESPACE \}\/deployments`\)\.then\(\(l\) => l\.items \|\| \[\]\)\),/);
  assert.match(read, /deployments: systemDeployments && systemDeployments\.filter\(\(d\) => SYSTEM_HEALTH_DEPLOYMENTS\.some/);
  assert.match(read, /\n {4}systemDeployments,\n/);
});
