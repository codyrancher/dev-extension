// Multi-user P1.8 (S9, S10), dev-api's half: a workspace's account is no longer given the shared Claude login, the
// teardown still removes a binding an older release made, and the `grants` migration (migrate-p1-grants.mjs, builder
// D's) is the runner's, with the apiserver as its one dependency. wsFinishNamespace runs here over stubs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MIGRATE_P1_REGISTRY } from '../dev-api/migrate-p1.mjs';
import { MIGRATE_P1_GRANTS } from '../dev-api/migrate-p1-grants.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');

function fn(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

test('a workspace\'s namespace gets its account and `edit` there, and nothing in dev-system', async() => {
  const made = [];
  const run = new Function('deps', `const { create, k8s, NAMESPACE, AGENT_NAMESPACE, AGENT_SEED_MAP, WS_SA, WS_TERMINAL_FILES, WS_TERMINAL_MAP, TITLE_ANNOTATION, INSTANCES, treeVolumesNamespacePatch, personProjectIsExcludedNamespace, treeVolumesEnsure } = deps;\n${ fn('wsFinishNamespace') }\nreturn wsFinishNamespace;`)({
    create:                           async(p, body) => made.push([p, body.kind, body.metadata.namespace, body.metadata.name, body.roleRef?.name || '']),
    k8s:                              async(p) => (p === '/api/v1/namespaces/dev-lte-a' ? { metadata: { name: 'dev-lte-a' } } : null),
    NAMESPACE:                        'dev-system',
    AGENT_NAMESPACE:                  'dev-agents',
    AGENT_SEED_MAP:                   'agent',
    WS_SA:                            'dev-workspace',
    WS_TERMINAL_FILES:                [],
    WS_TERMINAL_MAP:                  'dev-terminal',
    TITLE_ANNOTATION:                 'x',
    INSTANCES:                        '/apis/appsplus.io/v1alpha1/appinstances',
    treeVolumesNamespacePatch:        () => ({ metadata: {} }),
    personProjectIsExcludedNamespace: () => true,
    treeVolumesEnsure:                async() => {},
  });

  await run('lte-a', '', () => {});
  assert.deepEqual(made, [
    ['/api/v1/namespaces/dev-lte-a/serviceaccounts', 'ServiceAccount', 'dev-lte-a', 'dev-workspace', ''],
    ['/apis/rbac.authorization.k8s.io/v1/namespaces/dev-lte-a/rolebindings', 'RoleBinding', 'dev-lte-a', 'dev-workspace', 'edit'],
  ]);
  assert.doesNotMatch(server, /name: 'claude-credentials' \}/, 'no binding to the login\'s Role is made anywhere in dev-api');
});

test('the teardown still removes a binding an older release made', () => {
  assert.match(server, /const CREDS_BINDING_RE = new RegExp\(`\^creds-\$\{ WS_SA \}-dev-\(\.\+\)\$`\);/);
  assert.match(server, /rolebindings\/creds-\$\{ WS_SA \}-\$\{ namespace \}`, \{ method: 'DELETE' \}\)/);
});

test('the grants migration is the runner\'s, handed the apiserver alone', () => {
  assert.ok(MIGRATE_P1_REGISTRY.some((r) => r.name === MIGRATE_P1_GRANTS.name && r.step === 'P1.8'));
  assert.match(server, /^import \{ MIGRATE_P1_GRANTS \} from '\.\/migrate-p1-grants\.mjs';$/m);
  assert.match(server, /\n {4}\{ \.\.\.MIGRATE_P1_GRANTS, deps: \(\) => \(\{ k8s \}\) \},\n/);
});
