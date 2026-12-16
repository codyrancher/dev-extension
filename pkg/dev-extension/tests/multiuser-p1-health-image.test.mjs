// Multi-user phase 1, N5.1's second half: /system/health lists every workspace whose Installation names an image
// other than this release's, which is the workspace App's (each page of a release writes it from
// WORKSPACE_IMAGE_RELEASED). An Installation's own `image` value wins over the App's, as the renderer merges them, so
// that is the one compared. Two mutations of system-health.mjs show the tests fail when the Installation's own value
// is ignored, or when the listing asks for no attention.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { systemHealthImages, systemHealthOf } from '../dev-api/system-health.mjs';
import { mergeAppValues } from '../render-core.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const MODULE = path.join(here, '..', 'dev-api', 'system-health.mjs');
const server = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');
const RELEASED = 'ghcr.io/example/workspace@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const APP = 'lte-workspace';

const app = (image) => ({ metadata: { name: APP }, spec: { values: { repo: 'rancher/dashboard', ...(image === undefined ? {} : { image }) } } });
const install = (name, values = {}, extra = {}) => ({
  metadata: { name, ...extra }, spec: { app: APP, values: { repo: 'rancher/dashboard', ...values } },
});
const APPS = [app(RELEASED), { metadata: { name: 'dashboard-preview' }, spec: { values: { image: 'nginx:1' } } }];
const INSTANCES = [
  install('lte-a'),
  install('lte-pinned', { image: RELEASED }),
  install('lte-old', { image: 'node:24' }),
  install('lte-mine', { image: 'ghcr.io/somebody/else:latest' }),
  install('lte-going', { image: 'node:24' }, { deletionTimestamp: '2026-12-09T00:00:00Z' }),
  { metadata: { name: 'preview-a' }, spec: { app: 'dashboard-preview', values: { image: 'nginx:2' } } },
];

test('a workspace whose Installation names another image is listed, with attention; the App\'s own image is not', () => {
  const images = systemHealthImages(APPS, INSTANCES, APP);

  assert.deepEqual(images.outside, [{ workspace: 'lte-mine', image: 'ghcr.io/somebody/else:latest' }, { workspace: 'lte-old', image: 'node:24' }]);
  assert.equal(images.state, 'outside');
  assert.equal(images.released, RELEASED);
  assert.match(images.warn, /^2 workspaces name an image other than this release's \(ghcr\.io\/example\/workspace@sha256:0123/);
  assert.match(images.warn, /S20/);
  // The image compared is the one the renderer deploys.
  for (const i of INSTANCES.filter((i) => i.spec.app === APP && !i.metadata.deletionTimestamp)) {
    assert.equal(images.outside.some((o) => o.workspace === i.metadata.name), mergeAppValues(APPS[0], i).image !== RELEASED, i.metadata.name);
  }

  const health = systemHealthOf({
    apps: APPS, instances: INSTANCES, workspaceApp: APP,
  });

  assert.deepEqual(health.images, images);
  assert.equal(health.attention, 1);
  const one = systemHealthImages(APPS, [install('lte-old', { image: 'node:24' })], APP);

  assert.match(one.warn, /^lte-old names an image other than this release's .* its pod runs outside .*its Installation's values/);
});

test('all on the release\'s image is clear; unread, or an App that names no image, is unknown', () => {
  assert.deepEqual(systemHealthImages(APPS, [install('lte-a'), install('lte-pinned', { image: RELEASED })], APP), { state: 'clear', released: RELEASED, outside: [] });
  assert.equal(systemHealthOf({ apps: APPS, instances: [install('lte-a')], workspaceApp: APP }).attention, 0);
  // A release that names no image yet: the App says node:24, and a workspace on it is the release's.
  assert.equal(systemHealthImages([app('node:24')], [install('lte-a')], APP).state, 'clear');
  for (const [apps, instances] of [[undefined, INSTANCES], [APPS, undefined], [[], INSTANCES], [[app(undefined)], INSTANCES], [[app('')], INSTANCES]]) {
    assert.equal(systemHealthImages(apps, instances, APP), null);
  }
  assert.equal(systemHealthOf({}).images, null);
});

test('dev-api reads the workspace App and the Installations for it, from the informer when it can', () => {
  assert.ok(server.includes("    maybe(Promise.resolve(kubeList('apps') || k8s(APPS)).then((l) => l.items || [])),\n    maybe(Promise.resolve(kubeList('instances') || k8s(INSTANCES)).then((l) => l.items || [])),\n  ]);"));
  assert.ok(server.includes('  const [systemDeployments, pods, apiServiceStatus, agentDeployment, agentPods, stores, credentials, apps, instances] = await Promise.all(['));
  assert.ok(server.includes('    apps,\n    instances,\n    workspaceApp: LTE_APP,\n  });'));
  assert.match(fs.readFileSync(path.join(here, '..', 'dev-api', 'openapi.mjs'), 'utf8'), /`images`: the workspaces whose Installation',/);
});

/** system-health.mjs with one change, imported from the temp dir (its one import pointed back at the original). */
async function mutated(from, to) {
  const source = fs.readFileSync(MODULE, 'utf8');

  assert.equal(source.split(from).length, 2, `the mutation's target is in system-health.mjs once: ${ from }`);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mu-health-mutant-')), 'system-health.mjs');

  fs.writeFileSync(file, source.replace(from, () => to).replace("'../service-readiness.mjs'", `'${ pathToFileURL(path.join(here, '..', 'service-readiness.mjs')).href }'`).replace("'../claude-connection.mjs'", `'${ pathToFileURL(path.join(here, '..', 'claude-connection.mjs')).href }'`).replace("'./shared-browser.mjs'", `'${ pathToFileURL(path.join(here, '..', 'dev-api', 'shared-browser.mjs')).href }'`));

  return import(pathToFileURL(file).href);
}

test('mutation: comparing the App\'s image alone, or a listing that asks for no attention, is caught', async() => {
  const appOnly = await mutated('{ ...app.spec.values, ...(i.spec?.values || {}) }.image', 'app.spec.values.image');

  assert.deepEqual(appOnly.systemHealthImages(APPS, INSTANCES, APP).outside, [], 'nothing listed: what the first test refuses');
  const quiet = await mutated('    (images?.warn ? 1 : 0);', '    0;');

  assert.equal(quiet.systemHealthOf({ apps: APPS, instances: INSTANCES, workspaceApp: APP }).attention, 0);
});
