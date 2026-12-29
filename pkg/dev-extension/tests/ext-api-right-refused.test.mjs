// An update that needs a new right (V85): external-services-api gets it before the source and the roll that rely on it,
// and a service that runs without a right it needs says so in its row of the setup, not "Running".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as extInstall from '../ext-api-install.mjs';
import * as messages from '../install-messages.mjs';
import * as nodeFolders from '../node-folders.mjs';
import * as releasePin from '../release-pin.mjs';
import * as serviceRequests from '../service-requests.mjs';
import { moduleOf } from './module-of.mjs';

const OLD = '0.3.1';
const NEW = '0.3.2';
const ROLE = 'rbac.authorization.k8s.io.clusterroles/external-services-api-installations';
const VERSION = 'dev.rancher.io/version';
const refused = (status, message) => Object.assign(new Error(message), { status });

/** The page's installer over an installation of the release before: its role without the new rule, its source the old one. */
function installer({ refuses = () => null } = {}) {
  const objects = extInstall.extApiObjects({ namespace: 'dev-system', workspacesHostPath: '/var/lib/rancher/dev-workspaces' });
  const problems = {};
  const writes = [];
  const held = new Map();
  const old = (type, object, more = {}) => {
    const { namespace, name, labels } = object.metadata;

    held.set(`${ type }/${ namespace ? `${ namespace }/` : '' }${ name }`, structuredClone({ ...object, ...more, metadata: { ...object.metadata, labels: { ...labels, [VERSION]: OLD } } }));
  };

  held.set('namespaces/dev-system', { metadata: { name: 'dev-system' } });
  old('serviceaccounts', objects.serviceAccount);
  old('rbac.authorization.k8s.io.clusterroles', objects.clusterRole);
  old('rbac.authorization.k8s.io.clusterrolebindings', objects.clusterRoleBinding);
  old('rbac.authorization.k8s.io.roles', objects.role);
  old('rbac.authorization.k8s.io.rolebindings', objects.roleBinding);
  old('rbac.authorization.k8s.io.clusterroles', objects.installationsRole, { rules: objects.installationsRole.rules.filter((r) => r.resources[0] !== 'projectroletemplatebindings') });
  old('rbac.authorization.k8s.io.clusterrolebindings', objects.installationsBinding);
  old('configmaps', { metadata: { namespace: 'dev-system', name: 'external-services-api', labels: {} } }, { data: { 'server.mjs': '// before', version: OLD } });
  old('apps.deployments', objects.deployment);
  old('services', objects.service);

  const { ensureExternalServicesApi } = moduleOf('api-bootstrap.ts', {
    ...extInstall,
    ...nodeFolders,
    ...releasePin,
    ...serviceRequests,
    require:                 () => ({ version: NEW }),
    note:                    () => {},
    log:                     { record: () => {} },
    meNow:                   { record: null, known: true, finish: '' },
    setReleasePinProbe:      () => {},
    registerInstallRetry:    () => {},
    CHANNEL:                 'stable',
    DEV_SYSTEM_NAMESPACE:    'dev-system',
    EXT_API_SERVER:          '// after',
    DEFAULT_CLUSTER:         'local',
    clusterBase:             (cluster) => `/k8s/clusters/${ cluster }`,
    activeBase:              () => '/k8s/clusters/local',
    noteInstallStateProblem: (what, why) => (why ? (problems[what] = why) : delete problems[what]),
    markInstallWriting:      () => {},
    verifyInstallNow:        async() => {},
    installState:            { writing: {}, steps: [], problems },
    window:                  { location: { search: '' }, addEventListener: () => {}, sessionStorage: { getItem: () => null, setItem: () => {} }, localStorage: { getItem: () => null, setItem: () => {} } },
    devFetch:                async(url, init = {}) => {
      const at = url.replace(/^\/k8s\/clusters\/[^/]+(\/v1\/)?/, '').replace(/\?.*$/, '');
      const method = init.method || 'GET';

      if (method === 'GET') {
        if (!held.has(at)) {
          throw refused(404, 'not found');
        }

        return structuredClone(held.get(at));
      }
      const why = refuses(at);

      if (why) {
        throw refused(403, why);
      }
      writes.push(at);
      held.set(at, method === 'PATCH' ? held.get(at) : JSON.parse(init.body));

      return {};
    },
  }, ['ensureExternalServicesApi']);

  return {
    ensure: (cluster) => ensureExternalServicesApi(cluster), problems, writes, held,
  };
}

test('an update writes the new right first, then the source, then the roll onto it', async() => {
  const { ensure, problems, writes, held } = installer();

  await ensure();
  const seen = [ROLE, 'configmaps/dev-system/external-services-api', '/apis/apps/v1/namespaces/dev-system/deployments/external-services-api'];

  assert.deepEqual(writes.filter((at, i) => writes.indexOf(at) === i), seen, 'and nothing else, since the rest is as it should be');
  assert.ok(held.get(ROLE).rules.some((r) => r.resources.includes('projectroletemplatebindings') && r.verbs.join() === 'list'));
  assert.deepEqual(problems, {});
});

test('a right that could not be written is kept as a problem until it is there, whoever wrote it', async() => {
  let why = 'clusterroles is forbidden';
  const { ensure, problems, held } = installer({ refuses: (at) => (at === ROLE ? why : null) });

  await ensure();
  assert.deepEqual(problems, { [ROLE]: 'clusterroles is forbidden' });
  why = null;
  held.get(ROLE).rules = extInstall.extApiObjects({ namespace: 'dev-system', workspacesHostPath: '/x' }).installationsRole.rules;
  await ensure();
  assert.deepEqual(problems, {}, 'by another administrator, say');
});

test('a right refused on another cluster is that one\'s problem, and neither makes nor clears one here', async() => {
  const { ensure, problems } = installer({ refuses: (at) => (at === ROLE ? 'clusterroles is forbidden' : null) });

  await ensure('c-m-abc');
  assert.deepEqual(problems, { [`c-m-abc: ${ ROLE }`]: 'clusterroles is forbidden' });
  assert.equal(messages.installRightRefused(problems, { service: 'x', name: 'external-services-api' }), null);
});

test('the service\'s row says that it runs without a right it needs, and is Running again once it has it', async() => {
  const problems = { [ROLE]: 'clusterroles is forbidden' };
  const steps = ['extApi', 'devApi'].map((id) => ({ id, status: 'running', resourceLabel: id }));
  const written = [];
  const installState = {
    admin: false, steps, problems, writing: {},
  };
  const { readInstallReadiness } = moduleOf('install-readiness.ts', {
    ...messages,
    DEV_SYSTEM_NAMESPACE:    'dev-system',
    AGENT_NS:                'dev-agents',
    clusterBase:             () => '',
    installState,
    registerInstallVerify:   () => {},
    devFetch:                async() => ({ metadata: {}, data: [] }),
    installPodsRunningSince: () => 0,
    serviceReadinessOf:      () => ({ state: 'ready', reason: '' }),
    markInstallWritten:      (name) => written.push(name),
    installSetupReady:       () => false,
    setInstallStep:          (id, status, detail, reason) => Object.assign(steps.find((s) => s.id === id) || {}, { status, detail, reason }, status === 'ready' ? { failure: null } : {}),
  }, ['readInstallReadiness']);

  // Anybody's page tries the installers, and is refused where nothing is wrong.
  await readInstallReadiness();
  assert.deepEqual(steps.map((s) => s.status), ['ready', 'ready'], 'not for somebody who may not write roles');

  installState.admin = true;
  written.length = 0;
  await readInstallReadiness();
  assert.deepEqual(steps.map((s) => [s.id, s.status]), [['extApi', 'failed'], ['devApi', 'ready']], 'no other service takes the blame');
  assert.deepEqual([steps[0].detail, steps[0].reason], ['The external services API runs, but Rancher refused a right it needs.', 'clusterroles is forbidden']);
  assert.match(steps[0].failure.fix, /^Press Retry setup\./);
  assert.ok(written.includes('external-services-api'), 'its update is over all the same');

  delete problems[ROLE];
  await readInstallReadiness();
  assert.deepEqual([steps[0].status, steps[0].failure], ['ready', null]);
  // Another service's name is not the start of this one's, and a write that failed elsewhere is no right.
  assert.equal(messages.installRightRefused({ 'configmaps/external-services-api': 'no', 'rbac.authorization.k8s.io.clusterroles/dev-api': 'no' }, { service: 'x', name: 'external-services-api' }), null);
});
