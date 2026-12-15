// Multi-user P1.10, the page's half (spec S11, S12; designs/multi-user/phase1-plan.md, "P1.10"): no link to a node's
// port, and dev-api may keep the NetworkPolicies its reconcile loop writes.
//
// - A preview's state has no `direct` link (`http://<node>.sslip.io:<nodePort>/`, which asked for no login), and the
//   Share and Preview tabs show none: a share is reached through this Rancher's service proxy or on its public name.
// - api.ts no longer reads the nodes for an address to put in front of a node port (nodeAddress), and a workspace's
//   Service has no node port (workspaceService).
// - dev-api's ClusterRole grants NetworkPolicies the verbs the loop uses: read, write, and delete again when a probe
//   fails. The policies themselves are dev-api/network-policies.mjs's (builder D) and the loop server.mjs's (builder A).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const code = (file) => read(file).split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');

test('a preview has no link to its node\'s port: not in its state, not on the Share or the Preview tab', () => {
  const previews = code('previews.ts');
  const state = previews.slice(previews.indexOf('export interface PreviewState {'), previews.indexOf('\n}\n', previews.indexOf('export interface PreviewState {')));

  assert.doesNotMatch(state, /\bdirect\b/);
  assert.doesNotMatch(previews, /nodePort|nodeAddress|sslipName|\bdirect:/);
  for (const file of ['components/WorkspaceShare.vue', 'components/WorkspacePreview.vue']) {
    assert.doesNotMatch(read(file), /\.direct\b|Direct, no login/, file);
  }
});

test('api.ts reads no node address for a port, and a workspace\'s Service has none', () => {
  const api = code('api.ts');

  assert.doesNotMatch(api, /nodeAddress|node-address|nodePort/);
  assert.match(api, /export interface DevService \{\n {2}name: string;\n {2}port: number;\n\}/);
});

test('no page module offers a node port: the only nodePort left in the page is the import screen\'s, which strips it', () => {
  const skip = /(^|\/)(node_modules|\.shell|tests|dist|dist-pkg|e2e|dev-api|ext-api|ui-aggregator-api|seed|agent-seed|scripts|certs)(\/|$)|\.generated\.ts$/;
  const files = fs.readdirSync(PKG, { recursive: true }).map(String).filter((f) => !skip.test(f) && /\.(ts|mjs|js|vue)$/.test(f));
  // lte.ts and apps.ts render the tool and preview Services (builder D's P1.10 templates); fields.ts names the field
  // for the YAML editor; import-resource.ts drops it from what is imported.
  const holders = files.filter((f) => /nodePort/.test(code(f))).sort();

  assert.deepEqual(holders.filter((f) => !['lte.ts', 'apps.ts'].includes(f)), ['fields.ts', 'import-resource.ts']);
});

test('dev-api\'s ClusterRole: NetworkPolicies, to read, write and delete again, and nothing more of networking.k8s.io', () => {
  const api = read('api-bootstrap.ts');
  const rules = api.match(/apiGroups: \['networking\.k8s\.io'\][^}]*/g) || [];

  assert.deepEqual(rules.map((r) => r.trim()), ["apiGroups: ['networking.k8s.io'], resources: ['networkpolicies'], verbs: ['get', 'list', 'create', 'update', 'patch', 'delete']"]);
  // In dev-api's own ClusterRole (API_NAME), beside the Services its tools are made of.
  const role = api.slice(api.indexOf("kind:       'ClusterRole',\n    metadata:   { name: API_NAME },"));

  assert.ok(role.indexOf("resources: ['networkpolicies']") > 0 && role.indexOf("resources: ['networkpolicies']") < role.indexOf("resources: ['pods', 'pods/log']"), 'in dev-api\'s ClusterRole');
});
