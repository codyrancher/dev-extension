// Multi-user phase 3: a dashboard preview mounts a workspace's tree only when it serves that workspace's build, and
// then only a directory that is already there.
//
// A preview built from a git ref has `sourceDir` `none` (previews.ts, and the App's own default). Its pod mounted
// /var/lib/rancher/dev-workspaces/none as DirectoryOrCreate, so the kubelet made a root-owned `none` tree that every
// person's Workspaces page then listed, and made it again on every restart (test site, N = 31). Now the volume is the
// built-in `sourceVolume` (render-core.mjs): an emptyDir for a build from a ref, and for a workspace's build a hostPath
// of type Directory, as phase 3 has every tree volume. The person's values cannot set it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import {
  mergeAppValues, renderAppTemplates, renderSourceVolume, RENDER_BUILT_INS, RENDER_TREES_ROOT,
} from '../render-core.mjs';
import { renderFingerprint, renderVersionOf, RENDER_VERSION } from '../dev-api/render-bundles.mjs';
import { appsFromSource, TREES_ROOT } from './multiuser-p1-templates.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const yaml = createRequire(path.join(PKG, 'package.json'))('js-yaml');
const APPS = appsFromSource();
const PREVIEW = APPS.dashboardPreviewApp();

/** The preview's pod as dev-api renders it for an Installation with these values (render-core.mjs, the one renderer). */
function previewPod(values) {
  const instance = {
    metadata: { name: 'preview-lte-x' },
    spec:     {
      app: PREVIEW.metadata.name, namespace: 'dev-preview-lte-x', provisionCluster: { enabled: false }, values,
    },
  };
  const objects = renderAppTemplates(PREVIEW, instance).flatMap((t) => yaml.loadAll(t.content).filter(Boolean));
  const deployment = objects.find((o) => o.kind === 'Deployment');

  assert.ok(deployment, 'the preview has a Deployment');

  return deployment.spec.template.spec;
}

const underTrees = (pod) => pod.volumes.filter((v) => v.hostPath && `${ v.hostPath.path }/`.startsWith(`${ TREES_ROOT }/`));
const mountsOf = (pod, name) => [...pod.initContainers, ...pod.containers].flatMap((c) => (c.volumeMounts || []).filter((m) => m.name === name).map((m) => ({ container: c.name, mountPath: m.mountPath, readOnly: !!m.readOnly })));

test('a preview built from a ref mounts no workspace tree: its build volume is an emptyDir', () => {
  assert.equal(RENDER_TREES_ROOT, TREES_ROOT);
  assert.equal(PREVIEW.spec.values.sourceDir, 'none', 'the App\'s own default is a build from ref');
  // previews.ts sends `none` for a build from a ref, and the App's default stands when nothing is sent.
  const previews = fs.readFileSync(path.join(PKG, 'previews.ts'), 'utf8');

  assert.match(previews, /sourceDir: {5}values\.sourceDir \|\| 'none',/);

  for (const values of [{ sourceDir: 'none', ref: 'master' }, { ref: 'pull/123/head' }, { sourceDir: '' }]) {
    const pod = previewPod(values);

    assert.deepEqual(underTrees(pod), [], `${ JSON.stringify(values) }: nothing under the trees root`);
    assert.deepEqual(pod.volumes.find((v) => v.name === 'workspaces'), { name: 'workspaces', emptyDir: {} });
    assert.deepEqual(mountsOf(pod, 'workspaces').map((m) => m.container), ['build', 'workspace'], 'the build script and nginx still find the path it reads');
  }
  // Mutation: the volume back to `hostPath: /var/lib/rancher/dev-workspaces/${sourceDir}`, DirectoryOrCreate - fails.
});

test('a preview of a workspace\'s build mounts that directory alone, read-only, and only if it is already there', () => {
  for (const kind of ['dashboard', 'storybook']) {
    const pod = previewPod({ sourceDir: `lte-x/share/${ kind }`, kind });

    assert.deepEqual(underTrees(pod), [{ name: 'workspaces', hostPath: { path: `${ TREES_ROOT }/lte-x/share/${ kind }`, type: 'Directory' } }]);
    for (const m of mountsOf(pod, 'workspaces')) {
      assert.equal(m.mountPath, `/workspaces/lte-x/share/${ kind }`, m.container);
      assert.ok(m.readOnly, m.container);
    }
  }
  // No hostPath of the preview is made under the trees root by the kubelet, whatever it names.
  for (const sourceDir of ['none', 'lte-x/share/dashboard']) {
    assert.deepEqual(underTrees(previewPod({ sourceDir })).filter((v) => v.hostPath.type !== 'Directory'), [], sourceDir);
  }
  // Mutation: `type: DirectoryOrCreate` in renderSourceVolume - fails.
});

test('only a workspace\'s own build is a tree to mount: anything else, or a person\'s own sourceVolume, mounts none', () => {
  assert.equal(renderSourceVolume('lte-x/share/dashboard'), `hostPath: { path: ${ TREES_ROOT }/lte-x/share/dashboard, type: Directory }`);
  for (const sourceDir of ['none', '', undefined, null, 'lte-x', 'lte-x/share', 'lte-x/share/other', 'lte-x/share/dashboard/sub', '../lte-y/share/dashboard',
    'lte-x/share/../../lte-y', '/etc', '.store/share/dashboard', 'LTE-X/share/dashboard', 'lte-x/share/dashboard\n  type: DirectoryOrCreate']) {
    assert.equal(renderSourceVolume(sourceDir), 'emptyDir: {}', JSON.stringify(sourceDir));
  }
  // A value of the person's own is the person's to write, so it never names the volume: the built-in is worked out
  // after every value, and only from sourceDir.
  const values = mergeAppValues(PREVIEW, { metadata: { name: 'preview-lte-x' }, spec: { values: { sourceDir: 'none', sourceVolume: 'hostPath: { path: / }' } } }, { sourceVolume: 'hostPath: { path: /etc }' });

  assert.equal(values.sourceVolume, 'emptyDir: {}');
  assert.deepEqual(previewPod({ sourceDir: 'none', sourceVolume: 'hostPath: { path: / }' }).volumes.filter((v) => v.hostPath && !v.hostPath.path.startsWith('/var/lib/rancher/dev-previews/')), []);
  // Mutation: `sourceVolume: given.sourceVolume || renderSourceVolume(given.sourceDir)` - fails.
  // Mutation: the share pattern loosened to /^.+$/ - fails.
});

test('the built-in is the renderer\'s: nobody is asked for it, and the App declares it nowhere', () => {
  assert.ok(RENDER_BUILT_INS.includes('sourceVolume'), 'render.ts and dev-api count it as given');
  assert.equal(Object.hasOwn(PREVIEW.spec.values, 'sourceVolume'), false, 'never a field of the Installation');
  const template = PREVIEW.spec.templates.map((t) => t.content).join('\n');

  assert.match(template, /- name: workspaces\n {10}\$\{sourceVolume\}\n/);
  assert.doesNotMatch(template, /dev-workspaces\/\$\{sourceDir\}/, 'no tree path is made from the person\'s value');
  // Mutation: drop 'sourceVolume' from RENDER_BUILT_INS - fails.
});

test('a preview an older dev-api rendered from this App is rendered again; every other Installation keeps its stamp', () => {
  const instance = { metadata: { name: 'preview-lte-x' }, spec: { app: PREVIEW.metadata.name, values: { sourceDir: 'none' } } };

  assert.equal(renderVersionOf(PREVIEW), 2);
  assert.match(renderFingerprint(PREVIEW, instance), /^2\.[0-9a-f]{8}\.[0-9a-f]{8}$/, 'not the `1.` an older dev-api stamped');
  for (const name of ['lteWorkspaceApp', 'rancherWorkspaceApp']) {
    assert.equal(renderVersionOf(APPS[name]('')), RENDER_VERSION, name);
  }
  assert.equal(RENDER_VERSION, 1, 'nothing else is rendered again for it');
  // Mutation: RENDER_BUILT_IN_SINCE = {} - fails.
});
