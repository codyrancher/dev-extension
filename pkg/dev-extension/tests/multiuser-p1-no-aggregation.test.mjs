// Multi-user P1.5: no Workbench rule in a stock role (spec S13; designs/multi-user/phase1-plan.md, "P1.5"). Until it,
// five of ui-aggregator-api's ClusterRoles carried `rbac.authorization.k8s.io/aggregate-to-*` labels, which put their
// rules into Kubernetes' `admin`, `edit` and `view`, so anyone holding one of those anywhere could use them. Now none is
// aggregated: each is bound to no one, for phase 5's Workbench role. A role made before keeps its labels until the page
// rewrites it, and a PUT that kept the live labels would never take them off, so:
//   - no object uiAggregatorObjects makes carries an aggregate label;
//   - UI_AGG_OWNED.rules reads a live role that carries one as changed, and one that does not as the same;
//   - api.ts' ensureVersioned, run for real over a fake Steve, rewrites such a role without them, keeping every other
//     label and stamping it, and leaves a role that is already right alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { uiAggregatorObjects, UI_AGG_OWNED, UI_AGG_AGGREGATE_LABEL } from '../ui-aggregator-install.mjs';
import {
  UI_AGG_NAME, UI_AGG_SCALERS, UI_AGG_READERS, UI_AGG_WRITERS, UI_AGG_KUBE_WRITERS, UI_AGG_STREAMERS,
} from '../ui-aggregator-api/names.mjs';
import {
  variantFile, load, stampedBy, OURS, VL, K,
} from './livedev-installers.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const AGGREGATE = {
  'rbac.authorization.k8s.io/aggregate-to-admin': 'true', 'rbac.authorization.k8s.io/aggregate-to-edit': 'true', 'rbac.authorization.k8s.io/aggregate-to-view': 'true',
};
const ROLES = {
  scalersRole: UI_AGG_SCALERS, readersRole: UI_AGG_READERS, writersRole: UI_AGG_WRITERS, kubeWritersRole: UI_AGG_KUBE_WRITERS, streamsRole: UI_AGG_STREAMERS,
};

test('no object ui-aggregator-api is made of carries an aggregate label; the five roles carry only the app label and are bound to no one', () => {
  const objects = uiAggregatorObjects({ namespace: 'dev-system' });
  const all = Object.values(objects).filter((o) => o && o.kind);

  assert.ok(all.length >= 14);
  for (const object of all) {
    assert.deepEqual(Object.keys(object.metadata?.labels || {}).filter((key) => UI_AGG_AGGREGATE_LABEL.test(key)), [], `${ object.kind } ${ object.metadata?.name }`);
  }
  assert.doesNotMatch(read('ui-aggregator-install.mjs').split('export const UI_AGG_AGGREGATE_LABEL')[0].replace(/^\/\/.*$/gm, ''), /aggregate-to/);
  for (const [key, name] of Object.entries(ROLES)) {
    assert.equal(objects[key].metadata.name, name);
    assert.deepEqual(objects[key].metadata.labels, { app: UI_AGG_NAME }, key);
    assert.ok(!all.some((o) => o.roleRef?.name === name), `${ name } is bound to no one`);
  }
  assert.ok(UI_AGG_AGGREGATE_LABEL.test('rbac.authorization.k8s.io/aggregate-to-view'));
  assert.ok(!UI_AGG_AGGREGATE_LABEL.test('rbac.authorization.k8s.io/autoupdate'));
});

test('UI_AGG_OWNED.rules: a live role still carrying an aggregate label reads as changed; the same rules without one, in any order, as the same', () => {
  const { writersRole } = uiAggregatorObjects({ namespace: 'dev-system' });
  const live = (labels) => ({ ...writersRole, metadata: { ...writersRole.metadata, resourceVersion: '7', labels: { ...labels, [VL]: OURS } } });

  assert.notDeepEqual(UI_AGG_OWNED.rules(live({ app: UI_AGG_NAME, 'rbac.authorization.k8s.io/aggregate-to-edit': 'true' })), UI_AGG_OWNED.rules(writersRole));
  assert.deepEqual(UI_AGG_OWNED.rules(live({ app: UI_AGG_NAME, 'someone.else/label': 'kept' })), UI_AGG_OWNED.rules(writersRole), 'other labels are not this projection\'s');
  assert.deepEqual(UI_AGG_OWNED.rules({ rules: [...writersRole.rules].reverse() }), UI_AGG_OWNED.rules({ rules: writersRole.rules }));
});

test('ensureVersioned, run for real: a role from before P1.5 is rewritten without its aggregate labels, keeping the others; a role already right is left alone', async() => {
  const file = variantFile('p15', { api: `${ read('api.ts') }\n${ read('api-bootstrap.ts') }`, ensure: read('ensure.ts'), apps: read('apps.ts') });
  const objects = uiAggregatorObjects({ namespace: 'dev-system' });
  const at = (name) => `${ K }/v1/rbac.authorization.k8s.io.clusterroles/${ name }`;
  // Each of the five as the release before P1.5 left it, with a label somebody else put on it besides.
  const before = stampedBy('0.3.808');

  for (const [key, name] of Object.entries(ROLES)) {
    before[at(name)] = {
      ...objects[key], metadata: { name, resourceVersion: '7', labels: { app: UI_AGG_NAME, ...AGGREGATE, 'someone.else/label': 'kept', [VL]: '0.3.808' } },
    };
  }
  // One stamped by this very release, its rules already right: only the labels differ, and that is enough.
  before[at(UI_AGG_WRITERS)].metadata.labels[VL] = OURS;
  const { state } = await load(file, before, { run: 'p15-before' });

  for (const name of Object.values(ROLES)) {
    const role = state.get(at(name));

    assert.deepEqual(role.metadata.labels, { app: UI_AGG_NAME, 'someone.else/label': 'kept', [VL]: OURS }, name);
    assert.notEqual(role.metadata.resourceVersion, '7', `${ name } was written`);
  }
  // Loaded again: nothing differs, nothing is written.
  const after = Object.fromEntries(state.entries());
  const again = await load(file, after, { run: 'p15-again' });

  for (const name of Object.values(ROLES)) {
    assert.equal(again.state.get(at(name)).metadata.resourceVersion, after[at(name)].metadata.resourceVersion, `${ name } left alone`);
  }
  // A later release's role is still a later release's: left alone, labels and all.
  const later = stampedBy('9.9.9');

  later[at(UI_AGG_READERS)] = { ...objects.readersRole, metadata: { name: UI_AGG_READERS, resourceVersion: '7', labels: { app: UI_AGG_NAME, ...AGGREGATE, [VL]: '9.9.9' } } };
  const left = await load(file, later, { run: 'p15-later' });

  assert.equal(left.state.get(at(UI_AGG_READERS)).metadata.resourceVersion, '7');
});

test('the page\'s wiring: the PUT\'s labels are the live ones without the aggregate labels, then the body\'s, then the stamp', () => {
  const api = read('api-bootstrap.ts');
  const fn = api.slice(api.indexOf('async function ensureVersioned('), api.indexOf('\n}\n', api.indexOf('async function ensureVersioned(')));

  assert.match(fn, /const kept = Object\.fromEntries\(Object\.entries\(live\.metadata\?\.labels \|\| \{\}\)\.filter\(\(\[key\]\) => !UI_AGG_AGGREGATE_LABEL\.test\(key\)\)\);/);
  assert.match(fn, /labels: stampedLabels\(\{ \.\.\.kept, \.\.\.\(body\.metadata\?\.labels \|\| \{\}\) \}\)/);
  assert.doesNotMatch(fn, /stampedLabels\(live\.metadata\?\.labels\)/);
});
