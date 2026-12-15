import test from 'node:test';
import assert from 'node:assert/strict';
import { toolsCheckScript, toolsScript, GH_VERSION, JQ_VERSION } from '../workspace-provision.mjs';
import { treeVolumesEnsure } from '../dev-api/tree-volumes.mjs';

test('toolsCheckScript({ helper: true }) accepts image-baked /usr/bin/gh and /usr/bin/jq', () => {
  const script = toolsCheckScript({ helper: true });

  assert.match(script, /\[ -x \/usr\/bin\/gh \]/);
  assert.match(script, /\[ -x \/usr\/bin\/jq \]/);
});

test('toolsScript({ helper: true }) falls back to $WS/.home/.local/bin when /workspaces/.shared/tools is not writable', () => {
  const script = toolsScript([{ tool: 'gh', version: GH_VERSION }, { tool: 'jq', version: JQ_VERSION }], { helper: true });

  assert.match(script, /TOOLS_DIR=\$WS\/\.home\/\.local\/bin/);
});

test('treeVolumesEnsure clears stale claimRef.uid on Released Retain PVs so recreated workspaces bind', async() => {
  const calls = [];
  const k8s = async(reqPath, init = {}) => {
    calls.push({ method: init.method || 'GET', path: reqPath, body: init.body ? JSON.parse(init.body) : null });
    if (init.method === 'POST' && reqPath === '/api/v1/persistentvolumes') {
      throw Object.assign(new Error('already exists'), { status: 409 });
    }
    if ((!init.method || init.method === 'GET') && reqPath.startsWith('/api/v1/persistentvolumes/')) {
      return { status: { phase: 'Released' }, spec: { claimRef: { uid: 'old-uid', resourceVersion: '99' } } };
    }

    return {};
  };

  await treeVolumesEnsure({ k8s, workspace: 'lte-pr-99999', caches: false, objects: false, store: false });
  const patch = calls.find((c) => c.method === 'PATCH' && c.path === '/api/v1/persistentvolumes/ws-tree-lte-pr-99999');

  assert.ok(patch, 'expected PATCH on Released PV');
  assert.equal(patch.body.spec.claimRef.uid, null);
  assert.equal(patch.body.spec.claimRef.resourceVersion, null);
  assert.equal(patch.body.spec.claimRef.namespace, 'dev-lte-pr-99999');
  assert.equal(patch.body.spec.claimRef.name, 'ws-tree-lte-pr-99999');
});
